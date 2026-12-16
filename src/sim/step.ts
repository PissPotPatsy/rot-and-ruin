import { dist } from '../core';
import { STEP } from './config';
import type { PlayerInput, SimState, SimEvent, World } from './types';
import { updateClouds, updateFlares, updateGrenades, updatePickups, updateProjectiles, setNoiseWorld, stepPlayer } from './act';
import { updateDirector, updateEnemies, updateFeeding, updateTurns } from './ai';
import { buildFlow, resolveCircle } from './world';
import { perf } from './perf';
import { tickPhase } from './state';
import { updateSurvivors } from './survivors';
import { updateSearch } from './craft';
import { updateBarricades } from './barricade';

const FLOW_INTERVAL = 0.22;

/** Stand-in for a player with no input this step: one object, not one per
    step. Only `aim` varies, and stepPlayer only reads the input. */
const IDLE_INPUT: PlayerInput = {
  mx: 0, my: 0, aim: 0, fire: false, sprint: false, presses: 0, assist: false
};

/** Advance the whole simulation by one fixed step. Pure: same state + inputs = same result. */
export function step(st: SimState, world: World, inputs: PlayerInput[], dt = STEP): void {
  if (st.over || st.paused) return;
  st.tick++;
  setNoiseWorld(world);
  st.time += dt;
  tickPhase(st);
  // indoors the clock is irrelevant: a hospital or an upper floor is always dark
  if (world.style === 'hospital' || world.style === 'walkin') st.darkness = 0.94;

  st.flowT -= dt;
  if (st.flowT <= 0) {
    const flowStart = perf.timing ? performance.now() : 0;
    buildFlow(st, world);
    if (perf.timing) perf.aiMs += performance.now() - flowStart;
    st.flowT = FLOW_INTERVAL;
  }

  // hospital floors and upper floors are hand-populated: no waves from the sky
  if (world.style !== 'hospital' && world.style !== 'walkin') updateDirector(st, world, dt);

  for (let i = 0; i < st.players.length; i++) {
    const p = st.players[i];
    let input = inputs[i];
    if (!input) {
      IDLE_INPUT.aim = p.angle;
      input = IDLE_INPUT;
    }
    stepPlayer(st, world, p, input, dt);
  }

  // standing still beside furniture goes through it
  updateSearch(st, world, dt);

  // players shoulder past each other instead of stacking
  if (st.players.length > 1) {
    for (let i = 0; i < st.players.length; i++) {
      for (let j = i + 1; j < st.players.length; j++) {
        const a = st.players[i];
        const b = st.players[j];
        if (!a.alive || !b.alive) continue;
        const d = dist(a.x, a.y, b.x, b.y);
        const min = a.r + b.r;
        if (d < min && d > 0.001) {
          const push = (min - d) / 2;
          const nx = (b.x - a.x) / d;
          const ny = (b.y - a.y) / d;
          a.x -= nx * push;
          a.y -= ny * push;
          b.x += nx * push;
          b.y += ny * push;
          // two survivors in a doorway must not shove one into the frame
          resolveCircle(world, a);
          resolveCircle(world, b);
        }
      }
    }
  }

  const aiStart = perf.timing ? performance.now() : 0;
  updateEnemies(st, world, dt);
  updateSurvivors(st, world, dt);
  updateBarricades(st, world, dt);
  updateFeeding(st, world, dt);
  updateTurns(st, dt);
  if (perf.timing) perf.aiMs += performance.now() - aiStart;
  updateProjectiles(st, world, dt);
  updateGrenades(st, world, dt);
  updateFlares(st, world, dt);
  updateClouds(st, dt);
  updatePickups(st, dt);

  // a hard cap keeps the array small for snapshots
  if (st.projectiles.length > 500) st.projectiles.splice(0, st.projectiles.length - 500);
  if (st.pickups.length > 90) st.pickups.splice(0, st.pickups.length - 90);
}

export function drainEvents(st: SimState): SimEvent[] {
  if (st.events.length === 0) return [];
  const out = st.events;
  st.events = [];
  return out;
}
