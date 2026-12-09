# Stremio compatibility

NEXUS+ can use **Stremio-protocol addons** that a user adds for themselves, as an optional personal stream source. This document explains what is and is not implemented, and the legal/licensing boundaries.

## Licences and code provenance

| Project | Licence | Relationship to NEXUS+ |
|---|---|---|
| `stremio-web` (Stremio's web UI) | **GPL-2.0** | **Not used. No code copied.** NEXUS+'s UI is written from scratch. |
| `stremio-core` | MIT | Not used as a dependency. |
| `stremio-addon-sdk` (addon protocol) | MIT | NEXUS+ implements a small **client** for the public addon HTTP protocol (manifest + stream resource) independently. No SDK code is bundled. |

NEXUS+ is not affiliated with or endorsed by Stremio.

## What is implemented (`providers/streams/personal.ts`, `routes/me.ts`)

- **Adding an addon** (`POST /api/me/addons`): the user pastes a manifest URL (`https://…/manifest.json` or `stremio://…/manifest.json`, normalised to https). The server:
  - checks the URL against SSRF rules (public http(s) host only, no credentials, no private/loopback/link-local/CGNAT/metadata addresses, no redirects);
  - fetches the manifest (≤ 500 KB, 8 s timeout) and reads `name` and `resources`;
  - stores the manifest URL **encrypted** (AES-256-GCM), because addon URLs often embed personal configuration;
  - limits each user to 20 addons. Addons can be enabled/disabled/removed.
- **Resolving streams**: when the user opens a title's sources, for each of *that user's* enabled addons declaring the `stream` resource, the server calls `GET {base}/stream/{movie|series}/{imdbId[:season:episode]}.json` (SSRF-checked, ≤ 2 MB, 8 s, first 25 streams). The IMDb id comes from the metadata provider (TMDB/TVmaze external ids). A failing addon never breaks the page.
- Only the **manifest** and **stream** resources are used. Catalog, meta and subtitles resources, addon collections and the Stremio account/library sync are **not implemented**.

## What plays in-app

| Stream field | Behaviour |
|---|---|
| `url` with `http://` or `https://` | Offered as a source. If `behaviorHints.notWebReady` is true it is marked `externalOnly` (not played in the browser). Otherwise the client runs the [media compatibility check](MEDIA_COMPATIBILITY.md) before playing. |
| `infoHash` (torrent) | **Never played and never fetched by the server.** Shown as "external player required" with a link to open the title in the Stremio app. |
| `externalUrl` | Shown as external (https links only). |
| `ytId` | Shown as external. |
| `subtitles[]` | https URLs only, up to 20; format guessed from the extension (vtt or srt). |

Video is streamed by the user's browser directly from the addon's URL; the NEXUS+ server never proxies or caches addon video. Inside the Discord Activity, external hosts must be URL-mapped or playback is refused with a clear message (`host_not_mapped`).

## Content policy

- NEXUS+ ships with **no addons** and no unauthorized sources. Addons are **user-provided only**, visible only to the user who added them, and never shared with other members (sources are resolved per user; watch parties only sync timing, each member needs their own authorised source).
- The UI warns that users are responsible for using authorised sources. Admins can disable the whole addon integration (*Admin → Providers → stremio-addons*).
- No DRM circumvention of any kind. DRM-protected sources are reported as not playable (`drm_not_supported`) and the user is pointed to the official app.

## Real-Debrid (optional, personal)

- Each user may link **their own** Real-Debrid account with their **own API token** (`PUT /api/me/providers/real-debrid`, requires `acceptTerms: true`). The token is verified against `api.real-debrid.com/rest/1.0/user`, then stored **AES-256-GCM encrypted server-side** (`user_provider_credentials`, key derived from `APP_SECRET`).
- The token is **never returned to any client**, never shown in the frontend, never logged, excluded from data export, and only ever used for requests made on behalf of its owner. It is never shared with other members, including in watch parties.
- The server lists the user's own downloads and matches them to the title by filename (title + year, or `SxxEyy` for episodes). The resulting RD download links are returned only to that user and played directly by their browser; the server does not proxy them.
- **Terms of service:** Real-Debrid's terms prohibit sharing an account and, as far as we know, using it from multiple IP addresses simultaneously (**to verify against the current ToS**). Therefore: one account per person, no shared tokens, and no server-side relaying of RD streams (which would make the server's IP a simultaneous user).
- Users can remove the token at any time (`DELETE /api/me/providers/real-debrid`); admins can disable the integration globally.

## Not supported

- Torrent/P2P playback, local streaming servers (the Stremio desktop "streaming server"), addon catalogs/metadata, Stremio account login or library import, casting, server-side transcoding.
