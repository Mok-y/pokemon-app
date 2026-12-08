import { getSeriesIndex, getSet, imageUrl, logoUrl, isMainSet, displayNumber, VARIANT_LABEL } from './tcgdex.js';
import * as store from './store.js';
import { kvClear } from './db.js';
import { getPrice, peekPrice, priceMany, defaultVariant, formatGBP, getRates } from './prices.js';
import * as sync from './sync.js';
import { REPO } from './sync-core.js';

const APP_VERSION = '0.4.0';
const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const titleEl = $('#title');
const backBtn = $('#back');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (a, b) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);
const ICON_CHEV = '<svg class="chev" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';

let renderToken = 0;  // ignore late async renders after navigating away
let seriesCache = null;

// ---------------------------------------------------------------- shell
function setTitle(text, { back = false } = {}) {
  titleEl.textContent = text;
  backBtn.hidden = !back;
  document.title = text === 'MOKDEX' ? 'MOKDEX' : `${text} · MOKDEX`;
}
backBtn.addEventListener('click', () => (history.length > 1 ? history.back() : (location.hash = '#/')));

function setActiveTab(name) {
  for (const a of document.querySelectorAll('.tab')) a.classList.toggle('active', a.dataset.tab === name);
}

let toastTimer;
export function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2200);
}

/** Header status: offline / syncing / sync problem (tap to open Settings). */
function renderStatus(s = sync.getState()) {
  const el = $('#status');
  el.textContent = !navigator.onLine ? 'Offline'
    : s.phase === 'syncing' ? 'Syncing…'
    : s.phase === 'offline' ? 'Not synced yet'
    : s.phase === 'error' ? 'Sync problem'
    : '';
  el.classList.toggle('status-error', s.phase === 'error');
  el.onclick = s.phase === 'error' ? () => (location.hash = '#/settings') : null;
}
addEventListener('online', () => renderStatus());
addEventListener('offline', () => renderStatus());

// ---------------------------------------------------------------- router
const scrollMemory = {};
let currentKey = '';

function route() {
  scrollMemory[currentKey] = scrollY;
  closeSheet();
  const hash = location.hash || '#/';
  currentKey = hash;
  const token = ++renderToken;
  const [, page, arg] = hash.match(/^#\/([^/]*)\/?(.*)$/) || [];
  if (page === 'set' && arg) { setActiveTab('sets'); renderSet(decodeURIComponent(arg), token); }
  else if (page === 'missing' && arg) { setActiveTab('sets'); renderMissing(decodeURIComponent(arg), token); }
  else if (page === 'scan') { setActiveTab('scan'); renderScan(); }
  else if (page === 'settings') { setActiveTab('settings'); renderSettings(); }
  else { setActiveTab('sets'); renderSets(token); }
}
addEventListener('hashchange', route);

function restoreScroll() {
  requestAnimationFrame(() => scrollTo(0, scrollMemory[currentKey] || 0));
}

// ---------------------------------------------------------------- sets list
async function renderSets(token) {
  setTitle('MOKDEX');
  view.innerHTML = `
    <div class="toolbar"><input class="input" id="set-search" type="search" placeholder="Search sets" autocomplete="off" enterkeyhint="search"></div>
    <div id="sets-body"><div class="spinner"></div></div>`;
  const body = $('#sets-body');
  const search = $('#set-search');
  let series;
  try {
    series = await getSeriesIndex({ onUpdate: (fresh) => { seriesCache = fresh; if (token === renderToken) draw(); } });
  } catch (err) {
    if (token !== renderToken) return;
    body.innerHTML = `<div class="empty">Couldn’t load sets. Check your connection and try again.<br><br><button class="btn" id="retry">Try again</button></div>`;
    $('#retry').onclick = () => route();
    return;
  }
  if (token !== renderToken) return;
  seriesCache = series;

  function draw() {
    const q = search.value.trim().toLowerCase();
    const owned = store.ownedBySet();
    const html = [];
    for (const s of seriesCache) {
      const sets = q ? s.sets.filter((x) => x.name.toLowerCase().includes(q) || x.id.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)) : s.sets;
      if (!sets.length) continue;
      html.push(`<h2 class="section-title">${esc(s.name)}</h2><div class="group">`);
      for (const set of sets) {
        const o = owned[set.id];
        const have = o ? o.localIds.filter((l) => isMainSet({ localId: l }, set.official)).length : 0;
        const of = set.official || set.total;
        const logo = logoUrl(set.logo);
        html.push(`
          <a class="row" href="#/set/${encodeURIComponent(set.id)}">
            ${logo ? `<img class="set-logo" src="${esc(logo)}" alt="" loading="lazy" crossorigin="anonymous">` : `<span class="set-logo">No logo</span>`}
            <span class="row-main">
              <span class="row-title">${esc(set.name)}</span>
              <span class="mini-progress"><i style="width:${pct(have, of)}%"></i></span>
            </span>
            <span class="count">${have}/${of}</span>
            ${ICON_CHEV}
          </a>`);
      }
      html.push('</div>');
    }
    body.innerHTML = html.join('') || `<div class="empty">No sets match “${esc(q)}”.</div>`;
  }
  draw();
  search.addEventListener('input', draw);
  restoreScroll();
  const unsub = store.subscribe(() => { if (token !== renderToken) { unsub(); return; } draw(); });
}

