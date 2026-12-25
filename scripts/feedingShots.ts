/* Visual and automatic evidence for an indoor feeding. This runs the real
   simulation, the real renderer and the real audio graph. npm test runs the
   gate timeline: a close feeder start and the real 2.4 s turn. npm run
   feedshots runs an evidence timeline: a farther start and a held turn, so
   the approach pose can be captured before the first bite. Both use the same
   room picker and the same shipped draw code. */

import fs from 'node:fs';
import { DEFAULT_SETTINGS, emptyInput, type Settings } from '../src/core';
import { FEED_CHEW_RATE, PLAYER_R, STEP } from '../src/sim/config';
import { createState, createWalkinState, getWorld, walkinStairSpawns } from '../src/sim/state';
import { walkinSeed } from '../src/sim/walkin';
import { drainEvents, step } from '../src/sim/step';
import { damagePlayer } from '../src/sim/act';
import { bleedOut, isDown } from '../src/sim/revive';
import { spawnEnemy } from '../src/sim/spawn';
import { ENEMY_AI } from '../src/sim/lifecycle';
import { CLOTHING_FURNITURE } from '../src/sim/furniture';
import { blocked, roomAt } from '../src/sim/world';
import { AudioBus, nearGainForEvent, panForEvent } from '../src/audio';
import { Renderer } from '../src/render/renderer';
import { drawFeedMarks } from '../src/render/props';
import type { EnemyKind, Remain, SimEvent, World, WorldRect } from '../src/sim/types';
import { FakeAudioContext } from './audioFake';
import { makeCanvas } from './headless';

const BASE = 727272;
const settings: Settings = { ...DEFAULT_SETTINGS, quality: 'high', sound: false, volume: 0 };
const ZOOM = 2.55;

type CaseKey = 'clinic' | 'house' | 'store' | 'upper';

interface CaseSpec {
  key: CaseKey;
  /** street case seed; walk-in cases resolve their seed from a street house */
  seed?: number;
  /** walk-in upper floor: base street seed and floor; default buildingId is the first house */
  walkin?: { base: number; floor: number; buildingId?: number };
  /** the street building trade; the room must belong to a real one */
  use: string;
  /** room styles in preference order */
  styles: string[];
  /** the enemy that eats in this room; the house case proves a non-humanoid rig */
  feeder: EnemyKind;
  /** evidence stills prefix; unset means the gate-only run writes no stills */
  phase?: string;
  still: string;
  consumed: string;
}

interface FeedReport {
  start: boolean;
  tickEvents: number;
  done: boolean;
  streamed: boolean;
  audioStart: boolean;
  audioLive: boolean;
  audioStop: boolean;
  startPan: number;
  tickPan: number;
  tickGain: number;
  panUpdates: number;
}

interface PixelReport {
  earlyPool: number;
  pool: number;
  debris: Record<string, number>;
  debrisPixels: number;
  marks: number;
  wallPaint: number;
  finalPool: number;
}

interface CaseResult {
  ok: boolean;
  key: CaseKey;
  room?: string;
  use?: string;
  style?: string;
  id?: string;
  reachable?: boolean;
  furniture?: number;
  walkin?: boolean;
  floor?: number;
  stairsDown?: boolean;
  walkinBase?: number;
  walkinBuildingId?: number;
  dragDecals?: number;
  debrisPlacement?: { clothingOnFurniture: boolean; floorDebris: boolean };
  startedAt?: number;
  stillAt?: number;
  endAt?: number;
  eaten?: number;
  trail?: number;
  newDecals?: number;
  newMarks?: number;
  newProps?: string[];
  kinds?: string[];
  feed?: FeedReport;
  pixels?: Partial<PixelReport>;
  frames?: number;
  note?: string;
  debug?: Record<string, unknown>;
}

interface InterruptResult {
  ok: boolean;
  start?: boolean;
  stop?: boolean;
  stayed?: boolean;
  loopStopped?: boolean;
  released?: boolean;
  turnHeld?: boolean;
  turnResumed?: boolean;
  note?: string;
}

interface FeedingReport {
  ok: boolean;
  cases: Record<CaseKey, CaseResult>;
  interrupt: InterruptResult;
  failures: string[];
}

interface FeedingShotsReport {
  ok: boolean;
  cases: Record<CaseKey, CaseResult>;
  frames: number;
}

const CASES: CaseSpec[] = [
  {
    key: 'clinic', seed: BASE, use: 'clinic', styles: ['exam', 'treatment'],
    feeder: 'shambler', phase: 'feeding',
    still: 'shots/feeding-scene.png', consumed: 'shots/feeding-consumed.png'
  },
  {
    key: 'house', seed: 424242, use: 'house', styles: ['bedroom', 'living'],
    feeder: 'dog', phase: 'feeding-dog',
    still: 'shots/feeding-house.png', consumed: 'shots/feeding-dog-consumed.png'
  },
  {
    key: 'store', seed: 424242, use: 'shop', styles: ['shop', 'stock'],
    feeder: 'shambler',
    still: 'shots/feeding-store.png', consumed: 'shots/feeding-store-consumed.png'
  },
  {
    key: 'upper', walkin: { base: 424242, floor: 1 }, use: 'house',
    styles: ['bedroom', 'office'], feeder: 'shambler', phase: 'feeding-upper',
    still: 'shots/feeding-upper.png', consumed: 'shots/feeding-upper-consumed.png'
  }
];

/** The gate must not pass on the clinic alone: the stated minimum is one
    furnished clinic, one house, one shop/stock room and one walk-in upper-floor
    house room. The expected trade, room styles, floor and furniture minimum
    belong to the required case, not to the harness fixture that happened to
    pick the room. */
