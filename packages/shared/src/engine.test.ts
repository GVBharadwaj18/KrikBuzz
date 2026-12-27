import { describe, expect, it } from 'vitest';
import {
  applyBall, bucketOf, currentInnings, dismissal, matchResult, milestones, newMatch, nextOver, oversString, runRate, scorecard, scorePrediction, toBall,
  type Ball, type MatchState, type Outcome, type Team, type Wicket,
} from './index.js';

const team = (name: string): Team => ({ name, players: Array.from({ length: 11 }, (_, i) => `${name} ${i + 1}`) });

/** The last five in the order take turns to bowl: 4 overs each, never two in a row. */
const next = (state: MatchState, outcome: Outcome) => {
  const inn = currentInnings(state);
  return toBall(state, { ...outcome, bowler: inn.bowling.players[6 + (Math.floor(inn.legal_balls / 6) % 5)] });
};

const play = (state: MatchState, ...outcomes: Outcome[]) => outcomes.reduce((s, o) => applyBall(s, next(s, o)), state);
const times = (n: number, outcome: Outcome) => Array<Outcome>(n).fill(outcome);
const bowled = (state: MatchState) => play(state, { wicket: { type: 'bowled', player_out: currentInnings(state).striker } });
const allOut = (state: MatchState) => Array.from({ length: 10 }).reduce<MatchState>(bowled, state);

const start = newMatch(team('Reds'), team('Blues'));
const { batting: first, bowling: second } = currentInnings(start);
const [opener, partner, third] = first.players;

// mulberry32: a small seeded generator, so a failing match can be replayed.
const seeded = (a: number) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('overs, extras and run rate', () => {
  it('counts overs in sixes', () => {
    expect([0, 5, 6, 75, 120].map(oversString)).toEqual(['0.0', '0.5', '1.0', '12.3', '20.0']);
  });

  it('works out run rate to 2 decimals, and 0 before a ball is bowled', () => {
    expect(runRate(100, 75)).toBe(8);
    expect(runRate(10, 7)).toBe(8.57);
    expect(runRate(5, 0)).toBe(0);
  });

  it('wides and no-balls add runs but not legal balls', () => {
    const s = play(start, ...times(5, {}), { extras: 1, extra_type: 'wd' }, { runs_bat: 4, extras: 1, extra_type: 'nb' });
    const inn = currentInnings(s);
    expect(inn).toMatchObject({ runs: 6, legal_balls: 5, extras: { wd: 1, nb: 1 } });
    expect(inn.batters[0]).toMatchObject({ runs: 4, balls: 6, fours: 1 }); // the no-ball is faced, the wide is not
    expect(inn.bowlers[0]).toMatchObject({ runs: 6, legal_balls: 5 });
    expect(next(s, {})).toMatchObject({ over: 1, ball_in_over: 6, legal_balls: 6 });
    expect(next(play(s, {}), {})).toMatchObject({ over: 2, ball_in_over: 1 });
  });

  it('byes and leg byes are legal and not charged to batter or bowler', () => {
    const inn = currentInnings(play(start, { extras: 2, extra_type: 'b' }, { extras: 2, extra_type: 'lb' }));
    expect(inn).toMatchObject({ runs: 4, legal_balls: 2 });
    expect(inn.batters[0]).toMatchObject({ runs: 0, balls: 2 });
    expect(inn.bowlers[0].runs).toBe(0);
  });
});

describe('strike', () => {
  const strikerAfter = (...outcomes: Outcome[]) => currentInnings(play(start, ...outcomes)).striker;

  it('rotates on odd runs that were actually run', () => {
    expect(strikerAfter({ runs_bat: 1 })).toBe(partner);
    expect(strikerAfter({ runs_bat: 2 })).toBe(opener);
    expect(strikerAfter({ extras: 1, extra_type: 'lb' })).toBe(partner);
    expect(strikerAfter({ extras: 1, extra_type: 'wd' })).toBe(opener);
    expect(strikerAfter({ extras: 2, extra_type: 'wd' })).toBe(partner);
    expect(strikerAfter({ runs_bat: 1, extras: 1, extra_type: 'nb' })).toBe(partner);
  });

  it('changes at the end of the over, so a single off the last ball keeps it', () => {
    expect(strikerAfter(...times(6, {}))).toBe(partner);
    expect(strikerAfter(...times(5, {}), { runs_bat: 1 })).toBe(opener);
  });
});

it('prints a dismissal as a scorecard does', () => {
  expect(dismissal('caught', 'Starc', ['Russell'])).toBe('c Russell b Starc');
  expect(dismissal('caught', 'Starc', ['Starc'])).toBe('c & b Starc');
  expect(dismissal('caught', 'Starc')).toBe('caught b Starc'); // Saved before fielders were kept.
  expect(dismissal('stumped', 'Pandya', ['Sharma'])).toBe('st Sharma b Pandya');
  expect(dismissal('lbw', 'Starc')).toBe('lbw b Starc');
  expect(dismissal('run_out', null, ['Kohli', 'Salt'])).toBe('run out (Kohli/Salt)');
});

