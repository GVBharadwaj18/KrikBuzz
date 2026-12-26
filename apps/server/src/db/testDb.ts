import { randomUUID } from 'node:crypto';
import { connect } from './index.js';

// Always the local/CI Postgres, never DATABASE_URL.
const LOCAL = 'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz';

/** An empty throwaway database for one test file. */
export async function createTestDb() {
  const name = `test_${randomUUID()}`;
  const server = connect(LOCAL);
  await server`CREATE DATABASE ${server(name)}`;
  // Neon-style URL: connecting at all proves channel_binding is handled.
  const sql = connect(`${LOCAL.replace(/krikbuzz$/, name)}?channel_binding=require`);
  const drop = async () => {
    await sql.end({ timeout: 1 }); // Without a limit it waits forever on connections a test has cut.
    await server`DROP DATABASE ${server(name)} WITH (FORCE)`;
    await server.end();
  };
  return { sql, drop };
}
