// Has the AI write the commentary and summaries for every replay, into src/sim/ai-text.json.
// Only fills in what is missing or no longer passes the checks, so run it again after a rate limit.
// Usage: npm run prepare-ai
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { applyBall, newMatch, toBall, type Ball } from '@krikbuzz/shared';
import { PREPARED, PREPARED_FILE } from '../src/ai/prepared.js';
import { fitsBall, writeCommentary, writeSummary } from '../src/ai/writer.js';
import { REPLAYS } from '../src/sim/replays.js';

const BATCH = 25;
const save = () => writeFileSync(PREPARED_FILE, `${JSON.stringify(PREPARED, null, 1)}\n`);
const deadline = Date.now() + Number(process.argv[2] ?? 600) * 1000;

for (const { title, teams, balls } of REPLAYS) {
  const text = (PREPARED[title] ??= { commentary: balls.map(() => null), summaries: [null, null] });
  let state = newMatch(...teams);
  const bowled: Ball[] = [];
  for (const [i, delivery] of balls.entries()) {
    const ball = toBall(state, delivery);
    state = applyBall(state, ball);
    bowled.push(ball);
    const inningsEnded = i === balls.length - 1 || state.innings.length > ball.innings;
    if (inningsEnded && !text.summaries[ball.innings - 1] && Date.now() < deadline) {
      text.summaries[ball.innings - 1] = await writeSummary(title, state, ball.innings, 30_000);
      save();
    }
  }
  text.commentary = text.commentary.map((line, i) => (line && fitsBall(line, bowled[i]) ? line : null));
  for (;;) {
    const missing = text.commentary.flatMap((line, i) => (line === null ? [i] : [])).slice(0, BATCH);
    if (!missing.length || Date.now() > deadline) break;
    const lines = await writeCommentary(missing.map((i) => bowled[i]), 30_000);
    // Commentators do not repeat themselves.
    missing.forEach((index, i) => {
      if (!text.commentary.includes(lines[i])) text.commentary[index] = lines[i];
    });
    save();
    await sleep(lines.some(Boolean) ? 17_000 : 25_000); // Stay under the tokens-a-minute limit.
  }
  console.log(`${title}: ${text.commentary.filter(Boolean).length}/${balls.length} lines, ${text.summaries.filter(Boolean).length}/2 summaries`);
}
