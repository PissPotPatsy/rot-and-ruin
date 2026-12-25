import { CLIMB_SLOW, onBarricade } from './barricade';
import {
  TAU, angDiff, clamp, dist, dist2, lerp, rngNext, rngRange, segCircle, PRESS
} from '../core';
import {
  CRIT_BASE, CRIT_MUL, DODGE_COOLDOWN, DODGE_COST, DODGE_IFRAMES, DODGE_SPEED,
  BALLBAG_BURST, DODGE_TIME, ENEMIES, FLARE_LIFE, FLARE_MAX, FLARE_SPEED, LURE_LIFE, LURE_MAX, PERKS, PLAYER_R, SPRINT_MUL,
  STAMINA_DRAIN, STAMINA_REGEN, STAMINA_WAIT, VICTIM_TURN_DELAY, WEAPONS, WEAPON_ORDER, WORLD_H, WORLD_W, xpFor,
  FIRE_DPS, FIRE_LIFE, FIRE_PLAYER_SHARE, FIRE_R, REVIVE_SETBACK, SKITTER_COVER_T, downLimit
} from './config';
import type {
  FloorWeapon, WeaponSlot, Crate, EnemyState, ExplodeSource, GrenadeKind, ImpactMaterial, PickupKind, PlayerInput, PlayerState, SimState, WeaponId, WeaponWall, World
} from './types';
import { addEvent, getWorld, nextId } from './state';
import { blocked, buildingAt, resolveCircle, roomAt, type RoomAt } from './world';
import { clampInside, localSize } from './geom';
import { clearFloorSpot } from './furniture';
import { spawnEnemy } from './spawn';

/* ============================================================
   derived stats — perks are read, never cached, so a snapshot
   restores the exact same numbers
   ============================================================ */

export interface Derived {
  dmg: number;
  rate: number;
  reload: number;
  mag: number;
  speed: number;
  crit: number;
  critMul: number;
  vamp: number;
  blast: number;
  grit: number;
  pierce: number;
  quiet: number;
  nadeBonus: number;
}

const EMPTY_DERIVED: Derived = {
  dmg: 1, rate: 1, reload: 1, mag: 1, speed: 1,
  crit: CRIT_BASE, critMul: CRIT_MUL, vamp: 0, blast: 1, grit: 0,
  pierce: 0, quiet: 1, nadeBonus: 0
};

export function perkLv(p: PlayerState | undefined, id: string): number {
  return p ? p.perks[id] || 0 : 0;
}

export function derived(p: PlayerState | undefined): Derived {
  if (!p) return EMPTY_DERIVED;
  const k = (id: string): number => p.perks[id] || 0;
  return {
    dmg: 1 + 0.14 * k('dmg'),
    rate: 1 + 0.09 * k('rate'),
    reload: Math.max(0.35, 1 - 0.16 * k('reload')),
    mag: 1 + 0.25 * k('magsize'),
    speed: 1 + 0.07 * k('speed'),
    crit: CRIT_BASE + 0.06 * k('crit'),
    critMul: CRIT_MUL + 0.15 * k('crit'),
    vamp: 3 * k('vamp'),
    blast: 1 + 0.3 * k('blast'),
    grit: 0.08 * k('grit'),
    pierce: k('pierce'),
    quiet: Math.max(0.2, 1 - 0.35 * k('quiet')),
    nadeBonus: k('nades')
  };
}

export function magSize(p: PlayerState, id: WeaponId): number {
  const def = WEAPONS[id];
  if (def.melee || def.thrown) return def.mag;
  return Math.max(1, Math.floor(def.mag * derived(p).mag));
}

/* ============================================================
   player actions
   ============================================================ */

export function switchTo(st: SimState, p: PlayerState, idx: number): void {
  if (idx < 0 || idx >= p.arsenal.length || idx === p.cur) return;
  p.cur = idx;
  p.reloading = 0;
  p.reloadTotal = 0;
  p.fireCd = Math.max(p.fireCd, 0.14);
  p.muzzle = 0;
  addEvent(st, { t: 'switch', player: p.slot });
}

export function switchToId(st: SimState, p: PlayerState, id: WeaponId): void {
  const i = p.arsenal.findIndex((w) => w.id === id);
  if (i >= 0) switchTo(st, p, i);
}

export function startReload(st: SimState, p: PlayerState): void {
  const slot = p.arsenal[p.cur];
  if (!slot) return;
  const def = WEAPONS[slot.id];
  if (def.melee || p.reloading > 0) return;
  const cap = magSize(p, slot.id);
  if (slot.mag >= cap || slot.reserve <= 0) return;
  p.reloadTotal = def.reload * derived(p).reload;
  p.reloading = p.reloadTotal;
  addEvent(st, { t: 'reload', player: p.slot, weapon: slot.id, secs: p.reloadTotal });
}

function finishReload(p: PlayerState): void {
  const slot = p.arsenal[p.cur];
  if (!slot) return;
  const cap = magSize(p, slot.id);
  const take = Math.min(cap - slot.mag, slot.reserve);
  slot.mag += take;
  slot.reserve -= take;
  p.reloading = 0;
  p.reloadTotal = 0;
}

export function meleeSwing(st: SimState, p: PlayerState): void {
  if (p.meleeCd > 0 || p.stamina < 6) return;
  const def = WEAPONS.knife;
  p.meleeCd = def.cd;
  p.meleeT = 0.22;
  p.stamina = Math.max(0, p.stamina - (def.stamina || 8));
  p.staminaWait = STAMINA_WAIT;
  addEvent(st, p.nailBat
    ? { t: 'melee', x: p.x, y: p.y, a: p.angle, heavy: true }
    : { t: 'melee', x: p.x, y: p.y, a: p.angle });
  const d = derived(p);
  // a crafted nail bat: a longer, heavier swing
  const range = (def.range || 52) + (p.nailBat ? 18 : 0);
  const arc = (def.arc || 1) * (p.nailBat ? 1.2 : 1);
  const batMul = p.nailBat ? 1.8 : 1;
  for (const e of [...st.enemies]) {
    const dd = dist(p.x, p.y, e.x, e.y);
    if (dd > range + e.r) continue;
    const a = Math.atan2(e.y - p.y, e.x - p.x);
    if (Math.abs(angDiff(p.angle, a)) > arc * 0.5 + e.r / Math.max(24, dd)) continue;
    const crit = rngNext(st) < 0.24;
    damageEnemy(st, e, def.dmg * d.dmg * batMul * (crit ? 1.9 : 1), crit, Math.cos(a) * 190, Math.sin(a) * 190, p.slot);
  }
}

function throwGrenade(st: SimState, p: PlayerState, kind: GrenadeKind): void {
  const slot = p.arsenal[p.cur];
  const a = p.angle;
  st.grenades.push({
    id: nextId(st), kind,
    x: p.x + Math.cos(a) * 22, y: p.y + Math.sin(a) * 22,
    vx: Math.cos(a) * 560 + p.vx * 0.2, vy: Math.sin(a) * 560 + p.vy * 0.2,
    fuse: 1.05, life: 1.05, spin: 0, owner: p.slot
  });
  slot.mag--;
  p.fireCd += WEAPONS[slot.id].cd;
  p.muzzle = 0.02;
  p.recoil = 0.4;
  addEvent(st, { t: 'shot', x: p.x, y: p.y, a, weapon: slot.id, player: p.slot });
  if (slot.mag <= 0) startReload(st, p);
}

