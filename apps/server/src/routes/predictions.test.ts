import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { bucketOf, scorePrediction, type Bucket } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import type { BallRow } from '../balls.js';
import { migrate, seed, startCycle } from '../db/index.js';
import { createTestDb } from '../db/testDb.js';
import { bowlNow } from '../sim/simulator.js';

let sql: Sql;
let drop: () => Promise<void>;
let app: FastifyInstance;
const bus = new EventEmitter();
const messages: any[] = [];
bus.on('demo', (message) => messages.push(message));

const tokens: string[] = [];
const predict = (body: object, token = tokens[0], id = 'demo') =>
  app.inject({ method: 'POST', url: `/api/matches/${id}/predictions`, payload: body, headers: token ? { authorization: `Bearer ${token}` } : {} });
const bowl = () => bowlNow(sql, bus, app.log);
const last = async () => (await sql<BallRow[]>`SELECT * FROM balls ORDER BY seq DESC LIMIT 1`)[0];
const overEnded = (ball: BallRow) => ball.legal && ball.legal_balls % 6 === 0;
const bowlOver = async () => {
  do await bowl();
  while (!overEnded(await last()));
};
const actual = async (over: number): Promise<Bucket> =>
  bucketOf((await sql`SELECT sum(runs_bat + extras)::int AS runs FROM balls JOIN matches m ON m.id = match_id AND m.cycle = balls.cycle WHERE innings = 1 AND over = ${over}`)[0].runs);
const pointsFor = async (over: number) =>
  (await sql`SELECT p.bucket, p.points FROM predictions p JOIN matches m ON m.id = p.match_id AND m.cycle = p.cycle WHERE p.over = ${over} ORDER BY p.id`);

beforeAll(async () => {
  ({ sql, drop } = await createTestDb());
  await migrate(sql);
  await seed(sql);
  app = buildApp(sql, { jwtSecret: 'test', bus });
  for (const name of ['Asha', 'Ben', 'Chitra']) {
    const res = await app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email: `${name}@example.com`, password: 'secret1', name } });
    tokens.push(res.json().token);
  }
});
// A fresh match for each test.
beforeEach(async () => {
  await startCycle(sql, (await sql`SELECT cycle FROM matches`)[0].cycle);
  messages.length = 0;
});
afterAll(async () => {
  await app.close();
  await drop();
});

it('accepts one prediction per fan per over', async () => {
  const res = await predict({ innings: 1, over: 1, bucket: '6-10' });
  expect(res.statusCode).toBe(201);
  expect(res.json().prediction).toMatchObject({ innings: 1, over: 1, bucket: '6-10', points: null });
  expect((await predict({ innings: 1, over: 1, bucket: '11+' })).statusCode).toBe(409);
  expect((await predict({ innings: 1, over: 1, bucket: '11+' }, tokens[1])).statusCode).toBe(201);
  expect((await predict({ innings: 1, over: 2, bucket: '11+' })).statusCode).toBe(201);
});

it('needs a login, a real match and a valid body', async () => {
  const good = { innings: 1, over: 1, bucket: '0-5' };
  expect((await predict(good, '')).statusCode).toBe(401);
  expect((await predict(good, tokens[0], 'nope')).statusCode).toBe(404);
  for (const bad of [{ innings: 3 }, { over: 0 }, { over: 21 }, { over: 1.5 }, { bucket: '5-10' }, { bucket: undefined }]) {
    expect((await predict({ ...good, ...bad })).statusCode).toBe(400);
  }
});

it('locks an over at its first ball, and says so live', async () => {
  await bowl();
  expect((await predict({ innings: 1, over: 1, bucket: '0-5' })).json()).toEqual({ error: 'That over is locked' });
  expect((await predict({ innings: 1, over: 2, bucket: '0-5' })).statusCode).toBe(201);
  expect(messages.filter((m) => m.type === 'prediction_window')).toMatchObject([
    { innings: 1, over: 1, status: 'locked' },
    { innings: 1, over: 2, status: 'open' },
  ]);
});

