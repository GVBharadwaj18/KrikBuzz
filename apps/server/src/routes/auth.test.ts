import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { migrate, seed } from '../db/index.js';
import { createTestDb } from '../db/testDb.js';
import { replayFor } from '../sim/replays.js';
import { runSimulator } from '../sim/simulator.js';

let sql: Sql;
let drop: () => Promise<void>;
let app: FastifyInstance;
const bus = new EventEmitter();

const post = (url: string, payload: object, token?: string) =>
  app.inject({ method: 'POST', url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = (body: object) => post('/api/auth/signup', body);
const login = (email: string, password: string) => post('/api/auth/login', { email, password });
const fan = { email: 'fan@example.com', password: 'secret1', name: 'Asha' };

beforeAll(async () => {
  ({ sql, drop } = await createTestDb());
  await migrate(sql);
  await seed(sql, 'admin@example.com', 'admin-password');
  app = buildApp(sql, { jwtSecret: 'test', bus });
});
afterAll(async () => {
  await app.close();
  await drop();
});

describe('signup and login', () => {
  it('signs up a fan, ignoring any role in the body', async () => {
    const res = await signup({ ...fan, role: 'admin' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ token: expect.any(String), user: { id: expect.any(String), email: fan.email, name: 'Asha', role: 'fan' } });
    expect((await sql`SELECT role, password_hash FROM users WHERE email = ${fan.email}`)[0]).toEqual({
      role: 'fan',
      password_hash: expect.stringMatching(/^\$2/),
    });
  });

  it('refuses a duplicate email, whatever its case', async () => {
    expect((await signup({ ...fan, email: 'FAN@example.com' })).statusCode).toBe(409);
  });

  it('refuses incomplete or invalid details', async () => {
    for (const bad of [{ email: 'nope' }, { password: 'short' }, { password: 'x'.repeat(73) }, { name: '  ' }, { name: undefined }]) {
      expect((await signup({ ...fan, email: 'new@example.com', ...bad })).statusCode).toBe(400);
    }
  });

  it('refuses an abusive name, and a login whose account is gone', async () => {
    expect((await post('/api/auth/signup', { email: 'rude@example.com', password: 'secret1', name: 'b1tch' })).statusCode).toBe(422);
    const { token } = (await post('/api/auth/signup', { email: 'gone@example.com', password: 'secret1', name: 'Gone' })).json();
    await sql`DELETE FROM users WHERE email = 'gone@example.com'`;
    expect((await post('/api/matches/demo/chat', { text: 'hello' }, token)).statusCode).toBe(401);
    expect((await post('/api/matches/demo/predictions', { innings: 2, over: 20, bucket: '0-5' }, token)).statusCode).toBe(401);
  });

  it('logs in, and says the same thing for a wrong password and an unknown email', async () => {
    const ok = await login('Fan@Example.com', fan.password);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ token: expect.any(String), user: { id: expect.any(String), email: fan.email, name: 'Asha', role: 'fan' } });
    const wrong = await login(fan.email, 'wrong-password');
    const unknown = await login('nobody@example.com', fan.password);
    expect([wrong.statusCode, unknown.statusCode]).toEqual([401, 401]);
    expect(wrong.json()).toEqual(unknown.json());
  });

  it('blocks repeated attempts on one account only', async () => {
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await login('target@example.com', 'guess')).statusCode);
    expect(codes).toEqual([...Array(10).fill(401), 429]);
    expect((await login(fan.email, fan.password)).statusCode).toBe(200);
  });
});

