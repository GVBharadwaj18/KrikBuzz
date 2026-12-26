const LINGER_MS = 60_000;

/**
 * Whether anyone is following the match. It only plays while watched, so an idle site lets the
 * database sleep.
 * shortcut: counts this server's viewers only, share it through Redis when there are two (Phase 11).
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

  /** Someone polled over REST. */
  seen() {
    this.lastSeen = Date.now();
  }

  isWatching = () => this.viewers > 0 || Date.now() - this.lastSeen < this.lingerMs;
}
