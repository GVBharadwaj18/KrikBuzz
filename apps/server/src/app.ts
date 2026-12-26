import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import type { Sql } from 'postgres';
import { Audience } from './audience.js';
import { authRoutes } from './routes/auth.js';
import { matchRoutes } from './routes/matches.js';
import { predictionRoutes } from './routes/predictions.js';
import { simulateRoutes } from './routes/simulate.js';
import { attachHub } from './ws/hub.js';

type Options = { jwtSecret: string; bus?: EventEmitter; audience?: Audience };

// Built separately from listen() so tests can drive it with app.inject().
export function buildApp(sql: Sql, { jwtSecret, bus = new EventEmitter(), audience = new Audience() }: Options) {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  app.get<{ Querystring: { deep?: string } }>('/api/health', async (req, reply) => {
    if (req.query.deep === '1') {
      try {
        await sql`SELECT 1`;
      } catch (err) {
        req.log.error(err);
        return reply.code(503).send({ status: 'error' });
      }
    }
    return { status: 'ok' };
  });

  app.register(jwt, { secret: jwtSecret, sign: { expiresIn: '12h' } });
  app.register(rateLimit, { global: false });
  app.register(authRoutes, { sql }); // Registered, so it loads after the rate limiter it needs.
  matchRoutes(app, sql, audience);
  predictionRoutes(app, sql);
  simulateRoutes(app, sql, bus);
  attachHub(app, sql, bus, audience);

  // Web build, same origin as the API. Absent in dev, where Vite serves the UI.
  app.register(fastifyStatic, { root: fileURLToPath(new URL('../../web/dist', import.meta.url)) });

  return app;
}
