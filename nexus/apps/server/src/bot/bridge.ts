import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  DiscordAPIError,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  PermissionFlagsBits,
  type Guild,
  type GuildBasedChannel,
} from 'discord.js';
import { DeliveryError } from '../services/notifications.js';

export interface MessagePayload {
  title: string;
  body: string;
  link?: string | null;
  color?: number;
  buttons?: Array<{ label: string; url?: string; customId?: string }>;
  footer?: string;
}

export interface FeatureCheck {
  key: string;
  label: { ar: string; en: string };
  state: 'available' | 'limited' | 'unavailable';
  detail: { ar: string; en: string };
}

export interface DiscordBridge {
  enabled: boolean;
  ready(): boolean;
  status(): { enabled: boolean; connected: boolean; tag?: string; guilds: number; lastError: string | null; latencyMs: number | null };
  sendDm(discordId: string, payload: MessagePayload): Promise<void>;
  postMessage(channelId: string, payload: MessagePayload, opts?: { mentionEveryone?: boolean; roleId?: string | null }): Promise<string>;
  diagnose(guildId: string, cfg?: { channels?: Record<string, string | null | undefined> }): Promise<FeatureCheck[]>;
  isGuildMember(guildId: string, discordId: string): Promise<boolean | null>;
  createTempVoice(guildId: string, name: string, categoryId?: string | null): Promise<string | null>;
  deleteTempVoiceIfEmpty(channelId: string): Promise<'deleted' | 'not_empty' | 'missing' | 'failed'>;
  listChannels(guildId: string): Promise<Array<{ id: string; name: string; type: string }>>;
  listRoles(guildId: string): Promise<Array<{ id: string; name: string; manageable: boolean }>>;
  setMemberRole(guildId: string, discordId: string, roleId: string, add: boolean): Promise<void>;
  createSubscriptionRole(guildId: string, name: string): Promise<string>;
  guilds(): Array<{ id: string; name: string }>;
  client: Client | null;
}

export const COLORS = { brand: 0x7c5cff, football: 0x2be38b, cinema: 0xff4d6d, system: 0x64748b, warn: 0xf59e0b };

export function buildEmbed(p: MessagePayload) {
  const embed = new EmbedBuilder().setTitle(p.title.slice(0, 256)).setColor(p.color ?? COLORS.brand);
  if (p.body) embed.setDescription(p.body.slice(0, 4000));
  if (p.footer) embed.setFooter({ text: p.footer.slice(0, 200) });
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  const buttons = (p.buttons ?? []).slice(0, 5).map((b) =>
    b.url ? new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(b.label.slice(0, 80)).setURL(b.url) : new ButtonBuilder().setStyle(ButtonStyle.Secondary).setLabel(b.label.slice(0, 80)).setCustomId(b.customId!.slice(0, 100)),
  );
  if (buttons.length) rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons));
  return { embeds: [embed], components: rows };
}

/** Bot permissions we may use, and what each unlocks. Administrator is never required. */
export const PERMISSION_FEATURES: Array<{ key: string; perms: bigint[]; label: { ar: string; en: string }; channelKey?: string }> = [
  { key: 'announcements', perms: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks], label: { ar: 'إعلانات التجمعات والقنوات', en: 'Group announcements' } },
  { key: 'temp_voice', perms: [PermissionFlagsBits.ManageChannels], label: { ar: 'الرومات الصوتية المؤقتة', en: 'Temporary voice rooms' } },
  { key: 'sub_roles', perms: [PermissionFlagsBits.ManageRoles], label: { ar: 'رتب الاشتراك الاختيارية', en: 'Optional subscription roles' } },
  { key: 'mention_everyone', perms: [PermissionFlagsBits.MentionEveryone], label: { ar: 'استخدام @everyone (اختياري للمسؤولين)', en: '@everyone (optional, admins)' } },
  { key: 'voice_radar', perms: [PermissionFlagsBits.ViewChannel], label: { ar: 'رادار تجمع الأصدقاء في الرومات الصوتية', en: 'Friends voice radar' } },
];

