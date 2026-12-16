/* ============================================================
   Steering differential and collision-order audit

   The differential runs two real crowds through the production steer()
   path. The optimized crowd resolves against its pre-move obstacle
   snapshot; the reference crowd resolves against the world after the move.
   Both use resolveCircleIn(), which pushes in canonical shape-id order.

   That order is deliberate, not a way to hide a difference. Before it, the
   push order was the caller's list order: obstacle-grid cell order for a
   live query, snapshot order for optimized steering. Two callers with the
   same shapes in different orders could resolve a body to different places.
   The differential alone cannot see that: adjacent pre/post queries rarely
   hold the same shapes in a different order, and on this fixture removing
   the sort keeps the differential green. orderFix() is the guard the
   differential cannot be. It compares against a frozen copy of the old loop
   on real generated furniture and proves both directions:
     - a list already in id order keeps the old result exactly;
     - an unsorted list shows the intended change, and the canonical result
       does not depend on the caller's list order;
     - real adjacent query pairs are counted, with their old results.
   The differential budget (EQUIVALENCE_EPSILON) is unchanged.
   ============================================================ */

import { ENEMIES, ENEMY_KINDS, STEP } from '../src/sim/config';
import { createState, getWorld } from '../src/sim/state';
import { walkinSeed } from '../src/sim/walkin';
import { spawnEnemy } from '../src/sim/spawn';
import { updateEnemies, buildEnemyGrid, steer, STEER_NEAR } from '../src/sim/ai';
import { FURNITURE_KINDS } from '../src/sim/furniture';
import { ENEMY_AI } from '../src/sim/lifecycle';
import { perf, resetPerf, stopPerf } from '../src/sim/perf';
import { nearbyObstacles, resolveCircle, resolveCircleIn } from '../src/sim/world';
import type { EnemyKind, SimState, World, WorldRect } from '../src/sim/types';

/** Positions that differ by more than this are a real behavioral divergence. */
export const EQUIVALENCE_EPSILON = 1e-6;
const TICKS = 240;
const DENSE_CROWD = 96;
/** Dense 6px sweep, so furniture edges and corners are sampled. */
const ORDER_WITNESS_STEP = 6;
/** A typical enemy radius, so the witness overlaps real furniture. */
const ORDER_WITNESS_RADIUS = 12;
/** Matches the steering snapshot window: 22 + radius + 60. */
const ORDER_WITNESS_PAD = 22 + ORDER_WITNESS_RADIUS + 60;
/** Real adjacent query offsets: one and two pixels on eight headings. */
const ORDER_QUERY_ANGLE = Math.PI / 4;
const ORDER_QUERY_DISTANCES = [1, 2] as const;
/** Identical operations must agree far below the differential's 1e-6 budget. */
const ORDER_EXACT = 1e-9;

interface Probe {
  kind: EnemyKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  tx: number;
  ty: number;
}

interface DifferentialResult {
  ok: boolean;
  ticks: number;
  probes: number;
  kinds: number;
  crowd: number;
  steerCalls: number;
  referenceQueries: number;
  resolveCalls: number;
  failures: string[];
}

interface ContractResult {
  ok: boolean;
  wrapperQueries: number;
  wrapperCalls: number;
  directQueries: number;
  directCalls: number;
  clampOk: boolean;
  failures: string[];
}

interface ReentrancyResult {
  ok: boolean;
  error: string;
  recovered: boolean;
  failures: string[];
}

interface CoverRetryResult {
  ok: boolean;
  firstCalls: number;
  beforeCalls: number;
  afterCalls: number;
  firstCooldown: number;
  failures: string[];
}

interface OrderFixResult {
  ok: boolean;
  witnesses: number;
  unsorted: number;
  ascending: number;
  differing: number;
  maxDelta: number;
  permutations: number;
  permutationMismatches: number;
  wrapperMatches: number;
  frozenMatches: number;
  firstWitness: string;
  maxWitness: string;
  queryPairs: number;
  queryPairDiffs: number;
  maxQueryPairDelta: number;
  firstQueryPair: string;
  failures: string[];
}

