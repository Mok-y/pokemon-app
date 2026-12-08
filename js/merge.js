// Pure merge logic for collections (no browser APIs, so it can be tested in Node).
//
// Entry shape: { s, l, q: {variant: qty}, qt: {variant: changedAtMs}, promo, etb, pt: promoChangedAtMs, t: lastChangeMs }
// Each variant's quantity and the promo tag merge independently: the newer change wins, field by field.
// So adding a reverse holo on the phone and a normal on the PC keeps both. Older entries without
// qt/pt fall back to t.

const qTime = (e, v) => (e.q && e.q[v] !== undefined ? (e.qt?.[v] ?? e.t ?? 0) : -1);
const pTime = (e) => e.pt ?? e.t ?? 0;

export function mergeEntry(a, b) {
  if (!a) return b;
  if (!b) return a;
  const out = { s: a.s || b.s, l: a.l ?? b.l, q: {}, qt: {}, promo: false, etb: null, pt: 0, t: Math.max(a.t || 0, b.t || 0) };
  for (const v of new Set([...Object.keys(a.q || {}), ...Object.keys(b.q || {})])) {
    const ta = qTime(a, v), tb = qTime(b, v);
    const src = tb > ta ? b : a;
    out.q[v] = src.q[v];
    out.qt[v] = Math.max(ta, tb);
  }
  const pa = pTime(a), pb = pTime(b);
  const ps = pb > pa ? b : a;
  out.promo = !!ps.promo;
  out.etb = ps.etb ?? null;
  out.pt = Math.max(pa, pb);
  return out;
}

/** Union of both collections, merging cards present in both. Never drops a card. */
export function mergeCollections(a, b) {
  const cards = {};
  const ac = a?.cards || {}, bc = b?.cards || {};
  for (const id of new Set([...Object.keys(ac), ...Object.keys(bc)])) cards[id] = mergeEntry(ac[id], bc[id]);
  return { schema: 1, cards };
}

/** Stable JSON (sorted keys) so equal collections compare equal regardless of key order. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export const sameCollection = (a, b) => canonical(a?.cards || {}) === canonical(b?.cards || {});

/** Number of cards whose entry differs between two collections. */
export function countChanged(before, after) {
  let n = 0;
  const bc = before?.cards || {}, ac = after?.cards || {};
  for (const id of new Set([...Object.keys(bc), ...Object.keys(ac)])) if (canonical(bc[id]) !== canonical(ac[id])) n++;
  return n;
}
