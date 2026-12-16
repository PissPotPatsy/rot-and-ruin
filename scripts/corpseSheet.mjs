/* Compose the sixteen real-sim corpse stills into one labelled contact sheet. */
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import fs from 'node:fs';
import path from 'node:path';

const ROWS = [
  { key: 'diner', label: 'DINER · DINING ROOM' },
  { key: 'office', label: 'OFFICE · MEETING ROOM' },
  { key: 'warehouse', label: 'WAREHOUSE · FLOOR' },
  { key: 'house', label: 'HOUSE · LIVING ROOM' },
  { key: 'rotated', label: 'ROTATED HOUSE · BEDROOM (-7°)' }
];
const COLS = [
  { suffix: 'down', label: 'CORPSE DOWN' },
  { suffix: 'dress', label: 'DRESSED AFTER FEEDING' },
  { suffix: 'rise', label: 'MID-RISE' },
  { suffix: 'turned', label: 'TURNED SHAMBLER' }
];
const TW = 480;
const TH = 300;
const GAP = 6;
const ROW_HEAD = 30;
const TOP = 68;
const W = COLS.length * TW + (COLS.length + 1) * GAP;
const ROW_H = TH + ROW_HEAD;
const H = TOP + ROWS.length * ROW_H + GAP;

try {
  GlobalFonts.registerFromPath('scripts/fonts/Oswald.ttf', 'Oswald');
  GlobalFonts.registerFromPath('scripts/fonts/RobotoMono.ttf', 'Mono');
} catch {
  /* fall back to the system sans font */
}

const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#121614';
ctx.fillRect(0, 0, W, H);
ctx.textBaseline = 'middle';
ctx.fillStyle = '#d8d4c4';
ctx.font = '700 18px Oswald, sans-serif';
ctx.fillText('CORPSE DRESSING + VICTIM TURNING · REAL SIMULATION STILLS · SEED 424242', GAP + 4, TOP / 2);
for (let c = 0; c < COLS.length; c++) {
  const x = GAP + c * (TW + GAP);
  ctx.fillStyle = c === 0 ? '#c8b48a' : c === 1 ? '#d07a58' : c === 2 ? '#d49a6a' : '#9ac27c';
  ctx.font = '700 13px Mono, monospace';
  ctx.fillText(COLS[c].label, x + 6, TOP - 15);
}

let missing = 0;
for (let r = 0; r < ROWS.length; r++) {
  const y0 = TOP + r * ROW_H;
  ctx.fillStyle = '#1c2320';
  ctx.fillRect(0, y0, W, ROW_HEAD);
  ctx.fillStyle = '#e8e2d0';
  ctx.font = '700 16px Oswald, sans-serif';
  ctx.fillText(ROWS[r].label, GAP + 4, y0 + ROW_HEAD / 2 + 1);
  for (let c = 0; c < COLS.length; c++) {
    const file = path.join('shots', `corpse-${ROWS[r].key}-${COLS[c].suffix}.png`);
    const x = GAP + c * (TW + GAP);
    const y = y0 + ROW_HEAD;
    if (!fs.existsSync(file)) {
      missing++;
      ctx.fillStyle = '#2a1515';
      ctx.fillRect(x, y, TW, TH);
      ctx.fillStyle = '#d88';
      ctx.font = '14px Mono, monospace';
      ctx.fillText(`MISSING ${file}`, x + 14, y + TH / 2);
      continue;
    }
    const img = await loadImage(file);
    ctx.drawImage(img, x, y, TW, TH);
    ctx.strokeStyle = '#00000066';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, TW - 2, TH - 2);
  }
}

ctx.fillStyle = '#121614';
ctx.fillRect(0, H - 26, W, 26);
ctx.fillStyle = '#9a988c';
ctx.font = '12px Mono, monospace';
ctx.fillText('Corpse, dropped clothes, floor debris, blood pool, rise and chase are all driven by real step() ticks and the shipped renderer.', GAP + 4, H - 13);

fs.mkdirSync('shots', { recursive: true });
fs.writeFileSync('shots/corpse-sheet.png', canvas.toBuffer('image/png'));
console.log(JSON.stringify({ ok: missing === 0, sheet: 'shots/corpse-sheet.png', width: W, height: H, missing }));
if (missing > 0) process.exitCode = 1;
