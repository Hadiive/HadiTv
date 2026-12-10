# Security

Threat model: a private platform for ~10 trusted friends, exposed on the public internet. Goals: only approved Discord accounts get in; personal data (viewing, searches, credentials) stays private even from admins; a compromised client or a malicious addon URL cannot reach the server's internals; secrets never reach the browser or logs.

## Authentication

- **Identity = Discord.** No passwords exist in NEXUS+. The platform **never asks for Discord passwords or user tokens** and never automates user accounts (no self-bots).
- **Web:** OAuth2 authorization-code flow with scope `identify` only. A random `state` is stored in a 10-minute httpOnly cookie and compared in constant time; mismatches are audited.
- **Discord Activity:** the Embedded App SDK `authorize()` returns a code that the server exchanges (`POST /api/auth/activity`, 20/min). The Discord access token is returned once to the SDK for `authenticate()` and is **not stored**.
- **Dev login** (demo personas) is only possible when `NODE_ENV !== production`; `config.ts` forces it off in production.
- **Account activation** (`UserService.decideAccess`): `OWNER_DISCORD_IDS` → owner; allowlist → member; valid unexpired invite code (atomic use counter) → member; `ACCESS_MODE=open` → member; `ACCESS_MODE=guild` + bot confirms membership of `DISCORD_GUILD_ID` → member; otherwise **pending** (no access until approved).
- Disabled accounts cannot log in; disabling revokes all sessions.

## Sessions

