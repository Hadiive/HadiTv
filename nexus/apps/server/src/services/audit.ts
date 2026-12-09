import { and, desc, eq, gte } from 'drizzle-orm';
import type { DB } from '../db/client.js';
import { auditLog } from '../db/schema.js';
import { hashIp } from '../lib/crypto.js';

export type AuditCategory = 'auth' | 'admin' | 'security' | 'privacy' | 'system';

/** Append-only audit trail. Never stores secrets, raw IPs or watch history. */
export class AuditService {
  constructor(private readonly db: DB, private readonly secret: Buffer) {}

  async log(category: AuditCategory, action: string, opts: { actorId?: string | null; target?: string | null; meta?: Record<string, unknown>; ip?: string } = {}) {
    await this.db
      .insert(auditLog)
      .values({ category, action, actorId: opts.actorId ?? null, target: opts.target ?? null, meta: opts.meta ?? {}, ipHash: hashIp(this.secret, opts.ip) })
      .catch(() => undefined);
  }

  async list(opts: { category?: AuditCategory; limit?: number; since?: Date } = {}) {
    const where = [opts.category ? eq(auditLog.category, opts.category) : undefined, opts.since ? gte(auditLog.createdAt, opts.since) : undefined].filter(Boolean);
    return this.db
      .select()
      .from(auditLog)
      .where(where.length ? and(...(where as never[])) : undefined)
      .orderBy(desc(auditLog.createdAt))
      .limit(Math.min(opts.limit ?? 100, 500));
  }
}
