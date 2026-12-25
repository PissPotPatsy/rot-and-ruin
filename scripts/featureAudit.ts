/* Gate for the survival features added on 2026-12-16: the noisemaker lure,
   survivors (holdouts, joining, following across floors, saving), scavenging
   and crafting, floor guns, and the co-op snapshot packing. Each check runs
   the real sim and reports a named failure. */

import { createHospitalState, createState, createWalkinState, getWorld, walkinStairSpawns, registerWorld } from '../src/sim/state';
import { step } from '../src/sim/step';
import { spawnEnemy } from '../src/sim/spawn';
import { alertNoise, choosePerk, damagePlayer, explode, giveWeapon, GUN_SLOTS, isGun, SPRINT_NOISE } from '../src/sim/act';
import { buildRunSave, resumeRun } from '../src/sim/save';
import { blocked, buildingAt } from '../src/sim/world';
import { carryFollowers, placeSurvivors, updateSurvivors } from '../src/sim/survivors';
import { RECIPES, canCraft, craft, searchables, SEARCH_TIME } from '../src/sim/craft';
import { genWalkinFloor, walkinSeed } from '../src/sim/walkin';
import { BARRICADE_HP, doorAt } from '../src/sim/barricade';
import { emptyInput, PRESS } from '../src/core';
import { DOWN_LESS, DOWN_TIME, REVIVE_HP, REVIVE_TIME, STEP, WEAPONS } from '../src/sim/config';
import { canReach, isDown } from '../src/sim/revive';
import { isRotated } from '../src/sim/geom';
import { smoothCheck } from './smoothAudit';
import type { PlayerInput, SimState, World } from '../src/sim/types';
import { DecalSender, DecalReceiver, hostSnapshot, packSnapshot, unpackSnapshot, INTEREST_R } from '../src/net';
import { pack as bpPack, unpack as bpUnpack } from 'peerjs-js-binarypack';

const pack = (v: unknown): ArrayBuffer => bpPack(v as never) as ArrayBuffer;
const unpack = (b: ArrayBuffer): unknown => bpUnpack(b) as unknown;
import { isDeepStrictEqual } from 'node:util';

export interface FeatureReport {
  ok: boolean;
  failures: string[];
  metrics: Record<string, number | boolean | string>;
}

function settle(st: SimState): void {
  while (st.pending.length) choosePerk(st, st.pending[0].slot, st.pending[0].options[0]);
  st.paused = false;
}

/** Hunters around a survivor; a thrown noisemaker must pull them off. */
function lureCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const st = createState(424242, 1);
  const world = getWorld(424242);
  const p = st.players[0];
  p.hp = p.maxHp = 1e9;
  st.spawnRadius = 1e5;
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2;
    const x = p.x + Math.cos(a) * 300;
    const y = p.y + Math.sin(a) * 300;
    if (blocked(world, x, y, 16)) continue;
    const e = spawnEnemy(st, 'shambler', x, y);
    e.aware = 1.4;
    e.lx = p.x;
    e.ly = p.y;
  }
  const near: number[] = [];
  for (let i = 0; i < 60 * 9; i++) {
    st.darkness = 0.8;
    settle(st);
    const inp = emptyInput(Math.PI / 2 + 0.3);
    if (i === 30) inp.presses = PRESS.lure;
    if (i > 30) {
      inp.mx = -0.6;
      inp.my = -0.8;
    }
    step(st, world, [inp]);
    st.events.length = 0;
    if (i > 120 && i % 60 === 0) near.push(st.enemies.filter((e) => Math.hypot(e.x - p.x, e.y - p.y) < 200).length);
  }
  metrics.lureNearAfterThrow = Math.max(...near);
  if ((p.lures ?? 0) !== 1) fail(`lure was not spent: ${p.lures}`);
  if (Math.max(...near) > 0) fail(`zombies stayed on the survivor through the lure: ${near.join(',')}`);
}

/** Holdouts are placed, join on contact, follow, carry across a floor and save. */
function survivorCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const st = createState(424242, 1);
  const world = getWorld(424242);
  placeSurvivors(st, world);
  const list = st.survivors ?? [];
  metrics.survivors = list.length;
  if (list.length < 4) fail(`only ${list.length} survivors placed`);
  if (list.some((s) => blocked(world, s.x, s.y, s.r - 2))) fail('a survivor starts inside a wall');
  const p = st.players[0];
  p.hp = p.maxHp = 1e9;
  const s0 = list[0];
  p.x = s0.x + 40;
  p.y = s0.y;
  if (blocked(world, p.x, p.y, p.r)) {
    p.x = s0.x;
    p.y = s0.y + 40;
  }
  step(st, world, [emptyInput(0)]);
  if (s0.leader !== 0) fail('a reached holdout did not join');
  // walk; the follower keeps up
  let worst = 0;
  let a = 0;
  for (let i = 0; i < 60 * 20; i++) {
    settle(st);
    st.spawnRadius = 1e5;
    a += 0.3 / 60;
    const inp = emptyInput(a);
    inp.mx = Math.cos(a);
    inp.my = Math.sin(a);
    step(st, world, [inp]);
    st.events.length = 0;
    if (s0.alive && i > 120) worst = Math.max(worst, Math.hypot(s0.x - p.x, s0.y - p.y));
  }
  metrics.followGapMax = Math.round(worst);
  if (s0.alive && worst > 420) fail(`follower fell ${Math.round(worst)}px behind`);
  // save and resume keep the follower
  const save = JSON.parse(JSON.stringify(buildRunSave(st)));
  const back = resumeRun(save);
  const again = (back.survivors ?? []).find((s) => s.name === s0.name && s.leader === 0);
  if (s0.alive && !again) fail('the follower was lost on save and resume');
  // the follower walks up a staircase with its leader and back down
  const b = world.rects.filter((r) => r.interior).findIndex((r) => r.floors === 2 && r.stair);
  if (b >= 0 && s0.alive) {
    const house = world.rects.filter((r) => r.interior)[b];
    const seed = walkinSeed(424242, b, 1);
    const upperWorld: World = genWalkinFloor(424242, b, 1, house);
    registerWorld(seed, upperWorld);
    const upper = createWalkinState(seed, st.players, walkinStairSpawns(upperWorld.walkin!.stair, 1));
    carryFollowers(st, upper, upperWorld);
    const up = (upper.survivors ?? []).includes(s0);
    const left = (st.survivors ?? []).includes(s0);
    if (!up || left) fail('the follower did not climb with its leader');
    if (blocked(upperWorld, s0.x, s0.y, s0.r - 2)) fail('the follower arrived inside a wall upstairs');
    updateSurvivors(upper, upperWorld, STEP);
    carryFollowers(upper, st, world);
    if (!(st.survivors ?? []).includes(s0)) fail('the follower did not come back down');
  }
}

