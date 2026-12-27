import { dismissal, oversString, type MatchState } from '@krikbuzz/shared';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Sql } from 'postgres';
import webpush from 'web-push';
import { clientIp } from './auth.js';
import type { BallRow } from './balls.js';
import { limited, SlidingWindow } from './rateLimit.js';

const BATCH = 100;

// The server posts to whatever address it is given, so only the browsers' own push services are taken.
const SERVICES = /^https:\/\/([\w-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)\//;

type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };

function vapid() {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT } = process.env;
  return publicKey && privateKey ? { publicKey, privateKey, subject: VAPID_SUBJECT || 'https://krikbuzz-7vyq.onrender.com' } : null;
}

export function pushRoutes(app: FastifyInstance, sql: Sql, redis?: Redis) {
  /** null: alerts are not set up here, so the page hides the button. */
  app.get('/api/push/key', async () => ({ key: vapid()?.publicKey ?? null }));

  app.post<{ Body: Subscription }>(
    '/api/push/subscribe',
    {
      schema: {
        body: {
          type: 'object',
          required: ['endpoint', 'keys'],
          properties: {
            endpoint: { type: 'string', maxLength: 1000, pattern: SERVICES.source },
            keys: {
              type: 'object',
              required: ['p256dh', 'auth'],
              additionalProperties: false,
              // Exactly 65 and 16 bytes: anything else cannot be encrypted for.
              properties: { p256dh: { type: 'string', pattern: '^[\\w-]{87}=?$' }, auth: { type: 'string', pattern: '^[\\w-]{22}(==)?$' } },
            },
          },
        },
      },
      preHandler: limited(new SlidingWindow('push', 10, 60_000, redis), clientIp),
    },
    async (req, reply) => {
      const { endpoint, keys } = req.body;
      await sql`
        INSERT INTO push_subscriptions (endpoint, keys) VALUES (${endpoint}, ${sql.json(keys)})
        ON CONFLICT (endpoint) DO UPDATE SET keys = EXCLUDED.keys`;
      return reply.code(201).send({ ok: true });
    },
  );
}

/** Tells every subscribed browser, open or closed. `state` is the match after the ball. */
export async function pushWicket(sql: Sql, ball: BallRow, state: MatchState) {
  const vapidDetails = vapid();
  if (!vapidDetails || !ball.wicket) return;
  const payload = JSON.stringify({
    title: `WICKET! ${ball.wicket.player_out} ${dismissal(ball.wicket.type, ball.bowler, ball.wicket.fielders)}`,
    body: `${state.innings[ball.innings - 1].batting.name} are ${ball.score_runs}/${ball.score_wkts} after ${oversString(ball.legal_balls)} overs`,
    tag: `ball-${ball.seq}`, // Sent twice, it still shows once.
  });

  const all = await sql<Subscription[]>`SELECT endpoint, keys FROM push_subscriptions`;
  const gone: string[] = [];
  for (let i = 0; i < all.length; i += BATCH) {
    await Promise.all(
      all.slice(i, i + BATCH).map(async (to) => {
        try {
          // Old news after a minute, so do not deliver it later than that.
          await webpush.sendNotification(to, payload, { vapidDetails, TTL: 60, urgency: 'high', timeout: 10_000 });
        } catch (err) {
          const { statusCode } = err as { statusCode?: number };
          if (statusCode === 404 || statusCode === 410) gone.push(to.endpoint); // Switched off, or uninstalled.
          else console.warn(`push: failed with ${statusCode ?? (err as Error).message}`);
        }
      }),
    );
  }
  if (gone.length) await sql`DELETE FROM push_subscriptions WHERE endpoint IN ${sql(gone)}`;
}
