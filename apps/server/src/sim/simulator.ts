import type { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { applyBall, DEMO_MATCH_ID, matchResult, newMatch, toBall, type MatchState } from '@krikbuzz/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { Sql } from 'postgres';
import { ballMessage, type BallRow } from '../balls.js';
import { startCycle } from '../db/index.js';
import { replayFor } from './replays.js';

const MAX_BACKOFF_MS = 5000;
const IDLE_CHECK_MS = 250;

/** Rebuilds the match from its saved balls, so a restart carries on where it stopped. */
async function load(sql: Sql) {
  const [match] = await sql`SELECT * FROM matches WHERE id = ${DEMO_MATCH_ID}`;
  const balls = await sql<BallRow[]>`SELECT * FROM balls WHERE match_id = ${match.id} AND cycle = ${match.cycle} ORDER BY seq`;
  // seq never resets, so it counts across cycles.
  const [{ seq }] = await sql`SELECT coalesce(max(seq), 0) AS seq FROM balls WHERE match_id = ${match.id}`;
  const state: MatchState = balls.reduce(applyBall, newMatch(match.team_a, match.team_b));
  return { cycle: match.cycle as number, speedMs: match.sim_speed_ms as number, seq: seq as number, played: balls.length, last: balls.at(-1), state };
}

type Options = { isWatching: () => boolean; breakMs?: number };

/**
 * Replays the demo matches while someone is watching: save a ball, publish it, wait. One sequential
 * loop, so the next ball is never worked out until this one is saved, and `seq` cannot have a hole.
 */
export async function runSimulator(sql: Sql, bus: EventEmitter, log: FastifyBaseLogger, signal: AbortSignal, { isWatching, breakMs = 20_000 }: Options) {
  let game: Awaited<ReturnType<typeof load>> | null = null;
  let failures = 0;

  while (!signal.aborted) {
    try {
      if (!isWatching()) {
        await sleep(IDLE_CHECK_MS, undefined, { signal });
        continue;
      }
      const started = Date.now();

      if (!game) {
        game = await load(sql);
        // It may never have been announced here. The hub drops repeats and fills any gap before it.
        if (game.last) bus.emit(DEMO_MATCH_ID, ballMessage(game.last));
      }

      if (matchResult(game.state)) {
        await sleep(breakMs, undefined, { signal });
        await startCycle(sql, game.cycle);
        game = null;
        continue;
      }

      const ball = toBall(game.state, replayFor(game.cycle).balls[game.played]);
      const state = applyBall(game.state, ball);
      const row = { ...ball, wicket: ball.wicket && sql.json(ball.wicket), match_id: DEMO_MATCH_ID, seq: game.seq + 1, cycle: game.cycle };
      const saved: BallRow = await sql.begin(async (tx) => {
        const [inserted] = await tx<BallRow[]>`INSERT INTO balls ${tx(row)} RETURNING *`;
        if (matchResult(state)) await tx`UPDATE matches SET status = 'completed' WHERE id = ${DEMO_MATCH_ID}`;
        return inserted;
      });
      game = { ...game, state, seq: saved.seq, played: game.played + 1 };
      failures = 0;
      bus.emit(DEMO_MATCH_ID, ballMessage(saved));

      await sleep(Math.max(0, game.speedMs - (Date.now() - started)), undefined, { signal });
    } catch (err) {
      if (signal.aborted) return;
      log.error(err, 'simulator: retrying from the last saved ball');
      game = null; // The save may or may not have gone through: reload instead of guessing.
      await sleep(Math.min(MAX_BACKOFF_MS, 250 * 2 ** failures++), undefined, { signal }).catch(() => {});
    }
  }
}
