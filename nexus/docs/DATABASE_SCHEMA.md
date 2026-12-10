# Database schema

PostgreSQL 16+, managed with Drizzle ORM. Source of truth: `apps/server/src/db/schema.ts`; migrations in `apps/server/drizzle/` (applied automatically at boot and by `pnpm db:migrate`). All timestamps are `timestamptz`. "→ users (cascade)" means a foreign key to `users.id` with `ON DELETE CASCADE`, so deleting an account deletes the row.

## Identity & access

### `users`
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | random |
| discord_id | text, unique | Discord user id (demo personas use `demo-*`) |
| username, display_name | text | from Discord |
| avatar | text null | Discord avatar hash |
| role | text | `owner` \| `admin` \| `moderator` \| `member` \| `guest` (default `member`) |
| status | text | `active` \| `pending` \| `disabled` (default `pending`) |
| onboarded | bool | onboarding completed |
| is_demo | bool | demo persona |
| created_at, last_seen_at | timestamptz | |

### `allowlist`
`discord_id` (PK), `note`, `added_by` (uuid, no FK), `created_at`. Discord ids allowed to activate automatically.

### `platform_invites`
`code` (PK), `created_by`, `max_uses` (default 1), `uses`, `expires_at`, `created_at`. Invite codes activate a new account on first login.

### `sessions`
| Column | Notes |
|---|---|
| id text PK | **sha256 of the session token** (raw token never stored) |
| user_id | → users (cascade) |
| source | `web` \| `activity` \| `dev` |
| user_agent | truncated to 200 chars |
| ip_hash | HMAC of the IP with APP_SECRET (16 chars), never the raw IP |
| created_at, last_used_at, expires_at (30 days), revoked_at | |

Index: `sessions_user_idx(user_id)`.

### `preferences`
`user_id` (PK → users cascade), `data` jsonb (`Preferences`: locale, timezone, genres, kinds, homeLayout, playback, privacy, spoiler), `updated_at`.

## Catalogue cache

### `titles`
Snapshot of every title seen (offline resilience + local typo-tolerant search). `id` (PK, e.g. `tmdb:movie:157336`, `tvmaze:series:82`, `demo:movie:sintel`), `kind` (`movie|series|anime`), `source`, `title`, `original_title`, `year`, `genres` text[], `popularity`, `rating`, `summary` jsonb, `detail` jsonb, `search_text` (normalised), `updated_at`. Index `(kind, popularity)`.

### `cache_entries`
`key` (PK), `value` jsonb, `fresh_until`, `stale_until`. Second tier of the provider cache.

## Personal library

### `library_items`
PK `(user_id, title_id, list)`. `list` = `watchlist | favorite | hidden | follow | notify`. `snapshot` jsonb (title summary for offline display), `created_at`. Index `(title_id, list)`. user_id → users (cascade).

### `ratings`
PK `(user_id, title_id)`, `rating` int (1–10), `created_at`. → users (cascade).

### `watch_progress`
Per-user resume points, independent of parties. PK `(user_id, title_id, season, episode)` (season/episode `0` for films). `position`, `duration` (seconds), `completed` (≥ 92 % or < 3 min left), `subtitle_lang`, `audio_lang`, `snapshot`, `updated_at`. Index `(user_id, updated_at)`. Saved even when history is disabled (needed for resume).

### `watch_history`
`id` bigserial PK, `user_id` → users (cascade), `title_id`, `season`, `episode`, `seconds_watched`, `completed`, `party_id` (uuid, no FK), `snapshot`, `watched_at`. Index `(user_id, watched_at)`. Written only if `privacy.historyEnabled`.

### `search_history`
`id` bigserial PK, `user_id` → users (cascade), `query`, `created_at`. Written only if `privacy.searchHistoryEnabled` and query ≥ 2 chars.

### `football_follows`
PK `(user_id, kind, ref_id)`; `kind` = `team | competition`; `name`, `crest`, `created_at`. Index `(kind, ref_id)`.

### `friend_follows`
PK `(user_id, friend_id)`, both → users (cascade). Used for friend-based notifications and voice radar.

## Providers

### `provider_settings`
`id` (PK, provider id), `enabled`, `priority`, `config` jsonb (unused so far), `status` (`ok|degraded|down|disabled|unconfigured`), `last_check_at`, `last_error`, `failure_count`, `request_count`, `updated_at`. Admin-editable at runtime.

### `user_provider_credentials`
PK `(user_id, provider)`; `secret` = **AES-256-GCM sealed** token (`v1.<iv>.<tag>.<ct>`); `label` (e.g. RD username); `created_at`. Currently used for `real-debrid`. → users (cascade).

### `user_addons`
`id` uuid PK, `user_id` → users (cascade), `manifest_url` (**encrypted**, may embed personal config), `name`, `enabled`, `resources` text[], `created_at`. Max 20 per user (enforced in route).

### `media_items`
Personal Media Library entries. `id` uuid PK, `title_id`, `season`, `episode`, `path` (relative to `MEDIA_DIR`), `container`, `video_codec`, `audio_codec`, `size_bytes`, `subtitles` jsonb (`[{lang,label,file,format: vtt|srt}]`), `license` (required text), `added_by`, `created_at`.

