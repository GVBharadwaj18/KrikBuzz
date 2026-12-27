import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from './api.js';

type User = { id: string; email: string; name: string; role: 'fan' | 'admin' };
type Saved = { token: string; user: User };
export type Session = ReturnType<typeof useSession>;

const KEY = 'krikbuzz-session';

function load(): Saved | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
}

export function useSession() {
  const [saved, setSaved] = useState(load);
  const dialog = useRef<HTMLDialogElement>(null);
  const save = (next: Saved | null) => {
    setSaved(next);
    try {
      if (next) localStorage.setItem(KEY, JSON.stringify(next));
      else localStorage.removeItem(KEY);
    } catch {
      // Storage is blocked: the login lasts until the page closes.
    }
  };
  return {
    user: saved?.user,
    token: saved?.token,
    dialog,
    save,
    ask: () => dialog.current?.showModal(),
    /** The words to show for a failed request. A login lasts 12 hours, so this may be the moment it ends. */
    explain(err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        save(null);
        return 'Your login has ended. Please log in again.';
      }
      return (err as Error).message;
    },
  };
}

export function Account({ session }: { session: Session }) {
  const { user, dialog, save, ask } = session;
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError('');
    try {
      save(await api<Saved>(`/api/auth/${joining ? 'signup' : 'login'}`, { body: Object.fromEntries(new FormData(form)) }));
      form.reset();
      dialog.current?.close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="account">
      {user ? (
        <>
          <span className="name">{user.name}</span>
          <button className="quiet" onClick={() => save(null)}>Log out</button>
        </>
      ) : (
        <button className="quiet" onClick={ask}>Log in</button>
      )}
      <dialog ref={dialog} aria-labelledby="account-title" onClose={() => setError('')}>
        <h2 id="account-title">{joining ? 'Create your account' : 'Log in'}</h2>
        <form onSubmit={submit}>
          {joining && <label>Name<input name="name" required maxLength={50} pattern=".*\S.*" autoComplete="nickname" /></label>}
          <label>Email<input name="email" type="email" required maxLength={254} autoComplete="email" /></label>
          <label>
            Password
            <input name="password" type="password" required minLength={joining ? 6 : 1} maxLength={72} autoComplete={joining ? 'new-password' : 'current-password'} />
          </label>
          {joining && <p className="hint">At least 6 characters. Your name shows in chat and on the leaderboard.</p>}
          <p className="error" role="alert">{error}</p>
          <button disabled={busy}>{joining ? 'Create account' : 'Log in'}</button>
        </form>
        <div className="row">
          <button className="quiet" onClick={() => { setJoining(!joining); setError(''); }}>
            {joining ? 'I have an account' : 'Create an account'}
          </button>
          <button className="quiet" onClick={() => dialog.current?.close()}>Cancel</button>
        </div>
      </dialog>
    </div>
  );
}