/** Furniture yields materials once; recipes spend exactly their cost. */
function craftCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const st = createState(424242, 1);
  const world = getWorld(424242);
  const p = st.players[0];
  p.hp = p.maxHp = 1e9;
  const list = searchables(world).filter((s) => s.rich).slice(0, 20);
  metrics.searchable = searchables(world).length;
  for (const s of list) {
    const r = s.rect;
    let placed = false;
    for (const [ox, oy] of [[0, r.h / 2 + 18], [0, -r.h / 2 - 18], [r.w / 2 + 18, 0], [-r.w / 2 - 18, 0]]) {
      const x = r.x + r.w / 2 + ox;
      const y = r.y + r.h / 2 + oy;
      if (!blocked(world, x, y, p.r)) {
        p.x = x;
        p.y = y;
        placed = true;
        break;
      }
    }
    if (!placed) continue;
    p.vx = 0;
    p.vy = 0;
    st.enemies.length = 0;
    for (let i = 0; i < Math.ceil(SEARCH_TIME / STEP) + 6; i++) {
      step(st, world, [emptyInput(0)]);
      st.events.length = 0;
    }
  }
  const searched = st.searched?.length ?? 0;
  metrics.searched = searched;
  const total = Object.values(p.mats ?? {}).reduce((a, b) => a + (b ?? 0), 0);
  metrics.materials = total;
  if (searched < 10) fail(`only ${searched} containers searched`);
  if (total < 10) fail(`only ${total} materials from ${searched} searches`);
  // a second pass finds nothing new
  const n = searched;
  for (let i = 0; i < 120; i++) step(st, world, [emptyInput(0)]);
  if ((st.searched?.length ?? 0) !== n) fail('a container was searched twice');
  // spend exactly the cost
  p.mats = { scrap: 6, tape: 6, cloth: 6, chem: 6, parts: 6, nails: 6 };
  const lure = RECIPES.find((r) => r.id === 'lure')!;
  p.lures = 0;
  if (!canCraft(p, lure) || !craft(st, 0, 'lure')) fail('could not craft a noisemaker');
  if (p.lures !== 1 || p.mats.parts !== 5 || p.mats.tape !== 5 || p.mats.scrap !== 5) fail('noisemaker cost or result is wrong');
  // a full bag is not charged
  p.lures = 4;
  const before = JSON.stringify(p.mats);
  if (craft(st, 0, 'lure') || JSON.stringify(p.mats) !== before) fail('a full bag was charged');
  if (!craft(st, 0, 'bat') || !p.nailBat) fail('nail bat did not craft');
  if (craft(st, 0, 'bat')) fail('nail bat crafted twice');
}