function throwFlare(st: SimState, p: PlayerState): void {
  if (p.flares <= 0 || p.dodgeT > 0) return;
  if (st.flares.filter((f) => !f.lure).length >= FLARE_MAX) return;
  p.flares--;
  const a = p.angle;
  st.flares.push({
    id: nextId(st),
    x: p.x + Math.cos(a) * 20, y: p.y + Math.sin(a) * 20,
    vx: Math.cos(a) * FLARE_SPEED + p.vx * 0.2, vy: Math.sin(a) * FLARE_SPEED + p.vy * 0.2,
    life: FLARE_LIFE, max: FLARE_LIFE, seed: rngNext(st), owner: p.slot
  });
  addEvent(st, { t: 'flare', x: p.x, y: p.y });
}

/** Throw a noisemaker. It flies and bounces like a flare, then beeps. */
function throwLure(st: SimState, p: PlayerState): void {
  if ((p.lures ?? 0) <= 0 || p.dodgeT > 0) return;
  if (st.flares.length >= FLARE_MAX + LURE_MAX) return;
  p.lures = (p.lures ?? 0) - 1;
  const a = p.angle;
  st.flares.push({
    id: nextId(st),
    x: p.x + Math.cos(a) * 20, y: p.y + Math.sin(a) * 20,
    vx: Math.cos(a) * FLARE_SPEED + p.vx * 0.2, vy: Math.sin(a) * FLARE_SPEED + p.vy * 0.2,
    life: LURE_LIFE, max: LURE_LIFE, seed: rngNext(st), owner: p.slot, lure: true
  });
  addEvent(st, { t: 'flare', x: p.x, y: p.y });
}

/** Auto-attack: the survivor fires (or swings) on its own when it faces a
    zombie its weapon can reach, with a clear line to it. Thrown weapons
    never go off on their own, and an empty gun does not dry-fire. */
