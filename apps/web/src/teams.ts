import type { CSSProperties } from 'react';

type Kit = { short: string; ground: string; ink: string; accent: string };

// Close to each side's kit. Ink and accent are checked for contrast on the ground: 4.5 to 1 or better.
const KITS: Record<string, Kit> = {
  'Sunrisers Hyderabad': { short: 'SRH', ground: '#f47a24', ink: '#1b0e04', accent: '#5a1a00' },
  'Kolkata Knight Riders': { short: 'KKR', ground: '#35195e', ink: '#ffffff', accent: '#f5c542' },
  'Royal Challengers Bengaluru': { short: 'RCB', ground: '#a80f1d', ink: '#ffffff', accent: '#ffc94d' },
  'Punjab Kings': { short: 'PBKS', ground: '#dde1e6', ink: '#1c1f26', accent: '#b81430' },
  'Gujarat Titans': { short: 'GT', ground: '#12213b', ink: '#ffffff', accent: '#7cc4f5' },
};

export const kitOf = (team: string): Kit => KITS[team] ?? { short: team, ground: '#1d3b36', ink: '#ffffff', accent: '#9adbc0' };

/** Paints everything inside in the team's colours. */
export const kitStyle = (team: string) => {
  const { ground, ink, accent } = kitOf(team);
  return { '--ground': ground, '--on-ground': ink, '--accent': accent } as CSSProperties;
};
