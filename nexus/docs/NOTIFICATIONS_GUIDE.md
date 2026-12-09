# Notifications guide

The **Personal Notification Engine** decides, per user and per event, whether and how to notify. Pure decision logic lives in `packages/shared/src/notifications/engine.ts` (`decide()`), the event catalogue in `notifications/catalog.ts`, and persistence/delivery in `apps/server/src/services/notifications.ts`.

## Pipeline

```
feature (football tick, parties, admin, provider monitor, bot voice radar…)
   └─ notifications.emit(event)
        1. INSERT events (unique dedupe_key)  ── duplicate? → stop (idempotent)
        2. recipients = event.audience ?? all active users
        3. for each recipient: build profile → decide(event, profile, now)
        4. INSERT notifications (unique (user_id, dedupe_key)) with status + reason
        5. status pending → deliver now; deferred/digest → scheduler later
```

Irrelevant suppressions (type disabled, not a followed team/title, not in audience, self, expired) are **not stored**, to keep history clean. Suppressions the user should be able to understand are stored with their reason: `spoiler_protection`, `muted`, `all_optional_disabled`, `quiet_hours_expired`, `do_not_disturb_expired`, and any `rule_*`.

## Decision order (`decide()`)

Evaluated top to bottom; the first matching step wins.

1. **Audience** — if the event has an `audience` and the user is not in it → suppress `not_in_audience`.
2. **Mandatory** (`system.security`) → deliver immediately on `in_app` + `discord_dm`, priority `critical`, bypassing every optional filter.
3. **Expired** (`expiresAt` ≤ now) → suppress `expired`.
4. **All optional disabled** → suppress `all_optional_disabled`.
5. **Spoiler protection** — event type flagged `spoiler` and spoiler protection active (enabled, `until` not passed) and this match not revealed → suppress `spoiler_protection`. Spoiler-flagged events are suppressed, not rewritten; the `safe` text variant is used for other events when spoiler protection is on.
6. **Rules** (enabled rules that apply to the type: explicit `eventTypes`, else `categories`, else all):
   - any matching `never` rule → suppress `rule_never:<id>` (wins over `always`);
   - if `only` rules exist and none matches → suppress `rule_only:<id>`;
   - first matching `always` rule is remembered.
7. **Preference & relevance** (skipped if an `always` rule matched, except the self check):
   - type disabled → `type_disabled`;
   - own action (`subjects.actorUserId` = user) → `self`;
   - `titleScoped` type and title not followed/watchlisted/notify → `title_not_followed`;
   - `footballScoped` type, scope `favorites`, and neither a followed team nor competition → `not_a_followed_team_or_competition`;
   - `cinema.genre_content` without a matching interest genre → `genre_not_followed`.
8. **Channels & priority** — channels from the `always` rule if it sets them, else the type preference (default channels from the catalogue); at least `in_app`. Priority from the rule, else the event, else the catalogue. "Important" = `high` or `critical`.
9. **Muted** (`mutedUntil` in the future) → suppress `muted` (dropped, not deferred).
10. **Do Not Disturb** (`dndUntil` in the future) → defer until `dndUntil`, unless important and `quietHours.allowImportant`. If the event would expire before then → suppress `do_not_disturb_expired`.
11. **Quiet hours** (local time zone, window may cross midnight) → defer until the window ends, same exceptions; expiring events → `quiet_hours_expired`.
12. **Digest mode** for the event's category and not important → `digest` (`digest_mode`).
13. **Daily limit** reached (count of `sent` notifications in the last 24 h ≥ `dailyLimit`) and not important → `digest` (`daily_limit_reached`).
14. Otherwise → **deliver** (`preference` or `rule_always:<id>`).

## Rules

Schema (`ruleSchema`): `name`, `enabled`, `mode` (`always | only | never`), `eventTypes[]`, `categories[]`, `conditions`, optional `channels[]`, optional `priority`. Up to 100 rules per user.

Conditions — all specified fields must match (AND); values inside a field are OR'd:
`teamIds`, `favoriteTeams` (any followed team), `competitionIds`, `titleIds`, `genres`, `kinds`, `friendIds` (actor or friends involved), `minCount` (e.g. at least N friends gathered).

