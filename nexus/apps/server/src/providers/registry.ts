import { eq, sql } from 'drizzle-orm';
import type { DB } from '../db/client.js';
import { providerSettings } from '../db/schema.js';
import { CircuitBreaker, CircuitOpenError } from '../lib/circuit.js';
import type { FootballProvider, MetadataProvider, Provider, StreamProvider } from './types.js';

export interface ProviderStatus {
  id: string;
  name: string;
  kind: Provider['kind'];
  description: Provider['description'];
  enabled: boolean;
  configured: boolean;
  requiresKey: boolean;
  personal: boolean;
  demo: boolean;
  priority: number;
  state: 'ok' | 'degraded' | 'down' | 'disabled' | 'unconfigured';
  circuit: string;
  lastError: string | null;
  lastCheckAt: string | null;
  attribution?: string;
  license?: string;
  rateLimit?: string;
  requests: number;
}

type AnyProvider = MetadataProvider | StreamProvider | FootballProvider;

/**
 * Pluggable provider registry: every source can be enabled, disabled,
 * re-prioritised or replaced at runtime (admin → Providers) without a rebuild.
 * Each provider is isolated behind its own circuit breaker.
 */
export class ProviderRegistry {
  private providers = new Map<string, AnyProvider>();
  private breakers = new Map<string, CircuitBreaker>();
  private settings = new Map<string, { enabled: boolean; priority: number; lastCheckAt: Date | null }>();
  private counters = new Map<string, number>();

  constructor(
    private readonly db: DB,
    private readonly onTransition?: (p: AnyProvider, state: 'down' | 'up', error: string | null) => void,
  ) {}

  register(p: AnyProvider, defaultPriority = 100) {
    this.providers.set(p.id, p);
    this.settings.set(p.id, { enabled: true, priority: defaultPriority, lastCheckAt: null });
    this.breakers.set(
      p.id,
      new CircuitBreaker(p.id, { threshold: 3, baseBackoffMs: 30_000, maxBackoffMs: 15 * 60_000 }, (state, b) => {
        if (state === 'open') this.onTransition?.(p, 'down', b.lastError);
        if (state === 'closed') this.onTransition?.(p, 'up', null);
        void this.persistState(p.id).catch(() => undefined);
      }),
    );
  }

  async load() {
    const rows = await this.db.select().from(providerSettings);
    for (const r of rows) {
      if (this.settings.has(r.id)) this.settings.set(r.id, { enabled: r.enabled, priority: r.priority, lastCheckAt: r.lastCheckAt });
    }
    for (const [id, s] of this.settings) {
      await this.db
        .insert(providerSettings)
        .values({ id, enabled: s.enabled, priority: s.priority, status: this.stateOf(id) })
        .onConflictDoNothing();
    }
  }

  private stateOf(id: string): ProviderStatus['state'] {
    const p = this.providers.get(id)!;
    const s = this.settings.get(id)!;
    if (!p.configured()) return 'unconfigured';
    if (!s.enabled) return 'disabled';
    const b = this.breakers.get(id)!;
    if (b.state === 'open') return 'down';
    if (b.state === 'half_open' || b.failures > 0) return 'degraded';
    return 'ok';
  }

  private async persistState(id: string) {
    const b = this.breakers.get(id)!;
    await this.db
      .update(providerSettings)
      .set({ status: this.stateOf(id), lastError: b.lastError, failureCount: b.failures, requestCount: sql`${providerSettings.requestCount} + ${this.counters.get(id) ?? 0}`, updatedAt: new Date() })
      .where(eq(providerSettings.id, id));
    this.counters.set(id, 0);
  }

  isActive(id: string): boolean {
    const p = this.providers.get(id);
    const s = this.settings.get(id);
    return !!p && !!s && s.enabled && p.configured();
  }

