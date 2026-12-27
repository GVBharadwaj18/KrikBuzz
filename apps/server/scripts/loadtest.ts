// Opens many viewers, then checks that each one gets every ball, in order and on time, and that a
// viewer who drops out gets exactly what they missed.
// Usage: npm run loadtest -- --url wss://host/ws --clients 50 --seconds 30
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { WebSocket } from 'ws';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'ws://localhost:3000/ws' },
    clients: { type: 'string', default: '50' },
    seconds: { type: 'string', default: '30' },
  },
});
const clients = Number(values.clients);
const OFFLINE_MS = 10_000;

/** How far this computer's clock is behind the server's. The Date header has whole seconds only, so this waits for one to begin. */
async function clockOffset() {
  const health = new URL('/api/health', values.url.replace(/^ws/, 'http'));
  let previous = '';
  for (;;) {
    const asked = Date.now();
    const date = (await fetch(health, { cache: 'no-store' })).headers.get('date')!;
    if (previous && date !== previous) return Date.parse(date) - (asked + Date.now()) / 2;
    previous = date;
    await sleep(20);
  }
}
const offset = await clockOffset();

function watch(since?: number) {
  const balls: { seq: number; latency: number }[] = [];
  const viewer = { balls, joinedAt: 0 };
  const ws = new WebSocket(`${values.url}?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  ws.on('message', (data) => {
    const message = JSON.parse(String(data));
    if (message.type === 'hello') viewer.joinedAt = message.latest_seq;
    if (message.type === 'ball') balls.push({ seq: message.seq, latency: Math.round(Date.now() + offset - Date.parse(message.ts)) });
  });
  const ready = new Promise<void>((resolve, reject) => ws.once('message', () => resolve()).once('error', reject));
  return Object.assign(viewer, { ws, ready });
}

const problems: string[] = [];
const seqs = (balls: { seq: number }[]) => balls.map((b) => b.seq);
const inOrder = (list: number[]) => list.every((seq, i) => i === 0 || seq === list[i - 1] + 1);

const dropout = watch();
const viewers = Array.from({ length: clients }, () => watch());
await Promise.all([dropout, ...viewers].map((v) => v.ready));
const steady = Date.now();
console.log(`${clients} viewers connected to ${values.url}. Clock difference corrected: ${Math.round(offset)} ms`);

await sleep(6000);
dropout.ws.close();
await sleep(OFFLINE_MS);
const last = dropout.balls.at(-1)?.seq ?? 0;
const back = watch(last);
await back.ready;
await sleep(Math.max(6000, Number(values.seconds) * 1000 - (Date.now() - steady)));

const all = viewers.map((v) => v.balls);
const newest = Math.max(...all.flat().map((b) => b.seq));
if (!all.flat().length) problems.push('no balls arrived');
viewers.forEach(({ balls, joinedAt }, i) => {
  // The very last ball may still be on its way to some viewers when the test stops.
  if (!inOrder([joinedAt, ...seqs(balls)]) || (seqs(balls).at(-1) ?? 0) < newest - 1) {
    problems.push(`viewer ${i}: joined at ${joinedAt}, got ${seqs(balls)}, newest was ${newest}`);
  }
});
const resumed = seqs(back.balls);
if (!inOrder([last, ...resumed]) || resumed.length < 3) problems.push(`reconnect after ${last}: got ${resumed}`);

const latencies = all.flat().map((b) => b.latency).sort((a, b) => a - b);
const percentile = (p: number) => latencies[Math.min(latencies.length - 1, Math.floor((latencies.length * p) / 100))];
console.log(`${Math.max(...all.map((balls) => balls.length))} balls x ${clients} viewers. Latency ms: p50 ${percentile(50)}, p95 ${percentile(95)}, p99 ${percentile(99)}, max ${latencies.at(-1)}`);
console.log(`Reconnected after ${OFFLINE_MS / 1000} s with since=${last}: got ${resumed.join(', ')}`);
if (percentile(99) >= 1000) problems.push('p99 latency is 1 s or more');

console.log(problems.length ? `FAILED\n${problems.slice(0, 5).join('\n')}` : 'PASSED');
process.exit(problems.length ? 1 : 0);
