import { matchResult, oversString } from '@krikbuzz/shared';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Account, useSession } from './Account.js';
import { Admin } from './Admin.js';
import { Alerts } from './Alerts.js';
import { Ask } from './Ask.js';
import { Chat } from './Chat.js';
import { followMatch, type View } from './live.js';
import { Feed, LastResult, Scoreboard, Scorecard, Summaries, useMilestones } from './Match.js';
import { Leaderboard, Predict } from './Predict.js';
import { loadSaved, save } from './saved.js';

const live = followMatch(location.origin);

function Pill({ connection, behind }: View) {
  const [kind, text] =
    connection === 'live'
      ? behind
        ? ['busy', `Catching up ${behind} ball${behind === 1 ? '' : 's'}`]
        : ['live', 'Connected']
      : connection === 'lost'
        ? ['lost', 'Reconnecting…']
        : ['busy', 'Connecting…'];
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
    const onVisible = () => document.visibilityState === 'visible' && live.wake();
    window.addEventListener('offline', live.offline);
    window.addEventListener('online', live.wake);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('offline', live.offline);
      window.removeEventListener('online', live.wake);
      document.removeEventListener('visibilitychange', onVisible);
      live.stop();
    };
  }, []);

  const { match, state } = view;
  const reached = useMilestones(view.balls);
  const milestone = reached.get(view.balls.at(-1)?.seq ?? 0) ?? null;
  // Not a 0/0 board while the balls so far are still on their way.
  const scoreKnown = view.balls.length > 0 || (view.connection === 'live' && !view.behind);
  return (
    <>
      <header className="top">
        <h1>Krikbuzz <em>Live</em></h1>
        <Pill {...view} />
        <Account session={session} />
      </header>
      <Announcer {...view} milestone={milestone} />
      <OfflineBanner {...view} />
      {match && state && scoreKnown ? (
        <main>
          <Scoreboard match={match} state={state} balls={view.balls} milestone={milestone} />
          <nav className="jump" aria-label="Sections">
            <a href="#feed">Balls</a>
            <a href="#predict">Predict</a>
            <a href="#ask">Ask</a>
            <a href="#chat">Chat</a>
            <a href="#card">Card</a>
          </nav>
          {session.user?.role === 'admin' && <Admin url={live.url} paused={match.paused} session={session} />}
          <div className="columns">
            <div>
              <Summaries match={match} summaries={view.summaries} />
              <Feed balls={view.balls} reached={reached} />
              <Scorecard state={state} toss={match.toss} />
              <LastResult last={view.lastMatch} />
            </div>
            <div>
              <Predict live={live} match={match} state={state} balls={view.balls} leaderboard={view.leaderboard} session={session} />
              <Alerts />
              <Ask url={live.url} />
              <Chat live={live} messages={view.chat} session={session} />
              <Leaderboard rows={view.leaderboard} me={session.user?.id} />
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