Examples:
- *Always notify Al-Hilal goals by DM even if goals are off*: `always`, `eventTypes: [football.goal]`, `conditions: {teamIds: [<id>]}`, `channels: [in_app, discord_dm]`.
- *Never notify anything from competition X*: `never`, `categories: [football]`, `conditions: {competitionIds: [X]}`.
- *Only tell me about gatherings of 3+ friends*: `only`, `eventTypes: [social.friends_gathered]`, `conditions: {minCount: 3}`.

## Event catalogue

Defaults: **On** = enabled by default; channels default to `in_app` unless listed. Flags: S = spoiler (blocked by spoiler protection), T = title-scoped, F = football-scoped, M = mandatory.

### Cinema
| id | Label | Default | Priority | Flags / channels |
|---|---|---|---|---|
| cinema.movie_released | New movie released | off | low | |
| cinema.watchlist_available | Watchlist title became available | On | normal | T |
| cinema.episode_released | New episode released | On | normal | T |
| cinema.season_released | New season released | On | normal | T |
| cinema.series_announced | New series announced | off | low | |
| cinema.release_date | Movie release date | On | normal | T |
| cinema.trailer | New trailer | off | low | T |
| cinema.genre_content | New content in a favourite genre | off | low | genre interest |
| cinema.party_started | Watch party started | On | normal | |
| cinema.party_invite | Watch invitation | On | high | in_app + discord_dm |
| cinema.movie_night_reminder | Movie night reminder | On | normal | in_app + discord_dm |
| cinema.weekly_digest | Weekly digest | On | low | |

### Football
| id | Label | Default | Priority | Flags / channels |
|---|---|---|---|---|
| football.kickoff | Kick-off | On | normal | F |
| football.reminder_5 / _30 / _60 | 5 / 30 / 60 min before | off | normal | F |
| football.reminder_15 | 15 min before | On | normal | F, in_app + discord_dm |
| football.lineups | Lineups | off | normal | F |
| football.goal | Goal | On | high | F, S |
| football.goal_cancelled | Goal disallowed | On | normal | F, S |
| football.red_card | Red card | off | normal | F, S |
| football.half_time | Half-time | off | normal | F, S |
| football.second_half | Second half | off | normal | F |
| football.full_time | Full-time | On | normal | F, S |
| football.result | Match result | off | normal | F, S |
| football.postponed | Postponed | On | high | F |
| football.rescheduled | Rescheduled | On | normal | F |
| football.broadcast_changed | Broadcasters changed | off | low | F |
| football.daily_digest | Daily football digest | off | low | |

### Social
| id | Label | Default | Priority | Flags / channels |
|---|---|---|---|---|
| social.friend_party_started | A friend started a party | On | normal | |
| social.party_invite | Invited to a party | On | high | in_app + discord_dm |
| social.friends_gathered | Friends gathered | off | normal | |
| social.interested_title_started | A wanted title started in a party | On | normal | T |
| social.team_party_started | Party for my team | On | normal | F |
| social.party_threshold | Party reached its participant goal | off | normal | |
| social.cinema_night_started | Scheduled movie night started | On | normal | in_app + discord_dm |
| social.friend_voice_join | A specific friend joined voice | off | normal | voice radar |

### System
| id | Label | Default | Priority | Flags / channels |
|---|---|---|---|---|
| system.update | Platform updates | On | low | |
| system.feature | New features | On | low | |
| system.maintenance | Scheduled maintenance | On | normal | (also sent to admins on critical load) |
| system.provider_down / provider_up | Provider down / recovered | off | normal | |
| system.security | Account security alerts | On | critical | **M**, in_app + discord_dm, cannot be disabled |
| system.announcement | Admin announcements | On | normal | |

## Settings (`NotificationSettings`)

| Field | Meaning |
|---|---|
| `types[id]` | `{enabled, channels[]}` per type (mandatory types forced on). |
| `quietHours` | `{enabled, start "HH:MM", end "HH:MM", allowImportant}` — default disabled, 01:00–10:00. |
| `dndUntil` | Defer everything until this time. |
| `mutedUntil` | Drop optional notifications until this time (`/mute`). |
| `allOptionalDisabled` | Master switch for all optional notifications. |
| `dailyLimit` | 1–500 or null. Counts `sent` notifications over the last rolling 24 h. |
| `deliveryMode[category]` | `instant` or `digest`. |
| `footballScope` | `favorites` (default) or `all`. |
| `digests` | `footballDailyAt` ("HH:MM" or null = off), `cinemaWeeklyDay` (0=Sun…6, default 5 = Friday), `cinemaWeeklyAt` (default 18:00). |

