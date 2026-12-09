import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { desc, eq, lt } from 'drizzle-orm';
import type { DB } from '../db/client.js';
import * as s from '../db/schema.js';

/**
 * Runs a PostgreSQL client tool. Passwords embedded in connection URLs are moved into
 * PGPASSWORD so they never appear in the process list (`ps`) or in error output.
 */
function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ code: number; out: string; err: string }> {
  const extra: NodeJS.ProcessEnv = {};
  const safeArgs = args.map((a) => {
    const m = /^(--dbname=)?(postgres(?:ql)?:\/\/.*)$/.exec(a);
    if (!m) return a;
    try {
      const u = new URL(m[2]!);
      if (u.password) {
        extra.PGPASSWORD = decodeURIComponent(u.password);
        u.password = '';
      }
      return `${m[1] ?? ''}${u.toString()}`;
    } catch {
      return a;
    }
  });
  return new Promise((resolve) => {
    const p = spawn(cmd, safeArgs, { env: { ...process.env, ...env, ...extra } });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => resolve({ code: 127, out, err: e.message }));
    p.on('close', (code) => resolve({ code: code ?? 1, out, err }));
  });
}

async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    createReadStream(file).on('data', (d) => h.update(d)).on('end', resolve).on('error', reject);
  });
  return h.digest('hex');
}

/**
 * PostgreSQL backups with pg_dump (custom format, compressed), SHA-256
 * integrity checks, retention, and restore *simulation* into a scratch
 * database so restores are proven to work before they're needed.
 */
export class BackupService {
  constructor(private readonly db: DB, private readonly databaseUrl: string, private readonly dir: string, private readonly retentionDays: number) {}

  async available(): Promise<boolean> {
    const r = await run('pg_dump', ['--version']);
    return r.code === 0;
  }

  async create(kind: 'manual' | 'scheduled' | 'pre_restore'): Promise<typeof s.backups.$inferSelect> {
    await mkdir(this.dir, { recursive: true });
    const name = `nexus-${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}.dump`;
    const file = path.join(this.dir, name);
    const [row] = await this.db.insert(s.backups).values({ file: name, kind, status: 'running' }).returning();
    const r = await run('pg_dump', ['--format=custom', '--compress=6', '--no-owner', '--no-privileges', `--file=${file}`, this.databaseUrl]);
    if (r.code !== 0) {
      const [failed] = await this.db.update(s.backups).set({ status: 'failed', error: r.err.slice(0, 500) }).where(eq(s.backups.id, row!.id)).returning();
      return failed!;
    }
    const st = await stat(file);
    const sha = await sha256File(file);
    const [ok] = await this.db.update(s.backups).set({ status: 'ok', sizeBytes: st.size, sha256: sha }).where(eq(s.backups.id, row!.id)).returning();
    return ok!;
  }

  list() {
    return this.db.select().from(s.backups).orderBy(desc(s.backups.createdAt)).limit(100);
  }

  private fileOf(name: string) {
    const safe = path.basename(name);
    return path.join(this.dir, safe);
  }

  /** Verify checksum and archive readability (pg_restore --list). */
  async verify(id: string): Promise<{ ok: boolean; detail: string }> {
    const b = await this.db.query.backups.findFirst({ where: eq(s.backups.id, id) });
    if (!b) return { ok: false, detail: 'not found' };
    const file = this.fileOf(b.file);
    if (!existsSync(file)) {
      await this.db.update(s.backups).set({ status: 'corrupt', error: 'file missing' }).where(eq(s.backups.id, id));
      return { ok: false, detail: 'file missing' };
    }
    const sha = await sha256File(file);
    if (b.sha256 && sha !== b.sha256) {
      await this.db.update(s.backups).set({ status: 'corrupt', error: 'checksum mismatch' }).where(eq(s.backups.id, id));
      return { ok: false, detail: 'checksum mismatch' };
    }
    const r = await run('pg_restore', ['--list', file]);
    if (r.code !== 0) {
      await this.db.update(s.backups).set({ status: 'corrupt', error: r.err.slice(0, 300) }).where(eq(s.backups.id, id));
      return { ok: false, detail: 'archive unreadable' };
    }
    const entries = r.out.split('\n').filter((l) => l && !l.startsWith(';')).length;
    await this.db.update(s.backups).set({ status: 'verified', verifiedAt: new Date() }).where(eq(s.backups.id, id));
    return { ok: true, detail: `${entries} archive entries, checksum OK` };
  }

