/* Real-simulation proof for victim turning and corpse dressing in five
   furnished interiors: a diner, an office meeting room, a warehouse floor, a
   house living room and a cramped bedroom inside a rotated house. The gate
   runs every case with no files written; the shots run saves the same real
   renderer frames. Every dead body, dropped garment, blood pool, turn timer
   and rising actor comes from real step() ticks and the shipped damage and
   render code. */

import fs from 'node:fs';
import { DEFAULT_SETTINGS, emptyInput, type Settings } from '../src/core';
import { PLAYER_R, STEP, TURN_RISE, VICTIM_TURN_DELAY } from '../src/sim/config';
import { createState, getWorld } from '../src/sim/state';
import { drainEvents, step } from '../src/sim/step';
import { damagePlayer } from '../src/sim/act';
import { bleedOut, isDown } from '../src/sim/revive';
import { spawnEnemy } from '../src/sim/spawn';
import { ENEMY_AI } from '../src/sim/lifecycle';
import {
  CLOTHING_FURNITURE, GARMENT_HALF_H, GARMENT_HALF_W, INTERIOR_FURNITURE,
  clearFloorSpot, clothingSurface, garmentInFrame, garmentInRoom
} from '../src/sim/furniture';
import { blocked, roomAt } from '../src/sim/world';
import {
  circleHitsFrame, cornersOf, insideRect, isRotated, localSize, trigOf, type FrameRect
} from '../src/sim/geom';
import { Renderer } from '../src/render/renderer';
import { drawJunk } from '../src/render/props';
import type { EnemyState, SimEvent, SimState, World, WorldRect } from '../src/sim/types';
import { makeCanvas } from './headless';

const SEED = 424242;
const W = 960;
const H = 600;
const TARGET_Y = 262;
const settings: Settings = { ...DEFAULT_SETTINGS, quality: 'high', sound: false, volume: 0 };

type CaseKey = 'diner' | 'office' | 'warehouse' | 'house' | 'rotated';

interface CaseSpec {
  key: CaseKey;
  use: string;
  target: { x: number; y: number };
  styles: string[];
  /** require a genuinely rotated building and room frame */
  rotated?: boolean;
  /** pinned building:room id so a picker regression cannot drift silently */
  expectId: string;
  /** independent minimum for the room role, not copied from the picker */
  minFurniture: number;
  minSurfaces: number;
  requiredKinds: string[];
}

const CASES: CaseSpec[] = [
  {
    key: 'diner', use: 'diner', target: { x: 3980, y: 4650 }, styles: ['diner'],
    expectId: '3980,4650:3998,4668',
    minFurniture: 6, minSurfaces: 2, requiredKinds: ['table', 'chair', 'counter', 'bin']
  },
  {
    key: 'office', use: 'office', target: { x: 4000, y: 2920 }, styles: ['meeting'],
    expectId: '4000,2920:4018,3131',
    minFurniture: 5, minSurfaces: 2, requiredKinds: ['table', 'chair', 'cabinet']
  },
  {
    key: 'warehouse', use: 'warehouse', target: { x: 2800, y: 1800 }, styles: ['warehouse'],
    expectId: '2800,1800:3100,1818',
    minFurniture: 6, minSurfaces: 2, requiredKinds: ['shelf', 'locker', 'crate']
  },
  {
    key: 'house', use: 'house', target: { x: 3980, y: 2300 }, styles: ['living'],
    expectId: '3980,2300:3998,2318',
    minFurniture: 6, minSurfaces: 2, requiredKinds: ['sofa', 'tv', 'table', 'chair', 'bin']
  },
  {
    // Rotated house at 1298,2780 (moved by the wider house layouts): a
    // 166 x 177 bedroom at -11 degrees, the tightest rotated room with two
    // clothing surfaces. The rotated frame tests every containment, drag and
    // placement rule on a slanted room.
    key: 'rotated', use: 'house', target: { x: 1298, y: 2780 }, styles: ['bedroom'],
    rotated: true,
    expectId: '1298,2780:1747,2991',
    minFurniture: 7, minSurfaces: 2,
    requiredKinds: ['bed', 'desk', 'wardrobe', 'chair', 'cabinet', 'shelf', 'bin']
  }
];

type RoomBox = NonNullable<WorldRect['rooms']>[number];

interface Spot { x: number; y: number }

interface RoomPick {
  building: WorldRect;
  room: RoomBox;
  victim: Spot;
  feeder: Spot;
  drag: Spot;
  witness: Spot;
  pieces: WorldRect[];
  surfaces: WorldRect[];
  kinds: string[];
}

interface GarmentPlacement {
  x: number;
  y: number;
  angle: number;
  hostKind: string;
  hostLocal: string;
  garmentInHost: boolean;
  garmentInRoom: boolean;
}

interface FloorPlacement {
  kind: string;
  x: number;
  y: number;
  inRoom: boolean;
  clear: boolean;
}

interface DressResult {
  ok: boolean;
  clothing: number;
  clothingOnFurniture: number;
  clothingFullyOnFurniture: boolean;
  garmentsInRoom: boolean;
  dressedSurfaces: number;
  floorProps: number;
  floorClear: number;
  propsInside: boolean;
  initialFloorClear: boolean;
  initialProps: string[];
  initialPlacements: { kind: string; x: number; y: number }[];
  garmentPlacements: GarmentPlacement[];
  floorPlacements: FloorPlacement[];
  kinds: string[];
  trail: number;
  dragDecals: number;
  feedDone: boolean;
  feedTicks: number;
  clothingPixels: number[];
  debrisPixels: Record<string, number>;
  downBlood: number;
  dressBlood: number;
  note: string;
}

interface TurnResult {
  ok: boolean;
  earlyTurn: boolean;
  ticksToTurn: number;
  turnEvent: boolean;
  remainRemoved: boolean;
  turnedKind: string | null;
  riseTicks: number;
  riseCaptured: boolean;
  leftTurn: boolean;
  chased: boolean;
  attacked: boolean;
  partialFeed: boolean;
  fedTicks: number;
  fedClothing: number;
  keptClothing: number;
  keptDressing: boolean;
  bloodPoolKept: boolean;
  riseDiff: number;
  turnedDiff: number;
  downDiff: number;
  greenPixels: number;
  note: string;
}

interface CaseResult {
  ok: boolean;
  key: CaseKey;
  use: string;
  style: string;
  rotated: boolean;
  angleDeg: number;
  id: string;
  seed: number;
  room: string;
  furniture: number;
  kinds: string[];
  surfaces: number;
  zoom: number;
  dress: DressResult;
  turn: TurnResult;
  note: string;
}

interface CrampedCheck {
  ok: boolean;
  doorway: boolean;
  floorFallback: boolean;
  doorSpotsTried: number;
  floorSamples: number;
  notes: string;
}

interface ArtCheck {
  ok: boolean;
  samples: number;
  maxX: number;
  maxY: number;
  halfW: number;
  halfH: number;
  notes: string;
}

interface CorpseReport {
  ok: boolean;
  cases: Record<CaseKey, CaseResult>;
  cramped?: CrampedCheck;
  art?: ArtCheck;
  failures: string[];
}

interface CorpseShotsReport {
  ok: boolean;
  cases: Record<CaseKey, CaseResult>;
  stills: number;
}

/* ---------------- small geometry tests ---------------- */

function centreIn(q: WorldRect, room: RoomBox): boolean {
  return insideRect(room, q.x + q.w / 2, q.y + q.h / 2, 0);
}

function rectInsideRoom(room: FrameRect, q: WorldRect): boolean {
  return cornersOf(q).every((p) => insideRect(room, p.x, p.y, -1));
}

