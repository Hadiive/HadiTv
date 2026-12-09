import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ALLOWED_REACTIONS,
  checkCompatibility,
  correctDrift,
  detectContainer,
  expectedPosition,
  type CompatibilityReport,
  type Episode,
  type PartyView,
  type PlaybackState,
  type ServerMessage,
  type StreamSource,
  type TitleDetail,
} from '@nexus/shared';
import { api, enc, get } from '../lib/api';
import { env, openExternal } from '../lib/env';
import { fmtDuration, useT } from '../lib/i18n';
import { rt } from '../lib/realtime';
import { navigate, query } from '../lib/router';
import { toast, useSession } from '../lib/store';
import { Avatar, DemoTag, Icon, Link } from '../components/ui';

// ---------------------------------------------------------------------------
// Runtime capability probe → fed to the shared compatibility engine
// ---------------------------------------------------------------------------
function runtimeCaps() {
  const v = document.createElement('video');
  const MS = (window as { MediaSource?: { isTypeSupported(t: string): boolean } }).MediaSource ?? (window as { ManagedMediaSource?: { isTypeSupported(t: string): boolean } }).ManagedMediaSource;
  return {
    runtime: (env.surface === 'discord' ? 'discord-activity' : env.surface) as 'browser' | 'discord-activity' | 'pwa',
    mse: !!MS,
    nativeHls: v.canPlayType('application/vnd.apple.mpegurl') !== '',
    canPlay: (mime: string) => v.canPlayType(mime) !== '' || !!MS?.isTypeSupported(mime),
  };
}

function hostAllowed(url: string | undefined) {
  if (!url) return false;
  if (env.surface !== 'discord') return true;
  // Inside Discord the CSP only allows our own origin and mapped prefixes (patchUrlMappings rewrites them).
  try {
    const u = new URL(url, location.href);
    return u.origin === location.origin || ((window as { __nxMapped?: string[] }).__nxMapped ?? []).some((h) => u.host.endsWith(h));
  } catch {
    return false;
  }
}

function reasonText(r: string, t: ReturnType<typeof useT>) {
  const m: Record<string, [string, string]> = {
    drm_not_supported: ['المصدر محمي بـ DRM — لا يمكن تشغيله هنا.', 'This source is DRM-protected and cannot be played here.'],
    external_player_required: ['يحتاج هذا المصدر مشغّلًا خارجيًا.', 'This source needs an external player.'],
    container_not_supported: ['صيغة الملف غير مدعومة في هذا المتصفح.', 'This file format is not supported by this browser.'],
    video_codec_not_supported: ['ترميز الفيديو غير مدعوم على هذا الجهاز (مثل HEVC).', 'The video codec is not supported on this device (e.g. HEVC).'],
    audio_codec_not_supported: ['ترميز الصوت غير مدعوم (مثل DTS/TrueHD).', 'The audio codec is not supported (e.g. DTS/TrueHD).'],
    host_not_mapped: ['داخل Discord يجب إضافة نطاق هذا المصدر إلى URL Mappings.', 'Inside Discord this source host must be added to URL Mappings.'],
    no_url: ['لا يوجد رابط تشغيل.', 'No playback URL.'],
    mse_unavailable: ['المتصفح لا يدعم Media Source Extensions.', 'This browser lacks Media Source Extensions.'],
  };
  return m[r] ? t(...m[r]) : r;
}

