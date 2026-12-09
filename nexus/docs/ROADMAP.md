# Roadmap

Status legend: ✅ done · 🚧 in progress · 🗓️ planned. Future items are intentions, not commitments.

## v0.1.0 — Foundation (2026-12-09)
- ✅ Shared core: notification engine + 44-event catalogue, sync math, Arabic-aware search, recommendations, media compatibility, RBAC, schemas (31 unit tests).
- ✅ Server: Discord OAuth + Activity auth, sessions, CSRF, RBAC, catalogue/library/progress/history, football centre with server-side spoiler protection, watch parties over WebSocket, notification engine with DM/push/in-app delivery and fallback, Discord bot (23 commands + Activity entry point), guild announcements with `@everyone` safeguards, admin dashboard APIs, load monitor, backups (23 integration tests).
- ✅ Providers: TMDB, TVmaze, football-data.org, API-Football, Personal Library, Stremio-protocol addons, personal Real-Debrid, labelled demo providers.
- 🚧 Web app (React 19 + Vite): home, title, player, party room, football, notifications, settings, admin; PWA; Discord Activity client.
- 🚧 End-to-end tests, Docker images + compose (lightweight/media), Caddy, setup wizard.

## v0.2 — Polish
- 🗓️ Co-host assignment UI/endpoint; `presence` broadcasts.
- 🗓️ Fix digest edge cases (digest notification bypassing digest mode / type defaults).
- 🗓️ Goal notifications for both teams' followers; stable event ids for provider events.
- 🗓️ API-Football quota guard (budgeted polling, detect quota errors in 200 responses).
- 🗓️ Protect scheduled parties from the abandoned-party sweep.
- 🗓️ Separate switches for search history and watch history.
- 🗓️ Audit-log retention setting.
- 🗓️ Persisted job queue using the existing `jobs` table.

## v0.3 — Media & resilience
- 🗓️ Optional transcoding/remux in media mode.
- 🗓️ Encrypted off-site backups.
- 🗓️ Library scanner for `MEDIA_DIR` (with licence confirmation).

## Later
- 🗓️ Ideas from the [Innovation lab](INNOVATION_LAB.md).
