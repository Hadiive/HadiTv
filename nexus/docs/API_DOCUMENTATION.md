# API documentation

Base URL: `${PUBLIC_URL}`. All endpoints are JSON unless noted. Sources: `apps/server/src/routes/*.ts`.

## Conventions

**Authentication** (resolved for every `/api/*` and `/ws` request):
- Web app: `nx_session` cookie (httpOnly, SameSite=Lax, Secure in production, 30 days).
- Discord Activity: `Authorization: Bearer <sessionToken>` (third-party cookies are unreliable in the Discord iframe).

**CSRF:** for cookie-authenticated `POST/PUT/PATCH/DELETE`, the request must carry header `x-csrf-token` equal to the `nx_csrf` cookie (double-submit), and any `Origin` header must be `PUBLIC_URL`'s origin, `https://<DISCORD_CLIENT_ID>.discordsays.com`, or (non-production) localhost. Bearer-authenticated requests are exempt.

**Auth column legend**
- `public` — no session needed.
- `user` — `requireUser`: a session whose account status is `active` (`401 unauthorized`; `403 account_pending` / `account_disabled`).
- `perm:<p>` — `requirePerm`: active user whose role has permission `<p>` (see [SECURITY.md](SECURITY.md#rbac)).

**Errors:** `{ "error": "<code>", "message": "…", "details"?: [...] }`. Validation errors → `400 validation failed` with `details[{path,message}]`.

**Rate limits:** global 300 requests/min per IP (except `/api/health`); stricter per-route limits are listed below.

## System (`routes/system.ts`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | public | `{ok, db, uptime, level}`; 503 if the DB is unreachable. Not rate limited. |
| GET | `/api/config` | public | Client bootstrap (no secrets): mode, `discordClientId`, `activityUrlMappings` (from env `ACTIVITY_URL_MAPPINGS`, format `/prefix=host,…`), `vapidPublicKey`, provider attributions, `demoContent`, `devLogin`. |
| GET | `/api/status` | user | Server load level, bot/Activity status, provider states (with `demo` flag). |
| GET | `/api/art/:kind/:file` | public | Generated SVG artwork (`poster`, `backdrop`, `crest`) for demo titles/teams. |
| GET | `/api/img/:host/*` | public | Same-origin image proxy for allow-listed CDNs only: `tmdb` (image.tmdb.org/t/p), `tvmaze` (static.tvmaze.com), `fdcrests` (crests.football-data.org), `apisports` (media.api-sports.io), `discordcdn` (cdn.discordapp.com). Path charset restricted, no `..`, ≤ 300 chars, image content-type only, ≤ 5 MB, no redirects, 8 s timeout, in-memory cache of 400 images. |
| GET | `/api/media/:id/stream` | user | Personal Media Library file, HTTP Range supported (206; 8 MB default chunk; 416 on bad range). No transcoding. |
| GET | `/api/media/:id/subtitles/:idx` | user | Subtitle as `text/vtt` (SRT converted to WebVTT on the fly). |

## Auth (`routes/auth.ts`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/auth/config` | public | `{discordOAuth, clientId, devLogin, personas[]}` (personas only when dev login is on). |
| GET | `/api/auth/discord` | public | Starts OAuth2 (`identify` scope). Optional `?invite=<code>`. Sets a 10-minute `nx_oauth` state cookie. |
| GET | `/api/auth/discord/callback` | public | Validates `state`, exchanges the code, upserts the account, sets the session cookie, redirects to `/`, `/welcome` or `/pending` (errors → `/login?error=denied|state|exchange|disabled`). |
| POST | `/api/auth/activity` | public, 20/min | Body `{code}` from the Embedded App SDK `authorize()`. Returns `{accessToken, sessionToken, user}`. The Discord access token is not stored. |
| POST | `/api/auth/dev` | public (dev only) | Body `{persona: owner|sara|omar|lina}`. 404 unless dev login is enabled (never in production). |
| POST | `/api/auth/logout` | any | Revokes the current session, clears cookies. |
| GET | `/api/me` | any | `{user: null}` or `{user, preferences}`. |
| GET | `/api/auth/sessions` | user | Active sessions (id truncated to 12 chars, `current` flag). |
| DELETE | `/api/auth/sessions/:prefix` | user | Revoke one of your sessions (prefix ≥ 8 chars). |
| POST | `/api/auth/sessions/revoke-others` | user | Revoke all other sessions. |

## Me, privacy, friends, personal providers (`routes/me.ts`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/me/preferences` | user | Current preferences (merged with defaults). |
| PATCH | `/api/me/preferences` | user | Deep-merge patch, validated against `preferencesSchema`. |
| POST | `/api/me/onboarding` | logged in (any status) | `{preferences?, teams[], competitions[], notificationPreset: essential|balanced|everything|none}`; follows teams/competitions, seeds notification type settings, marks onboarded. |
| GET | `/api/me/export` | user | Download all personal data as JSON (credentials excluded). Audited. |
| DELETE | `/api/me` | user | Body `{confirm: "DELETE"}`. Deletes the account and all personal rows (cascade). Configured owners (`OWNER_DISCORD_IDS`) cannot self-delete. |
| GET | `/api/friends` | user | Other active members with `following` and `online` (null if they hide activity). |
| POST / DELETE | `/api/friends/:id/follow` | user | Follow / unfollow a member (for friend notifications). |
| GET | `/api/friends/watching` | user | Friends currently connected to non-private parties, honouring `showActivity` / `hideCurrentlyWatching`. |
| GET | `/api/me/providers` | user | Your personal credentials (provider + label only, never secrets) and addons; whether RD / addons are enabled by admin. |
| PUT | `/api/me/providers/real-debrid` | user, 5/min | `{token, acceptTerms: true}`. Verifies with Real-Debrid, stores AES-GCM sealed. |
| DELETE | `/api/me/providers/:provider` | user | Remove a stored personal credential. |
| GET | `/api/me/providers/real-debrid/downloads` | user | Your own RD downloads list (via your token). |
| POST | `/api/me/addons` | user, 10/min | `{manifestUrl}` (https or `stremio://`, must end in `/manifest.json`). SSRF-checked, manifest fetched (≤ 500 KB, 8 s), URL stored encrypted. Max 20 per user. |
| PATCH | `/api/me/addons/:id` | user | `{enabled}`. |
| DELETE | `/api/me/addons/:id` | user | Remove addon. |

## Catalogue, library, progress (`routes/catalog.ts`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/home` | user | All visible home sections in the user's order (`continue`, `featured`, `trending`, … see `HOME_SECTIONS`), each with `stale`/`emptyReason`, plus attributions. |
| GET | `/api/rows/:list` | user | `list` ∈ `trending, popular, top_rated, upcoming, latest, new_episodes, arabic, anime`. Query: `kind`, `page` (1–50), `genre`, `year`, `language`, `sort` (`popularity|rating|year`). |
| GET | `/api/genres` | public | Genre list from active metadata providers. |
| GET | `/api/titles/:id` | user | Title detail + your library state + your progress. Falls back to the stored snapshot (`stale: true`) if the provider is down. |
| GET | `/api/titles/:id/season/:n` | user | Episodes with your per-episode progress. |
| GET | `/api/titles/:id/sources` | user, 60/min | Query `s`, `e`. Sources for **you only** from all active stream providers, `availability`, official `watchProviders` (JustWatch via TMDB), `providerErrors` count. |
| GET | `/api/titles/:id/progress-summary` | user | Your latest progress row for the title. |
| PUT | `/api/titles/:id/rating` | user | `{rating: 1..10 \| null}`. |
| GET | `/api/search` | user, 60/min | `q` (1–100), `kind`, `scope` (`all|titles|football`). Titles, people, teams. Stores the query in search history only if history is enabled. |
| GET | `/api/search/suggest` | user, 120/min | Up to 8 quick suggestions. |
| GET / DELETE | `/api/search/recent` | user | Last 10 distinct queries / clear search history. |
| GET | `/api/recommendations` | user | `{recommended, hiddenGems}` (content-based). |
| GET | `/api/recommendations/tonight` | user | `{pick}` — one weighted-random pick; optional `kind`. |
| GET | `/api/library/:list` | user | `list` ∈ `watchlist, favorite, hidden, follow, notify`. |
| POST / DELETE | `/api/library/:list/:titleId` | user | Add / remove. |
| POST | `/api/progress` | user, 120/min | `{titleId, season, episode, position, duration, subtitleLang?, audioLang?, partyId?}`. Returns `{completed, degraded}`. |
| GET | `/api/progress/:titleId` | user | All your progress rows for a title. |
| GET | `/api/continue` | user | Continue-watching list. |
| GET | `/api/history` | user | Your watch history (50 per page, `offset`). |
| DELETE | `/api/history/:id` | user | Delete one entry. |
| DELETE | `/api/history/title/:titleId` | user | Delete all entries for a title. |
| DELETE | `/api/history` | user | Body `{includeProgress?}` — clear history (optionally resume points). Audited (privacy). |

## Football (`routes/football.ts`)

Spoiler protection is enforced **server-side**: for users with spoiler protection on, matches not explicitly revealed are returned with `score: null`, no goals/red cards/stats and `spoilerHidden: true`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/football/day` | user | Query `date` (YYYY-MM-DD) or `offset` (−7…14), `tz`. Matches of the local day, followed teams first. |
| GET | `/api/football/match/:id` | user | Match detail (`stale`, `fetchedAt`). |
| POST | `/api/football/match/:id/reveal` | user | Reveal this match's result for you (keeps the last 200). |
| GET | `/api/football/standings/:competitionId` | user | Table. |
| GET | `/api/football/competitions` | user | Competitions from all active football providers. |
| GET | `/api/football/team/:id` | user | Team + its matches (shielded). |
| GET | `/api/football/teams/search` | user | `q` (2–60). Local teams (with Arabic aliases) + providers. |
| GET | `/api/football/follows` | user | Your followed teams/competitions. |
| POST | `/api/football/follows` | user | `{kind: team|competition, refId, name, crest?}`. |
| DELETE | `/api/football/follows/:kind/:refId` | user | Unfollow. |

## Notifications & push (`routes/social.ts`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/notifications/catalog` | public | Event type catalogue (labels, defaults). |
| GET | `/api/notifications` | user | Inbox (`sent/partial/failed`, not snoozed). Query `unread`, `before` (ISO). Returns `{items, unread}`. |
| GET | `/api/notifications/history` | user | Full history incl. suppressed/deferred with `reason` (last 100). |
| DELETE | `/api/notifications/history` | user | Delete all your notifications. |
| POST | `/api/notifications/read` | user | `{ids: uuid[] \| "all"}`. |
| POST | `/api/notifications/:id/snooze` | user | `{minutes: 5..1440}`. |
| GET | `/api/notifications/settings` | user | `{settings, channels (state per channel), vapidPublicKey}`. |
| PATCH | `/api/notifications/settings` | user | Partial `NotificationSettings`; mandatory types are forced on. |
| POST | `/api/notifications/channels/:channel/reset` | user | Mark a channel OK again (e.g. after re-enabling DMs). |
| GET / POST | `/api/notifications/rules` | user | List / create smart rule (`ruleSchema`, max 100). |
| PUT / DELETE | `/api/notifications/rules/:id` | user | Update / delete rule. |
| POST | `/api/notifications/test` | user, 5/min | `{channels: [...]}` — send a test through chosen channels; returns per-channel delivery result. |
| POST | `/api/push/subscribe` | user | `{endpoint (https), keys{p256dh, auth}}`. |
| POST | `/api/push/unsubscribe` | user | `{endpoint}`. |

## Watch parties (`routes/social.ts`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/parties` | user | Non-ended parties visible to you (private ones only if you are a member). |
| POST | `/api/parties` | perm:`party.create`, 10/min | `createPartySchema`: `name, type, visibility, mode, memberControl, titleId, season, episode, matchId, scheduledAt, maxParticipants (2–50), chatEnabled, invite[], guildId, createVoiceChannel`. 503 `busy` at critical load; 403 when 50 parties are active. Returns `{id, code}`. |
| GET | `/api/parties/code/:code` | user | `{id, canJoin, reason}`. |
| GET | `/api/parties/:id` | user | `PartyView` (403 if you cannot join, except the host). |
| POST | `/api/parties/:id/invite` | user (member) | `{userIds[]}`; private parties: host/co-host only. |
| POST | `/api/parties/:id/end` | user (host) | End the party. |
| GET | `/api/parties/:id/recommendations` | user (member) | Group picks from aggregate taste of connected members who allow `useForGroupRecs`. |

## Admin (`routes/admin.ts`)

| Method | Path | Permission | Purpose |
|---|---|---|---|
| GET | `/api/admin/overview` | `admin.view` | Counts, online, bot/Activity status, providers, metrics, mode. |
| GET | `/api/admin/users` | `users.manage` | Users (account fields only — no history/preferences). Query `q`, `status`. |
| PATCH | `/api/admin/users/:id` | `users.manage` | `{status?, role?}` with `canAssignRole` rules; cannot change own role/disable self; configured owners keep `owner`. Disabling revokes sessions; approving notifies the user. |
| GET / POST | `/api/admin/allowlist` | `users.manage` | List / add `{discordId, note?}` (activates a pending user). |
| DELETE | `/api/admin/allowlist/:discordId` | `users.manage` | Remove. |
| GET / POST | `/api/admin/invites` | `users.manage` | List / create `{maxUses 1–50, expiresInHours 1–720}` → `{code, url}`. |
| DELETE | `/api/admin/invites/:code` | `users.manage` | Revoke. |
| GET | `/api/admin/providers` | `providers.manage` | Provider status + cache size. |
| PATCH | `/api/admin/providers/:id` | `providers.manage` | `{enabled?, priority? 0–1000}`. |
| POST | `/api/admin/providers/:id/test` | `providers.manage` | Health check. |
| POST | `/api/admin/cache/purge` | `providers.manage` | Clear cache (memory + DB). |
| GET / POST | `/api/admin/media` | `providers.manage` | List / add Personal Library item (`path` must exist inside `MEDIA_DIR`; `license` required). |
| DELETE | `/api/admin/media/:id` | `providers.manage` | Remove entry (file is not deleted). |
| GET | `/api/admin/notifications` | `announcements.send` | Delivery stats (no identities/contents), announcements, guilds, guild configs. |
| POST | `/api/admin/announcements/preview` | `announcements.send` | Render an announcement without sending. |
| POST | `/api/admin/announcements` | `announcements.send` | Post/schedule to a configured channel. `@everyone` needs `announcements.everyone` + guild `allowEveryone` + `confirmEveryone: true` + daily limit. |
| DELETE | `/api/admin/announcements/:id` | `announcements.send` | Cancel a scheduled announcement. |
| POST | `/api/admin/broadcast` | `announcements.send` | Platform announcement through the notification engine (`system.announcement|maintenance|feature|update`); respects each user's preferences. |
| GET | `/api/admin/guilds/:guildId` | `guild.configure` | Config, permission diagnosis, channels, roles. |
| PATCH | `/api/admin/guilds/:guildId` | `guild.configure` | Update guild config. |
| POST | `/api/admin/guilds/:guildId/roles` | `guild.configure` | `{kind, confirm: true}` — create an opt-in subscription role. |
| GET | `/api/admin/infrastructure` | `infra.view` | Metrics + history, DB size/connections/pool, websockets, scheduler, API usage. |
| POST | `/api/admin/tasks/:name/run` | `infra.view` | Run a scheduler job now. |
| GET | `/api/admin/security` | `security.view` | Audit log (200), 7-day counts, active sessions, which secrets are set (booleans only), suspicious hashed IPs (≥ 5 security events/24 h). |
| GET / POST | `/api/admin/backups` | `backups.manage` | List (+ availability, disk, retention) / create (3 per 5 min). |
| POST | `/api/admin/backups/:id/verify` | `backups.manage` | Checksum + `pg_restore --list`. |
| POST | `/api/admin/backups/:id/simulate` | `backups.manage`, 2 per 5 min | Restore into a scratch DB and drop it. |
| GET | `/api/admin/backups/:id/download` | `backups.manage` + role **owner** | Download the dump. Audited. |
| GET | `/api/admin/settings/export` | `backups.manage` | Providers, guild configs, allowlist. |

There is **no HTTP endpoint for a real restore**; it is CLI-only (see [BACKUP_RECOVERY.md](BACKUP_RECOVERY.md)).

## WebSocket protocol (`GET /ws`)

Defined in `packages/shared/src/party.ts`; implemented in `routes/social.ts` and `services/parties.ts`. JSON text frames, max 8 KB per message (16 KB transport payload), 100 messages per 10 s per socket (close code `4008`). Server pings every 25 s.

**Auth:** either the session cookie at upgrade (only accepted when `Origin` is an allowed origin) or, within 10 s, a message `{t:"auth", token}` with the session token (otherwise close `4001 auth timeout`; invalid token → close `4003`). On success the server sends `hello`.

### Client → server
| `t` | Fields | Rules |
|---|---|---|
| `auth` | `token` | See above. |
| `ping` | `id`, `c` (client time) | Answered with `pong`; used for clock-offset estimation. Allowed before auth. |
| `party.join` | `partyId` | Must pass `canJoin` (not ended, not banned, invite for non-`friends` visibility, not full). |
| `party.leave` | `partyId` | |
| `party.control` | `partyId, kind: play|pause|seek|rate, position?, rate?, seq?` | Must be connected; 10 per 5 s. Host/co-host always; members only if `memberControl` in host mode. In democracy mode, members can play/pause directly while `seek`/`rate` start a vote. Rate clamped 0.25–2. |
| `party.ready` | `partyId, ready` | |
| `party.readycheck` | `partyId` | Host/co-host. Clears ready flags. |
| `party.countdown` | `partyId, seconds` | Host/co-host; 3–30 s, then auto-play. |
| `party.reaction` | `partyId, emoji` | One of `😂 😮 😱 ❤️ 🔥 👏 😢 ⚽ 🍿 👀`; extra beyond 6 per 3 s silently dropped. |
| `party.chat` | `partyId, text` | If chat enabled; ≤ 500 chars, control chars stripped; 5 per 5 s. **Never stored.** |
| `party.vote.start` | `partyId, kind: seek|skip_episode|change_content|pick_content, payload, options?` | One open vote per kind, max 3 open; 60 s TTL; pass at strict majority of connected members. |
| `party.vote.cast` | `partyId, voteId, option` | `yes`/`no` or an option id. |
| `party.transfer` | `partyId, userId` | Host only; target must be connected. |
| `party.role` | `partyId, userId, role: cohost|member` | Host only; promote/demote a member (co-hosts can control playback, run ready checks and remove members). |
| `party.kick` | `partyId, userId` | Host/co-host (a co-host cannot remove another co-host); bans from that party. |
| `party.content` | `partyId, titleId, season?, episode?` | Host/co-host; in democracy mode members start a `change_content` vote. Resets playback to lobby. |
| `party.source` | `partyId, hasSource` | Tells others whether you have a compatible authorised source. |
| `party.end` | `partyId` | Host only. |

### Server → client
| `t` | Fields |
|---|---|
| `hello` | `userId, serverTime` |
| `pong` | `id, c, s` (server time) |
| `error` | `code, message?, ref?` (`bad_message`, `unauthorized`, `unknown_type`, `forbidden`, …) |
| `party.state` | `party: PartyView, serverTime` — full state after any membership/ready/vote/content change |
| `party.playback` | `partyId, playback, by, serverTime` — authoritative playback update (`by` = user id, `vote` or `system`) |
| `party.reaction` | `partyId, userId, emoji, at` |
| `party.chat` | `partyId, userId, name, text, at, id` |
| `party.readycheck` | `partyId, by` |
| `party.ended` / `party.kicked` | `partyId` |
| `notification` | `{id, title, body, category, link, createdAt}` (live in-app delivery) |
