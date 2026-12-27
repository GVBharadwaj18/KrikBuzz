import { BUCKETS, matchResult, nextOver, type Bucket, type MatchState } from '@krikbuzz/shared';
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { Session } from './Account.js';
import { api, ApiError } from './api.js';
import type { Leader, Live, LiveBall, Match } from './live.js';

export type Prediction = { id: number; cycle: number; innings: number; over: number; bucket: Bucket; points: number | null };
type Props = { live: Live; match: Match; state: MatchState; balls: LiveBall[]; leaderboard: Leader[] | null; session: Session; mine: Prediction[]; setMine: Dispatch<SetStateAction<Prediction[]>> };

export function Predict({ live, match, state, balls, leaderboard, session, mine, setMine }: Props) {
  const { token } = session;
  const [error, setError] = useState('');
  const [sending, setSending] = useState<Bucket | null>(null);

  const load = async () => {
    const { predictions } = await api<{ predictions: Prediction[] }>(`${live.url}/predictions`, { token });
    setMine(predictions);
    return predictions;
  };
  // A new leaderboard means an over was just scored.
  useEffect(() => {
    if (!token) return setMine([]);
    load().catch((err) => err instanceof ApiError && err.status === 401 && setError(session.explain(err)));
  }, [token, match.cycle, leaderboard]);

  const last = balls.at(-1);
  const open = matchResult(state) ? null : last ? nextOver(last) : { innings: 1, over: 1 };
  // The over being bowled must finish first. The next one locks at its first ball.
  const ballsLeft = last && last.innings === state.innings.length ? 6 - (last.legal ? last.ball_in_over : last.ball_in_over - 1) : 0;
  const picked = open && mine.find((p) => p.cycle === match.cycle && p.innings === open.innings && p.over === open.over);

  async function send(bucket: Bucket) {
    if (!token) return session.ask();
    setSending(bucket);
    setError('');
    try {
      // Safe to repeat: the server keeps one prediction per over.
      const { prediction } = await api<{ prediction: Prediction }>(`${live.url}/predictions`, { token, retry: true, body: { ...open, bucket } });
      setMine((all) => [...all.filter((p) => p.id !== prediction.id), prediction]);
    } catch (err) {
      const message = session.explain(err);
      // The first try may have been saved though its answer was lost. Then there is nothing to report.
      const saved = err instanceof ApiError && err.status === 409 ? await load().catch(() => []) : [];
      if (!saved.some((p) => p.innings === open!.innings && p.over === open!.over)) setError(message);
    } finally {
      setSending(null);
    }
  }

  /** The innings ended before that over began, so it will never score. */
  const neverBowled = (p: Prediction) =>
    p.points === null && (p.innings < state.innings.length || !!matchResult(state)) && !balls.some((b) => b.innings === p.innings && b.over === p.over);

  const past = mine.filter((p) => p.cycle === match.cycle && p !== picked).reverse();
  return (
    <section className="panel predict" id="predict">
      <h2>Predict the next over</h2>
      {open ? (
        <>
          <p>
            Runs in <strong>over {open.over}</strong>{open.innings !== last?.innings && last ? ' of the second innings' : ''}?{' '}
            <span className="countdown">{ballsLeft ? `Locks in ${ballsLeft} ball${ballsLeft === 1 ? '' : 's'}` : 'Locks at the next ball'}</span>
          </p>
          <div className="buckets" role="group" aria-label={`Runs in over ${open.over}`}>
            {BUCKETS.map((bucket) => (
              <button key={bucket} aria-pressed={picked?.bucket === bucket} disabled={!!picked || sending !== null} onClick={() => send(bucket)}>
                <span className={`height h${BUCKETS.indexOf(bucket)}`} aria-hidden="true" />
                {bucket}
              </button>
            ))}
          </div>
          <p className="hint" role="status">{picked ? `You picked ${picked.bucket}. Points come when the over ends.` : token ? '10 points if you are right, 3 if you are one step away.' : 'Log in to play. 10 points if you are right, 3 if one step away.'}</p>
        </>
      ) : (
        <p className="empty">No more overs to predict in this match.</p>
      )}
      <p className="error" role="alert">{error}</p>
      {past.length > 0 && (
        <ul className="past">
          {past.slice(0, 5).map((p) => (
            <li key={p.id}>
              <span>Innings {p.innings}, over {p.over}: {p.bucket}</span>
              <span className="num">{neverBowled(p) ? 'Not bowled' : p.points === null ? 'Waiting' : `+${p.points}`}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Leaderboard({ rows, me }: { rows: Leader[] | null; me?: string }) {
  const [all, setAll] = useState(false);
  const mine = rows?.find((row) => row.userId === me);
  const shown = rows?.slice(0, all ? undefined : 10) ?? [];
  if (mine && !shown.includes(mine)) shown.push(mine);
  return (
    <section className="panel" id="leaderboard">
      <h2>Leaderboard</h2>
      {rows === null && <p className="empty">Loading…</p>}
      {rows?.length === 0 && <p className="empty">Nobody has predicted yet. The top spot is open.</p>}
      <ol className="leaders">
        {shown.map((row) => (
          <li key={row.userId} className={row.userId === me ? 'me' : undefined}>
            <span className={row.rank <= 3 && row.points > 0 ? `num medal m${row.rank}` : 'num'}>{row.rank}</span>
            <span className="name">{row.name}{row.userId === me && ' (you)'}</span>
            <span className="num">{row.points} pts</span>
          </li>
        ))}
      </ol>
      {rows && rows.length > 10 && <button className="quiet" onClick={() => setAll(!all)}>{all ? 'Show the top 10' : 'Show everyone'}</button>}
    </section>
  );
}
