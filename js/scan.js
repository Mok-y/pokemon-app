// Card recognition, all in the browser and free:
//  1. OCR: crop the collector-number strip (bottom-left on Scarlet & Violet onwards), upscale, greyscale,
//     stretch contrast, threshold, then Tesseract.js restricted to digits and "/" (letters too in any-set mode).
//  2. Image matching: perceptual hashes (dHash of the artwork and whole card + average colour) of the photo,
//     compared with the TCGdex images of every card in the chosen set. Gives the top matches to tap.
//  3. Any-set mode: read the set code ("SSP EN 238/191"), map it to a TCGdex set; without a code,
//     suggest every set whose printed total matches the number.
import { kvGet, kvSet } from './db.js';
import { getSet, getSeriesIndex, imageUrl } from './tcgdex.js';

const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';
export const CARD_RATIO = 63 / 88;  // width / height of a Pokémon card

// ------------------------------------------------------------------ canvases
export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
const ctx2d = (c) => c.getContext('2d', { willReadFrequently: true });

/** Draws src (image/video/canvas) region sx,sy,sw,sh into a new canvas of size w×h. */
export function cropTo(src, sx, sy, sw, sh, w, h) {
  const c = makeCanvas(w, h);
  const g = ctx2d(c);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

/** Normalises a card photo (already cropped to the card) to a fixed-size canvas. */
export function normaliseCard(src, w = 630) {
  const sw = src.videoWidth || src.naturalWidth || src.width;
  const sh = src.videoHeight || src.naturalHeight || src.height;
  return cropTo(src, 0, 0, sw, sh, w, w / CARD_RATIO);
}

/**
 * Finds the card's outline in a photo (or a region of one). Coming in from each side, the card's
 * edge is the first strong edge (the artwork frame and text box are further in). Measured in several
 * bands and the median taken, so a slightly tilted card still works. Checked against the card's
 * shape. Returns {x, y, w, h} in source pixels, or null if it doesn't look like a card.
 */
export function findCard(src, area) {
  const SW = src.videoWidth || src.naturalWidth || src.width, SH = src.videoHeight || src.naturalHeight || src.height;
  const A = area || { x: 0, y: 0, w: SW, h: SH };
  const W = 320, H = Math.round((A.h / A.w) * W);
  const c = cropTo(src, A.x, A.y, A.w, A.h, W, H);
  const g = greyscale(ctx2d(c).getImageData(0, 0, W, H).data);
  const BANDS = 9;
  const median = (a) => { const s = [...a].sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; };
  // Profile of edge strength along one line direction, summed over a band.
  const profile = (vertical, b) => {
    const len = vertical ? W : H, across = vertical ? H : W;
    const from = Math.floor(across * (0.2 + (0.6 * b) / BANDS)), to = Math.floor(across * (0.2 + (0.6 * (b + 1)) / BANDS));
    const p = new Float32Array(len);
    for (let t = from; t < to; t++) {
      for (let s = 2; s < len - 2; s++) {
        const i = vertical ? t * W + s : s * W + t;
        const step = vertical ? 1 : W;
        p[s] += Math.abs(g[i + step] + g[i + 2 * step] - g[i - step] - g[i - 2 * step]);
      }
    }
    return p;
  };
  // First position from one end where the edge is at least 45% as strong as the strongest in that outer zone.
  const firstStrong = (p, fromEnd) => {
    const n = p.length, zone = Math.floor(n * 0.35);
    let max = 0;
    for (let k = 2; k < zone; k++) max = Math.max(max, p[fromEnd ? n - 1 - k : k]);
    for (let k = 2; k < zone; k++) { const i = fromEnd ? n - 1 - k : k; if (p[i] >= max * 0.45) return i; }
    return fromEnd ? n - 1 : 0;
  };
  const L = [], R = [], T = [], B = [];
  const hAll = new Float32Array(H);
  for (let b = 0; b < BANDS; b++) {
    const pv = profile(true, b), ph = profile(false, b);
    L.push(firstStrong(pv, false)); R.push(firstStrong(pv, true));
    T.push(firstStrong(ph, false)); B.push(firstStrong(ph, true));
    for (let i = 0; i < H; i++) hAll[i] += ph[i];
  }
  const left = median(L), right = median(R);
  let top = median(T), bottom = median(B);
  // The sides are the most reliable edges. If the height doesn't fit the card's shape, one of top/bottom
  // latched onto something inside the card: keep whichever has a real edge where the other should be.
  const expected = (right - left) / CARD_RATIO;
  if (Math.abs(bottom - top - expected) > expected * 0.04) {
    const strength = (pos) => {
      let m = 0;
      for (let i = Math.round(pos) - 4; i <= Math.round(pos) + 4; i++) if (i > 1 && i < H - 2) m = Math.max(m, hAll[i]);
      return m;
    };
    const keepTop = strength(top + expected), keepBottom = strength(bottom - expected);
    if (keepTop >= keepBottom && top + expected < H) bottom = Math.round(top + expected);
    else if (bottom - expected > 0) top = Math.round(bottom - expected);
  }
  const w = right - left, h = bottom - top;
  if (w < W * 0.4 || h < H * 0.4) return null;
  const ratio = w / h;
  if (Math.abs(ratio - CARD_RATIO) > CARD_RATIO * 0.12) return null;  // not card-shaped: don't trust it
  const k = A.w / W;
  return { x: A.x + left * k, y: A.y + top * k, w: w * k, h: h * k };
}

/** Largest card-shaped box centred in an area (used when edges can't be found). */
function centreBox(W, H, area) {
  const A = area || { x: 0, y: 0, w: W, h: H };
  let w = A.w, h = A.w / CARD_RATIO;
  if (h > A.h) { h = A.h; w = A.h * CARD_RATIO; }
  return { x: A.x + (A.w - w) / 2, y: A.y + (A.h - h) / 2, w, h };
}

/**
 * Crops the card out of a photo or video frame, optionally searching only inside `area`
 * (the on-screen guide). Returns a canvas 630–1260 px wide: as sharp as the source allows (a 4K camera
 * frame or a full photo keeps the small collector number legible for OCR).
 */
export function extractCard(src, area) {
  const SW = src.videoWidth || src.naturalWidth || src.width, SH = src.videoHeight || src.naturalHeight || src.height;
  const box = findCard(src, area) || centreBox(SW, SH, area);
  // Always 630 wide: OCR thresholds and picture matching are tuned to it (bigger crops misread across sets).
  // A sharper source (4K camera, sharpest frame) still gives a cleaner 630 crop.
  const w = 630;
  return cropTo(src, box.x, box.y, box.w, box.h, w, w / CARD_RATIO);
}
export const cropCardFromPhoto = (img) => extractCard(img);

// ------------------------------------------------------------------ live camera
// The Scan tab looks at the camera a few times a second. Each look is cheap: find the card's edges,
// take a tiny greyscale thumbnail (to tell whether the card is holding still) and a small colour
// grid (to watch for foil shimmer). The slow work (OCR) only starts once a card is in frame and steady.
const THUMB_W = 36, THUMB_H = 50;

/**
 * Brightness and colourfulness of a rectangle of src: { l: mean brightness 0–1, c: mean chroma 0–1 }
 * (chroma = max−min of R,G,B per cell; foil throws rainbow colour that changes with the angle, while glare on
 * an ordinary glossy card is white). null if the rectangle is mostly outside the picture.
 */
function regionStats(src, x, y, w, h) {
  const SW = src.videoWidth || src.naturalWidth || src.width, SH = src.videoHeight || src.naturalHeight || src.height;
  const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(SW, x + w), y1 = Math.min(SH, y + h);
  if ((x1 - x0) * (y1 - y0) < w * h * 0.3 || x1 - x0 < 2 || y1 - y0 < 2) return null;
  const N = 8;
  const d = ctx2d(cropTo(src, x0, y0, x1 - x0, y1 - y0, N, N)).getImageData(0, 0, N, N).data;
  let l = 0, c = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    l += (r * 299 + g * 587 + b * 114) / 1000;
    c += Math.max(r, g, b) - Math.min(r, g, b);
  }
  return { l: (l / (N * N) + 2) / 257, c: c / (N * N) / 255 };
}
const meanLuma = (src, x, y, w, h) => regionStats(src, x, y, w, h)?.l ?? null;