function srtToVtt(srt: string) {
  return 'WEBVTT\n\n' + srt.replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2').replace(/^\d+\n(?=\d\d:)/gm, '');
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------
export default function PlayerPage({ titleId, search }: { titleId: string; search: string }) {
  const q = query(search);
  if (titleId === 'party') return <PartyRoom partyId={q.get('party') ?? ''} />;
  return <SoloPlayer titleId={titleId} season={Number(q.get('s') ?? 0)} episode={Number(q.get('e') ?? 0)} sourceId={q.get('src')} />;
}

function SoloPlayer({ titleId, season, episode, sourceId }: { titleId: string; season: number; episode: number; sourceId: string | null }) {
  const [ep, setEp] = useState({ season, episode });
  useEffect(() => setEp({ season, episode }), [season, episode]);
  return (
    <div className="player-page">
      <VideoPlayer
        key={`${titleId}:${ep.season}:${ep.episode}`}
        titleId={titleId}
        season={ep.season}
        episode={ep.episode}
        sourceId={sourceId}
        onBack={() => (history.length > 1 ? history.back() : navigate(`/title/${enc(titleId)}`))}
        onNext={(n) => {
          history.replaceState(null, '', `/watch/${enc(titleId)}?s=${n.season}&e=${n.episode}`);
          setEp(n);
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Video player
// ---------------------------------------------------------------------------
interface SyncBridge {
  playback: PlaybackState;
  canControl: boolean;
  send: (kind: 'play' | 'pause' | 'seek' | 'rate', position?: number, rate?: number) => void;
  onSource: (has: boolean) => void;
  reactions: Array<{ id: number; emoji: string; left: number }>;
  countdownEndsAt: number | null;
}

interface PlayerProps {
  titleId: string;
  season: number;
  episode: number;
  sourceId?: string | null;
  partyId?: string;
  sync?: SyncBridge;
  onBack: () => void;
  onNext?: (n: { season: number; episode: number }) => void;
}

function VideoPlayer({ titleId, season, episode, sourceId, partyId, sync, onBack, onNext }: PlayerProps) {
  const t = useT();
  const { prefs } = useSession();
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<{ destroy(): void; levels?: () => Array<{ height: number }>; setLevel?: (i: number) => void } | null>(null);
  const [detail, setDetail] = useState<TitleDetail | null>(null);
  const [sources, setSources] = useState<StreamSource[] | null>(null);
  const [source, setSource] = useState<StreamSource | null>(null);
  const [report, setReport] = useState<CompatibilityReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [waiting, setWaiting] = useState(true);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('nx_vol') ?? 1));
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(prefs?.playback.defaultSpeed ?? 1);
  const [menu, setMenu] = useState<null | 'settings'>(null);
  const [subs, setSubs] = useState<Array<{ id: string; label: string; lang: string; url: string }>>([]);
  const [subOn, setSubOn] = useState<string | null>(null);
  const [levels, setLevels] = useState<Array<{ height: number }>>([]);
  const [level, setLevel] = useState(-1);
  const [uiVisible, setUiVisible] = useState(true);
  const [osd, setOsd] = useState<string | null>(null);
  const [resumeAt, setResumeAt] = useState<number | null>(null);
  const [nextEp, setNextEp] = useState<Episode | null>(null);
  const [nextCountdown, setNextCountdown] = useState<number | null>(null);
  const hideTimer = useRef<number>(0);
  const lastSaved = useRef(0);
  const applyingRemote = useRef(false);

  // -------- load metadata, sources, saved progress --------
  useEffect(() => {
    const c = new AbortController();
    (async () => {
      const [d, s, p] = await Promise.all([
        get<{ title: TitleDetail }>(`/api/titles/${enc(titleId)}`, c.signal),
        get<{ sources: StreamSource[]; availability: string }>(`/api/titles/${enc(titleId)}/sources?s=${season}&e=${episode}`, c.signal),
        get<Array<{ season: number; episode: number; position: number; duration: number; completed: boolean }>>(`/api/progress/${enc(titleId)}`, c.signal).catch(() => []),
      ]);
      setDetail(d.title);
      setSources(s.sources);
      const caps = runtimeCaps();
      const ranked = s.sources
        .filter((x) => !sourceId || x.id === sourceId)
        .map((x) => ({ x, r: checkCompatibility({ url: x.url, container: x.container as never, mimeType: x.mimeType, videoCodec: x.videoCodec, audioCodec: x.audioCodec, drm: x.drm, externalOnly: x.externalOnly, hostAllowed: hostAllowed(x.url), qualities: x.qualities }, caps) }));
      const best = ranked.find((z) => z.r.playable) ?? ranked[0];
      if (!best) {
        setError(t('لا يوجد مصدر مصرّح به لهذا العمل.', 'No authorised source for this title.'));
        sync?.onSource(false);
        return;
      }
      setSource(best.x);
      setReport(best.r);
      sync?.onSource(best.r.playable);
      if (!best.r.playable) setError(best.r.reasons.map((r) => reasonText(r, t)).join(' '));
      const prog = (Array.isArray(p) ? p : []).find((x) => x.season === season && x.episode === episode);
      if (!sync && prog && !prog.completed && prog.position > 30) setResumeAt(prog.position);
      // next episode
      if (d.title.kind !== 'movie' && (season || episode)) {
        const eps = await get<Episode[]>(`/api/titles/${enc(titleId)}/season/${season}`, c.signal).catch(() => []);
        const n = eps.find((e) => e.episode === episode + 1);
        if (n) setNextEp(n);
      }
    })().catch((e: Error) => e.name !== 'AbortError' && setError(e.message));
    return () => c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [titleId, season, episode, sourceId]);

  // -------- attach engine --------
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !source?.url || !report?.playable) return;
    let cancelled = false;
    setWaiting(true);
    (async () => {
      if (report.engine === 'hls.js') {
        const { default: Hls } = await import('hls.js');
        if (cancelled) return;
        const hls = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 60 });
        hls.loadSource(source.url!);
        hls.attachMedia(v);
        hls.on(Hls.Events.MANIFEST_PARSED, () => setLevels(hls.levels.map((l) => ({ height: l.height }))));
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
          else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          else setError(t('تعذّر تشغيل البث.', 'The stream could not be played.'));
        });
        engineRef.current = { destroy: () => hls.destroy(), setLevel: (i) => (hls.currentLevel = i) };
      } else if (report.engine === 'dash.js') {
        const dashjs = await import('dashjs');
        if (cancelled) return;
        const player = dashjs.MediaPlayer().create();
        player.initialize(v, source.url!, false);
        engineRef.current = { destroy: () => player.destroy() };
      } else {
        v.src = source.url!;
        engineRef.current = { destroy: () => v.removeAttribute('src') };
      }
      v.playbackRate = rate;
      v.volume = volume;
    })().catch((e: Error) => setError(e.message));
    return () => {
      cancelled = true;
      engineRef.current?.destroy();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.id, report?.engine]);

  // -------- subtitles (SRT converted to VTT in the browser when needed) --------
  useEffect(() => {
    if (!source) return;
    const urls: string[] = [];
    (async () => {
      const out: typeof subs = [];
      for (const s of source.subtitles) {
        if (s.format === 'vtt') out.push({ id: s.id, label: s.label, lang: s.lang, url: s.url });
        else {
          try {
            const txt = await (await fetch(s.url)).text();
            const u = URL.createObjectURL(new Blob([srtToVtt(txt)], { type: 'text/vtt' }));
            urls.push(u);
            out.push({ id: s.id, label: s.label, lang: s.lang, url: u });
          } catch {
            /* skip broken subtitle */
          }
        }
      }
      setSubs(out);
      const pref = prefs?.playback.subtitleLang;
      const pick = out.find((s) => pref && s.lang.startsWith(pref));
      if (pick) setSubOn(pick.id);
    })();
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.id]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    for (const tr of Array.from(v.textTracks)) tr.mode = tr.label && subs.find((s) => s.id === subOn)?.label === tr.label ? 'showing' : 'hidden';
  }, [subOn, subs]);

  // -------- progress saving (per-user, independent even in parties) --------
  const saveProgress = useCallback(
    (force = false) => {
      const v = videoRef.current;
      if (!v || !v.duration || !Number.isFinite(v.duration)) return;
      const now = Date.now();
      if (!force && now - lastSaved.current < 15_000) return;
      lastSaved.current = now;
      void api('/api/progress', { method: 'POST', body: { titleId, season, episode, position: Math.floor(v.currentTime), duration: Math.floor(v.duration), subtitleLang: subs.find((s) => s.id === subOn)?.lang ?? null, partyId: partyId ?? null } }).catch(() => undefined);
    },
    [titleId, season, episode, subs, subOn, partyId],
  );
  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && saveProgress(true);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      saveProgress(true);
    };
  }, [saveProgress]);

  // -------- party sync: apply authoritative state + drift correction --------
  useEffect(() => {
    if (!sync) return;
    const v = videoRef.current;
    if (!v || !report?.playable) return;
    const pb = sync.playback;
    const expected = expectedPosition(pb, rt.serverNow());
    applyingRemote.current = true;
    if (Math.abs(v.currentTime - expected) > 2) v.currentTime = Math.max(0, expected);
    if (pb.playing && v.paused) v.play().catch(() => setOsd(t('اضغط للتشغيل', 'Tap to play')));
    if (!pb.playing && !v.paused) v.pause();
    setTimeout(() => (applyingRemote.current = false), 300);
  }, [sync?.playback.seq, sync?.playback.playing, report?.playable]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!sync) return;
    const iv = setInterval(() => {
      const v = videoRef.current;
      if (!v || v.paused || !sync.playback.playing || v.readyState < 3) return;
      const expected = expectedPosition(sync.playback, rt.serverNow());
      const c = correctDrift(v.currentTime, expected, sync.playback.rate);
      if (c.action === 'seek' && c.seekTo != null) {
        applyingRemote.current = true;
        v.currentTime = c.seekTo;
        setTimeout(() => (applyingRemote.current = false), 300);
      } else v.playbackRate = c.rate;
    }, 1000);
    return () => clearInterval(iv);
  }, [sync]);

  // -------- controls --------
  const flash = (s: string) => {
    setOsd(s);
    setTimeout(() => setOsd((o) => (o === s ? null : o)), 700);
  };
  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (sync) {
      if (!sync.canControl) return flash(t('التحكم للمضيف', 'Host controls playback'));
      sync.send(v.paused ? 'play' : 'pause', v.currentTime);
      return;
    }
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  }, [sync, t]);
  const seekTo = useCallback(
    (pos: number) => {
      const v = videoRef.current;
      if (!v) return;
      const p = Math.max(0, Math.min(v.duration || pos, pos));
      if (sync) {
        sync.send('seek', p);
        if (!sync.canControl) flash(t('تم إرسال طلب تصويت للتقديم', 'Seek sent to a vote'));
        return;
      }
      v.currentTime = p;
    },
    [sync, t],
  );
  const changeRate = (r: number) => {
    setRate(r);
    if (videoRef.current) videoRef.current.playbackRate = r;
    if (sync) sync.send('rate', undefined, r);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea,select')) return;
      const v = videoRef.current;
      if (!v) return;
      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowRight':
          seekTo(v.currentTime + (document.dir === 'rtl' ? -10 : 10));
          break;
        case 'ArrowLeft':
          seekTo(v.currentTime + (document.dir === 'rtl' ? 10 : -10));
          break;
        case 'j':
          seekTo(v.currentTime - 10);
          break;
        case 'l':
          seekTo(v.currentTime + 10);
          break;
        case 'ArrowUp':
          e.preventDefault();
          setVol(Math.min(1, v.volume + 0.1));
          break;
        case 'ArrowDown':
          e.preventDefault();
          setVol(Math.max(0, v.volume - 0.1));
          break;
        case 'm':
          v.muted = !v.muted;
          setMuted(v.muted);
          break;
        case 'f':
          void toggleFs();
          break;
        case 'c':
          setSubOn((s) => (s ? null : subs[0]?.id ?? null));
          break;
        case 'Escape':
          setMenu(null);
          break;
      }
      poke();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const setVol = (x: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = x;
    v.muted = x === 0;
    setVolume(x);
    setMuted(v.muted);
    localStorage.setItem('nx_vol', String(x));
    flash(`🔊 ${Math.round(x * 100)}%`);
  };
  const toggleFs = async () => {
    const el = stageRef.current?.parentElement;
    if (!el) return;
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
    else await el.requestFullscreen?.().catch(() => undefined);
  };
  const poke = () => {
    setUiVisible(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => !videoRef.current?.paused && !menu && setUiVisible(false), 3000);
  };

  // -------- touch: double-tap sides to seek --------
  const lastTap = useRef<{ t: number; x: number }>({ t: 0, x: 0 });
  const onStageClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.pl-top,.pl-bottom,.pl-menu,.pl-skip,.pl-next,.pl-error')) return;
    const now = Date.now();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    if (now - lastTap.current.t < 300 && videoRef.current) {
      const fwd = x > 0.5 ? document.dir !== 'rtl' : document.dir === 'rtl';
      if (x < 0.35 || x > 0.65) {
        seekTo(videoRef.current.currentTime + (fwd ? 10 : -10));
        flash(fwd ? '+10s' : '-10s');
      } else void toggleFs();
      lastTap.current = { t: 0, x };
      return;
    }
    lastTap.current = { t: now, x };
    if (env.mobile && !uiVisible) poke();
    else togglePlay();
  };

  // -------- intro skip & next episode --------
  const intro = source?.intro;
  const inIntro = !!intro && time >= intro.start && time < intro.end;
  useEffect(() => {
    if (inIntro && prefs?.playback.skipIntro && intro && !sync) seekTo(intro.end);
  }, [inIntro]); // eslint-disable-line react-hooks/exhaustive-deps

  const onEnded = () => {
    saveProgress(true);
    if (nextEp && onNext && !sync && prefs?.playback.autoplayNext) setNextCountdown(8);
  };
  useEffect(() => {
    if (nextCountdown == null) return;
    if (nextCountdown <= 0 && nextEp && onNext) {
      onNext({ season: nextEp.season, episode: nextEp.episode });
      return;
    }
    const tm = setTimeout(() => setNextCountdown((c) => (c == null ? null : c - 1)), 1000);
    return () => clearTimeout(tm);
  }, [nextCountdown, nextEp, onNext]);

  const epLabel = season || episode ? ` · ${t('م', 'S')}${season} ${t('ح', 'E')}${episode}` : '';
  const pct = duration ? (time / duration) * 100 : 0;
  const bufPct = duration ? (buffered / duration) * 100 : 0;

  return (
    <div ref={stageRef} className={`player-stage sub-${prefs?.playback.subtitleSize ?? 'm'} ${uiVisible || !playing ? '' : 'hide-ui'}`} onMouseMove={poke} onClick={onStageClick} data-testid="player">
      <video
        ref={videoRef}
        playsInline
        crossOrigin="anonymous"
        preload="auto"
        onPlay={() => {
          setPlaying(true);
          poke();
          if (sync && !applyingRemote.current && sync.canControl && !sync.playback.playing) sync.send('play', videoRef.current?.currentTime);
        }}
        onPause={() => {
          setPlaying(false);
          setUiVisible(true);
          saveProgress(true);
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          setTime(v.currentTime);
          if (v.buffered.length) setBuffered(v.buffered.end(v.buffered.length - 1));
          saveProgress();
        }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onCanPlay={() => setWaiting(false)}
        onLoadedMetadata={(e) => {
          if (resumeAt && !sync) e.currentTarget.currentTime = resumeAt;
          e.currentTarget.playbackRate = rate;
        }}
        onEnded={onEnded}
        onError={() => report?.engine === 'native' && setError(t('تعذّر تحميل الفيديو. قد يكون الرابط منتهيًا أو الصيغة غير مدعومة.', 'The video failed to load. The link may have expired or the format is unsupported.'))}
      >
        {subs.map((s) => <track key={s.id} kind="subtitles" label={s.label} srcLang={s.lang} src={s.url} />)}
      </video>

      {waiting && !error && <div className="pl-center"><div className="spinner" /></div>}
      {osd && <div className="pl-osd">{osd}</div>}
      {sync?.reactions.map((r) => <span key={r.id} className="reaction-float" style={{ left: `${r.left}%` }}>{r.emoji}</span>)}
      {sync?.countdownEndsAt && <Countdown endsAt={sync.countdownEndsAt} />}

      <div className="pl-top">
        <button className="btn ghost icon" onClick={onBack} aria-label={t('رجوع', 'Back')}><Icon name="back" /></button>
        <div style={{ minWidth: 0 }}>
          <div className="pl-title">{detail?.title ?? '…'}{epLabel}</div>
          <div className="tiny dim row-flex">{detail?.demo && <DemoTag />}{source?.license}{source?.personal ? ` · ${t('مصدرك الشخصي', 'your personal source')}` : ''}</div>
        </div>
      </div>

      {resumeAt && !sync && time < 5 && (
        <div className="pl-skip">
          <button className="btn white" onClick={() => { if (videoRef.current) videoRef.current.currentTime = resumeAt; setResumeAt(null); }}>{t(`استكمال من ${fmtDuration(resumeAt)}`, `Resume from ${fmtDuration(resumeAt)}`)}</button>
          <button className="btn" style={{ marginInlineStart: 8 }} onClick={() => { if (videoRef.current) videoRef.current.currentTime = 0; setResumeAt(null); }}>{t('من البداية', 'Start over')}</button>
        </div>
      )}
      {inIntro && !prefs?.playback.skipIntro && <div className="pl-skip"><button className="btn white" onClick={() => intro && seekTo(intro.end)}>{t('تخطي المقدمة', 'Skip intro')}</button></div>}
      {nextEp && duration > 0 && duration - time < 30 && !sync && onNext && (
        <div className="pl-next card">
          <div className="tiny dim">{t('الحلقة التالية', 'Next episode')}</div>
          <b>{nextEp.episode}. {nextEp.title}</b>
          <div className="row-flex" style={{ marginTop: 10 }}>
            <button className="btn primary sm" onClick={() => onNext({ season: nextEp.season, episode: nextEp.episode })}><Icon name="next" /> {nextCountdown != null ? `${t('تشغيل خلال', 'Playing in')} ${nextCountdown}` : t('شغّل الآن', 'Play now')}</button>
            {nextCountdown != null && <button className="btn sm" onClick={() => setNextCountdown(null)}>{t('إلغاء', 'Cancel')}</button>}
          </div>
        </div>
      )}

      {menu === 'settings' && (
        <div className="pl-menu" onClick={(e) => e.stopPropagation()}>
          <h4>{t('الترجمة', 'Subtitles')}</h4>
          <button className={!subOn ? 'on' : ''} onClick={() => setSubOn(null)}>{t('بدون', 'Off')}</button>
          {subs.map((s) => <button key={s.id} className={subOn === s.id ? 'on' : ''} onClick={() => setSubOn(s.id)}>{s.label}</button>)}
          <h4>{t('السرعة', 'Speed')}</h4>
          <div style={{ display: 'flex', flexWrap: 'wrap' }}>
            {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => <button key={r} style={{ width: 'auto' }} className={rate === r ? 'on' : ''} onClick={() => changeRate(r)}>{r}×</button>)}
          </div>
          {levels.length > 1 && (
            <>
              <h4>{t('الجودة', 'Quality')}</h4>
              <button className={level === -1 ? 'on' : ''} onClick={() => { setLevel(-1); engineRef.current?.setLevel?.(-1); }}>{t('تلقائي', 'Auto')}</button>
              {levels.map((l, i) => <button key={i} className={level === i ? 'on' : ''} onClick={() => { setLevel(i); engineRef.current?.setLevel?.(i); }}>{l.height}p</button>)}
            </>
          )}
          {sources && sources.length > 1 && (
            <>
              <h4>{t('المصدر', 'Source')}</h4>
              {sources.map((s) => <button key={s.id} className={source?.id === s.id ? 'on' : ''} onClick={() => { const caps = runtimeCaps(); setError(null); setSource(s); setReport(checkCompatibility({ url: s.url, container: (s.container as never) ?? detectContainer(s.url, s.mimeType), mimeType: s.mimeType, videoCodec: s.videoCodec, audioCodec: s.audioCodec, drm: s.drm, externalOnly: s.externalOnly, hostAllowed: hostAllowed(s.url) }, caps)); }}>{s.label}</button>)}
            </>
          )}
        </div>
      )}

      <div className="pl-bottom">
        <SeekBar pct={pct} bufPct={bufPct} duration={duration} onSeek={seekTo} />
        <div className="pl-controls">
          <button className="btn ghost icon" onClick={togglePlay} aria-label={playing ? t('إيقاف', 'Pause') : t('تشغيل', 'Play')} data-testid="play-toggle"><Icon name={playing ? 'pause' : 'play'} /></button>
          <button className="btn ghost icon" onClick={() => seekTo(time - 10)} aria-label="-10s"><Icon name="back10" /></button>
          <button className="btn ghost icon" onClick={() => seekTo(time + 10)} aria-label="+10s"><Icon name="fwd10" /></button>
          {!env.mobile && (
            <>
              <button className="btn ghost icon" onClick={() => setVol(muted ? volume || 1 : 0)} aria-label={t('كتم', 'Mute')}><Icon name={muted || volume === 0 ? 'mute' : 'volume'} /></button>
              <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={(e) => setVol(Number(e.target.value))} style={{ width: 80 }} aria-label={t('الصوت', 'Volume')} />
            </>
          )}
          <span className="pl-time" data-testid="time">{fmtDuration(time)} / {fmtDuration(duration)}</span>
          <span className="spacer" />
          {nextEp && onNext && !sync && <button className="btn ghost icon" onClick={() => onNext({ season: nextEp.season, episode: nextEp.episode })} aria-label={t('التالي', 'Next')}><Icon name="next" /></button>}
          <button className={`btn ghost icon ${subOn ? 'on' : ''}`} onClick={() => setMenu(menu ? null : 'settings')} aria-label={t('الإعدادات', 'Settings')}><Icon name="cc" /></button>
          {'pictureInPictureEnabled' in document && env.surface !== 'discord' && <button className="btn ghost icon" onClick={() => void (document.pictureInPictureElement ? document.exitPictureInPicture() : videoRef.current?.requestPictureInPicture())} aria-label="PiP"><Icon name="pip" /></button>}
          <button className="btn ghost icon" onClick={() => void toggleFs()} aria-label={t('ملء الشاشة', 'Fullscreen')}><Icon name="full" /></button>
        </div>
      </div>

      {error && (
        <div className="pl-error">
          <div className="card">
            <h3>⚠️ {t('تعذّر التشغيل هنا', "Can't play here")}</h3>
            <p className="muted" style={{ lineHeight: 1.7 }}>{error}</p>
            {report?.externalPlaybackRequired && source?.externalUrl && <button className="btn" onClick={() => void openExternal(source.externalUrl!)}><Icon name="external" /> {t('افتح خارجيًا', 'Open externally')}</button>}
            <div className="row-flex" style={{ justifyContent: 'center', marginTop: 12 }}>
              <button className="btn" onClick={onBack}>{t('رجوع', 'Back')}</button>
              <Link to={`/title/${enc(titleId)}`} className="btn ghost">{t('تفاصيل العمل', 'Title details')}</Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SeekBar({ pct, bufPct, duration, onSeek }: { pct: number; bufPct: number; duration: number; onSeek: (s: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const posAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
  };
  const shown = drag ?? pct / 100;
  return (
    <div
      ref={ref}
      className="seek"
      role="slider"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round((pct / 100) * duration)}
      tabIndex={0}
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        setDrag(posAt(e.clientX));
      }}
      onPointerMove={(e) => {
        const p = posAt(e.clientX);
        setHover(p);
        if (drag != null) setDrag(p);
      }}
      onPointerUp={(e) => {
        if (drag != null) onSeek(posAt(e.clientX) * duration);
        setDrag(null);
      }}
      onPointerLeave={() => setHover(null)}
    >
      <div className="seek-track">
        <div className="seek-buf" style={{ width: `${bufPct}%` }} />
        <div className="seek-fill" style={{ width: `${shown * 100}%` }} />
        <div className="seek-thumb" style={{ left: `${shown * 100}%` }} />
      </div>
      {hover != null && duration > 0 && <div className="seek-tip" style={{ left: `${hover * 100}%` }}>{fmtDuration(hover * duration)}</div>}
    </div>
  );
}

function Countdown({ endsAt }: { endsAt: number }) {
  const [now, setNow] = useState(rt.serverNow());
  useEffect(() => {
    const iv = setInterval(() => setNow(rt.serverNow()), 100);
    return () => clearInterval(iv);
  }, []);
  const left = Math.ceil((endsAt - now) / 1000);
  if (left <= 0) return null;
  return <div className="countdown"><span key={left}>{left}</span></div>;
}

// ---------------------------------------------------------------------------
// Party room
// ---------------------------------------------------------------------------
interface ChatLine { id: string; name: string; text: string; sys?: boolean }

function PartyRoom({ partyId }: { partyId: string }) {
  const t = useT();
  const { me } = useSession();
  const [party, setParty] = useState<PartyView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chat, setChat] = useState<ChatLine[]>([]);
  const [reactions, setReactions] = useState<Array<{ id: number; emoji: string; left: number }>>([]);
  const [panel, setPanel] = useState(true);
  const rid = useRef(0);

  const sys = useCallback((text: string) => setChat((c) => [...c.slice(-150), { id: `s${Date.now()}${Math.random()}`, name: '', text, sys: true }]), []);

  useEffect(() => {
    if (!partyId) return;
    get<PartyView>(`/api/parties/${enc(partyId)}`)
      .then(setParty)
      .catch((e: Error) => setError(e.message));
    rt.start();
    rt.send({ t: 'party.join', partyId });
    const off = rt.on((m: ServerMessage) => {
      switch (m.t) {
        case 'party.state':
          if (m.party.id === partyId) setParty(m.party);
          break;
        case 'party.playback':
          if (m.partyId === partyId) setParty((p) => (p ? { ...p, playback: m.playback } : p));
          break;
        case 'party.chat':
          if (m.partyId === partyId) setChat((c) => [...c.slice(-150), { id: m.id, name: m.name, text: m.text }]);
          break;
        case 'party.reaction':
          if (m.partyId === partyId) {
            const id = ++rid.current;
            setReactions((r) => [...r.slice(-20), { id, emoji: m.emoji, left: 10 + Math.random() * 70 }]);
            setTimeout(() => setReactions((r) => r.filter((x) => x.id !== id)), 2700);
          }
          break;
        case 'party.readycheck':
          if (m.partyId === partyId) sys(t('🔔 فحص الجاهزية — اضغط "جاهز"', '🔔 Ready check — press "Ready"'));
          break;
        case 'party.ended':
          if (m.partyId === partyId) {
            toast(t('انتهت الجلسة', 'The party has ended'));
            navigate('/parties');
          }
          break;
        case 'party.kicked':
          if (m.partyId === partyId) {
            toast(t('تمت إزالتك من الجلسة', 'You were removed from the party'), 'error');
            navigate('/parties');
          }
          break;
        case 'error':
          if (m.ref?.startsWith('party.')) toast(m.message ?? m.code, 'error');
          break;
      }
    });
    return () => {
      off();
      rt.send({ t: 'party.leave', partyId });
    };
  }, [partyId, sys, t]);

  const myRole = party?.members.find((m) => m.userId === me?.id)?.role ?? 'member';
  const privileged = myRole === 'host' || myRole === 'cohost';
  const canControl = !!party && (privileged || party.mode === 'democracy' || party.memberControl);

  const sync: SyncBridge | undefined = useMemo(
    () =>
      party
        ? {
            playback: party.playback,
            canControl,
            send: (kind, position, rate) => rt.send({ t: 'party.control', partyId, kind, position, rate }),
            onSource: (has) => rt.send({ t: 'party.source', partyId, hasSource: has }),
            reactions,
            countdownEndsAt: party.countdownEndsAt,
          }
        : undefined,
    [party, canControl, partyId, reactions],
  );

  if (error) return <div className="auth-wrap"><div className="card auth-card"><p className="notice err">{error}</p><Link to="/parties" className="btn">{t('رجوع', 'Back')}</Link></div></div>;
  if (!party) return <div className="boot"><div className="boot-logo">NEXUS<span>+</span></div></div>;

  return (
    <div className={`player-page ${panel ? 'with-party' : ''}`}>
      {party.titleId ? (
        <VideoPlayer key={`${party.titleId}:${party.season}:${party.episode}`} titleId={party.titleId} season={party.season ?? 0} episode={party.episode ?? 0} partyId={partyId} sync={sync} onBack={() => navigate('/parties')} />
      ) : (
        <div className="player-stage" style={{ background: 'radial-gradient(ellipse at center, #15122b, #000)' }}>
          {reactions.map((r) => <span key={r.id} className="reaction-float" style={{ left: `${r.left}%` }}>{r.emoji}</span>)}
          {party.countdownEndsAt && <Countdown endsAt={party.countdownEndsAt} />}
          <div className="lobby">
            <button className="btn ghost" onClick={() => navigate('/parties')} style={{ position: 'absolute', top: 16, insetInlineStart: 16 }}><Icon name="back" /></button>
            <div style={{ fontSize: 60 }}>{party.matchId ? '⚽' : '🍿'}</div>
            <h1 className="h1">{party.name}</h1>
            {party.matchId ? (
              <p className="muted" style={{ lineHeight: 1.8 }}>
                {t('جلسة مباراة: كل شخص يشاهد البث الرسمي المتاح له، وهنا الدردشة والتفاعلات والعدّ التنازلي.', 'Match party: everyone watches their own official broadcast; chat, reactions and countdown live here.')}
                <br />
                <Link to={`/football/match/${enc(party.matchId)}`} className="btn sm" >{t('مركز المباراة', 'Match centre')}</Link>
              </p>
            ) : (
              <GroupPicks partyId={partyId} privileged={privileged} democracy={party.mode === 'democracy'} />
            )}
          </div>
        </div>
      )}
      {panel ? <PartyPanel party={party} chat={chat} myRole={myRole} onHide={() => setPanel(false)} /> : <button className="btn primary icon" style={{ position: 'fixed', top: 14, insetInlineEnd: 14, zIndex: 60 }} onClick={() => setPanel(true)} aria-label={t('الدردشة', 'Chat')}><Icon name="chat" /></button>}
    </div>
  );
}