// ---------------------------------------------------------------- set page
async function renderSet(setId, token) {
  setTitle('Loading…', { back: true });
  view.innerHTML = '<div class="spinner"></div>';
  let set;
  try {
    set = await getSet(setId, { onUpdate: (fresh) => { if (token === renderToken) { set = fresh; drawAll(); } } });
  } catch {
    if (token !== renderToken) return;
    setTitle('Set', { back: true });
    view.innerHTML = `<div class="empty">Couldn’t load this set. If you’re offline, open it once with signal so it’s saved for later.<br><br><button class="btn" id="retry">Try again</button></div>`;
    $('#retry').onclick = () => route();
    return;
  }
  if (token !== renderToken) return;
  setTitle(set.name, { back: true });

  const state = { q: '', filter: 'all' };
  view.innerHTML = `
    <div class="set-hero">
      ${set.logo ? `<img src="${esc(logoUrl(set.logo))}" alt="${esc(set.name)}" crossorigin="anonymous">` : ''}
      <div class="stats" id="stats"></div>
      <div class="stats">
        <div class="stat"><div class="stat-label">Value</div><div class="stat-value" id="value">—</div><div class="note" id="value-note" style="padding:2px 0 0"></div></div>
        <a class="stat stat-link" href="#/missing/${encodeURIComponent(set.id)}"><div class="stat-label">Missing</div><div class="stat-value" id="missing-count">—</div><div class="note" style="padding:2px 0 0">List · eBay links ›</div></a>
      </div>
    </div>
    <div class="toolbar">
      <input class="input" id="card-search" type="search" placeholder="Search name or number" autocomplete="off" enterkeyhint="search">
      <div class="segmented" role="group" aria-label="Show">
        <button type="button" data-f="all" aria-pressed="true">All</button>
        <button type="button" data-f="owned" aria-pressed="false">Owned</button>
        <button type="button" data-f="missing" aria-pressed="false">Missing</button>
      </div>
    </div>
    <div class="grid" id="grid"></div>`;

  const grid = $('#grid');
  $('#card-search').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); drawGrid(); });
  for (const b of view.querySelectorAll('.segmented button')) {
    b.addEventListener('click', () => {
      state.filter = b.dataset.f;
      for (const x of view.querySelectorAll('.segmented button')) x.setAttribute('aria-pressed', String(x === b));
      drawGrid();
    });
  }
  grid.addEventListener('click', (e) => {
    const el = e.target.closest('.card');
    if (!el) return;
    const card = set.cards.find((c) => c.id === el.dataset.id);
    if (card) openCardSheet(card, set);
  });

  function matches(card) {
    const q = state.q;
    if (q) {
      const num = q.match(/^#?(\d+)(?:\/\d*)?$/);
      if (num) { if (parseInt(card.localId, 10) !== parseInt(num[1], 10)) return false; }
      else if (!card.name.toLowerCase().includes(q) && !card.localId.toLowerCase().includes(q)) return false;
    }
    if (state.filter === 'owned') return store.isOwned(card.id);
    if (state.filter === 'missing') return !store.isOwned(card.id);
    return true;
  }

  function drawStats() {
    let main = 0, master = 0, mainTotal = 0;
    for (const c of set.cards) {
      const own = store.isOwned(c.id);
      if (isMainSet(c, set.official)) { mainTotal++; if (own) main++; }
      if (own) master++;
    }
    const mainOf = set.official || mainTotal;
    $('#stats').innerHTML = `
      <div class="stat"><div class="stat-label">Main set</div>
        <div class="stat-value">${main}<small>/${mainOf}</small></div>
        <div class="bar"><i style="width:${pct(main, mainOf)}%"></i></div></div>
      <div class="stat"><div class="stat-label">Master set</div>
        <div class="stat-value">${master}<small>/${set.cards.length}</small></div>
        <div class="bar"><i style="width:${pct(master, set.cards.length)}%"></i></div></div>`;
    $('#missing-count').innerHTML = `${mainOf - main}<small> main · ${set.cards.length - master} master</small>`;
    drawValue();
  }

  let valueRun = 0;
  function drawValue() {
    const run = ++valueRun;
    const items = ownedItems(set.id);
    showValue(items, $('#value'), $('#value-note'), () => run === valueRun && token === renderToken);
  }

  function drawGrid() {
    const parts = [];
    let dividerShown = false;
    for (const c of set.cards) {
      if (!matches(c)) continue;
      if (!dividerShown && !isMainSet(c, set.official) && set.official) {
        dividerShown = true;
        parts.push(`<div class="secret-divider">Above ${set.official} · master set only</div>`);
      }
      parts.push(cardHtml(c, set));
    }
    grid.innerHTML = parts.join('') || `<div class="empty" style="grid-column:1/-1">No cards match.</div>`;
  }

  function drawAll() { setTitle(set.name, { back: true }); drawStats(); drawGrid(); }
  drawAll();
  restoreScroll();

  // Repaint only what changed when the collection is edited.
  const unsub = store.subscribe((ids) => {
    if (token !== renderToken) { unsub(); return; }
    drawStats();
    if (!ids || state.filter !== 'all') { drawGrid(); return; }
    for (const id of ids) {
      const el = grid.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
      const card = set.cards.find((c) => c.id === id);
      if (el && card) el.outerHTML = cardHtml(card, set);
    }
  });
}

