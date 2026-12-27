const GROQ = { url: 'https://api.groq.com/openai/v1/chat/completions', key: 'GROQ_API_KEY' };
const GOOGLE = { url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', key: 'GEMINI_API_KEY' };

// Groq's free daily limit (100 requests) is per model, so each job starts on a different one and moves
// to the next when it runs out. Gemini is slower (0.6 to 4.5 s), so it comes last.
const FAST = 'qwen/qwen3.8-27b';
const SMALL = 'openai/gpt-oss-20b';
const LARGE = 'openai/gpt-oss-120b';
const GEMINI = 'gemini-3.5-flash-lite';
export const MODELS = {
  moderation: [FAST, SMALL, GEMINI],
  ask: [LARGE, SMALL, FAST, GEMINI],
  // Both are written ahead of time and kept, so quality matters more than speed.
  commentary: [LARGE, GEMINI],
  summary: [LARGE, GEMINI],
};

const restingUntil = new Map<string, number>();

type Request = { models: string[]; system: string; user: string; timeoutMs: number; temperature?: number };

/** The model's JSON reply, or null if there is no key, no quota, no answer in time or no valid JSON. */
export async function askAI({ models, system, user, timeoutMs, temperature = 0 }: Request): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let down: typeof GROQ | undefined;

  for (const model of models) {
    const provider = model === GEMINI ? GOOGLE : GROQ;
    const key = process.env[provider.key];
    if (!key || provider === down || (restingUntil.get(model) ?? 0) > Date.now()) continue;
    try {
      const res = await fetch(provider.url, {
        method: 'POST',
        // Half the time at most, so a provider that hangs leaves time for the other one.
        signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs / 2, deadline - Date.now()))),
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature,
          reasoning_effort: model === FAST ? 'none' : models === MODELS.summary ? 'medium' : 'low',
          max_completion_tokens: 3000,
          response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        }),
      });
      if (res.ok) return JSON.parse((await res.json()).choices[0].message.content);
      if (res.status === 429) restingUntil.set(model, Date.now() + Number(res.headers.get('retry-after') ?? 60) * 1000);
      else console.warn(`ai: ${model} answered ${res.status}`);
    } catch (err) {
      if (!(err instanceof SyntaxError)) down = provider; // Unreachable, so its other models are too.
      console.warn(`ai: ${model} failed: ${(err as Error).message}`);
    }
    if (Date.now() >= deadline) break;
  }
  return null;
}