export interface SteeringEquivalenceResult {
  ok: boolean;
  epsilon: number;
  ticks: number;
  probes: number;
  kinds: number;
  crowd: number;
  steerCalls: number;
  referenceQueries: number;
  resolveCalls: number;
  furniture: number;
  differential: DifferentialResult;
  orderFix: OrderFixResult;
  contract: ContractResult;
  reentrancy: ReentrancyResult;
  coverRetry: CoverRetryResult;
  failures: string[];
}

function fixture(
  x: number, y: number, w: number, h: number, kind: WorldRect['kind']
): WorldRect {
  return { x, y, w, h, kind, tone: 0.5, detail: [], angle: 0 };
}

/** A real walk-in floor supplies the generated walls and furniture. Four
    large edge fixtures add the world-corner cases without replacing the real
    generated geometry. */
function fixtureWorld(seed: number): { world: World; generatedFurniture: number } {
  const base = getWorld(walkinSeed(424242, 0, 1));
  const edge = [
    fixture(6, 6, 240, 120, 'cabinet'),
    fixture(base.w - 246, 6, 240, 120, 'wardrobe'),
    fixture(6, base.h - 126, 240, 120, 'bed'),
    fixture(base.w - 246, base.h - 126, 240, 120, 'sofa')
  ];
  const generatedFurniture = base.rects.filter((r) =>
    !r.pass && r.w >= 24 && r.h >= 16 && FURNITURE_KINDS.has(r.kind)
  ).length;
  return {
    world: { ...base, seed, rects: [...base.rects, ...edge] },
    generatedFurniture
  };
}

function emptyWorld(seed: number): World {
  const w = 1600;
  const h = 1000;
  const cell = 64;
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  return {
    seed, w, h, rects: [], circles: [], lamps: [], roadsH: [], roadsV: [],
    cell, cols, rows, solid: new Uint8Array(cols * rows), props: []
  };
}

const MAX_ENEMY_SPEED = Math.max(...ENEMY_KINDS.map((kind) => ENEMIES[kind].speed));

function probe(kind: EnemyKind, x: number, y: number, angle: number): Probe {
  const speed = MAX_ENEMY_SPEED;
  return {
    kind, x, y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    r: ENEMIES[kind].r,
    tx: x + Math.cos(angle) * 600,
    ty: y + Math.sin(angle) * 600
  };
}

function buildProbes(world: World): { probes: Probe[]; crowd: number } {
  const probes: Probe[] = [];
  // Real generated geometry first, then the four large edge fixtures.
  const big = [
    ...world.rects.filter((r) => !r.pass && r.w >= 120 && r.h >= 80).slice(0, 8),
    ...world.rects.slice(-4)
  ];
  // Every side and corner of each large footprint is entered at full speed.
  for (let ri = 0; ri < big.length; ri++) {
    const r = big[ri];
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const reach = Math.max(r.w, r.h) / 2 + 40;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const kind = ENEMY_KINDS[(ri * 8 + i) % ENEMY_KINDS.length];
      const p = probe(kind, cx + Math.cos(a) * reach, cy + Math.sin(a) * reach, a + Math.PI);
      p.x = Math.max(p.r + 2, Math.min(world.w - p.r - 2, p.x));
      p.y = Math.max(p.r + 2, Math.min(world.h - p.r - 2, p.y));
      p.tx = p.x + Math.cos(a + Math.PI) * 600;
      p.ty = p.y + Math.sin(a + Math.PI) * 600;
      probes.push(p);
    }
  }
  // World edges and corners: movement points out of, then along, the bounds.
  const edgePts: [number, number, number][] = [
    [16, 16, Math.PI], [world.w - 16, 16, 0], [16, world.h - 16, Math.PI * 1.5],
    [world.w - 16, world.h - 16, Math.PI * 0.5],
    [world.w / 2, 4, Math.PI * 0.5], [world.w / 2, world.h - 4, Math.PI * 1.5],
    [4, world.h / 2, 0], [world.w - 4, world.h / 2, Math.PI]
  ];
  for (let i = 0; i < edgePts.length; i++) {
    const [x, y, a] = edgePts[i];
    probes.push(probe(ENEMY_KINDS[i % ENEMY_KINDS.length], x, y, a));
  }
  // A dense crowd: many bodies call the shared scratch list in one tick.
  const crowdStart = probes.length;
  for (let i = 0; i < DENSE_CROWD; i++) {
    const a = i * 2.399963;
    const d = 16 + (i % 13) * 8;
    probes.push(probe(
      ENEMY_KINDS[i % ENEMY_KINDS.length],
      800 + Math.cos(a) * d,
      500 + Math.sin(a) * d,
      a + 1.3
    ));
  }
  return { probes, crowd: probes.length - crowdStart };
}

