// Pure T20 rules, shared by the simulator, server and client. No I/O, no clock.

const MAX_LEGAL = 120;
const MAX_WICKETS = 10;

/** `players` is in batting order. Names must be unique within a team. */
export type Team = { name: string; players: string[] };

export type ExtraType = 'wd' | 'nb' | 'b' | 'lb';
export type Wicket = { type: 'bowled' | 'caught' | 'lbw' | 'stumped' | 'run_out'; player_out: string; fielders?: string[] };

/** What happened. For wd and nb, `extras` includes the 1-run penalty. */
export type Outcome = { runs_bat?: number; extras?: number; extra_type?: ExtraType | null; wicket?: Wicket | null };

/** One delivery. Field names match the `balls` table. */
export type Ball = Required<Outcome> & {
  innings: number;
  /** 1-based: the first over is 1. */
  over: number;
  /** 1 to 6. A wide or no-ball shares its number with the ball that replaces it. */
  ball_in_over: number;
  legal: boolean;
  batter: string;
  non_striker: string;
  bowler: string;
  /** Innings totals after this ball. */
  score_runs: number;
  score_wkts: number;
  legal_balls: number;
};

export type Innings = {
  batting: Team;
  bowling: Team;
  runs: number;
  wkts: number;
  legal_balls: number;
  striker: string;
  non_striker: string;
  /** In the order they came in. */
  batters: { name: string; runs: number; balls: number; fours: number; sixes: number; out: Wicket['type'] | null; bowler: string | null; fielders?: string[] }[];
  bowlers: { name: string; legal_balls: number; runs: number; wkts: number }[];
  extras: Record<ExtraType, number>;
  fall_of_wickets: { player: string; runs: number; wkts: number; overs: string }[];
  partnership: { runs: number; balls: number };
};

/** The last innings is the current one. Innings 2 is added as soon as innings 1 ends. */
export type MatchState = { innings: Innings[] };

const newBatter = (name: string) => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null, bowler: null });

function newInnings(batting: Team, bowling: Team): Innings {
  const [striker, non_striker] = batting.players;
  return {
    batting, bowling, runs: 0, wkts: 0, legal_balls: 0, striker, non_striker,
    batters: [newBatter(striker), newBatter(non_striker)],
    bowlers: [],
    extras: { wd: 0, nb: 0, b: 0, lb: 0 },
    fall_of_wickets: [],
    partnership: { runs: 0, balls: 0 },
  };
}

export const newMatch = (first: Team, second: Team): MatchState => ({ innings: [newInnings(first, second)] });

export const currentInnings = (state: MatchState) => state.innings[state.innings.length - 1];

export const oversString = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

const per = (value: number, balls: number, unit: number) => (balls ? Math.round((value * unit * 100) / balls) / 100 : 0);

/** Runs per over, to 2 decimals. */
export const runRate = (runs: number, legalBalls: number) => per(runs, legalBalls, 6);

const allDone = (inn: Innings) => inn.wkts === MAX_WICKETS || inn.legal_balls === MAX_LEGAL;

/** null while the match is still on. */
export function matchResult({ innings: [first, second] }: MatchState): string | null {
  if (!second) return null;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (second.runs > first.runs) return `${second.batting.name} won by ${plural(MAX_WICKETS - second.wkts, 'wicket')}`;
  if (!allDone(second)) return null;
  if (second.runs === first.runs) return 'Match tied';
  return `${first.batting.name} won by ${plural(first.runs - second.runs, 'run')}`;
}

/** Returns the state after `ball`. Never changes the state passed in. */
export function applyBall(state: MatchState, ball: Ball): MatchState {
  const next = structuredClone(state);
  const inn = currentInnings(next);
  if (matchResult(next) || ball.innings !== next.innings.length || ball.batter !== inn.striker) {
    throw new Error(`Ball ${ball.innings}/${ball.over}.${ball.ball_in_over} does not follow the current state`);
  }

  const { runs_bat, extras, extra_type, wicket } = ball;
  const illegal = extra_type === 'wd' || extra_type === 'nb';
  const legal = illegal ? 0 : 1;
  const total = runs_bat + extras;

  inn.runs += total;
  inn.legal_balls += legal;
  inn.partnership.runs += total;
  inn.partnership.balls += legal;
  if (extra_type) inn.extras[extra_type] += extras;

  const batter = inn.batters.find((b) => b.name === inn.striker)!;
  batter.runs += runs_bat;
  if (extra_type !== 'wd') batter.balls += 1; // A no-ball counts as faced, a wide does not.
  if (runs_bat === 4) batter.fours += 1;
  if (runs_bat === 6) batter.sixes += 1;

  let bowler = inn.bowlers.find((b) => b.name === ball.bowler);
  if (!bowler) inn.bowlers.push((bowler = { name: ball.bowler, legal_balls: 0, runs: 0, wkts: 0 }));
  bowler.legal_balls += legal;
  bowler.runs += runs_bat + (illegal ? extras : 0); // Byes and leg byes are not the bowler's fault.

  const swapEnds = () => ([inn.striker, inn.non_striker] = [inn.non_striker, inn.striker]);
  if ((total - (illegal ? 1 : 0)) % 2 === 1) swapEnds(); // The penalty run is not run.

  if (wicket) {
    const credited = wicket.type !== 'run_out';
    inn.wkts += 1;
    if (credited) bowler.wkts += 1;
    const out = inn.batters.find((b) => b.name === wicket.player_out)!;
    out.out = wicket.type;
    out.bowler = credited ? ball.bowler : null;
    out.fielders = wicket.fielders;
    inn.fall_of_wickets.push({ player: out.name, runs: inn.runs, wkts: inn.wkts, overs: oversString(inn.legal_balls) });
    inn.partnership = { runs: 0, balls: 0 };
    if (!allDone(inn)) {
      const incoming = inn.batting.players[inn.batters.length];
      inn.batters.push(newBatter(incoming));
      if (inn.striker === out.name) inn.striker = incoming;
      else inn.non_striker = incoming;
    }
  }

  if (legal && inn.legal_balls % 6 === 0) swapEnds();
  if (next.innings.length === 1 && allDone(inn)) next.innings.push(newInnings(inn.bowling, inn.batting));
  return next;
}

