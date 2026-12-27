import { EventEmitter } from 'node:events';
import { DEMO_MATCH_ID } from '@krikbuzz/shared';
import { buildApp } from './app.js';
import { Audience } from './audience.js';
import { connect, migrate, seed } from './db/index.js';
import { connectRedis, Leader, RedisBus } from './redis.js';
import { runSimulator } from './sim/simulator.js';

const { DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, JWT_SECRET, PORT, REDIS_URL } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is not set. Copy .env.example to .env, or set it in Render.');
if (!JWT_SECRET) throw new Error('JWT_SECRET is not set. Copy .env.example to .env, or set it in Render.');

const sql = connect(DATABASE_URL);
await migrate(sql);
await seed(sql, ADMIN_EMAIL, ADMIN_PASSWORD);

const audience = new Audience();
// A mistyped address would stop the server, which can do without Redis. Never logged: it holds the password.
const redisOk = /^rediss?:\/\//.test(REDIS_URL ?? '') && URL.canParse(REDIS_URL!);
if (REDIS_URL && !redisOk) console.warn('REDIS_URL is not a redis:// or rediss:// address: going on without Redis');
const redis = redisOk ? connectRedis(REDIS_URL!) : undefined;
// Carries every live message, one event name per match. Redis takes them to the other servers.
const bus = redis ? new RedisBus(redis, DEMO_MATCH_ID, audience.isWatching) : new EventEmitter();
const leader = redis && new Leader(redis, audience.isWatching);
const app = buildApp(sql, { jwtSecret: JWT_SECRET, bus, audience, redis });

app.listen({ port: Number(PORT ?? 3000), host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});

const isWatching = () => audience.isWatching() && (!leader || leader.isLeader());
void runSimulator(sql, bus, app.log, new AbortController().signal, { isWatching });

// A deploy: hand the match over now, instead of when the lock runs out.
process.once('SIGTERM', async () => {
  await leader?.close();
  process.exit(0);
});
