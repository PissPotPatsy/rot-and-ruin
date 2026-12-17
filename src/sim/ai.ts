import { TAU, clamp, dist, dist2, rngNext, rngRange } from '../core';
import { ENEMIES, ENEMY_KINDS, FEED_ENTER, LURE_IGNORE, LURE_RADIUS, MAX_ENEMIES, SKITTER_COVER_T, SKITTER_FLANK_T, TURN_RISE, WAVE_DUR, WAVE_MODIFIERS, flashlightPower } from './config';
import type { EnemyKind, EnemyState, PlayerState, SimState, WallMark, World, WorldRect } from './types';
import { addDecal, damagePlayer, explode, makeDecalRoom } from './act';
import { spawnEnemy } from './spawn';
import { addEvent, nextId } from './state';
import { ENEMY_AI } from './lifecycle';
import { perf } from './perf';
import { hurtSurvivor, nearestSurvivor } from './survivors';
import { blocked, blockedIn, flowDir, nearbyObstacles, resolveCircle, resolveCircleIn, roomAt, type RoomAt } from './world';
import { clampInside, cornersOf, frameGap, insideRect, isRotated, trigOf } from './geom';
import { clearFloorSpot, clothingSurface, placeGarment } from './furniture';

/* ============================================================
   helpers
   ============================================================ */

/** True inside a room's own frame with a margin; AABB rooms keep the old strict test. */
function roomContains(room: RoomAt, x: number, y: number, margin: number): boolean {
  if (!isRotated(room)) {
    return x > room.x + margin && x < room.x + room.w - margin &&
      y > room.y + margin && y < room.y + room.h - margin;
  }
  return insideRect(room, x, y, margin);
}

/** A piece wholly inside a room's own frame. */
function rectInRoom(q: WorldRect, room: RoomAt, tol = 2): boolean {
  if (!isRotated(room)) {
    return q.x >= room.x - tol && q.x + q.w <= room.x + room.w + tol &&
      q.y >= room.y - tol && q.y + q.h <= room.y + room.h + tol;
  }
  return cornersOf(q).every((p) => insideRect(room, p.x, p.y, -tol));
}


function inSmoke(st: SimState, x: number, y: number, pad = 0): boolean {
  for (const c of st.clouds) {
    if (c.kind !== 'smoke') continue;
    if (dist(x, y, c.x, c.y) < c.r * 0.92 + pad) return true;
  }
  return false;
}

/** Steering angles tried, in order, when the way ahead is solid. */
const AVOID_OFFSETS = [0.7, -0.7, 1.35, -1.35, 2.1, -2.1];
/** One obstacle query per steering candidate set; blockedIn still tests each
    exact shape, so this is the same answer without seven grid walks. */
export const STEER_NEAR: number[] = [];
/** The reference steering mode rebuilds this list, then resolves against the
    whole world. Only the differential audit sets reference=true. */
const REFERENCE_NEAR: number[] = [];

/** The field the current enemy's chase follows. updateEnemies sets it per
    enemy, so a co-op body chasing player two walks player two's field. Null
    means the main field (direct callers such as the audit); NO_FLOW means
    there is no field for this target, so steer chases directly. */
const NO_FLOW = new Uint8Array(0);
let steerFlow: Uint8Array | null = null;

/** Output of the last separation() call. This runs for every enemy every
    step, so it writes two scalars instead of returning a fresh object. */
let sepX = 0;
let sepY = 0;

function separation(e: EnemyState, grid: Map<number, EnemyState[]>, cell: number): void {
  let sx = 0;
  let sy = 0;
  const gx = Math.floor(e.x / cell);
  const gy = Math.floor(e.y / cell);
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const arr = grid.get((gx + ox) * 4096 + (gy + oy));
      if (!arr) continue;
      for (const o of arr) {
        if (perf.enabled) perf.neighborChecks++;
        if (o === e) continue;
        const dx = e.x - o.x;
        const dy = e.y - o.y;
        const min = (e.r + o.r) * 0.92;
        const d2 = dx * dx + dy * dy;
        if (d2 > min * min || d2 < 0.0001) continue;
        const d = Math.sqrt(d2);
        const w = 1 - d / min;
        sx += (dx / d) * w;
        sy += (dy / d) * w;
      }
    }
  }
  sepX = sx;
  sepY = sy;
}

/** One grid, cleared and refilled each step: the cell lists keep their
    capacity instead of allocating a map and one array per cell per step. */
const ENEMY_GRID = new Map<number, EnemyState[]>();
/** Build the per-step neighbor grid. The differential audit calls this too,
    so it drives the same separation set as production steering. */
export function buildEnemyGrid(st: SimState, cell = 128): Map<number, EnemyState[]> {
  if (perf.enabled) perf.gridBuilds++;
  for (const arr of ENEMY_GRID.values()) arr.length = 0;
  for (const e of st.enemies) {
    const k = Math.floor(e.x / cell) * 4096 + Math.floor(e.y / cell);
    const arr = ENEMY_GRID.get(k);
    if (arr) arr.push(e);
    else ENEMY_GRID.set(k, [e]);
  }
  return ENEMY_GRID;
}

/** A step can add and remove enemies while it walks them, so it walks the
    list as it was at the start, in one buffer that is reused every step. */
const ENEMY_SNAPSHOT: EnemyState[] = [];
function snapshotEnemies(st: SimState): EnemyState[] {
  if (perf.enabled) perf.snapshots++;
  ENEMY_SNAPSHOT.length = 0;
  for (const e of st.enemies) ENEMY_SNAPSHOT.push(e);
  return ENEMY_SNAPSHOT;
}

/* ============================================================
   perception — dark streets, and a flashlight that gives you away
   ============================================================ */

function hasLos(world: World, e: EnemyState, p: PlayerState): boolean {
  if (perf.enabled) perf.losCalls++;
  const steps = Math.ceil(dist(e.x, e.y, p.x, p.y) / 76);
  if (perf.enabled) perf.losSteps += Math.max(0, steps - 1);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = e.x + (p.x - e.x) * t;
    const y = e.y + (p.y - e.y) * t;
    const cx = clamp(Math.floor(x / world.cell), 0, world.cols - 1);
    const cy = clamp(Math.floor(y / world.cell), 0, world.rows - 1);
    if (world.solid[cy * world.cols + cx]) return false;
  }
  return true;
}

/** A bite only lands if the straight line to the player is clear of walls and cars. */
function clearBite(world: World, e: EnemyState, p: PlayerState): boolean {
  if (perf.enabled) perf.biteRays++;
  const steps = Math.max(2, Math.ceil(dist(e.x, e.y, p.x, p.y) / 12));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (blocked(world, e.x + (p.x - e.x) * t, e.y + (p.y - e.y) * t, 5)) return false;
  }
  return true;
}

/** A body is only food when the zombie can reach it without a wall between. */
function clearFeed(world: World, e: EnemyState, x: number, y: number): boolean {
  if (perf.enabled) perf.feedRays++;
  const steps = Math.max(2, Math.ceil(dist(e.x, e.y, x, y) / 12));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (blocked(world, e.x + (x - e.x) * t, e.y + (y - e.y) * t, 4)) return false;
  }
  return true;
}

/** How many of the nearest free bodies a zombie ray-tests per tick. A walled
    or taken meal must not hide a free one, but a corpse-strewn street must not
    cost one ray per body per zombie: four keeps the ray count bounded. */
const MEAL_SCAN = 4;
const MEAL_NEAR: SimState['remains'][number][] = [];
const MEAL_D2: number[] = [];

/** The nearest reachable body this zombie may claim. Bodies owned by another
    feeder are skipped up front; only the nearest few unclaimed ones get a
    clearFeed ray, in distance order, and the first reachable one wins. */
