#!/usr/bin/env node
/**
 * NEXUS+ setup wizard — for non-programmers.
 *   node scripts/setup.mjs
 * Asks a few questions (Arabic + English), generates strong random secrets and writes `.env`.
 * Nothing is sent anywhere. Secrets are never printed. Press Enter to accept the [default].
 * An existing .env is backed up to .env.backup-<time> and its values are offered as defaults.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, copyFileSync, chmodSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');
// Line queue: works interactively and with piped answers (each line answers the next question; EOF = defaults).
const rl = createInterface({ input: process.stdin });
const lines = [];
const waiters = [];
let closed = false;
rl.on('line', (l) => (waiters.length ? waiters.shift()(l) : lines.push(l)));
rl.on('close', () => {
  closed = true;
  while (waiters.length) waiters.shift()('');
});
const nextLine = (prompt) => {
  process.stdout.write(prompt);
  if (lines.length) return Promise.resolve(lines.shift());
  if (closed) return Promise.resolve('');
  return new Promise((r) => waiters.push(r));
};

const old = {};
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) old[m[1]] = m[2];
  }
}

const say = (ar, en) => console.log(`\n${ar}\n${en}`);
async function ask(ar, en, def = '', { secret = false, validate } = {}) {
  for (;;) {
    const shown = def ? (secret ? ' [محفوظ / kept]' : ` [${def}]`) : '';
    const a = (await nextLine(`\n• ${ar}\n  ${en}${shown}\n  > `)).trim();
    const v = a || def;
    const err = validate?.(v);
    if (!err) return v;
    console.log(`  ✗ ${err}`);
    if (closed && !lines.length) throw new Error(`no valid answer for: ${en}`);
  }
}
const yes = async (ar, en, def = false) => /^(y|yes|نعم|ن|1)$/i.test(await ask(`${ar} (نعم/لا)`, `${en} (y/n)`, def ? 'y' : 'n'));
const snowflake = (v) => (!v || /^\d{17,20}$/.test(v) ? null : 'رقم Discord غير صالح (17–20 رقمًا) / not a valid Discord ID');
const snowflakes = (v) => (!v || v.split(',').every((x) => /^\d{17,20}$/.test(x.trim())) ? null : 'أرقام مفصولة بفواصل / comma-separated IDs');

console.log('\n==============================================');
console.log('  NEXUS+ — معالج الإعداد / Setup wizard');
console.log('==============================================');
say('لن يُرسل أي شيء إلى أي مكان. يُكتب كل شيء في ملف .env على هذا الجهاز فقط.', 'Nothing is sent anywhere. Everything goes into .env on this machine only.');
say('⚠️ لا تكتب كلمة مرور Discord أبدًا — لن نطلبها. نحتاج فقط مفاتيح التطبيق من بوابة المطورين.', '⚠️ Never type your Discord password — it is never needed. Only app keys from the Developer Portal.');

const mode = await ask(
  'طريقة التشغيل: 1) خادم VPS مع دومين (موصى به)  2) على هذا الكمبيوتر بـ Docker Desktop  3) للمطورين (pnpm dev)',
  'Mode: 1) VPS with a domain (recommended)  2) this computer with Docker Desktop  3) developers (pnpm dev)',
  old.DOMAIN === 'localhost' ? '2' : old.NODE_ENV === 'development' ? '3' : (process.env.NEXUS_DEFAULT_MODE ?? '1'),
  { validate: (v) => (['1', '2', '3'].includes(v) ? null : '1 / 2 / 3') },
);
const prod = mode === '1';
const localDocker = mode === '2';

let domain = '';
let publicUrl = 'http://localhost:5173';
if (localDocker) {
  domain = 'localhost';
  publicUrl = 'http://localhost:8080';
}
if (prod) {
  // install-vps.sh passes NEXUS_DEFAULT_DOMAIN=<ip>.sslip.io: a free name that already points at this server.
  const suggested = old.DOMAIN ?? process.env.NEXUS_DEFAULT_DOMAIN ?? '';
  if (process.env.NEXUS_DEFAULT_DOMAIN) say(`ما عندك دومين؟ اضغط Enter لاستخدام الرابط المجاني ${process.env.NEXUS_DEFAULT_DOMAIN}`, `No domain? Press Enter to use the free name ${process.env.NEXUS_DEFAULT_DOMAIN}`);
  domain = await ask('الدومين (بدون https)، مثل nexus.example.com — يجب أن يشير إلى IP الخادم', 'Domain (no https), e.g. nexus.example.com — must point at the server IP', suggested, {
    validate: (v) => (/^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/i.test(v) ? null : 'دومين غير صالح / invalid domain'),
  });
  publicUrl = `https://${domain.toLowerCase()}`;
}

const mediaMode = prod && (await yes('هل ستضيف ملفات فيديو تملكها (وضع media)؟', 'Will you add video files you own (media mode)?', old.NEXUS_MODE === 'media'));

say('— Discord (اختياري الآن، يمكنك إضافته لاحقًا) — راجع docs/DISCORD_SETUP_AR.md', '— Discord (optional now; add later) — see docs/DISCORD_SETUP_AR.md');
const clientId = await ask('Application ID (Client ID)', 'Application ID (Client ID)', old.DISCORD_CLIENT_ID ?? '', { validate: snowflake });
const clientSecret = clientId ? await ask('Client Secret (OAuth2)', 'Client Secret (OAuth2)', old.DISCORD_CLIENT_SECRET ?? '', { secret: true }) : '';
const botToken = clientId ? await ask('Bot Token (من صفحة Bot — ليس توكن حسابك الشخصي)', 'Bot Token (Bot page — NOT your personal account token)', old.DISCORD_BOT_TOKEN ?? '', { secret: true }) : '';
const guildId = clientId ? await ask('رقم سيرفر Discord (Guild ID)', 'Discord server (Guild) ID', old.DISCORD_GUILD_ID ?? '', { validate: snowflake }) : '';
const owners = await ask('رقم حسابك في Discord (User ID) ليكون المالك — يمكن عدة أرقام بفواصل', 'Your Discord User ID (owner) — comma-separated for several', old.OWNER_DISCORD_IDS ?? '', { validate: snowflakes });
const access = await ask('من يُسمح له بالدخول؟ 1) قائمة يدوية يوافق عليها المالك (موصى به)  2) كل أعضاء السيرفر', 'Who may sign in? 1) owner-approved allowlist (recommended)  2) every member of the server', old.ACCESS_MODE === 'guild' ? '2' : '1', { validate: (v) => (['1', '2'].includes(v) ? null : '1 / 2') });

say('— مفاتيح اختيارية (Enter للتخطي) —', '— Optional keys (Enter to skip) —');
const tmdb = await ask('TMDB Read Access Token (بيانات الأفلام والمسلسلات)', 'TMDB Read Access Token (movie/series metadata)', old.TMDB_READ_TOKEN ?? '', { secret: true });
const fd = await ask('football-data.org token (مجاني، مباريات الدوريات الكبرى)', 'football-data.org token (free tier, major leagues)', old.FOOTBALL_DATA_TOKEN ?? '', { secret: true });
const af = await ask('API-Football key (اختياري؛ الخطة المجانية 100 طلب/يوم)', 'API-Football key (optional; free plan 100 requests/day)', old.API_FOOTBALL_KEY ?? '', { secret: true });
const demo = await yes('تفعيل المحتوى التجريبي (أفلام Blender المفتوحة + كرة قدم محاكاة، معلَّمة بوضوح)؟', 'Enable demo content (Blender open movies + simulated football, clearly labelled)?', old.ENABLE_DEMO_CONTENT ? old.ENABLE_DEMO_CONTENT === 'true' : true);

rl.close();

// Keys we generate (kept if already present, so sessions / encrypted tokens survive re-running the wizard).
const appSecret = old.APP_SECRET || randomBytes(32).toString('base64');
const pgPassword = old.POSTGRES_PASSWORD || randomBytes(24).toString('base64url');
let vapidPublic = old.VAPID_PUBLIC_KEY ?? '';
let vapidPrivate = old.VAPID_PRIVATE_KEY ?? '';
if (!vapidPublic || !vapidPrivate) {
  try {
    const { createRequire } = await import('node:module');
    const req = createRequire(path.join(root, 'apps/server/package.json'));
    const wp = req('web-push');
    ({ publicKey: vapidPublic, privateKey: vapidPrivate } = wp.generateVAPIDKeys());
  } catch {
    // web-push not installed here (e.g. a VPS without `pnpm install`): the server generates and stores VAPID keys itself on first start.
  }
}

const out = [
  '# Generated by scripts/setup.mjs — keep this file private. Never commit it.',
  `# ${new Date().toISOString()}`,
  '',
  // On a PC without Discord keys, development mode enables the demo-persona login (only reachable from this computer).
  `NODE_ENV=${prod || (localDocker && clientId && clientSecret) ? 'production' : 'development'}`,
  `NEXUS_MODE=${prod ? (mediaMode ? 'media' : 'lightweight') : localDocker ? 'lightweight' : 'development'}`,
  `PUBLIC_URL=${publicUrl}`,
  `DOMAIN=${domain}`,
  `APP_SECRET=${appSecret}`,
  `POSTGRES_PASSWORD=${pgPassword}`,
  prod || localDocker ? '# DATABASE_URL is set by docker-compose.yml' : 'DATABASE_URL=postgres://nexus:nexus@localhost:5432/nexus',
  '',
  `DISCORD_CLIENT_ID=${clientId}`,
  `DISCORD_CLIENT_SECRET=${clientSecret}`,
  `DISCORD_BOT_TOKEN=${botToken}`,
  `DISCORD_GUILD_ID=${guildId}`,
  `DISCORD_ENABLE_BOT=${botToken ? 'true' : 'false'}`,
  `OWNER_DISCORD_IDS=${owners}`,
  `ACCESS_MODE=${access === '2' ? 'guild' : 'allowlist'}`,
  '',
  `TMDB_READ_TOKEN=${tmdb}`,
  `TMDB_REGION=${old.TMDB_REGION ?? 'SA'}`,
  `FOOTBALL_DATA_TOKEN=${fd}`,
  `API_FOOTBALL_KEY=${af}`,
  `ENABLE_DEMO_CONTENT=${demo ? 'true' : 'false'}`,
  '',
  `VAPID_PUBLIC_KEY=${vapidPublic}`,
  `VAPID_PRIVATE_KEY=${vapidPrivate}`,
  `VAPID_SUBJECT=${old.VAPID_SUBJECT ?? (domain ? `mailto:admin@${domain}` : 'mailto:admin@example.invalid')}`,
  '',
  `BACKUP_RETENTION_DAYS=${old.BACKUP_RETENTION_DAYS ?? 14}`,
  `BACKUP_CRON_HOUR=${old.BACKUP_CRON_HOUR ?? 4}`,
  `LOG_LEVEL=${old.LOG_LEVEL ?? 'info'}`,
  '',
];

if (existsSync(envPath)) {
  const bak = `${envPath}.backup-${Date.now()}`;
  copyFileSync(envPath, bak);
  console.log(`\nنسخة احتياطية من الملف القديم / old file backed up: ${path.basename(bak)}`);
}
writeFileSync(envPath, out.join('\n'), { mode: 0o600 });
try {
  chmodSync(envPath, 0o600);
} catch {
  /* windows */
}

