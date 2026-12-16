/* Re-shoot the house and hospital corridors with the shipped renderer. Ceiling
   lamps now pool inside the room or corridor that owns them, so these stills
   are the visual proof that no doorway beams or black shadow wedges remain. */

import fs from 'node:fs';
import { createHospitalState, createState, dayPhase, getWorld } from '../src/sim/state';
import { hospitalSeed } from '../src/sim/hospital';
import { renderStill } from './still';
import type { SimState, World } from '../src/sim/types';

const W = 1280;
const H = 800;

function renderHospitalCorridor(
  floor: number, out: string,
  size: { w: number; h: number; camX?: number; live?: boolean } = { w: W, h: H }
): { out: string; floor: number; seed: number; lit: number } {
  const base = 424242;
  const seed = hospitalSeed(base, floor);
  const world = getWorld(seed);
  const playerAt = { x: 1160, y: 730 };
  const st = createHospitalState(base, floor, [], [playerAt]);
  const p = st.players[0];
  p.x = playerAt.x;
  p.y = playerAt.y;
  p.angle = Math.PI;
  p.flashlight = false;
  p.hp = 100;
  st.time = 112;
  st.darkness = dayPhase(st.time).d;
  st.paused = true;
  renderStill({
    world, st, player: p,
    camX: size.camX ?? 1090, camY: 730,
    width: size.w, height: size.h,
    out, live: size.live ? `shots/live/hospital-${floor}f-corridor.png` : undefined
  });
  const lit = world.lamps.filter((l) => l.kind === 'ceiling' && l.y === 730 && !l.broken).length;
  return { out, floor, seed, lit };
}

function renderHouseCorridor(out: string): { out: string; building: string; lamp: string } {
  const base = 424242;
  const world: World = getWorld(base);
  const b = world.rects.find((q) => q.kind === 'building' && q.interior && q.use === 'house' &&
    Math.abs(q.x - 940) < 8 && Math.abs(q.y - 1680) < 8);
  if (!b || !b.rooms) throw new Error('house corridor building not found');
  const entry = b.rooms.find((q) => q.style === 'entry') ?? b.rooms[0];
  const lamp = world.lamps.find((l) => l.kind === 'ceiling' &&
    Math.abs(l.x - (entry.x + entry.w / 2)) < 2 && Math.abs(l.y - (entry.y + entry.h / 2)) < 2);
  if (!lamp || lamp.broken) throw new Error('house corridor ceiling tube is missing or dead');
  const st: SimState = createState(base, 1);
  const p = st.players[0];
  p.x = entry.x + entry.w / 2;
  p.y = entry.y + entry.h * 0.62;
  p.angle = Math.PI / 2;
  p.flashlight = false;
  p.hp = 100;
  st.time = 112;
  st.darkness = dayPhase(st.time).d;
  st.paused = true;
  renderStill({
    world, st, player: p,
    camX: entry.x + entry.w / 2, camY: entry.y + entry.h / 2, zoom: 2.25,
    width: W, height: H,
    out, live: 'shots/live/house-corridor.png'
  });
  return { out, building: `${Math.round(b.x)},${Math.round(b.y)}`, lamp: `${lamp.x.toFixed(0)},${lamp.y.toFixed(0)}` };
}

export function corridorShots(): { ok: boolean; house: unknown; hospital: unknown[]; extras: unknown[]; missing: number } {
  fs.mkdirSync('shots/live', { recursive: true });
  const house = renderHouseCorridor('shots/house-corridor.png');
  const hospital = [1, 2, 3].map((floor) =>
    renderHospitalCorridor(floor, `shots/hospital-corridor-${floor}f.png`, { w: W, h: H, live: true }));
  // Replace the two older corridor stills as well so no old wedge shadow stays on disk.
  const extras = [
    renderHospitalCorridor(1, 'shots/dressing-corridor.png', { w: 1440, h: 900 }),
    renderHospitalCorridor(1, 'shots/wall-marks-corridor.png', { w: 432, h: 811, camX: 1100 })
  ];
  const files = ['shots/house-corridor.png', 'shots/live/house-corridor.png',
    ...extras.map((e) => e.out),
    ...hospital.flatMap((h) => [h.out, `shots/live/hospital-${h.floor}f-corridor.png`])];
  const missing = files.filter((f) => !fs.existsSync(f)).length;
  return { ok: missing === 0, house, hospital, extras, missing };
}