function nearestMeal(
  st: SimState, world: World, e: EnemyState, reach: number
): SimState['remains'][number] | null {
  MEAL_NEAR.length = 0;
  MEAL_D2.length = 0;
  const r2 = reach * reach;
  for (const m of st.remains) {
    if (m.feeder !== undefined && m.feeder !== e.id) continue;
    const d2 = dist2(e.x, e.y, m.x, m.y);
    if (d2 >= r2) continue;
    let n = MEAL_NEAR.length;
    if (n === MEAL_SCAN && d2 >= MEAL_D2[MEAL_SCAN - 1]) continue;
    let at = n === MEAL_SCAN ? MEAL_SCAN - 1 : n;
    while (at > 0 && MEAL_D2[at - 1] > d2) {
      MEAL_NEAR[at] = MEAL_NEAR[at - 1];
      MEAL_D2[at] = MEAL_D2[at - 1];
      at--;
    }
    MEAL_NEAR[at] = m;
    MEAL_D2[at] = d2;
    if (n < MEAL_SCAN) {
      MEAL_NEAR.length = n + 1;
      MEAL_D2.length = n + 1;
    }
  }
  for (let i = 0; i < MEAL_NEAR.length; i++) {
    const m = MEAL_NEAR[i];
    if (clearFeed(world, e, m.x, m.y)) return m;
  }
  return null;
}

/** The nearest beeping noisemaker in earshot. */
function nearestLure(st: SimState, x: number, y: number): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bd = LURE_RADIUS * LURE_RADIUS;
  for (const f of st.flares) {
    if (!f.lure || f.life <= 0) continue;
    const d2 = dist2(x, y, f.x, f.y);
    if (d2 < bd) {
      bd = d2;
      best = f;
    }
  }
  return best;
}

/** How far a screamer's scream rouses the others (was 1200). */
const SCREAM_REACH = 600;

function sense(st: SimState, world: World, e: EnemyState, p: PlayerState, d: number): boolean {
  if (perf.enabled) perf.senseCalls++;
  if (!p.alive) return false;
  // no smell: a zombie only knows where you are by sight, by sound, or by
  // touching you (a body that bumps into you does not lose you in smoke)
  if (d < e.r + p.r + 10) return true;
  if (inSmoke(st, e.x, e.y, e.r)) return e.boss && d < 220;
  if (inSmoke(st, p.x, p.y)) return false;
  // a beam that daylight washes out cannot give the player away either
  const torch = p.flashlight ? flashlightPower(st.darkness) : 0;
  const sight = (e.kind === 'stalker' ? 660 : e.kind === 'spitter' ? 580 : e.kind === 'skitter' ? 760
    : e.kind === 'dog' ? 640 : e.kind === 'baby' ? 470 : 500) *
    (1 - st.darkness * 0.52) * (0.82 + 0.48 * torch) *
    (e.kind === 'screamer' ? 1.3 : 1);
  if (d > sight) return false;
  return hasLos(world, e, p);
}

/* ============================================================
   steering
   ============================================================ */

/** Steering for one enemy. The differential audit passes reference=true to
    run the same steering code with a post-move world query instead of the
    shared obstacle snapshot. Production omits it. */
export function steer(
  st: SimState, world: World, e: EnemyState, tx: number, ty: number, dt: number,
  speedMul: number, grid: Map<number, EnemyState[]>, useFlow: boolean, reference = false
): void {
  if (perf.enabled) perf.steerCalls++;
  let dx = tx - e.x;
  let dy = ty - e.y;
  const dl = Math.hypot(dx, dy) || 1;
  dx /= dl;
  dy /= dl;

  if (useFlow && steerFlow !== NO_FLOW) {
    const f = flowDir(world, steerFlow ?? st.flow, e.x, e.y);
    if (f) {
      dx = f.x;
      dy = f.y;
    }
  }

  separation(e, grid, 128);
  let vx = dx + sepX * (e.boss ? 1.7 : 1.1);
  let vy = dy + sepY * (e.boss ? 1.7 : 1.1);
  const vl = Math.hypot(vx, vy) || 1;
  vx /= vl;
  vy /= vl;

  const look = 22 + e.r;
  const heading = Math.atan2(vy, vx);
  // One obstacle query covers both the look-ahead and the post-move push-out.
  // The old code queried here and again inside resolveCircle(). Both modes
  // resolve through resolveCircleIn()'s canonical shape-id order, so the
  // differential compares obstacle snapshots, not two push orders.
  const near = steeringObstacles(world, e, reference ? REFERENCE_NEAR : STEER_NEAR);
  if (blockedIn(world, near, e.x + Math.cos(heading) * look, e.y + Math.sin(heading) * look, e.r * 0.9)) {
    let found = false;
    for (const off of AVOID_OFFSETS) {
      const a = heading + off;
      if (!blockedIn(world, near, e.x + Math.cos(a) * look, e.y + Math.sin(a) * look, e.r * 0.9)) {
        vx = Math.cos(a);
        vy = Math.sin(a);
        found = true;
        break;
      }
    }
    if (!found) {
      vx *= -0.4;
      vy *= -0.4;
    }
  }

  const speed = e.speed * speedMul * (1 + e.buff * 0.25);
  const accel = e.boss ? 4 : 9;
  e.vx += (vx * speed - e.vx) * Math.min(1, dt * accel);
  e.vy += (vy * speed - e.vy) * Math.min(1, dt * accel);
  // Production uses the snapshot; reference resolves against the world after
  // the move. Both modes run this same steering code.
  steerCollisionStep(world, e, dt, reference ? null : near);
  e.angle = Math.atan2(e.vy, e.vx);
  e.bob += dt * (1.1 + e.speed * 0.012);
}

/** The padded obstacle window production steering uses for look-ahead and
    push-out. */
function steeringObstacles(
  world: World, e: { x: number; y: number; r: number }, out: number[]
): number[] {
  return nearbyObstacles(world, e.x, e.y, 22 + e.r + 60, out);
}

/** Move one enemy, then resolve its circle through the shared snapshot list.
    A null list resolves through the whole world instead. */
function steerCollisionStep(
  world: World,
  e: { x: number; y: number; r: number; vx: number; vy: number },
  dt: number,
  list: readonly number[] | null
): void {
  e.x += e.vx * dt;
  e.y += e.vy * dt;
  if (list) resolveCircleIn(world, e, list);
  else resolveCircle(world, e);
}

function facePlayer(e: EnemyState, p: PlayerState, dt: number, rate = 10): void {
  const a = Math.atan2(p.y - e.y, p.x - e.x);
  let d = a - e.angle;
  d = ((d + Math.PI) % TAU + TAU) % TAU - Math.PI;
  e.angle += d * Math.min(1, dt * rate);
}

function contact(st: SimState, e: EnemyState, p: PlayerState, dmgMul = 1, cd = 0.9): void {
  if (e.atkCd > 0) return;
  e.atkCd = cd;
  addEvent(st, { t: 'attack', x: e.x, y: e.y, kind: e.kind });
  damagePlayer(st, p, e.dmg * dmgMul, e.x, e.y, e.kind);
}

/** Obstacle ids for skitterCover(): kept apart from the shared query list
    because the cover loop calls blocked(), which would overwrite it. */
export const COVER_NEAR: number[] = [];

/* Cover on the far side of a building, car or container; a skitter runs there
   first, then breaks for a point on the player's flank. */
function skitterCover(world: World, e: EnemyState, p: PlayerState): { x: number; y: number } | null {
  if (perf.enabled) perf.coverCalls++;
  // a private buffer: the loop calls blocked(), which reuses the shared one
  const near = nearbyObstacles(world, e.x, e.y, 460, COVER_NEAR);
  let best: { x: number; y: number; d: number } | null = null;
  for (const i of near) {
    if (i >= world.rects.length) continue;
    const r = world.rects[i];
    if (r.kind !== 'building' && r.kind !== 'car' && r.kind !== 'container') continue;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    let dx = cx - p.x;
    let dy = cy - p.y;
    const dl = Math.hypot(dx, dy) || 1;
    dx /= dl;
    dy /= dl;
    const reach = Math.hypot(r.w, r.h) * 0.5 + e.r + 18;
    const x = clamp(cx + dx * reach, 20, world.w - 20);
    const y = clamp(cy + dy * reach, 20, world.h - 20);
    if (blocked(world, x, y, e.r + 2)) continue;
    if (dist(p.x, p.y, x, y) < 80) continue;
    const d = dist(e.x, e.y, x, y);
    if (!best || d < best.d) best = { x, y, d };
  }
  return best ? { x: best.x, y: best.y } : null;
}

