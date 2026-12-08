import { getSeriesIndex, getSet, imageUrl, logoUrl, isMainSet, displayNumber, VARIANT_LABEL, masterSlots } from './tcgdex.js';
import * as store from './store.js';
import { kvClear } from './db.js';
import { getPrice, getRarity, peekPrice, priceMany, defaultVariant, formatGBP, getRates } from './prices.js';
import * as sync from './sync.js';
import { REPO } from './sync-core.js';
import { recordValue, historyRange, drawLineChart } from './chart.js';

const APP_VERSION = '0.12.1';
const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const titleEl = $('#title');
const largeTitleEl = $('#large-title');
const topbar = $('#topbar');
const backBtn = $('#back');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (a, b) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);
const ICON_CHEV = '<svg class="chev" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>';
const ICON_FILTER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
const ICON_SHARE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';

// Text size (Settings › Display): scales the page content and sheets, not the top and tab bars.
const TEXT_SIZES = [['0.9', 'Smaller'], ['1', 'Default'], ['1.15', 'Larger'], ['1.3', 'Largest']];
const applyTextSize = () => document.documentElement.style.setProperty('--ts', localStorage.getItem('pa.textSize') || '1');
applyTextSize();

let renderToken = 0;  // ignore late async renders after navigating away
let seriesCache = null;

// ---------------------------------------------------------------- shell
/**
 * Page title. Top-level pages (no back button) get an iOS large title in the page that shrinks into the
 * top bar as you scroll; pages with a back button use the small centred title only.
 */
function setTitle(text, { back = false, large = !back } = {}) {
  titleEl.textContent = text;
  largeTitleEl.textContent = text;
  largeTitleEl.hidden = !large;
  document.body.classList.toggle('has-large', large);
  // one level-1 heading: the large title when shown, otherwise the bar title
  if (large) { titleEl.removeAttribute('role'); titleEl.setAttribute('aria-hidden', 'true'); }
  else { titleEl.setAttribute('role', 'heading'); titleEl.removeAttribute('aria-hidden'); }
  backBtn.hidden = !back;
  document.title = text === 'MOKDEX' ? 'MOKDEX' : `${text} · MOKDEX`;
  updateTopbar();
}
function updateTopbar() {
  const large = document.body.classList.contains('has-large');
  const under = large && largeTitleEl.getBoundingClientRect().bottom > topbar.offsetHeight - 4;
  topbar.classList.toggle('scrolled', !under);
}
addEventListener('scroll', updateTopbar, { passive: true });
addEventListener('load', () => requestAnimationFrame(updateTopbar));
addEventListener('resize', updateTopbar);

/** A tap of feedback. iPhone web apps can't vibrate, so callers also show something (toast, flag). */
const haptic = (pattern) => navigator.vibrate?.(pattern);
backBtn.addEventListener('click', () => (history.length > 1 ? history.back() : (location.hash = '#/')));

function setActiveTab(name) {
  for (const a of document.querySelectorAll('.tab')) a.classList.toggle('active', a.dataset.tab === name);
}

let toastTimer, toastMs = 0;
const toastEl = $('#toast');
const armToast = () => { clearTimeout(toastTimer); toastTimer = setTimeout(() => (toastEl.hidden = true), toastMs); };
/**
 * Small message above the tab bar. With action: {label, run} it shows a tappable button (e.g. Undo) and stays
 * 10 s (paused while touched or focused). kind: 'ok' (green tick) or 'dup' (yellow).
 */
