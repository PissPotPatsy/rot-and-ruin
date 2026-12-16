/* Real in-game stills of furnished rooms across the trades and the hospital.
   Runs the shipped renderer at the real 1440x900 gameplay canvas with the
   renderer's own camera (1.32 zoom at that size), places the player in a room
   of the named trade and saves the frame. The room rectangles and piece counts
   come from the generated world, so a capture cannot show an empty or
   half-furnished room without the report saying so. */

import fs from 'node:fs';
import { DEFAULT_SETTINGS, type Settings } from '../src/core';
import { PLAYER_R, STEP } from '../src/sim/config';
import { createHospitalState, createState, getWorld } from '../src/sim/state';
import { hospitalSeed } from '../src/sim/hospital';
import { INTERIOR_FURNITURE } from '../src/sim/furniture';
import { blocked } from '../src/sim/world';
import { Renderer } from '../src/render/renderer';
import { makeCanvas } from './headless';
import type { SimState, World, WorldRect } from '../src/sim/types';

const settings: Settings = { ...DEFAULT_SETTINGS, quality: 'high', sound: false, volume: 0 };
const W = 1440;
const H = 900;
const SEEDS = [60606, 424242, 7, 9090, 2026, 1337, 1678387664, 11, 22, 33, 44];

interface Target {
  use: string;
  style: string;
  out: string;
  /** a hospital floor instead of a street trade */
  hospital?: boolean;
  /** hospital floor index: 1 emergency, 2 surgery, 3 birthing */
  floor?: number;
  /** where the survivor looks: the flashlight lights the furniture */
  angle?: number;
}

const TARGETS: Target[] = [
  { use: 'house', style: 'living', out: 'shots/furnish-living.png' },
  { use: 'clinic', style: 'exam', out: 'shots/furnish-exam.png' },
  { use: 'hospital', style: 'ward', out: 'shots/furnish-ward.png', hospital: true, floor: 3 },
  { use: 'hospital', style: 'security', out: 'shots/furnish-security.png', hospital: true, floor: 1 },
  { use: 'hospital', style: 'xray', out: 'shots/furnish-xray.png', hospital: true, floor: 1 }
];

const GORE_PROPS = new Set(['body', 'crawler', 'bones', 'guts', 'bloodstain', 'drag', 'bodybag']);

interface RoomBox {
  x: number;
  y: number;
  w: number;
  h: number;
  style: string;
}

function piecesIn(world: World, room: RoomBox): WorldRect[] {
  return world.rects.filter((q) => INTERIOR_FURNITURE.has(q.kind) &&
    q.x + q.w / 2 > room.x && q.x + q.w / 2 < room.x + room.w &&
    q.y + q.h / 2 > room.y && q.y + q.h / 2 < room.y + room.h);
}

/** The nearest point to a focus point (the room centre by default) where the
    player can stand. */
function standPoint(
  world: World, room: RoomBox, toward?: { x: number; y: number }
): { x: number; y: number } | null {
  const cx = toward?.x ?? room.x + room.w / 2;
  const cy = toward?.y ?? room.y + room.h / 2;
  const pad = Math.min(40, Math.max(14, Math.min(room.w, room.h) * 0.18));
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  for (let y = room.y + pad; y <= room.y + room.h - pad; y += 8) {
    for (let x = room.x + pad; x <= room.x + room.w - pad; x += 8) {
      if (blocked(world, x, y, PLAYER_R)) continue;
      const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d < bestD) {
        bestD = d;
        best = { x, y };
      }
    }
  }
  return best;
}

function pick(target: Target): {
  seed: number; building: WorldRect; room: RoomBox; point: { x: number; y: number };
} | null {
  let best: { seed: number; building: WorldRect; room: RoomBox; point: { x: number; y: number }; score: number } | null = null;
  for (const seed of SEEDS) {
    const world = getWorld(seed);
    for (const b of world.rects) {
      if (!b.interior || !b.door || b.use !== target.use || !b.rooms) continue;
      for (const room of b.rooms) {
        if (room.style !== target.style) continue;
        const box: RoomBox = { x: room.x, y: room.y, w: room.w, h: room.h, style: room.style };
        const pieces = piecesIn(world, box);
        const kinds = new Set(pieces.map((q) => q.kind)).size;
        if (pieces.length < 8 || kinds < 5) continue;
        const point = standPoint(world, box);
        if (!point) continue;
        // Prefer a rich, readable room over a rug or a corpse pile: a capture
        // is evidence of the furniture, not of how much gore covers it.
        let rugs = 0;
        let gore = 0;
        for (const p of world.props) {
          if (p.x < box.x || p.x > box.x + box.w || p.y < box.y || p.y > box.y + box.h) continue;
          if (p.kind === 'rug') rugs++;
          if (GORE_PROPS.has(p.kind)) gore++;
        }
        const score = pieces.length * 20 + kinds * 8 - rugs * 10 - gore * 12;
        if (!best || score > best.score) best = { seed, building: b, room: box, point, score };
      }
    }
  }
  if (!best) return null;
  return { seed: best.seed, building: best.building, room: best.room, point: best.point };
}

