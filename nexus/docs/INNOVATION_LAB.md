# Innovation lab

> **Everything on this page is a future idea. None of it is implemented in v0.1.0.** Ideas are listed to guide discussion, not as commitments. Each must respect the platform rules: no unauthorized content, no DRM circumvention, privacy from admins, optional integrations, Discord ToS.

## Watching together
- **Second-screen mode:** phone as remote + live match stats while the TV/PC plays the party.
- **Party replays of reactions:** opt-in timeline of emoji reactions (not chat) shown as a heatmap when someone watches the same title later.
- **"Cinema night" planner:** poll for date/time and title in one flow, auto-create a scheduled party and Discord event.
- **Voice-aware parties:** auto-suggest a party when 3+ opted-in friends are in the same voice room.
- **Episode marathon mode:** auto-advance episodes for the whole party with a group "one more?" vote.
- **Co-host management UI** and per-member permissions (the data model already has a `cohost` role).

## Discovery
- **Mood picker:** "short & funny", "something we've never seen", mapped onto the existing scoring engine.
- **Group taste map:** visualise overlap of members' genre weights (aggregate only, opt-in).
- **Arabic-first curation rows:** Ramadan series, Khaleeji/Egyptian/Levantine filters (needs reliable metadata).
- **Optional local AI summaries** of plots/episodes using a self-hosted model (no paid API, opt-in).

## Football
- **Prediction league** among friends (points per correct score, spoiler-safe reveal).
- **Match-night auto-party:** when two followers' team plays, propose a party 30 minutes before kick-off.
- **Spoiler-safe "catch-up" mode:** progressive reveal of a match's events in order.
- **More providers** (e.g. Saudi broadcaster schedules where an official API exists).

## Notifications
- **Smart batching:** merge several goals in a minute into one notification.
- **Learning quiet hours:** suggest quiet hours from when the user usually dismisses notifications (local computation, opt-in).
- **Per-device channels** (e.g. push only on phone).
- **Natural-language rule builder** ("tell me only Hilal goals at night").

## Platform
- **Server-side transcoding (optional, media mode)** with hardware acceleration where available.
- **Horizontal scaling:** move party state to PostgreSQL LISTEN/NOTIFY or Redis.
- **Encrypted off-site backups** to S3-compatible storage with restore drills.
- **Accessibility:** audio description track support, dyslexia-friendly fonts, high-contrast theme.
- **Achievements** (opt-in, private by default): "10 movie nights", "watched a full season".
