# CLAUDE.md — guidance for AI agents working on NEXUS+

NEXUS+ is a private entertainment platform (cinema, watch parties, football centre, smart notifications) for ~10 friends on one Discord server. Read `docs/ARCHITECTURE.md` and `docs/PROGRESS.md` before changing anything.

## Repo layout

- `packages/shared/src` — pure, framework-free TypeScript (no I/O). Exported from `index.ts`. Contains: `notifications/catalog.ts` (event types), `notifications/engine.ts` (pure `decide()`), `sync.ts` (playback sync math), `party.ts` (WebSocket protocol types), `search.ts`, `recommend.ts`, `compatibility.ts`, `roles.ts` (RBAC), `types.ts` (zod schemas + domain types), `time.ts`. Consumed as TS source (no build step).
- `apps/server/src` — Fastify 5 server.
  - `config.ts` (all env vars, zod), `app.ts` (composition root: builds every service, registers routes, scheduler jobs), `index.ts` (entry).
  - `routes/*.ts` — HTTP + WebSocket endpoints. `auth/guard.ts` — session resolution, CSRF, `requireUser` / `requirePerm`.
  - `services/*.ts` — business logic (users, library, catalog, football, notifications, parties, guild, backups, monitor, webpush, recommendations, audit).
  - `providers/**` — pluggable data sources behind `ProviderRegistry` (circuit breaker per provider).
  - `bot/*` — discord.js bridge, slash command definitions, interaction handlers, registration CLI.
  - `db/schema.ts` — Drizzle schema; migrations in `apps/server/drizzle/`.
- `apps/web` — React 19 + Vite client (web, PWA, Discord Activity). `src/lib` (api, env/Discord adapter, realtime, router, i18n `useT()` — stable per locale), `src/pages`, `e2e/run.mjs`.
- `docs/` — documentation. Keep it in sync with code.

## Commands

```bash
pnpm install
pnpm typecheck     # must pass
pnpm test          # shared unit tests + server integration tests (needs PostgreSQL; TEST_DATABASE_URL, default postgres://nexus:nexus@localhost:5432/nexus_test — the DB schema is DROPPED on every run)
pnpm test:e2e      # end-to-end tests (apps/web/e2e)
pnpm build         # web then server
pnpm dev           # server :8080 + web :5173
pnpm db:generate   # after editing db/schema.ts — generate a migration, commit it
pnpm discord:register [-- --guild <id>]
```

## Conventions

- TypeScript strict, ESM, Node 22. Validate every request body/query with zod (`parse()` from `auth/guard.ts`).
- Every route calls `requireUser(req)` or `requirePerm(req, '<permission>')` unless it is intentionally public (`/api/health`, `/api/config`, `/api/auth/*` bootstrap, `/api/genres`, `/api/notifications/catalog`, `/api/art/*`, `/api/img/*`). Permissions live in `packages/shared/src/roles.ts`.
- Keep pure logic in `packages/shared` and unit-test it there; server tests are integration tests via `fastify.inject` against a real PostgreSQL (`apps/server/test`).
- Notifications: never write to `notifications` directly from features; call `ctx.notifications.emit(event)` with a **stable, unique `dedupeKey`**. Add new event types to `notifications/catalog.ts`.
- External providers: implement the interfaces in `providers/types.ts`, register in `app.ts`, call through `ctx.providers.call(id, fn)` so the circuit breaker and stale cache work. Every integration must be optional: a missing key disables only that integration.
- User-visible strings are bilingual `{ ar, en }`; Arabic is the default locale. UI is RTL-first.
- Writes from the cookie-authenticated web app must send `x-csrf-token` (value of the `nx_csrf` cookie).
- Do not add a dependency when a few lines will do. Do not commit `.env`, backups, or media.

## Security & product rules (non-negotiable)

1. **Never request or handle Discord passwords or user tokens.** Login is only Discord OAuth2 (`identify` scope) or the Embedded App SDK `authorize()` code exchange.
2. **No self-bots**, no automation of user accounts. Only the official bot token and official APIs.
3. **No secrets in the frontend or logs.** `/api/config` exposes no secrets (tested). Logger redacts authorization/cookie headers. Personal provider tokens are AES-256-GCM encrypted (`SecretBox`) and never returned to any client.
4. **Admins do not see watch history.** Admin endpoints return account/access data only; notification stats carry no user identities or contents. Do not add admin views of history, progress, searches or library.
5. **Demo providers must stay labelled** (`demo: true`, "simulated", "Open Movie"). Never present simulated football or demo titles as real.
6. **Real-Debrid is personal-only:** each user's own token, used only for that user's requests, never shared, never proxied through the server, never exposed to the frontend.
7. No DRM circumvention, no torrent playback, no bundled unauthorized sources. Stremio-protocol addons are user-added only.
8. Nothing may depend on Discord server ownership; the bot needs no Administrator permission. `@everyone` is never sent automatically.
9. Privacy features (history off, export, delete) must keep working; new personal tables must cascade on user delete and be included in `UserService.exportData`.

## Gotchas

- Realtime state (party live state, sockets, votes, countdown timers) is in-memory in a single process: do not scale horizontally without redesign.
- `NEXUS_MODE` is currently informational only (shown in admin/status).
- Server test files run sequentially (shared test DB). E2E needs `pnpm build` first and `ffmpeg` on PATH.
- In React effects, depend on stable values only; `pnpm lint` runs `react-hooks/exhaustive-deps`.
- Global slash-command updates can take time to propagate; use `--guild <id>` while testing (the Activity entry-point command is global-only).