export function toast(msg, action, kind = '') {
  const el = toastEl;
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button" class="toast-action">${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('.toast-action').onclick = () => { el.hidden = true; action.run(); };
  el.className = 'toast';
  void el.offsetWidth;  // restart the pop animation
  if (kind) el.classList.add(...kind.split(' '));
  el.hidden = false;
  toastMs = action ? 10000 : 2600;
  armToast();
}
for (const ev of ['pointerenter', 'focusin']) toastEl.addEventListener(ev, () => clearTimeout(toastTimer));
for (const ev of ['pointerleave', 'focusout']) toastEl.addEventListener(ev, () => { if (!toastEl.hidden) armToast(); });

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
  stopCamera();
  const hash = location.hash || '#/';
  currentKey = hash;
  const token = ++renderToken;
  const [, page, arg] = hash.match(/^#\/([^/]*)\/?(.*)$/) || [];
  if (page === 'set' && arg) { setActiveTab('sets'); renderSet(decodeURIComponent(arg), token); }
  else if (page === 'missing' && arg) { setActiveTab('sets'); renderMissing(decodeURIComponent(arg), token); }
  else if (page === 'scan') { setActiveTab('scan'); renderScan(token); }
  else if (page === 'dupes') { setActiveTab('dupes'); renderDupes(token); }
  else if (page === 'settings') { setActiveTab('settings'); renderSettings(); }
  else { setActiveTab('sets'); renderSets(token); }
  requestAnimationFrame(updateTopbar);
}
// Slide like iOS navigation: deeper page = push (slides in from the right), back up = pop, tab switch = fade.
const depthOf = (hash) => (/^#\/missing\//.test(hash) ? 2 : /^#\/set\//.test(hash) ? 1 : 0);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let lastHash = location.hash || '#/';
addEventListener('hashchange', () => {
  const next = location.hash || '#/';
  const d = depthOf(next) - depthOf(lastHash);
  lastHash = next;
  if (!document.startViewTransition || reduceMotion.matches || document.hidden) { route(); scrollTo(0, 0); updateTopbar(); return; }
  document.documentElement.dataset.nav = d > 0 ? 'push' : d < 0 ? 'pop' : 'fade';
  const vt = document.startViewTransition(() => { route(); if (d > 0 || depthOf(next) === 0) scrollTo(0, 0); updateTopbar(); });
  vt.ready.catch(() => {}); vt.updateCallbackDone.catch(() => {});  // skipped when another navigation starts first: harmless
  vt.finished.catch(() => {}).finally(() => delete document.documentElement.dataset.nav);
});

function restoreScroll() {
  requestAnimationFrame(() => { scrollTo(0, scrollMemory[currentKey] || 0); updateTopbar(); });
}

// ---------------------------------------------------------------- sets list
async function renderSets(token) {
  setTitle('MOKDEX');
  view.innerHTML = `
    ${summaryHtml()}
    <div class="toolbar"><input class="input" id="set-search" type="search" aria-label="Search sets" placeholder="Search sets" autocomplete="off" enterkeyhint="search"></div>
    <div id="sets-body">${skeletonRows(8)}</div>`;
  drawSummary(token);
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
            ${logo ? `<img class="set-logo" src="${esc(logo)}" alt="" loading="lazy" crossorigin="anonymous">` : `<span class="set-logo ph" aria-hidden="true">${esc(set.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 3))}</span>`}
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
  let again;
  const unsub = store.subscribe(() => {
    if (token !== renderToken) { unsub(); return; }
    draw();
    clearTimeout(again); again = setTimeout(() => token === renderToken && drawSummary(token), 800);
  });
}

// ---------------------------------------------------------------- collection summary (home)
const RANGES = [['30', '30 days'], ['90', '90 days'], ['0', 'All']];
function summaryHtml() {
  const range = localStorage.getItem('pa.valueRange') || '30';
  return `
    <section class="summary" aria-label="Collection summary">
      <div class="stat-label">Collection value</div>
      <div class="hero-value" id="h-value">—</div>
      <div class="hero-sub"><span class="hero-change" id="h-change"></span><span class="note" id="h-note" style="padding:0"></span></div>
      <div class="chart" id="h-chart"></div>
      <div class="segmented compact" id="h-range" role="group" aria-label="Time range">
        ${RANGES.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${v === range}">${l}</button>`).join('')}
      </div>
      <div class="summary-stats">
        <div><b id="h-cards">—</b><span>Cards</span></div>
        <div><b id="h-copies">—</b><span>Copies</span></div>
        <div><b id="h-sets">—</b><span>Sets started</span></div>
        <a href="#/dupes"><b id="h-dupes">—</b><span>Duplicates ›</span></a>
      </div>
    </section>`;
}
function drawSummary(token) {
  if (!$('#h-value')) return;
  const entries = Object.values(store.getCollection().cards).filter((e) => store.totalQty(e) > 0);
  const copies = entries.reduce((a, e) => a + store.totalQty(e), 0);
  $('#h-cards').textContent = entries.length;
  $('#h-copies').textContent = copies;
  $('#h-sets').textContent = new Set(entries.map((e) => e.s)).size;
  $('#h-dupes').textContent = duplicateItems().reduce((a, it) => a + it.spare, 0);
  const drawChart = () => {
    const days = Number(localStorage.getItem('pa.valueRange') || '30');
    const pts = historyRange(days);
    drawLineChart($('#h-chart'), pts, { format: (v) => formatGBP(v) });
    const el = $('#h-change');
    if (pts.length < 2) { el.textContent = ''; return; }
    const diff = pts[pts.length - 1].v - pts[0].v;
    const pctTxt = pts[0].v > 0 ? ` (${diff >= 0 ? '+' : '−'}${Math.abs((diff / pts[0].v) * 100).toFixed(1)}%)` : '';
    el.className = `hero-change ${diff > 0.005 ? 'up' : diff < -0.005 ? 'down' : ''}`;
    el.textContent = `${diff > 0.005 ? '▲' : diff < -0.005 ? '▼' : '■'} ${formatGBP(Math.abs(diff))}${pctTxt} ${days ? `in ${days} days` : 'since you started'}`;
  };
  $('#h-range').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    localStorage.setItem('pa.valueRange', b.dataset.v);
    for (const x of $('#h-range').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
    drawChart();
  };
  drawChart();
  showValue(ownedItems(), $('#h-value'), $('#h-note'), () => token === renderToken && !!$('#h-value'),
    (total) => { recordValue(total, copies); drawChart(); });
}

// ---------------------------------------------------------------- skeletons (grey outlines while loading)
const skeletonRows = (n) => `<div class="group" aria-busy="true" aria-label="Loading">${'<div class="row skel-row"><span class="skel skel-logo"></span><span class="row-main"><span class="skel skel-line"></span><span class="skel skel-line short"></span></span></div>'.repeat(n)}</div>`;
const skeletonGrid = (n) => `<div class="grid" aria-busy="true" aria-label="Loading">${'<div class="card"><span class="card-img skel"></span><span class="skel skel-line short"></span></div>'.repeat(n)}</div>`;
const skeletonSet = () => `<div class="set-hero"><span class="skel" style="width:200px;height:60px"></span><div class="rings"><span class="skel skel-ring"></span><span class="skel skel-ring"></span></div></div>${skeletonGrid(9)}`;

// ---------------------------------------------------------------- set page
async function renderSet(setId, token) {
  setTitle('Loading…', { back: true });
  view.innerHTML = skeletonSet();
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

  const state = { q: '', filter: 'all', layout: localStorage.getItem('pa.setLayout') === 'cards' ? 'cards' : 'master' };
  view.innerHTML = `
    <div class="set-hero">
      <div class="set-hero-glow" id="set-glow" aria-hidden="true"></div>
      ${set.logo ? `<img class="set-hero-logo" src="${esc(logoUrl(set.logo))}" alt="${esc(set.name)}" crossorigin="anonymous">` : `<div class="set-hero-name">${esc(set.name)}</div>`}
      <div class="rings" id="stats"></div>
      <div class="hero-strip">
        <div><span class="stat-label">Value</span><b id="value">—</b><span class="note" id="value-note"></span></div>
        <a href="#/missing/${encodeURIComponent(set.id)}"><span class="stat-label">Missing</span><b id="missing-count">—</b><span class="note">List · eBay links ›</span></a>
      </div>
    </div>
    <div class="set-bar" id="set-bar">
      <div class="set-bar-row">
        <input class="input" id="card-search" type="search" aria-label="Search cards by name or number" placeholder="Search name or number" autocomplete="off" enterkeyhint="search">
        <button class="btn view-btn" id="view-btn" type="button" aria-haspopup="dialog">${ICON_FILTER}<span id="view-label">All</span></button>
      </div>
      <div class="fin-cols" id="fin-cols" aria-hidden="true"></div>
    </div>
    <div class="grid" id="grid"></div>
    <nav class="jump" id="jump" aria-label="Jump to card number" hidden></nav>`;

  const grid = $('#grid');
  setGlow(set, $('#set-glow'));
  $('#card-search').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); drawGrid(); });
  // Finishes this set is printed in, in order: these are the master view's columns.
  const kinds = ['normal', 'reverse', 'holo', 'firstEdition'].filter((k) => set.cards.some((c) => c.variants.includes(k)));
  const FILTERS = [['all', 'All'], ['owned', 'Owned'], ['missing', 'Missing']];
  // View menu: what to show + layout, in a small sheet (keeps the bar above the cards to one row).
  $('#view-btn').onclick = () => {
    const seg = (name, opts, cur) => `<div class="segmented" role="group" data-k="${name}">${opts.map(([v, l]) =>
      `<button type="button" data-v="${v}" aria-pressed="${v === cur}">${l}</button>`).join('')}</div>`;
    sheet.dataset.card = '';
    sheet.innerHTML = `
      <div class="grabber"></div>
      <button class="sheet-close" type="button" aria-label="Close">${ICON_CLOSE}</button>
      <div class="sheet-title" tabindex="-1" style="text-align:center;margin:6px 0 14px">View</div>
      <h3 class="section-title">Show</h3>
      ${seg('filter', FILTERS, state.filter)}
      <h3 class="section-title">Layout</h3>
      ${seg('layout', [['master', 'Master set · every finish'], ['cards', 'One per card']], state.layout)}
      <p class="note">Master set shows every finish of every card side by side: ${kinds.map((k) => VARIANT_LABEL[k] || k).join(', ')}.</p>
      <button class="btn primary block" type="button" id="view-done" style="margin-top:10px">Done</button>`;
    sheet.querySelector('.sheet-close').onclick = closeSheet;
    $('#view-done', sheet).onclick = closeSheet;
    for (const g of sheet.querySelectorAll('.segmented')) {
      g.onclick = (e) => {
        const b = e.target.closest('button'); if (!b) return;
        for (const x of g.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
        if (g.dataset.k === 'filter') state.filter = b.dataset.v;
        else { state.layout = b.dataset.v; localStorage.setItem('pa.setLayout', state.layout); }
        drawGrid(); scrollTo({ top: Math.min(scrollY, $('#set-bar').offsetTop - 60) });
      };
    }
    showSheet();
  };
  grid.addEventListener('click', (e) => {
    const el = e.target.closest('.card');
    if (!el) return;
    const card = set.cards.find((c) => c.id === el.dataset.id);
    if (card) openCardSheet(card, set, el.dataset.v);
  });

  const slotOwned = (card, v) => (store.getEntry(card.id)?.q?.[v] || 0) > 0;
  function matchesSlot(card, v) {
    if (state.filter === 'owned') return slotOwned(card, v);
    if (state.filter === 'missing') return !slotOwned(card, v);
    return true;
  }

  function matchesQuery(card) {
    const q = state.q;
    if (q) {
      const num = q.match(/^#?(\d+)(?:\/\d*)?$/);
      if (num) { if (parseInt(card.localId, 10) !== parseInt(num[1], 10)) return false; }
      else if (!card.name.toLowerCase().includes(q) && !card.localId.toLowerCase().includes(q)) return false;
    }
    return true;
  }
  function matches(card) {
    if (!matchesQuery(card)) return false;
    if (state.filter === 'owned') return store.isOwned(card.id);
    if (state.filter === 'missing') return !store.isOwned(card.id);
    return true;
  }

  function drawStats() {
    // Main set: cards owned in any finish. Master set: every finish of every card (normal, reverse holo, holo…).
    let main = 0, master = 0, mainTotal = 0;
    for (const c of set.cards) {
      const q = store.getEntry(c.id)?.q || {};
      if (isMainSet(c, set.official)) { mainTotal++; if (store.isOwned(c.id)) main++; }
      for (const v of c.variants) if (q[v] > 0) master++;
    }
    const mainOf = set.official || mainTotal;
    const masterOf = masterSlots(set);
    const first = !$('#stats').firstElementChild;
    $('#stats').innerHTML = ringHtml('Main set', main, mainOf) + ringHtml('Master set', master, masterOf, 'every finish');
    if (first) animateRings($('#stats'));
    $('#missing-count').innerHTML = `${mainOf - main}<small> main · ${masterOf - master} master</small>`;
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
    const master = state.layout === 'master' && kinds.length > 1;  // one finish only: the plain grid says it all
    const label = FILTERS.find(([v]) => v === state.filter)[1];
    $('#view-label').textContent = state.layout === 'cards' ? `${label} · per card` : label;
    $('#view-btn').classList.toggle('on', state.filter !== 'all' || state.layout === 'cards');
    $('#fin-cols').hidden = !master;
    $('#fin-cols').style.setProperty('--cols', kinds.length);
    $('#fin-cols').innerHTML = kinds.map((k) => `<span>${esc(VARIANT_LABEL[k] || k)}</span>`).join('');
    for (const c of set.cards) {
      // Master layout: one row per card (number + name once), its finishes side by side underneath.
      const vs = master && matchesQuery(c) ? c.variants.filter((v) => matchesSlot(c, v)) : [];
      if (master ? !vs.length : !matches(c)) continue;
      if (!dividerShown && !isMainSet(c, set.official) && set.official) {
        dividerShown = true;
        parts.push(`<div class="secret-divider">Above ${set.official} · secret rares</div>`);
      }
      parts.push(master ? groupHtml(c, set, vs, kinds) : cardHtml(c, set));
    }
    grid.className = master ? 'master-list' : 'grid';
    grid.innerHTML = parts.join('') || `<div class="empty" style="grid-column:1/-1">No cards match.</div>`;
    drawJump(master);
  }

  // Number index down the right edge (master view): tap or slide to jump through a long set.
  const jump = $('#jump');
  function drawJump(master) {
    const groups = [...grid.querySelectorAll('.mgroup')];
    if (!master || groups.length < 24) { jump.hidden = true; jump.innerHTML = ''; return; }
    const n = Math.min(12, groups.length), picks = [];
    for (let i = 0; i < n; i++) picks.push(Math.round((i * (groups.length - 1)) / (n - 1)));
    jump.innerHTML = [...new Set(picks)].map((i) => `<button type="button" data-i="${i}" tabindex="-1">${esc(groups[i].dataset.num)}</button>`).join('');
    jump.hidden = false;
    onScroll();
  }
  const goTo = (b) => {
    const g = grid.querySelectorAll('.mgroup')[Number(b?.dataset.i)];
    if (!g) return;
    scrollTo({ top: g.getBoundingClientRect().top + scrollY - $('#set-bar').getBoundingClientRect().bottom + 2 });
    for (const x of jump.children) x.classList.toggle('at', x === b);
  };
  const atPoint = (e) => { const t = e.touches?.[0] || e; const el = document.elementFromPoint(jump.getBoundingClientRect().left + 10, t.clientY); return el?.closest?.('#jump button'); };
  jump.addEventListener('touchstart', (e) => { e.preventDefault(); jump.classList.add('dragging'); goTo(atPoint(e)); }, { passive: false });
  jump.addEventListener('touchmove', (e) => { e.preventDefault(); goTo(atPoint(e)); }, { passive: false });
  jump.addEventListener('touchend', () => jump.classList.remove('dragging'));
  jump.addEventListener('click', (e) => goTo(e.target.closest('button')));
  // show the index only once the cards are on screen
  function onScroll() {
    if (token !== renderToken) { removeEventListener('scroll', onScroll); return; }
    if (!jump.hidden) jump.classList.toggle('show', grid.getBoundingClientRect().top < innerHeight * 0.5);
  }
  addEventListener('scroll', onScroll, { passive: true });

  function drawAll() { setTitle(set.name, { back: true }); drawStats(); drawGrid(); }
  drawAll();
  restoreScroll();

  // Repaint only what changed when the collection is edited.
  const unsub = store.subscribe((ids) => {
    if (token !== renderToken) { unsub(); return; }
    drawStats();
    if (!ids || state.filter !== 'all') { drawGrid(); return; }
    for (const id of ids) {
      const card = set.cards.find((c) => c.id === id);
      if (!card) continue;
      const group = grid.querySelector(`.mgroup[data-id="${CSS.escape(id)}"]`);
      if (group) {
        const had = new Set([...group.querySelectorAll('.slot.owned')].map((t) => t.dataset.v));
        group.outerHTML = groupHtml(card, set, card.variants, kinds);
        // newly owned finish: a little pop and a gold sweep
        for (const t of grid.querySelectorAll(`.mgroup[data-id="${CSS.escape(id)}"] .slot.owned`)) if (!had.has(t.dataset.v)) t.classList.add('just-owned');
        continue;
      }
      const el = grid.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
      if (el) el.outerHTML = cardHtml(card, set);
    }
  });
}

function cardHtml(c, set) {
  const entry = store.getEntry(c.id);
  const qty = store.totalQty(entry);
  const img = imageUrl(c, 'low');
  return `
    <button type="button" class="card ${qty ? 'owned' : 'missing'}" data-id="${esc(c.id)}" aria-label="${esc(c.name)} ${esc(displayNumber(c, set))}${qty ? `, owned ${qty}` : ', missing'}${c.variants.length > 1 ? `. ${c.variants.map((v) => `${VARIANT_LABEL[v] || v} ${(entry?.q?.[v] || 0) > 0 ? 'owned' : 'missing'}`).join(', ')}` : ''}">
      <span class="card-img">
        ${img ? `<img src="${esc(img)}" alt="" loading="lazy" decoding="async" crossorigin="anonymous">` : `<span class="noimg">${esc(c.name)}</span>`}
        ${qty ? `<span class="badge">${qty}</span>` : ''}
        ${entry?.promo ? '<span class="tagdot">PROMO</span>' : ''}
      </span>
      <span class="card-meta"><b>${esc(c.localId)}</b><span>${esc(c.name)}</span></span>
      ${finishPills(c, entry)}
    </button>`;
}
/**
 * Header glow in the set's own colours, taken from its logo. The top third of a logo is the series badge
 * ("Scarlet & Violet", "Mega Evolution") that every set in the series shares, so it is skipped. Vivid pixels
 * vote by hue; the two strongest hues become two soft light pools. If the logo has no colour (or none
 * exists) the set's last few cards are used instead. Cached per set on this device.
 */
async function setGlow(set, el) {
  const key = `pa.glow5.${set.id}`;
  let g = null;
  try { g = JSON.parse(localStorage.getItem(key)); } catch { /* recompute */ }
  if (!g) {
    const cv = document.createElement('canvas'); cv.width = 60; cv.height = 32;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    const vote = (srcs, votes) => Promise.all(srcs.map(([src, skipTop]) => new Promise((done) => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onerror = done;
      img.onload = () => {
        try {
          const sy = img.naturalHeight * skipTop;
          cx.clearRect(0, 0, 60, 32); cx.drawImage(img, 0, sy, img.naturalWidth, img.naturalHeight - sy, 0, 0, 60, 32);
          const d = cx.getImageData(0, 0, 60, 32).data;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] < 128) continue;
            const r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
            const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), l = (mx + mn) / 2, c = mx - mn;
            if (c < 0.2 || l < 0.1 || l > 0.9) continue;  // greys, near-black, near-white don't vote
            let h = mx === r ? ((gg - b) / c) % 6 : mx === gg ? (b - r) / c + 2 : (r - gg) / c + 4;
            h = (h * 60 + 360) % 360;
            votes[Math.floor(h / 15)] += c;
          }
        } catch { /* tainted canvas: skip */ }
        done();
      };
      img.src = src;
    })));
    let votes = new Array(24).fill(0);
    if (set.logo) await vote([[logoUrl(set.logo), 0.35]], votes);
    if (votes.reduce((x, y) => x + y, 0) < 5) {
      votes = new Array(24).fill(0);
      await vote(set.cards.filter((c) => c.image).slice(-6).map((c) => [imageUrl(c, 'low'), 0]), votes);
    }
  const order = votes.map((v, i) => [v, i]).sort((x, y) => y[0] - x[0]);
    const total = votes.reduce((x, y) => x + y, 0);
    if (total < 5) g = { none: true };
    else {
      const h1 = order[0][1];
      // second colour: the strongest hue at least 45° away, if it has real weight; else a neighbour for depth
      const far = order.find(([v, i]) => Math.min(Math.abs(i - h1), 24 - Math.abs(i - h1)) >= 3 && v > order[0][0] * 0.12);
      g = { h1: h1 * 15 + 7, h2: far ? far[1] * 15 + 7 : h1 * 15 + 37 };
    }
    localStorage.setItem(key, JSON.stringify(g));
  }
  if (g.none || !el.isConnected) return;
  // yellows and yellow-greens turn olive when dimmed: pull them to a clean amber instead
  const clean = (h) => (h >= 45 && h <= 95 ? 40 : h);
  const glow = (h) => (clean(h) === 40 ? 'hsl(40 90% 55%' : `hsl(${h} 80% 50%`);
  el.style.background = `radial-gradient(75% 65% at 20% 8%, ${glow(g.h1)} / 0.42), transparent 70%),
    radial-gradient(70% 60% at 88% 18%, ${glow(g.h2)} / 0.38), transparent 72%)`;
  el.classList.add('on');
}
/** Progress ring: owned / total with the number in the middle. */
function ringHtml(label, have, of, sub = '') {
  const r = 42, len = 2 * Math.PI * r, p = of ? Math.min(1, have / of) : 0;
  return `
    <div class="ring${p >= 1 ? ' full' : p === 0 ? ' zero' : ''}" role="img" aria-label="${esc(label)}: ${have} of ${of}">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="${r}" class="ring-track"/>
        <circle cx="50" cy="50" r="${r}" class="ring-fill" stroke-dasharray="${len.toFixed(1)}"
          stroke-dashoffset="${(len * (1 - p)).toFixed(1)}" data-off="${(len * (1 - p)).toFixed(1)}" data-len="${len.toFixed(1)}"/>
      </svg>
      <div class="ring-num"><b>${have}</b><small>/${of}</small></div>
      <div class="ring-label">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</div>
    </div>`;
}
/** First paint: rings sweep from empty to their value, numbers count up. */
function animateRings(host) {
  if (reduceMotion.matches) return;
  for (const c of host.querySelectorAll('.ring-fill')) {
    c.style.transition = 'none'; c.style.strokeDashoffset = c.dataset.len;
    requestAnimationFrame(() => requestAnimationFrame(() => { c.style.transition = ''; c.style.strokeDashoffset = c.dataset.off; }));
  }
  for (const b of host.querySelectorAll('.ring-num b')) countUp(b, Number(b.textContent), String);
}
/** Counts a number up from 0 (skipped with Reduce Motion). */
function countUp(el, to, format, ms = 700) {
  if (reduceMotion.matches || !(to > 0)) { el.textContent = format(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    el.textContent = format(k < 1 ? (Number.isInteger(to) ? Math.round(to * e) : to * e) : to);
    if (k < 1 && el.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
const FINISH_TILE = { normal: 'Normal', reverse: 'Reverse holo', holo: 'Holo', firstEdition: '1st edition' };
/** Master-set tile: one card in one finish. Reverse/holo tiles carry a foil sheen and a label. */
function slotHtml(c, set, v) {
  const entry = store.getEntry(c.id);
  const qty = entry?.q?.[v] || 0;
  const img = imageUrl(c, 'low');
  const label = FINISH_TILE[v] || VARIANT_LABEL[v] || v;
  return `
    <button type="button" class="card slot fin-${esc(v)} ${qty ? 'owned' : 'missing'}" data-id="${esc(c.id)}" data-v="${esc(v)}" aria-label="${esc(c.name)} ${esc(displayNumber(c, set))}, ${esc(label)}${qty ? `, owned ${qty}` : ', missing'}">
      <span class="card-img">
        ${img ? `<img src="${esc(img)}" alt="" loading="lazy" decoding="async" crossorigin="anonymous">` : `<span class="noimg">${esc(c.name)}</span>`}
        ${v === 'normal' ? '' : '<span class="foil-sheen"></span>'}
        ${qty ? `<span class="badge">${qty}</span>` : ''}
        ${entry?.promo ? '<span class="tagdot">PROMO</span>' : ''}
      </span>

    </button>`;
}
/** Master-set row: "001 · Tropius  1/2", then that card's finishes side by side. */
function groupHtml(c, set, vs, kinds) {
  const q = store.getEntry(c.id)?.q || {};
  const have = c.variants.filter((v) => q[v] > 0).length;
  const done = have === c.variants.length;
  // one column per finish the set has, so Normal / Reverse / Holo line up down the page
  const cells = kinds.map((k) => (vs.includes(k) ? slotHtml(c, set, k)
    : c.variants.includes(k) ? '<span class="slot-gap"></span>'
      : '<span class="slot-none" aria-hidden="true"><i></i></span>'));
  return `
    <section class="mgroup${done ? ' done' : ''}" data-id="${esc(c.id)}" data-num="${esc(c.localId)}">
      <div class="mgroup-head"><b>${esc(c.localId)}</b><span class="mgroup-name">${esc(c.name)}</span>
        <span class="mgroup-count">${done ? '✓ ' : ''}${have}/${c.variants.length}</span></div>
      <div class="mgroup-tiles" style="--cols:${kinds.length}">${cells.join('')}</div>
    </section>`;
}
const FINISH_SHORT = { normal: 'N', reverse: 'R', holo: 'H', firstEdition: '1st' };
/** Small markers under a card tile, one per finish it's printed in: filled = you have it. */
function finishPills(c, entry) {
  if (c.variants.length < 2) return '';
  const q = entry?.q || {};
  return `<span class="finishes" aria-hidden="true">${c.variants.map((v) => `<i class="${q[v] > 0 ? 'have' : ''}" title="${VARIANT_LABEL[v] || v}">${FINISH_SHORT[v] || v}</i>`).join('')}</span>`;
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

/** "1 Normal, 2 Reverse Holo" for an entry's owned finishes. */
function ownedList(e) {
  return Object.entries(e?.q || {}).filter(([, n]) => n > 0).map(([v, n]) => `${n} ${VARIANT_LABEL[v] || v}`).join(', ');
}

/** Spare copies: anything above one per card per finish, as { cardId, setId, localId, variant, spare, qty }. */
function duplicateItems() {
  const items = [];
  for (const [cardId, e] of Object.entries(store.getCollection().cards)) {
    for (const [variant, qty] of Object.entries(e.q || {})) if (qty > 1) items.push({ cardId, setId: e.s, localId: e.l, variant, qty, spare: qty - 1 });
  }
  return items;
}

/** Fills valueEl with the £ total of items, filling in as prices load. alive() stops stale updates. */
async function showValue(items, valueEl, noteEl, alive, onDone) {
  if (!items.length) { valueEl.textContent = formatGBP(0); noteEl.textContent = 'Add cards to see their value'; onDone?.(0); return; }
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
  // all prices already known: count the value up for a moment of polish; otherwise fill in as prices arrive
  if (!todo.length && valueEl.textContent === '—') { paint(); countUp(valueEl, total, (v) => `≈ ${formatGBP(v)}`); }
  else paint();
  if (todo.length) await priceMany(todo, (it, p) => { add(it, p); paint(); });
  if (alive()) onDone?.(total);
}

/** eBay UK: Buy It Now, UK sellers only, lowest price + postage first. */
function ebayUrl(card, set, variant = null) {
  const q = `${card.name} ${displayNumber(card, set)}${variant === 'reverse' ? ' reverse holo' : ''}`;
  return `https://www.ebay.co.uk/sch/i.html?_nkw=${encodeURIComponent(q).replace(/%20/g, '+')}&LH_BIN=1&LH_PrefLoc=1&_sop=15`;
}

