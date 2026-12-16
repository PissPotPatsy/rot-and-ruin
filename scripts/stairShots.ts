/* Re-shoot the two-storey stairwells and the hospital stairwell with the
   shipped renderer, and gate the real properties of every two-storey flight:
   across-tread width, clear floor and wall gaps, landing / handrails / newel
   posts painted, and no lamp, label, prop, furniture or wall mark on the
   flight. The hospital landing walkable area is held to the same rule. */

import fs from 'node:fs';
import { createHospitalState, createState, createWalkinState, dayPhase, getWorld } from '../src/sim/state';
import {
  STAIRWELL_BOUNDS, STAIRWELL_FLIGHT, STAIRWELL_LANDING, STAIRS_ARRIVAL, hospitalSeed
} from '../src/sim/hospital';
import { walkinSeed } from '../src/sim/walkin';
import { FURNITURE_KINDS } from '../src/sim/furniture';
import { framesOverlap } from '../src/sim/geom';
import { labelMetrics } from '../src/sim/labels';
import { markTouchesArea, CEILING_LAMP, propOverlapsRect } from '../src/sim/propFootprint';
import { drawStairs, stairLayout, type StairPalette } from '../src/render/stairs';
import { makeCanvas } from './headless';
import { renderStill } from './still';
import type { World } from '../src/sim/types';

const W = 1280;
const H = 800;
const MIN_ACROSS = 96;
const MIN_WALL_GAP = 4;
const MIN_HEAD_CLEAR = 16;
const MIN_FOOT_CLEAR = 40;
const MIN_UPPER_FOOT_CLEAR = 120;

type Box = { x: number; y: number; w: number; h: number };

function overlaps(a: Box, b: Box, pad = 0): boolean {
  return a.x < b.x + b.w + pad && a.x + a.w > b.x - pad &&
    a.y < b.y + b.h + pad && a.y + a.h > b.y - pad;
}

/** Anything that must not lie on a flight or on the walkable landing. */
function clutterOn(world: World, area: Box, opts: { walls: boolean; labels: boolean }): string[] {
  const bad: string[] = [];
  for (const l of world.lamps) {
    // Fixture halo, not just the lamp centre: a 44×24 ceiling tube footprint.
    const halo = {
      x: l.x - CEILING_LAMP.haloW / 2, y: l.y - CEILING_LAMP.haloH / 2,
      w: CEILING_LAMP.haloW, h: CEILING_LAMP.haloH
    };
    if (overlaps(halo, area)) bad.push(`lamp@${l.x.toFixed(0)},${l.y.toFixed(0)}`);
  }
  if (opts.labels) {
    for (const l of world.labels ?? []) {
      const m = labelMetrics(l.text, l.size ?? 12);
      const box = { x: l.x - m.halfW, y: l.y - m.halfH, w: m.halfW * 2, h: m.halfH * 2 };
      if (overlaps(box, area)) bad.push(`label:${l.text}`);
    }
  }
  for (const p of world.props ?? []) {
    if (propOverlapsRect(p, area)) bad.push(`${p.kind}@${p.x.toFixed(0)},${p.y.toFixed(0)}`);
  }
  for (const q of world.rects) {
    if (q.kind === 'stairs' || q.kind === 'building') continue;
    if (q.kind === 'wall') {
      if (opts.walls && overlaps(q, area, -1)) bad.push('wall');
      continue;
    }
    if (!FURNITURE_KINDS.has(q.kind)) continue;
    if (framesOverlap(q, area)) bad.push(`furniture:${q.kind}@${q.x.toFixed(0)},${q.y.toFixed(0)}`);
  }
  for (const m of world.wallMarks ?? []) {
    if (markTouchesArea(m, area)) bad.push(`mark@${m.x.toFixed(0)},${m.y.toFixed(0)}`);
  }
  return bad;
}

function wallGaps(stair: Box, bounds: Box): { left: number; top: number; right: number; bottom: number } {
  return {
    left: stair.x - bounds.x,
    top: stair.y - bounds.y,
    right: bounds.x + bounds.w - (stair.x + stair.w),
    bottom: bounds.y + bounds.h - (stair.y + stair.h)
  };
}

function hexRgb(hex: string): [number, number, number] {
  const v = hex.replace('#', '');
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}

function closeColor(data: Uint8ClampedArray, i: number, rgb: [number, number, number], tol = 4): boolean {
  return Math.abs(data[i] - rgb[0]) <= tol &&
    Math.abs(data[i + 1] - rgb[1]) <= tol &&
    Math.abs(data[i + 2] - rgb[2]) <= tol;
}

/** Draw one flight with the real stair painter and sample landing, handrails
    and the four newel posts. Returns the failed feature names. */
