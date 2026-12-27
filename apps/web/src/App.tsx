import { currentInnings, matchResult, oversString } from '@krikbuzz/shared';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Account, useSession } from './Account.js';
import { Admin } from './Admin.js';
import { Alerts } from './Alerts.js';
import { Ask } from './Ask.js';
import { Chat } from './Chat.js';
import { followMatch, type View } from './live.js';
import { Feed, LastResult, Scoreboard, Scorecard, Summaries, useMilestones } from './Match.js';
import { Leaderboard, Predict, type Prediction } from './Predict.js';
import { loadSaved, save } from './saved.js';
import { kitOf, kitStyle } from './teams.js';

const live = followMatch(location.origin);

/** On a phone each is a screen of its own. Wider, they stand side by side and only the scorecard is switched to. */
const TABS = [['live', 'Live'], ['card', 'Scorecard'], ['chat', 'Chat'], ['ask', 'Ask'], ['leaders', 'Leaders']] as const;
type Tab = (typeof TABS)[number][0];

function Pill({ connection, behind }: View) {
  const [kind, text] =
    connection === 'live'
      ? behind
        ? ['busy', `Catching up ${behind} ball${behind === 1 ? '' : 's'}`]
        : ['live', 'Connected']
      : connection === 'lost'
        ? ['lost', 'Reconnecting…']
        : ['busy', connection === 'away' ? 'Paused' : 'Connecting…'];
  return <span className={`pill ${kind}`} role="status">{text}</span>;
}

/** Read out by screen readers: wickets, milestones and the result only, as every ball would never let them finish. */
function Announcer({ balls, state, behind, connection, milestone }: View & { milestone: string | null }) {
  const last = balls.at(-1);
  const result = state && matchResult(state);
  let text = '';
  if (last?.wicket && !behind && connection === 'live') {
    text = `Wicket! ${last.wicket.player_out}, ${last.wicket.type.replace('_', ' ')}. ${last.score_runs} for ${last.score_wkts}.`;
  }
  if (milestone && !behind && connection === 'live') text += ` ${milestone}.`;
  if (result) text += ` ${result}.`;
  // Kept until the next one, so the reader is not cut off by the next ball.
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (text) setSaid(text);
  }, [text, last?.seq]);
  return <div className="sr-only" aria-live="assertive">{said}</div>;
}

// A forgotten page would keep the match playing, and use up the free database hours for everyone.
const HIDDEN_MS = 10 * 60_000;
const UNTOUCHED_MS = 60 * 60_000; // Six matches without a touch.

/** Lets go of the match when nobody is looking, and catches up as soon as someone is. Returns the clean-up. */
function followOnlyWhileWatched() {
  let timer: ReturnType<typeof setTimeout>;
  const seen = () => {
    clearTimeout(timer);
    timer = setTimeout(live.leave, document.hidden ? HIDDEN_MS : UNTOUCHED_MS);
    if (!document.hidden) live.comeBack();
  };
  const events = ['visibilitychange', 'pointerdown', 'keydown', 'scroll'];
  for (const event of events) document.addEventListener(event, seen, { passive: true });
  seen();
  return () => {
    clearTimeout(timer);
    for (const event of events) document.removeEventListener(event, seen);
  };
}

const SAVE_MS = 5000;
const GRACE_MS = 3000;

/** Says that the score on screen is old. A short drop is left to the pill. */
function OfflineBanner({ connection, balls }: View) {
  const [late, setLate] = useState(false);
  const live = connection === 'live';
  useEffect(() => {
    if (live) return setLate(false);
    const timer = setTimeout(() => setLate(true), navigator.onLine ? GRACE_MS : 0);
    return () => clearTimeout(timer);
  }, [live]);
  const last = balls.at(-1);
  if (connection === 'away') return <p className="offline" role="status">Paused while you were away. Tap or press any key to catch up.</p>;
  if (live || !late || !last) return null;
  return <p className="offline" role="status">You are offline. Showing the last known score, as of {oversString(last.legal_balls)} overs.</p>;
}

/** Keeps the match on this device, at most once every few seconds and when the page is put away. */
function useKeepMatch(view: View) {
  const latest = useRef(view);
  latest.current = view;
  useEffect(() => {
    let kept: View['balls'] | undefined;
    const keep = () => {
      const { match, balls, summaries } = latest.current;
      if (!match || !balls.length || balls === kept) return;
      kept = balls;
      save({ match, balls, summaries }).catch(() => {});
    };
    const timer = setInterval(keep, SAVE_MS);
    document.addEventListener('visibilitychange', keep);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', keep);
    };
  }, []);
}