// Where foil shows, as fractions of the card. Holo rares shine in the artwork; reverse holos shine on
// everything except the artwork (Sword & Shield onwards), so the attack/text area is the tell.
// Both are inset a little so a card wobbling a few pixels doesn't change what's measured.
const FOIL_ART = { x0: 0.14, y0: 0.15, x1: 0.86, y1: 0.46 };
const FOIL_BODY = { x0: 0.08, y0: 0.56, x1: 0.92, y1: 0.86 };

/**
 * One cheap look at a video frame inside the guide area.
 * Returns null when there's no card-shaped thing, else { box, thumb, sharp, foil }.
 *  thumb: Uint8 greyscale 36×50 of the card (steadiness), sharp: edge energy (blur check),
 *  foil: { art, body, bg } mean brightness of the artwork, the card body and the table around the card.
 */
export function lookAtFrame(src, area) {
  const box = findCard(src, area);
  if (!box) return null;
  const t = cropTo(src, box.x, box.y, box.w, box.h, THUMB_W, THUMB_H);
  const thumb = greyscale(ctx2d(t).getImageData(0, 0, THUMB_W, THUMB_H).data);
  // A card has artwork and text: lots of contrast. An empty table or hand doesn't.
  let m = 0; for (const v of thumb) m += v; m /= thumb.length;
  let sd = 0; for (const v of thumb) sd += (v - m) ** 2; sd = Math.sqrt(sd / thumb.length);
  if (sd < 22) return null;
  // Sharpness on the bottom strip (where the number is), at a size where blur shows.
  const sw = 240, sh = 40;
  const s = cropTo(src, box.x, box.y + box.h * 0.9, box.w * 0.5, box.h * 0.1, sw, sh);
  const sg = greyscale(ctx2d(s).getImageData(0, 0, sw, sh).data);
  let sharp = 0;
  for (let y = 1; y < sh - 1; y++) for (let x = 1; x < sw - 1; x++) {
    const i = y * sw + x;
    sharp += Math.abs(4 * sg[i] - sg[i - 1] - sg[i + 1] - sg[i - sw] - sg[i + sw]);
  }
  sharp /= (sw - 2) * (sh - 2);
  const region = (r) => regionStats(src, box.x + box.w * r.x0, box.y + box.h * r.y0, box.w * (r.x1 - r.x0), box.h * (r.y1 - r.y0));
  // The table just outside the card's long sides: same camera exposure, no foil.
  const gap = box.w * 0.03, bw = box.w * 0.06;
  const sides = [
    meanLuma(src, box.x - gap - bw, box.y + box.h * 0.15, bw, box.h * 0.7),
    meanLuma(src, box.x + box.w + gap, box.y + box.h * 0.15, bw, box.h * 0.7),
  ].filter((v) => v != null);
  const art = region(FOIL_ART), body = region(FOIL_BODY);
  const foil = { art: art?.l ?? null, body: body?.l ?? null, artC: art?.c ?? null, bodyC: body?.c ?? null, bg: sides.length ? sides.reduce((p, q) => p + q) / sides.length : null };
  return { box, thumb, sharp, foil };
}

