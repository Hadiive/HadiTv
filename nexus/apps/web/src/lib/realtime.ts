import { estimateClockOffset, type ClientMessage, type ServerMessage, type ClockSample } from '@nexus/shared';
import { getBearer } from './api';

type Handler = (m: ServerMessage) => void;

/**
 * One WebSocket per tab: presence, notifications and party sync. Only control
 * messages travel here — never video. Reconnects with backoff and re-joins parties.
 */
class Realtime {
  private ws: WebSocket | null = null;
  private handlers = new Set<Handler>();
  private queue: ClientMessage[] = [];
  private parties = new Set<string>();
  private samples: ClockSample[] = [];
  private pingId = 0;
  private pending = new Map<number, number>();
  private retry = 0;
  private timer: number | null = null;
  private stopped = true;
  offset = 0; // serverTime - clientTime (ms)
  rtt = 0;
  connected = false;
  userId: string | null = null;
  private statusListeners = new Set<(c: boolean) => void>();

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.ws?.close();
    this.ws = null;
    if (this.timer) clearInterval(this.timer);
  }

  serverNow() {
    return Date.now() + this.offset;
  }

  on(h: Handler) {
    this.handlers.add(h);
    return () => void this.handlers.delete(h);
  }

  onStatus(l: (c: boolean) => void) {
    this.statusListeners.add(l);
    return () => void this.statusListeners.delete(l);
  }

  send(m: ClientMessage) {
    if (m.t === 'party.join') this.parties.add(m.partyId);
    if (m.t === 'party.leave') this.parties.delete(m.partyId);
    if (this.ws?.readyState === WebSocket.OPEN && this.userId) this.ws.send(JSON.stringify(m));
    else if (m.t !== 'ping') this.queue.push(m);
  }

  private setConnected(c: boolean) {
    this.connected = c;
    this.statusListeners.forEach((l) => l(c));
  }

  private connect() {
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      const token = getBearer();
      if (token) ws.send(JSON.stringify({ t: 'auth', token }));
    };
    ws.onmessage = (ev) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.t === 'hello') {
        this.userId = msg.userId;
        this.retry = 0;
        this.setConnected(true);
        this.offset = msg.serverTime - Date.now();
        this.samples = [];
        for (let i = 0; i < 5; i++) setTimeout(() => this.ping(), i * 300);
        if (this.timer) clearInterval(this.timer);
        this.timer = window.setInterval(() => this.ping(), 15_000);
        for (const p of this.parties) ws.send(JSON.stringify({ t: 'party.join', partyId: p }));
        const q = this.queue.splice(0);
        for (const m of q) if (m.t !== 'party.join' || !this.parties.has(m.partyId)) ws.send(JSON.stringify(m));
      } else if (msg.t === 'pong') {
        const t0 = this.pending.get(msg.id);
        if (t0 == null) return;
        this.pending.delete(msg.id);
        this.samples.push({ t0, server: msg.s, t1: Date.now() });
        if (this.samples.length > 12) this.samples.shift();
        const est = estimateClockOffset(this.samples);
        this.offset = est.offset;
        this.rtt = est.rtt;
      }
      this.handlers.forEach((h) => h(msg));
    };
    ws.onclose = (ev) => {
      this.setConnected(false);
      this.userId = null;
      if (this.timer) clearInterval(this.timer);
      if (this.stopped || ev.code === 4003) return;
      const delay = Math.min(15_000, 500 * 2 ** this.retry++) + Math.random() * 400;
      setTimeout(() => !this.stopped && this.connect(), delay);
    };
  }

  private ping() {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const id = ++this.pingId;
    const c = Date.now();
    this.pending.set(id, c);
    this.ws.send(JSON.stringify({ t: 'ping', id, c }));
  }
}

export const rt = new Realtime();
