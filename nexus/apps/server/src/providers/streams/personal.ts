import { and, eq } from 'drizzle-orm';
import type { StreamSource } from '@nexus/shared';
import type { DB } from '../../db/client.js';
import { mediaItems, userAddons, userProviderCredentials } from '../../db/schema.js';
import type { SecretBox } from '../../lib/crypto.js';
import { fetchJson } from '../../lib/http.js';
import type { StreamContext, StreamProvider } from '../types.js';

/**
 * Personal Media Library — files the platform owner is licensed to host
 * (home videos, purchased DRM-free files, CC content), stored in MEDIA_DIR and
 * served with HTTP range requests. No transcoding (Media Production Mode).
 */
export class PersonalLibraryProvider implements StreamProvider {
  readonly id = 'personal-library';
  readonly name = 'Personal Media Library';
  readonly kind = 'stream' as const;
  readonly description = {
    ar: 'ملفات فيديو مرخصة يرفعها المالك على الخادم (بدون تحويل ترميز).',
    en: 'Licensed video files hosted on the server (no transcoding).',
  };
  readonly requiresKey = false;
  readonly personal = false;
  private index = new Set<string>();

  constructor(private readonly db: DB, private readonly enabled: boolean) {}

  configured() {
    return this.enabled;
  }
  async healthCheck() {
    await this.refreshIndex();
  }
  async refreshIndex() {
    const rows = await this.db.select({ titleId: mediaItems.titleId }).from(mediaItems);
    this.index = new Set(rows.map((r) => r.titleId));
  }
  knownPlayable(titleId: string) {
    return this.index.has(titleId);
  }

  async streams(ctx: StreamContext): Promise<StreamSource[]> {
    const rows = await this.db
      .select()
      .from(mediaItems)
      .where(and(eq(mediaItems.titleId, ctx.title.id), eq(mediaItems.season, ctx.season), eq(mediaItems.episode, ctx.episode)));
    return rows.map((r) => ({
      id: `lib:${r.id}`,
      providerId: this.id,
      label: `${(r.container ?? 'file').toUpperCase()} · Library`,
      url: `/api/media/${r.id}/stream`,
      container: r.container ?? undefined,
      videoCodec: r.videoCodec ?? undefined,
      audioCodec: r.audioCodec ?? undefined,
      subtitles: ((r.subtitles as Array<{ lang: string; label: string; file: string; format: 'vtt' | 'srt' }>) ?? []).map((s, i) => ({
        id: `${r.id}:${i}`,
        lang: s.lang,
        label: s.label,
        url: `/api/media/${r.id}/subtitles/${i}`,
        format: s.format,
      })),
      license: r.license,
    }));
  }
}

interface StremioStream {
  url?: string;
  ytId?: string;
  infoHash?: string;
  externalUrl?: string;
  name?: string;
  title?: string;
  description?: string;
  behaviorHints?: { notWebReady?: boolean; bingeGroup?: string };
  subtitles?: Array<{ id?: string; url: string; lang: string }>;
}

/**
 * Compatible Stremio addons — configured *per user* (each user adds their own
 * addon manifest URL; NEXUS+ ships with none). Only web-ready HTTPS streams
 * are played in-app; torrent (infoHash) streams are surfaced as
 * "external player required" and never fetched by the server.
 */
export class StremioAddonProvider implements StreamProvider {
  readonly id = 'stremio-addons';
  readonly name = 'Stremio-compatible addons';
  readonly kind = 'stream' as const;
  readonly description = {
    ar: 'إضافات متوافقة مع بروتوكول Stremio يضيفها كل مستخدم لنفسه. المسؤولية على المستخدم في استخدام مصادر مصرح بها.',
    en: 'Stremio-protocol addons each user adds for themselves. Users are responsible for using authorised sources.',
  };
  readonly requiresKey = false;
  readonly personal = true;
  readonly license = 'Addon protocol: stremio-addon-sdk (MIT)';

  constructor(private readonly db: DB, private readonly box: SecretBox) {}
  configured() {
    return true;
  }
  async healthCheck() {}

