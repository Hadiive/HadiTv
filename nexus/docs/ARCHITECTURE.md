# Architecture

## Overview

```
 Browser / PWA            Discord client (Activity iframe)        Discord (slash commands, DMs)
      │  cookie session           │  bearer session token                 │ gateway + REST
      ▼                           ▼                                       ▼
 ┌──────────────────────────────────────────────────────────────────────────────────┐
 │ Caddy (TLS)  →  Fastify server (single Node.js process)                          │
 │   /api/*  REST      /ws  WebSocket hub      static SPA (apps/web/dist)            │
 │   services: users · library · catalog · recommendations · football · parties     │
 │             notifications · guild · backups · monitor · webpush · audit          │
 │   ProviderRegistry (circuit breakers) → TMDB · TVmaze · football-data · API-Football│
 │                     · demo providers · personal library · Stremio addons · RD    │
 │   Scheduler (core/secondary jobs, load shedding)   discord.js bot bridge         │
 └──────────────────────────────────────────────────────────────────────────────────┘
                                   │
                              PostgreSQL 16 (all state, cache, events, audit)
```

Video bytes from external sources never pass through the server: the client plays them directly. Only files in the **Personal Media Library** (`MEDIA_DIR`) are streamed by the server (HTTP range, no transcoding).

## Packages

### `packages/shared` (pure logic, no I/O)

| Module | Purpose |
|---|---|
| `roles.ts` | RBAC: roles `owner > admin > moderator > member > guest`, permission sets, `canAssignRole`. |
| `types.ts` | Domain types (titles, matches, streams), zod schemas for preferences, notification settings, rules, parties, progress; `HOME_SECTIONS`. |
| `notifications/catalog.ts` | 44 event types in 4 categories with defaults (enabled, channels, priority, spoiler/mandatory/scoping flags). |
| `notifications/engine.ts` | `decide(event, profile, now)` — deterministic per-user decision (deliver/defer/digest/suppress). |
| `sync.ts` | Server-authoritative playback state, clock-offset estimation, drift correction, vote threshold. |
| `party.ts` | WebSocket protocol (`ClientMessage`, `ServerMessage`, `PartyView`), allowed reactions. |
| `search.ts` | Arabic/Latin normalisation, typo-tolerant matching, ranking. |
| `recommend.ts` | Content-based scoring, hidden gems, fairness-aware group recommendations, weighted random pick. |
| `compatibility.ts` | Pre-playback media compatibility report (container/codec/engine/reasons). |
| `time.ts` | Time-zone helpers (local parts, windows across midnight, local dates). |

### `apps/server`

- **Composition root** `app.ts`: loads config, runs migrations at boot, builds every service, registers providers by priority, HTTP plugins (cookie, helmet/CSP, compress, rate-limit, websocket), routes, SPA fallback, and the background scheduler (only when `background: true`, i.e. not in tests).
- **Auth** (`auth/guard.ts`): resolves a session from `Authorization: Bearer <token>` (Discord Activity) or the `nx_session` cookie (web); enforces CSRF + Origin for cookie-authenticated mutations; WebSocket origin guard.
- **Providers** (`providers/`): see [PROVIDER_INTEGRATION.md](PROVIDER_INTEGRATION.md).
- **Cache** (`lib/cache.ts`): two tiers (in-memory LRU of 2000 entries + `cache_entries` table) with *stale-while-error*: when a provider fails, the last value is served (default stale window = 24 × TTL) and flagged `stale: true`. In-flight loads are de-duplicated.
- **Realtime hub** (`realtime/hub.ts`): in-memory maps of user → sockets and party → connected users. Sends notifications live and broadcasts party state.
- **Scheduler** (`jobs/scheduler.ts`): in-process interval jobs. `secondary` jobs are skipped when the load monitor reports `elevated`/`critical`.
- **Load monitor** (`services/monitor.ts`): samples CPU, memory, event-loop lag, disk and DB pool every 10 s. Levels: `normal`, `elevated` (lag > 60 ms, system memory > 85 %, load/cores > 1.5 or > 3 waiting DB clients), `critical` (lag > 200 ms, memory > 92 %, load/cores > 2.5, > 10 waiting). At `critical`: new parties are refused, football polling TTLs triple, admins get a `system.maintenance` alert.
- **Discord bridge** (`bot/bridge.ts`): `DiscordJsBridge` (intents `Guilds` + `GuildVoiceStates` only — no privileged intents) or `NullBridge` when no bot token. Everything except Discord delivery works without the bot.

