import type { EventEmitter } from 'node:events';
import { DEMO_MATCH_ID } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { Sql } from 'postgres';
import { authenticate, requireAdmin } from '../auth.js';
import { startCycle } from '../db/index.js';
import { REPLAYS } from '../sim/replays.js';
import { bowlNow } from '../sim/simulator.js';

type Body = { action: 'pause' | 'resume' | 'next' | 'reset' } | { action: 'speed'; speed_ms: number };

/** Admin controls. They are saved in the database, so they survive a restart and reach every server. */
export function simulateRoutes(app: FastifyInstance, sql: Sql, bus: EventEmitter) {
  app.post<{ Params: { id: string }; Body: Body }>(
    '/api/matches/:id/simulate',
    {
      onRequest: [authenticate, requireAdmin],
      schema: {
        body: {
          type: 'object',
          required: ['action'],
          properties: {
            action: { enum: ['pause', 'resume', 'speed', 'next', 'reset'] },
            speed_ms: { type: 'integer', minimum: 250, maximum: 3000 }, // The demo has a ball at least every 3 seconds.
          },
          if: { properties: { action: { const: 'speed' } } },
          then: { required: ['speed_ms'] },
        },
      },
    },
    async (req, reply) => {
      if (req.params.id !== DEMO_MATCH_ID) return reply.code(404).send({ error: 'Match not found' });
      const { body } = req;

      if (body.action === 'pause' || body.action === 'resume') {
        await sql`UPDATE matches SET paused = ${body.action === 'pause'}, paused_at = now() WHERE id = ${DEMO_MATCH_ID}`;
      } else if (body.action === 'speed') {
        await sql`UPDATE matches SET sim_speed_ms = ${body.speed_ms} WHERE id = ${DEMO_MATCH_ID}`;
      } else if (body.action === 'next') {
        await bowlNow(sql, bus, req.log);
      } else {
        // The cycle picks the match, so going once round the list restarts the same one.
        const [{ cycle }] = await sql`SELECT cycle FROM matches WHERE id = ${DEMO_MATCH_ID}`;
        await startCycle(sql, cycle, cycle + REPLAYS.length);
      }

      const [match] = await sql`SELECT paused, sim_speed_ms AS speed_ms, cycle FROM matches WHERE id = ${DEMO_MATCH_ID}`;
      bus.emit(DEMO_MATCH_ID, { type: 'match_status', paused: match.paused, cycle: match.cycle });
      return match;
    },
  );
}
