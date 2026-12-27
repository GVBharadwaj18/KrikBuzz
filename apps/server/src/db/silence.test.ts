import net from 'node:net';
import { expect, it } from 'vitest';
import { connect } from './index.js';

// A dead network closes nothing. Unpatched, the query waits about 15 minutes and the match stops (see patches/).
it('gives up on a connection that goes silent, and works again on a new one', async () => {
  let silent = false;
  const proxy = net.createServer((client) => {
    const frozen = silent;
    const server = net.connect(5433, 'localhost');
    client.on('data', (data) => (!silent || frozen) && server.write(data)).on('error', () => {}).on('close', () => server.destroy());
    server.pipe(client).on('error', () => {});
  });
  await new Promise<void>((resolve) => proxy.listen(0, resolve));
  const sql = connect(`postgres://krikbuzz:krikbuzz@localhost:${(proxy.address() as net.AddressInfo).port}/krikbuzz`);
  await sql.begin(async (tx) => {
    await tx`SELECT 1`;
    silent = true; // Connections opened from now on work.
    await tx`SELECT 2`;
  }).then(() => expect.unreachable(), (err) => expect(err.code).toMatch(/^CONNECTION_/));
  expect(await sql`SELECT 3 AS ok`).toEqual([{ ok: 3 }]);
  await sql.end({ timeout: 1 });
  proxy.close();
}, 30_000);
