# Media compatibility

NEXUS+ decides **before playback** whether a source can play in the current runtime (browser, installed PWA, or Discord Activity), and explains why not otherwise. Logic: `packages/shared/src/compatibility.ts` (`checkCompatibility`). The client probes its own capabilities (`MediaSource.isTypeSupported` / `canPlayType`) and passes them in.

## Inputs

- **Source** (`MediaSourceInfo`): `url`, `container`, `mimeType`, `videoCodec`, `audioCodec`, `drm`, `externalOnly`, `hostAllowed`, `subtitles[]`, `qualities[]`.
- **Runtime** (`RuntimeCapabilities`): `runtime` (`browser | discord-activity | pwa`), `mse` (Media Source Extensions available), `nativeHls`, `canPlay(mime)`.

## Container detection (`detectContainer`)

MIME type first (`mpegurl` → HLS, `dash+xml` → DASH, `mp4`, `webm`, `matroska` → MKV), then URL extension: `.m3u8` HLS, `.mpd` DASH, `.mp4/.m4v/.mov` MP4, `.webm`, `.mkv`, `.avi`, `.ts`; otherwise `unknown`.

## Playback engine

| Container | Engine | Condition |
|---|---|---|
| HLS | `hls.js` | if MSE available |
| HLS | `native` | no MSE but native HLS (Safari/iOS) |
| DASH | `dash.js` | MSE required |
| MP4 | `native` | `canPlay('video/mp4')` |
| WebM | `native` | `canPlay('video/webm')` |
| unknown | `native` (attempt) | warning `unknown_container_trying_native` |
| MKV, AVI, TS | — | `container_not_supported` |

## Codec probes

Video (normalised): `avc` (H.264) → `video/mp4; codecs="avc1.42E01E"`, `hevc` (H.265) → `hvc1.1.6.L93.B0`, `av1` → `av01.0.05M.08`, `vp9` → `video/webm; codecs="vp9"`. Any other video codec is reported unsupported.

Audio: `aac` → `mp4a.40.2`, `ac3` → `ac-3`, `eac3` → `ec-3`, `opus`, `mp3`. **DTS and TrueHD** have no probe and are always reported unsupported.

If a codec is not declared by the source, it is not checked.

## Reason codes

| Code | Meaning (shown to users in Arabic/English via `REASON_TEXT`) |
|---|---|
| `no_url` | Source has no playable URL. |
| `drm_not_supported` | DRM-protected — use the official platform app. NEXUS+ never circumvents DRM. |
| `external_player_required` | Needs an external player (e.g. Stremio app: torrents, `notWebReady`). |
| `host_not_mapped` | Inside the Discord Activity, the host is not URL-mapped; open the web app instead. |
| `container_not_supported` | e.g. MKV/AVI in this browser. |
| `video_codec_not_supported` | e.g. HEVC on many desktop browsers. |
| `audio_codec_not_supported` | e.g. DTS, TrueHD, AC-3 where unsupported. |
| `mse_unavailable` | Adaptive streaming not possible in this browser. |

`playable` is true only when there are no reasons. `externalPlaybackRequired` is set for `external_player_required` and `drm_not_supported`. Qualities are returned highest first.

## Subtitles

| Format | Supported | Conversion |
|---|---|---|
| WebVTT (`vtt`) | yes | none |
| SubRip (`srt`) | yes | converted to WebVTT |
| ASS/SSA, PGS, unknown | no | warning `some_subtitles_unsupported` |

For Personal Library files the server converts SRT → VTT on the fly (`GET /api/media/:id/subtitles/:idx`, timestamp commas → dots, `WEBVTT` header). External SRT subtitles (e.g. from addons) must be converted by the client.

## Personal Library streaming

- Files live under `MEDIA_DIR` and are registered by an admin with a mandatory **licence** note. Paths are resolved with `realpath` and must stay inside `MEDIA_DIR` (no traversal, no symlink escape).
- `GET /api/media/:id/stream` supports **HTTP Range** (`206 Partial Content`, default chunk 8 MB when the range is open-ended, `416` on invalid ranges, `accept-ranges: bytes`). Content type is inferred from the extension (`.webm` → video/webm, `.m3u8` → HLS playlist, otherwise video/mp4).
- Requires a logged-in active user. Only these files consume server bandwidth.

## No server transcoding (current build)

The server never transcodes or remuxes. For maximum compatibility encode library files as:

- **MP4 (fMP4 or faststart), H.264 (AVC) High/Main ≤ 1080p, AAC-LC stereo** — plays in every modern browser, iOS and the Discord Activity.
- Optionally WebM (VP9 + Opus) as an extra.
- Subtitles as `.vtt` (or `.srt`).

Example (run on your own machine, not by NEXUS+):

```bash
ffmpeg -i input.mkv -map 0:v:0 -map 0:a:0 -c:v libx264 -preset slow -crf 20 -c:a aac -b:a 160k -ac 2 -movflags +faststart output.mp4
```
