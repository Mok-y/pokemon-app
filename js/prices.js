// Card prices in £, free: TCGdex card detail carries Cardmarket (EUR) and TCGplayer (USD) prices.
// Cardmarket is the closest market to the UK, so it's preferred; TCGplayer is the fallback.
// Exchange rates: api.frankfurter.dev (European Central Bank reference rates, no key).
import { kvGet, kvSet } from './db.js';

const API = 'https://api.tcgdex.net/v2/en';
const DAY = 24 * 60 * 60 * 1000;
const FALLBACK_RATES = { EUR: 0.84, USD: 0.75 };  // only used if no rate has ever been fetched

let ratesPromise;
/** GBP per 1 EUR and per 1 USD. */
export function getRates() {
  ratesPromise ||= (async () => {
    const hit = await kvGet('rates').catch(() => undefined);
    if (hit && Date.now() - hit.fetchedAt < DAY) return hit.data;
    try {
      const res = await fetch('https://api.frankfurter.dev/v1/latest?base=EUR&symbols=GBP,USD');
      if (!res.ok) throw new Error(`rates ${res.status}`);
      const j = await res.json();
      const data = { EUR: j.rates.GBP, USD: j.rates.GBP / j.rates.USD, date: j.date };
      await kvSet('rates', { fetchedAt: Date.now(), data });
      return data;
    } catch {
      return hit?.data || { ...FALLBACK_RATES, date: null };
    }
  })();
  return ratesPromise;
}

const num = (v) => (typeof v === 'number' && v > 0 ? v : null);

// Map our variant names onto each market's price keys.
// Cardmarket: plain keys = the card's standard printing; "-holo" keys = the reverse holo of a non-holo card.
function cardmarketPrice(cm, variant) {
  if (!cm) return null;
  if (variant === 'reverse') return num(cm['trend-holo']) ?? num(cm['avg7-holo']) ?? num(cm['avg-holo']);
  return num(cm.trend) ?? num(cm.avg7) ?? num(cm.avg);
}
function tcgplayerPrice(tp, variant) {
  if (!tp) return null;
  const keys = {
    normal: ['normal', 'holofoil'],
    holo: ['holofoil', 'normal'],
    reverse: ['reverse-holofoil'],
    firstEdition: ['1stEditionHolofoil', '1stEditionNormal', '1stEdition'],
  }[variant] || ['normal', 'holofoil'];
  for (const k of keys) {
    const p = tp[k];
    const v = p && (num(p.marketPrice) ?? num(p.midPrice));
    if (v) return v;
  }
  return null;
}

async function loadRaw(cardId) {
  const res = await fetch(`${API}/cards/${encodeURIComponent(cardId)}`);
  if (!res.ok) throw new Error(`price ${res.status}`);
  const card = await res.json();
  return { cardmarket: card.pricing?.cardmarket || null, tcgplayer: card.pricing?.tcgplayer || null, rarity: card.rarity || null };
}

const inflight = new Map();
/** Raw market data for a card, cached for a day (stale data is used when offline). */
export function getRawPrices(cardId) {
  if (inflight.has(cardId)) return inflight.get(cardId);
  const p = (async () => {
    const key = `price2:${cardId}`;  // v2 adds rarity
    const hit = await kvGet(key).catch(() => undefined);
    if (hit && Date.now() - hit.fetchedAt < DAY) return { ...hit.data, fetchedAt: hit.fetchedAt };
    try {
      const data = await loadRaw(cardId);
      const fetchedAt = Date.now();
      await kvSet(key, { fetchedAt, data });
      return { ...data, fetchedAt };
    } catch (err) {
      if (hit) return { ...hit.data, fetchedAt: hit.fetchedAt };
      throw err;
    }
  })().finally(() => inflight.delete(cardId));
  inflight.set(cardId, p);
  return p;
}

/** Synchronous peek at a cached price (for fast re-renders); undefined if not loaded yet. */
const memo = new Map();

/**
 * Price of one copy of a card variant in GBP: { gbp, source: 'Cardmarket'|'TCGplayer', at: ms when fetched } or { gbp: null }.
 */
export async function getPrice(cardId, variant = 'normal') {
  const [raw, rates] = await Promise.all([getRawPrices(cardId), getRates()]);
  let out = { gbp: null, source: null };
  const cm = cardmarketPrice(raw.cardmarket, variant);
  if (cm) out = { gbp: cm * rates.EUR, source: 'Cardmarket', at: raw.fetchedAt };
  else {
    const tp = tcgplayerPrice(raw.tcgplayer, variant);
    if (tp) out = { gbp: tp * rates.USD, source: 'TCGplayer', at: raw.fetchedAt };
  }
  memo.set(`${cardId}|${variant}`, out);
  return out;
}
/** The card's printed rarity ("Common", "Double Rare", "Special Illustration Rare"…), from the same cached call. */
export const getRarity = async (cardId) => (await getRawPrices(cardId)).rarity || null;
export const peekPrice =(cardId, variant = 'normal') => memo.get(`${cardId}|${variant}`);

/** The variant to price a card by when no variant is chosen (its first/standard printing). */
export const defaultVariant = (card) => card.variants?.[0] || 'normal';

/** Runs getPrice over many cards with limited concurrency, calling onEach as results land. */
export async function priceMany(items, onEach, limit = 6) {
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const it = items[i++];
      try { onEach(it, await getPrice(it.cardId, it.variant)); } catch { onEach(it, { gbp: null, source: null }); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

const fmt = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
export const formatGBP = (v) => (v == null ? '—' : fmt.format(v));
