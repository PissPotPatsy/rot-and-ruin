import { TAU, clamp, dist, rngNext } from '../core';
import {
  DAY_CYCLE, PLAYER_R, SPAWN_RADIUS_DEFAULT, WAVE_DUR, WORLD_H, WORLD_W, WEAPONS
} from './config';
import type { Decal, PickupKind, PlayerState, SimState, WeaponId, WeaponSlot, World } from './types';
import { blocked, genWorld, worldSteps } from './world';
import { FLOORS, decodeHospitalSeed, genHospitalFloor, hospitalSeed, isHospitalSeed } from './hospital';
import { decodeWalkinSeed, genWalkinFloor, isWalkinSeed } from './walkin';
import { seedHospitalBlood, seedStreetBlood, seedWalkinBlood } from './gore';
import { placeLoot } from './loot';

export const WORLD_CACHE = new Map<number, World>();
/** Register a world the host just built, so the next getWorld is instant. */
export function registerWorld(seed: number, world: World): void {
  WORLD_CACHE.set(seed, world);
  if (WORLD_CACHE.size > 8) {
    const first = WORLD_CACHE.keys().next().value;
    if (first !== undefined && first !== seed) WORLD_CACHE.delete(first);
  }
}
/** seeded blood per seed; the host sends runtime decals only */
const AMBIENT_CACHE = new Map<number, Decal[]>();
export function getWorld(seed: number): World {
  let w = WORLD_CACHE.get(seed);
  if (!w) {
    if (isHospitalSeed(seed)) {
      const h = decodeHospitalSeed(seed);
      w = genHospitalFloor(h.base, h.floor);
    } else if (isWalkinSeed(seed)) {
      const q = decodeWalkinSeed(seed);
      // the guest already has the street world in cache; reuse its source
      // building instead of rebuilding the whole town on the stairs
      const street = WORLD_CACHE.get(q.base);
      const source = street?.rects.filter((r) => r.interior)[q.buildingId];
      w = genWalkinFloor(q.base, q.buildingId, q.floor, source);
    } else {
      w = genWorld(seed);
    }
    cacheWorld(seed, w);
  }
  return w;
}

function cacheWorld(seed: number, w: World): void {
  WORLD_CACHE.set(seed, w);
  if (WORLD_CACHE.size > 8) {
    const first = WORLD_CACHE.keys().next().value;
    if (first !== undefined && first !== seed) WORLD_CACHE.delete(first);
  }
}

/** Build a town ahead of time, one building per step. When it is done,
    `getWorld` has it at once. */
export function* prepareWorld(seed: number): Generator<void> {
  // only the street is built in pieces; the other floors are small
  if (WORLD_CACHE.has(seed) || isHospitalSeed(seed) || isWalkinSeed(seed)) return;
  const w = yield* worldSteps(seed);
  if (!WORLD_CACHE.has(seed)) cacheWorld(seed, w);
}

export interface DayPhase {
  name: string;
  d: number;
  /** 0-24 hours; a run starts at noon */
  hour: number;
}

const smooth = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};

/** 24h clock. Noon is the start, and midnight is the deepest dark. */
export function dayPhase(t: number): DayPhase {
  const p = ((t % DAY_CYCLE) + DAY_CYCLE) % DAY_CYCLE / DAY_CYCLE;
  const hour = (12 + p * 24) % 24;
  let d = 0;
  let name = 'DAY';
  if (hour >= 18) {
    d = smooth((hour - 18) / 6);
    name = hour >= 23.5 ? 'MIDNIGHT' : hour < 21 ? 'DUSK' : 'NIGHT';
  } else if (hour < 6) {
    d = 1 - smooth(hour / 6);
    name = hour < 0.5 ? 'MIDNIGHT' : hour < 5 ? 'NIGHT' : 'DAWN';
  }
  return { name, d, hour };
}

/** The starter kit: the same reserve for a new run and for an old save with no weapons. */
export const STARTING_PISTOL_RESERVE = 180;

export function starterArsenal(): WeaponSlot[] {
  return [
    { id: 'knife', mag: 0, reserve: 0 },
    { id: 'pistol', mag: WEAPONS.pistol.mag, reserve: STARTING_PISTOL_RESERVE }
  ];
}

