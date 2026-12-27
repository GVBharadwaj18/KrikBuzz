import { inventedNumbers, scorecard, type Ball, type MatchState } from '@krikbuzz/shared';
import { isClean } from '../moderation.js';
import { matchFacts } from './facts.js';
import { askAI, MODELS } from './llm.js';

export type Summary = { summary: string; highlights: string[] };

const isLine = (line: unknown, facts: string, maxLength: number): line is string =>
  typeof line === 'string' && line.trim() !== '' && line.length <= maxLength && !inventedNumbers(line, facts).length && isClean(line);

// One ball's facts do not say how it was played, or anything about the innings so far, so a line that does has made it up.
const GUESSES = /\b(defen[ds]|block|driv|drove|cuts?\b|cutting|pull|punch|nudg|flick|sweep|swept|edg(e|ing)|scoop|loft|glanc|push|hook|guid|prod|tap|scrap|leav|lets? it|through to|cover|mid-?(on|off|wicket)|long-?(on|off)|point\b|slip|gully|keeper|stumps?\b|crowd|yorker|bouncer|full toss|swing|spin|short ball|ducks?\b|behind|chas(e|ing)|target|century|fifty|milestone|hat-?trick|record|first|last\b|final|partnership|opener|tail|captain|streak|in a row|spell|off the mark|start(s|ed)?\b|begins?\b|ends?\b|finish|own catch|into the (stands|gap)|the deep|outfield|over the turf|(the|this) over\b|new bowler|opens|account|['’]s bowler)/i;

const EXTRAS = { wd: 'wide', nb: 'no-ball', b: 'byes', lb: 'leg byes' };

// What a line can claim happened, and whether that is true of a ball.
const CLAIMS: [RegExp, (b: Ball) => boolean][] = [
  [/\b(dots?|no runs?|scoreless|nothing|quiet|goes? without|zero)\b/i, (b) => b.runs_bat + b.extras === 0 && !b.wicket],
  [/\b(singles?|one run|a run\b(?! out))/i, (b) => b.runs_bat === 1],
  [/\b(two|twos|couple|brace|double)\b/i, (b) => b.runs_bat === 2 || (b.extras === 2 && b.extra_type !== 'nb')],
  [/\b(three|threes)\b/i, (b) => b.runs_bat === 3 || b.extras === 3],
  [/\b(four|fours|boundary|boundaries)\b/i, (b) => b.runs_bat === 4 || b.extras === 4],
  [/\b(six|sixes|maximum)\b/i, (b) => b.runs_bat === 6],
  [/\bwides?\b/i, (b) => b.extra_type === 'wd'],
  [/\bno[- ]ball\b/i, (b) => b.extra_type === 'nb'],
  [/\bleg[- ]byes?\b/i, (b) => b.extra_type === 'lb'],
  [/(?<!leg[- ])\bbyes?\b/i, (b) => b.extra_type === 'b'],
  [/\b(gone|wicket|out|caught|bowled|lbw|stumped|dismiss\w*|departs?|falls?|strikes)\b/i, (b) => b.wicket !== null],
];

/** Says what happened, and nothing that did not. Digits are the score, which the number check covers. */
export function fitsBall(line: string, ball: Ball) {
  const claims = CLAIMS.filter(([words]) => words.test(line));
  return claims.length > 0 && claims.every(([, isTrue]) => isTrue(ball)) && (!ball.wicket || claims.some(([words]) => words.test('wicket'))) && !GUESSES.test(line);
}

const ballFacts = (b: Ball) => ({
  batter: b.batter,
  bowler: b.bowler,
  runs_off_the_bat: b.runs_bat,
  ...(b.extra_type && { extras: `${b.extras} ${EXTRAS[b.extra_type]}` }),
  ...(b.wicket && { wicket: `${b.wicket.player_out} ${b.wicket.type.replace('_', ' ')}`, score_now: `${b.score_runs}/${b.score_wkts}` }),
});

const COMMENTARY_PROMPT = `You are a lively cricket commentator. For each ball in the JSON array write one line of commentary.
Rules:
- 6 to 18 words a line. Sound like live TV: excited for fours, sixes and wickets, calm for dot balls and singles.
- Name the bowler or the batter, or both, by surname. Never start two lines in a row the same way, and vary how you describe dot balls.
- Use only the facts given for that ball. You did not see it: never say how the ball was bowled or played (no drives, defends, blocks, nudges, edges), where it went, or anything about fielders or the crowd.
- Every line must say what happened: dot ball, single, two, FOUR, SIX, wide, no-ball, byes, leg byes or the wicket. Nothing that contradicts it.
- No statistics, records or history, and nothing about earlier balls, the over, a spell, starting or finishing, ducks, partnerships, the target or the chase.
- Talk about the contest between bowler and batter: patience, nerve, pressure, relief, frustration, confidence. Word every line differently, as a full sentence, and do not just label the ball.
Tone (do not reuse these words): "Starc wins that little battle, a dot ball to Head." "Head has found a FOUR, and Starc will not enjoy that!" "Markram has to go, caught, and Russell is delighted!"
Reply with JSON {"lines": [one string per ball, in the same order]}.`;

/** One line per ball, null where the AI gave none or used a number that is not in that ball's facts. */
export async function writeCommentary(balls: Ball[], timeoutMs: number): Promise<(string | null)[]> {
  const facts = balls.map(ballFacts);
  const reply = await askAI({ models: MODELS.commentary, system: COMMENTARY_PROMPT, user: JSON.stringify(facts), timeoutMs, temperature: 0.6 });
  // A reply with a line missing could put every later line on the wrong ball.
  if (!Array.isArray(reply?.lines) || reply.lines.length !== balls.length) return balls.map(() => null);
  return facts.map((ball, i) => (isLine(reply.lines[i], JSON.stringify(ball), 160) && fitsBall(reply.lines[i], balls[i]) ? reply.lines[i].trim() : null));
}

/** Used when there is no AI line. */
export function plainCommentary(b: Ball): string {
  const who = `${b.bowler} to ${b.batter}`;
  if (b.wicket) return `OUT! ${b.wicket.player_out}, ${b.wicket.type.replace('_', ' ')}. ${b.score_runs}/${b.score_wkts}.`;
  if (b.extra_type) return `${who}, ${b.extras} ${EXTRAS[b.extra_type]}${b.runs_bat ? ` and ${b.runs_bat} off the bat` : ''}.`;
  if (b.runs_bat === 4 || b.runs_bat === 6) return `${who}, ${b.runs_bat === 4 ? 'FOUR' : 'SIX'}!`;
  return `${who}, ${b.runs_bat === 0 ? 'no run' : `${b.runs_bat} run${b.runs_bat === 1 ? '' : 's'}`}.`;
}

const summaryPrompt = (innings: number) => `Summarise innings ${innings} of this cricket match for fans, using only the FACTS.
Never work out a new number: use only numbers written in the FACTS. Add nothing from memory about the players or the real match.
Cover who scored the runs, who took the wickets and the result or target. Say "bowled out" or "all out" only if the FACTS say ALL OUT. If a team has not started batting, say only what they need. "Fall of wickets" gives the team's score, not the batter's.
Reply with JSON {"summary": "2 or 3 sentences", "highlights": [exactly 3 short strings]}.`;

/** null if the AI gave no usable summary. `state` is the match as it stood when that innings ended. */
export async function writeSummary(title: string, state: MatchState, innings: number, timeoutMs: number): Promise<Summary | null> {
  const facts = matchFacts(title, state);
  const reply = await askAI({ models: MODELS.summary, system: summaryPrompt(innings), user: `FACTS:\n${facts}`, timeoutMs });
  const { summary, highlights } = reply ?? {};
  if (!isLine(summary, facts, 600) || !Array.isArray(highlights) || highlights.length !== 3) return null;
  return highlights.every((line) => isLine(line, facts, 200)) ? { summary, highlights } : null;
}

export function plainSummary(state: MatchState, innings: number): Summary {
  const { innings: all, result } = scorecard(state);
  const inn = all[innings - 1];
  const bat = inn.batting.reduce((best, b) => (b.runs > best.runs ? b : best));
  const bowl = inn.bowling.reduce((best, b) => (b.wkts > best.wkts || (b.wkts === best.wkts && b.runs < best.runs) ? b : best));
  return {
    summary: `${inn.team} made ${inn.runs}/${inn.wkts} in ${inn.overs} overs.${result ? ` ${result}.` : ''}`,
    highlights: [
      `${bat.name} top-scored with ${bat.runs} off ${bat.balls} balls`,
      `${bowl.name} took ${bowl.wkts} for ${bowl.runs}`,
      `${inn.extras.total} extras, at ${inn.run_rate} runs an over`,
    ],
  };
}
