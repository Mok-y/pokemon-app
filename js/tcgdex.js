// TCGdex client with local caching. English only.
// REST:    https://api.tcgdex.net/v2/en/...   (series, set detail)
// GraphQL: https://api.tcgdex.net/v2/graphql  (per-card variants for a whole set, 100 per page)
import { kvGet, kvSet } from './db.js';

const API = 'https://api.tcgdex.net/v2/en';
const GQL = 'https://api.tcgdex.net/v2/graphql';
const DAY = 24 * 60 * 60 * 1000;
const INDEX_TTL = DAY;        // refresh set list daily
const SET_TTL = 7 * DAY;      // refresh a set's cards weekly

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`TCGdex ${res.status} for ${url}`);
  return res.json();
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const n = i++; out[n] = await fn(items[n], n); }
  });
  await Promise.all(workers);
  return out;
}

// Returns cached data immediately when present; refreshes in the background when stale
// and calls onUpdate(fresh) if the refresh succeeds.
async function cached(key, ttl, load, { force = false, onUpdate } = {}) {
  const hit = await kvGet(key).catch(() => undefined);
  if (hit && !force) {
    if (Date.now() - hit.fetchedAt > ttl && navigator.onLine) {
      load().then(async (data) => {
        await kvSet(key, { fetchedAt: Date.now(), data });
        onUpdate?.(data);
      }).catch(() => {});
    }
    return hit.data;
  }
  try {
    const data = await load();
    await kvSet(key, { fetchedAt: Date.now(), data });
    return data;
  } catch (err) {
    if (hit) return hit.data;  // offline with stale data: still usable
    throw err;
  }
}

/** All English sets, grouped by series, newest series first and newest set first. */
export function getSeriesIndex(opts) {
  return cached('series-index', INDEX_TTL, async () => {
    const list = await getJSON(`${API}/series`);
    const detailed = await mapLimit(list, 6, (s) => getJSON(`${API}/series/${encodeURIComponent(s.id)}`));
    const series = detailed.map((s) => ({
      id: s.id,
      name: s.name,
      releaseDate: s.releaseDate || '',
      sets: (s.sets || []).map((set) => ({
        id: set.id,
        name: set.name,
        logo: set.logo || null,
        symbol: set.symbol || null,
        official: set.cardCount?.official ?? 0,
        total: set.cardCount?.total ?? 0,
      })).reverse(),
    })).filter((s) => s.sets.length);
    series.sort((a, b) => (b.releaseDate || '0').localeCompare(a.releaseDate || '0'));
    return series;
  }, opts);
}

async function loadVariants(setId) {
  // GraphQL `id` filter is a substring match; page through and keep exact set matches.
  const prefix = `${setId}-`;
  const map = {};
  for (let page = 1; page <= 20; page++) {
    const query = `{ cards(filters:{id:${JSON.stringify(prefix)}}, pagination:{page:${page},count:100}) { id rarity variants { normal reverse holo firstEdition } } }`;
    const res = await fetch(GQL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) });
    if (!res.ok) throw new Error(`GraphQL ${res.status}`);
    const json = await res.json();
    const cards = json?.data?.cards || [];
    for (const c of cards) if (c && c.id.startsWith(prefix) && c.variants) map[c.id] = { ...c.variants, rarity: c.rarity || null };
    if (cards.length < 100) break;
  }
  return map;
}

async function loadVariantsOneByOne(cards) {
  const map = {};
  await mapLimit(cards, 8, async (c) => {
    try { const full = await getJSON(`${API}/cards/${encodeURIComponent(c.id)}`); if (full.variants) map[c.id] = { ...full.variants, rarity: full.rarity || null }; } catch { /* leave unknown */ }
  });
  return map;
}

/** One set with its card list and each card's available variants (finishes) and rarity. */
export function getSet(setId, opts) {
  return cached(`set2:${setId}`, SET_TTL, async () => {  // set2: adds rarity + finish clean-up
    const set = await getJSON(`${API}/sets/${encodeURIComponent(setId)}`);
    let variants = {};
    try { variants = await loadVariants(setId); } catch { /* fall back below */ }
    const cards = set.cards || [];
    if (cards.length && Object.keys(variants).length < cards.length / 2) {
      variants = { ...(await loadVariantsOneByOne(cards.filter((c) => !variants[c.id]))), ...variants };
    }
    return {
      id: set.id,
      name: set.name,
      logo: set.logo || null,
      symbol: set.symbol || null,
      serie: set.serie || null,
      releaseDate: set.releaseDate || '',
      abbreviation: set.abbreviation?.official || '',
      official: set.cardCount?.official ?? 0,
      total: set.cardCount?.total ?? cards.length,
      cards: cards.map((c) => ({
        id: c.id,
        localId: c.localId,
        name: c.name,
        image: c.image || null,
        rarity: variants[c.id]?.rarity || null,
        variants: variantList(variants[c.id], set.serie?.id),
      })),
    };
  }, opts);
}

const VARIANT_ORDER = ['normal', 'holo', 'reverse', 'firstEdition'];
export const VARIANT_LABEL = { normal: 'Normal', holo: 'Holo', reverse: 'Reverse holo', firstEdition: '1st edition' };

/**
 * The finishes a card is printed in. TCGdex flags some Scarlet & Violet / Mega Evolution rares as also
 * "normal", but those rares only exist as holo (+ reverse holo): e.g. Pitch Black's master set is 194 with
 * the fix, 199 without. So for those series a Rare that is holo is not also normal.
 */
function variantList(v, serieId) {
  if (!v) return ['normal'];  // unknown: let the user record it as normal
  let list = VARIANT_ORDER.filter((k) => v[k]);
  if ((serieId === 'sv' || serieId === 'me') && v.rarity === 'Rare' && v.holo) list = list.filter((k) => k !== 'normal');
  return list.length ? list : ['normal'];
}

/** Every finish slot of a set's master set: one per card per finish. */
export const masterSlots = (set) => set.cards.reduce((n, c) => n + c.variants.length, 0);

export function imageUrl(card, quality = 'low') {
  return card.image ? `${card.image}/${quality}.webp` : null;
}

export function logoUrl(logo) {
  return logo ? `${logo}.webp` : null;
}

/** Main set = numbered up to the printed total. Anything above it (or lettered, e.g. TG01) is master-only. */
export function isMainSet(card, official) {
  if (!official) return true;  // e.g. Black Star Promos: no printed total, every card counts
  if (!/^\d+$/.test(card.localId)) return false;
  return parseInt(card.localId, 10) <= official;
}

/** Collector number as printed, e.g. "001/191" (TCGdex localIds already carry the printed padding). */
export function displayNumber(card, set) {
  return /^\d+$/.test(card.localId) && set.official ? `${card.localId}/${set.official}` : card.localId;
}
