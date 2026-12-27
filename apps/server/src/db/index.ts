import { readdir, readFile } from 'node:fs/promises';
import { DEMO_MATCH_ID } from '@krikbuzz/shared';
import bcrypt from 'bcryptjs';
import postgres, { type ISql, type Sql } from 'postgres';
import { replayFor } from '../sim/replays.js';

const MIGRATIONS = new URL('./migrations/', import.meta.url);

export function connect(databaseUrl: string) {
  const url = new URL(databaseUrl);
  // Neon adds this, but the driver would forward it as a server setting, which Postgres rejects.
  url.searchParams.delete('channel_binding');
  return postgres(url.href, {
    connect_timeout: 10,
    // Must stay under the 20 s silence limit in patches/, which cuts a connection whose network has died.
    idle_timeout: 15,
    // Only needed to send Postgres arrays, and it crashes the process if the connection drops during it.
    fetch_types: false,
    onnotice: () => {},
  });
}

export async function migrate(sql: Sql) {
  const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort();
  await sql.begin(async (tx) => {
    // Instances booting together take turns; the lock is released on commit.
    await tx`SELECT pg_advisory_xact_lock(727274)`;
    await tx`CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const applied = new Set((await tx`SELECT name FROM migrations`).map((r) => r.name));
    for (const name of files.filter((f) => !applied.has(f))) {
      await tx.unsafe(await readFile(new URL(name, MIGRATIONS), 'utf8'));
      await tx`INSERT INTO migrations (name) VALUES (${name})`;
    }
  });
}

/** Moves on to the next match. The cycle check stops two servers (during a deploy) from skipping one. */
export async function startCycle(sql: ISql, current: number, next = current + 1) {
  const { title, teams } = replayFor(next);
  await sql`
    UPDATE matches
    SET cycle = ${next}, status = 'live', title = ${title}, team_a = ${sql.json(teams[0])}, team_b = ${sql.json(teams[1])}
    WHERE id = ${DEMO_MATCH_ID} AND cycle = ${current}`;
}

export async function seed(sql: Sql, adminEmail?: string, adminPassword?: string) {
  const { title, teams } = replayFor(1);
  await sql`
    INSERT INTO matches (id, title, team_a, team_b)
    VALUES (${DEMO_MATCH_ID}, ${title}, ${sql.json(teams[0])}, ${sql.json(teams[1])})
    ON CONFLICT (id) DO NOTHING`;
  // The saved match is not the one this cycle replays (an older version, or finals.json changed): start a fresh one.
  const [match] = await sql`SELECT cycle, title FROM matches WHERE id = ${DEMO_MATCH_ID}`;
  if (match.title !== replayFor(match.cycle).title) await startCycle(sql, match.cycle);

  // The test login in the README, for anyone trying the app.
  await sql`
    INSERT INTO users (email, password_hash, name) VALUES ('fan@krikbuzz.dev', ${await bcrypt.hash('cricket123', 10)}, 'Demo fan')
    ON CONFLICT (email) DO NOTHING`;

  if (!adminEmail || !adminPassword) {
    console.warn('ADMIN_EMAIL or ADMIN_PASSWORD is not set: no admin user seeded');
    return;
  }
  // Env is the source of truth, so changing ADMIN_PASSWORD and restarting rotates it.
  await sql`
    INSERT INTO users (email, password_hash, name, role)
    VALUES (${adminEmail}, ${await bcrypt.hash(adminPassword, 10)}, 'Admin', 'admin')
    ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin'`;
}
