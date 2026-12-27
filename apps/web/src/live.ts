import { applyBall, DEMO_MATCH_ID, newMatch, type Ball, type MatchState, type Team } from '@krikbuzz/shared';
import { api } from './api.js';

export type LiveBall = Ball & { seq: number; cycle: number; commentary: string | null };
export type Match = { id: string; title: string; status: string; paused: boolean; cycle: number; team_a: Team; team_b: Team; replay_from: number; venue?: string; date?: string; toss?: string };
export type Summary = { innings: number; summary: string; highlights: string[] };
export type LastMatch = Omit<Summary, 'innings'> & { title: string; player_of_match: string };
export type ChatMessage = { id: number; userId: string; name: string; text: string; ts: string };
export type Leader = { userId: string; name: string; points: number; rank: number };

export type View = {
  /** 'away': let go on purpose, because nobody is looking. */
  connection: 'connecting' | 'live' | 'lost' | 'away';
  /** Balls being caught up on after a drop. Stays up for a moment, so it can be read. */
  behind: number;
  match: Match | null;
  /** This match only, oldest first, with no gap. */
  balls: LiveBall[];
  state: MatchState | null;
  summaries: Summary[];
  lastMatch: LastMatch | null;
  /** null until loaded. */
  chat: ChatMessage[] | null;
  leaderboard: Leader[] | null;
};

const SILENCE_MS = 20_000; // The server says something at least every 8 seconds.
const SHORT_DROP_MS = 2 * 60_000; // Away longer, the match has probably moved on.
const MAX_BACKOFF_MS = 10_000;
const CATCH_UP_SHOWN_MS = 1500;
const CHAT_SIZE = 100;

export type Live = ReturnType<typeof followMatch>;

