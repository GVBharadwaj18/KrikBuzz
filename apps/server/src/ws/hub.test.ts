import { EventEmitter } from 'node:events';
import { connect as openSocket, type AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { buildApp } from '../app.js';
import { Audience } from '../audience.js';
import { ballMessage, type BallRow } from '../balls.js';
import { migrate, seed } from '../db/index.js';
import { createTestDb } from '../db/testDb.js';
import { runSimulator } from '../sim/simulator.js';

let sql: Sql;
let drop: () => Promise<void>;
let app: FastifyInstance;
let running: Promise<void>;
const stop = new AbortController();

const count = async () => (await sql`SELECT count(*)::int AS n FROM balls`)[0].n as number;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const startServer = async (bus: EventEmitter, audience: Audience) => {
  const server = buildApp(sql, { jwtSecret: 'test', bus, audience });
  await server.listen({ port: 0 });
  return server;
};

function connect(query: string, server = app) {
  const ws = new WebSocket(`ws://localhost:${(server.server.address() as AddressInfo).port}/ws?${query}`);
  const messages: { type: string; seq?: number; latest_seq?: number }[] = [];
  ws.on('message', (data) => messages.push(JSON.parse(String(data))));
  return { ws, messages, seqs: () => messages.filter((m) => m.type === 'ball').map((m) => m.seq!) };
}

beforeAll(async () => {
  ({ sql, drop } = await createTestDb());
  await migrate(sql);
  await seed(sql, 'admin@example.com', 'password');
  await sql`UPDATE matches SET sim_speed_ms = 5`;
  const bus = new EventEmitter();
  const audience = new Audience(50);
  app = await startServer(bus, audience);
  running = runSimulator(sql, bus, app.log, stop.signal, { isWatching: audience.isWatching });
});
afterAll(async () => {
  stop.abort();
  await running;
  await app.close();
  await drop();
});

it('plays only while someone is watching', async () => {
  await sleep(400);
  expect(await count()).toBe(0);

  const viewer = connect('matchId=demo');
  await vi.waitFor(() => expect(viewer.seqs().length).toBeGreaterThan(5), 5000);
  viewer.ws.close();
  await sleep(400);
  const paused = await count();
  await sleep(400);
  expect(await count()).toBe(paused);
});

it('gives every viewer every ball after `since`, in order, wherever they join', async () => {
  const viewers: { since: number; viewer: ReturnType<typeof connect> }[] = [];
  // Past 500 balls the oldest leave the ring buffer, so this covers replay from memory and from the database.
  const keepPlaying = connect('matchId=demo');
  while ((await count()) < 650) {
    const since = Math.floor(Math.random() * (await count()));
    viewers.push({ since, viewer: connect(`matchId=demo&since=${since}`) });
    await sleep(100);
  }
  const fromStart = connect('matchId=demo&since=0');
  viewers.push({ since: 0, viewer: fromStart });
  const target = (await count()) + 20;
  await vi.waitFor(() => {
    for (const { viewer } of viewers) expect(viewer.seqs().at(-1)).toBeGreaterThanOrEqual(target);
  }, 10_000);

  for (const { since, viewer } of viewers) {
    const seqs = viewer.seqs();
    expect(seqs).toEqual(range(since + 1, seqs.at(-1)!));
    expect(viewer.messages[0].type).toBe('hello');
    viewer.ws.close();
  }
  keepPlaying.ws.close();
}, 40_000);

it('starts live when `since` is missing or from the future', async () => {
  for (const query of ['matchId=demo', 'matchId=demo&since=999999']) {
    const viewer = connect(query);
    await vi.waitFor(() => expect(viewer.seqs().length).toBeGreaterThan(3), 5000);
    const first = viewer.messages[0].latest_seq! + 1;
    expect(viewer.seqs()).toEqual(range(first, viewer.seqs().at(-1)!));
    viewer.ws.close();
  }
});

it('has no gap when another server is bowling the same match', async () => {
  const bus = new EventEmitter();
  const audience = new Audience(50);
  const other = await startServer(bus, audience);
  const stopOther = new AbortController();
  const otherRunning = runSimulator(sql, bus, other.log, stopOther.signal, { isWatching: audience.isWatching });

  const here = connect('matchId=demo&since=0');
  const there = connect('matchId=demo&since=0', other);
  const target = (await count()) + 40;
  await vi.waitFor(() => {
    for (const viewer of [here, there]) expect(viewer.seqs().at(-1)).toBeGreaterThanOrEqual(target);
  }, 20_000);
  for (const viewer of [here, there]) expect(viewer.seqs()).toEqual(range(1, viewer.seqs().at(-1)!));

  here.ws.close();
  there.ws.close();
  stopOther.abort();
  await otherRunning;
  await other.close();
}, 30_000);

it('sends a returning viewer recent balls with their commentary', async () => {
  const bus = new EventEmitter();
  const server = await startServer(bus, new Audience(50));
  const [row] = await sql`SELECT * FROM balls ORDER BY seq DESC LIMIT 1`;
  bus.emit('demo', ballMessage({ ...(row as BallRow), commentary: null }));
  bus.emit('demo', { type: 'commentary', seq: row.seq, text: 'What a shot' });
  const viewer = connect(`matchId=demo&since=${row.seq - 1}`, server);
  await vi.waitFor(() => expect(viewer.messages.at(-1)).toMatchObject({ type: 'ball', seq: row.seq, commentary: 'What a shot' }));
  viewer.ws.close();
  await server.close();
});

it('ends a connection after two hours, so a forgotten one cannot keep the match playing', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const viewer = connect('matchId=demo');
    const closed = new Promise((resolve) => viewer.ws.once('close', resolve));
    await new Promise((resolve) => viewer.ws.once('message', resolve));
    vi.advanceTimersByTime(2 * 60 * 60_000 - 1000);
    expect(viewer.ws.readyState).toBe(WebSocket.OPEN);
    vi.advanceTimersByTime(1000);
    expect(await closed).toBe(1001);
  } finally {
    vi.useRealTimers();
  }
});

