// Local collection store. The same shape is synced to collection.json in pokemon-app-data.
//
// collection = {
//   schema: 1,
//   cards: {
//     "<tcgdex card id>": {
//       s: "<set id>", l: "<localId>",
//       q:  { normal: 1, reverse: 0 },              // quantity per variant (duplicates allowed)
//       qt: { normal: 1733650000000, reverse: … },  // when each quantity last changed (ms)
//       promo: false, etb: null, pt: 0,             // promo tag, which set's ETB, when it last changed
//       t: 1733650000000                            // last change of anything on this card
//     }
//   }
// }
// Entries are kept when quantities drop to 0 so a removal can win a merge against an older add.
import { mergeCollections, countChanged } from './merge.js';

const KEY = 'pa.collection';
const DIRTY = 'pa.dirty';  // '1' = local changes not yet synced (survives closing the app / going offline)
const listeners = new Set();
let col = load();

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (raw && raw.schema === 1 && raw.cards) return raw;
  } catch { /* fall through */ }
  return { schema: 1, cards: {} };
}

/** meta.fromSync = change came from the server (don't mark as needing upload). */
function save(changedIds, meta = {}) {
  localStorage.setItem(KEY, JSON.stringify(col));
  if (!meta.fromSync) localStorage.setItem(DIRTY, '1');
  for (const fn of listeners) fn(changedIds, meta);
}

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function getCollection() { return col; }
export function getEntry(cardId) { return col.cards[cardId] || null; }
export const isDirty = () => localStorage.getItem(DIRTY) === '1';
export const clearDirty = () => localStorage.removeItem(DIRTY);

export function totalQty(entry) {
  if (!entry) return 0;
  return Object.values(entry.q || {}).reduce((a, b) => a + (b || 0), 0);
}
export const isOwned = (cardId) => totalQty(col.cards[cardId]) > 0;

function ensure(card, setId) {
  let e = col.cards[card.id];
  if (!e) e = col.cards[card.id] = { s: setId, l: card.localId, q: {}, qt: {}, promo: false, etb: null, pt: 0, t: 0 };
  e.qt ||= {};
  return e;
}

export function setQty(card, setId, variant, qty) {
  const e = ensure(card, setId);
  const now = Date.now();
  e.q[variant] = Math.max(0, Math.min(999, qty | 0));
  e.qt[variant] = now;
  e.t = now;
  save([card.id]);
}

/** Tag (or untag) a card as a promo. Leaves the ETB it came from alone. */
export function setPromo(card, setId, promo) {
  const e = ensure(card, setId);
  const now = Date.now();
  e.promo = !!promo;
  e.pt = now;
  e.t = now;
  save([card.id]);
}

/** Record which set's Elite Trainer Box the card came from (null = not from an ETB). */
export function setEtb(card, setId, etbSetId) {
  const e = ensure(card, setId);
  const now = Date.now();
  e.etb = etbSetId || null;
  e.pt = now;
  e.t = now;
  save([card.id]);
}

/** Scanner: add one copy of a variant and, optionally, log the ETB and promo tag in one change. */
export function addScanned(card, setId, variant, { etb = null, promo = false } = {}) {
  const e = ensure(card, setId);
  const now = Date.now();
  e.q[variant] = Math.min(999, (e.q[variant] || 0) + 1);
  e.qt[variant] = now;
  if (etb || promo) {
    if (etb) e.etb = etb;
    if (promo) e.promo = true;
    e.pt = now;
  }
  e.t = now;
  save([card.id]);
}

/** Scanner undo: remove one copy again. */
export function removeOne(card, setId, variant) {
  const e = ensure(card, setId);
  const now = Date.now();
  e.q[variant] = Math.max(0, (e.q[variant] || 0) - 1);
  e.qt[variant] = now;
  e.t = now;
  save([card.id]);
}

/** Owned card counts per set: { [setId]: { ids: Set<cardId>, localIds: string[] } } */
export function ownedBySet() {
  const out = {};
  for (const [id, e] of Object.entries(col.cards)) {
    if (totalQty(e) <= 0) continue;
    (out[e.s] ||= { ids: new Set(), localIds: [] });
    out[e.s].ids.add(id);
    out[e.s].localIds.push(e.l);
  }
  return out;
}

export { mergeCollections };

export function replaceCollection(next, meta = {}) {
  col = { schema: 1, cards: next.cards || {} };
  save(null, meta);
}

export function exportBackup() {
  return JSON.stringify({ app: 'MOKDEX', exportedAt: new Date().toISOString(), ...col }, null, 2);
}

/** Merges a backup into the current collection. Returns how many cards changed. */
export function importBackup(text) {
  const data = JSON.parse(text);
  if (!data || data.schema !== 1 || typeof data.cards !== 'object') throw new Error('Not a MOKDEX backup file.');
  const merged = mergeCollections(col, data);
  const changed = countChanged(col, merged);
  replaceCollection(merged);
  return changed;
}