function cardHtml(c, set) {
  const entry = store.getEntry(c.id);
  const qty = store.totalQty(entry);
  const img = imageUrl(c, 'low');
  return `
    <button type="button" class="card ${qty ? 'owned' : 'missing'}" data-id="${esc(c.id)}" aria-label="${esc(c.name)} ${esc(displayNumber(c, set))}${qty ? `, owned ${qty}` : ', missing'}">
      <span class="card-img">
        ${img ? `<img src="${esc(img)}" alt="" loading="lazy" decoding="async" crossorigin="anonymous">` : `<span class="noimg">${esc(c.name)}</span>`}
        ${qty ? `<span class="badge">${qty}</span>` : ''}
        ${entry?.promo ? '<span class="tagdot">PROMO</span>' : ''}
      </span>
      <span class="card-meta"><b>${esc(c.localId)}</b><span>${esc(c.name)}</span></span>
    </button>`;
}

// ---------------------------------------------------------------- value helpers
/** Every owned copy as { cardId, variant, qty }, optionally for one set. */
function ownedItems(setId) {
  const items = [];
  for (const [cardId, e] of Object.entries(store.getCollection().cards)) {
    if (setId && e.s !== setId) continue;
    for (const [variant, qty] of Object.entries(e.q || {})) if (qty > 0) items.push({ cardId, variant, qty });
  }
  return items;
}

/** Fills valueEl with the £ total of items, filling in as prices load. alive() stops stale updates. */
async function showValue(items, valueEl, noteEl, alive) {
  if (!items.length) { valueEl.textContent = formatGBP(0); noteEl.textContent = 'Add cards to see their value'; return; }
  let total = 0, done = 0, unpriced = 0;
  const add = (it, p) => { done++; if (p?.gbp != null) total += p.gbp * it.qty; else unpriced++; };
  const paint = () => {
    if (!alive()) return;
    valueEl.textContent = `≈ ${formatGBP(total)}`;
    noteEl.textContent = done < items.length ? `Pricing ${done} of ${items.length}…`
      : unpriced ? `${unpriced} without a price` : 'Market prices';
  };
  const todo = [];
  for (const it of items) { const p = peekPrice(it.cardId, it.variant); if (p) add(it, p); else todo.push(it); }
  paint();
  if (todo.length) await priceMany(todo, (it, p) => { add(it, p); paint(); });
}

