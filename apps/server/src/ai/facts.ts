import { scorecard, type MatchState } from '@krikbuzz/shared';

/** Everything the AI may say about a match, worked out by our own code. Also what its answers are checked against. */
export function matchFacts(title: string, state: MatchState, overs: { innings: number; over: number; runs: number }[] = []) {
  const { innings, target, required_rate, result } = scorecard(state);
  const lines = [title];
  innings.forEach((inn, i) => {
    const { bowling, legal_balls } = state.innings[i];
    if (i === 1 && !inn.bowling.length) {
      lines.push(`Innings 2: ${inn.team} have not started batting yet.`);
      return;
    }
    const ending =
      inn.wkts === 10 ? 'ALL OUT, innings over' : legal_balls === 120 ? 'NOT all out, innings over because the 20 overs were used up' : result ? 'innings over because they reached the target' : 'still batting';
    lines.push(
      `Innings ${i + 1}: ${inn.team} batted ${i ? 'second, chasing' : 'first'} against ${bowling.name} and made ${inn.runs}/${inn.wkts} in ${inn.overs} overs (${ending}), run rate ${inn.run_rate}`,
      `Batting: ${inn.batting
        .map((b) => `${b.name} ${b.runs} off ${b.balls} balls (4s: ${b.fours}, 6s: ${b.sixes}, strike rate ${b.strike_rate}) ${b.out ? `out ${b.out.replace('_', ' ')}${b.fielders ? ` by ${b.fielders.join(' and ')}` : ''}${b.bowler ? ` bowler ${b.bowler}` : ''}` : 'not out'}`)
        .join('; ')}`,
      `Bowling for ${bowling.name}: ${inn.bowling.map((b) => `${b.name} ${b.wkts} wickets for ${b.runs} runs in ${b.overs} overs (economy ${b.economy})`).join('; ')}`,
      `Extras: ${inn.extras.total} (wides ${inn.extras.wd}, no-balls ${inn.extras.nb}, byes ${inn.extras.b}, leg byes ${inn.extras.lb})`,
      `Fall of wickets (team score when each fell): ${inn.fall_of_wickets.map((f) => `${f.runs}/${f.wkts} ${f.player} (${f.overs} overs)`).join('; ')}`,
      `Runs in each over so far: ${overs.filter((o) => o.innings === i + 1).map((o) => `over ${o.over}: ${o.runs}`).join(', ')}`,
    );
  });
  const now = innings[innings.length - 1];
  if (result) lines.push(`Result: ${result}`);
  else {
    if (now.bowling.length) lines.push(`Batting now: ${now.striker} (on strike) and ${now.non_striker}, partnership ${now.partnership.runs} runs off ${now.partnership.balls} balls`);
    if (target) {
      const { runs, legal_balls } = state.innings[1];
      lines.push(`Target ${target}: ${now.team} need to win: ${target - runs} runs from ${120 - legal_balls} balls, required rate ${required_rate}`);
    }
  }
  return lines.join('\n');
}
