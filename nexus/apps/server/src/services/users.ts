import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import {
  DEFAULT_PREFERENCES,
  preferencesSchema,
  type Me,
  type Preferences,
  type Role,
} from '@nexus/shared';
import type { Config } from '../config.js';
import type { DB } from '../db/client.js';
import * as s from '../db/schema.js';
import { hashIp, randomToken, sha256 } from '../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import type { AuditService } from './audit.js';

export type UserRow = typeof s.users.$inferSelect;

export interface DiscordProfile {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
  locale?: string;
}

const SESSION_DAYS = 30;

export function avatarUrl(u: Pick<UserRow, 'discordId' | 'avatar'>): string | null {
  if (!u.avatar) return null;
  if (u.avatar.startsWith('/')) return u.avatar;
  return `/api/img/discordcdn/avatars/${u.discordId}/${u.avatar}.png?size=128`;
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return (patch === undefined ? base : patch) as T;
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) out[k] = k in out ? deepMerge(out[k], v) : v;
  return out as T;
}

export class UserService {
  constructor(
    private readonly db: DB,
    private readonly cfg: Config,
    private readonly audit: AuditService,
    /** Optional guild-membership check (ACCESS_MODE=guild), provided by the bot. */
    private readonly isGuildMember: (discordId: string) => Promise<boolean | null> = async () => null,
  ) {}

  toMe(u: UserRow, prefs?: Preferences): Me {
    return {
      id: u.id,
      discordId: u.discordId,
      username: u.username,
      displayName: u.displayName,
      avatarUrl: avatarUrl(u),
      role: u.role,
      status: u.status,
      onboarded: u.onboarded,
      locale: prefs?.locale ?? 'ar',
      timezone: prefs?.timezone ?? 'Asia/Riyadh',
    };
  }

  async byId(id: string) {
    return this.db.query.users.findFirst({ where: eq(s.users.id, id) });
  }

  async byDiscordId(discordId: string) {
    return this.db.query.users.findFirst({ where: eq(s.users.discordId, discordId) });
  }

  /** Whether a Discord user would be admitted straight away (owner / allowlist / open / guild mode). */
  async wouldAdmit(discordId: string): Promise<boolean> {
    return (await this.decideAccess(discordId, null)).status === 'active';
  }

  private async decideAccess(discordId: string, inviteCode?: string | null): Promise<{ status: UserRow['status']; role: Role; via: string }> {
    if (this.cfg.owners.includes(discordId)) return { status: 'active', role: 'owner', via: 'owner' };
    const allowed = await this.db.query.allowlist.findFirst({ where: eq(s.allowlist.discordId, discordId) });
    if (allowed) return { status: 'active', role: 'member', via: 'allowlist' };
    if (inviteCode) {
      const res = await this.db
        .update(s.platformInvites)
        .set({ uses: sql`${s.platformInvites.uses} + 1` })
        .where(
          and(
            eq(s.platformInvites.code, inviteCode),
            sql`${s.platformInvites.uses} < ${s.platformInvites.maxUses}`,
            sql`(${s.platformInvites.expiresAt} IS NULL OR ${s.platformInvites.expiresAt} > now())`,
          ),
        )
        .returning();
      if (res.length) return { status: 'active', role: 'member', via: 'invite' };
    }
    if (this.cfg.ACCESS_MODE === 'open') return { status: 'active', role: 'member', via: 'open' };
    if (this.cfg.ACCESS_MODE === 'guild') {
      const member = await this.isGuildMember(discordId);
      if (member) return { status: 'active', role: 'member', via: 'guild' };
    }
    return { status: 'pending', role: 'member', via: 'pending' };
  }

