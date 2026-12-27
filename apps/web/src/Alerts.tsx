import { useEffect, useState } from 'react';
import { api } from './api.js';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const subscription = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();

/** Switches wicket notifications on and off. Not shown where they cannot work, or the server has no keys. */
export function Alerts() {
  const [key, setKey] = useState<string | null>(null);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!supported) return;
    api<{ key: string | null }>('/api/push/key').then((r) => setKey(r.key), () => {});
    subscription().then((s) => setOn(!!s), () => {});
  }, []);
  if (!key) return null;

  async function toggle() {
    setBusy(true);
    setError('');
    try {
      const current = await subscription();
      if (current) {
        await current.unsubscribe(); // The server drops it when its next alert is refused.
        return setOn(false);
      }
      if ((await Notification.requestPermission()) !== 'granted') {
        return setError('Notifications are blocked for this site. Allow them in your browser settings.');
      }
      const ready = await navigator.serviceWorker.ready;
      const made = await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      try {
        const { endpoint, keys } = made.toJSON();
        await api('/api/push/subscribe', { body: { endpoint, keys }, retry: true });
      } catch (err) {
        await made.unsubscribe(); // Otherwise it would look switched on.
        throw err;
      }
      setOn(true);
    } catch (err) {
      setError(`Could not switch alerts on. ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="alerts">
      <button className="quiet" aria-pressed={on} disabled={busy} onClick={toggle}>
        {on ? 'Wicket alerts are on' : 'Alert me when a wicket falls'}
      </button>
      <p className="error" role="alert">{error}</p>
    </div>
  );
}