function inRoomAt(room: RoomBox, x: number, y: number, inset = 0.5): boolean {
  return insideRect(room, x, y, inset);
}

function roomKey(world: World, x: number, y: number): string {
  const r = roomAt(world, x, y);
  if (!r) return '';
  return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)},${r.name}`;
}

function pickKey(room: RoomBox): string {
  return `${Math.round(room.x)},${Math.round(room.y)},${Math.round(room.w)},${Math.round(room.h)},${room.style}`;
}

function onClothingFurniture(world: World, x: number, y: number, pad: number): boolean {
  return world.rects.some((q) =>
    CLOTHING_FURNITURE.has(q.kind) && circleHitsFrame(q, x, y, pad));
}

function clearLine(world: World, a: Spot, b: Spot): boolean {
  const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 6));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (blocked(world, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 4)) return false;
  }
  return true;
}

function clearFurnitureLine(world: World, a: Spot, b: Spot): boolean {
  const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 6));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (onClothingFurniture(world, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 4)) return false;
  }
  return true;
}

function* localPoints(room: RoomBox, pad: number, stride: number): Generator<Spot> {
  const size = localSize(room);
  const cx = room.x + room.w / 2;
  const cy = room.y + room.h / 2;
  const { c, s } = trigOf(room);
  for (let ly = -size.h / 2 + pad; ly <= size.h / 2 - pad; ly += stride) {
    for (let lx = -size.w / 2 + pad; lx <= size.w / 2 - pad; lx += stride) {
      yield { x: cx + lx * c - ly * s, y: cy + lx * s + ly * c };
    }
  }
}

function pathReaches(world: World, room: RoomBox, goal: Spot, start: Spot): boolean {
  const pad = 60;
  const minX = Math.min(start.x, goal.x, room.x) - pad;
  const maxX = Math.max(start.x, goal.x, room.x + room.w) + pad;
  const minY = Math.min(start.y, goal.y, room.y) - pad;
  const maxY = Math.max(start.y, goal.y, room.y + room.h) + pad;
  const stride = 14;
  if (blocked(world, start.x, start.y, PLAYER_R)) return false;
  const seen = new Set<string>([`${start.x},${start.y}`]);
  const queue: Spot[] = [start];
  const target = pickKey(room);
  while (queue.length > 0) {
    const q = queue.shift()!;
    if (Math.hypot(q.x - goal.x, q.y - goal.y) <= stride * 1.6) {
      if (roomKey(world, q.x, q.y) === target) return true;
    }
    for (const [dx, dy] of [[stride, 0], [-stride, 0], [0, stride], [0, -stride]]) {
      const x = q.x + dx;
      const y = q.y + dy;
      if (x < minX || x > maxX || y < minY || y > maxY) continue;
      const key = `${x},${y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (blocked(world, x, y, PLAYER_R)) continue;
      queue.push({ x, y });
    }
  }
  return false;
}

/** A real walk from the street through the front door to the body spot. */
function reachableFromFrontDoor(world: World, pick: RoomPick): boolean {
  const door = pick.building.door;
  if (!door) return false;
  const b = pick.building;
  const cx = door.x + door.w / 2;
  const cy = door.y + door.h / 2;
  // Door.side is the local side; turn its outward normal with the house.
  const local = door.side === 0 ? { x: 0, y: -1 }
    : door.side === 1 ? { x: 1, y: 0 }
    : door.side === 2 ? { x: 0, y: 1 }
    : { x: -1, y: 0 };
  const { c, s } = trigOf(b);
  const dx = local.x * c - local.y * s;
  const dy = local.x * s + local.y * c;
  for (const d of [24, 36, 48, 62, 76]) {
    const spot = { x: cx + dx * d, y: cy + dy * d };
    if (insideRect(b, spot.x, spot.y, 6)) continue;
    if (blocked(world, spot.x, spot.y, PLAYER_R)) continue;
    return pathReaches(world, pick.room, pick.victim, spot);
  }
  return false;
}

function farSpot(world: World, room: RoomBox, victim: Spot): Spot | null {
  const cx = room.x + room.w / 2;
  const cy = room.y + room.h / 2;
  for (const leftOnly of [true, false]) {
    for (let r = 470; r <= 900; r += 30) {
      for (let i = 0; i < 32; i++) {
        const a = leftOnly
          ? Math.PI + (i / 31 - 0.5) * 1.65
          : (i / 32) * Math.PI * 2;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (x < 30 || y < 30 || x > world.w - 30 || y > world.h - 30) continue;
        if (blocked(world, x, y, PLAYER_R + 2)) continue;
        if (Math.hypot(x - victim.x, y - victim.y) < 470) continue;
        if (inRoomAt(room, x, y, 0)) continue;
        // also refuse a spot inside any other room: the feeder must not sense a
        // survivor through a wall while the body is being eaten.
        if (roomAt(world, x, y)) continue;
        return { x, y };
      }
    }
  }
  return null;
}

