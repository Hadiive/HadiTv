# NEXUS+

**Your Friends. Your Cinema. Your Stadium.**

NEXUS+ is a private, self-hosted entertainment platform for a small group of friends (about 10) on a Discord server: a cinema catalogue with a personal player, synchronised watch parties, a football centre with spoiler protection, and a personal smart-notification engine. It runs as a web app (PWA), inside Discord as an Activity, and through a Discord bot with slash commands.

> NEXUS+ ships **no licensed films or series**. Out of the box it plays only openly licensed demo content (Blender Foundation open movies, CC BY) and a **simulated** football league. Real metadata needs free API keys, and real streams come only from sources you are entitled to (see [docs/LIMITATIONS.md](docs/LIMITATIONS.md)).

## Monorepo layout

| Path | What |
|---|---|
| `packages/shared` | Pure TypeScript shared by server and web: notification engine and event catalogue, sync math, search, recommendations, media compatibility, RBAC, zod schemas, realtime protocol types. |
| `apps/server` | Fastify 5 + PostgreSQL (Drizzle) API, WebSocket hub, discord.js bot, scheduler, backups. |
| `apps/web` | React 19 + Vite web app / PWA / Discord Activity client. |
| `docs/` | All documentation. |

## Quick start

Requirements: Node.js 22+, pnpm 10, PostgreSQL 16+ (or Docker).

```bash
pnpm install
node scripts/setup.mjs        # setup wizard: writes .env (incl. a random APP_SECRET)
```

### Production (Docker)

```bash
docker compose up -d --build  # app + PostgreSQL + Caddy (automatic HTTPS)
# media mode (your own licensed files in ./media):
docker compose -f docker-compose.yml -f docker-compose.media.yml up -d --build
```

On your own PC (Windows/Mac, Docker Desktop): double-click `start-windows.bat` or run `./start-local.sh` — see [docs/RUN_ON_PC_AR.md](docs/RUN_ON_PC_AR.md).

See [docs/VPS_SETUP_AR.md](docs/VPS_SETUP_AR.md) (Arabic, step by step) and [docs/DISCORD_SETUP_AR.md](docs/DISCORD_SETUP_AR.md).

### Development

```bash
# needs a PostgreSQL reachable at DATABASE_URL
# (default postgres://nexus:nexus@localhost:5432/nexus)
pnpm dev                      # server on :8080, web on :5173 (proxies /api and /ws)
```

### Demo mode (no keys at all)

In development, if `DISCORD_CLIENT_ID` is not set, the server enables **dev login** with four demo personas (owner, two members, a moderator) and **demo content** (`ENABLE_DEMO_CONTENT` defaults to `true` outside production). You get the Blender open-movie catalogue, a simulated football league, watch parties and in-app notifications without any API key. Dev login can never be enabled in production.

## Useful commands

```bash
pnpm typecheck        # all packages
pnpm lint             # ESLint
pnpm test             # unit (shared) + integration (server, needs PostgreSQL: TEST_DATABASE_URL)
pnpm test:e2e         # end-to-end (needs `pnpm build` + ffmpeg)
pnpm build            # web then server (server bundles to apps/server/dist)
pnpm db:migrate       # apply migrations (also applied automatically at boot)
pnpm discord:register # register slash commands globally (or: -- --guild <id>)
```

## Documentation

- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · Database: [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) · API: [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md)
- Setup (Arabic): [Discord](docs/DISCORD_SETUP_AR.md) · [VPS](docs/VPS_SETUP_AR.md) · [User guide](docs/USER_GUIDE_AR.md)
- Features: [Notifications](docs/NOTIFICATIONS_GUIDE.md) · [Providers](docs/PROVIDER_INTEGRATION.md) · [Stremio compatibility](docs/STREMIO_COMPATIBILITY.md) · [Media compatibility](docs/MEDIA_COMPATIBILITY.md)
- Operations: [Security](docs/SECURITY.md) · [Privacy policy](docs/PRIVACY_POLICY.md) · [Backups](docs/BACKUP_RECOVERY.md) · [Costs](docs/COST_ESTIMATION.md)
- Project: [Limitations](docs/LIMITATIONS.md) · [Roadmap](docs/ROADMAP.md) · [Innovation lab](docs/INNOVATION_LAB.md) · [Changelog](docs/CHANGELOG.md) · [Tests](docs/TEST_REPORT.md) · [Progress](docs/PROGRESS.md)

## Attribution

This product uses the TMDB API but is not endorsed or certified by TMDB. Watch-provider data by JustWatch. TV data from TVmaze (CC BY-SA 4.0). Football data from football-data.org and API-Football when configured. Demo films © Blender Foundation (CC BY).