export function newPlayer(slot: number, x: number, y: number): PlayerState {
  const arsenal = starterArsenal();
  return {
    slot,
    x, y, vx: 0, vy: 0,
    angle: -Math.PI / 2,
    r: PLAYER_R,
    hp: 100, maxHp: 100,
    stamina: 100, staminaMax: 100, staminaWait: 0,
    speed: 206,
    arsenal, cur: 1,
    reloading: 0, reloadTotal: 0,
    fireCd: 0, muzzle: 0, recoil: 0,
    meleeT: 0, meleeCd: 0,
    dodgeT: 0, dodgeCd: 0, dodgeDir: 0,
    invuln: 1.2,
    medkits: 1,
    flares: 2,
    lures: 2,
    cash: 0,
    flashlight: true,
    walkPhase: 0,
    alive: true,
    kills: 0,
    level: 1, xp: 0,
    shots: 0, hits: 0,
    damageTaken: 0,
    hitFlash: 0,
    lastHit: null,
    perks: {}
  };
}

function findSpot(
  world: World, st: { rng: number }, cx: number, cy: number,
  minR: number, maxR: number, spacing: number, taken: { x: number; y: number }[]
): { x: number; y: number } | null {
  const hospital = world.rects.find((r) => r.tag === 'hospital');
  for (let i = 0; i < 90; i++) {
    const a = rngNext(st) * TAU;
    const d = minR + rngNext(st) * (maxR - minR);
    const x = clamp(cx + Math.cos(a) * d, 90, world.w - 90);
    const y = clamp(cy + Math.sin(a) * d, 90, world.h - 90);
    if (blocked(world, x, y, 26)) continue;
    // the hospital ambulance lane is a clear approach, not a loot shelf
    if (hospital && x > hospital.x + hospital.w * 0.36 &&
      x < hospital.x + hospital.w * 0.66 &&
      y > hospital.y + hospital.h - 30 && y < hospital.y + hospital.h + 150) continue;
    if (taken.some((t) => dist(t.x, t.y, x, y) < spacing)) continue;
    return { x, y };
  }
  return null;
}

/* The first gun is 30 shambler kills. Each later gun adds 30 more.
   Smoke and frag stay cheaper support buys. */
const WALL_PLAN: { id: WeaponId; price: number; near: boolean }[] = [
  { id: 'smg', price: 150, near: true },
  { id: 'shotgun', price: 300, near: true },
  { id: 'smoke', price: 80, near: true },
  { id: 'frag', price: 120, near: false },
  { id: 'rifle', price: 450, near: false }
];

interface WallSpot {
  x: number; y: number; nx: number; ny: number; angle: number;
  d: number; building: number;
}

/** One accessible display point on each side of every building. */
function wallSpots(world: World): WallSpot[] {
  const out: WallSpot[] = [];
  world.rects.forEach((b, building) => {
    if (b.kind !== 'building') return;
    // the hospital front is a doorway, not a gun rack
    if (b.tag === 'hospital') return;
    const rot = b.angle ?? 0;
    const rc = Math.cos(rot), rs = Math.sin(rot);
    const bcx = b.x + b.w / 2;
    const bcy = b.y + b.h / 2;
    const hw = (b.rw ?? b.w) / 2;
    const hh = (b.rh ?? b.h) / 2;
    const place = (lx: number, ly: number): { x: number; y: number } => rot
      ? { x: bcx + lx * rc - ly * rs, y: bcy + lx * rs + ly * rc }
      : { x: bcx + lx, y: bcy + ly };
    const localSides = [
      { id: 0, sx: 0, sy: -hh - 7, nx: 0, ny: -1, angle: 0, px: 0, py: -hh - 48, tx: 1, ty: 0 },
      { id: 1, sx: hw + 7, sy: 0, nx: 1, ny: 0, angle: Math.PI / 2, px: hw + 48, py: 0, tx: 0, ty: 1 },
      { id: 2, sx: 0, sy: hh + 7, nx: 0, ny: 1, angle: 0, px: 0, py: hh + 48, tx: 1, ty: 0 },
      { id: 3, sx: -hw - 7, sy: 0, nx: -1, ny: 0, angle: Math.PI / 2, px: -hw - 48, py: 0, tx: 0, ty: 1 }
    ];
    for (const ls of localSides) {
      const s = {
        ...ls,
        x: place(ls.sx, ls.sy).x, y: place(ls.sx, ls.sy).y,
        px: place(ls.px, ls.py).x, py: place(ls.px, ls.py).y,
        nx: ls.nx * rc - ls.ny * rs, ny: ls.nx * rs + ls.ny * rc,
        angle: ls.angle + rot,
        tx: ls.tx * rc - ls.ty * rs, ty: ls.tx * rs + ls.ty * rc
      };
      if (s.px < 80 || s.py < 80 || s.px > world.w - 80 || s.py > world.h - 80) continue;
      // the front door is offset from the wall's middle, but a rack there still
      // reads as a shut door; keep the doorway clear on every street building
      if (b.door && b.door.side === s.id) {
        const dcx = b.door.x + b.door.w / 2;
        const dcy = b.door.y + b.door.h / 2;
        const gap = Math.abs((dcx - s.x) * s.tx + (dcy - s.y) * s.ty);
        if (gap < 128) continue;
      }
      if (blocked(world, s.px, s.py, 18)) continue;
      out.push({
        x: s.x, y: s.y, nx: s.nx, ny: s.ny, angle: s.angle,
        d: Math.hypot(s.x - world.w / 2, s.y - world.h / 2),
        building
      });
    }
  });
  return out;
}

