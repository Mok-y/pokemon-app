// Generates the app icons and iPhone splash screens as PNGs with no dependencies.
// Run: node tools/make-icons.mjs   (writes into ./icons)
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const OUT = new URL('../icons/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y);
      raw[row + 1 + x * 3] = r; raw[row + 2 + x * 3] = g; raw[row + 3 + x * 3] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Signed distance of the ball glyph, centred at (0,0) with outer radius R.
function glyphSdf(x, y, R) {
  const w = R * 0.13;            // stroke width
  const rb = R * 0.30;           // button ring radius
  const d = Math.hypot(x, y);
  const ring = Math.abs(d - R) - w / 2;
  const band = Math.max(Math.abs(y) - w / 2, d - R, rb - d);
  const button = Math.abs(d - rb) - w / 2;
  const core = d - rb * 0.42;
  return Math.min(ring, band, button, core);
}
const mix = (a, b, t) => Math.round(a + (b - a) * t);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

function icon(size, glyphScale = 0.31) {
  const c = size / 2, R = size * glyphScale;
  return png(size, size, (x, y) => {
    // graphite-to-black vertical gradient
    const t = y / size;
    const bg = [mix(44, 6, t), mix(44, 6, t), mix(48, 8, t)];
    const a = clamp01(0.5 - glyphSdf(x + 0.5 - c, y + 0.5 - c, R));
    return bg.map((v) => mix(v, 242, a));
  });
}
function splash(w, h) {
  const cx = w / 2, cy = h / 2, R = w * 0.16;
  return png(w, h, (x, y) => {
    const a = clamp01(0.5 - glyphSdf(x + 0.5 - cx, y + 0.5 - cy, R));
    return [mix(0, 235, a), mix(0, 235, a), mix(0, 235, a)];
  });
}

const write = (name, buf) => { writeFileSync(new URL(name, OUT), buf); console.log('wrote', name, buf.length, 'bytes'); };

write('icon-180.png', icon(180));
write('icon-192.png', icon(192));
write('icon-512.png', icon(512));
write('icon-maskable-512.png', icon(512, 0.26));
write('favicon-32.png', icon(32, 0.36));

// iPhone portrait splash screens: [pixel width, pixel height, css width, css height, dpr]
export const SPLASHES = [
  [1320, 2868, 440, 956, 3], [1260, 2736, 420, 912, 3], [1206, 2622, 402, 874, 3],
  [1290, 2796, 430, 932, 3], [1179, 2556, 393, 852, 3], [1284, 2778, 428, 926, 3],
  [1170, 2532, 390, 844, 3], [1125, 2436, 375, 812, 3], [1242, 2688, 414, 896, 3],
  [828, 1792, 414, 896, 2], [750, 1334, 375, 667, 2],
];
for (const [w, h, cw, ch, dpr] of SPLASHES) {
  write(`splash-${w}x${h}.png`, splash(w, h));
  console.log(`<link rel="apple-touch-startup-image" media="(device-width: ${cw}px) and (device-height: ${ch}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: portrait)" href="icons/splash-${w}x${h}.png">`);
}
