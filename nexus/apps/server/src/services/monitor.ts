import { monitorEventLoopDelay } from 'node:perf_hooks';
import os from 'node:os';
import { statfs, readFile } from 'node:fs/promises';
import type pg from 'pg';

export type PressureLevel = 'normal' | 'elevated' | 'critical';

export interface MetricsSnapshot {
  at: string;
  level: PressureLevel;
  cpu: { load1: number; cores: number; percent: number };
  memory: { rssMb: number; heapMb: number; systemUsedPercent: number; totalMb: number };
  eventLoopLagMs: number;
  disk: { path: string; usedPercent: number; freeGb: number } | null;
  network: { rxMb: number; txMb: number } | null;
  db: { total: number; idle: number; waiting: number; latencyMs: number | null; ok: boolean };
  uptimeSec: number;
}

/**
 * Load monitor & load shedding. When pressure rises the platform pauses
 * secondary work (metadata prefetch, non-followed football polling), refuses
 * new watch parties at critical level and alerts admins — while keeping
 * progress saving and active sessions running.
 */
export class LoadMonitor {
  private h = monitorEventLoopDelay({ resolution: 20 });
  private lastCpu = process.cpuUsage();
  private lastAt = Date.now();
  level: PressureLevel = 'normal';
  last: MetricsSnapshot | null = null;
  private listeners: Array<(level: PressureLevel, prev: PressureLevel, m: MetricsSnapshot) => void> = [];
  history: Array<{ at: string; cpu: number; mem: number; lag: number }> = [];

  constructor(private readonly pool: pg.Pool | null, private readonly diskPath = '.') {
    this.h.enable();
  }

  onChange(fn: (level: PressureLevel, prev: PressureLevel, m: MetricsSnapshot) => void) {
    this.listeners.push(fn);
  }

  async sample(): Promise<MetricsSnapshot> {
    const now = Date.now();
    const cpu = process.cpuUsage(this.lastCpu);
    const elapsedUs = (now - this.lastAt) * 1000 || 1;
    this.lastCpu = process.cpuUsage();
    this.lastAt = now;
    const cores = os.cpus().length || 1;
    const procPercent = ((cpu.user + cpu.system) / elapsedUs) * 100;
    const lag = this.h.mean / 1e6;
    this.h.reset();
    const mem = process.memoryUsage();
    const total = os.totalmem();
    const used = total - os.freemem();

    let disk: MetricsSnapshot['disk'] = null;
    try {
      const st = await statfs(this.diskPath);
      const totalB = st.blocks * st.bsize;
      const freeB = st.bavail * st.bsize;
      disk = { path: this.diskPath, usedPercent: Math.round(((totalB - freeB) / totalB) * 100), freeGb: +(freeB / 1e9).toFixed(1) };
    } catch {
      /* not supported */
    }

    let network: MetricsSnapshot['network'] = null;
    try {
      const txt = await readFile('/proc/net/dev', 'utf8');
      let rx = 0;
      let tx = 0;
      for (const line of txt.split('\n').slice(2)) {
        const [iface, rest] = line.split(':');
        if (!rest || iface?.trim() === 'lo') continue;
        const cols = rest.trim().split(/\s+/).map(Number);
        rx += cols[0] ?? 0;
        tx += cols[8] ?? 0;
      }
      network = { rxMb: Math.round(rx / 1e6), txMb: Math.round(tx / 1e6) };
    } catch {
      /* non-linux */
    }

    let latencyMs: number | null = null;
    let ok = false;
    if (this.pool) {
      const t = Date.now();
      try {
        await this.pool.query('select 1');
        latencyMs = Date.now() - t;
        ok = true;
      } catch {
        ok = false;
      }
    }

    const sysPercent = Math.round((used / total) * 100);
    let level: PressureLevel = 'normal';
    const load1 = os.loadavg()[0] ?? 0;
    if (lag > 200 || sysPercent > 92 || load1 / cores > 2.5 || (this.pool?.waitingCount ?? 0) > 10) level = 'critical';
    else if (lag > 60 || sysPercent > 85 || load1 / cores > 1.5 || (this.pool?.waitingCount ?? 0) > 3) level = 'elevated';

    const snap: MetricsSnapshot = {
      at: new Date(now).toISOString(),
      level,
      cpu: { load1: +load1.toFixed(2), cores, percent: Math.round(procPercent) },
      memory: { rssMb: Math.round(mem.rss / 1e6), heapMb: Math.round(mem.heapUsed / 1e6), systemUsedPercent: sysPercent, totalMb: Math.round(total / 1e6) },
      eventLoopLagMs: +lag.toFixed(1),
      disk,
      network,
      db: { total: this.pool?.totalCount ?? 0, idle: this.pool?.idleCount ?? 0, waiting: this.pool?.waitingCount ?? 0, latencyMs, ok },
      uptimeSec: Math.round(process.uptime()),
    };
    this.history.push({ at: snap.at, cpu: snap.cpu.percent, mem: snap.memory.rssMb, lag: snap.eventLoopLagMs });
    if (this.history.length > 360) this.history.shift();
    const prev = this.level;
    this.level = level;
    this.last = snap;
    if (prev !== level) for (const l of this.listeners) l(level, prev, snap);
    return snap;
  }

  stop() {
    this.h.disable();
  }
}