  /** First login creates the account automatically, keyed by Discord user id. */
  async upsertFromDiscord(p: DiscordProfile, opts: { inviteCode?: string | null; ip?: string; isDemo?: boolean } = {}): Promise<{ user: UserRow; created: boolean }> {
    const existing = await this.byDiscordId(p.id);
    const displayName = (p.global_name || p.username).slice(0, 64);
    if (existing) {
      let patch: Partial<UserRow> = { username: p.username, displayName, avatar: p.avatar ?? null, lastSeenAt: new Date() };
      if (existing.status === 'pending') {
        const access = await this.decideAccess(p.id, opts.inviteCode);
        if (access.status === 'active') patch = { ...patch, status: 'active', role: existing.role === 'member' ? access.role : existing.role };
      }
      if (this.cfg.owners.includes(p.id) && existing.role !== 'owner') patch.role = 'owner';
      const [user] = await this.db.update(s.users).set(patch).where(eq(s.users.id, existing.id)).returning();
      return { user: user!, created: false };
    }
    const access = await this.decideAccess(p.id, opts.inviteCode);
    const [user] = await this.db
      .insert(s.users)
      .values({ discordId: p.id, username: p.username, displayName, avatar: p.avatar ?? null, role: access.role, status: access.status, isDemo: !!opts.isDemo, lastSeenAt: new Date() })
      .returning();
    const prefs: Preferences = { ...DEFAULT_PREFERENCES, locale: p.locale?.startsWith('en') ? 'en' : 'ar' };
    await this.db.insert(s.preferences).values({ userId: user!.id, data: prefs }).onConflictDoNothing();
    await this.audit.log('auth', 'account.created', { actorId: user!.id, meta: { via: access.via }, ip: opts.ip });
    return { user: user!, created: true };
  }

  // ---------- sessions ----------

  async createSession(userId: string, source: 'web' | 'activity' | 'dev', meta: { userAgent?: string; ip?: string }) {
    const token = randomToken(32);
    await this.db.insert(s.sessions).values({
      id: sha256(token),
      userId,
      source,
      userAgent: meta.userAgent?.slice(0, 200),
      ipHash: hashIp(this.cfg.secret, meta.ip),
      expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
    });
    return token;
  }

  async resolveSession(token: string): Promise<{ user: UserRow; sessionId: string } | null> {
    if (!token || token.length > 128) return null;
    const id = sha256(token);
    const rows = await this.db
      .select({ session: s.sessions, user: s.users })
      .from(s.sessions)
      .innerJoin(s.users, eq(s.users.id, s.sessions.userId))
      .where(and(eq(s.sessions.id, id), isNull(s.sessions.revokedAt), gt(s.sessions.expiresAt, new Date())))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    if (Date.now() - row.session.lastUsedAt.getTime() > 5 * 60_000) {
      await this.db.update(s.sessions).set({ lastUsedAt: new Date() }).where(eq(s.sessions.id, id));
      await this.db.update(s.users).set({ lastSeenAt: new Date() }).where(eq(s.users.id, row.user.id));
    }
    return { user: row.user, sessionId: id };
  }

  async revokeSession(sessionId: string) {
    await this.db.update(s.sessions).set({ revokedAt: new Date() }).where(eq(s.sessions.id, sessionId));
  }

  async listSessions(userId: string) {
    return this.db
      .select({ id: s.sessions.id, source: s.sessions.source, userAgent: s.sessions.userAgent, createdAt: s.sessions.createdAt, lastUsedAt: s.sessions.lastUsedAt })
      .from(s.sessions)
      .where(and(eq(s.sessions.userId, userId), isNull(s.sessions.revokedAt), gt(s.sessions.expiresAt, new Date())))
      .orderBy(desc(s.sessions.lastUsedAt));
  }

  async revokeAllSessions(userId: string, except?: string) {
    const rows = await this.listSessions(userId);
    for (const r of rows) if (r.id !== except) await this.revokeSession(r.id);
  }

  // ---------- preferences ----------

  async getPreferences(userId: string): Promise<Preferences> {
    const row = await this.db.query.preferences.findFirst({ where: eq(s.preferences.userId, userId) });
    const merged = deepMerge(DEFAULT_PREFERENCES, row?.data ?? {});
    // Make sure newly added home sections appear for existing users.
    for (const sec of DEFAULT_PREFERENCES.homeLayout.order) {
      if (!merged.homeLayout.order.includes(sec)) merged.homeLayout.order.push(sec);
    }
    return merged;
  }

