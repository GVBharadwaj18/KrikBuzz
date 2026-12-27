import { BUCKETS, type Bucket } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { authenticate } from '../auth.js';
import type { BallRow } from '../balls.js';
import { leaderboard } from '../predictions.js';

type Body = { innings: number; over: number; bucket: Bucket };

/** Whether the over has begun, or can no longer be bowled. `last` is the newest ball of this cycle. */
const isLocked = (last: BallRow | undefined, { innings, over }: Body) =>
  last !== undefined &&
  (innings < last.innings || (innings === last.innings && (over <= last.over || last.score_wkts === 10)));

export function predictionRoutes(app: FastifyInstance, sql: Sql) {
  app.post<{ Params: { id: string }; Body: Body }>(
    '/api/matches/:id/predictions',
    {
      onRequest: authenticate,
      schema: {
        body: {
          type: 'object',
          required: ['innings', 'over', 'bucket'],
          properties: { innings: { enum: [1, 2] }, over: { type: 'integer', minimum: 1, maximum: 20 }, bucket: { enum: BUCKETS } },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params;
      const { innings, over, bucket } = req.body;
      const { code, ...body } = await sql.begin(async (tx) => {
        // Saving a ball locks this row too, so the over cannot start between the check and the insert.
        const [match] = await tx`SELECT cycle, status FROM matches WHERE id = ${id} FOR SHARE`;
        if (!match) return { code: 404, error: 'Match not found' };
        // A separate query on purpose: it must see a ball saved while we waited for the lock.
        const [last] = await tx<BallRow[]>`SELECT * FROM balls WHERE match_id = ${id} ORDER BY seq DESC LIMIT 1`;
        if (match.status === 'completed' || isLocked(last?.cycle === match.cycle ? last : undefined, req.body)) {
          return { code: 409, error: 'That over is locked' };
        }
        const [prediction] = await tx`
          INSERT INTO predictions (match_id, cycle, innings, over, user_id, bucket)
          VALUES (${id}, ${match.cycle}, ${innings}, ${over}, ${req.user.sub}, ${bucket})
          ON CONFLICT DO NOTHING
          RETURNING id, cycle, innings, over, bucket, points`;
        return prediction ? { code: 201, prediction } : { code: 409, error: 'You already predicted that over' };
      });
      return reply.code(code).send(body);
    },
  );

  /** The fan's own predictions for the match being played. */
  app.get<{ Params: { id: string } }>('/api/matches/:id/predictions', { onRequest: authenticate }, async (req) => ({
    predictions: await sql`
      SELECT p.id, p.cycle, p.innings, p.over, p.bucket, p.points
      FROM predictions p JOIN matches m ON m.id = p.match_id AND m.cycle = p.cycle
      WHERE p.match_id = ${req.params.id} AND p.user_id = ${req.user.sub} ORDER BY p.innings, p.over`,
  }));

  app.get<{ Params: { id: string } }>('/api/matches/:id/leaderboard', async (req, reply) => {
    const rows = await leaderboard(sql, req.params.id);
    if (!rows.length && !(await sql`SELECT 1 FROM matches WHERE id = ${req.params.id}`).length) {
      return reply.code(404).send({ error: 'Match not found' });
    }
    return { leaderboard: rows };
  });
}
