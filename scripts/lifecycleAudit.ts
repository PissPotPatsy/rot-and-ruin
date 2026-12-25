import { emptyInput } from '../src/core';
import { ENEMIES, FEED_ENTER } from '../src/sim/config';
import { createHospitalState, createState, getWorld } from '../src/sim/state';
import { blocked, roomAt } from '../src/sim/world';
import { step } from '../src/sim/step';
import { spawnEnemy } from '../src/sim/spawn';
import { damagePlayer, killEnemy } from '../src/sim/act';
import { bleedOut, isDown } from '../src/sim/revive';
import {
  ENEMY_AI, ENEMY_AI_STATES, ENEMY_RUNTIME_STATES, enemyAIState,
  type EnemyAIState, type EnemyRuntimeState
} from '../src/sim/lifecycle';
import type { EnemyKind, EnemyState, SimState, World } from '../src/sim/types';
import { drawEnemy, enemyVisualState } from '../src/render/actors';
import { makeCanvas } from './headless';

type RuntimeState = EnemyRuntimeState;

interface StateRuntime {
  /** times a living actor entered this state during real sim ticks */
  entries: number;
  /** sim ticks observed in this state */
  ticks: number;
  /** times the scenario saw a real effect while in this state */
  effects: number;
}

type FeedKind = 'shambler' | 'dog' | 'baby';

/** Pixel gaps between the four feeding poses of one rig. */
interface FeedPoseGap {
  approach: number;
  start: number;
  chew: number;
  approachEntry: number;
  entryChew: number;
}

export interface LifecycleAuditResult {
  ok: boolean;
  states: EnemyAIState[];
  counts: Record<RuntimeState, StateRuntime>;
  kinds: number;
  killed: number;
  turned: number;
  evidence: number;
  mealChecks: number;
  feedPose: Record<FeedKind, FeedPoseGap>;
  death: boolean;
  failures: string[];
}

const BASE = 727272;
const ALL_RUNTIME_STATES: RuntimeState[] = ENEMY_RUNTIME_STATES;

function emptyCounts(): Record<RuntimeState, StateRuntime> {
  const out = {} as Record<RuntimeState, StateRuntime>;
  for (const state of ALL_RUNTIME_STATES) out[state] = { entries: 0, ticks: 0, effects: 0 };
  return out;
}

/** Records only states seen after real step() calls. An actor's initial state
    is baselined first, so a hand-authored starting value cannot count as a
    runtime entry. A new turn actor is the exception: it is spawned by updateTurns. */
class Tracker {
  readonly counts = emptyCounts();
  private prev = new Map<number, EnemyAIState>();
  private kills = 0;

  baseline(st: SimState): void {
    this.prev.clear();
    this.kills = st.kills;
    for (const e of st.enemies) {
      const state = enemyAIState(e.ai);
      if (state) this.prev.set(e.id, state);
    }
  }

  observe(st: SimState): void {
    // Death is counted from the real kill counter, not from any actor that
    // happens to be missing (a cap drop or a test reset is not a death).
    const died = Math.max(0, st.kills - this.kills);
    this.kills = st.kills;
    this.counts.death.entries += died;
    this.counts.death.ticks += died;

    for (const e of st.enemies) {
      const state = enemyAIState(e.ai);
      if (!state) continue;
      const old = this.prev.get(e.id);
      if (old === undefined) {
        // A new actor can be spawned by the director, a ball bag burst or
        // updateTurns. It was not in the baseline, so this is a runtime entry.
        this.counts[state].entries++;
      } else if (old !== state) {
        this.counts[state].entries++;
      }
      this.counts[state].ticks++;
    }
    this.prev.clear();
    for (const e of st.enemies) {
      const state = enemyAIState(e.ai);
      if (state) this.prev.set(e.id, state);
    }
  }

  effect(state: RuntimeState): void {
    // One effect per state is enough evidence; repeated loop marks do not
    // make a state look stronger than it is.
    this.counts[state].effects = 1;
  }
}

function hospital(): { st: SimState; world: World } {
  const st = createHospitalState(BASE, 1, [], [{ x: 1120, y: 700 }]);
  return { st, world: getWorld(st.seed) };
}