/** Planks on a front door hold a pack off for a while, then give way; people climb over. */
function barricadeCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const world = getWorld(424242);
  const doors = world.doors ?? [];
  // a house front door on the street: on the outer wall, with open ground outside
  let pick: { i: number; ix: number; iy: number; ox: number; oy: number } | null = null;
  for (const b of world.rects) {
    if (!b.interior || b.use !== 'house' || b.angle) continue;
    for (let i = 0; i < doors.length && !pick; i++) {
      const d = doors[i];
      const cx = d.x + d.w / 2;
      const cy = d.y + d.h / 2;
      const wide = d.w > d.h;
      const onEdge = wide
        ? cx > b.x && cx < b.x + b.w && (Math.abs(cy - b.y - 9) < 4 || Math.abs(cy - (b.y + b.h - 9)) < 4)
        : cy > b.y && cy < b.y + b.h && (Math.abs(cx - b.x - 9) < 4 || Math.abs(cx - (b.x + b.w - 9)) < 4);
      if (!onEdge) continue;
      const nx = wide ? 0 : cx < b.x + b.w / 2 ? 1 : -1;
      const ny = wide ? (cy < b.y + b.h / 2 ? 1 : -1) : 0;
      const ix = cx + nx * 70, iy = cy + ny * 70, ox = cx - nx * 150, oy = cy - ny * 150;
      if (blocked(world, ix, iy, 14) || blocked(world, ox, oy, 40)) continue;
      pick = { i, ix, iy, ox, oy };
    }
    if (pick) break;
  }
  if (!pick) return fail('no house front door to board');
  const d = doors[pick.i];
  const run = (board: boolean): { firstIn: number; st: SimState } => {
    const st = createState(424242, 1);
    st.enemies.length = 0;
    st.spawnRadius = 1e5;
    const p = st.players[0];
    p.hp = p.maxHp = 1e9;
    p.x = d.x + d.w / 2;
    p.y = d.y + d.h / 2;
    if (doorAt(world, p.x, p.y) !== pick!.i) fail('the doorway lookup missed the door the player stands in');
    if (board) {
      p.mats = { scrap: 2, nails: 2 };
      if (!craft(st, 0, 'board', world)) fail('could not board the door');
      if (craft(st, 0, 'board', world)) fail('boarded the same door twice');
      if ((p.mats.scrap ?? 0) !== 0 || (p.mats.nails ?? 0) !== 0) fail('boarding cost is wrong');
    }
    p.x = pick!.ix;
    p.y = pick!.iy;
    for (let k = 0; k < 4; k++) {
      const e = spawnEnemy(st, 'shambler', pick!.ox + (k - 1.5) * 24, pick!.oy);
      e.aware = 2;
      e.lx = p.x;
      e.ly = p.y;
    }
    // the inside side of the wall, measured along the door's thin axis
    const wide = d.w > d.h;
    const inside = (x: number, y: number): boolean => wide
      ? Math.sign(y - (d.y + d.h / 2)) === Math.sign(pick!.iy - (d.y + d.h / 2)) && Math.abs(y - (d.y + d.h / 2)) > 20
      : Math.sign(x - (d.x + d.w / 2)) === Math.sign(pick!.ix - (d.x + d.w / 2)) && Math.abs(x - (d.x + d.w / 2)) > 20;
    let firstIn = -1;
    for (let t = 0; t < 60 * 40 && firstIn < 0; t++) {
      settle(st);
      p.hp = p.maxHp;
      p.x = pick!.ix;
      p.y = pick!.iy;
      step(st, world, [emptyInput(0)]);
      st.events.length = 0;
      if (st.enemies.some((e) => Math.hypot(e.x - pick!.ix, e.y - pick!.iy) < 160 && inside(e.x, e.y))) firstIn = t / 60;
    }
    return { firstIn, st };
  };
  const open = run(false);
  const boarded = run(true);
  metrics.barricadeOpenIn = open.firstIn;
  metrics.barricadeHeldFor = boarded.firstIn;
  if (open.firstIn < 0) fail('walkers never came through the open door (test is not exercising it)');
  if (boarded.firstIn >= 0 && boarded.firstIn < open.firstIn + 3) fail(`planks held only ${boarded.firstIn}s (open door ${open.firstIn}s)`);
  if (boarded.firstIn < 0) fail('the planks never broke');
  if ((boarded.st.barricades ?? []).length !== 0) fail('a broken barricade stayed up');

  // people climb over; save and resume keep the planks
  const st = createState(424242, 1);
  st.enemies.length = 0;
  st.spawnRadius = 1e5;
  const p = st.players[0];
  p.x = d.x + d.w / 2;
  p.y = d.y + d.h / 2;
  p.mats = { scrap: 2, nails: 2 };
  craft(st, 0, 'board', world);
  st.barricades![0].hp = 77;
  const back = resumeRun(buildRunSave(st)!);
  const kept = back.barricades ?? [];
  if (kept.length !== 1 || kept[0].door !== pick.i || Math.round(kept[0].hp) !== 77 || kept[0].max !== BARRICADE_HP) {
    fail('barricade did not survive save and resume');
  }
  p.x = pick.ox * 0.5 + (d.x + d.w / 2) * 0.5;
  p.y = pick.oy * 0.5 + (d.y + d.h / 2) * 0.5;
  const tx = pick.ix, ty = pick.iy;
  let crossed = false;
  for (let t = 0; t < 60 * 4 && !crossed; t++) {
    settle(st);
    const inp = emptyInput(0);
    const dx = tx - p.x, dy = ty - p.y, m = Math.hypot(dx, dy) || 1;
    inp.mx = dx / m;
    inp.my = dy / m;
    step(st, world, [inp]);
    st.events.length = 0;
    if (Math.hypot(p.x - tx, p.y - ty) < 20) crossed = true;
  }
  if (!crossed) fail('the player could not climb over their own planks');
}

/** Guns lie in rooms, clear of furniture, and are picked up once. */
function floorGunCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const st = createState(424242, 1);
  const world = getWorld(424242);
  const guns = st.floorWeapons ?? [];
  metrics.floorGuns = guns.length;
  if (guns.length < 8) fail(`only ${guns.length} guns placed`);
  if (guns.some((g) => blocked(world, g.x, g.y, 6))) fail('a gun lies inside furniture or a wall');
  const p = st.players[0];
  const g = guns[0];
  if (g) {
    p.x = g.x;
    p.y = g.y;
    const had = p.arsenal.length;
    step(st, world, [emptyInput(0)]);
    if (!g.taken) fail('standing on a gun did not pick it up');
    if (p.arsenal.length !== had + 1 && !p.arsenal.some((w) => w.id === g.weapon)) fail('the picked-up gun is not in the arsenal');
  }
}

/** Auto-attack fires at a zombie in front, not behind, not through walls,
    not on an empty gun, and the knife swings at one in reach. */
function autoCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const world = getWorld(424242);
  const shots = (setup: (st: SimState) => void, aim: number, ticks = 40): number => {
    const st = createState(424242, 1);
    const p = st.players[0];
    p.hp = p.maxHp = 1e9;
    st.spawnRadius = 1e5;
    setup(st);
    let n = 0;
    for (let i = 0; i < ticks; i++) {
      step(st, world, [{ ...emptyInput(aim), auto: true }]);
      for (const e of st.events) if (e.t === 'shot' || e.t === 'melee' || e.t === 'dry') n++;
      st.events.length = 0;
    }
    return n;
  };
  const ahead = (st: SimState, dx: number, dy: number): void => {
    const p = st.players[0];
    const e = spawnEnemy(st, 'shambler', p.x + dx, p.y + dy);
    e.speed = 0;
    e.hp = e.maxHp = 1e6;
  };
  const front = shots((st) => ahead(st, 180, 0), 0);
  const behind = shots((st) => ahead(st, -180, 0), 0);
  const empty = shots((st) => {
    ahead(st, 180, 0);
    const slot = st.players[0].arsenal.find((w) => w.id === 'pistol')!;
    slot.mag = 0;
    slot.reserve = 0;
  }, 0);
  const knife = shots((st) => {
    const p = st.players[0];
    p.cur = p.arsenal.findIndex((w) => w.id === 'knife');
    ahead(st, 40, 0);
  }, 0);
  metrics.autoFront = front;
  metrics.autoBehind = behind;
  if (front < 2) fail(`auto-attack did not fire at a zombie in front (${front})`);
  if (behind !== 0) fail(`auto-attack fired at a zombie behind (${behind})`);
  if (empty !== 0) fail(`auto-attack dry-fired an empty gun (${empty})`);
  if (knife < 1 && st0HasKnife()) fail('auto-attack did not swing the knife at a zombie in reach');
  // never through a wall: put the zombie on the far side of the nearest building wall
  const st = createState(424242, 1);
  const p = st.players[0];
  const wall = world.rects.find((r) => r.kind === 'building' && !r.angle && Math.hypot(r.x + r.w / 2 - p.x, r.y + r.h / 2 - p.y) < 1600 && r.w > 200);
  if (wall) {
    const through = shots((s2) => {
      const q = s2.players[0];
      q.x = wall.x - 60;
      q.y = wall.y + wall.h / 2;
      const e = spawnEnemy(s2, 'shambler', wall.x + 120, q.y);
      e.speed = 0;
      e.hp = 1e6;
    }, 0);
    metrics.autoThroughWall = through;
    if (through !== 0) fail(`auto-attack fired through a wall (${through})`);
  }
}

function st0HasKnife(): boolean {
  return createState(424242, 1).players[0].arsenal.some((w) => w.id === 'knife');
}

/** The co-op wire: packed snapshots come back exactly as before, are much
    smaller, and the blood stream keeps the guest's stains in step. */
function netCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const st = createState(424242, 2);
  const world = getWorld(424242);
  placeSurvivors(st, world);
  for (const p of st.players) p.hp = p.maxHp = 1e9;
  const sender = new DecalSender();
  const receiver = new DecalReceiver();
  let oldBytes = 0;
  let newBytes = 0;
  let worstMissing = 0;
  let worstExtra = 0;
  for (let i = 0; i < 60 * 60; i++) {
    settle(st);
    const p = st.players[0];
    const e = st.enemies[0];
    const inp = { ...emptyInput(e ? Math.atan2(e.y - p.y, e.x - p.x) : 0), auto: true, fire: i % 20 < 4 };
    step(st, world, [inp, emptyInput(0)]);
    st.events.length = 0;
    if (i % 4 !== 0) continue;
    const snap = hostSnapshot(st);
    const plain = unpack(pack({ st: snap })) as { st: SimState };
    // exact round trip of the packing alone
    if (i % 600 === 0) {
      const back = unpackSnapshot((unpack(pack({ st: packSnapshot(snap) })) as { st: unknown }).st);
      if (!isDeepStrictEqual(back, plain.st)) fail(`packed snapshot differs after the round trip at tick ${i}`);
    }
    const out = sender.wire(snap);
    const bytes = pack({ st: out.wire }).byteLength;
    oldBytes += pack({ st: snap }).byteLength;
    newBytes += bytes;
    sender.sent(out);
    const got = receiver.read((unpack(pack({ st: out.wire })) as { st: unknown }).st);
    const key = (d: { x: number; y: number; r: number }): string => `${d.x},${d.y},${d.r}`;
    const have = new Set(got.decals.map(key));
    const want = new Set(snap.decals.map(key));
    let missing = 0;
    for (const k of want) if (!have.has(k)) missing++;
    let extra = 0;
    for (const k of have) if (!want.has(k)) extra++;
    worstMissing = Math.max(worstMissing, missing);
    worstExtra = Math.max(worstExtra, extra);
  }
  metrics.netBytesPct = Math.round((100 * newBytes) / oldBytes);
  metrics.netWorstMissingDecals = worstMissing;
  metrics.netWorstExtraDecals = worstExtra;
  if (worstMissing > 0) fail(`the guest missed ${worstMissing} blood marks`);
  if (newBytes > oldBytes * 0.7) fail(`packed snapshots are only ${metrics.netBytesPct}% smaller`);
}

