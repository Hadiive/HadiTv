# Progress

_State as of 2026-12-09 (v0.1.0)._

## Done

| Area | Status |
|---|---|
| `packages/shared` | ✅ 32 unit tests. |
| `apps/server` | ✅ 57 tests (integration against PostgreSQL + regressions + SSRF). Migration `drizzle/0000_init.sql`. |
| `apps/web` | ✅ Web app, PWA (manifest, icons, service worker for push), Discord Activity bootstrap. 11 Playwright e2e flows. |
| Discord bot | ✅ 23 slash commands + `/launch` entry point, panels, `/diagnose`, `/admin`, registration CLI. Not tested against real Discord. |
| Deployment | ✅ `Dockerfile`, `docker-compose.yml` (app + PostgreSQL + Caddy), `docker-compose.media.yml`, `deploy/Caddyfile`, `.env.example`, `scripts/setup.mjs` wizard. |
| Quality | ✅ `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:e2e` all green. See [TEST_REPORT.md](TEST_REPORT.md). |
| Documentation | ✅ `README.md`, `CLAUDE.md`, all files in `docs/`. |

## Needs the owner (cannot be done from code)

Discord application + bot token, a VPS and domain, optional TMDB / football keys — see the Arabic guides [DISCORD_SETUP_AR.md](DISCORD_SETUP_AR.md) and [VPS_SETUP_AR.md](VPS_SETUP_AR.md). Everything that touches real services is listed under "Not verified" in [LIMITATIONS.md](LIMITATIONS.md).

## How to resume work

1. Read `CLAUDE.md`, then `docs/ARCHITECTURE.md` and `docs/API_DOCUMENTATION.md`.
2. `pnpm install`; start PostgreSQL (e.g. `docker run -d -p 5432:5432 -e POSTGRES_USER=nexus -e POSTGRES_PASSWORD=nexus -e POSTGRES_DB=nexus postgres:17`, then create `nexus_test` and `nexus_e2e`).
3. `pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm test:e2e` — all green before changing anything.
4. `pnpm dev` and log in with a demo persona (no Discord keys needed in development).
5. Next work: [ROADMAP.md](ROADMAP.md) v0.2. Keep docs in sync.
