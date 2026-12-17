import { TAU, rngNext, rngRange } from '../core';
import { ENEMIES, ENEMY_SPEED_CAP, WAVE_MODIFIERS } from './config';
import type { EnemyKind, EnemyState, SimState } from './types';
import { nextId } from './state';

/* ============================================================
   enemy factory — its own module, because both the AI (waves,
   summons) and the combat code (a behemoth breaking into
   skitters) build enemies. Keeping it here means neither of
   those has to import the other.
   ============================================================ */

export function spawnEnemy(st: SimState, kind: EnemyKind, x: number, y: number, scale = 1): EnemyState {
  const def = ENEMIES[kind];
  const wave = st.wave;
  const mod = WAVE_MODIFIERS[st.modifier] || WAVE_MODIFIERS[0];
  const hpMul = (1 + (wave - 1) * 0.175) * mod.hp * (def.boss ? 1 + (wave - 1) * 0.2 : 1);
  const spMul = (1 + Math.min(0.42, (wave - 1) * 0.016)) * mod.speed;
  const hp = def.hp * hpMul * scale;
  const e: EnemyState = {
    id: nextId(st),
    kind,
    x, y,
    vx: 0, vy: 0,
    angle: rngNext(st) * TAU,
    r: def.r,
    hp, maxHp: hp,
    // later waves make the dead faster, but no ordinary zombie ever cruises as
    // fast as a running survivor: a lunge can still close the gap, a chase cannot
    speed: Math.min(def.boss ? Infinity : ENEMY_SPEED_CAP, def.speed * spMul * rngRange(st, 0.94, 1.06)),
    dmg: def.dmg * (1 + (wave - 1) * 0.052) * mod.blast,
    ai: 1, aiT: 0,
    atkCd: rngRange(st, 0.1, 0.7),
    abilityCd: rngRange(st, 1.2, 2.4),
    flash: 0,
    bob: rngNext(st) * TAU,
    wander: rngNext(st) * TAU,
    blind: 1,
    buff: 0,
    variant: Math.floor(rngNext(st) * 3),
    boss: !!def.boss,
    phase: 1,
    chargeX: 0, chargeY: 0,
    coverX: 0, coverY: 0,
    spawned: st.tick,
    aware: 0,
    lx: x, ly: y
  };
  st.enemies.push(e);
  return e;
}
