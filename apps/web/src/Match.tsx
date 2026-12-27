import { currentInnings, dismissal, milestones, scorecard, type Ball, type MatchState } from '@krikbuzz/shared';
import { useMemo, useState } from 'react';
import type { LastMatch, LiveBall, Match, Summary } from './live.js';
import type { Prediction } from './Predict.js';
import { oversOf, Skyline } from './Skyline.js';
import { kitStyle } from './teams.js';

const EXTRA_NAMES = { wd: 'wide', nb: 'no-ball', b: 'byes', lb: 'leg byes' };

/** What goes in the ball's circle, how it is coloured, and how it is read out. */
function outcome(b: Ball): { mark: string; kind: string; words: string } {
  if (b.wicket) return { mark: 'W', kind: 'wicket', words: `Wicket, ${b.wicket.player_out} ${b.wicket.type.replace('_', ' ')}` };
  const total = b.runs_bat + b.extras;
  if (b.extra_type) return { mark: `${total}${b.extra_type}`, kind: 'extra', words: `${total} ${EXTRA_NAMES[b.extra_type]}` };
  if (b.runs_bat === 0) return { mark: '•', kind: 'dot', words: 'No run' };
  return { mark: String(b.runs_bat), kind: b.runs_bat === 4 ? 'four' : b.runs_bat === 6 ? 'six' : 'runs', words: `${b.runs_bat} run${b.runs_bat === 1 ? '' : 's'}` };
}

function BallMark({ ball }: { ball: Ball }) {
  const { mark, kind, words } = outcome(ball);
  return (
    <span className={`mark ${kind}`}>
      <span aria-hidden="true">{mark}</span>
      <span className="sr-only">{words}</span>
    </span>
  );
}

/** The landmarks of this match, by the `seq` of the ball they were reached on. */
export const useMilestones = (balls: LiveBall[]) =>
  useMemo(() => new Map(milestones(balls).flatMap((text, i) => (text ? [[balls[i].seq, text] as const] : []))), [balls]);

export function Scoreboard({ match, state, balls, milestone, picks }: { match: Match; state: MatchState; balls: LiveBall[]; milestone: string | null; picks: Prediction[] }) {
  const { innings, target, projected, powerplay, required_rate, result } = scorecard(state);
  const now = innings[innings.length - 1];
  const inn = currentInnings(state);
  const last = balls.at(-1);
  const atCrease = inn.batters.filter((b) => !b.out && (b.name === inn.striker || b.name === inn.non_striker));
  const bowler = last?.innings === innings.length ? now.bowling.find((b) => b.name === last.bowler) : undefined;
  const thisOver = last ? balls.filter((b) => b.innings === last.innings && b.over === last.over) : [];
  const ballsLeft = 120 - inn.legal_balls;

  let story = match.toss ?? `${match.team_a.name} batted first`;
  if (result) story = result;
  else if (milestone) story = `${milestone}!`;
  else if (last?.wicket) story = `Out! ${last.wicket.player_out} ${dismissal(last.wicket.type, last.bowler, last.wicket.fielders)}`;
  else if (target) story = `${now.team} need ${target - now.runs} from ${ballsLeft} ball${ballsLeft === 1 ? '' : 's'}`;
  else if (last) story = projected ? `Heading for ${projected} at this run rate` : `Partnership ${now.partnership.runs} off ${now.partnership.balls}`;

  return (
    <section className="board" aria-label="Scoreboard" style={kitStyle(now.team)}>
      <div className="inside">
        <p className="event">
          {match.title.split(', ').at(-1)} <span className="tag">Replay</span>
          {match.paused && <span className="tag">Paused</span>}
          {powerplay && <span className="tag">Powerplay</span>}
          {match.venue && <span className="where">{match.venue}, {match.date}</span>}
        </p>
        <div className="score">
          <h2>{now.team}</h2>
          <p className="against">
            {target ? <>chasing {target} to beat {innings[0].team}</> : <>batting first against {inn.bowling.name}</>}
          </p>
          <p className="total">
            <span className="sr-only">{now.runs} for {now.wkts}</span>
            <span aria-hidden="true">{now.runs}<span>/{now.wkts}</span></span>
          </p>
          <dl className="numbers">
            <div><dt>Overs</dt><dd>{now.overs}</dd></div>
            <div><dt>Run rate</dt><dd>{now.run_rate.toFixed(2)}</dd></div>
            {required_rate !== null && <div><dt>Needed</dt><dd>{required_rate.toFixed(2)}</dd></div>}
          </dl>
          <p className={result ? 'story result' : 'story'}>{story}</p>
        </div>
        <Skyline balls={balls} innings={innings.length} picks={picks} firstTeam={match.team_a.name} />
        {!result && (
          <ul className="crease">
            {atCrease.map((b) => (
              <li key={b.name} className={b.name === inn.striker ? 'striker' : undefined}>
                <span>{b.name}{b.name === inn.striker && <small> on strike</small>}</span>
                <span className="num">{b.runs} <small>({b.balls})</small></span>
              </li>
            ))}
            {bowler && (
              <li className="bowler">
                <span>{bowler.name}<small> bowling</small></span>
                <span className="num">{bowler.wkts}/{bowler.runs} <small>({bowler.overs})</small></span>
              </li>
            )}
          </ul>
        )}
        {thisOver.length > 0 && (
          <div className="over">
            <span>Over {last!.over}</span>
            <ol>{thisOver.map((ball) => <li key={ball.seq}><BallMark ball={ball} /></li>)}</ol>
          </div>
        )}
      </div>
    </section>
  );
}

