import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import type { Redis } from 'ioredis';
import type { Sql } from 'postgres';
import { Audience } from './audience.js';
import { pushRoutes } from './push.js';
import { askRoutes } from './routes/ask.js';
import { authRoutes } from './routes/auth.js';
import { chatRoutes } from './routes/chat.js';
import { matchRoutes } from './routes/matches.js';
import { predictionRoutes } from './routes/predictions.js';
import { simulateRoutes } from './routes/simulate.js';
import { attachHub } from './ws/hub.js';

type Options = { jwtSecret: string; bus?: EventEmitter; audience?: Audience; redis?: Redis };

// Built separately from listen() so tests can drive it with app.inject().
export function buildApp(sql: Sql, { jwtSecret, bus = new EventEmitter(), audience = new Audience(), redis }: Options) {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  // Postgres text cannot hold a NUL character. That is the sender's mistake, not a server error.
  app.setErrorHandler<Error & { code?: string; statusCode?: number }>((err, req, reply) => {
    if (err.code === '22021') return reply.code(400).send({ error: 'Text contains an invalid character' });
    if (err.statusCode && err.statusCode < 500) return reply.send(err);
    req.log.error(err); // The details can name the database, so they stay in the log.
    return reply.code(500).send({ error: 'Something went wrong. Please try again.' });
  });

  app.get<{ Querystring: { deep?: string } }>('/api/health', async (req, reply) => {
    if (req.query.deep === '1') {
      try {
        await sql`SELECT 1`;
      } catch (err) {
        req.log.error(err);
        return reply.code(503).send({ status: 'error' });
      }
    }
    // Redis down is not an error: everything works without it, on one server.
    return { status: 'ok', redis: req.query.deep === '1' && redis ? redis.status : undefined };
  });

  app.register(jwt, { secret: jwtSecret, sign: { expiresIn: '12h' } });
  app.register(rateLimit, { global: false, redis, nameSpace: 'krikbuzz:limit:', skipOnError: true });
  // Registered, so they load after the rate limiter they need.
  app.register(authRoutes, { sql });
  app.register(askRoutes, { sql });
  app.register(pushRoutes, { sql });
  matchRoutes(app, sql, audience);
  predictionRoutes(app, sql);
  chatRoutes(app, sql, bus, redis);
  simulateRoutes(app, sql, bus);
  attachHub(app, sql, bus, audience);

  // Web build, same origin as the API. Absent in dev, where Vite serves the UI.
  app.register(fastifyStatic, { root: fileURLToPath(new URL('../../web/dist', import.meta.url)) });

  return app;
}
