import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { NotificationSettings, Preferences } from '@nexus/shared';
import type { PlaybackState } from '@nexus/shared';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const now = (name: string) => ts(name).notNull().defaultNow();

// ---------------- Identity & access ----------------

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    discordId: text('discord_id').notNull(),
    username: text('username').notNull(),
    displayName: text('display_name').notNull(),
    avatar: text('avatar'),
    role: text('role', { enum: ['owner', 'admin', 'moderator', 'member', 'guest'] }).notNull().default('member'),
    status: text('status', { enum: ['active', 'pending', 'disabled'] }).notNull().default('pending'),
    onboarded: boolean('onboarded').notNull().default(false),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: now('created_at'),
    lastSeenAt: ts('last_seen_at'),
  },
  (t) => [uniqueIndex('users_discord_id_uq').on(t.discordId)],
);

export const allowlist = pgTable('allowlist', {
  discordId: text('discord_id').primaryKey(),
  note: text('note'),
  addedBy: uuid('added_by'),
  createdAt: now('created_at'),
});

export const platformInvites = pgTable('platform_invites', {
  code: text('code').primaryKey(),
  createdBy: uuid('created_by').notNull(),
  maxUses: integer('max_uses').notNull().default(1),
  uses: integer('uses').notNull().default(0),
  expiresAt: ts('expires_at'),
  createdAt: now('created_at'),
});

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(), // sha256(token)
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    source: text('source', { enum: ['web', 'activity', 'dev'] }).notNull(),
    userAgent: text('user_agent'),
    ipHash: text('ip_hash'),
    createdAt: now('created_at'),
    lastUsedAt: now('last_used_at'),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const preferences = pgTable('preferences', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<Preferences>().notNull(),
  updatedAt: now('updated_at'),
});

// ---------------- Catalog cache ----------------

export const titles = pgTable(
  'titles',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ['movie', 'series', 'anime'] }).notNull(),
    source: text('source').notNull(),
    title: text('title').notNull(),
    originalTitle: text('original_title'),
    year: integer('year'),
    genres: text('genres').array().notNull().default(sql`'{}'::text[]`),
    popularity: real('popularity'),
    rating: real('rating'),
    summary: jsonb('summary').notNull(), // TitleSummary snapshot
    detail: jsonb('detail'), // TitleDetail snapshot
    searchText: text('search_text').notNull().default(''),
    updatedAt: now('updated_at'),
  },
  (t) => [index('titles_kind_pop_idx').on(t.kind, t.popularity)],
);

export const cacheEntries = pgTable('cache_entries', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  freshUntil: ts('fresh_until').notNull(),
  staleUntil: ts('stale_until').notNull(),
});

// ---------------- Personal library ----------------

export const libraryItems = pgTable(
  'library_items',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    titleId: text('title_id').notNull(),
    list: text('list', { enum: ['watchlist', 'favorite', 'hidden', 'follow', 'notify'] }).notNull(),
    snapshot: jsonb('snapshot'),
    createdAt: now('created_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.titleId, t.list] }), index('library_title_idx').on(t.titleId, t.list)],
);

export const ratings = pgTable(
  'ratings',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    titleId: text('title_id').notNull(),
    rating: integer('rating').notNull(),
    createdAt: now('created_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.titleId] })],
);

/** Per-user, per-episode resume points. Independent of watch parties. */
export const watchProgress = pgTable(
  'watch_progress',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    titleId: text('title_id').notNull(),
    season: integer('season').notNull().default(0),
    episode: integer('episode').notNull().default(0),
    position: real('position').notNull(),
    duration: real('duration').notNull(),
    completed: boolean('completed').notNull().default(false),
    subtitleLang: text('subtitle_lang'),
    audioLang: text('audio_lang'),
    snapshot: jsonb('snapshot'),
    updatedAt: now('updated_at'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.titleId, t.season, t.episode] }),
    index('progress_user_updated_idx').on(t.userId, t.updatedAt),
  ],
);

export const watchHistory = pgTable(
  'watch_history',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    titleId: text('title_id').notNull(),
    season: integer('season').notNull().default(0),
    episode: integer('episode').notNull().default(0),
    secondsWatched: real('seconds_watched').notNull().default(0),
    completed: boolean('completed').notNull().default(false),
    partyId: uuid('party_id'),
    snapshot: jsonb('snapshot'),
    watchedAt: now('watched_at'),
  },
  (t) => [index('history_user_idx').on(t.userId, t.watchedAt)],
);

export const searchHistory = pgTable(
  'search_history',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    query: text('query').notNull(),
    createdAt: now('created_at'),
  },
  (t) => [index('search_user_idx').on(t.userId, t.createdAt)],
);

export const footballFollows = pgTable(
  'football_follows',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['team', 'competition'] }).notNull(),
    refId: text('ref_id').notNull(),
    name: text('name').notNull(),
    crest: text('crest'),
    createdAt: now('created_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.refId] }), index('ff_ref_idx').on(t.kind, t.refId)],
);

export const friendFollows = pgTable(
  'friend_follows',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    friendId: uuid('friend_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: now('created_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.friendId] })],
);