/** eBay UK: Buy It Now, UK sellers only, lowest price + postage first. */
function ebayUrl(card, set) {
  const q = `${card.name} ${displayNumber(card, set)}`;
  return `https://www.ebay.co.uk/sch/i.html?_nkw=${encodeURIComponent(q).replace(/%20/g, '+')}&LH_BIN=1&LH_PrefLoc=1&_sop=15`;
}

// ---------------------------------------------------------------- missing list
async function renderMissing(setId, token) {
  setTitle('Missing', { back: true });
  view.innerHTML = '<div class="spinner"></div>';
  let set;
  try { set = await getSet(setId); } catch {
    if (token !== renderToken) return;
    view.innerHTML = `<div class="empty">Couldn’t load this set.<br><br><button class="btn" id="retry">Try again</button></div>`;
    $('#retry').onclick = () => route();
    return;
  }
  if (token !== renderToken) return;
  setTitle(`Missing · ${set.name}`, { back: true });

  const state = { scope: localStorage.getItem('pa.missingScope') || 'main', sort: 'number' };
  const prices = new Map();  // cardId -> { gbp }
  const canShare = !!navigator.share;
  view.innerHTML = `
    <div class="toolbar">
      <div class="segmented" id="scope" role="group" aria-label="Which set">
        <button type="button" data-v="main">Main set</button>
        <button type="button" data-v="master">Master set</button>
      </div>
      <div class="toolbar-row">
        <div class="segmented" id="sort" role="group" aria-label="Sort" style="flex:1">
          <button type="button" data-v="number">By number</button>
          <button type="button" data-v="price">By price</button>
        </div>
      </div>
      <div class="toolbar-row">
        <button class="btn" id="copy" type="button" style="flex:1">Copy list</button>
        ${canShare ? '<button class="btn" id="share" type="button" style="flex:1">Share</button>' : ''}
      </div>
    </div>
    <div class="stats" style="margin-bottom:14px">
      <div class="stat"><div class="stat-label">Missing</div><div class="stat-value" id="m-count">—</div></div>
      <div class="stat"><div class="stat-label">To complete</div><div class="stat-value" id="m-cost">—</div><div class="note" id="m-note" style="padding:2px 0 0"></div></div>
    </div>
    <div class="group" id="m-list"></div>`;

  const list = $('#m-list');
  const missing = () => set.cards.filter((c) => !store.isOwned(c.id) && (state.scope === 'master' || isMainSet(c, set.official)));
  const priceOf = (c) => prices.get(c.id)?.gbp;

  function sorted(cards) {
    if (state.sort !== 'price') return cards;
    return [...cards].sort((a, b) => (priceOf(b) ?? -1) - (priceOf(a) ?? -1));
  }

  function rowHtml(c) {
    const img = imageUrl(c, 'low');
    const p = prices.get(c.id);
    return `
      <div class="row miss-row" data-id="${esc(c.id)}">
        <button type="button" class="miss-open" aria-label="Open ${esc(c.name)}">
          <span class="thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" crossorigin="anonymous">` : ''}</span>
          <span class="row-main">
            <span class="row-title">${esc(c.name)}</span>
            <span class="row-sub">${esc(displayNumber(c, set))}</span>
          </span>
          <span class="price" data-price="${esc(c.id)}">${p ? (p.gbp != null ? formatGBP(p.gbp) : '—') : '…'}</span>
        </button>
        <a class="btn ebay" href="${esc(ebayUrl(c, set))}" target="_blank" rel="noopener noreferrer">eBay</a>
      </div>`;
  }

  function drawTotals(cards) {
    const of = state.scope === 'master' ? set.cards.length : (set.official || set.cards.filter((c) => isMainSet(c, set.official)).length);
    $('#m-count').innerHTML = `${cards.length}<small>/${of}</small>`;
    let total = 0, known = 0;
    for (const c of cards) { const g = priceOf(c); if (prices.has(c.id)) known++; if (g != null) total += g; }
    $('#m-cost').textContent = cards.length ? `≈ ${formatGBP(total)}` : formatGBP(0);
    $('#m-note').textContent = known < cards.length ? `Pricing ${known} of ${cards.length}…` : cards.length ? 'Standard printing, market price' : '';
  }

  function draw() {
    for (const [id, v] of [['scope', state.scope], ['sort', state.sort]]) {
      for (const b of $(`#${id}`).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === v));
    }
    const cards = missing();
    list.innerHTML = cards.length ? sorted(cards).map(rowHtml).join('') : `<div class="empty">Nothing missing. Set complete!</div>`;
    drawTotals(cards);
    loadPrices(cards);
  }

  let loading = false;
  async function loadPrices(cards) {
    const todo = cards.filter((c) => !prices.has(c.id));
    if (!todo.length || loading) return;
    loading = true;
    await priceMany(todo.map((c) => ({ cardId: c.id, variant: defaultVariant(c), card: c })), (it, p) => {
      if (token !== renderToken) return;
      prices.set(it.cardId, p);
      const el = list.querySelector(`[data-price="${CSS.escape(it.cardId)}"]`);
      if (el) el.textContent = p.gbp != null ? formatGBP(p.gbp) : '—';
      drawTotals(missing());
    });
    loading = false;
    if (token === renderToken && state.sort === 'price') draw();
  }

  $('#scope').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.scope = b.dataset.v; localStorage.setItem('pa.missingScope', state.scope); draw();
  });
  $('#sort').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.sort = b.dataset.v; draw();
  });
  list.addEventListener('click', (e) => {
    const open = e.target.closest('.miss-open'); if (!open) return;
    const card = set.cards.find((c) => c.id === open.parentElement.dataset.id);
    if (card) openCardSheet(card, set);
  });

  function listText() {
    const cards = sorted(missing());
    const label = state.scope === 'master' ? 'master set' : 'main set';
    const lines = cards.map((c) => {
      const g = priceOf(c);
      return `${displayNumber(c, set)} ${c.name}${g != null ? ` (≈ ${formatGBP(g)})` : ''}`;
    });
    return `${set.name}: missing ${cards.length} (${label})\n${lines.join('\n')}`;
  }
  $('#copy').onclick = async () => {
    try { await navigator.clipboard.writeText(listText()); toast('Missing list copied'); }
    catch { toast('Couldn’t copy. Try Share instead.'); }
  };
  if (canShare) $('#share').onclick = () => navigator.share({ title: `Missing from ${set.name}`, text: listText() }).catch(() => {});

  draw();
  const unsub = store.subscribe(() => { if (token !== renderToken) { unsub(); return; } draw(); });
}