### Scheduled jobs

| Job | Every | Priority | Does |
|---|---|---|---|
| `notifications.due` | 30 s | core | Deliver deferred/retrying notifications, re-surface snoozed ones. |
| `notifications.digests` | 60 s | core | Build per-user football daily / cinema weekly digests at the user's local time. |
| `parties.scheduled` | 60 s | core | Activate scheduled parties; 30-minute movie-night reminders. |
| `parties.sweep` | 30 min | secondary | End parties older than 6 h with nobody connected. |
| `announcements.scheduled` | 60 s | core | Post due Discord announcements. |
| `guild.cleanupRooms` | 5 min | secondary | Delete empty temporary voice rooms the bot created for ended parties. |
| `football.tick` | 60 s | core | Poll matches (yesterday/today/tomorrow, Asia/Riyadh), diff snapshots, emit idempotent events. |
| `monitor.sample` | 10 s | core | Load sampling. |
| `cache.purge` | 6 h | secondary | Remove expired cache rows. |
| `providers.health` | 15 min | secondary | Health-check configured keyed providers. |
| `sessions.cleanup` | 24 h | secondary | Delete expired sessions. |
| `events.cleanup` | 24 h | secondary | Delete processed events older than 30 days. |
| `backups.daily` | 30 min check | core | At `BACKUP_CRON_HOUR` (server local time): `pg_dump`, verify, enforce retention. |

## Key flows

### Login
- **Web:** `GET /api/auth/discord` → Discord OAuth2 (`identify` scope, `state` in a short-lived cookie) → `GET /api/auth/discord/callback` → code exchange → account upsert (allowlist / invite / access mode) → session cookie → redirect to `/`, `/welcome` (onboarding) or `/pending`.
- **Discord Activity:** the client calls the Embedded App SDK `authorize()`, posts the code to `POST /api/auth/activity`; the server exchanges it and returns `{ accessToken, sessionToken, user }`. The Discord access token is returned once for the SDK's `authenticate()` and never stored. The client then uses `Authorization: Bearer <sessionToken>`.
- **Dev:** `POST /api/auth/dev` with a demo persona (development only).

### Catalogue and playback
`GET /api/home` assembles all visible home sections in one call (respecting the user's hidden/ordered sections). Titles come from the highest-priority metadata provider that returns results. `GET /api/titles/:id/sources` resolves sources **for the current user only** from all active stream providers and classifies availability (`playable`, `external`, `coming_soon`, `unavailable`). The client runs `checkCompatibility()` before playing. Progress is saved per user (`POST /api/progress`) independently of parties.

### Watch party sync
The server holds the authoritative `PlaybackState` `{playing, position, updatedAt, rate, seq}`. Clients estimate their clock offset with `ping/pong` (median of the fastest half of samples), compute `expectedPosition`, and correct drift: < 0.25 s ignore, 0.25–2 s nudge `playbackRate` by up to ±0.05, ≥ 2 s hard seek. Controls are permission-checked (host mode / democracy votes). Chat is relayed only, never stored.

### Football and notifications
`football.tick` stores match snapshots in `matches`, diffs them against the previous snapshot and emits events (kick-off, goals, cards, half/full time, reminders, lineups, postponements…) with deterministic `dedupeKey`s (`fb:<matchId>:<what>`). `NotificationService.emit()` stores the event once (unique `dedupe_key`), runs `decide()` for every recipient and persists one row per user (unique `(user_id, dedupe_key)`), then delivers. See [NOTIFICATIONS_GUIDE.md](NOTIFICATIONS_GUIDE.md).

## Deployment modes

`NEXUS_MODE` = `development | lightweight | media`. In the current server build it is informational (shown in admin/status); the practical differences are deployment choices:

- **development** — `pnpm dev`, local PostgreSQL, demo content and dev login available.
- **lightweight** — Docker Compose: app + PostgreSQL + Caddy. Metadata/football from APIs, video streamed directly from sources to viewers. Smallest VPS.
- **media** — lightweight plus a mounted `MEDIA_DIR` volume for the Personal Media Library (served by the app with HTTP range requests). Needs disk and bandwidth. No transcoding.

## Scaling constraints

Single instance by design (~10 users): party live state, votes, countdown timers, the socket hub and the image-proxy cache are in process memory. Restarting the server drops live party state (the persisted playback state and members survive; clients reconnect).