function GroupPicks({ partyId, privileged, democracy }: { partyId: string; privileged: boolean; democracy: boolean }) {
  const t = useT();
  const [items, setItems] = useState<Array<{ title: { id: string; title: string; images: { poster?: string | null } }; matchPercent: number }> | null>(null);
  useEffect(() => {
    get<typeof items>(`/api/parties/${enc(partyId)}/recommendations`).then(setItems).catch(() => setItems([]));
  }, [partyId]);
  const choose = (id: string) => rt.send({ t: 'party.content', partyId, titleId: id });
  const startVote = () => items && rt.send({ t: 'party.vote.start', partyId, kind: 'pick_content', payload: {}, options: items.slice(0, 4).map((i) => ({ id: i.title.id, label: i.title.title })) });
  return (
    <div>
      <p className="muted">{t('اقتراحات للمجموعة (من ذوق الحاضرين بشكل مجمّع — لا يُكشف سجل أحد):', 'Picks for the group (aggregated taste of who is here — nobody’s history is revealed):')}</p>
      <div className="rail" style={{ justifyContent: 'center' }}>
        {items?.map((i) => (
          <button key={i.title.id} className="poster" style={{ background: 'none', border: 0, color: 'inherit' }} onClick={() => (privileged || democracy ? choose(i.title.id) : undefined)} disabled={!privileged && !democracy}>
            <div className="poster-img">{i.title.images.poster && <img src={i.title.images.poster} alt="" />}</div>
            <div className="poster-title">{i.title.title}</div>
            <div className="tiny" style={{ color: 'var(--green)' }}>{i.matchPercent}% {t('توافق', 'match')}</div>
          </button>
        ))}
      </div>
      {items && items.length > 1 && <button className="btn" style={{ marginTop: 14 }} onClick={startVote}>🗳️ {t('صوّتوا على الفيلم', 'Vote on what to watch')}</button>}
      {!privileged && !democracy && <p className="tiny dim">{t('المضيف يختار المحتوى.', 'The host picks the content.')}</p>}
    </div>
  );
}

