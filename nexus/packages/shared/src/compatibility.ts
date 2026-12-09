/**
 * Media Compatibility Engine — decides, *before* playback, whether a source
 * can be played directly in this runtime (browser / Discord Activity), and
 * explains why not otherwise. Capability probing is done by the client
 * (MediaSource.isTypeSupported / canPlayType) and fed in here.
 */

export type Container = 'hls' | 'dash' | 'mp4' | 'webm' | 'mkv' | 'avi' | 'ts' | 'unknown';
export type SubtitleFormat = 'vtt' | 'srt' | 'ass' | 'ssa' | 'pgs' | 'unknown';

export interface MediaSourceInfo {
  url?: string;
  container?: Container;
  mimeType?: string;
  videoCodec?: string; // e.g. avc1.640028, hvc1, av01, vp9
  audioCodec?: string; // e.g. mp4a.40.2, ac-3, ec-3, opus, dts, truehd
  drm?: boolean;
  /** Source declares it needs a native/external player (Stremio notWebReady, torrents…). */
  externalOnly?: boolean;
  /** Host is reachable from the runtime (Discord Activity needs a URL mapping). */
  hostAllowed?: boolean;
  subtitles?: SubtitleFormat[];
  qualities?: number[]; // heights
}

export interface RuntimeCapabilities {
  runtime: 'browser' | 'discord-activity' | 'pwa';
  mse: boolean;
  nativeHls: boolean;
  canPlay: (mime: string) => boolean;
}

export type ReasonCode =
  | 'drm_not_supported'
  | 'external_player_required'
  | 'container_not_supported'
  | 'video_codec_not_supported'
  | 'audio_codec_not_supported'
  | 'host_not_mapped'
  | 'no_url'
  | 'mse_unavailable';

export interface CompatibilityReport {
  playable: boolean;
  engine: 'native' | 'hls.js' | 'dash.js' | 'none';
  reasons: ReasonCode[];
  warnings: string[];
  subtitles: { format: SubtitleFormat; supported: boolean; convert: boolean }[];
  qualities: number[];
  externalPlaybackRequired: boolean;
}

