import { and, count, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  EVENT_TYPE_MAP,
  decide,
  getEventType,
  localParts,
  notificationSettingsSchema,
  parseHm,
  ruleSchema,
  type Channel,
  type NotificationEvent,
  type NotificationRule,
  type NotificationSettings,
  type UserNotificationProfile,
} from '@nexus/shared';
import type { DB } from '../db/client.js';
import * as s from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import type { RealtimeHub } from '../realtime/hub.js';
import type { UserService } from './users.js';

export type NotificationRow = typeof s.notifications.$inferSelect;

export interface ChannelSender {
  channel: Exclude<Channel, 'in_app'>;
  /** Throws DeliveryError on failure. */
  send(user: { id: string; discordId: string; isDemo: boolean }, n: NotificationRow): Promise<void>;
  ready(): boolean;
}

export class DeliveryError extends Error {
  constructor(message: string, public readonly permanent: boolean) {
    super(message);
  }
}

const MAX_ATTEMPTS = 3;

/**
 * Personal Notification Engine.
 * emit() is idempotent end-to-end: events are unique by dedupe_key and
 * per-user notifications by (user_id, dedupe_key), so bot restarts and
 * provider refreshes can never produce duplicate notifications.
 */
export class NotificationService {
  private senders = new Map<string, ChannelSender>();

  constructor(
    private readonly db: DB,
    private readonly users: UserService,
    private readonly hub: RealtimeHub,
    private readonly log: { warn: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void },
  ) {}

  registerSender(sender: ChannelSender) {
    this.senders.set(sender.channel, sender);
  }

  // ---------- settings ----------

  async getSettings(userId: string): Promise<NotificationSettings> {
    const row = await this.db.query.notificationSettings.findFirst({ where: eq(s.notificationSettings.userId, userId) });
    const d = row?.data ?? DEFAULT_NOTIFICATION_SETTINGS;
    return { ...DEFAULT_NOTIFICATION_SETTINGS, ...d, quietHours: { ...DEFAULT_NOTIFICATION_SETTINGS.quietHours, ...d.quietHours }, digests: { ...DEFAULT_NOTIFICATION_SETTINGS.digests, ...d.digests } };
  }

  async updateSettings(userId: string, patch: Partial<NotificationSettings>): Promise<NotificationSettings> {
    const cur = await this.getSettings(userId);
    const next = {
      ...cur,
      ...patch,
      types: { ...cur.types, ...(patch.types ?? {}) },
      quietHours: { ...cur.quietHours, ...(patch.quietHours ?? {}) },
      deliveryMode: { ...cur.deliveryMode, ...(patch.deliveryMode ?? {}) },
      digests: { ...cur.digests, ...(patch.digests ?? {}) },
    };
    for (const k of Object.keys(next.types)) {
      if (!EVENT_TYPE_MAP.has(k)) delete next.types[k];
      else if (EVENT_TYPE_MAP.get(k)!.mandatory) next.types[k] = { enabled: true, channels: next.types[k]!.channels };
    }
    const parsed = notificationSettingsSchema.safeParse(next);
    if (!parsed.success) throw badRequest('invalid notification settings', parsed.error.issues);
    await this.db
      .insert(s.notificationSettings)
      .values({ userId, data: parsed.data })
      .onConflictDoUpdate({ target: s.notificationSettings.userId, set: { data: parsed.data, updatedAt: new Date() } });
    return parsed.data;
  }

