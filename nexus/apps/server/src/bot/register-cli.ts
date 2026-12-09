import { REST, Routes } from 'discord.js';
import { loadConfig } from '../config.js';
import { buildCommands } from './commands.js';

/**
 * Registers global application commands (works for both Guild Install and
 * User Install). Pass --guild <id> to register to a single test server
 * instantly instead (global updates can take a while to propagate).
 */
const cfg = loadConfig();
if (!cfg.DISCORD_BOT_TOKEN || !cfg.DISCORD_CLIENT_ID) {
  console.error('DISCORD_BOT_TOKEN and DISCORD_CLIENT_ID are required. See docs/DISCORD_SETUP_AR.md');
  process.exit(1);
}
const rest = new REST({ version: '10' }).setToken(cfg.DISCORD_BOT_TOKEN);
const guildIdx = process.argv.indexOf('--guild');
const guildId = guildIdx > 0 ? process.argv[guildIdx + 1] : undefined;
const body = buildCommands();
const route = guildId ? Routes.applicationGuildCommands(cfg.DISCORD_CLIENT_ID, guildId) : Routes.applicationCommands(cfg.DISCORD_CLIENT_ID);
// Entry point commands are global-only.
const payload = guildId ? body.filter((c) => (c as { type?: number }).type !== 4) : body;
const res = (await rest.put(route, { body: payload })) as unknown[];
console.log(`Registered ${res.length} commands ${guildId ? `to guild ${guildId}` : 'globally'}.`);
