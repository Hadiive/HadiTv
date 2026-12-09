import { existsSync } from 'node:fs';
import { loadConfig } from './config.js';

// Local runs (pnpm dev / start) read the repo-root .env; under Docker the variables come from compose.
for (const f of ['.env', '../../.env']) if (existsSync(f)) { process.loadEnvFile(f); break; }
import { buildApp } from './app.js';

const cfg = loadConfig();
const { app, ctx } = await buildApp({ cfg, background: true });

if (cfg.secretIsEphemeral) app.log.warn('APP_SECRET not set — using a temporary secret (sessions & stored tokens reset on restart). Run `pnpm setup`.');
if (cfg.demoContent) app.log.info('Demo content is ENABLED (Blender open movies + simulated football). Disable with ENABLE_DEMO_CONTENT=false.');

await app.listen({ port: cfg.PORT, host: cfg.HOST });
app.log.info(`NEXUS+ listening on :${cfg.PORT} (mode=${cfg.NEXUS_MODE}, public=${cfg.PUBLIC_URL})`);

let shuttingDown = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`${sig} received — shutting down gracefully`);
    void app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
process.on('unhandledRejection', (err) => ctx.log.error({ err }, 'unhandled rejection'));
