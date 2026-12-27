const LINGER_MS = 5 * 60_000;

/**
 * Whether anyone is following the match. It only plays while watched, so an idle site lets the
 * database sleep. Counts this server's viewers only: with several servers, one that has viewers runs the
 * match for all (see Leader).
 */
export class Audience {
  private viewers = 0;
  private lastSeen = -Infinity;

  constructor(private lingerMs = LINGER_MS) {}

  join() {
    this.viewers += 1;
  }

  leave() {
    this.viewers -= 1;
    this.seen();
  }

  /** Someone used the match over REST. */
  seen() {
    this.lastSeen = Date.now();
  }

  isWatching = () => this.viewers > 0 || Date.now() - this.lastSeen < this.lingerMs;
}