function pickWitness(
  world: World, room: RoomBox, victim: Spot, feeder: Spot, grid: Spot[]
): Spot | null {
  let best: Spot | null = null;
  let bestScore = -Infinity;
  // The killing blow knocks the body 7 px east, and the risen actor smells a
  // survivor within 130 px. Pick and test from that real corpse spot.
  const knock = { x: victim.x + 7, y: victim.y };
  for (const p of grid) {
    const d = Math.hypot(p.x - knock.x, p.y - knock.y);
    // Stay near enough that even a full 38 px feeding drag leaves the risen
    // actor inside the 130 px smell range.
    if (d < 86 || d > 90) continue;
    if (blocked(world, p.x, p.y, PLAYER_R + 2)) continue;
    if (onClothingFurniture(world, p.x, p.y, 6)) continue;
    if (roomKey(world, p.x, p.y) !== pickKey(room)) continue;
    if (!clearLine(world, knock, p)) continue;
    if (!clearFurnitureLine(world, knock, p)) continue;
    let open = 0;
    for (let oy = -16; oy <= 16; oy += 8) {
      for (let ox = -16; ox <= 16; ox += 8) {
        if (!blocked(world, p.x + ox, p.y + oy, PLAYER_R)) open++;
      }
    }
    // Stay off the drag line so the meal can still pull east while the
    // witness waits to meet the risen actor.
    const dragPenalty = Math.abs(p.y - victim.y) < 24 && p.x > victim.x ? 8 : 0;
    const side = (p.x - victim.x) * (feeder.y - victim.y) - (p.y - victim.y) * (feeder.x - victim.x);
    const score = open * 2 - Math.abs(d - 88) * 0.15 - dragPenalty + (side < 0 ? 2 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return best;
}

function pickRoom(world: World, spec: CaseSpec): RoomPick | null {
  const building = world.rects
    .filter((b) => b.interior && b.use === spec.use && b.door && b.rooms &&
      (!spec.rotated || isRotated(b)))
    .sort((a, b) =>
      Math.hypot(a.x - spec.target.x, a.y - spec.target.y) -
      Math.hypot(b.x - spec.target.x, b.y - spec.target.y))[0];
  if (!building || !building.rooms) return null;
  let best: (RoomPick & { score: number }) | null = null;
  for (const room of building.rooms) {
    if (!spec.styles.includes(room.style)) continue;
    if (spec.rotated && !isRotated(room)) continue;
    const pieces = world.rects.filter((q) =>
      INTERIOR_FURNITURE.has(q.kind) && centreIn(q, room));
    const surfaces = pieces.filter((q) =>
      clothingSurface(q) && rectInsideRoom(room, q));
    if (pieces.length < spec.minFurniture || surfaces.length < spec.minSurfaces) continue;
    const kinds = [...new Set(pieces.map((q) => q.kind))];
    const centre = { x: room.x + room.w / 2, y: room.y + room.h / 2 };
    const witnessGrid = [...localPoints(room, 20, 10)];
    let roomBest: (RoomPick & { score: number }) | null = null;
    for (const p of localPoints(room, 32, 18)) {
      if (blocked(world, p.x, p.y, PLAYER_R + 2)) continue;
      if (onClothingFurniture(world, p.x, p.y, 6)) continue;
      if (roomKey(world, p.x, p.y) !== pickKey(room)) continue;
      const feeder = { x: p.x - 19, y: p.y + 2 };
      const drag = { x: p.x + 42, y: p.y };
      const follow = { x: feeder.x + 38, y: feeder.y };
      if (blocked(world, feeder.x, feeder.y, 10)) continue;
      if (blocked(world, drag.x, drag.y, 8)) continue;
      if (blocked(world, follow.x, follow.y, 10)) continue;
      if (onClothingFurniture(world, feeder.x, feeder.y, 4)) continue;
      if (onClothingFurniture(world, drag.x, drag.y, 4)) continue;
      if (onClothingFurniture(world, follow.x, follow.y, 4)) continue;
      if (!clearLine(world, p, feeder)) continue;
      if (!clearLine(world, p, drag)) continue;
      if (!clearLine(world, feeder, follow)) continue;
      if (!clearFurnitureLine(world, p, drag)) continue;
      if (!clearFurnitureLine(world, feeder, follow)) continue;
      if (roomKey(world, feeder.x, feeder.y) !== pickKey(room)) continue;
      if (roomKey(world, drag.x, drag.y) !== pickKey(room)) continue;
      if (roomKey(world, follow.x, follow.y) !== pickKey(room)) continue;
      const witness = pickWitness(world, room, p, feeder, witnessGrid);
      if (!witness) continue;
      const nearest = Math.min(...surfaces.map((q) =>
        Math.hypot(q.x + q.w / 2 - p.x, q.y + q.h / 2 - p.y)));
      if (nearest > 300) continue;
      let open = 0;
      for (let oy = -20; oy <= 20; oy += 10) {
        for (let ox = -20; ox <= 20; ox += 10) {
          if (!blocked(world, p.x + ox, p.y + oy, 10)) open++;
        }
      }
      let score = open;
      score += Math.min(24, pieces.length * 2) + Math.min(12, surfaces.length * 2);
      score += Math.max(0, 180 - nearest) / 6;
      score -= Math.hypot(p.x - centre.x, p.y - centre.y) / 40;
      const candidate: RoomPick & { score: number } = {
        building, room, victim: p, feeder, drag, witness, pieces, surfaces, kinds, score
      };
      if (!roomBest || score > roomBest.score) roomBest = candidate;
    }
    if (roomBest && (!best || roomBest.score > best.score)) best = roomBest;
  }
  if (!best) return null;
  const { score: _score, ...pick } = best;
  return reachableFromFrontDoor(world, pick) ? pick : null;
}

/* ---------------- frame helpers ---------------- */

interface View {
  canvas: HTMLCanvasElement;
  renderer: Renderer;
  render(): void;
  data(): Uint8ClampedArray;
  save(path: string): void;
  screen(x: number, y: number): Spot;
}

interface Camera { x: number; y: number; zoom: number }

function cameraFor(pick: RoomPick): Camera {
  let minX = pick.victim.x - 42;
  let maxX = pick.victim.x + 42;
  let minY = pick.victim.y - 42;
  let maxY = pick.victim.y + 42;
  const include = (x: number, y: number, pad: number): void => {
    minX = Math.min(minX, x - pad);
    maxX = Math.max(maxX, x + pad);
    minY = Math.min(minY, y - pad);
    maxY = Math.max(maxY, y + pad);
  };
  include(pick.witness.x, pick.witness.y, 30);
  const near = pick.surfaces.slice().sort((a, b) =>
    Math.hypot(a.x + a.w / 2 - pick.victim.x, a.y + a.h / 2 - pick.victim.y) -
    Math.hypot(b.x + b.w / 2 - pick.victim.x, b.y + b.h / 2 - pick.victim.y)).slice(0, 2);
  for (const q of near) {
    include(q.x, q.y, 8);
    include(q.x + q.w, q.y + q.h, 8);
  }
  const zoom = Math.max(1.75, Math.min(2.8, Math.min(W / (maxX - minX + 34), 500 / (maxY - minY + 34))));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return { x: cx, y: cy + (H / 2 - TARGET_Y) / zoom, zoom };
}

function makeView(st: SimState, world: World, p: SimState['players'][number], cam: Camera): View {
  const canvas = makeCanvas(W, H);
  const renderer = new Renderer(canvas);
  renderer.resize();
  renderer.cameraFor = () => {};
  const setCamera = (): void => {
    renderer.camX = cam.x;
    renderer.camY = cam.y;
    renderer.zoom = cam.zoom;
    renderer.shake = 0;
  };
  // Street buildings now stay shut to anyone outside them, so the proof
  // looks through a witness standing where the survivor first opened the
  // room. The survivor itself still walks away to clear feeding range.
  const witness = { ...p, x: p.x, y: p.y, alive: true };
  const render = (): void => {
    setCamera();
    renderer.render(st, world, p, settings, STEP, STEP, [witness]);
  };
  render();
  return {
    canvas,
    renderer,
    render,
    data: () => renderer.ctx.getImageData(0, 0, canvas.width, canvas.height).data,
    save: (path: string) => {
      fs.writeFileSync(path,
        (canvas as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));
    },
    screen: (x: number, y: number) => ({
      x: renderer.vw / 2 + (x - renderer.camX) * renderer.zoom,
      y: renderer.vh / 2 + (y - renderer.camY) * renderer.zoom
    })
  };
}

function countBox(
  data: Uint8ClampedArray, width: number, height: number,
  x0: number, y0: number, x1: number, y1: number,
  pred: (r: number, g: number, b: number) => boolean
): number {
  const left = Math.max(0, Math.floor(x0));
  const top = Math.max(0, Math.floor(y0));
  const right = Math.min(width, Math.ceil(x1));
  const bottom = Math.min(height, Math.ceil(y1));
  let n = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] < 30) continue;
      if (pred(data[i], data[i + 1], data[i + 2])) n++;
    }
  }
  return n;
}

const blood = (rr: number, gg: number, bb: number): boolean =>
  rr > 40 && rr < 225 && gg < rr * 0.6 && bb < rr * 0.55;
const clothColor = (rr: number, gg: number, bb: number): boolean =>
  bb > 45 && bb > rr + 6 && bb > gg + 2;
const bagColor = (rr: number, gg: number, bb: number): boolean =>
  rr > 70 && rr < 175 && gg > 45 && gg < 135 && bb < 110 && rr > gg + 10;
const shoeColor = (rr: number, gg: number, bb: number): boolean =>
  rr < 85 && gg < 88 && bb < 96;
const boneColor = (rr: number, gg: number, bb: number): boolean =>
  rr > 140 && gg > 130 && bb > 105 && bb < 230;
const greenBody = (rr: number, gg: number, bb: number): boolean =>
  gg > rr + 4 && gg > bb + 8;

function itemPixels(
  view: View, data: Uint8ClampedArray, x: number, y: number,
  pred: (r: number, g: number, b: number) => boolean
): number {
  const s = view.screen(x, y);
  return countBox(data, view.canvas.width, view.canvas.height,
    s.x - 20, s.y - 20, s.x + 20, s.y + 20, pred);
}