/** How much two thumbnails differ (mean absolute grey difference, 0–255). */
export function thumbDiff(a, b) {
  if (!a || !b) return 255;
  let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
}

/**
 * Guesses whether a card is a reverse holo from the frames seen while it's in view (the card's own data
 * decides normal vs holo: modern commons are normal + reverse, rares holo + reverse, ex/illustration holo only).
 *
 * Reverse holos have foil everywhere except the artwork, so as the card or phone moves the body's brightness
 * and colour change while the artwork's don't. Per area, "shimmer" = brightness wobble (against the table
 * beside the card, which cancels the camera's exposure changes) + colour wobble. score = body ÷ artwork.
 *
 * samples: the user's earlier confirmed cards [{ s: log score, w: body shimmer, rev: true|false }]. With a few
 * of each, the cut-off is learned from them; otherwise defaults are used.
 * Returns { guess: 'reverse'|'holo'|'normal'|null, body, art, score, n, learned }.
 */
export function foilGuess(frames, samples = []) {
  const fs = frames.filter((f) => f && f.art != null && f.body != null);
  if (fs.length < 4) return { guess: null, body: 0, art: 0, score: null, n: fs.length, learned: 0 };
  const haveBg = fs.every((f) => f.bg != null && f.bg > 0.04);
  const ref = (f) => (haveBg ? f.bg : (f.art + f.body) / 2);
  const cv = (vals) => {
    const mean = vals.reduce((p, q) => p + q) / vals.length;
    return mean ? Math.sqrt(vals.reduce((p, q) => p + (q - mean) ** 2, 0) / vals.length) / mean : 0;
  };
  const sd = (vals) => {
    const mean = vals.reduce((p, q) => p + q) / vals.length;
    return Math.sqrt(vals.reduce((p, q) => p + (q - mean) ** 2, 0) / vals.length);
  };
  const colour = (key) => (fs.every((f) => f[key] != null) ? sd(fs.map((f) => f[key])) : 0);
  const body = cv(fs.map((f) => f.body / ref(f))) + colour('bodyC');
  const art = cv(fs.map((f) => f.art / ref(f))) + colour('artC');
  const score = Math.log((body + 0.004) / (art + 0.004));
  // Learned cut-off: the one that best separates the user's confirmed reverse holos from the rest.
  const rev = samples.filter((x) => x.rev), non = samples.filter((x) => !x.rev);
  let cut = Math.log(1.6), floor = 0.02, learned = 0;
  if (rev.length >= 3 && non.length >= 3) {
    const cands = [...samples].map((x) => x.s).sort((a, b) => a - b);
    let bestErr = Infinity;
    for (let i = 0; i < cands.length - 1; i++) {
      const t = (cands[i] + cands[i + 1]) / 2;
      const err = rev.filter((x) => x.s <= t).length + non.filter((x) => x.s > t).length;
      if (err < bestErr) { bestErr = err; cut = t; }
    }
    floor = Math.min(floor, Math.max(0.004, Math.min(...rev.map((x) => x.w)) * 0.7));
    learned = samples.length;
  }
  let guess = 'normal';
  if (body > floor && score > cut) guess = 'reverse';
  else if (art > 0.02 && -score > Math.log(1.6)) guess = 'holo';
  return { guess, body: +body.toFixed(3), art: +art.toFixed(3), score: +score.toFixed(3), n: fs.length, learned };
}

