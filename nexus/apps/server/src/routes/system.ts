import type { FastifyInstance } from 'fastify';
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { TitleSummary } from '@nexus/shared';
import type { Ctx } from '../context.js';
import * as s from '../db/schema.js';
import { requireUser } from '../auth/guard.js';
import { notFound } from '../lib/errors.js';
import { demoPalette } from '../providers/metadata/demo.js';

const IMG_HOSTS: Record<string, string> = {
  tmdb: 'https://image.tmdb.org/t/p/',
  tvmaze: 'https://static.tvmaze.com/',
  fdcrests: 'https://crests.football-data.org/',
  apisports: 'https://media.api-sports.io/',
  discordcdn: 'https://cdn.discordapp.com/',
};

const imgCache = new Map<string, { body: Buffer; type: string; at: number }>();
const IMG_CACHE_MAX = 400;

export function resolveMediaPath(ctx: Ctx, rel: string): string | null {
  const root = path.resolve(ctx.cfg.MEDIA_DIR);
  if (!existsSync(root)) return null;
  const full = path.resolve(root, rel);
  if (!existsSync(full)) return null;
  const real = realpathSync(full);
  const realRoot = realpathSync(root);
  if (!real.startsWith(realRoot + path.sep)) return null; // path traversal / symlink escape
  return real;
}

const esc = (v: string) => v.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

