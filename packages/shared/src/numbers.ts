const WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
};

/** Every number in a text, in digits or words. "one" is left out: it is usually not a count ("no one"). */
export function numbersIn(text: string): number[] {
  const digits = text.match(/\d+(?:\.\d+)?/g) ?? [];
  const foreign = text.match(/[^\P{Nd}\d]/gu) ?? []; // Digits of other scripts: NaN, so they never count as known.
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return [...digits.map(Number), ...foreign.map(() => NaN), ...words.filter((word) => Object.hasOwn(WORDS, word)).map((word) => WORDS[word])];
}

/** The numbers in `text` that `facts` does not contain. AI output with any is thrown away. */
export function inventedNumbers(text: string, facts: string): number[] {
  const known = new Set(numbersIn(facts));
  return numbersIn(text).filter((n) => !known.has(n));
}
