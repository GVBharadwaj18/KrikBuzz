import type { View } from './live.js';

// The last match seen, for opening the app with no network. Every failure is ignored: it only means nothing is kept.

export type Saved = Pick<View, 'balls' | 'summaries'> & { match: NonNullable<View['match']> };

const result = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

async function store(mode: IDBTransactionMode) {
  const request = indexedDB.open('krikbuzz', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('match');
  return (await result(request)).transaction('match', mode).objectStore('match');
}

export const loadSaved = async (): Promise<Saved | undefined> => result((await store('readonly')).get('last')).catch(() => undefined);

export const save = async (match: Saved) => void (await store('readwrite')).put(match, 'last');