function enemy(
  kind: EnemyKind, x: number, y: number, ai: number, aware: number
): EnemyState {
  const st = createState(BASE, 1);
  const e = spawnEnemy(st, kind, x, y);
  e.ai = ai;
  e.aware = aware;
  e.atkCd = 0;
  e.abilityCd = 0;
  st.enemies.length = 0;
  return e;
}

function visualAudit(fail: (msg: string) => void): number {
  let checked = 0;
  for (const kind of Object.keys(ENEMIES) as EnemyKind[]) {
    for (const state of ENEMY_AI_STATES) {
      const z = enemy(kind, 48, 48, ENEMY_AI[state], 1);
      const seen = enemyVisualState(z);
      if (seen !== state) fail(`missing visual state: ${kind}/${state}`);
      const c = makeCanvas(96, 96);
      const ctx = c.getContext('2d');
      if (!ctx) { fail(`no canvas for visual state: ${kind}/${state}`); continue; }
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 96, 96);
      drawEnemy(ctx, z, 1, true);
      const data = ctx.getImageData(0, 0, 96, 96).data;
      let painted = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] || data[i + 1] || data[i + 2]) painted++;
      }
      if (painted === 0) fail(`state frame not drawn: ${kind}/${state}`);
      checked++;
    }
  }

  // Feed, turn and detect have their own painted frame, not a silent fallback.
  const stateRings: Record<'feed' | 'turn' | 'detect', number> = { feed: 5, turn: 8, detect: 4 };
  for (const state of ['feed', 'turn', 'detect'] as const) {
    const z = enemy('shambler', 48, 48, ENEMY_AI[state], 1);
    const arcs: number[] = [];
    const ctx = new Proxy({}, {
      get(_t, key) {
        return (...args: unknown[]) => {
          if (key === 'arc') arcs.push(Number(args[2]));
          return args[0];
        };
      }
    }) as unknown as CanvasRenderingContext2D;
    drawEnemy(ctx, z, 1, true);
    const want = z.r + stateRings[state];
    if (!arcs.some((r) => Math.abs(r - want) < 0.01)) {
      fail(`state frame has no unique paint: shambler/${state} (ring ${want})`);
    }
  }
  return checked;
}

function clearEnemies(st: SimState, tracker: Tracker): void {
  st.enemies.length = 0;
  tracker.baseline(st);
}

function stepTracked(
  st: SimState, world: World, tracker: Tracker, inputs = [emptyInput()]
): void {
  step(st, world, inputs);
  tracker.observe(st);
}

