import { expect, it } from 'vitest';
import { moderate } from './moderation.js';

it.each([
  'what the fuck', 'FUCKING umpire', 'fuuuuck', 'f.u.c.k', 'f u c k this', 'f*ck', 'sh1t bowling', '$hit', 'fück', 'ｆｕｃｋ', 'fu\u200bck',
  'you bitches', 'a55hole', 'chutiya umpire', 'kill yourself', 'kill urself', 'KYS', "I'll kill you",
  'you are an idiot', 'You stupid umpire', "you're such a loser", 'u r pathetic', 'harami saala',
])('blocks %j', async (text) => {
  expect(await moderate(text)).toBe(false);
});

it.each([
  'What a shot!', '5 hits in a row', 'Kohli is on 55, a 4 5 5 finish', 'Pakistan next?', 'Scunthorpe CC', 'Cook c Cummins b Starc',
  'that was a killer yorker', 'this hit went miles', 'class assassin of an innings', 'Dhoni kills the chase', '***', '4 4 6 * 5', 'as sharp as ever',
  'बहुत बढ़िया', '🔥🔥🔥', 'brand new ball', 'random stat: 7/11',
  'what a stupid shot', 'you beauty!', 'useless wicket for bowlers', 'did you see that dumb run out',
])('allows %j', async (text) => {
  expect(await moderate(text)).toBe(true);
});
