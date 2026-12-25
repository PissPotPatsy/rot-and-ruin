import { TAU, dist, mulberry32, rngNext } from '../core';
import { VICTIM_TURN_DELAY, WEAPONS } from './config';
import { clearFloorSpot } from './furniture';
import { addDecal, alertNoise, spillVictimAftermath } from './act';
import { blocked, flowDir, resolveCircle, roomAt } from './world';
import { spawnEnemy } from './spawn';
import { MAX_ENEMIES } from './config';
import type { EnemyState, PlayerState, SimEvent, SimState, Survivor, WeaponId, World } from './types';

/* state.ts places the survivors, so this module keeps its own copies of the
   two tiny state helpers instead of importing state.ts back. */
function nextId(st: SimState): number {
  return st.nextId++;
}
function addEvent(st: SimState, e: SimEvent): void {
  if (st.events.length < 400) st.events.push(e);
}

/* ============================================================
   survivors — other people still alive in town. Each starts
   holed up in a building, shooting whatever comes for it.
   Reach one and it joins you: it follows, keeps its distance,
   and shoots what it can see, and its kills pay you. The dead
   hunt survivors as they hunt you, and a survivor that dies
   rises like anyone else.
   ============================================================ */

const NAMES = ['MARA', 'DEV', 'OKSANA', 'LEON', 'TESS', 'RUIZ', 'JUNE', 'BECK', 'NIA', 'HOLT'];
const GUNS: WeaponId[] = ['pistol', 'pistol', 'smg', 'shotgun', 'rifle'];
/** survivors on the map at the start of a street run */
const COUNT = 5;
/** close enough to talk them into coming along */
const RECRUIT = 84;
/** the most survivors one run can have following */
const MAX_FOLLOW = 3;
const SIGHT = 440;
const R = 14;

/** Per gun: seconds between shots and the share of a player's damage. */
const FIRE: Partial<Record<WeaponId, { cd: number; dmg: number }>> = {
  pistol: { cd: 0.5, dmg: 0.75 },
  // the players' SMG and shotgun hit harder now; a follower's share does not
  smg: { cd: 0.14, dmg: 0.7 * 13 / 18 },
  shotgun: { cd: 1.0, dmg: 0.7 * 14 / 18 },
  rifle: { cd: 1.1, dmg: 0.8 }
};

/** Put the run's holdouts in rooms around town, from a private generator. */
export function placeSurvivors(st: SimState, world: World): void {
  const rand = mulberry32((st.seed ^ 0x5017a1) >>> 0);
  const list: Survivor[] = (st.survivors = []);
  if (world.style === 'hospital' || world.style === 'walkin') return;
  const homes = world.rects.filter((b) =>
    b.kind === 'building' && b.interior && b.rooms && b.rooms.length > 0);
  const cx = world.w / 2;
  const cy = world.h / 2;
  // not on top of the start, not all in one corner
  const far = homes.filter((b) => dist(b.x + b.w / 2, b.y + b.h / 2, cx, cy) > 700);
  const used = new Set<number>();
  for (let i = 0; i < COUNT && far.length > used.size; i++) {
    let pick = Math.floor(rand() * far.length);
    while (used.has(pick)) pick = (pick + 1) % far.length;
    used.add(pick);
    const b = far[pick];
    const rooms = b.rooms!.filter((r) => r.style !== 'bath' && r.style !== 'stairwell');
    const room = rooms[Math.floor(rand() * rooms.length)] ?? b.rooms![0];
    const spot = clearFloorSpot(world, room, room.x + room.w / 2, room.y + room.h / 2, 20, R + 2);
    if (!spot.clear) continue;
    list.push({
      id: nextId(st),
      name: NAMES[Math.floor(rand() * NAMES.length)],
      x: spot.x, y: spot.y, vx: 0, vy: 0, r: R,
      angle: rand() * TAU,
      hp: 90, maxHp: 90,
      weapon: GUNS[Math.floor(rand() * GUNS.length)],
      fireCd: rand(),
      leader: -1,
      homeX: spot.x, homeY: spot.y,
      alive: true,
      walkPhase: 0, recoil: 0, invuln: 0, dodgeT: 0, dodgeDir: 0, meleeT: 0,
      arsenal: [], cur: 0,
      look: Math.floor(rand() * 4)
    });
    const s = list[list.length - 1];
    s.arsenal.push({ id: s.weapon, mag: 0, reserve: 0 });
    // the dead already have the place surrounded
    siege(st, world, s, 4);
  }
}

