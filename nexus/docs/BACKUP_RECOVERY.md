# Backup & recovery

Implementation: `apps/server/src/services/backups.ts` (`BackupService`), CLI `apps/server/src/services/backup-cli.ts`, admin routes under `/api/admin/backups`.

## What is backed up

The whole PostgreSQL database (accounts, preferences, library, history, parties, notifications, settings, audit log, provider settings, VAPID keys…). **Not** included:
- the `.env` file (including `APP_SECRET` — without it, restored personal tokens cannot be decrypted);
- `MEDIA_DIR` files (Personal Library videos);
- the `BACKUP_DIR` itself.

Back these up separately and keep at least one copy **off the server**.

## Requirements

`pg_dump`, `pg_restore` and `psql` must be on the PATH of the process running NEXUS+ (inside the app container in Docker), ideally the same major version as the PostgreSQL server. `GET /api/admin/backups` reports `available: false` if `pg_dump` is missing, and the daily job then skips. Restore simulation additionally needs a DB role allowed to `CREATE DATABASE` and access to the `postgres` maintenance database.

## How a backup is made

1. A row is inserted in `backups` with status `running`.
2. `pg_dump --format=custom --compress=6 --no-owner --no-privileges --file=<BACKUP_DIR>/nexus-<timestamp>-<kind>.dump <DATABASE_URL>`.
3. On success: size and **SHA-256** of the file are recorded, status `ok`. On failure: status `failed` with the error.

Kinds: `manual` (admin or CLI), `scheduled` (daily), `pre_restore` (automatic safety copy before a real restore).

## Schedule & retention

- The `backups.daily` job checks every 30 minutes; when the server-local hour equals `BACKUP_CRON_HOUR` (default `4`; in Docker the container clock is usually UTC) and no backup exists from the last 20 hours, it creates a `scheduled` backup, verifies it, then enforces retention.
- Retention: backups older than `BACKUP_RETENTION_DAYS` (default 14) are deleted (file + row), **except the 3 most recent `verified` backups**, which are always kept.
- Configure: `BACKUP_DIR` (default `./backups`), `BACKUP_RETENTION_DAYS`, `BACKUP_CRON_HOUR`.

## Verify

`verify(id)`:
1. file exists (else status `corrupt`, "file missing");
2. SHA-256 matches the recorded checksum (else `corrupt`, "checksum mismatch");
3. `pg_restore --list` can read the archive (else `corrupt`);
4. status `verified`, `verified_at` set; returns the number of archive entries.

## Simulate a restore (safe)

`simulateRestore(id)` proves a backup is restorable **without touching production data**:
1. `CREATE DATABASE nexus_restore_sim_<timestamp>`;
2. `pg_restore` the dump into it;
3. count tables and users;
4. `DROP DATABASE` (always, in a `finally`).

Returns e.g. `{ ok: true, detail: "34 tables, 9 users" }`. Audited as `backup.restore_simulated`. Do this regularly (e.g. monthly) and after upgrades.

## Admin UI / API

*Admin → Backups* (permission `backups.manage`, i.e. admin/owner):

| Action | Endpoint |
|---|---|
| List, availability, disk usage, retention, schedule | `GET /api/admin/backups` |
| Create now (max 3 per 5 min) | `POST /api/admin/backups` |
| Verify | `POST /api/admin/backups/:id/verify` |
| Simulate restore (max 2 per 5 min) | `POST /api/admin/backups/:id/simulate` |
| Download (**owner only**, audited) | `GET /api/admin/backups/:id/download` |
| Export settings (providers, guild configs, allowlist) as JSON | `GET /api/admin/settings/export` |

There is deliberately **no restore button**: a real restore is CLI-only.

## CLI

Development (tsx):

```bash
pnpm --filter @nexus/server backup list
pnpm --filter @nexus/server backup create
pnpm --filter @nexus/server backup verify <id>
pnpm --filter @nexus/server backup simulate <id>
pnpm --filter @nexus/server backup restore <id> --yes
```

Production build (the server bundle includes `dist/backup-cli.js`), e.g. inside the app container:

```bash
docker compose exec app node dist/backup-cli.js list
docker compose exec app node dist/backup-cli.js restore <id> --yes
```

(The service name depends on your compose file.)

## Real restore

`restore <id> --yes`:
1. refuses without `--yes`;
2. **verifies** the backup (aborts if corrupt);
3. creates a `pre_restore` backup of the current database;
4. `pg_restore --clean --if-exists --no-owner --no-privileges` into `DATABASE_URL`.

Recommended procedure:
1. Announce maintenance (`POST /api/admin/broadcast` with `system.maintenance`).
2. Run a **simulation** of the chosen backup first.
3. Stop the app so no writes happen during the restore (keep PostgreSQL running), run the CLI restore from a one-off container or the host, then start the app again.
4. Make sure the same `APP_SECRET` is in `.env` (otherwise users must re-enter personal tokens, and all sessions are invalid anyway if the secret changed).
5. Log in and check the status page.

Notes:
- Because the `backups` table is itself part of the dump, after a restore the list of backups reflects the restored snapshot; files created later (including the `pre_restore` dump) remain on disk in `BACKUP_DIR` but may not be listed. Use `ls BACKUP_DIR` and the CLI with the file if you need to roll back.
- Migrations run automatically at boot, so restoring an older backup into a newer version is upgraded on next start.

## Disaster recovery (server lost)

1. Provision a new VPS ([VPS_SETUP_AR.md](VPS_SETUP_AR.md)), clone the repo, restore your saved `.env` (same `APP_SECRET`).
2. `docker compose up -d` (fresh empty DB is created and migrated).
3. Copy the latest off-site `.dump` into `BACKUP_DIR`.
4. Restore it with `pg_restore --clean --if-exists --no-owner --no-privileges --dbname=<DATABASE_URL> <file>` (the CLI's `restore` needs a row in the `backups` table, which a fresh DB does not have).
5. Restart the app, update DNS if the IP changed, re-copy `MEDIA_DIR` if you use media mode.