function boxDiff(
  a: Uint8ClampedArray, b: Uint8ClampedArray, width: number, height: number,
  cx: number, cy: number, half: number
): number {
  const left = Math.max(0, Math.floor(cx - half));
  const top = Math.max(0, Math.floor(cy - half));
  const right = Math.min(width, Math.ceil(cx + half));
  const bottom = Math.min(height, Math.ceil(cy + half));
  let n = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const i = (y * width + x) * 4;
      const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      if (d > 30) n++;
    }
  }
  return n;
}

/* ---------------- real-sim scenarios ---------------- */

function setupState(seed: number): { st: SimState; world: World } {
  const world = getWorld(seed);
  const st = createState(seed, 1);
  st.paused = false;
  st.enemies.length = 0;
  st.waveT = 9999;
  st.spawnTimer = 9999;
  st.projectiles.length = 0;
  st.time = 0;
  st.darkness = 0;
  const p = st.players[0];
  p.flashlight = false;
  p.hp = 1000;
  p.maxHp = 1000;
  p.invuln = 0;
  return { st, world };
}

function addVictim(st: SimState, pick: RoomPick): SimState['players'][number] {
  const p = st.players[0];
  const victim = {
    ...p, slot: 1, x: pick.victim.x, y: pick.victim.y,
    angle: 0, hp: 600, maxHp: 600, invuln: 0, alive: true
  };
  st.players.push(victim);
  return victim;
}

function killVictim(
  st: SimState, world: World, pick: RoomPick, victim: SimState['players'][number]
): SimState['remains'][number] | null {
  const before = st.remains.length;
  damagePlayer(st, victim, 9999, pick.victim.x - 10, pick.victim.y, 'shambler');
  if (isDown(victim)) bleedOut(st, victim);
  if (victim.alive) return null;
  const remain = st.remains.slice(before).find((r) => r.source === 'victim');
  if (!remain) return null;
  if (roomKey(world, remain.x, remain.y) !== pickKey(pick.room)) return null;
  return remain;
}

function dressScenario(
  spec: CaseSpec, pick: RoomPick, cam: Camera, shots: boolean
): DressResult {
  const { st, world } = setupState(SEED);
  const p = st.players[0];
  const victim = addVictim(st, pick);
  const away = farSpot(world, pick.room, pick.victim);
  const failures: string[] = [];
  const fail = (msg: string): void => { failures.push(msg); };
  if (!away) return emptyDress('no clear survivor spot beyond feeding range');
  p.x = pick.victim.x - 30;
  p.y = pick.victim.y + 10;
  const view = makeView(st, world, p, cam);
  p.x = away.x;
  p.y = away.y;
  p.angle = 0;
  p.hp = 1000;
  const beforeProps = new Set(st.aftermath);
  const beforeDecals = st.decals.length;
  const remain = killVictim(st, world, pick, victim);
  if (!remain) fail('victim did not leave a room-bound turn record');
  drainEvents(st);
  const initialProps = st.aftermath.filter((q) => !beforeProps.has(q));
  const initialFloorClear = initialProps.every((q) =>
    inRoomAt(pick.room, q.x, q.y, 0.5) && !blocked(world, q.x, q.y, 5));
  if (!initialFloorClear) fail('initial belongings landed inside furniture or outside the room');

  view.render();
  const down = view.data();
  if (shots) view.save(`shots/corpse-${spec.key}-down.png`);

  let feeder: EnemyState | null = null;
  if (remain) {
    feeder = spawnEnemy(st, 'shambler', pick.feeder.x, pick.feeder.y);
    feeder.ai = ENEMY_AI.wander;
    feeder.aware = 0;
    feeder.abilityCd = 0;
    feeder.atkCd = 0;
    st.enemies.length = 0;
    st.enemies.push(feeder);
  }
  let feedDone = false;
  let feedTicks = 0;
  for (let i = 0; i < 900 && remain; i++) {
    step(st, world, [emptyInput(p.angle)]);
    feedTicks++;
    const evs = drainEvents(st);
    view.renderer.onEvents(evs, st);
    if (evs.some((e) => e.t === 'feed' && e.stage === 'done')) {
      feedDone = true;
      break;
    }
    if (remain.eaten === undefined || remain.eaten >= 1) {
      feedDone = true;
      break;
    }
  }
  view.render();
  const dress = view.data();
  if (shots) view.save(`shots/corpse-${spec.key}-dress.png`);

  const newProps = st.aftermath.filter((q) => !beforeProps.has(q));
  const clothingProps = newProps.filter((q) => q.kind === 'clothing');
  const floorProps = newProps.filter((q) => q.kind !== 'clothing');
  const hosts = clothingProps.map((q) =>
    pick.surfaces.find((f) => garmentInFrame(f, q.x, q.y, q.angle ?? 0)) ?? null);
  const clothingFullyOnFurniture = clothingProps.length >= 2 &&
    hosts.every((q) => q !== null);
  const clothingOnFurniture = hosts.filter((q) => q !== null).length;
  const garmentsInRoom = clothingProps.every((q) =>
    garmentInRoom(pick.room, q.x, q.y, q.angle ?? 0));
  const dressedSurfaces = new Set(hosts.filter((q): q is WorldRect => q !== null)).size;
  const propsInside = newProps.every((q) => inRoomAt(pick.room, q.x, q.y, 0.5)) &&
    garmentsInRoom;
  const floorClear = floorProps.filter((q) =>
    inRoomAt(pick.room, q.x, q.y, 0.5) && !blocked(world, q.x, q.y, 5)).length;
  const r1 = (v: number): number => Math.round(v * 10) / 10;
  const initialPlacements = initialProps.map((q) => ({
    kind: q.kind, x: r1(q.x), y: r1(q.y)
  }));
  const garmentPlacements: GarmentPlacement[] = clothingProps.map((q, i) => {
    const host = hosts[i];
    return {
      x: r1(q.x), y: r1(q.y), angle: Math.round((q.angle ?? 0) * 100) / 100,
      hostKind: host?.kind ?? 'none',
      hostLocal: host ? `${localSize(host).w.toFixed(0)}x${localSize(host).h.toFixed(0)}` : 'none',
      garmentInHost: host ? garmentInFrame(host, q.x, q.y, q.angle ?? 0) : false,
      garmentInRoom: garmentInRoom(pick.room, q.x, q.y, q.angle ?? 0)
    };
  });
  const floorPlacements: FloorPlacement[] = floorProps.map((q) => ({
    kind: q.kind, x: r1(q.x), y: r1(q.y),
    inRoom: inRoomAt(pick.room, q.x, q.y, 0.5),
    clear: !blocked(world, q.x, q.y, 5)
  }));
  const kinds = [...new Set(newProps.map((q) => q.kind))].sort();
  const trail = remain && remain.fromX !== undefined && remain.fromY !== undefined
    ? Math.hypot(remain.x - remain.fromX, remain.y - remain.fromY) : 0;
  const dragDecals = st.decals.slice(beforeDecals).filter((d) => (d.smear ?? 0) > 0).length;
  const clothingPixels = clothingProps.map((q) => itemPixels(view, dress, q.x, q.y, clothColor));
  const debrisPixels: Record<string, number> = { shoe: 0, bag: 0, bone: 0 };
  for (const kind of ['shoe', 'bag', 'bone'] as const) {
    const pred = kind === 'shoe' ? shoeColor : kind === 'bag' ? bagColor : boneColor;
    for (const q of newProps.filter((w) => w.kind === kind)) {
      debrisPixels[kind] += itemPixels(view, dress, q.x, q.y, pred);
    }
  }
  const corpseScreen = view.screen(remain?.x ?? pick.victim.x, remain?.y ?? pick.victim.y);
  const bloodBox = (data: Uint8ClampedArray): number => countBox(
    data, view.canvas.width, view.canvas.height,
    corpseScreen.x - 105, corpseScreen.y - 90, corpseScreen.x + 105, corpseScreen.y + 90, blood);
  const downBlood = bloodBox(down);
  const dressBlood = bloodBox(dress);

  if (!feedDone) fail('feeding did not finish');
  if (st.remains.includes(remain!)) fail('consumed body stayed in the remains list');
  if (clothingProps.length < 2) fail(`only ${clothingProps.length} dropped garments`);
  if (!clothingFullyOnFurniture) fail('dropped garment is not fully on a solid furniture top');
  if (!garmentsInRoom) fail('a dropped garment overhangs the room frame');
  if (dressedSurfaces < 1) fail('no furniture top carries the dropped clothes');
  if (!propsInside) fail('a dropped prop escaped the room');
  if (floorClear !== floorProps.length) fail('floor debris sits inside furniture or outside the room');
  if (!kinds.includes('shoe') || !kinds.includes('bag') || !kinds.includes('bone')) {
    fail(`missing floor dressing kinds: ${kinds.join(',')}`);
  }
  if (trail < 20) fail(`corpse drag is too short: ${trail.toFixed(1)}`);
  if (dragDecals < 20) fail(`too few drag smear decals: ${dragDecals}`);
  if (downBlood < 1500) fail(`downed corpse shows too little blood: ${downBlood}`);
  if (dressBlood < 2500) fail(`dressed room shows too little blood: ${dressBlood}`);
  if (clothingPixels.some((n) => n < 250)) {
    fail(`dropped garment is not visible in the still: ${clothingPixels.join(',')}`);
  }
  if (debrisPixels.shoe < 150) fail(`shoe is not visible in the still: ${debrisPixels.shoe}`);
  if (debrisPixels.bag < 250) fail(`bag is not visible in the still: ${debrisPixels.bag}`);
  if (debrisPixels.bone < 150) fail(`bones are not visible in the still: ${debrisPixels.bone}`);

  return {
    ok: failures.length === 0,
    clothing: clothingProps.length,
    clothingOnFurniture,
    clothingFullyOnFurniture,
    garmentsInRoom,
    dressedSurfaces,
    floorProps: floorProps.length,
    floorClear,
    propsInside,
    initialFloorClear,
    initialProps: initialProps.map((q) => q.kind),
    initialPlacements,
    garmentPlacements,
    floorPlacements,
    kinds,
    trail: Math.round(trail * 10) / 10,
    dragDecals,
    feedDone,
    feedTicks,
    clothingPixels,
    debrisPixels,
    downBlood,
    dressBlood,
    note: failures.join('; ')
  };
}

