import { loadConfig } from './config.js';
import { postgresDb } from './db/client.js';
import { migrate } from './db/migrate.js';
import { buildApp } from './app.js';

const config = loadConfig();
const db = postgresDb(config.DATABASE_URL);
const applied = await migrate(db);
const app = await buildApp(config, db, { logger: true });
if (applied.length) app.log.info({ applied }, 'migrações aplicadas');
await app.listen({ port: config.PORT, host: config.HOST });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => { await app.close(); await db.close(); process.exit(0); });
}
