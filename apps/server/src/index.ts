import { EventEmitter } from 'node:events';
import { buildApp } from './app.js';
import { Audience } from './audience.js';
import { connect, migrate, seed } from './db/index.js';
import { runSimulator } from './sim/simulator.js';

const { DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, JWT_SECRET, PORT } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is not set. Copy .env.example to .env, or set it in Render.');
if (!JWT_SECRET) throw new Error('JWT_SECRET is not set. Copy .env.example to .env, or set it in Render.');

const sql = connect(DATABASE_URL);
await migrate(sql);
await seed(sql, ADMIN_EMAIL, ADMIN_PASSWORD);

const bus = new EventEmitter(); // Carries every live message, one event name per match.
const audience = new Audience();
const app = buildApp(sql, { jwtSecret: JWT_SECRET, bus, audience });

app.listen({ port: Number(PORT ?? 3000), host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});

void runSimulator(sql, bus, app.log, new AbortController().signal, audience);