describe('POST /simulate', () => {
  let admin: string;
  const simulate = (body: object, token?: string) => post('/api/matches/demo/simulate', body, token);
  const balls = async () => (await sql`SELECT count(*)::int AS n FROM balls`)[0].n as number;
  const match = async () => (await sql`SELECT cycle, title, paused, sim_speed_ms FROM matches`)[0];

  beforeAll(async () => {
    admin = (await login('admin@example.com', 'admin-password')).json().token;
  });

  it('is for admins only, before the body is looked at', async () => {
    const { token } = (await login(fan.email, fan.password)).json();
    for (const body of [{ action: 'pause' }, {}]) {
      expect((await simulate(body)).statusCode).toBe(401);
      expect((await simulate(body, 'not-a-token')).statusCode).toBe(401);
      expect((await simulate(body, token)).statusCode).toBe(403);
    }
    const forged = buildApp(sql, { jwtSecret: 'other' });
    await forged.ready();
    expect((await simulate({ action: 'pause' }, forged.jwt.sign({ sub: 'x', role: 'admin' }))).statusCode).toBe(401);
    expect((await match()).paused).toBe(false);
  });

  it('refuses unknown actions, a bad speed and an unknown match', async () => {
    for (const body of [{}, { action: 'explode' }, { action: 'speed' }, { action: 'speed', speed_ms: 0 }, { action: 'speed', speed_ms: 3001 }]) {
      expect((await simulate(body, admin)).statusCode).toBe(400);
    }
    expect((await post('/api/matches/nope/simulate', { action: 'pause' }, admin)).statusCode).toBe(404);
  });

  it('pause stops the balls at once, next bowls exactly one, resume carries on', async () => {
    await sql`UPDATE matches SET sim_speed_ms = 20`;
    const stop = new AbortController();
    const running = runSimulator(sql, bus, app.log, stop.signal, { isWatching: () => true });
    const seen: number[] = [];
    bus.on('demo', (message) => message.type === 'ball' && seen.push(message.seq));
    await vi.waitFor(async () => expect(await balls()).toBeGreaterThan(10), 5000);

    expect((await simulate({ action: 'pause' }, admin)).json()).toMatchObject({ paused: true });
    const paused = await balls();
    await sleep(300);
    expect(await balls()).toBe(paused);

    expect((await simulate({ action: 'next' }, admin)).statusCode).toBe(200);
    expect(await balls()).toBe(paused + 1);
    expect(seen.at(-1)).toBe(paused + 1);

    expect((await simulate({ action: 'resume' }, admin)).json()).toMatchObject({ paused: false });
    await vi.waitFor(async () => expect(await balls()).toBeGreaterThan(paused + 10), 5000);

    // Reset mid-match: same final again from the first ball, while seq keeps counting.
    const before = await match();
    expect((await simulate({ action: 'reset' }, admin)).json()).toMatchObject({ cycle: before.cycle + 3 });
    await vi.waitFor(async () => {
      const [first] = await sql`SELECT * FROM balls WHERE cycle = ${before.cycle + 3} ORDER BY seq LIMIT 1`;
      expect(first).toMatchObject({ innings: 1, legal_balls: 1 });
    }, 5000);
    expect((await match()).title).toBe(before.title);
    stop.abort();
    await running;
    expect((await sql`SELECT seq FROM balls ORDER BY seq`).map((r) => r.seq)).toEqual(Array.from({ length: await balls() }, (_, i) => i + 1));
  });

  it('ends a forgotten pause by itself', async () => {
    await simulate({ action: 'pause' }, admin);
    await sql`UPDATE matches SET paused_at = now() - interval '6 minutes'`;
    const before = await balls();
    const stop = new AbortController();
    const running = runSimulator(sql, bus, app.log, stop.signal, { isWatching: () => true });
    await vi.waitFor(async () => expect(await balls()).toBeGreaterThan(before), 5000);
    stop.abort();
    await running;
    expect((await match()).paused).toBe(false);
  });

  it('changes the speed', async () => {
    expect((await simulate({ action: 'speed', speed_ms: 1000 }, admin)).json()).toMatchObject({ speed_ms: 1000 });
  });

  it('next on a finished match starts the following one', async () => {
    await sql`UPDATE matches SET paused = true`;
    const { cycle } = await match();
    const length = replayFor(cycle).balls.length;
    while ((await sql`SELECT 1 FROM balls WHERE cycle = ${cycle}`).length < length) {
      expect((await simulate({ action: 'next' }, admin)).statusCode).toBe(200);
    }
    expect((await simulate({ action: 'next' }, admin)).json()).toMatchObject({ cycle: cycle + 1 });
    expect(await sql`SELECT 1 FROM balls WHERE cycle = ${cycle + 1}`).toHaveLength(1);
  }, 20_000);
});