const AUTO_CONE = 0.3;
const AUTO_GUN_RANGE = 520;
function autoTarget(st: SimState, world: World, p: PlayerState): boolean {
  if (p.fireCd > 0 || p.reloading > 0) return false;
  const slot = p.arsenal[p.cur];
  if (!slot) return false;
  const def = WEAPONS[slot.id];
  if (def.thrown) return false;
  if (!def.melee && slot.mag <= 0) return false;
  if (def.melee && (p.meleeCd > 0 || p.stamina < 6)) return false;
  const range = def.melee
    ? (def.range || 52) + (p.nailBat ? 18 : 0)
    : Math.min(AUTO_GUN_RANGE, def.speed * def.life * 0.85);
  const c = Math.cos(p.angle);
  const s = Math.sin(p.angle);
  for (const e of st.enemies) {
    if (e.hp <= 0) continue;
    const dx = e.x - p.x;
    const dy = e.y - p.y;
    if (Math.abs(dx) > range + e.r || Math.abs(dy) > range + e.r) continue;
    const d = Math.hypot(dx, dy);
    if (d > range + e.r || d < 1) continue;
    // in front: inside the cone, widened by the body's size up close
    const along = (dx * c + dy * s) / d;
    const cone = Math.cos(Math.min(1.2, AUTO_CONE + Math.atan2(e.r, d)));
    if (along < cone) continue;
    if (!def.melee) {
      let clear = true;
      const n = Math.ceil(d / 28);
      for (let i = 1; i < n; i++) {
        const t = i / n;
        if (blocked(world, p.x + dx * t, p.y + dy * t, 2)) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;
    }
    return true;
  }
  return false;
}

/* A thumb is not a mouse. With stick aim, nudge a shot part of the way toward
   the nearest target already inside a narrow cone: enough to forgive a shaky
   stick, never enough to steal a shot taken at something else. Snapping exactly
   onto the target would also flatten weapon spread, hence a bounded pull. */
const ASSIST_CONE = 0.16;
const ASSIST_PULL = 0.55;
const ASSIST_MAX = 0.09;

function assistAim(st: SimState, p: PlayerState, on: boolean): number {
  if (!on) return p.angle;
  let best: number | null = null;
  let bestD = Infinity;
  for (const e of st.enemies) {
    if (e.hp <= 0) continue;
    const d = dist(p.x, p.y, e.x, e.y);
    if (d > 780 || d < 8) continue;
    const a = Math.atan2(e.y - p.y, e.x - p.x);
    if (Math.abs(angDiff(p.angle, a)) > ASSIST_CONE) continue;
    if (d < bestD) {
      bestD = d;
      best = a;
    }
  }
  if (best === null) return p.angle;
  return p.angle + clamp(angDiff(p.angle, best) * ASSIST_PULL, -ASSIST_MAX, ASSIST_MAX);
}

function fireWeapon(st: SimState, p: PlayerState, assist: boolean, world?: World): void {
  // the trigger is held, so the weapon's own cadence has to gate it
  if (p.fireCd > 0) return;
  if (p.reloading > 0) return;
  const slot = p.arsenal[p.cur];
  if (!slot) return;
  const def = WEAPONS[slot.id];
  const d = derived(p);
  if (def.melee) {
    meleeSwing(st, p);
    return;
  }
  if (def.thrown) {
    throwGrenade(st, p, def.thrown);
    return;
  }
  if (slot.mag <= 0) {
    addEvent(st, { t: 'dry' });
    p.fireCd = 0.2;
    startReload(st, p);
    return;
  }
  slot.mag--;
  // add, don't assign: the fraction of a step left over keeps the average
  // cadence exact at any rate bonus, instead of rounding it up to a whole frame
  p.fireCd += def.cd / d.rate;
  p.muzzle = 0.05;
  p.recoil = clamp(def.shake * 0.9, 0.5, 8);
  p.shots += def.pellets;
  const aim = assistAim(st, p, assist);
  addEvent(st, { t: 'shot', x: p.x, y: p.y, a: aim, weapon: slot.id, player: p.slot });

  const spread = def.spread * (1 - 0.06 * perkLv(p, 'rate'));
  for (let i = 0; i < def.pellets; i++) {
    const a = aim + (rngNext(st) - 0.5) * spread * 2;
    const sp = def.speed * (def.pellets > 1 ? rngRange(st, 0.9, 1.07) : 1);
    const bx = p.x + Math.cos(a) * (PLAYER_R + 6);
    const by = p.y + Math.sin(a) * (PLAYER_R + 6);
    st.projectiles.push({
      id: nextId(st), kind: 'bullet',
      x: bx, y: by, px: bx, py: by,
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
      life: def.life * (def.pellets > 1 ? rngRange(st, 0.85, 1.1) : 1),
      dmg: def.dmg * d.dmg,
      pierce: def.pierce + d.pierce,
      hitIds: [], owner: p.slot, r: 3, trail: 0
    });
  }
  alertNoise(st, p.x, p.y, def.noise * d.quiet, world);
  if (slot.mag <= 0) startReload(st, p);
}

/** Sound that has to pass through a building's walls, doors or barricades
    keeps this share of its reach. */
export const SHELL_MUFFLE = 0.25;

/** The town the current step runs in, so every noise can be muffled by walls
    without threading the world through every caller. Set by step(). */
let noiseWorld: World | null = null;
export function setNoiseWorld(world: World | null): void {
  noiseWorld = world;
}

/** How far running footsteps carry; walking makes no sound. */
export const SPRINT_NOISE = 320;
/** Explosions carry this many times their blast radius, up to EXPLOSION_NOISE_MAX. */
const EXPLOSION_NOISE = 8;
const EXPLOSION_NOISE_MAX = 1600;

export function alertNoise(st: SimState, x: number, y: number, radius: number, world: World | null = noiseWorld): void {
  if (radius <= 0) return;
  const r2 = radius * radius;
  // the building the noise starts in, if any; a zombie in another space only
  // hears it through the walls, doors and planks between them
  const home = world ? buildingAt(world, x, y) : null;
  for (const e of st.enemies) {
    const d2 = dist2(e.x, e.y, x, y);
    if (d2 > r2) continue;
    if (world) {
      const there = buildingAt(world, e.x, e.y);
      if (there !== home) {
        // one shell between them, or two (from inside one building into another)
        const keep = home && there ? SHELL_MUFFLE * SHELL_MUFFLE : SHELL_MUFFLE;
        if (d2 > r2 * keep * keep) continue;
      }
    }
    e.aware = Math.min(1.35, e.aware + (e.boss ? 0.6 : 0.85));
    e.lx = x;
    e.ly = y;
  }
}

export function damagePlayer(
  st: SimState, p: PlayerState, amount: number,
  fromX: number, fromY: number, kind: EnemyState['kind'] | null = null
): void {
  if (!p.alive || st.over) return;
  if (p.invuln > 0) return;
  const d = derived(p);
  const dmg = Math.max(1, amount * (1 - d.grit));
  p.hp -= dmg;
  p.damageTaken += dmg;
  p.invuln = 0.32;
  p.hitFlash = 1;
  if (kind) p.lastHit = kind;
  // a hit shakes the hands of whoever is picking a partner up
  for (const q of st.players) {
    if (!q.alive && q.reviveT && q.reviveBy === p.slot) q.reviveT = Math.max(0, q.reviveT - REVIVE_SETBACK);
  }
  const world = getWorld(st.seed);
  // The killing blow knocks the body back. Remember the room it died in so a
  // doorway knockback cannot push it out and skip its dressing and turn record.
  const deathRoom = roomAt(world, p.x, p.y);
  const dx = p.x - fromX;
  const dy = p.y - fromY;
  const dd = Math.hypot(dx, dy) || 1;
  p.x += (dx / dd) * 7;
  p.y += (dy / dd) * 7;
  resolveCircle(world, p);
  addEvent(st, { t: 'hurt', x: p.x, y: p.y, dmg: Math.round(dmg), player: p.slot, source: kind ?? undefined });
  if (p.hp <= 0) {
    p.hp = 0;
    p.alive = false;
    p.dodgeT = 0;
    p.reviveT = 0;
    p.reviveBy = -1;
    if (st.players.some((q) => q.alive)) {
      // a partner is still up: this is a fall, not yet the end
      if (deathRoom && !roomAt(world, p.x, p.y)) {
        // the blow must not leave them half through the doorway they fell by
        const q = clampInside(deathRoom, p.x, p.y, p.r + 2);
        p.x = q.x;
        p.y = q.y;
        resolveCircle(world, p);
      }
      p.downs = (p.downs ?? 0) + 1;
      p.downT = downLimit(p.downs);
      p.reloading = 0;
      p.reloadTotal = 0;
      addEvent(st, { t: 'down', x: p.x, y: p.y, player: p.slot, secs: p.downT });
      return;
    }
    p.downT = 0;
    if (kind) spillVictimAftermath(st, p, world, deathRoom);
    addEvent(st, { t: 'death', x: p.x, y: p.y, player: p.slot });
    if (st.players.every((q) => !q.alive)) {
      // nobody is left to reach a partner already on the ground
      for (const q of st.players) q.downT = 0;
      st.over = true;
      addEvent(st, { t: 'over' });
    }
  }
}

export function healPlayer(st: SimState, p: PlayerState, amount: number): void {
  p.hp = Math.min(p.maxHp, p.hp + amount);
  addEvent(st, { t: 'heal', x: p.x, y: p.y });
}

export function gainXp(st: SimState, p: PlayerState, amount: number): void {
  p.xp += amount;
  let guard = 0;
  while (p.xp >= xpFor(p.level) && guard++ < 30) {
    p.xp -= xpFor(p.level);
    p.level++;
    addEvent(st, { t: 'level', level: p.level, player: p.slot });
    const pool = PERKS.filter((perk) => (p.perks[perk.id] || 0) < perk.max);
    const options: string[] = [];
    for (let i = 0; i < 3 && pool.length > 0; i++) {
      const idx = Math.floor(rngNext(st) * pool.length);
      options.push(pool[idx].id);
      pool.splice(idx, 1);
    }
    if (options.length > 0) {
      st.pending.push({ slot: p.slot, options });
      st.paused = true;
    }
  }
}

export function choosePerk(st: SimState, slot: number, perkId: string): void {
  const pending = st.pending.find((q) => q.slot === slot && q.options.includes(perkId));
  if (!pending) return;
  const p = st.players[slot];
  if (p) {
    p.perks[perkId] = (p.perks[perkId] || 0) + 1;
    if (perkId === 'vitality') {
      p.maxHp += 18;
      if (p.alive) p.hp = Math.min(p.maxHp, p.hp + 18);
    }
    if (perkId === 'stamina') {
      p.staminaMax += 22;
      p.stamina = p.staminaMax;
    }
    if (perkId === 'nades') {
      for (const w of p.arsenal) {
        if (WEAPONS[w.id].thrown) w.reserve = Math.min(WEAPONS[w.id].reserveMax, w.reserve + 2);
      }
    }
  }
  st.pending = st.pending.filter((q) => q !== pending);
  if (st.pending.length === 0) st.paused = false;
}

/* ============================================================
   player step
   ============================================================ */

export function stepPlayer(st: SimState, world: World, p: PlayerState, input: PlayerInput, dt: number): void {
  if (!p.alive) {
    p.vx *= Math.pow(0.001, dt);
    p.vy *= Math.pow(0.001, dt);
    return;
  }
  const d = derived(p);
  const pr = input.presses;

  if (pr & PRESS.dodge) tryDodge(st, p, input);
  if (pr & PRESS.reload) startReload(st, p);
  if (pr & PRESS.melee) meleeSwing(st, p);
  if (pr & PRESS.medkit) {
    const wall = nearestWall(st, p);
    const swap = floorSwapUnder(st, p);
    if (swap) {
      swap.taken = true;
      giveWeapon(st, p, swap.weapon, swap.x, swap.y, swap.mag !== undefined ? { mag: swap.mag, reserve: swap.reserve } : undefined);
    } else if (!wall || !buyWallWeapon(st, p, wall)) {
      if (p.medkits > 0 && p.hp < p.maxHp) {
        p.medkits--;
        healPlayer(st, p, 45);
      }
    }
  }
  if (pr & PRESS.flash) {
    p.flashlight = !p.flashlight;
    addEvent(st, { t: 'flash', on: p.flashlight });
  }
  if (pr & PRESS.flare) throwFlare(st, p);
  if (pr & PRESS.lure) throwLure(st, p);
  if (pr & PRESS.cycle && p.arsenal.length > 1) switchTo(st, p, (p.cur + 1) % p.arsenal.length);
  for (let i = 0; i < 7; i++) {
    if (pr & (PRESS.slot1 << i)) {
      const id = WEAPON_ORDER[i];
      if (id) switchToId(st, p, id);
    }
  }

  p.fireCd = Math.max(p.fireCd - dt, -dt);
  p.muzzle = Math.max(0, p.muzzle - dt);
  p.recoil = lerp(p.recoil, 0, Math.min(1, dt * 14));
  p.invuln = Math.max(0, p.invuln - dt);
  p.hitFlash = Math.max(0, p.hitFlash - dt * 2.4);
  p.meleeT = Math.max(0, p.meleeT - dt);
  p.meleeCd = Math.max(0, p.meleeCd - dt);
  p.dodgeCd = Math.max(0, p.dodgeCd - dt);
  if (p.reloading > 0) {
    p.reloading -= dt;
    if (p.reloading <= 0) {
      finishReload(p);
      addEvent(st, { t: 'reloaded' });
    }
  }

  let mx = input.mx;
  let my = input.my;
  const ml = Math.hypot(mx, my);
  if (ml > 0) {
    mx /= ml;
    my /= ml;
  }
  const wantsSprint = input.sprint && ml > 0.1 && p.stamina > 1;
  const sprinting = wantsSprint && p.dodgeT <= 0;

  if (p.dodgeT > 0) {
    p.dodgeT -= dt;
    const sp = DODGE_SPEED * (0.45 + 0.55 * (p.dodgeT / DODGE_TIME));
    p.vx = Math.cos(p.dodgeDir) * sp;
    p.vy = Math.sin(p.dodgeDir) * sp;
  } else {
    const spd = p.speed * d.speed * (sprinting ? SPRINT_MUL : 1) *
      (st.barricades?.length && onBarricade(st, world, p.x, p.y, 10) ? CLIMB_SLOW : 1);
    // a short ramp: taps stay precise, but a diagonal key change lands in ~0.1s
    const accel = ml > 0 ? 30 : 24;
    p.vx = lerp(p.vx, mx * spd, Math.min(1, dt * accel));
    p.vy = lerp(p.vy, my * spd, Math.min(1, dt * accel));
  }

  if (sprinting) {
    // running feet are heard nearby, a few times a second; walking is silent
    if ((st.tick + p.slot * 9) % 18 === 0 && Math.hypot(p.vx, p.vy) > 60) {
      alertNoise(st, p.x, p.y, SPRINT_NOISE * derived(p).quiet, world);
    }
    p.stamina = Math.max(0, p.stamina - STAMINA_DRAIN * dt);
    p.staminaWait = STAMINA_WAIT;
  } else {
    p.staminaWait = Math.max(0, p.staminaWait - dt);
    if (p.staminaWait <= 0) p.stamina = Math.min(p.staminaMax, p.stamina + STAMINA_REGEN * dt);
  }

  const prevX = p.x;
  const prevY = p.y;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  resolveCircle(world, p);
  if (Math.abs(p.x - prevX) < 0.008) p.vx *= 0.2;
  if (Math.abs(p.y - prevY) < 0.008) p.vy *= 0.2;

  const moved = Math.hypot(p.x - prevX, p.y - prevY);
  if (moved > 0.02) p.walkPhase += moved * 0.078;

  p.angle = input.aim;
  if (input.fire && p.dodgeT <= 0) fireWeapon(st, p, input.assist, world);
  else if (input.auto && p.dodgeT <= 0 && autoTarget(st, world, p)) fireWeapon(st, p, true, world);

  if (p.meleeT > 0.16) {
    p.vx += Math.cos(p.angle) * 26 * dt * 6;
    p.vy += Math.sin(p.angle) * 26 * dt * 6;
  }
}

function tryDodge(st: SimState, p: PlayerState, input: PlayerInput): void {
  if (p.dodgeCd > 0 || p.stamina < DODGE_COST || p.dodgeT > 0) return;
  p.stamina -= DODGE_COST;
  p.staminaWait = STAMINA_WAIT;
  p.dodgeCd = DODGE_COOLDOWN;
  p.dodgeT = DODGE_TIME;
  p.invuln = Math.max(p.invuln, DODGE_IFRAMES);
  const moving = Math.hypot(input.mx, input.my) > 0.2;
  p.dodgeDir = moving ? Math.atan2(input.my, input.mx) : p.angle;
  addEvent(st, { t: 'dodge', x: p.x, y: p.y, a: p.dodgeDir });
}

/* ============================================================
   damage
   ============================================================ */

export function damageEnemy(st: SimState, e: EnemyState, dmg: number, crit: boolean, kx: number, ky: number, owner: number): void {
  if (e.hp <= 0) return;
  e.hp -= dmg;
  e.flash = 0.1;
  e.aware = Math.min(1.4, e.aware + 0.5);
  const kb = (e.boss ? 0.18 : 1) * (14 / Math.max(8, e.r + 6));
  const kl = Math.hypot(kx, ky) || 1;
  e.x += (kx / kl) * kb * 3.2;
  e.y += (ky / kl) * kb * 3.2;
  addEvent(st, { t: 'hit', x: e.x, y: e.y, dmg: Math.round(dmg), crit, target: 'flesh' });
  if (e.hp <= 0) killEnemy(st, e, owner);
}

export function killEnemy(st: SimState, e: EnemyState, owner: number): void {
  e.hp = 0;
  st.kills++;
  const p = st.players[owner];
  if (p) {
    p.kills++;
    const reward = ENEMIES[e.kind].cash;
    p.cash += reward;
    addEvent(st, { t: 'cash', x: e.x, y: e.y - e.r - 12, amount: reward });
    gainXp(st, p, ENEMIES[e.kind].xp);
    if (st.players.length > 1) {
      for (const mate of st.players) {
        if (mate !== p && mate.alive && dist(mate.x, mate.y, e.x, e.y) < 1000) {
          gainXp(st, mate, Math.round(ENEMIES[e.kind].xp * 0.6));
          const share = Math.round(reward * 0.5);
          mate.cash += share;
          if (share > 0) {
            // keep the share above the killer's popup so the two do not cover
            addEvent(st, { t: 'cash', x: mate.x, y: mate.y - 64, amount: share });
          }
        }
      }
    }
    const d = derived(p);
    if (d.vamp > 0) p.hp = Math.min(p.maxHp, p.hp + d.vamp);
  }
  addEvent(st, { t: 'kill', x: e.x, y: e.y, kind: e.kind, boss: e.boss });

  spillKillGore(st, e);

  // a body stays where it fell, for the horde to gather on
  st.remains.push({
    x: e.x, y: e.y, angle: e.angle + ((e.id * 0.6180339887) % 1 - 0.5),
    r: e.r, kind: e.kind, seed: (e.id * 0.3819660113) % 1
  });
  if (st.remains.length > 90) st.remains.shift();

  if (e.kind === 'ballbag') {
    // the sack lets go: a gory burst and a ring of skitters, all at once
    addEvent(st, { t: 'gib', x: e.x, y: e.y, r: e.r, kind: 'ballbag' });
    const target = p && p.alive ? p : st.players.find((q) => q.alive);
    for (let i = 0; i < BALLBAG_BURST; i++) {
      const a = (i / BALLBAG_BURST) * TAU + rngRange(st, -0.11, 0.11);
      // stay inside the behemoth's own open footprint so no skitter starts in a wall
      const rr = e.r * 0.2 + rngRange(st, 2, e.r * 0.3);
      const x = clamp(e.x + Math.cos(a) * rr, 20, WORLD_W - 20);
      const y = clamp(e.y + Math.sin(a) * rr, 20, WORLD_H - 20);
      const s = spawnEnemy(st, 'skitter', x, y);
      s.vx = Math.cos(a) * rngRange(st, 120, 220);
      s.vy = Math.sin(a) * rngRange(st, 120, 220);
      s.aware = 1.4;
      s.ai = 5;
      s.aiT = SKITTER_COVER_T;
      s.abilityCd = 0;
      if (target) {
        s.lx = target.x;
        s.ly = target.y;
      }
    }
    for (let i = 0; i < 8; i++) {
      addDecal(
        st, e.x + rngRange(st, -e.r, e.r), e.y + rngRange(st, -e.r, e.r),
        rngRange(st, 8, 24), 'blood', 0.3
      );
    }
  }

  if (e.kind === 'bloater') explode(st, e.x, e.y, 150, 44, 'frag', owner, true, 1, 'bloater');

  if (e.boss) {
    st.pickups.push({ id: nextId(st), kind: 'medkit', x: e.x, y: e.y, vy: 0, life: 9999, bob: 0, taken: false });
    st.pickups.push({ id: nextId(st), kind: 'flare', x: e.x + 34, y: e.y + 18, vy: 0, life: 9999, bob: 0, taken: false });
    for (let i = 0; i < 3; i++) {
      st.pickups.push({
        id: nextId(st), kind: 'ammo',
        x: e.x + (rngNext(st) - 0.5) * 90, y: e.y + (rngNext(st) - 0.5) * 90,
        vy: 0, life: 9999, bob: rngNext(st) * TAU, taken: false
      });
    }
  } else {
    const r = rngNext(st);
    // the horde grows faster than the crates do, so later waves drop more ammo
    const ammo = Math.min(0.3, 0.14 + st.wave * 0.005);
    if (r < ammo) dropPickup(st, e.x, e.y, 'ammo');
    else if (r < ammo + 0.05) dropPickup(st, e.x, e.y, 'medkit');
    else if (r < ammo + 0.08) dropPickup(st, e.x, e.y, 'grenades');
    else if (r < ammo + 0.1) dropPickup(st, e.x, e.y, 'flare');
  }
  const i = st.enemies.indexOf(e);
  if (i >= 0) st.enemies.splice(i, 1);
}

/* A person the horde killed indoors leaves the same kind of site as a corpse,
   plus real debris. All of it is clamped into the room that contains the kill,
   so a body at a doorway cannot paint the street or the next room. */
export function spillVictimAftermath(
  st: SimState, p: PlayerState, world: World, originRoom: RoomAt | null = null
): void {
  const room = originRoom ?? roomAt(world, p.x, p.y);
  if (!room) return;
  const inside = (x: number, y: number): { x: number; y: number } =>
    clampInside(room, x, y, 12);
  const at = inside(p.x, p.y);
  addDecal(st, at.x, at.y, p.r * 1.4, 'blood', 0.34);
  for (let i = 0; i < 5; i++) {
    const a = rngNext(st) * TAU;
    const d = p.r * (0.8 + rngNext(st) * 1.7);
    const q = inside(at.x + Math.cos(a) * d, at.y + Math.sin(a) * d);
    addDecal(st, q.x, q.y, 4 + rngNext(st) * 10, 'blood', 0.16 + rngNext(st) * 0.14);
  }
  for (let i = 0; i < 3; i++) {
    const a = rngNext(st) * TAU;
    const d = 12 + rngNext(st) * Math.min(40, localSize(room).w * 0.18);
    const q = inside(at.x + Math.cos(a) * d, at.y + Math.sin(a) * d);
    const spot = clearFloorSpot(world, room, q.x, q.y, 12, 8);
    if (!spot.clear) continue;
    st.aftermath.push({
      x: spot.x, y: spot.y,
      kind: i === 0 ? 'debris' : i === 1 ? 'papers' : 'bones',
      seed: rngNext(st),
      angle: rngNext(st) * TAU
    });
  }
  // Identifiable victim property, not generic rubble: a shoe thrown off the
  // foot at the fall and the bag they carried. Feeding drops the rest. Both
  // land on open floor, never inside a table or a wall.
  const drop = (kind: 'shoe' | 'bag', a: number, d: number): void => {
    const q = inside(at.x + Math.cos(a) * d, at.y + Math.sin(a) * d);
    const spot = clearFloorSpot(world, room, q.x, q.y, 12, kind === 'bag' ? 10 : 9);
    if (!spot.clear) return;
    st.aftermath.push({ x: spot.x, y: spot.y, kind, seed: rngNext(st), angle: a + Math.PI / 2 });
  };
  drop('shoe', rngNext(st) * TAU, 16 + rngNext(st) * 20);
  drop('bag', rngNext(st) * TAU, 22 + rngNext(st) * 24);
  if (st.aftermath.length > 120) st.aftermath.splice(0, st.aftermath.length - 120);
  st.remains.push({
    x: at.x, y: at.y, angle: p.angle, r: p.r, kind: 'shambler',
    seed: rngNext(st), source: 'victim', turnT: VICTIM_TURN_DELAY,
    eaten: 0, fromX: at.x, fromY: at.y, spill: 0, debrisN: 0, markN: 0, feedT: 0
  });
  if (st.remains.length > 90) st.remains.shift();
}

/* One kill site: a pool under the body, spatter thrown outward, and the drag
   that took the body away. The extra marks use a local visual-only seed so the
   fight's gameplay RNG does not shift with the new decoration. */
function spillKillGore(st: SimState, e: EnemyState): void {
  addDecal(st, e.x, e.y, e.r * 1.45, 'blood', 0.32);
  let s = (Math.imul(e.id, 2654435761) ^ Math.imul(Math.floor(e.x * 7), 2246822519) ^ Math.imul(Math.floor(e.y * 13), 3266489917)) >>> 0;
  const rand = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const push = (x: number, y: number, r: number, alpha: number, smear: number): void => {
    makeDecalRoom(st);
    st.decals.push({ x, y, r, rot: rand() * TAU, alpha, kind: 'blood', smear });
  };
  const rot = rand() * TAU;
  for (let i = 0; i < 6; i++) {
    const a = rot + (i / 6) * TAU + (rand() - 0.5) * 0.24;
    const d = e.r * (0.95 + rand() * 0.9);
    push(
      e.x + Math.cos(a) * d, e.y + Math.sin(a) * d,
      e.r * (0.2 + rand() * 0.22), 0.18 + rand() * 0.12,
      1 + rand() * 0.8
    );
  }
  const drag = rand() * TAU;
  const len = e.r * (2.2 + rand() * 2.1);
  for (let i = 1; i <= 3; i++) {
    const t = i / 4;
    push(
      e.x + Math.cos(drag) * len * t, e.y + Math.sin(drag) * len * t,
      e.r * (0.22 + rand() * 0.18), 0.14 + rand() * 0.08,
      1.3 + rand() * 0.6
    );
  }
}

/** Make room for one more decal once the floor holds its 320. The seeded
    street blood goes first, oldest first, so the ambient prefix the guest
    rebuilds stays valid. After that the faintest of the oldest runtime marks
    goes, not simply the oldest: a burst of small spatter from a firefight
    used to wipe out a kill's big pool, so a body's blood could vanish while
    the meal was still going. */
export function makeDecalRoom(st: SimState): void {
  if (st.decals.length <= 320) return;
  const amb = st.ambient ?? 0;
  if (amb > 0) {
    st.decals.shift();
    st.ambient = amb - 1;
    return;
  }
  let at = 0;
  let least = Infinity;
  const n = Math.min(st.decals.length, 48);
  for (let i = 0; i < n; i++) {
    const d = st.decals[i];
    const weight = d.r * d.r * d.alpha;
    if (weight < least) {
      least = weight;
      at = i;
    }
  }
  st.decals.splice(at, 1);
}

export function addDecal(st: SimState, x: number, y: number, r: number, kind: 'blood' | 'burn' | 'acid', alpha: number): void {
  makeDecalRoom(st);
  st.decals.push({ x, y, r, rot: rngNext(st) * TAU, alpha, kind });
}

export function dropPickup(st: SimState, x: number, y: number, kind: PickupKind): void {
  st.pickups.push({
    id: nextId(st), kind,
    x: x + (rngNext(st) - 0.5) * 18, y: y + (rngNext(st) - 0.5) * 18,
    vy: 0, life: 55, bob: rngNext(st) * TAU, taken: false
  });
}

export function explode(
  st: SimState, x: number, y: number, radius: number, damage: number,
  kind: GrenadeKind, owner: number, hurtPlayers = true, playerScale = 0.45,
  source?: ExplodeSource
): void {
  addEvent(st, source
    ? { t: 'explode', x, y, r: radius, kind, source }
    : { t: 'explode', x, y, r: radius, kind });
  // a blast is heard far further than it reaches
  alertNoise(st, x, y, Math.min(EXPLOSION_NOISE_MAX, radius * EXPLOSION_NOISE));
  addDecal(st, x, y, radius * 0.34, 'burn', 0.4);
  for (const e of [...st.enemies]) {
    const d2 = dist2(e.x, e.y, x, y);
    if (d2 > (radius + e.r) * (radius + e.r)) continue;
    const falloff = 1 - Math.min(1, Math.sqrt(d2) / (radius + e.r));
    damageEnemy(st, e, damage * (0.35 + 0.65 * falloff), false, (e.x - x) * 2.2, (e.y - y) * 2.2, owner);
  }
  if (hurtPlayers) {
    for (const p of st.players) {
      if (!p.alive) continue;
      const dd = dist(p.x, p.y, x, y);
      if (dd > radius + p.r) continue;
      const falloff = 1 - dd / (radius + p.r);
      damagePlayer(st, p, damage * playerScale * falloff, x, y, null);
    }
  }
  for (const b of [...st.barrels]) {
    if (!b.alive) continue;
    if (dist(b.x, b.y, x, y) < radius * 0.8) {
      b.alive = false;
      explode(st, b.x, b.y, 150, 70, 'frag', owner, true, 0.4, 'barrel');
    }
  }
}

/* ============================================================
   grenades, clouds, projectiles
   ============================================================ */

export function updateGrenades(st: SimState, world: World, dt: number): void {
  for (let i = st.grenades.length - 1; i >= 0; i--) {
    const g = st.grenades[i];
    g.life -= dt;
    g.fuse -= dt;
    g.spin += dt * 11;
    const drag = Math.pow(0.06, dt);
    g.vx *= drag;
    g.vy *= drag;
    g.x += g.vx * dt;
    g.y += g.vy * dt;
    if (blocked(world, g.x, g.y, 4)) {
      g.x -= g.vx * dt;
      g.y -= g.vy * dt;
      g.vx *= -0.32;
      g.vy *= -0.32;
      // a bottle breaks on the first thing it hits
      if (g.kind === 'molotov') g.fuse = 0;
    }
    // ...or on the first zombie it reaches
    if (g.kind === 'molotov' && g.fuse > 0) {
      for (const e of st.enemies) {
        if (e.hp > 0 && Math.abs(e.x - g.x) < e.r + 6 && Math.abs(e.y - g.y) < e.r + 6 && dist(e.x, e.y, g.x, g.y) < e.r + 6) {
          g.fuse = 0;
          break;
        }
      }
    }
    if (g.fuse <= 0) {
      if (g.kind === 'molotov') {
        addCloud(st, 'fire', g.x, g.y, FIRE_R + rngRange(st, -8, 10), FIRE_LIFE);
        addEvent(st, { t: 'explode', x: g.x, y: g.y, r: FIRE_R, kind: 'molotov' });
        // breaking glass and a whoomp of flame carry a fair way
        alertNoise(st, g.x, g.y, 700);
      } else if (g.kind === 'frag') {
        const p = st.players[g.owner];
        const mult = p ? derived(p).blast : 1;
        explode(st, g.x, g.y, 178 * mult, 132 * mult, 'frag', g.owner, true);
      } else {
        addCloud(st, 'smoke', g.x, g.y, 186 + rngRange(st, -14, 22), 6.5);
        addEvent(st, { t: 'explode', x: g.x, y: g.y, r: 120, kind: 'smoke' });
      }
      st.grenades.splice(i, 1);
    }
  }
}

export function updateFlares(st: SimState, world: World, dt: number): void {
  for (let i = st.flares.length - 1; i >= 0; i--) {
    const f = st.flares[i];
    f.life -= dt;
    if (f.life <= 0) {
      st.flares.splice(i, 1);
      continue;
    }
    const drag = Math.pow(0.35, dt);
    f.vx *= drag;
    f.vy *= drag;
    f.x += f.vx * dt;
    f.y += f.vy * dt;
    if (blocked(world, f.x, f.y, 3)) {
      f.x -= f.vx * dt;
      f.y -= f.vy * dt;
      f.vx *= -0.35;
      f.vy *= -0.35;
    }
  }
}

export function addCloud(st: SimState, kind: 'smoke' | 'toxic' | 'fire', x: number, y: number, r: number, life: number): void {
  st.clouds.push({
    id: nextId(st), kind, x, y, r, life, max: life,
    dps: kind === 'toxic' ? 13 : kind === 'fire' ? FIRE_DPS : 0, seed: rngNext(st), sizzleT: 0
  });
  if (st.clouds.length > 24) st.clouds.shift();
}

export function updateClouds(st: SimState, dt: number): void {
  for (let i = st.clouds.length - 1; i >= 0; i--) {
    const c = st.clouds[i];
    c.life -= dt;
    if (c.life <= 0) {
      st.clouds.splice(i, 1);
      continue;
    }
    if (c.kind === 'smoke') continue;
    const fire = c.kind === 'fire';
    let burning = false;
    for (const p of st.players) {
      if (!p.alive) continue;
      if (dist(p.x, p.y, c.x, c.y) < c.r * 0.8) {
        burning = true;
        p.hp = Math.max(0, p.hp - c.dps * (fire ? FIRE_PLAYER_SHARE : 1) * dt);
        p.hitFlash = Math.max(p.hitFlash, 0.35);
        if (p.hp <= 0) {
          // damagePlayer ignores hits during i-frames, so clear them first
          p.hp = 0;
          p.invuln = 0;
          damagePlayer(st, p, 1, c.x, c.y, null);
        }
      }
    }
    for (let j = st.enemies.length - 1; j >= 0; j--) {
      const e = st.enemies[j];
      if (dist(e.x, e.y, c.x, c.y) < c.r * 0.8) {
        burning = true;
        e.hp -= c.dps * (fire ? 1 : 0.5) * dt;
        if (e.hp <= 0) killEnemy(st, e, 0);
      }
    }
    c.sizzleT = Math.max(0, (c.sizzleT ?? 0) - dt);
    if (burning && c.sizzleT <= 0 && !fire) {
      c.sizzleT = 0.45;
      addEvent(st, { t: 'acid', x: c.x, y: c.y, impact: 'cloud' });
    }
  }
}

export function impactMaterial(world: World, x: number, y: number): ImpactMaterial {
  for (const r of world.rects) {
    if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) continue;
    if (r.kind === 'car' || r.kind === 'container' || r.kind === 'dumpster' ||
      r.kind === 'locker' || r.kind === 'fridge' || r.kind === 'stove' ||
      r.kind === 'washer' || r.kind === 'sink' || r.kind === 'bathtub' ||
      r.kind === 'bin' || r.kind === 'monitor' || r.kind === 'scanner' ||
      r.kind === 'screen' || r.kind === 'elevator') return 'metal';
    if (r.kind === 'building') {
      // Only the hospital entrance is glazed. Every other building door
      // is wood, even when it faces the street on the same side.
      const door = r.door;
      if (r.tag === 'hospital' && door && door.side === 2 &&
        x >= door.x && x <= door.x + door.w &&
        y >= r.y + r.h - 12 && y <= r.y + r.h + 2) return 'glass';
      // a skylight is glass too, but only a point inside it; the brick and
      // board around it is not. The old test made every hit on a building
      // with one window sound and paint as shattered glass.
      for (const d of r.detail) {
        if (!d.glass) continue;
        if (x < d.x || x > d.x + d.w || y < d.y || y > d.y + d.h) continue;
        return 'glass';
      }
      return 'wood';
    }
    return 'wood';
  }
  return 'wood';
}

