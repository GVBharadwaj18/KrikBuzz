import { DEMO_MATCH_ID } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Sql } from 'postgres';
import { answer, UNAVAILABLE } from '../ai/ask.js';
import { matchFacts } from '../ai/facts.js';
import { clientIp } from '../auth.js';
import { limited, SlidingWindow } from '../rateLimit.js';
import { replayFor } from '../sim/replays.js';
import { loadGame } from '../sim/simulator.js';

export function askRoutes(app: FastifyInstance, sql: Sql, redis?: Redis) {
  // Answers hold until the next ball, so a popular question costs one AI call however many fans ask it.
  let cache = { seq: -1, answers: new Map<string, Promise<string>>() };

  app.post<{ Params: { id: string }; Body: { question: string } }>(
    '/api/matches/:id/ask',
    {
      schema: { body: { type: 'object', required: ['question'], properties: { question: { type: 'string', maxLength: 300, pattern: '\\S' } } } },
      preHandler: limited(new SlidingWindow('ask', 20, 60_000, redis), clientIp),
    },
    async (req, reply) => {
      if (req.params.id !== DEMO_MATCH_ID) return reply.code(404).send({ error: 'Match not found' });
      const { seq, cycle, state } = await loadGame(sql);
      if (seq !== cache.seq) cache = { seq, answers: new Map() };

      const { answers } = cache;
      const question = req.body.question.trim();
      const key = question.toLowerCase();
      let found = answers.get(key);
      if (!found) {
        if (answers.size >= 1000) answers.clear(); // The match can sit on one ball for days.
        const work = async () => {
          const overs = await sql<{ innings: number; over: number; runs: number }[]>`
            SELECT innings, over, sum(runs_bat + extras)::int AS runs FROM balls
            WHERE match_id = ${DEMO_MATCH_ID} AND cycle = ${cycle} AND seq <= ${seq} GROUP BY innings, over ORDER BY innings, over`;
          const { title, venue, date, toss } = replayFor(cycle);
          return answer(question, matchFacts(`${title}\nPlayed at ${venue} on ${date}. ${toss}.`, state, overs), state);
        };
        // Stored before it finishes, so the same question asked at the same moment waits for this one.
        found = work();
        answers.set(key, found);
      }
      const text = await found.catch((err) => {
        req.log.error(err, 'ask failed');
        return UNAVAILABLE;
      });
      if (text === UNAVAILABLE) answers.delete(key); // Worth another try.
      return { answer: text };
    },
  );
}
