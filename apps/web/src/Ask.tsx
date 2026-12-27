import { useState, type FormEvent } from 'react';
import { api } from './api.js';

const IDEAS = ['Who is the top scorer?', 'Who is the best bowler?', 'How many extras so far?'];

export function Ask({ url }: { url: string }) {
  const [question, setQuestion] = useState('');
  const [asked, setAsked] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function ask(text: string) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setAsked(text);
    setAnswer('');
    setError('');
    try {
      // Asking changes nothing, so it is safe to repeat. The AI may take two tries of 6 seconds.
      setAnswer((await api<{ answer: string }>(`${url}/ask`, { body: { question: text }, retry: true, timeoutMs: 20_000 })).answer);
      setQuestion('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" id="ask">
      <h2>Ask the match</h2>
      <form className="line" onSubmit={(event: FormEvent) => { event.preventDefault(); void ask(question); }}>
        <label className="sr-only" htmlFor="question">Your question about this match</label>
        <input id="question" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300} placeholder="Ask about this match" autoComplete="off" />
        <button disabled={busy || !question.trim()}>Ask</button>
      </form>
      <div className="ideas">
        {IDEAS.map((idea) => <button key={idea} className="quiet" disabled={busy} onClick={() => ask(idea)}>{idea}</button>)}
      </div>
      <div className="answer" role="status">
        {asked && !error && <p className="who">{asked}</p>}
        {busy ? <p className="empty">Checking the scorebook…</p> : answer && <p>{answer}</p>}
      </div>
      <p className="error" role="alert">{error}</p>
    </section>
  );
}
