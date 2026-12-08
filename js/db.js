// Minimal IndexedDB key/value store for cached TCGdex data (too large for localStorage).
const DB_NAME = 'pokemon-app';
const STORE = 'kv';
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const kvGet = (key) => tx('readonly', (s) => s.get(key));
export const kvSet = (key, value) => tx('readwrite', (s) => s.put(value, key));
export const kvDel = (key) => tx('readwrite', (s) => s.delete(key));
export const kvClear = () => tx('readwrite', (s) => s.clear());