/** Split up, the guest is sent only what is around it; together, or dead, it gets everything. */
function interestCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const world = getWorld(424242);
  const st = createState(424242, 2);
  const [a, b] = st.players;
  for (const p of st.players) p.hp = p.maxHp = 1e9;
  b.x = a.x + 2600;
  b.y = a.y + 400;
  st.wave = 9;
  const inp = { ...emptyInput(0), fire: true, auto: true };
  for (let i = 0; i < 60 * 60; i++) {
    settle(st);
    step(st, world, [inp, inp]);
    st.events.length = 0;
  }
  const boss = spawnEnemy(st, 'abomination', a.x + 300, a.y);
  boss.boss = true;
  const snap = hostSnapshot(st);
  const d = (q: { x: number; y: number }): number => Math.hypot(q.x - b.x, q.y - b.y);
  const nearIds = st.enemies.filter((e) => d(e) < INTEREST_R).map((e) => e.id).sort();
  const sentIds = new Set(snap.enemies.map((e) => e.id));
  const bad: string[] = [];
  for (const id of nearIds) if (!sentIds.has(id)) bad.push(`near zombie ${id} not sent`);
  for (const e of snap.enemies) if (!e.boss && d(e) >= INTEREST_R) bad.push(`far zombie ${e.id} sent`);
  if (!sentIds.has(boss.id)) bad.push('the boss was not sent');
  if (snap.projectiles.some((q) => d(q) >= INTEREST_R)) bad.push('a far bullet was sent');
  if (snap.players.length !== 2) bad.push('a player was left out');
  // the sent objects are the host's own, field for field
  for (const e of snap.enemies) if (!isDeepStrictEqual(e, st.enemies.find((q) => q.id === e.id))) bad.push(`zombie ${e.id} changed`);
  const all = { ...snap, enemies: st.enemies, projectiles: st.projectiles, grenades: st.grenades, clouds: st.clouds };
  const sentBytes = pack({ st: packSnapshot(snap) }).byteLength;
  const allBytes = pack({ st: packSnapshot(all) }).byteLength;
  metrics.interestEnemiesSent = snap.enemies.length;
  metrics.interestEnemiesTotal = st.enemies.length;
  metrics.interestBytesPct = Math.round((100 * sentBytes) / allBytes);
  if (st.enemies.length < 40) bad.push(`only ${st.enemies.length} zombies: the split is not being tested`);
  if (sentBytes > allBytes * 0.85) bad.push(`split-up snapshot only ${metrics.interestBytesPct}% of the full one`);
  // together: everything near both goes
  b.x = a.x + 200;
  b.y = a.y;
  const together = hostSnapshot(st);
  const missedTogether = st.enemies.filter((e) => d(e) < INTEREST_R && !together.enemies.includes(e)).length;
  if (missedTogether) bad.push(`${missedTogether} near zombies missing with the players together`);
  // a dead guest watches the host: it gets every zombie
  b.alive = false;
  if (hostSnapshot(st).enemies.length !== st.enemies.length) bad.push('a dead guest did not get every zombie');
  b.alive = true;
  for (const m of bad) fail(`interest: ${m}`);
}

/** Sound through a building shell keeps a quarter of its reach; there is no smell. */
function senseCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const world = getWorld(424242);
  const bad: string[] = [];
  // a house, a spot inside it, and open street outside its door side
  const house = world.rects.find((b) => b.interior && b.use === 'house' && !b.angle && b.w > 500)!;
  const ix = house.x + house.w / 2, iy = house.y + house.h / 2;
  const R = 900;
  const setup = (): SimState => {
    const st = createState(424242, 1);
    st.enemies.length = 0;
    st.spawnRadius = 1e5;
    return st;
  };
  // the shot goes off just inside one wall; listeners stand straight out from it
  let src: { x: number; y: number } | null = null;
  let near: { x: number; y: number } | null = null;
  let mid: { x: number; y: number } | null = null;
  for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
    const ex = dx === 0 ? ix : dx < 0 ? house.x : house.x + house.w;
    const ey = dy === 0 ? iy : dy < 0 ? house.y : house.y + house.h;
    const sx = ex - dx * 50, sy = ey - dy * 50;
    const n = { x: ex + dx * 90, y: ey + dy * 90 };
    const m = { x: ex + dx * (R * 0.6), y: ey + dy * (R * 0.6) };
    const free = (q: { x: number; y: number }): boolean => !buildingAt(world, q.x, q.y) && !blocked(world, q.x, q.y, 16);
    if (free(n) && free(m)) { src = { x: sx, y: sy }; near = n; mid = m; break; }
  }
  if (!src || !near || !mid) return fail('sense: no street points around the test house');
  const st = setup();
  const a = spawnEnemy(st, 'shambler', near.x, near.y);
  const b = spawnEnemy(st, 'shambler', mid.x, mid.y);
  const inHouse = house.rooms!.map((r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 }))
    .find((q) => Math.hypot(q.x - ix, q.y - iy) > 120 && !blocked(world, q.x, q.y, 14));
  const c = inHouse ? spawnEnemy(st, 'shambler', inHouse.x, inHouse.y) : null;
  for (const e of st.enemies) e.aware = 0;
  alertNoise(st, src.x, src.y, R, world);
  metrics.soundOutsideNear = a.aware > 0;
  metrics.soundOutsideMid = b.aware > 0;
  if (!(a.aware > 0)) bad.push('a zombie just outside did not hear a shot inside');
  if (b.aware > 0) bad.push(`a zombie ${Math.round(R * 0.6)} px out heard a ${R} px shot through the walls`);
  if (c && !(c.aware > 0)) bad.push('a zombie in the same house did not hear the shot');
  // the same distance with no walls between them carries in full
  const st2 = setup();
  // the same street, no walls between: a shot at the far point reaches the near one
  const e2 = spawnEnemy(st2, 'shambler', near.x, near.y);
  e2.aware = 0;
  alertNoise(st2, mid.x, mid.y, R, world);
  if (!(e2.aware > 0)) bad.push('open-street sound no longer carries');
  // no smell: a zombie 100 px away behind a wall does not know where you are
  const st3 = setup();
  const pl = st3.players[0];
  pl.x = ix;
  pl.y = iy;
  pl.hp = pl.maxHp = 1e9;
  const wall = world.rects.find((r) => r.kind === 'wall' && r.w > 120 && r.h < 30 &&
    r.x < ix + 400 && r.x > ix - 600 && Math.abs(r.y - iy) < 500);
  if (wall) {
    pl.x = wall.x + wall.w / 2;
    pl.y = wall.y - 40;
    const e = spawnEnemy(st3, 'shambler', pl.x, wall.y + wall.h + 40);
    e.aware = 0;
    e.speed = 0;
    for (let i = 0; i < 60; i++) {
      settle(st3);
      step(st3, world, [emptyInput(0)]);
      st3.events.length = 0;
    }
    metrics.smellThroughWall = e.aware > 0.6;
    if (e.aware > 0.6) bad.push('a zombie behind a wall still smelled the player');
  }
  // explosions are heard; walking is silent; running is heard nearby
  const st4 = setup();
  const boom = spawnEnemy(st4, 'shambler', mid.x, mid.y);
  boom.aware = 0;
  explode(st4, mid.x + 900, mid.y, 178, 0, 'frag', -1, false);
  metrics.explosionHeard900 = boom.aware > 0;
  if (!(boom.aware > 0)) bad.push('a frag blast 900 px away was not heard');
  const feet = (sprint: boolean): number => {
    const s5 = setup();
    const pl5 = s5.players[0];
    pl5.hp = pl5.maxHp = 1e9;
    pl5.x = mid.x;
    pl5.y = mid.y;
    const z = spawnEnemy(s5, 'shambler', mid.x, mid.y + (SPRINT_NOISE - 60));
    z.speed = 0;
    // the zombie stands in smoke, so it cannot see: only a noise can wake it
    s5.clouds.push({ id: 999999, kind: 'smoke', x: z.x, y: z.y, r: 90, life: 99, max: 99, dps: 0, seed: 1 } as SimState['clouds'][number]);
    let heard = 0;
    for (let i = 0; i < 90; i++) {
      settle(s5);
      z.aware = 0;
      const inp = { ...emptyInput(0), mx: i % 40 < 20 ? 1 : -1, sprint };
      step(s5, world, [inp]);
      s5.events.length = 0;
      if (z.aware > 0) heard++;
    }
    return heard;
  };
  const walkHeard = feet(false);
  const runHeard = feet(true);
  metrics.footstepsWalk = walkHeard;
  metrics.footstepsRun = runHeard;
  if (runHeard === 0) bad.push('running feet were never heard');
  if (walkHeard !== 0) bad.push(`walking was heard ${walkHeard} times`);
  for (const m of bad) fail(`sense: ${m}`);
}

