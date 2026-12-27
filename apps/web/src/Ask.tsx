import { useRef, useState, type FormEvent } from 'react';
import { api } from './api.js';

const IDEAS = ['Who is the top scorer?', 'Who is the best bowler?', 'How many extras so far?'];

// Chrome, Edge and Safari have it, mostly under the old name. Firefox does not, so it gets no button.
const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

const VOICE_ERRORS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked. Allow it in your browser settings.',
  'no-speech': 'I did not hear a question. Try again.',
  aborted: '',
};

function speak(text: string) {
  window.speechSynthesis?.cancel();
  window.speechSynthesis?.speak(new SpeechSynthesisUtterance(text));
}

export function Ask({ url }: { url: string }) {
  const [question, setQuestion] = useState('');
  const [asked, setAsked] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [listening, setListening] = useState(false);
  const recognition = useRef<any>(null);

  function listen() {
    if (listening) return recognition.current.stop();
    window.speechSynthesis?.cancel();
    const heard = (recognition.current = new Recognition());
    heard.lang = 'en-IN';
    heard.onresult = (event: any) => {
      const text: string = event.results[0][0].transcript;
      setQuestion(text);
      void ask(text, true);
    };
    heard.onerror = (event: any) => setError(VOICE_ERRORS[event.error] ?? 'Voice is not working here. Please type your question.');
    heard.onend = () => setListening(false);
    setError('');
    setListening(true);
    heard.start();
  }

  /** An answer to a spoken question is read out too. */
  async function ask(text: string, aloud = false) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setAsked(text);
    setAnswer('');
    setError('');
    try {
      // Asking changes nothing, so it is safe to repeat. The AI may take two tries of 6 seconds.
      const { answer } = await api<{ answer: string }>(`${url}/ask`, { body: { question: text }, retry: true, timeoutMs: 20_000 });
      setAnswer(answer);
      if (aloud) speak(answer);
      setQuestion('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel tinted" id="ask">
      <h2>Ask the match</h2>
      <form className="line" onSubmit={(event: FormEvent) => { event.preventDefault(); void ask(question); }}>
        <label className="sr-only" htmlFor="question">Your question about this match</label>
        <input id="question" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300} placeholder="Ask a question" autoComplete="off" />
        {Recognition && (
          <button type="button" className="quiet" aria-pressed={listening} disabled={busy} onClick={listen}>
            {listening ? 'Listening…' : 'Speak'}
          </button>
        )}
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