  async listRules(userId: string): Promise<NotificationRule[]> {
    const rows = await this.db.select().from(s.notificationRules).where(eq(s.notificationRules.userId, userId)).orderBy(s.notificationRules.createdAt);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      enabled: r.enabled,
      mode: r.mode,
      eventTypes: r.eventTypes,
      categories: r.categories as NotificationRule['categories'],
      conditions: r.conditions as NotificationRule['conditions'],
      channels: (r.channels ?? undefined) as Channel[] | undefined,
      priority: (r.priority ?? undefined) as NotificationRule['priority'],
    }));
  }

  async upsertRule(userId: string, input: unknown, id?: string) {
    const parsed = ruleSchema.safeParse(input);
    if (!parsed.success) throw badRequest('invalid rule', parsed.error.issues);
    const r = parsed.data;
    for (const t of r.eventTypes) if (!EVENT_TYPE_MAP.has(t)) throw badRequest(`unknown event type ${t}`);
    const values = { name: r.name, enabled: r.enabled, mode: r.mode, eventTypes: r.eventTypes, categories: r.categories, conditions: r.conditions, channels: r.channels ?? null, priority: r.priority ?? null };
    if (id) {
      const res = await this.db.update(s.notificationRules).set(values).where(and(eq(s.notificationRules.id, id), eq(s.notificationRules.userId, userId))).returning();
      if (!res.length) throw notFound('rule');
      return res[0]!;
    }
    const existing = await this.db.select({ c: count() }).from(s.notificationRules).where(eq(s.notificationRules.userId, userId));
    if ((existing[0]?.c ?? 0) >= 100) throw badRequest('rule limit reached (100)');
    const [row] = await this.db.insert(s.notificationRules).values({ userId, ...values }).returning();
    return row!;
  }

  async deleteRule(userId: string, id: string) {
    await this.db.delete(s.notificationRules).where(and(eq(s.notificationRules.id, id), eq(s.notificationRules.userId, userId)));
  }

  // ---------- profile assembly ----------

  async profile(userId: string, now = new Date()): Promise<UserNotificationProfile | null> {
    const user = await this.users.byId(userId);
    if (!user || user.status !== 'active') return null;
    const [settings, rules, prefs, follows, titleFollows, friends, sent] = await Promise.all([
      this.getSettings(userId),
      this.listRules(userId),
      this.users.getPreferences(userId),
      this.db.select().from(s.footballFollows).where(eq(s.footballFollows.userId, userId)),
      this.db.select({ titleId: s.libraryItems.titleId }).from(s.libraryItems).where(and(eq(s.libraryItems.userId, userId), inArray(s.libraryItems.list, ['follow', 'watchlist', 'notify']))),
      this.db.select({ friendId: s.friendFollows.friendId }).from(s.friendFollows).where(eq(s.friendFollows.userId, userId)),
      this.db
        .select({ c: count() })
        .from(s.notifications)
        .where(and(eq(s.notifications.userId, userId), eq(s.notifications.status, 'sent'), gte(s.notifications.sentAt, new Date(now.getTime() - 86_400_000)))),
    ]);
    return {
      userId,
      timezone: prefs.timezone,
      locale: prefs.locale,
      types: settings.types,
      rules,
      quietHours: settings.quietHours,
      dndUntil: settings.dndUntil,
      mutedUntil: settings.mutedUntil,
      allOptionalDisabled: settings.allOptionalDisabled,
      dailyLimit: settings.dailyLimit,
      sentToday: sent[0]?.c ?? 0,
      deliveryMode: settings.deliveryMode,
      footballScope: settings.footballScope,
      follows: {
        teams: follows.filter((f) => f.kind === 'team').map((f) => f.refId),
        competitions: follows.filter((f) => f.kind === 'competition').map((f) => f.refId),
        titles: [...new Set(titleFollows.map((t) => t.titleId))],
        friends: friends.map((f) => f.friendId),
      },
      interests: { genres: prefs.genres },
      spoiler: { enabled: prefs.spoiler.enabled, until: prefs.spoiler.until, revealedMatchIds: prefs.spoiler.revealedMatchIds },
    };
  }

  // ---------- emit & fan-out ----------

  async emit(event: NotificationEvent, now = new Date()): Promise<{ duplicate: boolean; created: number }> {
    getEventType(event.type); // validate
    const inserted = await this.db
      .insert(s.events)
      .values({
        dedupeKey: event.dedupeKey,
        type: event.type,
        payload: event,
        occurredAt: new Date(event.occurredAt),
        expiresAt: event.expiresAt ? new Date(event.expiresAt) : null,
      })
      .onConflictDoNothing()
      .returning({ id: s.events.id });
    if (inserted.length === 0) return { duplicate: true, created: 0 };
    const eventId = inserted[0]!.id;
    const created = await this.fanOut(eventId, event, now);
    await this.db.update(s.events).set({ processedAt: new Date() }).where(eq(s.events.id, eventId));
    return { duplicate: false, created };
  }

  private async fanOut(eventId: string, event: NotificationEvent, now: Date): Promise<number> {
    const def = getEventType(event.type);
    const recipients = event.audience?.length
      ? event.audience
      : (await this.db.select({ id: s.users.id }).from(s.users).where(eq(s.users.status, 'active'))).map((u) => u.id);
    let created = 0;
    for (const userId of recipients) {
      const profile = await this.profile(userId, now);
      if (!profile) continue;
      const d = decide(event, profile, now);
      if (d.action === 'suppress' && !['spoiler_protection', 'muted', 'quiet_hours_expired', 'do_not_disturb_expired', 'all_optional_disabled'].includes(d.reason) && !d.reason.startsWith('rule_')) {
        continue; // irrelevant: don't clutter history
      }
      const status: NotificationRow['status'] = d.action === 'deliver' ? 'pending' : d.action === 'defer' ? 'deferred' : d.action === 'digest' ? 'digest' : 'suppressed';
      const rows = await this.db
        .insert(s.notifications)
        .values({
          userId,
          eventId,
          dedupeKey: event.dedupeKey,
          type: event.type,
          category: def.category,
          title: d.title.slice(0, 200),
          body: d.body.slice(0, 1000),
          link: event.link ?? null,
          priority: d.priority,
          channels: d.channels,
          status,
          reason: d.reason,
          scheduledFor: d.scheduledFor ? new Date(d.scheduledFor) : null,
          expiresAt: event.expiresAt ? new Date(event.expiresAt) : null,
        })
        .onConflictDoNothing()
        .returning();
      if (rows[0]) {
        created++;
        if (status === 'pending') await this.deliver(rows[0]);
      }
    }
    return created;
  }

  // ---------- delivery ----------

  async deliver(n: NotificationRow): Promise<NotificationRow['status']> {
    const user = await this.users.byId(n.userId);
    if (!user) return 'failed';
    if (n.expiresAt && n.expiresAt <= new Date()) {
      await this.db.update(s.notifications).set({ status: 'suppressed', reason: 'expired' }).where(eq(s.notifications.id, n.id));
      return 'suppressed';
    }
    const deliveries: Record<string, { ok: boolean; error?: string; at: string }> = { ...((n.deliveries as Record<string, { ok: boolean; error?: string; at: string }>) ?? {}) };
    let anyOk = false;
    let transientFailure = false;
    let needsInAppFallback = false;

    for (const ch of n.channels as Channel[]) {
      if (deliveries[ch]?.ok) {
        anyOk = true;
        continue;
      }
      if (ch === 'in_app') continue; // in-app handled below (always stored)
      const sender = this.senders.get(ch);
      const st = await this.db.query.channelStatus.findFirst({ where: and(eq(s.channelStatus.userId, user.id), eq(s.channelStatus.channel, ch)) });
      if (!sender || !sender.ready()) {
        deliveries[ch] = { ok: false, error: 'channel_unavailable', at: new Date().toISOString() };
        needsInAppFallback = true;
        continue;
      }
      if (st?.state === 'blocked') {
        deliveries[ch] = { ok: false, error: 'channel_blocked', at: new Date().toISOString() };
        needsInAppFallback = true;
        continue;
      }
      if (st?.retryAfter && st.retryAfter > new Date()) {
        transientFailure = true;
        continue;
      }
      try {
        await sender.send({ id: user.id, discordId: user.discordId, isDemo: user.isDemo }, n);
        deliveries[ch] = { ok: true, at: new Date().toISOString() };
        anyOk = true;
        if (st && st.state !== 'ok') await this.setChannelState(user.id, ch, 'ok', null);
      } catch (err) {
        const de = err instanceof DeliveryError ? err : new DeliveryError((err as Error).message, false);
        deliveries[ch] = { ok: false, error: de.message.slice(0, 200), at: new Date().toISOString() };
        if (de.permanent) {
          // e.g. DMs closed: don't retry annoyingly; surface status to the user and fall back in-app.
          await this.setChannelState(user.id, ch, 'blocked', de.message);
          needsInAppFallback = true;
        } else {
          transientFailure = true;
          await this.setChannelState(user.id, ch, 'failing', de.message);
        }
      }
    }

    // In-app is the universal channel: shown in the inbox, pushed live if connected.
    const finalAttempt = n.attempts + 1 >= MAX_ATTEMPTS;
    const inApp = (n.channels as Channel[]).includes('in_app') || needsInAppFallback || (!anyOk && (!transientFailure || finalAttempt));
    if (inApp) {
      deliveries.in_app = { ok: true, at: new Date().toISOString() };
      anyOk = true;
      this.hub.sendToUser(n.userId, { t: 'notification', notification: { id: n.id, title: n.title, body: n.body, category: n.category, link: n.link, createdAt: n.createdAt.toISOString() } });
    }

    const attempts = n.attempts + 1;
    let status: NotificationRow['status'] = transientFailure ? (anyOk ? 'partial' : 'failed') : 'sent';
    let scheduledFor: Date | null = null;
    if (transientFailure && attempts < MAX_ATTEMPTS) {
      status = anyOk ? 'partial' : 'pending';
      scheduledFor = new Date(Date.now() + 2 ** attempts * 60_000); // 2, 4 min backoff
    }
    await this.db
      .update(s.notifications)
      .set({ status, deliveries, attempts, sentAt: anyOk ? new Date() : null, scheduledFor })
      .where(eq(s.notifications.id, n.id));
    return status;
  }

  private async setChannelState(userId: string, channel: string, state: 'ok' | 'failing' | 'blocked', error: string | null) {
    const retryAfter = state === 'failing' ? new Date(Date.now() + 5 * 60_000) : null;
    await this.db
      .insert(s.channelStatus)
      .values({ userId, channel, state, lastError: error, failures: state === 'ok' ? 0 : 1, retryAfter })
      .onConflictDoUpdate({
        target: [s.channelStatus.userId, s.channelStatus.channel],
        set: { state, lastError: error, failures: state === 'ok' ? 0 : sql`${s.channelStatus.failures} + 1`, retryAfter, updatedAt: new Date() },
      });
  }

  async channelStatuses(userId: string) {
    const rows = await this.db.select().from(s.channelStatus).where(eq(s.channelStatus.userId, userId));
    const out: Record<string, { state: string; lastError: string | null; available: boolean }> = {};
    for (const ch of ['in_app', 'discord_dm', 'web_push']) {
      const r = rows.find((x) => x.channel === ch);
      const sender = this.senders.get(ch);
      out[ch] = { state: r?.state ?? 'ok', lastError: r?.lastError ?? null, available: ch === 'in_app' || !!sender?.ready() };
    }
    return out;
  }

  async resetChannel(userId: string, channel: string) {
    await this.setChannelState(userId, channel, 'ok', null);
  }

  // ---------- scheduled processing ----------

  /** Deliver deferred (quiet hours / DND) and retrying notifications that are due. */
  async processDue(now = new Date()): Promise<number> {
    const due = await this.db
      .select()
      .from(s.notifications)
      .where(and(inArray(s.notifications.status, ['deferred', 'pending', 'partial']), lte(s.notifications.scheduledFor, now)))
      .limit(200);
    let n = 0;
    for (const row of due) {
      if (row.status === 'partial' && row.attempts >= MAX_ATTEMPTS) continue;
      // Re-check user state (e.g. still in DND?) for deferred ones.
      if (row.status === 'deferred') {
        const settings = await this.getSettings(row.userId);
        if (settings.mutedUntil && new Date(settings.mutedUntil) > now) {
          await this.db.update(s.notifications).set({ status: 'suppressed', reason: 'muted' }).where(eq(s.notifications.id, row.id));
          continue;
        }
      }
      // snoozed notifications are re-delivered once snooze ends
      await this.deliver(row);
      n++;
    }
    // Snoozed → re-surface
    const snoozed = await this.db
      .select()
      .from(s.notifications)
      .where(and(lte(s.notifications.snoozedUntil, now), isNull(s.notifications.readAt)))
      .limit(100);
    for (const row of snoozed) {
      await this.db.update(s.notifications).set({ snoozedUntil: null }).where(eq(s.notifications.id, row.id));
      this.hub.sendToUser(row.userId, { t: 'notification', notification: { id: row.id, title: row.title, body: row.body, category: row.category, link: row.link, createdAt: row.createdAt.toISOString() } });
    }
    return n;
  }

  /**
   * Digests: bundle 'digest' notifications into one per user at their chosen
   * local time (daily football / weekly cinema). Idempotent per user per period.
   */
  async processDigests(now = new Date()): Promise<number> {
    const users = await this.db.select({ id: s.users.id }).from(s.users).where(eq(s.users.status, 'active'));
    let sent = 0;
    for (const { id } of users) {
      const [settings, prefs] = await Promise.all([this.getSettings(id), this.users.getPreferences(id)]);
      const lp = localParts(now, prefs.timezone);
      const minute = lp.hour * 60 + lp.minute;
      const dayKey = `${lp.year}-${lp.month}-${lp.day}`;
      const runs: Array<{ type: string; categories: string[]; key: string }> = [];
      // A digest goes out once per local day at (or after) its time; the dedupe key makes the
      // minute-by-minute check idempotent, so a skipped scheduler tick never loses a digest.
      // Items routed to a digest without a configured time fall back to 21:00 / daily so nothing is stranded.
      const footballAt = parseHm(settings.digests.footballDailyAt ?? '21:00');
      const cinemaToday = settings.digests.cinemaWeeklyDay == null || settings.digests.cinemaWeeklyDay === lp.weekday;
      if (minute >= footballAt) runs.push({ type: 'football.daily_digest', categories: ['football'], key: `digest:football:${id}:${dayKey}` });
      if (cinemaToday && minute >= parseHm(settings.digests.cinemaWeeklyAt)) runs.push({ type: 'cinema.weekly_digest', categories: ['cinema', 'social', 'system'], key: `digest:cinema:${id}:${dayKey}` });
      for (const run of runs) {
        const pending = await this.db
          .select()
          .from(s.notifications)
          .where(and(eq(s.notifications.userId, id), eq(s.notifications.status, 'digest'), inArray(s.notifications.category, run.categories)))
          .orderBy(desc(s.notifications.createdAt))
          .limit(50);
        if (pending.length === 0) continue;
        const ar = prefs.locale === 'ar';
        const lines = pending.slice(0, 15).map((p) => `• ${p.title}${p.body ? ` — ${p.body}` : ''}`);
        const title = run.type === 'football.daily_digest' ? (ar ? `⚽ ملخصك الرياضي (${pending.length})` : `⚽ Your football digest (${pending.length})`) : ar ? `🍿 ملخصك الأسبوعي (${pending.length})` : `🍿 Your weekly digest (${pending.length})`;
        const res = await this.emit(
          { type: run.type, dedupeKey: run.key, occurredAt: now.toISOString(), title: { ar: title, en: title }, body: { ar: lines.join('\n'), en: lines.join('\n') }, audience: [id], priority: 'normal', link: '/notifications' },
          now,
        );
        if (res.duplicate) continue;
        // Only retire the bundled items if the digest itself was actually stored for delivery.
        const digestRow = await this.db.query.notifications.findFirst({ where: and(eq(s.notifications.userId, id), eq(s.notifications.dedupeKey, run.key)) });
        if (digestRow && digestRow.status !== 'suppressed' && digestRow.status !== 'digest') {
          await this.db.update(s.notifications).set({ status: 'digested' }).where(inArray(s.notifications.id, pending.map((p) => p.id)));
          sent++;
        }
      }
    }
    return sent;
  }

  // ---------- inbox ----------

  async inbox(userId: string, opts: { limit?: number; before?: Date; unreadOnly?: boolean } = {}) {
    const where = [
      eq(s.notifications.userId, userId),
      inArray(s.notifications.status, ['sent', 'partial', 'failed']),
      or(isNull(s.notifications.snoozedUntil), lte(s.notifications.snoozedUntil, new Date())),
      opts.before ? lte(s.notifications.createdAt, opts.before) : undefined,
      opts.unreadOnly ? isNull(s.notifications.readAt) : undefined,
    ].filter(Boolean);
    const items = await this.db
      .select()
      .from(s.notifications)
      .where(and(...(where as never[])))
      .orderBy(desc(s.notifications.createdAt))
      .limit(Math.min(opts.limit ?? 50, 100));
    const unread = await this.db
      .select({ c: count() })
      .from(s.notifications)
      .where(and(eq(s.notifications.userId, userId), inArray(s.notifications.status, ['sent', 'partial']), isNull(s.notifications.readAt)));
    return { items, unread: unread[0]?.c ?? 0 };
  }

  /** Full history including suppressed/deferred with reasons — transparency for the user. */
  async history(userId: string, limit = 100) {
    return this.db.select().from(s.notifications).where(eq(s.notifications.userId, userId)).orderBy(desc(s.notifications.createdAt)).limit(Math.min(limit, 300));
  }

  async markRead(userId: string, ids: string[] | 'all') {
    const cond = ids === 'all' ? eq(s.notifications.userId, userId) : and(eq(s.notifications.userId, userId), inArray(s.notifications.id, ids));
    await this.db.update(s.notifications).set({ readAt: new Date() }).where(and(cond, isNull(s.notifications.readAt)));
  }

  async snooze(userId: string, id: string, minutes: number) {
    const until = new Date(Date.now() + Math.min(Math.max(minutes, 5), 24 * 60) * 60_000);
    await this.db.update(s.notifications).set({ snoozedUntil: until }).where(and(eq(s.notifications.userId, userId), eq(s.notifications.id, id)));
    return until;
  }

  async deleteHistory(userId: string) {
    await this.db.delete(s.notifications).where(eq(s.notifications.userId, userId));
  }

  /** Test notification over the chosen channels (bypasses preferences, never quiet-hour deferred). */
  async test(userId: string, channels: Channel[]) {
    const prefs = await this.users.getPreferences(userId);
    const ar = prefs.locale === 'ar';
    const [row] = await this.db
      .insert(s.notifications)
      .values({
        userId,
        dedupeKey: `test:${userId}:${Date.now()}`,
        type: 'system.update',
        category: 'system',
        title: ar ? '🔔 إشعار تجريبي من NEXUS+' : '🔔 NEXUS+ test notification',
        body: ar ? 'إذا وصلك هذا الإشعار فالقناة تعمل بشكل صحيح.' : 'If you can read this, the channel works.',
        priority: 'normal',
        channels,
        status: 'pending',
        reason: 'test',
      })
      .returning();
    const status = await this.deliver(row!);
    const fresh = await this.db.query.notifications.findFirst({ where: eq(s.notifications.id, row!.id) });
    return { status, deliveries: fresh?.deliveries ?? {} };
  }

  // ---------- admin metrics ----------

  async stats() {
    const since = new Date(Date.now() - 86_400_000);
    const byStatus = await this.db
      .select({ status: s.notifications.status, c: count() })
      .from(s.notifications)
      .where(gte(s.notifications.createdAt, since))
      .groupBy(s.notifications.status);
    const failures = await this.db
      .select({ id: s.notifications.id, type: s.notifications.type, deliveries: s.notifications.deliveries, createdAt: s.notifications.createdAt })
      .from(s.notifications)
      .where(and(inArray(s.notifications.status, ['failed', 'partial']), gte(s.notifications.createdAt, since)))
      .orderBy(desc(s.notifications.createdAt))
      .limit(50);
    const duplicatesBlocked = await this.db.select({ c: count() }).from(s.events).where(gte(s.events.createdAt, since));
    const blockedChannels = await this.db.select({ channel: s.channelStatus.channel, state: s.channelStatus.state, c: count() }).from(s.channelStatus).groupBy(s.channelStatus.channel, s.channelStatus.state);
    // Deliberately no user identities or contents: admins see delivery health, not people's notifications.
    return { last24h: Object.fromEntries(byStatus.map((r) => [r.status, r.c])), failures: failures.map((f) => ({ id: f.id, type: f.type, deliveries: Object.fromEntries(Object.entries(f.deliveries as Record<string, { ok: boolean; error?: string }>).map(([k, v]) => [k, { ok: v.ok, error: v.error }])), createdAt: f.createdAt })), events24h: duplicatesBlocked[0]?.c ?? 0, channels: blockedChannels };
  }
}