describe('milestones', () => {
  const ball = (b: Partial<Ball>) => ({ innings: 1, batter: 'A', bowler: 'X', runs_bat: 0, extra_type: null, wicket: null, ...b }) as Ball;
  const wicket = { type: 'bowled', player_out: 'A' } as const;

  it('marks the ball that brings up a fifty and a hundred, once each', () => {
    const marks = milestones(times(18, { runs_bat: 6 }).map(ball));
    expect(marks.flatMap((text, i) => (text ? [[i + 1, text]] : []))).toEqual([[9, 'Fifty for A, off 9 balls'], [17, 'Hundred for A, off 17 balls']]);
  });

  it('counts a hat-trick across overs, but not across a run out or another ball', () => {
    const w = ball({ wicket });
    const other = ball({ bowler: 'Y' });
    expect(milestones([w, w, other, w]).at(-1)).toBe('Hat-trick for X');
    expect(milestones([w, w, ball({}), w]).at(-1)).toBeNull();
    expect(milestones([w, w, ball({ wicket: { type: 'run_out', player_out: 'A' } })]).at(-1)).toBeNull();
  });

  it('marks the fifth wicket', () => {
    expect(milestones(times(5, { wicket }).flatMap((b) => [ball(b), ball({})])).filter(Boolean)).toEqual(['Five wickets for X']);
  });
});

it('projects the first innings once the powerplay is over', () => {
  expect(scorecard(play(start, ...times(35, { runs_bat: 2 })))).toMatchObject({ projected: null, powerplay: true });
  expect(scorecard(play(start, ...times(36, { runs_bat: 2 })))).toMatchObject({ projected: 240, powerplay: false });
  expect(scorecard(play(start, ...times(120, {}))).projected).toBeNull();
});

describe('wickets', () => {
  it('brings in the next batter and credits the bowler', () => {
    const inn = currentInnings(bowled(play(start, { runs_bat: 4 })));
    expect(inn).toMatchObject({ wkts: 1, striker: third, non_striker: partner, partnership: { runs: 0, balls: 0 } });
    expect(inn.batters[0]).toMatchObject({ out: 'bowled', bowler: inn.bowlers[0].name });
    expect(inn.bowlers[0].wkts).toBe(1);
    expect(inn.fall_of_wickets).toEqual([{ player: opener, runs: 4, wkts: 1, overs: '0.2' }]);
  });

  it('a run out can remove the non-striker and is not the bowler\'s wicket', () => {
    const inn = currentInnings(play(start, { runs_bat: 1, wicket: { type: 'run_out', player_out: partner } }));
    expect(inn).toMatchObject({ runs: 1, wkts: 1, striker: third, non_striker: opener });
    expect(inn.bowlers[0].wkts).toBe(0);
  });
});

describe('innings and result', () => {
  it('ends at 10 wickets', () => {
    const s = allOut(start);
    expect(s.innings).toHaveLength(2);
    expect(s.innings[0]).toMatchObject({ wkts: 10, legal_balls: 10 });
    expect(s.innings[0].batters).toHaveLength(11);
    expect(currentInnings(s).batting).toEqual(s.innings[0].bowling);
  });

  it('a wicket on the last ball of the innings brings nobody in', () => {
    const s = bowled(play(start, ...times(119, {})));
    expect(s.innings).toHaveLength(2);
    expect(s.innings[0].batters).toHaveLength(2);
  });

  it('ends at 20 overs', () => {
    expect(play(start, ...times(119, {})).innings).toHaveLength(1);
    expect(play(start, ...times(120, {})).innings).toHaveLength(2);
  });

  it('a chase ends as soon as the target is passed', () => {
    const chasing = allOut(play(start, { runs_bat: 4 }));
    const level = play(chasing, { runs_bat: 4 });
    expect(matchResult(level)).toBeNull();
    expect(scorecard(level)).toMatchObject({ target: 5, required_rate: 0.05 });
    const won = play(level, { extras: 1, extra_type: 'wd' });
    expect(matchResult(won)).toBe(`${second.name} won by 10 wickets`);
    expect(scorecard(won).required_rate).toBeNull();
    expect(() => play(won, {})).toThrow();
  });

  it('handles a defended total and a tie', () => {
    const chasing = allOut(play(start, { runs_bat: 1 }));
    expect(matchResult(allOut(chasing))).toBe(`${first.name} won by 1 run`);
    expect(matchResult(allOut(play(chasing, { runs_bat: 1 })))).toBe('Match tied');
  });
});

describe('applyBall', () => {
  it('does not change the state it was given', () => {
    const before = structuredClone(start);
    play(start, { runs_bat: 4 });
    expect(start).toEqual(before);
  });

  it('refuses the same ball twice when it does not fit the state', () => {
    const single = next(start, { runs_bat: 1 });
    expect(() => applyBall(applyBall(start, single), single)).toThrow(/does not follow/);
  });
});

