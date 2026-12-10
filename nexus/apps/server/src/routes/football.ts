import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { localDate, type Match } from '@nexus/shared';
import type { Ctx } from '../context.js';
import { parse, requireUser } from '../auth/guard.js';
import { badRequest, notFound } from '../lib/errors.js';
import { redactMatch, spoilerFor } from '../services/football.js';

export function footballRoutes(app: FastifyInstance, ctx: Ctx) {
  async function shield(userId: string, matches: Match[]) {
    const prefs = await ctx.users.getPreferences(userId);
    // Spoiler protection is enforced server-side: hidden data never reaches the client.
    return matches.map((m) => (spoilerFor(prefs, m.id, ctx.now()) ? { ...redactMatch(m), spoilerHidden: true } : m));
  }

  app.get('/api/football/day', async (req) => {
    const u = requireUser(req);
    const prefs = await ctx.users.getPreferences(u.id);
    const q = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), offset: z.coerce.number().int().min(-7).max(14).optional(), tz: z.string().max(64).optional() }), req.query);
    const tz = q.tz ?? prefs.timezone;
    const date = q.date ?? localDate(new Date(ctx.now()), tz, q.offset ?? 0);
    const day = await ctx.football.day(date, tz);
    const follows = await ctx.football.follows(u.id);
    const followed = new Set(follows.map((f) => f.refId));
    const matches = await shield(u.id, day.matches);
    matches.sort((a, b) => Number(followed.has(b.home.id) || followed.has(b.away.id) || followed.has(b.competition.id)) - Number(followed.has(a.home.id) || followed.has(a.away.id) || followed.has(a.competition.id)) || a.kickoff.localeCompare(b.kickoff));
    return { ...day, matches, timezone: tz };
  });

  app.get('/api/football/match/:id', async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    const { match, stale } = await ctx.football.match(id);
    if (!match) throw notFound('match');
    const [shown] = await shield(u.id, [match]);
    return { match: shown, stale, fetchedAt: new Date(ctx.now()).toISOString() };
  });

  app.post('/api/football/match/:id/reveal', async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    if (id.length > 80) throw badRequest('bad id');
    const prefs = await ctx.users.getPreferences(u.id);
    const revealed = [...new Set([...prefs.spoiler.revealedMatchIds, id])].slice(-200);
    await ctx.users.updatePreferences(u.id, { spoiler: { revealedMatchIds: revealed } });
    return { ok: true };
  });

  app.get('/api/football/standings/:competitionId', async (req) => {
    requireUser(req);
    return ctx.football.standings((req.params as { competitionId: string }).competitionId);
  });

  app.get('/api/football/competitions', async (req) => {
    requireUser(req);
    return ctx.football.competitions();
  });

  app.get('/api/football/team/:id', async (req) => {
    const u = requireUser(req);
    const res = await ctx.football.team((req.params as { id: string }).id);
    if (!res?.team) throw notFound('team');
    return { ...res, matches: await shield(u.id, res.matches) };
  });

  app.get('/api/football/teams/search', async (req) => {
    requireUser(req);
    const { q } = parse(z.object({ q: z.string().min(2).max(60) }), req.query);
    return ctx.football.searchTeams(q);
  });

  app.get('/api/football/follows', async (req) => ctx.football.follows(requireUser(req).id));

  app.post('/api/football/follows', async (req) => {
    const u = requireUser(req);
    const b = parse(z.object({ kind: z.enum(['team', 'competition']), refId: z.string().min(1).max(80), name: z.string().min(1).max(100), crest: z.string().max(300).nullable().optional() }), req.body);
    await ctx.football.follow(u.id, b.kind, b.refId, b.name, b.crest);
    return { ok: true };
  });

  app.delete('/api/football/follows/:kind/:refId', async (req) => {
    const u = requireUser(req);
    const { kind, refId } = req.params as { kind: string; refId: string };
    await ctx.football.unfollow(u.id, parse(z.enum(['team', 'competition']), kind), refId);
    return { ok: true };
  });
}