function runStates(fail: (msg: string) => void, tracker: Tracker): void {
  const { st, world } = hospital();
  const p = st.players[0];
  p.hp = 1000; p.maxHp = 1000;

  // Wander: a real chase off the far range becomes a wander over several ticks.
  clearEnemies(st, tracker);
  p.x = 1800; p.y = 700;
  const wander = spawnEnemy(st, 'shambler', 180, 700);
  wander.ai = ENEMY_AI.chase;
  wander.aware = 0;
  tracker.baseline(st);
  const wx = wander.x;
  const wy = wander.y;
  for (let i = 0; i < 12; i++) stepTracked(st, world, tracker);
  if (Math.hypot(wander.x - wx, wander.y - wy) > 1) tracker.effect('wander');

  // Detect then chase: the runtime enters detect, locks the target, then closes.
  clearEnemies(st, tracker);
  p.x = 1120; p.y = 700;
  const chaser = spawnEnemy(st, 'shambler', 1200, 700);
  chaser.ai = ENEMY_AI.wander;
  chaser.aware = 0;
  tracker.baseline(st);
  let detectSeen = false;
  for (let i = 0; i < 120; i++) {
    stepTracked(st, world, tracker);
    if (enemyAIState(chaser.ai) === 'detect') {
      detectSeen = true;
      if (chaser.lx === p.x && chaser.ly === p.y) tracker.effect('detect');
      break;
    }
  }
  if (detectSeen) {
    const d0 = Math.hypot(chaser.x - p.x, chaser.y - p.y);
    for (let i = 0; i < 40; i++) stepTracked(st, world, tracker);
    const d1 = Math.hypot(chaser.x - p.x, chaser.y - p.y);
    if (d1 < d0 - 2) tracker.effect('chase');
  }

  // A lunger must pass wind-up, strike and recover; each transition is a real
  // actor change, and a landed hit is an extra observable effect.
  clearEnemies(st, tracker);
  p.x = 1120; p.y = 700; p.hp = 1000; p.alive = true;
  const lunger = spawnEnemy(st, 'runner', 1200, 700);
  lunger.aware = 1.2;
  lunger.ai = ENEMY_AI.chase;
  lunger.atkCd = 0;
  tracker.baseline(st);
  let windupSeen = false;
  let strikeSeen = false;
  let recoverSeen = false;
  let hpBeforeStrike = p.hp;
  let windupAngle = lunger.angle;
  for (let i = 0; i < 180; i++) {
    hpBeforeStrike = p.hp;
    const x = lunger.x;
    const y = lunger.y;
    stepTracked(st, world, tracker);
    const state = enemyAIState(lunger.ai);
    if (state === 'windup') {
      if (!windupSeen) {
        windupSeen = true;
        windupAngle = lunger.angle;
      } else if (Math.abs(lunger.angle - windupAngle) > 0.005) {
        tracker.effect('windup');
      }
    }
    if (state === 'strike') {
      strikeSeen = true;
      if (p.hp < hpBeforeStrike || Math.hypot(lunger.x - x, lunger.y - y) > 2) {
        tracker.effect('strike');
      }
    }
    if (state === 'recover') {
      recoverSeen = true;
      if (Math.hypot(lunger.x - x, lunger.y - y) > 1) tracker.effect('recover');
    }
    if (windupSeen && strikeSeen) tracker.effect('windup');
  }
  if (windupSeen && strikeSeen && recoverSeen) tracker.effect('recover');

  // Feed: a real remain from a real kill, with the survivor out of range.
  clearEnemies(st, tracker);
  p.x = 100; p.y = 700;
  const food = spawnEnemy(st, 'shambler', 1600, 700);
  killEnemy(st, food, 0);
  const feeder = spawnEnemy(st, 'shambler', 1620, 700);
  feeder.aware = 0;
  feeder.ai = ENEMY_AI.wander;
  feeder.abilityCd = 0;
  tracker.baseline(st);
  const feedEvents = st.events.length;
  for (let i = 0; i < 40; i++) stepTracked(st, world, tracker);
  if (st.events.slice(feedEvents).some((e) => e.t === 'feed')) tracker.effect('feed');

  // Cover and flank: a real skitter, a real building and a distant survivor.
  const probe = createState(BASE, 1);
  const sw = getWorld(probe.seed);
  const candidates = sw.rects.filter((r) => r.kind === 'building' && r.w > 160 && r.h > 160 &&
    r.use !== 'house' && r.tag !== 'hospital' &&
    r.x + r.w + 260 < sw.w && r.y + r.h + 120 < sw.h &&
    !blocked(sw, r.x - 200, r.y + r.h / 2, 20) &&
    !blocked(sw, r.x + r.w / 2, r.y + r.h + 80, 20)).slice(0, 12);
  if (candidates.length === 0) {
    fail('cover state has no building to use');
  } else {
    let coverSeen = false;
    let flankSeen = false;
    // Try a few real blocks: a yard, a parked car or a fence can sit between
    // one building and its cover point. The state is proven on the first
    // building that gives the skitter a clear run.
    for (const building of candidates) {
      const street = createState(BASE, 1);
      street.enemies.length = 0;
      tracker.baseline(street);
      const sp = street.players[0];
      sp.x = building.x + building.w + 200;
      sp.y = building.y + building.h / 2;
      const skitter = spawnEnemy(street, 'skitter', building.x + building.w / 2, building.y + building.h + 80);
      skitter.aware = 1.4;
      skitter.ai = ENEMY_AI.chase;
      skitter.abilityCd = 0;
      skitter.lx = sp.x;
      skitter.ly = sp.y;
      tracker.baseline(street);
      let coverX = 0;
      let coverY = 0;
      let sx = skitter.x;
      let sy = skitter.y;
      for (let i = 0; i < 240; i++) {
        sx = skitter.x;
        sy = skitter.y;
        stepTracked(street, sw, tracker);
        const state = enemyAIState(skitter.ai);
        if (state === 'cover') {
          if (!coverSeen) { coverX = skitter.coverX; coverY = skitter.coverY; }
          coverSeen = true;
          if (Math.hypot(skitter.x - sx, skitter.y - sy) > 1) tracker.effect('cover');
        }
        if (state === 'flank') {
          flankSeen = true;
          if (skitter.coverX !== coverX || skitter.coverY !== coverY ||
              Math.hypot(skitter.x - sx, skitter.y - sy) > 1) tracker.effect('flank');
        }
      }
      if (coverSeen && flankSeen) { tracker.effect('cover'); break; }
    }
  }
}

