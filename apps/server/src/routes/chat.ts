import type { EventEmitter } from 'node:events';
import { DEMO_MATCH_ID } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Sql } from 'postgres';
import { authenticate } from '../auth.js';
import { moderate } from '../moderation.js';
import { SlidingWindow } from '../rateLimit.js';

type MessageRow = { id: number; user_id: string; name: string; text: string; created_at: Date };

const chatMessage = ({ id, user_id, name, text, created_at }: MessageRow) => ({ id, userId: user_id, name, text, ts: created_at.toISOString() });

export function chatRoutes(app: FastifyInstance, sql: Sql, bus: EventEmitter, redis?: Redis) {
  const limit = new SlidingWindow('chat', 5, 10_000, redis);

  // Open to everyone, like the live feed that carries the same messages.
  app.get<{ Params: { id: string } }>('/api/matches/:id/chat', async (req, reply) => {
    if (req.params.id !== DEMO_MATCH_ID) return reply.code(404).send({ error: 'Match not found' });
    const rows = await sql<MessageRow[]>`
      SELECT c.*, u.name FROM chat_messages c JOIN users u ON u.id = c.user_id
      WHERE c.match_id = ${DEMO_MATCH_ID} ORDER BY c.created_at DESC, c.id DESC LIMIT 50`;
    return { messages: rows.reverse().map(chatMessage) };
  });

  app.post<{ Params: { id: string }; Body: { text: string } }>(
    '/api/matches/:id/chat',
    {
      onRequest: authenticate,
      schema: { body: { type: 'object', required: ['text'], properties: { text: { type: 'string', maxLength: 280, pattern: '\\S' } } } },
    },
    async (req, reply) => {
      if (req.params.id !== DEMO_MATCH_ID) return reply.code(404).send({ error: 'Match not found' });

      const wait = await limit.hit(req.user.sub);
      if (wait) {
        return reply.code(429).header('retry-after', Math.ceil(wait / 1000)).send({ error: 'Slow down: 5 messages every 10 seconds' });
      }
      const text = req.body.text.trim();
      if (!(await moderate(text))) return reply.code(422).send({ error: 'That message breaks the chat rules' });

      const [row] = await sql<MessageRow[]>`
        WITH m AS (INSERT INTO chat_messages (match_id, user_id, text) VALUES (${DEMO_MATCH_ID}, ${req.user.sub}, ${text}) RETURNING *)
        SELECT m.*, u.name FROM m JOIN users u ON u.id = m.user_id`;
      const message = chatMessage(row);
      bus.emit(DEMO_MATCH_ID, { type: 'chat', ...message });
      return reply.code(201).send({ message });
    },
  );
}
