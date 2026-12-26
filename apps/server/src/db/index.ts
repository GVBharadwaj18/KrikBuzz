import { readdir, readFile } from 'node:fs/promises';
import { DEMO_MATCH_ID, TEAM_A, TEAM_B } from '@krikbuzz/shared';
import bcrypt from 'bcryptjs';
import postgres, { type Sql } from 'postgres';

const MIGRATIONS = new URL('./migrations/', import.meta.url);

export function connect(databaseUrl: string) {
  const url = new URL(databaseUrl);
  // Neon adds this, but the driver would forward it as a server setting, which Postgres rejects.
  url.searchParams.delete('channel_binding');
  return postgres(url.href, { connect_timeout: 10, onnotice: () => {} });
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

export async function seed(sql: Sql, adminEmail?: string, adminPassword?: string) {
  await sql`
    INSERT INTO matches (id, title, team_a, team_b)
    VALUES (${DEMO_MATCH_ID}, ${`${TEAM_A.name} vs ${TEAM_B.name}`}, ${sql.json(TEAM_A)}, ${sql.json(TEAM_B)})
    ON CONFLICT (id) DO NOTHING`;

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