console.log('\n✅ تم إنشاء .env / .env written (permissions 600). لم تُطبع أي أسرار / no secrets were printed.');
console.log('\nالخطوات التالية / Next steps:');
if (prod) {
  console.log(`  1) ${mediaMode ? 'docker compose -f docker-compose.yml -f docker-compose.media.yml up -d --build' : 'docker compose up -d --build'}`);
  console.log(`  2) افتح / open ${publicUrl}`);
  if (clientId) console.log(`  3) في بوابة Discord أضف Redirect / add redirect: ${publicUrl}/api/auth/discord/callback`);
  if (botToken) console.log('  4) docker compose exec app node dist/register-cli.js   (تسجيل أوامر البوت / register slash commands)');
} else if (localDocker) {
  console.log('  1) docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build');
  console.log(`  2) افتح / open ${publicUrl}`);
  if (clientId) console.log(`  3) في بوابة Discord أضف Redirect / add redirect: ${publicUrl}/api/auth/discord/callback`);
  else console.log('     بدون مفاتيح Discord: ادخل بالحسابات التجريبية / without Discord keys: sign in with the demo personas');
  if (botToken) console.log('  4) docker compose exec app node dist/register-cli.js');
} else {
  console.log('  1) pnpm install');
  console.log('  2) شغّل PostgreSQL / start PostgreSQL (see README)');
  console.log('  3) pnpm dev  →  http://localhost:5173');
}
if (!owners) console.log('\n⚠️ لم تحدد مالكًا: أول من يسجّل الدخول لن يصبح مشرفًا تلقائيًا. أضف OWNER_DISCORD_IDS لاحقًا. / No owner set: add OWNER_DISCORD_IDS later.');
console.log('');