// ------------------------------------------------------------------ OCR preprocessing
function greyscale(data) {
  const n = data.length / 4, out = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) out[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
  return out;
}
function stretch(grey) {
  const hist = new Uint32Array(256);
  for (const v of grey) hist[v]++;
  const lo = percentile(hist, grey.length, 0.02), hi = percentile(hist, grey.length, 0.98);
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < grey.length; i++) grey[i] = ((grey[i] - lo) * 255) / span;
  return grey;
}
function percentile(hist, total, p) {
  let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * p) return v; }
  return 255;
}
/**
 * Returns black-on-white canvases of a region of the card, ready for Tesseract:
 * [thresholded, thresholded+inverted, contrast-stretched grey]. Region is in card fractions.
 */
/**
 * Adaptive threshold: a pixel is "ink" if it's darker (or lighter, for light text) than the average
 * of its neighbourhood by more than c. Copes with dark borders and uneven light, unlike one global cut-off.
 */
function adaptive(grey, W, H, radius, c, lightText) {
  const integ = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let rowSum = 0;
    for (let x = 0; x < W; x++) {
      rowSum += grey[y * W + x];
      integ[(y + 1) * (W + 1) + x + 1] = integ[y * (W + 1) + x + 1] + rowSum;
    }
  }
  const out = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(H, y + radius + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(W, x + radius + 1);
      const sum = integ[y1 * (W + 1) + x1] - integ[y0 * (W + 1) + x1] - integ[y1 * (W + 1) + x0] + integ[y0 * (W + 1) + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      const v = grey[y * W + x];
      out[y * W + x] = (lightText ? v > mean + c : v < mean - c) ? 0 : 255;
    }
  }
  return out;
}

/**
 * Returns black-on-white canvases of a region of the card, ready for Tesseract:
 * [adaptive (dark text), adaptive (light text), contrast-stretched grey]. Region is in card fractions.
 */
