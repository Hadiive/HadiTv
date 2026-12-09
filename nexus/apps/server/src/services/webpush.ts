import * as webpush from 'web-push';
import { and, eq } from 'drizzle-orm';
import type { DB } from '../db/client.js';
import * as s from '../db/schema.js';
import { DeliveryError, type ChannelSender, type NotificationRow } from './notifications.js';

/** Web Push (VAPID). Keys come from env, or are generated once and stored in the DB. */
export class WebPushService implements ChannelSender {
  readonly channel = 'web_push' as const;
  publicKey: string | null = null;
  private configured = false;

  constructor(private readonly db: DB, private readonly subject: string) {}

  async init(envPublic?: string, envPrivate?: string) {
    let pub = envPublic;
    let priv = envPrivate;
    if (!pub || !priv) {
      const row = await this.db.query.systemKv.findFirst({ where: eq(s.systemKv.key, 'vapid') });
      if (row) ({ publicKey: pub, privateKey: priv } = row.value as { publicKey: string; privateKey: string });
      else {
        const keys = webpush.generateVAPIDKeys();
        pub = keys.publicKey;
        priv = keys.privateKey;
        await this.db.insert(s.systemKv).values({ key: 'vapid', value: keys }).onConflictDoNothing();
      }
    }
    webpush.setVapidDetails(this.subject, pub!, priv!);
    this.publicKey = pub!;
    this.configured = true;
  }

  ready() {
    return this.configured;
  }

  async subscribe(userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, userAgent?: string) {
    if (!/^https:\/\//.test(sub.endpoint) || sub.endpoint.length > 1000) throw new Error('invalid endpoint');
    await this.db
      .insert(s.pushSubscriptions)
      .values({ endpoint: sub.endpoint, userId, keys: sub.keys, userAgent: userAgent?.slice(0, 200) })
      .onConflictDoUpdate({ target: s.pushSubscriptions.endpoint, set: { userId, keys: sub.keys } });
  }

  async unsubscribe(userId: string, endpoint: string) {
    await this.db.delete(s.pushSubscriptions).where(and(eq(s.pushSubscriptions.userId, userId), eq(s.pushSubscriptions.endpoint, endpoint)));
  }

  async send(user: { id: string }, n: NotificationRow) {
    const subs = await this.db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.userId, user.id));
    if (subs.length === 0) throw new DeliveryError('no push subscription on any device', true);
    const payload = JSON.stringify({ title: n.title, body: n.body, link: n.link ?? '/notifications', tag: n.dedupeKey.slice(0, 64) });
    let ok = 0;
    for (const sub of subs) {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payload, { TTL: 3600 });
        ok++;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await this.db.delete(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, sub.endpoint));
      }
    }
    if (ok === 0) throw new DeliveryError('push delivery failed', false);
  }
}