/** Zombies closing on a holdout from outside its walls. */
function siege(st: SimState, world: World, s: Survivor, n: number): void {
  for (let k = 0; k < n && st.enemies.length < MAX_ENEMIES; k++) {
    for (let tries = 0; tries < 12; tries++) {
      const a = rngNext(st) * TAU;
      const d = 260 + rngNext(st) * 220;
      const x = s.x + Math.cos(a) * d;
      const y = s.y + Math.sin(a) * d;
      if (x < 60 || y < 60 || x > world.w - 60 || y > world.h - 60) continue;
      if (blocked(world, x, y, 18)) continue;
      const e = spawnEnemy(st, rngNext(st) < 0.8 ? 'shambler' : 'runner', x, y);
      e.aware = 0.5;
      e.lx = s.x;
      e.ly = s.y;
      break;
    }
  }
}

/** Seconds between fresh zombies at a holdout a player is near enough to hear. */
const SIEGE_EVERY = 28;

/** Is the straight line between two points clear of the coarse solid grid? */
function clearLine(world: World, ax: number, ay: number, bx: number, by: number): boolean {
  const steps = Math.ceil(dist(ax, ay, bx, by) / 40);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (blocked(world, ax + (bx - ax) * t, ay + (by - ay) * t, 2)) return false;
  }
  return true;
}

/** Hurt a survivor. The horde calls this; the body turns if it dies. */
export function hurtSurvivor(st: SimState, world: World, s: Survivor, amount: number, fx: number, fy: number): void {
  if (!s.alive || s.invuln > 0) return;
  s.hp -= amount;
  s.invuln = 0.3;
  const dx = s.x - fx;
  const dy = s.y - fy;
  const d = Math.hypot(dx, dy) || 1;
  s.x += (dx / d) * 6;
  s.y += (dy / d) * 6;
  resolveCircle(world, s);
  addDecal(st, s.x, s.y, 6, 'blood', 0.22);
  addEvent(st, { t: 'hit', x: s.x, y: s.y, dmg: Math.round(amount), crit: false, target: 'flesh' });
  if (s.hp > 0) return;
  s.hp = 0;
  s.alive = false;
  addEvent(st, { t: 'kill', x: s.x, y: s.y, kind: 'shambler', boss: false });
  const room = roomAt(world, s.x, s.y);
  if (room) spillVictimAftermath(st, s as unknown as PlayerState, world, room);
  else addDecal(st, s.x, s.y, s.r * 1.5, 'blood', 0.34);
  st.remains.push({
    x: s.x, y: s.y, angle: s.angle, r: s.r, kind: 'shambler',
    seed: rngNext(st), source: 'victim', turnT: VICTIM_TURN_DELAY,
    eaten: 0, fromX: s.x, fromY: s.y, spill: 0, debrisN: 0, markN: 0, feedT: 0
  });
  if (st.remains.length > 90) st.remains.shift();
}

/** The living survivor nearest a point, within range. */
export function nearestSurvivor(st: SimState, x: number, y: number, range: number): Survivor | null {
  let best: Survivor | null = null;
  let bd = range;
  for (const s of st.survivors ?? []) {
    if (!s.alive) continue;
    const d = dist(x, y, s.x, s.y);
    if (d < bd) {
      bd = d;
      best = s;
    }
  }
  return best;
}

