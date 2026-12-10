import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { localDate, progressSchema, type HomeSection, type Kind, type TitleSummary } from '@nexus/shared';
import type { Ctx } from '../context.js';
import * as s from '../db/schema.js';
import { parse, requireUser } from '../auth/guard.js';
import { badRequest } from '../lib/errors.js';
import type { ListName } from '../services/library.js';
import { redactMatch, spoilerFor } from '../services/football.js';

const kindSchema = z.enum(['movie', 'series', 'anime']).optional();

export function catalogRoutes(app: FastifyInstance, ctx: Ctx) {
  const decorate = (items: TitleSummary[]) => items.map((t) => ({ ...t, availability: ctx.catalog.quickAvailability(t) }));

  /** One call renders the whole personalised home page, skipping hidden sections. */
  app.get('/api/home', async (req) => {
    const u = requireUser(req);
    const prefs = await ctx.users.getPreferences(u.id);
    const locale = prefs.locale;
    const hidden = new Set(prefs.homeLayout.hidden);
    const order = prefs.homeLayout.order.filter((s2) => !hidden.has(s2));
    const want = (s2: HomeSection) => order.includes(s2);
    const sections: Record<string, unknown> = {};
    const tasks: Array<Promise<void>> = [];
    const row = (key: HomeSection, p: Promise<{ items: TitleSummary[]; stale: boolean; emptyReason?: string }>) =>
      tasks.push(p.then((r) => void (sections[key] = { items: decorate(r.items.slice(0, 20)), stale: r.stale, emptyReason: r.emptyReason })));

    if (want('featured') || want('trending')) row('trending', ctx.catalog.row('trending', { locale }));
    if (want('popular_movies')) row('popular_movies', ctx.catalog.row('popular', { kind: 'movie', locale }));
    if (want('popular_series')) row('popular_series', ctx.catalog.row('popular', { kind: 'series', locale }));
    if (want('latest')) row('latest', ctx.catalog.row('latest', { kind: 'movie', locale }));
    if (want('upcoming')) row('upcoming', ctx.catalog.row('upcoming', { kind: 'movie', locale }));
    if (want('new_episodes')) row('new_episodes', ctx.catalog.row('new_episodes', { kind: 'series', locale }));
    if (want('top_rated')) row('top_rated', ctx.catalog.row('top_rated', { kind: 'movie', locale }));
    if (want('anime')) row('anime', ctx.catalog.row('anime', { locale }));
    if (want('arabic')) row('arabic', ctx.catalog.row('arabic', { locale }));
    if (want('continue')) tasks.push(ctx.library.continueWatching(u.id).then((r) => void (sections.continue = r.map((p) => ({ titleId: p.titleId, season: p.season, episode: p.episode, position: p.position, duration: p.duration, snapshot: p.snapshot, updatedAt: p.updatedAt })))));
    if (want('watchlist')) tasks.push(ctx.library.list(u.id, 'watchlist', 20).then((r) => void (sections.watchlist = r.map((x) => x.snapshot).filter(Boolean))));
    if (want('recommended') || want('hidden_gems')) tasks.push(ctx.recs.forUser(u.id, locale).then((r) => void ((sections.recommended = decorate(r.recommended)), (sections.hidden_gems = decorate(r.hiddenGems)))));
    if (want('because_you_watched')) tasks.push(ctx.recs.becauseYouWatched(u.id, locale).then((r) => void (sections.because_you_watched = r ? { seed: r.seed, items: decorate(r.items) } : null)));
    if (want('football_today') || want('live_matches')) {
      tasks.push(
        ctx.football.day(localDate(new Date(ctx.now()), prefs.timezone), prefs.timezone).then((d) => {
          const matches = d.matches.map((m) => (spoilerFor(prefs, m.id, ctx.now()) ? { ...redactMatch(m), spoilerHidden: true } : m));
          sections.football_today = { matches: matches.slice(0, 20), updatedAt: d.updatedAt, stale: d.stale, emptyReason: d.emptyReason };
          sections.live_matches = matches.filter((m) => m.status === 'live' || m.status === 'half_time');
        }),
      );
    }
    if (want('upcoming_parties')) tasks.push(ctx.parties.listFor(u.id).then((r) => void (sections.upcoming_parties = r.slice(0, 12))));
    if (want('friends_watching') && prefs.privacy.showActivity) tasks.push(ctx.parties.friendsWatching(u.id, async (uid) => (await ctx.users.getPreferences(uid)).privacy).then((r) => void (sections.friends_watching = r)));

    await Promise.allSettled(tasks);
    const trending = (sections.trending as { items: TitleSummary[] } | undefined)?.items ?? [];
    sections.featured = trending.filter((t) => t.images.backdrop).slice(0, 6);
    return { order, sections, attributions: ctx.providers.attributions() };
  });

  app.get('/api/rows/:list', async (req) => {
    const u = requireUser(req);
    const { list } = req.params as { list: string };
    const q = parse(z.object({ kind: kindSchema, page: z.coerce.number().int().min(1).max(50).default(1), genre: z.string().max(40).optional(), year: z.coerce.number().int().min(1900).max(2100).optional(), language: z.string().max(5).optional(), sort: z.enum(['popularity', 'rating', 'year']).optional() }), req.query);
    const allowed = ['trending', 'popular', 'top_rated', 'upcoming', 'latest', 'new_episodes', 'arabic', 'anime'] as const;
    if (!(allowed as readonly string[]).includes(list)) throw badRequest('unknown list');
    const prefs = await ctx.users.getPreferences(u.id);
    const r = await ctx.catalog.row(list as (typeof allowed)[number], { ...q, locale: prefs.locale });
    return { ...r, items: decorate(r.items) };
  });

  app.get('/api/genres', async () => ctx.catalog.genres());

  app.get('/api/titles/:id', async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    const prefs = await ctx.users.getPreferences(u.id);
    const d = await ctx.catalog.detail(id, prefs.locale);
    const [state, progress] = await Promise.all([ctx.library.state(u.id, id), ctx.library.getProgress(u.id, id)]);
    return { title: { ...d, similar: decorate(d.similar) }, state, progress: progress.map((p) => ({ season: p.season, episode: p.episode, position: p.position, duration: p.duration, completed: p.completed, updatedAt: p.updatedAt })) };
  });

  app.get('/api/titles/:id/season/:n', async (req) => {
    const u = requireUser(req);
    const { id, n } = req.params as { id: string; n: string };
    const season = Number(n);
    if (!Number.isInteger(season) || season < 0 || season > 500) throw badRequest('bad season');
    const prefs = await ctx.users.getPreferences(u.id);
    const [episodes, progress] = await Promise.all([ctx.catalog.season(id, season, prefs.locale), ctx.library.getProgress(u.id, id)]);
    return episodes.map((e) => {
      const p = progress.find((x) => x.season === e.season && x.episode === e.episode);
      return { ...e, progress: p ? { position: p.position, duration: p.duration, completed: p.completed } : null };
    });
  });

  /** Authorised sources for the *current user only* + availability classification. */
  app.get('/api/titles/:id/sources', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    const q = parse(z.object({ s: z.coerce.number().int().min(0).default(0), e: z.coerce.number().int().min(0).default(0) }), req.query);
    const prefs = await ctx.users.getPreferences(u.id);
    const d = await ctx.catalog.detail(id, prefs.locale);
    const { sources, errors } = await ctx.catalog.streams(u.id, d, q.s, q.e);
    return { availability: ctx.catalog.availability(d, sources), sources, watchProviders: d.watchProviders, providerErrors: errors.length };
  });

  // ---------- search ----------

  app.get('/api/search', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const u = requireUser(req);
    const q = parse(z.object({ q: z.string().min(1).max(100), kind: kindSchema, scope: z.enum(['all', 'titles', 'football']).default('all') }), req.query);
    const prefs = await ctx.users.getPreferences(u.id);
    const [titles, teams] = await Promise.all([
      q.scope === 'football' ? Promise.resolve({ titles: [], people: [], stale: false }) : ctx.catalog.search(q.q, { locale: prefs.locale, kind: q.kind as Kind | undefined }),
      q.scope === 'titles' ? Promise.resolve([]) : ctx.football.searchTeams(q.q).catch(() => []),
    ]);
    if (prefs.privacy.searchHistoryEnabled && q.q.trim().length >= 2) {
      await ctx.db.insert(s.searchHistory).values({ userId: u.id, query: q.q.trim().slice(0, 100) });
    }
    return { titles: decorate(titles.titles), people: titles.people, teams, stale: titles.stale };
  });

  app.get('/api/search/suggest', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const u = requireUser(req);
    const { q } = parse(z.object({ q: z.string().min(1).max(60) }), req.query);
    const prefs = await ctx.users.getPreferences(u.id);
    const res = await ctx.catalog.search(q, { locale: prefs.locale });
    return res.titles.slice(0, 8).map((t) => ({ id: t.id, title: t.title, year: t.year, kind: t.kind, poster: t.images.poster }));
  });

  app.get('/api/search/recent', async (req) => {
    const u = requireUser(req);
    const rows = await ctx.db.select({ query: s.searchHistory.query }).from(s.searchHistory).where(eq(s.searchHistory.userId, u.id)).orderBy(desc(s.searchHistory.createdAt)).limit(30);
    return [...new Set(rows.map((r) => r.query))].slice(0, 10);
  });

  app.delete('/api/search/recent', async (req) => {
    const u = requireUser(req);
    await ctx.db.delete(s.searchHistory).where(eq(s.searchHistory.userId, u.id));
    return { ok: true };
  });

  // ---------- recommendations ----------

  app.get('/api/recommendations', async (req) => {
    const u = requireUser(req);
    const prefs = await ctx.users.getPreferences(u.id);
    const r = await ctx.recs.forUser(u.id, prefs.locale, 30);
    return { recommended: decorate(r.recommended), hiddenGems: decorate(r.hiddenGems) };
  });

  app.get('/api/recommendations/tonight', async (req) => {
    const u = requireUser(req);
    const { kind } = parse(z.object({ kind: kindSchema }), req.query);
    const prefs = await ctx.users.getPreferences(u.id);
    return { pick: await ctx.recs.tonight(u.id, prefs.locale, kind) };
  });

  // ---------- library ----------

  const listSchema = z.enum(['watchlist', 'favorite', 'hidden', 'follow', 'notify']);

  app.get('/api/library/:list', async (req) => {
    const u = requireUser(req);
    const list = parse(listSchema, (req.params as { list: string }).list);
    const rows = await ctx.library.list(u.id, list as ListName);
    return rows.map((r) => ({ titleId: r.titleId, addedAt: r.createdAt, title: r.snapshot }));
  });

  app.post('/api/library/:list/:titleId', async (req) => {
    const u = requireUser(req);
    const { list, titleId } = req.params as { list: string; titleId: string };
    const l = parse(listSchema, list) as ListName;
    if (titleId.length > 120) throw badRequest('bad id');
    let summary = (await ctx.catalog.summaries([titleId])).get(titleId);
    if (!summary) summary = await ctx.catalog.detail(titleId, 'en').catch(() => undefined);
    await ctx.library.add(u.id, titleId, l, summary);
    return { ok: true };
  });

  app.delete('/api/library/:list/:titleId', async (req) => {
    const u = requireUser(req);
    const { list, titleId } = req.params as { list: string; titleId: string };
    await ctx.library.remove(u.id, titleId, parse(listSchema, list) as ListName);
    return { ok: true };
  });

  app.put('/api/titles/:id/rating', async (req) => {
    const u = requireUser(req);
    const { rating } = parse(z.object({ rating: z.number().int().min(1).max(10).nullable() }), req.body);
    await ctx.library.rate(u.id, (req.params as { id: string }).id, rating);
    return { ok: true };
  });

  // ---------- progress & history (per user) ----------

  app.post('/api/progress', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const u = requireUser(req);
    const body = parse(progressSchema.extend({ partyId: z.string().uuid().nullable().optional() }), req.body);
    const summary = (await ctx.catalog.summaries([body.titleId])).get(body.titleId);
    const res = await ctx.library.saveProgress(u.id, body, summary, body.partyId);
    return { ok: true, ...res, degraded: ctx.monitor.level === 'critical' };
  });

  app.get('/api/progress/:titleId', async (req) => {
    const u = requireUser(req);
    return ctx.library.getProgress(u.id, (req.params as { titleId: string }).titleId);
  });

  app.get('/api/continue', async (req) => ctx.library.continueWatching(requireUser(req).id));

  app.get('/api/history', async (req) => {
    const u = requireUser(req);
    const { offset } = parse(z.object({ offset: z.coerce.number().int().min(0).default(0) }), req.query);
    return ctx.library.history(u.id, 50, offset);
  });

  app.delete('/api/history/:id', async (req) => {
    const u = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) throw badRequest('bad id');
    await ctx.library.deleteHistoryItem(u.id, id);
    return { ok: true };
  });

  app.delete('/api/history/title/:titleId', async (req) => {
    const u = requireUser(req);
    await ctx.library.deleteTitleHistory(u.id, (req.params as { titleId: string }).titleId);
    return { ok: true };
  });

  app.delete('/api/history', async (req) => {
    const u = requireUser(req);
    const { includeProgress } = parse(z.object({ includeProgress: z.boolean().default(false) }), req.body ?? {});
    await ctx.library.clearHistory(u.id, includeProgress);
    await ctx.audit.log('privacy', 'history.cleared', { actorId: u.id, meta: { includeProgress } });
    return { ok: true };
  });

  app.get('/api/titles/:id/progress-summary', async (req) => {
    const u = requireUser(req);
    const rows = await ctx.db.select().from(s.watchProgress).where(and(eq(s.watchProgress.userId, u.id), eq(s.watchProgress.titleId, (req.params as { id: string }).id))).orderBy(desc(s.watchProgress.updatedAt)).limit(1);
    return rows[0] ?? null;
  });
}
