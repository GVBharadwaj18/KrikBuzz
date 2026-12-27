import { matchResult } from '@krikbuzz/shared';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Account, useSession } from './Account.js';
import { Ask } from './Ask.js';
import { Chat } from './Chat.js';
import { followMatch, type View } from './live.js';
import { Feed, Scoreboard, Scorecard, Summaries } from './Match.js';
import { Leaderboard, Predict } from './Predict.js';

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

/** Read out by screen readers: wickets and the result only, as every ball would never let them finish. */
function Announcer({ balls, state, behind }: View) {
  const last = balls.at(-1);
  const result = state && matchResult(state);
  let text = '';
  if (last?.wicket && !behind) {
    text = `Wicket! ${last.wicket.player_out}, ${last.wicket.type.replace('_', ' ')}. ${last.score_runs} for ${last.score_wkts}.`;
  }
  if (result) text += ` ${result}.`;
  // Kept until the next one, so the reader is not cut off by the next ball.
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (text) setSaid(text);
  }, [text, last?.seq]);
  return <div className="sr-only" aria-live="assertive">{said}</div>;
}

export function App() {
  const view = useSyncExternalStore(live.subscribe, live.getView);
  const session = useSession();

  useEffect(() => {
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
  return (
    <>
      <header className="top">
        <h1>Krikbuzz <em>Live</em></h1>
        <Pill {...view} />
        <Account session={session} />
      </header>
      <Announcer {...view} />
      {match && state ? (
        <main>
          <Scoreboard match={match} state={state} balls={view.balls} />
          <nav className="jump" aria-label="Sections">
            <a href="#feed">Balls</a>
            <a href="#predict">Predict</a>
            <a href="#ask">Ask</a>
            <a href="#chat">Chat</a>
            <a href="#card">Card</a>
          </nav>
          <div className="columns">
            <div>
              <Summaries match={match} summaries={view.summaries} />
              <Feed balls={view.balls} />
              <Scorecard state={state} />
            </div>
            <div>
              <Predict live={live} match={match} state={state} balls={view.balls} leaderboard={view.leaderboard} session={session} />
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
