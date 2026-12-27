import type { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { applyBall, DEMO_MATCH_ID, matchResult, newMatch, nextOver, toBall, type MatchState } from '@krikbuzz/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { ISql, Sql } from 'postgres';
import { addCommentary, addSummary } from '../ai/narrate.js';
import { ballMessage, type BallRow } from '../balls.js';
import { startCycle } from '../db/index.js';
import { leaderboard, scoreFinishedOvers } from '../predictions.js';
import { pushWicket } from '../push.js';
import { replayFor } from './replays.js';

const MAX_BACKOFF_MS = 5000;
const IDLE_CHECK_MS = 250;
const PAUSED_CHECK_MS = 1000;
const MAX_PAUSE = '5 minutes'; // Long enough to show something, too short to leave the match dead.

/** Rebuilds the match from its saved balls, so a restart carries on where it stopped. */
async function load(sql: ISql) {
  const [match] = await sql`SELECT * FROM matches WHERE id = ${DEMO_MATCH_ID}`;
  const balls = await sql<BallRow[]>`SELECT * FROM balls WHERE match_id = ${match.id} AND cycle = ${match.cycle} ORDER BY seq`;
  // seq never resets, so it counts across cycles.
  const [{ seq }] = await sql`SELECT coalesce(max(seq), 0) AS seq FROM balls WHERE match_id = ${match.id}`;
  const state: MatchState = balls.reduce(applyBall, newMatch(match.team_a, match.team_b));
  return { cycle: match.cycle as number, seq: seq as number, played: balls.length, last: balls.at(-1), state };
}

type Game = Awaited<ReturnType<typeof load>>;

/** One snapshot: a ball saved by another server between the reads in `load` would be bowled twice. */
export const loadGame = (sql: Sql): Promise<Game> => sql.begin('isolation level repeatable read read only', load);

/**
 * Locks the match until the transaction ends, so once a pause or reset has been answered no ball from
 * before it can still be saved. Weaker than FOR UPDATE, which would block predictions and chat.
 * The timeout frees the lock if this server vanishes while holding it.
 */
const lockMatch = async (tx: ISql) =>
  (await tx`SELECT paused, cycle, sim_speed_ms, set_config('idle_in_transaction_session_timeout', '10000', true) FROM matches WHERE id = ${DEMO_MATCH_ID} FOR NO KEY UPDATE`)[0];

async function saveNextBall(tx: ISql, game: Game) {
  const ball = toBall(game.state, replayFor(game.cycle).balls[game.played]);
  const state = applyBall(game.state, ball);
  const row = { ...ball, wicket: ball.wicket && tx.json(ball.wicket), match_id: DEMO_MATCH_ID, seq: game.seq + 1, cycle: game.cycle };
  const [last] = await tx<BallRow[]>`INSERT INTO balls ${tx(row)} RETURNING *`;
  if (matchResult(state)) await tx`UPDATE matches SET status = 'completed' WHERE id = ${DEMO_MATCH_ID}`;
  return { ...game, state, seq: last.seq, played: game.played + 1, last };
}

/** Tells everyone about a saved ball. Commentary, scoring and summaries follow on their own, and never hold up the next ball. */
function announce(sql: Sql, bus: EventEmitter, log: FastifyBaseLogger, { state, last, played }: Game & { last: BallRow }) {
  bus.emit(DEMO_MATCH_ID, ballMessage(last));
  addCommentary(sql, bus, last, played - 1).catch((err) => log.error(err, 'commentary failed'));

  if (last.wicket) pushWicket(sql, last, state).catch((err) => log.error(err, 'wicket alert failed'));

  const done = matchResult(state) !== null;
  const next = done ? null : nextOver(last);
  const { cycle, innings, over } = last;
  // Repeated if the over starts with a wide, which does no harm.
  if (last.ball_in_over === 1) bus.emit(DEMO_MATCH_ID, { type: 'prediction_window', cycle, innings, over, status: 'locked' });
  if (next && (last.ball_in_over === 1 || next.innings !== innings)) {
    bus.emit(DEMO_MATCH_ID, { type: 'prediction_window', cycle, ...next, status: 'open' });
  }

  const inningsEnded = done || state.innings.length > innings;
  if (inningsEnded) addSummary(sql, bus, state, cycle, innings).catch((err) => log.error(err, 'summary failed'));

  const overEnded = inningsEnded || (last.legal && last.legal_balls % 6 === 0);
  if (!overEnded) return;
  scoreFinishedOvers(sql)
    .then(async (scored) => {
      if (scored) bus.emit(DEMO_MATCH_ID, { type: 'leaderboard', leaderboard: await leaderboard(sql, DEMO_MATCH_ID) });
    })
    .catch((err) => log.error(err, 'scoring failed: the next over end will retry it'));
}

/** Admin "next": one ball right now, even while paused or unwatched. */
export async function bowlNow(sql: Sql, bus: EventEmitter, log: FastifyBaseLogger) {
  const game = await sql.begin(async (tx) => {
    await lockMatch(tx);
    let game = await load(tx);
    if (matchResult(game.state)) {
      await startCycle(tx, game.cycle);
      game = await load(tx);
    }
    return saveNextBall(tx, game);
  });
  announce(sql, bus, log, game);
}

type Options = { isWatching: () => boolean };

/**
 * Replays the demo matches while someone is watching: save a ball, publish it, wait. One sequential
 * loop, so the next ball is never worked out until this one is saved, and `seq` cannot have a hole.
 */
export async function runSimulator(sql: Sql, bus: EventEmitter, log: FastifyBaseLogger, signal: AbortSignal, { isWatching }: Options) {
  let game: Game | null = null;
  let failures = 0;

  while (!signal.aborted) {
    try {
      if (!isWatching()) {
        game = null; // Another server, or an admin, may bowl meanwhile.
        await sleep(IDLE_CHECK_MS, undefined, { signal });
        continue;
      }
      const started = Date.now();

      if (!game) {
        game = await loadGame(sql);
        // It may never have been announced here. The hub drops repeats and fills any gap before it.
        if (game.last?.commentary) bus.emit(DEMO_MATCH_ID, ballMessage(game.last));
        // No commentary: the server or its connection failed right after the save, so do all that follows a ball.
        else if (game.last) announce(sql, bus, log, { ...game, last: game.last });
      }

      if (matchResult(game.state)) {
        // At once: the pause after the last ball has passed, and there is a ball at least every 3 seconds.
        await startCycle(sql, game.cycle);
        game = null;
        continue;
      }

      const current: Game = game;
      const { match, saved } = await sql.begin(async (tx) => {
        const match = await lockMatch(tx);
        const canBowl = !match.paused && match.cycle === current.cycle;
        return { match, saved: canBowl ? await saveNextBall(tx, current) : null };
      });
      if (!saved) {
        game = null; // Paused or reset: look again from the saved state.
        if (match.paused) {
          const [resumed] = await sql`
            UPDATE matches SET paused = false WHERE id = ${DEMO_MATCH_ID} AND paused AND paused_at < now() - ${MAX_PAUSE}::interval RETURNING cycle`;
          if (resumed) bus.emit(DEMO_MATCH_ID, { type: 'match_status', paused: false, cycle: resumed.cycle });
          else await sleep(PAUSED_CHECK_MS, undefined, { signal });
        }
        continue;
      }
      game = saved;
      failures = 0;
      announce(sql, bus, log, saved);

      await sleep(Math.max(0, match.sim_speed_ms - (Date.now() - started)), undefined, { signal });
    } catch (err) {
      if (signal.aborted) return;
      log.error(err, 'simulator: retrying from the last saved ball');
      game = null; // The save may or may not have gone through: reload instead of guessing.
      await sleep(Math.min(MAX_BACKOFF_MS, 250 * 2 ** failures++), undefined, { signal }).catch(() => {});
    }
  }
}