const MIN_FURNITURE = 3;
const REQUIRED: Record<CaseKey, {
  use: string; styles: string[]; minFurniture: number;
  walkin?: boolean; floor?: number; stairsDown?: boolean;
}> = {
  clinic: { use: 'clinic', styles: ['exam', 'treatment'], minFurniture: MIN_FURNITURE },
  house: { use: 'house', styles: ['bedroom', 'living'], minFurniture: MIN_FURNITURE },
  store: { use: 'shop', styles: ['stock', 'shop'], minFurniture: MIN_FURNITURE },
  upper: {
    use: 'house', styles: ['bedroom', 'office'], minFurniture: MIN_FURNITURE,
    walkin: true, floor: 1, stairsDown: true
  }
};

interface Spot { x: number; y: number }

interface RoomPick {
  room: { x: number; y: number; w: number; h: number; style: string };
  building: WorldRect;
  victim: Spot;
  feeder: Spot;
  drag: Spot;
}

function roomNumber(room: { x: number; y: number } | null): number {
  return room ? room.x * 10000 + room.y : -1;
}

/** Furniture the victim, feeder and drag must stay off: a body on a table
    hides the floor smear and the pool under the tabletop. */
function onFurniture(world: World, x: number, y: number, pad: number): boolean {
  return world.rects.some((q) =>
    CLOTHING_FURNITURE.has(q.kind) &&
    x > q.x - pad && x < q.x + q.w + pad &&
    y > q.y - pad && y < q.y + q.h + pad
  );
}

function clearFurnitureLine(world: World, a: Spot, b: Spot): boolean {
  const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 6));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (onFurniture(world, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 4)) return false;
  }
  return true;
}

/** A furnished street room with a clear body spot, a feeder spot inside the
    feed radius, and open floor in the drag direction. */
function clearLine(world: World, a: Spot, b: Spot): boolean {
  const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 6));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (blocked(world, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 4)) return false;
  }
  return true;
}

function pickRoom(world: World, spec: CaseSpec): RoomPick | null {
  let best: RoomPick | null = null;
  let bestScore = -1;
  for (const b of world.rects) {
    if (!b.interior || !b.rooms) continue;
    if (spec.use && b.use !== spec.use) continue;
    for (const room of b.rooms) {
      if (room.w < 120 || room.h < 100) continue;
      if (!spec.styles.includes(room.style)) continue;
      // The pool box is clipped at the map edge; keep the house meal inland.
      if (spec.key === 'house' && (room.x < 480 || room.y < 480 ||
        room.x + room.w > world.w - 480 || room.y + room.h > world.h - 480)) continue;
      let found: RoomPick | null = null;
      let score = 0;
      for (let gy = room.y + 30; gy <= room.y + room.h - 30; gy += 18) {
        for (let gx = room.x + 30; gx <= room.x + room.w - 30; gx += 18) {
          if (blocked(world, gx, gy, PLAYER_R + 2)) continue;
          if (onFurniture(world, gx, gy, 6)) continue;
          const here = roomAt(world, gx, gy);
          if (!here || roomNumber(here) !== roomNumber(room)) continue;
          // the feeder starts behind the body, so following the eastward drag
          // keeps it in the clear lane the picker just proved
          const feeder = { x: gx - 19, y: gy + 2 };
          const drag = { x: gx + 42, y: gy };
          const follow = { x: feeder.x + 38, y: feeder.y };
          if (blocked(world, feeder.x, feeder.y, 10)) continue;
          if (blocked(world, drag.x, drag.y, 8)) continue;
          if (blocked(world, follow.x, follow.y, 10)) continue;
          if (onFurniture(world, feeder.x, feeder.y, 4)) continue;
          if (onFurniture(world, drag.x, drag.y, 4)) continue;
          if (onFurniture(world, follow.x, follow.y, 4)) continue;
          if (!clearLine(world, { x: gx, y: gy }, feeder)) continue;
          if (!clearLine(world, { x: gx, y: gy }, drag)) continue;
          if (!clearLine(world, feeder, follow)) continue;
          if (!clearFurnitureLine(world, { x: gx, y: gy }, drag)) continue;
          if (!clearFurnitureLine(world, feeder, follow)) continue;
          const dragHere = roomAt(world, drag.x, drag.y);
          if (!dragHere || roomNumber(dragHere) !== roomNumber(room)) continue;
          // open floor around all three points scores higher
          let s = 0;
          for (let oy = -20; oy <= 20; oy += 10) {
            for (let ox = -20; ox <= 20; ox += 10) {
              if (!blocked(world, gx + ox, gy + oy, 10)) s++;
            }
          }
          // The scene proves wall spatter and dropped clothes: a body within
          // reach of a wall and of a bed or counter shows both in frame. The
          // marks land on the nearest solid edge within 78px of the body.
          // a south wall's top face is drawn over the floor in front of it,
          // so spatter there is hidden; the other three walls show it
          const edge = Math.min(gx - room.x, room.x + room.w - gx, gy - room.y);
          const south = room.y + room.h - gy;
          if (edge < 70 && south > 90) s += 8;
          const top = world.rects.some((q) => CLOTHING_FURNITURE.has(q.kind) && !q.pass &&
            Math.hypot(q.x + q.w / 2 - gx, q.y + q.h / 2 - gy) < 95);
          if (top) s += 8;
          if (s >= score) {
            score = s;
            found = { room, building: b, victim: { x: gx, y: gy }, feeder, drag };
          }
        }
      }
      if (found) {
        const furniture = world.rects.filter((q) =>
          q.x + q.w > room.x && q.x < room.x + room.w &&
          q.y + q.h > room.y && q.y < room.y + room.h &&
          CLOTHING_FURNITURE.has(q.kind)
        ).length;
        score += Math.min(12, furniture * 3);
        // Prefer the most floor area: a larger real room gives the meal room
        // to spread and is stronger evidence than a cramped corner bedroom.
        score += Math.min(80, (room.w * room.h) / 1000);
        // the first style is the trade's signature room: bedroom, shop, exam
        score += spec.styles.indexOf(room.style) === 0 ? 30 : 0;
        // Keep the meal away from the map edge: the pool box is clipped by the
        // camera there, so a real meal can look like a shrinking pool.
        if (spec.key !== 'upper' && (room.x < 480 || room.y < 480 ||
          room.x + room.w > world.w - 480 || room.y + room.h > world.h - 480)) score -= 60;
      }
      if (found && score > bestScore) {
        best = found;
        bestScore = score;
      }
    }
  }
  return best;
}