- 32-byte random token; the DB stores only **sha256(token)** (`sessions.id`). 30-day expiry; revocable individually or "all other sessions"; `last_used_at` updated at most every 5 min; expired sessions purged daily.
- Web: `nx_session` cookie — `HttpOnly`, `SameSite=Lax`, `Secure` in production, `Path=/`.
- Activity: `Authorization: Bearer <token>` (third-party cookies are unreliable in Discord's iframe).
- IPs are never stored raw: `ip_hash` = HMAC-SHA256(APP_SECRET, ip), truncated.

## CSRF and origin checks

- Double-submit token: a readable `nx_csrf` cookie is set on API requests; every cookie-authenticated `POST/PUT/PATCH/DELETE` must send `x-csrf-token` with the same value (constant-time compare).
- **Origin check:** if an `Origin` header is present on such a request it must be one of: `PUBLIC_URL` origin, `https://<DISCORD_CLIENT_ID>.discordsays.com`, and (non-production only) localhost dev origins. Otherwise `403`.
- Bearer-authenticated requests are not CSRF-able (no ambient credentials) and are exempt.
- **WebSocket hijacking guard:** a cookie-authenticated `/ws` upgrade from a foreign `Origin` is treated as unauthenticated. Bearer-style auth is done with an in-band `{t:"auth"}` message. Unauthenticated sockets are closed after 10 s.

## HTTP hardening (`app.ts`)

- `@fastify/helmet` with a strict **CSP**: `default-src 'self'`; `script-src 'self'`; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: blob:` (all remote images go through the proxy); `media-src 'self' blob: https:`; `connect-src 'self' https: wss: ws:`; `frame-src https://www.youtube-nocookie.com` (trailers); `object-src 'none'`; `base-uri 'self'`; `form-action 'self' https://discord.com`; **`frame-ancestors 'self' https://discord.com https://ptb.discord.com https://canary.discord.com https://*.discordsays.com`** (only Discord may embed the app); `upgrade-insecure-requests` in production.
- `X-Frame-Options` disabled in favour of `frame-ancestors`; HSTS in production; `Cross-Origin-Resource-Policy: same-site`.
- Body limit 1 MB; WebSocket payload 16 KB.
- Logger redacts `authorization`, `cookie` and `set-cookie` headers. Unhandled errors return a generic message.

## Rate limits

- Global: **300 requests/min per IP** (health check exempt).
- Per route: Activity auth 20/min; title sources 60/min; search 60/min; suggest 120/min; progress 120/min; party creation 10/min; test notification 5/min; Real-Debrid token 5/min; addon add 10/min; backup create 3/5 min; restore simulation 2/5 min.
- WebSocket: 100 messages/10 s per socket (then close 4008), 8 KB per message; party controls 10/5 s, chat 5/5 s, reactions 6/3 s per user.
- Behind a reverse proxy set `TRUST_PROXY=true` so limits apply to the real client IP.

## Outbound requests & SSRF

- `fetchJson()` applies timeouts everywhere. For **user-supplied URLs** (addon manifests and addon stream endpoints) it enforces: http(s) only, no URL credentials, no `localhost` / `*.localhost` / `*.internal`, DNS-resolved addresses must not be private (10/8, 127/8, 0/8, 169.254/16 incl. cloud metadata, 172.16/12, 192.168/16, 100.64/10, multicast/reserved ≥ 224, IPv6 loopback/ULA/link-local, IPv4-mapped), redirects are refused, and response size is capped.
- Known residual risk: the check resolves DNS before `fetch` resolves it again (DNS-rebinding window). Acceptable for a friends-only platform where only logged-in users can add addons; see [LIMITATIONS.md](LIMITATIONS.md).

## Image proxy (`/api/img/:host/*`)

Not an open proxy: only five allow-listed bases (TMDB images, TVmaze static, football-data crests, api-sports media, Discord CDN); path restricted to `[A-Za-z0-9/_.-]`, no `..`, ≤ 300 chars; redirects refused; only `image/*` responses; ≤ 5 MB; 8 s timeout. It exists so the Discord Activity CSP only needs the root URL mapping.

## Media files

Personal Library paths are resolved with `realpath` and must remain inside `MEDIA_DIR` (blocks `../` traversal and symlink escape). Streaming and subtitles require an authenticated active user.

## Secrets & encryption

- `APP_SECRET` (≥ 32 bytes, base64; generated by the setup wizard) is **required in production**. In development a temporary random secret is used and a warning logged.
- **SecretBox** (`lib/crypto.ts`): AES-256-GCM, key = SHA-256("nexus-secretbox-v1" ‖ APP_SECRET), random 96-bit IV per value, auth tag verified on open; format `v1.<iv>.<tag>.<ciphertext>`. Used for personal provider tokens (Real-Debrid) and addon manifest URLs.
- Secrets are never returned by any API: `/api/me/providers` returns only provider + label; `/api/config` contains no secrets (tested); the admin security page shows only **booleans** for which env secrets are configured.
- VAPID private key: from env, or auto-generated and stored in `system_kv` (protect DB backups accordingly).
- Rotating `APP_SECRET` invalidates sessions' IP hashes and makes stored personal tokens undecryptable (users must re-enter them).

## RBAC

Roles (`packages/shared/src/roles.ts`), independent of Discord server roles and ownership:

| Permission | guest | member | moderator | admin | owner |
|---|:-:|:-:|:-:|:-:|:-:|
| platform.use | ✓ | ✓ | ✓ | ✓ | ✓ |
| party.create | | ✓ | ✓ | ✓ | ✓ |
| party.moderate | | | ✓ | ✓ | ✓ |
| admin.view | | | ✓ | ✓ | ✓ |
| announcements.send | | | ✓ | ✓ | ✓ |
| users.manage | | | | ✓ | ✓ |
| providers.manage | | | | ✓ | ✓ |
| announcements.everyone | | | | ✓ | ✓ |
| infra.view | | | | ✓ | ✓ |
| security.view | | | | ✓ | ✓ |
| backups.manage | | | | ✓ | ✓ |
| guild.configure | | | | ✓ | ✓ |
| users.manage_admins | | | | | ✓ |

Role assignment (`canAssignRole`): owners can assign anything; admins can only manage users below admin and only assign roles below admin; nobody can change their own role or disable themselves; owners listed in `OWNER_DISCORD_IDS` stay owners (and are re-promoted on login). Backup **download** is owner-only. Real **restore** is CLI-only.

Discord-side: the bot needs **no Administrator** permission; each guild feature checks the specific Discord permission it needs at run time and `/diagnose` reports what is available. `/diagnose` is allowed to platform admins/moderators or Discord members with *Manage Server*; `/admin` requires platform `admin.view`.

Enforcement: `platform.use` in `requireUser`; `party.moderate` lets platform moderators remove members from and end any party; `users.manage_admins` gates assigning admin/owner roles (`canAssignRole`).

## Privacy by design

- **Admins cannot see watch history**, progress, searches, library, ratings or preferences. The admin user list contains only account fields; notification statistics contain no identities or contents; the audit log never stores watch activity.
- Watch-party chat is relayed live and never stored. Group recommendations use only aggregate scores from members who opted in.
- Spoiler protection is enforced server-side (data never reaches the client).
- See [PRIVACY_POLICY.md](PRIVACY_POLICY.md).

## Audit log

Append-only `audit_log` with categories `auth`, `admin`, `security`, `privacy`, `system`. Logged events include: logins (web/activity), account creation (and how it was activated), OAuth state mismatches, failed logins, blocked disabled logins, session revocations, credential save/remove, role/status changes, allowlist/invite changes, provider changes, cache purges, media add/remove, announcements and broadcasts, guild config changes, task runs, backup creation/simulation/download, settings export, history cleared/disabled, data export, account deletion. IPs are HMAC-hashed. The security dashboard flags hashed IPs with ≥ 5 security events in 24 h.

## Load protection

The load monitor refuses new parties at `critical` load, sheds secondary jobs at `elevated`, and alerts admins, so existing sessions degrade last.

## Reporting a vulnerability

This is a private deployment: report security issues directly and privately to the platform owner (the person in `OWNER_DISCORD_IDS`) by Discord DM, not in a public channel. Include steps to reproduce. Do not test against other members' accounts or data. If a Discord bot token, client secret or `APP_SECRET` leaks: reset it immediately in the Discord developer portal / regenerate it, update `.env`, restart, and revoke all sessions.
