import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { can, type Permission } from '@nexus/shared';
import type { z } from 'zod';
import type { Ctx } from '../context.js';
import { badRequest, forbidden, unauthorized } from '../lib/errors.js';
import { randomToken, safeEqual } from '../lib/crypto.js';
import type { UserRow } from '../services/users.js';

export const SESSION_COOKIE = 'nx_session';
export const CSRF_COOKIE = 'nx_csrf';

declare module 'fastify' {
  interface FastifyRequest {
    user: UserRow | null;
    sessionId: string | null;
    authVia: 'cookie' | 'bearer' | null;
  }
}

export function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) return h.slice(7).trim();
  return null;
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Resolves the session (cookie for the web app, bearer token for the Discord
 * Activity iframe where third-party cookies are unreliable) and enforces CSRF
 * for cookie-authenticated mutations (double-submit token + Origin check).
 */
export function registerAuth(app: FastifyInstance, ctx: Ctx) {
  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', null);
  app.decorateRequest('authVia', null);

  const allowedOrigins = new Set([new URL(ctx.cfg.PUBLIC_URL).origin]);
  if (ctx.cfg.DISCORD_CLIENT_ID) allowedOrigins.add(`https://${ctx.cfg.DISCORD_CLIENT_ID}.discordsays.com`);
  if (!ctx.cfg.isProd) {
    allowedOrigins.add('http://localhost:5173');
    allowedOrigins.add(`http://localhost:${ctx.cfg.PORT}`);
    allowedOrigins.add(`http://127.0.0.1:${ctx.cfg.PORT}`);
  }

  app.addHook('preHandler', async (req, reply) => {
    const isWs = req.url === '/ws' || req.url.startsWith('/ws?');
    if (!req.url.startsWith('/api/') && !isWs) return;
    const b = bearer(req);
    const cookieToken = req.cookies[SESSION_COOKIE];
    const token = b ?? cookieToken;
    if (token) {
      const res = await ctx.users.resolveSession(token);
      if (res) {
        req.user = res.user;
        req.sessionId = res.sessionId;
        req.authVia = b ? 'bearer' : 'cookie';
        // Cross-site WebSocket hijacking guard: cookie auth only from our own origins.
        if (isWs && !b && req.headers.origin && !allowedOrigins.has(req.headers.origin)) {
          req.user = null;
          req.sessionId = null;
          req.authVia = null;
        }
      } else if (cookieToken && !b) {
        reply.clearCookie(SESSION_COOKIE, { path: '/' });
      }
    }
    if (!req.cookies[CSRF_COOKIE]) {
      reply.setCookie(CSRF_COOKIE, randomToken(18), { path: '/', sameSite: 'lax', secure: ctx.cfg.isProd, httpOnly: false });
    }
    if (!SAFE.has(req.method) && req.authVia === 'cookie') {
      const origin = req.headers.origin;
      if (origin && !allowedOrigins.has(origin)) throw forbidden('cross-origin request blocked');
      const header = req.headers['x-csrf-token'];
      const cookie = req.cookies[CSRF_COOKIE];
      if (typeof header !== 'string' || !cookie || !safeEqual(header, cookie)) throw forbidden('invalid CSRF token');
    }
  });
}

export function requireUser(req: FastifyRequest): UserRow {
  if (!req.user) throw unauthorized();
  if (req.user.status !== 'active') throw forbidden(req.user.status === 'pending' ? 'account_pending' : 'account_disabled');
  if (!can(req.user.role, 'platform.use')) throw forbidden('insufficient role');
  return req.user;
}

export function requirePerm(req: FastifyRequest, perm: Permission): UserRow {
  const u = requireUser(req);
  if (!can(u.role, perm)) throw forbidden('insufficient role');
  return u;
}

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest('validation failed', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}

export type Reply = FastifyReply;