export function updateProjectiles(st: SimState, world: World, dt: number): void {
  for (let i = st.projectiles.length - 1; i >= 0; i--) {
    const b = st.projectiles[i];
    b.px = b.x;
    b.py = b.y;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.life -= dt;
    b.trail += dt;
    let dead = b.life <= 0;
    // the path's box rejects most of a full horde before the segment test;
    // a circle outside it can never be within the segment's radius
    const minX = Math.min(b.px, b.x);
    const maxX = Math.max(b.px, b.x);
    const minY = Math.min(b.py, b.y);
    const maxY = Math.max(b.py, b.y);

    if (!dead && b.kind === 'bullet') {
      for (let j = st.enemies.length - 1; j >= 0; j--) {
        const e = st.enemies[j];
        if (e.hp <= 0 || b.hitIds.includes(e.id)) continue;
        const er = e.r + b.r;
        if (e.x + er < minX || e.x - er > maxX || e.y + er < minY || e.y - er > maxY) continue;
        if (!segCircle(b.px, b.py, b.x, b.y, e.x, e.y, er)) continue;
        b.hitIds.push(e.id);
        const p = st.players[b.owner];
        const crit = p ? rngNext(st) < derived(p).crit : false;
        const mul = crit ? (p ? derived(p).critMul : CRIT_MUL) : 1;
        if (p) p.hits++;
        damageEnemy(st, e, b.dmg * mul, crit, b.vx, b.vy, b.owner);
        b.dmg *= 0.82;
        if (b.pierce-- <= 0) {
          dead = true;
          break;
        }
      }
    }

    if (!dead && b.kind === 'acid') {
      for (const p of st.players) {
        if (!p.alive) continue;
        const pr = p.r + b.r;
        if (p.x + pr < minX || p.x - pr > maxX || p.y + pr < minY || p.y - pr > maxY) continue;
        if (!segCircle(b.px, b.py, b.x, b.y, p.x, p.y, pr)) continue;
        addEvent(st, { t: 'acid', x: b.x, y: b.y, impact: 'glob' });
        damagePlayer(st, p, b.dmg, b.x, b.y, 'spitter');
        addCloud(st, 'toxic', b.x, b.y, 74, 5.5);
        dead = true;
        break;
      }
    }

    if (!dead) {
      for (const br of st.barrels) {
        if (!br.alive) continue;
        if (br.x + 14 < minX || br.x - 14 > maxX || br.y + 14 < minY || br.y - 14 > maxY) continue;
        if (!segCircle(b.px, b.py, b.x, b.y, br.x, br.y, 14)) continue;
        addEvent(st, { t: 'hit', x: br.x, y: br.y, dmg: 0, crit: false, target: 'metal' });
        br.hp -= b.dmg;
        if (br.hp <= 0) {
          br.alive = false;
          explode(st, br.x, br.y, 165, 84, 'frag', b.owner, true, 0.45, 'barrel');
        }
        if (b.kind === 'bullet') dead = true;
        break;
      }
    }

    if (!dead && blocked(world, b.x, b.y, 2)) {
      dead = true;
      if (b.kind === 'bullet') {
        addEvent(st, { t: 'hit', x: b.x, y: b.y, dmg: 0, crit: false,
          target: impactMaterial(world, b.x, b.y) });
      }
      if (b.kind === 'acid') {
        addEvent(st, { t: 'acid', x: b.x, y: b.y, impact: 'wall' });
        addCloud(st, 'toxic', b.x, b.y, 60, 4);
      }
    }
    if (dead) st.projectiles.splice(i, 1);
  }
}