// ---------------------------------------------------------------- missing list
async function renderMissing(setId, token) {
  setTitle('Missing', { back: true });
  view.innerHTML = skeletonRows(8);
  let set;
  try { set = await getSet(setId); } catch {
    if (token !== renderToken) return;
    view.innerHTML = `<div class="empty">Couldn’t load this set.<br><br><button class="btn" id="retry">Try again</button></div>`;
    $('#retry').onclick = () => route();
    return;
  }
  if (token !== renderToken) return;
  setTitle(`Missing · ${set.name}`, { back: true });

  // master by default, like the set page (pa.missingScope2: the old saved choice defaulted to main)
  const state = { scope: localStorage.getItem('pa.missingScope2') || (localStorage.getItem('pa.setLayout') === 'cards' ? 'main' : 'master'), sort: 'number' };
  const prices = new Map();  // cardId -> { gbp }
  const canShare = !!navigator.share;
  view.innerHTML = `
    <div class="hero-strip panel">
      <div><span class="stat-label">Missing</span><b id="m-count">—</b><span class="note">${esc(set.name)}</span></div>
      <div><span class="stat-label">To complete</span><b id="m-cost">—</b><span class="note" id="m-note"></span></div>
    </div>
    <div class="segmented" id="scope" role="group" aria-label="Which set" style="margin-bottom:10px">
      <button type="button" data-v="master">Master set · every finish</button>
      <button type="button" data-v="main">Main set</button>
    </div>
    <div class="toolbar-row list-tools">
      <div class="segmented compact" id="sort" role="group" aria-label="Sort" style="flex:1">
        <button type="button" data-v="number">Number</button>
        <button type="button" data-v="price">Price</button>
      </div>
      <button class="icon-btn" id="copy" type="button" aria-label="Copy list">${ICON_COPY}</button>
      ${canShare ? `<button class="icon-btn" id="share" type="button" aria-label="Share list">${ICON_SHARE}</button>` : ''}
    </div>
    <div class="group" id="m-list"></div>`;

  const list = $('#m-list');
  // Main set: cards you have in no finish. Master set: every card × finish you don't have (one row each).
  const missing = () => {
    if (state.scope !== 'master') return set.cards.filter((c) => !store.isOwned(c.id) && isMainSet(c, set.official)).map((c) => ({ c, v: defaultVariant(c), slot: false }));
    const out = [];
    for (const c of set.cards) { const q = store.getEntry(c.id)?.q || {}; for (const v of c.variants) if (!(q[v] > 0)) out.push({ c, v, slot: true }); }
    return out;
  };
  const key = (it) => `${it.c.id}|${it.v}`;
  const priceOf = (it) => prices.get(key(it))?.gbp;

  function sorted(items) {
    if (state.sort !== 'price') return items;
    return [...items].sort((a, b) => (priceOf(b) ?? -1) - (priceOf(a) ?? -1));
  }

  function rowHtml(it) {
    const { c, v, slot } = it;
    const img = imageUrl(c, 'low');
    const p = prices.get(key(it));
    return `
      <div class="row miss-row" data-id="${esc(c.id)}" data-v="${esc(v)}">
        <button type="button" class="miss-open" aria-label="Open ${esc(c.name)}${slot ? `, ${esc(VARIANT_LABEL[v] || v)}` : ''}">
          <span class="thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" crossorigin="anonymous">` : ''}</span>
          <span class="row-main">
            <span class="row-title">${esc(c.name)}</span>
            <span class="row-sub">${esc(displayNumber(c, set))} · <b class="finish-name${v === 'normal' ? '' : ' foil'}">${esc(VARIANT_LABEL[v] || v)}</b>${slot ? '' : c.variants.length > 1 ? ' <span class="or-more">or any finish</span>' : ''}</span>
          </span>
          <span class="price" data-price="${esc(key(it))}">${p ? (p.gbp != null ? formatGBP(p.gbp) : '—') : '…'}</span>
        </button>
        <a class="btn ebay" href="${esc(ebayUrl(c, set, slot ? v : null))}" target="_blank" rel="noopener noreferrer">eBay</a>
      </div>`;
  }

  function drawTotals(items) {
    const of = state.scope === 'master' ? masterSlots(set) : (set.official || set.cards.filter((c) => isMainSet(c, set.official)).length);
    $('#m-count').innerHTML = `${items.length}<small>/${of}</small>`;
    let total = 0, known = 0;
    for (const it of items) { const g = priceOf(it); if (prices.has(key(it))) known++; if (g != null) total += g; }
    $('#m-cost').textContent = items.length ? `≈ ${formatGBP(total)}` : formatGBP(0);
    $('#m-note').textContent = known < items.length ? `Pricing ${known} of ${items.length}…`
      : items.length ? (state.scope === 'master' ? 'Each finish, market price' : 'Standard printing, market price') : '';
  }

  function draw() {
    for (const [id, v] of [['scope', state.scope], ['sort', state.sort]]) {
      for (const b of $(`#${id}`).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === v));
    }
    const items = missing();
    list.innerHTML = items.length ? sorted(items).map(rowHtml).join('') : `<div class="empty">Nothing missing. ${state.scope === 'master' ? 'Master' : 'Main'} set complete!</div>`;
    drawTotals(items);
    loadPrices(items);
  }

  let loading = false;
  async function loadPrices(items) {
    const todo = items.filter((it) => !prices.has(key(it)));
    if (!todo.length || loading) return;
    loading = true;
    await priceMany(todo.map((it) => ({ cardId: it.c.id, variant: it.v, key: key(it) })), (it, p) => {
      if (token !== renderToken) return;
      prices.set(it.key, p);
      const el = list.querySelector(`[data-price="${CSS.escape(it.key)}"]`);
      if (el) el.textContent = p.gbp != null ? formatGBP(p.gbp) : '—';
      drawTotals(missing());
    });
    loading = false;
    if (token === renderToken && state.sort === 'price') draw();
    else if (token === renderToken && missing().some((it) => !prices.has(key(it)))) loadPrices(missing());
  }

  $('#scope').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.scope = b.dataset.v; localStorage.setItem('pa.missingScope2', state.scope); draw();
  });
  $('#sort').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.sort = b.dataset.v; draw();
  });
  list.addEventListener('click', (e) => {
    const open = e.target.closest('.miss-open'); if (!open) return;
    const card = set.cards.find((c) => c.id === open.parentElement.dataset.id);
    if (card) openCardSheet(card, set, open.parentElement.dataset.v);
  });

  function listText() {
    const items = sorted(missing());
    const label = state.scope === 'master' ? 'master set' : 'main set';
    const lines = items.map((it) => {
      const g = priceOf(it);
      return `${displayNumber(it.c, set)} ${it.c.name}${it.slot ? ` (${VARIANT_LABEL[it.v] || it.v})` : ''}${g != null ? ` ≈ ${formatGBP(g)}` : ''}`;
    });
    return `${set.name}: missing ${items.length} (${label})\n${lines.join('\n')}`;
  }
  $('#copy').onclick = async () => {
    try { await navigator.clipboard.writeText(listText()); toast('Missing list copied'); }
    catch { toast('Couldn’t copy. Try Share instead.'); }
  };
  if (canShare) $('#share').onclick = () => navigator.share({ title: `Missing from ${set.name}`, text: listText() }).catch(() => {});

  draw();
  const unsub = store.subscribe(() => { if (token !== renderToken) { unsub(); return; } draw(); });
}