export function createState(seed: number, playerCount = 1): SimState {
  const world = getWorld(seed);
  const cx = WORLD_W / 2;
  const cy = WORLD_H / 2;
  const st: SimState = {
    seed,
    rng: (seed ^ 0x2545f491) >>> 0,
    tick: 0,
    time: 0,
    wave: 1,
    waveT: WAVE_DUR,
    waveDur: WAVE_DUR,
    spawnTimer: 0.6,
    // safe until the renderer reports the real view: covers a 4K corner
    spawnRadius: SPAWN_RADIUS_DEFAULT,
    darkness: 0,
    players: [],
    enemies: [],
    projectiles: [],
    grenades: [],
    flares: [],
    clouds: [],
    pickups: [],
    barrels: [],
    crates: [],
    weaponWalls: [],
    decals: [],
    remains: [],
    aftermath: [],
    events: [],
    flow: new Uint8Array(world.cols * world.rows),
    flowT: 0,
    flowTarget: 0,
    flowCx: -1,
    flowCy: -1,
    nextId: 1,
    kills: 0,
    pending: [],
    over: false,
    bossWave: 0,
    modifier: 0,
    modifierName: '',
    paused: false
  };

  for (let i = 0; i < playerCount; i++) {
    const ang = -Math.PI / 2 + i * Math.PI;
    st.players.push(newPlayer(i, cx + Math.cos(ang) * (i ? 46 : 0), cy + Math.sin(ang) * (i ? 46 : 0)));
  }

  /* crates scattered through the blocks */
  const placed: { x: number; y: number }[] = [];
  for (let i = 0; i < 58; i++) {
    const spot = findSpot(world, st, cx, cy, 420, 2650, 168, placed);
    if (!spot) continue;
    placed.push(spot);
    const r = rngNext(st);
    const kind: PickupKind = r < 0.55 ? 'ammo' : r < 0.76 ? 'medkit' : r < 0.9 ? 'grenades' : 'flare';
    st.crates.push({ x: spot.x, y: spot.y, kind, taken: false, bob: rngNext(st) * TAU });
  }

  /* weapons are bolted to building walls, not left on the street */
  const spots = wallSpots(world).sort((a, b) => a.d - b.d);
  const usedBuildings = new Set<number>();
  const usedSpots: { x: number; y: number }[] = [];
  for (const plan of WALL_PLAN) {
    const free = spots.filter((s) =>
      !usedBuildings.has(s.building) &&
      !usedSpots.some((u) => dist(u.x, u.y, s.x, s.y) < 420)
    );
    if (free.length === 0) continue;
    const pool = free.filter((s) => (plan.near ? s.d < 1800 : s.d > 1600));
    const pick = plan.near
      ? (pool[0] ?? free[0])
      : (pool[pool.length - 1] ?? free[free.length - 1]);
    usedBuildings.add(pick.building);
    usedSpots.push(pick);
    st.weaponWalls.push({
      id: nextId(st), x: pick.x, y: pick.y, nx: pick.nx, ny: pick.ny,
      angle: pick.angle, weapon: plan.id, price: plan.price, sold: false
    });
  }

  /* the gun shop's stock and guns left lying in rooms */
  placeLoot(st, world, () => nextId(st));

  /* red barrels — shoot them, thank yourself later */
  for (const c of world.circles) {
    if (c.kind !== 'barrel') continue;
    st.barrels.push({ x: c.x, y: c.y, hp: 26, alive: true, seed: c.seed });
  }

  // decoration must not move the gameplay RNG: the same seed keeps the same
  // spawns whether the street is clean or covered in blood
  const rngKeep = st.rng;
  seedStreetBlood(st, world);
  st.rng = rngKeep;
  st.ambient = st.decals.length;

  return st;
}

