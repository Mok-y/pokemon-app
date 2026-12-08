// Sync controller: when to sync, status reporting, token storage. The GitHub work is in sync-core.js.
//
// Offline queue: every local edit sets the store's dirty flag (kept in localStorage), so edits made
// with no signal, or before closing the app, are uploaded on the next successful sync. Because the
// whole collection is merged per card and per variant, a queue of individual operations isn't needed.
import * as store from './store.js';
import { syncOnce, checkToken, SyncError } from './sync-core.js';
import { mergeCollections, sameCollection } from './merge.js';

const TOKEN_KEY = 'pa.ghToken';
const META_KEY = 'pa.syncMeta';
const EDIT_DELAY = 2500;      // wait for a burst of taps to finish before uploading
const RESUME_MIN_GAP = 20000; // don't re-sync on every app switch

const listeners = new Set();
let state = { phase: 'off', message: '', lastSync: readMeta().lastSync || null };
let running = false, again = false, editsDuringSync = false, timer = null;

function readMeta() { try { return JSON.parse(localStorage.getItem(META_KEY)) || {}; } catch { return {}; } }
const device = () => (/iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : /Windows/.test(navigator.userAgent) ? 'PC' : 'browser');

export const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
export const hasToken = () => !!getToken();
export const getState = () => ({ ...state, pending: store.isDirty() });
export function onStatus(fn) { listeners.add(fn); fn(getState()); return () => listeners.delete(fn); }

function setState(patch) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn(getState());
}

export function schedule(delay = EDIT_DELAY) {
  if (!hasToken()) return;
  clearTimeout(timer);
  timer = setTimeout(syncNow, delay);
}

export async function syncNow({ notify, manual = false } = {}) {
  if (!hasToken()) return;
  if (running) { again = true; return; }
  if (!navigator.onLine) { setState({ phase: 'offline', message: 'Offline. Changes will sync when you have signal.' }); return; }
  running = true;
  editsDuringSync = false;
  setState({ phase: 'syncing', message: 'Syncing…' });
  try {
    const snapshot = structuredClone(store.getCollection());
    const r = await syncOnce({ token: getToken(), local: snapshot, device: device() });
    // Fold in anything edited while the request was in flight.
    const current = store.getCollection();
    const final = mergeCollections(current, r.merged);
    if (!sameCollection(final, current)) store.replaceCollection(final, { fromSync: true });
    if (editsDuringSync) again = true; else store.clearDirty();
    const lastSync = Date.now();
    localStorage.setItem(META_KEY, JSON.stringify({ lastSync, sha: r.sha }));
    setState({ phase: 'idle', message: '', lastSync });
    if (r.pulled > 0) notify?.(`Synced: ${r.pulled} card${r.pulled === 1 ? '' : 's'} updated from your other device`);
    else if (manual && notify && !again) notify('Up to date');
  } catch (err) {
    const kind = err instanceof SyncError ? err.kind : 'other';
    setState({ phase: kind === 'network' ? 'offline' : 'error', message: err.message || 'Sync failed.', errorKind: kind });
  } finally {
    running = false;
    if (again) { again = false; schedule(1000); }
  }
}

/** Validates and stores a token, then syncs. Throws SyncError with a readable message if it can't. */
export async function connect(token) {
  token = token.trim();
  if (!/^(github_pat_|ghp_)[A-Za-z0-9_]+$/.test(token)) throw new SyncError('auth', 'That doesn’t look like a GitHub token. It should start with github_pat_.');
  await checkToken(token);
  localStorage.setItem(TOKEN_KEY, token);
  await syncNow();
}

/** Forgets the token on this device. The collection stays on the device and in GitHub. */
export function disconnect() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(META_KEY);
  setState({ phase: 'off', message: '', lastSync: null });
}

export function startSync(notify) {
  store.subscribe((ids, meta) => {
    if (meta?.fromSync) return;
    if (running) editsDuringSync = true;
    setState({});  // refresh "pending" indicator
    schedule();
  });
  addEventListener('online', () => syncNow({ notify }));
  addEventListener('offline', () => hasToken() && setState({ phase: 'offline', message: 'Offline. Changes will sync when you have signal.' }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (store.isDirty() || !state.lastSync || Date.now() - state.lastSync > RESUME_MIN_GAP) syncNow({ notify });
  });
  if (hasToken()) { setState({ phase: 'idle' }); syncNow({ notify }); }
}
