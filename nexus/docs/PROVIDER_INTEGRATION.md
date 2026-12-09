# Provider integration

Every external data source is a **provider**: optional, pluggable, switchable at runtime from *Admin → Providers*, and isolated behind its own circuit breaker. A missing API key disables only that provider; the platform always boots. Code: `apps/server/src/providers/`.

## Interfaces (`providers/types.ts`)

Common `ProviderInfo`: `id`, `name`, `kind` (`metadata | stream | subtitle | football | external`), bilingual `description`, `requiresKey` (platform-level env key), `personal` (needs each user's own account), optional `attribution`, `license`, `demo`, `rateLimit` (display only). Every provider implements `configured()` and `healthCheck()`.

| Interface | Key methods |
|---|---|
| `MetadataProvider` | `handles(id)`, `list(list, opts)`, `search(q, opts)`, `detail(id, {locale, region})`, `season(id, n, opts)`, `genres()`, optional `people(q)`, `externalIds(id)` → `{imdb}` |
| `StreamProvider` | `streams(ctx: {userId, title, imdbId, season, episode})` → `StreamSource[]`, optional cheap `knownPlayable(titleId)` for badges |
| `FootballProvider` | `coverage[]`, `livePollSeconds`, `handles(id)`, `matchesByDate(date, tz)`, `match(id)`, `standings(compId)`, `competitions()`, `team(id)`, `teamMatches(id)`, `searchTeams(q)` |

IDs are namespaced by provider so routing is by prefix: `tmdb:movie:157336`, `tvmaze:series:82`, `demo:movie:sintel`, `fd:m:123` / `fd:t:57` / `fd:c:PL`, `af:m:…` / `af:t:…` / `af:c:307`, `demo:m:…` / `demo:t:…` / `demo:league`.

## Registry (`providers/registry.ts`)

- `register(provider, defaultPriority)` — lower number = higher priority. Admin can change `enabled` and `priority`; persisted in `provider_settings` and reloaded at boot.
- `isActive(id)` = registered + enabled + `configured()`.
- `metadata()`, `streams()`, `football()` return active providers sorted by priority.
- `call(id, fn)` runs a request through the provider's circuit breaker and counts requests.
- `firstNonEmpty(providers, fn)` tries providers in priority order until one returns a non-empty list (used for catalogue rows). Search and stream resolution query **all** active providers and merge.
- `test(id)` runs `healthCheck()` (admin button and the 15-minute `providers.health` job for keyed providers).
- `status()` reports `ok | degraded | down | disabled | unconfigured`, circuit state, last error, `demo` flag, attribution.
- `attributions()` returns attribution strings of active providers; exposed in `/api/config`, `/api/home` and bot embeds.

### Circuit breaker (`lib/circuit.ts`)
Per provider: opens after **3 consecutive failures**; half-opens after a backoff starting at **30 s**, doubling on each failed trial up to **15 min**; one trial request in half-open; success closes it. Transitions emit `system.provider_down` / `system.provider_up` notifications (off by default for users, deduplicated per 30-minute bucket) and are logged.

### Stale cache (`lib/cache.ts`)
`cache.wrap(key, ttl, loader, staleSec = 24 × ttl)`: fresh value → returned; otherwise load; on failure return the last value flagged `stale: true`. Memory LRU (2000 entries) + `cache_entries` table, in-flight de-duplication. Typical TTLs: catalogue rows 1 h, details/seasons 6 h, search 30 min, IMDb ids 7 days; football day lists 15 min (live: provider `livePollSeconds`; tripled under load), match detail 10 min (live: `livePollSeconds`), standings 1 h, competitions and teams 24 h. Titles and matches are additionally snapshotted in `titles` / `matches` tables, so detail pages keep working when a provider is down.

## Built-in providers

| id | Kind | Key | Default priority | Notes |
|---|---|---|---|---|
| `demo` | metadata | none | 300 | **Demo.** Blender open movies; only when demo content is enabled. |
| `tmdb` | metadata | `TMDB_READ_TOKEN` | 10 | Main catalogue. |
| `tvmaze` | metadata | none | 50 | Series only, no key. |
| `open-movies` | stream | none | 200 | **Demo.** Direct streams of the CC BY films. |
| `personal-library` | stream | none | 20 | Files in `MEDIA_DIR` registered by an admin. |
| `stremio-addons` | stream | none (personal) | 60 | User-added addons. See [STREMIO_COMPATIBILITY.md](STREMIO_COMPATIBILITY.md). |
| `real-debrid` | stream | user's own token | 70 | Personal only. |
| `football-data` | football | `FOOTBALL_DATA_TOKEN` | 10 | |
| `api-football` | football | `API_FOOTBALL_KEY` | 20 | |
| `demo-football` | football | none | 300 | **Demo.** Simulated league; only when demo content is enabled. |

### TMDB
- Auth: v4 **read access token** (`Authorization: Bearer`), `https://api.themoviedb.org/3`. Free for non-commercial use with attribution.
- Lists: trending, popular, top rated, upcoming, latest, new episodes, Arabic (`with_original_language=ar`), anime (Japanese animation). Detail with `append_to_response=credits,videos,similar,recommendations,watch/providers`; region from `TMDB_REGION` (default `SA`).
- **Attribution required:** "This product uses the TMDB API but is not endorsed or certified by TMDB." (plus the TMDB logo in the UI's about/credits area, per TMDB's terms).
- **Watch providers** (where a title is officially available to stream/rent/buy in the region) come from TMDB's JustWatch-powered data; **JustWatch must be credited** ("Watch provider data by JustWatch"); the server adds this attribution whenever offers are shown.
- Images are served through the same-origin proxy `/api/img/tmdb/...` (needed inside the Discord Activity CSP).

### TVmaze
- `https://api.tvmaze.com`, no key, licence **CC BY-SA 4.0** with attribution "TV data from TVmaze.com". Rate limit ~20 calls / 10 s per IP. Provides series lists/search/detail/episodes and IMDb ids; returns nothing for movies.

### football-data.org
- `https://api.football-data.org/v4`, header `X-Auth-Token`. **Free tier: 12 competitions** (configured: PL, PD, SA, BL1, FL1, CL, WC, EC, DED, PPL, ELC, BSA) at **10 requests/minute**. **No Saudi Pro League** on the free tier. No team-search endpoint on the free tier, so team search scans the standings of the top-5 leagues.
- Attribution: "Football data provided by the Football-Data.org API".

### API-Football (api-sports.io v3)
- `https://v3.football.api-sports.io`, header `x-apisports-key`. **Free plan: 100 requests/day** (verify current plan limits, including which seasons the free plan can access). `livePollSeconds = 300` to protect the quota.
- Default leagues: `307` (**Saudi Pro League — id believed correct but unverified**), 39 (Premier League), 140 (La Liga), 135 (Serie A), 78 (Bundesliga), 61 (Ligue 1), 2 (UEFA Champions League), 17 (AFC Champions League), 1 (World Cup).
- Season is derived as the current year from July, otherwise previous year.
- **Quota warning:** the background football tick refreshes yesterday/today/tomorrow every 15 minutes when idle, which on its own can exceed 100 calls/day for this provider. Consider disabling it or lowering its priority unless you need the Saudi Pro League (see [LIMITATIONS.md](LIMITATIONS.md)).

### Demo providers (clearly labelled)
- `demo` + `open-movies`: Big Buck Bunny, Sintel, Tears of Steel, Elephants Dream and an "Open Movie Collection" series — Blender Foundation films under CC BY (2.5/3.0). Every item carries `demo: true`, the UI/bot mark them "Open Movie"/🧪, attribution "Films © Blender Foundation | www.blender.org (CC BY)". Streams are fetched by the browser from public sample hosts (`test-streams.mux.dev`, `commondatastorage.googleapis.com`); if those disappear, host copies in the Personal Library.
- `demo-football`: "NEXUS Demo League (simulated)" with six fictional clubs (Riyadh Falcons, Jeddah Mariners, …), three deterministic fixtures per day plus a rolling always-live match every 2 hours, so live events and notifications can be tested. Never presented as real data.
- Demo content is enabled by default outside production and disabled in production unless `ENABLE_DEMO_CONTENT=true`.

## Adding a provider

1. Create a class in `providers/<kind>/<name>.ts` implementing the right interface. Use `fetchJson()` from `lib/http.ts` (timeouts; pass `untrusted: true` for any user-supplied URL to get SSRF protection). Namespace your ids (`xyz:`) and implement `handles()`.
2. Set `requiresKey`, `personal`, `attribution`, `license`, `rateLimit`, `demo` honestly. Make `configured()` return `false` when the key is missing.
3. Add any env key to `config.ts` (optional, never required), and to the admin security secrets list if relevant.
4. Register it in `app.ts`: `providers.register(new XyzProvider(cfg.XYZ_KEY), <priority>)`.
5. If it serves images from a new CDN, add the host to `IMG_HOSTS` in `routes/system.ts` and return proxied URLs (`proxImg()`); never open the proxy to arbitrary hosts.
6. Respect the provider's terms (attribution, rate limits, caching rules). Choose TTLs in the services accordingly.
7. Add tests (shared logic in `packages/shared`, server integration in `apps/server/test`) and document it here and in [LIMITATIONS.md](LIMITATIONS.md).

Personal providers (per-user credentials) must store secrets with `ctx.box.seal()` in `user_provider_credentials`, never return them to clients, never use one user's credential for another user, and be excluded from data export.
