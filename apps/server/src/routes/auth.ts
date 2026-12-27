import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Sql } from 'postgres';
import { clientIp } from '../auth.js';
import { isClean } from '../moderation.js';
import { limited, SlidingWindow } from '../rateLimit.js';

type User = { id: string; email: string; name: string; role: 'fan' | 'admin' };
type Credentials = { email: string; password: string };

// bcrypt ignores everything past 72 bytes.
const email = { type: 'string', format: 'email', maxLength: 254 };
const password = { type: 'string', minLength: 6, maxLength: 72 };

// Compared against when the email is unknown, so the response time does not reveal who has an account.
const NO_USER_HASH = bcrypt.hashSync('no such user', 10);

export function authRoutes(app: FastifyInstance, sql: Sql, redis?: Redis) {
  const session = (user: User) => ({ token: app.jwt.sign({ sub: user.id, role: user.role }), user });

  app.post<{ Body: Credentials & { name: string } }>(
    '/api/auth/signup',
    {
      schema: {
        body: {
          type: 'object',
          required: ['email', 'password', 'name'],
          // Anything else in the body, such as `role`, is dropped.
          additionalProperties: false,
          properties: { email, password, name: { type: 'string', maxLength: 50, pattern: '\\S' } },
        },
      },
      preHandler: limited(new SlidingWindow('signup', 60, 60_000, redis), clientIp),
    },
    async (req, reply) => {
      const { email, password, name } = req.body;
      // It shows in chat and on the leaderboard.
      if (!isClean(name)) return reply.code(422).send({ error: 'Please choose another name' });
      const [user] = await sql<User[]>`
        INSERT INTO users (email, password_hash, name)
        VALUES (${email}, ${await bcrypt.hash(password, 10)}, ${name.trim()})
        ON CONFLICT (email) DO NOTHING
        RETURNING id, email, name, role`;
      if (!user) return reply.code(409).send({ error: 'That email already has an account' });
      return reply.code(201).send(session(user));
    },
  );

  app.post<{ Body: Credentials }>(
    '/api/auth/login',
    {
      schema: { body: { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string' } } } },
      // After the body is read, so the limit can be per account.
      preHandler: limited(new SlidingWindow('login', 10, 60_000, redis), (req) => `${clientIp(req)} ${(req.body as Credentials).email.toLowerCase()}`),
    },
    async (req, reply) => {
      const [row] = await sql<(User & { password_hash: string })[]>`
        SELECT id, email, name, role, password_hash FROM users WHERE email = ${req.body.email}`;
      const matches = await bcrypt.compare(req.body.password, row?.password_hash ?? NO_USER_HASH);
      if (!row || !matches) return reply.code(401).send({ error: 'Wrong email or password' });
      const { password_hash, ...user } = row;
      return session(user);
    },
  );
}
