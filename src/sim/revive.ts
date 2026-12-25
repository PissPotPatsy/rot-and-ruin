import { dist } from '../core';
import { REVIVE_HP, REVIVE_RANGE, REVIVE_TIME, downLimit } from './config';
import { spillVictimAftermath } from './act';
import { addEvent, getWorld } from './state';
import { blocked } from './world';
import type { PlayerState, SimState, World } from './types';

/* ============================================================
   going down in co-op. A survivor at zero health falls and has a
   short time left; a partner who stands still beside them picks
   them up. Down means not alive, so the horde, the noise and the
   director already treat them as out of the fight, and every one
   of them turns on whoever is still standing.
   ============================================================ */

/** On the ground, but the partner can still get there. */
export function isDown(p: PlayerState | undefined): boolean {
  return !!p && !p.alive && (p.downT ?? 0) > 0;
}

/** Nothing solid between the two: nobody is saved through a wall. */
function clear(world: World, a: PlayerState, b: PlayerState): boolean {
  const n = Math.max(2, Math.ceil(dist(a.x, a.y, b.x, b.y) / 10));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (blocked(world, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 1)) return false;
  }
  return true;
}

/** Close enough to help, moving or not. The HUD asks the same question. */
export function canReach(world: World, helper: PlayerState, down: PlayerState): boolean {
  return helper !== down && helper.alive && dist(helper.x, helper.y, down.x, down.y) <= REVIVE_RANGE && clear(world, helper, down);
}

export function updateRevive(st: SimState, world: World, dt: number): void {
  if (st.players.length < 2) return;
  for (const p of st.players) {
    if (!isDown(p)) continue;
    const helper = st.players.find((q) =>
      q.dodgeT <= 0 && Math.hypot(q.vx, q.vy) < 45 && canReach(world, q, p));
    if (helper) {
      // the clock waits while someone is working on them
      p.reviveBy = helper.slot;
      p.reviveT = (p.reviveT ?? 0) + dt;
      if (p.reviveT >= REVIVE_TIME) standUp(st, p);
      continue;
    }
    p.reviveBy = -1;
    p.reviveT = Math.max(0, (p.reviveT ?? 0) - dt * 0.5);
    p.downT = Math.max(0, (p.downT ?? 0) - dt);
    if (p.downT <= 0) bleedOut(st, p);
  }
}

function standUp(st: SimState, p: PlayerState): void {
  p.alive = true;
  p.hp = Math.max(1, Math.round(p.maxHp * REVIVE_HP));
  p.stamina = Math.max(p.stamina, p.staminaMax * 0.5);
  p.downT = 0;
  p.reviveT = 0;
  p.reviveBy = -1;
  p.vx = p.vy = 0;
  p.hitFlash = 0;
  // long enough to step away from whatever put them down
  p.invuln = 2;
  addEvent(st, { t: 'revive', x: p.x, y: p.y, player: p.slot });
}

/** The time is up. Also ends a fall at once, for the tests and stills that
    need the body and what becomes of it. */
export function bleedOut(st: SimState, p: PlayerState): void {
  p.downT = 0;
  p.reviveT = 0;
  // the body is left where it fell and turns, as any other victim's does
  if (p.lastHit) spillVictimAftermath(st, p, getWorld(st.seed));
  addEvent(st, { t: 'death', x: p.x, y: p.y, player: p.slot });
}

/** 0..1 of the time left, for the ring on the ground. */
export function downShare(p: PlayerState): number {
  return Math.min(1, Math.max(0, (p.downT ?? 0) / downLimit(p.downs ?? 1)));
}
