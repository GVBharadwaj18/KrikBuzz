import { BUCKETS, bucketOf, DEMO_MATCH_ID, scorePrediction } from '@krikbuzz/shared';
import type { Sql } from 'postgres';

/**
 * Gives points to every unscored prediction whose over has finished. Safe to repeat, and it picks up
 * overs an earlier failed run missed. Returns whether anything was scored.
 */
export async function scoreFinishedOvers(sql: Sql) {
  // An over also finishes early: all out, target reached, or the match was reset.
  const overs = await sql`
    SELECT p.cycle, p.innings, p.over, sum(b.runs_bat + b.extras)::int AS runs
    FROM (SELECT DISTINCT match_id, cycle, innings, over FROM predictions WHERE match_id = ${DEMO_MATCH_ID} AND points IS NULL) p
    JOIN balls b USING (match_id, cycle, innings, over)
    JOIN matches m ON m.id = p.match_id
    GROUP BY p.cycle, p.innings, p.over, m.cycle, m.status
    HAVING count(*) FILTER (WHERE b.legal) = 6 OR max(b.score_wkts) = 10 OR p.cycle < m.cycle OR m.status = 'completed'`;
  for (const { cycle, innings, over, runs } of overs) {
    for (const bucket of BUCKETS) {
      await sql`
        UPDATE predictions SET points = ${scorePrediction(bucket, bucketOf(runs))}
        WHERE match_id = ${DEMO_MATCH_ID} AND cycle = ${cycle} AND innings = ${innings} AND over = ${over}
          AND bucket = ${bucket} AND points IS NULL`;
    }
  }
  return overs.length > 0;
}

/** Top 100 over every cycle. Fans still waiting for their first result are listed with 0. */
export const leaderboard = (sql: Sql, matchId: string) => sql`
  SELECT u.id AS "userId", u.name, coalesce(sum(p.points), 0)::int AS points,
         rank() OVER (ORDER BY coalesce(sum(p.points), 0) DESC)::int AS rank
  FROM predictions p JOIN users u ON u.id = p.user_id
  WHERE p.match_id = ${matchId}
  GROUP BY u.id
  ORDER BY rank, u.name
  LIMIT 100`;