export function detectContainer(url: string | undefined, mime?: string): Container {
  const m = (mime ?? '').toLowerCase();
  if (m.includes('mpegurl')) return 'hls';
  if (m.includes('dash+xml')) return 'dash';
  if (m.includes('mp4')) return 'mp4';
  if (m.includes('webm')) return 'webm';
  if (m.includes('matroska')) return 'mkv';
  if (!url) return 'unknown';
  const path = url.split(/[?#]/)[0]!.toLowerCase();
  if (path.endsWith('.m3u8')) return 'hls';
  if (path.endsWith('.mpd')) return 'dash';
  if (path.endsWith('.mp4') || path.endsWith('.m4v') || path.endsWith('.mov')) return 'mp4';
  if (path.endsWith('.webm')) return 'webm';
  if (path.endsWith('.mkv')) return 'mkv';
  if (path.endsWith('.avi')) return 'avi';
  if (path.endsWith('.ts')) return 'ts';
  return 'unknown';
}

const VIDEO_PROBE: Record<string, string> = {
  avc: 'video/mp4; codecs="avc1.42E01E"',
  hevc: 'video/mp4; codecs="hvc1.1.6.L93.B0"',
  av1: 'video/mp4; codecs="av01.0.05M.08"',
  vp9: 'video/webm; codecs="vp9"',
};
const AUDIO_PROBE: Record<string, string> = {
  aac: 'audio/mp4; codecs="mp4a.40.2"',
  ac3: 'audio/mp4; codecs="ac-3"',
  eac3: 'audio/mp4; codecs="ec-3"',
  opus: 'audio/webm; codecs="opus"',
  mp3: 'audio/mpeg',
};

export function normalizeVideoCodec(c?: string): string | undefined {
  if (!c) return undefined;
  const v = c.toLowerCase();
  if (v.startsWith('avc') || v === 'h264') return 'avc';
  if (v.startsWith('hvc') || v.startsWith('hev') || v === 'h265' || v === 'hevc') return 'hevc';
  if (v.startsWith('av01') || v === 'av1') return 'av1';
  if (v.startsWith('vp09') || v === 'vp9') return 'vp9';
  return v;
}

export function normalizeAudioCodec(c?: string): string | undefined {
  if (!c) return undefined;
  const a = c.toLowerCase();
  if (a.startsWith('mp4a') || a === 'aac') return 'aac';
  if (a === 'ac-3' || a === 'ac3') return 'ac3';
  if (a === 'ec-3' || a === 'eac3') return 'eac3';
  if (a === 'opus') return 'opus';
  if (a === 'mp3') return 'mp3';
  if (a.includes('dts')) return 'dts';
  if (a.includes('truehd')) return 'truehd';
  return a;
}

export function checkCompatibility(src: MediaSourceInfo, caps: RuntimeCapabilities): CompatibilityReport {
  const reasons: ReasonCode[] = [];
  const warnings: string[] = [];
  const container = src.container ?? detectContainer(src.url, src.mimeType);
  let engine: CompatibilityReport['engine'] = 'none';

  if (!src.url) reasons.push('no_url');
  if (src.drm) reasons.push('drm_not_supported');
  if (src.externalOnly) reasons.push('external_player_required');
  if (caps.runtime === 'discord-activity' && src.hostAllowed === false) reasons.push('host_not_mapped');

  switch (container) {
    case 'hls':
      if (caps.mse) engine = 'hls.js';
      else if (caps.nativeHls) engine = 'native';
      else reasons.push('mse_unavailable');
      break;
    case 'dash':
      if (caps.mse) engine = 'dash.js';
      else reasons.push('mse_unavailable');
      break;
    case 'mp4':
      engine = caps.canPlay('video/mp4') ? 'native' : 'none';
      if (engine === 'none') reasons.push('container_not_supported');
      break;
    case 'webm':
      engine = caps.canPlay('video/webm') ? 'native' : 'none';
      if (engine === 'none') reasons.push('container_not_supported');
      break;
    case 'unknown':
      engine = 'native';
      warnings.push('unknown_container_trying_native');
      break;
    default:
      reasons.push('container_not_supported');
  }

  const v = normalizeVideoCodec(src.videoCodec);
  if (v) {
    const probe = VIDEO_PROBE[v];
    if (!probe || !caps.canPlay(probe)) reasons.push('video_codec_not_supported');
  }
  const a = normalizeAudioCodec(src.audioCodec);
  if (a) {
    const probe = AUDIO_PROBE[a];
    if (!probe || !caps.canPlay(probe)) reasons.push('audio_codec_not_supported');
  }

  const subtitles = (src.subtitles ?? []).map((format) => {
    if (format === 'vtt') return { format, supported: true, convert: false };
    if (format === 'srt') return { format, supported: true, convert: true };
    return { format, supported: false, convert: false };
  });
  if (subtitles.some((s) => !s.supported)) warnings.push('some_subtitles_unsupported');

  const playable = reasons.length === 0;
  return {
    playable,
    engine: playable ? engine : 'none',
    reasons,
    warnings,
    subtitles,
    qualities: [...(src.qualities ?? [])].sort((x, y) => y - x),
    externalPlaybackRequired: reasons.includes('external_player_required') || reasons.includes('drm_not_supported'),
  };
}

export const REASON_TEXT: Record<ReasonCode, { ar: string; en: string }> = {
  drm_not_supported: { ar: 'المصدر محمي بنظام DRM ولا يمكن تشغيله هنا. استخدم التطبيق الرسمي للمنصة.', en: 'This source is DRM-protected. Use the official platform app.' },
  external_player_required: { ar: 'هذا المصدر يحتاج مشغلًا خارجيًا (مثل تطبيق Stremio) ولا يعمل داخل المتصفح.', en: 'This source needs an external player (e.g. the Stremio app).' },
  container_not_supported: { ar: 'صيغة الملف غير مدعومة في هذا المتصفح (مثل MKV أو AVI).', en: 'This file container is not supported by this browser (e.g. MKV/AVI).' },
  video_codec_not_supported: { ar: 'ترميز الفيديو غير مدعوم على هذا الجهاز (مثل HEVC في بعض المتصفحات).', en: 'The video codec is not supported on this device (e.g. HEVC).' },
  audio_codec_not_supported: { ar: 'ترميز الصوت غير مدعوم (مثل DTS أو TrueHD أو AC-3).', en: 'The audio codec is not supported (e.g. DTS, TrueHD, AC-3).' },
  host_not_mapped: { ar: 'Discord يمنع تحميل هذا المصدر داخل النشاط. افتح المنصة في المتصفح للمشاهدة.', en: 'Discord blocks this host inside the Activity. Open the web app to watch.' },
  no_url: { ar: 'لا يوجد رابط تشغيل لهذا المصدر.', en: 'This source has no playable URL.' },
  mse_unavailable: { ar: 'المتصفح لا يدعم البث التكيفي (MSE).', en: 'This browser lacks Media Source Extensions.' },
};
