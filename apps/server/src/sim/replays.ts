import { readFileSync } from 'node:fs';
import type { Delivery, Team } from '@krikbuzz/shared';

/** A real match, ball by ball. `teams[0]` bats first. */
export type Replay = { title: string; venue: string; date: string; toss: string; player_of_match: string; teams: [Team, Team]; balls: Delivery[] };

// Real IPL finals from Cricsheet (https://cricsheet.org, ODC-By 1.0). Made by scripts/import-cricsheet.ts.
export const REPLAYS: Replay[] = JSON.parse(readFileSync(new URL('./finals.json', import.meta.url), 'utf8'));

/** Cycle 1 plays the first match, and so on, then round again. */
export const replayFor = (cycle: number) => REPLAYS[(cycle - 1) % REPLAYS.length];