## Football

### `matches`
`id` (PK, e.g. `fd:m:123`, `af:m:…`, `demo:m:…`), `provider`, `competition_id`, `home_id`, `away_id`, `kickoff`, `status`, `data` jsonb (full `Match`), `updated_at`. Indexes `(kickoff)`, `(home_id, away_id)`. Last-known snapshot used for event diffing and stale fallback.

## Watch parties

### `parties`
| Column | Notes |
|---|---|
| id uuid PK, code (unique, 6 chars) | |
| name, type | type ∈ `friends, invite_only, private, scheduled, football, movie_night, marathon` |
| host_id | → users (cascade) |
| visibility | `friends` \| `invite_only` \| `private` |
| mode | `host` \| `democracy`; `member_control` bool |
| title_id, season, episode, match_id | content |
| scheduled_at, status | status ∈ `scheduled, lobby, countdown, playing, ended` |
| max_participants (default 12), chat_enabled | |
| playback jsonb | authoritative `PlaybackState` |
| guild_id, voice_channel_id, snapshot | Discord integration, display snapshot |
| created_at, ended_at | |

Indexes: `parties_code_uq(code)`, `(status)`.

### `party_members`
PK `(party_id, user_id)`, both cascade. `role` (`host|cohost|member`), `invited`, `banned`, `joined_at`, `left_at`.

## Notifications

### `notification_settings`
`user_id` PK (cascade), `data` jsonb (`NotificationSettings`: per-type enable/channels, quiet hours, DND, mute, all-optional-off, daily limit, delivery mode per category, football scope, digest times), `updated_at`.

### `notification_rules`
`id` uuid PK, `user_id` (cascade), `name`, `enabled`, `mode` (`always|only|never`), `event_types` text[], `categories` text[], `conditions` jsonb, `channels` text[] null, `priority` null, `created_at`. Max 100 per user.

### `events`
Domain events, **idempotent by `dedupe_key`** (unique). `id`, `type`, `payload` jsonb, `occurred_at`, `expires_at`, `processed_at`, `created_at`. Processed events are pruned after 30 days.

### `notifications`
One row per (user, event). Unique `(user_id, dedupe_key)`.
`id`, `user_id` (cascade), `event_id`, `dedupe_key`, `type`, `category`, `title`, `body`, `link`, `priority`, `channels` text[], `status` (`pending|deferred|digest|sent|partial|failed|suppressed|digested`), `reason` (engine decision reason), `scheduled_for`, `expires_at`, `deliveries` jsonb (per channel `{ok,error,at}`), `attempts`, `read_at`, `snoozed_until`, `created_at`, `sent_at`. Indexes `(user_id, created_at)`, `(status, scheduled_for)`.

### `channel_status`
PK `(user_id, channel)`. `state` (`ok|failing|blocked`), `failures`, `last_error`, `retry_after`, `updated_at`. E.g. DMs closed ⇒ `discord_dm` = `blocked`.

### `push_subscriptions`
`endpoint` PK, `user_id` (cascade), `keys` jsonb `{p256dh, auth}`, `user_agent`, `created_at`.

## Discord guild integration

### `guild_configs`
`guild_id` PK, `data` jsonb: `channels {movies, sports, parties}`, `subscriptionRoles {…}`, `announcerRoleIds[]`, `tempVoiceCategoryId`, `allowEveryone` (default false), `everyoneDailyLimit` (0–3, default 1), `voiceRadar` (default false).

### `announcements`
`id`, `guild_id`, `channel_kind`, `kind`, `content` jsonb, `mention_everyone`, `mention_role`, `dedupe_key` (unique, for automatic announcements), `created_by`, `scheduled_for`, `status` (`scheduled|sent|failed|cancelled`), `message_id`, `error`, `created_at`, `sent_at`.

### `temp_channels`
`channel_id` PK, `guild_id`, `party_id`, `created_at`, `deleted_at`. Only rooms created by the bot are ever deleted.

## Operations

### `jobs`
Generic job queue table (`type`, `payload`, `unique_key` unique, `run_at`, `status`, `attempts`, `max_attempts`, `locked_at`, `last_error`). Defined in the schema but **not used** by the current scheduler (which is in-process).

### `audit_log`
`id` bigserial, `actor_id`, `category` (`auth|admin|security|privacy|system`), `action`, `target`, `meta` jsonb, `ip_hash`, `created_at`. Indexes `(created_at)`, `(category, created_at)`. Append-only; never stores secrets, raw IPs or watch history. Not cascaded on account deletion (`actor_id` has no FK).

### `backups`
`id`, `file` (name inside `BACKUP_DIR`), `kind` (`manual|scheduled|pre_restore`), `size_bytes`, `sha256`, `status` (`running|ok|failed|verified|corrupt`), `error`, `verified_at`, `created_at`.

### `system_kv`
`key` PK, `value` jsonb, `updated_at`. Holds auto-generated VAPID keys (`vapid`) when not provided via env.