export function furnishShots(): boolean {
  const canvas = makeCanvas(W, H);
  const renderer = new Renderer(canvas as unknown as HTMLCanvasElement);
  const cases: Record<string, unknown>[] = [];
  let ok = true;

  for (const target of TARGETS) {
    let world: World;
    let st: SimState;
    let room: RoomBox;
    let point: { x: number; y: number };
    let where: { seed: number; building: string };
    let angle = target.angle ?? 0;
    if (target.hospital) {
      const base = 727272;
      const floor = target.floor ?? 1;
      world = getWorld(hospitalSeed(base, floor));
      const rooms = (world.hospital?.rooms ?? [])
        .filter((r) => r.kind === target.style && r.w > 200);
      // a working ceiling tube shows the whole room; the flashlight alone
      // leaves a ward too dark to read the beds
      const lit = (r: { x: number; y: number; w: number; h: number }): boolean =>
        world.lamps.some((l) => !l.broken && l.x > r.x && l.x < r.x + r.w &&
          l.y > r.y && l.y < r.y + r.h);
      // a two-bay ward shows more of the room than a single bay; a working
      // tube is a bonus, not a reason to pick the emptier room
      const score = (r: { x: number; y: number; w: number; h: number }): number =>
        piecesIn(world, { x: r.x, y: r.y, w: r.w, h: r.h, style: target.style }).length * 10 +
        (lit(r) ? 5 : 0);
      const hr = rooms.slice().sort((a, b) => score(b) - score(a))[0];
      // a ward reads best from beside the beds, with the torch on them
      const toward = hr && target.style === 'ward'
        ? { x: hr.x + hr.w / 2, y: hr.y + (hr.y > 700 ? hr.h - 150 : 150) }
        : undefined;
      const spot = hr
        ? standPoint(world, { x: hr.x, y: hr.y, w: hr.w, h: hr.h, style: hr.kind }, toward)
        : null;
      if (!hr || !spot) {
        console.log(`furnishShots: no hospital ${target.style} found`);
        ok = false;
        continue;
      }
      room = { x: hr.x, y: hr.y, w: hr.w, h: hr.h, style: hr.kind };
      point = spot;
      st = createHospitalState(base, floor, [], []);
      where = { seed: hospitalSeed(base, floor), building: `hospital ${world.hospital?.short ?? floor}` };
      if (target.style === 'ward') angle = hr.y > 700 ? Math.PI / 2 : -Math.PI / 2;
    } else {
      const found = pick(target);
      if (!found) {
        console.log(`furnishShots: no ${target.use} ${target.style} found`);
        ok = false;
        continue;
      }
      world = getWorld(found.seed);
      st = createState(found.seed, 1);
      room = found.room;
      point = found.point;
      where = { seed: found.seed, building: `${found.building.x},${found.building.y}` };
    }
    const p = st.players[0];
    p.x = point.x;
    p.y = point.y;
    p.angle = angle;
    p.hp = 1000;
    st.events.length = 0;
    renderer.resize();
    // keep the camera exactly on its real in-game target: it leads the live
    // survivor by 70px, and the renderer then drives the real zoom itself
    renderer.camX = p.x + 70;
    renderer.camY = p.y;
    for (let i = 0; i < 4; i++) renderer.render(st, world, p, settings, STEP, STEP);
    const pieces = piecesIn(world, room);
    const kinds = [...new Set(pieces.map((q) => q.kind))].sort();
    fs.writeFileSync(target.out,
      (canvas as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));
    cases.push({
      out: target.out, use: target.use, room: room.style,
      seed: where.seed, building: where.building,
      roomRect: `${Math.round(room.x)},${Math.round(room.y)},${Math.round(room.w)}x${Math.round(room.h)}`,
      pieces: pieces.length, kinds, zoom: renderer.zoom
    });
  }

  console.log(JSON.stringify({ ok, canvas: `${W}x${H}`, cases }));
  return ok;
}