function hashHue(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

export function artSvg(kind: 'poster' | 'backdrop' | 'crest', id: string, title: string, sub = ''): string {
  const pal = demoPalette(id);
  const hue = hashHue(id);
  const [c1, c2] = pal ?? [`hsl(${hue} 70% 22%)`, `hsl(${(hue + 50) % 360} 80% 55%)`];
  if (kind === 'crest') {
    const initials = esc(title.split(/\s+/).map((w) => w[0]).join('').slice(0, 3).toUpperCase());
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><path d="M60 6 L108 24 V62 C108 88 86 106 60 114 C34 106 12 88 12 62 V24 Z" fill="url(#g)" stroke="rgba(255,255,255,.5)" stroke-width="3"/><text x="60" y="72" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="800" font-size="30" fill="#fff">${initials}</text></svg>`;
  }
  const [w, h] = kind === 'poster' ? [500, 750] : [1280, 720];
  const lines = esc(title).split(/\s+/).reduce<string[]>((acc, word) => {
    const last = acc[acc.length - 1];
    if (last && (last + ' ' + word).length <= (kind === 'poster' ? 14 : 26)) acc[acc.length - 1] = `${last} ${word}`;
    else acc.push(word);
    return acc;
  }, []).slice(0, 4);
  const fs = kind === 'poster' ? 58 : 76;
  const y0 = kind === 'poster' ? h * 0.62 : h * 0.6;
  const text = lines.map((l, i) => `<text x="${kind === 'poster' ? 40 : 80}" y="${y0 + i * fs * 1.08}" font-family="system-ui,sans-serif" font-weight="800" font-size="${fs}" fill="#fff">${l}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient><radialGradient id="r" cx="0.75" cy="0.2" r="0.8"><stop offset="0" stop-color="rgba(255,255,255,.35)"/><stop offset="1" stop-color="rgba(255,255,255,0)"/></radialGradient><linearGradient id="v" x1="0" y1="0" x2="0" y2="1"><stop offset=".35" stop-color="rgba(0,0,0,0)"/><stop offset="1" stop-color="rgba(0,0,0,.75)"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><circle cx="${w * 0.78}" cy="${h * 0.22}" r="${w * 0.35}" fill="url(#r)"/><rect width="${w}" height="${h}" fill="url(#v)"/>${text}<text x="${kind === 'poster' ? 40 : 80}" y="${h - 40}" font-family="system-ui,sans-serif" font-size="${kind === 'poster' ? 24 : 28}" fill="rgba(255,255,255,.75)">${esc(sub)}</text></svg>`;
}

function srtToVtt(srt: string): string {
  return 'WEBVTT\n\n' + srt.replace(/\r/g, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}

export function systemRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/health', async (_req, reply) => {
    let db = false;
    try {
      await ctx.database.pool.query('select 1');
      db = true;
    } catch {
      db = false;
    }
    reply.code(db ? 200 : 503);
    return { ok: db, db, uptime: Math.round(process.uptime()), level: ctx.monitor.level };
  });

  /** Client bootstrap config (no secrets). */
  app.get('/api/config', async () => ({
    name: 'NEXUS+',
    mode: ctx.cfg.NEXUS_MODE,
    discordClientId: ctx.cfg.DISCORD_CLIENT_ID ?? null,
    activityUrlMappings: (process.env.ACTIVITY_URL_MAPPINGS ?? '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const [prefix, target] = p.split('=');
        return { prefix: prefix!, target: target! };
      })
      .filter((m) => m.prefix?.startsWith('/') && m.target),
    vapidPublicKey: ctx.webpush.publicKey,
    attributions: ctx.providers.attributions(),
    demoContent: ctx.cfg.demoContent,
    devLogin: ctx.cfg.devLogin,
  }));

  app.get('/api/status', async (req) => {
    requireUser(req);
    return {
      server: { level: ctx.monitor.level, uptimeSec: Math.round(process.uptime()) },
      bot: { connected: ctx.discord.ready(), enabled: ctx.discord.enabled },
      activity: { configured: ctx.cfg.discordOAuth },
      providers: ctx.providers.status().map((p) => ({ id: p.id, name: p.name, kind: p.kind, state: p.state, demo: p.demo, description: p.description, lastCheckAt: p.lastCheckAt })),
    };
  });

  app.get('/api/art/:kind/:file', async (req, reply) => {
    const { kind, file } = req.params as { kind: string; file: string };
    if (kind !== 'poster' && kind !== 'backdrop' && kind !== 'crest') throw notFound('art');
    const id = decodeURIComponent(file.replace(/\.svg$/, '')).slice(0, 160);
    let title = id;
    let sub = '';
    if (kind !== 'crest') {
      const row = await ctx.db.query.titles.findFirst({ where: eq(s.titles.id, id) });
      const t = row?.summary as TitleSummary | undefined;
      title = t?.originalTitle ?? t?.title ?? id.split(':').pop()!.replace(/-/g, ' ');
      sub = t?.year ? `${t.year}${t.demo ? ' · Open Movie' : ''}` : '';
    } else {
      title = id.split(':').pop()!.replace(/-/g, ' ');
    }
    reply.header('cache-control', 'public, max-age=86400').type('image/svg+xml');
    return artSvg(kind, id, title, sub);
  });

  /** Same-origin image proxy for allow-listed CDNs (works inside Discord's CSP; not an open proxy). */
  app.get('/api/img/:host/*', async (req, reply) => {
    const { host } = req.params as { host: string; '*': string };
    const rest = (req.params as Record<string, string>)['*'] ?? '';
    const base = IMG_HOSTS[host];
    if (!base || !/^[A-Za-z0-9/_.\-]+$/.test(rest) || rest.includes('..') || rest.length > 300) throw notFound('image');
    const qs = host === 'discordcdn' ? '?size=128' : '';
    const key = `${host}/${rest}`;
    const hit = imgCache.get(key);
    if (hit) {
      reply.header('cache-control', 'public, max-age=604800, immutable').type(hit.type);
      return reply.send(hit.body);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(`${base}${rest}${qs}`, { signal: ctrl.signal, redirect: 'error' });
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !type.startsWith('image/')) throw notFound('image');
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > 5_000_000) throw notFound('image');
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length > 5_000_000) throw notFound('image');
      imgCache.set(key, { body, type, at: Date.now() });
      if (imgCache.size > IMG_CACHE_MAX) imgCache.delete(imgCache.keys().next().value!);
      reply.header('cache-control', 'public, max-age=604800, immutable').type(type);
      return reply.send(body);
    } catch {
      throw notFound('image');
    } finally {
      clearTimeout(timer);
    }
  });

  // ---------- Personal library streaming (HTTP range, no transcoding) ----------

  app.get('/api/media/:id/stream', async (req, reply) => {
    requireUser(req);
    const item = await ctx.db.query.mediaItems.findFirst({ where: eq(s.mediaItems.id, (req.params as { id: string }).id) });
    if (!item) throw notFound('media');
    const file = resolveMediaPath(ctx, item.path);
    if (!file) throw notFound('file');
    const size = statSync(file).size;
    const type = file.endsWith('.webm') ? 'video/webm' : file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4';
    const range = req.headers.range;
    reply.header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=3600').type(type);
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      const start = m?.[1] ? Number(m[1]) : 0;
      const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : Math.min(start + 8 * 1024 * 1024 - 1, size - 1);
      if (start >= size || end < start) {
        reply.code(416).header('content-range', `bytes */${size}`);
        return reply.send();
      }
      reply.code(206).header('content-range', `bytes ${start}-${end}/${size}`).header('content-length', end - start + 1);
      return reply.send(createReadStream(file, { start, end }));
    }
    reply.header('content-length', size);
    return reply.send(createReadStream(file));
  });

  app.get('/api/media/:id/subtitles/:idx', async (req, reply) => {
    requireUser(req);
    const { id, idx } = req.params as { id: string; idx: string };
    const item = await ctx.db.query.mediaItems.findFirst({ where: eq(s.mediaItems.id, id) });
    const sub = (item?.subtitles as Array<{ file: string; format: 'vtt' | 'srt' }> | undefined)?.[Number(idx)];
    if (!sub) throw notFound('subtitle');
    const file = resolveMediaPath(ctx, sub.file);
    if (!file) throw notFound('file');
    const text = await readFile(file, 'utf8');
    reply.type('text/vtt; charset=utf-8');
    return sub.format === 'srt' ? srtToVtt(text) : text;
  });
}
