import type { Ball, Bucket } from '@krikbuzz/shared';
import type { CSSProperties } from 'react';
import type { Prediction } from './Predict.js';
import { kitOf } from './teams.js';

const OVERS = Array.from({ length: 20 }, (_, i) => i + 1);

type Over = { runs: number; wkts: number };

/** What happened in each over of an innings: the first over is at 0. */
export function oversOf(balls: Ball[], innings: number): Over[] {
  const overs: Over[] = [];
  for (const b of balls) {
    if (b.innings !== innings) continue;
    const over = (overs[b.over - 1] ??= { runs: 0, wkts: 0 });
    over.runs += b.runs_bat + b.extras;
    if (b.wicket) over.wkts += 1;
  }
  return overs;
}

/**
 * The innings as cricket draws it: a bar of runs for every over. The lines are the edges of the three
 * prediction buckets, so a fan sees the bar grow into their pick or miss it.
 */
export function Skyline({ balls, innings, picks, firstTeam }: { balls: Ball[]; innings: number; picks: Prediction[]; firstTeam: string }) {
  const overs = oversOf(balls, innings);
  const before = innings === 2 ? oversOf(balls, 1) : [];
  const top = Math.max(15, ...[...overs, ...before].map((o) => o.runs + 2));
  const percent = (runs: number) => `${(runs / top) * 100}%`;
  const bands: Record<Bucket, [number, number]> = { '0-5': [0, 5.5], '6-10': [5.5, 10.5], '11+': [10.5, top] };
  const mine = picks.filter((p) => p.innings === innings);

  return (
    <figure className="skyline">
      <div
        className="plot"
        role="img"
        aria-label={overs.length ? `Runs in each over so far: ${overs.map((o) => o.runs + (o.wkts ? ` with ${o.wkts} out` : '')).join(', ')}` : 'Runs in each over. None bowled yet.'}
      >
        <span className="edge" style={{ bottom: percent(5.5) }}>6</span>
        <span className="edge" style={{ bottom: percent(10.5) }}>11</span>
        {OVERS.map((over) => {
          const { runs = 0, wkts = 0 } = overs[over - 1] ?? {};
          const pick = mine.find((p) => p.over === over);
          const band = pick && bands[pick.bucket];
          return (
            <span key={over} className={over === overs.length ? 'slot now' : 'slot'}>
              {band && <span className="pick" style={{ bottom: percent(band[0]), height: percent(band[1] - band[0]) }} />}
              {before[over - 1] && <span className="before" style={{ height: percent(before[over - 1].runs) }} />}
              <span className="bar" style={{ height: percent(runs) }} />
              {over <= overs.length && (
                <span className="cap" style={{ bottom: percent(runs) } as CSSProperties}>
                  {Array.from({ length: wkts }, (_, i) => <i key={i} />)}
                  <b>{runs}</b>
                </span>
              )}
            </span>
          );
        })}
      </div>
      <div className="axis" aria-hidden="true">{OVERS.map((over) => <span key={over}>{over === 1 || over % 5 === 0 ? over : ''}</span>)}</div>
      <figcaption>
        Runs in each over. <span className="key"><i /> wicket</span>
        {innings === 2 && <span className="key"><span className="before" /> {kitOf(firstTeam).short}</span>}
        {mine.length > 0 && <span className="key"><span className="pick" /> your pick</span>}
      </figcaption>
    </figure>
  );
}