/** Carry a survivor's gear and wounds between the street and a hospital floor. */
export function copyRunStats(src: PlayerState, dst: PlayerState): void {
  dst.hp = src.alive ? Math.max(1, src.hp) : 0;
  dst.maxHp = src.maxHp;
  dst.stamina = src.stamina;
  dst.staminaMax = src.staminaMax;
  dst.arsenal = src.arsenal.map((w) => ({ id: w.id, mag: w.mag, reserve: w.reserve }));
  dst.cur = clamp(Math.floor(src.cur), 0, Math.max(0, dst.arsenal.length - 1));
  dst.medkits = src.medkits;
  dst.flares = src.flares;
  dst.lures = src.lures;
  dst.mats = src.mats ? { ...src.mats } : undefined;
  dst.nailBat = src.nailBat;
  dst.cash = src.cash;
  dst.level = src.level;
  dst.xp = src.xp;
  dst.perks = { ...src.perks };
  dst.kills = src.kills;
  dst.shots = src.shots;
  dst.hits = src.hits;
  dst.damageTaken = src.damageTaken;
  dst.flashlight = src.flashlight;
  dst.alive = src.alive;
  // a fallen partner is dragged along: the same clock, and it does not restart
  dst.downT = src.downT;
  dst.downs = src.downs;
  dst.reviveT = 0;
  dst.reviveBy = -1;
  dst.angle = src.angle;
  dst.reloading = 0;
  dst.fireCd = 0;
  dst.muzzle = 0;
  dst.meleeCd = 0;
  dst.invuln = Math.max(dst.invuln, 0.8);
}

/** A hospital floor is a fresh, small sim with no street director. The whole
    party moves together: a two-phone run keeps both survivors indoors. */
export function createHospitalState(
  base: number, floor: number, party: PlayerState[], spawns: { x: number; y: number }[]
): SimState {
  const f = Math.max(0, Math.min(FLOORS.length - 1, Math.floor(floor)));
  const seed = hospitalSeed(base, f);
  const world = getWorld(seed);
  const at = spawns.length > 0 ? spawns : [{ x: 1120, y: 700 }];
  const players: PlayerState[] = [];
  const count = Math.max(1, party.length);
  for (let i = 0; i < count; i++) {
    const spot = at[i % at.length];
    const p = newPlayer(i, spot.x, spot.y);
    if (party[i]) copyRunStats(party[i], p);
    p.slot = i;
    players.push(p);
  }
  const st: SimState = {
    seed,
    rng: (seed ^ 0x2545f491) >>> 0,
    tick: 0,
    time: 0,
    wave: 1,
    waveT: 9999,
    waveDur: 9999,
    spawnTimer: 9999,
    spawnRadius: SPAWN_RADIUS_DEFAULT,
    darkness: 0.94,
    players,
    enemies: [],
    projectiles: [],
    grenades: [],
    flares: [],
    clouds: [],
    pickups: [],
    barrels: [],
    crates: [],
    weaponWalls: [],
    decals: [],
    remains: [],
    aftermath: [],
    events: [],
    flow: new Uint8Array(world.cols * world.rows),
    flowT: 0,
    flowTarget: 0,
    flowCx: -1,
    flowCy: -1,
    nextId: 1,
    kills: party[0] ? party[0].kills : 0,
    pending: [],
    over: false,
    bossWave: 0,
    modifier: 0,
    modifierName: '',
    paused: false,
    hudPlace: `${FLOORS[f].short} · ${FLOORS[f].name}`,
    hudPrompt: ''
  };
  // gore is decoration: it must not shift the RNG the floor's fights use
  const rngKeep = st.rng;
  seedHospitalBlood(st, world);
  st.rng = rngKeep;
  st.ambient = st.decals.length;
  return st;
}

/** Line the party up along the stair flight. Side-by-side puts the second
    survivor into the wall or a landing prop; down the flight stays on the steps. */
export function walkinStairSpawns(
  stair: { x: number; y: number; w: number; h: number }, n: number
): { x: number; y: number }[] {
  const count = Math.max(1, n);
  const horizontal = stair.w >= stair.h;
  const reach = (horizontal ? stair.w : stair.h) - 52;
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < count; i++) {
    const along = Math.min(i * 40, Math.max(0, reach));
    out.push(horizontal
      ? { x: stair.x + 26 + along, y: stair.y + stair.h / 2 }
      : { x: stair.x + stair.w / 2, y: stair.y + 26 + along });
  }
  return out;
}

