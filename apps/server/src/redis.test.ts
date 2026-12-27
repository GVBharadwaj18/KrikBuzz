import { randomUUID } from 'node:crypto';
import net, { type AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { buildApp } from './app.js';
import { Audience } from './audience.js';
import { migrate, seed } from './db/index.js';
import { createTestDb } from './db/testDb.js';
import { connectRedis, Leader, RedisBus } from './redis.js';
import { runSimulator } from './sim/simulator.js';

// Several whole servers on one database, joined only by Redis. It is reached through a proxy that can cut or freeze it.

let sql: Sql;
let drop: () => Promise<void>;
let mode: 'up' | 'down' | 'frozen' = 'up';
const pairs = new Set<{ client: net.Socket; server: net.Socket; frozen: boolean }>();
const proxy = net.createServer((client) => {
  if (mode === 'down') return client.destroy();
  const server = net.connect(6380, 'localhost');
  const pair = { client, server, frozen: false };
  pairs.add(pair);
  client.on('data', (data) => pair.frozen || server.write(data)).on('error', () => {});
  server.on('data', (data) => pair.frozen || client.write(data)).on('error', () => {});
  client.on('close', () => (pairs.delete(pair), server.destroy()));
});
const setRedis = (next: typeof mode) => {
  mode = next;
  for (const pair of pairs) {
    if (next === 'down') pair.client.destroy();
    if (next === 'frozen') pair.frozen = true; // Connections opened later work.
  }
};

const prefix = `test:${randomUUID()}:`;
type Server = { app: FastifyInstance; leader: Leader; watch(): Viewer; kill(): Promise<void> };
type Viewer = { ws: WebSocket; messages: any[]; seqs(): number[] };
const servers: Server[] = [];

async function startServer() {
  const redis = connectRedis(`redis://localhost:${(proxy.address() as AddressInfo).port}`);
  const audience = new Audience(50);
  const bus = new RedisBus(redis, 'demo', audience.isWatching, prefix);
  const leader = new Leader(redis, audience.isWatching, `${prefix}leader`);
  const app = buildApp(sql, { jwtSecret: 'test', bus, audience, redis });
  await app.listen({ port: 0 });
  await vi.waitFor(() => expect(redis.status).toBe('ready'), 5000);
  const stop = new AbortController();
  const running = runSimulator(sql, bus, app.log, stop.signal, { isWatching: () => audience.isWatching() && leader.isLeader() });
  const server: Server = {
    app,
    leader,
    watch() {
      const ws = new WebSocket(`ws://localhost:${(app.server.address() as AddressInfo).port}/ws?matchId=demo&since=0`);
      const messages: any[] = [];
      ws.on('message', (data) => messages.push(JSON.parse(String(data))));
      return { ws, messages, seqs: () => messages.filter((m) => m.type === 'ball').map((m) => m.seq as number) };
    },
    /** Gone without a word, like a crash: the lock is left behind. */
    async kill() {
      servers.splice(servers.indexOf(server), 1);
      leader.release = async () => {};
      await leader.close();
      redis.disconnect();
      bus.close();
      stop.abort();
      await running;
      await app.close();
    },
  };
  servers.push(server);
  return server;
}

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const reach = (viewers: Viewer[], more: number, timeout: number) => {
  const target = Math.max(0, ...viewers.map((v) => v.seqs().at(-1) ?? 0)) + more;
  return vi.waitFor(() => viewers.forEach((v) => expect(v.seqs().at(-1) ?? 0).toBeGreaterThanOrEqual(target)), { timeout, interval: 50 });
};
const expectComplete = (viewers: Viewer[]) => viewers.forEach((v) => expect(v.seqs()).toEqual(upTo(v.seqs().at(-1)!)));

beforeAll(async () => {
  await new Promise<void>((resolve) => proxy.listen(0, resolve));
  ({ sql, drop } = await createTestDb());
  await migrate(sql);
  await seed(sql);
  await sql`UPDATE matches SET sim_speed_ms = 50`;
  await Promise.all([startServer(), startServer()]);
});
afterAll(async () => {
  await Promise.all([...servers].map((server) => server.kill()));
  proxy.close();
  await drop();
});

it('gives viewers of both servers the same balls, with one server running the match', async () => {
  const [a, b] = servers;
  const viewers = [a.watch(), b.watch()];
  await reach(viewers, 40, 10_000);
  expectComplete(viewers);
  expect([a.leader.isLeader(), b.leader.isLeader()].sort()).toEqual([false, true]);
  viewers.forEach((v) => v.ws.close());
});

it('carries chat to the other server, and counts its limit across both', async () => {
  const [a, b] = servers;
  const email = `${randomUUID()}@example.com`; // Redis remembers earlier runs.
  const viewer = b.watch();
  const signup = await a.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email, password: 'password', name: 'Fan' } });
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) {
    const res = await servers[i % 2].app.inject({
      method: 'POST', url: '/api/matches/demo/chat', payload: { text: `hello ${i}` }, headers: { authorization: `Bearer ${signup.json().token}` },
    });
    codes.push(res.statusCode);
  }
  expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
  await vi.waitFor(() => expect(viewer.messages.filter((m) => m.type === 'chat').map((m) => m.text)).toEqual(['hello 0', 'hello 1', 'hello 2', 'hello 3', 'hello 4']));
  viewer.ws.close();

  const login = (i: number) => servers[i % 2].app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'wrong!' } });
  const tries: number[] = [];
  for (let i = 0; i < 12; i++) tries.push((await login(i)).statusCode);
  expect(tries).toEqual([...Array(10).fill(401), 429, 429]);
});

it('keeps playing, without a gap, while Redis is down, back or frozen', async () => {
  const viewers = servers.map((server) => server.watch());
  await reach(viewers, 10, 10_000);
  setRedis('down');
  await reach(viewers, 60, 15_000);
  // Without Redis a server counts by itself. The limit is never off.
  const payload = { email: `${randomUUID()}@example.com`, password: 'wrong!' };
  const tries: number[] = [];
  for (let i = 0; i < 11; i++) tries.push((await servers[0].app.inject({ method: 'POST', url: '/api/auth/login', payload })).statusCode);
  expect(tries).toEqual([...Array(10).fill(401), 429]);
  setRedis('up');
  await reach(viewers, 60, 15_000);
  await vi.waitFor(() => expect(servers.filter((s) => s.leader.isLeader())).toHaveLength(1), 15_000);
  setRedis('frozen');
  await reach(viewers, 60, 15_000);
  setRedis('up');
  // Both connections of both servers have noticed and been replaced.
  await vi.waitFor(() => expect([...pairs].filter((p) => p.frozen)).toEqual([]), { timeout: 25_000, interval: 200 });
  await vi.waitFor(() => expect(servers.filter((s) => s.leader.isLeader())).toHaveLength(1), 15_000);
  await reach(viewers, 20, 10_000);
  expectComplete(viewers);
  viewers.forEach((v) => v.ws.close());
}, 90_000);

it('another server takes over within about 10 seconds of a crash, with no gap', async () => {
  const viewers = servers.map((server) => server.watch());
  await reach(viewers, 5, 15_000);
  const leading = servers.findIndex((server) => server.leader.isLeader());
  const viewer = viewers[1 - leading];
  await servers[leading].kill();
  const killed = Date.now();
  await reach([viewer], 20, 15_000);
  expect(Date.now() - killed).toBeLessThan(12_000);
  expectComplete([viewer]);
  viewer.ws.close();
}, 40_000);