describe('predictions', () => {
  it('knows which over is open to predict', () => {
    const after = (state: MatchState, outcome: Outcome = {}) => nextOver(next(state, outcome));
    expect(after(start)).toEqual({ innings: 1, over: 2 });
    expect(after(play(start, ...times(5, {})))).toEqual({ innings: 1, over: 2 });
    expect(after(play(start, ...times(6, {})))).toEqual({ innings: 1, over: 3 });
    expect(after(play(start, ...times(114, {})))).toEqual({ innings: 2, over: 1 });
    const nineDown = Array.from({ length: 9 }).reduce<MatchState>(bowled, start);
    expect(after(nineDown, { wicket: { type: 'bowled', player_out: currentInnings(nineDown).striker } })).toEqual({ innings: 2, over: 1 });
    expect(after(play(start, ...times(234, {})))).toBeNull();
  });

  it('puts runs in the right bucket', () => {
    expect([0, 5, 6, 10, 11, 36].map(bucketOf)).toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
  });

  it('scores exact 10, adjacent 3, far 0', () => {
    expect(scorePrediction('6-10', '6-10')).toBe(10);
    expect(scorePrediction('0-5', '6-10')).toBe(3);
    expect(scorePrediction('11+', '6-10')).toBe(3);
    expect(scorePrediction('0-5', '11+')).toBe(0);
    expect(scorePrediction('11+', '0-5')).toBe(0);
  });
});

/** A realistic random next ball. `rng` returns [0, 1), so a seeded one replays the same match. */
function nextBall(state: MatchState, rng: () => number): Ball {
  const inn = currentInnings(state);
  const out = (type: Wicket['type'], player_out = inn.striker): Outcome => ({ wicket: { type, player_out } });
  const tail = inn.batting.players.indexOf(inn.striker) >= 6 ? 2 : 1; // Bowlers get out twice as often.

  // Weights, about 8 runs an over and 6 wickets an innings.
  const outcomes: [number, Outcome][] = [
    [33, {}],
    [36, { runs_bat: 1 }],
    [7, { runs_bat: 2 }],
    [0.5, { runs_bat: 3 }],
    [11, { runs_bat: 4 }],
    [5, { runs_bat: 6 }],
    [3, { extras: 1, extra_type: 'wd' }],
    [0.2, { extras: 5, extra_type: 'wd' }],
    [0.4, { extras: 1, extra_type: 'nb' }],
    [0.1, { runs_bat: 4, extras: 1, extra_type: 'nb' }],
    [0.5, { extras: 1, extra_type: 'b' }],
    [1.2, { extras: 1, extra_type: 'lb' }],
    [2.6 * tail, out('caught')],
    [1.1 * tail, out('bowled')],
    [0.6 * tail, out('lbw')],
    [0.2 * tail, out('stumped')],
    [0.2, out('run_out')],
    [0.2, { ...out('run_out', inn.non_striker), runs_bat: 1 }],
  ];
  let pick = rng() * outcomes.reduce((sum, [weight]) => sum + weight, 0);
  const [, outcome] = outcomes.find(([weight]) => (pick -= weight) < 0) ?? outcomes[0];
  return next(state, outcome);
}

describe('whole simulated matches', () => {
  const simulate = (seed: number) => {
    const rng = seeded(seed);
    const balls: Ball[] = [];
    let state = start;
    while (!matchResult(state)) {
      const ball = nextBall(state, rng);
      state = applyBall(state, ball);
      const inn = state.innings[ball.innings - 1];
      expect([ball.score_runs, ball.score_wkts, ball.legal_balls]).toEqual([inn.runs, inn.wkts, inn.legal_balls]);
      balls.push(ball);
    }
    return { state, balls };
  };
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const matches = Array.from({ length: 100 }, (_, seed) => simulate(seed));

  it('totals equal the sum of the balls, batters and bowlers', () => {
    for (const { state, balls } of matches) {
      state.innings.forEach((inn, i) => {
        const own = balls.filter((b) => b.innings === i + 1);
        const { wd, nb, b, lb } = inn.extras;
        expect(sum(own.map((x) => x.runs_bat + x.extras))).toBe(inn.runs);
        expect(sum(inn.batters.map((x) => x.runs)) + wd + nb + b + lb).toBe(inn.runs);
        expect(sum(inn.bowlers.map((x) => x.runs)) + b + lb).toBe(inn.runs);
        expect(own.filter((x) => x.wicket)).toHaveLength(inn.wkts);
        expect(own.filter((x) => x.legal)).toHaveLength(inn.legal_balls);
        expect(Math.max(...inn.bowlers.map((x) => x.legal_balls))).toBeLessThanOrEqual(24);
      });
    }
  });

  it('gives realistic first-innings scores', () => {
    const average = (pick: (s: MatchState) => number) => sum(matches.map((m) => pick(m.state))) / matches.length;
    expect(average((s) => s.innings[0].runs)).toBeGreaterThan(130);
    expect(average((s) => s.innings[0].runs)).toBeLessThan(185);
    expect(average((s) => s.innings[0].wkts)).toBeGreaterThan(4);
    expect(average((s) => s.innings[0].wkts)).toBeLessThan(8);
  });

  it('replays the same match from the same seed', () => {
    expect(simulate(1).balls).toEqual(matches[1].balls);
  });
});
