// Matched at the start of a word, so endings count too ("-ing", "-er"). Kept to words with no innocent
// or cricketing use. The LLM check in Phase 9 catches the abuse that uses none of them.
const STEMS = [
  'fuck', 'motherfuck', 'shit', 'bullshit', 'bitch', 'cunt', 'asshole', 'arsehole', 'bastard', 'dickhead', 'wanker', 'whore', 'slut',
  'nigger', 'nigga', 'faggot', 'retard',
  'bhenchod', 'behenchod', 'madarchod', 'chutiya', 'gandu', 'bhosdi', 'randi',
];
// Only as whole words: "Pakistan" and "Kys..." names are fine.
const WORDS = ['paki', 'pakis', 'kys'];
const PHRASES = [/\bkill (yo)?ur ?self\b/, /\b(i will|i'll|gonna) (kill|rape|murder) (yo)?u\b/];

const LOOKALIKES: Record<string, string> = { a: '[a@4*]', e: '[e3*]', i: '[i1!*]', o: '[o0*]', u: '[u*]', s: '[s$5]', t: '[t7]', c: '[c*]' };

function pattern(word: string, end: string) {
  const letters = [...word].map((letter) => `${LOOKALIKES[letter] ?? letter}+`);
  // "f.u-c_k" or "f u c k", but not a mix: "5 hit" must not read as a swear word.
  return `(?:${letters.join('[._-]*')}|${letters.join('\\s+')})${end}`;
}

const BLOCKED = new RegExp(
  `(?<![a-z0-9])(?:${[...STEMS.map((word) => pattern(word, '')), ...WORDS.map((word) => pattern(word, '(?![a-z0-9])'))].join('|')})`,
);

/** Whether a chat message may be posted. */
export async function moderate(text: string): Promise<boolean> {
  const plain = text.normalize('NFKD').replace(/[\u0300-\u036f\u200b-\u200d\ufeff]/g, '').replace(/’/g, "'").toLowerCase();
  return !BLOCKED.test(plain) && !PHRASES.some((phrase) => phrase.test(plain));
}
