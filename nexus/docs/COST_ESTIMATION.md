# Cost estimation

> **All figures are rough estimates in USD per month, as of December 2026, and must be verified against current provider pricing** (VPS prices, VAT and IPv4 fees change often). They assume a single self-hosted instance as designed.

## Assumptions

- Users watch ~2 h/day on average; peaks of a few simultaneous viewers; 1–2 watch parties per week.
- **Lightweight mode:** the server never relays video (viewers stream directly from the source); the server serves the SPA, API, WebSocket sync, proxied images and the database. Bandwidth is small (images + JSON, roughly 1–5 GB per user per month).
- **Media mode:** the server streams Personal Library files itself. A 1080p H.264 stream is ~3–6 Mbit/s ≈ **1.5–2.5 GB per hour per viewer**; in a watch party **each viewer** pulls their own stream.
- No transcoding (the current build has none), so CPU stays low even in media mode.
- PostgreSQL runs on the same VPS. Backups stored locally plus an off-site copy.
- All third-party APIs used are on **free tiers**: TMDB (free, non-commercial, attribution), TVmaze (free), football-data.org free tier, API-Football free plan (100 req/day), Discord (free). Web Push is free.
- Real-Debrid is **each user's own optional subscription**, not a platform cost (indicative ~€3–4/month per user if they choose it; verify).

## Fixed costs

| Item | Cost |
|---|---|
| Domain name | ~$10–15/year (≈ $1/month) |
| TLS certificate (Let's Encrypt via Caddy) | $0 |
| Discord application, bot, Activity | $0 |
| Metadata & football APIs (free tiers) | $0 |

## VPS sizing

| Mode | Suggested VPS | Example offers (verify) | Est. monthly |
|---|---|---|---|
| **Development** | your own computer | — | $0 |
| **Lightweight** | 2 vCPU, 2–4 GB RAM, 40 GB SSD, ≥ 1 TB traffic | Hetzner CX22 (~€4–5 incl. IPv4), similar small plans at Contabo/Netcup/OVH; DigitalOcean/Vultr/Linode 2 GB ~$12 | **$4–7** (budget hosts) or ~$12 (US clouds) |
| **Media** | 2–4 vCPU, 4–8 GB RAM, storage for your library, generous traffic | Hetzner CX32/CPX31 (~€7–15) + Storage Box or volume (~€3–5 per TB-ish/100 GB volume, verify); providers with 20 TB included traffic preferred | **$10–25** + storage |

## Estimates by number of users

Monthly, USD, excluding the domain (add ~$1).

| Users | Development | Lightweight | Media (library streaming) |
|---|---|---|---|
| **1** | $0 | $4–7 (smallest VPS; 2 GB RAM is enough) | $8–15 — ~60 h/month × ~2 GB ≈ 120 GB traffic; storage dominates |
| **3** | $0 | $4–7 | $10–18 — ~180 h × 2 GB ≈ 360 GB traffic |
| **5** | $0 | $5–8 (4 GB RAM recommended) | $12–22 — ~300 h × 2 GB ≈ 600 GB traffic |
| **10** | $0 | $5–10 (2 vCPU / 4 GB RAM) | $15–30 — ~600 h × 2 GB ≈ 1.2 TB traffic; pick a plan with ≥ 2 TB included traffic, 4 vCPU / 8 GB if parties are frequent |

Notes:
- With 10 users in lightweight mode, traffic stays well inside the included allowance of typical budget VPS plans (often 1–20 TB).
- In media mode, traffic and storage are the cost drivers: 1 TB of library ≈ 150–250 feature films at 1080p. Hetzner and several European hosts include large traffic allowances; US clouds often charge ~$0.01/GB above the allowance.
- Optional off-site backup storage: ~$1–5/month (object storage or a storage box); a compressed DB dump for 10 users is typically well under 100 MB.
- Real-Debrid and any official streaming subscriptions are paid by individual users, not by the platform.

## What would raise costs

- Server-side transcoding (not implemented) would need 4–8 dedicated vCPUs or a GPU.
- Paid API plans (e.g. API-Football beyond 100 req/day, football-data paid tiers for more competitions or live scores).
- Running multiple instances (not supported by the current single-process realtime design).
