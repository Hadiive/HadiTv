import { loadConfig } from '../config.js';
import { createDatabase, runMigrations } from './client.js';

const cfg = loadConfig();
const database = createDatabase(cfg.DATABASE_URL, 2);
await runMigrations(database);
await database.close();
console.log('migrations applied');
