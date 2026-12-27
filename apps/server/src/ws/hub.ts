import type { EventEmitter } from 'node:events';
import { DEMO_MATCH_ID } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { WebSocket, WebSocketServer } from 'ws';
import type { Audience } from '../audience.js';
import { ballMessage, type BallRow } from '../balls.js';

const RING_SIZE = 500; // About 20 minutes of balls: reconnects this recent never touch the database.
const PAGE_SIZE = 1000;
const MAX_BUFFERED_BYTES = 1024 * 1024;
const HEARTBEAT_MS = 25_000;
const SPEAK_MS = 8000; // The page takes 20 seconds of silence for a dead connection.
const RECENT_MS = 15_000; // Longer than a page takes to load the match and then connect.
// A connection somebody forgot would keep the match playing for days. A page in use reconnects by itself, missing nothing.
const MAX_CONNECTION_MS = 2 * 60 * 60_000;
const MAX_SEQ = 2147483647; // Postgres integer limit.

/** `seq` is set for balls only. Other messages have no order to keep. */
type Outgoing = { seq?: number; data: string };
/** `queue` holds live messages while missed balls are replayed; null once live. */
type Client = { ws: WebSocket; lastSeq: number; queue: Outgoing[] | null; alive: boolean };

/** Serves /ws?matchId=demo&since=N: every ball after N, in order, no gap and no repeat, then live. */
export function attachHub(app: FastifyInstance, sql: Sql, bus: EventEmitter, audience: Audience) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 }); // Clients only listen.
  const clients = new Set<Client>();
  const ring: { seq: number; data: string }[] = [];
  /** Pauses and summaries have no `seq` to catch up by, so a page that was still loading would miss them. */
  let recent: { at: number; data: string }[] = [];

  function send(client: Client, { seq, data }: Outgoing) {
    if (seq !== undefined) {
      if (seq <= client.lastSeq) return;
      client.lastSeq = seq;
    }
    // Too slow to keep up: drop it, and it catches up by reconnecting with `since`.
    if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) client.ws.terminate();
    else client.ws.send(data);
  }

  const isGap = (client: Client, { seq }: Outgoing) => seq !== undefined && seq > client.lastSeq + 1;

  const onMessage = (message: { type: string; seq?: number; text?: string }) => {
    const out: Outgoing = { data: JSON.stringify(message) }; // Once, not once per client.
    if (message.type === 'ball') {
      out.seq = message.seq!;
      const newest = ring.at(-1)?.seq ?? 0;
      if (out.seq > newest + 1) ring.length = 0; // Keep it free of gaps.
      if (out.seq > newest) ring.push({ seq: out.seq, data: out.data });
      if (ring.length > RING_SIZE) ring.shift();
    }
    if (message.type === 'commentary') {
      // So that a viewer who reconnects gets the ball with its commentary.
      const ball = ring.find(({ seq }) => seq === message.seq);
      if (ball) ball.data = JSON.stringify({ ...JSON.parse(ball.data), commentary: message.text });
    }
    if (message.type === 'match_status' || message.type === 'summary') {
      recent = [...recent.filter(({ at }) => at > Date.now() - RECENT_MS), { at: Date.now(), data: out.data }];
    }
    for (const client of clients) {
      if (client.queue) client.queue.push(out);
      else if (isGap(client, out)) {
        // A ball never reached this server (an unconfirmed save, or another server bowled it).
        client.queue = [out];
        void catchUp(client);
      } else send(client, out);
    }
  };
  bus.on(DEMO_MATCH_ID, onMessage);

  /** Sends every saved ball after the client's last one. */
  async function replay(client: Client) {
    if (ring.length && ring[0].seq <= client.lastSeq + 1) {
      for (const ball of ring) send(client, ball);
      return;
    }
    let rows: BallRow[];
    do {
      rows = await sql<BallRow[]>`
        SELECT * FROM balls WHERE match_id = ${DEMO_MATCH_ID} AND seq > ${client.lastSeq} ORDER BY seq LIMIT ${PAGE_SIZE}`;
      for (const row of rows) send(client, { seq: row.seq, data: JSON.stringify(ballMessage(row)) });
      // Wait for the page to leave, so a long replay cannot fill memory or look like a slow client.
      await new Promise<void>((resolve) => client.ws.ping(undefined, undefined, () => resolve()));
    } while (rows.length === PAGE_SIZE && client.ws.readyState === WebSocket.OPEN);
  }

  /** Live messages wait in `queue` meanwhile, so a ball bowled during the replay is not lost. */
  async function catchUp(client: Client, since?: number | null) {
    try {
      if (since !== undefined) await greet(client, since);
      await replay(client);
      const queue = client.queue!;
      while (queue.length) {
        if (isGap(client, queue[0])) await replay(client);
        send(client, queue.shift()!);
      }
      client.queue = null;
    } catch (err) {
      app.log.error(err, 'websocket replay failed');
      client.ws.close(1011, 'Replay failed, please reconnect');
    }
  }

  async function greet(client: Client, since: number | null) {
    let latest = ring.at(-1)?.seq;
    // The client can be ahead of this server's memory, but not of the database.
    if (latest === undefined || (since ?? 0) > latest) {
      const [row] = await sql`SELECT coalesce(max(seq), 0) AS seq FROM balls WHERE match_id = ${DEMO_MATCH_ID}`;
      latest = row.seq as number;
    }
    client.ws.send(JSON.stringify({ type: 'hello', match_id: DEMO_MATCH_ID, latest_seq: latest }));
    for (const { at, data } of recent) if (at > Date.now() - RECENT_MS) client.ws.send(data);
    client.lastSeq = Math.min(since ?? latest, latest);
  }

  app.server.on('upgrade', (req, socket, head) => {
    const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.on('error', () => socket.destroy());

    // Not `new URL`: it throws on an address like "//", and an error here would stop the server.
    const url = URL.parse(req.url ?? '/', 'http://localhost');
    if (url?.pathname !== '/ws' || url.searchParams.get('matchId') !== DEMO_MATCH_ID) return reject('404 Not Found');
    const since = url.searchParams.get('since') || null;
    if (since !== null && (!/^\d+$/.test(since) || Number(since) > MAX_SEQ)) return reject('400 Bad Request');

    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = { ws, lastSeq: 0, queue: [], alive: true };
      clients.add(client);
      audience.join();
      const expiry = setTimeout(() => ws.close(1001, 'Please reconnect'), MAX_CONNECTION_MS);
      ws.on('error', (err) => app.log.warn(err, 'websocket error'));
      ws.on('pong', () => (client.alive = true));
      ws.on('close', () => {
        clearTimeout(expiry);
        clients.delete(client);
        audience.leave();
      });
      void catchUp(client, since === null ? null : Number(since));
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.ws.terminate();
        continue;
      }
      client.alive = false;
      client.ws.ping();
    }
  }, HEARTBEAT_MS);
  // Browsers hide pings from the page, so it also gets a message: silence means its connection is dead.
  const speak = setInterval(() => {
    for (const { ws } of clients) ws.send('{"type":"heartbeat"}');
  }, SPEAK_MS);

  app.addHook('preClose', async () => {
    clearInterval(heartbeat);
    clearInterval(speak);
    bus.off(DEMO_MATCH_ID, onMessage);
    for (const { ws } of clients) ws.terminate();
  });
}