function pathReaches(world: World, pick: RoomPick, start: Spot): boolean {
  const goal = pick.victim;
  const goalRoom = roomNumber(pick.room);
  const pad = 60;
  const minX = Math.min(start.x, goal.x, pick.building.x) - pad;
  const maxX = Math.max(start.x, goal.x, pick.building.x + pick.building.w) + pad;
  const minY = Math.min(start.y, goal.y, pick.building.y) - pad;
  const maxY = Math.max(start.y, goal.y, pick.building.y + pick.building.h) + pad;
  const step = 14;
  if (blocked(world, start.x, start.y, PLAYER_R)) return false;
  const seen = new Set<string>([`${start.x},${start.y}`]);
  const queue: Spot[] = [start];
  while (queue.length > 0) {
    const q = queue.shift()!;
    if (Math.hypot(q.x - goal.x, q.y - goal.y) <= step * 1.6) {
      const here = roomAt(world, q.x, q.y);
      if (here && roomNumber(here) === goalRoom) return true;
    }
    for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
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

/** A real path from the street, through the building's front door, to the
    body spot. The room picker proves only the local floor is clear; this
    proves a player can walk there, so a sealed display room cannot pass. */
function reachableFromFrontDoor(world: World, pick: RoomPick): boolean {
  const door = pick.building.door;
  if (!door) return false;
  const cx = door.x + door.w / 2;
  const cy = door.y + door.h / 2;
  const away = (d: number): Spot => door.side === 0 ? { x: cx, y: door.y - d }
    : door.side === 1 ? { x: door.x + door.w + d, y: cy }
    : door.side === 2 ? { x: cx, y: door.y + door.h + d }
    : { x: door.x - d, y: cy };
  const b = pick.building;
  let start: Spot | null = null;
  for (const d of [34, 48, 62, 76]) {
    const s = away(d);
    if (s.x > b.x && s.x < b.x + b.w && s.y > b.y && s.y < b.y + b.h) continue;
    if (blocked(world, s.x, s.y, PLAYER_R)) continue;
    start = s;
    break;
  }
  if (!start) return false;
  return pathReaches(world, pick, start);
}

/** A real path from the stair landing arrival point to the body spot. An
    upper floor has no street door: the stairs are its way in. */
function reachableFromStair(world: World, pick: RoomPick): boolean {
  const stair = world.walkin?.stair;
  if (!stair) return false;
  const start = walkinStairSpawns(stair, 1)[0];
  if (!start) return false;
  return pathReaches(world, pick, start);
}

function farSpot(
  world: World, room: { x: number; y: number; w: number; h: number },
  victim: Spot, inside?: WorldRect
): Spot | null {
  const cx = room.x + room.w / 2;
  const cy = room.y + room.h / 2;
  // Prefer the survivor to the west: the feeder then drags the meal east,
  // along the open lane the room picker already proved clear.
  for (const leftOnly of [true, false]) {
    for (let r = 470; r <= 900; r += 30) {
      for (let i = 0; i < 32; i++) {
        const a = leftOnly
          ? Math.PI + (i / 31 - 0.5) * 1.65
          : (i / 32) * Math.PI * 2;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (x < 30 || y < 30 || x > world.w - 30 || y > world.h - 30) continue;
        if (inside && (x < inside.x + 16 || x > inside.x + inside.w - 16 ||
          y < inside.y + 16 || y > inside.y + inside.h - 16)) continue;
        if (blocked(world, x, y, PLAYER_R + 2)) continue;
        if (Math.hypot(x - victim.x, y - victim.y) < 470) continue;
        return { x, y };
      }
    }
  }
  return null;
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

function feedingCase(spec: CaseSpec, shots: boolean): CaseResult {
  let world: World;
  let st: ReturnType<typeof createState>;
  let stairsDown = false;
  let walkinBase = 0;
  let walkinBuildingId = -1;
  if (spec.walkin) {
    // The street world owns the real house whose upper floor this is. Every
    // street home is single-storey, so the first interior house supplies the
    // source footprint; getWorld() runs the real walk-in generator and
    // createWalkinState() uses the same stair-landing arrival as gameplay.
    const street = getWorld(spec.walkin.base);
    const interiors = street.rects.filter((q) => q.interior);
    const buildingId = spec.walkin.buildingId ??
      interiors.findIndex((q) => q.use === 'house');
    const source = buildingId >= 0 ? interiors[buildingId] : undefined;
    if (!source || source.use !== 'house') {
      return {
        ok: false, key: spec.key,
        note: 'no street house for the walk-in upper floor', pixels: {}
      };
    }
    const seed = walkinSeed(spec.walkin.base, buildingId, spec.walkin.floor);
    world = getWorld(seed);
    const info = world.walkin;
    const down = (world.triggers ?? []).find((t) =>
      t.kind === 'building-down' && t.buildingId === buildingId);
    stairsDown = !!down && !!info &&
      down.x < info.stair.x + info.stair.w && down.x + down.w > info.stair.x &&
      down.y < info.stair.y + info.stair.h && down.y + down.h > info.stair.y;
    const provenance = world.style === 'walkin' && !!info &&
      info.base === spec.walkin.base && info.buildingId === buildingId &&
      info.floor === spec.walkin.floor && info.type === 'house' && info.floors === 2 &&
      source.walkinId === buildingId && stairsDown;
    if (!provenance || !info) {
      return {
        ok: false, key: spec.key,
        note: 'walk-in house upper floor failed source, floor or stair provenance',
        pixels: {}
      };
    }
    walkinBase = info.base;
    walkinBuildingId = buildingId;
    st = createWalkinState(seed, [], walkinStairSpawns(info.stair, 1));
  } else {
    if (spec.seed === undefined) {
      return { ok: false, key: spec.key, note: 'street case has no seed', pixels: {} };
    }
    world = getWorld(spec.seed);
    st = createState(spec.seed, 1);
  }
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
  const pick = pickRoom(world, spec);
  if (!pick) return { ok: false, key: spec.key, note: `no ${spec.key} room with a clear feeding floor`, pixels: {} };
  const reachable = spec.walkin
    ? reachableFromStair(world, pick)
    : reachableFromFrontDoor(world, pick);
  const room = pick.room;
  const away = farSpot(world, room, pick.victim, spec.walkin ? pick.building : undefined);
  if (!away) return { ok: false, key: spec.key, note: 'no clear survivor spot beyond feeding range', pixels: {} };

  // A co-op partner is the victim. The local survivor opens the room first,
  // then leaves; the room stays seen, so the camera can watch it from afar.
  const victim = {
    ...p, slot: 1, x: pick.victim.x, y: pick.victim.y,
    angle: 0, hp: 600, maxHp: 600, invuln: 0, alive: true
  };
  st.players.push(victim);
  p.x = pick.victim.x - 30;
  p.y = pick.victim.y + 10;

  const canvas = makeCanvas(960, 600);
  const r = new Renderer(canvas as unknown as HTMLCanvasElement);
  r.resize();
  r.cameraFor = () => {};
  const setCamera = (): void => {
    // lift the action above the HUD bar, and leave room for the drag
    r.camX = pick.victim.x + 8;
    r.camY = pick.victim.y + 14;
    // the shop floor is much wider than the house rooms; move in so the
    // pool, drag and debris fill the same share of the frame
    r.zoom = spec.key === 'store' ? 2.9 : ZOOM;
  };
  setCamera();
  // Street buildings now stay shut to anyone outside them; the proof looks
  // through a witness standing where the survivor first opened the room.
  const witness = { ...p, x: p.x, y: p.y, alive: true };
  const render = (): void => {
    setCamera();
    r.render(st, world, p, settings, STEP, STEP, [witness]);
  };
  render(); // opens the room cover while a survivor is inside

  // The survivor is outside feeding range; only the victim remains inside.
  p.x = away.x;
  p.y = away.y;
  p.angle = 0;
  p.hp = 1000;
  const roomBefore = roomAt(world, pick.victim.x, pick.victim.y);
  // Every victim prop must be new: old room gore must not satisfy the gate.
  const beforeProps = new Set(st.aftermath);
  damagePlayer(st, victim, 9999, pick.victim.x - 10, pick.victim.y, 'shambler');
  if (isDown(victim)) bleedOut(st, victim);
  if (victim.alive) return { ok: false, key: spec.key, note: 'victim survived the kill', pixels: {} };
  const remain = st.remains.find((q) => q.source === 'victim');
  if (!remain) return { ok: false, key: spec.key, note: 'no victim remain', pixels: {} };
  // The evidence run holds the turn timer so the body cannot rise before the
  // feeder arrives, and starts the feeder farther out so the approach can be
  // captured. The gate run keeps the real 2.4 s turn, which the lifecycle
  // suite also audits.
  if (shots) remain.turnT = 1e9;
  const beforeD = st.decals.length;
  const beforeM = st.feedMarks?.length ?? 0;
  const roomAfter = roomAt(world, remain.x, remain.y);
  if (!roomBefore || !roomAfter || roomNumber(roomBefore) !== roomNumber(roomAfter)) {
    return { ok: false, key: spec.key, note: 'victim was not left inside the chosen room', pixels: {} };
  }

  // The evidence run starts the feeder out in the room, on a clear lane, so
  // the approach pose can be captured before the first bite. The gate run
  // keeps the original close start, so its timeline is unchanged.
  let feederStart = pick.feeder;
  if (shots) {
    const dirs = [Math.PI, Math.PI / 2, -Math.PI / 2, 0];
    outer:
    for (const a of dirs) {
      for (let d = 105; d >= 70; d -= 5) {
        const sx = pick.victim.x + Math.cos(a) * d;
        const sy = pick.victim.y + Math.sin(a) * d;
        if (blocked(world, sx, sy, 14)) continue;
        if (onFurniture(world, sx, sy, 8)) continue;
        const here = roomAt(world, sx, sy);
        if (!here || roomNumber(here) !== roomNumber(room)) continue;
        if (!clearLine(world, pick.victim, { x: sx, y: sy })) continue;
        if (!clearFurnitureLine(world, pick.victim, { x: sx, y: sy })) continue;
        feederStart = { x: sx, y: sy };
        break outer;
      }
    }
  }
  const feeder = spawnEnemy(st, spec.feeder, feederStart.x, feederStart.y);
  feeder.ai = ENEMY_AI.wander;
  feeder.aware = 0;
  feeder.abilityCd = 0;
  feeder.atkCd = 0;
  // A single worker closes on the body; no director spawn can join the meal.
  st.enemies.length = 0;
  st.enemies.push(feeder);
  const win = globalThis.window as unknown as { AudioContext?: unknown };
  win.AudioContext = FakeAudioContext;
  const audio: AudioBus = new AudioBus();
  audio.unlock();
  let loopStarted = false;
  let loopStopped = false;
  let loopRunningAtMeal = false;
  let startPan = 0;
  let tickPan = 0;
  let tickGain = 0;
  let panUpdates = 0;
  const feedEvents: SimEvent[] = [];
  const collect = (events: SimEvent[]): void => {
    for (const e of events) {
      if (e.t !== 'feed') continue;
      feedEvents.push(e);
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      const pan = panForEvent(dx);
      // the shipped event path owns this falloff
      const gain = nearGainForEvent(dx, dy);
      audio.playEvent(e, pan, gain);
      if (e.stage === 'start') {
        loopStarted = audio.feedLooping;
        startPan = audio.feedMix.pan;
      }
      if (e.stage === 'tick' && audio.feedLooping) {
        loopRunningAtMeal = true;
        tickPan = audio.feedMix.pan;
        tickGain = audio.feedMix.gain;
        if (Math.abs(tickPan - startPan) > 0.004) panUpdates++;
      }
      if (e.stage === 'done' || e.stage === 'stop') loopStopped = !audio.feedLooping;
    }
    r.onEvents(events, st);
  };
  let startedAt = -1;
  let partial: { pool: number; debris: Record<string, number>; marks: number } | null = null;
  let earlyPool = -1;
  let earlyMeasured = false;
  let stillAt = -1;
  let wallPaint = 0;
  let gifFrames = 0;
  let phaseApproach = false;
  let phaseChew = false;
  const savePng = (path: string): void => {
    fs.writeFileSync(path,
      (canvas as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));
  };
  const phaseShot = (phase: string): void => {
    render();
    savePng(`shots/${spec.phase}-${phase}.png`);
  };
  const dir = `.tmp/feeding-frames/${spec.key}`;
  if (shots) {
    // a shorter rerun must not inherit frames from the previous run
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  const imageData = (): Uint8ClampedArray => r.ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const screen = (x: number, y: number): { x: number; y: number } => ({
    x: r.vw / 2 + (x - r.camX) * r.zoom,
    y: r.vh / 2 + (y - r.camY) * r.zoom
  });
  // Dark arterial red only. Brown desks and tan floors fail the green test.
  const blood = (rr: number, gg: number, bb: number): boolean =>
    rr > 40 && rr < 225 && gg < rr * 0.6 && bb < rr * 0.55;
  const debrisPred: Record<string, (rr: number, gg: number, bb: number) => boolean> = {
    clothing: (rr, gg, bb) => bb > 45 && bb > rr + 6 && bb > gg + 2,
    bag: (rr, gg, bb) => rr > 70 && rr < 175 && gg > 45 && gg < 135 && bb < 110 && rr > gg + 10,
    bone: (rr, gg, bb) => rr > 140 && gg > 130 && bb > 105 && bb < 230,
    shoe: (rr, gg, bb) => rr < 85 && gg < 88 && bb < 96
  };
  const poolC = screen(pick.victim.x + 28, pick.victim.y + 6);
  /* The pool and the wall blood are paint on the floor and walls. Measure
     them on a frame with the bodies, the feeder and the dropped belongings
     lifted out, so a bone landing on the pool or the feeder leaning over it
     cannot read as the pool shrinking. The debris counts below still come
     from the full frame. */
  const floorData = (): Uint8ClampedArray => {
    const keep = { enemies: st.enemies, remains: st.remains, aftermath: st.aftermath };
    st.enemies = [];
    st.remains = [];
    st.aftermath = [];
    render();
    const data = imageData();
    st.enemies = keep.enemies;
    st.remains = keep.remains;
    st.aftermath = keep.aftermath;
    render();
    return data;
  };
  // the box covers the same floor at any zoom: the store's closer camera
  // used to fill its box with the first bites and hide the spread
  const boxK = r.zoom / ZOOM;
  const poolBox = (data = floorData()): number => countBox(
    data, canvas.width, canvas.height,
    poolC.x - 110 * boxK, poolC.y - 90 * boxK, poolC.x + 110 * boxK, poolC.y + 90 * boxK, blood
  );

  for (let i = 0; i < 900 && stillAt < 0; i++) {
    step(st, world, [emptyInput(p.angle)]);
    collect(drainEvents(st));
    const eaten = remain.eaten ?? 0;
    if (shots && spec.phase && startedAt < 0 && !phaseApproach) {
      const d = Math.hypot(feeder.x - remain.x, feeder.y - remain.y);
      if (d <= 66 && d > 34) {
        phaseShot('approach');
        phaseApproach = true;
      }
    }
    if (remain.feeder !== undefined && startedAt < 0) {
      startedAt = i;
      render();
      if (shots && spec.phase) phaseShot('start');
    }
    // Measure once at a fixed early point. A skipped window must not leave
    // earlyPool at zero and let the growth check pass from nothing.
    if (startedAt >= 0 && !earlyMeasured && eaten >= 0.08) {
      render();
      earlyPool = poolBox();
      earlyMeasured = true;
    }
    // Hold the still at an open-jaw moment so entry and chew cannot look alike
    // by accident of the animation clock.
    if (shots && spec.phase && !phaseChew && startedAt >= 0 && eaten >= 0.3 &&
        Math.sin(feeder.bob * FEED_CHEW_RATE) > 0.7) {
      phaseShot('chew');
      phaseChew = true;
    }
    if (shots && startedAt >= 0 && i > startedAt && (i - startedAt) % 24 === 0 && gifFrames < 18) {
      render();
      const name = `${dir}/${String(gifFrames).padStart(2, '0')}.png`;
      savePng(name);
      gifFrames++;
    }
    if (startedAt >= 0 && eaten >= 0.62) {
      render();
      const data = imageData();
      const debris: Record<string, number> = {};
      for (const kind of ['clothing', 'bag', 'bone', 'shoe'] as const) {
        const props = st.aftermath.filter((prop) => !beforeProps.has(prop) && prop.kind === kind);
        let n = 0;
        for (const prop of props) {
          const s = screen(prop.x, prop.y);
          n += countBox(data, canvas.width, canvas.height, s.x - 17, s.y - 17, s.x + 17, s.y + 17, debrisPred[kind]);
        }
        debris[kind] = n;
      }
      let marks = 0;
      const floor = floorData();
      for (const m of st.feedMarks ?? []) {
        const s = screen(m.x, m.y);
        marks += countBox(floor, canvas.width, canvas.height, s.x - 26, s.y - 20, s.x + 26, s.y + 20, blood);
      }
      // paint the runtime wall marks on a flat plate, away from the pool, so
      // the wall-spatter assertion cannot ride on the floor blood
      const markList = st.feedMarks ?? [];
      if (markList.length > 0) {
        const plate = makeCanvas(260, 200);
        const pg = plate.getContext('2d')!;
        pg.fillStyle = '#181818';
        pg.fillRect(0, 0, 260, 200);
        const m0 = markList[0];
        pg.save();
        pg.translate(130 - m0.x, 100 - m0.y);
        drawFeedMarks(pg, markList, m0.x - 130, m0.y - 100, m0.x + 130, m0.y + 100);
        pg.restore();
        wallPaint = countBox(pg.getImageData(0, 0, 260, 200).data, 260, 200, 0, 0, 260, 200, blood);
      }
      partial = {
        pool: poolBox(floor),
        debris,
        marks
      };
      stillAt = i;
      if (shots) savePng(spec.still);
    }
  }

  // Keep the meal going to consumption, so the done event and the final pool
  // are proven, not just the appetiser.
  let done = false;
  let endAt = -1;
  let finalPool = 0;
  for (let i = 0; i < 900; i++) {
    step(st, world, [emptyInput(p.angle)]);
    collect(drainEvents(st));
    if (shots && i % 24 === 0 && gifFrames < 18) {
      render();
      const name = `${dir}/${String(gifFrames).padStart(2, '0')}.png`;
      savePng(name);
      gifFrames++;
    }
    if (remain.eaten === undefined || remain.eaten >= 1) {
      done = true;
      endAt = i;
      // hold the consumed room for a beat so the GIF ends on the evidence,
      // not on the last bite
      if (shots) {
        for (let k = 0; k < 3; k++) {
          render();
          const name = `${dir}/${String(gifFrames).padStart(2, '0')}.png`;
          savePng(name);
          gifFrames++;
        }
      }
      break;
    }
  }
  render();
  const eatenRemoved = !st.remains.includes(remain);
  const feedEnd = feedEvents.find((e) => e.t === 'feed' && e.stage === 'done');
  finalPool = poolBox();
  if (done && shots) savePng(spec.consumed);

  const newVictimProps = st.aftermath.filter((q) =>
    !beforeProps.has(q) &&
    (q.kind === 'shoe' || q.kind === 'clothing' || q.kind === 'bag' || q.kind === 'bone')
  );
  const kinds = new Set(newVictimProps.map((q) => q.kind));
  const partialDebris = partial?.debris ?? {};
  const debrisPixels = Object.values(partialDebris).reduce((a, b) => a + b, 0);
  const marks = st.feedMarks?.length ?? 0;
  const newMarks = marks - beforeM;
  const dragDecals = st.decals.slice(beforeD).filter((d) => (d.smear ?? 0) > 0).length;
  const trail = (remain.fromX !== undefined && remain.fromY !== undefined)
    ? Math.hypot(remain.x - remain.fromX, remain.y - remain.fromY)
    : 0;
  // Room-appropriate placement: clothing on a bed/counter/shelf, and the
  // shoe, bag or bone on the open floor. The room's own furniture decides.
  const roomFurniture = world.rects.filter((q) =>
    CLOTHING_FURNITURE.has(q.kind) &&
    q.x + q.w > room.x && q.x < room.x + room.w &&
    q.y + q.h > room.y && q.y < room.y + room.h
  );
  const onRoomFurniture = (p: { x: number; y: number }): boolean =>
    roomFurniture.some((q) => p.x > q.x && p.x < q.x + q.w && p.y > q.y && p.y < q.y + q.h);
  // The renderer only puts clothing on solid furniture. Match that rule, so
  // a shirt on a passable table cannot satisfy the gate.
  const clothingFurniture = roomFurniture.filter((q) => !q.pass);
  const clothingOnFurniture = newVictimProps.some((p) =>
    p.kind === 'clothing' &&
    clothingFurniture.some((q) => p.x > q.x && p.x < q.x + q.w && p.y > q.y && p.y < q.y + q.h)
  );
  const floorDebris = newVictimProps.some((p) => p.kind !== 'clothing' && !onRoomFurniture(p));
  const start = feedEvents.find((e) => e.t === 'feed' && e.stage === 'start');
  const tickEvents = feedEvents.filter((e) => e.t === 'feed' && e.stage === 'tick').length;
  const streamed = feedEvents.some((e) => e.t === 'feed' && (e.eaten ?? 0) > 0.4);

  const roomDebrisOutside = newVictimProps.some((q) => {
    const qr = roomAt(world, q.x, q.y);
    return !qr || roomNumber(qr) !== roomNumber(room);
  });

  const ok = reachable && roomFurniture.length >= MIN_FURNITURE &&
    !!start && tickEvents >= 12 && !!feedEnd && done && eatenRemoved &&
    loopStarted && loopRunningAtMeal && loopStopped && panUpdates >= 5 &&
    Math.abs(tickPan) > 0.01 && tickGain > 0.02 && tickGain < 0.2 &&
    kinds.has('shoe') && kinds.has('bag') && kinds.has('clothing') && kinds.has('bone') &&
    (partial?.pool ?? 0) >= 2500 && earlyPool > 0 && (partial?.pool ?? 0) > earlyPool + 600 &&
    finalPool >= (partial?.pool ?? 0) &&
    debrisPixels >= 1500 && wallPaint >= 200 && (partial?.marks ?? 0) >= 1000 && marks >= 4 &&
    newMarks >= 4 && trail >= 20 && dragDecals >= 25 && clothingOnFurniture && floorDebris &&
    streamed && !roomDebrisOutside;

  return {
    ok,
    key: spec.key,
    room: `${room.style} ${room.w}x${room.h}`,
    use: pick.building.use ?? spec.use,
    style: room.style,
    id: spec.walkin
      ? `walkin:${world.seed}:${room.x},${room.y}`
      : `${pick.building.x},${pick.building.y}:${room.x},${room.y}`,
    walkin: world.style === 'walkin',
    floor: world.walkin?.floor ?? 0,
    ...(spec.walkin ? { stairsDown, walkinBase, walkinBuildingId } : {}),
    reachable,
    furniture: roomFurniture.length,
    dragDecals,
    debrisPlacement: { clothingOnFurniture, floorDebris },
    ...(shots ? { debug: {
      remainLive: st.remains.includes(remain),
      remainFeeder: remain.feeder,
      remainTurn: remain.turnT,
      feederAI: feeder.ai,
      feederDist: Math.round(Math.hypot(feeder.x - remain.x, feeder.y - remain.y) * 10) / 10,
      playerDist: Math.round(Math.hypot(p.x - remain.x, p.y - remain.y) * 10) / 10,
      feederBlocked: blocked(world, feeder.x, feeder.y, 6),
      remainRoom: roomAt(world, remain.x, remain.y)?.name ?? null,
      worldStyle: world.style,
      styles: [...new Set(world.rects.flatMap((q) => q.rooms?.map((z) => z.style) ?? []))].slice(0, 30),
      pick: { victim: pick.victim, feeder: pick.feeder, drag: pick.drag },
      events: st.events.length
    } } : {}),
    startedAt,
    stillAt,
    endAt,
    eaten: remain.eaten ?? 0,
    trail: Math.round(trail * 10) / 10,
    newDecals: st.decals.length - beforeD,
    newMarks,
    newProps: newVictimProps.map((q) => q.kind),
    kinds: [...kinds],
    feed: {
      start: !!start,
      tickEvents,
      done: !!feedEnd,
      streamed,
      audioStart: loopStarted,
      audioLive: loopRunningAtMeal,
      audioStop: loopStopped,
      startPan: Math.round(startPan * 1000) / 1000,
      tickPan: Math.round(tickPan * 1000) / 1000,
      tickGain: Math.round(tickGain * 1000) / 1000,
      panUpdates
    },
    pixels: {
      earlyPool,
      pool: partial?.pool ?? 0,
      debris: partialDebris,
      debrisPixels,
      marks: partial?.marks ?? 0,
      wallPaint,
      finalPool
    },
    frames: gifFrames,
    note: ok ? '' : !reachable
      ? (spec.walkin
        ? 'chosen room is not reachable from the stair landing'
        : 'chosen room is not reachable from the street door')
      : 'feeding evidence incomplete'
  };
}

/** A meal interrupted by the survivor: the loop must stop and the body must
    stay on the floor. This runs the same AI and audio path in a clear plaza. */
function interruptionCheck(world: World): InterruptResult {
  const st = createState(BASE, 1);
  st.paused = false;
  st.enemies.length = 0;
  st.waveT = 9999;
  st.spawnTimer = 9999;
  const p = st.players[0];
  p.hp = 1000;
  p.maxHp = 1000;
  const mx = world.w / 2;
  const my = world.h / 2;
  const away = farSpot(world, { x: mx - 180, y: my - 180, w: 360, h: 360 }, { x: mx, y: my });
  if (!away) return { ok: false, note: 'no clear survivor spot for the interruption' };
  p.x = away.x;
  p.y = away.y;
  const remain: Remain = {
    x: mx, y: my, angle: 0, r: 14, kind: 'shambler', seed: 0.4,
    source: 'victim', turnT: 2.4, eaten: 0, fromX: mx, fromY: my,
    spill: 0, debrisN: 0, markN: 0, feedT: 0
  };
  st.remains.push(remain);
  const fed = spawnEnemy(st, 'shambler', mx + 21, my);
  fed.aware = 0;
  st.enemies.length = 0;
  st.enemies.push(fed);
  const audio = new AudioBus();
  audio.unlock();
  const events: SimEvent[] = [];
  const collect = (): void => {
    for (const e of drainEvents(st)) {
      if (e.t !== 'feed') continue;
      events.push(e);
      audio.playEvent(e, panForEvent(e.x - p.x), nearGainForEvent(e.x - p.x, e.y - p.y));
    }
  };
  let started = false;
  for (let i = 0; i < 60; i++) {
    step(st, world, [emptyInput(p.angle)]);
    collect();
    if (remain.feeder !== undefined) { started = true; break; }
  }
  if (!started) return { ok: false, note: 'interruption meal never started' };
  const turnHeldAt = remain.turnT;
  for (let i = 0; i < 20; i++) {
    step(st, world, [emptyInput(p.angle)]);
    collect();
  }
  const turnHeld = Math.abs((remain.turnT ?? 0) - (turnHeldAt ?? 0)) < 1e-6;
  // walk the survivor back into threat range; the feeder loses its meal
  p.x = mx + 90;
  p.y = my + 24;
  for (let i = 0; i < 6; i++) {
    step(st, world, [emptyInput(p.angle)]);
    collect();
  }
  const stop = events.some((e) => e.t === 'feed' && e.stage === 'stop');
  const stayed = st.remains.includes(remain);
  const loopStopped = !audio.feedLooping;
  const released = remain.feeder === undefined;
  const turnBefore = remain.turnT ?? 0;
  step(st, world, [emptyInput(p.angle)]);
  collect();
  const turnResumed = (remain.turnT ?? 0) < turnBefore;
  return {
    ok: stop && stayed && loopStopped && released && turnHeld && turnResumed,
    start: events.some((e) => e.t === 'feed' && e.stage === 'start'),
    stop,
    stayed,
    loopStopped,
    released,
    turnHeld,
    turnResumed
  };
}

/** The npm test gate: all four real rooms, no files written. */
function coverageFailures(cases: CaseResult[]): string[] {
  const failures: string[] = [];
  const byKey = Object.fromEntries(cases.map((c) => [c.key, c])) as Partial<Record<CaseKey, CaseResult>>;
  for (const key of Object.keys(REQUIRED) as CaseKey[]) {
    const req = REQUIRED[key];
    const c = byKey[key];
    if (!c) { failures.push(`missing required ${key} feeding case`); continue; }
    if (c.use !== req.use) failures.push(`${key} used ${c.use ?? 'none'}, want ${req.use}`);
    if (!c.style || !req.styles.includes(c.style)) {
      failures.push(`${key} room style ${c.style ?? 'none'}, want ${req.styles.join('|')}`);
    }
    if ((c.furniture ?? 0) < req.minFurniture) {
      failures.push(`${key} room has ${c.furniture ?? 0} furniture, want ${req.minFurniture}`);
    }
    if (req.walkin !== undefined && !!c.walkin !== req.walkin) {
      failures.push(`${key} must be a walk-in upper-floor room`);
    }
    if (req.floor !== undefined && c.floor !== req.floor) {
      failures.push(`${key} is on floor ${c.floor ?? 'none'}, want ${req.floor}`);
    }
    if (req.stairsDown !== undefined && !!c.stairsDown !== req.stairsDown) {
      failures.push(`${key} has no usable stair down on the upper floor`);
    }
  }
  const ids = cases.map((c) => c.id).filter((id): id is string => !!id);
  if (new Set(ids).size !== cases.length) failures.push('feeding cases selected the same room');
  return failures;
}

export function feedingCheck(): FeedingReport {
  const cases = CASES.map((spec) => feedingCase(spec, false));
  const byKey = Object.fromEntries(cases.map((c) => [c.key, c])) as Record<CaseKey, CaseResult>;
  const failures = coverageFailures(cases);
  for (const c of cases) {
    if (!c.ok) failures.push(`${c.key} feeding evidence incomplete${c.note ? `: ${c.note}` : ''}`);
  }
  // Exercise the failure paths, not only the positive run: a clinic-only list
  // and a duplicated room must both be rejected by the same coverage helper.
  if (coverageFailures(cases.filter((c) => c.key === 'clinic')).length === 0) {
    failures.push('coverage gate did not reject a clinic-only run');
  }
  const house = byKey.house;
  if (house && !coverageFailures(cases.map((c) =>
    c.key === 'store' ? { ...c, id: house.id } : c
  )).some((f) => f.includes('same room'))) {
    failures.push('coverage gate did not reject a duplicate room');
  }
  if (byKey.upper && !coverageFailures(cases.map((c) =>
    c.key === 'upper' ? { ...c, walkin: false, floor: 0 } : c
  )).some((f) => f.includes('walk-in'))) {
    failures.push('coverage gate did not reject a street room as the upper-floor case');
  }
  if (byKey.upper && !coverageFailures(cases.map((c) =>
    c.key === 'upper' ? { ...c, stairsDown: false } : c
  )).some((f) => f.includes('stair'))) {
    failures.push('coverage gate did not reject an upper-floor case with no stair down');
  }
  const interrupt = interruptionCheck(getWorld(BASE));
  if (!interrupt.ok) failures.push('feeding interruption check failed');
  return {
    ok: failures.length === 0,
    cases: byKey,
    interrupt,
    failures
  };
}

/** The evidence run: stills plus a frame sequence for the combined GIF. */
export function feedingShots(): FeedingShotsReport {
  const cases = CASES.map((spec) => feedingCase(spec, true));
  return {
    ok: cases.every((c) => c.ok),
    cases: Object.fromEntries(cases.map((c) => [c.key, c])) as Record<CaseKey, CaseResult>,
    frames: cases.reduce((n, c) => n + (c.frames ?? 0), 0)
  };
}