function buildCrowd(probes: Probe[], seed: number): SimState {
  const st = createState(seed, 1);
  st.enemies.length = 0;
  for (const p of probes) {
    const e = spawnEnemy(st, p.kind, p.x, p.y);
    e.r = p.r;
    e.speed = MAX_ENEMY_SPEED;
    e.vx = p.vx;
    e.vy = p.vy;
    e.angle = Math.atan2(p.vy, p.vx);
    e.bob = 0;
    e.buff = 0;
    e.lx = p.tx;
    e.ly = p.ty;
  }
  return st;
}

function differential(world: World): DifferentialResult {
  const built = buildProbes(world);
  const probes = built.probes;
  // The same seed gives both crowds identical random fields, not just the
  // fields this audit overwrites. A future steer() field cannot make the
  // crowds differ for an unrelated reason.
  const optimized = buildCrowd(probes, 880021);
  const reference = buildCrowd(probes, 880021);
  const failures: string[] = [];
  const count = optimized.enemies.length;
  const preX = new Float64Array(count);
  const preY = new Float64Array(count);
  const preR = new Float64Array(count);
  let ticks = 0;
  resetPerf();
  try {
    for (let tick = 1; tick <= TICKS && failures.length === 0; tick++) {
      ticks = tick;
      for (let i = 0; i < count; i++) {
        const e = optimized.enemies[i];
        preX[i] = e.x;
        preY[i] = e.y;
        preR[i] = e.r;
      }
      // Both crowds use the production grid builder. The optimized crowd then
      // runs the real steer() path with its shared obstacle snapshot. The
      // reference crowd runs the same steering code but resolves each move
      // against the whole world after it moves.
      const optGrid = buildEnemyGrid(optimized);
      for (const e of optimized.enemies) {
        steer(optimized, world, e, e.lx, e.ly, STEP, 1, optGrid, false);
      }
      const refGrid = buildEnemyGrid(reference);
      for (const e of reference.enemies) {
        steer(reference, world, e, e.lx, e.ly, STEP, 1, refGrid, false, true);
      }
      for (let i = 0; i < count; i++) {
        const a = optimized.enemies[i];
        const b = reference.enemies[i];
        const delta = Math.hypot(a.x - b.x, a.y - b.y);
        const velocityDelta = Math.hypot(a.vx - b.vx, a.vy - b.vy);
        if (delta > EQUIVALENCE_EPSILON || velocityDelta > EQUIVALENCE_EPSILON) {
          const preList: number[] = [];
          const postList: number[] = [];
          nearbyObstacles(world, preX[i], preY[i], 22 + preR[i] + 60, preList);
          nearbyObstacles(world, a.x, a.y, 22 + a.r + 60, postList);
          const missing = postList.filter((id) => !preList.includes(id));
          const extra = preList.filter((id) => !postList.includes(id));
          const aabb = (id: number): string => {
            if (id < world.rects.length) {
              const q = world.rects[id];
              return `${id}:${q.kind}(${q.x},${q.y},${q.w},${q.h})`;
            }
            const c = world.circles[id - world.rects.length];
            return `${id}:circle(${c.x},${c.y},${c.r})`;
          };
          failures.push(
            `steering differential failed: kind=${a.kind} tick=${tick} probe=${i} ` +
            `optimized=(${a.x.toFixed(6)},${a.y.toFixed(6)}) ` +
            `reference=(${b.x.toFixed(6)},${b.y.toFixed(6)}) ` +
            `delta=${delta.toExponential(6)} velocityDelta=${velocityDelta.toExponential(6)} ` +
            `> ${EQUIVALENCE_EPSILON} preList=${preList.length} postList=${postList.length} ` +
            `missing=${missing.length} extra=${extra.map(aabb).join(',')}`
          );
          break;
        }
      }
    }
  } finally {
    stopPerf();
  }
  const steerCalls = perf.steerCalls;
  const referenceQueries = perf.resolveQueries;
  const resolveCalls = perf.resolveCalls;
  const expectedReference = count * ticks;
  const expectedCalls = expectedReference * 2;
  if (steerCalls !== expectedCalls) {
    failures.push(
      `steering differential called steer() ${steerCalls} times, expected ${expectedCalls}`
    );
  }
  if (referenceQueries !== expectedReference) {
    failures.push(
      `steering differential reference resolveCircle() queried ${referenceQueries} times, ` +
      `expected ${expectedReference}`
    );
  }
  if (resolveCalls !== expectedCalls) {
    failures.push(
      `steering differential resolved ${resolveCalls} circles, expected ${expectedCalls}`
    );
  }
  if (built.crowd !== DENSE_CROWD) {
    failures.push(
      `steering differential has ${built.crowd} crowd probes, need ${DENSE_CROWD}`
    );
  }
  return {
    ok: failures.length === 0,
    ticks,
    probes: probes.length,
    kinds: new Set(probes.map((p) => p.kind)).size,
    crowd: built.crowd,
    steerCalls,
    referenceQueries,
    resolveCalls,
    failures
  };
}

