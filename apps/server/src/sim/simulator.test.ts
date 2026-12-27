import { EventEmitter } from 'node:events';
import { applyBall, matchResult, newMatch, toBall, type MatchState } from '@krikbuzz/shared';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { Audience } from '../audience.js';
import type { BallRow } from '../balls.js';
import { migrate, seed } from '../db/index.js';
import { createTestDb } from '../db/testDb.js';
import { REPLAYS, replayFor } from './replays.js';
import { runSimulator } from './simulator.js';

let sql: Sql;
let drop: () => Promise<void>;
const bus = new EventEmitter();
const published: { seq: number }[] = [];
bus.on('demo', (message) => message.type === 'ball' && published.push(message));

/** Runs the simulator at full speed until `done` returns true. */
async function simulateUntil(done: () => Promise<boolean>) {
  const stop = new AbortController();
  const running = runSimulator(sql, bus, buildApp(sql, { jwtSecret: 'test' }).log, stop.signal, { isWatching: () => true });
  try {
    await vi.waitFor(async () => expect(await done()).toBe(true), { timeout: 20_000, interval: 20 });
  } finally {
    stop.abort();
    await running;
  }
}

const count = async () => (await sql`SELECT count(*)::int AS n FROM balls`)[0].n as number;
const seqs = async () => (await sql`SELECT seq FROM balls ORDER BY seq`).map((r) => r.seq);
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const get = (url: string) => buildApp(sql, { jwtSecret: 'test' }).inject({ method: 'GET', url });

beforeAll(async () => {
  ({ sql, drop } = await createTestDb());
  await migrate(sql);
  await seed(sql, 'admin@example.com', 'password');
  await sql`UPDATE matches SET sim_speed_ms = 1`;
});
afterAll(() => drop());

it('lists the match before a ball is bowled', async () => {
  const { matches } = (await get('/api/matches')).json();
  expect(matches).toMatchObject([{ id: 'demo', latest_seq: null, innings: 1, score: { runs: 0, wkts: 0, overs: '0.0', runRate: 0 } }]);
});

it('saves and publishes consecutive balls, and a restart carries on from the last one', async () => {
  await simulateUntil(async () => (await count()) >= 20);
  const before = await count();
  await simulateUntil(async () => (await count()) >= before + 20);
  expect(await seqs()).toEqual(upTo(await count()));
  // A restart announces the last ball again.
  expect([...new Set(published.map((m) => m.seq))]).toEqual(await seqs());
});

it('finishes the last ball if the server died right after saving it', async () => {
  await sql`UPDATE balls SET commentary = NULL WHERE seq = (SELECT max(seq) FROM balls)`;
  const [{ seq }] = await sql`SELECT max(seq) AS seq FROM balls`;
  await simulateUntil(async () => (await sql`SELECT commentary FROM balls WHERE seq = ${seq}`)[0].commentary !== null);
});

it('survives losing its database connections with no hole in seq', async () => {
  const before = await count();
  let cut = false;
  await simulateUntil(async () => {
    if (!cut && (await count()) >= before + 10) {
      cut = true;
      await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`;
    }
    return cut && (await count()) >= before + 30;
  });
  expect(await seqs()).toEqual(upTo(await count()));
});

it('two simulators at once (a deploy overlap) bowl each delivery once', async () => {
  const target = (await count()) + 100;
  const done = async () => (await count()) >= target;
  await Promise.all([simulateUntil(done), simulateUntil(done), simulateUntil(done)]);
  expect(await seqs()).toEqual(upTo(await count()));

  const balls = await sql<BallRow[]>`SELECT * FROM balls WHERE cycle = 1 ORDER BY seq`;
  expect(balls.map((b) => [b.bowler, b.runs_bat, b.extras])).toEqual(
    replayFor(1).balls.slice(0, balls.length).map((b) => [b.bowler, b.runs_bat ?? 0, b.extras ?? 0]),
  );
});

it('loops into cycle 2, and the saved balls replay to a finished cycle 1', async () => {
  await simulateUntil(async () => (await sql`SELECT 1 FROM balls WHERE cycle = 2`).length >= 3);
  expect(await seqs()).toEqual(upTo(await count()));

  const balls = await sql<BallRow[]>`SELECT * FROM balls WHERE cycle = 1 ORDER BY seq`;
  const state = balls.reduce<MatchState>(applyBall, newMatch(...replayFor(1).teams));
  expect(matchResult(state)).toBe('Kolkata Knight Riders won by 8 wickets');
  const last = balls[balls.length - 1];
  expect(state.innings[1]).toMatchObject({ runs: last.score_runs, wkts: last.score_wkts, legal_balls: last.legal_balls });
});

it('the replays end with the real scores and results', () => {
  const played = REPLAYS.map(({ teams, balls }) => balls.reduce<MatchState>((s, b) => applyBall(s, toBall(s, b)), newMatch(...teams)));
  expect(played.map((s) => [...s.innings.map((i) => `${i.runs}/${i.wkts}`), matchResult(s)])).toEqual([
    ['113/10', '114/2', 'Kolkata Knight Riders won by 8 wickets'],
    ['190/9', '184/7', 'Royal Challengers Bengaluru won by 6 runs'],
    ['155/8', '161/5', 'Royal Challengers Bengaluru won by 5 wickets'],
  ]);
});

it('GET /balls returns only later balls, in order', async () => {
  const latest = await count();
  const all = (await get('/api/matches/demo/balls')).json().balls;
  expect(all.map((b: { seq: number }) => b.seq)).toEqual(upTo(latest));
  expect(all[0]).toMatchObject({ type: 'ball', seq: 1, cycle: 1, innings: 1, over: 1, ball_in_over: 1, score: { runs: expect.any(Number), overs: expect.any(String) } });
  expect((await get('/api/matches/demo/balls?since=5')).json().balls).toEqual(all.slice(5));
  expect((await get(`/api/matches/demo/balls?since=${latest}`)).json()).toEqual({ balls: [] });
  expect((await get('/api/matches')).json().matches[0]).toMatchObject({ title: replayFor(2).title, cycle: 2, latest_seq: latest, score: all[latest - 1].score });
});

it('GET /balls has no limit, and any use of the match keeps it playing', async () => {
  await sql`INSERT INTO balls SELECT match_id, seq + g * 1000000, 1000000, innings, over, ball_in_over, legal, batter, non_striker, bowler, runs_bat, extras, extra_type, wicket, score_runs, score_wkts, legal_balls, commentary, created_at
    FROM balls, generate_series(1, 50) g`;
  const all = await seqs();
  expect(all.length).toBeGreaterThan(5000);
  expect((await get('/api/matches/demo/balls?since=0')).json().balls.map((b: { seq: number }) => b.seq)).toEqual(all);
  await sql`DELETE FROM balls WHERE cycle = 1000000`;

  const audience = new Audience();
  const app = buildApp(sql, { jwtSecret: 'test', audience });
  await app.inject('/api/health');
  expect(audience.isWatching()).toBe(false);
  await app.inject('/api/matches/demo/leaderboard');
  expect(audience.isWatching()).toBe(true);
});

it('GET /balls rejects a bad since and an unknown match', async () => {
  for (const since of ['abc', '-1', '1.5', '99999999999']) {
    expect((await get(`/api/matches/demo/balls?since=${since}`)).statusCode).toBe(400);
  }
  expect((await get('/api/matches/nope/balls')).statusCode).toBe(404);
});
