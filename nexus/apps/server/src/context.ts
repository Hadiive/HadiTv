import type { FastifyBaseLogger } from 'fastify';
import type { Config } from './config.js';
import type { Database, DB } from './db/client.js';
import type { Cache } from './lib/cache.js';
import type { SecretBox } from './lib/crypto.js';
import type { ProviderRegistry } from './providers/registry.js';
import type { RealtimeHub } from './realtime/hub.js';
import type { NotificationService } from './services/notifications.js';
import type { CatalogService } from './services/catalog.js';
import type { FootballService } from './services/football.js';
import type { PartyService } from './services/parties.js';
import type { LoadMonitor } from './services/monitor.js';
import type { DiscordBridge } from './bot/bridge.js';
import type { AuditService } from './services/audit.js';
import type { UserService } from './services/users.js';
import type { LibraryService } from './services/library.js';
import type { BackupService } from './services/backups.js';
import type { Scheduler } from './jobs/scheduler.js';
import type { WebPushService } from './services/webpush.js';
import type { RecommendationService } from './services/recommendations.js';
import type { GuildService } from './services/guild.js';

export interface Ctx {
  cfg: Config;
  /** The app clock (injectable for tests). Use it instead of Date.now() in request handlers. */
  now: () => number;
  database: Database;
  db: DB;
  cache: Cache;
  box: SecretBox;
  log: FastifyBaseLogger;
  providers: ProviderRegistry;
  hub: RealtimeHub;
  audit: AuditService;
  users: UserService;
  library: LibraryService;
  catalog: CatalogService;
  recs: RecommendationService;
  football: FootballService;
  notifications: NotificationService;
  parties: PartyService;
  monitor: LoadMonitor;
  backups: BackupService;
  scheduler: Scheduler;
  webpush: WebPushService;
  discord: DiscordBridge;
  guild: GuildService;
  startedAt: Date;
}