function turnScenario(
  spec: CaseSpec, pick: RoomPick, cam: Camera, shots: boolean
): TurnResult {
  const { st, world } = setupState(SEED);
  const p = st.players[0];
  const victim = addVictim(st, pick);
  const failures: string[] = [];
  const fail = (msg: string): void => { failures.push(msg); };
  const away = farSpot(world, pick.room, pick.victim);
  if (!away) return emptyTurn('no clear survivor spot beyond feeding range');
  p.x = pick.witness.x;
  p.y = pick.witness.y;
  p.angle = 0;
  p.invuln = 0;
  const view = makeView(st, world, p, cam);
  const beforeDecals = st.decals.length;
  const remain = killVictim(st, world, pick, victim);
  if (!remain) return emptyTurn('victim did not leave a room-bound turn record');
  const initialProps = st.aftermath.slice();
  drainEvents(st);
  view.render();
  const down = view.data();

  // Combined case: an interrupted meal drops a garment onto furniture first.
  // Park the witness out of range, let a real feeder take the first pieces,
  // then pull the feeder away. The abandoned body keeps its turn timer and
  // must get up with the dropped garment, floor dressing and blood still there.
  p.x = away.x;
  p.y = away.y;
  p.angle = 0;
  const feeder = spawnEnemy(st, 'shambler', pick.feeder.x, pick.feeder.y);
  feeder.ai = ENEMY_AI.wander;
  feeder.aware = 0;
  feeder.abilityCd = 0;
  feeder.atkCd = 0;
  st.enemies.length = 0;
  st.enemies.push(feeder);
  let fedTicks = 0;
  let partialFeed = false;
  for (let i = 0; i < 360; i++) {
    step(st, world, [emptyInput(p.angle)]);
    fedTicks++;
    const evs = drainEvents(st);
    view.renderer.onEvents(evs, st);
    if (st.aftermath.some((q) => !initialProps.includes(q) && q.kind === 'clothing')) {
      partialFeed = true;
      break;
    }
    if (!st.remains.includes(remain)) break;
  }
  const fedClothing = st.aftermath.filter((q) =>
    !initialProps.includes(q) && q.kind === 'clothing').length;
  if (!partialFeed) fail('interrupted feed dropped no garment before turning');
  const beforeProps = st.aftermath.slice();
  const beforeClothes = beforeProps.filter((q) => q.kind === 'clothing');
  st.enemies.length = 0;
  p.x = pick.witness.x;
  p.y = pick.witness.y;
  p.angle = 0;
  p.hp = 1000;
  for (let i = 0; i < 4 && remain.feeder !== undefined; i++) {
    step(st, world, [emptyInput(p.angle)]);
    const evs = drainEvents(st);
    view.renderer.onEvents(evs, st);
  }
  if (remain.feeder !== undefined) fail('abandoned meal did not release the corpse');
  if (!st.remains.includes(remain)) fail('victim was consumed after the feeder left');
  // The turn timer is paused while a body is being eaten, so the interrupted
  // body resumes with whatever delay it had left when the feeder left.
  const resumeT = remain.turnT ?? 0;
  if (!(resumeT > 0 && resumeT <= VICTIM_TURN_DELAY)) {
    fail('turn timer left when the meal stopped is outside its real range');
  }
  const startTick = st.tick;
  let earlyTurn = false;
  let turnEvent: SimEvent | null = null;
  let turned: EnemyState | null = null;
  let ticksToTurn = -1;
  let decalsBeforeTurn = st.decals.length;
  for (let i = 0; i < 240; i++) {
    decalsBeforeTurn = st.decals.length;
    step(st, world, [emptyInput(p.angle)]);
    const evs = drainEvents(st);
    view.renderer.onEvents(evs, st);
    const ev = evs.find((e) => e.t === 'turn');
    const elapsed = (st.tick - startTick) * STEP;
    if (elapsed < resumeT - 0.1 &&
        (ev || st.enemies.some((e) => e.ai === ENEMY_AI.turn))) {
      earlyTurn = true;
    }
    if (!ev && !st.remains.includes(remain)) fail('victim remain vanished before it turned');
    if (ev) {
      turnEvent = ev;
      ticksToTurn = st.tick - startTick;
      turned = st.enemies.find((e) => e.ai === ENEMY_AI.turn) ?? null;
      break;
    }
  }
  const turnAt = { x: remain.x, y: remain.y };
  const turnDecal = st.decals.slice(decalsBeforeTurn).some((d) =>
    d.kind === 'blood' && Math.hypot(d.x - turnAt.x, d.y - turnAt.y) < 2 &&
    Math.max(10, remain.r * 1.45) - d.r < 0.01);
  if (earlyTurn) fail('victim rose before its turn timer elapsed');
  if (!turnEvent) fail('victim never turned into a living actor');
  if (Math.abs(ticksToTurn - resumeT / STEP) > 3) {
    fail(`turn fired after ${ticksToTurn} ticks, want about ${(resumeT / STEP).toFixed(1)} from the interrupted meal`);
  }
  if (turnEvent && (Math.hypot(turnEvent.x - turnAt.x, turnEvent.y - turnAt.y) > 1 ||
      turnEvent.kind !== 'shambler')) {
    fail('turn event did not name the shambler at the corpse site');
  }
  const remainRemoved = !st.remains.includes(remain) &&
    !st.remains.some((r) => r.source === 'victim');
  if (!remainRemoved) fail('victim remain was not removed on turning');
  if (!turned) fail('no living actor entered the turn state');
  const turnedKind = turned?.kind ?? null;
  if (turned && (turned.kind !== 'shambler' ||
      Math.hypot(turned.x - turnAt.x, turned.y - turnAt.y) > 1)) {
    fail('turned actor is not the shambler at the corpse site');
  }
  if (!turnDecal) fail('corpse blood pool did not stay after the body got up');

  let riseTicks = 0;
  let riseCaptured = false;
  let rise: Uint8ClampedArray | null = null;
  let leftTurn = false;
  let attacked = false;
  let chased = false;
  let turnedShot: Spot | null = null;
  const chaseX = turned?.x ?? turnAt.x;
  const chaseY = turned?.y ?? turnAt.y;
  const startDist = Math.hypot(chaseX - p.x, chaseY - p.y);
  const attackEvents: SimEvent[] = [];
  if (turned) {
    // Step to mid-rise: the pose is at least 45% upright.
    for (let i = 0; i < 180; i++) {
      const progress = 1 - Math.min(1, Math.max(0, turned.aiT / TURN_RISE));
      if (progress >= 0.45) {
        view.render();
        rise = view.data();
        riseCaptured = true;
        if (shots) view.save(`shots/corpse-${spec.key}-rise.png`);
        break;
      }
      step(st, world, [emptyInput(p.angle)]);
      riseTicks++;
      const evs = drainEvents(st);
      for (const e of evs) if (e.t === 'attack') attackEvents.push(e);
      view.renderer.onEvents(evs, st);
      if (p.hp < 1000) attacked = true;
    }
    // Keep stepping until the turn pose finishes and the actor joins the chase.
    while (turned.ai === ENEMY_AI.turn && riseTicks < 240) {
      step(st, world, [emptyInput(p.angle)]);
      riseTicks++;
      const evs = drainEvents(st);
      for (const e of evs) if (e.t === 'attack') attackEvents.push(e);
      view.renderer.onEvents(evs, st);
      if (p.hp < 1000) attacked = true;
    }
    leftTurn = turned.ai !== ENEMY_AI.turn;
    if (!riseCaptured) fail('mid-rise frame was never reached');
    if (!leftTurn) fail('turned actor never left the rise state');
    if (Math.abs(riseTicks - TURN_RISE / STEP) > 4) {
      fail(`rise pose lasted ${riseTicks} ticks, want about ${TURN_RISE / STEP}`);
    }
    // Frame the turned actor soon after it stands, while a real chase starts.
    let afterLeave = 0;
    let turnedFrame: Uint8ClampedArray | null = null;
    for (let i = 0; i < 420; i++) {
      if (leftTurn && turnedFrame && (chased || attacked) && afterLeave >= 6) break;
      step(st, world, [emptyInput(p.angle)]);
      if (leftTurn) afterLeave++;
      const evs = drainEvents(st);
      for (const e of evs) if (e.t === 'attack') attackEvents.push(e);
      view.renderer.onEvents(evs, st);
      if (p.hp < 1000) attacked = true;
      if (!st.enemies.includes(turned)) {
        fail('turned actor disappeared after its turn state');
        break;
      }
      if (leftTurn) {
        if (Math.hypot(turned.x - chaseX, turned.y - chaseY) > 5) chased = true;
        if (Math.hypot(turned.x - p.x, turned.y - p.y) < startDist - 5) chased = true;
        if (evs.some((e) => e.t === 'attack' && Math.hypot(e.x - turned.x, e.y - turned.y) < 60)) {
          attacked = true;
        }
      }
      if (leftTurn && !turnedFrame && (afterLeave >= 10 || attacked)) {
        turnedShot = { x: turned.x, y: turned.y };
        view.render();
        turnedFrame = view.data();
        if (shots) view.save(`shots/corpse-${spec.key}-turned.png`);
      }
    }
    if (!turnedFrame) {
      turnedShot = { x: turned.x, y: turned.y };
      view.render();
      turnedFrame = view.data();
      if (shots) view.save(`shots/corpse-${spec.key}-turned.png`);
    }
    if (!chased && !attacked) fail('turned actor did not close on or attack the witness');
    if (turned.aware <= 0) fail('turned actor stayed blind after rising');
    if (!st.enemies.includes(turned)) fail('turned actor was not in the horde');
    const keptProps = beforeProps.every((q) => st.aftermath.includes(q)) &&
      st.aftermath.length === beforeProps.length;
    const keptClothing = beforeClothes.length > 0 && beforeClothes.every((q) =>
      st.aftermath.includes(q) &&
      garmentInRoom(pick.room, q.x, q.y, q.angle ?? 0) &&
      pick.surfaces.some((f) => garmentInFrame(f, q.x, q.y, q.angle ?? 0)));
    const floorBefore = beforeProps.filter((q) => q.kind !== 'clothing');
    const floorStillClear = floorBefore.every((q) =>
      inRoomAt(pick.room, q.x, q.y, 0.5) && !blocked(world, q.x, q.y, 5));
    if (!keptProps) fail('corpse dressing did not survive the turn');
    if (!keptClothing) fail('garment dropped on furniture did not survive the turn');
    if (!floorStillClear) fail('floor dressing moved into furniture after the turn');
    if (st.decals.length < beforeDecals) fail('blood decals were removed by the turn');
    const riseBox = view.screen(turnAt.x, turnAt.y);
    const half = Math.ceil(48 * cam.zoom);
    const riseDiff = rise ? boxDiff(down, rise, view.canvas.width, view.canvas.height,
      riseBox.x, riseBox.y, half) : 0;
    const turnedDiff = turnedFrame ? boxDiff(rise ?? down, turnedFrame,
      view.canvas.width, view.canvas.height, riseBox.x, riseBox.y, half) : 0;
    const downDiff = turnedFrame ? boxDiff(down, turnedFrame,
      view.canvas.width, view.canvas.height, riseBox.x, riseBox.y, half) : 0;
    const actorScreen = view.screen(turnedShot?.x ?? turned.x, turnedShot?.y ?? turned.y);
    const greenPixels = turnedFrame ? countBox(turnedFrame,
      view.canvas.width, view.canvas.height,
      actorScreen.x - 28, actorScreen.y - 28, actorScreen.x + 28, actorScreen.y + 28, greenBody) : 0;
    if (riseDiff < 1500) fail(`mid-rise pose is not visibly different: ${riseDiff}`);
    if (turnedDiff < 1500) fail(`turned pose is not visibly different: ${turnedDiff}`);
    if (downDiff < 1200) fail(`risen actor is not visibly different from the corpse: ${downDiff}`);
    if (greenPixels < 600) fail(`turned actor is not visible in the still: ${greenPixels}`);
    return {
      ok: failures.length === 0,
      earlyTurn,
      ticksToTurn,
      turnEvent: !!turnEvent,
      remainRemoved,
      turnedKind,
      riseTicks,
      riseCaptured,
      leftTurn,
      chased,
      attacked,
      partialFeed,
      fedTicks,
      fedClothing,
      keptClothing: keptClothing ? beforeClothes.length : 0,
      keptDressing: keptProps && keptClothing && floorStillClear,
      bloodPoolKept: turnDecal,
      riseDiff,
      turnedDiff,
      downDiff,
      greenPixels,
      note: failures.join('; ')
    };
  }
  return {
    ok: false, earlyTurn, ticksToTurn, turnEvent: !!turnEvent, remainRemoved, turnedKind,
    riseTicks, riseCaptured, leftTurn, chased, attacked,
    partialFeed, fedTicks, fedClothing,
    keptClothing: 0, keptDressing: false,
    bloodPoolKept: turnDecal, riseDiff: 0, turnedDiff: 0, downDiff: 0, greenPixels: 0,
    note: failures.join('; ')
  };
}

