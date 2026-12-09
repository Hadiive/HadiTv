import { loadConfig } from '../config.js';
import { createDatabase } from '../db/client.js';
import { BackupService } from './backups.js';

const [cmd, arg] = process.argv.slice(2);
const cfg = loadConfig();
const database = createDatabase(cfg.DATABASE_URL, 2);
const svc = new BackupService(database.db, cfg.DATABASE_URL, cfg.BACKUP_DIR, cfg.BACKUP_RETENTION_DAYS);
try {
  if (cmd === 'create') console.log(await svc.create('manual'));
  else if (cmd === 'list') console.table((await svc.list()).map((b) => ({ id: b.id, file: b.file, status: b.status, size: b.sizeBytes, at: b.createdAt })));
  else if (cmd === 'verify' && arg) console.log(await svc.verify(arg));
  else if (cmd === 'simulate' && arg) console.log(await svc.simulateRestore(arg));
  else if (cmd === 'restore' && arg) {
    if (!process.argv.includes('--yes')) {
      console.error('Restoring REPLACES the live database. Re-run with --yes to confirm (a pre-restore backup is taken automatically).');
      process.exitCode = 1;
    } else console.log(await svc.restore(arg));
  } else console.log('usage: backup <create|list|verify ID|simulate ID|restore ID --yes>');
} finally {
  await database.close();
}