  async streams(ctx: StreamContext): Promise<StreamSource[]> {
    if (!ctx.imdbId) return [];
    const addons = await this.db
      .select()
      .from(userAddons)
      .where(and(eq(userAddons.userId, ctx.userId), eq(userAddons.enabled, true)));
    const type = ctx.title.kind === 'movie' ? 'movie' : 'series';
    const videoId = type === 'movie' ? ctx.imdbId : `${ctx.imdbId}:${ctx.season || 1}:${ctx.episode || 1}`;
    const out: StreamSource[] = [];
    await Promise.all(
      addons
        .filter((a) => a.resources.includes('stream'))
        .map(async (a) => {
          try {
            const manifest = this.box.open(a.manifestUrl);
            const base = manifest.replace(/\/manifest\.json(\?.*)?$/, '');
            const res = await fetchJson<{ streams?: StremioStream[] }>(`${base}/stream/${type}/${encodeURIComponent(videoId)}.json`, {
              untrusted: true,
              timeoutMs: 8000,
              maxBytes: 2_000_000,
            });
            for (const [i, s] of (res.streams ?? []).slice(0, 25).entries()) {
              const label = [s.name, s.title ?? s.description].filter(Boolean).join(' · ').slice(0, 140) || a.name;
              const subtitles = (s.subtitles ?? [])
                .filter((x) => /^https:\/\//.test(x.url))
                .slice(0, 20)
                .map((x, j) => ({ id: x.id ?? `${i}:${j}`, lang: x.lang, label: x.lang, url: x.url, format: (x.url.toLowerCase().includes('.vtt') ? 'vtt' : 'srt') as 'vtt' | 'srt' }));
              if (s.url && /^https?:\/\//.test(s.url)) {
                out.push({
                  id: `addon:${a.id}:${i}`,
                  providerId: this.id,
                  label,
                  url: s.url,
                  externalOnly: s.behaviorHints?.notWebReady === true,
                  subtitles,
                  personal: true,
                });
              } else if (s.infoHash || s.externalUrl || s.ytId) {
                out.push({
                  id: `addon:${a.id}:${i}`,
                  providerId: this.id,
                  label,
                  externalUrl: s.externalUrl && /^https:\/\//.test(s.externalUrl) ? s.externalUrl : `stremio:///detail/${type}/${ctx.imdbId}`,
                  externalOnly: true,
                  subtitles: [],
                  personal: true,
                });
              }
            }
          } catch {
            /* a broken addon never breaks the page */
          }
        }),
    );
    return out;
  }
}

interface RdDownload {
  id: string;
  filename: string;
  mimeType?: string;
  filesize?: number;
  download: string;
  streamable?: number;
  generated?: string;
}

/**
 * Real-Debrid — strictly personal and optional. A user stores their OWN API
 * token (encrypted at rest, never sent back to any client). The server only
 * lists that user's own downloads; the browser streams directly from RD, so
 * links are never shared with other members or proxied by the VPS.
 */
export class RealDebridProvider implements StreamProvider {
  readonly id = 'real-debrid';
  readonly name = 'Real-Debrid (personal)';
  readonly kind = 'stream' as const;
  readonly description = {
    ar: 'تكامل اختياري وشخصي: يستخدم كل عضو حسابه الخاص فقط، ولا تتم مشاركة الروابط أو الحساب.',
    en: 'Optional & personal: each member uses only their own account; links are never shared.',
  };
  readonly requiresKey = false;
  readonly personal = true;

  constructor(private readonly db: DB, private readonly box: SecretBox) {}
  configured() {
    return true;
  }
  async healthCheck() {}

  async token(userId: string): Promise<string | null> {
    const row = await this.db.query.userProviderCredentials.findFirst({
      where: and(eq(userProviderCredentials.userId, userId), eq(userProviderCredentials.provider, this.id)),
    });
    return row ? this.box.open(row.secret) : null;
  }

  async verify(token: string): Promise<{ username: string; type: string; expiration?: string }> {
    return fetchJson('https://api.real-debrid.com/rest/1.0/user', { headers: { authorization: `Bearer ${token}` }, timeoutMs: 8000 });
  }

  async downloads(userId: string): Promise<RdDownload[]> {
    const token = await this.token(userId);
    if (!token) return [];
    return fetchJson<RdDownload[]>('https://api.real-debrid.com/rest/1.0/downloads?limit=100', {
      headers: { authorization: `Bearer ${token}` },
      timeoutMs: 8000,
    });
  }

  async streams(ctx: StreamContext): Promise<StreamSource[]> {
    const list = await this.downloads(ctx.userId).catch(() => []);
    if (list.length === 0) return [];
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const title = norm(ctx.title.originalTitle ?? ctx.title.title);
    const epTag = ctx.season ? `s${String(ctx.season).padStart(2, '0')}e${String(ctx.episode).padStart(2, '0')}` : null;
    return list
      .filter((d) => {
        const f = norm(d.filename);
        if (!title || !f.includes(title)) return false;
        if (epTag && !f.replace(/ /g, '').includes(epTag)) return false;
        if (!epTag && ctx.title.year && !f.includes(String(ctx.title.year))) return false;
        return true;
      })
      .slice(0, 10)
      .map((d) => ({
        id: `rd:${d.id}`,
        providerId: this.id,
        label: d.filename,
        url: d.download,
        mimeType: d.mimeType,
        subtitles: [],
        personal: true,
      }));
  }
}