function paintCheck(w: number, h: number, wood: boolean): { bad: string[]; layout: string } {
  const layout = stairLayout(w, h, wood);
  const pal: StairPalette = layout.palette;
  const pad = 2;
  const c = makeCanvas(Math.ceil(w) + pad * 2, Math.ceil(h) + pad * 2);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, c.width, c.height);
  drawStairs(ctx, pad, pad, w, h, wood);
  const data = ctx.getImageData(0, 0, c.width, c.height).data;
  const at = (a: number, cross: number): number => {
    const x = pad + (layout.horizontal ? a : cross);
    const y = pad + (layout.horizontal ? cross : a);
    const px = Math.max(0, Math.min(c.width - 1, Math.round(x)));
    const py = Math.max(0, Math.min(c.height - 1, Math.round(y)));
    return (py * c.width + px) * 4;
  };
  const isAny = (i: number, colors: string[]): boolean =>
    colors.some((hex) => closeColor(data, i, hexRgb(hex)));
  const bad: string[] = [];
  // Landing deck covers the low-coordinate end of the flight.
  const landingCols = [pal.landing, pal.landingAlt, pal.landingEdge, pal.seam];
  let landHits = 0;
  let landN = 0;
  for (let a = 5; a < layout.landing - 1; a += 3) {
    for (let cross = 8; cross < layout.width - 8; cross += 3) {
      landN++;
      if (isAny(at(a, cross), landingCols)) landHits++;
    }
  }
  if (layout.landing < 34 || landN === 0 || landHits / landN < 0.45) bad.push('landing');
  // Treads run from the landing to the foot threshold.
  const treadCols = [pal.treadA, pal.treadB, pal.riser, pal.nosing];
  let treadHits = 0;
  let treadN = 0;
  for (let a = layout.landing + 4; a < layout.length - layout.lip - 2; a += 4) {
    for (let cross = 12; cross < layout.width - 12; cross += 4) {
      treadN++;
      if (isAny(at(a, cross), treadCols)) treadHits++;
    }
  }
  if (layout.steps < 6 || layout.run < 24 || treadN === 0 || treadHits / treadN < 0.25) bad.push('treads');
  // Handrails on both sides of the flight (painted over landings and treads).
  const railCols = [pal.rail, pal.railLight];
  let railL = 0;
  let railR = 0;
  const railN = 6;
  for (let i = 0; i < railN; i++) {
    const a = 20 + (layout.length - 40) * (i / (railN - 1));
    if (isAny(at(a, 4.6), railCols)) railL++;
    if (isAny(at(a, layout.width - 4.6), railCols)) railR++;
  }
  if (railL < railN - 1 || railR < railN - 1) bad.push('rails');
  // Four newel posts, sampled on their solid faces clear of the inner shadow.
  const postCols = [pal.newel, pal.newelLight];
  const postSpots: [number, number][] = [
    [8.5, 8.5], [8.5, layout.width - 2.5],
    [layout.length - 2.5, 8.5], [layout.length - 2.5, layout.width - 2.5]
  ];
  if (postSpots.some(([a, cross]) => !isAny(at(a, cross), postCols))) bad.push('posts');
  return {
    bad,
    layout: `landing ${layout.landing.toFixed(0)}px, ${layout.steps} steps, rails both sides, 4 posts`
  };
}

interface FlightReport {
  name: string;
  across: number;
  size: string;
  gaps: { left: number; top: number; right: number; bottom: number };
  head: number;
  foot: number;
  bugs: string[];
  paint: string;
}

function judgeFlight(
  name: string, world: World, stair: Box, bounds: Box,
  wood: boolean, area?: Box, labelsOnArea = true, upper = false
): FlightReport {
  const bugs: string[] = [];
  const across = Math.min(stair.w, stair.h);
  if (across < MIN_ACROSS) bugs.push(`across ${across.toFixed(1)} < ${MIN_ACROSS}`);
  const gaps = wallGaps(stair, bounds);
  for (const [side, gap] of Object.entries(gaps)) {
    if (gap < MIN_WALL_GAP - 1e-6) bugs.push(`${side} wall gap ${gap.toFixed(1)} < ${MIN_WALL_GAP}`);
  }
  // The head landing is the low-coordinate end, the foot threshold the high end.
  // Real floor must show before the wall at both ends; an upper-floor flight
  // needs a full landing apron before the south (or east) wall, never 10px.
  const alongH = stair.w >= stair.h;
  const head = alongH ? gaps.left : gaps.top;
  const foot = alongH ? gaps.right : gaps.bottom;
  const minFoot = upper ? MIN_UPPER_FOOT_CLEAR : MIN_FOOT_CLEAR;
  if (head < MIN_HEAD_CLEAR - 1e-6) bugs.push(`head floor ${head.toFixed(1)} < ${MIN_HEAD_CLEAR}`);
  if (foot < minFoot - 1e-6) bugs.push(`foot floor ${foot.toFixed(1)} < ${minFoot}`);
  const flightBad = clutterOn(world, stair, { walls: true, labels: true });
  if (flightBad.length) bugs.push(`flight clutter: ${flightBad.join(', ')}`);
  if (area) {
    const areaBad = clutterOn(world, area, { walls: false, labels: labelsOnArea });
    if (areaBad.length) bugs.push(`landing clutter: ${areaBad.join(', ')}`);
  }
  const paint = paintCheck(stair.w, stair.h, wood);
  if (paint.bad.length) bugs.push(`paint missing: ${paint.bad.join(', ')}`);
  return {
    name, across: across, size: `${stair.w}x${stair.h}`, gaps,
    head, foot,
    bugs, paint: paint.layout
  };
}

