/**
 * Watch-party synchronisation math. The server is the source of truth for
 * playback *state* (never the video itself). Each client estimates its clock
 * offset to the server and continuously converges on the expected position.
 */

export interface PlaybackState {
  playing: boolean;
  /** Media position (seconds) at `updatedAt`. */
  position: number;
  /** Server epoch ms when position was captured. */
  updatedAt: number;
  rate: number;
  /** Monotonic counter so stale updates are ignored. */
  seq: number;
}

export function expectedPosition(state: PlaybackState, serverNow: number): number {
  if (!state.playing) return state.position;
  return state.position + ((serverNow - state.updatedAt) / 1000) * state.rate;
}

export interface ClockSample {
  /** Client time when ping sent */
  t0: number;
  /** Server time when ping handled */
  server: number;
  /** Client time when pong received */
  t1: number;
}

/**
 * NTP-style offset estimate (server - client). Uses the samples with the
 * lowest round-trip times, taking their median offset to reject jitter.
 */
export function estimateClockOffset(samples: ClockSample[]): { offset: number; rtt: number } {
  if (samples.length === 0) return { offset: 0, rtt: 0 };
  const scored = samples
    .map((s) => ({ rtt: s.t1 - s.t0, offset: s.server - (s.t0 + (s.t1 - s.t0) / 2) }))
    .sort((a, b) => a.rtt - b.rtt);
  const best = scored.slice(0, Math.max(1, Math.ceil(scored.length / 2)));
  const offsets = best.map((s) => s.offset).sort((a, b) => a - b);
  const mid = Math.floor(offsets.length / 2);
  const offset = offsets.length % 2 ? offsets[mid]! : (offsets[mid - 1]! + offsets[mid]!) / 2;
  return { offset, rtt: best[0]!.rtt };
}

export interface DriftCorrection {
  action: 'none' | 'rate' | 'seek';
  drift: number;
  rate: number;
  seekTo?: number;
}

export const SYNC_THRESHOLDS = {
  /** Below this, do nothing. */
  ignore: 0.25,
  /** Above this, hard seek; in between, nudge playback rate. */
  seek: 2.0,
  rateNudge: 0.05,
};

/**
 * drift = local - expected (positive: we're ahead).
 * Small drift is corrected gradually via playbackRate to avoid visible jumps.
 */
export function correctDrift(localPosition: number, expected: number, baseRate = 1): DriftCorrection {
  const drift = localPosition - expected;
  const abs = Math.abs(drift);
  if (abs < SYNC_THRESHOLDS.ignore) return { action: 'none', drift, rate: baseRate };
  if (abs >= SYNC_THRESHOLDS.seek) return { action: 'seek', drift, rate: baseRate, seekTo: Math.max(0, expected) };
  const nudge = Math.min(SYNC_THRESHOLDS.rateNudge, abs / 10 + 0.01);
  return { action: 'rate', drift, rate: drift > 0 ? baseRate - nudge : baseRate + nudge };
}

/** Apply a control action to the authoritative state. */
export function applyControl(
  state: PlaybackState,
  action: { kind: 'play' | 'pause' | 'seek' | 'rate'; position?: number; rate?: number },
  serverNow: number,
): PlaybackState {
  const pos = expectedPosition(state, serverNow);
  const next: PlaybackState = { ...state, position: pos, updatedAt: serverNow, seq: state.seq + 1 };
  switch (action.kind) {
    case 'play':
      next.playing = true;
      if (action.position != null) next.position = Math.max(0, action.position);
      break;
    case 'pause':
      next.playing = false;
      if (action.position != null) next.position = Math.max(0, action.position);
      break;
    case 'seek':
      next.position = Math.max(0, action.position ?? pos);
      break;
    case 'rate':
      next.rate = Math.min(2, Math.max(0.25, action.rate ?? 1));
      break;
  }
  return next;
}

export function initialState(now: number): PlaybackState {
  return { playing: false, position: 0, updatedAt: now, rate: 1, seq: 0 };
}

/** Majority of present participants (strictly more than half). */
export function voteThreshold(participants: number): number {
  return Math.floor(participants / 2) + 1;
}