export class NullBridge implements DiscordBridge {
  enabled = false;
  client = null;
  ready() {
    return false;
  }
  status() {
    return { enabled: false, connected: false, guilds: 0, lastError: 'DISCORD_BOT_TOKEN not configured', latencyMs: null };
  }
  async sendDm(): Promise<void> {
    throw new DeliveryError('Discord bot not configured', false);
  }
  async postMessage(): Promise<string> {
    throw new Error('Discord bot not configured');
  }
  async diagnose(): Promise<FeatureCheck[]> {
    return [{ key: 'bot', label: { ar: 'البوت', en: 'Bot' }, state: 'unavailable', detail: { ar: 'لم يتم إعداد توكن البوت', en: 'Bot token not configured' } }];
  }
  async isGuildMember() {
    return null;
  }
  async createTempVoice() {
    return null;
  }
  async deleteTempVoiceIfEmpty() {
    return 'missing' as const;
  }
  async listChannels() {
    return [];
  }
  async listRoles() {
    return [];
  }
  async setMemberRole() {
    throw new Error('Discord bot not configured');
  }
  async createSubscriptionRole(): Promise<string> {
    throw new Error('Discord bot not configured');
  }
  guilds() {
    return [];
  }
}

/** discord.js bridge. Needs only non-privileged intents (Guilds, GuildVoiceStates). */
export class DiscordJsBridge implements DiscordBridge {
  enabled = true;
  client: Client;
  private lastError: string | null = null;

  constructor(private readonly token: string) {
    this.client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
    this.client.on(Events.Error, (e) => (this.lastError = e.message));
    this.client.on(Events.ShardDisconnect, () => (this.lastError = 'gateway disconnected'));
    this.client.on(Events.ShardResume, () => (this.lastError = null));
  }

  async start() {
    await this.client.login(this.token);
  }

  async stop() {
    await this.client.destroy();
  }

  ready() {
    return this.client.isReady();
  }

  status() {
    return {
      enabled: true,
      connected: this.client.isReady(),
      tag: this.client.user?.tag,
      guilds: this.client.guilds.cache.size,
      lastError: this.lastError,
      latencyMs: this.client.ws.ping >= 0 ? this.client.ws.ping : null,
    };
  }

  guilds() {
    return this.client.guilds.cache.map((g) => ({ id: g.id, name: g.name }));
  }

  async sendDm(discordId: string, payload: MessagePayload) {
    if (!this.client.isReady()) throw new DeliveryError('bot offline', false);
    try {
      const user = await this.client.users.fetch(discordId);
      await user.send(buildEmbed(payload));
    } catch (err) {
      if (err instanceof DiscordAPIError) {
        // 50007: cannot send messages to this user; 50278: no mutual guilds.
        if (err.code === 50007 || err.code === 50278 || err.code === 10013) throw new DeliveryError(`dm_closed:${err.code}`, true);
        if (err.status === 429) throw new DeliveryError('rate_limited', false);
      }
      throw new DeliveryError((err as Error).message, false);
    }
  }

  private async guild(guildId: string): Promise<Guild | null> {
    return this.client.guilds.cache.get(guildId) ?? (await this.client.guilds.fetch(guildId).catch(() => null));
  }

  async postMessage(channelId: string, payload: MessagePayload, opts: { mentionEveryone?: boolean; roleId?: string | null } = {}) {
    const ch = await this.client.channels.fetch(channelId);
    if (!ch || !ch.isTextBased() || !('send' in ch)) throw new Error('channel not found or not text');
    const content = opts.mentionEveryone ? '@everyone' : opts.roleId ? `<@&${opts.roleId}>` : undefined;
    const msg = await ch.send({
      ...buildEmbed(payload),
      content,
      allowedMentions: opts.mentionEveryone ? { parse: ['everyone'] } : opts.roleId ? { roles: [opts.roleId] } : { parse: [] },
    });
    return msg.id;
  }

