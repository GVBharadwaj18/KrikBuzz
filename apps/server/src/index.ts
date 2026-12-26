import { EventEmitter } from 'node:events';
import { buildApp } from './app.js';
import { connect, migrate, seed } from './db/index.js';
import { runSimulator } from './sim/simulator.js';

const { DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, PORT } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is not set. Copy .env.example to .env, or set it in Render.');

const sql = connect(DATABASE_URL);
await migrate(sql);
await seed(sql, ADMIN_EMAIL, ADMIN_PASSWORD);

const app = buildApp(sql);

app.listen({ port: Number(PORT ?? 3000), host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});

// Carries every live message, one event name per match. Phase 5 adds the WebSocket listeners.
const bus = new EventEmitter();
// Off unless asked for: a running match keeps the database awake and uses up its free hours.
if (process.env.SIMULATOR === 'on') void runSimulator(sql, bus, app.log, new AbortController().signal);
else app.log.info('simulator is off: set SIMULATOR=on to run the match');
