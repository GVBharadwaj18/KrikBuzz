import '@fastify/jwt';
import type { FastifyReply, FastifyRequest } from 'fastify';

type Claims = { sub: string; role: 'fan' | 'admin' };

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: Claims;
    user: Claims;
  }
}

// Use both as `onRequest` hooks, so a stranger gets 401 or 403 before the body is even looked at.

export async function authenticate(req: FastifyRequest, reply: FastifyReply) {
  try {
    await req.jwtVerify();
  } catch {
    return reply.code(401).send({ error: 'Please log in' });
  }
}

/** Runs after `authenticate`. */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  if (req.user.role !== 'admin') return reply.code(403).send({ error: 'Admins only' });
}