function contract(world: World): ContractResult {
  const failures: string[] = [];
  const low = { x: -100, y: -100, r: 9 };
  resolveCircleIn(world, low, []);
  const expectedLow = low.r + 2;
  const high = { x: world.w + 100, y: world.h + 100, r: 13 };
  resolveCircleIn(world, high, []);
  const expectedHighX = world.w - high.r - 2;
  const expectedHighY = world.h - high.r - 2;
  const wrapper = { x: -100, y: world.h + 100, r: 7 };
  resolveCircle(world, wrapper);
  const clampOk =
    low.x === expectedLow && low.y === expectedLow &&
    high.x === expectedHighX && high.y === expectedHighY &&
    wrapper.x === wrapper.r + 2 && wrapper.y === world.h - wrapper.r - 2;
  if (!clampOk) {
    failures.push(
      `contract failed: resolveCircleIn clamp low=(${low.x},${low.y}) ` +
      `high=(${high.x},${high.y}) expected low=(${expectedLow},${expectedLow}) ` +
      `high=(${expectedHighX},${expectedHighY}) wrapper=(${wrapper.x},${wrapper.y})`
    );
  }

  resetPerf(true);
  resolveCircle(world, { x: 800, y: 500, r: 10 });
  const wrapperQueries = perf.resolveQueries;
  const wrapperCalls = perf.resolveCalls;
  resetPerf(true);
  resolveCircleIn(world, { x: 800, y: 500, r: 10 }, []);
  const directQueries = perf.resolveQueries;
  const directCalls = perf.resolveCalls;
  stopPerf();
  if (wrapperQueries !== 1 || directQueries !== 0) {
    failures.push(
      `contract failed: resolve queries wrapper=${wrapperQueries} direct=${directQueries} ` +
      'expected wrapper=1 direct=0'
    );
  }
  if (wrapperCalls !== 1 || directCalls !== 1) {
    failures.push(
      `contract failed: resolve calls wrapper=${wrapperCalls} direct=${directCalls} ` +
      'expected both=1'
    );
  }
  return { ok: failures.length === 0, wrapperQueries, wrapperCalls, directQueries, directCalls, clampOk, failures };
}

