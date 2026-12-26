import bcrypt from 'bcryptjs';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { connect, migrate, seed } from './index.js';

// Always the local/CI Postgres, never DATABASE_URL, and in a throwaway database.
const LOCAL = 'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz';
const name = `test_${process.pid}_${Date.now()}`;
const server = connect(LOCAL);
let sql: Sql;

beforeAll(async () => {
  await server`CREATE DATABASE ${server(name)}`;
  // Neon-style URL: connecting at all proves channel_binding is handled.
  sql = connect(`${LOCAL.replace(/krikbuzz$/, name)}?channel_binding=require`);
  await Promise.all([migrate(sql), migrate(sql)]); // two instances booting together
  await seed(sql, 'Admin@Example.com', 'first');
});

afterAll(async () => {
  await sql?.end();
  await server`DROP DATABASE IF EXISTS ${server(name)}`;
  await server.end();
});

describe('database', () => {
  it('creates the tables and seeds the demo match', async () => {
    const tables = await sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`;
    expect(tables.map((t) => t.table_name)).toEqual([
      'balls', 'chat_messages', 'innings_summaries', 'matches', 'migrations', 'predictions', 'push_subscriptions', 'users',
    ]);
    const [match] = await sql`SELECT * FROM matches`;
    expect(match.id).toBe('demo');
    expect(match.team_a.players).toHaveLength(11);
    expect(match.team_b.players).toHaveLength(11);
  });

  it('second boot keeps match state, adds no rows, and applies a new admin password', async () => {
    await sql`UPDATE matches SET cycle = 7`;
    await migrate(sql);
    await seed(sql, 'admin@example.com', 'second');
    expect((await sql`SELECT cycle FROM matches`).map((m) => m.cycle)).toEqual([7]);
    expect(await sql`SELECT * FROM migrations`).toHaveLength(1);
    const users = await sql`SELECT * FROM users`;
    expect(users).toHaveLength(1);
    expect(users[0].role).toBe('admin');
    expect(await bcrypt.compare('second', users[0].password_hash)).toBe(true);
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

  it('?deep=1 pings the database', async () => {
    const res = await buildApp(sql).inject({ method: 'GET', url: '/api/health?deep=1' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });
});
