// Generate the PWA icons as real PNG files (no dependencies, node:zlib only).
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'icons');

const BG = [5, 10, 18];
const CYAN = [66, 245, 230];
const GOLD = [255, 209, 102];
// Same art as the SVG favicon: three skewed descending bars in a 64x64 view box.
const BARS = [
  { x: 0, y: 12, w: 8, h: 26, color: CYAN, alpha: 1 },
  { x: 13, y: 4, w: 8, h: 34, color: GOLD, alpha: 1 },
  { x: 26, y: 16, w: 8, h: 22, color: CYAN, alpha: 0.75 },
];
const SKEW_TAN = Math.tan((16 * Math.PI) / 180);

function insideRoundedRect(x, y, r) {
  if (r <= 0) return x >= 0 && x <= 64 && y >= 0 && y <= 64;
  const cx = Math.min(Math.max(x, r), 64 - r);
  const cy = Math.min(Math.max(y, r), 64 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= 0 && x <= 64 && y >= 0 && y <= 64;
}

function sampleColor(x, y, { rounded, artScale }) {
  if (!insideRoundedRect(x, y, rounded)) return null;
  let rgb = BG;
  const ax = (x - 32) / artScale + 32;
  const ay = (y - 32) / artScale + 32;
  // Invert translate(16 14) skewX(-16): localY = ay - 14, localX = px - 16 + tan(16deg) * localY.
  const ly = ay - 14;
  const lx = ax - 16 + SKEW_TAN * ly;
  for (const b of BARS) {
    if (lx >= b.x && lx <= b.x + b.w && ly >= b.y && ly <= b.y + b.h) {
      const a = b.alpha;
      rgb = [0, 1, 2].map((i) => Math.round(b.color[i] * a + rgb[i] * (1 - a)));
    }
  }
  return rgb;
}

function render(size, opts) {
  const SS = 4;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = ((px + (sx + 0.5) / SS) / size) * 64;
          const y = ((py + (sy + 0.5) / SS) / size) * 64;
          const c = sampleColor(x, y, opts);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 255; }
        }
      }
      const n = SS * SS;
      const i = (py * size + px) * 4;
      const alpha = a / n;
      // Un-premultiply so edge pixels keep the right color against transparency.
      if (alpha > 0) {
        const cover = a / 255;
        rgba[i] = Math.round(r / cover);
        rgba[i + 1] = Math.round(g / cover);
        rgba[i + 2] = Math.round(b / cover);
      }
      rgba[i + 3] = Math.round(alpha);
    }
  }
  return rgba;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([len, body, crc]);
}

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const ICONS = [
  { name: 'icon-192.png', size: 192, rounded: 10, artScale: 1 },
  { name: 'icon-512.png', size: 512, rounded: 10, artScale: 1 },
  // Maskable icons need a full-bleed background and the art inside the central 80% safe zone.
  { name: 'icon-maskable-512.png', size: 512, rounded: 0, artScale: 0.68 },
];

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('icons.mjs')) {
  mkdirSync(OUT, { recursive: true });
  for (const icon of ICONS) {
    const png = encodePng(icon.size, render(icon.size, icon));
    writeFileSync(path.join(OUT, icon.name), png);
    console.log(`wrote public/icons/${icon.name} (${icon.size}x${icon.size}, ${png.length} B)`);
  }
}