export function prepareStrip(card, region, targetWidth = 1000) {
  const { x0, y0, x1, y1 } = region;
  const sx = card.width * x0, sy = card.height * y0, sw = card.width * (x1 - x0), sh = card.height * (y1 - y0);
  const scale = targetWidth / sw;
  const c = cropTo(card, sx, sy, sw, sh, targetWidth, sh * scale);
  const W = c.width, H = c.height;
  const grey = stretch(greyscale(ctx2d(c).getImageData(0, 0, W, H).data));
  const make = (pixels) => {
    const out = makeCanvas(W + 40, H + 40);  // white margin helps Tesseract
    const og = ctx2d(out);
    og.fillStyle = '#fff'; og.fillRect(0, 0, out.width, out.height);
    const d = og.createImageData(W, H);
    for (let i = 0; i < pixels.length; i++) { d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = pixels[i]; d.data[i * 4 + 3] = 255; }
    og.putImageData(d, 20, 20);
    return out;
  };
  const radius = Math.max(8, Math.round(H / 4));
  return [
    make(adaptive(grey, W, H, radius, 12, false)),
    make(adaptive(grey, W, H, radius, 12, true)),
    make(grey),
  ];
}

// Where the collector number is printed, as fractions of the card.
export const REGIONS = {
  // Scarlet & Violet / Mega Evolution / Sword & Shield / Sun & Moon: bottom-left
  bottomLeft: { x0: 0.03, y0: 0.92, x1: 0.44, y1: 1.0 },
  // Same, taller band in case the card edges weren't found exactly
  bottomLeftWide: { x0: 0.0, y0: 0.84, x1: 0.55, y1: 1.0 },
  // Older eras (XY and before): bottom-right
  bottomRight: { x0: 0.58, y0: 0.92, x1: 0.98, y1: 0.99 },
};

// ------------------------------------------------------------------ OCR
let workerPromise, workerMode = '', workerPsm = '';
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve();
    const s = document.createElement('script');
    s.src = src; s.async = true; s.crossOrigin = 'anonymous';
    s.onload = resolve; s.onerror = () => reject(new Error('Couldn’t load the text reader. Check your connection.'));
    document.head.append(s);
  });
}
async function getWorker(mode, psm = '6') {
  workerPromise ||= (async () => {
    await loadScript(TESSERACT_URL);
    return window.Tesseract.createWorker('eng', 1, { logger: () => {} });
  })();
  const worker = await workerPromise;
  if (workerMode !== mode || workerPsm !== psm) {
    await worker.setParameters({
      tessedit_char_whitelist: mode === 'digits' ? '0123456789/' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/',
      tessedit_pageseg_mode: psm,
    });
    workerMode = mode;
    workerPsm = psm;
  }
  return worker;
}

// Strip versions × Tesseract page modes, in the order that worked best on test photos:
// 6 = uniform block of text, 11 = sparse text (finds the number anywhere), 7 = single line.
const ATTEMPTS = [['soft', '6'], ['dark', '6'], ['dark', '11'], ['light', '6'], ['soft', '11'], ['soft', '7']];
/** Starts downloading the OCR engine early so the first scan is quicker. */
export const warmUpOcr = () => getWorker('digits').catch(() => {});

/** Pulls "number/total" (and a set code, if present) out of OCR text. */
export function parseNumber(text) {
  const clean = text.replace(/[|\\]/g, '/').replace(/\s+/g, ' ');
  const out = [];
  const push = (n, t, fuzzy) => {
    const number = parseInt(n, 10), total = parseInt(t, 10);
    if (number >= 1 && total >= 10 && number <= total + 150 && !out.some((o) => o.number === number && o.total === total)) out.push({ number, total, fuzzy });
  };
  // "130/167"; one extra trailing digit is allowed (the rarity star often reads as one: "130/1670").
  // The lookbehind keeps "2024/…" in the copyright line out.
  const re = /(?<!\d)(\d{1,3}) ?\/ ?(\d{2,3})\d?(?!\d)/g;
  let m;
  while ((m = re.exec(clean))) push(m[1], m[2], false);
  if (!out.length) {
    // The slash misread as 7 or 1, or lost ("13071673", "130 1675"): try each split. Callers only keep
    // these when the total is a real set total and the card's picture agrees.
    for (const run of clean.match(/\d{3}[ 71]?\d{3}\d?|\d{2} ?[71]?\d{3}\d?/g) || []) {
      const d = run.replace(/ /g, '');
      for (const nl of [3, 2, 1]) {
        const rest = d.slice(nl);
        if (/^[71]/.test(rest) && rest.length >= 4) push(d.slice(0, nl), rest.slice(1, 4), true);
        if (run.includes(' ') && run.indexOf(' ') === nl) push(d.slice(0, nl), rest.slice(0, 3), true);
      }
    }
  }
  const code = clean.match(/\b([A-Z]{2,4})\s?E\s?N\b/);
  return { matches: out, code: code ? code[1] : null };
}

