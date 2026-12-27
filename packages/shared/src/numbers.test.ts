import { expect, it } from 'vitest';
import { inventedNumbers } from './index.js';

const facts = 'V Kohli 43 (35 balls), 4s: 3, 6s: 0, strike rate 122.86. RCB 190/9 in 20.0 overs, run rate 9.5';

it('accepts numbers from the facts, however they are written', () => {
  for (const text of ['Kohli made 43 off 35 balls', 'RCB finished on 190/9 in 20 overs at 9.50', 'three fours', 'no one else', 'RCB']) {
    expect(inventedNumbers(text, facts)).toEqual([]);
  }
});

it('finds invented numbers, in digits and in words', () => {
  expect(inventedNumbers('Kohli made 44 off 35', facts)).toEqual([44]);
  expect(inventedNumbers('at a rate of 9.55', facts)).toEqual([9.55]);
  expect(inventedNumbers('he hit seven sixes', facts)).toEqual([7]);
  expect(inventedNumbers('43* and 973 runs in 2016', facts)).toEqual([973, 2016]);
  for (const text of ['कोहली ने ९७३ रन बनाए', '٩٧٣', '９７３']) expect(inventedNumbers(text, facts)).not.toEqual([]);
});
