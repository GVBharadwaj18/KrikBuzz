import { EventEmitter } from 'node:events';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { addCommentary } from '../ai/narrate.js';
import { buildApp } from '../app.js';
import type { BallRow } from '../balls.js';
import { migrate, seed } from '../db/index.js';
import { createTestDb } from '../db/testDb.js';
import { bowlNow } from '../sim/simulator.js';

let sql: Sql;
let drop: () => Promise<void>;
let app: FastifyInstance;
const bus = new EventEmitter();
const live: any[] = [];
bus.on('demo', (message) => live.push(message));
const ask = (question: unknown, id = 'demo') => app.inject({ method: 'POST', url: `/api/matches/${id}/ask`, payload: { question } });

beforeAll(async () => {
  ({ sql, drop } = await createTestDb());
  await migrate(sql);
  await seed(sql);
  app = buildApp(sql, { jwtSecret: 'test', bus });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(async () => {
  await app.close();
  await drop();
});

it('adds commentary to a ball after it is out, and a summary when an innings ends', async () => {
  do await bowlNow(sql, bus, app.log);
  while ((await sql`SELECT max(innings) AS innings FROM balls`)[0].innings === 1);
  await vi.waitFor(async () => expect(await sql`SELECT 1 FROM balls WHERE commentary IS NULL`).toHaveLength(0));

  const first = live.findIndex((m) => m.type === 'commentary' && m.seq === 1);
  expect(live.findIndex((m) => m.type === 'ball' && m.seq === 1)).toBeLessThan(first);
  expect((await app.inject('/api/matches/demo/balls?since=0')).json().balls[0].commentary).toBe(live[first].text);

  await vi.waitFor(() => expect(live.some((m) => m.type === 'summary')).toBe(true));
  const [saved] = await sql`SELECT innings, summary, highlights FROM innings_summaries`;
  expect(saved.highlights).toHaveLength(3);
  expect(live.find((m) => m.type === 'summary')).toMatchObject(saved);
});

it('saves the commentary even if the first try fails', async () => {
  const [ball] = await sql<BallRow[]>`SELECT * FROM balls WHERE seq = 1`;
  await sql`UPDATE balls SET commentary = NULL WHERE seq = 1`;
  let tries = 0;
  const flaky = ((...args: Parameters<Sql>) => (tries++ ? sql(...args) : Promise.reject(new Error('CONNECTION_CLOSED')))) as unknown as Sql;
  await addCommentary(flaky, bus, ball, 0);
  expect((await sql`SELECT commentary FROM balls WHERE seq = 1`)[0].commentary).toBe(ball.commentary);
});

it('answers over HTTP, and checks the top scorer against the database', async () => {
  const [top] = await sql`SELECT batter, sum(runs_bat)::int AS runs FROM balls GROUP BY batter ORDER BY runs DESC LIMIT 1`;
  const res = await ask('Who is the top scorer?');
  expect(res.statusCode).toBe(200);
  expect(res.json().answer).toContain(`${top.batter} is the top scorer with ${top.runs} off`);
});

it('asks the AI once per question until the next ball', async () => {
  const groq = vi.fn(async (_url: unknown, _init: unknown) => Response.json({ choices: [{ message: { content: '{"answer":"Steady."}' } }] }));
  vi.stubEnv('GROQ_API_KEY', 'test');
  vi.stubGlobal('fetch', groq);
  // Commentary may call the AI too.
  const questions = () => groq.mock.calls.map(([, init]) => (init as RequestInit).body as string).filter((body) => body.includes('QUESTION:'));
  const answers = await Promise.all(Array.from({ length: 5 }, () => ask('How is it going?')));
  expect(answers.map((r) => r.json().answer)).toEqual(Array(5).fill('Steady.'));
  await ask('how is it going? ');
  expect(questions()).toHaveLength(1);
  expect(JSON.parse(questions()[0]).messages[1].content).toContain('over 1: ');
  await bowlNow(sql, bus, app.log);
  await ask('How is it going?');
  expect(questions()).toHaveLength(2);
});

it('hides the details of a server error', async () => {
  await sql`ALTER TABLE matches RENAME TO away`;
  const res = await ask('Score?');
  await sql`ALTER TABLE away RENAME TO matches`;
  expect(res.statusCode).toBe(500);
  expect(res.json()).toEqual({ error: 'Something went wrong. Please try again.' });
});

it('refuses an empty or endless question and an unknown match', async () => {
  for (const bad of ['', '  ', 'x'.repeat(301), undefined]) expect((await ask(bad)).statusCode).toBe(400);
  expect((await ask('Score?', 'nope')).statusCode).toBe(404);
});