// ---------------- Providers ----------------

export const providerSettings = pgTable('provider_settings', {
  id: text('id').primaryKey(),
  enabled: boolean('enabled').notNull().default(true),
  priority: integer('priority').notNull().default(100),
  config: jsonb('config').notNull().default({}),
  status: text('status', { enum: ['ok', 'degraded', 'down', 'disabled', 'unconfigured'] }).notNull().default('ok'),
  lastCheckAt: ts('last_check_at'),
  lastError: text('last_error'),
  failureCount: integer('failure_count').notNull().default(0),
  requestCount: integer('request_count').notNull().default(0),
  updatedAt: now('updated_at'),
});

/** Personal provider credentials (e.g. a user's own Real-Debrid token), AES-256-GCM encrypted. */
export const userProviderCredentials = pgTable(
  'user_provider_credentials',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    secret: text('secret').notNull(),
    label: text('label'),
    createdAt: now('created_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.provider] })],
);

export const userAddons = pgTable(
  'user_addons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    manifestUrl: text('manifest_url').notNull(), // encrypted (may embed personal config)
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    resources: text('resources').array().notNull().default(sql`'{}'::text[]`),
    createdAt: now('created_at'),
  },
  (t) => [index('addons_user_idx').on(t.userId)],
);

export const mediaItems = pgTable('media_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  titleId: text('title_id').notNull(),
  season: integer('season').notNull().default(0),
  episode: integer('episode').notNull().default(0),
  path: text('path').notNull(),
  container: text('container'),
  videoCodec: text('video_codec'),
  audioCodec: text('audio_codec'),
  sizeBytes: real('size_bytes'),
  subtitles: jsonb('subtitles').notNull().default([]),
  license: text('license').notNull(),
  addedBy: uuid('added_by'),
  createdAt: now('created_at'),
});

// ---------------- Football ----------------

export const matches = pgTable(
  'matches',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    competitionId: text('competition_id').notNull(),
    homeId: text('home_id').notNull(),
    awayId: text('away_id').notNull(),
    kickoff: ts('kickoff').notNull(),
    status: text('status').notNull(),
    data: jsonb('data').notNull(),
    updatedAt: now('updated_at'),
  },
  (t) => [index('matches_kickoff_idx').on(t.kickoff), index('matches_teams_idx').on(t.homeId, t.awayId)],
);

// ---------------- Watch parties ----------------

export const parties = pgTable(
  'parties',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    hostId: uuid('host_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    visibility: text('visibility', { enum: ['friends', 'invite_only', 'private'] }).notNull(),
    mode: text('mode', { enum: ['host', 'democracy'] }).notNull(),
    memberControl: boolean('member_control').notNull().default(false),
    titleId: text('title_id'),
    season: integer('season'),
    episode: integer('episode'),
    matchId: text('match_id'),
    scheduledAt: ts('scheduled_at'),
    status: text('status', { enum: ['scheduled', 'lobby', 'countdown', 'playing', 'ended'] }).notNull().default('lobby'),
    maxParticipants: integer('max_participants').notNull().default(12),
    chatEnabled: boolean('chat_enabled').notNull().default(true),
    playback: jsonb('playback').$type<PlaybackState>().notNull(),
    guildId: text('guild_id'),
    voiceChannelId: text('voice_channel_id'),
    snapshot: jsonb('snapshot'),
    createdAt: now('created_at'),
    endedAt: ts('ended_at'),
  },
  (t) => [uniqueIndex('parties_code_uq').on(t.code), index('parties_status_idx').on(t.status)],
);

export const partyMembers = pgTable(
  'party_members',
  {
    partyId: uuid('party_id').notNull().references(() => parties.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['host', 'cohost', 'member'] }).notNull().default('member'),
    invited: boolean('invited').notNull().default(false),
    banned: boolean('banned').notNull().default(false),
    joinedAt: ts('joined_at'),
    leftAt: ts('left_at'),
  },
  (t) => [primaryKey({ columns: [t.partyId, t.userId] })],
);

// ---------------- Notifications ----------------

export const notificationSettings = pgTable('notification_settings', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<NotificationSettings>().notNull(),
  updatedAt: now('updated_at'),
});

export const notificationRules = pgTable(
  'notification_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    mode: text('mode', { enum: ['always', 'only', 'never'] }).notNull(),
    eventTypes: text('event_types').array().notNull().default(sql`'{}'::text[]`),
    categories: text('categories').array().notNull().default(sql`'{}'::text[]`),
    conditions: jsonb('conditions').notNull().default({}),
    channels: text('channels').array(),
    priority: text('priority'),
    createdAt: now('created_at'),
  },
  (t) => [index('rules_user_idx').on(t.userId)],
);