/** An upper floor is a fresh interior with the survivor's gear and wounds. */
export function createWalkinState(
  seed: number, party: PlayerState[], spawns: { x: number; y: number }[]
): SimState {
  const world = getWorld(seed);
  const info = world.walkin;
  const stair = info?.stair ?? { x: world.w / 2, y: world.h / 2, w: 112, h: 220 };
  const at = spawns.length > 0 ? spawns : walkinStairSpawns(stair, party.length);
  const players: PlayerState[] = [];
  const count = Math.max(1, party.length);
  for (let i = 0; i < count; i++) {
    const spot = at[i % at.length];
    const p = newPlayer(i, spot.x, spot.y);
    if (party[i]) copyRunStats(party[i], p);
    p.slot = i;
    players.push(p);
  }
  const st: SimState = {
    seed,
    rng: (seed ^ 0x2545f491) >>> 0,
    tick: 0,
    time: 0,
    wave: 1,
    waveT: 9999,
    waveDur: 9999,
    spawnTimer: 9999,
    spawnRadius: SPAWN_RADIUS_DEFAULT,
    darkness: 0.94,
    players,
    enemies: [],
    projectiles: [],
    grenades: [],
    flares: [],
    clouds: [],
    pickups: [],
    barrels: [],
    crates: [],
    weaponWalls: [],
    decals: [],
    remains: [],
    aftermath: [],
    events: [],
    flow: new Uint8Array(world.cols * world.rows),
    flowT: 0,
    flowTarget: 0,
    flowCx: -1,
    flowCy: -1,
    nextId: 1,
    kills: party[0] ? party[0].kills : 0,
    pending: [],
    over: false,
    bossWave: 0,
    modifier: 0,
    modifierName: '',
    paused: false,
    hudPlace: info ? `${info.type.toUpperCase()} · 2F` : 'UPPER FLOOR',
    hudPrompt: ''
  };
  const keep = st.rng;
  seedWalkinBlood(st, world);
  st.rng = keep;
  st.ambient = st.decals.length;
  return st;
}

/** The ambient blood a seed always makes. The host sends only runtime decals;
    the guest runs this once per seed and draws the rest itself. */
export function ambientDecals(seed: number): Decal[] {
  const known = AMBIENT_CACHE.get(seed);
  if (known) return known;
  const st = isHospitalSeed(seed)
    ? createHospitalState(decodeHospitalSeed(seed).base, decodeHospitalSeed(seed).floor, [], [])
    : isWalkinSeed(seed)
      ? createWalkinState(seed, [], [])
      : createState(seed, 1);
  const out = st.decals;
  AMBIENT_CACHE.set(seed, out);
  if (AMBIENT_CACHE.size > 6) {
    const first = AMBIENT_CACHE.keys().next().value;
    if (first !== undefined) AMBIENT_CACHE.delete(first);
  }
  return out;
}

/** Put a snapshot's missing seeded blood back; the host sends runtime decals only. */
export function restoreAmbient(st: SimState): void {
  const all = ambientDecals(st.seed);
  const keep = clamp(Math.floor(st.ambient ?? 0), 0, all.length);
  st.decals = all.slice(all.length - keep).concat(st.decals);
}

export function addEvent(st: SimState, e: SimState['events'][number]): void {
  if (st.events.length < 400) st.events.push(e);
}

/** Re-apply wall ids bought in an earlier session. */
export function applySoldWalls(st: SimState, ids: number[]): void {
  const sold = new Set(ids);
  for (const w of st.weaponWalls) if (sold.has(w.id)) w.sold = true;
}

export function nextId(st: SimState): number {
  return st.nextId++;
}

/** FNV-1a over the sim's hot fields — equal checksums prove determinism. */
export function checksum(st: SimState): number {
  let h = 0x811c9dc5;
  const mix = (n: number): void => {
    const v = Math.round(n * 100);
    h ^= v & 0xffffffff;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  mix(st.tick);
  mix(st.time);
  mix(st.wave);
  mix(st.rng & 0xffff);
  for (const p of st.players) {
    mix(p.x); mix(p.y); mix(p.hp); mix(p.angle); mix(p.cur); mix(p.kills); mix(p.cash); mix(p.flares);
  }
  for (const f of st.flares) { mix(f.x); mix(f.y); mix(f.life); }
  for (const e of st.enemies) {
    mix(e.id); mix(e.x); mix(e.y); mix(e.hp); mix(e.ai);
  }
  for (const b of st.projectiles) {
    mix(b.id); mix(b.x); mix(b.y); mix(b.life);
  }
  for (const c of st.crates) mix(c.taken ? 1 : 0);
  for (const w of st.weaponWalls) mix(w.sold ? 1 : 0);
  mix(st.kills);
  return h >>> 0;
}

export function tickPhase(st: SimState): void {
  st.darkness = dayPhase(st.time).d;
}