export function updateSurvivors(st: SimState, world: World, dt: number): void {
  const list = st.survivors;
  if (!list || list.length === 0) return;
  let following = 0;
  for (const s of list) if (s.alive && s.leader >= 0) following++;

  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s.alive) continue;
    s.invuln = Math.max(0, s.invuln - dt);
    s.fireCd = Math.max(0, s.fireCd - dt);
    s.recoil = Math.max(0, s.recoil - dt * 6);

    // a leader who is gone leaves its follower to hold where it stands
    // (a leader who is only down may get up again: stay with them)
    if (s.leader >= 0 && !st.players[s.leader]?.alive && !((st.players[s.leader]?.downT ?? 0) > 0)) {
      s.leader = -1;
      s.homeX = s.x;
      s.homeY = s.y;
    }

    // a holdout that a player is close enough to hear stays under pressure
    if (s.leader < 0) {
      s.siegeT = (s.siegeT ?? SIEGE_EVERY * 0.5) - dt;
      if (s.siegeT <= 0) {
        s.siegeT = SIEGE_EVERY;
        if (st.players.some((p) => p.alive && dist(p.x, p.y, s.x, s.y) < 1700)) siege(st, world, s, 2);
      }
    }

    // a holdout joins the first survivor who reaches it
    if (s.leader < 0 && following < MAX_FOLLOW) {
      for (const p of st.players) {
        if (!p.alive || dist(p.x, p.y, s.x, s.y) > RECRUIT) continue;
        s.leader = p.slot;
        following++;
        addEvent(st, { t: 'heal', x: s.x, y: s.y });
        break;
      }
    }

    /* ---- shooting: the nearest enemy it can see ---- */
    let target: EnemyState | null = null;
    let td = SIGHT;
    for (const e of st.enemies) {
      if (e.hp <= 0) continue;
      const d = dist(s.x, s.y, e.x, e.y);
      if (d >= td) continue;
      if (!clearLine(world, s.x, s.y, e.x, e.y)) continue;
      td = d;
      target = e;
    }

    /* ---- moving ---- */
    let gx = s.homeX;
    let gy = s.homeY;
    let speed = 150;
    let useFlow: Uint8Array | null = null;
    if (s.leader >= 0) {
      const p = st.players[s.leader];
      // each follower keeps its own spot behind and to one side of the leader
      const slot = list.filter((q) => q.alive && q.leader === s.leader).indexOf(s);
      const back = p.angle + Math.PI + (slot - 1) * 0.75;
      gx = p.x + Math.cos(back) * 62;
      gy = p.y + Math.sin(back) * 62;
      speed = dist(s.x, s.y, p.x, p.y) > 260 ? 250 : 200;
      useFlow = s.leader === st.flowTarget ? st.flow
        : s.leader === st.flow2Target && st.flow2 ? st.flow2 : null;
    }
    // too close to a biter: give ground, still facing it
    if (target && td < 70) {
      gx = s.x - (target.x - s.x);
      gy = s.y - (target.y - s.y);
      speed = 170;
    }
    let dx = gx - s.x;
    let dy = gy - s.y;
    const gd = Math.hypot(dx, dy);
    if (gd > 18) {
      // far from the leader, walk the same path the horde uses to reach them
      if (useFlow && gd > 140) {
        const f = flowDir(world, useFlow, s.x, s.y);
        if (f) {
          dx = f.x;
          dy = f.y;
        }
      }
      const l = Math.hypot(dx, dy) || 1;
      const want = Math.min(speed, gd * 4);
      s.vx += ((dx / l) * want - s.vx) * Math.min(1, dt * 10);
      s.vy += ((dy / l) * want - s.vy) * Math.min(1, dt * 10);
    } else {
      s.vx *= Math.pow(0.002, dt);
      s.vy *= Math.pow(0.002, dt);
      // settled: stop for good instead of creeping a hair every tick
      if (Math.abs(s.vx) < 2 && Math.abs(s.vy) < 2) {
        s.vx = 0;
        s.vy = 0;
      }
    }
    const px = s.x;
    const py = s.y;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    // survivors and players do not stack
    for (const p of st.players) {
      if (!p.alive) continue;
      const d = dist(s.x, s.y, p.x, p.y);
      const min = s.r + p.r;
      if (d < min && d > 0.01) {
        s.x += ((s.x - p.x) / d) * (min - d);
        s.y += ((s.y - p.y) / d) * (min - d);
      }
    }
    for (let j = 0; j < list.length; j++) {
      const o = list[j];
      if (j === i || !o.alive) continue;
      const d = dist(s.x, s.y, o.x, o.y);
      if (d < s.r * 2 && d > 0.01) {
        s.x += ((s.x - o.x) / d) * (s.r * 2 - d) * 0.5;
        s.y += ((s.y - o.y) / d) * (s.r * 2 - d) * 0.5;
      }
    }
    // one wall query, and only for a body that actually moved this tick
    if (s.x !== px || s.y !== py) resolveCircle(world, s);
    const moved = Math.hypot(s.x - px, s.y - py);
    if (moved > 0.02) s.walkPhase += moved * 0.078;

    /* ---- facing and firing ---- */
    if (target) {
      const a = Math.atan2(target.y - s.y, target.x - s.x);
      s.angle = a;
      if (s.fireCd <= 0) fire(st, s, a, world);
    } else if (moved > 0.3) {
      s.angle = Math.atan2(s.vy, s.vx);
    }
  }
}