// ---------------------------------------------------------------- card sheet
const sheet = $('#sheet');
const backdrop = $('#sheet-backdrop');
backdrop.addEventListener('click', closeSheet);
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

function closeSheet() {
  sheet.hidden = true;
  backdrop.hidden = true;
  sheet.innerHTML = '';
}

function etbOptions(selected) {
  const opts = ['<option value="">Not from an ETB</option>'];
  for (const s of seriesCache || []) {
    opts.push(`<optgroup label="${esc(s.name)}">`);
    for (const set of s.sets) opts.push(`<option value="${esc(set.id)}"${set.id === selected ? ' selected' : ''}>${esc(set.name)}</option>`);
    opts.push('</optgroup>');
  }
  return opts.join('');
}

async function openCardSheet(card, set) {
  if (!seriesCache) { try { seriesCache = await getSeriesIndex(); } catch { /* ETB list just stays empty */ } }
  const draw = () => {
    const e = store.getEntry(card.id);
    const img = imageUrl(card, 'high');
    sheet.innerHTML = `
      <div class="grabber"></div>
      <button class="sheet-close" type="button" aria-label="Close">${ICON_CLOSE}</button>
      <div class="sheet-head">
        <div class="sheet-img">${img ? `<img src="${esc(img)}" alt="${esc(card.name)}" crossorigin="anonymous">` : ''}</div>
        <div>
          <div class="sheet-title">${esc(card.name)}</div>
          <div class="sheet-sub">${esc(displayNumber(card, set))}</div>
          <div class="sheet-sub">${esc(set.name)}${isMainSet(card, set.official) ? '' : ' · secret'}</div>
        </div>
      </div>
      <h3 class="section-title">Owned</h3>
      <div class="group" style="padding:0 14px">
        ${card.variants.map((v) => `
          <div class="variant-row">
            <span class="variant-name">${VARIANT_LABEL[v] || v}<span class="variant-price" data-pv="${v}">…</span></span>
            <div class="stepper">
              <button type="button" data-v="${v}" data-d="-1" aria-label="Remove one ${VARIANT_LABEL[v]}">−</button>
              <output>${e?.q?.[v] || 0}</output>
              <button type="button" data-v="${v}" data-d="1" aria-label="Add one ${VARIANT_LABEL[v]}">+</button>
            </div>
          </div>`).join('')}
      </div>
      <p class="note" id="price-note"></p>
      <a class="btn block" href="${esc(ebayUrl(card, set))}" target="_blank" rel="noopener noreferrer">Search eBay UK</a>
      <h3 class="section-title">Promo</h3>
      <div class="group" style="padding:4px 14px 12px">
        <div class="switch-row">
          <label for="promo">Promo card</label>
          <input class="switch" type="checkbox" id="promo" ${e?.promo ? 'checked' : ''}>
        </div>
        <div ${e?.promo ? '' : 'hidden'} id="etb-wrap">
          <label class="note" for="etb">Which ETB (set) it came from</label>
          <select class="select" id="etb">${etbOptions(e?.etb)}</select>
        </div>
      </div>`;
    sheet.querySelector('.sheet-close').onclick = closeSheet;
    for (const b of sheet.querySelectorAll('.stepper button')) {
      b.onclick = () => {
        const v = b.dataset.v;
        const cur = store.getEntry(card.id)?.q?.[v] || 0;
        const next = cur + Number(b.dataset.d);
        if (next < 0) return;
        store.setQty(card, set.id, v, next);
        b.parentElement.querySelector('output').textContent = next;
        navigator.vibrate?.(10);
      };
    }
    $('#promo', sheet).onchange = (ev) => {
      store.setPromo(card, set.id, ev.target.checked, $('#etb', sheet).value);
      $('#etb-wrap', sheet).hidden = !ev.target.checked;
    };
    $('#etb', sheet).onchange = (ev) => store.setPromo(card, set.id, true, ev.target.value);
  };
  draw();
  sheet.dataset.card = card.id;
  sheet.hidden = false;
  backdrop.hidden = false;
  fillSheetPrices(card);
}