function skitterFlank(world: World, e: EnemyState, p: PlayerState, side: number): { x: number; y: number } {
  const a = Math.atan2(p.y - e.y, p.x - e.x) + side * 1.15;
  const d = 120 + (e.id % 3) * 25;
  const point = (aa: number): { x: number; y: number } => ({
    x: clamp(p.x + Math.cos(aa) * d, 20, world.w - 20),
    y: clamp(p.y + Math.sin(aa) * d, 20, world.h - 20)
  });
  let t = point(a);
  if (blocked(world, t.x, t.y, e.r + 2)) {
    // try the other shoulder before giving up on a side approach
    t = point(a - side * 2.3);
  }
  if (blocked(world, t.x, t.y, e.r + 2)) {
    // last resort: hold the side it came from, never stand on the player
    const back = Math.atan2(e.y - p.y, e.x - p.x);
    t = {
      x: clamp(p.x + Math.cos(back) * 90, 20, world.w - 20),
      y: clamp(p.y + Math.sin(back) * 90, 20, world.h - 20)
    };
  }
  return t;
}

/* ============================================================
   the horde
   ============================================================ */

/** A zombie this far from every living player thinks every LOD_EVERY steps
    instead of every step, with that many steps' worth of time at once. It is
    well off every screen, so the coarser steps are never seen; it goes back to
    full rate as soon as it comes within range. Bosses always run at full rate. */
const LOD_R = 1600;
const LOD_EVERY = 4;