/** Domain events — idempotent by dedupe_key. */
export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dedupeKey: text('dedupe_key').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    occurredAt: ts('occurred_at').notNull(),
    expiresAt: ts('expires_at'),
    processedAt: ts('processed_at'),
    createdAt: now('created_at'),
  },
  (t) => [uniqueIndex('events_dedupe_uq').on(t.dedupeKey), index('events_unprocessed_idx').on(t.processedAt)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id'),
    dedupeKey: text('dedupe_key').notNull(),
    type: text('type').notNull(),
    category: text('category').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    link: text('link'),
    priority: text('priority').notNull(),
    channels: text('channels').array().notNull(),
    status: text('status', { enum: ['pending', 'deferred', 'digest', 'sent', 'partial', 'failed', 'suppressed', 'digested'] }).notNull(),
    reason: text('reason'),
    scheduledFor: ts('scheduled_for'),
    expiresAt: ts('expires_at'),
    deliveries: jsonb('deliveries').notNull().default({}),
    attempts: integer('attempts').notNull().default(0),
    readAt: ts('read_at'),
    snoozedUntil: ts('snoozed_until'),
    createdAt: now('created_at'),
    sentAt: ts('sent_at'),
  },
  (t) => [
    uniqueIndex('notifications_user_dedupe_uq').on(t.userId, t.dedupeKey),
    index('notifications_user_created_idx').on(t.userId, t.createdAt),
    index('notifications_status_sched_idx').on(t.status, t.scheduledFor),
  ],
);

export const channelStatus = pgTable(
  'channel_status',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    state: text('state', { enum: ['ok', 'failing', 'blocked'] }).notNull().default('ok'),
    failures: integer('failures').notNull().default(0),
    lastError: text('last_error'),
    retryAfter: ts('retry_after'),
    updatedAt: now('updated_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.channel] })],
);

export const pushSubscriptions = pgTable('push_subscriptions', {
  endpoint: text('endpoint').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  keys: jsonb('keys').$type<{ p256dh: string; auth: string }>().notNull(),
  userAgent: text('user_agent'),
  createdAt: now('created_at'),
});

// ---------------- Discord guild integration ----------------

export interface GuildConfigData {
  channels: { movies?: string | null; sports?: string | null; parties?: string | null };
  subscriptionRoles: { movies?: string | null; sports?: string | null; parties?: string | null };
  announcerRoleIds: string[];
  tempVoiceCategoryId?: string | null;
  allowEveryone: boolean;
  everyoneDailyLimit: number;
  voiceRadar: boolean;
}

export const guildConfigs = pgTable('guild_configs', {
  guildId: text('guild_id').primaryKey(),
  data: jsonb('data').$type<GuildConfigData>().notNull(),
  updatedAt: now('updated_at'),
});

export const announcements = pgTable('announcements', {
  id: uuid('id').primaryKey().defaultRandom(),
  guildId: text('guild_id').notNull(),
  channelKind: text('channel_kind').notNull(),
  kind: text('kind').notNull(),
  content: jsonb('content').notNull(),
  mentionEveryone: boolean('mention_everyone').notNull().default(false),
  mentionRole: boolean('mention_role').notNull().default(false),
  dedupeKey: text('dedupe_key'),
  createdBy: uuid('created_by'),
  scheduledFor: ts('scheduled_for'),
  status: text('status', { enum: ['scheduled', 'sent', 'failed', 'cancelled'] }).notNull().default('scheduled'),
  messageId: text('message_id'),
  error: text('error'),
  createdAt: now('created_at'),
  sentAt: ts('sent_at'),
}, (t) => [uniqueIndex('announcements_dedupe_uq').on(t.dedupeKey)]);

export const tempChannels = pgTable('temp_channels', {
  channelId: text('channel_id').primaryKey(),
  guildId: text('guild_id').notNull(),
  partyId: uuid('party_id'),
  createdAt: now('created_at'),
  deletedAt: ts('deleted_at'),
});

// ---------------- Ops ----------------

export const jobs = pgTable(
  'jobs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull().default({}),
    uniqueKey: text('unique_key'),
    runAt: ts('run_at').notNull().defaultNow(),
    status: text('status', { enum: ['queued', 'running', 'done', 'failed'] }).notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    lockedAt: ts('locked_at'),
    lastError: text('last_error'),
    createdAt: now('created_at'),
  },
  (t) => [uniqueIndex('jobs_unique_key_uq').on(t.uniqueKey), index('jobs_due_idx').on(t.status, t.runAt)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    actorId: uuid('actor_id'),
    category: text('category', { enum: ['auth', 'admin', 'security', 'privacy', 'system'] }).notNull(),
    action: text('action').notNull(),
    target: text('target'),
    meta: jsonb('meta').notNull().default({}),
    ipHash: text('ip_hash'),
    createdAt: now('created_at'),
  },
  (t) => [index('audit_created_idx').on(t.createdAt), index('audit_category_idx').on(t.category, t.createdAt)],
);

export const backups = pgTable('backups', {
  id: uuid('id').primaryKey().defaultRandom(),
  file: text('file').notNull(),
  kind: text('kind', { enum: ['manual', 'scheduled', 'pre_restore'] }).notNull(),
  sizeBytes: real('size_bytes'),
  sha256: text('sha256'),
  status: text('status', { enum: ['running', 'ok', 'failed', 'verified', 'corrupt'] }).notNull(),
  error: text('error'),
  verifiedAt: ts('verified_at'),
  createdAt: now('created_at'),
});

export const systemKv = pgTable('system_kv', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: now('updated_at'),
});
