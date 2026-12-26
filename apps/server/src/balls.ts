import { oversString, runRate, type Ball } from '@krikbuzz/shared';

export type BallRow = Ball & { match_id: string; seq: number; cycle: number; commentary: string | null; created_at: Date };

export const scoreOf = (b: Pick<Ball, 'score_runs' | 'score_wkts' | 'legal_balls'>) => ({
  runs: b.score_runs,
  wkts: b.score_wkts,
  overs: oversString(b.legal_balls),
  runRate: runRate(b.score_runs, b.legal_balls),
});

/** The one public shape of a ball, the same over REST and WebSocket. */
export const ballMessage = ({ match_id, created_at, ...ball }: BallRow) => ({
  type: 'ball' as const,
  ...ball,
  score: scoreOf(ball),
  ts: created_at.toISOString(),
});
