import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { buildApp } from '../app.js';
import { migrate, seed } from '../db/index.js';
import { createTestDb } from '../db/testDb.js';

let sql: Sql;
let drop: () => Promise<void>;
let app: FastifyInstance;
let viewer: WebSocket;
const live: any[] = [];

const signup = async (name: string) =>
  (await app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email: `${name}@example.com`, password: 'secret1', name } })).json().token as string;
const say = (text: unknown, token: string, id = 'demo') =>
  app.inject({ method: 'POST', url: `/api/matches/${id}/chat`, payload: { text }, headers: token ? { authorization: `Bearer ${token}` } : {} });
const history = async () => (await app.inject('/api/matches/demo/chat')).json().messages;

beforeAll(async () => {
  ({ sql, drop } = await createTestDb());
  await migrate(sql);
  await seed(sql);
  app = buildApp(sql, { jwtSecret: 'test', bus: new EventEmitter() });
  await app.listen({ port: 0 });
  viewer = new WebSocket(`ws://localhost:${(app.server.address() as AddressInfo).port}/ws?matchId=demo`);
  viewer.on('message', (data) => live.push(JSON.parse(String(data))));
  await vi.waitFor(() => expect(live[0]?.type).toBe('hello'), 5000);
});
afterAll(async () => {
  await app.close();
  await drop();
});

it('posts a message, sends it to live viewers and keeps it in the history', async () => {
  const res = await say('  What a shot! 🏏 ', await signup('Asha'));
  expect(res.statusCode).toBe(201);
  const { message } = res.json();
  expect(message).toEqual({ id: expect.any(Number), userId: expect.any(String), name: 'Asha', text: 'What a shot! 🏏', ts: expect.any(String) });
  await vi.waitFor(() => expect(live.at(-1)).toEqual({ type: 'chat', ...message }));
  expect(await history()).toEqual([message]);
});

it('refuses abuse with 422 and shows it to nobody', async () => {
  const token = await signup('Ben');
  const before = await history();
  expect((await say('you are a b1tch', token)).statusCode).toBe(422);
  expect((await say('good ball', token)).statusCode).toBe(201);
  await vi.waitFor(() => expect(live.at(-1).text).toBe('good ball'));
  expect(live.filter((m) => m.type === 'chat' && m.text.includes('b1tch'))).toEqual([]);
  expect(await history()).toHaveLength(before.length + 1);
});

it('allows 5 messages in 10 seconds per fan, then 429 until the window passes', async () => {
  const token = await signup('Chitra');
  const codes = (await Promise.all(Array.from({ length: 6 }, (_, i) => say(`message ${i}`, token)))).map((res) => res.statusCode);
  expect(codes.sort()).toEqual([201, 201, 201, 201, 201, 429]);
  const blocked = await say('again', token);
  expect(blocked.statusCode).toBe(429);
  expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(9);
  expect((await say('not me', await signup('Dev'))).statusCode).toBe(201);

  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_001 });
  try {
    expect((await say('back again', token)).statusCode).toBe(201);
  } finally {
    vi.useRealTimers();
  }
});

it('needs a login, a real match and real text', async () => {
  const token = await signup('Esha');
  expect((await say('hi', '')).statusCode).toBe(401);
  expect((await say('hi', token, 'nope')).statusCode).toBe(404);
  expect((await app.inject('/api/matches/nope/chat')).statusCode).toBe(404);
  for (const bad of ['', '   ', 'x'.repeat(281), undefined, 'a\u0000b']) expect((await say(bad, token)).statusCode).toBe(400);
  expect((await say('x'.repeat(280), token)).statusCode).toBe(201);
});