  async diagnose(guildId: string, cfg: { channels?: Record<string, string | null | undefined> } = {}): Promise<FeatureCheck[]> {
    const g = await this.guild(guildId);
    if (!g) {
      return [{ key: 'guild', label: { ar: 'السيرفر', en: 'Server' }, state: 'unavailable', detail: { ar: 'البوت غير موجود في هذا السيرفر (يمكن استخدام التطبيق عبر User Install فقط)', en: 'Bot is not in this server (user-install features only)' } }];
    }
    const me = await g.members.fetchMe();
    const out: FeatureCheck[] = [];
    out.push({ key: 'admin', label: { ar: 'صلاحية Administrator', en: 'Administrator' }, state: 'available', detail: { ar: me.permissions.has(PermissionFlagsBits.Administrator) ? 'ممنوحة (غير مطلوبة — يُفضّل إزالتها)' : 'غير مطلوبة ✓', en: me.permissions.has(PermissionFlagsBits.Administrator) ? 'granted (not required — consider removing)' : 'not required ✓' } });
    for (const f of PERMISSION_FEATURES) {
      const missing = f.perms.filter((p) => !me.permissions.has(p));
      let state: FeatureCheck['state'] = missing.length === 0 ? 'available' : 'unavailable';
      let detail = missing.length === 0 ? { ar: 'متاحة', en: 'available' } : { ar: `تحتاج صلاحيات: ${missing.length}`, en: `missing ${missing.length} permission(s)` };
      if (f.key === 'announcements' && state === 'available') {
        const configured = Object.values(cfg.channels ?? {}).filter(Boolean) as string[];
        if (configured.length === 0) {
          state = 'limited';
          detail = { ar: 'لم يتم تحديد قنوات الإشعارات بعد (/admin)', en: 'no announcement channels configured yet (/admin)' };
        } else {
          const bad: string[] = [];
          for (const id of configured) {
            const ch = g.channels.cache.get(id) as GuildBasedChannel | undefined;
            const perms = ch ? me.permissionsIn(ch) : null;
            if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) bad.push(id);
          }
          if (bad.length) {
            state = 'limited';
            detail = { ar: `لا يمكن الإرسال في ${bad.length} من القنوات المحددة`, en: `cannot post in ${bad.length} configured channel(s)` };
          }
        }
      }
      out.push({ key: f.key, label: f.label, state, detail });
    }
    out.push({ key: 'user_install', label: { ar: 'التثبيت على الحساب الشخصي (User Install)', en: 'User Install' }, state: 'available', detail: { ar: 'لا يحتاج صلاحيات في السيرفر', en: 'needs no server permissions' } });
    return out;
  }

  async isGuildMember(guildId: string, discordId: string) {
    const g = await this.guild(guildId);
    if (!g) return null;
    const m = await g.members.fetch(discordId).catch(() => null);
    return !!m;
  }

  async createTempVoice(guildId: string, name: string, categoryId?: string | null) {
    const g = await this.guild(guildId);
    if (!g) return null;
    const me = await g.members.fetchMe();
    if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) return null;
    const ch = await g.channels.create({ name: name.slice(0, 90), type: ChannelType.GuildVoice, parent: categoryId ?? undefined, reason: 'NEXUS+ temporary watch-party room' });
    return ch.id;
  }

  async deleteTempVoiceIfEmpty(channelId: string) {
    const ch = await this.client.channels.fetch(channelId).catch(() => null);
    if (!ch) return 'missing' as const;
    if (ch.type !== ChannelType.GuildVoice) return 'failed' as const;
    if (ch.members.size > 0) return 'not_empty' as const;
    try {
      await ch.delete('NEXUS+ temporary room ended and is empty');
      return 'deleted' as const;
    } catch {
      return 'failed' as const;
    }
  }

  async listChannels(guildId: string) {
    const g = await this.guild(guildId);
    if (!g) return [];
    return g.channels.cache.filter((c) => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement || c.type === ChannelType.GuildCategory).map((c) => ({ id: c.id, name: c.name, type: ChannelType[c.type] }));
  }

  async listRoles(guildId: string) {
    const g = await this.guild(guildId);
    if (!g) return [];
    return g.roles.cache.filter((r) => r.id !== g.id && !r.managed).map((r) => ({ id: r.id, name: r.name, manageable: r.editable }));
  }

  async setMemberRole(guildId: string, discordId: string, roleId: string, add: boolean) {
    const g = await this.guild(guildId);
    if (!g) throw new Error('guild not available');
    const role = g.roles.cache.get(roleId);
    if (!role || !role.editable) throw new Error('role not manageable by the bot');
    if (role.permissions.bitfield !== 0n) throw new Error('refusing to assign a role that carries permissions');
    const m = await g.members.fetch(discordId);
    if (add) await m.roles.add(role, 'NEXUS+ opt-in subscription role');
    else await m.roles.remove(role, 'NEXUS+ opt-out subscription role');
  }

  async createSubscriptionRole(guildId: string, name: string) {
    const g = await this.guild(guildId);
    if (!g) throw new Error('guild not available');
    const role = await g.roles.create({ name: name.slice(0, 90), permissions: [], mentionable: true, reason: 'NEXUS+ opt-in notification role (no permissions)' });
    return role.id;
  }
}