export function updateEnemies(st: SimState, world: World, stepDt: number): void {
  const grid = buildEnemyGrid(st);
  const lodR2 = LOD_R * LOD_R;

  for (const e of snapshotEnemies(st)) {
    if (e.hp <= 0) continue;
    let dt = stepDt;
    if (!e.boss) {
      let near = Infinity;
      for (const q of st.players) {
        if (!q.alive) continue;
        const d2 = (q.x - e.x) * (q.x - e.x) + (q.y - e.y) * (q.y - e.y);
        if (d2 < near) near = d2;
      }
      if (near > lodR2) {
        if ((st.tick + e.id) % LOD_EVERY !== 0) continue;
        dt = stepDt * LOD_EVERY;
      }
    }
    e.flash = Math.max(0, e.flash - dt);
    e.atkCd = Math.max(0, e.atkCd - dt);
    e.abilityCd = Math.max(0, e.abilityCd - dt);
    e.buff = Math.max(0, e.buff - dt);
    e.aiT = Math.max(0, e.aiT - dt);

    // a victim rises in place, then joins the chase
    if (e.ai === ENEMY_AI.turn) {
      e.vx *= 0.82;
      e.vy *= 0.82;
      if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
      continue;
    }

    let p: PlayerState | null = null;
    let d = Infinity;
    let pi = -1;
    for (let qi = 0; qi < st.players.length; qi++) {
      const q = st.players[qi];
      if (!q.alive) continue;
      const dd = dist(e.x, e.y, q.x, q.y);
      if (dd < d) {
        d = dd;
        p = q;
        pi = qi;
      }
    }
    steerFlow = pi === st.flowTarget ? st.flow
      : pi >= 0 && pi === st.flow2Target && st.flow2 ? st.flow2 : NO_FLOW;

    // A beeping noisemaker beats everything but a survivor already in reach:
    // the body drops a windup, a meal or a chase and goes to the noise, then
    // mills around it until the beeping stops. Bosses are not fooled.
    if (!e.boss && d > LURE_IGNORE && st.flares.length > 0) {
      const lure = nearestLure(st, e.x, e.y);
      if (lure) {
        e.aware = Math.min(e.aware, 0.55);
        e.blind = 1;
        e.lx = lure.x;
        e.ly = lure.y;
        if (e.ai !== ENEMY_AI.chase) {
          e.ai = ENEMY_AI.chase;
          e.aiT = 0;
        }
        const ld = dist(e.x, e.y, lure.x, lure.y);
        if (ld > 40) {
          steer(st, world, e, lure.x, lure.y, dt, ld > 220 ? 1.05 : 0.7, grid, false);
        } else {
          const a = (e.id * 2.39996) + st.time * 0.9;
          steer(st, world, e, lure.x + Math.cos(a) * 30, lure.y + Math.sin(a) * 30, dt, 0.3, grid, false);
        }
        continue;
      }
    }
    if (!p) {
      e.ai = ENEMY_AI.wander;
      steer(st, world, e, e.x + Math.cos(e.wander) * 200, e.y + Math.sin(e.wander) * 200, dt, 0.35, grid, false);
      continue;
    }

    // another survivor nearer than any player is the meal the body goes for
    if (st.survivors && st.survivors.length > 0) {
      const sv = nearestSurvivor(st, e.x, e.y, Math.min(d, 380));
      if (sv) {
        e.aware = Math.max(e.aware, 0.7);
        e.lx = sv.x;
        e.ly = sv.y;
        if (e.ai !== ENEMY_AI.chase) {
          e.ai = ENEMY_AI.chase;
          e.aiT = 0;
        }
        steer(st, world, e, sv.x, sv.y, dt, 1, grid, false);
        if (dist(e.x, e.y, sv.x, sv.y) < e.r + sv.r + 6 && e.atkCd <= 0) {
          e.atkCd = 0.9;
          addEvent(st, { t: 'attack', x: e.x, y: e.y, kind: e.kind });
          hurtSurvivor(st, world, sv, e.dmg * (e.boss ? 1 : 0.8), e.x, e.y);
        }
        continue;
      }
    }

    if (sense(st, world, e, p, d)) {
      e.aware = Math.min(1.4, e.aware + dt * (e.boss ? 3 : 2.2));
      e.lx = p.x;
      e.ly = p.y;
    } else {
      e.aware = Math.max(0, e.aware - dt * 0.42);
    }
    const hunting = e.aware > 0.6;
    e.blind = hunting ? 0 : 1;

    // A survivor who crosses the awareness line is seen before it is chased.
    if (hunting && (e.ai === ENEMY_AI.wander || e.ai === ENEMY_AI.feed)) {
      e.ai = ENEMY_AI.detect;
      e.aiT = 0.18;
    }
    if (e.ai === ENEMY_AI.detect) {
      if (!hunting) {
        e.ai = ENEMY_AI.wander;
      } else {
        facePlayer(e, p, dt, 14);
        e.vx *= 0.7;
        e.vy *= 0.7;
        if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
        continue;
      }
    }

    /* a quiet street: stop at a body and feed instead of wandering.
       Only the plain biters feed: a spitter or a screamer must keep its
       ability cooldown for the attack, not spend it on a meal. */
    const canFeed = e.kind === 'shambler' || e.kind === 'runner' ||
      e.kind === 'dog' || e.kind === 'baby';
    if (!hunting && d > 360 && canFeed && st.remains.length > 0) {
      const meal = nearestMeal(st, world, e, 300);
      if (meal) {
        const md = dist(e.x, e.y, meal.x, meal.y);
        if (md > 24) {
          steer(st, world, e, meal.x, meal.y, dt, 0.52, grid, false);
        } else {
          e.vx *= 0.86;
          e.vy *= 0.86;
          const a = Math.atan2(meal.y - e.y, meal.x - e.x);
          let turn = a - e.angle;
          turn = ((turn + Math.PI) % TAU + TAU) % TAU - Math.PI;
          e.angle += turn * Math.min(1, dt * 3);
          e.bob += dt * 1.5;
          // Latch the first-bite timer once: the renderer reads aiT as the
          // lunge that decays into the chew, so it must not be renewed.
          if (e.ai !== ENEMY_AI.feed) {
            e.ai = ENEMY_AI.feed;
            e.aiT = FEED_ENTER;
          }
          // The loop and its one-shot accents are owned by updateFeeding, so
          // every bite is tied to real consumption and can be stopped.
        }
        continue;
      }
    }
    if (e.ai === ENEMY_AI.feed) e.ai = ENEMY_AI.wander;

    // Nothing to chase: a dead lead (it reached the last place it heard or
    // saw someone, or that place is just where it rose) used to leave the
    // body standing on that spot for the rest of the run. Now it ambles,
    // and the living pull it: the nearer the survivors and the later the
    // wave, the more often a new heading points their way. It still has to
    // see, hear or smell them before it charges.
    const leadGone = Math.abs(e.lx - e.x) < 36 && Math.abs(e.ly - e.y) < 36;
    if (!hunting && !e.boss && (d > 1500 || leadGone)) {
      if (e.ai !== ENEMY_AI.wander) {
        // just lost the trail: turn about and look before moving on
        e.ai = ENEMY_AI.wander;
        e.wander = e.angle + rngRange(st, -2.4, 2.4);
      }
      if (rngNext(st) < dt * 0.4) {
        const pull = d > 1500 ? 0.12 : Math.min(0.7, 0.3 + st.wave * 0.04);
        if (rngNext(st) < pull) {
          e.wander = Math.atan2(p.y - e.y, p.x - e.x) + rngRange(st, -0.9, 0.9);
        } else {
          e.wander += rngRange(st, -1.6, 1.6);
        }
      }
      steer(st, world, e, e.x + Math.cos(e.wander) * 220, e.y + Math.sin(e.wander) * 220, dt, 0.42, grid, false);
      // the lead is spent: carry it along, or the body steps back to the old
      // spot next tick and dithers on its edge
      e.lx = e.x;
      e.ly = e.y;
      continue;
    }

    const tx = hunting ? p.x : e.lx;
    const ty = hunting ? p.y : e.ly;
    // the flow field is the only route through a door or around a car; use it
    // for every chase that is not already in contact range
    const far = d > 90;

    switch (e.kind) {
      case 'shambler':
        steer(st, world, e, tx, ty, dt, 1, grid, hunting && far);
        if (d < e.r + p.r + 6) contact(st, e, p, 1, 1.0);
        break;

      case 'runner': {
        if (e.ai === ENEMY_AI.windup) {
          facePlayer(e, p, dt, 16);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.strike;
            e.aiT = 0.24;
            const a = Math.atan2(p.y - e.y, p.x - e.x);
            e.vx = Math.cos(a) * e.speed * 3.4;
            e.vy = Math.sin(a) * e.speed * 3.4;
          }
        } else if (e.ai === ENEMY_AI.strike) {
          e.x += e.vx * dt;
          e.y += e.vy * dt;
          resolveCircle(world, e);
          if (d < e.r + p.r + 16 && clearBite(world, e, p)) contact(st, e, p, 1.15, 0.7);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.recover;
            e.aiT = 0.5;
          }
        } else if (e.ai === ENEMY_AI.recover) {
          steer(st, world, e, tx, ty, dt, 0.4, grid, false);
          if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
        } else {
          steer(st, world, e, tx, ty, dt, 1, grid, hunting && far);
          if (hunting && d < 230 && d > 40 && e.atkCd <= 0) {
            e.ai = ENEMY_AI.windup;
            e.aiT = 0.3;
          }
          if (d < e.r + p.r + 6) contact(st, e, p, 0.9, 0.85);
        }
        break;
      }

      case 'dog': {
        if (e.ai === ENEMY_AI.windup) {
          facePlayer(e, p, dt, 20);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.strike;
            e.aiT = 0.26;
            const a = Math.atan2(p.y - e.y, p.x - e.x);
            e.vx = Math.cos(a) * e.speed * 2.8;
            e.vy = Math.sin(a) * e.speed * 2.8;
            addEvent(st, { t: 'snarl', x: e.x, y: e.y, kind: 'dog' });
          }
        } else if (e.ai === ENEMY_AI.strike) {
          e.x += e.vx * dt;
          e.y += e.vy * dt;
          resolveCircle(world, e);
          if (d < e.r + p.r + 16 && clearBite(world, e, p)) contact(st, e, p, 1.1, 0.8);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.recover;
            e.aiT = 0.4;
          }
        } else if (e.ai === ENEMY_AI.recover) {
          steer(st, world, e, tx, ty, dt, 0.3, grid, false);
          if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
        } else {
          steer(st, world, e, tx, ty, dt, 1, grid, hunting && far);
          if (hunting && d < 230 && d > 40 && e.atkCd <= 0) {
            e.ai = ENEMY_AI.windup;
            e.aiT = 0.24;
          }
          if (d < e.r + p.r + 6 && clearBite(world, e, p)) contact(st, e, p, 0.7, 0.9);
        }
        break;
      }

      case 'baby': {
        // a fast, low shape that circles to the player's back before it pounces
        if (e.ai === ENEMY_AI.windup) {
          facePlayer(e, p, dt, 24);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.strike;
            e.aiT = 0.2;
            const a = Math.atan2(p.y - e.y, p.x - e.x);
            e.vx = Math.cos(a) * e.speed * 3.1;
            e.vy = Math.sin(a) * e.speed * 3.1;
            addEvent(st, { t: 'snarl', x: e.x, y: e.y, kind: 'baby' });
          }
        } else if (e.ai === ENEMY_AI.strike) {
          e.x += e.vx * dt;
          e.y += e.vy * dt;
          resolveCircle(world, e);
          if (d < e.r + p.r + 14 && clearBite(world, e, p)) contact(st, e, p, 1, 0.58);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.recover;
            e.aiT = 0.3;
          }
        } else if (e.ai === ENEMY_AI.recover) {
          steer(st, world, e, tx, ty, dt, 0.35, grid, false);
          if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
        } else {
          // creep around to the player's blind side, then close
          const back = Math.atan2(p.y - e.y, p.x - e.x) + (d < 260 ? 1.45 : 0.35);
          const gx = d > 90 ? p.x + Math.cos(back) * 78 : p.x;
          const gy = d > 90 ? p.y + Math.sin(back) * 78 : p.y;
          steer(st, world, e, gx, gy, dt, 1.15, grid, hunting && far);
          if (hunting && d < 200 && d > 26 && e.atkCd <= 0) {
            e.ai = ENEMY_AI.windup;
            e.aiT = 0.22;
            e.atkCd = 1.4;
          }
          if (d < e.r + p.r + 6 && clearBite(world, e, p)) contact(st, e, p, 0.8, 0.7);
        }
        break;
      }

      case 'brute': {
        if (e.ai === ENEMY_AI.windup) {
          facePlayer(e, p, dt, 7);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.strike;
            e.aiT = 0.35;
            addEvent(st, { t: 'slam', x: e.x, y: e.y, r: 128, kind: 'brute' });
            for (const q of st.players) {
              if (q.alive && dist(q.x, q.y, e.x, e.y) < 132 + q.r && hasLos(world, e, q)) {
                damagePlayer(st, q, e.dmg, e.x, e.y, 'brute');
              }
            }
            addDecal(st, e.x + rngRange(st, -20, 20), e.y + rngRange(st, -20, 20), 34, 'burn', 0.2);
          }
        } else if (e.ai === ENEMY_AI.strike) {
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.recover;
            e.aiT = 0.7;
          }
        } else if (e.ai === ENEMY_AI.recover) {
          if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
        } else {
          steer(st, world, e, tx, ty, dt, 1, grid, hunting && far);
          if (hunting && d < 128 && e.atkCd <= 0) {
            e.ai = ENEMY_AI.windup;
            e.aiT = 0.62;
            e.atkCd = 2.1;
          }
        }
        break;
      }

      case 'spitter': {
        if (e.ai === ENEMY_AI.windup) {
          facePlayer(e, p, dt, 8);
          if (e.aiT <= 0) {
            const a = Math.atan2(p.y - e.y, p.x - e.x) + rngRange(st, -0.05, 0.05);
            st.projectiles.push({
              id: nextId(st), kind: 'acid',
              x: e.x + Math.cos(a) * 18, y: e.y + Math.sin(a) * 18,
              px: e.x, py: e.y,
              vx: Math.cos(a) * 460, vy: Math.sin(a) * 460,
              life: 1.5, dmg: e.dmg, pierce: 0, hitIds: [], owner: -1, r: 6, trail: 0
            });
            addEvent(st, { t: 'spit', x: e.x, y: e.y, a, kind: 'spitter' });
            e.ai = ENEMY_AI.recover;
            e.aiT = 0.5;
            e.abilityCd = 2.6;
          }
        } else if (e.ai === ENEMY_AI.recover) {
          if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
        } else if (hunting && d < 460 && d > 180) {
          facePlayer(e, p, dt, 5);
          steer(st, world, e, tx, ty, dt, 0.12, grid, false);
          if (e.abilityCd <= 0) {
            e.ai = ENEMY_AI.windup;
            e.aiT = 0.55;
          }
        } else {
          const away = d < 200;
          const gx = away ? e.x - (p.x - e.x) : tx;
          const gy = away ? e.y - (p.y - e.y) : ty;
          steer(st, world, e, gx, gy, dt, 0.9, grid, hunting && d > 420);
        }
        break;
      }

      case 'screamer': {
        if (hunting && e.abilityCd <= 0 && d < 720) {
          e.abilityCd = 11;
          addEvent(st, { t: 'scream', x: e.x, y: e.y, kind: 'screamer' });
          for (const o of st.enemies) {
            if (dist(o.x, o.y, e.x, e.y) < SCREAM_REACH) {
              o.aware = Math.min(1.4, o.aware + 0.9);
              o.lx = p.x;
              o.ly = p.y;
              o.buff = 5;
            }
          }
        }
        steer(st, world, e, tx, ty, dt, 0.62, grid, hunting && far);
        if (d < e.r + p.r + 6) contact(st, e, p, 0.8, 1.1);
        break;
      }

      case 'bloater': {
        steer(st, world, e, tx, ty, dt, 0.72, grid, hunting && far);
        if (d < e.r + p.r + 8) contact(st, e, p, 0.6, 1.4);
        break;
      }

      case 'stalker': {
        if (e.ai === ENEMY_AI.windup) {
          facePlayer(e, p, dt, 18);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.strike;
            e.aiT = 0.2;
            const a = Math.atan2(p.y - e.y, p.x - e.x);
            e.vx = Math.cos(a) * e.speed * 3;
            e.vy = Math.sin(a) * e.speed * 3;
          }
        } else if (e.ai === ENEMY_AI.strike) {
          e.x += e.vx * dt;
          e.y += e.vy * dt;
          resolveCircle(world, e);
          if (d < e.r + p.r + 20 && clearBite(world, e, p)) contact(st, e, p, 1.35, 0.8);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.recover;
            e.aiT = 0.85;
          }
        } else if (e.ai === ENEMY_AI.recover) {
          if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
        } else {
          const ang = Math.atan2(e.y - p.y, e.x - p.x);
          const orbit = d < 150 ? ang : d > 230 ? ang + Math.PI : ang + Math.PI / 2;
          const gx = p.x + Math.cos(orbit) * 190;
          const gy = p.y + Math.sin(orbit) * 190;
          steer(st, world, e, gx, gy, dt, 1, grid, d > 520);
          if (hunting && d < 250 && e.atkCd <= 0) {
            e.ai = ENEMY_AI.windup;
            e.aiT = 0.28;
            e.atkCd = 1.7;
          }
        }
        break;
      }

      case 'ballbag': {
        if (e.ai === ENEMY_AI.windup) {
          facePlayer(e, p, dt, 5);
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.strike;
            e.aiT = 0.5;
            addEvent(st, { t: 'slam', x: e.x, y: e.y, r: 150, kind: 'ballbag' });
            for (const q of st.players) {
              if (q.alive && dist(q.x, q.y, e.x, e.y) < 150 + q.r && hasLos(world, e, q)) {
                damagePlayer(st, q, e.dmg, e.x, e.y, 'ballbag');
              }
            }
            addDecal(
              st, e.x + rngRange(st, -e.r, e.r), e.y + rngRange(st, -e.r, e.r),
              e.r * 0.9, 'burn', 0.2
            );
          }
        } else if (e.ai === ENEMY_AI.strike) {
          if (e.aiT <= 0) {
            e.ai = ENEMY_AI.recover;
            e.aiT = 0.9;
          }
        } else if (e.ai === ENEMY_AI.recover) {
          if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
        } else {
          steer(st, world, e, tx, ty, dt, 0.62, grid, hunting && far);
          if (hunting && d < e.r + p.r + 42 && e.atkCd <= 0) {
            e.ai = ENEMY_AI.windup;
            e.aiT = 0.72;
            e.atkCd = 2.8;
          }
          if (d < e.r + p.r + 8) contact(st, e, p, 0.6, 1.4);
        }
        break;
      }

      case 'skitter': {
        const side = e.variant % 2 === 1 ? 1 : -1;
        if (e.ai === ENEMY_AI.cover) {
          if (e.coverX === 0 && e.coverY === 0) {
            const cover = d > 120 ? skitterCover(world, e, p) : null;
            const t = cover ?? skitterFlank(world, e, p, side);
            e.coverX = t.x;
            e.coverY = t.y;
            if (!cover) e.aiT = Math.min(e.aiT, 0.4);
          }
          steer(st, world, e, e.coverX, e.coverY, dt, 1.25, grid, false);
          if (e.aiT <= 0 || dist(e.x, e.y, e.coverX, e.coverY) < 22) {
            e.ai = ENEMY_AI.flank;
            e.aiT = SKITTER_FLANK_T;
            const t = skitterFlank(world, e, p, side);
            e.coverX = t.x;
            e.coverY = t.y;
          }
        } else if (e.ai === ENEMY_AI.flank) {
          steer(st, world, e, e.coverX, e.coverY, dt, 1.15, grid, false);
          if (e.aiT <= 0 || dist(e.x, e.y, e.coverX, e.coverY) < 24) {
            e.ai = ENEMY_AI.chase;
            e.abilityCd = 2.4;
          }
        } else {
          if (e.abilityCd <= 0 && d > 150) {
            const cover = skitterCover(world, e, p);
            if (cover) {
              e.ai = ENEMY_AI.cover;
              e.aiT = SKITTER_COVER_T;
              e.coverX = cover.x;
              e.coverY = cover.y;
              e.abilityCd = 3.4;
              break;
            }
            // No usable cover: do not rescan the whole obstacle ring every
            // tick while the skitter keeps chasing in the open.
            e.abilityCd = 0.75;
          }
          const ang = Math.atan2(p.y - e.y, p.x - e.x) + side * 0.5;
          const tx2 = clamp(p.x + Math.cos(ang) * 110, 20, world.w - 20);
          const ty2 = clamp(p.y + Math.sin(ang) * 110, 20, world.h - 20);
          steer(st, world, e, tx2, ty2, dt, 1.15, grid, hunting && d > 360);
        }
        if (d < e.r + p.r + 8) contact(st, e, p, 1, 0.55);
        break;
      }

      case 'abomination':
        updateBoss(st, world, e, p, d, dt, grid);
        break;
    }
  }
  steerFlow = null;
}

