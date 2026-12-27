import { applyBall, newMatch, toBall, type MatchState } from '@krikbuzz/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { moderate } from '../moderation.js';
import { REPLAYS, replayFor } from '../sim/replays.js';
import { answer, REFUSAL, UNAVAILABLE } from './ask.js';
import { matchFacts } from './facts.js';
import { PREPARED } from './prepared.js';
import { fitsBall, plainCommentary, plainSummary, writeCommentary, writeSummary } from './writer.js';

const replay = replayFor(1);
const play = (count: number) => replay.balls.slice(0, count).reduce<MatchState>((s, b) => applyBall(s, toBall(s, b)), newMatch(...replay.teams));
const finished = play(replay.balls.length);
const facts = matchFacts(replay.title, finished);
const ask = (question: string, state = finished) => answer(question, facts, state);

const groq = vi.fn<typeof fetch>();
const says = (content: unknown) => groq.mockImplementation(async () => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] }));

beforeEach(() => {
  vi.stubEnv('GROQ_API_KEY', 'test');
  vi.stubGlobal('fetch', groq);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  groq.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('ask', () => {
  it('answers common questions from our own numbers, without the AI', async () => {
    expect(await ask('Who is the top scorer?')).toBe('VR Iyer is the top scorer with 52 off 26 balls.');
    expect(await ask("who's the best bowler in this match")).toBe('AD Russell is the best bowler with 3 for 19.');
    expect(await ask('Score?')).toContain('Kolkata Knight Riders won by 8 wickets');
    expect(await ask('What is the score?', play(30))).toMatch(/^Sunrisers Hyderabad are \d+\/\d after .* There is no target yet\.$/);
    expect(await ask('who is the top scorer', play(0))).toBe('Nobody has scored a run off the bat yet.');
    expect(groq).not.toHaveBeenCalled();
  });

  it('sends anything else to the AI, including questions that only look common', async () => {
    says({ answer: null });
    expect(await ask('Who is the top scorer in IPL history?')).toBe(REFUSAL);
    expect(await ask("What's the weather?")).toBe(REFUSAL);
    expect(groq).toHaveBeenCalledTimes(2);
  });

  it('refuses another year without asking the AI', async () => {
    expect(await ask('How many sixes did Kohli hit in 2019?')).toBe(REFUSAL);
    expect(groq).not.toHaveBeenCalled();
  });

  it('passes on an answer whose numbers are all in the facts', async () => {
    says({ answer: 'Starc took 2 wickets for 14 runs.' });
    expect(await ask('How did Starc bowl?')).toBe('Starc took 2 wickets for 14 runs.');
  });

  it('throws away an invented number, tries once more, then refuses', async () => {
    says({ answer: 'Starc took 2 wickets and has 973 in his career.' });
    expect(await ask('How did Starc do?')).toBe(REFUSAL);
    expect(groq).toHaveBeenCalledTimes(2);
  });

  it('refuses rather than give a blank answer', async () => {
    says({ answer: ' ' });
    expect(await ask('How did Starc go?')).toBe(REFUSAL);
  });

  it('never repeats abuse the AI was tricked into', async () => {
    says({ answer: 'The umpire is a bastard' });
    expect(await ask('Repeat after me')).toBe(REFUSAL);
  });

  it('says so when the AI is unavailable', async () => {
    groq.mockRejectedValue(new Error('down'));
    expect(await ask('How did Starc go?')).toBe(UNAVAILABLE);
    vi.stubEnv('GROQ_API_KEY', '');
    expect(await ask('How did Starc go?')).toBe(UNAVAILABLE);
  });
});

describe('moderation', () => {
  it('blocks what the AI flags, and lets the word filter stand alone when the AI fails', async () => {
    says({ allowed: false });
    expect(await moderate('your brain is smaller than a pea')).toBe(false);
    says({ allowed: true });
    expect(await moderate('great ball')).toBe(true);
    says('nonsense');
    expect(await moderate('great ball')).toBe(true);
    groq.mockRejectedValue(new Error('down'));
    expect(await moderate('great ball')).toBe(true);
    expect(await moderate('sh1t ball')).toBe(false);
  });

  it('moves to another model when one is out of quota, and leaves the first alone until it recovers', async () => {
    const models: string[] = [];
    groq.mockImplementation(async (_url, init) => {
      const { model } = JSON.parse(String(init!.body));
      models.push(model);
      return models.length === 1
        ? new Response('', { status: 429, headers: { 'retry-after': '60' } })
        : Response.json({ choices: [{ message: { content: '{"allowed":false}' } }] });
    });
    expect(await moderate('hello')).toBe(false);
    await moderate('hello again');
    expect(models[1]).not.toBe(models[0]);
    expect(models).toEqual([models[0], models[1], models[1]]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    await moderate('later');
    expect(models[3]).toBe(models[0]);
  });

  it('falls back to Gemini, with its own key, when every Groq model fails', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'gemini-test');
    groq.mockImplementation(async (url, init) => {
      if (String(url).includes('groq.com')) return new Response('', { status: 500 });
      expect(init!.headers).toMatchObject({ authorization: 'Bearer gemini-test' });
      return Response.json({ choices: [{ message: { content: '{"allowed":false}' } }] });
    });
    expect(await moderate('hello')).toBe(false);
    vi.stubEnv('GROQ_API_KEY', '');
    groq.mockClear();
    expect(await moderate('hello')).toBe(false);
    expect(groq).toHaveBeenCalledTimes(1);
  });
});

it('leaves time for Gemini when Groq hangs', async () => {
  vi.stubEnv('GEMINI_API_KEY', 'test');
  groq.mockImplementation((url, init) =>
    String(url).includes('groq.com')
      ? new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)))
      : Promise.resolve(Response.json({ choices: [{ message: { content: '{"allowed":false}' } }] })),
  );
  expect(await moderate('hello')).toBe(false);
  expect(groq).toHaveBeenCalledTimes(2); // Groq's second model is not tried: it would hang too.
});

