/**
 * At most `max` hits per key in any `windowMs`.
 * shortcut: kept in this server's memory, move to Redis when there are two servers (Phase 11).
 */
export class SlidingWindow {
  private hits = new Map<string, number[]>();

  constructor(private max: number, private windowMs: number) {}

  /** Counts a hit and returns 0, or returns how many ms to wait if the key is over its limit. */
  hit(key: string, now = Date.now()) {
    const recent = (this.hits.get(key) ?? []).filter((time) => time > now - this.windowMs);
    if (recent.length >= this.max) return recent[0] + this.windowMs - now;
    this.hits.set(key, [...recent, now]);
    return 0;
  }
}
