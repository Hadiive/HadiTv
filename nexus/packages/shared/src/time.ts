export const DEFAULT_TIMEZONE = 'Asia/Riyadh';

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function localParts(date: Date, timeZone: string): LocalParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf(parts.weekday ?? 'Sun'),
  };
}

/** "HH:MM" -> minutes since midnight */
export function parseHm(hm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm);
  if (!m) throw new Error(`Invalid time ${hm}`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`Invalid time ${hm}`);
  return h * 60 + min;
}

/** Is local minute-of-day inside [start, end) — supports windows crossing midnight. */
export function inWindow(minuteOfDay: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) return minuteOfDay >= start && minuteOfDay < end;
  return minuteOfDay >= start || minuteOfDay < end;
}

/**
 * Next instant (>= from) at which the local clock in `timeZone` reads `targetMinute`.
 * Scans minute-by-minute boundaries in 15-minute steps then refines; DST safe enough
 * for notification scheduling granularity.
 */
export function nextLocalTime(from: Date, timeZone: string, targetMinute: number): Date {
  const p = localParts(from, timeZone);
  const nowMin = p.hour * 60 + p.minute;
  let delta = targetMinute - nowMin;
  if (delta < 0) delta += 24 * 60;
  const candidate = new Date(from.getTime() + delta * 60_000);
  candidate.setUTCSeconds(0, 0);
  // Correct for DST offset changes between now and candidate.
  const cp = localParts(candidate, timeZone);
  const drift = targetMinute - (cp.hour * 60 + cp.minute);
  if (drift !== 0 && Math.abs(drift) <= 120) return new Date(candidate.getTime() + drift * 60_000);
  return candidate;
}

/** Calendar date (YYYY-MM-DD) in a time zone, offset by N days. */
export function localDate(date: Date, timeZone: string, offsetDays = 0): string {
  const d = new Date(date.getTime() + offsetDays * 86_400_000);
  const p = localParts(d, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
