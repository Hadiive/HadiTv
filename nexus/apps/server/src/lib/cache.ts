import { eq, lt } from 'drizzle-orm';
import type { DB } from '../db/client.js';
import { cacheEntries } from '../db/schema.js';

/**
 * Two-tier cache (memory LRU + Postgres) with stale-while-error semantics:
 * when a provider is down we may serve data up to `staleUntil`, flagged stale.
 * In-flight requests are de-duplicated.
 */
export class Cache {
  private mem = new Map<string, { value: unknown; freshUntil: number; staleUntil: number }>();
  private inflight = new Map<string, Promise<unknown>>();
  constructor(private readonly db: DB | null, private readonly maxEntries = 2000) {}

  private remember(key: string, entry: { value: unknown; freshUntil: number; staleUntil: number }) {
    this.mem.delete(key);
    this.mem.set(key, entry);
    if (this.mem.size > this.maxEntries) {
      const oldest = this.mem.keys().next().value;
      if (oldest !== undefined) this.mem.delete(oldest);
    }
  }

  async get<T>(key: string): Promise<{ value: T; fresh: boolean } | null> {
    const now = Date.now();
    let e = this.mem.get(key);
    if (!e && this.db) {
      const row = await this.db.query.cacheEntries.findFirst({ where: eq(cacheEntries.key, key) });
      if (row) {
        e = { value: row.value, freshUntil: row.freshUntil.getTime(), staleUntil: row.staleUntil.getTime() };
        this.remember(key, e);
      }
    }
    if (!e || e.staleUntil < now) return null;
    return { value: e.value as T, fresh: e.freshUntil >= now };
  }

  async set(key: string, value: unknown, ttlSec: number, staleSec = ttlSec * 24): Promise<void> {
    const now = Date.now();
    const entry = { value, freshUntil: now + ttlSec * 1000, staleUntil: now + (ttlSec + staleSec) * 1000 };
    this.remember(key, entry);
    if (this.db) {
      await this.db
        .insert(cacheEntries)
        .values({ key, value: value as object, freshUntil: new Date(entry.freshUntil), staleUntil: new Date(entry.staleUntil) })
        .onConflictDoUpdate({ target: cacheEntries.key, set: { value: value as object, freshUntil: new Date(entry.freshUntil), staleUntil: new Date(entry.staleUntil) } })
        .catch(() => undefined);
    }
  }

  /**
   * Return fresh cache, else load; if load fails, fall back to stale cache.
   * Result carries `stale: true` so the UI can show "last updated" notices.
   */
  async wrap<T>(key: string, ttlSec: number, loader: () => Promise<T>, staleSec?: number): Promise<{ value: T; stale: boolean }> {
    const cached = await this.get<T>(key);
    if (cached?.fresh) return { value: cached.value, stale: false };
    const running = this.inflight.get(key) as Promise<T> | undefined;
    const p =
      running ??
      (async () => {
        try {
          const v = await loader();
          await this.set(key, v, ttlSec, staleSec);
          return v;
        } finally {
          this.inflight.delete(key);
        }
      })();
    if (!running) this.inflight.set(key, p);
    try {
      return { value: await p, stale: false };
    } catch (err) {
      if (cached) return { value: cached.value, stale: true };
      throw err;
    }
  }

  async purgeExpired(): Promise<number> {
    const now = Date.now();
    for (const [k, v] of this.mem) if (v.staleUntil < now) this.mem.delete(k);
    if (!this.db) return 0;
    const res = await this.db.delete(cacheEntries).where(lt(cacheEntries.staleUntil, new Date()));
    return res.rowCount ?? 0;
  }

  clearMemory() {
    this.mem.clear();
  }
}
