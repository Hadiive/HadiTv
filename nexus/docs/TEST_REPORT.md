# Test report

## How to run

```bash
pnpm typecheck
pnpm test        # packages/shared (vitest, pure) + apps/server (vitest, integration)
pnpm test:e2e    # apps/web end-to-end (in progress)
```

Server integration tests need PostgreSQL. They use `TEST_DATABASE_URL` (default `postgres://nexus:nexus@localhost:5432/nexus_test`) and **drop and recreate the `public` schema** on every run — never point it at a real database. They build the full app (`buildApp`, background jobs off) with a fixed clock (`2026-12-09T12:00:00Z`), dev login and demo content enabled, and call it through `fastify.inject`.

## Coverage

### `packages/shared` — 31 unit tests (`test/engines.test.ts`)
- **Notification engine (17):** followed-team goal delivered; unfollowed team ignored in favourites scope; spoiler protection suppresses goals unless revealed; spoiler protection expiry; spoiler-safe text for non-spoiler events; `only` rule; `never` beats `always`; `always` overrides a disabled type and sets channels; min-friends rule; no notification about own action; quiet hours deferral with important-allowed; reminder expiring during quiet hours dropped; mute / all-optional-off / mandatory security alerts; daily limit → digest; title-scoped events need a followed title; audience restriction; unique catalogue ids.
- **Time (2):** windows across midnight; next local time.
- **Sync (3):** expected position; drift-correction tiers; clock offset from fastest samples.
- **Search (2):** Arabic normalisation; typo tolerance.
- **Recommendations (2):** genre affinity + exclusions; fairness in group recommendations.
- **Compatibility (4):** container detection; incompatibility reasons; HLS via hls.js and Activity host mapping; SRT conversion / ASS unsupported.
- **RBAC (1):** permission matrix.

### `apps/server` — 23 integration tests (`test/api.test.ts`)
- **Auth & security (6):** unauthenticated calls rejected; forged bearer rejected; CSRF required for cookie writes; cross-site Origin rejected; `/api/config` leaks no secrets; security headers present.
- **RBAC & privacy (3):** members cannot reach admin; owner's user list carries no viewing data; a member cannot promote themselves.
- **Catalogue & progress (5):** demo catalogue honestly labelled; progress independent per user; `historyEnabled=false` respected; watchlist management; typo/Arabic search.
- **Football & spoilers (2):** demo matches labelled simulated; server-side redaction and per-match reveal.
- **Notifications (3):** test notification to inbox; idempotency on dedupe keys; invalid rules rejected.
- **Watch parties (3):** create and join; host-only control in host mode; private parties hidden from non-members.
- **User data rights (1):** export and delete account.

### Not covered yet
- Discord bot handlers and the discord.js bridge (no Discord in CI).
- External providers against live APIs (TMDB, TVmaze, football providers, Real-Debrid, addons).
- Web Push delivery, backups/restore (need `pg_dump` and VAPID endpoints), load-shedding behaviour, digests job.
- Web UI and end-to-end flows (in progress).

## Results

_to be filled after the final test run_