/* ============================================================
   crates, pickups, weapons
   ============================================================ */

export function addAmmo(p: PlayerState, multiplier = 1): boolean {
  let gained = false;
  const bonus = derived(p).nadeBonus;
  for (const w of p.arsenal) {
    const def = WEAPONS[w.id];
    if (def.melee) continue;
    const box = Math.round(def.box * multiplier) + (def.thrown ? bonus : 0);
    if (w.reserve < def.reserveMax) {
      w.reserve = Math.min(def.reserveMax, w.reserve + Math.max(1, box));
      gained = true;
    }
  }
  return gained;
}

/** A survivor carries a melee weapon, this many guns, and their throwables. */
export const GUN_SLOTS = 2;

export function isGun(id: WeaponId): boolean {
  const def = WEAPONS[id];
  return !def.melee && !def.thrown;
}

/** The gun a new one would replace, or null when it fits (a free slot, or one
    already carried, which only adds ammo). The gun in hand goes; holding the
    knife or a throwable, the first gun goes. */
export function swapTarget(p: PlayerState, id: WeaponId): WeaponSlot | null {
  if (!isGun(id) || hasWeapon(p, id)) return null;
  const guns = p.arsenal.filter((w) => isGun(w.id));
  if (guns.length < GUN_SLOTS) return null;
  const held = p.arsenal[p.cur];
  return held && isGun(held.id) ? held : guns[0];
}

