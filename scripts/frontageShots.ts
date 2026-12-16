/* Street-level proof that the town reads as a real place. Four stills use the
   shipped renderer: the high-street shop row and a residential front, each at
   noon and at midnight. The night views set st.time and call tickPhase, so the
   real day/night cycle drives the darkness and the HUD clock reads 00:00
   MIDNIGHT (not a forced dark frame under a DAY clock). Pixel counts skip the
   HUD bands, so a black world with only the interface on it cannot pass.
   The gate does not write files; frontageshots writes the stills. */

import fs from 'node:fs';
import { DEFAULT_SETTINGS, type Settings } from '../src/core';
import { STEP } from '../src/sim/config';
import { createState, dayPhase, getWorld, tickPhase } from '../src/sim/state';
import { Renderer } from '../src/render/renderer';
import { makeCanvas } from './headless';

const settings: Settings = {
  ...DEFAULT_SETTINGS, quality: 'high', sound: false, volume: 0, minimap: false
};
const BASE = 424242;
const W = 1600;
const H = 900;

interface View {
  name: string;
  camX: number;
  camY: number;
  px: number;
  py: number;
  zoom: number;
  time: number;
  angle: number;
}

const VIEWS: View[] = [
  // Camera on the shop row; the player stands on Main Street north of it.
  { name: 'high-street-day', camX: 4230, camY: 5000, px: 4230, py: 4520, zoom: 0.62, time: 0, angle: Math.PI / 2 },
  { name: 'high-street-night', camX: 4230, camY: 5000, px: 4230, py: 4520, zoom: 0.62, time: 120, angle: Math.PI / 2 },
  // East Terraces: the first home at 6040,1170 has its door on the west side.
  { name: 'residential-day', camX: 5850, camY: 1480, px: 5850, py: 1480, zoom: 1, time: 0, angle: 0 },
  { name: 'residential-night', camX: 5850, camY: 1480, px: 5850, py: 1480, zoom: 1, time: 120, angle: 0 }
];

interface Metrics {
  mean: number;
  warm: number;
  green: number;
  ms: number;
  phase: string;
}

interface Report {
  ok: boolean;
  metrics: Record<string, Metrics>;
  stills?: string[];
}

/** HUD bands: the top clock/wave bar, the lower-left vitals and the weapon box. */
const inHud = (x: number, y: number): boolean =>
  y < 48 || (x < 340 && y > 760) || (x > 1280 && y > 760);

function metricsOf(data: Uint8ClampedArray, w: number, h: number): Omit<Metrics, 'ms' | 'phase'> {
  let sum = 0;
  let count = 0;
  let warm = 0;
  let green = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (inHud(x, y)) continue;
      const i = (y * w + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      sum += r + g + b;
      count++;
      // sodium lamps and warm shop light: more red than green, more green than blue
      if (r > g + 18 && g > b + 8 && r > 95) warm++;
      // lawns, trees and the park
      if (g > r + 16 && g > b + 8) green++;
    }
  }
  return { mean: Math.round(sum / (count * 3) * 10) / 10, warm, green };
}

function run(write: boolean): Report {
  const world = getWorld(BASE);
  const st = createState(BASE, 1);
  st.paused = false;
  st.enemies.length = 0;
  st.waveT = 999;
  const p = st.players[0];
  p.hp = 1000;
  p.maxHp = 1000;
  p.flashlight = false;
  p.arsenal = [{ id: 'rifle', mag: 25, reserve: 0 }];
  p.cur = 0;
  const canvas = makeCanvas(W, H);
  const r = new Renderer(canvas as unknown as HTMLCanvasElement);
  r.resize();
  r.cameraFor = () => {};

  const stills: string[] = [];
  const metrics: Record<string, Metrics> = {};
  for (const v of VIEWS) {
    p.x = v.px;
    p.y = v.py;
    p.angle = v.angle;
    // The real cycle owns darkness: noon gives 0, midnight gives 1.
    st.time = v.time;
    tickPhase(st);
    r.camX = v.camX;
    r.camY = v.camY;
    r.zoom = v.zoom;
    const t0 = performance.now();
    r.render(st, world, p, settings, STEP, STEP);
    const ms = Math.round((performance.now() - t0) * 10) / 10;
    const data = r.ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    metrics[v.name] = { ...metricsOf(data, canvas.width, canvas.height), ms, phase: dayPhase(st.time).name };
    if (write) {
      const file = `shots/${v.name}.png`;
      fs.writeFileSync(file, (canvas as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));
      stills.push(file);
    }
  }

  const hsDay = metrics['high-street-day'];
  const hsNight = metrics['high-street-night'];
  const resDay = metrics['residential-day'];
  const resNight = metrics['residential-night'];
  // Real phases from the clock, not a forced darkness value.
  // World-only warmth: awnings and signs by day, lamps and lit windows at night.
  // Green: the residential garden by day. The night frame at each camera is
  // warm (its terrain chunks are already baked), so it carries a budget too.
  const ok = hsDay.phase === 'DAY' && hsNight.phase === 'MIDNIGHT' &&
    resDay.phase === 'DAY' && resNight.phase === 'MIDNIGHT' &&
    hsNight.mean < hsDay.mean * 0.9 &&
    hsDay.warm >= 2000 && hsNight.warm >= 400 &&
    resNight.mean < resDay.mean * 0.9 &&
    resDay.green >= 8000 && resNight.warm >= 300 &&
    hsNight.ms <= 120 && resNight.ms <= 120;

  return { ok, metrics, ...(write ? { stills } : {}) };
}

/** Pure gate for npm test: renders and counts, writes nothing. */
export function frontageCheck(): Report {
  return run(false);
}

/** Developer evidence: the four stills, with the same gate result. */
export function frontageShots(): Report {
  return run(true);
}