/** Two guns and a melee weapon: a third gun swaps for the one in hand, the
    old one drops with its rounds, and the use button takes a floor gun. */
function loadoutCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const world = getWorld(424242);
  const st = createState(424242, 1);
  st.enemies.length = 0;
  st.spawnRadius = 1e5;
  const p = st.players[0];
  const bad: string[] = [];
  const guns = (): string[] => p.arsenal.filter((w) => isGun(w.id)).map((w) => w.id);
  giveWeapon(st, p, 'smg', p.x, p.y);
  if (guns().length !== 2) bad.push(`after one pickup: ${guns().join(',')}`);
  // holding the SMG with 7 in the mag, a shotgun replaces it
  const smg = p.arsenal.find((w) => w.id === 'smg')!;
  smg.mag = 7;
  smg.reserve = 33;
  const dropsBefore = (st.floorWeapons ?? []).length;
  giveWeapon(st, p, 'shotgun', p.x, p.y);
  const now = guns();
  metrics.loadoutAfterThird = now.join(',');
  if (now.length !== GUN_SLOTS) bad.push(`carrying ${now.length} guns`);
  if (now.includes('smg') || !now.includes('shotgun') || !now.includes('pistol')) bad.push(`wrong gun replaced: ${now.join(',')}`);
  if (!p.arsenal.some((w) => w.id === 'knife')) bad.push('the knife was dropped');
  if (p.arsenal[p.cur]?.id !== 'shotgun') bad.push('the new gun is not in hand');
  const dropped = (st.floorWeapons ?? []).slice(dropsBefore).find((f) => f.weapon === 'smg');
  if (!dropped || dropped.mag !== 7 || dropped.reserve !== 33) bad.push('the SMG did not drop with its rounds');
  // standing on it with full slots does not take it...
  if (dropped) {
    p.x = dropped.x;
    p.y = dropped.y;
    step(st, world, [emptyInput(0)]);
    st.events.length = 0;
    if (dropped.taken) bad.push('walking onto a gun with full slots took it');
    // ...the use button swaps it back for the shotgun in hand
    step(st, world, [{ ...emptyInput(0), presses: PRESS.medkit }]);
    st.events.length = 0;
    const back = guns();
    if (!dropped.taken || !back.includes('smg') || back.includes('shotgun')) bad.push(`use did not swap: ${back.join(',')}`);
    const smg2 = p.arsenal.find((w) => w.id === 'smg');
    if (smg2 && (smg2.mag !== 7 || smg2.reserve !== 33)) bad.push('the SMG came back without its rounds');
  }
  // an old save with four guns loads with two
  const save = buildRunSave(st)!;
  save.player.arsenal = [
    { id: 'knife', mag: 0, reserve: 0 }, { id: 'pistol', mag: 12, reserve: 40 }, { id: 'smg', mag: 30, reserve: 60 },
    { id: 'shotgun', mag: 6, reserve: 12 }, { id: 'rifle', mag: 5, reserve: 10 }, { id: 'frag', mag: 1, reserve: 1 }
  ];
  const loaded = resumeRun(save).players[0].arsenal.filter((w) => isGun(w.id)).length;
  if (loaded !== GUN_SLOTS) bad.push(`an old save loaded with ${loaded} guns`);
  for (const m of bad) fail(`loadout: ${m}`);
}

