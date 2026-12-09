# Progress

_State as of 2026-12-09 (v0.1.0)._

## Done

| Area | Status |
|---|---|
| `packages/shared` | ✅ Complete and tested — **31 unit tests** passing (notification engine, time, sync, search, recommendations, compatibility, RBAC). |
| `apps/server` | ✅ Complete and tested — **23 integration tests** passing against PostgreSQL (auth/CSRF/headers, RBAC/privacy, catalogue/progress, football/spoilers, notifications/idempotency, parties, export/delete). Typecheck clean. Migration `drizzle/0000_init.sql` covers all 34 tables. |
| Discord bot | ✅ 23 slash commands + `/launch` entry point, panels, `/diagnose`, `/admin`, registration CLI. Not covered by automated tests. |
| Documentation | ✅ `README.md`, `CLAUDE.md`, all files in `docs/`. |

## In progress (parallel work)

| Area | Notes |
|---|---|
| `apps/web` | React 19 + Vite app: scaffolding exists (`src/lib/api.ts`, `env.ts`, `i18n.ts`, `router.ts`, Vite proxy for `/api` and `/ws`); pages/components being written. Needs: home, title, player (hls.js/dash.js + `checkCompatibility`), party room (sync loop using `estimateClockOffset`/`correctDrift`), football, notifications + rules UI, settings/privacy, admin, PWA (manifest + service worker for Web Push), Discord Activity bootstrap (Embedded App SDK `authorize` → `POST /api/auth/activity`, URL mappings). |
| e2e tests | `pnpm test:e2e` runs `apps/web/e2e/run.mjs` (to be written). |
| Docker | `Dockerfile`, `docker-compose.yml` (app + PostgreSQL + Caddy), `docker-compose.media.yml` (adds `MEDIA_DIR` volume). The app image must include PostgreSQL client tools for backups. |
| Setup wizard | `scripts/setup.mjs`: interactive `.env` generation incl. random `APP_SECRET`. |

## How to resume work

1. Read `CLAUDE.md` (rules and commands), then `docs/ARCHITECTURE.md` and `docs/API_DOCUMENTATION.md` (the web app's contract).
2. `pnpm install`; start PostgreSQL (e.g. `docker run -d -p 5432:5432 -e POSTGRES_USER=nexus -e POSTGRES_PASSWORD=nexus -e POSTGRES_DB=nexus postgres:16`, then create `nexus_test` for tests).
3. `pnpm typecheck && pnpm test` — everything should be green before you change anything.
4. `pnpm dev` and log in with a demo persona (no Discord keys needed in development).
5. Pick up the "In progress" items above. Keep docs in sync (`API_DOCUMENTATION.md` for any route change, `DATABASE_SCHEMA.md` + a new migration for schema changes, `LIMITATIONS.md` for anything not done).
6. Known issues worth fixing next are listed in `docs/LIMITATIONS.md` and `docs/ROADMAP.md` (v0.2).
7. After the final run, fill the "Results" section of `docs/TEST_REPORT.md`.
