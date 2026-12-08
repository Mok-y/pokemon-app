// Local collection store. This is the shape that will sync to collection.json in pokemon-app-data.
//
// collection = {
//   schema: 1,
//   cards: {
//     "<tcgdex card id>": {
//       s: "<set id>", l: "<localId>",
//       q: { normal: 1, reverse: 0, holo: 0, firstEdition: 0 },   // quantity per variant (duplicates allowed)
//       promo: false, etb: null,   // promo tag, and which set's ETB it came from
//       t: 1733650000000           // last-changed time in ms; used to merge across devices
//     }
//   }
// }
// Entries are kept when quantities drop to 0 so a removal can win a merge against an older add.

const KEY = 'pa.collection';
const listeners = new Set();
let col = load();

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (raw && raw.schema === 1 && raw.cards) return raw;
  } catch { /* fall through */ }
  return { schema: 1, cards: {} };
}

function save(changedIds) {
  localStorage.setItem(KEY, JSON.stringify(col));
  for (const fn of listeners) fn(changedIds);
}

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function getCollection() { return col; }
export function getEntry(cardId) { return col.cards[cardId] || null; }

export function totalQty(entry) {
  if (!entry) return 0;
  return Object.values(entry.q || {}).reduce((a, b) => a + (b || 0), 0);
}
export const isOwned = (cardId) => totalQty(col.cards[cardId]) > 0;

function ensure(card, setId) {
  let e = col.cards[card.id];
  if (!e) e = col.cards[card.id] = { s: setId, l: card.localId, q: {}, promo: false, etb: null, t: 0 };
  return e;
}

export function setQty(card, setId, variant, qty) {
  const e = ensure(card, setId);
  e.q[variant] = Math.max(0, Math.min(999, qty | 0));
  e.t = Date.now();
  save([card.id]);
}

export function setPromo(card, setId, promo, etb) {
  const e = ensure(card, setId);
  e.promo = !!promo;
  e.etb = promo ? (etb || null) : null;
  e.t = Date.now();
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

/** Merge two collections entry by entry: the most recently changed entry wins. Never drops a card. */
export function mergeCollections(a, b) {
  const cards = { ...a.cards };
  for (const [id, eb] of Object.entries(b.cards || {})) {
    const ea = cards[id];
    if (!ea || (eb.t || 0) > (ea.t || 0)) cards[id] = eb;
  }
  return { schema: 1, cards };
}

export function replaceCollection(next) {
  col = { schema: 1, cards: next.cards || {} };
  save(null);
}

export function exportBackup() {
  return JSON.stringify({ app: 'Pokemon App', exportedAt: new Date().toISOString(), ...col }, null, 2);
}

/** Merges a backup into the current collection. Returns how many entries changed. */
export function importBackup(text) {
  const data = JSON.parse(text);
  if (!data || data.schema !== 1 || typeof data.cards !== 'object') throw new Error('Not a Pokemon App backup file.');
  const before = JSON.stringify(col.cards);
  const merged = mergeCollections(col, data);
  let changed = 0;
  const prev = JSON.parse(before);
  for (const id of Object.keys(merged.cards)) if (JSON.stringify(prev[id]) !== JSON.stringify(merged.cards[id])) changed++;
  replaceCollection(merged);
  return changed;
}
