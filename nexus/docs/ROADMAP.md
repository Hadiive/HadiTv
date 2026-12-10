# Roadmap

Status legend: ✅ done · 🚧 in progress · 🗓️ planned. Future items are intentions, not commitments.

## v0.1.0 — Foundation (2026-12-09)
- ✅ Shared core: notification engine + 44-event catalogue, sync math, Arabic-aware search, recommendations, media compatibility, RBAC, schemas (31 unit tests).
- ✅ Server: Discord OAuth + Activity auth, sessions, CSRF, RBAC, catalogue/library/progress/history, football centre with server-side spoiler protection, watch parties over WebSocket, notification engine with DM/push/in-app delivery and fallback, Discord bot (23 commands + Activity entry point), guild announcements with `@everyone` safeguards, admin dashboard APIs, load monitor, backups (23 integration tests).
- ✅ Providers: TMDB, TVmaze, football-data.org, API-Football, Personal Library, Stremio-protocol addons, personal Real-Debrid, labelled demo providers.
- ✅ Web app (React 19 + Vite): home, title, player, party room, football, notifications, settings, admin; PWA; Discord Activity client.
- ✅ End-to-end tests (Playwright, 11 flows), Docker image + compose (lightweight/media), Caddy, setup wizard, ESLint.
- ✅ Fixed before release: co-host assignment; digest delivery; goal notifications for both teams; content-based provider event ids; API-Football daily budget and quota-error detection; scheduled parties vs the abandoned sweep; audit-log retention (180 days); SSRF connect-time checks (DNS rebinding, IPv6); restore keeps the backup catalogue; failed `@everyone` sends no longer count; per-user rate limiting; a render loop on the party page.

## v0.2 — Polish
- 🗓️ Verify against real Discord / TMDB / football providers once keys exist; fix what reality shows.
- 🗓️ Persisted job queue using the existing `jobs` table.
- ✅ Separate switches for search and watch history (turning search history off deletes saved searches).
- ✅ `party.moderate` (platform moderators can remove members from and end any party), `platform.use` and `users.manage_admins` enforced.

## v0.3 — Media & resilience
- 🗓️ Optional transcoding/remux in media mode.
- 🗓️ Encrypted off-site backups.
- 🗓️ Library scanner for `MEDIA_DIR` (with licence confirmation).

## Later
- 🗓️ Ideas from the [Innovation lab](INNOVATION_LAB.md).