// ---------------------------------------------------------------- duplicates
async function renderDupes(token) {
  setTitle('Duplicates');
  view.innerHTML = skeletonRows(4);
  if (!seriesCache) { try { seriesCache = await getSeriesIndex(); } catch { /* order by name instead */ } }
  if (token !== renderToken) return;
  const setOrder = new Map();
  (seriesCache || []).forEach((s) => s.sets.forEach((x) => setOrder.set(x.id, setOrder.size)));
  const sets = new Map();     // setId -> set detail (names, images)
  const prices = new Map();   // cardId|variant -> { gbp }
  const state = { sort: localStorage.getItem('pa.dupSort') || 'set' };
  const canShare = !!navigator.share;
  view.innerHTML = `
    <div class="hero-strip panel">
      <div><span class="stat-label">Spare copies</span><b id="d-count">—</b><span class="note" id="d-cards"></span></div>
      <div><span class="stat-label">Spares worth</span><b id="d-value">—</b><span class="note" id="d-note"></span></div>
    </div>
    <div class="toolbar-row list-tools">
      <div class="segmented compact" id="d-sort" role="group" aria-label="Sort" style="flex:1">
        <button type="button" data-v="set">By set</button>
        <button type="button" data-v="price">By price</button>
      </div>
      <button class="icon-btn" id="d-copy" type="button" aria-label="Copy trade list">${ICON_COPY}</button>
      ${canShare ? `<button class="icon-btn" id="d-share" type="button" aria-label="Share trade list">${ICON_SHARE}</button>` : ''}
    </div>
    <div id="d-list">${skeletonRows(4)}</div>
    <p class="note">A duplicate is a second copy of the same card in the same finish. A reverse holo of a card you have as normal counts as a different card.</p>`;
  const list = $('#d-list');
  const key = (it) => `${it.cardId}|${it.variant}`;
  const cardOf = (it) => sets.get(it.setId)?.cards.find((c) => c.id === it.cardId);
  const priceOf = (it) => prices.get(key(it))?.gbp;

  async function loadSets(items) {
    const ids = [...new Set(items.map((it) => it.setId))].filter((id) => !sets.has(id));
    await Promise.all(ids.map(async (id) => { try { sets.set(id, await getSet(id)); } catch { /* shown by id */ } }));
  }

  function rowHtml(it) {
    const c = cardOf(it), set = sets.get(it.setId);
    const img = c && imageUrl(c, 'low');
    const p = prices.get(key(it));
    return `
      <div class="row miss-row" data-key="${esc(key(it))}">
        <button type="button" class="miss-open" aria-label="Open ${esc(c?.name || it.cardId)}">
          <span class="thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" crossorigin="anonymous">` : ''}</span>
          <span class="row-main">
            <span class="row-title">${esc(c?.name || it.cardId)}</span>
            <span class="row-sub">${esc(c && set ? displayNumber(c, set) : it.localId)} · <b class="finish-name${it.variant === 'normal' ? '' : ' foil'}">${esc(VARIANT_LABEL[it.variant] || it.variant)}</b></span>
          </span>
          <span class="dup-count">×${it.spare}<small>spare</small></span>
          <span class="price" data-price="${esc(key(it))}">${p ? (p.gbp != null ? formatGBP(p.gbp) : '—') : '…'}</span>
        </button>
        <button type="button" class="btn ebay dup-minus" aria-label="Remove one copy (traded or sold)">−1</button>
      </div>`;
  }

  function sorted(items) {
    if (state.sort === 'price') return [...items].sort((a, b) => (priceOf(b) ?? -1) - (priceOf(a) ?? -1));
    return [...items].sort((a, b) => (setOrder.get(a.setId) ?? 1e9) - (setOrder.get(b.setId) ?? 1e9) || a.setId.localeCompare(b.setId)
      || (parseInt(a.localId, 10) || 0) - (parseInt(b.localId, 10) || 0) || a.variant.localeCompare(b.variant));
  }

  function drawTotals(items) {
    const spare = items.reduce((n, it) => n + it.spare, 0);
    $('#d-count').textContent = spare;
    $('#d-cards').textContent = items.length ? `${items.length} card${items.length === 1 ? '' : 's'}` : '';
    let total = 0, known = 0;
    for (const it of items) { if (prices.has(key(it))) known++; const g = priceOf(it); if (g != null) total += g * it.spare; }
    $('#d-value').textContent = items.length ? `≈ ${formatGBP(total)}` : formatGBP(0);
    $('#d-note').textContent = known < items.length ? `Pricing ${known} of ${items.length}…` : items.length ? 'Market prices' : '';
  }

  async function draw() {
    for (const b of $('#d-sort').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === state.sort));
    const items = duplicateItems();
    await loadSets(items);
    if (token !== renderToken) return;
    const rows = sorted(items);
    if (!rows.length) list.innerHTML = '<div class="empty">No duplicates yet. When you scan or add a card you already have in the same finish, it shows up here.</div>';
    else if (state.sort === 'set') {
      const html = [];
      let cur = null;
      for (const it of rows) {
        if (it.setId !== cur) { if (cur) html.push('</div>'); cur = it.setId; html.push(`<h2 class="section-title">${esc(sets.get(cur)?.name || cur)}</h2><div class="group">`); }
        html.push(rowHtml(it));
      }
      html.push('</div>');
      list.innerHTML = html.join('');
    } else list.innerHTML = `<div class="group">${rows.map(rowHtml).join('')}</div>`;
    drawTotals(items);
    loadPrices(items);
  }

  let loading = false;
  async function loadPrices(items) {
    const todo = items.filter((it) => !prices.has(key(it)));
    if (!todo.length || loading) return;
    loading = true;
    await priceMany(todo.map((it) => ({ cardId: it.cardId, variant: it.variant, key: key(it) })), (it, p) => {
      if (token !== renderToken) return;
      prices.set(it.key, p);
      const el = list.querySelector(`[data-price="${CSS.escape(it.key)}"]`);
      if (el) el.textContent = p.gbp != null ? formatGBP(p.gbp) : '—';
      drawTotals(duplicateItems());
    });
    loading = false;
    if (token === renderToken && state.sort === 'price') draw();
  }

  $('#d-sort').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.sort = b.dataset.v; localStorage.setItem('pa.dupSort', state.sort); draw();
  });
  list.addEventListener('click', (e) => {
    const row = e.target.closest('.miss-row'); if (!row) return;
    const it = duplicateItems().find((x) => key(x) === row.dataset.key); if (!it) return;
    const c = cardOf(it), set = sets.get(it.setId);
    if (e.target.closest('.dup-minus')) {
      const card = c || { id: it.cardId, localId: it.localId };
      store.removeOne(card, it.setId, it.variant);
      toast(`Removed one ${c?.name || it.cardId}`, { label: 'Undo', run: () => store.addScanned(card, it.setId, it.variant) });
    } else if (c && set) openCardSheet(c, set);
  });

  function listText() {
    const lines = sorted(duplicateItems()).map((it) => {
      const c = cardOf(it), set = sets.get(it.setId), g = priceOf(it);
      return `${it.spare}× ${c?.name || it.cardId} ${c && set ? displayNumber(c, set) : it.localId} ${set ? `(${set.name})` : ''} ${VARIANT_LABEL[it.variant] || it.variant}${g != null ? ` ≈ ${formatGBP(g)}` : ''}`.replace(/\s+/g, ' ').trim();
    });
    return `My duplicates (${lines.length})\n${lines.join('\n')}`;
  }
  $('#d-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(listText()); toast('Trade list copied'); }
    catch { toast('Couldn’t copy. Try Share instead.'); }
  };
  if (canShare) $('#d-share').onclick = () => navigator.share({ title: 'My duplicates', text: listText() }).catch(() => {});

  await draw();
  restoreScroll();
  const unsub = store.subscribe(() => { if (token !== renderToken) { unsub(); return; } draw(); });
}

// ---------------------------------------------------------------- card sheet
const sheet = $('#sheet');
const backdrop = $('#sheet-backdrop');
backdrop.addEventListener('click', closeSheet);
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

let sheetOpener = null;
const behindSheet = () => [view, $('#topbar'), $('.tabbar')];
/** Shows the sheet as a modal: page behind is inert, focus goes to the sheet's title (returned on close). */
function showSheet() {
  if (sheet.hidden) sheetOpener = document.activeElement;
  sheet.hidden = false;
  backdrop.hidden = false;
  for (const el of behindSheet()) el.inert = true;
  focusSheet();
}
function focusSheet() {
  const t = sheet.querySelector('.sheet-title');
  sheet.setAttribute('aria-label', t?.textContent.trim() || 'Card');
  const target = t || sheet.querySelector('.sheet-close');
  if (!target) return;
  if (t) t.tabIndex = -1;
  target.focus({ preventScroll: true });
}
function closeSheet() {
  const wasOpen = !sheet.hidden;
  sheet.hidden = true;
  backdrop.hidden = true;
  sheet.innerHTML = '';
  for (const el of behindSheet()) el.inert = false;
  sheet.style.transform = ''; sheet.style.transition = ''; backdrop.style.opacity = '';
  if (wasOpen && sheetOpener) {
    // the grid may have been redrawn while the sheet was open: find the same card again by its id
    const id = sheetOpener.dataset?.id || sheetOpener.closest?.('[data-id],[data-key]')?.dataset.id;
    const row = !sheetOpener.isConnected && id ? view.querySelector(`[data-id="${CSS.escape(id)}"]`) : null;
    const back = sheetOpener.isConnected ? sheetOpener : row?.matches('button, a') ? row : row?.querySelector('button, a');
    back?.focus({ preventScroll: true });
  }
  sheetOpener = null;
}

// Swipe down to close (phone layout): drag the grabber or, when the sheet is scrolled to the top, the sheet itself.
// Closes past a third of its height or on a quick flick; otherwise springs back. Touch events so the drag can
// stop the page from scrolling (pointer events get cancelled by iOS scrolling).
{
  let drag = null;
  const phone = matchMedia('(max-width: 699px)');
  sheet.addEventListener('touchstart', (e) => {
    if (!phone.matches || e.touches.length !== 1) return;
    const onGrab = !!e.target.closest('.grabber');
    if (!onGrab && (sheet.scrollTop > 0 || e.target.closest('input, select, textarea, .chart, .tilt'))) return;
    drag = { y: e.touches[0].clientY, t: performance.now(), dy: 0, on: onGrab };
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (!drag) return;
    const dy = e.touches[0].clientY - drag.y;
    if (!drag.on) {
      if (dy > 6 && sheet.scrollTop <= 0) drag.on = true;
      else if (Math.abs(dy) > 6) { drag = null; return; }
      else return;
    }
    e.preventDefault();
    drag.dy = Math.max(0, dy) + Math.min(0, dy) * 0.15;  // rubber-band a little when pulled up
    sheet.style.transition = 'none';
    sheet.style.transform = `translateY(${drag.dy}px)`;
    backdrop.style.opacity = String(Math.max(0.2, 1 - drag.dy / sheet.offsetHeight));
  }, { passive: false });
  const end = () => {
    if (!drag) return;
    const { dy, t, on } = drag; drag = null;
    if (!on) return;
    const speed = dy / Math.max(1, performance.now() - t);  // px per ms
    const ease = 'cubic-bezier(0.2, 0.9, 0.3, 1)';
    if (dy > sheet.offsetHeight / 3 || (speed > 0.5 && dy > 40)) {
      sheet.style.transition = `transform 0.22s ${ease}`;
      sheet.style.transform = 'translateY(100%)';
      backdrop.style.transition = 'opacity 0.22s'; backdrop.style.opacity = '0';
      setTimeout(() => { backdrop.style.transition = ''; closeSheet(); }, 220);
    } else {
      sheet.style.transition = `transform 0.32s ${ease}`;
      sheet.style.transform = '';
      backdrop.style.opacity = '';
    }
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);
}

function etbOptions(selected) {
  const opts = ['<option value="">Not from an ETB</option>'];
  for (const s of seriesCache || []) {
    if (s.id === 'tcgp') continue;  // TCG Pocket is digital-only: no boxes
    opts.push(`<optgroup label="${esc(s.name)}">`);
    for (const set of s.sets) opts.push(`<option value="${esc(set.id)}"${set.id === selected ? ' selected' : ''}>${esc(set.name)}</option>`);
    opts.push('</optgroup>');
  }
  return opts.join('');
}

async function openCardSheet(card, set, focusV) {
  if (!seriesCache) { try { seriesCache = await getSeriesIndex(); } catch { /* ETB list just stays empty */ } }
  const draw = () => {
    const e = store.getEntry(card.id);
    const img = imageUrl(card, 'high');
    // finishes it's printed in, plus any you've already recorded (kept visible even if the data changes)
    const finishes = [...new Set([...card.variants, ...Object.keys(e?.q || {}).filter((k) => e.q[k] > 0)])];
    // the finish the big card shines as: the tile you tapped, else one you own, else its first printing
    const shineFinish = focusV || finishes.find((v) => e?.q?.[v] > 0) || finishes[0];
    sheet.innerHTML = `
      <div class="grabber"></div>
      <button class="sheet-close" type="button" aria-label="Close">${ICON_CLOSE}</button>
      <div class="sheet-hero">
        <div class="tilt" data-fin="${esc(shineFinish)}">
          <div class="tilt-card">
            ${img ? `<img src="${esc(img)}" alt="${esc(card.name)}" crossorigin="anonymous">` : `<span class="noimg">${esc(card.name)}</span>`}
            <span class="tilt-foil"></span><span class="tilt-glare"></span>
          </div>
        </div>
        <div class="sheet-title">${esc(card.name)}</div>
        <div class="sheet-sub">${esc(displayNumber(card, set))} · ${esc(set.name)}${isMainSet(card, set.official) ? '' : ' · secret'}</div>
        ${card.variants.length > 1 || card.variants[0] !== 'normal' ? `<div class="sheet-fin" id="sheet-fin">${esc(VARIANT_LABEL[shineFinish] || shineFinish)}</div>` : ''}
      </div>
      <h3 class="section-title">Owned</h3>
      <div class="group" style="padding:0 14px">
        ${finishes.map((v) => `
          <div class="variant-row${v === focusV && finishes.length > 1 ? ' focus' : ''}">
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
      <h3 class="section-title">Where it came from</h3>
      <div class="group" style="padding:4px 14px 12px">
        <div class="switch-row">
          <label for="promo">Promo card</label>
          <input class="switch" type="checkbox" id="promo" ${e?.promo ? 'checked' : ''}>
        </div>
        <label class="note" for="etb">From an ETB (which set’s Elite Trainer Box)</label>
        <select class="select" id="etb">${etbOptions(e?.etb)}</select>
      </div>`;
    sheet.querySelector('.sheet-close').onclick = closeSheet;
    for (const b of sheet.querySelectorAll('.stepper button')) {
      b.onclick = () => {
        const v = b.dataset.v;
        const cur = store.getEntry(card.id)?.q?.[v] || 0;
        const next = cur + Number(b.dataset.d);
        if (next < 0) return;
        store.setQty(card, set.id, v, next);
        const out = b.parentElement.querySelector('output');
        out.textContent = next;
        out.classList.remove('bump'); void out.offsetWidth; out.classList.add('bump');
        showFinish(v);
        haptic(10);
      };
    }
    const showFinish = (v) => {
      const t = $('.tilt', sheet); if (t) t.dataset.fin = v;
      const f = $('#sheet-fin', sheet); if (f) f.textContent = VARIANT_LABEL[v] || v;
      for (const r of sheet.querySelectorAll('.variant-row')) r.classList.toggle('focus', finishes.length > 1 && r.querySelector('[data-v]')?.dataset.v === v);
    };
    for (const n of sheet.querySelectorAll('.variant-name')) {
      n.onclick = () => showFinish(n.closest('.variant-row').querySelector('[data-v]').dataset.v);
    }
    initTilt($('.tilt', sheet));
    $('#promo', sheet).onchange = (ev) => store.setPromo(card, set.id, ev.target.checked);
    $('#etb', sheet).onchange = (ev) => store.setEtb(card, set.id, ev.target.value);
  };
  draw();
  sheet.dataset.card = card.id;
  showSheet();
  fillSheetPrices(card);
}

/** Card follows your finger in 3D with a light glare; foil finishes get a moving rainbow sheen. */
function initTilt(el) {
  if (!el) return;
  const set = (px, py) => {
    el.style.setProperty('--rx', `${((0.5 - py) * 18).toFixed(2)}deg`);
    el.style.setProperty('--ry', `${((px - 0.5) * 22).toFixed(2)}deg`);
    el.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
    el.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
  };
  const move = (e) => {
    const r = el.getBoundingClientRect();
    const px = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const py = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    el.classList.add('active');
    set(reduceMotion.matches ? 0.5 : px, reduceMotion.matches ? 0.5 : py);
    if (reduceMotion.matches) { el.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`); el.style.setProperty('--my', `${(py * 100).toFixed(1)}%`); }
  };
  const leave = () => { el.classList.remove('active'); set(0.5, 0.5); el.style.removeProperty('--mx'); el.style.removeProperty('--my'); };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerdown', move);
  el.addEventListener('pointerleave', leave);
  el.addEventListener('pointercancel', leave);
  el.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') leave(); });
}

async function fillSheetPrices(card) {
  const sources = new Set();
  let at = 0;
  const current = () => sheet.dataset.card === card.id && !sheet.hidden;
  await Promise.all(card.variants.map(async (v) => {
    let text = '—';
    try {
      const p = await getPrice(card.id, v);
      if (p.gbp != null) { text = `≈ ${formatGBP(p.gbp)}`; sources.add(p.source); at = Math.max(at, p.at || 0); }
    } catch { text = 'offline'; }
    const el = current() && sheet.querySelector(`[data-pv="${v}"]`);
    if (el) el.textContent = text;
  }));
  const note = current() && sheet.querySelector('#price-note');
  if (!note) return;
  const rates = await getRates();
  note.textContent = sources.size
    ? `Prices: ${[...sources].join(' / ')} market price, converted to £${rates.date ? ` at ${new Date(rates.date).toLocaleDateString('en-GB')} rates` : ''}${at ? `, updated ${timeAgo(at)}` : ''}. A guide only.`
    : 'No market price available for this card.';
}

// ---------------------------------------------------------------- scan
// Hover to scan: the camera is watched a few times a second. When a card sits steady in the frame it is
// read automatically (no button). The set you're opening is learned from the first card and used to read
// the next ones quickly; you can also lock it. Each card is logged to the ETB it came from (its own set's
// ETB, or for a promo the box it ships in, from js/etbs.js), and the foil shimmer seen while you hover
// pre-selects reverse holo / holo.
let camStream = null;
function stopCamera() {
  if (camStream) { for (const t of camStream.getTracks()) t.stop(); camStream = null; }
}
const isPromoSet = (set) => /promo/i.test(set.name);
// Reverse-holo learning: shimmer scores of cards the user confirmed (reverse or not), newest 100.
const foilSamples = () => { try { return JSON.parse(localStorage.getItem('pa.foilSamples')) || []; } catch { return []; } };
const addFoilSample = (x) => localStorage.setItem('pa.foilSamples', JSON.stringify([...foilSamples(), x].slice(-100)));
const setName = (id) => seriesCache?.flatMap((s) => s.sets).find((s) => s.id === id)?.name || id;

async function renderScan(token) {
  setTitle('Scan');
  const prefs = {
    lock: localStorage.getItem('pa.scanLock') || '',     // '' = detect the set automatically
    set: localStorage.getItem('pa.scanSet') || '',       // the set being opened (picked or learned)
    logEtb: localStorage.getItem('pa.scanLogEtb') !== '0',
  };
  view.innerHTML = '<div class="spinner"></div>';
  try { seriesCache ||= await getSeriesIndex(); } catch {
    view.innerHTML = '<div class="empty">Couldn’t load the set list. Check your connection.</div>';
    return;
  }
  if (token !== renderToken) return;
  const etbData = await import('./etbs.js');
  scanEngine().then((s) => s.warmUpOcr());

  view.innerHTML = `
    <div class="toolbar">
      <label class="note" for="scan-set">Which ETB are you opening?</label>
      <select class="select" id="scan-set" style="background:var(--surface)">
        <option value="">Work it out from the cards</option>
        ${etbOptions(prefs.lock).replace('<option value="">Not from an ETB</option>', '')}
      </select>
      <div class="switch-row"><label for="scan-log">Log which ETB each card came from</label><input class="switch" type="checkbox" id="scan-log" ${prefs.logEtb ? 'checked' : ''}></div>
    </div>
    <div class="cam" id="cam">
      <video id="cam-video" playsinline muted autoplay></video>
      <div class="cam-guide" id="cam-guide"><span class="cam-corner"></span></div>
      <div class="cam-msg" id="cam-msg">Starting camera…</div>
      <div class="cam-status" id="cam-status" hidden></div>
      <button class="cam-torch" id="cam-torch" type="button" aria-label="Torch" aria-pressed="false" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 2h8l-1 6h-6zM9 8h6v3l-2 4v7h-2v-7l-2-4z"/></svg>
      </button>
    </div>
    <div class="cam-tools" id="cam-tools" hidden>
      <label class="note" for="cam-lens" style="padding:0">Camera</label>
      <select class="select" id="cam-lens" style="background:var(--surface)"></select>
    </div>
    <div class="scan-actions">
      <label class="btn" for="scan-file">Upload photo</label>
      <input type="file" id="scan-file" accept="image/*" hidden>
      <button class="shutter" id="shutter" type="button" aria-label="Read the card now"></button>
      <span class="scan-prep" id="scan-prep"></span>
    </div>
    <p class="note" style="text-align:center">Hold the card flat in the frame: it reads it by itself. While it reads, tilt the card a little so the foil catches the light (that’s how it spots a reverse holo).</p>`;

  const state = { set: null, sigs: null, sigsPromise: null };
  const status = (text) => { const el = $('#cam-status'); if (!el) return; el.hidden = !text; el.textContent = text || ''; };

  $('#scan-set').onchange = (e) => {
    prefs.lock = e.target.value; localStorage.setItem('pa.scanLock', prefs.lock);
    if (prefs.lock) { prefs.set = prefs.lock; localStorage.setItem('pa.scanSet', prefs.set); }
    loadSet();
  };
  $('#scan-log').onchange = (e) => { prefs.logEtb = e.target.checked; localStorage.setItem('pa.scanLogEtb', prefs.logEtb ? '1' : '0'); };

  /** The set being opened: picked, or learned from the last card read. Used to read numbers fast. */
  function learnSet(set) {
    const id = etbData.etbSetOf(set.id) || set.id;  // a Trainer Gallery card means its main set
    if (prefs.lock || isPromoSet(set) || id === prefs.set) return;
    prefs.set = id; localStorage.setItem('pa.scanSet', id);
    loadSet();
  }

  // Load the set and prepare its image matching in the background.
  async function loadSet() {
    const id = prefs.lock || prefs.set;
    state.set = null; state.sigs = null; state.sigsPromise = null;
    if (!id) { $('#scan-prep').textContent = 'Ready'; return; }
    $('#scan-prep').textContent = 'Loading set…';
    try {
      const set = await getSet(id);
      if (token !== renderToken || (prefs.lock || prefs.set) !== id) return;
      state.set = set;
      const scan = await scanEngine();
      state.sigsPromise = scan.setSignatures(set, (done, total) => {
        if (token === renderToken && (prefs.lock || prefs.set) === id) {
          $('#scan-prep').textContent = done < total ? `Getting ${set.name} ready ${done}/${total}` : `Opening: ${set.name}`;
        }
      }).then((s) => { if ((prefs.lock || prefs.set) === id) state.sigs = s; return s; });
    } catch {
      if (token === renderToken) $('#scan-prep').textContent = 'Couldn’t load the set. Check your connection.';
    }
  }

  // ---- camera
  const video = $('#cam-video');
  const msg = $('#cam-msg');
  // iPhones have several back lenses. The plain "Back Camera" (wide) can't focus closer than ~15–20 cm on
  // Pro models, so a card held close is blurry. The virtual "Triple" / "Dual Wide" cameras switch to the
  // ultra-wide's macro mode by themselves, so they're preferred. The choice is remembered (pa.camId).
  const lensRank = (label) => /triple/i.test(label) ? 0 : /dual wide/i.test(label) ? 1 : /dual/i.test(label) ? 2
    : /ultra wide|telephoto/i.test(label) ? 6 : /back|rear|environment/i.test(label) ? 3 : 4;
  const lensName = (label, i) => (label || `Camera ${i + 1}`).replace(/^Back /i, '').replace(/ Camera$/i, '') + (/triple|dual wide/i.test(label) ? ' (auto close-up)' : '');
  const openStream = (deviceId) => navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
      width: { ideal: 3840 }, height: { ideal: 2160 },  // 4K where offered: the collector number is tiny
    },
  });
  const backCameras = async () => (await navigator.mediaDevices.enumerateDevices())
    .filter((d) => d.kind === 'videoinput' && !/front|facetime|user/i.test(d.label));

  async function startCamera(deviceId = localStorage.getItem('pa.camId') || '') {
    if (!navigator.mediaDevices?.getUserMedia) { msg.textContent = 'Camera not available here. Use Upload photo.'; return; }
    try {
      let stream = await openStream(deviceId || null).catch(() => (deviceId ? openStream(null) : Promise.reject()));
      if (token !== renderToken) { for (const t of stream.getTracks()) t.stop(); return; }
      // First time: labels are only readable after permission, so pick the best lens now and switch to it.
      const cams = await backCameras().catch(() => []);
      if (!deviceId && cams.length > 1) {
        const best = [...cams].sort((a, b) => lensRank(a.label) - lensRank(b.label))[0];
        const cur = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
        if (best?.deviceId && best.deviceId !== cur) {
          for (const t of stream.getTracks()) t.stop();
          stream = await openStream(best.deviceId).catch(() => openStream(null));
        }
      }
      if (token !== renderToken) { for (const t of stream.getTracks()) t.stop(); return; }
      stopCamera();
      camStream = stream;
      video.srcObject = stream;
      await video.play().catch(() => {});
      msg.textContent = '';
      const track = stream.getVideoTracks()[0];
      const caps = track.getCapabilities?.() || {};
      // Continuous focus where the browser allows it (close-up cards).
      if (caps.focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      // Lens picker (only when there's a choice).
      const curId = track.getSettings?.().deviceId;
      if (cams.length > 1) {
        $('#cam-tools').hidden = false;
        $('#cam-lens').innerHTML = cams.map((c, i) => `<option value="${esc(c.deviceId)}"${c.deviceId === curId ? ' selected' : ''}>${esc(lensName(c.label, i))}</option>`).join('');
      }
      // Torch (iPhone Safari 17.4+, Android Chrome).
      const torch = $('#cam-torch');
      torch.hidden = !caps.torch;
      torch.setAttribute('aria-pressed', 'false');
      torch.onclick = () => {
        const on = torch.getAttribute('aria-pressed') !== 'true';
        track.applyConstraints({ advanced: [{ torch: on }] }).then(() => torch.setAttribute('aria-pressed', String(on))).catch(() => toast('Couldn’t switch the light on.'));
      };
      live.start();
    } catch (err) {
      msg.textContent = err?.name === 'NotAllowedError'
        ? 'Camera access was blocked. Allow it in Settings › Safari › Camera (or your browser’s site settings), or use Upload photo.'
        : 'Couldn’t start the camera. Use Upload photo instead.';
    }
  }
  $('#cam-lens').onchange = (e) => {
    localStorage.setItem('pa.camId', e.target.value);
    live.stop(); stopCamera(); msg.textContent = 'Switching camera…';
    startCamera(e.target.value);
  };

  /** The guide frame in video pixels, slightly enlarged so the card's edges can be found inside it. */
  function guideArea() {
    const vw = video.videoWidth, vh = video.videoHeight;
    const box = $('#cam').getBoundingClientRect(), g = $('#cam-guide').getBoundingClientRect();
    const scale = Math.max(box.width / vw, box.height / vh);  // object-fit: cover
    const ox = (box.width - vw * scale) / 2, oy = (box.height - vh * scale) / 2;
    const pad = 0.08;
    let x = (g.left - box.left - ox) / scale, y = (g.top - box.top - oy) / scale, w = g.width / scale, h = g.height / scale;
    x -= w * pad; y -= h * pad; w *= 1 + 2 * pad; h *= 1 + 2 * pad;
    x = Math.max(0, x); y = Math.max(0, y); w = Math.min(vw - x, w); h = Math.min(vh - y, h);
    return { x, y, w, h };
  }

  // ---- live hover scanning
  // Every ~140 ms: is there a card, is it the same card as last look, is it holding still?
  // Two steady looks in a row (≈ 0.3 s) start a read. Foil shimmer is collected the whole time
  // the same card is in view, including while it's being read.
  const live = {
    timer: null, prev: null, steady: 0, gone: 0,
    cardThumb: null,      // first thumbnail of the card currently in view
    foil: [],             // foil grids of that card
    attempts: 0,          // failed reads of that card
    doneThumb: null,      // card already shown: wait for a different one
    best: null, bestSharp: 0,  // sharpest still frame of this card (cropped), used for the read
    start() { if (!this.timer) this.tick(); },
    stop() { clearTimeout(this.timer); this.timer = null; },
    async tick() {
      this.timer = setTimeout(() => this.tick(), 140);
      if (token !== renderToken || !camStream) { this.stop(); return; }
      if (document.hidden || !video.videoWidth || !sheet.hidden) return;
      const scan = scanModule && await scanModule;
      if (!scan) { scanEngine(); return; }
      const look = scan.lookAtFrame(video, guideArea());
      if (!look) {
        if (++this.gone >= 3) { this.prev = null; this.steady = 0; this.cardThumb = null; this.foil = []; this.attempts = 0; this.doneThumb = null; this.best = null; this.bestSharp = 0; }
        if (!busy) status('Hold a card in the frame');
        return;
      }
      this.gone = 0;
      // Same card as before? Otherwise start again.
      if (!this.cardThumb || scan.thumbDiff(look.thumb, this.cardThumb) > 38) { this.cardThumb = look.thumb; this.foil = []; this.attempts = 0; this.best = null; this.bestSharp = 0; }
      this.foil.push(look.foil); if (this.foil.length > 24) this.foil.shift();
      const still = scan.thumbDiff(look.thumb, this.prev) < 14;
      this.prev = look.thumb;
      this.steady = still ? this.steady + 1 : 0;
      // Keep the sharpest still frame of this card: the read uses it (a moment of hand shake or refocus
      // blurs the tiny collector number).
      if (still && !busy && look.sharp > this.bestSharp) { this.bestSharp = look.sharp; this.best = scan.extractCard(video, guideArea()); }
      if (busy) return;
      if (this.doneThumb && scan.thumbDiff(look.thumb, this.doneThumb) < 30) { status('Next card'); return; }
      this.doneThumb = null;
      if (this.steady < 2) { status('Hold still…'); return; }
      this.steady = 0;
      // 1st look: only the set being opened (quick). 2nd: every set too. 3rd: show whatever it found.
      const frame = this.best;
      const res = await processCard((s) => frame || s.extractCard(video, guideArea()), { live: true, quick: this.attempts === 0, final: this.attempts >= 2 });
      if (res !== 'shown') { this.best = null; this.bestSharp = 0; }  // try a fresh frame next time
      if (res === 'shown') { this.doneThumb = this.cardThumb; this.attempts = 0; }
      else if (res === 'missed') { this.attempts++; status('Couldn’t read it yet: hold steady, avoid glare'); }
    },
  };

  let busy = false;
  /** Reads a card. Returns 'shown' (sheet opened), 'missed' (live read found nothing sure) or 'error'. */
  async function processCard(getCanvas, { live: isLive = false, quick = false, final = true } = {}) {
    if (busy) return 'error';
    busy = true;
    status('Reading…');
    try {
      const scan = await scanEngine();
      const cardCanvas = getCanvas(scan);
      const result = await identify(scan, cardCanvas, quick);
      if (token !== renderToken) return 'error';
      if (isLive && !result.main && !final) return 'missed';
      // Reverse holo or not is told from the shimmer while the card moves. If the card comes as a reverse holo,
      // ask for a little tilt and keep watching (the loop keeps collecting while busy): ~2 s of frames, at most
      // 2 s extra. Otherwise a short look is enough.
      if (isLive) {
        const canBeReverse = (result.main?.card || result.options?.[0]?.card)?.variants?.includes('reverse');
        const need = canBeReverse ? 14 : 4;
        if (canBeReverse && live.foil.length < need) status('Tilt the card a little…');
        const t0 = performance.now();
        while (live.foil.length < need && performance.now() - t0 < 2000 && token === renderToken) await new Promise((r) => setTimeout(r, 70));
      }
      haptic(25);
      result.foil = isLive || live.foil.length >= 4 ? scan.foilGuess(live.foil, foilSamples()) : null;
      openScanResult(result, cardCanvas);
      return 'shown';
    } catch (err) {
      if (!isLive) toast(err.message || 'Couldn’t read that card. Try again.');
      return 'missed';
    } finally {
      busy = false;
      status('');
    }
  }

  /** In the set being opened first (fast), then every set. */
  async function identify(scan, cardCanvas, quick) {
    if (!state.set && (prefs.lock || prefs.set)) await loadSet();
    const r = state.set ? await identifyInSet(scan, cardCanvas, state.set, quick) : await identifyAnySet(scan, cardCanvas);
    if (r.main) learnSet(r.main.set);
    return r;
  }

  async function identifyInSet(scan, cardCanvas, set, quick = false) {
    const photoSig = scan.signature(cardCanvas);
    const sigs = state.sigs || await Promise.race([state.sigsPromise, new Promise((r) => setTimeout(() => r(null), 4000))]);
    const ranked = sigs ? scan.rankByImage(photoSig, sigs, set.cards) : [];
    const ocr = await withTimeout(scan.readNumber(cardCanvas, { accept: (s) => !!scan.matchInSet(set, [s]) }), 12000, { candidates: [] });
    const hit = scan.matchInSet(set, ocr.candidates);
    const options = ranked.slice(0, 6).map((r) => ({ card: r.card, set }));
    // A misread digit (55 for 57) lands on a real card that looks nothing like the photo: the right card
    // scores 16–36 even on dark photos, a misread neighbour 48+. Then the number isn't trusted.
    const hitScore = hit && sigs?.[hit.card.id] ? scan.distance(photoSig, sigs[hit.card.id]) : null;
    // Distrusted number: either a misread (the right card is a look-alike in this set) or a card from another
    // set whose number also exists here. Checked below (clear picture match, then every set) before falling back.
    let distrusted = null;
    if (hit && hitScore != null && hitScore > 46) {
      const alts = ranked.filter((r) => r.score < LOOKS_SAME + 6 && r.card.id !== hit.card.id).slice(0, 3).map((r) => ({ card: r.card, set }));
      distrusted = { main: null, how: 'several', options: [...alts, { card: hit.card, set }], set, photoSig };
    } else if (hit) {
      return { main: { card: hit.card, set }, how: 'number', options: options.filter((o) => o.card.id !== hit.card.id).slice(0, 3), set, photoSig };
    }
    // Number unreadable: a very clear picture match in this set is good enough.
    const clear = ranked[0] && ranked[0].score < 20 && (!ranked[1] || ranked[0].score < ranked[1].score * 0.7);
    if (clear) return { main: { card: ranked[0].card, set }, how: 'image', options: options.slice(1, 4), set, photoSig };
    // The box's own promo has no "123/191" to read: compare the picture with the promo(s) this ETB ships with.
    const promoIds = etbData.ETBS.find((e) => e.set === set.id)?.promos || [];
    if (promoIds.length) {
      try {
        const promoSet = await getSet(promoIds[0].split('-')[0]);
        const opts = promoIds.map((id) => promoSet.cards.find((c) => c.id === id)).filter(Boolean).map((card) => ({ card, set: promoSet, exact: false }));
        const [best] = await scan.rankOptions(photoSig, opts);
        if (best && best.score < LOOKS_SAME - 4 && (!ranked[0] || best.score < ranked[0].score)) {
          return { main: best, how: 'promo', options: options.slice(0, 3), set, photoSig };
        }
      } catch { /* offline: carry on */ }
    }
    if (quick) return { main: null, how: 'none', options: [], set, photoSig };  // live: the next look searches every set
    // A number that isn't in this set (the box's promo, or a card from another set): look in every set.
    status('Checking other sets…');
    const full = await withTimeout(scan.readNumber(cardCanvas, { mode: 'full' }), 15000, { candidates: [], code: null });
    const found = full.candidates.length ? await scan.matchAnySet(full).catch(() => []) : [];
    const best = found.length ? await scan.rankOptions(photoSig, found) : [];
    // OCR can misread, so a card from another set is only offered if the picture agrees too.
    const looksRight = plausibleOnly(best);
    if (looksRight.length) return { main: confident(looksRight), how: 'several', options: looksRight.slice(0, 6), set, photoSig };
    if (distrusted) return distrusted;
    const lookAlikes = ranked.filter((r) => r.score < LOOKS_SAME + 6).slice(0, 3).map((r) => ({ card: r.card, set }));
    return { main: null, how: lookAlikes.length ? 'image' : 'none', options: lookAlikes, set, photoSig };
  }

  // Picture distance (scan.distance): the right card scores ~15–26 on a phone photo, other cards 30+.
  // A number read with an exact set total is trusted with a looser picture match (dark or glary photos).
  const LOOKS_SAME = 32;
  const plausibleOnly = (ranked) => ranked.filter((o) => o.score < LOOKS_SAME || (o.exact && o.score < 45));
  const confident = (ranked) => {
    const p = plausibleOnly(ranked);
    if (!p.length) return null;
    const clearWinner = p.length === 1 || p[0].score < p[1].score * 0.8;
    return clearWinner && (p[0].exact || p[0].score < LOOKS_SAME - 4) ? p[0] : null;
  };

  async function identifyAnySet(scan, cardCanvas) {
    const photoSig = scan.signature(cardCanvas);
    const ocr = await withTimeout(scan.readNumber(cardCanvas, { mode: 'full' }), 15000, { candidates: [], code: null });
    status('Finding the set…');
    const found = await scan.matchAnySet(ocr);
    const ranked = found.length ? await scan.rankOptions(photoSig, found) : [];
    const main = confident(ranked);
    const plausible = plausibleOnly(ranked);
    if (main) return { main, how: 'number', options: plausible.filter((o) => o !== main).slice(0, 6), photoSig };
    return { main: null, how: plausible.length ? 'several' : 'none', options: plausible.slice(0, 6), photoSig };
  }

  $('#shutter').onclick = () => {
    if (!video.videoWidth) { toast('Camera isn’t ready. Use Upload photo.'); return; }
    haptic(15);
    processCard((scan) => scan.extractCard(video, guideArea()), { live: false });
  };
  $('#scan-file').onchange = async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    const img = new Image();
    img.src = URL.createObjectURL(file);
    try { await img.decode(); } catch { toast('Couldn’t open that photo.'); return; }
    live.foil = [];  // a still photo has no shimmer to go on
    processCard((scan) => scan.extractCard(img), { live: false });
  };

  loadSet();
  startCamera();

  // ---- result sheet
  function openScanResult(result, cardCanvas) {
    let current = result.main;
    let variant = null;
    let etbChoice;  // undefined = automatic; '' = not from an ETB; set id = chosen by hand
    const autoEtb = (card, set) => {
      if (!prefs.logEtb) return null;
      if (prefs.lock) {
        const promoHere = isPromoSet(set) && (etbData.etbsForPromo(card.id).includes(prefs.lock) || !etbData.etbsForPromo(card.id).length);
        return etbData.etbSetOf(set.id) === prefs.lock || set.id === prefs.lock || promoHere ? prefs.lock : null;
      }
      return etbData.etbForCard(card, set, prefs.set, isPromoSet(set));
    };
    const etbFor = () => (etbChoice !== undefined ? etbChoice || null : current ? autoEtb(current.card, current.set) : null);
    // Pre-select the finish. Normal vs holo comes from the card itself (its rarity's printing); the only
    // question is whether it's the reverse holo, which comes from the shimmer seen while hovering.
    const foilVariant = (card) => {
      const base = card.variants.find((v) => v !== 'reverse') || card.variants[0];
      if (!card.variants.includes('reverse')) return base;
      return result.foil?.guess === 'reverse' ? 'reverse' : base;
    };
    const draw = () => {
      if (!current) { drawPicker(); return; }
      const { card, set } = current;
      const guessed = foilVariant(card);
      variant = variant && card.variants.includes(variant) ? variant : guessed || card.variants[0];
      const etb = etbFor();
      const others = result.options.filter((o) => o.card.id !== card.id).slice(0, 3);
      const f = result.foil;
      const foilNote = f && f.guess && card.variants.includes('reverse')
        ? `${f.guess === 'reverse' ? 'Shimmer looks like a reverse holo' : `No reverse-holo shimmer seen: ${VARIANT_LABEL[foilVariant(card)] || ''}`} · tap to change`
        : '';
      sheet.innerHTML = `
        <div class="grabber"></div>
        <button class="sheet-close" type="button" aria-label="Close">${ICON_CLOSE}</button>
        <div class="sheet-img zoom">${imageUrl(card, 'high') ? `<img src="${esc(imageUrl(card, 'high'))}" alt="${esc(card.name)}" crossorigin="anonymous">` : ''}</div>
        <div style="text-align:center;margin-top:12px">
          <div class="sheet-title">${esc(card.name)}</div>
          <div class="sheet-sub">${esc(displayNumber(card, set))} · ${esc(set.name)}</div>
          <div class="sheet-sub" id="scan-rarity"></div>
          <div class="scan-price" id="scan-price">…</div>
          <div class="sheet-sub" id="scan-price-src"></div>
          ${result.how === 'image' || (result.how === 'promo' && current === result.main) ? `<div class="sheet-sub">${result.how === 'image' ? 'Matched by picture' : 'This box’s promo'}</div>` : ''}
        </div>
        <div id="scan-dup"></div>
        ${card.variants.length > 1 ? `
          <div class="segmented" id="scan-variant" style="margin-top:14px">
            ${card.variants.map((v) => `<button type="button" data-v="${v}" aria-pressed="${v === variant}">${VARIANT_LABEL[v] || v}</button>`).join('')}
          </div>${foilNote ? `<p class="note" style="text-align:center;margin-top:6px">${foilNote}</p>` : ''}` : `<p class="note" style="text-align:center">${VARIANT_LABEL[variant] || variant}</p>`}
        <button class="btn primary block" id="scan-add" type="button" style="margin-top:14px;min-height:56px;font-size:17px">Add to collection</button>
        <label class="note" for="scan-etb-pick" style="display:block;text-align:center;margin-top:10px">${etb ? 'From ETB' : 'ETB'}${isPromoSet(set) ? ' · tagged promo' : ''}</label>
        <select class="select" id="scan-etb-pick" style="background:var(--surface-2)">${etbOptions(etb || '')}</select>
        ${others.length ? `<h3 class="section-title">Not this card?</h3><div class="scan-alts">${others.map(altHtml).join('')}</div>` : ''}
        <button class="btn block" id="scan-other" type="button" style="margin-top:10px">${result.set ? 'Not in this set? Search any set' : 'Type the number instead'}</button>
        ${f ? `<p class="note" style="text-align:center;opacity:.6">shine ${f.body} / ${f.art} · ${f.n} frames${f.learned ? ` · tuned from your last ${f.learned}` : ''}</p>` : ''}`;
      wire();
      paintDup();
      loadPrice(card);
      loadRarity(card);
      if (!sheet.hidden) focusSheet();
    };
    // Duplicate check: per finish (a reverse holo of a card you have as normal is new, not a duplicate).
    const paintDup = () => {
      const el = $('#scan-dup', sheet);
      if (!el || !current) return;
      const e = store.getEntry(current.card.id);
      const have = e?.q?.[variant] || 0;
      const owned = store.totalQty(e);
      const label = VARIANT_LABEL[variant] || variant;
      el.innerHTML = have
        ? `<div class="dup-banner"><b>Duplicate</b><span>You already have ${have} ${esc(label)}. This would be copy ${have + 1}.</span></div>`
        : owned
          ? `<p class="sheet-sub" style="text-align:center">You have this card as ${esc(ownedList(e))}. ${esc(label)} is new.</p>`
          : '<p class="sheet-sub" style="text-align:center">New for your collection</p>';
      const pic = $('.sheet-img', sheet);
      $('.dup-flag', sheet)?.remove();
      if (have && pic) pic.insertAdjacentHTML('beforeend', `<span class="dup-flag">Duplicate · ×${have + 1}</span>`);
      const add = $('#scan-add', sheet);
      if (add) { add.textContent = have ? 'Add duplicate' : 'Add to collection'; add.classList.toggle('dup', !!have); }
      if (have && !result.buzzed) { result.buzzed = true; haptic([40, 80, 40]); }
    };
    const altHtml = (o) => `
      <button type="button" class="scan-alt" data-id="${esc(o.card.id)}">
        <span class="thumb" style="width:64px">${imageUrl(o.card, 'low') ? `<img src="${esc(imageUrl(o.card, 'low'))}" alt="" crossorigin="anonymous">` : ''}</span>
        <span class="scan-alt-name">${esc(o.card.name)}</span>
        <span class="scan-alt-sub">${esc(displayNumber(o.card, o.set))} · ${esc(o.set.name)}</span>
      </button>`;
    const drawPicker = () => {
      const intro = result.how === 'image' ? 'Couldn’t read the number. Closest matches by picture:'
        : result.how === 'several' ? (result.options.length === 1 ? 'Is it this card? Tap to check:' : `Found ${result.options.length} possible cards. Tap yours:`)
        : 'Couldn’t recognise this card.';
      sheet.innerHTML = `
        <div class="grabber"></div>
        <button class="sheet-close" type="button" aria-label="Close">${ICON_CLOSE}</button>
        <div class="sheet-title" style="margin:4px 40px 10px 0">${intro}</div>
        ${result.options.length ? `<div class="scan-alts">${result.options.map(altHtml).join('')}</div>` : ''}
        <h3 class="section-title">Or type the number</h3>
        <div class="toolbar-row">
          <input class="input" id="scan-num" aria-label="Card number" inputmode="numeric" placeholder="${result.set ? 'e.g. 123' : 'e.g. 123/198'}" style="background:var(--surface-2)">
          <button class="btn primary" id="scan-find" type="button">Find</button>
        </div>
        ${result.set ? '<button class="btn block" id="scan-other" type="button" style="margin-top:10px">Not in this set? Search any set</button>' : ''}
        <p class="note">Tip: hold the card flat, fill the frame and avoid glare on the number.</p>`;
      wire();
      if (!sheet.hidden) focusSheet();
      $('#scan-find', sheet).onclick = findTyped;
      $('#scan-num', sheet).onkeydown = (e) => { if (e.key === 'Enter') findTyped(); };
    };
    async function findTyped() {
      const val = $('#scan-num', sheet).value.trim();
      const scan = await scanEngine();
      if (result.set && !val.includes('/')) {
        const n = parseInt(val, 10);
        const card = result.set.cards.find((c) => parseInt(c.localId, 10) === n || c.localId.toLowerCase() === val.toLowerCase());
        if (card) { current = { card, set: result.set }; draw(); } else toast(`No ${val} in ${result.set.name}`);
        return;
      }
      const p = scan.parseNumber(val);
      const found = p.matches.length ? await scan.matchAnySet({ candidates: p.matches, code: null }) : [];
      if (!found.length) { toast('No match. Type it as number/total, e.g. 123/198'); return; }
      result.options = await scan.rankOptions(result.photoSig, found);
      if (result.options.length === 1) { current = result.options[0]; draw(); } else { result.how = 'several'; current = null; drawPicker(); }
    }
    function wire() {
      sheet.querySelector('.sheet-close').onclick = closeSheet;
      for (const b of sheet.querySelectorAll('.scan-alt')) {
        b.onclick = () => { const o = result.options.find((x) => x.card.id === b.dataset.id); if (o) { current = o; variant = null; etbChoice = undefined; draw(); } };
      }
      const vs = $('#scan-variant', sheet);
      if (vs) vs.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; variant = b.dataset.v; for (const x of vs.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b)); paintDup(); loadPrice(current.card); };
      const pick = $('#scan-etb-pick', sheet);
      if (pick) pick.onchange = (e) => { etbChoice = e.target.value; };
      const add = $('#scan-add', sheet);
      if (add) add.onclick = () => {
        const { card, set } = current;
        const v = variant;
        const etb = etbFor();
        const dup = (store.getEntry(card.id)?.q?.[v] || 0) > 0;
        // Learn from what was confirmed: reverse or not, with the shimmer measured for it.
        if (result.foil?.score != null && card.variants.includes('reverse')) addFoilSample({ s: result.foil.score, w: result.foil.body, rev: v === 'reverse' });
        store.addScanned(card, set.id, v, { etb, promo: isPromoSet(set) });
        learnSet(set);
        haptic(20);
        closeSheet();
        toast(`${dup ? 'Added duplicate:' : 'Added'} ${card.name} ${displayNumber(card, set)}${v !== 'normal' ? ` (${VARIANT_LABEL[v]})` : ''}${etb ? ` · ${setName(etb)} ETB` : ''}`,
          { label: 'Undo', run: () => { store.removeOne(card, set.id, v); toast('Removed'); } }, dup ? 'ok dup' : 'ok');
      };
      const other = $('#scan-other', sheet);
      if (other) other.onclick = async () => {
        if (result.set && other.textContent.includes('any set')) {
          other.disabled = true; other.textContent = 'Searching all sets…';
          const scan = await scanEngine();
          try {
            const any = await identifyAnySet(scan, cardCanvas);
            result.options = any.main ? [any.main, ...any.options] : any.options;
            result.how = any.main ? 'several' : any.how;
            result.set = null;
            current = any.main || null;
            etbChoice = undefined;
            if (!result.options.length) toast('Couldn’t find it in any set. Try a clearer photo or type the number.');
            draw();
          } catch { toast('Couldn’t search other sets.'); other.disabled = false; }
        } else { current = null; drawPicker(); }
      };
    }
    async function loadPrice(card) {
      const el = $('#scan-price', sheet);
      if (!el) return;
      el.textContent = '…';
      try {
        const p = await getPrice(card.id, variant);
        if ($('#scan-price', sheet) !== el) return;
        el.textContent = p.gbp != null ? `≈ ${formatGBP(p.gbp)}` : 'No price';
        const src = $('#scan-price-src', sheet);
        if (src) src.textContent = p.gbp != null ? `${p.source} market price${p.at ? ` · updated ${timeAgo(p.at)}` : ''}` : '';
      } catch { el.textContent = 'Price unavailable offline'; }
    }
    async function loadRarity(card) {
      const el = $('#scan-rarity', sheet);
      try { const r = await getRarity(card.id); if (r && $('#scan-rarity', sheet) === el) el.textContent = r; } catch { /* offline */ }
    }
    draw();
    sheet.dataset.card = 'scan';
    showSheet();
  }
}

function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise((r) => setTimeout(() => r(fallback), ms))]);
}
let scanModule;
const scanEngine = () => (scanModule ||= import('./scan.js'));

// ---------------------------------------------------------------- settings
function renderSettings() {
  setTitle('Settings');
  const col = store.getCollection();
  const entries = Object.values(col.cards).filter((e) => store.totalQty(e) > 0);
  const copies = entries.reduce((a, e) => a + store.totalQty(e), 0);
  view.innerHTML = `
    <div class="about">
      <img src="icons/icon-180.png" alt="" width="64" height="64">
      <div><div class="about-name">MOKDEX</div><div class="note" style="padding:0">Version ${APP_VERSION} · card data from TCGdex</div></div>
    </div>
    <div class="hero-strip panel three">
      <div><span class="stat-label">Cards</span><b>${entries.length}</b></div>
      <div><span class="stat-label">Copies</span><b>${copies}</b></div>
      <div><span class="stat-label">Value</span><b id="col-value">—</b><span class="note" id="col-value-note"></span></div>
    </div>

    <h2 class="section-title">Display</h2>
    <div class="group" style="padding:12px 14px">
      <div class="note" id="ts-label" style="padding:0 0 8px">Text size</div>
      <div class="segmented" id="text-size" role="group" aria-labelledby="ts-label">
        ${TEXT_SIZES.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${v === (localStorage.getItem('pa.textSize') || '1')}">${l}</button>`).join('')}
      </div>
    </div>

    <h2 class="section-title">Backup</h2>
    <div class="group">
      <button class="row" id="export" type="button"><span class="row-main"><span class="row-title">Export backup</span><span class="row-sub">Save your collection as a file</span></span>${ICON_CHEV}</button>
      <label class="row" for="import-file"><span class="row-main"><span class="row-title">Import backup</span><span class="row-sub">Merges in: newest change wins, nothing deleted</span></span>${ICON_CHEV}</label>
    </div>
    <input type="file" id="import-file" accept="application/json,.json" hidden>

    <h2 class="section-title">Card data</h2>
    <div class="group">
      <button class="row" id="refresh" type="button"><span class="row-main"><span class="row-title">Refresh card data</span><span class="row-sub">Use if a new set is missing</span></span>${ICON_CHEV}</button>
    </div>

    <h2 class="section-title">Sync</h2>
    <div id="sync-section"></div>`;

  const settingsToken = renderToken;
  showValue(ownedItems(), $('#col-value'), $('#col-value-note'), () => settingsToken === renderToken, (total) => recordValue(total, copies));
  drawSyncSection(settingsToken);
  $('#text-size').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    localStorage.setItem('pa.textSize', b.dataset.v); applyTextSize();
    for (const x of $('#text-size').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  };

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
      <details class="group sync-setup">
        <summary class="row"><span class="row-main"><span class="row-title">Keep iPhone and PC in step</span><span class="row-sub">Not set up · uses your private GitHub repository</span></span>${ICON_CHEV}</summary>
        <div style="padding:4px 14px 14px">
        <p class="note" style="padding:0 0 10px">Your collection is saved to your private <b>${esc(REPO.repo)}</b> repository on GitHub.
          Paste a fine-grained token that can only read and write that one repository. It stays on this device.</p>
        <div class="stack">
          <input class="input" id="gh-token" type="password" aria-label="GitHub token" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…" style="background:var(--surface-2)">
          <button class="btn primary block" id="connect" type="button">Connect</button>
          <a class="btn block" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">Create a token on GitHub</a>
        </div>
        <p class="note" id="sync-error" style="color:var(--danger);padding:8px 0 0" hidden></p>
        </div>
      </details>`;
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
      <div class="row"><span class="sync-dot" aria-hidden="true"></span><span class="row-main"><span class="row-title">GitHub sync on</span><span class="row-sub" id="sync-line"></span></span></div>
      <button class="row" id="sync-now" type="button"><span class="row-main"><span class="row-title">Sync now</span></span>${ICON_CHEV}</button>
      <button class="row" id="disconnect" type="button"><span class="row-main"><span class="row-title" style="color:var(--danger)">Disconnect this device</span><span class="row-sub">Your cards stay here and in GitHub</span></span></button>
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

if ('serviceWorker' in navigator && location.protocol === 'https:') {  // not on localhost: keeps development uncached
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
