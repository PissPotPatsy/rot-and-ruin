// Assemble the four-room feeding evidence into one GIF. The frames are
// written by `npm run feedshots`; this script is checked in so the GIF is
// reproducible and no frame directory has to stay in the repo.
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import gifenc from 'gifenc';
const { GIFEncoder, quantize, applyPalette } = gifenc;

const ROOT = '.tmp/feeding-frames';
const OUT = 'shots/feeding.gif';
const W = 640;
const H = 410;
const FRAMES_PER_CASE = 21;
const CASES = ['clinic', 'house', 'store', 'upper'];
const EXPECTED = Object.fromEntries(CASES.map((name) => [name, FRAMES_PER_CASE]));
const TOTAL = FRAMES_PER_CASE * CASES.length;

if (!fs.existsSync(ROOT)) {
  throw new Error(`missing ${ROOT}; run npm run feedshots first`);
}

const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d');
const gif = GIFEncoder();
let total = 0;

for (const name of CASES) {
  const dir = path.join(ROOT, name);
  if (!fs.existsSync(dir)) throw new Error(`missing ${dir}`);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort();
  if (files.length !== EXPECTED[name]) {
    throw new Error(`${name}: expected ${EXPECTED[name]} frames, got ${files.length}`);
  }
  for (const file of files) {
    const img = await loadImage(path.join(dir, file));
    const sx = Math.max(0, Math.floor((img.width - W) / 2));
    const sy = Math.max(0, Math.floor((img.height - H) / 2));
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(img, sx, sy, W, H, 0, 0, W, H);
    const data = ctx.getImageData(0, 0, W, H).data;
    const palette = quantize(data, 128);
    const index = applyPalette(data, palette);
    gif.writeFrame(index, W, H, { palette, delay: 80 });
    total++;
  }
}

if (total !== TOTAL) throw new Error(`expected ${TOTAL} frames, got ${total}`);
gif.finish();
fs.writeFileSync(OUT, gif.bytes());
fs.rmSync(ROOT, { recursive: true, force: true });
console.log(JSON.stringify({ gif: OUT, frames: total, bytes: fs.statSync(OUT).size }));