/** A crafted molotov breaks where it lands and burns the dead in a pool. */
function molotovCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const world = getWorld(424242);
  const st = createState(424242, 1);
  st.enemies.length = 0;
  st.spawnRadius = 1e5;
  const p = st.players[0];
  p.hp = p.maxHp = 100;
  const bad: string[] = [];
  p.mats = { chem: 2, cloth: 1, scrap: 1 };
  if (!craft(st, 0, 'molotov', world)) bad.push('could not craft a molotov');
  const bottle = p.arsenal.find((w) => w.id === 'molotov');
  if (!bottle || bottle.mag !== 1) bad.push('the molotov is not in the arsenal');
  // find open ground ahead and throw it there
  let aim = 0;
  for (let a = 0; a < 8; a++) {
    const ang = (a / 8) * Math.PI * 2;
    let clear = true;
    for (let d = 30; d <= 260; d += 20) if (blocked(world, p.x + Math.cos(ang) * d, p.y + Math.sin(ang) * d, 12)) clear = false;
    if (clear) { aim = ang; break; }
  }
  const z = spawnEnemy(st, 'shambler', p.x + Math.cos(aim) * 240, p.y + Math.sin(aim) * 240);
  z.speed = 0;
  const hp0 = z.hp;
  p.cur = p.arsenal.findIndex((w) => w.id === 'molotov');
  let fire = false;
  for (let t = 0; t < 60 * 4; t++) {
    settle(st);
    z.speed = 0;
    step(st, world, [{ ...emptyInput(aim), fire: t === 2 }]);
    if (st.events.some((e) => e.t === 'explode' && e.kind === 'molotov')) fire = true;
    st.events.length = 0;
  }
  metrics.molotovBurned = Math.round(hp0 - Math.max(0, z.hp));
  if (!fire) bad.push('the bottle never broke');
  if (!st.clouds.some((c) => c.kind === 'fire') && fire && hp0 - z.hp <= 0) bad.push('no fire pool');
  if (!(hp0 - z.hp > 40)) bad.push(`the zombie took only ${metrics.molotovBurned} from the fire`);
  if (p.hp < 100) bad.push('the thrower was burned from 240 px away');
  for (const m of bad) fail(`molotov: ${m}`);
}

/** Nothing ordinary outruns a running survivor, at any wave, and no zombie
    stands inside a player's body. */
function speedCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const world = getWorld(424242);
  const bad: string[] = [];
  const st0 = createState(424242, 1);
  st0.wave = 30;
  for (const kind of ['shambler', 'runner', 'dog', 'stalker', 'skitter', 'baby'] as const) {
    const e = spawnEnemy(st0, kind, 0, 0);
    if (e.speed >= st0.players[0].speed) bad.push(`${kind} at wave 30 runs ${Math.round(e.speed)}`);
  }
  for (const kind of ['dog', 'baby', 'skitter'] as const) {
    const st = createState(424242, 1);
    st.enemies.length = 0;
    st.spawnRadius = 1e5;
    st.wave = 30;
    const p = st.players[0];
    p.hp = p.maxHp = 1e9;
    const e = spawnEnemy(st, kind, p.x - p.r - 12, p.y);
    e.hp = e.maxHp = 1e9;
    e.aware = 2;
    let inside = 0;
    for (let t = 0; t < 120; t++) {
      step(st, world, [{ ...emptyInput(0), mx: t < 60 ? 1 : -1 }]);
      st.events.length = 0;
      if (Math.hypot(e.x - p.x, e.y - p.y) < p.r + e.r - 4) inside++;
    }
    metrics[`overlap_${kind}`] = inside;
    if (inside > 0) bad.push(`a ${kind} stood inside the player for ${inside} ticks`);
  }
  for (const m of bad) fail(`speed: ${m}`);
}

/** Co-op: a fall is not the end while a partner stands. Standing still beside
    them gets them up; walls, walking, time and a second fall do not help. */
function reviveCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const world = getWorld(424242);
  const bad: string[] = [];
  const idle = (n = 2): PlayerInput[] => Array.from({ length: n }, () => ({ ...emptyInput(0) }));
  const fresh = (players = 2): SimState => {
    const st = createState(424242, players);
    st.enemies.length = 0;
    st.weaponWalls.length = 0;
    st.spawnRadius = 1e5;
    st.spawnTimer = 1e9;
    st.waveT = 1e9;
    return st;
  };
  const run = (st: SimState, secs: number, each?: (t: number) => PlayerInput[]): string[] => {
    const seen: string[] = [];
    for (let t = 0; t < Math.round(secs * 60); t++) {
      st.enemies.length = 0;
      step(st, world, each ? each(t) : idle(st.players.length));
      for (const e of st.events) if (e.t === 'down' || e.t === 'revive' || e.t === 'death' || e.t === 'over') seen.push(e.t);
      st.events.length = 0;
    }
    return seen;
  };
  const floor = (st: SimState, i: number): void => {
    st.players[i].invuln = 0;
    damagePlayer(st, st.players[i], 1e6, st.players[i].x + 5, st.players[i].y, 'shambler');
  };

  // alone, zero health is still the end
  const solo = fresh(1);
  floor(solo, 0);
  if (!solo.over || isDown(solo.players[0])) bad.push('a solo fall did not end the run');

  // a fall, a partner beside, and up again at a share of health
  const st = fresh();
  const [a, b] = st.players;
  a.x = b.x + 30;
  a.y = b.y;
  const remains0 = st.remains.length;
  floor(st, 1);
  if (st.over || !isDown(b)) bad.push('a fall with a partner standing ended it');
  if (st.remains.length !== remains0) bad.push('a survivor who is only down left a body to turn');
  if (!st.events.some((e) => e.t === 'down')) bad.push('no down event');
  st.events.length = 0;
  let seen = run(st, REVIVE_TIME - 0.3);
  if (b.alive) bad.push('up too soon');
  seen = run(st, 0.6);
  metrics.reviveHp = Math.round(b.hp);
  if (!b.alive || !seen.includes('revive')) bad.push('standing beside a partner did not pick them up');
  if (Math.abs(b.hp - b.maxHp * REVIVE_HP) > 1.5) bad.push(`up at ${b.hp} health`);
  if (b.invuln < 1) bad.push('no grace after getting up');

  // the second fall leaves less time
  floor(st, 1);
  if (b.alive) { b.invuln = 0; floor(st, 1); }
  metrics.secondDown = Math.round(b.downT ?? 0);
  if ((b.downT ?? 0) !== DOWN_TIME - DOWN_LESS) bad.push(`second fall leaves ${b.downT}`);

  // walking past does nothing; a hit on the helper costs progress
  const walk = fresh();
  walk.players[0].x = walk.players[1].x + 20;
  walk.players[0].y = walk.players[1].y;
  floor(walk, 1);
  const wb = walk.players[1];
  run(walk, 1.2, (t) => [{ ...emptyInput(0), mx: t % 24 < 12 ? 1 : -1 }, { ...emptyInput(0) }]);
  if ((wb.reviveT ?? 0) > 0.5) bad.push(`walking about gave ${wb.reviveT!.toFixed(2)} s of help`);
  run(walk, 1.2);
  const had = wb.reviveT ?? 0;
  walk.players[0].invuln = 0;
  walk.players[0].hp = 100;
  damagePlayer(walk, walk.players[0], 5, walk.players[0].x + 9, walk.players[0].y, 'shambler');
  if (!((wb.reviveT ?? 0) < had - 0.3)) bad.push('a hit on the helper cost nothing');

  // nobody comes: the time runs out, the body is left, the partner plays on
  const alone = fresh();
  alone.players[0].x = alone.players[1].x + 700;
  floor(alone, 1);
  const rem = alone.remains.length;
  seen = run(alone, DOWN_TIME + 0.5);
  if (!seen.includes('death') || isDown(alone.players[1]) || alone.players[1].alive) bad.push('the time never ran out');
  if (alone.over) bad.push('one death ended a two-player run');
  metrics.bodyLeft = alone.remains.length - rem;

  // both down is the end
  const both = fresh();
  floor(both, 1);
  floor(both, 0);
  if (!both.over || both.players.some((p) => isDown(p))) bad.push('both down did not end the run');

  // not through a wall
  const wall = world.rects.find((r) => r.kind === 'building' && !isRotated(r) && r.w > 200 && r.h > 200);
  if (wall) {
    const far = fresh();
    const [h, d] = far.players;
    h.x = wall.x - 26; h.y = wall.y + wall.h / 2;
    d.x = wall.x + 26; d.y = wall.y + wall.h / 2;
    d.alive = false; d.hp = 0; d.downT = 10;
    if (canReach(world, h, d)) bad.push('picked up through a wall');
  }

  // a lift carries the fallen along on the same clock; a save keeps it
  const lift = fresh();
  floor(lift, 1);
  lift.players[1].downT = 7;
  const up = createHospitalState(424242, 1, lift.players, [{ x: 1120, y: 700 }, { x: 1150, y: 700 }]);
  if (!isDown(up.players[1]) || up.players[1].downT !== 7) bad.push('the lift lost the fallen partner');

  // the horde leaves the fallen alone, and all of it goes for the helper
  const horde = fresh();
  floor(horde, 1);
  horde.players[0].x = horde.players[1].x + 90;
  horde.players[0].hp = horde.players[0].maxHp = 1e6;
  const z = spawnEnemy(horde, 'shambler', horde.players[1].x - 60, horde.players[1].y);
  z.aware = 5;
  z.hp = z.maxHp = 1e6;
  const hp0 = horde.players[0].hp;
  for (let t = 0; t < 360; t++) {
    step(horde, world, idle());
    horde.events.length = 0;
  }
  if (!(horde.players[0].hp < hp0)) bad.push('the zombie by the body never turned on the helper');
  for (const m of bad) fail(`revive: ${m}`);
}

/** Every bought gun has to beat the free pistol at its own job. */
function gunCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  const bad: string[] = [];
  const spec = (id: 'pistol' | 'smg' | 'rifle'): number => {
    const w = WEAPONS[id];
    return (w.mag * w.dmg * w.pellets) / (w.mag * w.cd + w.reload);
  };
  metrics.dpsPistol = Math.round(spec('pistol'));
  metrics.dpsSmg = Math.round(spec('smg'));
  metrics.dpsRifle = Math.round(spec('rifle'));
  if (spec('smg') < spec('pistol') * 1.2) bad.push('the SMG does not out-damage the pistol');
  if (spec('rifle') < spec('smg') * 1.1) bad.push('the rifle does not out-damage the SMG');
  if (WEAPONS.shotgun.pierce < 1) bad.push('buckshot stops in the first body');
  if (WEAPONS.shotgun.dmg * WEAPONS.shotgun.pellets < 130) bad.push('a point-blank shell is weak');
  for (const m of bad) fail(`guns: ${m}`);
}

export function featureAudit(): FeatureReport {
  const failures: string[] = [];
  const metrics: FeatureReport['metrics'] = {};
  const fail = (m: string): void => { failures.push(m); };
  lureCheck(fail, metrics);
  survivorCheck(fail, metrics);
  craftCheck(fail, metrics);
  floorGunCheck(fail, metrics);
  barricadeCheck(fail, metrics);
  interestCheck(fail, metrics);
  senseCheck(fail, metrics);
  loadoutCheck(fail, metrics);
  molotovCheck(fail, metrics);
  speedCheck(fail, metrics);
  reviveCheck(fail, metrics);
  gunCheck(fail, metrics);
  smoothCheck(fail, metrics);
  autoCheck(fail, metrics);
  netCheck(fail, metrics);
  return { ok: failures.length === 0, failures, metrics };
}