/**
 * The corpse is the clock. Every pool, drag smear, wall mark and dropped item
 * is keyed to how much a feeding enemy has actually eaten, so the room can
 * never show more damage than the meal. A feeding body does not turn; it is
 * food until the meal ends.
 */
export function updateFeeding(st: SimState, world: World, dt: number): void {
  const FEED_SECONDS = 9;
  const TICK = 0.32;
  const DEBRIS: [number, 'clothing' | 'bone'][] = [[0.16, 'clothing'], [0.38, 'bone'], [0.6, 'bone'], [0.84, 'clothing']];
  const alive = st.players.filter((p) => p.alive);
  for (const e of st.enemies) {
    if (e.ai !== ENEMY_AI.feed) continue;
    let meal: (typeof st.remains)[number] | null = null;
    let md = Infinity;
    for (const r of st.remains) {
      if (r.feeder !== undefined && r.feeder !== e.id) continue;
      const d = dist(e.x, e.y, r.x, r.y);
      if (d < md && d <= 30) { md = d; meal = r; }
    }
    if (!meal) continue;
    if (meal.feeder === undefined) {
      meal.feeder = e.id;
      meal.feederKind = e.kind;
      meal.fromX ??= meal.x;
      meal.fromY ??= meal.y;
      meal.eaten ??= 0;
      meal.spill ??= 0;
      meal.debrisN ??= 0;
      meal.markN ??= 0;
      meal.feedT = 0;
      meal.feedOn = false;
    }
    if (meal.feeder !== e.id) continue;

    // local visual seed: the room decoration never shifts the fight's RNG
    let seed = (Math.imul(Math.floor(meal.seed * 1e6) ^ e.id, 2654435761) >>> 0) || 1;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    if (!meal.feedOn) {
      meal.feedOn = true;
      addEvent(st, {
        t: 'feed', x: e.x, y: e.y, kind: e.kind, stage: 'start', id: e.id, eaten: meal.eaten
      });
      // the first wet bite under the body, before any spread
      addDecal(st, meal.x, meal.y, Math.max(8, meal.r * 1.35), 'blood', 0.26);
    }

    // A feeding enemy drags the meal away from the survivor, never toward
    // them. Both move together, so the jaws stay on the body while the floor
    // records the distance from the fall spot.
    const dragged = meal.fromX !== undefined && meal.fromY !== undefined
      ? Math.hypot(meal.x - meal.fromX, meal.y - meal.fromY)
      : 999;
    if (meal.eaten! < 0.46 && dragged < 38 && alive.length > 0) {
      let ax = 0, ay = 0, best = Infinity;
      for (const p of alive) {
        const d = dist(p.x, p.y, meal.x, meal.y);
        if (d < best) { best = d; ax = meal.x - p.x; ay = meal.y - p.y; }
      }
      const len = Math.hypot(ax, ay) || 1;
      ax /= len; ay /= len;
      const step = Math.min(dt * 25, 3.4, 38 - dragged);
      const nx = meal.x + ax * step;
      const ny = meal.y + ay * step;
      const room = roomAt(world, meal.x, meal.y);
      const inRoom = !room || roomContains(room, nx, ny, 14);
      if (inRoom && !blocked(world, nx, ny, Math.max(3, meal.r * 0.35)) &&
          !blocked(world, e.x + ax * step, e.y + ay * step, e.r * 0.55)) {
        const dr = 1.4 + rand() * 1.1;
        makeDecalRoom(st);
        st.decals.push({
          x: meal.x + ax * 2, y: meal.y + ay * 2,
          r: Math.max(4, meal.r * 0.38), rot: Math.atan2(ay, ax), alpha: 0.14 + rand() * 0.1,
          kind: 'blood', smear: dr
        });
        meal.x = nx;
        meal.y = ny;
        e.x += ax * step;
        e.y += ay * step;
      }
    }

    meal.eaten = Math.min(1, meal.eaten! + dt / FEED_SECONDS);
    e.bob += dt * 3.2;

    // the pool spreads in fixed consumption bands
    while (meal.eaten! >= meal.spill! + 0.07) {
      meal.spill! += 0.07;
      const a = rand() * TAU;
      const d = rand() * (2 + meal.r * 0.5);
      addDecal(
        st, meal.x + Math.cos(a) * d, meal.y + Math.sin(a) * d,
        Math.max(5, meal.r * (0.35 + meal.eaten * 0.9)),
        'blood', 0.1 + meal.eaten * 0.13
      );
    }

    // low-wall and furniture-edge spatter, driven by the same eaten value
    while (meal.markN! < 3 && meal.eaten! >= 0.2 + meal.markN! * 0.22) {
      meal.markN!++;
      if (meal.source === 'victim') addFeedMarks(st, world, meal, rand);
    }

    // victim property comes off as the body is opened up
    if (meal.source === 'victim') {
      while (meal.debrisN! < DEBRIS.length && meal.eaten! >= DEBRIS[meal.debrisN!][0]) {
        const kind = DEBRIS[meal.debrisN!][1];
        meal.debrisN!++;
        let x = meal.x + (rand() - 0.5) * 34;
        let y = meal.y + (rand() - 0.5) * 30;
        let angle = rand() * TAU;
        const room = roomAt(world, meal.x, meal.y);
        let onSurface = false;
        if (room) {
          if (kind === 'clothing') {
            // Garments fall onto the nearest clear furniture top, then the next
            // free piece, so two drops dress the room and stay in frame.
            const surfaceDist = (q: WorldRect): number =>
              Math.hypot(q.x + q.w / 2 - meal.x, q.y + q.h / 2 - meal.y);
            const near = world.rects
              .filter((q) => clothingSurface(q) && rectInRoom(q, room))
              .sort((a, b) => surfaceDist(a) - surfaceDist(b));
            const unused = near.filter((q) => !st.aftermath.some((p) =>
              p.kind === 'clothing' && insideRect(q, p.x, p.y, 1)));
            const q = unused[0] ?? near[0];
            if (q) {
              const spot = placeGarment(q, rand);
              if (spot) {
                x = spot.x; y = spot.y; angle = spot.angle;
                onSurface = true;
              }
            }
          }
          if (!onSurface) {
            const spot = clearFloorSpot(world, room, x, y, 12, 8);
            if (spot.clear) {
              x = spot.x; y = spot.y;
            } else {
              continue;
            }
          }
        }
        st.aftermath.push({ x, y, kind, seed: rand(), angle });
        if (st.aftermath.length > 120) st.aftermath.shift();
      }
    }

    meal.feedT! -= dt;
    if (meal.feedT! <= 0) {
      meal.feedT = TICK;
      addEvent(st, {
        t: 'feed', x: e.x, y: e.y, kind: e.kind, stage: 'tick', id: e.id, eaten: meal.eaten
      });
    }

    if (meal.eaten! >= 1) {
      // the last of the body: one deep pool and a final bone
      addDecal(st, meal.x, meal.y, Math.max(12, meal.r * 2.1), 'blood', 0.24);
      if (meal.source === 'victim') {
        const room = roomAt(world, meal.x, meal.y);
        const bx = meal.x + (rand() - 0.5) * 22;
        const by = meal.y + (rand() - 0.5) * 18;
        const bp = room
          ? clearFloorSpot(world, room, bx, by, 12, 7)
          : { x: clamp(bx, 0, world.w), y: clamp(by, 0, world.h), clear: true };
        if (bp.clear) {
          st.aftermath.push({
            x: bp.x, y: bp.y,
            kind: 'bone', seed: rand(), angle: rand() * TAU
          });
          if (st.aftermath.length > 120) st.aftermath.shift();
        }
      }
      addEvent(st, {
        t: 'feed', x: meal.x, y: meal.y, kind: e.kind, stage: 'done', id: e.id, eaten: 1
      });
      const i = st.remains.indexOf(meal);
      if (i >= 0) st.remains.splice(i, 1);
      e.ai = ENEMY_AI.wander;
      e.aiT = 0;
      continue;
    }
  }

  // A meal whose feeder died, lost the state, or walked away must stop, not
  // leave a loop running under a body nobody is touching.
  const feeding = new Set<number>();
  for (const e of st.enemies) if (e.ai === ENEMY_AI.feed) feeding.add(e.id);
  for (const r of st.remains) {
    if (r.feeder === undefined || feeding.has(r.feeder)) continue;
    if (r.feedOn) {
      addEvent(st, {
        t: 'feed', x: r.x, y: r.y, kind: r.feederKind ?? r.kind, stage: 'stop', id: r.feeder, eaten: r.eaten ?? 0
      });
    }
    r.feeder = undefined;
    r.feederKind = undefined;
    r.feedOn = false;
    r.feedT = 0;
  }
}

