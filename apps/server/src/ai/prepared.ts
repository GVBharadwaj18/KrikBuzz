import { existsSync, readFileSync } from 'node:fs';
import type { Summary } from './writer.js';

/** AI text for one replay: a line per ball and a summary per innings. null means not written yet. */
export type Prepared = { commentary: (string | null)[]; summaries: (Summary | null)[] };

export const PREPARED_FILE = new URL('../sim/ai-text.json', import.meta.url);

// The matches are replays, so the AI text for them is written once, by scripts/prepare-ai.ts, and not
// again for every ball of every cycle. By match title.
export const PREPARED: Record<string, Prepared> = existsSync(PREPARED_FILE) ? JSON.parse(readFileSync(PREPARED_FILE, 'utf8')) : {};
