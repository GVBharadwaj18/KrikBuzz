import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { connect } from './db/index.js';

describe('GET /api/health', () => {
  // Nothing listens on port 1, so this also proves the plain check never touches the database.
  const app = buildApp(connect('postgres://localhost:1/none'), { jwtSecret: 'test' });

  it('returns { status: "ok" }', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('returns 503 for ?deep=1 when the database is down', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health?deep=1' });
    expect(res.statusCode).toBe(503);
  });
});