/** Blood on the low walls and furniture edges around a kill, keyed to the
    feeding state. These are runtime marks; the baked room stays untouched. */
function addFeedMarks(
  st: SimState, world: World, r: (typeof st.remains)[number], rand: () => number
): void {
  const room = roomAt(world, r.x, r.y);
  let best: WorldRect | null = null;
  let bestD = Infinity;
  for (const q of world.rects) {
    if (q.pass || q.kind === 'car' || q.kind === 'fence' || q.kind === 'container') continue;
    if (room) {
      if (isRotated(room)) {
        if (frameGap(q, room) > 2) continue;
      } else if (q.x + q.w < room.x || q.x > room.x + room.w || q.y + q.h < room.y || q.y > room.y + room.h) continue;
    }
    const cp = clampInside(q, r.x, r.y, 0);
    const d = Math.hypot(cp.x - r.x, cp.y - r.y);
    if (d > 78 || d >= bestD) continue;
    bestD = d;
    best = q;
  }
  if (!best) return;
  const marks = (st.feedMarks ??= []);
  if (isRotated(best)) {
    const { c, s } = trigOf(best);
    const cx = best.x + best.w / 2;
    const cy = best.y + best.h / 2;
    const lx = (r.x - cx) * c + (r.y - cy) * s;
    const ly = -(r.x - cx) * s + (r.y - cy) * c;
    const hw = best.rw! / 2;
    const hh = best.rh! / 2;
    const dl = lx + hw, dr = hw - lx, dt0 = ly + hh, db = hh - ly;
    const min = Math.min(dl, dr, dt0, db);
    for (let i = 0; i < 2; i++) {
      let px: number, py: number, along: number, face: number;
      if (min === dl) {
        px = -hw; py = clamp(ly + (rand() - 0.5) * best.rh!, -hh + 6, hh - 6); along = Math.PI / 2; face = Math.PI / 2;
      } else if (min === dr) {
        px = hw; py = clamp(ly + (rand() - 0.5) * best.rh!, -hh + 6, hh - 6); along = Math.PI / 2; face = -Math.PI / 2;
      } else if (min === dt0) {
        px = clamp(lx + (rand() - 0.5) * best.rw!, -hw + 6, hw - 6); py = -hh; along = 0; face = Math.PI;
      } else {
        px = clamp(lx + (rand() - 0.5) * best.rw!, -hw + 6, hw - 6); py = hh; along = 0; face = 0;
      }
      const x = cx + px * c - py * s;
      const y = cy + px * s + py * c;
      const wface = face + (best.angle ?? 0);
      const walong = along + (best.angle ?? 0);
      const m: WallMark = {
        x, y, face: wface, along: walong, kind: i === 0 ? 'hand' : 'drag',
        size: i === 0 ? 11 + rand() * 9 : 26 + rand() * 30,
        alpha: i === 0 ? 0.3 + rand() * 0.2 : 0.2 + rand() * 0.16
      };
      marks.push(m);
      if (i === 1) {
        addDecal(st, x - Math.sin(wface) * 9, y + Math.cos(wface) * 9, 7 + rand() * 7, 'blood', 0.16 + rand() * 0.1);
      }
    }
    if (marks.length > 120) marks.splice(0, marks.length - 120);
    return;
  }
  const dl = Math.abs(r.x - best.x), dr = Math.abs(best.x + best.w - r.x);
  const dt0 = Math.abs(r.y - best.y), db = Math.abs(best.y + best.h - r.y);
  const min = Math.min(dl, dr, dt0, db);
  for (let i = 0; i < 2; i++) {
    let x: number, y: number, along: number, face: number;
    if (min === dl) { x = best.x; y = clamp(r.y + (rand() - 0.5) * best.h, best.y + 6, best.y + best.h - 6); along = Math.PI / 2; face = Math.PI / 2; }
    else if (min === dr) { x = best.x + best.w; y = clamp(r.y + (rand() - 0.5) * best.h, best.y + 6, best.y + best.h - 6); along = Math.PI / 2; face = -Math.PI / 2; }
    else if (min === dt0) { x = clamp(r.x + (rand() - 0.5) * best.w, best.x + 6, best.x + best.w - 6); y = best.y; along = 0; face = Math.PI; }
    else { x = clamp(r.x + (rand() - 0.5) * best.w, best.x + 6, best.x + best.w - 6); y = best.y + best.h; along = 0; face = 0; }
    const m: WallMark = {
      x, y, face, along, kind: i === 0 ? 'hand' : 'drag',
      size: i === 0 ? 11 + rand() * 9 : 26 + rand() * 30,
      alpha: i === 0 ? 0.3 + rand() * 0.2 : 0.2 + rand() * 0.16
    };
    marks.push(m);
    // the pool meets the wall base, so the spatter is not only at eye level.
    // The mark's face points out of the wall; step onto the open floor.
    if (i === 1) {
      addDecal(st, x - Math.sin(face) * 9, y + Math.cos(face) * 9, 7 + rand() * 7, 'blood', 0.16 + rand() * 0.1);
    }
  }
  if (marks.length > 120) marks.splice(0, marks.length - 120);
}