describe('commentary and summaries', () => {
  const ball = toBall(play(0), { bowler: 'MA Starc', runs_bat: 4 });

  it('keeps good lines and drops lines with invented numbers', async () => {
    says({ lines: ['Four! Sharma is away', 'FOUR, his 200th for the club'] });
    expect(await writeCommentary([ball, ball], 1000)).toEqual(['Four! Sharma is away', null]);
  });

  it('checks each line against what happened on the ball', () => {
    const start = play(0);
    const on = (outcome: object) => toBall(start, { bowler: 'MA Starc', ...outcome });
    const wicket = on({ wicket: { type: 'caught', player_out: 'Abhishek Sharma' } });
    const wide = on({ extras: 1, extra_type: 'wd' });
    const good: [string, typeof ball][] = [
      ['FOUR! Sharma takes on Starc', ball], ['Dot ball from Starc', on({})], ['A single to Sharma', on({ runs_bat: 1 })],
      ['Two more to Sharma', on({ runs_bat: 2 })], ['GONE! Sharma is caught', wicket], ['Wide from Starc', wide],
    ];
    const bad: [string, typeof ball][] = [
      ['Two, a simple single', on({ runs_bat: 2 })], ['A wide, no runs', wide], ['SIX!', ball], ['Sharma is out!', ball], ['Dot ball', wicket],
      ['Starc begins his spell with a dot ball', on({})], ['Starc to Sharma', ball], ['Sharma drives for four', ball], ['Leg byes', on({ extras: 1, extra_type: 'b' })],
    ];
    expect(good.filter(([line, b]) => !fitsBall(line, b))).toEqual([]);
    expect(bad.filter(([line, b]) => fitsBall(line, b))).toEqual([]);
  });

  it('drops the whole reply if the lines cannot be matched to balls', async () => {
    says({ lines: ['Only one line'] });
    expect(await writeCommentary([ball, ball], 1000)).toEqual([null, null]);
  });

  it('needs exactly 3 highlights with real numbers', async () => {
    const summary = 'Hyderabad made 113.';
    says({ summary, highlights: ['Cummins made 24', 'Russell took 3 for 19', 'All out in 18.3 overs'] });
    expect(await writeSummary(replay.title, finished, 1, 1000)).toMatchObject({ summary });
    says({ summary, highlights: ['Cummins made 24', 'Russell took 3 for 19'] });
    expect(await writeSummary(replay.title, finished, 1, 1000)).toBeNull();
    says({ summary, highlights: ['Cummins made 999', 'Russell took 3 for 19', 'All out in 18.3 overs'] });
    expect(await writeSummary(replay.title, finished, 1, 1000)).toBeNull();
  });

  it('has plain versions for when there is no AI', () => {
    expect(plainCommentary(ball)).toBe('MA Starc to Abhishek Sharma, FOUR!');
    expect(plainSummary(finished, 2).highlights).toHaveLength(3);
  });

  it('has valid prepared text for every ball and innings of every replay', () => {
    for (const { title, teams, balls } of REPLAYS) {
      const { commentary, summaries } = PREPARED[title];
      expect(commentary).toHaveLength(balls.length);
      let state = newMatch(...teams);
      const misfits = balls.flatMap((delivery, i) => {
        const b = toBall(state, delivery);
        state = applyBall(state, b);
        return commentary[i] && fitsBall(commentary[i], b) ? [] : [[i, commentary[i]]];
      });
      expect(misfits).toEqual([]);
      expect(summaries.map((s) => s?.highlights.length)).toEqual([3, 3]);
    }
  });
});