export function Summaries({ match, summaries }: { match: Match; summaries: Summary[] }) {
  return summaries.map((s) => (
    <section key={s.innings} className="panel summary">
      <h2>{(s.innings === 1 ? match.team_a : match.team_b).name} innings</h2>
      <p>{s.summary}</p>
      <ul>{s.highlights.map((line) => <li key={line}>{line}</li>)}</ul>
    </section>
  ));
}

export function LastResult({ last }: { last: LastMatch | null }) {
  return last && (
    <section className="panel summary">
      <h2>Last match: {last.title}</h2>
      <p>{last.summary}</p>
      <p><strong>Player of the match: {last.player_of_match}</strong></p>
      <ul>{last.highlights.map((line) => <li key={line}>{line}</li>)}</ul>
    </section>
  );
}

const FEED_SIZE = 30;

export function Feed({ balls, reached }: { balls: LiveBall[]; reached: Map<number, string> }) {
  const [size, setSize] = useState(FEED_SIZE);
  const shown = balls.slice(-size).reverse();
  const overs = [oversOf(balls, 1), oversOf(balls, 2)];
  return (
    <section className="panel" id="feed">
      <h2 className="narrow">Ball by ball</h2>
      {!balls.length && <p className="empty">The first ball is on its way.</p>}
      <ol className="feed">
        {shown.map((ball) => {
          const overDone = ball.legal && ball.ball_in_over === 6;
          return (
            <li key={ball.seq} className={outcome(ball).kind}>
              {overDone && (
                <p className="over-end">
                  End of over {ball.over}, {overs[ball.innings - 1][ball.over - 1].runs} runs <span>{ball.score_runs}/{ball.score_wkts}</span>
                </p>
              )}
              <div className="ball">
                <span className="when">{ball.over - 1}.{ball.ball_in_over}</span>
                <BallMark ball={ball} />
                <div>
                  <p className="who">{ball.bowler} to {ball.batter}</p>
                  <p>{ball.commentary ?? outcome(ball).words}</p>
                  {ball.wicket && <p><strong>{ball.wicket.player_out} {dismissal(ball.wicket.type, ball.bowler, ball.wicket.fielders)}</strong></p>}
                  {reached.has(ball.seq) && <p className="milestone">{reached.get(ball.seq)}</p>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {balls.length > size && <button className="quiet" onClick={() => setSize(size + 60)}>Show older balls</button>}
    </section>
  );
}

export function Scorecard({ state, toss }: { state: MatchState; toss?: string }) {
  const { innings } = scorecard(state);
  return (
    <section className="panel" id="card">
      <h2 className="narrow">Scorecard</h2>
      {toss && <p className="hint">{toss}.</p>}
      {innings.map((inn, i) => (
        <details key={i} open={i === innings.length - 1} style={kitStyle(inn.team)}>
          <summary>{inn.team} <span className="num">{inn.runs}/{inn.wkts} ({inn.overs})</span></summary>
          <table>
            <thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead>
            <tbody>
              {inn.batting.map((b) => (
                <tr key={b.name}>
                  <th scope="row">{b.name}<small>{b.out ? dismissal(b.out, b.bowler, b.fielders) : 'not out'}</small></th>
                  <td>{b.runs}</td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.strike_rate.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="extras">
            Extras {inn.extras.total} (wd {inn.extras.wd}, nb {inn.extras.nb}, b {inn.extras.b}, lb {inn.extras.lb}). Partnership {inn.partnership.runs} off {inn.partnership.balls}.
          </p>
          {inn.bowling.length > 0 && (
            <table>
              <thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr></thead>
              <tbody>
                {inn.bowling.map((b) => (
                  <tr key={b.name}><th scope="row">{b.name}</th><td>{b.overs}</td><td>{b.runs}</td><td>{b.wkts}</td><td>{b.economy.toFixed(2)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          {inn.fall_of_wickets.length > 0 && (
            <p className="extras">Fall of wickets: {inn.fall_of_wickets.map((w) => `${w.runs}/${w.wkts} ${w.player} (${w.overs})`).join(', ')}</p>
          )}
        </details>
      ))}
    </section>
  );
}