/** Victims rise after their kill site has had time to read as food. */
export function updateTurns(st: SimState, dt: number): void {
  for (let i = st.remains.length - 1; i >= 0; i--) {
    const r = st.remains[i];
    if (r.source !== 'victim' || r.turnT === undefined) continue;
    // a body being eaten cannot get up and join the horde
    if (r.feeder !== undefined) continue;
    r.turnT -= dt;
    if (r.turnT > 0) continue;
    if (st.enemies.length >= MAX_ENEMIES) continue;
    const e = spawnEnemy(st, 'shambler', r.x, r.y);
    e.angle = r.angle;
    e.aware = 0.35;
    e.ai = ENEMY_AI.turn;
    e.aiT = TURN_RISE;
    e.vx = 0;
    e.vy = 0;
    // The corpse's pool stays on the floor after the body gets up.
    addDecal(st, r.x, r.y, Math.max(10, r.r * 1.45), 'blood', 0.3);
    addEvent(st, { t: 'turn', x: r.x, y: r.y, kind: 'shambler' });
    st.remains.splice(i, 1);
  }
}

/* ============================================================
   the abomination — three phases, telegraphed attacks
   ============================================================ */

function updateBoss(
  st: SimState, world: World, e: EnemyState, p: PlayerState, d: number, dt: number,
  grid: Map<number, EnemyState[]>
): void {
  const frac = e.hp / e.maxHp;
  e.phase = frac > 0.66 ? 1 : frac > 0.33 ? 2 : 3;

  if (e.ai === ENEMY_AI.windup) {
    facePlayer(e, p, dt, 6);
    if (e.aiT <= 0) {
      e.ai = ENEMY_AI.strike;
      const slamming = e.chargeX === 0 && e.chargeY === 0;
      if (slamming) {
        e.aiT = 0.4;
        addEvent(st, { t: 'slam', x: e.x, y: e.y, r: 210, kind: 'abomination' });
        explode(st, e.x, e.y, 205, e.dmg * 0.85, 'frag', -1, false);
        for (const q of st.players) {
          if (q.alive && dist(q.x, q.y, e.x, e.y) < 220 && hasLos(world, e, q)) {
            damagePlayer(st, q, e.dmg, e.x, e.y, 'abomination');
          }
        }
      } else {
        e.aiT = 0.85;
      }
    }
  } else if (e.ai === ENEMY_AI.strike) {
    if (e.chargeX !== 0 || e.chargeY !== 0) {
      e.x += e.chargeX * 470 * dt;
      e.y += e.chargeY * 470 * dt;
      resolveCircle(world, e);
      for (const q of st.players) {
        if (q.alive && dist(q.x, q.y, e.x, e.y) < e.r + q.r + 12) {
          damagePlayer(st, q, e.dmg * 1.2, e.x, e.y, 'abomination');
          q.x += e.chargeX * 5;
          q.y += e.chargeY * 5;
          // the shove runs every step, invulnerable or not: without this a
          // charge pinned against a building pushed the survivor into it
          resolveCircle(world, q);
        }
      }
      e.chargeX *= 0.982;
      e.chargeY *= 0.982;
    }
    if (e.aiT <= 0) {
      e.ai = ENEMY_AI.recover;
      e.aiT = 0.6;
      e.chargeX = 0;
      e.chargeY = 0;
    }
  } else if (e.ai === ENEMY_AI.recover) {
    if (e.aiT <= 0) e.ai = ENEMY_AI.chase;
  } else {
    steer(st, world, e, p.x, p.y, dt, 1, grid, d > 300);
    if (d < 210 && e.atkCd <= 0) {
      e.ai = ENEMY_AI.windup;
      e.aiT = e.phase === 3 ? 0.45 : 0.62;
      e.atkCd = e.phase === 3 ? 1.6 : 2.4;
      if (rngNext(st) < 0.5) {
        e.chargeX = 0;
        e.chargeY = 0;
      } else {
        const a = Math.atan2(p.y - e.y, p.x - e.x);
        e.chargeX = Math.cos(a);
        e.chargeY = Math.sin(a);
      }
    }
    if (e.abilityCd <= 0 && e.ai === ENEMY_AI.chase && rngNext(st) < dt * 0.4 * e.phase) {
      const count = e.phase;
      // if the boss is outside the view, put its summons on the far side so
      // they do not pop in at the screen edge; a visible boss summons normally
      const anchor = st.players.find((pl) => pl.alive) || st.players[0];
      const hidden = Math.hypot(e.x - anchor.x, e.y - anchor.y) >= st.spawnRadius;
      const away = Math.atan2(e.y - anchor.y, e.x - anchor.x);
      for (let i = 0; i < count; i++) {
        if (st.enemies.length >= MAX_ENEMIES) break;
        const a = hidden ? away + (rngNext(st) - 0.5) * 1.2 : rngNext(st) * TAU;
        const rr = 70 + rngNext(st) * 90;
        spawnEnemy(st, e.phase >= 3 ? 'runner' : 'shambler', e.x + Math.cos(a) * rr, e.y + Math.sin(a) * rr, 1);
      }
      e.abilityCd = 6;
      addEvent(st, { t: 'summon', x: e.x, y: e.y });
    }
  }
}

