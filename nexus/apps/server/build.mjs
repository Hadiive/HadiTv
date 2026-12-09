import { build } from 'esbuild';
import { cpSync, rmSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true });
const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  packages: 'external',
  // workspace package is TS source: bundle it in
  plugins: [{
    name: 'bundle-workspace',
    setup(b) {
      b.onResolve({ filter: /^@nexus\/shared$/ }, () => ({ path: new URL('../../packages/shared/src/index.ts', import.meta.url).pathname }));
    },
  }],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
};
await build({ ...common, entryPoints: { index: 'src/index.ts', 'register-cli': 'src/bot/register-cli.ts', 'migrate-cli': 'src/db/migrate-cli.ts', 'backup-cli': 'src/services/backup-cli.ts' }, outdir: 'dist' });
cpSync('drizzle', 'dist/drizzle', { recursive: true });
console.log('server built -> dist/');