  /**
   * Restore simulation: restore into a temporary database, count users and
   * tables, then drop it. Proves the backup is restorable without touching
   * production data.
   */
  async simulateRestore(id: string): Promise<{ ok: boolean; detail: string }> {
    const b = await this.db.query.backups.findFirst({ where: eq(s.backups.id, id) });
    if (!b) return { ok: false, detail: 'not found' };
    const url = new URL(this.databaseUrl);
    const scratch = `nexus_restore_sim_${Date.now()}`;
    const adminUrl = new URL(url.toString());
    adminUrl.pathname = '/postgres';
    const create = await run('psql', [adminUrl.toString(), '-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE ${scratch}`]);
    if (create.code !== 0) return { ok: false, detail: `cannot create scratch db: ${create.err.slice(0, 200)}` };
    const target = new URL(url.toString());
    target.pathname = `/${scratch}`;
    try {
      const r = await run('pg_restore', ['--no-owner', '--no-privileges', `--dbname=${target}`, this.fileOf(b.file)]);
      if (r.code !== 0) return { ok: false, detail: r.err.slice(0, 300) };
      const q = await run('psql', [target.toString(), '-At', '-c', "select (select count(*) from information_schema.tables where table_schema='public') || ' tables, ' || (select count(*) from users) || ' users'"]);
      return { ok: q.code === 0, detail: q.out.trim() || q.err.slice(0, 200) };
    } finally {
      await run('psql', [adminUrl.toString(), '-c', `DROP DATABASE IF EXISTS ${scratch}`]);
    }
  }

  /** Real restore — owner only, takes a pre-restore backup first. Intended for the CLI. */
  async restore(id: string): Promise<{ ok: boolean; detail: string }> {
    const b = await this.db.query.backups.findFirst({ where: eq(s.backups.id, id) });
    if (!b) return { ok: false, detail: 'not found' };
    const v = await this.verify(id);
    if (!v.ok) return v;
    const safety = await this.create('pre_restore');
    if (safety.status === 'failed') return { ok: false, detail: 'could not take a safety backup first; restore cancelled' };
    // The backups table is part of the dump being restored: remember the catalogue of files that exist on disk
    // now (including the safety backup just taken) and put it back afterwards, so no backup is "forgotten".
    const catalogue = await this.db.select().from(s.backups);
    const r = await run('pg_restore', ['--clean', '--if-exists', '--no-owner', '--no-privileges', `--dbname=${this.databaseUrl}`, this.fileOf(b.file)]);
    await this.db.insert(s.backups).values(catalogue).onConflictDoNothing().catch(() => undefined);
    return { ok: r.code === 0, detail: r.code === 0 ? `restored (safety backup: ${safety.file})` : r.err.slice(0, 300) };
  }

  async enforceRetention(): Promise<number> {
    const cutoff = new Date(Date.now() - this.retentionDays * 86_400_000);
    const old = await this.db.select().from(s.backups).where(lt(s.backups.createdAt, cutoff));
    // Always keep the 3 most recent good backups regardless of age.
    const keep = new Set((await this.db.select({ id: s.backups.id }).from(s.backups).where(eq(s.backups.status, 'verified')).orderBy(desc(s.backups.createdAt)).limit(3)).map((r) => r.id));
    let n = 0;
    for (const b of old) {
      if (keep.has(b.id)) continue;
      await rm(this.fileOf(b.file), { force: true });
      await this.db.delete(s.backups).where(eq(s.backups.id, b.id));
      n++;
    }
    return n;
  }

  async diskUsage(): Promise<number> {
    if (!existsSync(this.dir)) return 0;
    let total = 0;
    for (const f of await readdir(this.dir)) total += (await stat(path.join(this.dir, f))).size;
    return total;
  }

  filePath(name: string) {
    return this.fileOf(name);
  }
}
