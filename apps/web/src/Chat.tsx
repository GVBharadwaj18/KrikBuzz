import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Session } from './Account.js';
import { api, ApiError } from './api.js';
import type { ChatMessage, Live } from './live.js';

export function Chat({ live, messages, session, shown }: { live: Live; messages: ChatMessage[] | null; session: Session; shown: boolean }) {
  const { token, user } = session;
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  // Follow new messages, unless the fan has scrolled up to read.
  useEffect(() => {
    if (atBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages, shown]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError('');
    setFailed(false);
    try {
      // Not repeated by itself: it could post twice.
      const { message } = await api<{ message: ChatMessage }>(`${live.url}/chat`, { token, body: { text } });
      atBottom.current = true;
      live.addChat([message]);
      setText('');
    } catch (err) {
      setError(session.explain(err));
      setFailed(err instanceof ApiError && (err.status === 0 || err.status >= 500));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel tinted" id="chat">
      <h2>Fan chat</h2>
      {messages === null && <p className="empty">Loading…</p>}
      {messages?.length === 0 && <p className="empty">Quiet in the stands. Say something.</p>}
      <div
        ref={list}
        className="chat"
        role="log"
        aria-label="Chat messages"
        tabIndex={0}
        onScroll={({ currentTarget: el }) => (atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40)}
      >
        <ol>
        {messages?.map((m) => (
          <li key={m.id} className={m.userId === user?.id ? 'me' : undefined}>
            <strong>{m.name}</strong> {m.text}
          </li>
        ))}
        </ol>
      </div>
      {token ? (
        <form className="line" onSubmit={send}>
          <label className="sr-only" htmlFor="chat-text">Your message</label>
          <input id="chat-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={280} placeholder="Say something" autoComplete="off" />
          <button disabled={busy || !text.trim()}>{busy ? 'Sending…' : failed ? 'Try again' : 'Send'}</button>
        </form>
      ) : (
        <button onClick={session.ask}>Log in to chat</button>
      )}
      <p className="error" role="alert">{error}</p>
    </section>
  );
}
