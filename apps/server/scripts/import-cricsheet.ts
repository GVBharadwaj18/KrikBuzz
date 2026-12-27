// Converts Cricsheet JSON files into src/sim/finals.json.
// Usage: npx tsx apps/server/scripts/import-cricsheet.ts <match.json> [<match.json> …]
import { readFileSync, writeFileSync } from 'node:fs';
import { applyBall, currentInnings, matchResult, newMatch, toBall, type Delivery, type ExtraType, type Team, type Wicket } from '@krikbuzz/shared';
import type { Replay } from '../src/sim/replays.js';

const EXTRAS: Record<string, ExtraType> = { wides: 'wd', noballs: 'nb', byes: 'b', legbyes: 'lb' };
const WICKETS: Record<string, Wicket['type']> = {
  bowled: 'bowled', caught: 'caught', 'caught and bowled': 'caught', lbw: 'lbw', stumped: 'stumped', 'run out': 'run_out',
};

function known<T>(map: Record<string, T>, key: string): T {
  if (!(key in map)) throw new Error(`"${key}" is not supported by the engine`);
  return map[key];
}

function convert(file: string): Replay {
  const { info, innings } = JSON.parse(readFileSync(file, 'utf8'));
  const deliveries = innings.map((inn: any) => inn.overs.flatMap((over: any) => over.deliveries));

  // Batting order is the order they came in, then whoever did not bat.
  const teams = innings.map((inn: any, i: number): Team => ({
    name: inn.team,
    players: [...new Set<string>([...deliveries[i].flatMap((d: any) => [d.batter, d.non_striker]), ...info.players[inn.team]])],
  })) as [Team, Team];

  // Play it through the engine, so a match the rules cannot follow exactly is refused here and not live.
  let state = newMatch(...teams);
  const balls = deliveries.flat().map((d: any, i: number) => {
    const extras = Object.keys(d.extras ?? {});
    if (extras.length > 1 || d.wickets?.length > 1) throw new Error(`Ball ${i + 1}: two extras or wickets on one ball`);
    const ball: Delivery = { bowler: d.bowler };
    if (d.runs.batter) ball.runs_bat = d.runs.batter;
    if (extras[0]) Object.assign(ball, { extras: d.runs.extras, extra_type: known(EXTRAS, extras[0]) });
    if (d.wickets) {
      const [{ kind, player_out, fielders = [] }] = d.wickets;
      const names = kind === 'caught and bowled' ? [d.bowler] : fielders.map((f: any) => (f.substitute ? `sub (${f.name})` : f.name));
      ball.wicket = { type: known(WICKETS, kind), player_out, ...(names.length && { fielders: names }) };
    }
    const { striker, non_striker } = currentInnings(state);
    if (striker !== d.batter || non_striker !== d.non_striker) throw new Error(`Ball ${i + 1}: the engine has ${striker} on strike, not ${d.batter}`);
    state = applyBall(state, toBall(state, ball));
    return ball;
  });

  const [[unit, margin]] = Object.entries<number>(info.outcome.by);
  const expected = `${info.outcome.winner} won by ${margin} ${margin === 1 ? unit.slice(0, -1) : unit}`;
  if (matchResult(state) !== expected) throw new Error(`Result is "${matchResult(state)}", not "${expected}"`);
  console.log(`${file}: ${expected}`, state.innings.map((inn) => `${inn.batting.name} ${inn.runs}/${inn.wkts} (${inn.legal_balls} balls)`));

  return {
    title: `${teams[0].name} vs ${teams[1].name}, IPL ${info.dates[0].slice(0, 4)} ${info.event.stage}`,
    venue: info.venue.includes(info.city) ? info.venue : `${info.venue}, ${info.city}`,
    date: new Date(info.dates[0]).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
    toss: `${info.toss.winner} won the toss and chose to ${info.toss.decision}`,
    player_of_match: info.player_of_match.join(', '),
    teams,
    balls,
  };
}

writeFileSync(new URL('../src/sim/finals.json', import.meta.url), `${JSON.stringify(process.argv.slice(2).map(convert))}\n`);