  async updatePreferences(userId: string, patch: unknown): Promise<Preferences> {
    const current = await this.getPreferences(userId);
    const next = deepMerge(current, patch);
    const parsed = preferencesSchema.safeParse(next);
    if (!parsed.success) throw badRequest('invalid preferences', parsed.error.issues);
    await this.db
      .insert(s.preferences)
      .values({ userId, data: parsed.data })
      .onConflictDoUpdate({ target: s.preferences.userId, set: { data: parsed.data, updatedAt: new Date() } });
    if (!parsed.data.privacy.historyEnabled && current.privacy.historyEnabled) {
      await this.audit.log('privacy', 'history.disabled', { actorId: userId });
    }
    if (!parsed.data.privacy.searchHistoryEnabled && current.privacy.searchHistoryEnabled) {
      // Turning search history off also forgets what was already saved.
      await this.db.delete(s.searchHistory).where(eq(s.searchHistory.userId, userId));
      await this.audit.log('privacy', 'search_history.disabled', { actorId: userId });
    }
    return parsed.data;
  }

  async completeOnboarding(userId: string) {
    await this.db.update(s.users).set({ onboarded: true }).where(eq(s.users.id, userId));
  }

  // ---------- privacy: export & delete ----------

  async exportData(userId: string) {
    const user = await this.byId(userId);
    if (!user) throw notFound('user');
    const q = <T>(p: Promise<T>) => p;
    const [prefs, library, progress, history, follows, rules, notifSettings, notifs, searches, ratings, addons, parties] = await Promise.all([
      this.getPreferences(userId),
      q(this.db.select().from(s.libraryItems).where(eq(s.libraryItems.userId, userId))),
      q(this.db.select().from(s.watchProgress).where(eq(s.watchProgress.userId, userId))),
      q(this.db.select().from(s.watchHistory).where(eq(s.watchHistory.userId, userId))),
      q(this.db.select().from(s.footballFollows).where(eq(s.footballFollows.userId, userId))),
      q(this.db.select().from(s.notificationRules).where(eq(s.notificationRules.userId, userId))),
      q(this.db.select().from(s.notificationSettings).where(eq(s.notificationSettings.userId, userId))),
      q(this.db.select().from(s.notifications).where(eq(s.notifications.userId, userId)).orderBy(desc(s.notifications.createdAt)).limit(1000)),
      q(this.db.select().from(s.searchHistory).where(eq(s.searchHistory.userId, userId))),
      q(this.db.select().from(s.ratings).where(eq(s.ratings.userId, userId))),
      q(this.db.select({ name: s.userAddons.name, enabled: s.userAddons.enabled, createdAt: s.userAddons.createdAt }).from(s.userAddons).where(eq(s.userAddons.userId, userId))),
      q(this.db.select().from(s.partyMembers).where(eq(s.partyMembers.userId, userId))),
    ]);
    await this.audit.log('privacy', 'data.exported', { actorId: userId });
    return {
      exportedAt: new Date().toISOString(),
      notice: 'Personal provider credentials are excluded for security.',
      account: { id: user.id, discordId: user.discordId, username: user.username, displayName: user.displayName, role: user.role, createdAt: user.createdAt },
      preferences: prefs,
      library,
      progress,
      history,
      footballFollows: follows,
      notificationRules: rules,
      notificationSettings: notifSettings[0]?.data ?? null,
      notifications: notifs,
      searchHistory: searches,
      ratings,
      addons,
      partyMemberships: parties,
    };
  }

  async deleteAccount(userId: string, actorId: string) {
    const user = await this.byId(userId);
    if (!user) throw notFound('user');
    if (user.role === 'owner' && this.cfg.owners.includes(user.discordId)) {
      throw forbidden('Configured platform owners must be removed from OWNER_DISCORD_IDS first');
    }
    await this.db.delete(s.users).where(eq(s.users.id, userId)); // cascades
    await this.audit.log('privacy', 'account.deleted', { actorId, target: userId });
  }
}