function reentrancy(world: World): ReentrancyResult {
  let error = '';
  const base = STEER_NEAR;
  const probeList: number[] = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'push') {
        return (value: number): number => {
          try {
            // A nested query on the same live list must fail before it clears it.
            nearbyObstacles(world, 400, 300, 300, probeList);
          } catch (err) {
            if (!error) error = String(err);
          }
          target.push(value);
          return target.length;
        };
      }
      return Reflect.get(target, prop, receiver);
    },
    set(target, prop, value, receiver) {
      return Reflect.set(target, prop, value, receiver);
    }
  });
  nearbyObstacles(world, 400, 300, 300, probeList);
  const recoveredList: number[] = [];
  nearbyObstacles(world, 400, 300, 300, recoveredList);
  const recovered = recoveredList.length > 0;
  const failures: string[] = [];
  if (!error.includes('re-entered with a live scratch list')) {
    failures.push(`reentrancy failed: nested query did not throw, got ${error || 'no error'}`);
  }
  if (!recovered) failures.push('reentrancy failed: normal query did not recover after the guard');
  return { ok: failures.length === 0, error, recovered, failures };
}

function coverRetry(): CoverRetryResult {
  const st = createState(424242, 1);
  const p = st.players[0];
  p.x = 600;
  p.y = 600;
  p.alive = true;
  p.hp = p.maxHp = 1e6;
  p.flashlight = true;
  st.darkness = 0;
  st.enemies.length = 0;
  st.remains.length = 0;
  st.clouds.length = 0;
  st.events.length = 0;
  const e = spawnEnemy(st, 'skitter', 600, 900);
  e.speed = 0;
  e.hp = e.maxHp = 1e6;
  e.aware = 1.4;
  e.ai = ENEMY_AI.chase;
  e.abilityCd = 0;
  e.atkCd = 99;
  const world = emptyWorld(987654);
  resetPerf(true);
  updateEnemies(st, world, STEP);
  const firstCalls = perf.coverCalls;
  const firstCooldown = e.abilityCd;
  for (let i = 0; i < 44; i++) updateEnemies(st, world, STEP);
  const beforeCalls = perf.coverCalls;
  for (let i = 0; i < 2; i++) updateEnemies(st, world, STEP);
  const afterCalls = perf.coverCalls;
  stopPerf();
  const failures: string[] = [];
  if (firstCalls !== 1 || firstCooldown < 0.74 || e.ai === ENEMY_AI.cover) {
    failures.push(
      `cover retry failed: first search calls=${firstCalls} cooldown=${firstCooldown.toFixed(3)} ` +
      `ai=${e.ai} expected one failed search and a 0.75s cooldown`
    );
  }
  if (beforeCalls !== 1) {
    failures.push(`cover retry failed: search repeated before 0.75s (calls=${beforeCalls})`);
  }
  if (afterCalls <= beforeCalls) {
    failures.push(`cover retry failed: no search after 0.75s (calls=${afterCalls})`);
  }
  return { ok: failures.length === 0, firstCalls, beforeCalls, afterCalls, firstCooldown, failures };
}

/** Solid ids in the caller's order. Pass rects and bushes never push. */
function solidIds(world: World, list: readonly number[]): number[] {
  const nr = world.rects.length;
  const out: number[] = [];
  for (const i of list) {
    if (i < nr) {
      if (!world.rects[i].pass) out.push(i);
    } else if (world.circles[i - nr].kind !== 'bush') {
      out.push(i);
    }
  }
  return out;
}

/** Push order can only matter when two or more solid shapes touch one body. */
function overlapCount(
  world: World, x: number, y: number, r: number, list: readonly number[]
): number {
  const nr = world.rects.length;
  let count = 0;
  for (const i of list) {
    if (i < nr) {
      const q = world.rects[i];
      if (q.pass) continue;
      const nx = Math.min(Math.max(x, q.x), q.x + q.w);
      const ny = Math.min(Math.max(y, q.y), q.y + q.h);
      if ((x - nx) ** 2 + (y - ny) ** 2 < r * r) count++;
    } else {
      const c = world.circles[i - nr];
      if (c.kind === 'bush') continue;
      if (Math.hypot(x - c.x, y - c.y) < c.r + r) count++;
    }
  }
  return count;
}