export type Delivery = Outcome & { bowler: string };

/** Turns a delivery into the full next ball for this state. */
export function toBall(state: MatchState, { bowler, runs_bat = 0, extras = 0, extra_type = null, wicket = null }: Delivery): Ball {
  const inn = currentInnings(state);
  const legal = extra_type !== 'wd' && extra_type !== 'nb';
  return {
    innings: state.innings.length,
    over: Math.floor(inn.legal_balls / 6) + 1,
    ball_in_over: (inn.legal_balls % 6) + 1,
    legal,
    batter: inn.striker,
    non_striker: inn.non_striker,
    bowler, runs_bat, extras, extra_type, wicket,
    score_runs: inn.runs + runs_bat + extras,
    score_wkts: inn.wkts + (wicket ? 1 : 0),
    legal_balls: inn.legal_balls + (legal ? 1 : 0),
  };
}

/** As a scorecard prints it: "c Russell b Starc". Balls saved by an older version have no fielders. */
export function dismissal(type: Wicket['type'], bowler: string | null, fielders: string[] = []) {
  if (type === 'run_out') return fielders.length ? `run out (${fielders.join('/')})` : 'run out';
  if (type === 'bowled') return `b ${bowler}`;
  if (type === 'lbw') return `lbw b ${bowler}`;
  if (!fielders.length) return `${type} b ${bowler}`;
  if (fielders[0] === bowler) return `c & b ${bowler}`;
  return `${type === 'caught' ? 'c' : 'st'} ${fielders[0]} b ${bowler}`;
}

/** The landmark reached on each ball of one match, or null. In step with `balls`. */
export function milestones(balls: Ball[]): (string | null)[] {
  const batters = new Map<string, { runs: number; balls: number }>();
  const bowlers = new Map<string, { wkts: number; inARow: number }>();
  return balls.map(({ innings, batter, bowler, runs_bat, extra_type, wicket }) => {
    const reached: string[] = [];
    const bat = batters.get(`${innings} ${batter}`) ?? { runs: 0, balls: 0 };
    batters.set(`${innings} ${batter}`, bat);
    const before = Math.floor(bat.runs / 50);
    bat.runs += runs_bat;
    if (extra_type !== 'wd') bat.balls += 1;
    const now = Math.floor(bat.runs / 50);
    if (now > before) reached.push(`${now === 1 ? 'Fifty' : now === 2 ? 'Hundred' : `${now * 50} runs`} for ${batter}, off ${bat.balls} balls`);

    const bowl = bowlers.get(`${innings} ${bowler}`) ?? { wkts: 0, inARow: 0 };
    bowlers.set(`${innings} ${bowler}`, bowl);
    if (wicket && wicket.type !== 'run_out') {
      bowl.wkts += 1;
      bowl.inARow += 1;
      if (bowl.inARow === 3) reached.push(`Hat-trick for ${bowler}`);
      if (bowl.wkts === 5) reached.push(`Five wickets for ${bowler}`);
    } else bowl.inARow = 0;
    return reached.join('. ') || null;
  });
}

/** Display-ready card. Every number is computed here, never by the LLM. */
export function scorecard(state: MatchState) {
  const [first, second] = state.innings;
  const target = second ? first.runs + 1 : null;
  const result = matchResult(state);
  return {
    innings: state.innings.map((inn) => ({
      team: inn.batting.name,
      runs: inn.runs,
      wkts: inn.wkts,
      overs: oversString(inn.legal_balls),
      run_rate: runRate(inn.runs, inn.legal_balls),
      striker: inn.striker,
      non_striker: inn.non_striker,
      batting: inn.batters.map((b) => ({ ...b, strike_rate: per(b.runs, b.balls, 100) })),
      bowling: inn.bowlers.map(({ legal_balls, ...b }) => ({ ...b, overs: oversString(legal_balls), economy: runRate(b.runs, legal_balls) })),
      extras: { ...inn.extras, total: inn.extras.wd + inn.extras.nb + inn.extras.b + inn.extras.lb },
      fall_of_wickets: inn.fall_of_wickets,
      partnership: inn.partnership,
    })),
    target,
    /** The first innings total at this run rate. null in the powerplay, when it would be a wild guess. */
    projected: !second && first.legal_balls >= 36 ? Math.round((first.runs * MAX_LEGAL) / first.legal_balls) : null,
    /** Overs 1 to 6: only two fielders may stand far out. */
    powerplay: !result && currentInnings(state).legal_balls < 36,
    required_rate: target && !result ? runRate(target - second.runs, MAX_LEGAL - second.legal_balls) : null,
    result,
  };
}

/** The next over to be bowled that has not begun, which is the one to predict. null in the last over of innings 2. */
export function nextOver(ball: Ball): { innings: number; over: number } | null {
  if (ball.over < 20 && ball.score_wkts < MAX_WICKETS) return { innings: ball.innings, over: ball.over + 1 };
  return ball.innings === 1 ? { innings: 2, over: 1 } : null;
}

/** Lowest to highest: scorePrediction relies on neighbours being adjacent. */
export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export const bucketOf = (runs: number): Bucket => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

export const scorePrediction = (predicted: Bucket, actual: Bucket) =>
  [10, 3, 0][Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual))];