export function giveWeapon(
  st: SimState, p: PlayerState, id: WeaponId, x: number, y: number, rounds?: { mag?: number; reserve?: number }
): void {
  const def = WEAPONS[id];
  const owned = p.arsenal.find((w) => w.id === id);
  if (owned) {
    owned.reserve = Math.min(def.reserveMax, owned.reserve + (rounds ? (rounds.mag ?? 0) + (rounds.reserve ?? 0) : def.box * 2));
    addEvent(st, { t: 'pickup', x, y, kind: 'ammo' });
    return;
  }
  const out = swapTarget(p, id);
  if (out) {
    // the old gun goes down at your feet with what is left in it
    p.arsenal.splice(p.arsenal.indexOf(out), 1);
    p.cur = Math.min(p.cur, p.arsenal.length - 1);
    p.reloading = 0;
    p.reloadTotal = 0;
    (st.floorWeapons ??= []).push({
      id: nextId(st), x: p.x, y: p.y + 10, angle: p.angle + 0.6, weapon: out.id, taken: false,
      mag: out.mag, reserve: out.reserve
    });
  }
  p.arsenal.push({
    id,
    mag: rounds?.mag ?? magSize(p, id),
    reserve: Math.min(def.reserveMax, rounds?.reserve ?? def.box * 2)
  });
  // keep the order knife, guns, throwables so the switch button cycles sensibly
  p.arsenal.sort((a, b) => slotRank(a.id) - slotRank(b.id));
  p.cur = -1;
  switchToId(st, p, id);
  addEvent(st, { t: 'pickup', x, y, kind: 'weapon' });
}

