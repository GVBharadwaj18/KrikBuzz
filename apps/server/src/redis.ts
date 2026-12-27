import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';

// Redis connects several servers to each other. Each one still works alone when Redis is down.

const PING_MS = 15_000;

export function connectRedis(url: string) {
  const redis = new Redis(url, {
    // Fail at once instead of queueing: every caller has a way to go on without Redis.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: 1000,
    socketTimeout: 5000, // Replaces a connection whose network has died. Only counts while an answer is due.
    retryStrategy: (times) => Math.min(times * 500, 10_000),
  });
  logChanges(redis, 'redis');
  return redis;
}

/** One line when it goes down and one when it is back, not one per retry. Also stops an 'error' event ending the process. */
function logChanges(redis: Redis, name: string) {
  let down = false;
  redis.on('error', (err: Error) => {
    if (!down) console.warn(`${name}: down, going on without it (${err.message})`);
    down = true;
  });
  redis.on('ready', () => {
    if (down) console.warn(`${name}: back`);
    down = false;
  });
}

/**
 * The live messages of every server. Drop-in for the plain EventEmitter: this server's own viewers get
 * a message directly, and Redis only carries it to the others.
 */
export class RedisBus extends EventEmitter {
  private id = randomUUID();
  private subscriber: Redis;
  private ping: NodeJS.Timeout;

  constructor(private redis: Redis, event: string, isWatching: () => boolean, private prefix = 'krikbuzz:') {
    super();
    // A connection that subscribes can do nothing else, so it needs its own.
    this.subscriber = redis.duplicate({ autoResubscribe: false });
    logChanges(this.subscriber, 'redis subscriber');
    const reconnect = () => this.subscriber.disconnect(true);
    this.subscriber.on('ready', () => this.subscriber.subscribe(prefix + event).catch(reconnect));
    this.subscriber.on('message', (_channel, data) => {
      const { from, message } = JSON.parse(data);
      if (from !== this.id) super.emit(event, message);
    });
    // A dead network closes nothing, and a subscriber never sends anything that could fail.
    this.ping = setInterval(() => {
      if (isWatching() && this.subscriber.status === 'ready') this.subscriber.ping().catch(reconnect);
    }, PING_MS);
  }

  override emit(event: string, message: unknown) {
    // Lost if Redis is down. The next ball shows the other server's hub the gap, and it fills it from the database.
    this.redis.publish(this.prefix + event, JSON.stringify({ from: this.id, message })).catch(() => {});
    return super.emit(event, message);
  }

  close() {
    clearInterval(this.ping);
    this.subscriber.disconnect();
  }
}

const TTL_MS = 8000;
const RENEW_MS = 3000;
const CLAIM_MS = 1000;
const CHECK_MS = 250;

const CLAIM = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) and 1 or 0`;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

/**
 * Picks the one server that runs the match, from those with someone watching. Nobody watching means
 * no lock and no Redis commands. While Redis is down every server may run it: the database still
 * allows each ball only once.
 */
export class Leader {
  private id = randomUUID();
  private until = 0;
  private nextTry = 0;
  private timer: NodeJS.Timeout;

  constructor(private redis: Redis, private isWatching: () => boolean, private key = 'krikbuzz:leader') {
    this.timer = setInterval(() => this.check(), CHECK_MS);
  }

  isLeader = () => Date.now() < this.until;

  private check() {
    if (!this.isWatching()) {
      if (this.isLeader()) void this.release();
    } else if (Date.now() >= this.nextTry) void this.claim();
  }

  private async claim() {
    const asked = Date.now();
    this.nextTry = asked + RENEW_MS;
    try {
      const won = await this.redis.eval(CLAIM, 1, this.key, this.id, TTL_MS);
      // Counted from before the request, so this server stops before Redis lets another one start.
      this.until = won ? asked + TTL_MS : 0;
      if (!won) this.nextTry = asked + CLAIM_MS;
    } catch {
      this.until = Date.now() + 2 * RENEW_MS;
    }
  }

  /** Lets another server take over at once. */
  async release() {
    this.until = 0;
    await this.redis.eval(RELEASE, 1, this.key, this.id).catch(() => {});
  }

  async close() {
    clearInterval(this.timer);
    await this.release();
  }
}