export function stairShots(): {
  ok: boolean; shots: unknown[]; twoStorey: FlightReport[]; hospital: FlightReport[];
  failures: string[]; missing: number;
} {
  fs.mkdirSync('shots/live', { recursive: true });
  const base = 424242;
  const street = getWorld(base);
  const shots: { name: string; out: string; live: string; size: string }[] = [];

  // Every enterable two-storey street building in this seed.
  const twoStorey = street.rects.filter((q) =>
    q.kind === 'building' && q.interior && q.floors === 2 && !!q.stair && q.walkinId !== undefined);
  const uses = new Set(twoStorey.map((q) => q.use));
  const failures: string[] = [];
  if (!uses.has('office')) failures.push('seed has no two-storey office');
  if (!uses.has('clinic')) failures.push('seed has no two-storey clinic');
  if (!uses.has('shop')) failures.push('seed has no two-storey shop');

  const reports: FlightReport[] = [];
  for (const b of twoStorey) {
    const stair = b.stair as Box;
    const room = (b.rooms ?? []).find((r) => r.style === 'stairwell');
    if (!room) {
      failures.push(`ground ${b.use}#${b.walkinId}: stairwell room missing`);
      continue;
    }
    const rep = judgeFlight(`street-${b.use}#${b.walkinId}-ground`, street, stair, room, true);
    reports.push(rep);
    for (const bug of rep.bugs) failures.push(`${rep.name}: ${bug}`);
  }

  // Every upper-floor stairwell of those buildings, generated exactly as the
  // game does. Its flight must stay wide and clear on the upper floor too.
  for (const b of twoStorey) {
    const id = b.walkinId as number;
    const upSeed = walkinSeed(base, id, 1);
    const upWorld = getWorld(upSeed);
    const stair = upWorld.walkin?.stair;
    const room = upWorld.walkin?.rooms.find((r) => r.kind === 'stairwell');
    if (!stair || !room) {
      failures.push(`upper ${b.use}#${id}: stairwell or stair missing`);
      continue;
    }
    const rep = judgeFlight(`street-${b.use}#${id}-upper`, upWorld, stair, room, true, undefined, true, true);
    reports.push(rep);
    for (const bug of rep.bugs) failures.push(`${rep.name}: ${bug}`);
  }

  // Hospital: all four floors use the same steel flight and west stairwell.
  // Keep the arrival landing and the open label strip below it clear too.
  const hospital: FlightReport[] = [];
  for (let floor = 0; floor < 4; floor++) {
    const hw = getWorld(hospitalSeed(base, floor));
    const hs = hw.rects.find((q) => q.kind === 'stairs');
    if (!hs) {
      failures.push(`hospital-${floor + 1}F: stairs rect missing`);
      continue;
    }
    const same = hs.x === STAIRWELL_FLIGHT.x && hs.y === STAIRWELL_FLIGHT.y &&
      hs.w === STAIRWELL_FLIGHT.w && hs.h === STAIRWELL_FLIGHT.h;
    if (!same) failures.push(`hospital-${floor + 1}F: flight moved from the shared stairwell footprint`);
    const rep = judgeFlight(`hospital-${floor + 1}F`, hw, hs, STAIRWELL_BOUNDS, false, STAIRWELL_LANDING);
    const nearArrival = hw.lamps.filter((l) =>
      l.kind === 'ceiling' && Math.hypot(l.x - STAIRS_ARRIVAL.x, l.y - STAIRS_ARRIVAL.y) < 120);
    if (nearArrival.length) rep.bugs.push(`lamp near STAIRS_ARRIVAL: ${nearArrival.length}`);
    const stairLamp = hw.lamps.find((l) =>
      l.kind === 'ceiling' && l.x > 54 && l.x < 250 && l.y > 70 && l.y < 400);
    if (!stairLamp) rep.bugs.push('stairwell ceiling lamp missing');
    hospital.push(rep);
    for (const bug of rep.bugs) failures.push(`${rep.name}: ${bug}`);
  }

  // Fresh stills with the shipped renderer and the shared still helper.
  const shop = twoStorey.find((q) => q.use === 'shop' && q.walkinId === 4) ??
    twoStorey.find((q) => q.use === 'shop');
  if (!shop || !shop.stair || !shop.rooms) throw new Error('two-storey shop stairwell not found');
  const groundRoom = shop.rooms.find((r) => r.style === 'stairwell') ?? shop.rooms[0];
  const gs = createState(base, 1);
  const gStair = shop.stair;
  {
    const p = gs.players[0];
    p.x = groundRoom.x + 40;
    p.y = groundRoom.y + groundRoom.h / 2;
    p.angle = Math.PI / 2;
    p.flashlight = false;
    p.hp = 100;
    gs.time = 720;
    gs.darkness = dayPhase(gs.time).d;
    gs.paused = true;
    renderStill({
      world: street, st: gs, player: p,
      camX: gStair.x + gStair.w / 2, camY: gStair.y + gStair.h / 2, zoom: 1.85,
      width: W, height: H, out: 'shots/live/stair-ground-floor.png'
    });
    shots.push({
      name: 'stair-ground-floor', out: 'shots/live/stair-ground-floor.png',
      live: 'shots/live/stair-ground-floor.png', size: `${gStair.w}x${gStair.h}`
    });
  }

  const upSeed = walkinSeed(base, shop.walkinId as number, 1);
  const upWorld = getWorld(upSeed);
  const upStair = upWorld.walkin?.stair;
  const upRoom = upWorld.walkin?.rooms.find((r) => r.kind === 'stairwell');
  if (!upStair || !upRoom) throw new Error('two-storey upper stair not found');
  const upSt = createWalkinState(upSeed, [], []);
  {
    const p = upSt.players[0];
    p.x = upStair.x + upStair.w + 36;
    p.y = upStair.y + upStair.h + 20;
    p.angle = Math.PI / 2;
    p.flashlight = false;
    p.hp = 100;
    upSt.time = 720;
    upSt.darkness = dayPhase(upSt.time).d;
    upSt.paused = true;
    // Show the whole stairwell from the north wall to the south wall, so the
    // clear floor before the foot and the wall is visible in the still.
    renderStill({
      world: upWorld, st: upSt, player: p,
      camX: upRoom.x + upRoom.w / 2,
      camY: upRoom.y + upRoom.h / 2 - 15, zoom: 0.87,
      width: W, height: H,
      out: 'shots/stairwell-two-storey.png', live: 'shots/live/stair-upper-floor.png'
    });
    shots.push({
      name: 'stairwell-two-storey', out: 'shots/stairwell-two-storey.png',
      live: 'shots/live/stair-upper-floor.png', size: `${upStair.w}x${upStair.h}`
    });
  }

  const hSeed = hospitalSeed(base, 1);
  const hWorld = getWorld(hSeed);
  const hStair = hWorld.rects.find((q) => q.kind === 'stairs');
  if (!hStair) throw new Error('hospital stair not found');
  const hSt = createHospitalState(base, 1, [], [{ x: 170, y: 700 }]);
  {
    const p = hSt.players[0];
    p.x = 170;
    p.y = 700;
    p.angle = Math.PI / 2;
    p.flashlight = false;
    p.hp = 100;
    hSt.time = 720;
    hSt.darkness = dayPhase(hSt.time).d;
    hSt.paused = true;
    renderStill({
      world: hWorld, st: hSt, player: p,
      camX: hStair.x + hStair.w / 2, camY: 405, zoom: 1.05,
      width: W, height: H,
      out: 'shots/stairwell-hospital.png', live: 'shots/live/hospital-stairwell.png'
    });
    shots.push({
      name: 'stairwell-hospital', out: 'shots/stairwell-hospital.png',
      live: 'shots/live/hospital-stairwell.png', size: `${hStair.w}x${hStair.h}`
    });
  }

  const files = shots.flatMap((s) => [s.out, s.live]);
  const missing = files.filter((f) => !fs.existsSync(f)).length;
  if (missing) failures.push(`${missing} shot file(s) missing`);
  if (reports.length < 4) failures.push(`only ${reports.length} street two-storey stairwells checked`);
  return {
    ok: failures.length === 0,
    shots, twoStorey: reports, hospital, failures, missing
  };
}
