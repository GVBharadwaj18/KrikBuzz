import { useState } from 'react';
import type { Session } from './Account.js';
import { api } from './api.js';

/** Match controls. Only a convenience: the server checks the role on every call. */
export function Admin({ url, paused, session }: { url: string; paused: boolean; session: Session }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(action: string) {
    setBusy(true);
    setError('');
    try {
      await api(`${url}/simulate`, { token: session.token, body: { action } });
    } catch (err) {
      setError(session.explain(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-label="Match controls">
      <h2>Match controls</h2>
      <div className="ideas">
        <button disabled={busy} onClick={() => run(paused ? 'resume' : 'pause')}>{paused ? 'Resume' : 'Pause'}</button>
        <button className="quiet" disabled={busy} onClick={() => run('next')}>Bowl next ball</button>
        <button className="quiet" disabled={busy} onClick={() => run('reset')}>Restart match</button>
      </div>
      <p className="hint">Only admins see this. A pause ends by itself after 5 minutes.</p>
      <p className="error" role="alert">{error}</p>
    </section>
  );
}