/** The resolve loop from before shape-id ordering, frozen as audit evidence.
    Do not update it with resolveCircleIn(): a change in the shared push loop
    must make the order-fix gate fail, not silently rewrite its evidence. */
function originalOrderResolve(
  world: World, e: { x: number; y: number; r: number }, list: readonly number[]
): void {
  e.x = Math.min(Math.max(e.x, e.r + 2), world.w - e.r - 2);
  e.y = Math.min(Math.max(e.y, e.r + 2), world.h - e.r - 2);
  const nr = world.rects.length;
  for (let pass = 0; pass < 2; pass++) {
    for (const i of list) {
      if (i < nr) {
        const q = world.rects[i];
        if (q.pass) continue;
        const nx = Math.min(Math.max(e.x, q.x), q.x + q.w);
        const ny = Math.min(Math.max(e.y, q.y), q.y + q.h);
        const dx = e.x - nx;
        const dy = e.y - ny;
        const d2 = dx * dx + dy * dy;
        if (d2 >= e.r * e.r) continue;
        if (d2 > 0.0001) {
          const d = Math.sqrt(d2);
          e.x += (dx / d) * (e.r - d);
          e.y += (dy / d) * (e.r - d);
        } else {
          const left = e.x - q.x;
          const right = q.x + q.w - e.x;
          const top = e.y - q.y;
          const bottom = q.y + q.h - e.y;
          const m = Math.min(left, right, top, bottom);
          if (m === left) e.x = q.x - e.r;
          else if (m === right) e.x = q.x + q.w + e.r;
          else if (m === top) e.y = q.y - e.r;
          else e.y = q.y + q.h + e.r;
        }
      } else {
        const c = world.circles[i - nr];
        if (c.kind === 'bush') continue;
        const dx = e.x - c.x;
        const dy = e.y - c.y;
        const d = Math.hypot(dx, dy);
        const min = c.r + e.r;
        if (d < min) {
          const nx = d > 0.001 ? dx / d : 1;
          const ny = d > 0.001 ? dy / d : 0;
          e.x = c.x + nx * min;
          e.y = c.y + ny * min;
        }
      }
    }
  }
}

function orderDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Proves the shape-id sort is a deliberate behavior change, not a way to make
 * the differential pass. A 6px sweep samples the real fixture world wherever
 * a body overlaps two or more solid pieces. For each witness:
 *   - the canonical resolve must give the same result for the raw, sorted and
 *     rotated obstacle lists, so list order can no longer move a body;
 *   - resolveCircle() must match resolveCircleIn() on the wrapper's own list;
 *   - the frozen old loop must match the canonical result when the list is
 *     already in id order, so the common case did not change;
 *   - unsorted lists must show old-order changes; the first and largest are
 *     reported. If the change ever disappears, the gate fails and the proof
 *     must be re-checked;
 *   - real adjacent query pairs with the same solid set in a different order
 *     are counted, and their old results are compared. They are evidence of
 *     where the order difference can come from; the differential alone stays
 *     green without the sort.
 */
