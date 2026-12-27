import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import jwt from '@fastify/jwt';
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

  // Anyone using the match keeps it playing. Not /api/health, which a pinger calls all day.
  app.addHook('onRequest', async (req) => {
    if (req.url.startsWith('/api/matches')) audience.seen();
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.headers({
      'content-security-policy': "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'strict-transport-security': 'max-age=31536000',
    });
  });

  // Postgres text cannot hold a NUL character. That is the sender's mistake, not a server error.
  app.setErrorHandler<Error & { code?: string; statusCode?: number }>((err, req, reply) => {
    if (err.code === '22021') return reply.code(400).send({ error: 'Text contains an invalid character' });
    // A login that outlived its account (the database was reset).
    if (err.code === '23503') return reply.code(401).send({ error: 'Please log in' });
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
  authRoutes(app, sql, redis);
  askRoutes(app, sql, redis);
  pushRoutes(app, sql, redis);
  matchRoutes(app, sql);
  predictionRoutes(app, sql);
  chatRoutes(app, sql, bus, redis);
  simulateRoutes(app, sql, bus);
  attachHub(app, sql, bus, audience);

  // Web build, same origin as the API. Absent in dev, where Vite serves the UI.
  app.register(fastifyStatic, { root: fileURLToPath(new URL('../../web/dist', import.meta.url)) });

  return app;
}
