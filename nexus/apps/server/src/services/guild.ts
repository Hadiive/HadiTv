import { and, count, desc, eq, gte, isNull, lte, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../db/client.js';
import * as s from '../db/schema.js';
import type { GuildConfigData } from '../db/schema.js';
import { badRequest, forbidden } from '../lib/errors.js';
import { COLORS, type DiscordBridge, type MessagePayload } from '../bot/bridge.js';
import type { AuditService } from './audit.js';
import { DeliveryError, type ChannelSender, type NotificationRow } from './notifications.js';

export const DEFAULT_GUILD_CONFIG: GuildConfigData = {
  channels: {},
  subscriptionRoles: {},
  announcerRoleIds: [],
  tempVoiceCategoryId: null,
  allowEveryone: false,
  everyoneDailyLimit: 1,
  voiceRadar: false,
};

const snowflake = z.string().regex(/^\d{15,22}$/);
export const guildConfigSchema = z.object({
  channels: z.object({ movies: snowflake.nullable().optional(), sports: snowflake.nullable().optional(), parties: snowflake.nullable().optional() }),
  subscriptionRoles: z.object({ movies: snowflake.nullable().optional(), sports: snowflake.nullable().optional(), parties: snowflake.nullable().optional() }),
  announcerRoleIds: z.array(snowflake).max(10),
  tempVoiceCategoryId: snowflake.nullable().optional(),
  allowEveryone: z.boolean(),
  everyoneDailyLimit: z.number().int().min(0).max(3),
  voiceRadar: z.boolean(),
});

export const announcementSchema = z.object({
  guildId: snowflake,
  channelKind: z.enum(['movies', 'sports', 'parties']),
  kind: z.enum(['manual', 'football_night', 'movie_night', 'party']),
  title: z.string().min(1).max(200),
  body: z.string().max(2000).default(''),
  link: z.string().max(500).nullable().optional(),
  buttons: z.array(z.object({ label: z.string().min(1).max(60), url: z.string().url() })).max(3).default([]),
  mentionRole: z.boolean().default(false),
  mentionEveryone: z.boolean().default(false),
  confirmEveryone: z.boolean().default(false),
  scheduledFor: z.string().datetime().nullable().optional(),
});

/** Optional Discord server integration. Never deletes or edits pre-existing channels/roles. */
export class GuildService {
  constructor(
    private readonly db: DB,
    private readonly bridge: DiscordBridge,
    private readonly audit: AuditService,
    private readonly publicUrl: string,
  ) {}

  async config(guildId: string): Promise<GuildConfigData> {
    const row = await this.db.query.guildConfigs.findFirst({ where: eq(s.guildConfigs.guildId, guildId) });
    return { ...DEFAULT_GUILD_CONFIG, ...(row?.data ?? {}) };
  }

  async updateConfig(guildId: string, patch: unknown, actorId: string) {
    const merged = { ...(await this.config(guildId)), ...(patch as object) };
    const parsed = guildConfigSchema.safeParse(merged);
    if (!parsed.success) throw badRequest('invalid guild config', parsed.error.issues);
    await this.db
      .insert(s.guildConfigs)
      .values({ guildId, data: parsed.data as GuildConfigData })
      .onConflictDoUpdate({ target: s.guildConfigs.guildId, set: { data: parsed.data as GuildConfigData, updatedAt: new Date() } });
    await this.audit.log('admin', 'guild.config.updated', { actorId, target: guildId });
    return parsed.data;
  }

  async allConfigs() {
    return this.db.select().from(s.guildConfigs);
  }

  preview(input: z.infer<typeof announcementSchema>): MessagePayload {
    const color = input.channelKind === 'sports' ? COLORS.football : input.channelKind === 'movies' ? COLORS.cinema : COLORS.brand;
    const buttons = [...input.buttons.map((b) => ({ label: b.label, url: b.url }))];
    if (input.link) buttons.unshift({ label: '▶︎ NEXUS+', url: new URL(input.link, this.publicUrl).toString() });
    return { title: input.title, body: input.body, color, buttons, footer: 'NEXUS+' };
  }

  async announce(raw: unknown, actor: { id: string; canEveryone: boolean }) {
    const parsed = announcementSchema.safeParse(raw);
    if (!parsed.success) throw badRequest('invalid announcement', parsed.error.issues);
    const input = parsed.data;
    const cfg = await this.config(input.guildId);
    const channelId = cfg.channels[input.channelKind];
    if (!channelId) throw badRequest(`no ${input.channelKind} channel configured`);
    if (input.mentionEveryone) {
      if (!actor.canEveryone) throw forbidden('not allowed to use @everyone');
      if (!cfg.allowEveryone) throw forbidden('@everyone is disabled for this server');
      if (!input.confirmEveryone) throw badRequest('@everyone requires explicit confirmation');
      const used = await this.db
        .select({ c: count() })
        .from(s.announcements)
        .where(and(eq(s.announcements.guildId, input.guildId), eq(s.announcements.mentionEveryone, true), notInArray(s.announcements.status, ['failed', 'cancelled']), gte(s.announcements.createdAt, new Date(Date.now() - 86_400_000))));
      // Failed or cancelled announcements pinged nobody, so they do not use up the daily allowance.
      if ((used[0]?.c ?? 0) >= cfg.everyoneDailyLimit) throw forbidden('daily @everyone limit reached');
    }
    const [row] = await this.db
      .insert(s.announcements)
      .values({
        guildId: input.guildId,
        channelKind: input.channelKind,
        kind: input.kind,
        content: input,
        mentionEveryone: input.mentionEveryone,
        mentionRole: input.mentionRole,
        createdBy: actor.id,
        scheduledFor: input.scheduledFor ? new Date(input.scheduledFor) : new Date(),
        status: 'scheduled',
      })
      .returning();
    await this.audit.log('admin', 'announcement.created', { actorId: actor.id, target: row!.id, meta: { everyone: input.mentionEveryone, scheduled: !!input.scheduledFor } });
    if (!input.scheduledFor || new Date(input.scheduledFor) <= new Date()) return this.send(row!.id);
    return row!;
  }

  /** Automatic announcement for scheduled events (deduplicated). */
  async autoAnnounce(guildId: string, channelKind: 'movies' | 'sports' | 'parties', dedupeKey: string, payload: { title: string; body: string; link?: string }) {
    const cfg = await this.config(guildId);
    if (!cfg.channels[channelKind]) return null;
    const [row] = await this.db
      .insert(s.announcements)
      .values({ guildId, channelKind, kind: 'party', content: { ...payload, buttons: [] }, mentionRole: !!cfg.subscriptionRoles[channelKind], dedupeKey, scheduledFor: new Date() })
      .onConflictDoNothing()
      .returning();
    if (!row) return null;
    return this.send(row.id);
  }

  async send(id: string) {
    const row = await this.db.query.announcements.findFirst({ where: eq(s.announcements.id, id) });
    if (!row || row.status !== 'scheduled') return row;
    const cfg = await this.config(row.guildId);
    const content = row.content as z.infer<typeof announcementSchema>;
    const channelId = cfg.channels[row.channelKind as 'movies' | 'sports' | 'parties'];
    try {
      if (!channelId) throw new Error('channel not configured');
      const payload = this.preview({ ...content, buttons: content.buttons ?? [], channelKind: row.channelKind as 'movies' });
      const roleId = row.mentionRole ? cfg.subscriptionRoles[row.channelKind as 'movies'] ?? null : null;
      const messageId = await this.bridge.postMessage(channelId, payload, { mentionEveryone: row.mentionEveryone, roleId });
      const [up] = await this.db.update(s.announcements).set({ status: 'sent', messageId, sentAt: new Date() }).where(eq(s.announcements.id, id)).returning();
      return up;
    } catch (err) {
      const [up] = await this.db.update(s.announcements).set({ status: 'failed', error: (err as Error).message.slice(0, 300) }).where(eq(s.announcements.id, id)).returning();
      return up;
    }
  }

  async processScheduled() {
    const due = await this.db.select({ id: s.announcements.id }).from(s.announcements).where(and(eq(s.announcements.status, 'scheduled'), lte(s.announcements.scheduledFor, new Date())));
    for (const d of due) await this.send(d.id);
    return due.length;
  }

  async listAnnouncements(limit = 50) {
    return this.db.select().from(s.announcements).orderBy(desc(s.announcements.createdAt)).limit(limit);
  }

  async cancel(id: string, actorId: string) {
    await this.db.update(s.announcements).set({ status: 'cancelled' }).where(and(eq(s.announcements.id, id), eq(s.announcements.status, 'scheduled')));
    await this.audit.log('admin', 'announcement.cancelled', { actorId, target: id });
  }

  // ---------- temporary rooms ----------

  async createPartyRoom(guildId: string, partyId: string, name: string) {
    const cfg = await this.config(guildId);
    const id = await this.bridge.createTempVoice(guildId, `🍿 ${name}`, cfg.tempVoiceCategoryId);
    if (!id) return null;
    await this.db.insert(s.tempChannels).values({ channelId: id, guildId, partyId });
    await this.db.update(s.parties).set({ voiceChannelId: id }).where(eq(s.parties.id, partyId));
    return id;
  }

  /** Delete ONLY rooms the system created, once their session ended and they are empty. */
  async cleanupRooms() {
    const rows = await this.db
      .select({ t: s.tempChannels, p: s.parties })
      .from(s.tempChannels)
      .leftJoin(s.parties, eq(s.parties.id, s.tempChannels.partyId))
      .where(isNull(s.tempChannels.deletedAt));
    let deleted = 0;
    for (const { t, p } of rows) {
      const ended = !p || p.status === 'ended';
      if (!ended) continue;
      const res = await this.bridge.deleteTempVoiceIfEmpty(t.channelId);
      if (res === 'deleted' || res === 'missing') {
        await this.db.update(s.tempChannels).set({ deletedAt: new Date() }).where(eq(s.tempChannels.channelId, t.channelId));
        if (res === 'deleted') deleted++;
      }
    }
    return deleted;
  }

  // ---------- subscription roles (opt-in) ----------

  async toggleSubscriptionRole(guildId: string, discordId: string, kind: 'movies' | 'sports' | 'parties', add: boolean) {
    const cfg = await this.config(guildId);
    const roleId = cfg.subscriptionRoles[kind];
    if (!roleId) throw badRequest('no subscription role configured for this category');
    await this.bridge.setMemberRole(guildId, discordId, roleId, add);
  }

  async createSubscriptionRole(guildId: string, kind: 'movies' | 'sports' | 'parties', actorId: string) {
    const names = { movies: 'NEXUS+ 🍿 Cinema', sports: 'NEXUS+ ⚽ Football', parties: 'NEXUS+ 👥 Parties' };
    const roleId = await this.bridge.createSubscriptionRole(guildId, names[kind]);
    const cfg = await this.config(guildId);
    await this.updateConfig(guildId, { subscriptionRoles: { ...cfg.subscriptionRoles, [kind]: roleId } }, actorId);
    return roleId;
  }
}

/** Discord DM delivery channel for the notification engine. */
export class DiscordDmSender implements ChannelSender {
  readonly channel = 'discord_dm' as const;
  constructor(private readonly bridge: DiscordBridge, private readonly publicUrl: string) {}
  ready() {
    return this.bridge.ready();
  }
  async send(user: { discordId: string; isDemo: boolean }, n: NotificationRow) {
    if (user.isDemo) throw new DeliveryError('demo users have no Discord account', true);
    const color = n.category === 'football' ? COLORS.football : n.category === 'cinema' ? COLORS.cinema : n.category === 'system' ? COLORS.system : COLORS.brand;
    await this.bridge.sendDm(user.discordId, {
      title: n.title,
      body: n.body,
      color,
      buttons: [
        ...(n.link ? [{ label: 'فتح | Open', url: new URL(n.link, this.publicUrl).toString() }] : []),
        { label: '🔕 الإعدادات | Settings', url: new URL('/notifications/settings', this.publicUrl).toString() },
      ],
      footer: 'NEXUS+ · /mute لكتم الإشعارات مؤقتًا',
    });
  }
}