it('a prediction that arrives while the first ball is being saved waits, then is refused', async () => {
  let answered = false;
  let racing!: ReturnType<typeof predict>;
  await sql.begin(async (tx) => {
    const [{ cycle }] = await tx`SELECT cycle FROM matches FOR NO KEY UPDATE`;
    await tx`
      INSERT INTO balls (match_id, seq, cycle, innings, over, ball_in_over, legal, batter, non_striker, bowler, score_runs, score_wkts, legal_balls)
      SELECT 'demo', coalesce(max(seq), 0) + 1, ${cycle}, 1, 1, 1, true, 'a', 'b', 'c', 0, 0, 1 FROM balls`;
    racing = predict({ innings: 1, over: 1, bucket: '0-5' });
    void racing.then(() => (answered = true));
    await sleep(300);
    expect(answered).toBe(false);
  });
  expect((await racing).json()).toEqual({ error: 'That over is locked' });
});

it('scores 10, 3 or 0 when the over ends, and updates the leaderboard live', async () => {
  const buckets: Bucket[] = ['0-5', '6-10', '11+'];
  for (const [i, bucket] of buckets.entries()) await predict({ innings: 1, over: 1, bucket }, tokens[i]);
  await sql`UPDATE predictions SET points = 0 WHERE cycle < (SELECT cycle FROM matches)`; // Forget the other tests.
  await bowlOver();
  const result = await actual(1);
  await vi.waitFor(async () =>
    expect((await pointsFor(1)).map((p) => p.points)).toEqual(buckets.map((bucket) => scorePrediction(bucket, result))),
  );

  const boards = () => messages.filter((m) => m.type === 'leaderboard');
  await vi.waitFor(() => expect(boards()).toHaveLength(1));
  const board = (await app.inject('/api/matches/demo/leaderboard')).json().leaderboard;
  expect(boards()[0].leaderboard).toEqual(board);
  expect(board[0]).toEqual({ userId: expect.any(String), name: ['Asha', 'Ben', 'Chitra'][buckets.indexOf(result)], points: 10, rank: 1 });
  expect(board.map((row: { points: number }) => row.points)).toEqual(buckets.map((b) => scorePrediction(b, result)).sort((a, b) => b - a));
  expect((await app.inject('/api/matches/nope/leaderboard')).statusCode).toBe(404);
});

it('a failed scoring run is made up at the end of the next over', async () => {
  await predict({ innings: 1, over: 1, bucket: '0-5' });
  await predict({ innings: 1, over: 2, bucket: '0-5' });
  await sql.unsafe(`
    CREATE FUNCTION fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'scoring is down'; END $$;
    CREATE TRIGGER fail BEFORE UPDATE ON predictions FOR EACH ROW EXECUTE FUNCTION fail()`);
  const failed = vi.spyOn(app.log, 'error');
  await bowlOver();
  await vi.waitFor(() => expect(failed).toHaveBeenCalled());
  expect((await pointsFor(1))[0].points).toBeNull();

  await sql`DROP TRIGGER fail ON predictions`;
  await bowlOver();
  await vi.waitFor(async () => {
    expect((await pointsFor(1))[0].points).toBe(scorePrediction('0-5', await actual(1)));
    expect((await pointsFor(2))[0].points).toBe(scorePrediction('0-5', await actual(2)));
  });
});

it('scores the last over of a chase that ends early, and locks the finished match', async () => {
  while ((await sql`SELECT 1 FROM matches WHERE cycle % 3 = 1`).length === 0) await startCycle(sql, (await sql`SELECT cycle FROM matches`)[0].cycle);
  // The 2024 final: all out in 18.3 overs, then won in 10.3.
  for (const [innings, over] of [[1, 19], [1, 20], [2, 11], [2, 12]]) {
    expect((await predict({ innings, over, bucket: '0-5' })).statusCode).toBe(201);
  }
  do await bowl();
  while ((await sql`SELECT status FROM matches`)[0].status !== 'completed');
  await vi.waitFor(async () => {
    const rows = await sql`SELECT innings, over, points IS NOT NULL AS scored FROM predictions p JOIN matches m ON m.cycle = p.cycle ORDER BY innings, over`;
    expect(rows.map((r) => [r.innings, r.over, r.scored])).toEqual([[1, 19, true], [1, 20, false], [2, 11, true], [2, 12, false]]);
  });
  expect((await predict({ innings: 2, over: 15, bucket: '0-5' })).statusCode).toBe(409);
});
