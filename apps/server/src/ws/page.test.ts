import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { applyBall, newMatch, type MatchState } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { api } from '../../../web/src/api.js';
import { followMatch } from '../../../web/src/live.js';
import { buildApp } from '../app.js';
import { Audience } from '../audience.js';
import type { BallRow } from '../balls.js';
import { migrate, seed } from '../db/index.js';
import { createTestDb } from '../db/testDb.js';
import { runSimulator } from '../sim/simulator.js';

// The web page's own connection code against a real server.

let sql: Sql;
let drop: () => Promise<void>;
let app: FastifyInstance;
let origin: string;
let running: Promise<void>;
const stop = new AbortController();
const sockets = new Set<{ destroy(): void }>();

beforeAll(async () => {
  ({ sql, drop } = await createTestDb());
  await migrate(sql);
  await seed(sql);
  await sql`UPDATE matches SET sim_speed_ms = 15`;
  const bus = new EventEmitter();
  const audience = new Audience(50);
  app = buildApp(sql, { jwtSecret: 'test', bus, audience });
  app.server.on('upgrade', (_req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await app.listen({ port: 0 });
  origin = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  running = runSimulator(sql, bus, app.log, stop.signal, { isWatching: audience.isWatching });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  stop.abort();
  await running;
  await app.close();
  await drop();
});

it('has every ball, every line of commentary and the right score after any number of drops', async () => {
  const pages = Array.from({ length: 5 }, () => followMatch(origin));
  let lost = 0;
  for (const page of pages) {
    page.connect();
    let before = page.getView().connection;
    page.subscribe(() => {
      const { connection } = page.getView();
      if (connection === 'lost' && before !== 'lost') lost++;
      before = connection;
    });
  }
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    await sleep(100 + Math.random() * 300);
    for (const socket of sockets) if (Math.random() < 0.3) socket.destroy();
    if (Math.random() < 0.3) {
      await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`.catch(() => {});
    }
  }
  expect(lost).toBeGreaterThan(10);

  await vi.waitFor(async () => {
    await sql`UPDATE matches SET paused = true`;
    const [match] = await sql`SELECT * FROM matches`;
    const saved = await sql<BallRow[]>`SELECT * FROM balls WHERE cycle = ${match.cycle} ORDER BY seq`;
    if (!saved.length) await sql`UPDATE matches SET paused = false`; // Between two matches: go on a little.
    expect(saved).not.toEqual([]);
    const state = saved.reduce<MatchState>(applyBall, newMatch(match.team_a, match.team_b));
    for (const page of pages) {
      const view = page.getView();
      expect(view.balls.map((b) => [b.seq, b.commentary])).toEqual(saved.map((b) => [b.seq, b.commentary]));
      expect(view.balls.every((b) => b.commentary)).toBe(true);
      expect(view.state).toEqual(state);
    }
  }, 15_000);
  for (const page of pages) page.stop();
}, 40_000);

it('lets go while nobody is looking, and has every ball after coming back', async () => {
  await sql`UPDATE matches SET paused = false`;
  const page = followMatch(origin);
  page.connect();
  await vi.waitFor(() => expect(page.getView().balls.length).toBeGreaterThan(3), 5000);
  page.leave();
  page.wake(); // The network came back, but the fan did not.
  page.offline();
  await sleep(500);
  expect(page.getView().connection).toBe('away');
  const count = async () => (await sql`SELECT count(*)::int AS n FROM balls`)[0].n;
  const before = await count();
  await sleep(400);
  expect(await count()).toBe(before);

  page.comeBack();
  await vi.waitFor(() => expect(page.getView().connection).toBe('live'), 5000);
  await vi.waitFor(async () => {
    await sql`UPDATE matches SET paused = true`;
    const saved = await sql`SELECT b.seq FROM balls b JOIN matches m ON m.cycle = b.cycle ORDER BY b.seq`;
    expect(page.getView().balls.map((b) => b.seq)).toEqual(saved.map((b) => b.seq));
  }, 5000);
  page.stop();
}, 20_000);

it('repeats a read or a prediction whose answer was lost, and the prediction counts once', async () => {
  const signup = await api<{ token: string }>(`${origin}/api/auth/signup`, { body: { email: 'fan@example.com', password: 'password', name: 'Fan' } });
  const { token } = signup;
  const real = fetch;
  let calls = 0;
  // The server does the work, then the first answer never arrives.
  const loseFirst = (url: string) => {
    calls = 0;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      const res = await real(...args);
      if (args[0] !== url) return res; // A page from the last test may still be loading something.
      if (calls++ === 0) throw new TypeError('connection lost');
      return res;
    });
  };
  loseFirst(`${origin}/api/matches`);
  expect(await api(`${origin}/api/matches`)).toHaveProperty('matches');
  expect(calls).toBe(2);

  await sql`UPDATE matches SET cycle = cycle + 3, status = 'live', paused = true`;
  const url = `${origin}/api/matches/demo/predictions`;
  loseFirst(url);
  await expect(api(url, { token, retry: true, body: { innings: 1, over: 5, bucket: '0-5' } })).rejects.toMatchObject({ status: 409 });
  expect(await api(url, { token })).toMatchObject({ predictions: [{ innings: 1, over: 5, bucket: '0-5', points: null }] });
  expect(await sql`SELECT 1 FROM predictions`).toHaveLength(1);

  // Chat could post twice, and a refusal is an answer: neither is repeated.
  loseFirst(`${origin}/api/matches/demo/chat`);
  await expect(api(`${origin}/api/matches/demo/chat`, { token, body: { text: 'hello' } })).rejects.toMatchObject({ status: 0 });
  expect(calls).toBe(1);
  vi.unstubAllGlobals();
  await expect(api(url)).rejects.toMatchObject({ status: 401, message: 'Please log in' });
  await expect(api(`${origin}/api/matches/nope`)).rejects.toMatchObject({ status: 404 });
});