/**
 * Reads the collector number from a normalised card canvas.
 * mode 'digits' (ETB mode) or 'full' (any-set mode: set code too). Returns { candidates, code, text }.
 */
export async function readNumber(card, { mode = 'digits', regions = ['bottomLeft', 'bottomLeftWide', 'bottomRight'], accept } = {}) {
  await getWorker(mode);
  const thorough = !accept;
  if (!accept) {
    // Default: only stop early on a number whose total is a real set's printed total (junk like "3/197" isn't).
    const totals = new Set((await getSeriesIndex().catch(() => [])).flatMap((s) => s.sets).map((s) => s.official).filter(Boolean));
    if (totals.size) accept = (s) => totals.has(s.total) && s.number >= 1 && s.number <= s.total + 120;
  }
  const seen = [];
  let code = null, text = '';
  for (const r of regions) {
    const [dark, light, soft] = prepareStrip(card, REGIONS[r]);
    const strips = { dark, light, soft };
    for (const [which, psm] of ATTEMPTS) {
      const worker = await getWorker(mode, psm);
      const { data } = await worker.recognize(strips[which]);
      text += `${data.text}\n`;
      const p = parseNumber(data.text);
      code ||= p.code;
      for (const m of p.matches) {
        const s = seen.find((x) => x.number === m.number && x.total === m.total);
        if (s) s.votes++;
        else seen.push({ ...m, region: r, confidence: data.confidence, votes: 1 });
      }
      // Stop early once something plausible is found. Any-set mode (no set to check against) reads the
      // whole region first, so one misread total doesn't win on its own: candidates are then ordered by votes.
      if (!thorough && seen.some((s) => !accept || accept(s))) return done();
    }
    if (thorough && seen.some((s) => !accept || accept(s))) return done();
  }
  return done();
  function done() {
    seen.sort((a, b) => (accept ? accept(b) - accept(a) : 0) || b.votes - a.votes);
    return { candidates: seen, code, text };
  }
}

// ------------------------------------------------------------------ image hashing
const HASH_W = 160, HASH_H = Math.round(160 / CARD_RATIO);
function dHash(card, region) {
  const sx = card.width * region.x0, sy = card.height * region.y0;
  const c = cropTo(card, sx, sy, card.width * (region.x1 - region.x0), card.height * (region.y1 - region.y0), 9, 8);
  const grey = greyscale(ctx2d(c).getImageData(0, 0, 9, 8).data);
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += grey[y * 9 + x] > grey[y * 9 + x + 1] ? '1' : '0';
  return bits;
}
function meanColour(card, region) {
  const c = cropTo(card, card.width * region.x0, card.height * region.y0, card.width * (region.x1 - region.x0), card.height * (region.y1 - region.y0), 8, 8);
  const d = ctx2d(c).getImageData(0, 0, 8, 8).data;
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
  return [r / 64, g / 64, b / 64].map(Math.round);
}
const ART = { x0: 0.09, y0: 0.11, x1: 0.91, y1: 0.50 };
const WHOLE = { x0: 0.03, y0: 0.03, x1: 0.97, y1: 0.97 };