function fire(st: SimState, s: Survivor, a: number, world: World): void {
  const def = WEAPONS[s.weapon];
  const f = FIRE[s.weapon] ?? FIRE.pistol!;
  s.fireCd = f.cd * (0.85 + rngNext(st) * 0.3);
  s.recoil = 1;
  const pellets = Math.max(1, s.weapon === 'shotgun' ? 5 : def.pellets);
  // a holdout's kills are its own; a follower's kills pay the one it follows
  const owner = s.leader >= 0 ? s.leader : 99;
  for (let k = 0; k < pellets; k++) {
    const aa = a + (rngNext(st) - 0.5) * (def.spread * 2 + 0.05);
    st.projectiles.push({
      id: nextId(st), kind: 'bullet',
      x: s.x + Math.cos(aa) * 20, y: s.y + Math.sin(aa) * 20,
      px: s.x, py: s.y,
      vx: Math.cos(aa) * def.speed, vy: Math.sin(aa) * def.speed,
      life: def.life, dmg: def.dmg * f.dmg, pierce: s.weapon === 'shotgun' ? 0 : def.pierce, hitIds: [], owner, r: 3, trail: 0
    });
  }
  addEvent(st, { t: 'shot', x: s.x, y: s.y, a, weapon: s.weapon, player: -1, npc: true });
  // their shots carry too: that is how you find them, and how the horde does
  alertNoise(st, s.x, s.y, 480, world);
}


/** Followers go where their leader goes: a floor change moves them out of
    one state and into the next, standing on open floor beside the leader. */
export function carryFollowers(from: SimState, to: SimState, world: World): void {
  const list = from.survivors;
  if (!list || list.length === 0) return;
  const going = list.filter((s) => s.alive && s.leader >= 0 && to.players[s.leader]);
  if (going.length === 0) return;
  from.survivors = list.filter((s) => !going.includes(s));
  const dest = (to.survivors ??= []);
  going.forEach((s, i) => {
    const p = to.players[s.leader];
    let x = p.x;
    let y = p.y;
    for (let k = 0; k < 16; k++) {
      const a = p.angle + Math.PI + (i - 1) * 0.8 + k * 0.7;
      const d = 40 + (k % 4) * 14;
      const tx = p.x + Math.cos(a) * d;
      const ty = p.y + Math.sin(a) * d;
      if (!blocked(world, tx, ty, s.r + 2)) {
        x = tx;
        y = ty;
        break;
      }
    }
    s.x = x;
    s.y = y;
    s.vx = 0;
    s.vy = 0;
    s.homeX = x;
    s.homeY = y;
    dest.push(s);
  });
}
