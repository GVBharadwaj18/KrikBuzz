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

function watch(since?: number) {
  const balls: { seq: number; latency: number }[] = [];
  const ws = new WebSocket(`${values.url}?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  ws.on('message', (data) => {
    const message = JSON.parse(String(data));
    // shortcut: compares two clocks, so against a remote server any clock difference shows up as latency.
    if (message.type === 'ball') balls.push({ seq: message.seq, latency: Date.now() - Date.parse(message.ts) });
  });
  const ready = new Promise<void>((resolve, reject) => ws.once('message', () => resolve()).once('error', reject));
  return { ws, balls, ready };
}

const problems: string[] = [];
const seqs = (balls: { seq: number }[]) => balls.map((b) => b.seq);
const inOrder = (list: number[]) => list.every((seq, i) => i === 0 || seq === list[i - 1] + 1);

const dropout = watch();
const viewers = Array.from({ length: clients }, () => watch());
await Promise.all([dropout, ...viewers].map((v) => v.ready));
const steady = Date.now();
console.log(`${clients} viewers connected to ${values.url}`);

await sleep(6000);
dropout.ws.close();
await sleep(OFFLINE_MS);
const last = dropout.balls.at(-1)?.seq ?? 0;
const back = watch(last);
await back.ready;
await sleep(Math.max(6000, Number(values.seconds) * 1000 - (Date.now() - steady)));

const all = viewers.map((v) => v.balls);
const expected = seqs(all[0]);
if (!expected.length) problems.push('no balls arrived');
all.forEach((balls, i) => {
  // The very last ball may still be on its way to some viewers when the test stops.
  const got = seqs(balls).filter((seq) => seq < expected[expected.length - 1]);
  if (!inOrder(seqs(balls)) || got.join() !== expected.slice(0, -1).join()) problems.push(`viewer ${i}: got ${seqs(balls)}, expected ${expected}`);
});
const resumed = seqs(back.balls);
if (!inOrder([last, ...resumed]) || resumed.length < 3) problems.push(`reconnect after ${last}: got ${resumed}`);

const latencies = all.flat().map((b) => b.latency).sort((a, b) => a - b);
const percentile = (p: number) => latencies[Math.min(latencies.length - 1, Math.floor((latencies.length * p) / 100))];
console.log(`${expected.length} balls x ${clients} viewers. Latency ms: p50 ${percentile(50)}, p95 ${percentile(95)}, p99 ${percentile(99)}, max ${latencies.at(-1)}`);
console.log(`Reconnected after ${OFFLINE_MS / 1000} s with since=${last}: got ${resumed.join(', ')}`);
if (percentile(99) >= 1000) problems.push('p99 latency is 1 s or more');

console.log(problems.length ? `FAILED\n${problems.slice(0, 5).join('\n')}` : 'PASSED');
process.exit(problems.length ? 1 : 0);