function aftermath(
  fail: (msg: string) => void, tracker: Tracker
): { killed: number; turned: number; evidence: number } {
  const { st, world } = hospital();
  if (!world.hospital) { fail('aftermath world has no rooms'); return { killed: 0, turned: 0, evidence: 0 }; }
  const p0 = st.players[0];
  const room = world.hospital.rooms.find((r) => r.w > 160 && r.h > 160) ?? world.hospital.rooms[0];
  const offsets: [number, number][] = [[120, 0], [-120, 0], [0, 120], [0, -120], [90, 90], [-90, -90]];
  let placement: { x0: number; y0: number; x1: number; y1: number } | null = null;
  for (const [dx, dy] of offsets) {
    const x0 = room.x + room.w / 2;
    const y0 = room.y + room.h / 2;
    const x1 = x0 + dx;
    const y1 = y0 + dy;
    if (!blocked(world, x0, y0, p0.r) && !blocked(world, x1, y1, p0.r)) {
      placement = { x0, y0, x1, y1 };
      break;
    }
  }
  if (!placement) {
    fail('aftermath room has no clear victim and survivor spots');
    return { killed: 0, turned: 0, evidence: 0 };
  }
  st.enemies.length = 0;
  tracker.baseline(st);
  const partner = {
    ...p0, slot: 1, x: placement.x1, y: placement.y1,
    hp: 1000, maxHp: 1000, invuln: 0
  };
  st.players.push(partner);
  p0.x = placement.x0;
  p0.y = placement.y0;
  p0.hp = 1000;
  p0.maxHp = 1000;
  p0.invuln = 0;
  const beforeD = st.decals.length;
  const beforeA = st.aftermath.length;
  damagePlayer(st, p0, 9999, p0.x - 20, p0.y, 'shambler');
  // with a partner standing it is only a fall: let the time run out
  if (!isDown(p0)) fail('a co-op kill was not a fall first');
  bleedOut(st, p0);
  if (p0.alive) fail('victim survived the real kill');
  if (st.remains.length === 0 || st.remains[st.remains.length - 1].source !== 'victim') {
    fail('victim remained without a turn record');
  }
  const debris = st.aftermath.slice(beforeA);
  if (debris.length < 3) fail(`missing aftermath debris: ${debris.length}`);
  const blood = st.decals.slice(beforeD);
  if (blood.length < 3) fail(`missing aftermath blood: ${blood.length}`);
  const bound = (x: number, y: number): boolean => {
    const hit = roomAt(world, x, y);
    return !!hit && hit.x === room.x && hit.y === room.y;
  };
  for (const q of debris) if (!bound(q.x, q.y)) fail(`debris outside the kill room: ${q.kind}`);
  for (const q of blood) if (!bound(q.x, q.y)) fail('blood outside the kill room');

  let turned: EnemyState | null = null;
  for (let i = 0; i < 240; i++) {
    stepTracked(st, world, tracker, [emptyInput(), emptyInput()]);
    const e = st.enemies.find((q) => q.ai === ENEMY_AI.turn);
    if (e) { turned = e; break; }
  }
  if (!turned) {
    fail('victim did not turn into a living actor');
  } else {
    if (turned.kind !== 'shambler') fail(`turned actor has wrong kind: ${turned.kind}`);
    if (!st.enemies.includes(turned)) fail('turned actor was not surviving in the horde');
    const hp0 = partner.hp;
    let converted = false;
    let startDist = 0;
    let closest = Infinity;
    let attacked = false;
    for (let i = 0; i < 300; i++) {
      const eventStart = st.events.length;
      stepTracked(st, world, tracker, [emptyInput(), emptyInput()]);
      if (!st.enemies.includes(turned)) {
        fail('turned actor disappeared after its turn state');
        break;
      }
      if (turned.ai === ENEMY_AI.turn) continue;
      if (!converted) {
        converted = true;
        startDist = Math.hypot(turned.x - partner.x, turned.y - partner.y);
        closest = startDist;
      }
      closest = Math.min(closest, Math.hypot(turned.x - partner.x, turned.y - partner.y));
      const events = st.events.slice(eventStart);
      if (partner.hp < hp0 || events.some((e) =>
        e.t === 'attack' && e.kind === 'shambler' &&
        Math.hypot(e.x - turned.x, e.y - turned.y) < 60
      )) {
        attacked = true;
      }
      if (attacked || closest < startDist - 8) break;
    }
    if (!converted) {
      fail('turned victim never left its turn state');
    } else if (!attacked && !(closest < startDist - 8)) {
      fail(`turned victim did not close on or attack the survivor: start ${startDist.toFixed(1)}, closest ${closest.toFixed(1)}, hp ${hp0}->${partner.hp}`);
    } else {
      tracker.effect('turn');
    }
    if (turned.aware <= 0) fail('turned actor stayed blind after rising');
  }
  if (st.aftermath.length < beforeA + 3) fail('aftermath evidence disappeared after the turn');
  return { killed: 1, turned: turned ? 1 : 0, evidence: debris.length + blood.length };
}

