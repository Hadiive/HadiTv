/**
 * Circuit breaker with exponential backoff. After `threshold` consecutive
 * failures the circuit opens; it half-opens after a backoff that doubles on
 * each re-failure (capped), letting one trial request through.
 */
export type CircuitState = 'closed' | 'open' | 'half_open';

export class CircuitBreaker {
  state: CircuitState = 'closed';
  failures = 0;
  openedAt = 0;
  backoffMs: number;
  lastError: string | null = null;
  private trial = false;

  constructor(
    public readonly name: string,
    private readonly opts: { threshold?: number; baseBackoffMs?: number; maxBackoffMs?: number; now?: () => number } = {},
    private readonly onChange?: (state: CircuitState, breaker: CircuitBreaker) => void,
  ) {
    this.backoffMs = opts.baseBackoffMs ?? 15_000;
  }

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  canRequest(): boolean {
    if (this.state === 'closed') return true;
    if (this.state === 'open' && this.now() - this.openedAt >= this.backoffMs) {
      this.set('half_open');
    }
    if (this.state === 'half_open' && !this.trial) {
      this.trial = true;
      return true;
    }
    return false;
  }

  success() {
    this.failures = 0;
    this.trial = false;
    this.backoffMs = this.opts.baseBackoffMs ?? 15_000;
    this.lastError = null;
    if (this.state !== 'closed') this.set('closed');
  }

  failure(err: unknown) {
    this.failures++;
    this.trial = false;
    this.lastError = err instanceof Error ? err.message : String(err);
    if (this.state === 'half_open') {
      this.backoffMs = Math.min(this.backoffMs * 2, this.opts.maxBackoffMs ?? 15 * 60_000);
      this.openedAt = this.now();
      this.set('open');
    } else if (this.state === 'closed' && this.failures >= (this.opts.threshold ?? 3)) {
      this.openedAt = this.now();
      this.set('open');
    }
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.canRequest()) throw new CircuitOpenError(this.name);
    try {
      const out = await fn();
      this.success();
      return out;
    } catch (err) {
      this.failure(err);
      throw err;
    }
  }

  private set(s: CircuitState) {
    if (this.state === s) return;
    this.state = s;
    this.onChange?.(s, this);
  }
}

export class CircuitOpenError extends Error {
  constructor(name: string) {
    super(`circuit open for ${name}`);
  }
}
