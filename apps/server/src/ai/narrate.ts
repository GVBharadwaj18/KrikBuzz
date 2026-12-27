import type { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEMO_MATCH_ID, type MatchState } from '@krikbuzz/shared';
import type { Sql } from 'postgres';
import type { BallRow } from '../balls.js';
import { replayFor } from '../sim/replays.js';
import { PREPARED } from './prepared.js';
import { plainCommentary, plainSummary, writeCommentary, writeSummary } from './writer.js';

// Both run after the ball has gone out, so slow or missing AI can never delay the feed.

/** Nothing else saves these later, so a lost connection gets more tries, over about 15 seconds. */
async function save(write: () => Promise<unknown>) {
  for (let wait = 500; ; wait *= 2) {
    try {
      return await write();
    } catch (err) {
      if (wait > 8000) throw err;
      await sleep(wait);
    }
  }
}

/** `index` is the ball's place in the replay. */
export async function addCommentary(sql: Sql, bus: EventEmitter, ball: BallRow, index: number) {
  const text =
    PREPARED[replayFor(ball.cycle).title]?.commentary[index] ?? (await writeCommentary([ball], 1500))[0] ?? plainCommentary(ball);
  await save(() => sql`UPDATE balls SET commentary = ${text} WHERE match_id = ${ball.match_id} AND seq = ${ball.seq}`);
  bus.emit(DEMO_MATCH_ID, { type: 'commentary', seq: ball.seq, text });
}

export async function addSummary(sql: Sql, bus: EventEmitter, state: MatchState, cycle: number, innings: number) {
  const { title } = replayFor(cycle);
  const { summary, highlights } =
    PREPARED[title]?.summaries[innings - 1] ?? (await writeSummary(title, state, innings, 10_000)) ?? plainSummary(state, innings);
  await save(() => sql`
    INSERT INTO innings_summaries (match_id, cycle, innings, summary, highlights)
    VALUES (${DEMO_MATCH_ID}, ${cycle}, ${innings}, ${summary}, ${sql.json(highlights)})
    ON CONFLICT DO NOTHING`);
  bus.emit(DEMO_MATCH_ID, { type: 'summary', cycle, innings, summary, highlights });
}