async function fillSheetPrices(card) {
  const sources = new Set();
  const current = () => sheet.dataset.card === card.id && !sheet.hidden;
  await Promise.all(card.variants.map(async (v) => {
    let text = '—';
    try {
      const p = await getPrice(card.id, v);
      if (p.gbp != null) { text = `≈ ${formatGBP(p.gbp)}`; sources.add(p.source); }
    } catch { text = 'offline'; }
    const el = current() && sheet.querySelector(`[data-pv="${v}"]`);
    if (el) el.textContent = text;
  }));
  const note = current() && sheet.querySelector('#price-note');
  if (!note) return;
  const rates = await getRates();
  note.textContent = sources.size
    ? `Prices: ${[...sources].join(' / ')} market price, converted to £${rates.date ? ` at ${new Date(rates.date).toLocaleDateString('en-GB')} rates` : ''}. A guide only.`
    : 'No market price available for this card.';
}

// ---------------------------------------------------------------- scan (stage 5)
function renderScan() {
  setTitle('Scan');
  view.innerHTML = `<div class="empty">Scanning arrives in a later stage.<br>For now, open a set and tap a card to add it.</div>`;
}

// ---------------------------------------------------------------- settings
function renderSettings() {
  setTitle('Settings');
  const col = store.getCollection();
  const entries = Object.values(col.cards).filter((e) => store.totalQty(e) > 0);
  const copies = entries.reduce((a, e) => a + store.totalQty(e), 0);
  view.innerHTML = `
    <h2 class="section-title">Collection</h2>
    <div class="group">
      <div class="row"><span class="row-main">Different cards</span><span class="count">${entries.length}</span></div>
      <div class="row"><span class="row-main">Total copies</span><span class="count">${copies}</span></div>
      <div class="row"><span class="row-main"><span class="row-title">Value</span><span class="row-sub" id="col-value-note"></span></span><span class="count" id="col-value">—</span></div>
    </div>

    <h2 class="section-title">Sync</h2>
    <div id="sync-section"></div>

    <h2 class="section-title">Backup</h2>
    <div class="stack">
      <button class="btn block" id="export" type="button">Export backup</button>
      <label class="btn block" for="import-file">Import backup</label>
      <input type="file" id="import-file" accept="application/json,.json" hidden>
      <p class="note">Import merges with what’s here: for each card, the most recently changed version wins. Nothing is deleted.</p>
    </div>

    <h2 class="section-title">Card data</h2>
    <div class="stack">
      <button class="btn block" id="refresh" type="button">Refresh card data</button>
      <p class="note">Set lists and card details come from TCGdex and are saved on this device. Refresh if a new set is missing.</p>
    </div>
    <p class="note" style="text-align:center;margin-top:28px">MOKDEX ${APP_VERSION}</p>`;

  const settingsToken = renderToken;
  showValue(ownedItems(), $('#col-value'), $('#col-value-note'), () => settingsToken === renderToken);
  drawSyncSection(settingsToken);

  $('#export').onclick = () => {
    const blob = new Blob([store.exportBackup()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `mokdex-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#import-file').onchange = async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    try {
      const n = store.importBackup(await file.text());
      toast(`Imported: ${n} card${n === 1 ? '' : 's'} updated`);
      renderSettings();
    } catch (err) {
      toast(err.message || 'Import failed');
    }
  };
  $('#refresh').onclick = async () => {
    await kvClear();
    seriesCache = null;
    toast('Card data cleared. Reloading…');
    location.hash = '#/';
    route();
  };
}

function timeAgo(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? `today at ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function drawSyncSection(token) {
  const box = $('#sync-section');
  if (!box) return;
  if (!sync.hasToken()) {
    box.innerHTML = `
      <div class="group" style="padding:14px">
        <div class="row-title" style="margin-bottom:4px">Keep iPhone and PC in step</div>
        <p class="note" style="padding:0 0 10px">Your collection is saved to your private <b>${esc(REPO.repo)}</b> repository on GitHub.
          Paste a fine-grained token that can only read and write that one repository. It stays on this device.</p>
        <div class="stack">
          <input class="input" id="gh-token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…" style="background:var(--surface-2)">
          <button class="btn primary block" id="connect" type="button">Connect</button>
          <a class="btn block" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">Create a token on GitHub</a>
        </div>
        <p class="note" id="sync-error" style="color:var(--danger);padding:8px 0 0" hidden></p>
      </div>`;
    $('#connect').onclick = async () => {
      const btn = $('#connect');
      const err = $('#sync-error');
      btn.disabled = true; btn.textContent = 'Checking…'; err.hidden = true;
      try {
        await sync.connect($('#gh-token').value);
        toast('Sync connected');
        if (token === renderToken) drawSyncSection(token);
      } catch (e) {
        err.textContent = e.message || 'Couldn’t connect.';
        err.hidden = false;
        btn.disabled = false; btn.textContent = 'Connect';
      }
    };
    return;
  }
  box.innerHTML = `
    <div class="group">
      <div class="row"><span class="row-main"><span class="row-title">GitHub sync on</span><span class="row-sub" id="sync-line"></span></span></div>
    </div>
    <div class="stack" style="margin-top:10px">
      <button class="btn block" id="sync-now" type="button">Sync now</button>
      <button class="btn block danger" id="disconnect" type="button">Disconnect this device</button>
      <p class="note">Disconnecting removes the token from this device only. Your cards stay here and in GitHub.</p>
    </div>`;
  const line = $('#sync-line');
  const unsub = sync.onStatus((s) => {
    if (token !== renderToken || !document.body.contains(line)) { queueMicrotask(() => unsub()); return; }
    const when = s.lastSync ? `Last synced ${timeAgo(s.lastSync)}` : 'Not synced yet';
    line.textContent = s.phase === 'syncing' ? 'Syncing…'
      : s.phase === 'error' ? s.message
      : s.phase === 'offline' ? `${s.pending ? 'Changes waiting. ' : ''}${s.message}`
      : `${when}${s.pending ? ' · changes waiting' : ''}`;
    line.style.color = s.phase === 'error' ? 'var(--danger)' : '';
  });
  $('#sync-now').onclick = () => sync.syncNow({ notify: toast, manual: true });
  $('#disconnect').onclick = () => {
    if (!confirm('Disconnect sync on this device? Your cards stay on this device and in GitHub.')) return;
    sync.disconnect();
    drawSyncSection(token);
  };
}

// ---------------------------------------------------------------- start
sync.onStatus(renderStatus);
sync.startSync(toast);
route();
navigator.storage?.persist?.().catch(() => {});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  const hadController = !!navigator.serviceWorker.controller;  // false on the very first install
  // A new version takes over as soon as it's downloaded; reload once so it's used straight away.
  // Collection edits are saved instantly, so reloading never loses anything.
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    // Home-screen apps often resume rather than restart, so check for updates when brought back.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
}
