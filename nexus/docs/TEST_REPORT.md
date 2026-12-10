# Test report

## How to run

```bash
pnpm typecheck
pnpm test        # packages/shared (vitest, pure) + apps/server (vitest, integration)
pnpm lint
pnpm build       # needed before e2e
pnpm test:e2e    # apps/web end-to-end (Playwright + Chromium; uses E2E_DATABASE_URL, default .../nexus_e2e, schema DROPPED)
```

Server integration tests need PostgreSQL. They use `TEST_DATABASE_URL` (default `postgres://nexus:nexus@localhost:5432/nexus_test`) and **drop and recreate the `public` schema** on every run — never point it at a real database. They build the full app (`buildApp`, background jobs off) with a fixed clock (`2026-12-09T12:00:00Z`), dev login and demo content enabled, and call it through `fastify.inject`.

## Coverage

### `packages/shared` — 32 unit tests (`test/engines.test.ts`)
- **Notification engine (17):** followed-team goal delivered; unfollowed team ignored in favourites scope; spoiler protection suppresses goals unless revealed; spoiler protection expiry; spoiler-safe text for non-spoiler events; `only` rule; `never` beats `always`; `always` overrides a disabled type and sets channels; min-friends rule; no notification about own action; quiet hours deferral with important-allowed; reminder expiring during quiet hours dropped; mute / all-optional-off / mandatory security alerts; daily limit → digest; title-scoped events need a followed title; audience restriction; unique catalogue ids.
- **Time (2):** windows across midnight; next local time.
- **Sync (3):** expected position; drift-correction tiers; clock offset from fastest samples.
- **Search (2):** Arabic normalisation; typo tolerance.
- **Recommendations (2):** genre affinity + exclusions; fairness in group recommendations.
- **Compatibility (4):** container detection; incompatibility reasons; HLS via hls.js and Activity host mapping; SRT conversion / ASS unsupported.
- **RBAC (1):** permission matrix.

### `apps/server` — 59 tests

`test/api.test.ts` (23 integration), `test/fixes.test.ts` (7 regressions: order-independent event ids, `unread=false`, non-member source flag, co-host assignment, separate search-history switch, platform moderator powers, digest bundling), `test/ssrf.test.ts` (29: blocked/allowed address families incl. IPv4-mapped IPv6, NAT64, 6to4; refusal of loopback URLs).

Integration tests by area:
- **Auth & security (6):** unauthenticated calls rejected; forged bearer rejected; CSRF required for cookie writes; cross-site Origin rejected; `/api/config` leaks no secrets; security headers present.
- **RBAC & privacy (3):** members cannot reach admin; owner's user list carries no viewing data; a member cannot promote themselves.
- **Catalogue & progress (5):** demo catalogue honestly labelled; progress independent per user; `historyEnabled=false` respected; watchlist management; typo/Arabic search.
- **Football & spoilers (2):** demo matches labelled simulated; server-side redaction and per-match reveal.
- **Notifications (3):** test notification to inbox; idempotency on dedupe keys; invalid rules rejected.
- **Watch parties (3):** create and join; host-only control in host mode; private parties hidden from non-members.
- **User data rights (1):** export and delete account.

### `apps/web` — 11 end-to-end tests (`e2e/run.mjs`)
Starts the real server on a scratch database with demo content, generates a test video with ffmpeg into a temp `MEDIA_DIR`, and drives Chromium:
dev-persona login + onboarding + RTL home with demo labels · watchlist · admin links a library file (preferred over demo sources) · solo playback saves progress · **two-browser watch party**: guest cannot control in host mode, host play/seek/pause propagate (drift < 2 s, paused positions agree < 1 s), chat · per-user progress after a party · spoiler shield redacts scores server-side and reveal works · test notification reaches the inbox · member gets 403 on admin API · mobile bottom navigation · no uncaught page errors.

### Not covered
- Discord bot handlers, OAuth and the Activity SDK against real Discord (no Discord in the build environment).
- External providers against live APIs (TMDB, TVmaze, football providers, Real-Debrid, addons).
- Real Web Push delivery; load-shedding under real load.

## Results (2026-12-10, final run)

| Suite | Result |
|---|---|
| `pnpm typecheck` | ✅ clean (shared, server, web) |
| `pnpm lint` | ✅ 0 errors, 0 warnings |
| `pnpm test` — shared | ✅ 32 / 32 |
| `pnpm test` — server | ✅ 59 / 59 |
| `pnpm test:e2e` | ✅ 11 / 11 |
| `pnpm build` | ✅ web + server |
| Docker | ✅ image built (sandbox variant: `apt-get` step skipped because Debian mirrors were blocked there); `docker compose up` → PostgreSQL healthy, app healthy, Caddy served the app over HTTPS; dev login correctly unavailable in production |

Bugs found by these runs and fixed: `useT()` identity change caused a request loop on the party page (hundreds of requests/min); `@fastify/static` `setHeaders` crash in production serving; IP-keyed rate limit would throttle friends sharing one home connection; Caddy active health checks gave up to 30 s of 503 after each app restart; empty `KEY=` values in `.env` failed validation; the football day view mixed the real clock with the app clock (found when the date rolled over — all handlers now use `ctx.now()`).