/** Perceptual signature of a card image or photo. */
export function signature(src) {
  const card = src.width === HASH_W && src.height === HASH_H ? src : cropTo(src, 0, 0, src.videoWidth || src.naturalWidth || src.width, src.videoHeight || src.naturalHeight || src.height, HASH_W, HASH_H);
  return { a: dHash(card, ART), w: dHash(card, WHOLE), c: meanColour(card, ART) };
}
function hamming(a, b) { let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++; return d; }
export function distance(s1, s2) {
  const col = Math.hypot(s1.c[0] - s2.c[0], s1.c[1] - s2.c[1], s1.c[2] - s2.c[2]);
  return hamming(s1.a, s2.a) + 0.5 * hamming(s1.w, s2.w) + col / 12;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image ${url}`));
    img.src = url;
  });
}

const HASH_VERSION = 1;
/** Signatures for every card in a set (downloads the small images once, then cached). */
export async function setSignatures(set, onProgress) {
  const key = `hash:${set.id}`;
  const hit = await kvGet(key).catch(() => undefined);
  const have = hit?.v === HASH_VERSION ? hit.sigs : {};
  const todo = set.cards.filter((c) => !have[c.id] && c.image);
  let done = set.cards.length - todo.length;
  onProgress?.(done, set.cards.length);
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const c = todo[i++];
      try { have[c.id] = signature(await loadImage(imageUrl(c, 'low'))); } catch { /* skip missing image */ }
      onProgress?.(++done, set.cards.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (todo.length) await kvSet(key, { v: HASH_VERSION, sigs: have });
  return have;
}

/** Cards ranked by visual similarity to the photo signature. */
export function rankByImage(photoSig, sigs, cards) {
  return cards.filter((c) => sigs[c.id]).map((c) => ({ card: c, score: distance(photoSig, sigs[c.id]) }))
    .sort((a, b) => a.score - b.score);
}

// ------------------------------------------------------------------ matching
const num = (localId) => (/^\d+$/.test(localId) ? parseInt(localId, 10) : NaN);

/** ETB mode: find the card in one set from OCR candidates; prefers ones whose total matches the set. */
export function matchInSet(set, candidates) {
  const ranked = [...candidates].sort((a, b) => (b.total === set.official) - (a.total === set.official));
  for (const c of ranked) {
    const card = set.cards.find((x) => num(x.localId) === c.number);
    if (card && (c.total === set.official || !set.official || Math.abs(c.total - set.official) <= 2 || c.number > set.official)) {
      return { card, sure: c.total === set.official };
    }
  }
  return null;
}

/** Map of printed set codes (e.g. SSP) to TCGdex set ids, for Scarlet & Violet onwards. Cached weekly. */
export async function setCodeMap() {
  const hit = await kvGet('setcodes').catch(() => undefined);
  if (hit && Date.now() - hit.fetchedAt < 7 * 864e5) return hit.data;
  const series = await getSeriesIndex();
  const modern = series.filter((s) => ['sv', 'me'].includes(s.id)).flatMap((s) => s.sets);
  const map = {};
  await Promise.all(modern.map(async (s) => {
    try {
      const r = await fetch(`https://api.tcgdex.net/v2/en/sets/${encodeURIComponent(s.id)}`);
      const j = await r.json();
      const code = j.abbreviation?.official;
      if (code) (map[code.toUpperCase()] ||= []).push(s.id);
    } catch { /* skip */ }
  }));
  await kvSet('setcodes', { fetchedAt: Date.now(), data: map });
  return map;
}

/**
 * Any-set mode: candidates [{card, set}] from OCR. Uses the set code when read, otherwise every
 * set whose printed total equals the number's total.
 */
export async function matchAnySet(ocr) {
  const out = [];
  // exact = set code or printed total matched exactly (not just within 3)
  const add = (card, set, exact = true) => { if (!out.some((o) => o.card.id === card.id)) out.push({ card, set, exact }); };
  const series = await getSeriesIndex();
  const allSets = series.filter((s) => s.id !== 'tcgp').flatMap((s) => s.sets);  // TCG Pocket: digital-only
  if (ocr.code) {
    const map = await setCodeMap().catch(() => ({}));
    for (const setId of map[ocr.code] || []) {
      const set = await getSet(setId);
      for (const c of ocr.candidates) {
        const card = set.cards.find((x) => num(x.localId) === c.number);
        if (card) add(card, set);
      }
    }
    if (out.length) return out;
  }
  // No code: every set whose printed total matches, then (in case the total was misread) totals within 3.
  // The caller ranks these by picture, so a near-miss set only wins if the card looks right.
  for (const slack of [0, 3]) {
    for (const c of ocr.candidates.slice(0, 3)) {
      const sets = allSets.filter((s) => s.official && Math.abs(s.official - c.total) <= slack).slice(0, 10);
      for (const s of sets) {
        try {
          const set = await getSet(s.id);
          const card = set.cards.find((x) => num(x.localId) === c.number);
          if (card) add(card, set, slack === 0);
        } catch { /* offline or missing */ }
      }
    }
  }
  return out;
}

/** Orders any-set options by how much each card's picture looks like the photo. */
export async function rankOptions(photoSig, options) {
  const scored = await Promise.all(options.map(async (o) => {
    try { return { ...o, score: distance(photoSig, signature(await loadImage(imageUrl(o.card, 'low')))) }; } catch { return { ...o, score: 999 }; }
  }));
  return scored.sort((a, b) => a.score - b.score);
}