function orderFix(world: World): OrderFixResult {
  const failures: string[] = [];
  const list: number[] = [];
  let witnesses = 0;
  let unsorted = 0;
  let ascending = 0;
  let differing = 0;
  let permutations = 0;
  let permutationMismatches = 0;
  let wrapperMatches = 0;
  let frozenMatches = 0;
  let maxDelta = 0;
  let firstWitness = '';
  let maxWitness = '';
  let queryPairs = 0;
  let queryPairDiffs = 0;
  let maxQueryPairDelta = 0;
  let firstQueryPair = '';
  for (let y = 8; y < world.h - 8; y += ORDER_WITNESS_STEP) {
    for (let x = 8; x < world.w - 8; x += ORDER_WITNESS_STEP) {
      nearbyObstacles(world, x, y, ORDER_WITNESS_PAD, list);
      if (overlapCount(world, x, y, ORDER_WITNESS_RADIUS, list) < 2) continue;
      witnesses++;
      const canonical = { x, y, r: ORDER_WITNESS_RADIUS };
      resolveCircleIn(world, canonical, list);
      const ids = solidIds(world, list);
      const sorted = ids.slice().sort((a, b) => a - b);
      const rotated = ids.length > 1 ? [...ids.slice(1), ids[0]] : ids;

      const fromSorted = { x, y, r: ORDER_WITNESS_RADIUS };
      resolveCircleIn(world, fromSorted, sorted);
      const fromRotated = { x, y, r: ORDER_WITNESS_RADIUS };
      resolveCircleIn(world, fromRotated, rotated);
      permutations += 2;
      if (orderDistance(canonical, fromSorted) > ORDER_EXACT) permutationMismatches++;
      if (orderDistance(canonical, fromRotated) > ORDER_EXACT) permutationMismatches++;

      // Wrapper proof on the wrapper's own query list, so it tests the entry
      // point rather than reusing the witness list.
      const wrapperList: number[] = [];
      nearbyObstacles(world, x, y, ORDER_WITNESS_RADIUS + 60, wrapperList);
      const wrapperCanonical = { x, y, r: ORDER_WITNESS_RADIUS };
      resolveCircleIn(world, wrapperCanonical, wrapperList);
      const wrapper = { x, y, r: ORDER_WITNESS_RADIUS };
      resolveCircle(world, wrapper);
      if (orderDistance(wrapperCanonical, wrapper) <= ORDER_EXACT) wrapperMatches++;

      // Real adjacent steering-window queries: the optimized path held the
      // first list, a post-move query would hold the second. A same-set,
      // different-order pair is the order-only case the sort neutralises.
      const idsKey = sorted.join(',');
      for (let a = 0; a < 8; a++) {
        const angle = a * ORDER_QUERY_ANGLE;
        for (const distance of ORDER_QUERY_DISTANCES) {
          const qx = x + Math.cos(angle) * distance;
          const qy = y + Math.sin(angle) * distance;
          if (qx < ORDER_WITNESS_RADIUS + 2 || qy < ORDER_WITNESS_RADIUS + 2 ||
              qx > world.w - ORDER_WITNESS_RADIUS - 2 ||
              qy > world.h - ORDER_WITNESS_RADIUS - 2) continue;
          nearbyObstacles(world, qx, qy, ORDER_WITNESS_PAD, list);
          const pairIds = solidIds(world, list);
          if (pairIds.length !== ids.length) continue;
          if (pairIds.slice().sort((p, q) => p - q).join(',') !== idsKey) continue;
          if (pairIds.join(',') === ids.join(',')) continue;
          queryPairs++;
          const oldPre = { x: qx, y: qy, r: ORDER_WITNESS_RADIUS };
          const oldPost = { x: qx, y: qy, r: ORDER_WITNESS_RADIUS };
          originalOrderResolve(world, oldPre, ids);
          originalOrderResolve(world, oldPost, pairIds);
          const pairDelta = orderDistance(oldPre, oldPost);
          if (pairDelta > maxQueryPairDelta) maxQueryPairDelta = pairDelta;
          if (pairDelta > ORDER_EXACT) {
            queryPairDiffs++;
            if (!firstQueryPair) {
              firstQueryPair =
                `(${qx.toFixed(2)},${qy.toFixed(2)}) ids0=[${ids.join(',')}] ` +
                `ids1=[${pairIds.join(',')}] delta=${pairDelta.toFixed(3)}`;
            }
          }
        }
      }

      let inOrder = true;
      for (let i = 1; i < ids.length; i++) {
        if (ids[i] < ids[i - 1]) { inOrder = false; break; }
      }
      if (inOrder) {
        ascending++;
        const old = { x, y, r: ORDER_WITNESS_RADIUS };
        originalOrderResolve(world, old, ids);
        if (orderDistance(canonical, old) <= ORDER_EXACT) frozenMatches++;
      } else {
        unsorted++;
        const old = { x, y, r: ORDER_WITNESS_RADIUS };
        originalOrderResolve(world, old, ids);
        const delta = orderDistance(canonical, old);
        if (delta > maxDelta) {
          maxDelta = delta;
          maxWitness =
            `(${x},${y}) r=${ORDER_WITNESS_RADIUS} ids=[${ids.join(',')}] ` +
            `canonical=(${canonical.x.toFixed(3)},${canonical.y.toFixed(3)}) ` +
            `oldOrder=(${old.x.toFixed(3)},${old.y.toFixed(3)}) delta=${delta.toFixed(3)}`;
        }
        if (delta > ORDER_EXACT) {
          differing++;
          if (!firstWitness) {
            firstWitness =
              `(${x},${y}) r=${ORDER_WITNESS_RADIUS} ids=[${ids.join(',')}] ` +
              `canonical=(${canonical.x.toFixed(3)},${canonical.y.toFixed(3)}) ` +
              `oldOrder=(${old.x.toFixed(3)},${old.y.toFixed(3)}) delta=${delta.toFixed(3)}`;
          }
        }
        const frozenSorted = { x, y, r: ORDER_WITNESS_RADIUS };
        originalOrderResolve(world, frozenSorted, sorted);
        if (orderDistance(canonical, frozenSorted) <= ORDER_EXACT) frozenMatches++;
      }
    }
  }
  if (witnesses === 0) {
    failures.push('order fix failed: no body in the fixture world overlaps two solid shapes');
  }
  if (unsorted === 0) {
    failures.push('order fix failed: every witness list was already in id order');
  }
  if (ascending === 0) {
    failures.push('order fix failed: no already-ascending witness, so the old-order identity was not checked');
  }
  if (differing === 0) {
    failures.push('order fix failed: shape-id order changed no old-order result, so the sort fix is stale');
  }
  if (maxDelta <= EQUIVALENCE_EPSILON) {
    failures.push(
      `order fix failed: largest old-order change ${maxDelta.toExponential(3)} is within the ` +
      `${EQUIVALENCE_EPSILON} differential budget`
    );
  }
  if (permutationMismatches > 0) {
    failures.push(
      `order fix failed: ${permutationMismatches}/${permutations} canonical resolves depended on list order`
    );
  }
  if (wrapperMatches !== witnesses) {
    failures.push(
      `order fix failed: resolveCircle() matched ${wrapperMatches}/${witnesses} canonical results`
    );
  }
  if (frozenMatches !== witnesses) {
    failures.push(
      `order fix failed: the frozen old loop matched ${frozenMatches}/${witnesses} canonical results`
    );
  }
  return {
    ok: failures.length === 0,
    witnesses,
    unsorted,
    ascending,
    differing,
    maxDelta,
    permutations,
    permutationMismatches,
    wrapperMatches,
    frozenMatches,
    firstWitness,
    maxWitness,
    queryPairs,
    queryPairDiffs,
    maxQueryPairDelta,
    firstQueryPair,
    failures
  };
}

export function steeringEquivalenceAudit(): SteeringEquivalenceResult {
  const fixtureData = fixtureWorld(880011);
  const world = fixtureData.world;
  const d = differential(world);
  const o = orderFix(world);
  // Count/clamp contract is tested on a clean world so a nearby wall cannot
  // add its own push after the boundary clamp.
  const c = contract(emptyWorld(880012));
  const r = reentrancy(world);
  const k = coverRetry();
  const failures = [...d.failures, ...o.failures, ...c.failures, ...r.failures, ...k.failures];
  if (fixtureData.generatedFurniture === 0) failures.push('fixture world has no generated furniture');
  return {
    ok: failures.length === 0,
    epsilon: EQUIVALENCE_EPSILON,
    ticks: d.ticks,
    probes: d.probes,
    kinds: d.kinds,
    crowd: d.crowd,
    steerCalls: d.steerCalls,
    referenceQueries: d.referenceQueries,
    resolveCalls: d.resolveCalls,
    furniture: fixtureData.generatedFurniture,
    differential: d,
    orderFix: o,
    contract: c,
    reentrancy: r,
    coverRetry: k,
    failures
  };
}