function emptyDress(note: string): DressResult {
  return {
    ok: false, clothing: 0, clothingOnFurniture: 0, clothingFullyOnFurniture: false,
    garmentsInRoom: false, dressedSurfaces: 0, floorProps: 0, floorClear: 0,
    propsInside: false, initialFloorClear: false, initialProps: [],
    initialPlacements: [], garmentPlacements: [], floorPlacements: [],
    kinds: [], trail: 0, dragDecals: 0, feedDone: false, feedTicks: 0,
    clothingPixels: [], debrisPixels: {}, downBlood: 0, dressBlood: 0, note
  };
}

function emptyTurn(note: string): TurnResult {
  return {
    ok: false, earlyTurn: false, ticksToTurn: -1, turnEvent: false, remainRemoved: false,
    turnedKind: null, riseTicks: -1, riseCaptured: false, leftTurn: false, chased: false,
    attacked: false, partialFeed: false, fedTicks: 0, fedClothing: 0, keptClothing: 0,
    keptDressing: false, bloodPoolKept: false, riseDiff: 0, turnedDiff: 0,
    downDiff: 0, greenPixels: 0, note
  };
}

function runCase(spec: CaseSpec, shots: boolean): CaseResult {
  const world = getWorld(SEED);
  const pick = pickRoom(world, spec);
  if (!pick) {
    const note = `no reachable furnished ${spec.use} ${spec.styles.join('|')} room with a clear floor lane`;
    return {
      ok: false, key: spec.key, use: spec.use, style: spec.styles.join('|'),
      rotated: false, angleDeg: 0, id: '',
      seed: SEED, room: 'none', furniture: 0, kinds: [], surfaces: 0, zoom: 0,
      dress: emptyDress(note), turn: emptyTurn(note), note
    };
  }
  const cam = cameraFor(pick);
  const dress = dressScenario(spec, pick, cam, shots);
  const turn = turnScenario(spec, pick, cam, shots);
  const ok = dress.ok && turn.ok;
  return {
    ok,
    key: spec.key,
    use: spec.use,
    style: pick.room.style,
    rotated: isRotated(pick.room),
    angleDeg: Math.round(((pick.room.angle ?? 0) * 180 / Math.PI) * 10) / 10,
    id: `${Math.round(pick.building.x)},${Math.round(pick.building.y)}:${Math.round(pick.room.x)},${Math.round(pick.room.y)}`,
    seed: SEED,
    room: `${pick.room.style} ${Math.round(localSize(pick.room).w)}x${Math.round(localSize(pick.room).h)}`,
    furniture: pick.pieces.length,
    kinds: pick.kinds,
    surfaces: pick.surfaces.length,
    zoom: Math.round(cam.zoom * 100) / 100,
    dress,
    turn,
    note: [dress.ok ? '' : `dressing: ${dress.note}`, turn.ok ? '' : `turning: ${turn.note}`]
      .filter(Boolean).join(' | ')
  };
}