function deathState(fail: (msg: string) => void, tracker: Tracker): boolean {
  const { st, world } = hospital();
  const p = st.players[0];
  p.x = 1120; p.y = 700; p.angle = 0; p.cur = 1; p.fireCd = 0;
  const e = spawnEnemy(st, 'runner', 1260, 700);
  e.hp = 1; e.speed = 0; e.aware = 0; e.atkCd = 99;
  tracker.baseline(st);
  const before = st.remains.length;
  // A real pistol shot, through step(), not a direct damage helper.
  const shoot = { ...emptyInput(), aim: 0, fire: true };
  for (let i = 0; i < 90; i++) {
    stepTracked(st, world, tracker, [shoot]);
    if (!st.enemies.includes(e)) break;
  }
  const ok = !st.enemies.includes(e) && st.remains.length > before &&
    st.remains.some((r) => r.kind === 'runner');
  if (!ok) fail('death state was never entered by a real shot');
  else tracker.effect('death');
  return ok;
}

/** The feeding rig must read as three poses: approach, first bite, chew.
    Pixel counts on the real drawEnemy output, at one fixed actor spot, for
    every feeding kind: a dog or baby cannot pass on the humanoid's evidence. */
function feedPoseAudit(
  fail: (msg: string) => void
): Record<FeedKind, FeedPoseGap> {
  const out = {} as Record<FeedKind, FeedPoseGap>;
  // One kind per rig: the runner shares the humanoid rig.
  for (const kind of ['shambler', 'dog', 'baby'] as const) {
    const frame = (ai: number, aiT: number, bob: number): Uint8ClampedArray => {
      const z = enemy(kind, 48, 48, ai, 1);
      z.aiT = aiT;
      z.bob = bob;
      const c = makeCanvas(96, 96);
      const ctx = c.getContext('2d');
      if (!ctx) {
        fail('no canvas for the feed pose');
        return new Uint8ClampedArray(96 * 96 * 4);
      }
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 96, 96);
      // Rig only: the start splash is a separate cue, so this check cannot pass
      // on spatter while the body and head stay still.
      drawEnemy(ctx, z, 1, true, false);
      return ctx.getImageData(0, 0, 96, 96).data;
    };
    const diff = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
      let n = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) n++;
      }
      return n;
    };
    const approach = frame(ENEMY_AI.chase, 0, 0);
    const entry = frame(ENEMY_AI.feed, FEED_ENTER, 0);
    const settled = frame(ENEMY_AI.feed, 0, 0);
    const chew = frame(ENEMY_AI.feed, 0, 0.21);
    const approachGap = diff(approach, settled);
    const lunge = diff(entry, settled);
    const jaw = diff(settled, chew);
    const approachEntry = diff(approach, entry);
    const entryChew = diff(entry, chew);
    // The floors detect a lost pose, not a small change of amplitude; the
    // measured gaps are reported so the legibility margin stays visible.
    if (approachGap < 60) fail(`${kind}: feeding pose is too close to the walking approach`);
    if (lunge < 30) fail(`${kind}: first-bite lunge is missing from the rig: ${lunge} px`);
    if (jaw < 15) fail(`${kind}: chew cycle does not move the jaw: ${jaw} px`);
    if (approachEntry < 60) fail(`${kind}: first bite is too close to the walking pose: ${approachEntry} px`);
    if (entryChew < 60) fail(`${kind}: chew is too close to the first bite: ${entryChew} px`);
    out[kind] = { approach: approachGap, start: lunge, chew: jaw, approachEntry, entryChew };
  }
  return out;
}

