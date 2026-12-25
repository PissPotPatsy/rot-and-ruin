/* Performance bench: the same modules the game ships, driven headless. Everything
   here is measured, never assumed — numbers land in .tmp/bench.json. */
import { createState, getWorld } from '../src/sim/state';
import { step } from '../src/sim/step';
import { spawnEnemy } from '../src/sim/spawn';
import { Renderer } from '../src/render/renderer';
import { makeTouchUI } from '../src/input';
import { MAX_ENEMIES, STEP } from '../src/sim/config';
import { mulberry32 } from '../src/core';
import type { InputState, Settings } from '../src/core';
import type { EnemyKind } from '../src/sim/types';
import { makeCanvas } from './headless';
import { budgetLine, checkBudget } from './budget';

export { budgetLine, checkBudget };

const settings: Settings = {
  quality: 'high', sound: false, music: false, volume: 0, shake: true, numbers: true, minimap: true, fps: false, autoFire: true, haptics: false, fullscreen: false
};

const KINDS: EnemyKind[] = ['shambler', 'runner', 'brute', 'spitter', 'screamer', 'bloater', 'stalker'];

function crowd(st: ReturnType<typeof createState>, n: number): void {
  const p = st.players[0];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (i % 5) * 0.13;
    const r = 130 + (i % 9) * 64;
    const e = spawnEnemy(st, KINDS[i % KINDS.length], p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
    e.hp = e.maxHp = 1e9;
  }
}

/** A fight that has been running: blood on the ground, smoke in the air. The
    render benches measure this, because an empty street is not a frame. */
function season(st: ReturnType<typeof createState>, world: ReturnType<typeof getWorld>): void {
  const input: InputState = { mx: 0.4, my: 0.2, aim: 0, fire: true, sprint: false, presses: 0, assist: true };
  for (let i = 0; i < 300; i++) {
    step(st, world, [input, input], STEP);
    st.events = [];
  }
}

/** The worst honest frame: a full night horde at the enemy ceiling. */
function denseNight(): { st: ReturnType<typeof createState>; world: ReturnType<typeof getWorld> } {
  const st = createState(5150, 1);
  const world = getWorld(5150);
  const p = st.players[0];
  p.x = world.w / 2;
  p.y = world.h / 2;
  p.flashlight = true;
  st.wave = 18;
  st.time = 160;
  st.darkness = 0.95;
  crowd(st, MAX_ENEMIES);
  st.paused = true;
  return { st, world };
}

/** Canvas methods the bench counts. A draw-call regression shows as a rise. */
const CTX_OPS = [
  'fill', 'stroke', 'fillRect', 'strokeRect', 'drawImage', 'fillText', 'ellipse', 'arc',
  'beginPath', 'save', 'restore', 'translate', 'rotate', 'scale', 'setTransform',
  'createRadialGradient', 'createLinearGradient', 'setLineDash', 'clearRect', 'clip'
] as const;

/** Run one draw and return how many counted canvas calls it made. */
function countOps(r: Renderer, draw: () => void): Record<string, number> {
  const ctx = (r as unknown as { ctx: CanvasRenderingContext2D }).ctx;
  const counts: Record<string, number> = {};
  const originals = new Map<string, (...a: unknown[]) => unknown>();
  for (const n of CTX_OPS) {
    const fn = (ctx as unknown as Record<string, (...a: unknown[]) => unknown>)[n];
    if (typeof fn !== 'function') continue;
    originals.set(n, fn);
    (ctx as unknown as Record<string, unknown>)[n] = function (this: unknown, ...a: unknown[]): unknown {
      counts[n] = (counts[n] || 0) + 1;
      return fn.apply(this, a);
    };
  }
  draw();
  for (const [n, fn] of originals) (ctx as unknown as Record<string, unknown>)[n] = fn;
  return counts;
}