  private active<T extends AnyProvider>(kind: T['kind']): T[] {
    return [...this.providers.values()]
      .filter((p) => p.kind === kind && this.isActive(p.id))
      .sort((a, b) => this.settings.get(a.id)!.priority - this.settings.get(b.id)!.priority) as T[];
  }

  metadata() {
    return this.active<MetadataProvider>('metadata');
  }
  streams() {
    return this.active<StreamProvider>('stream');
  }
  football() {
    return this.active<FootballProvider>('football');
  }
  get<T extends AnyProvider>(id: string): T | undefined {
    return this.providers.get(id) as T | undefined;
  }

  /** Run a call through the provider's circuit breaker. */
  async call<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const b = this.breakers.get(id);
    if (!b) throw new Error(`unknown provider ${id}`);
    this.counters.set(id, (this.counters.get(id) ?? 0) + 1);
    return b.run(fn);
  }

  /** Try providers in priority order until one returns a non-empty result. */
  async firstNonEmpty<P extends AnyProvider, T>(providers: P[], fn: (p: P) => Promise<T[]>): Promise<{ value: T[]; provider: string | null; errors: string[] }> {
    const errors: string[] = [];
    for (const p of providers) {
      try {
        const v = await this.call(p.id, () => fn(p));
        if (v.length > 0) return { value: v, provider: p.id, errors };
      } catch (err) {
        errors.push(`${p.id}: ${err instanceof CircuitOpenError ? 'circuit open' : (err as Error).message}`);
      }
    }
    return { value: [], provider: null, errors };
  }

  async setEnabled(id: string, enabled: boolean) {
    const s = this.settings.get(id);
    if (!s) return false;
    s.enabled = enabled;
    await this.db.update(providerSettings).set({ enabled, status: this.stateOf(id), updatedAt: new Date() }).where(eq(providerSettings.id, id));
    return true;
  }

  async setPriority(id: string, priority: number) {
    const s = this.settings.get(id);
    if (!s) return false;
    s.priority = priority;
    await this.db.update(providerSettings).set({ priority, updatedAt: new Date() }).where(eq(providerSettings.id, id));
    return true;
  }

  async test(id: string): Promise<{ ok: boolean; ms: number; error?: string }> {
    const p = this.providers.get(id);
    if (!p) return { ok: false, ms: 0, error: 'unknown provider' };
    if (!p.configured()) return { ok: false, ms: 0, error: 'not configured (missing API key)' };
    const start = Date.now();
    const b = this.breakers.get(id)!;
    try {
      await p.healthCheck();
      b.success();
      return { ok: true, ms: Date.now() - start };
    } catch (err) {
      b.failure(err);
      return { ok: false, ms: Date.now() - start, error: (err as Error).message };
    } finally {
      const s = this.settings.get(id)!;
      s.lastCheckAt = new Date();
      await this.db.update(providerSettings).set({ lastCheckAt: s.lastCheckAt }).where(eq(providerSettings.id, id)).catch(() => undefined);
      await this.persistState(id).catch(() => undefined);
    }
  }

  status(): ProviderStatus[] {
    return [...this.providers.values()].map((p) => {
      const s = this.settings.get(p.id)!;
      const b = this.breakers.get(p.id)!;
      return {
        id: p.id,
        name: p.name,
        kind: p.kind,
        description: p.description,
        enabled: s.enabled,
        configured: p.configured(),
        requiresKey: p.requiresKey,
        personal: p.personal,
        demo: !!p.demo,
        priority: s.priority,
        state: this.stateOf(p.id),
        circuit: b.state,
        lastError: b.lastError,
        lastCheckAt: s.lastCheckAt?.toISOString() ?? null,
        attribution: p.attribution,
        license: p.license,
        rateLimit: p.rateLimit,
        requests: this.counters.get(p.id) ?? 0,
      };
    });
  }

  attributions(): string[] {
    return [...this.providers.values()].filter((p) => this.isActive(p.id) && p.attribution).map((p) => p.attribution!);
  }
}