/** Reject a partial run: all five furnished interiors must be covered. */
function coverageFailures(cases: CaseResult[]): string[] {
  const failures: string[] = [];
  const byKey = Object.fromEntries(cases.map((c) => [c.key, c])) as Partial<Record<CaseKey, CaseResult>>;
  const seen = new Set<string>();
  for (const spec of CASES) {
    const c = byKey[spec.key];
    if (!c) { failures.push(`missing required ${spec.key} corpse interior`); continue; }
    if (c.use !== spec.use) failures.push(`${spec.key} used ${c.use || 'none'}, want ${spec.use}`);
    if (!spec.styles.includes(c.style)) {
      failures.push(`${spec.key} room style ${c.style || 'none'}, want ${spec.styles.join('|')}`);
    }
    if (spec.rotated && !c.rotated) {
      failures.push(`${spec.key} room is not rotated`);
    }
    if (c.furniture < spec.minFurniture) {
      failures.push(`${spec.key} room has ${c.furniture} furniture, want ${spec.minFurniture}`);
    }
    if (c.surfaces < spec.minSurfaces) {
      failures.push(`${spec.key} room has ${c.surfaces} clothing surfaces, want ${spec.minSurfaces}`);
    }
    for (const kind of spec.requiredKinds) {
      if (!c.kinds.includes(kind)) failures.push(`${spec.key} room is missing ${kind} furniture`);
    }
    if (c.id && c.id !== spec.expectId) {
      failures.push(`${spec.key} picked room ${c.id}, want pinned ${spec.expectId}`);
    }
    if (c.id) {
      if (seen.has(c.id)) failures.push(`${spec.key} reused the ${c.id} corpse room`);
      seen.add(c.id);
    }
  }
  return failures;
}

/* Two deliberate stress probes on the rotated room: a blocked floor spot must
   resolve to open floor, and a death knocked out through a doorway must still
   leave its dressing and turn record in the room where the victim stood. */