it('refuses an unknown match, a bad `since` and other paths', async () => {
  const status = (query: string) =>
    new Promise((resolve) => connect(query).ws.on('unexpected-response', (_req, res) => resolve(res.statusCode)).on('error', () => {}));
  expect(await status('matchId=nope')).toBe(404);
  for (const since of ['-1', 'abc', '99999999999']) expect(await status(`matchId=demo&since=${since}`)).toBe(400);
});

it('survives an upgrade request whose address is not a valid one', async () => {
  const { port } = app.server.address() as AddressInfo;
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = openSocket(port, 'localhost', () => socket.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'));
    socket.once('data', (data) => resolve(String(data))).on('error', reject);
    socket.setTimeout(3000, () => socket.destroy(new Error('no answer')));
  });
  expect(reply).toContain('404');
});

it('tells a viewer about a pause or summary sent while their page was still loading', async () => {
  const bus = new EventEmitter();
  const server = await startServer(bus, new Audience(50));
  bus.emit('demo', { type: 'match_status', paused: true, cycle: 1 });
  bus.emit('demo', { type: 'summary', cycle: 1, innings: 1, summary: 'A fine start', highlights: [] });
  const viewer = connect('matchId=demo', server);
  await vi.waitFor(() => expect(viewer.messages.map((m) => m.type)).toEqual(['hello', 'match_status', 'summary']));
  viewer.ws.close();
  await server.close();
});

it('speaks to the page often, so a dead connection is noticed soon', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const server = await startServer(new EventEmitter(), new Audience(50));
    const viewer = connect('matchId=demo', server);
    await new Promise((resolve) => viewer.ws.once('message', resolve));
    vi.advanceTimersByTime(8000);
    const next = await new Promise((resolve) => viewer.ws.once('message', (data) => resolve(String(data))));
    expect(next).toBe('{"type":"heartbeat"}');
    viewer.ws.close();
    await server.close();
  } finally {
    vi.useRealTimers();
  }
}, 5000);
