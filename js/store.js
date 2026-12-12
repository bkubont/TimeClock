// The whole record set lives in one IndexedDB value. Every change is read-modify-write
// inside a single transaction, so two open tabs cannot both start a timer.
import { emptyState } from './core.js';

let dbPromise;
const open = () =>
  (dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('jobsite-time', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));

async function transact(mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', mode, { durability: 'strict' });
    const store = tx.objectStore('kv');
    const req = store.get('state');
    let result;
    let failure;
    req.onsuccess = () => {
      const state = req.result ?? emptyState();
      try {
        result = work(state);
        if (mode === 'readwrite') store.put(state, 'state');
      } catch (e) {
        failure = e;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () => reject(failure ?? tx.error ?? new Error('Could not save on this device.'));
  });
}

export const load = () => transact('readonly', (state) => state);

/** `change` must be synchronous. Resolves with the new state and the change's return value. */
export const update = (change) =>
  transact('readwrite', (state) => {
    const value = change(state);
    return { state, value };
  });
