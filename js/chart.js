// Collection value over time: one snapshot a day, kept on this device (localStorage `pa.valueHistory`),
// drawn as a single-series line chart (SVG) with a touch/hover crosshair and tooltip.
const KEY = 'pa.valueHistory';
const MAX_DAYS = 730;

const today = () => new Date().toLocaleDateString('en-CA');  // YYYY-MM-DD in local time

/** [{ d: 'YYYY-MM-DD', v: £ value, c: copies }], oldest first. */
export function valueHistory() {
  try { const h = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(h) ? h : []; } catch { return []; }
}

/** Records today's value (replacing an earlier snapshot from today). */
export function recordValue(gbp, copies) {
  if (!(gbp >= 0)) return;
  const h = valueHistory().filter((p) => p.d !== today());
  h.push({ d: today(), v: Math.round(gbp * 100) / 100, c: copies });
  h.sort((a, b) => a.d.localeCompare(b.d));
  localStorage.setItem(KEY, JSON.stringify(h.slice(-MAX_DAYS)));
}

/** Snapshots in the last `days` days (all if days is 0). */
export function historyRange(days) {
  const h = valueHistory();
  if (!days) return h;
  const from = new Date(Date.now() - days * 864e5).toLocaleDateString('en-CA');
  return h.filter((p) => p.d >= from);
}

const dateLabel = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/**
 * Draws points into host. format(v) turns a value into text (e.g. £).
 * Fewer than two days of data → a short note instead of a chart.
 */
export function drawLineChart(host, points, { format }) {
  host.innerHTML = '';
  if (points.length < 2) {
    host.innerHTML = `<p class="chart-empty">${points.length ? 'Your value history starts today. Check back tomorrow to see it change.' : 'Your value history will appear here.'}</p>`;
    return;
  }
  const W = Math.max(240, host.clientWidth || 340), H = 132, top = 12, bottom = 22, side = 6;
  const ts = points.map((p) => Date.parse(`${p.d}T12:00:00`));
  const t0 = ts[0], t1 = ts[ts.length - 1];
  let lo = Math.min(...points.map((p) => p.v)), hi = Math.max(...points.map((p) => p.v));
  if (hi - lo < 0.01) { hi += 1; lo = Math.max(0, lo - 1); }
  const padV = (hi - lo) * 0.12; hi += padV; lo = Math.max(0, lo - padV);
  const x = (i) => side + ((ts[i] - t0) / (t1 - t0 || 1)) * (W - side * 2);
  const y = (v) => top + (1 - (v - lo) / (hi - lo)) * (H - top - bottom);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const base = H - bottom;
  const area = `${line}L${x(points.length - 1).toFixed(1)},${base}L${x(0).toFixed(1)},${base}Z`;
  const first = points[0], last = points[points.length - 1];
  host.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img"
      aria-label="Collection value from ${format(first.v)} on ${dateLabel(first.d)} to ${format(last.v)} on ${dateLabel(last.d)}">
      <defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#f5f5f7" stop-opacity="0.18"/><stop offset="1" stop-color="#f5f5f7" stop-opacity="0"/>
      </linearGradient></defs>
      <line x1="0" x2="${W}" y1="${base}" y2="${base}" class="chart-base"/>
      <path d="${area}" fill="url(#chart-fill)" stroke="none"/>
      <path d="${line}" class="chart-line"/>
      <text x="${side}" y="${H - 6}" class="chart-axis">${dateLabel(first.d)}</text>
      <text x="${W - side}" y="${H - 6}" class="chart-axis" text-anchor="end">${dateLabel(last.d)}</text>
      <g class="chart-cursor" hidden>
        <line y1="${top - 6}" y2="${base}" class="chart-cross"/>
        <circle r="5" class="chart-dot"/>
      </g>
    </svg>
    <div class="chart-tip" hidden></div>`;
  const svg = host.querySelector('svg'), cursor = svg.querySelector('.chart-cursor'), tip = host.querySelector('.chart-tip');
  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    const cx = x(best), cy = y(points[best].v);
    cursor.hidden = false;
    cursor.querySelector('line').setAttribute('x1', cx); cursor.querySelector('line').setAttribute('x2', cx);
    cursor.querySelector('circle').setAttribute('cx', cx); cursor.querySelector('circle').setAttribute('cy', cy);
    tip.hidden = false;
    tip.innerHTML = `<b>${format(points[best].v)}</b><span>${dateLabel(points[best].d)}</span>`;
    const left = (cx / W) * r.width;
    tip.style.left = `${Math.min(Math.max(left, tip.offsetWidth / 2), r.width - tip.offsetWidth / 2)}px`;
  };
  const hide = () => { cursor.hidden = true; tip.hidden = true; };
  svg.addEventListener('pointermove', (e) => show(e.clientX));
  svg.addEventListener('pointerdown', (e) => show(e.clientX));
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('pointercancel', hide);
}