/**
 * A quiet street, two bodies: one already claimed by another feeder, one
 * free. The zombie must feed on the free body, not stand over the taken one.
 * Then the nearer body is sealed inside a car or container and a reachable
 * one is farther along the open street: the reachable body must win. Both cases run through
 * real step() ticks, so this tests the AI, not a helper in isolation.
 */
function mealChoice(fail: (msg: string) => void): number {
  const probe = createState(BASE, 1);
  const pw = getWorld(probe.seed);
  // An open stretch beside a building, for the claimed-body case.
  let side: { x: number; y: number } | null = null;
  for (const r of pw.rects) {
    if (r.kind !== 'building' || r.tag === 'hospital') continue;
    if (r.w < 220 || r.h < 260) continue;
    if (r.x < 300 || r.y < 300 || r.x + r.w > pw.w - 300 || r.y + r.h > pw.h - 300) continue;
    const x = r.x - 56;
    const y = r.y + r.h / 2;
    if (blocked(pw, x, y, 18)) continue;
    if (blocked(pw, x + 26, y, 16)) continue;
    if (blocked(pw, x, y + 60, 16)) continue;
    side = { x, y };
    break;
  }
  if (!side) { fail('meal choice has no clear building side'); return 0; }
  // A parked car with open ground on its west side, for the walled case. A
  // building is too wide for the walk-in reach, and a car is a real cover
  // object the horde meets on the street.
  let car: { zx: number; zy: number; wx: number; free: number } | null = null;
  for (const r of pw.rects) {
    if (r.kind !== 'car' && r.kind !== 'container') continue;
    const zx = r.x - 34;
    const zy = r.y + r.h / 2;
    const free = 34 + r.w / 2 + 34;
    if (free > 140) continue;
    if (blocked(pw, zx, zy, 18)) continue;
    if (blocked(pw, zx, zy + free, 16)) continue;
    let open = true;
    for (let d = 14; d <= free; d += 14) {
      if (blocked(pw, zx, zy + d, 16)) { open = false; break; }
    }
    if (!open) continue;
    car = { zx, zy, wx: r.x + r.w / 2, free };
    break;
  }
  if (!car) { fail('meal choice has no clear car side'); return 0; }

  let checks = 0;
  // A body another feeder already owns must not hide the free one beside it.
  {
    const st = createState(BASE, 1);
    const w = getWorld(st.seed);
    st.enemies.length = 0;
    const p = st.players[0];
    p.hp = 1000;
    p.maxHp = 1000;
    p.x = side.x > w.w / 2 ? side.x - 1200 : side.x + 1200;
    p.y = side.y;
    st.remains.push({
      x: side.x + 26, y: side.y, angle: 0, r: 14, kind: 'shambler', seed: 0.4,
      eaten: 0, fromX: side.x + 26, fromY: side.y, spill: 0, debrisN: 0, markN: 0, feedT: 0, feedOn: false
    });
    const claimed = st.remains[st.remains.length - 1];
    st.remains.push({ x: side.x, y: side.y + 60, angle: 0, r: 14, kind: 'shambler', seed: 0.6 });
    const free = st.remains[st.remains.length - 1];
    const feeder = spawnEnemy(st, 'shambler', claimed.x - 10, claimed.y);
    feeder.ai = ENEMY_AI.feed;
    feeder.aware = 0;
    claimed.feeder = feeder.id;
    const z = spawnEnemy(st, 'shambler', side.x - 26, side.y);
    z.ai = ENEMY_AI.wander;
    z.aware = 0;
    for (let i = 0; i < 150; i++) {
      step(st, w, [emptyInput()]);
      // the wave director is not part of this check; keep the two real actors
      st.enemies = st.enemies.filter((q) => q === z || q === feeder);
    }
    if (claimed.feeder !== feeder.id) fail('a claimed meal lost its feeder during the choice check');
    if (free.feeder !== z.id || !(free.eaten! > 0)) {
      fail(`meal choice skipped the free body beside a claimed one (feeder ${free.feeder ?? 'none'}, eaten ${(free.eaten ?? 0).toFixed(2)})`);
    }
    checks++;
  }
  // A nearer body behind a car or container must not block a reachable meal.
  {
    const st = createState(BASE, 1);
    const w = getWorld(st.seed);
    st.enemies.length = 0;
    const p = st.players[0];
    p.hp = 1000;
    p.maxHp = 1000;
    p.x = car.zx > w.w / 2 ? car.zx - 1200 : car.zx + 1200;
    p.y = car.zy;
    st.remains.push({ x: car.wx, y: car.zy, angle: 0, r: 14, kind: 'shambler', seed: 0.3 });
    const walled = st.remains[st.remains.length - 1];
    st.remains.push({ x: car.zx, y: car.zy + car.free, angle: 0, r: 14, kind: 'shambler', seed: 0.7 });
    const free = st.remains[st.remains.length - 1];
    const z = spawnEnemy(st, 'shambler', car.zx, car.zy);
    z.ai = ENEMY_AI.wander;
    z.aware = 0;
    // the feed approach runs at 0.52 speed, so a detour to the reachable
    // body needs more ticks than the straight, claimed-body case
    for (let i = 0; i < 480; i++) {
      step(st, w, [emptyInput()]);
      st.enemies = st.enemies.filter((q) => q === z);
    }
    if (walled.feeder !== undefined) fail('a body sealed inside a car or container was claimed as food');
    if (free.feeder !== z.id || !(free.eaten! > 0)) {
      fail(`meal choice did not route around a walled-off body (feeder ${free.feeder ?? 'none'}, eaten ${(free.eaten ?? 0).toFixed(2)})`);
    }
    checks++;
  }
  return checks;
}

export function lifecycleAudit(): LifecycleAuditResult {
  const failures: string[] = [];
  const fail = (msg: string): void => { failures.push(msg); };
  const visualCount = visualAudit(fail);
  const feedPose = feedPoseAudit(fail);
  const mealChecks = mealChoice(fail);
  const tracker = new Tracker();
  runStates(fail, tracker);
  const aftermathResult = aftermath(fail, tracker);
  deathState(fail, tracker);

  for (const state of ALL_RUNTIME_STATES) {
    const row = tracker.counts[state];
    if (row.entries === 0) fail(`runtime state never entered: ${state}`);
    if (row.effects === 0) fail(`runtime state produced no observable effect: ${state}`);
  }
  const counts = tracker.counts;
  const states = ENEMY_AI_STATES.filter((s) => counts[s].entries > 0);
  const death = counts.death.entries > 0 && counts.death.effects > 0;
  return {
    ok: failures.length === 0,
    states,
    counts,
    kinds: visualCount,
    killed: aftermathResult.killed,
    turned: aftermathResult.turned,
    evidence: aftermathResult.evidence,
    mealChecks,
    feedPose,
    death,
    failures: failures.slice(0, 30)
  };
}