function PartyPanel({ party, chat, myRole, onHide }: { party: PartyView; chat: ChatLine[]; myRole: string; onHide: () => void }) {
  const t = useT();
  const { me } = useSession();
  const [text, setText] = useState('');
  const [manage, setManage] = useState<string | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const privileged = myRole === 'host' || myRole === 'cohost';
  const isHost = myRole === 'host';
  const meMember = party.members.find((m) => m.userId === me?.id);
  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [chat.length]);
  const pid = party.id;
  const shareLink = `${location.origin}/join/${party.code}`;

  return (
    <aside className="party-panel" aria-label={t('لوحة الجلسة', 'Party panel')}>
      <div className="pp-head">
        <div className="row-flex">
          <b style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{party.name}</b>
          <span className="pill violet">{party.mode === 'host' ? `👑 ${t('مضيف', 'Host')}` : `🗳️ ${t('ديمقراطي', 'Democracy')}`}</span>
          <button className="btn sm icon ghost" onClick={onHide} aria-label={t('إخفاء', 'Hide')}><Icon name="x" /></button>
        </div>
        <div className="row-flex" style={{ marginTop: 10 }}>
          <button className={`btn sm ${meMember?.ready ? 'green' : ''}`} onClick={() => rt.send({ t: 'party.ready', partyId: pid, ready: !meMember?.ready })} data-testid="ready">{meMember?.ready ? `✓ ${t('جاهز', 'Ready')}` : t('جاهز؟', 'Ready?')}</button>
          {privileged && <button className="btn sm" onClick={() => rt.send({ t: 'party.readycheck', partyId: pid })}>{t('فحص الجاهزية', 'Ready check')}</button>}
          {privileged && <button className="btn sm" onClick={() => rt.send({ t: 'party.countdown', partyId: pid, seconds: 5 })}>⏱ 5</button>}
          <button className="btn sm ghost" onClick={() => { void navigator.clipboard?.writeText(shareLink).then(() => toast(t('تم نسخ رابط الدعوة', 'Invite link copied'), 'ok')); }} title={shareLink}><Icon name="share" /> {party.code}</button>
          {isHost && <button className="btn sm danger" onClick={() => confirm(t('إنهاء الجلسة للجميع؟', 'End the party for everyone?')) && rt.send({ t: 'party.end', partyId: pid })}>{t('إنهاء', 'End')}</button>}
        </div>
      </div>
      <div className="pp-members">
        {party.members.map((m) => (
          <button key={m.userId} className={`member ${m.ready ? 'ready' : ''} ${m.connected ? '' : 'off'}`} style={{ border: 0, color: 'inherit', cursor: isHost && m.userId !== me?.id ? 'pointer' : 'default' }} onClick={() => isHost && m.userId !== me?.id && setManage(manage === m.userId ? null : m.userId)} title={m.hasSource === false ? t('لا يملك مصدرًا متوافقًا', 'No compatible source') : ''}>
            <Avatar name={m.displayName} url={m.avatarUrl} size="sm" />
            <span>{m.displayName}</span>
            {m.role === 'host' && <span className="crown">👑</span>}
            {m.role === 'cohost' && <span className="crown">⭐</span>}
            {m.hasSource === false && <span>⚠️</span>}
          </button>
        ))}
      </div>
      {manage && isHost && (
        <div className="row-flex" style={{ padding: '8px 14px', borderBottom: '1px solid var(--line)' }}>
          <button className="btn sm" onClick={() => { rt.send({ t: 'party.transfer', partyId: pid, userId: manage }); setManage(null); }}>👑 {t('نقل الاستضافة', 'Make host')}</button>
          {(() => {
            const isCo = party.members.find((m) => m.userId === manage)?.role === 'cohost';
            return (
              <button className="btn sm" data-testid="toggle-cohost" onClick={() => { rt.send({ t: 'party.role', partyId: pid, userId: manage, role: isCo ? 'member' : 'cohost' }); setManage(null); }}>
                ⭐ {isCo ? t('إلغاء المشرف المساعد', 'Remove co-host') : t('مشرف مساعد', 'Make co-host')}
              </button>
            );
          })()}
          <button className="btn sm danger" onClick={() => { rt.send({ t: 'party.kick', partyId: pid, userId: manage }); setManage(null); }}>{t('إخراج', 'Remove')}</button>
        </div>
      )}
      {party.votes.map((v) => {
        const myVote = me ? v.votes[me.id] : undefined;
        const count = (opt: string) => Object.values(v.votes).filter((x) => x === opt).length;
        return (
          <div key={v.id} className="vote-card">
            <b>🗳️ {v.label}</b> <span className="tiny dim">({t('مطلوب', 'needs')} {v.needed})</span>
            <div className="row-flex" style={{ marginTop: 6 }}>
              {(v.options ?? [{ id: 'yes', label: t('نعم', 'Yes') }, { id: 'no', label: t('لا', 'No') }]).map((o) => (
                <button key={o.id} className={`btn sm ${myVote === o.id ? 'on' : ''}`} onClick={() => rt.send({ t: 'party.vote.cast', partyId: pid, voteId: v.id, option: o.id })}>{o.label} · {count(o.id)}</button>
              ))}
            </div>
          </div>
        );
      })}
      <div className="chat" ref={chatRef} aria-live="polite">
        {!party.chatEnabled && <div className="msg sys">{t('الدردشة معطلة في هذه الجلسة', 'Chat is disabled in this party')}</div>}
        {chat.length === 0 && party.chatEnabled && <div className="msg sys">{t('الرسائل مؤقتة ولا تُحفظ 💬', 'Messages are ephemeral and never stored 💬')}</div>}
        {chat.map((c) => <div key={c.id} className={`msg ${c.sys ? 'sys' : ''}`}>{!c.sys && <b>{c.name}</b>}{c.text}</div>)}
      </div>
      <div className="reactions">
        {ALLOWED_REACTIONS.map((e) => <button key={e} onClick={() => rt.send({ t: 'party.reaction', partyId: pid, emoji: e })} aria-label={e}>{e}</button>)}
      </div>
      {party.chatEnabled && (
        <form className="chat-form" onSubmit={(e) => { e.preventDefault(); if (!text.trim()) return; rt.send({ t: 'party.chat', partyId: pid, text: text.trim().slice(0, 500) }); setText(''); }}>
          <input className="input" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder={t('اكتب رسالة…', 'Say something…')} aria-label={t('رسالة', 'Message')} data-testid="chat-input" />
          <button className="btn primary icon" type="submit" aria-label={t('إرسال', 'Send')}><Icon name="chat" /></button>
        </form>
      )}
    </aside>
  );
}
