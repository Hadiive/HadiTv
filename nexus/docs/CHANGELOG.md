# Changelog

All notable changes to this project are documented here. Format based on *Keep a Changelog*; versions follow SemVer.

## [0.1.0] — 2026-12-09

First release.

### Added
- **Monorepo** (pnpm): `packages/shared`, `apps/server`, `apps/web`.
- **Shared core:** Personal Notification Engine (`decide()`), 44-event catalogue in 4 categories, watch-party sync math (clock offset, drift correction, votes), Arabic/Latin typo-tolerant search, content-based and fairness-aware group recommendations, media compatibility engine, RBAC (owner/admin/moderator/member/guest), zod schemas.
- **Authentication:** Discord OAuth2 (`identify`), Discord Activity code exchange, hashed sessions (cookie + bearer), CSRF double-submit + Origin checks, WebSocket origin guard, dev-only demo personas; access via allowlist, invites, guild membership or open mode.
- **Cinema:** personalised home with hideable/reorderable sections, rows, details, seasons, search with people and teams, recommendations, "tonight" pick, watchlist/favourites/hidden/follow, ratings, per-user progress and history with privacy controls, per-user source resolution and availability classification.
- **Providers:** TMDB (with JustWatch watch providers), TVmaze, football-data.org, API-Football, Personal Media Library (range streaming, SRT→VTT), user Stremio-protocol addons (http(s) only), personal Real-Debrid (encrypted token), labelled demo providers (Blender open movies, simulated football league). Circuit breakers, stale-while-error cache, admin enable/priority/test.
- **Football centre:** day view by time zone, match detail, standings, teams, follows, Arabic team aliases, live diffing into idempotent events, server-side spoiler protection with per-match reveal.
- **Watch parties:** host/democracy modes, member control, ready check, countdown, reactions, ephemeral chat, votes (seek, skip episode, change/pick content), host transfer, kick, invites, scheduled parties with reminders, group recommendations, optional temporary Discord voice rooms.
- **Notifications:** in-app (live), Discord DM, Web Push; rules (always/only/never), quiet hours, DND, mute, daily limit, digests, snooze, history with reasons, test sends, channel status with permanent-failure fallback, idempotent dedupe.
- **Discord bot:** 23 slash commands + Activity entry point, bilingual descriptions, notification/privacy/settings panels, `/diagnose`, `/admin`, guild announcements with opt-in roles and guarded `@everyone`, voice radar (opt-in).
- **Admin APIs:** overview, users/allowlist/invites, providers, cache, media library, notifications & announcements, guild config, infrastructure, security/audit, backups, settings export.
- **Operations:** load monitor with load shedding, in-process scheduler, backups with verification, restore simulation and CLI restore, retention.
- **Docs:** full documentation set in `docs/`.

### In progress
- Web app UI, PWA, e2e tests, Docker/Caddy deployment files, setup wizard.