export function App() {
  const view = useSyncExternalStore(live.subscribe, live.getView);
  const session = useSession();
  useKeepMatch(view);

  useEffect(() => {
    loadSaved().then((saved) => saved && live.restore(saved), () => {});
    live.connect();
    const stopWatching = followOnlyWhileWatched();
    const onVisible = () => document.visibilityState === 'visible' && live.wake();
    window.addEventListener('offline', live.offline);
    window.addEventListener('online', live.wake);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('offline', live.offline);
      window.removeEventListener('online', live.wake);
      document.removeEventListener('visibilitychange', onVisible);
      stopWatching();
      live.stop();
    };
  }, []);

  const { match, state } = view;
  const reached = useMilestones(view.balls);
  const milestone = reached.get(view.balls.at(-1)?.seq ?? 0) ?? null;
  const [picks, setPicks] = useState<Prediction[]>([]);
  const [tab, setTab] = useState<Tab>('live');
  const [boardGone, setBoardGone] = useState(false);
  const board = useRef<HTMLDivElement>(null);
  // Not a 0/0 board while the balls so far are still on their way.
  const ready = !!match && !!state && (view.balls.length > 0 || (view.connection === 'live' && !view.behind));

  // Once the board has scrolled away, the score moves into the header.
  useEffect(() => {
    if (!board.current) return;
    const watcher = new IntersectionObserver(([entry]) => setBoardGone(!entry.isIntersecting), { rootMargin: '-120px 0px 0px' });
    watcher.observe(board.current);
    return () => watcher.disconnect();
  }, [ready]);

  function show(next: Tab) {
    setTab(next);
    // After the new section is drawn. "Live" is the match itself, so it starts at the board.
    requestAnimationFrame(() => (next === 'live' ? window.scrollTo(0, 0) : document.getElementById('sections')?.scrollIntoView()));
  }
  const section = (name: Tab) => `tab tab-${name}${name === tab ? ' on' : ''}`;
  const now = state && currentInnings(state);

  return (
    <>
      <header className="top">
        <h1 className={boardGone && ready ? 'sr-only' : undefined}>Krikbuzz Live</h1>
        {boardGone && ready && now && (
          <button className="mini" style={kitStyle(now.batting.name)} onClick={() => window.scrollTo(0, 0)} aria-label="Back to the scoreboard">
            {kitOf(now.batting.name).short} <strong>{now.runs}/{now.wkts}</strong> <small>({oversString(now.legal_balls)})</small>
          </button>
        )}
        <Pill {...view} />
        <Account session={session} />
      </header>
      <Announcer {...view} milestone={milestone} />
      <OfflineBanner {...view} />
      {ready ? (
        <main>
          <div ref={board}><Scoreboard match={match} state={state} balls={view.balls} milestone={milestone} picks={picks.filter((p) => p.cycle === match.cycle)} /></div>
          <nav className="tabs" aria-label="Sections">
            {TABS.map(([name, label]) => (
              <button key={name} className={`${name}-tab`} aria-current={tab === name ? 'true' : undefined} onClick={() => show(name)}>{label}</button>
            ))}
          </nav>
          <div className="columns" id="sections" data-tab={tab}>
            <div className="game">
              <div className={section('live')}>
                {session.user?.role === 'admin' && <Admin url={live.url} paused={match.paused} session={session} />}
                <Predict live={live} match={match} state={state} balls={view.balls} leaderboard={view.leaderboard} session={session} mine={picks} setMine={setPicks} />
                <Alerts />
              </div>
              <div className={section('leaders')}><Leaderboard rows={view.leaderboard} me={session.user?.id} /></div>
            </div>
            <div className="match">
              <div className="switch" role="group" aria-label="Match view">
                <button aria-pressed={tab !== 'card'} onClick={() => setTab('live')}>Ball by ball</button>
                <button aria-pressed={tab === 'card'} onClick={() => setTab('card')}>Scorecard</button>
              </div>
              <div className={section('live')}>
                <Summaries match={match} summaries={view.summaries} />
                <Feed balls={view.balls} reached={reached} />
              </div>
              <div className={section('card')}>
                <Scorecard state={state} toss={match.toss} />
                <LastResult last={view.lastMatch} />
              </div>
            </div>
            <div className="crowd">
              <div className={section('ask')}><Ask url={live.url} /></div>
              <div className={section('chat')}><Chat live={live} messages={view.chat} session={session} shown={tab === 'chat'} /></div>
            </div>
          </div>
        </main>
      ) : (
        <main>
          <section className="board waiting" aria-busy="true">
            <p>{view.connection === 'lost' ? 'Cannot reach the ground. Trying again…' : 'Putting up the score…'}</p>
          </section>
        </main>
      )}
      <footer>
        This is a ball-by-ball replay of a finished match. Data from <a href="https://cricsheet.org">Cricsheet</a> under the{' '}
        <a href="https://opendatacommons.org/licenses/by/1-0/">ODC Attribution License</a>.
      </footer>
    </>
  );
}
