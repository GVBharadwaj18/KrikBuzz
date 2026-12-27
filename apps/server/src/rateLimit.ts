import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';

const MAX_KEYS = 10_000;

const HIT = `
local now, window = tonumber(ARGV[1]), tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then
  return tonumber(redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2]) + window - now
end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], window)
return 0`;

/** At most `max` hits per key in any `windowMs`, counted in Redis across all servers. Without Redis, each server counts its own. */
export class SlidingWindow {
  private hits = new Map<string, number[]>();

  constructor(private name: string, private max: number, private windowMs: number, private redis?: Redis) {}

  /** Counts a hit and returns 0, or returns how many ms to wait if the key is over its limit. */
  async hit(key: string): Promise<number> {
    const now = Date.now();
    if (this.redis) {
      try {
        return (await this.redis.eval(HIT, 1, `krikbuzz:${this.name}:${key}`, now, this.windowMs, this.max, randomUUID())) as number;
      } catch {
        // Redis is down: count here.
      }
    }
    const recent = (this.hits.get(key) ?? []).filter((time) => time > now - this.windowMs);
    if (recent.length >= this.max) return recent[0] + this.windowMs - now;
    if (this.hits.size >= MAX_KEYS) {
      for (const [old, times] of this.hits) if (times.at(-1)! <= now - this.windowMs) this.hits.delete(old);
    }
    this.hits.set(key, [...recent, now]);
    return 0;
  }
}

/** A route hook that answers 429 while the request's key is over its limit. */
export const limited = (window: SlidingWindow, keyOf: (req: FastifyRequest) => string) => async (req: FastifyRequest, reply: FastifyReply) => {
  const wait = await window.hit(keyOf(req));
  if (!wait) return;
  const seconds = Math.ceil(wait / 1000);
  return reply.code(429).header('retry-after', seconds).send({ error: `Too many tries. Wait ${seconds} seconds and try again.` });
};
