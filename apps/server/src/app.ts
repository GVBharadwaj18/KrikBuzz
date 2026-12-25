import Fastify from 'fastify';

// Built separately from listen() so tests can drive it with app.inject().
export function buildApp() {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  app.get('/api/health', async () => ({ status: 'ok' }));

  return app;
}
