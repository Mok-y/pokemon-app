// Browser test bench for the scanner. Open the app on localhost, then in the console:
//   const b = await import('/tests/scan-bench.js?' + Date.now()); await b.run();
// It makes fake "phone photos" from TCGdex card images (tilted, blurred, darker, JPEG-compressed,
// on a background) and checks OCR (ETB mode), image matching and any-set mode find the right card.
const v = Date.now();
const scan = await import(`/js/scan.js?${v}`);
const { getSet } = await import('/js/tcgdex.js');

const load = (u) => new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = rej; i.src = u; });

export async function fakePhoto(url, { rot = 2, blur = 1, dark = 0.85, fill = 0.88, bg = '#6b5a48', dx = 0, dy = 0 } = {}) {
  const img = await load(url);
  const c = document.createElement('canvas'); c.width = 1080; c.height = 1500;
  const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height);
  // a little texture so the background isn't perfectly flat
  for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.08})`; g.fillRect(Math.random() * 1080, Math.random() * 1500, 40, 3); }
  g.translate(540 + dx, 750 + dy); g.rotate((rot * Math.PI) / 180);
  g.filter = `blur(${blur}px) brightness(${dark})`;
  const w = 1080 * fill, h = (w * 88) / 63;
  g.drawImage(img, -w / 2, -h / 2, w, h);
  const jpg = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.7));
  return load(URL.createObjectURL(jpg));
}

export const CASES = [
  ['sv08', '001', {}],
  ['sv08', '238', { rot: -2 }],
  ['sv08', '150', { bg: '#e8e4dc', dark: 0.9 }],
  ['sv01', '150', { rot: 3, blur: 1.5 }],
  ['sv03.5', '025', { bg: '#202020', fill: 0.8 }],
  ['sv08', '057', { dark: 0.7, dx: 30, dy: -20 }],
  ['sv06', '130', { rot: -3, bg: '#4a6b8a' }],
  ['sv02', '254', { fill: 0.92 }],
];

// End-to-end through the Scan screen (open #/scan first): feeds each fake photo to "Upload photo" and
// reports what the result sheet shows. cases: [mode 'etb'|'any', setId, localId, photoOpts]
export const UI_CASES = [
  ['etb', 'sv08', '001', {}], ['etb', 'sv08', '057', { dark: 0.7, dx: 30, dy: -20 }], ['etb', 'sv06', '130', {}],
  ['etb', 'sv06', '130', { rot: -2 }], ['etb', 'sv03.5', '025', { bg: '#202020', fill: 0.8 }],
  ['any', 'sv01', '150', { rot: 3, blur: 1.5 }], ['any', 'sv06', '130', {}], ['any', 'sv08', '057', { dark: 0.7, dx: 30, dy: -20 }],
  ['any', 'sv08', '238', { rot: -2 }], ['any', 'sv02', '254', { fill: 0.92 }],
  ['promo:sv08', 'svp', '159', {}], ['promo:sv04', 'svp', '066', { rot: 2 }], ['promo:me01', 'mep', '009', {}],
];
export async function runUi(cases = UI_CASES) {
  const $ = (s) => document.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = [];
  for (const [mode, setId, lid, opts] of cases) {
    // 'etb' = the box being opened is this card's set; 'any' = nothing learned yet; 'promo:<set>' = opening <set>
    const opening = mode === 'etb' ? setId : mode.startsWith('promo:') ? mode.slice(6) : '';
    $('.sheet-close')?.click(); await wait(400);
    const sel = $('#scan-set');
    if (sel.value !== opening) { sel.value = opening; sel.dispatchEvent(new Event('change')); await wait(1500); }
    const set = await getSet(setId);
    const card = set.cards.find((c) => c.localId === lid);
    const img = await fakePhoto(`${card.image}/high.png`, opts);
    const blob = await (await fetch(img.src)).blob();
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'card.jpg', { type: 'image/jpeg' }));
    const t0 = performance.now();
    const inp = $('#scan-file'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
    for (let i = 0; i < 160; i++) { await wait(250); if (!$('#sheet').hidden) break; }
    await wait(300);
    const shown = $('#sheet').hidden ? '(no sheet)' : $('#sheet').innerText.replace(/\n+/g, ' | ').replace(/^DUPLICATE · ×\d+ \| /, '').slice(0, 90);
    const ok = shown.startsWith(`${card.name} | ${lid}/`);
    out.push(`${ok ? 'OK  ' : 'MISS'} ${mode} ${card.name} ${lid}/${set.official} (${Math.round((performance.now() - t0) / 1000)}s): ${shown}`);
  }
  console.log(out.join('\n'));
  return out;
}

// Live hover test: replaces the camera with an animated canvas (the card drifts a pixel or two like a
// hand-held phone; foil: 'reverse' shimmers the card body, 'holo' the artwork). Call fakeCamera() BEFORE
// opening #/scan, then runLive(). cases: [setId, localId, foil, photoOpts]
export const LIVE_CASES = [
  ['sv08', '057', 'normal', {}], ['sv08', '150', 'reverse', {}], ['sv06', '130', 'reverse', { rot: -2 }],
  ['sv08', '238', 'holo', {}], ['sv03.5', '025', 'normal', { bg: '#202020', fill: 0.8 }],
];
export const cam = { canvas: null, img: null, foil: 'normal', t: 0, fit: null };  // fit: {cx, cy, h} = where the guide frame is
export function fakeCamera() {
  const c = cam.canvas = document.createElement('canvas'); c.width = 1920; c.height = 1080;
  const g = c.getContext('2d');
  const draw = () => {
    cam.t++;
    g.fillStyle = '#5a4a3a'; g.fillRect(0, 0, 1920, 1080);
    if (cam.img) {
      // card held to fill the on-screen guide (95% of it), drifting slightly like a hand-held phone
      const f = cam.fit || { cx: 960, cy: 540, h: 700 };
      const h = f.h * 0.95, w = h * 63 / 88, dx = Math.sin(cam.t / 7) * 2, dy = Math.cos(cam.t / 9) * 2;
      const x = f.cx - w / 2 + dx, y = f.cy - h / 2 + dy;
      g.drawImage(cam.img, x, y, w, h);
      if (cam.foil !== 'normal') {
        const a = 0.18 + 0.16 * Math.sin(cam.t / 3);
        g.save(); g.globalCompositeOperation = 'lighter'; g.fillStyle = `rgba(160,200,255,${a})`;
        const art = [x + w * 0.09, y + h * 0.11, w * 0.82, h * 0.39];
        if (cam.foil === 'holo') g.fillRect(...art);
        else { g.beginPath(); g.rect(x + w * 0.05, y + h * 0.04, w * 0.9, h * 0.92); g.rect(art[0] + art[2], art[1], -art[2], art[3]); g.fill('evenodd'); }
        g.restore();
      }
    }
    requestAnimationFrame(draw);
  };
  draw();
  const stream = c.captureStream(30);
  navigator.mediaDevices.getUserMedia = async () => stream;
  return stream;
}
export async function runLive(cases = LIVE_CASES) {
  const $ = (s) => document.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = [];
  {
    const v = $('#cam-video'), box = $('#cam').getBoundingClientRect(), gd = $('#cam-guide').getBoundingClientRect();
    const k = Math.max(box.width / v.videoWidth, box.height / v.videoHeight);
    const ox = (box.width - v.videoWidth * k) / 2, oy = (box.height - v.videoHeight * k) / 2;
    cam.fit = { cx: (gd.left + gd.width / 2 - box.left - ox) / k, cy: (gd.top + gd.height / 2 - box.top - oy) / k, h: gd.height / k };
  }
  for (const [setId, lid, foil, opts] of cases) {
    $('.sheet-close')?.click();
    cam.img = null; await wait(900);  // card leaves the frame
    const set = await getSet(setId);
    const card = set.cards.find((c) => c.localId === lid);
    cam.img = await fakePhoto(`${card.image}/high.png`, { fill: 1, bg: '#5a4a3a', rot: 0, ...opts });
    cam.foil = foil;
    const t0 = performance.now();
    for (let i = 0; i < 160; i++) { await wait(250); if (!$('#sheet').hidden) break; }
    await wait(300);
    const shown = $('#sheet').hidden ? '(no sheet)' : $('#sheet').innerText.replace(/\n+/g, ' | ').replace(/^DUPLICATE · ×\d+ \| /, '').slice(0, 160);
    const pressed = $('#scan-variant [aria-pressed="true"]')?.dataset.v || '(one variant)';
    const etb = $('#scan-etb-pick')?.value;
    const ok = shown.startsWith(`${card.name} | ${lid}/`);
    out.push(`${ok ? 'OK  ' : 'MISS'} ${card.name} ${lid} ${set.id} (${Math.round((performance.now() - t0) / 1000)}s) foil=${foil} picked=${pressed} etb=${etb} :: ${$('#sheet').innerText.match(/shine [^\n]+/)?.[0] || ''}`);
  }
  cam.img = null;
  console.log(out.join('\n'));
  return out;
}

export async function run({ cases = CASES, anySet = true, hashes = true } = {}) {
  const rows = [];
  for (const [setId, lid, opts] of cases) {
    const set = await getSet(setId);
    const card = set.cards.find((c) => c.localId === lid);
    if (!card) { rows.push({ case: `${setId}-${lid}`, error: 'no such card' }); continue; }
    const photo = await fakePhoto(`${card.image}/high.png`, opts);
    const cardCanvas = scan.extractCard(photo);
    const t0 = performance.now();
    const ocr = await scan.readNumber(cardCanvas, { accept: (s) => !!scan.matchInSet(set, [s]) });
    const m = scan.matchInSet(set, ocr.candidates);
    const row = { case: `${lid}/${set.official} ${set.id}`, ocr: m ? (m.card.id === card.id ? 'OK' : `WRONG ${m.card.localId}`) : 'none', ms: Math.round(performance.now() - t0), read: ocr.candidates.map((c) => `${c.number}/${c.total}`).join(' ') };
    if (hashes) {
      const sigs = await scan.setSignatures(set);
      const ranked = scan.rankByImage(scan.signature(cardCanvas), sigs, set.cards);
      const pos = ranked.findIndex((r) => r.card.id === card.id);
      row.image = pos === 0 ? 'top1' : pos > 0 && pos < 3 ? `top${pos + 1}` : `rank ${pos + 1}`;
    }
    if (anySet) {
      const full = await scan.readNumber(cardCanvas, { mode: 'full', regions: ['bottomLeft', 'bottomLeftWide'] });
      const any = await scan.matchAnySet(full);
      row.anySet = any.some((a) => a.card.id === card.id) ? `OK (${any.length} option${any.length === 1 ? '' : 's'}, code ${full.code || '—'})` : `miss (code ${full.code || '—'})`;
    }
    rows.push(row);
  }
  console.table(rows);
  return rows;
}
