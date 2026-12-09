/**
 * Lightweight in-process scheduler (no Redis needed at this scale).
 * All scheduled work is durable because its *state* lives in Postgres
 * (deferred notifications, scheduled parties/announcements…); ticks just
 * process what is due, so restarts never lose or duplicate work.
 */
export interface TaskDef {
  name: string;
  everyMs: number;
  /** 'core' keeps running under load; 'secondary' pauses when pressure is elevated. */
  priority: 'core' | 'secondary';
  run: () => Promise<unknown>;
  initialDelayMs?: number;
}

export interface TaskStatus {
  name: string;
  priority: 'core' | 'secondary';
  everyMs: number;
  running: boolean;
  lastRunAt: string | null;
  lastDurationMs: number | null;
  lastError: string | null;
  lastResult: unknown;
  runs: number;
  skipped: number;
}

export class Scheduler {
  private tasks = new Map<string, TaskDef & { timer?: NodeJS.Timeout; status: TaskStatus }>();
  private stopped = false;

  constructor(private readonly shouldShed: () => boolean, private readonly log: { error: (o: unknown, m?: string) => void }) {}

  add(def: TaskDef) {
    this.tasks.set(def.name, {
      ...def,
      status: { name: def.name, priority: def.priority, everyMs: def.everyMs, running: false, lastRunAt: null, lastDurationMs: null, lastError: null, lastResult: null, runs: 0, skipped: 0 },
    });
  }

  start() {
    this.stopped = false;
    for (const t of this.tasks.values()) {
      const loop = async () => {
        if (this.stopped) return;
        await this.runNow(t.name);
        if (!this.stopped) {
          t.timer = setTimeout(loop, t.everyMs);
          t.timer.unref?.();
        }
      };
      t.timer = setTimeout(loop, t.initialDelayMs ?? 1000 + Math.random() * 2000);
      t.timer.unref?.();
    }
  }

  async runNow(name: string, force = false) {
    const t = this.tasks.get(name);
    if (!t || t.status.running) return;
    if (!force && t.priority === 'secondary' && this.shouldShed()) {
      t.status.skipped++;
      return;
    }
    t.status.running = true;
    const start = Date.now();
    try {
      t.status.lastResult = await t.run();
      t.status.lastError = null;
    } catch (err) {
      t.status.lastError = (err as Error).message;
      this.log.error({ err, task: name }, 'scheduled task failed');
    } finally {
      t.status.running = false;
      t.status.runs++;
      t.status.lastRunAt = new Date().toISOString();
      t.status.lastDurationMs = Date.now() - start;
    }
  }

  stop() {
    this.stopped = true;
    for (const t of this.tasks.values()) clearTimeout(t.timer);
  }

  status(): TaskStatus[] {
    return [...this.tasks.values()].map((t) => t.status);
  }
}