function crampedRoomChecks(world: World, spec: CaseSpec): CrampedCheck {
  const pick = pickRoom(world, spec);
  if (!pick) {
    return {
      ok: false, doorway: false, floorFallback: false, doorSpotsTried: 0, floorSamples: 0,
      notes: 'no rotated room picked'
    };
  }
  const notes: string[] = [];
  let floorFallback = true;
  for (const q of pick.pieces) {
    const spot = clearFloorSpot(world, pick.room, q.x + q.w / 2, q.y + q.h / 2, 12, 8);
    if (!spot.clear || !inRoomAt(pick.room, spot.x, spot.y, 0.5) ||
        blocked(world, spot.x, spot.y, 8)) {
      floorFallback = false;
      notes.push(`clearFloorSpot returned a solid or outside point for ${q.kind}`);
    }
  }
  const room = pick.room;
  const size = localSize(room);
  const { c, s } = trigOf(room);
  const cx = room.x + room.w / 2;
  const cy = room.y + room.h / 2;
  let doorway = false;
  let tried = 0;
  for (const d of world.doors ?? []) {
    const dx = d.x + d.w / 2 - cx;
    const dy = d.y + d.h / 2 - cy;
    const lx = dx * c + dy * s;
    const ly = -dx * s + dy * c;
    if (Math.abs(lx) > size.w / 2 + 20 || Math.abs(ly) > size.h / 2 + 20) continue;
    const edges = [size.w / 2 - lx, lx + size.w / 2, size.h / 2 - ly, ly + size.h / 2];
    const nearest = edges.indexOf(Math.min(...edges));
    if (Math.min(...edges) > 24) continue;
    // Wall centreline sits just outside the room's inner frame. Pick the
    // inward normal of that wall, then place the victim from the room edge.
    const ux = nearest === 1 ? 1 : nearest === 0 ? -1 : 0;
    const uy = nearest === 3 ? 1 : nearest === 2 ? -1 : 0;
    const ix = ux * c - uy * s;
    const iy = ux * s + uy * c;
    const along = nearest === 0 || nearest === 1
      ? Math.max(-size.h / 2 + 20, Math.min(size.h / 2 - 20, ly))
      : Math.max(-size.w / 2 + 20, Math.min(size.w / 2 - 20, lx));
    for (const inset of [2, 4, 6]) {
      tried++;
      const { st } = setupState(SEED);
      const p0 = st.players[0];
      p0.invuln = 0;
      const localX = nearest === 0 ? size.w / 2 - inset
        : nearest === 1 ? -size.w / 2 + inset : along;
      const localY = nearest === 2 ? size.h / 2 - inset
        : nearest === 3 ? -size.h / 2 + inset : along;
      const vx = cx + localX * c - localY * s;
      const vy = cy + localX * s + localY * c;
      if (roomKey(world, vx, vy) !== pickKey(room) || blocked(world, vx, vy, PLAYER_R)) continue;
      const victim = {
        ...p0, slot: 1, x: vx, y: vy, angle: 0, hp: 600, maxHp: 600, invuln: 0, alive: true
      };
      st.players.push(victim);
      // With a partner standing it is a fall, and the fallen stay in the room,
      // where they can be reached.
      const fall = { ...victim };
      const { st: held } = setupState(SEED);
      held.players.push(fall);
      damagePlayer(held, fall, 9999, vx + ix * 14, vy + iy * 14, 'shambler');
      if (!isDown(fall) || roomKey(world, fall.x, fall.y) !== pickKey(room)) continue;
      // The last one standing: the 7 px knockback pushes the body outward, and
      // its dressing still belongs to the room.
      p0.alive = false;
      damagePlayer(st, victim, 9999, vx + ix * 14, vy + iy * 14, 'shambler');
      const remain = st.remains.find((r) => r.source === 'victim');
      const knockedOut = roomKey(world, victim.x, victim.y) !== pickKey(room);
      const propsOk = st.aftermath.length >= 5 && st.aftermath.every((q) =>
        inRoomAt(room, q.x, q.y, 0.5) && !blocked(world, q.x, q.y, 5));
      if (remain && knockedOut && propsOk &&
          roomKey(world, remain.x, remain.y) === pickKey(room)) {
        doorway = true;
        break;
      }
    }
    if (doorway) break;
  }
  if (!doorway) notes.push(`doorway knockback kept no room-bound dressing (${tried} door spots tried)`);
  return {
    ok: floorFallback && doorway,
    doorway,
    floorFallback,
    doorSpotsTried: tried,
    floorSamples: pick.pieces.length,
    notes: notes.join('; ')
  };
}

/* Paint the real dropped-cloth art alone on a transparent canvas and measure
   its painted extents against the shared sim footprint. If the art grows past
   GARMENT_HALF_W/H this fails before the gate can call a garment 'inside'. */
function garmentArtFootprintCheck(): ArtCheck {
  const size = 96;
  const scale = 4;
  const center = size / 2;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  let maxX = 0;
  let maxY = 0;
  let samples = 0;
  for (const seed of [0.11, 0.27, 0.42, 0.63, 0.88, 0.97]) {
    for (const angle of [0, 0.35, -0.8, Math.PI / 2]) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, size, size);
      ctx.setTransform(scale, 0, 0, scale, center, center);
      drawJunk(ctx, { x: 0, y: 0, kind: 'clothing', seed, angle });
      const data = ctx.getImageData(0, 0, size, size).data;
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (data[(y * size + x) * 4 + 3] <= 12) continue;
          const wx = (x + 0.5 - center) / scale;
          const wy = (y + 0.5 - center) / scale;
          const lx = wx * ca + wy * sa;
          const ly = -wx * sa + wy * ca;
          if (Math.abs(lx) > maxX) maxX = Math.abs(lx);
          if (Math.abs(ly) > maxY) maxY = Math.abs(ly);
        }
      }
      samples++;
    }
  }
  const ok = maxX <= GARMENT_HALF_W + 0.02 && maxY <= GARMENT_HALF_H + 0.02;
  return {
    ok,
    samples,
    maxX: Math.round(maxX * 100) / 100,
    maxY: Math.round(maxY * 100) / 100,
    halfW: GARMENT_HALF_W,
    halfH: GARMENT_HALF_H,
    notes: ok ? '' : `painted cloth ${maxX.toFixed(2)}x${maxY.toFixed(2)} exceeds ${GARMENT_HALF_W}x${GARMENT_HALF_H}`
  };
}

export function corpseCheck(): CorpseReport {
  const cases = CASES.map((spec) => runCase(spec, false));
  const byKey = Object.fromEntries(cases.map((c) => [c.key, c])) as Record<CaseKey, CaseResult>;
  const failures = coverageFailures(cases);
  for (const c of cases) if (!c.ok) failures.push(`${c.key} corpse proof incomplete: ${c.note || 'unknown'}`);
  let cramped: CrampedCheck | undefined;
  const rotatedSpec = CASES.find((c) => c.rotated);
  if (rotatedSpec) {
    cramped = crampedRoomChecks(getWorld(SEED), rotatedSpec);
    if (!cramped.ok) failures.push(`cramped rotated room stress check failed: ${cramped.notes}`);
  }
  const art = garmentArtFootprintCheck();
  if (!art.ok) failures.push(`dropped garment art footprint failed: ${art.notes}`);

  // Negative checks: a partial run, a wrong trade and a reused room must fail.
  if (coverageFailures(cases.filter((c) => c.key === 'diner')).length === 0) {
    failures.push('corpse coverage gate did not reject a diner-only run');
  }
  if (byKey.diner && !coverageFailures(cases.map((c) =>
    c.key === 'diner' ? { ...c, use: 'shop' } : c)).some((f) => f.includes('want diner'))) {
    failures.push('corpse coverage gate did not reject the wrong trade');
  }
  if (byKey.diner && byKey.house && !coverageFailures(cases.map((c) =>
    c.key === 'house' ? { ...c, id: byKey.diner.id } : c)).some((f) => f.includes('reused'))) {
    failures.push('corpse coverage gate did not reject a reused room');
  }
  if (byKey.house && !coverageFailures(cases.map((c) =>
    c.key === 'house' ? { ...c, furniture: 1 } : c)).some((f) => f.includes('furniture'))) {
    failures.push('corpse coverage gate did not reject a bare room');
  }
  if (byKey.rotated && !coverageFailures(cases.map((c) =>
    c.key === 'rotated' ? { ...c, rotated: false } : c)).some((f) => f.includes('not rotated'))) {
    failures.push('corpse coverage gate did not reject an unrotated rotated-room case');
  }
  if (byKey.rotated && !coverageFailures(cases.map((c) =>
    c.key === 'rotated' ? { ...c, id: '0,0:0,0' } : c)).some((f) => f.includes('pinned'))) {
    failures.push('corpse coverage gate did not reject an unpinned rotated room');
  }
  return { ok: failures.length === 0, cases: byKey, cramped, art, failures };
}

/** The evidence run: same real-sim proof plus twenty stills. */
export function corpseShots(): CorpseShotsReport {
  fs.mkdirSync('shots', { recursive: true });
  const cases = CASES.map((spec) => runCase(spec, true));
  const byKey = Object.fromEntries(cases.map((c) => [c.key, c])) as Record<CaseKey, CaseResult>;
  const failures = coverageFailures(cases);
  for (const c of cases) if (!c.ok) failures.push(`${c.key}: ${c.note}`);
  return {
    ok: failures.length === 0,
    cases: byKey,
    stills: cases.reduce((n, c) => n + (c.id ? 4 : 0), 0)
  };
}