Onboarding presets: `essential` (only high-priority types and invites), `balanced` (catalogue defaults), `everything`, `none` (sets `allOptionalDisabled`).

## Digests

Every minute the scheduler checks each user's local time. At `footballDailyAt` it bundles that user's `digest`-status football notifications; on `cinemaWeeklyDay` at `cinemaWeeklyAt` it bundles cinema/social/system ones. Up to 15 lines are emitted as one `football.daily_digest` / `cinema.weekly_digest` event (dedupe key per user per local day) and the bundled rows become `digested`.

Known caveats (current build): the digest event itself goes through `decide()`, so it is subject to the user's type settings (`football.daily_digest` is off by default) and to digest mode; if no digest time is configured (football default is off), digest-status football items stay in history and are not pushed. See [LIMITATIONS.md](LIMITATIONS.md).

## Deduplication & idempotency

- Every event has a stable `dedupeKey` (e.g. `fb:<matchId>:goal:<eventId>`, `fb:<matchId>:rem:15`, `party:<id>:started`, `party:<id>:reminder30`, `voice:<user>:<channel>:<30-min bucket>`, `provider:<id>:<state>:<30-min bucket>`).
- `events.dedupe_key` is unique → re-emitting (bot restart, provider refresh, replays) is a no-op and returns `{duplicate: true}`.
- `notifications (user_id, dedupe_key)` is unique → a user can never get the same notification twice.
- Processed events are kept 30 days for idempotency, then pruned.

## Channels & delivery

| Channel | How | Notes |
|---|---|---|
| `in_app` | Stored in the inbox; pushed live over the WebSocket (`{t:"notification"}`) if the user is connected. | Always available; universal fallback. |
| `discord_dm` | Bot DM with an embed and "Open" / "Settings" buttons. | Needs the bot. DMs fail with Discord error **50007** (DMs closed) or **50278** (no mutual guild, e.g. user-install only) — treated as permanent: channel marked `blocked`, no further attempts until the user resets it; the notification falls back to in-app. Demo users have no DM. |
| `web_push` | VAPID Web Push to every subscribed device (TTL 1 h). Expired subscriptions (404/410) are removed. | VAPID keys from env or auto-generated and stored in `system_kv`. **iOS/iPadOS: only for a PWA added to the Home Screen, iOS 16.4+.** |

Delivery algorithm (`deliver()`):
- Each non-in-app channel: skip if already delivered; if the sender is unavailable or the channel is `blocked` → record the error and **fall back to in-app**; if the channel is `failing` with `retryAfter` in the future → retry later.
- Permanent failure → channel `blocked` + in-app fallback. Transient failure → channel `failing` (retry after 5 min), notification retried with backoff (2, 4 min), up to **3 attempts**; on the final attempt in-app is used if nothing else succeeded.
- Resulting status: `sent`, `partial` (some channels failed), `failed`, or `pending` (retry scheduled).
- Expired notifications are suppressed at delivery time.
- Test notifications (`POST /api/notifications/test`) bypass preferences and quiet hours.
- Snooze hides a notification from the inbox until `snoozedUntil`, then it is re-pushed live (if still unread).

## Group announcements (Discord channels)

Separate from personal notifications (`services/guild.ts`):
- Admins configure per server a **movies**, **sports** and **parties** channel (`/admin` or the admin panel), optional opt-in **subscription roles**, and whether `@everyone` is allowed.
- **Automatic announcements** (e.g. a `friends`-visibility party started in a guild, with `guildId`) are posted once (dedupe key `party:<id>:announce`) and mention only the subscription role, if configured — **never `@everyone`**.
- **Manual announcements** (`announcements.send` permission) can be previewed, scheduled and cancelled. `@everyone` requires **all** of: the `announcements.everyone` permission (admin/owner), the server's `allowEveryone` switch (off by default), an explicit `confirmEveryone: true`, and the server's daily limit (`everyoneDailyLimit`, 0–3, default 1 per 24 h). Bot-side mentions are restricted with `allowedMentions`.
- Platform-wide broadcasts (`POST /api/admin/broadcast`) go through the personal engine and respect every user's preferences.

## Load behaviour

The football tick and digest jobs are `core`; under `critical` load football polling TTLs are tripled and detail polling stops, but notification processing continues.
