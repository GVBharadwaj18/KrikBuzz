import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import type { Sql } from 'postgres';

// Built separately from listen() so tests can drive it with app.inject().
export function buildApp(sql: Sql) {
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

  // Web build, same origin as the API. Absent in dev, where Vite serves the UI.
  app.register(fastifyStatic, { root: fileURLToPath(new URL('../../web/dist', import.meta.url)) });

  return app;
}