const opSum = (counts: Record<string, number>): number =>
  Object.values(counts).reduce((a, b) => a + b, 0);

function heavy(): { st: ReturnType<typeof createState>; world: ReturnType<typeof getWorld> } {
  const st = createState(99, 2);
  const world = getWorld(99);
  for (const pl of st.players) {
    pl.hp = pl.maxHp = 1e9;
    pl.arsenal.push({ id: 'smg', mag: 32, reserve: 9999 });
    pl.cur = pl.arsenal.length - 1;
  }
  st.wave = 10;
  crowd(st, 90);
  return { st, world };
}

export function bench(): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  /* ---- simulation: two players, 90 enemies, held triggers ---- */
  {
    const { st, world } = heavy();
    const input: InputState = { mx: 0.4, my: 0.2, aim: 0, fire: true, sprint: false, presses: 0, assist: true };
    for (let i = 0; i < 120; i++) {
      step(st, world, [input, input], STEP);
      st.events = [];
    }
    const runs = 5;
    const per = 600;
    let best = Infinity;
    for (let r = 0; r < runs; r++) {
      const t0 = performance.now();
      for (let i = 0; i < per; i++) {
        step(st, world, [input, input], STEP);
        st.events = [];
      }
      best = Math.min(best, (performance.now() - t0) / per);
    }
    out.simMsPerStep = Math.round(best * 1000) / 1000;
    out.simUsPerStep = Math.round(best * 1000);
    out.simEnemies = st.enemies.length;
    out.simProjectiles = st.projectiles.length;
    out.simDecals = st.decals.length;
  }

  /* ---- render: desktop 1440x900 and phone 390x844, same heavy scene ---- */
  for (const [label, w, h, touch] of [['desktop', 1440, 900, false], ['phone', 390, 844, true]] as const) {
    const { st, world } = heavy();
    const win = globalThis.window as unknown as Record<string, unknown>;
    win.innerWidth = w;
    win.innerHeight = h;
    win.devicePixelRatio = touch ? 2 : 1;
    const c = makeCanvas(w, h);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    if (touch) (r as unknown as { touch: unknown }).touch = makeTouchUI(w, h);
    r.resize();
    const p = st.players[0];
    // best of three, because a single run of this bench swings ~15%
    const measure = (): number => {
      for (let i = 0; i < 30; i++) r.render(st, world, p, settings, STEP);
      let best = Infinity;
      for (let run = 0; run < 3; run++) {
        const t0 = performance.now();
        for (let i = 0; i < 60; i++) r.render(st, world, p, settings, STEP);
        best = Math.min(best, (performance.now() - t0) / 60);
      }
      return Math.round(best * 100) / 100;
    };
    // an untouched street, then the same street after a fight. Fresh is
    // measured twice and the faster run kept: the first pass on a busy machine
    // can stall, and a single stall must not fail the budget.
    out[label + 'FreshMsPerFrame'] = Math.min(measure(), measure());
    season(st, world);
    out[label + 'MsPerFrame'] = measure();
    out[label + 'Buffer'] = `${r.canvas.width}x${r.canvas.height}`;
    out[label + 'Decals'] = st.decals.length;
    out[label + 'Clouds'] = st.clouds.length;
  }

  /* ---- dense night: a full 160-enemy horde under the lights ---- */
  for (const quality of ['high', 'med', 'low'] as const) {
    const { st, world } = denseNight();
    const win = globalThis.window as unknown as Record<string, unknown>;
    win.devicePixelRatio = 1;
    const c = makeCanvas(1440, 900);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    r.camX = st.players[0].x;
    r.camY = st.players[0].y;
    const q: Settings = { ...settings, quality };
    const p = st.players[0];
    for (let i = 0; i < 20; i++) r.render(st, world, p, q, STEP);
    // count the settled scene, then time it; both run on the same state
    if (quality === 'high') {
      let ops = 0;
      for (let i = 0; i < 20; i++) {
        ops = Math.max(ops, opSum(countOps(r, () => r.render(st, world, p, q, STEP))));
      }
      out.opTotalDenseNight = ops;
    }
    let best = Infinity;
    for (let run = 0; run < 3; run++) {
      const t0 = performance.now();
      for (let i = 0; i < 30; i++) r.render(st, world, p, q, STEP);
      best = Math.min(best, (performance.now() - t0) / 30);
    }
    out['denseNight' + quality[0].toUpperCase() + quality.slice(1) + 'MsPerFrame'] =
      Math.round(best * 100) / 100;
    out.denseNightEnemies = st.enemies.length;
    out.denseNightBuffer = `${r.canvas.width}x${r.canvas.height}`;
  }

  /* ---- dense night with the automatic fallback driving itself ---- */
  {
    const { st, world } = denseNight();
    const win = globalThis.window as unknown as Record<string, unknown>;
    win.devicePixelRatio = 1;
    const c = makeCanvas(1440, 900);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    r.camX = st.players[0].x;
    r.camY = st.players[0].y;
    const p = st.players[0];
    // pace the loop with the measured render time: this is what the RAF loop
    // sees when a dense night horde is actually slow
    let dt = STEP;
    const render = (): number => {
      const t0 = performance.now();
      r.render(st, world, p, settings, dt);
      const ms = performance.now() - t0;
      dt = Math.min(0.1, Math.max(STEP, ms / 1000));
      return ms;
    };
    for (let i = 0; i < 240; i++) render();
    let best = Infinity;
    for (let run = 0; run < 3; run++) {
      let total = 0;
      for (let i = 0; i < 30; i++) total += render();
      best = Math.min(best, total / 30);
    }
    out.denseNightAutoMsPerFrame = Math.round(best * 100) / 100;
    out.denseNightAutoStage = r.qualityFallback.stage;
    out.denseNightAutoQuality = r.quality;
    out.denseNightAutoAvgMs = Math.round(r.qualityFallback.avgMs * 10) / 10;
    out.denseNightAutoBuffer = `${r.canvas.width}x${r.canvas.height}`;
    out.denseNightAutoEnemies = st.enemies.length;
  }

  /* ---- per-frame canvas op counts: the cost is calls, not JS ---- */
  {
    const { st, world } = heavy();
    season(st, world);
    const c = makeCanvas(1440, 900);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    const p = st.players[0];
    const countOne = (): Record<string, number> => {
      for (let i = 0; i < 3; i++) r.render(st, world, p, settings, STEP);
      return countOps(r, () => r.render(st, world, p, settings, STEP));
    };
    const withActors = countOne();
    st.enemies.length = 0;
    const worldOnly = countOne();
    out.opCountsPerFrame = withActors;
    out.opTotalPerFrame = opSum(withActors);
    out.opCountsWorldOnly = worldOnly;
    out.opTotalWorldOnly = opSum(worldOnly);
  }

  /* ---- the title screen ---- */
  {
    const { world } = heavy();
    const c = makeCanvas(1440, 900);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    // the title drops a random ember, so seed it and the call count repeats
    const realRandom = Math.random;
    Math.random = mulberry32(0x51ce);
    for (let i = 0; i < 20; i++) r.renderMenu(world, STEP);
    const t0 = performance.now();
    for (let i = 0; i < 60; i++) r.renderMenu(world, STEP);
    out.menuMsPerFrame = Math.round(((performance.now() - t0) / 60) * 100) / 100;
    let menuOps = 0;
    for (let i = 0; i < 20; i++) {
      menuOps = Math.max(menuOps, opSum(countOps(r, () => r.renderMenu(world, STEP))));
    }
    Math.random = realRandom;
    out.opTotalMenu = menuOps;
  }

  /* ---- budget: a slow frame or extra canvas calls fails the run ---- */
  out.budget = checkBudget(out);

  return out;
}
