import { setTimeout as sleep } from 'node:timers/promises';
import bcrypt from 'bcryptjs';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { migrate, seed } from './index.js';
import { replayFor } from '../sim/replays.js';
import { createTestDb } from './testDb.js';

let sql: Sql;
let drop: () => Promise<void>;

beforeAll(async () => {
  ({ sql, drop } = await createTestDb());
  await Promise.all([migrate(sql), migrate(sql)]); // two instances booting together
  await seed(sql, 'Admin@Example.com', 'first');
});
afterAll(() => drop());

describe('database', () => {
  it('creates the tables and seeds the demo match', async () => {
    const tables = await sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`;
    expect(tables.map((t) => t.table_name)).toEqual([
      'balls', 'chat_messages', 'innings_summaries', 'matches', 'migrations', 'predictions', 'push_subscriptions', 'users',
    ]);
    const [match] = await sql`SELECT * FROM matches`;
    expect(match.id).toBe('demo');
    expect(match).toMatchObject({ cycle: 1, title: replayFor(1).title, team_a: replayFor(1).teams[0], team_b: replayFor(1).teams[1] });
  });

  it('second boot keeps match state, adds no rows, and applies a new admin password', async () => {
    await sql`UPDATE matches SET cycle = 7`;
    await migrate(sql);
    await seed(sql, 'admin@example.com', 'second');
    expect((await sql`SELECT cycle FROM matches`).map((m) => m.cycle)).toEqual([7]);
    expect(await sql`SELECT * FROM migrations`).toHaveLength(4);
    const users = await sql`SELECT * FROM users ORDER BY role`;
    expect(users.map((u) => u.role)).toEqual(['admin', 'fan']);
    expect(await bcrypt.compare('second', users[0].password_hash)).toBe(true);
  });

  it('a saved match that is not a replay gives way to the next cycle', async () => {
    await sql`UPDATE matches SET cycle = 1, title = 'India XI vs World XI'`;
    await seed(sql, 'admin@example.com', 'second');
    expect((await sql`SELECT cycle, title FROM matches`)[0]).toEqual({ cycle: 2, title: replayFor(2).title });
  });

  it('rejects a duplicate ball seq', async () => {
    const insert = () => sql`
      INSERT INTO balls (match_id, seq, cycle, innings, over, ball_in_over, legal, batter, non_striker, bowler, score_runs, score_wkts, legal_balls)
      VALUES ('demo', 1, 1, 1, 0, 1, true, 'a', 'b', 'c', 0, 0, 1) RETURNING seq`;
    expect((await insert())[0].seq).toBe(1);
    await expect(insert()).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects a second prediction for the same over', async () => {
    const insert = (bucket: string) => sql`
      INSERT INTO predictions (match_id, cycle, innings, over, user_id, bucket)
      SELECT 'demo', 1, 1, 2, id, ${bucket} FROM users`;
    await insert('0-5');
    await expect(insert('11+')).rejects.toMatchObject({ code: '23505' });
  });

  // Neon drops connections. Unpatched, the driver then throws where nothing can catch it (see patches/).
  it('a connection lost mid-transaction fails that transaction only', async () => {
    const lost = () =>
      sql.begin(async (tx) => {
        await tx`SELECT pg_terminate_backend(pg_backend_pid())`.catch(() => {});
        await sleep(100);
        await tx`SELECT 1`;
      });
    const results = await Promise.allSettled(Array.from({ length: 10 }, lost));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill('rejected'));
    await sleep(200); // The late queries above hit closed connections before anything reopens them.
    // Every connection in the pool still works.
    expect(await Promise.all(Array.from({ length: 30 }, () => sql`SELECT pg_sleep(0.01), 1 AS ok`))).toHaveLength(30);
  });

  it('?deep=1 pings the database', async () => {
    const res = await buildApp(sql, { jwtSecret: 'test' }).inject({ method: 'GET', url: '/api/health?deep=1' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });
});
