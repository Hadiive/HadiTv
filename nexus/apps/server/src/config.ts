import { z } from 'zod';
import { randomBytes } from 'node:crypto';

/**
 * Configuration. Every external integration is optional: a missing key only
 * disables that integration (reported in /api/status and /diagnose), it never
 * stops the platform from booting.
 */
const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  NEXUS_MODE: z.enum(['development', 'lightweight', 'media']).default('development'),
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default('0.0.0.0'),
  PUBLIC_URL: z.string().url().default('http://localhost:5173'),
  DATABASE_URL: z.string().default('postgres://nexus:nexus@localhost:5432/nexus'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  /** 32+ random bytes, base64. Encrypts personal provider tokens & signs sessions. */
  APP_SECRET: z.string().min(32).optional(),

  DISCORD_CLIENT_ID: z.string().optional(),
  DISCORD_CLIENT_SECRET: z.string().optional(),
  DISCORD_BOT_TOKEN: z.string().optional(),
  DISCORD_GUILD_ID: z.string().optional(),
  DISCORD_ENABLE_BOT: bool,
  /** Extra Discord proxy URL mappings for the Activity, e.g. "/img=image.tmdb.org" (comma separated). */
  ACTIVITY_URL_MAPPINGS: z.string().default(''),

  OWNER_DISCORD_IDS: z.string().default(''),
  ACCESS_MODE: z.enum(['allowlist', 'open', 'guild']).default('allowlist'),

  TMDB_READ_TOKEN: z.string().optional(),
  TMDB_REGION: z.string().default('SA'),
  FOOTBALL_DATA_TOKEN: z.string().optional(),
  API_FOOTBALL_KEY: z.string().optional(),

  ENABLE_DEMO_CONTENT: z.string().optional(),
  DEV_LOGIN: bool,

  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default('mailto:admin@example.invalid'),

  MEDIA_DIR: z.string().default('./media'),
  BACKUP_DIR: z.string().default('./backups'),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).default(14),
  BACKUP_CRON_HOUR: z.coerce.number().int().min(0).max(23).default(4),
  WEB_DIST: z.string().default('../web/dist'),
  TRUST_PROXY: bool,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Config = z.infer<typeof schema> & {
  secret: Buffer;
  secretIsEphemeral: boolean;
  owners: string[];
  demoContent: boolean;
  devLogin: boolean;
  discordOAuth: boolean;
  isProd: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // `KEY=` in .env / compose means "not set".
  const parsed = schema.parse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  const isProd = parsed.NODE_ENV === 'production';
  let secret: Buffer;
  let secretIsEphemeral = false;
  if (parsed.APP_SECRET) {
    secret = Buffer.from(parsed.APP_SECRET, 'base64');
    if (secret.length < 32) secret = Buffer.from(parsed.APP_SECRET, 'utf8');
  } else {
    if (isProd) throw new Error('APP_SECRET is required in production (run: pnpm setup)');
    secret = randomBytes(32);
    secretIsEphemeral = true;
  }
  const demoContent = parsed.ENABLE_DEMO_CONTENT ? parsed.ENABLE_DEMO_CONTENT === 'true' : !isProd;
  return {
    ...parsed,
    secret,
    secretIsEphemeral,
    owners: parsed.OWNER_DISCORD_IDS.split(',').map((s) => s.trim()).filter(Boolean),
    demoContent,
    // Dev login can never be enabled in production.
    devLogin: !isProd && (parsed.DEV_LOGIN || !parsed.DISCORD_CLIENT_ID),
    discordOAuth: !!(parsed.DISCORD_CLIENT_ID && parsed.DISCORD_CLIENT_SECRET),
    isProd,
  };
}