function slotRank(id: WeaponId): number {
  const def = WEAPONS[id];
  return def.melee ? 0 : def.thrown ? 2 : 1;
}

/** A gun on the floor under the player that needs the use button to swap. */
export function floorSwapUnder(st: SimState, p: PlayerState): FloorWeapon | null {
  for (const f of st.floorWeapons ?? []) {
    if (f.taken || dist(p.x, p.y, f.x, f.y) > 30) continue;
    if (swapTarget(p, f.weapon)) return f;
  }
  return null;
}

export function hasWeapon(p: PlayerState, id: WeaponId): boolean {
  return p.arsenal.some((w) => w.id === id);
}

/** The nearest unsold wall display within reach, if any. */
export function nearestWall(st: SimState, p: PlayerState, range = 70): WeaponWall | null {
  let best: WeaponWall | null = null;
  let bestD = range;
  for (const w of st.weaponWalls) {
    if (w.sold) continue;
    const d = dist(p.x, p.y, w.x, w.y);
    if (d < bestD) {
      bestD = d;
      best = w;
    }
  }
  return best;
}

/** Pay for a wall weapon. Returns false when it is sold or the player is short. */
export function buyWallWeapon(st: SimState, p: PlayerState, w: WeaponWall): boolean {
  if (w.sold || p.cash < w.price) return false;
  if (w.stock === 'ammo') {
    // a shelf restocks: pay only when the box actually fits in the bag
    if (!addAmmo(p)) return false;
    p.cash -= w.price;
    addEvent(st, { t: 'pickup', x: w.x, y: w.y, kind: 'ammo' });
    return true;
  }
  if (w.stock === 'lure') {
    if ((p.lures ?? 0) >= LURE_MAX) return false;
    p.cash -= w.price;
    p.lures = (p.lures ?? 0) + 1;
    addEvent(st, { t: 'pickup', x: w.x, y: w.y, kind: 'flare' });
    return true;
  }
  p.cash -= w.price;
  w.sold = true;
  giveWeapon(st, p, w.weapon, w.x, w.y);
  return true;
}