/** Follows the match over WebSocket and keeps the page's copy complete, through any number of drops. */
export function followMatch(origin: string) {
  const url = `${origin}/api/matches/${DEMO_MATCH_ID}`;
  let view: View = { connection: 'connecting', behind: 0, match: null, balls: [], state: null, summaries: [], lastMatch: null, chat: null, leaderboard: null };
  const listeners = new Set<() => void>();
  let ws: WebSocket | undefined;
  let attempt = 0; // Anything started by an older attempt is ignored.
  let failures = 0;
  let heardAt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let notifyTimer: ReturnType<typeof setTimeout> | undefined;

  function set(change: Partial<View>) {
    view = { ...view, ...change };
    // Hundreds of balls can arrive at once: draw them together.
    notifyTimer ??= setTimeout(() => {
      notifyTimer = undefined;
      for (const listener of listeners) listener();
    }, 16);
  }

  function stop() {
    attempt += 1;
    clearTimeout(retryTimer);
    clearTimeout(silenceTimer);
    ws?.close();
    ws = undefined;
  }

  function lost() {
    stop();
    set({ connection: 'lost' });
    // Spread out, so a server restart is not followed by everyone at the same instant.
    const wait = Math.min(MAX_BACKOFF_MS, 500 * 2 ** failures++) * (0.5 + Math.random() / 2);
    retryTimer = setTimeout(() => void connect(), wait);
  }

  const loadMatch = (retry: boolean) => api<{ match: Match; summaries: Summary[]; last_match: LastMatch | null }>(url, { retry });

  /** `reload`: another match has begun, so its teams are needed first. */
  async function connect(reload = false) {
    stop();
    const mine = attempt;
    const current = () => mine === attempt;
    // After a short drop the socket goes first. It always opens a new connection, while a request can
    // be sent down one of the browser's old ones, which died in the same drop, and wait there.
    const quick = !reload && !!view.match && Date.now() - heardAt < SHORT_DROP_MS;
    try {
      if (!quick) {
        const { match, summaries, last_match } = await loadMatch(false);
        if (!current()) return;
        const same = view.match?.cycle === match.cycle;
        set({ match, summaries, lastMatch: last_match, ...(!same && { balls: [], state: newMatch(match.team_a, match.team_b) }) });
      }
      // Again from the first ball still without commentary: its text may have gone out while we were away.
      const since = (view.balls.find((ball) => !ball.commentary)?.seq ?? lastSeq() + 1) - 1;

      ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws?matchId=${DEMO_MATCH_ID}&since=${since}`);
      ws.onmessage = ({ data }) => {
        if (!current()) return;
        listenForSilence();
        const message = JSON.parse(data);
        receive(message);
        if (quick && message.type === 'hello' && current()) void refreshMatch(current);
      };
      ws.onclose = () => current() && lost();
      listenForSilence();
    } catch {
      if (current()) lost();
    }
  }

  /** Pauses and summaries of a short drop. */
  async function refreshMatch(current: () => boolean) {
    const loaded = await loadMatch(true).catch(() => null); // The next reconnect tries again.
    if (!loaded || !current()) return;
    if (loaded.match.cycle !== view.match!.cycle) return void connect(true);
    set({ match: loaded.match, summaries: loaded.summaries, lastMatch: loaded.last_match });
  }

  function listenForSilence() {
    heardAt = Date.now();
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(lost, SILENCE_MS);
  }

  const lastSeq = () => view.balls.at(-1)?.seq ?? view.match!.replay_from;

  function receive(message: any) {
    if (message.type === 'hello') {
      failures = 0;
      // The server's record is shorter than ours, so it is not the one we were following.
      if (message.latest_seq < lastSeq()) return startOver();
      const behind = Math.max(0, message.latest_seq - lastSeq());
      set({ connection: 'live', behind });
      if (behind) setTimeout(() => set({ behind: 0 }), CATCH_UP_SHOWN_MS);
      // These have no order to catch up by, so they are simply loaded again.
      void loadChat();
      void loadLeaderboard();
    } else if (message.type === 'ball') receiveBall(message);
    else if (message.type === 'commentary') {
      set({ balls: view.balls.map((ball) => (ball.seq === message.seq ? { ...ball, commentary: message.text } : ball)) });
    } else if (message.type === 'summary') {
      if (message.cycle !== view.match!.cycle) return;
      set({ summaries: [...view.summaries.filter((s) => s.innings !== message.innings), message].sort((a, b) => a.innings - b.innings) });
    } else if (message.type === 'match_status') {
      if (message.cycle < view.match!.cycle) return; // Sent before this page loaded a newer match.
      if (message.cycle > view.match!.cycle) void connect(true); // Reset: another match.
      else set({ match: { ...view.match!, paused: message.paused } });
    } else if (message.type === 'leaderboard') set({ leaderboard: message.leaderboard });
    else if (message.type === 'chat') addChat([message]);
  }

  function startOver() {
    set({ balls: [], state: null, match: null });
    lost();
  }

  function receiveBall(ball: LiveBall) {
    if (ball.cycle !== view.match!.cycle) {
      // The next match has begun: fetch its teams.
      if (ball.cycle > view.match!.cycle) void connect(true);
      return;
    }
    if (ball.seq <= lastSeq()) {
      if (ball.commentary) set({ balls: view.balls.map((b) => (b.seq === ball.seq ? ball : b)) });
      return;
    }
    try {
      if (ball.seq !== lastSeq() + 1) throw new Error('gap');
      const state = applyBall(view.state!, ball);
      const { runs, wkts, legal_balls } = state.innings[ball.innings - 1];
      if (runs !== ball.score_runs || wkts !== ball.score_wkts || legal_balls !== ball.legal_balls) throw new Error('score');
      set({ balls: [...view.balls, ball], state });
    } catch {
      // Never show a wrong score: start again from the server's own record. Through `lost`, so it cannot spin.
      startOver();
    }
  }

  function addChat(messages: ChatMessage[]) {
    const byId = new Map([...(view.chat ?? []), ...messages].map((m) => [m.id, m]));
    set({ chat: [...byId.values()].sort((a, b) => a.id - b.id).slice(-CHAT_SIZE) });
  }

  // A failure leaves what is on screen. Every reconnect tries again.
  const loadChat = () => api<{ messages: ChatMessage[] }>(`${url}/chat`).then((r) => addChat(r.messages), () => {});
  const loadLeaderboard = () => api<{ leaderboard: Leader[] }>(`${url}/leaderboard`).then((r) => set({ leaderboard: r.leaderboard }), () => {});

  return {
    url,
    getView: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    connect: () => void connect(),
    /** Shows a match kept from an earlier visit until the server answers. Connecting carries on from its last ball. */
    restore({ match, balls, summaries }: Pick<View, 'balls' | 'summaries'> & { match: Match }) {
      if (view.match) return;
      try {
        set({ match, balls, summaries, state: balls.reduce<MatchState>(applyBall, newMatch(match.team_a, match.team_b)) });
      } catch {
        // Kept by an older version of the app: the server has the real one.
      }
    },
    /** The device knows it is offline, long before the socket would notice. */
    offline: () => view.connection !== 'away' && lost(),
    /** Nobody is looking at this page. The match only plays while watched, so let go of it. */
    leave() {
      stop();
      set({ connection: 'away' });
    },
    /** Someone is here again: catch up, if the page had let go. */
    comeBack: () => view.connection === 'away' && void connect(),
    /** The device is awake or online again: do not wait for the next retry. */
    wake() {
      if (view.connection === 'away') return;
      if (view.connection !== 'live') void connect();
      // Timers stand still while a device sleeps, so the clock knows first that the connection is dead.
      else if (Date.now() - heardAt > SILENCE_MS) lost();
    },
    addChat,
    stop,
  };
}

