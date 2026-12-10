#!/usr/bin/env node
/**
 * Builds the loadable MV3 extension into dist/:
 *  - esbuild bundles popup.ts (with @siteiq/sdk) and content.ts
 *  - copies manifest/popup.html/popup.css from public/
 *  - generates PNG icons (no binary assets in git)
 * Load dist/ via chrome://extensions → Developer mode → Load unpacked.
 */
import { build } from 'esbuild';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');

await rm(dist, { recursive: true, force: true });
await mkdir(path.join(dist, 'icons'), { recursive: true });

await build({
  entryPoints: {
    popup: path.join(root, 'src/popup.ts'),
    content: path.join(root, 'src/content.ts'),
  },
  outdir: dist,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome110',
  // Resolve @siteiq/sdk from source in the monorepo (its "development"
  // export condition), so the extension build never depends on a
  // stale SDK dist.
  conditions: ['development'],
  logLevel: 'info',
});

for (const file of ['manifest.json', 'popup.html', 'popup.css']) {
  await copyFile(path.join(root, 'public', file), path.join(dist, file));
}

// ─── Icon generation: violet rounded square + white magnifier ring ──
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function iconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const cx = size * 0.44;
  const cy = size * 0.44;
  const ringR = size * 0.24;
  const ringW = Math.max(2, size * 0.09);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const i = row + 1 + x * 4;
      // Rounded-corner alpha
      const r = size * 0.2;
      const dx = Math.max(r - x, x - (size - 1 - r), 0);
      const dy = Math.max(r - y, y - (size - 1 - r), 0);
      const alpha = dx * dx + dy * dy > r * r ? 0 : 255;
      // Violet background
      let [red, green, blue] = [124, 92, 214];
      // Magnifier ring + handle in white
      const distC = Math.hypot(x - cx, y - cy);
      const onRing = Math.abs(distC - ringR) <= ringW / 2;
      const hx = x - (cx + ringR * 0.7);
      const hy = y - (cy + ringR * 0.7);
      const onHandle =
        hx >= 0 && hy >= 0 && Math.abs(hx - hy) <= ringW / 2 && Math.hypot(hx, hy) <= size * 0.3;
      if (onRing || onHandle) [red, green, blue] = [255, 255, 255];
      raw[i] = red;
      raw[i + 1] = green;
      raw[i + 2] = blue;
      raw[i + 3] = alpha;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
for (const size of [16, 32, 48, 128]) {
  await writeFile(path.join(dist, 'icons', `icon-${size}.png`), iconPng(size));
}

console.log(`Extension built → ${dist}`);