export function openCrate(st: SimState, p: PlayerState, c: Crate): void {
  if (c.taken) return;
  c.taken = true;
  addEvent(st, { t: 'crate', x: c.x, y: c.y, kind: c.kind });
  if (c.kind === 'ammo') {
    addAmmo(p);
    addEvent(st, { t: 'pickup', x: c.x, y: c.y, kind: 'ammo' });
  } else if (c.kind === 'medkit') {
    p.medkits = Math.min(5, p.medkits + 1);
    addEvent(st, { t: 'pickup', x: c.x, y: c.y, kind: 'medkit' });
  } else if (c.kind === 'flare') {
    p.flares = Math.min(FLARE_MAX, p.flares + 2);
    // a signal crate packs a noisemaker with the flares
    p.lures = Math.min(LURE_MAX, (p.lures ?? 0) + 1);
    addEvent(st, { t: 'pickup', x: c.x, y: c.y, kind: 'flare' });
  } else {
    for (const w of p.arsenal) {
      const def = WEAPONS[w.id];
      if (def.thrown) w.reserve = Math.min(def.reserveMax, w.reserve + def.box);
    }
    if (!hasWeapon(p, 'frag')) p.arsenal.push({ id: 'frag', mag: 2, reserve: 2 });
    addEvent(st, { t: 'pickup', x: c.x, y: c.y, kind: 'grenades' });
  }
}

export function updatePickups(st: SimState, dt: number): void {
  for (const p of st.players) {
    if (!p.alive) continue;
    for (const c of st.crates) {
      if (c.taken) continue;
      if (dist(p.x, p.y, c.x, c.y) < 32) openCrate(st, p, c);
    }
    // a gun on the floor is yours when you step on it
    for (const f of st.floorWeapons ?? []) {
      if (f.taken || dist(p.x, p.y, f.x, f.y) > 30) continue;
      // both gun slots full: it waits for the use button (floorSwapUnder)
      if (swapTarget(p, f.weapon)) continue;
      f.taken = true;
      giveWeapon(st, p, f.weapon, f.x, f.y, f.mag !== undefined ? { mag: f.mag, reserve: f.reserve } : undefined);
    }
  }
  for (let i = st.pickups.length - 1; i >= 0; i--) {
    const k = st.pickups[i];
    k.life -= dt;
    k.bob += dt * 4;
    if (k.life <= 0) {
      st.pickups.splice(i, 1);
      continue;
    }
    let absorb = false;
    for (const p of st.players) {
      if (!p.alive) continue;
      const dd = dist(p.x, p.y, k.x, k.y);
      if (dd < 116 && dd > 2) {
        const pull = Math.min(dd, 420 * dt);
        k.x += ((p.x - k.x) / dd) * pull;
        k.y += ((p.y - k.y) / dd) * pull;
      }
      if (dd < p.r + 22) {
        if (k.kind === 'ammo') {
          if (!addAmmo(p, 0.5)) continue;
        } else if (k.kind === 'medkit') {
          if (p.medkits >= 5) continue;
          p.medkits++;
        } else if (k.kind === 'flare') {
          if (p.flares >= FLARE_MAX) continue;
          p.flares++;
        } else {
          let any = false;
          for (const w of p.arsenal) {
            if (!WEAPONS[w.id].thrown) continue;
            w.reserve = Math.min(WEAPONS[w.id].reserveMax, w.reserve + 1);
            any = true;
          }
          if (!any) p.arsenal.push({ id: 'frag', mag: 1, reserve: 1 });
        }
        absorb = true;
        addEvent(st, { t: 'pickup', x: k.x, y: k.y, kind: k.kind });
        break;
      }
    }
    if (absorb) st.pickups.splice(i, 1);
  }
}