/* ============================================================
   spawning
   ============================================================ */

/** Fixed-size weights: the kind list never changes, so a spawn roll does not
    need an array of its own. */
const KIND_WEIGHTS: number[] = ENEMY_KINDS.map(() => 0);
function pickKind(st: SimState): EnemyKind {
  let sum = 0;
  for (let i = 0; i < ENEMY_KINDS.length; i++) {
    const def = ENEMIES[ENEMY_KINDS[i]];
    if (def.boss || def.spawnable === false || st.wave < def.minWave) {
      KIND_WEIGHTS[i] = 0;
      continue;
    }
    const w = Math.max(0, def.weight + def.weightPerWave * (st.wave - def.minWave));
    KIND_WEIGHTS[i] = w;
    sum += w;
  }
  if (sum <= 0) return 'shambler';
  let r = rngNext(st) * sum;
  for (let i = 0; i < ENEMY_KINDS.length; i++) {
    r -= KIND_WEIGHTS[i];
    if (r <= 0) return ENEMY_KINDS[i];
  }
  return 'shambler';
}

function spawnPoint(st: SimState, world: World, ring: number): { x: number; y: number } | null {
  const anchor = st.players.find((p) => p.alive) || st.players[0];
  // prefer a point beyond the view; if the view is wider than the world,
  // return the farthest valid point so the spawn interval is not skipped
  const minD = Math.max(ring, st.spawnRadius);
  let best: { x: number; y: number } | null = null;
  let bestD = -1;
  for (let i = 0; i < 40; i++) {
    const a = rngNext(st) * TAU;
    const d = minD + rngNext(st) * 300;
    const x = clamp(anchor.x + Math.cos(a) * d, 90, world.w - 90);
    const y = clamp(anchor.y + Math.sin(a) * d, 90, world.h - 90);
    const actual = Math.hypot(x - anchor.x, y - anchor.y);
    if (blocked(world, x, y, 26)) continue;
    if (actual >= minD) return { x, y };
    // a view wider than the world cannot have a hidden ring; keep the
    // farthest valid point instead of skipping the spawn interval
    if (actual > bestD) {
      bestD = actual;
      best = { x, y };
    }
  }
  return best;
}

export function spawnBoss(st: SimState, world: World): void {
  const spot = spawnPoint(st, world, 700);
  if (!spot) return;
  // keep the boss inside the same ceiling as the horde: if the street is
  // already full, the farthest ordinary enemy gives up its place
  if (st.enemies.length >= MAX_ENEMIES) {
    let far = -1;
    let best = -1;
    for (let i = 0; i < st.enemies.length; i++) {
      const e = st.enemies[i];
      if (e.boss) continue;
      const d = dist(e.x, e.y, spot.x, spot.y);
      if (d > best) { best = d; far = i; }
    }
    if (far < 0) return;
    st.enemies.splice(far, 1);
  }
  const boss = spawnEnemy(st, 'abomination', spot.x, spot.y);
  boss.aware = 1;
  st.bossWave = st.wave;
}

export function updateDirector(st: SimState, world: World, dt: number): void {
  const mod = WAVE_MODIFIERS[st.modifier] || WAVE_MODIFIERS[0];
  // the first seconds should never be quiet
  if (st.tick === 1) {
    for (let i = 0; i < 8; i++) {
      const spot = spawnPoint(st, world, 480 + i * 55);
      if (spot) spawnEnemy(st, 'shambler', spot.x, spot.y);
    }
  }
  st.waveT -= dt;
  if (st.waveT <= 0) {
    st.wave++;
    st.waveT = WAVE_DUR;
    st.waveDur = WAVE_DUR;
    const boss = st.wave % 5 === 0;
    addEvent(st, { t: 'wave', wave: st.wave, boss });
    if (st.wave % 3 === 1 && st.wave > 1) {
      st.modifier = Math.floor(rngNext(st) * WAVE_MODIFIERS.length);
      st.modifierName = WAVE_MODIFIERS[st.modifier].name;
    }
    if (boss) spawnBoss(st, world);
    // wave 2 brings the first small dog pack, so dogs are not a rare roll
    if (st.wave === 2) {
      for (let i = 0; i < 3; i++) {
        const spot = spawnPoint(st, world, 760);
        if (spot) spawnEnemy(st, 'dog', spot.x, spot.y);
      }
    }
    // the first behemoth is guaranteed at wave 4, not a rare roll
    if (st.wave === 4) {
      const spot = spawnPoint(st, world, 760);
      if (spot) spawnEnemy(st, 'ballbag', spot.x, spot.y);
    }
    // the burst respects the same ceiling as the drip: a wave change must not
    // put the live count over the budget the renderer is tuned for
    const burst = Math.min(4 + st.wave * 3, 32, Math.max(0, MAX_ENEMIES - st.enemies.length));
    for (let i = 0; i < burst; i++) {
      const spot = spawnPoint(st, world, 760);
      if (spot) spawnEnemy(st, pickKind(st), spot.x, spot.y);
    }
  }

  const target = Math.min(MAX_ENEMIES, Math.floor((10 + st.wave * 4.5) * mod.spawn));
  if (st.enemies.length >= target) return;
  const interval = Math.max(0.09, (1.05 - st.wave * 0.05) / mod.spawn) * (1 - st.darkness * 0.18);
  st.spawnTimer -= dt;
  if (st.spawnTimer > 0) return;
  st.spawnTimer = interval;
  const spot = spawnPoint(st, world, 780);
  if (!spot) return;
  spawnEnemy(st, pickKind(st), spot.x, spot.y);
}
