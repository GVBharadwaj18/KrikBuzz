import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import type { Audience } from '../audience.js';
import { ballMessage, scoreOf, type BallRow } from '../balls.js';

// Over 3 hours of play. A client further behind calls again with the last seq it got.
const MAX_BALLS = 5000;

export function matchRoutes(app: FastifyInstance, sql: Sql, audience: Audience) {
  app.get('/api/matches', async () => {
    audience.seen();
    const rows = await sql`
      SELECT m.id, m.title, m.status, m.paused, m.cycle, m.team_a ->> 'name' AS team_a, m.team_b ->> 'name' AS team_b,
             b.seq, b.innings, b.score_runs, b.score_wkts, b.legal_balls
      FROM matches m
      LEFT JOIN LATERAL (
        SELECT * FROM balls WHERE match_id = m.id AND cycle = m.cycle ORDER BY seq DESC LIMIT 1
      ) b ON true
      ORDER BY m.id`;
    return {
      matches: rows.map(({ seq, innings, score_runs, score_wkts, legal_balls, ...match }) => ({
        ...match,
        latest_seq: seq,
        innings: innings ?? 1,
        score: scoreOf({ score_runs: score_runs ?? 0, score_wkts: score_wkts ?? 0, legal_balls: legal_balls ?? 0 }),
      })),
    };
  });

  /** What a page needs before it follows the balls: the teams, the summaries so far, and where this match's balls begin. */
  app.get<{ Params: { id: string } }>('/api/matches/:id', async (req, reply) => {
    const [match] = await sql`
      SELECT id, title, status, paused, cycle, team_a, team_b,
             coalesce((SELECT min(seq) - 1 FROM balls WHERE match_id = m.id AND cycle = m.cycle),
                      (SELECT max(seq) FROM balls WHERE match_id = m.id), 0) AS replay_from
      FROM matches m WHERE id = ${req.params.id}`;
    if (!match) return reply.code(404).send({ error: 'Match not found' });
    const summaries = await sql`
      SELECT innings, summary, highlights FROM innings_summaries WHERE match_id = ${match.id} AND cycle = ${match.cycle} ORDER BY innings`;
    return { match, summaries };
  });

  app.get<{ Params: { id: string }; Querystring: { since: number } }>(
    '/api/matches/:id/balls',
    // The maximum is Postgres's integer limit: anything above it would be a 500.
    { schema: { querystring: { type: 'object', properties: { since: { type: 'integer', minimum: 0, maximum: 2147483647, default: 0 } } } } },
    async (req, reply) => {
      const { id } = req.params;
      audience.seen();
      const rows = await sql<BallRow[]>`
        SELECT * FROM balls WHERE match_id = ${id} AND seq > ${req.query.since} ORDER BY seq LIMIT ${MAX_BALLS}`;
      if (!rows.length && !(await sql`SELECT 1 FROM matches WHERE id = ${id}`).length) {
        return reply.code(404).send({ error: 'Match not found' });
      }
      return { balls: rows.map(ballMessage) };
    },
  );
}
