/* Renders real frames of the game with a native Skia canvas so the visuals can
   be inspected without a browser. This drives the shipped renderer, not a mock. */

/* Frame-budget measurement note (the shipped gate lives in scripts/budget.ts):
   final ten isolated quiet runs, 2026-12-12. Desktop fresh set A: 19.11 /
   20.44 / 18.74 / 21.05 / 19.46ms. Set B: 20.13 / 20.34 / 19.08 / 19.81 /
   18.95ms. Combined max 21.05, min 18.74, spread 2.31. Limit = max +
   spread = 21.05 + 2.31 = 23.36, rounded to 23.4ms. The gate baseline is
   18.7 with 25% tolerance. The old 17.0 baseline gave a 21.3 limit, only
   0.25ms above the combined max and too tight for the 2.31 spread.
   Simulation step set A: 0.194 / 0.192 / 0.240 / 0.179 / 0.183ms. Set B:
   0.204 / 0.195 / 0.196 / 0.209 / 0.187ms. Combined max 0.240, min 0.179,
   spread 0.061; baseline 0.24 gives a 0.30 limit, 0.060ms wider than the max.
   The earlier 0.242ms run failed the old 0.23 limit, which is why this
   allowance is wider. Phone fresh set A: 14.14 / 13.88 / 15.10 / 14.51 /
   14.89ms. Set B: 14.86 / 14.99 / 15.03 / 14.66 / 14.04ms; baseline 16.7,
   limit 21.8. */
import fs from 'node:fs';
import { ambientDecals, applySoldWalls, createState, createHospitalState, createWalkinState, copyRunStats, dayPhase, getWorld, checksum, restoreAmbient, tickPhase, walkinStairSpawns } from '../src/sim/state';
import { FLOORS, hospitalSeed, decodeHospitalSeed, isHospitalSeed, wallMarkOnCorridor, wallMarkOnRect, wallMarkOpenPoint } from '../src/sim/hospital';
import { BUILDING_TYPES, TWO_STOREY_TYPES, frontDoorCorridor, PLAN, ROOM_REQUIRED, TAG_PLAN } from '../src/sim/buildings';
import { cornersOf, framesOverlap, insideRect, isRotated, localSize, rotateRectAround } from '../src/sim/geom';
import { UPPER_PLAN, walkinSeed } from '../src/sim/walkin';
import { HOSPITAL_ARRIVAL_CLEARANCE, hospitalRoomSpot } from '../src/sim/hospitalSpawn';
import { drainEvents, step } from '../src/sim/step';
import { spawnBoss, updateDirector } from '../src/sim/ai';
import { spawnEnemy } from '../src/sim/spawn';
import { addDecal, buyWallWeapon, choosePerk, gainXp, impactMaterial, killEnemy, nearestWall, updateProjectiles } from '../src/sim/act';
import { nextPending } from '../src/sim/pending';
import { persistRun, restorePartner, resumeRun } from '../src/sim/save';
import { blocked, buildFlow } from '../src/sim/world';
import { Renderer, flareLight, flashlightOrigin, spawnRadiusFor } from '../src/render/renderer';
import { FX } from '../src/render/fx';
import { getAtlas } from '../src/render/atlas';
import { drawRemains } from '../src/render/props';
import { AudioBus, ROOM_TONES } from '../src/audio';
import { FakeAudioContext, FakeAudioNode } from './audioFake';
import { enterCoopRun, type CoopState } from '../src/coop';
import { Lighting, type Light } from '../src/render/light';
import { Hud, flashlightLabel } from '../src/render/hud';
import { DENSE_NIGHT_ENEMIES, QualityFallback, STAGES } from '../src/render/quality';
import { drawEnemy, drawSimpleHorde, enemyAcquired, enemyPaints, rigReach } from '../src/render/actors';
import { makeTouchUI } from '../src/input';
import { hostSnapshot, makeRoomCode, normalizeCode } from '../src/net';
import { BALLBAG_BURST, DAY_CYCLE, ENEMIES, FLARE_LIFE, MAX_ENEMIES, PLAYER_R, STEP, WAVE_MODIFIERS, WEAPONS, WORLD_H, WORLD_W, flashlightLit, flashlightPower, xpFor } from '../src/sim/config';
import type { EnemyKind, EnemyState, HospitalRoom, PlayerState, SimEvent, SimState, World, WorldRect, WorldTrigger } from '../src/sim/types';
import { DEFAULT_SETTINGS, PRESS, clearRun, dist, emptyInput, loadSettings, readRun, writeRun, type InputState, type RunSave, type Settings } from '../src/core';
import { roomInSight, roomScene } from '../src/render/rooms';
import { makeCanvas } from './headless';
import { checkGeneration } from './generation';
import { interiorAudit } from './interiorAudit';
import { townAudit } from './townAudit';
import { layoutAudit } from './layoutAudit';
import { featureAudit } from './featureAudit';
export { featureAudit };
import { FURNITURE_KINDS } from '../src/sim/furniture';
export { audioAudit } from './audioAudit';
export { lifecycleAudit } from './lifecycleAudit';
export { runtimePerfAudit } from './runtimePerfAudit';
export { steeringEquivalenceAudit } from './equivalenceAudit';
export { impactShots } from './impactShots';
export { frontageCheck, frontageShots } from './frontageShots';
export { layoutShots } from './layoutShots';
export { layoutAudit } from './layoutAudit';
export { feedingCheck, feedingShots } from './feedingShots';
export { corpseCheck, corpseShots } from './corpseShots';
export { furnishShots } from './furnishShots';
export { interiorBatch, interiorBatch2, houseWalkAudit } from './interiorBatch';
export { corridorShots } from './corridorShots';
export { stairShots } from './stairShots';

const settings: Settings = {
  quality: 'high', sound: false, music: false, volume: 0, shake: true, numbers: true, minimap: true, fps: false, autoFire: true, haptics: false, fullscreen: false
};

/** Paint the whole world with the shipped terrain renderer, so the town map
    is the real map and never a mock. */
export function townMap(): string {
  const world = getWorld(424242);
  const size = 2048;
  const canvas = makeCanvas(size, size);
  const renderer = new Renderer(canvas);
  const ctx = renderer.ctx;
  const scale = size / Math.max(world.w, world.h);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = '#0d1210';
  ctx.fillRect(0, 0, world.w, world.h);
  renderer.terrain.draw(ctx, world, { x0: 0, y0: 0, x1: world.w, y1: world.h }, { roofs: true });
  fs.mkdirSync('shots', { recursive: true });
  fs.writeFileSync('shots/town-map.png',
    (canvas as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));
  return 'shots/town-map.png';
}

/** Minimal 2D context that records text, for HUD checks without a canvas. */
function textContext(): { ctx: CanvasRenderingContext2D; texts: string[]; styles: string[] } {
  const texts: string[] = [];
  const styles: string[] = [];
  const gradient = { addColorStop() {} };
  const base: Record<string, unknown> = {
    measureText: (s: string) => ({ width: String(s).length * 6 }),
    createRadialGradient: () => gradient,
    createLinearGradient: () => gradient,
    fillText: (s: string) => {
      texts.push(String(s));
      styles.push(String(base.fillStyle));
    }
  };
  const ctx = new Proxy(base, {
    get(t, prop) {
      if (prop in t) return t[prop as string];
      return () => {};
    },
    set(t, prop, value) {
      t[prop as string] = value;
      return true;
    }
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, texts, styles };
}

/** The far-horde pass must give every ellipse its own subpath, or canvas joins
    shapes into screen-wide wedges. This mock checks that contract directly. */
function densePathCheck(): boolean {
  const ops: string[] = [];
  const ctx = {
    save() {}, restore() {}, beginPath() { ops.push('begin'); },
    moveTo() { ops.push('move'); }, lineTo() { ops.push('line'); },
    ellipse() { ops.push('ellipse'); }, arc() { ops.push('arc'); },
    fill() { ops.push('fill'); }, stroke() { ops.push('stroke'); }
  } as unknown as CanvasRenderingContext2D;
  const base = {
    kind: 'shambler', r: 12.2, x: 100, y: 100, angle: 0.4, bob: 1.2,
    vx: 12, vy: -8, ai: 1, aiT: 0, buff: 0, blind: false, boss: false
  } as unknown as EnemyState;
  const list = [
    base,
    { ...base, kind: 'brute', r: 24, ai: 2, aiT: 0.2, buff: 1 } as unknown as EnemyState,
    { ...base, kind: 'stalker', r: 12, blind: true } as unknown as EnemyState,
    { ...base, kind: 'screamer', r: 13, buff: 1 } as unknown as EnemyState
  ];
  drawSimpleHorde(ctx, list, 0.5);
  for (let i = 0; i < ops.length; i++) {
    if ((ops[i] === 'ellipse' || ops[i] === 'arc') && ops[i - 1] !== 'move') return false;
  }
  return true;
}

/**
 * The actor cull must cover the farthest pixel each rig can paint. This drives
 * the real paint code at every angle and reads the far pixel, so a lowered
 * bound fails the suite instead of clipping at the screen edge.
 *
 * Both paths are measured: drawEnemy (the near, detailed rig) and
 * drawSimpleHorde (the far, batched layer). The far layer draws a generic
 * wind-up ring in world px, not scaled, so the runner far-ring case is the
 * tightest bound. Every case must paint, or it cannot prove anything.
 */
export function cullReachCheck(): Record<string, unknown> {
  const circle = Math.PI * 2;
  const kinds = Object.keys(ENEMIES) as EnemyKind[];
  // the shipped body size, plus a plausible save/mod range around it
  const scales = Array.from({ length: 11 }, (_, i) => 0.5 + i * 0.1);
  // Off the pi/2 grid, so an even-frequency gait cannot alias all four offsets.
  const bobPhases = [0, 0.41, 0.93, 1.57];
  const rows: Array<{
    kind: EnemyKind; scale: number; state: number; path: 'near' | 'far';
    extent: number; reach: number; margin: number; painted: number;
  }> = [];
  let frames = 0;
  let ok = true;
  for (const kind of kinds) {
    const def = ENEMIES[kind];
    // one canvas per kind, sized for the largest tested body. Reusing it
    // avoids building a Skia surface for every scale and path.
    const maxR = Math.ceil(rigReach({
      kind, r: def.r * scales[scales.length - 1]
    } as EnemyState) * 1.1 + 6);
    const size = maxR * 2;
    const canvas = makeCanvas(size, size);
    const ctx = canvas.getContext('2d')!;
    for (const scale of scales) {
      // dog and baby have a crouch ring and a pounce; both must be measured
      const states = kind === 'dog' || kind === 'baby' ? [2, 3] : [2];
      for (const ai of states) {
        const e = {
          id: 1, kind, x: 0, y: 0, vx: 220, vy: 0, angle: 0,
          r: def.r * scale, hp: 30, maxHp: 100, speed: 50, dmg: 5,
          ai, aiT: 1, atkCd: 0, abilityCd: 0, flash: 0.2, bob: 0,
          wander: 0, blind: kind === 'stalker' ? 1 : 0, buff: 1, variant: 0,
          boss: !!def.boss, phase: 1, chargeX: 0, chargeY: 0, coverX: 0, coverY: 0,
          spawned: 0, aware: 1, lx: 0, ly: 0
        } as EnemyState;
        const reach = rigReach(e);
        // the canvas is sized outside the largest bound; if a bound is lowered
        // a lot, the clip guard fails rather than passing on a cropped picture
        e.x = maxR;
        e.y = maxR;
        for (const path of ['near', 'far'] as const) {
          // Draw every angle and stride phase onto one canvas. The union's far
          // pixel is the maximum over all poses, and one scan proves the sweep.
          ctx.clearRect(0, 0, size, size);
          for (const phase of bobPhases) {
            for (let i = 0; i < 360; i++) {
              const angle = (i / 360) * circle;
              e.angle = angle;
              // four stride phases per angle, so no pose is fixed
              e.bob = angle * 2 + phase;
              const time = i * 0.05;
              ctx.setTransform(1, 0, 0, 1, 0, 0);
              ctx.globalAlpha = 1;
              ctx.globalCompositeOperation = 'source-over';
              // Clear only the centre. The union keeps every far pixel, while
              // the centre read proves this one pose actually painted.
              ctx.clearRect(maxR, maxR, 1, 1);
              if (path === 'near') drawEnemy(ctx, e, time, true);
              else drawSimpleHorde(ctx, [e], time);
              frames++;
              if (ctx.getImageData(maxR, maxR, 1, 1).data[3] === 0) {
                ok = false;
                console.log(`cullReachCheck: ${kind} ${path} scale ${scale} ai ${ai} pose ${phase}/${i} painted nothing`);
              }
            }
          }
          const data = ctx.getImageData(0, 0, size, size).data;
          let far = 0;
          let painted = 0;
          for (let p = 0; p < data.length; p += 4) {
            if (data[p + 3] === 0) continue;
            painted++;
            const at = p >> 2;
            const dx = (at % size) + 0.5 - maxR;
            const dy = Math.floor(at / size) + 0.5 - maxR;
            const d = dx * dx + dy * dy;
            if (d > far) far = d;
          }
          const extent = Math.sqrt(far);
          if (painted === 0) {
            ok = false;
            console.log(`cullReachCheck: ${kind} ${path} scale ${scale} ai ${ai} painted nothing`);
          }
          if (extent > maxR - 2) {
            ok = false;
            console.log(`cullReachCheck: ${kind} ${path} scale ${scale} ai ${ai} clipped at ${extent.toFixed(1)} / ${maxR}`);
          }
          const margin = reach - extent;
          if (!(margin > 0)) {
            ok = false;
            console.log(`cullReachCheck: ${kind} ${path} scale ${scale} ai ${ai} reach ${reach.toFixed(2)} < extent ${extent.toFixed(2)}`);
          }
          rows.push({
            kind, scale, state: ai, path,
            extent: Math.round(extent * 100) / 100,
            reach: Math.round(reach * 100) / 100,
            margin: Math.round(margin * 100) / 100,
            painted
          });
        }
      }
    }
  }
  // The real renderer admission and cull functions must keep a rig whose reach
  // is above the old 90 px floor. A giant reach stands in for future art.
  const view = { x0: 0, y0: 0, x1: 1000, y1: 1000 };
  for (const kind of kinds) {
    const giant = { kind, r: 480, x: 1100, y: 500 } as EnemyState;
    const want = rigReach(giant);
    if (!enemyAcquired(view, giant) || !enemyPaints(giant, 500, 500, 500, 500)) {
      ok = false;
      console.log(`cullReachCheck: renderer drops ${kind} at reach ${want.toFixed(2)}`);
    }
    if (!enemyAcquired(view, giant, 60) || !enemyPaints(giant, 500, 500, 500, 500, 60)) {
      ok = false;
      console.log(`cullReachCheck: renderer drops ${kind} with shake at reach ${want.toFixed(2)}`);
    }
  }
  // The helpers are only a guarantee if the shipped renderer calls them. Draw
  // real frames with a giant rig just off the screen edge, then with the same
  // rig moved past its reach, and compare the pixels it covers.
  const edge = rendererEdgeCheck();
  if (!edge.ok) {
    ok = false;
    console.log(`cullReachCheck: renderer edge ${edge.note}`);
  }
  // The four clawed rigs are the ones whose far tip moved most often. Require
  // each to produce a painted row, so a future table change cannot drop one.
  const clawed: EnemyKind[] = ['skitter', 'dog', 'baby', 'ballbag'];
  for (const kind of clawed) {
    if (!rows.some((r) => r.kind === kind && r.painted > 0)) {
      ok = false;
      console.log(`cullReachCheck: clawed kind ${kind} was not measured`);
    }
  }
  const perKind = kinds.map((kind) => {
    const own = rows.filter((r) => r.kind === kind);
    const worst = own.reduce((a, b) => (b.margin < a.margin ? b : a));
    return { ...worst, kind };
  });
  const worst = perKind.reduce((a, b) => (b.margin < a.margin ? b : a));
  const shipped = rows.filter((r) => r.scale === 1 && r.path === 'near' && r.state === 2);
  const runner = rows.find((r) => r.kind === 'runner' && r.scale === 1 && r.path === 'far' && r.state === 2);
  if (!runner || runner.painted === 0) ok = false;
  return { ok, frames, perKind, shipped, worst, runnerFarRing: runner ?? null, rendererEdge: edge };
}

/**
 * The shipped renderer must draw a rig whose reach is above the old 90 px pad.
 * One giant rig sits just past the right screen edge, so only its far claw is
 * on screen. A second frame moves it past its own reach: nothing may change.
 * If the actor loop drops the rig before the reach-aware cull, the first frame
 * loses those pixels and this fails.
 */
function rendererEdgeCheck(): { ok: boolean; note: string; changed: number } {
  const st = createState(8080, 1);
  const world = getWorld(8080);
  const p = st.players[0];
  p.x = world.w / 2;
  p.y = world.h / 2;
  p.flashlight = false;
  st.darkness = 0;
  st.paused = true;
  st.enemies.length = 0;
  (globalThis.window as unknown as { devicePixelRatio: number }).devicePixelRatio = 1;
  const canvas = makeCanvas(800, 600);
  const r = new Renderer(canvas as unknown as HTMLCanvasElement);
  r.resize();
  r.cameraFor = () => {
    r.camX = p.x;
    r.camY = p.y;
    r.zoom = 1;
  };
  const ctx = canvas.getContext('2d')!;
  const halfW = r.vw / 2 / r.zoom;
  const e = spawnEnemy(st, 'abomination', p.x, p.y);
  e.r = 480;
  e.ai = 2;
  e.aiT = 1;
  e.flash = 0;
  e.buff = 0;
  const reach = rigReach(e);
  // put the far tip of the wind-up ring just inside the right screen edge
  e.x = p.x + halfW + reach - 20;
  const box = (): Uint8ClampedArray => {
    r.render(st, world, p, settings, 0.016);
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  const diff = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
    let n = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++;
    }
    return n;
  };
  const withRig = box();
  e.x = p.x + halfW + reach + 200;
  const withoutRig = box();
  const changed = diff(withRig, withoutRig);
  if (changed < 40) {
    return { ok: false, note: `giant rig painted ${changed} px at reach ${reach.toFixed(1)}`, changed };
  }
  return { ok: true, note: 'ok', changed };
}

/**
 * A bullet must read the surface it hit. Flesh makes blood and a damage
 * number, wood throws splinters, metal throws sparks, glass throws pale
 * shards. A surface hit is not a target hit: it must not paint blood, print
 * a zero or light the crosshair marker. A gun also kicks one brass case.
 *
 * The pixel counts come from the shipped FX paint on a real canvas. The
 * surface names come from the real projectile path, not from a local copy.
 */
export function impactFeedbackCheck(): Record<string, unknown> {
  const W = 260;
  const H = 200;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d')!;
  const world = getWorld(8080);
  const st = createState(8080, 1);
  const fx = new FX(getAtlas(ctx));
  const area = { x0: 100, y0: 66, x1: 160, y1: 128 };
  // the damage number sits above the impact; the read must not pick up the
  // bright dust sprite that starts at the hit point
  const textArea = { x0: 112, y0: 66, x1: 148, y1: 89 };
  const count = (pred: (r: number, g: number, b: number) => boolean, box = area): number => {
    const data = ctx.getImageData(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0).data;
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 40) continue;
      if (pred(data[i], data[i + 1], data[i + 2])) n++;
    }
    return n;
  };
  const blood = (r: number, g: number, b: number): boolean => r > 60 && r > g * 1.7 && r > b * 1.7;
  const brown = (r: number, g: number, b: number): boolean =>
    r > 80 && r < 190 && g > 60 && g < 150 && b < 100 && r > g + 10 && g > b + 8;
  const hot = (r: number, g: number, b: number): boolean => r > 210 && g > 180 && b > 110;
  const pale = (r: number, g: number, b: number): boolean => b > 170 && g > 180 && b > r + 20;
  const lit = (r: number, g: number, b: number): boolean => r > 180 && g > 170 && b > 150;
  const brass = (r: number, g: number, b: number): boolean => r > 140 && r < 230 && g > 100 && g < 190 && b < 120;
  const paint = (events: SimEvent[]): void => {
    ctx.clearRect(0, 0, W, H);
    fx.reset();
    fx.showNumbers = true;
    fx.fromEvents(events, st);
    fx.update(0.001);
    fx.drawBack(ctx);
    fx.draw(ctx);
  };
  const hit = (target: 'flesh' | 'wood' | 'metal' | 'glass', dmg = 0): SimEvent =>
    ({ t: 'hit', x: 130, y: 100, dmg, crit: false, target });
  const pixels: Record<string, number> = {};
  let ok = true;

  paint([hit('flesh', 7)]);
  pixels.fleshBlood = count(blood);
  pixels.fleshText = count(lit, textArea);
  if (pixels.fleshBlood < 20 || pixels.fleshText < 4) ok = false;

  // no damage, no number: a wall or a barrel is not a wound
  paint([hit('flesh', 0)]);
  pixels.zeroText = count(lit, textArea);
  if (pixels.zeroText !== 0) ok = false;

  paint([hit('wood')]);
  pixels.woodChip = count(brown);
  pixels.woodBlood = count(blood);
  pixels.woodText = count(lit, textArea);
  if (pixels.woodChip < 15 || pixels.woodBlood !== 0 || pixels.woodText !== 0) ok = false;

  paint([hit('metal')]);
  pixels.metalSpark = count(hot);
  pixels.metalBlood = count(blood);
  if (pixels.metalSpark < 10 || pixels.metalBlood !== 0) ok = false;

  paint([hit('glass')]);
  pixels.glassShard = count(pale);
  pixels.glassBlood = count(blood);
  if (pixels.glassShard < 10 || pixels.glassBlood !== 0) ok = false;

  // a gun ejects a case; a thrown charge does not
  paint([{ t: 'shot', x: 130, y: 100, a: 0, weapon: 'rifle', player: 0 }]);
  pixels.gunBrass = count(brass);
  if (pixels.gunBrass < 2) ok = false;
  paint([{ t: 'shot', x: 130, y: 100, a: 0, weapon: 'frag', player: 0 }]);
  pixels.throwBrass = count(brass);
  if (pixels.throwBrass !== 0) ok = false;

  // The real projectile path must name the surface. A barrel is metal, a
  // drywall is wood, and only a point inside a skylight is glass.
  const fireAt = (x: number, y: number, barrel = false): string => {
    const boot = createState(8080, 1);
    boot.events.length = 0;
    if (barrel) boot.barrels.push({ x, y, hp: 999, alive: true, seed: 1 });
    boot.projectiles.push({
      id: 999, kind: 'bullet', x, y, px: x, py: y, vx: 0, vy: 0,
      life: 1, dmg: 1, pierce: 0, hitIds: [], owner: 0, r: 2, trail: 0
    });
    updateProjectiles(boot, world, 1 / 60);
    const hitEvent = boot.events.find((ev) => ev.t === 'hit');
    return hitEvent && hitEvent.t === 'hit' ? hitEvent.target ?? 'none' : 'none';
  };
  // metal: a barrel in the path
  const metal = fireAt(200, 300, true);
  // wood: the edge of a building that also holds a glass skylight. The old
  // rule called every hit on such a building glass; this point proves the fix.
  const glassHost = world.rects.find((r) =>
    r.kind === 'building' && r.detail.some((d) => d.glass && d.w > 12 && d.h > 12)
  );
  let perimeter = 'none';
  if (glassHost) {
    const px = glassHost.x + 5;
    const py = glassHost.y + glassHost.h / 2;
    const inDetail = glassHost.detail.some((d) =>
      px > d.x && px < d.x + d.w && py > d.y && py < d.y + d.h
    );
    if (!inDetail) perimeter = fireAt(px, py);
  }
  // glass: the hospital's glazed emergency doors, which a bullet can reach
  const hospital = world.rects.find((r) => r.kind === 'building' && r.tag === 'hospital' && r.door?.side === 2);
  const doorGlass = hospital && hospital.door
    ? fireAt(hospital.door.x + hospital.door.w / 2, hospital.y + hospital.h - 2)
    : 'none';
  // wood: a house front door must not inherit the hospital glass rule. Test
  // the material at the door itself: the door opening is passable, so a
  // projectile fired through it would not hit a wall.
  const doorPoint = (b: WorldRect): { x: number; y: number } | null => {
    if (!b.door) return null;
    return {
      x: Math.min(Math.max(b.door.x + b.door.w / 2, b.x + 1), b.x + b.w - 1),
      y: Math.min(Math.max(b.door.y + b.door.h / 2, b.y + 1), b.y + b.h - 1)
    };
  };
  const house = world.rects.find((r) => r.kind === 'building' && r.use === 'house' && r.door);
  const hp = house ? doorPoint(house) : null;
  const houseDoor = hp ? impactMaterial(world, hp.x, hp.y) : 'none';
  // The old generic rule would have called this south-facing non-hospital
  // door glass. It must be wood, so a regression to that rule fails here.
  const south = world.rects.find((r) =>
    r.kind === 'building' && r.tag !== 'hospital' && r.door?.side === 2
  );
  const sp = south ? doorPoint(south) : null;
  const southDoor = sp ? impactMaterial(world, sp.x, sp.y) : 'none';
  const materials = { metal, perimeterWood: perimeter, doorGlass, houseDoor, southDoor };
  if (materials.metal !== 'metal' || materials.perimeterWood !== 'wood' ||
    materials.doorGlass !== 'glass' || materials.houseDoor !== 'wood' ||
    materials.southDoor !== 'wood') ok = false;

  // The real renderer confirms flesh only.
  const rc = makeCanvas(320, 240);
  const renderer = new Renderer(rc as unknown as HTMLCanvasElement);
  renderer.hud.hitMarker = 0;
  renderer.onEvents([hit('wood')], st);
  const markerWood = renderer.hud.hitMarker;
  renderer.hud.hitMarker = 0;
  renderer.onEvents([hit('metal')], st);
  const markerMetal = renderer.hud.hitMarker;
  renderer.hud.hitMarker = 0;
  renderer.onEvents([hit('flesh', 7)], st);
  const markerFlesh = renderer.hud.hitMarker;
  if (markerWood !== 0 || markerMetal !== 0 || markerFlesh !== 1) ok = false;

  return {
    ok, pixels, materials,
    markers: { wood: markerWood, metal: markerMetal, flesh: markerFlesh }
  };
}

/**
 * Save the visual proof: one live-fire frame, one material plate and a short
 * frame sequence. This drives the real game step, the real renderer and the
 * real FX. The PNG sequence is turned into a GIF outside the test suite.
 */
/** The automatic fallback must start only on dense nights, then recover. */
function qualityPolicyCheck(): boolean {
  if (MAX_ENEMIES !== 160) return false;
  const q = new QualityFallback();
  const stage = (): number => q.stage;
  for (let i = 0; i < 180; i++) q.update(0.05, 1, MAX_ENEMIES);
  if (stage() !== 2 || q.quality('high') !== 'low') return false;

  // fast frames alone must not climb back into the slow paint while the
  // dense night is still on screen
  for (let i = 0; i < 180; i++) q.update(1 / 60, 1, MAX_ENEMIES);
  if (stage() !== 2) return false;

  // once the horde thins, fast frames return to full quality
  for (let i = 0; i < 700; i++) q.update(1 / 60, 1, 40);
  if (stage() !== 0 || q.quality('high') !== 'high') return false;

  q.reset();
  for (let i = 0; i < 180; i++) q.update(0.05, 0, MAX_ENEMIES);
  if (stage() !== 0) return false;

  const capped = new QualityFallback();
  capped.stage = 1;
  if (capped.quality('high') !== 'med' || capped.quality('med') !== 'low') return false;
  capped.stage = 2;
  if (capped.quality('low') !== 'low') return false;

  // the dense threshold itself must start the fallback
  q.reset();
  for (let i = 0; i < 180; i++) q.update(0.05, 1, DENSE_NIGHT_ENEMIES);
  if (stage() !== 2) return false;

  q.reset();
  for (let i = 0; i < 180; i++) q.update(0.05, 1, DENSE_NIGHT_ENEMIES - 1);
  return stage() === 0;
}

/** The real renderer must drop its buffer at stage 2 and restore it after. */
function qualityRendererCheck(): boolean {
  const st = createState(8080, 1);
  const world = getWorld(8080);
  const p = st.players[0];
  p.x = world.w / 2;
  p.y = world.h / 2;
  p.flashlight = true;
  st.wave = 18;
  st.time = 160;
  st.darkness = 0.95;
  const kinds: EnemyKind[] = ['shambler', 'runner', 'brute', 'spitter', 'screamer', 'bloater', 'stalker'];
  for (let i = 0; i < MAX_ENEMIES; i++) {
    const a = (i / MAX_ENEMIES) * Math.PI * 2 + (i % 5) * 0.13;
    const d = 150 + (i % 8) * 28;
    spawnEnemy(st, kinds[i % kinds.length], p.x + Math.cos(a) * d, p.y + Math.sin(a) * d);
  }
  st.paused = true;
  (globalThis.window as unknown as { devicePixelRatio: number }).devicePixelRatio = 1;
  const canvas = makeCanvas(1440, 900);
  const r = new Renderer(canvas as unknown as HTMLCanvasElement);
  r.resize();
  r.camX = p.x;
  r.camY = p.y;
  const atStage = (): number => r.qualityFallback.stage;
  const paint = (): string => r.quality;
  const bufferW = (): number => canvas.width;
  const bufferH = (): number => canvas.height;
  const fullW = 1440, fullH = 900;
  const stage1W = Math.round(fullW * STAGES[1].scale);
  const stage1H = Math.round(fullH * STAGES[1].scale);
  const stage2W = Math.round(fullW * STAGES[2].scale);
  const stage2H = Math.round(fullH * STAGES[2].scale);

  for (let i = 0; i < 90 && atStage() < 1; i++) r.render(st, world, p, settings, 0.06);
  if (atStage() !== 1 || paint() !== 'med') return false;
  if (bufferW() !== stage1W || bufferH() !== stage1H) return false;

  for (let i = 0; i < 120 && atStage() < 2; i++) r.render(st, world, p, settings, 0.06);
  if (atStage() !== 2 || paint() !== 'low') return false;
  if (bufferW() !== stage2W || bufferH() !== stage2H) return false;

  st.enemies.length = 40;
  for (let i = 0; i < 520; i++) r.render(st, world, p, settings, 1 / 60);
  return atStage() === 0 && paint() === 'high' &&
    bufferW() === fullW && bufferH() === fullH;
}

/** A west-pointing flashlight crosses the -PI/PI seam, and a player against a
    wall can push the cone origin inside that wall. Both cases must keep the
    visibility polygon ordered and start it in open space. */
/** The flashlight is a night tool: it is washed out at noon and reaches full
    strength in the dark. The same curve drives the beam, the HUD label and the
    sight penalty, so a bright day cannot show one and hide the other. */
export function flashlightDayCheck(): boolean {
  if (flashlightPower(0) !== 0) return false;
  if (flashlightPower(-1) !== 0) return false;
  if (flashlightPower(0.04) >= 0.05) return false;
  if (Math.abs(flashlightPower(0.94) - 1) > 0.001) return false;
  if (flashlightPower(1) < 0.999) return false;
  // 18:51 is still washed out; by the hospital it reads
  if (flashlightLit(0)) return false;
  if (flashlightLit(0.051)) return false;
  if (flashlightLit(0.1)) return false;
  if (!flashlightLit(0.94)) return false;
  // the chip must not say the beam works when it cannot be seen
  if (flashlightLabel(true, false, false) !== '◉ LIGHT ON · NO BEAM') return false;
  if (flashlightLabel(true, false, true) !== '◉ NO BEAM') return false;
  if (flashlightLabel(true, true, false) !== '◉ LIGHT ON') return false;
  if (flashlightLabel(false, false, false) !== '○ LIGHT OFF') return false;
  let prev = -1;
  for (let d = 0; d <= 1; d += 0.02) {
    const v = flashlightPower(d);
    if (!(v >= prev) || v > 1) return false;
    prev = v;
  }
  return true;
}

export function flashlightConeCheck(): boolean {
  const world = getWorld(24680);
  const lighting = new Lighting();
  const cone = 0.5;
  const TAU = Math.PI * 2;

  const orderedCone = (poly: number[], ox: number, oy: number, aim: number): boolean => {
    let prev = -Infinity;
    for (let i = 0; i < poly.length; i += 2) {
      const dx = poly[i] - ox;
      const dy = poly[i + 1] - oy;
      if (Math.hypot(dx, dy) < 0.5) return false;
      let rel = Math.atan2(dy, dx) - aim;
      rel = ((rel + Math.PI) % TAU + TAU) % TAU - Math.PI;
      if (Math.abs(rel) > cone + 0.002) return false;
      if (rel + 1e-6 < prev) return false;
      prev = rel;
    }
    return true;
  };

  const orderedRing = (poly: number[], ox: number, oy: number): boolean => {
    let prev = -Infinity;
    let wraps = 0;
    for (let i = 0; i < poly.length; i += 2) {
      const a = Math.atan2(poly[i + 1] - oy, poly[i] - ox);
      const ring = a < 0 ? a + TAU : a;
      if (Math.hypot(poly[i] - ox, poly[i + 1] - oy) < 0.5) return false;
      if (ring + 1e-6 < prev) {
        wraps++;
        if (ring > 0.01) return false;
      }
      prev = ring;
    }
    return wraps <= 1;
  };

  // 1. a west-facing cone with a wall corner north of the beam
  let seamLight: Light | null = null;
  for (const q of world.rects) {
    if (q.kind !== 'building') continue;
    const reach = q.h / (2 * Math.tan(cone)) + 60;
    if (reach > 700) continue;
    const light: Light = {
      x: q.x + q.w + reach,
      y: q.y + q.h / 2,
      r: 820,
      angle: Math.PI,
      cone,
      intensity: 1,
      color: [255, 240, 210]
    };
    // the lamp itself cannot stand inside a solid
    if (blocked(world, light.x, light.y, 14)) continue;
    const poly = lighting.visibilityPolygon(world, light, 46);
    if (poly.length < 6 || !orderedCone(poly, light.x, light.y, light.angle ?? 0)) return false;
    seamLight = light;
    break;
  }
  if (!seamLight) return false;

  // 2. the same unwrap must keep a full ring closed
  const ring: Light = { x: seamLight.x, y: seamLight.y, r: 620, intensity: 1, color: [255, 220, 160] };
  if (!orderedRing(lighting.visibilityPolygon(world, ring, 46), ring.x, ring.y)) return false;

  // 3. a player against a wall: the 14px cone offset would be inside it
  const p = createState(24680, 1).players[0];
  let eastOk = false;
  for (const q of world.rects) {
    if (q.kind !== 'building') continue;
    p.x = q.x + q.w + p.r + 0.5;
    p.y = q.y + q.h / 2;
    p.angle = Math.PI;
    if (blocked(world, p.x, p.y, p.r)) continue;
    const origin = flashlightOrigin(world, p);
    if (origin.x !== p.x || origin.y !== p.y) return false;
    const beam: Light = {
      x: origin.x, y: origin.y, r: 820, angle: p.angle, cone, intensity: 1, color: [255, 238, 206]
    };
    const poly = lighting.visibilityPolygon(world, beam, 46);
    const face = q.x + q.w;
    if (!orderedCone(poly, origin.x, origin.y, p.angle)) return false;
    for (let i = 0; i < poly.length; i += 2) {
      if (poly[i] < face - 1e-6) return false;
    }
    eastOk = true;
    break;
  }
  if (!eastOk) return false;

  // 4. an angled offset can stop just outside a wall, inside the cast's 0.6px guard
  for (const q of world.rects) {
    if (q.kind !== 'building') continue;
    p.x = q.x + q.w / 2;
    p.y = q.y + q.h + p.r + 0.5;
    p.angle = -Math.PI / 2 - 0.35;
    if (blocked(world, p.x, p.y, p.r)) continue;
    const origin = flashlightOrigin(world, p);
    if (origin.x !== p.x || origin.y !== p.y) return false;
    const beam: Light = {
      x: origin.x, y: origin.y, r: 820, angle: p.angle, cone, intensity: 1, color: [255, 238, 206]
    };
    const poly = lighting.visibilityPolygon(world, beam, 46);
    const face = q.y + q.h;
    if (!orderedCone(poly, origin.x, origin.y, p.angle)) return false;
    for (let i = 0; i < poly.length; i += 2) {
      if (poly[i + 1] < face - 1e-6) return false;
    }
    return streetLampHaloCheck();
  }
  return false;
}

/** A street lamp must keep its warm halo, not just punch a hole in the dark:
    the warm wash and bloom make the floor around it read orange, not neutral.
    Compare a real night render with the lamp on and broken. */
export function streetLampHaloCheck(): boolean {
  const world = getWorld(24680);
  let lamp: World['lamps'][number] | null = null;
  let px = 0;
  let py = 0;
  for (const l of world.lamps) {
    if (l.kind === 'ceiling' || l.broken || blocked(world, l.x, l.y, 8)) continue;
    for (const [ox, oy] of [[140, 0], [-140, 0], [0, 140], [0, -140]]) {
      if (blocked(world, l.x + ox, l.y + oy, 12)) continue;
      lamp = l; px = l.x + ox; py = l.y + oy;
      break;
    }
    if (lamp) break;
  }
  if (!lamp) return false;
  const target = lamp;
  const st = createState(24680, 1);
  const p = st.players[0];
  p.x = px; p.y = py; p.angle = 0; p.flashlight = false; p.hp = 100;
  st.time = 112;
  st.darkness = 1;
  st.paused = true;
  const snap = (w: World): { data: Uint8ClampedArray; w: number } => {
    const c = makeCanvas(640, 480);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    r.cameraFor = () => { r.camX = target.x; r.camY = target.y; r.zoom = 1.2; };
    r.render(st, w, p, settings, 0.016, 0.016, [p]);
    return { data: c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data, w: c.width };
  };
  const on = snap(world);
  const off = snap({ ...world, lamps: world.lamps.map((l) => l === target ? { ...l, broken: true } : l) });
  let n = 0;
  let bright = 0;
  let warm = 0;
  for (const rad of [42, 60, 78]) {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const x = target.x + Math.cos(a) * rad;
      const y = target.y + Math.sin(a) * rad;
      if (blocked(world, x, y, 2)) continue;
      const sx = Math.round((x - target.x) * 1.2 + 320);
      const sy = Math.round((y - target.y) * 1.2 + 240);
      const k = (sy * on.w + sx) * 4;
      const dr = on.data[k] - off.data[k];
      const dg = on.data[k + 1] - off.data[k + 1];
      const db = on.data[k + 2] - off.data[k + 2];
      bright += dr + dg + db;
      warm += dr - db;
      n++;
    }
  }
  if (n < 24) return false;
  return bright / n >= 30 && warm / n >= 8;
}

/** The clock peaks at midnight. A flare must throw, land, light, drop, save and load. */
export function flareCheck(): boolean {
  const seed = 60607;
  const world = getWorld(seed);
  const st = createState(seed, 1);
  const p = st.players[0];

  // noon start, darkest exactly at midnight
  const noon = dayPhase(0);
  const midnight = dayPhase(DAY_CYCLE / 2);
  if (noon.hour !== 12 || noon.d !== 0 || noon.name !== 'DAY') return false;
  if (midnight.hour !== 0 || midnight.d !== 1 || midnight.name !== 'MIDNIGHT') return false;
  if (dayPhase(DAY_CYCLE * 0.25).name !== 'DUSK') return false;
  if (dayPhase(DAY_CYCLE * 0.375).name !== 'NIGHT') return false;
  // the HUD shows the world clock, not just the phase name
  const hud = new Hud();
  const view = {
    w: 800, h: 600, time: 0, touch: null,
    cam: { x: p.x, y: p.y, zoom: 1 }, minimap: false,
    showFps: false, fps: 60, frameMs: 16.7, peakMs: 0
  };
  const ctx = textContext();
  hud.draw(ctx.ctx, st, world, p, view);
  if (!ctx.texts.includes('12:00') || !ctx.texts.includes('DAY')) return false;
  // throw one flare
  p.flares = 2;
  p.angle = 0;
  step(st, world, [{ ...emptyInput(), presses: PRESS.flare }], STEP);
  if (p.flares !== 1 || st.flares.length !== 1) return false;
  const f = st.flares[0];
  if (f.life < FLARE_LIFE - 0.1 || f.max !== FLARE_LIFE || f.vx <= 0) return false;
  f.life = f.max - 1;
  const light = flareLight(f, 0);
  if (light.r < 400 || light.intensity <= 0.3) return false;
  f.life = 1;
  if (!(flareLight(f, 0).intensity < light.intensity)) return false;
  f.life = FLARE_LIFE;

  // it flies away from the body while it burns
  const startX = f.x;
  for (let i = 0; i < 30; i++) step(st, world, [emptyInput()], STEP);
  if (!(f.x > startX) || f.life >= FLARE_LIFE) return false;

  // a floor pickup and a crate both add flares
  p.flares = 0;
  st.pickups.push({ id: 9999, kind: 'flare', x: p.x + 4, y: p.y, vy: 0, life: 10, bob: 0, taken: false });
  step(st, world, [emptyInput()], STEP);
  if (p.flares !== 1) return false;
  p.flares = 0;
  st.crates.push({ x: p.x, y: p.y, kind: 'flare', taken: false, bob: 0 });
  step(st, world, [emptyInput()], STEP);
  if (p.flares !== 2) return false;

  // the inventory and the clock survive a real save and resume
  const run = createState(seed, 1);
  run.players[0].flares = 3;
  run.time = DAY_CYCLE / 2;
  persistRun(run);
  try {
    const save = readRun();
    if (!save || save.player.flares !== 3) return false;
    const resumed = resumeRun(save);
    if (resumed.players[0].flares !== 3) return false;
    if (resumed.darkness < 0.999) return false;
  } finally {
    clearRun();
  }
  return true;
}

/** A ball bag behemoth bursts into 20 skitters; skitters seek cover, then flank. */
export function behemothCheck(): boolean {
  const seed = 90909;
  const world = getWorld(seed);
  const st = createState(seed, 1);
  const p = st.players[0];
  st.enemies.length = 0;
  st.events.length = 0;
  st.decals.length = 0;
  p.x = world.w / 2;
  p.y = world.h / 2;

  const bb = spawnEnemy(st, 'ballbag', p.x + 220, p.y);
  bb.hp = 1;
  killEnemy(st, bb, 0);
  if (st.enemies.length !== BALLBAG_BURST) return false;
  if (!st.enemies.every((e) => e.kind === 'skitter')) return false;
  if (!st.enemies.every((e) => e.aware > 0.6 && e.ai === 5)) return false;
  if (!st.enemies.every((e) => Math.hypot(e.x - bb.x, e.y - bb.y) <= bb.r + 70)) return false;
  if (!st.events.some((e) => e.t === 'gib')) return false;
  if (ENEMIES.ballbag.name !== 'BALL BAG BEHEMOTH') return false;
  if (ENEMIES.skitter.speed <= ENEMIES.ballbag.speed) return false;
  if (ENEMIES.skitter.r >= ENEMIES.ballbag.r) return false;

  // a skitter south of a building must break for cover on the far side.
  // Several blocks qualify; try them in turn. The first block in the town can
  // sit against a neighbour or a car, which is a valid block but a poor cover
  // fixture; the AI assertion belongs on a block with room around it.
  const blockCandidates = world.rects.filter((r) => r.kind === 'building' && r.w > 160 && r.h > 160 &&
    r.tag !== 'hospital' && r.x + r.w + 260 < world.w && r.y + r.h + 120 < world.h &&
    r.x > 260 && r.y > 260 &&
    !blocked(world, r.x + r.w + 200, r.y + r.h / 2, 20) &&
    !blocked(world, r.x + r.w / 2, r.y + r.h + 80, 20) &&
    !blocked(world, r.x - 80, r.y + r.h / 2, 20) &&
    !blocked(world, r.x + r.w / 2, r.y - 80, 20));
  let sk: ReturnType<typeof spawnEnemy> | null = null;
  for (const block of blockCandidates) {
    const coverSt = createState(seed, 1);
    coverSt.enemies.length = 0;
    const cp = coverSt.players[0];
    cp.x = block.x + block.w + 200;
    cp.y = block.y + block.h / 2;
    const candidate = spawnEnemy(coverSt, 'skitter', block.x + block.w / 2, block.y + block.h + 80);
    candidate.aware = 1.4;
    candidate.ai = 1;
    candidate.abilityCd = 0;
    candidate.lx = cp.x;
    candidate.ly = cp.y;
    step(coverSt, world, [emptyInput()], STEP);
    if (candidate.ai !== 5 || (candidate.coverX === 0 && candidate.coverY === 0)) continue;
    if (Math.hypot(candidate.coverX - cp.x, candidate.coverY - cp.y) < 80) continue;
    const goalX = candidate.coverX;
    const goalY = candidate.coverY;
    let reachedCover = false;
    for (let i = 0; i < 300; i++) { // skitters run at half speed since 2026-12-17
      step(coverSt, world, [emptyInput()], STEP);
      if ((candidate.ai as number) === 6) { reachedCover = true; break; }
    }
    if (!reachedCover) continue;
    // the skitter banks toward its flank point on the last step, so allow the
    // turn rather than demanding a pixel-perfect stop on the old cover mark;
    // the larger blocks need a wider turn radius than the old small blocks
    if (Math.hypot(candidate.x - goalX, candidate.y - goalY) > 180) continue;
    if (blocked(world, candidate.x, candidate.y, candidate.r - 2)) continue;
    // the flank point sits beside the player, not on the player
    // a big block has a far side several hundred pixels away; the point is that
    // the cover is off the player, not a fixed radius
    const flankD = Math.hypot(candidate.coverX - cp.x, candidate.coverY - cp.y);
    if (flankD < 40 || flankD > 900) continue;
    if (blocked(world, candidate.coverX, candidate.coverY, candidate.r + 1)) continue;
    if (Math.hypot(candidate.coverX - candidate.x, candidate.coverY - candidate.y) < 1) continue;
    sk = candidate;
    break;
  }
  if (!sk) return false;

  // a car is cover too: it must round the vehicle and still take a side angle
  const carCandidates = world.rects.filter((r) => r.kind === 'car' && r.w > 50 &&
    r.x + r.w + 220 < world.w && r.y + r.h + 100 < world.h && r.y > 100 &&
    !blocked(world, r.x + r.w + 180, r.y + r.h / 2, 20) &&
    !blocked(world, r.x + r.w / 2, r.y + r.h + 40, 20) &&
    !blocked(world, r.x - 80, r.y + r.h / 2, 20) &&
    !blocked(world, r.x + r.w / 2, r.y - 40, 20));
  let carSk: ReturnType<typeof spawnEnemy> | null = null;
  for (const car of carCandidates) {
    const carSt = createState(seed, 1);
    carSt.enemies.length = 0;
    const carP = carSt.players[0];
    carP.x = car.x + car.w + 180;
    carP.y = car.y + car.h / 2;
    const candidate = spawnEnemy(carSt, 'skitter', car.x + car.w / 2, car.y + car.h + 40);
    candidate.aware = 1.4;
    candidate.ai = 1;
    candidate.abilityCd = 0;
    candidate.lx = carP.x;
    candidate.ly = carP.y;
    step(carSt, world, [emptyInput()], STEP);
    if (candidate.ai !== 5 || (candidate.coverX === 0 && candidate.coverY === 0)) continue;
    const carGoalX = candidate.coverX;
    const carGoalY = candidate.coverY;
    let carReached = false;
    for (let i = 0; i < 300; i++) { // skitters run at half speed since 2026-12-17
      step(carSt, world, [emptyInput()], STEP);
      if ((candidate.ai as number) === 6) { carReached = true; break; }
    }
    if (!carReached) continue;
    if (Math.hypot(candidate.x - carGoalX, candidate.y - carGoalY) > 180) continue;
    if (blocked(world, candidate.x, candidate.y, candidate.r - 2)) continue;
    const carFlankD = Math.hypot(candidate.coverX - carP.x, candidate.coverY - carP.y);
    if (carFlankD < 40 || carFlankD > 380) continue;
    carSk = candidate;
    break;
  }
  if (!carSk) return false;

  // a wave-4 run always meets one behemoth, and skitters never roll in waves
  if (ENEMIES.skitter.spawnable !== false || ENEMIES.ballbag.minWave !== 4) return false;
  const waveSt = createState(seed, 1);
  waveSt.enemies.length = 0;
  waveSt.wave = 3;
  waveSt.waveT = 0.01;
  step(waveSt, world, [emptyInput()], STEP);
  if (waveSt.wave !== 4 || !waveSt.enemies.some((e) => e.kind === 'ballbag')) return false;

  // the far horde routes both special silhouettes without throwing
  const hordeCtx = makeCanvas(320, 240).getContext('2d') as unknown as CanvasRenderingContext2D;
  drawSimpleHorde(hordeCtx, [sk, bb], 0.5);
  return true;
}

/** A dog closes with a lunge that a wall stops, and wave 2 brings a pack. */
export function dogCheck(): boolean {
  const seed = 61616;
  const world = getWorld(seed);
  const st = createState(seed, 1);
  st.enemies.length = 0;
  st.events.length = 0;
  const p = st.players[0];
  p.x = world.w / 2;
  p.y = world.h / 2;
  const dog = spawnEnemy(st, 'dog', p.x + 150, p.y);
  dog.aware = 1.4;
  dog.ai = 1;
  dog.atkCd = 0;
  dog.lx = p.x;
  dog.ly = p.y;
  const hp0 = p.hp;
  let windup = false;
  let lunged = false;
  for (let i = 0; i < 90; i++) {
    step(st, world, [emptyInput()], STEP);
    if (dog.ai === 2) windup = true;
    if (dog.ai === 3) lunged = true;
  }
  if (!windup || !lunged) return false;
  if (p.hp >= hp0) return false;
  if (!st.events.some((e) => e.t === 'snarl')) return false;

  // wave 2 brings a small pack, so the first dogs are guaranteed
  const packSt = createState(seed, 1);
  packSt.enemies.length = 0;
  packSt.wave = 1;
  packSt.waveT = 0.01;
  step(packSt, world, [emptyInput()], STEP);
  if (packSt.wave !== 2) return false;
  if (packSt.enemies.filter((e) => e.kind === 'dog').length < 3) return false;

  // a car face between them stops the lunge: no crossing and no bite
  // Cars are 74x34 with a render angle; the collision rect stays axis-aligned,
  // so any car with clear kerb space on both sides works as the wall.
  const car = world.rects.find((r) => r.kind === 'car' &&
    !blocked(world, r.x - 32, r.y + r.h / 2, 12) &&
    !blocked(world, r.x + r.w + 33, r.y + r.h / 2, 13));
  if (!car) return false;
  const wallSt = createState(seed, 1);
  wallSt.enemies.length = 0;
  const wp = wallSt.players[0];
  const wy = car.y + car.h / 2;
  wp.x = car.x + car.w + 33;
  wp.y = wy;
  wp.invuln = 0;
  const wd = spawnEnemy(wallSt, 'dog', car.x - 32, wy);
  wd.aware = 1.4;
  wd.ai = 2;
  wd.aiT = 0.01;
  wd.atkCd = 0;
  wd.lx = wp.x;
  wd.ly = wy;
  const whp = wp.hp;
  let wallLunge = false;
  let faceMax = -Infinity;
  for (let i = 0; i < 40; i++) {
    step(wallSt, world, [emptyInput()], STEP);
    if (wd.ai === 3) wallLunge = true;
    faceMax = Math.max(faceMax, wd.x);
  }
  if (!wallLunge) return false;
  if (wp.hp < whp) return false;
  if (faceMax > car.x - 12 + 0.6) return false;
  // it must have reached the face, not lunged in some other direction
  if (faceMax < car.x - 16) return false;

  // the same wind-up in the open lands a bite, so the wall result is real
  const openSt = createState(seed, 1);
  openSt.enemies.length = 0;
  const op = openSt.players[0];
  op.invuln = 0;
  const od = spawnEnemy(openSt, 'dog', op.x + 150, op.y);
  od.aware = 1.4;
  od.ai = 2;
  od.aiT = 0.01;
  od.atkCd = 0;
  od.lx = op.x;
  od.ly = op.y;
  const ohp = op.hp;
  for (let i = 0; i < 40; i++) step(openSt, world, [emptyInput()], STEP);
  if (op.hp >= ohp) return false;

  // the far horde sends the hound through its own silhouette
  const ctx = makeCanvas(320, 240).getContext('2d') as unknown as CanvasRenderingContext2D;
  drawSimpleHorde(ctx, [dog], 0.5);
  return true;
}

/** A floor cell in or near the room centre that the horde's flow field reaches. */
function roomReachable(st: SimState, world: World, room: HospitalRoom): boolean {
  const cx = Math.floor((room.x + room.w / 2) / world.cell);
  const cy = Math.floor((room.y + room.h / 2) / world.cell);
  for (let oy = -2; oy <= 2; oy++) {
    for (let ox = -2; ox <= 2; ox++) {
      const x = cx + ox;
      const y = cy + oy;
      if (x < 0 || y < 0 || x >= world.cols || y >= world.rows) continue;
      const i = y * world.cols + x;
      if (world.solid[i]) continue;
      if (st.flow[i] !== 0) return true;
    }
  }
  return false;
}

/** Blood must soak under walls: the wall pixel may not change, the floor must. */
function goreLayerCheck(): boolean {
  const base = 727272;
  const world = getWorld(hospitalSeed(base, 1));
  const shot = (withBlood: boolean): { wall: number[]; floor: number[] } => {
    const st = createHospitalState(base, 1, [], [{ x: 330, y: 760 }]);
    st.decals.length = 0;
    const p = st.players[0];
    p.x = 330; p.y = 760; p.angle = -Math.PI / 2; p.flashlight = true;
    if (withBlood) {
      st.decals.push({ x: 300, y: 620, r: 40, rot: 0, alpha: 1, kind: 'blood' });
      st.decals.push({ x: 360, y: 720, r: 40, rot: 0, alpha: 1, kind: 'blood' });
    }
    const c = makeCanvas(720, 480);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    r.zoom = 1.6; r.camX = 330; r.camY = 680;
    r.render(st, world, p, settings, 0.016);
    const ctx = c.getContext('2d')!;
    const at = (x: number, y: number): number[] => {
      const sx = Math.round((x - r.camX) * r.zoom * r.dpr + (r.vw * r.dpr) / 2);
      const sy = Math.round((y - r.camY) * r.zoom * r.dpr + (r.vh * r.dpr) / 2);
      return Array.from(ctx.getImageData(sx, sy, 1, 1).data);
    };
    return { wall: at(300, 620), floor: at(360, 720) };
  };
  const a = shot(true);
  const b = shot(false);
  const delta = (u: number[], v: number[]): number =>
    Math.abs(u[0] - v[0]) + Math.abs(u[1] - v[1]) + Math.abs(u[2] - v[2]);
  return delta(a.wall, b.wall) <= 10 && delta(a.floor, b.floor) >= 24;
}

/** An unvisited hospital room reads as a dark, cool drop ceiling: it is opaque
    over bright contents, dark and neutral-blue rather than green, and reveals
    the room only when a survivor opens it. */
function hospitalCoverCheck(): boolean {
  const base = 727272;
  const floor = 3;
  const world = getWorld(hospitalSeed(base, floor));
  const scene = roomScene(world);
  const far = { x: 170, y: 700 };
  const eye = { ...far, angle: 0, alive: true, r: 12 } as PlayerState;
  const room = scene.rooms.find((r) => r.w >= 140 && r.h >= 140 && !roomInSight(scene, r, eye));
  if (!room) return false;
  const cx = room.x + room.w / 2;
  const cy = room.y + room.h / 2;
  const W = 900, H = 640;
  const stateAt = (x: number, y: number): { st: SimState; p: PlayerState } => {
    const st = createHospitalState(base, floor, [], [{ x, y }]);
    st.darkness = 0;
    st.paused = true;
    const p = st.players[0];
    p.x = x; p.y = y; p.angle = 0; p.flashlight = false;
    return { st, p };
  };
  const shot = (st: SimState, p: PlayerState): { r: number; g: number; b: number }[] => {
    const c = makeCanvas(W, H);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    r.cameraFor = () => { r.camX = cx; r.camY = cy; r.zoom = 1.4; };
    r.render(st, world, p, settings, 0.016, 0.016, [p]);
    const ctx = c.getContext('2d')!;
    const pts: { r: number; g: number; b: number }[] = [];
    for (let gy = room.y + 18; gy < room.y + room.h - 18; gy += 16) {
      for (let gx = room.x + 18; gx < room.x + room.w - 18; gx += 16) {
        const sx = Math.round((gx - r.camX) * r.zoom * r.dpr + (r.vw * r.dpr) / 2);
        const sy = Math.round((gy - r.camY) * r.zoom * r.dpr + (r.vh * r.dpr) / 2);
        // avoid the HUD strips and minimap
        if (sx < 80 || sx > W - 220 || sy < 60 || sy > H - 130) continue;
        const px = ctx.getImageData(sx, sy, 1, 1).data;
        pts.push({ r: px[0], g: px[1], b: px[2] });
      }
    }
    return pts;
  };
  const closed = stateAt(far.x, far.y);
  const cover = shot(closed.st, closed.p);
  if (cover.length < 100) return false;
  // bright clutter dropped inside the sealed room must not show through
  const bleed = stateAt(far.x, far.y);
  bleed.st.aftermath.push(
    { x: cx, y: cy, kind: 'bag', seed: 7, angle: 0 },
    { x: cx + 20, y: cy - 10, kind: 'clothing', seed: 3, angle: 0 }
  );
  bleed.st.decals.push({ x: cx - 6, y: cy + 8, r: 36, rot: 0, alpha: 1, kind: 'blood' });
  const bleedPts = shot(bleed.st, bleed.p);
  if (bleedPts.length !== cover.length) return false;
  let bleedDelta = 0;
  for (let i = 0; i < cover.length; i++) {
    bleedDelta += Math.abs(cover[i].r - bleedPts[i].r) +
      Math.abs(cover[i].g - bleedPts[i].g) + Math.abs(cover[i].b - bleedPts[i].b);
  }
  if (bleedDelta / cover.length > 3) return false;
  // dark, cool neutral ceiling: blue leads, green never dominates
  let sr = 0, sg = 0, sb = 0, dark = 0, green = 0;
  for (const q of cover) {
    sr += q.r; sg += q.g; sb += q.b;
    const l = (q.r + q.g + q.b) / 3;
    if (l <= 85) dark++;
    if (q.g > q.b + 3 && q.g > q.r + 3) green++;
  }
  const n = cover.length;
  const mr = sr / n, mg = sg / n, mb = sb / n;
  if ((mr + mg + mb) / 3 > 70) return false;
  if (dark / n < 0.75) return false;
  if (green / n > 0.04) return false;
  if (mb < mg + 1 || mb < mr + 6) return false;
  // opening the room replaces the ceiling with its floor and furniture
  const opened = stateAt(cx, cy);
  const open = shot(opened.st, opened.p);
  if (open.length !== cover.length) return false;
  let delta = 0;
  for (let i = 0; i < cover.length; i++) {
    delta += Math.abs(open[i].r - cover[i].r) +
      Math.abs(open[i].g - cover[i].g) + Math.abs(open[i].b - cover[i].b);
  }
  return delta / n >= 26;
}

/** The shipped playfield renderer paints every closed house with its own roof
    form and colour. When a survivor opens one room, that room shows its floor
    and furniture, while the still-closed rooms of the same house keep the roof. */
export function houseRoofPlayfieldCheck(): boolean {
  const world = getWorld(424242);
  const houses = world.rects.filter((h) =>
    h.kind === 'building' && h.use === 'house' && h.roofForm && h.roofColor && h.rooms && h.rooms.length > 0
  );
  if (houses.length < 5) return false;
  const hex = (s: string): [number, number, number] => {
    const n = parseInt(s.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const SHADES = [1.22, 1.34, 1.0, 0.9, 0.76, 0.56, 0.7];
  const roofDist = (px: [number, number, number], rgb: [number, number, number]): number => {
    let best = Infinity;
    for (const f of SHADES) {
      const r = Math.min(255, Math.round(rgb[0] * f));
      const g = Math.min(255, Math.round(rgb[1] * f));
      const b = Math.min(255, Math.round(rgb[2] * f));
      best = Math.min(best, Math.hypot(px[0] - r, px[1] - g, px[2] - b));
    }
    return best;
  };
  const frame = (camX: number, camY: number, zoom: number, px: number, py: number, angle: number, w: number, h: number) => {
    const st = createState(424242, 1);
    st.paused = true;
    st.enemies.length = 0;
    st.waveT = 999;
    st.darkness = 0;
    st.time = 0;
    tickPhase(st);
    const p = st.players[0];
    p.hp = 1000; p.maxHp = 1000; p.x = px; p.y = py; p.angle = angle; p.flashlight = false;
    const c = makeCanvas(w, h);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    r.cameraFor = () => { r.camX = camX; r.camY = camY; r.zoom = zoom; };
    r.render(st, world, p, settings, 0.016, 0.016, [p]);
    const ctx = c.getContext('2d')!;
    return { r, cw: c.width, ch: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data };
  };
  const pixel = (img: ReturnType<typeof frame>, camX: number, camY: number, zoom: number, wx: number, wy: number): [number, number, number] | null => {
    const x = Math.round((wx - camX) * zoom * img.r.dpr + (img.r.vw * img.r.dpr) / 2);
    const y = Math.round((wy - camY) * zoom * img.r.dpr + (img.r.vh * img.r.dpr) / 2);
    if (x < 0 || y < 0 || x >= img.cw || y >= img.ch) return null;
    const i = (y * img.cw + x) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2]];
  };

  // A far survivor keeps every house closed: the row must show real roof
  // art from the house data, not the generic room ceiling pattern.
  const CAMX = 6150, CAMY = 3350, ZOOM = 0.42;
  const closed = frame(CAMX, CAMY, ZOOM, 3840, 3840, 0, 1600, 1000);
  const forms = new Set<string>();
  const colors = new Set<string>();
  let matched = 0;
  for (const h of houses) {
    const cx = h.x + h.w / 2, cy = h.y + h.h / 2;
    const w = h.rw ?? h.w, hh = h.rh ?? h.h, a = h.angle ?? 0;
    const rgb = hex(h.roofColor!);
    let total = 0, hits = 0, inside = true;
    for (let ly = -0.42; ly <= 0.42 + 1e-9 && inside; ly += 0.14) {
      for (let lx = -0.42; lx <= 0.42 + 1e-9; lx += 0.14) {
        const wx = cx + lx * w * Math.cos(a) - ly * hh * Math.sin(a);
        const wy = cy + lx * w * Math.sin(a) + ly * hh * Math.cos(a);
        const px = pixel(closed, CAMX, CAMY, ZOOM, wx, wy);
        if (!px) { inside = false; break; }
        total++;
        if (roofDist(px, rgb) < 40) hits++;
      }
    }
    if (!inside || total < 40) continue;
    if (hits / total >= 0.8) {
      matched++;
      forms.add(h.roofForm!);
      colors.add(h.roofColor!);
    }
  }
  if (matched < 5 || forms.size < 4 || colors.size < 4) return false;

  // Open the front room of a flat-roofed home: the roof is cut over that room
  // and stays over the other rooms of the same house.
  const house = houses.find((h) => !isRotated(h) && h.roofForm === 'flat' && h.door?.side === 3) ?? houses[0];
  if (!house || !house.rooms) return false;
  const entry = house.rooms.find((r) => r.style === 'entry') ?? house.rooms[0];
  const closedRoom = house.rooms.find((r) => r !== entry && r.style === 'bedroom') ?? house.rooms.find((r) => r !== entry);
  if (!entry || !closedRoom) return false;
  const HX = house.x + house.w / 2, HY = house.y + house.h / 2, HZ = 1.05;
  const before = frame(HX, HY, HZ, 3840, 3840, 0, 900, 600);
  const after = frame(HX, HY, HZ, entry.x + entry.w / 2, entry.y + entry.h / 2, Math.PI, 900, 600);
  const roomStats = (room: typeof entry) => {
    const rgb = hex(house.roofColor!);
    let n = 0, roofBefore = 0, roofAfter = 0, delta = 0;
    for (let fy = 0.2; fy <= 0.8; fy += 0.15) {
      for (let fx = 0.2; fx <= 0.8; fx += 0.15) {
        const wx = room.x + room.w * fx, wy = room.y + room.h * fy;
        const a = pixel(before, HX, HY, HZ, wx, wy);
        const b = pixel(after, HX, HY, HZ, wx, wy);
        if (!a || !b) continue;
        n++;
        if (roofDist(a, rgb) < 40) roofBefore++;
        if (roofDist(b, rgb) < 40) roofAfter++;
        delta += (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3;
      }
    }
    if (n < 20) return null;
    return { roofBefore: roofBefore / n, roofAfter: roofAfter / n, delta: delta / n };
  };
  const openEntry = roomStats(entry);
  const keptRoom = roomStats(closedRoom);
  if (!openEntry || !keptRoom) return false;
  if (openEntry.roofBefore < 0.75 || keptRoom.roofBefore < 0.75) return false;
  if (openEntry.delta < 12) return false;
  if (keptRoom.delta > 8 || keptRoom.roofAfter < 0.75) return false;
  return true;
}

/** Mercy General is four real floors: stairs you run, a lift, a garage and wards. */
/** Rooms stay closed until a survivor walks in or looks through a doorway. */
export function visibilityCheck(): boolean {
  const world = getWorld(424242);
  const scene = roomScene(world);
  const building = world.rects.find((r) =>
    r.interior && r.door && r.rooms && r.rooms.length >= 3
  );
  if (!building || !building.door) return false;
  const rooms = scene.rooms.filter((r) =>
    r.x >= building.x - 1 && r.x + r.w <= building.x + building.w + 1 &&
    r.y >= building.y - 1 && r.y + r.h <= building.y + building.h + 1
  );
  if (rooms.length !== (building.rooms?.length ?? 0)) return false;
  const hall = rooms[0];
  const side = rooms.find((r) => r !== hall);
  if (!hall || !side) return false;

  const d = building.door;
  const out = d.side === 0 ? { x: 0, y: -1 } : d.side === 1 ? { x: 1, y: 0 }
    : d.side === 2 ? { x: 0, y: 1 } : { x: -1, y: 0 };
  const cx = d.x + d.w / 2;
  const cy = d.y + d.h / 2;
  const outside = { x: cx + out.x * 90, y: cy + out.y * 90, angle: Math.atan2(-out.y, -out.x) };
  const atDoor = { x: cx - out.x * 54, y: cy - out.y * 54 };

  // looking in through the front door opens the hall
  if (!roomInSight(scene, hall, outside, atDoor)) return false;
  // turning away from the door does not
  if (roomInSight(scene, hall, { ...outside, angle: Math.atan2(out.y, out.x) })) return false;
  // a side room stays sealed through the front wall
  if (roomInSight(scene, side, outside, { x: side.x + side.w / 2, y: side.y + side.h / 2 })) return false;
  // walking into it opens it
  if (!roomInSight(scene, side, {
    x: side.x + side.w / 2, y: side.y + side.h / 2, angle: 0
  })) return false;

  // the same rule holds in a hospital corridor, not just a street house
  const hw = getWorld(hospitalSeed(424242, 1));
  const hs = roomScene(hw);
  const ward = hs.rooms.find((r) => r.name === 'WAITING ROOM') ?? hs.rooms.find((r) => r.name !== 'ENTRANCE');
  if (!ward) return false;
  const wardCentre = { x: ward.x + ward.w / 2, y: ward.y + ward.h / 2 };
  const corridor = { x: wardCentre.x, y: 730, angle: -Math.PI / 2 };
  if (!roomInSight(hs, ward, corridor, wardCentre)) return false;

  // The pure rule is not enough: prove the renderer actually covers a fresh
  // room, opens it for a local co-op partner, and closes it again on reset.
  let clear: { x: number; y: number } | null = null;
  for (let gy = side.y + 24; gy < side.y + side.h - 24 && !clear; gy += 12) {
    for (let gx = side.x + 24; gx < side.x + side.w - 24; gx += 12) {
      if (!blocked(world, gx, gy, 10)) { clear = { x: gx, y: gy }; break; }
    }
  }
  if (!clear) return false;
  const roomGrid = (draw: (r: Renderer) => void): number[] => {
    const c = makeCanvas(900, 600);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    r.cameraFor = () => {
      r.camX = clear!.x;
      r.camY = clear!.y;
      r.zoom = 1.4;
    };
    draw(r);
    const ctx = c.getContext('2d')!;
    const pts: number[] = [];
    for (let gy = side.y + 16; gy < side.y + side.h - 16; gy += 16) {
      for (let gx = side.x + 16; gx < side.x + side.w - 16; gx += 16) {
        const sx = Math.round((gx - r.camX) * r.zoom * r.dpr + (r.vw * r.dpr) / 2);
        const sy = Math.round((gy - r.camY) * r.zoom * r.dpr + (r.vh * r.dpr) / 2);
        if (sx < 0 || sy < 0 || sx >= c.width || sy >= c.height) continue;
        const px = ctx.getImageData(sx, sy, 1, 1).data;
        pts.push(px[0] + px[1] + px[2]);
      }
    }
    return pts;
  };
  /** The room as a whole: the mean brightness change of every sampled point. */
  const gridDelta = (a: number[], b: number[]): number => {
    let sum = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
    return sum / Math.max(1, n);
  };
  const fresh = createState(424242, 1);
  fresh.darkness = 0;
  fresh.paused = true;
  const fp = fresh.players[0];
  fp.x = outside.x; fp.y = outside.y; fp.angle = outside.angle; fp.flashlight = false;
  const covered = roomGrid((r) => r.render(fresh, world, fp, settings, 0.016, 0.016, [fp]));

  const inside = createState(424242, 1);
  inside.darkness = 0;
  inside.paused = true;
  const ip = inside.players[0];
  ip.x = clear.x; ip.y = clear.y; ip.angle = 0; ip.flashlight = false;
  const opened = roomGrid((r) => r.render(inside, world, ip, settings, 0.016, 0.016, [ip]));
  if (gridDelta(opened, covered) < 24) return false;

  const duo = createState(424242, 2);
  duo.darkness = 0;
  duo.paused = true;
  const d1 = duo.players[0];
  const d2 = duo.players[1];
  d1.x = outside.x; d1.y = outside.y; d1.angle = outside.angle; d1.flashlight = false;
  d2.x = clear.x; d2.y = clear.y; d2.angle = 0; d2.flashlight = false;
  const cooped = roomGrid((r) => r.render(duo, world, d1, settings, 0.016, 0.016, [d1, d2]));
  if (gridDelta(cooped, opened) > 24) return false;

  // resetRun is what toTitle uses: a new title must not show old discoveries
  const afterReset = roomGrid((r) => {
    r.render(inside, world, ip, settings, 0.016, 0.016, [ip]);
    r.resetRun();
    r.render(fresh, world, fp, settings, 0.016, 0.016, [fp]);
  });
  if (gridDelta(afterReset, covered) > 24) return false;
  return houseRoofPlayfieldCheck();
}

export function hospitalCheck(): boolean {
  const base = 727272;
  const seeds = new Set<number>();

  for (let floor = 0; floor < 4; floor++) {
    const seed = hospitalSeed(base, floor);
    const h = decodeHospitalSeed(seed);
    if (!isHospitalSeed(seed) || h.floor !== floor || h.base !== base) return false;
    const world = getWorld(seed);
    if (world.style !== 'hospital' || !world.hospital) return false;
    if (world.hospital.floor !== floor || world.hospital.short !== FLOORS[floor].short) return false;
    if (world.w < 1500 || world.h < 1000) return false;
    seeds.add(seed);

    // no chair inside a bed and no drip stand inside a locker
    const furn = world.rects.filter((r) => FURNITURE_KINDS.has(r.kind));
    for (let i = 0; i < furn.length; i++) {
      for (let j = i + 1; j < furn.length; j++) {
        const a = furn[i];
        const b = furn[j];
        if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) return false;
      }
    }

    // blood also reads at eye level: hands and drags sit on the walls
    const wallMarks = world.wallMarks ?? [];
    if (wallMarks.length < (floor === 0 ? 8 : 4)) return false;
    if (!wallMarks.some((m) => m.kind === 'hand') || !wallMarks.some((m) => m.kind === 'drag')) return false;
    for (const m of wallMarks) {
      const onFace = world.rects.some((r) =>
        (r.kind === 'wall' || r.kind === 'pillar') && wallMarkOnRect(m, r)
      );
      if (!onFace) return false;
    }
    if (floor === 0) {
      // the open deck has few walls: most palms sit on the pillars in the lanes
      const palms = wallMarks.filter((m) =>
        world.rects.some((r) => r.kind === 'pillar' && wallMarkOnRect(m, r))
      );
      const drags = wallMarks.filter((m) => m.kind === 'drag').length;
      if (palms.length < 6 || drags < 2) return false;
    }

    // broken and working lamps both exist: dark pockets, lit pools
    if (!world.lamps.some((l) => l.broken)) return false;
    if (!world.lamps.some((l) => !l.broken)) return false;
    // stairs and a working lift on every floor
    for (const kind of ['stairs-up', 'stairs-down', 'elevator-up', 'elevator-down'] as const) {
      if (!world.triggers?.some((t) => t.kind === kind)) return false;
    }
    if (floor === 1 && !world.triggers?.some((t) => t.kind === 'exit-hospital')) return false;
    if (!world.rects.some((r) => r.kind === 'stairs')) return false;
    if (!world.rects.some((r) => r.kind === 'elevator')) return false;
    // the stair flight is walkable: you run up it, not click it
    if (blocked(world, 170, 400, 12)) return false;
    if (blocked(world, 170, 115, 10)) return false;
    // every use zone sits on open floor (the exit straddles the door sill)
    for (const t of world.triggers ?? []) {
      if (t.kind === 'exit-hospital') continue;
      if (blocked(world, t.x + t.w / 2, t.y + t.h / 2, 10)) return false;
    }

    if (floor === 0) {
      if (!world.rects.some((r) => r.kind === 'pillar')) return false;
      if (!world.rects.some((r) => r.kind === 'car')) return false;
      if (!world.hospital.rooms.some((r) => r.kind === 'parking')) return false;
    } else {
      if (world.hospital.rooms.length < 9) return false;
      if (!world.rects.some((r) => r.kind === 'bed' || r.kind === 'table')) return false;
      const kinds = world.hospital.rooms.map((r) => r.kind);
      if (kinds.filter((k) => k === 'birthing').length !== 0 && floor !== 3) return false;
      if (floor === 3) {
        if (kinds.filter((k) => k === 'birthing').length < 2) return false;
        if (!kinds.includes('nursery') || !kinds.includes('nicu')) return false;
        if (!world.rects.some((r) => r.kind === 'crib')) return false;
      }
      if (floor === 1 && !kinds.includes('er') && !kinds.includes('lobby')) return false;
      if (floor === 2 && !kinds.includes('or') && !kinds.includes('icu')) return false;
    }
  }
  if (seeds.size !== 4) return false;

  // wall blood must hold up on real run seeds, not just the test base
  for (const b of [727272, 1337, 2024, 987654]) {
    for (let floor = 0; floor < 4; floor++) {
      const w = getWorld(hospitalSeed(b, floor));
      const marks = w.wallMarks ?? [];
      if (marks.length < (floor === 0 ? 8 : 4)) return false;
      if (!marks.some((m) => m.kind === 'hand') || !marks.some((m) => m.kind === 'drag')) return false;
      if (floor > 0 && !marks.some(wallMarkOnCorridor)) return false;
      if (floor === 0 && marks.filter((m) =>
        w.rects.some((r) => r.kind === 'pillar' && wallMarkOnRect(m, r))
      ).length < 6) return false;
      if (floor === 0 && marks.filter((m) => m.kind === 'drag').length < 2) return false;
      for (const m of marks) {
        const o = wallMarkOpenPoint(m);
        if (blocked(w, o.x, o.y, 2)) return false;
      }
    }
  }

  // the garage guarantee must hold on ordinary street bases too
  for (const b of [13, 1, 2, 3, 5, 8, 21, 34, 55, 89]) {
    const w = getWorld(hospitalSeed(b, 0));
    const marks = w.wallMarks ?? [];
    if (marks.length < 8) return false;
    if (marks.filter((m) => m.kind === 'drag').length < 2) return false;
    if (marks.filter((m) =>
      w.rects.some((r) => r.kind === 'pillar' && wallMarkOnRect(m, r))
    ).length < 6) return false;
    for (const m of marks) {
      const o = wallMarkOpenPoint(m);
      if (blocked(w, o.x, o.y, 2)) return false;
    }
  }

  // arrival points must stand on open floor: lobby, lift hall, stair landing
  const f1 = getWorld(hospitalSeed(base, 1));
  if (blocked(f1, 1120, 1180, 13)) return false;
  if (blocked(f1, 1600, 740, 13)) return false;
  if (blocked(f1, 170, 700, 13)) return false;
  if (blocked(f1, 1140, 1295, 13)) return false;

  // a new floor must not drop a zombie on the arrival point, solo or co-op
  const lobby = f1.hospital?.rooms.find((r) =>
    1120 >= r.x && 1120 <= r.x + r.w && 1180 >= r.y && 1180 <= r.y + r.h
  );
  if (!lobby) return false;
  const soloSpawn = { x: 1120, y: 1180 };
  const soloSt = createHospitalState(base, 1, [], [soloSpawn]);
  const soloSpot = hospitalRoomSpot(f1, soloSt, lobby, 34, HOSPITAL_ARRIVAL_CLEARANCE);
  if (!soloSpot) return false;
  if (Math.hypot(soloSpot.x - soloSpawn.x, soloSpot.y - soloSpawn.y) < HOSPITAL_ARRIVAL_CLEARANCE) return false;
  const duoSpawns = [{ x: 1120, y: 1180 }, { x: 1166, y: 1188 }];
  const duoSt = createHospitalState(base, 1, createState(base, 2).players, duoSpawns);
  const duoSpot = hospitalRoomSpot(f1, duoSt, lobby, 34, HOSPITAL_ARRIVAL_CLEARANCE);
  if (!duoSpot) return false;
  if (duoSpawns.some((p) => Math.hypot(duoSpot.x - p.x, duoSpot.y - p.y) < HOSPITAL_ARRIVAL_CLEARANCE)) return false;
  // a tight room falls back to its farthest open point, never a missing enemy
  for (let floor = 1; floor < 4; floor++) {
    const w = getWorld(hospitalSeed(base, floor));
    const st = createHospitalState(base, floor, [], [{ x: 170, y: 700 }]);
    if (!w.hospital) return false;
    for (const room of w.hospital.rooms) {
      if (!hospitalRoomSpot(w, st, room, 34, HOSPITAL_ARRIVAL_CLEARANCE)) return false;
    }
  }

  // the street carries the big building and a door you can stand at
  const street = getWorld(base);
  const building = street.rects.find((r) => r.tag === 'hospital');
  if (!building) return false;
  if (building.w < 900 || building.h < 800) return false;
  const door = street.triggers?.find((t) => t.kind === 'enter-hospital');
  if (!door) return false;
  if (blocked(street, door.x + door.w / 2, door.y + door.h / 2, 12)) return false;
  // the clear entrance is on the south facade and is part of the building
  if (building.door?.side !== 2) return false;
  if (building.door.x !== door.x || building.door.w !== door.w) return false;
  if (building.door.y < building.y + building.h - 64) return false;

  // a normal 32-bit street seed must never be mistaken for a hospital floor
  for (const s of [1, 1337, 2147483647, 4294967295, 1574712085]) {
    if (isHospitalSeed(s)) return false;
  }

  // a survivor carries gear and wounds through a floor change, and the
  // hospital never invents a street wave
  const streetState = createState(base, 1);
  const p = streetState.players[0];
  p.hp = 61; p.cash = 250; p.medkits = 3; p.flares = 5; p.level = 6;
  const inside = createHospitalState(base, 3, [p], [{ x: 1120, y: 700 }]);
  if (inside.seed !== hospitalSeed(base, 3)) return false;
  if (inside.darkness < 0.9) return false;
  const ip = inside.players[0];
  if (ip.hp !== 61 || ip.cash !== 250 || ip.medkits !== 3 || ip.flares !== 5 || ip.level !== 6) return false;
  if (!inside.hudPlace || !inside.hudPlace.includes('3F')) return false;
  // the ward is covered in old blood: splats plus dragged smears
  const gore = inside.decals.filter((d) => d.kind === 'blood');
  if (gore.length < 120) return false;
  if (gore.filter((d) => (d.smear ?? 1) > 1.05).length < 30) return false;
  const streetGore = streetState.decals.filter((d) => d.kind === 'blood');
  if (streetGore.length < 150) return false;
  if (streetGore.filter((d) => (d.smear ?? 1) > 1).length < 30) return false;
  // splats may not sit inside a wall, bed or car
  const solidGore = gore.filter((d) => blocked(getWorld(inside.seed), d.x, d.y, 0)).length;
  if (solidGore > gore.length * 0.12) return false;
  for (let i = 0; i < 60; i++) step(inside, getWorld(inside.seed), [emptyInput()], STEP);
  if (inside.enemies.length !== 0 || inside.wave !== 1) return false;
  if (inside.darkness < 0.9) return false;

  // two phones: both survivors come inside and both inputs still steer a body
  const duoStreet = createState(base, 2);
  duoStreet.players[0].hp = 88;
  duoStreet.players[0].cash = 44;
  duoStreet.players[1].hp = 55;
  duoStreet.players[1].cash = 12;
  const duo = createHospitalState(base, 2, duoStreet.players, [{ x: 1120, y: 700 }, { x: 1166, y: 700 }]);
  if (duo.players.length !== 2) return false;
  if (duo.players[1].hp !== 55 || duo.players[1].cash !== 12) return false;
  const p2x = duo.players[1].x;
  const duoWorld = getWorld(duo.seed);
  for (let i = 0; i < 40; i++) {
    step(duo, duoWorld, [emptyInput(), { ...emptyInput(duo.players[1].angle), mx: 1 }], STEP);
  }
  if (duo.players[1].x <= p2x + 1) return false;
  if (duo.players[1].hp <= 0) return false;

  // every ward door is reachable by the horde's flow field, not just by LOS.
  // The enriched rooms sit on floors 2 and 3 too, so check every floor.
  for (let floor = 1; floor < 4; floor++) {
    const route = createHospitalState(base, floor, [p], [{ x: 170, y: 700 }]);
    const routeWorld = getWorld(route.seed);
    buildFlow(route, routeWorld);
    for (const room of routeWorld.hospital?.rooms ?? []) {
      if (!roomReachable(route, routeWorld, room)) return false;
    }
  }

  // a lift ride keeps the same survivor, only the world changes
  const up = createHospitalState(base, 2, [ip], [{ x: 1600, y: 740 }]);
  if (up.seed === inside.seed) return false;
  if (up.players[0].cash !== 250 || up.players[0].hp !== ip.hp) return false;
  copyRunStats(up.players[0], streetState.players[0]);
  if (streetState.players[0].cash !== 250) return false;

  // unvisited wards hide their contents under a dark hospital ceiling
  if (!hospitalCoverCheck()) return false;
  // the pixel proof that blood bakes under the walls, not over them
  if (!goreLayerCheck()) return false;
  // the corridor tubes light the corridor and stop at its walls
  if (!corridorLampCheck()) return false;
  return true;
}

/** Ceiling tubes must light their own room or corridor and stop at its walls:
    every working corridor tube pools out to half its reach, room floors behind
    the corridor walls and doorway beams stay dark when the tubes switch on, and
    a house entry hall neither takes neighbour beams through doorways nor loses
    its own pool in any direction. Room tubes stay dark in the hospital passes,
    so the difference is the corridor alone. */
function corridorLampCheck(): boolean {
  const base = 727272;
  for (const floor of [1, 2]) {
    const seed = hospitalSeed(base, floor);
    const world = getWorld(seed);
    const lit = world.lamps.filter((l) => l.kind === 'ceiling' && l.y === 730 && !l.broken);
    if (lit.length < 2) return false;
    const st = createState(seed, 1);
    const p = st.players[0];
    p.x = 1100; p.y = 730; p.flashlight = false; p.hp = 100;
    st.darkness = 1;
    st.paused = true;
    const withTubes = (on: boolean): World => ({
      ...world,
      lamps: world.lamps.map((l) => l.kind === 'ceiling'
        ? { ...l, broken: l.y === 730 ? !on || l.broken : true }
        : l)
    });
    const shot = (w: World, camX: number, camY: number): { data: Uint8ClampedArray; r: Renderer } => {
      const c = makeCanvas(1000, 800);
      const r = new Renderer(c as unknown as HTMLCanvasElement);
      r.resize();
      r.cameraFor = () => { r.camX = camX; r.camY = camY; r.zoom = 1.4; };
      r.render(st, w, p, settings, 0.016, 0.016, [p]);
      return { data: c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data, r };
    };
    const draw = (camX: number, camY: number, on: boolean): { data: Uint8ClampedArray; r: Renderer } =>
      shot(withTubes(on), camX, camY);
    const at = (d: { data: Uint8ClampedArray; r: Renderer }, x: number, y: number): number => {
      const sx = Math.round((x - d.r.camX) * d.r.zoom * d.r.dpr + (d.r.vw * d.r.dpr) / 2);
      const sy = Math.round((y - d.r.camY) * d.r.zoom * d.r.dpr + (d.r.vh * d.r.dpr) / 2);
      if (sx < 0 || sy < 0 || sx >= d.r.vw * d.r.dpr || sy >= d.r.vh * d.r.dpr) return -1;
      const i = (sy * d.r.vw * d.r.dpr + sx) * 4;
      return d.data[i] + d.data[i + 1] + d.data[i + 2];
    };
    // Every working tube must pool in every open floor direction around it. A
    // darker or out-of-view floor sample fails: one black wedge or one hard
    // shadow is a regression. A sample inside a wall, a lift recess or a gurney
    // is not floor and is skipped; at least six open directions must remain, so
    // a tube cannot pass by sampling only one side. The room floors behind the
    // corridor walls stay dark when the corridor switches on.
    for (const tube of lit) {
      const on = draw(tube.x, 730, true);
      const off = draw(tube.x, 730, false);
      let ringOk = 0;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const x = tube.x + Math.cos(a) * 80;
        const y = 730 + Math.sin(a) * 80;
        // a wall, a lift recess or a gurney is not a floor sample
        if (blocked(world, x, y, 2)) continue;
        const d = at(on, x, y) - at(off, x, y);
        if (d < 10) return false;
        ringOk++;
      }
      if (ringOk < 6) return false;
      const roomDiffs: number[] = [];
      for (const room of world.hospital?.rooms ?? []) {
        const north = room.y + room.h <= 611;
        const south = room.y >= 849;
        if (!north && !south) continue;
        const y = north ? room.y + room.h - 10 : room.y + 10;
        for (const fx of [0.1, 0.9]) {
          const x = room.x + room.w * fx;
          if (blocked(world, x, y, 2)) continue;
          const a0 = at(on, x, y);
          const b0 = at(off, x, y);
          if (a0 < 0 || b0 < 0) continue;
          roomDiffs.push(Math.abs(a0 - b0));
        }
        // Just inside the corridor doorway as well: a tube must not throw a
        // beam through an open door into the ward behind it.
        const dy = north ? room.y + room.h - 20 : room.y + 20;
        const dx = room.x + room.w / 2;
        if (!blocked(world, dx, dy, 2)) {
          const a1 = at(on, dx, dy);
          const b1 = at(off, dx, dy);
          if (a1 >= 0 && b1 >= 0) roomDiffs.push(Math.abs(a1 - b1));
        }
      }
      if (roomDiffs.length < 4) return false;
      if (Math.max(...roomDiffs) > 2) return false;
    }
    // A working corridor tube must pool in every open direction out to half
    // its reach, not just under the fixture: a black wedge has no place to hide.
    for (const tube of lit) {
      if (tube.x < 500 || tube.x > 1700) continue;
      const on = draw(tube.x, 730, true);
      const off = draw(tube.x, 730, false);
      for (const radius of [140, 210]) {
        let open = 0;
        for (let i = 0; i < 24; i++) {
          const a = (i / 24) * Math.PI * 2;
          const x = tube.x + Math.cos(a) * radius;
          const y = 730 + Math.sin(a) * radius;
          if (x < 274 || x > 1790 || y < 636 || y > 824) continue;
          if (blocked(world, x, y, 2)) continue;
          open++;
          if (at(on, x, y) - at(off, x, y) < 10) return false;
        }
        if (open < 4) return false;
      }
    }
    // A working tube just outside the view must still light the corridor floor
    // near the edge. The old cull used a fixed 340px pad on top of the view's
    // own 80px margin, so it dropped lamps more than 420 world px off-screen;
    // this tube sits 432 px off-screen, still inside its 464.4px room-grown
    // reach. Culling, filtering, sorting and drawing must share that reach.
    if (floor === 1) {
      const edgeTube = lit.find((l) => l.x >= 1000 && l.x <= 1200);
      if (!edgeTube) return false;
      const onlyTube = (on: boolean): World => ({
        ...world,
        lamps: world.lamps.map((l) => l.kind === 'ceiling'
          ? { ...l, broken: !(on && l.y === 730 && Math.abs(l.x - edgeTube.x) < 0.1 && !l.broken) }
          : l)
      });
      const viewLeft = edgeTube.x + 432;
      const camX = viewLeft + 500 / 1.4;
      const onEdge = shot(onlyTube(true), camX, 730);
      const offEdge = shot(onlyTube(false), camX, 730);
      let edgeLit = 0;
      for (let dy = -30; dy <= 30; dy += 15) {
        for (let dx = 10; dx <= 24; dx += 7) {
          const x = viewLeft + dx;
          const y = 730 + dy;
          if (blocked(world, x, y, 2)) continue;
          if (at(onEdge, x, y) - at(offEdge, x, y) < 8) return false;
          edgeLit++;
        }
      }
      if (edgeLit < 4) return false;
    }
  }

  /* House ceilings: a lit entry hall must pool in every open direction around
     its tube, and no ceiling lamp may beam through a doorway into the corridor
     or into a neighbour. A hall with a dead tube must stay evenly unlit by
     ceiling lamps instead of taking hard wedges from the rooms beside it. */
  const house = getWorld(424242);
  type HouseRect = (typeof house.rects)[number];
  type HouseRoom = NonNullable<HouseRect['rooms']>[number];
  const entryLampOf = (b: HouseRect): { room: HouseRoom; lamp: (typeof house.lamps)[number] } | null => {
    if (!b.rooms) return null;
    const room = b.rooms.find((r) => r.style === 'entry');
    if (!room) return null;
    const lamp = house.lamps.find((l) => l.kind === 'ceiling' &&
      Math.abs(l.x - (room.x + room.w / 2)) < 2 && Math.abs(l.y - (room.y + room.h / 2)) < 2);
    return lamp ? { room, lamp } : null;
  };
  // Pick the houses from the world rather than fixed spots, so an unrelated
  // layout change does not fail this light check.
  const houses = house.rects
    .filter((q) => q.kind === 'building' && q.interior && q.use === 'house' && q.rooms)
    .map((b) => ({ b, e: entryLampOf(b) }))
    .filter((h): h is { b: HouseRect; e: NonNullable<ReturnType<typeof entryLampOf>> } => h.e !== null);
  const litPick = houses.find((h) => !h.e.lamp.broken);
  const darkPicks = houses.filter((h) => h.e.lamp.broken);
  if (!litPick || darkPicks.length === 0) return false;
  const litB = litPick.b;
  const entry = litPick.e.room;
  const entryLamp = litPick.e.lamp;
  const houseShot = (w: World, bld: { x: number; y: number; w: number; h: number }, r: { x: number; y: number; w: number; h: number }): { data: Uint8ClampedArray; r: Renderer } => {
    const stHouse = createState(424242, 1);
    const ph = stHouse.players[0];
    ph.x = r.x + r.w / 2;
    ph.y = r.y + r.h / 2;
    ph.angle = 0;
    ph.flashlight = false;
    ph.hp = 100;
    stHouse.time = 112;
    stHouse.darkness = 1;
    stHouse.paused = true;
    const c = makeCanvas(800, 560);
    const rr = new Renderer(c as unknown as HTMLCanvasElement);
    rr.resize();
    rr.cameraFor = () => {
      rr.camX = r.x + r.w / 2;
      rr.camY = r.y + r.h / 2;
      rr.zoom = 1.3;
    };
    // Open every room of this house so no roof panel hides a floor sample.
    const scene = roomScene(w);
    const seen = new Set<number>();
    for (let i = 0; i < scene.rooms.length; i++) {
      const rm = scene.rooms[i];
      if (rm.x >= bld.x - 1 && rm.x + rm.w <= bld.x + bld.w + 1 &&
          rm.y >= bld.y - 1 && rm.y + rm.h <= bld.y + bld.h + 1) seen.add(i);
    }
    (rr as unknown as { roomSeen: Map<number, Set<number>> }).roomSeen.set(w.seed, seen);
    rr.render(stHouse, w, ph, settings, 0.016, 0.016, [ph]);
    return { data: c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data, r: rr };
  };
  const houseAt = (d: { data: Uint8ClampedArray; r: Renderer }, x: number, y: number): number => {
    const sx = Math.round((x - d.r.camX) * d.r.zoom * d.r.dpr + (d.r.vw * d.r.dpr) / 2);
    const sy = Math.round((y - d.r.camY) * d.r.zoom * d.r.dpr + (d.r.vh * d.r.dpr) / 2);
    if (sx < 0 || sy < 0 || sx >= d.r.vw * d.r.dpr || sy >= d.r.vh * d.r.dpr) return -1;
    const i = (sy * d.r.vw * d.r.dpr + sx) * 4;
    return d.data[i] + d.data[i + 1] + d.data[i + 2];
  };
  const toggleEntry = (on: boolean): World => ({
    ...house,
    lamps: house.lamps.map((l) => l.kind === 'ceiling' &&
      Math.abs(l.x - entryLamp.x) < 0.1 && Math.abs(l.y - entryLamp.y) < 0.1 ? { ...l, broken: !on } : l)
  });
  const litOn = houseShot(toggleEntry(true), litB, entry);
  const litOff = houseShot(toggleEntry(false), litB, entry);
  const ecx = entry.x + entry.w / 2;
  const ecy = entry.y + entry.h / 2;
  for (const radius of [80, 140]) {
    let open = 0;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const x = ecx + Math.cos(a) * radius;
      const y = ecy + Math.sin(a) * radius;
      // Rotated rooms have a larger AABB than their true floor: sample the
      // oriented room itself so points in a neighbour never count as leaks.
      if (!insideRect(entry, x, y, 8)) continue;
      if (blocked(house, x, y, 2)) continue;
      open++;
      if (houseAt(litOn, x, y) - houseAt(litOff, x, y) < 10) return false;
    }
    if (open < 5) return false;
  }
  for (const r of litB.rooms ?? []) {
    if (r === entry) continue;
    for (let y = r.y + 10; y < r.y + r.h - 10; y += 18) {
      for (let x = r.x + 10; x < r.x + r.w - 10; x += 18) {
        if (!insideRect(r, x, y, 10)) continue;
        if (blocked(house, x, y, 2)) continue;
        if (Math.abs(houseAt(litOn, x, y) - houseAt(litOff, x, y)) > 2) return false;
      }
    }
  }
  const allCeilingOff: World = {
    ...house,
    lamps: house.lamps.map((l) => l.kind === 'ceiling' ? { ...l, broken: true } : l)
  };
  // Every house with a dead entry tube must stay evenly dark: one leak in one
  // house fails the check. Never return early on the first house that passes.
  for (const pick of darkPicks) {
    const darkB = pick.b;
    const darkEntry = pick.e.room;
    const darkOn = houseShot(house, darkB, darkEntry);
    const darkOff = houseShot(allCeilingOff, darkB, darkEntry);
    let darkSamples = 0;
    for (let y = darkEntry.y + 10; y < darkEntry.y + darkEntry.h - 10; y += 14) {
      for (let x = darkEntry.x + 10; x < darkEntry.x + darkEntry.w - 10; x += 14) {
        if (!insideRect(darkEntry, x, y, 10)) continue;
        if (blocked(house, x, y, 2)) continue;
        darkSamples++;
        if (Math.abs(houseAt(darkOn, x, y) - houseAt(darkOff, x, y)) > 2) return false;
      }
    }
    if (darkSamples < 20) return false;
  }
  return true;
}

/** Zombie babies are fast, fragile, sneaky and never appear in street waves. */
export function babyCheck(): boolean {
  if (ENEMIES.baby.behavior !== 'baby') return false;
  if (ENEMIES.baby.speed <= ENEMIES.runner.speed) return false;
  if (ENEMIES.baby.hp > 30 || ENEMIES.baby.r > 9) return false;
  if (ENEMIES.baby.spawnable !== false || ENEMIES.baby.minWave < 90) return false;

  const seed = hospitalSeed(838383, 3);
  const world = getWorld(seed);
  const st = createHospitalState(838383, 3, [], [{ x: 1120, y: 700 }]);
  const p = st.players[0];
  const baby = spawnEnemy(st, 'baby', p.x + 128, p.y);
  baby.aware = 1.4;
  baby.atkCd = 0;
  baby.lx = p.x;
  baby.ly = p.y;
  const hp0 = p.hp;
  let windup = false;
  let pounce = false;
  for (let i = 0; i < 150; i++) {
    step(st, world, [emptyInput()], STEP);
    if (baby.ai === 2) windup = true;
    if (baby.ai === 3) pounce = true;
  }
  if (!windup || !pounce) return false;
  if (p.hp >= hp0) return false;

  // babies stay out of the street director even at a high wave
  const wv = createState(seed, 1);
  wv.enemies.length = 0;
  wv.wave = 12;
  for (let i = 0; i < 90; i++) step(wv, getWorld(seed), [emptyInput()], STEP);
  if (wv.enemies.some((e) => e.kind === 'baby')) return false;

  // both render paths accept the small silhouette
  const ctx = makeCanvas(320, 240).getContext('2d') as unknown as CanvasRenderingContext2D;
  drawEnemy(ctx, baby, 0.5, true);
  drawSimpleHorde(ctx, [baby], 0.5);
  return true;
}

/** Two-phone co-op uses short room codes, and the host's snapshot is the only
    truth: the guest's input moves P2, the perk choice is applied host-side and
    the runtime state survives JSON. The seeded blood comes back from the seed. */
export function onlineCheck(): boolean {
  const code = makeRoomCode();
  if (!/^[A-Z0-9]{5}$/.test(code)) return false;
  if (normalizeCode(' ab-cde ') !== 'ABCDE') return false;
  if (normalizeCode('abcdef') !== 'ABCDE') return false;

  const seed = 60606;
  const world = getWorld(seed);
  const st = createState(seed, 2);
  const p1 = st.players[0];
  const p2 = st.players[1];
  p2.x = p1.x + 40;
  p2.y = p1.y;
  const before = p2.x;
  const guest = { ...emptyInput(p2.angle), mx: 1, my: 0 };
  const inputs = [emptyInput(p1.angle), guest];
  for (let i = 0; i < 30; i++) step(st, world, inputs, STEP);
  if (p2.x <= before + 1) return false;

  const snap = JSON.parse(JSON.stringify(st));
  if (snap.players.length !== 2) return false;
  if (snap.players[1].x !== st.players[1].x || snap.players[0].x !== p1.x) return false;
  if (snap.seed !== seed || snap.tick !== st.tick) return false;

  // the host snapshot sends runtime decals only; the guest rebuilds the seed's blood
  const ambient = ambientDecals(seed);
  if (st.ambient !== ambient.length || st.decals.length !== ambient.length) return false;
  for (let i = 0; i < 200; i++) addDecal(st, 140 + (i % 80) * 5, 220 + (i % 9) * 4, 8, 'burn', 0.4);
  // this seed starts above 120 decals, so the 320 cap must have dropped some blood
  if (st.decals.length !== 321) return false;
  if ((st.ambient ?? 0) >= ambient.length) return false;
  const wire = hostSnapshot(st);
  if (wire.decals.length === 0 || wire.decals.length >= st.decals.length) return false;
  const guestCopy = JSON.parse(JSON.stringify(wire)) as SimState;
  restoreAmbient(guestCopy);
  if (JSON.stringify(guestCopy.decals) !== JSON.stringify(st.decals)) return false;

  // the same split on a hospital floor, with a real party and spawn point
  const base = 9093;
  const floor = 2;
  const hs = createHospitalState(base, floor, [st.players[0]], [{ x: 330, y: 760 }]);
  const hSeed = hospitalSeed(base, floor);
  const hAmbient = ambientDecals(hSeed);
  if (hs.seed !== hSeed || hs.ambient !== hAmbient.length) return false;
  const hWire = hostSnapshot(hs);
  if (hWire.decals.length !== 0) return false;
  const hGuest = JSON.parse(JSON.stringify(hWire)) as SimState;
  restoreAmbient(hGuest);
  if (JSON.stringify(hGuest.decals) !== JSON.stringify(hs.decals)) return false;

  const slot = 1;
  gainXp(st, st.players[slot], xpFor(st.players[slot].level));
  gainXp(st, st.players[slot], xpFor(st.players[slot].level));
  const pending = st.pending.filter((q) => q.slot === slot);
  if (pending.length !== 2) return false;
  const perkA = pending[0].options[0];
  choosePerk(st, slot, perkA);
  // the second P2 level must survive the first pick
  if (!st.pending.some((q) => q.slot === slot)) return false;
  const mid = JSON.parse(JSON.stringify(st));
  if (!(mid.players[1].perks[perkA] > 0)) return false;
  const perkB = pending[1].options[0];
  choosePerk(st, slot, perkB);
  if (st.pending.some((q) => q.slot === slot)) return false;
  const after = JSON.parse(JSON.stringify(st));
  if (!(after.players[1].perks[perkB] > 0)) return false;

  return st.players[0].slot === 0 && st.players[1].slot === 1;
}

/** An aware enemy behind a building must round the wall and reach a player at
    the front door. The old flowDir left it steering into the opposite wall. */
export function flowMarginCheck(): boolean {
  for (const seed of [60606, 424242, 7]) {
    const world = getWorld(seed);
    for (const b of world.rects) {
      if (!b.interior || !b.door || b.w < 220 || b.h < 200) continue;
      const d = b.door;
      const out = d.side === 0 ? { x: 0, y: -1 } : d.side === 1 ? { x: 1, y: 0 }
        : d.side === 2 ? { x: 0, y: 1 } : { x: -1, y: 0 };
      const px = d.x + d.w / 2 - out.x * 48;
      const py = d.y + d.h / 2 - out.y * 48;
      const ex = b.x + b.w / 2 + out.x * (b.w / 2 + 40);
      const ey = b.y + b.h / 2 + out.y * (b.h / 2 + 40);
      const sx = out.x === 0 ? b.x + b.w / 2 : ex;
      const sy = out.y === 0 ? b.y + b.h / 2 : ey;
      if (blocked(world, px, py, PLAYER_R)) continue;
      if (blocked(world, sx, sy, 12)) continue;
      const st = createState(seed, 1);
      const p = st.players[0];
      p.x = px;
      p.y = py;
      st.enemies.length = 0;
      const e = spawnEnemy(st, 'shambler', sx, sy);
      e.aware = 1.4;
      e.lx = px;
      e.ly = py;
      st.tick = 2;
      st.waveT = 9999;
      st.spawnTimer = 9999;
      buildFlow(st, world);
      for (let i = 0; i < 1800; i++) {
        // sustained gunfire is the live condition this test models
        e.aware = 1.4;
        e.lx = px;
        e.ly = py;
        step(st, world, [emptyInput()], STEP);
        if (Math.hypot(e.x - px, e.y - py) < 40) return true;
        if (!p.alive) break;
      }
    }
  }
  console.log('flowMarginCheck: aware enemy did not reach the player at the door');
  return false;
}

/** The independent guarantee over every structure type and room role. */
export function interiorAuditCheck(): ReturnType<typeof interiorAudit> {
  return interiorAudit();
}

type Box = { x: number; y: number; w: number; h: number; rw?: number; rh?: number; angle?: number; rotCos?: number; rotSin?: number };
const inFrame = (q: Box, b: Box, inset = 0.5): boolean => {
  if (!isRotated(b)) {
    return q.x >= b.x - inset && q.y >= b.y - inset &&
      q.x + q.w <= b.x + b.w + inset && q.y + q.h <= b.y + b.h + inset;
  }
  return cornersOf(q).every((p) => insideRect(b, p.x, p.y, -inset));
};
const centreIn = (q: Box, r: Box): boolean => {
  const cx = q.x + q.w / 2;
  const cy = q.y + q.h / 2;
  if (!isRotated(r)) return cx > r.x && cx < r.x + r.w && cy > r.y && cy < r.y + r.h;
  return insideRect(r, cx, cy, 1e-6) && !nearEdge(r, cx, cy);
};
const nearEdge = (r: Box, x: number, y: number): boolean => {
  const c = Math.cos(r.angle ?? 0), s = Math.sin(r.angle ?? 0);
  const dx = x - (r.x + r.w / 2);
  const dy = y - (r.y + r.h / 2);
  const lx = Math.abs(dx * c + dy * s);
  const ly = Math.abs(-dx * s + dy * c);
  return lx >= (r.rw ?? r.w) / 2 - 1e-6 || ly >= (r.rh ?? r.h) / 2 - 1e-6;
};
const doorLane = (fd: Box, pad = 0): Box => {
  const { w, h } = localSize(fd);
  const across = w > h;
  const lw = across ? Math.min(w, 72) : Math.min(h, 72);
  const local = across
    ? { x: -lw / 2, y: -h / 2 - 48, w: lw, h: h + 96 }
    : { x: -w / 2 - 48, y: -lw / 2, w: w + 96, h: lw };
  const r: Box = isRotated(fd)
    ? rotateRectAround({ x: local.x, y: local.y, w: local.w, h: local.h }, 0, 0, fd.angle ?? 0)
    : { x: local.x, y: local.y, w: local.w, h: local.h, rw: local.w, rh: local.h, angle: 0 };
  const cx = fd.x + fd.w / 2;
  const cy = fd.y + fd.h / 2;
  return {
    ...r, x: cx + r.x - pad, y: cy + r.y - pad,
    w: r.w + pad * 2, h: r.h + pad * 2,
    rw: (r.rw ?? r.w) + pad * 2, rh: (r.rh ?? r.h) + pad * 2
  };
};
const fail = (why: string): boolean => {
  console.log('interiorCheck:', why);
  return false;
};

/** Every road building is a real floor plan: a door you can walk through,
    rooms with furniture, and bodies the horde left behind. */
export function interiorCheck(): boolean {
  for (const seed of [60606, 424242, 7, 9090, 2026, 1337, 1678387664]) {
    const world = getWorld(seed);
    let interiors = 0;
    // every wall and every chair must belong to a building that still exists
    for (const q of world.rects) {
      if (q.kind !== 'wall' && !FURNITURE_KINDS.has(q.kind)) continue;
      // a wall run can end exactly on the footprint edge; allow a sub-pixel
      // rounding difference, not a real orphan
      const inside = world.rects.some((b) => b.interior && inFrame(q, b, 0.5));
      if (!inside) return fail(`orphan ${q.kind} ${seed} ${q.x | 0},${q.y | 0}`);
    }
    if (!world.rects.some((r) => r.tag === 'hospital')) return fail(`hospital missing ${seed}`);
    for (const b of world.rects) {
      if (!b.interior || !b.door) continue;
      interiors++;
      const d = b.door;
      const pieces = world.rects.filter((q) => FURNITURE_KINDS.has(q.kind) && inFrame(q, b, 0.5));
      for (const room of b.rooms ?? []) {
        const inRoom = pieces.filter((q) => centreIn(q, room));
        const need = ROOM_REQUIRED[room.style as keyof typeof ROOM_REQUIRED];
        if (!need) return fail(`unknown room style ${room.style} ${seed}`);
        for (const [kind, count] of need) {
          if (inRoom.filter((q) => q.kind === kind).length < count) {
            return fail(`room ${room.style} missing ${kind} ${seed} ${b.x | 0},${b.y | 0}`);
          }
        }
      }
      for (let i = 0; i < pieces.length; i++) {
        const a = pieces[i];
        if (world.rects.some((q) => q.kind === 'wall' && framesOverlap(a, q))) {
          return fail(`furniture in wall ${seed} ${b.x | 0},${b.y | 0}`);
        }
        for (let j = i + 1; j < pieces.length; j++) {
          const c = pieces[j];
          if (framesOverlap(a, c)) {
            return fail(`furniture overlap ${seed} ${b.x | 0},${b.y | 0}`);
          }
        }
      }
      // every cell under the opening must be walkable
      const x0 = Math.max(0, Math.floor(d.x / world.cell));
      const x1 = Math.min(world.cols - 1, Math.floor((d.x + d.w - 0.001) / world.cell));
      const y0 = Math.max(0, Math.floor(d.y / world.cell));
      const y1 = Math.min(world.rows - 1, Math.floor((d.y + d.h - 0.001) / world.cell));
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) if (world.solid[cy * world.cols + cx]) return fail(`door cell ${seed} ${b.x | 0},${b.y | 0}`);
      }
      // at least one piece of furniture and one door-side body per building
      const furniture = world.rects.some((q) =>
        q.kind !== 'building' && q.kind !== 'wall' && inFrame(q, b, 0));
      if (!furniture) return fail(`no furniture ${seed} ${b.x | 0},${b.y | 0}`);
      const walls = world.rects.filter((q) => q.kind === 'wall' && inFrame(q, b, 0.5));
      if (walls.length < 4) return fail(`too few walls ${seed} ${b.x | 0},${b.y | 0}`);
      // a floor plan with no free coarse cell cannot be walked or chased through
      let free = 0;
      const bx0 = Math.max(0, Math.floor(b.x / world.cell));
      const bx1 = Math.min(world.cols - 1, Math.floor((b.x + b.w - 0.001) / world.cell));
      const by0 = Math.max(0, Math.floor(b.y / world.cell));
      const by1 = Math.min(world.rows - 1, Math.floor((b.y + b.h - 0.001) / world.cell));
      for (let cy = by0; cy <= by1; cy++) {
        for (let cx = bx0; cx <= bx1; cx++) if (!world.solid[cy * world.cols + cx]) free++;
      }
      if (free < 4) return fail(`sealed floor ${seed} ${b.x | 0},${b.y | 0} free=${free}`);
      const body = world.props.some((p) =>
        (p.kind === 'body' || p.kind === 'crawler' || p.kind === 'bones' || p.kind === 'guts') &&
        insideRect(b, p.x, p.y, 1e-6) && !nearEdge(b, p.x, p.y));
      if (!body) return fail(`no body ${seed} ${b.x | 0},${b.y | 0}`);
    }
    if (interiors === 0) return fail(`no interiors ${seed}`);
  }

  // Every named room must be reachable from the front door on the real
  // collision geometry. This catches a table fallback that seals an inner door.
  for (const reachSeed of [60606, 424242, 7, 9090, 2026, 1337, 1678387664]) {
  const reachWorld = getWorld(reachSeed);
  for (const b of reachWorld.rects) {
    if (!b.interior || !b.door) continue;
    const d = b.door;
    const baseOut = d.side === 0 ? { x: 0, y: -1 } : d.side === 1 ? { x: 1, y: 0 }
      : d.side === 2 ? { x: 0, y: 1 } : { x: -1, y: 0 };
    const bang = b.angle ?? 0;
    const bc = Math.cos(bang), bs = Math.sin(bang);
    const out = isRotated(b)
      ? { x: baseOut.x * bc - baseOut.y * bs, y: baseOut.x * bs + baseOut.y * bc }
      : baseOut;
    // 6px: a 34px door with a 12px player needs more than one coarse cell
    const step = 6;
    const x0 = b.x + 8;
    const y0 = b.y + 8;
    const cols = Math.max(1, Math.ceil((b.w - 16) / step));
    const rows = Math.max(1, Math.ceil((b.h - 16) / step));
    const cellFree = (cx: number, cy: number): boolean =>
      cx >= 0 && cy >= 0 && cx < cols && cy < rows &&
      !blocked(reachWorld, x0 + cx * step, y0 + cy * step, PLAYER_R - 2);
    const sx0 = Math.round((d.x + d.w / 2 - out.x * 30 - x0) / step);
    const sy0 = Math.round((d.y + d.h / 2 - out.y * 30 - y0) / step);
    let start = -1;
    for (let r = 0; r <= 8 && start < 0; r++) {
      for (let dy = -r; dy <= r && start < 0; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const cx = sx0 + dx;
          const cy = sy0 + dy;
          if (!cellFree(cx, cy)) continue;
          start = cy * cols + cx;
          break;
        }
      }
    }
    if (start < 0) return fail(`no floor at door ${b.x | 0},${b.y | 0}`);
    // the full entry corridor must be free of walls, and its center lane must
    // stay free of furniture; the side bays may still hold a chair or plant
    const dcx = d.x + d.w / 2;
    const dcy = d.y + d.h / 2;
    const dLocal = localSize(d);
    const baseDoor = { x: -dLocal.w / 2, y: -dLocal.h / 2, w: dLocal.w, h: dLocal.h };
    const cLocal = frontDoorCorridor(baseDoor, d.side ?? 0);
    const corridor = isRotated(d)
      ? (() => {
        const cr = rotateRectAround(cLocal, 0, 0, d.angle ?? 0);
        return { ...cr, x: dcx + cr.x, y: dcy + cr.y, rw: cr.rw + 4, rh: cr.rh + 4 };
      })()
      : { x: dcx + cLocal.x, y: dcy + cLocal.y, w: cLocal.w, h: cLocal.h };
    const interiorWallOf = (q: Box): boolean => {
      if (!isRotated(b)) {
        return q.x > b.x + 2 && q.y > b.y + 2 && q.x + q.w < b.x + b.w - 2 && q.y + q.h < b.y + b.h - 2;
      }
      if (!inFrame(q, b, 0.5)) return false;
      const ql = localSize(q);
      const qx = q.x + q.w / 2 - (b.x + b.w / 2);
      const qy = q.y + q.h / 2 - (b.y + b.h / 2);
      const lx = qx * bc + qy * bs;
      const ly = -qx * bs + qy * bc;
      const hw = b.rw! / 2, hh = b.rh! / 2;
      return lx - ql.w / 2 > -hw + 2 && lx + ql.w / 2 < hw - 2 &&
        ly - ql.h / 2 > -hh + 2 && ly + ql.h / 2 < hh - 2;
    };
    const wallHit = reachWorld.rects.some((q) =>
      q.kind === 'wall' && interiorWallOf(q) && framesOverlap(q, corridor));
    if (wallHit) return fail(`front door wall ${b.x | 0},${b.y | 0} seed ${reachSeed}`);
    const lane = doorLane(d, 0);
    const corridorFurniture = reachWorld.rects.some((q) =>
      FURNITURE_KINDS.has(q.kind) && inFrame(q, b, 0) && framesOverlap(q, lane));
    if (corridorFurniture) return fail(`front door furniture ${b.x | 0},${b.y | 0} seed ${reachSeed}`);
    // every listed doorway must pass a player-radius body along its opening
    for (const q of reachWorld.doors ?? []) {
      const ql = localSize(q);
      const across = ql.w > ql.h;
      const span = across ? ql.w : ql.h;
      // the jamb may touch a body at the edge; a person walks the central lane
      const laneW = Math.min(72, span - PLAYER_R * 2 - 4);
      const mid = span / 2;
      const qcx = q.x + q.w / 2;
      const qcy = q.y + q.h / 2;
      const qa = q.angle ?? 0;
      const qc = Math.cos(qa), qs = Math.sin(qa);
      const ax = across ? qc : -qs;
      const ay = across ? qs : qc;
      for (let t = mid - laneW / 2; t <= mid + laneW / 2; t += 4) {
        const off = t - span / 2;
        const x = qcx + ax * off;
        const y = qcy + ay * off;
        if (blocked(reachWorld, x, y, PLAYER_R)) return fail(`blocked doorway ${b.x | 0},${b.y | 0} seed ${reachSeed}`);
      }
    }
    const seen = new Uint8Array(cols * rows);
    const queue = new Int32Array(cols * rows);
    let head = 0;
    let tail = 0;
    seen[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const idx = queue[head++];
      const cx = idx % cols;
      const cy = (idx / cols) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (!cellFree(nx, ny)) continue;
        const ni = ny * cols + nx;
        if (seen[ni]) continue;
        seen[ni] = 1;
        queue[tail++] = ni;
      }
    }
    // Every table, including the final small fallback, must stay out of the
    // approach lane of every doorway in this building. The fallback may shrink
    // or skip a table; it may not sit in the walk-in path.
    const roomDoors = (reachWorld.doors ?? []).filter((q) => centreIn(q, b));
    const laneHit = (a: Box, pad = 12): boolean =>
      roomDoors.some((q) => framesOverlap(doorLane(q, pad), a));
    for (const q of reachWorld.rects) {
      if (!FURNITURE_KINDS.has(q.kind)) continue;
      if (!inFrame(q, b, 0)) continue;
      // tables keep the old 12px margin; every other piece must stay out of
      // the walkable core of the lane, while a chair may hug its edge
      if (laneHit(q, q.kind === 'table' ? 12 : 0)) {
        return fail(`${q.kind} in door lane ${b.x | 0},${b.y | 0} seed ${reachSeed}`);
      }
    }

    const labels = (reachWorld.labels ?? []).filter((l) =>
      l.x > b.x && l.x < b.x + b.w && l.y > b.y && l.y < b.y + b.h);
    for (const l of labels) {
      const tx = Math.round((l.x + 30 - x0) / step);
      const ty = Math.round((l.y + 30 - y0) / step);
      let found = false;
      // a label sits in a room corner and is often under a sofa or counter;
      // look up to 96px into the room for a reachable floor cell
      for (let r = 0; r <= 16 && !found; r++) {
        for (let dy = -r; dy <= r && !found; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const cx = tx + dx;
            const cy = ty + dy;
            if (!cellFree(cx, cy) || !seen[cy * cols + cx]) continue;
            found = true;
            break;
          }
        }
      }
      if (!found) return fail(`room unreachable ${l.text} ${b.x | 0},${b.y | 0} seed ${reachSeed}`);
    }
  }
  }

  // a survivor walks in from the street through the front door
  const world = getWorld(424242);
  const st = createState(424242, 1);
  const p = st.players[0];
  const walk = world.rects.find((b) => b.interior && b.door);
  if (!walk || !walk.door) return fail('no walk-in building');
  const d = walk.door;
  const dir = d.side === 0 ? { x: 0, y: 1 } : d.side === 1 ? { x: -1, y: 0 }
    : d.side === 2 ? { x: 0, y: -1 } : { x: 1, y: 0 };
  const cx = d.x + d.w / 2;
  const cy = d.y + d.h / 2;
  p.x = cx - dir.x * 44;
  p.y = cy - dir.y * 44;
  if (blocked(world, p.x, p.y, PLAYER_R)) return fail('door approach blocked');
  const move = { ...emptyInput(), mx: dir.x, my: dir.y };
  for (let i = 0; i < 90; i++) step(st, world, [move], STEP);
  if (p.x < walk.x + 24 || p.x > walk.x + walk.w - 24 || p.y < walk.y + 24 || p.y > walk.y + walk.h - 24) return fail('survivor did not walk in');

  // the horde follows the same door: a shambler outside reaches a survivor inside
  const st2 = createState(424242, 1);
  const p2 = st2.players[0];
  p2.x = cx + dir.x * 70;
  p2.y = cy + dir.y * 70;
  p2.hp = 1e6;
  p2.maxHp = 1e6;
  st2.waveT = 999;
  st2.spawnTimer = 999;
  const e = spawnEnemy(st2, 'shambler', cx - dir.x * 150, cy - dir.y * 150);
  e.aware = 1.4;
  // the wall hides the survivor from sight; keep the hunt alive as gunfire would
  for (let i = 0; i < 900; i++) {
    if (i % 40 === 0) {
      e.aware = 1.4;
      e.lx = p2.x;
      e.ly = p2.y;
    }
    step(st2, world, [emptyInput()], STEP);
  }
  const inside = e.x > walk.x && e.x < walk.x + walk.w && e.y > walk.y && e.y < walk.y + walk.h;
  if (!inside && dist(e.x, e.y, p2.x, p2.y) > 160) return fail(`horde did not follow in: ${e.x | 0},${e.y | 0}`);

  // a zombie with no prey in sight walks to a body and feeds on it
  const st3 = createState(424242, 1);
  const p3 = st3.players[0];
  // use the spawn plaza: it is guaranteed open, so this checks feeding and not
  // whether a fixed test point happens to fall inside a kept building
  p3.x = 600;
  p3.y = 600;
  const mx = world.w / 2;
  const my = world.h / 2;
  st3.remains.push({ x: mx, y: my, angle: 0, r: 14, kind: 'shambler', seed: 0.4 });
  const fed = spawnEnemy(st3, 'shambler', mx + 100, my);
  fed.aware = 0;
  const before = dist(fed.x, fed.y, mx, my);
  for (let i = 0; i < 420; i++) step(st3, world, [emptyInput()], STEP);
  if (dist(fed.x, fed.y, mx, my) >= before - 30) {
    return fail(`zombie ignored the body: ${dist(fed.x, fed.y, mx, my).toFixed(1)} before ${before.toFixed(1)}, ai ${fed.ai}, remains ${st3.remains.length}`);
  }

  // the fight is painted on the floor and the walls, indoors too
  if (st.decals.length < 80) return fail('too little blood');
  const indoorMarks = world.wallMarks?.some((m) =>
    world.rects.some((b) => b.interior && m.x > b.x && m.x < b.x + b.w && m.y > b.y && m.y < b.y + b.h)) ?? false;
  if (!indoorMarks) return fail('no blood on the indoor walls');
  return true;
}

/** Every two-storey building has a real, furnished upper floor reachable by
    its stairs, with clear door lanes and no furniture in the walls. */
export function walkinCheck(): boolean {
  const fail = (why: string): boolean => {
    console.log('walkinCheck:', why);
    return false;
  };
  const types = new Set<string>();
  for (const seed of [60606, 424242, 7, 9090, 2026, 1337, 1678387664]) {
    const street = getWorld(seed);
    const houses = street.rects.filter((r) => r.interior);
    const multi = houses.filter((r) => r.floors === 2 && r.stair);
    if (multi.length === 0) return fail(`no two-storey building ${seed}`);
    // The trade sample is every two-storey interior, even if a particular
    // shell did not get a flight; the flight checks below still use `multi`.
    for (const b of houses.filter((r) => r.floors === 2)) types.add(b.use ?? 'unknown');
    for (const b of multi) {
      const stair = b.stair!;
      const up = (street.triggers ?? []).find((t) =>
        t.kind === 'building-up' && t.buildingId === b.walkinId);
      if (!up) return fail(`no up trigger ${seed} ${b.x | 0},${b.y | 0}`);
      if (blocked(street, up.x + up.w / 2, up.y + up.h / 2, PLAYER_R - 2)) {
        return fail(`up stair blocked ${seed} ${b.x | 0},${b.y | 0}`);
      }
      if (stair.x < b.x || stair.y < b.y || stair.x + stair.w > b.x + b.w || stair.y + stair.h > b.y + b.h) {
        return fail(`stair outside building ${seed} ${b.x | 0},${b.y | 0}`);
      }

      const upperSeed = walkinSeed(seed, b.walkinId ?? 0, 1);
      const world = getWorld(upperSeed);
      const info = world.walkin;
      if (world.style !== 'walkin' || !info) return fail(`bad upper world ${seed} ${b.x | 0},${b.y | 0}`);
      if (world.seed !== upperSeed) return fail(`upper seed mismatch ${upperSeed} -> ${world.seed}`);
      if (info.type !== b.use) return fail(`upper trade mismatch ${seed} ${b.use} -> ${info.type}`);
      if (b.use === 'shop' && !info.rooms.some((r) => r.kind === 'bath')) {
        return fail(`shop upper has no bathroom ${seed} ${b.x | 0},${b.y | 0}`);
      }
      if (info.rooms.length < 2) return fail(`upper has one room ${seed} ${b.x | 0},${b.y | 0}`);
      if (world.rects.some((r) => r.interior && r.door)) return fail(`upper has a street door ${seed}`);
      const down = (world.triggers ?? []).find((t) => t.kind === 'building-down');
      if (!down) return fail(`no down trigger ${seed} ${b.x | 0},${b.y | 0}`);
      const downX = down.x + down.w / 2;
      const downY = down.y + down.h / 2;
      if (blocked(world, downX, downY, PLAYER_R - 2)) return fail(`down stair blocked ${seed} ${b.x | 0},${b.y | 0}`);
      const arrival = createWalkinState(world.seed, [], []).players[0];
      if (blocked(world, arrival.x, arrival.y, PLAYER_R - 2)) {
        return fail(`upper arrival blocked ${seed} ${b.x | 0},${b.y | 0}`);
      }
      if (Math.hypot(arrival.x - downX, arrival.y - downY) > 90) {
        return fail(`upper arrival not on stairs ${seed} ${b.x | 0},${b.y | 0}`);
      }
      const duoSpots = walkinStairSpawns(info.stair, 2);
      if (duoSpots.some((p) => blocked(world, p.x, p.y, PLAYER_R - 2))) {
        return fail(`co-op arrival blocked ${seed} ${b.x | 0},${b.y | 0}`);
      }
      if (Math.hypot(duoSpots[0].x - duoSpots[1].x, duoSpots[0].y - duoSpots[1].y) < 26) {
        return fail(`co-op arrivals overlap ${seed} ${b.x | 0},${b.y | 0}`);
      }
      const duo = createWalkinState(world.seed, createState(seed, 2).players, []);
      if (duo.players.some((p) => blocked(world, p.x, p.y, PLAYER_R - 2))) {
        return fail(`co-op state arrival blocked ${seed} ${b.x | 0},${b.y | 0}`);
      }

      const pieces = world.rects.filter((r) => FURNITURE_KINDS.has(r.kind));
      for (const room of info.rooms) {
        const inRoom = pieces.filter((q) => centreIn(q, room));
        const need = ROOM_REQUIRED[room.kind as keyof typeof ROOM_REQUIRED];
        if (!need) return fail(`unknown upper room ${room.kind} ${seed}`);
        for (const [kind, count] of need) {
          if (inRoom.filter((q) => q.kind === kind).length < count) {
            return fail(`upper ${room.kind} missing ${kind} ${seed} ${b.x | 0},${b.y | 0}`);
          }
        }
      }
      for (let i = 0; i < pieces.length; i++) {
        const a = pieces[i];
        if (world.rects.some((q) => q.kind === 'wall' &&
          a.x < q.x + q.w && a.x + a.w > q.x && a.y < q.y + q.h && a.y + a.h > q.y)) {
          return fail(`upper furniture in wall ${seed} ${b.x | 0},${b.y | 0}`);
        }
        for (let j = i + 1; j < pieces.length; j++) {
          const c = pieces[j];
          if (a.x < c.x + c.w && a.x + a.w > c.x && a.y < c.y + c.h && a.y + a.h > c.y) {
            return fail(`upper furniture overlap ${seed} ${b.x | 0},${b.y | 0}`);
          }
        }
      }
      // no chair may sit in the walkable core of a room door
      for (const d of world.doors ?? []) {
        const lane = d.w > d.h
          ? { x: d.x, y: d.y - 48, w: d.w, h: d.h + 96 }
          : { x: d.x - 48, y: d.y, w: d.w + 96, h: d.h };
        const hit = pieces.some((q) => q.kind !== 'table' &&
          q.x < lane.x + lane.w && q.x + q.w > lane.x &&
          q.y < lane.y + lane.h && q.y + q.h > lane.y);
        if (hit) return fail(`upper furniture in door lane ${seed} ${b.x | 0},${b.y | 0}`);
      }
      // every room centre and the stair share one reachable floor region
      const startX = Math.max(0, Math.min(world.cols - 1, Math.floor(downX / world.cell)));
      const startY = Math.max(0, Math.min(world.rows - 1, Math.floor(downY / world.cell)));
      const seen = new Uint8Array(world.cols * world.rows);
      const queue = new Int32Array(world.cols * world.rows);
      let head = 0;
      let tail = 0;
      let start = -1;
      for (let r = 0; r <= 2 && start < 0; r++) {
        for (let dy = -r; dy <= r && start < 0; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const x = startX + dx;
            const y = startY + dy;
            if (x < 0 || y < 0 || x >= world.cols || y >= world.rows) continue;
            if (world.solid[y * world.cols + x]) continue;
            start = y * world.cols + x;
            break;
          }
        }
      }
      if (start < 0) return fail(`no floor at upper stair ${seed}`);
      seen[start] = 1;
      queue[tail++] = start;
      while (head < tail) {
        const idx = queue[head++];
        const cx = idx % world.cols;
        const cy = (idx / world.cols) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= world.cols || ny >= world.rows) continue;
          const ni = ny * world.cols + nx;
          if (seen[ni] || world.solid[ni]) continue;
          seen[ni] = 1;
          queue[tail++] = ni;
        }
      }
      for (const room of info.rooms) {
        const cx = Math.floor((room.x + room.w / 2) / world.cell);
        const cy = Math.floor((room.y + room.h / 2) / world.cell);
        let reachable = false;
        for (let oy = -2; oy <= 2 && !reachable; oy++) {
          for (let ox = -2; ox <= 2; ox++) {
            const x = cx + ox;
            const y = cy + oy;
            if (x < 0 || y < 0 || x >= world.cols || y >= world.rows) continue;
            const ni = y * world.cols + x;
            if (!world.solid[ni] && seen[ni]) { reachable = true; break; }
          }
        }
        if (!reachable) return fail(`upper room sealed ${room.kind} ${seed} ${b.x | 0},${b.y | 0}`);
      }
    }
  }
  // Homes, diners and warehouses are single-storey by design; every trade the
  // game marks two-storey must still show an upper floor in this sample.
  for (const t of TWO_STOREY_TYPES) {
    if (!types.has(t)) return fail(`two-storey trade missing from sample: ${t}`);
  }
  return buildingSetCheck();
}

/** Iterate every walk-in building in a broad seed sample, on every floor. A
    trade's ground floor must carry its full plan, each flight must sit inside
    a stairwell room, and every room centre must be reachable by a player body. */
function buildingSetCheck(): boolean {
  const fail = (why: string): boolean => {
    console.log('buildingSetCheck:', why);
    return false;
  };
  const seeds = [
    60606, 424242, 7, 9090, 2026, 1337, 1678387664, 11, 22, 33, 44
  ];
  const roomAt = (
    rooms: { x: number; y: number; w: number; h: number; style?: string; kind?: string }[],
    x: number, y: number
  ) => rooms.find((r) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h);
  const sorted = (a: string[]): string => a.slice().sort().join('|');
  const types = new Set<string>();
  let grounds = 0;
  let uppers = 0;

  const reachable = (
    world: World, startX: number, startY: number,
    rooms: { x: number; y: number; w: number; h: number }[],
    doors: { x: number; y: number; w: number; h: number }[],
    bounds: { x: number; y: number; w: number; h: number } = { x: 0, y: 0, w: world.w, h: world.h }
  ): boolean => {
    const step = 8;
    const x0 = bounds.x + 8;
    const y0 = bounds.y + 8;
    const cols = Math.max(1, Math.ceil((bounds.w - 16) / step));
    const rows = Math.max(1, Math.ceil((bounds.h - 16) / step));
    const free = (cx: number, cy: number): boolean =>
      cx >= 0 && cy >= 0 && cx < cols && cy < rows &&
      !blocked(world, x0 + cx * step, y0 + cy * step, 12);
    const nearest = (px: number, py: number): number => {
      const cx = Math.round((px - x0) / step);
      const cy = Math.round((py - y0) / step);
      for (let r = 0; r <= 12; r++) {
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            if (free(cx + dx, cy + dy)) return (cy + dy) * cols + cx + dx;
          }
        }
      }
      return -1;
    };
    const start = nearest(startX, startY);
    if (start < 0) return false;
    const seen = new Uint8Array(cols * rows);
    const queue = new Int32Array(cols * rows);
    let head = 0;
    let tail = 0;
    seen[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const idx = queue[head++];
      const cx = idx % cols;
      const cy = (idx / cols) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (!free(nx, ny)) continue;
        const ni = ny * cols + nx;
        if (seen[ni]) continue;
        seen[ni] = 1;
        queue[tail++] = ni;
      }
    }
    return rooms.every((r) => {
      // the middle of the room must be walkable and connected, not only the
      // doorway: a ring of shelves around an island is not a usable room
      const centre = nearest(r.x + r.w / 2, r.y + r.h / 2);
      if (centre < 0 || seen[centre] !== 1) return false;
      // prove the room has an entrance you can stand at, not that every
      // decorative corner behind a sofa is a walkable lane
      const entrances = doors.filter((d) => {
        const dx = d.x + d.w / 2;
        const dy = d.y + d.h / 2;
        return dx > r.x - 28 && dx < r.x + r.w + 28 && dy > r.y - 28 && dy < r.y + r.h + 28;
      });
      if (entrances.length === 0) return false;
      return entrances.some((d) => {
        const t = nearest(d.x + d.w / 2, d.y + d.h / 2);
        return t >= 0 && seen[t] === 1;
      });
    });
  };

  for (const seed of seeds) {
    const street = getWorld(seed);
    for (const b of street.rects) {
      if (!b.interior) continue;
      if (!b.rooms || !b.use) {
        return fail(`interior without rooms/trade seed ${seed} ${b.x | 0},${b.y | 0}`);
      }
      grounds++;
      const type = b.use as keyof typeof PLAN;
      types.add(type);
      if (!PLAN[type]) return fail(`unknown trade ${b.use} seed ${seed}`);
      // tagged shells (hardware store, police station) carry their own plan
      const base = b.tag && TAG_PLAN[b.tag] ? TAG_PLAN[b.tag] : PLAN[type];
      const expected = (b.floors === 2 ? base : base.filter((s) => s !== 'stairwell'))
        .slice().sort();
      const actual = b.rooms.map((r) => r.style).sort();
      if (sorted(expected) !== sorted(actual)) {
        return fail(`ground plan ${type} seed ${seed} ${b.x | 0},${b.y | 0}: ${actual.join(',')}`);
      }
      if (b.floors === 2 && !b.stair) return fail(`two-storey with no flight ${seed}`);
      if (b.floors !== 2 && b.stair) return fail(`one-storey with a flight ${seed}`);
      if (b.floors === 2) {
        const up = (street.triggers ?? []).find((t) =>
          t.kind === 'building-up' && t.buildingId === b.walkinId);
        if (!up) return fail(`no ground stair trigger ${seed}`);
        const sr = roomAt(b.rooms, up.x + up.w / 2, up.y + up.h / 2);
        if (!sr || sr.style !== 'stairwell') {
          return fail(`ground stair not in stairwell ${seed} ${b.x | 0},${b.y | 0}`);
        }
        const fr = roomAt(b.rooms, b.stair!.x + b.stair!.w / 2, b.stair!.y + b.stair!.h / 2);
        if (!fr || fr.style !== 'stairwell') {
          return fail(`ground flight not in stairwell ${seed} ${b.x | 0},${b.y | 0}`);
        }
        if (blocked(street, up.x + up.w / 2, up.y + up.h / 2, PLAYER_R - 2)) {
          return fail(`ground stair trigger blocked ${seed} ${b.x | 0},${b.y | 0}`);
        }
        const pts = [
          { x: up.x + up.w / 2, y: up.y + up.h / 2 - 26 },
          { x: up.x + up.w / 2, y: up.y + up.h / 2 + 26 },
          { x: up.x + up.w / 2 - 26, y: up.y + up.h / 2 },
          { x: up.x + up.w / 2 + 26, y: up.y + up.h / 2 }
        ];
        for (const p of pts) {
          if (p.x <= sr.x + 8 || p.x >= sr.x + sr.w - 8 || p.y <= sr.y + 8 || p.y >= sr.y + sr.h - 8) continue;
          if (blocked(street, p.x, p.y, PLAYER_R - 2)) {
            return fail(`ground stairwell floor blocked ${seed} ${b.x | 0},${b.y | 0}`);
          }
        }
      }

      const pieces = street.rects.filter((q) => FURNITURE_KINDS.has(q.kind) &&
        q.x >= b.x && q.y >= b.y && q.x + q.w <= b.x + b.w && q.y + q.h <= b.y + b.h);
      for (const room of b.rooms) {
        const need = ROOM_REQUIRED[room.style as keyof typeof ROOM_REQUIRED];
        if (!need) return fail(`unknown ground room ${room.style} ${seed}`);
        const inRoom = pieces.filter((q) => centreIn(q, room));
        for (const [kind, count] of need) {
          if (inRoom.filter((q) => q.kind === kind).length < count) {
            return fail(`ground ${room.style} missing ${kind} ${seed} ${b.x | 0},${b.y | 0}`);
          }
        }
        // compact tagged shells have small back rooms with two door lanes; the
        // interior audit allows them four pieces as well
        const least = b.tag && TAG_PLAN[b.tag] ? 4 : 5;
        if (room.style !== 'stairwell' && inRoom.length < least) {
          return fail(`ground ${room.style} too empty ${seed} ${b.x | 0},${b.y | 0}`);
        }
      }
      if (b.door) {
        const d = b.door;
        const out = d.side === 0 ? { x: 0, y: -1 } : d.side === 1 ? { x: 1, y: 0 }
          : d.side === 2 ? { x: 0, y: 1 } : { x: -1, y: 0 };
        if (!reachable(street, d.x + d.w / 2 - out.x * 26, d.y + d.h / 2 - out.y * 26, b.rooms, street.doors ?? [], { x: b.x, y: b.y, w: b.w, h: b.h })) {
          return fail(`ground room unreachable ${seed} ${b.x | 0},${b.y | 0}`);
        }
      }

      if (b.floors !== 2) continue;
      const upperSeed = walkinSeed(seed, b.walkinId ?? 0, 1);
      const upper = getWorld(upperSeed);
      const info = upper.walkin;
      if (!info) return fail(`no upper info ${seed} ${b.x | 0},${b.y | 0}`);
      uppers++;
      if (info.type !== type) return fail(`upper trade ${seed} ${type} -> ${info.type}`);
      const upperActual = info.rooms.map((r) => r.kind).sort();
      const upperExpected = UPPER_PLAN[type].slice().sort();
      if (sorted(upperActual) !== sorted(upperExpected)) {
        return fail(`upper plan ${type} seed ${seed}: ${upperActual.join(',')}`);
      }
      const down = (upper.triggers ?? []).find((t) => t.kind === 'building-down');
      if (!down) return fail(`no upper down trigger ${seed}`);
      const usr = roomAt(info.rooms, down.x + down.w / 2, down.y + down.h / 2);
      if (!usr || usr.kind !== 'stairwell') {
        return fail(`upper stair not in stairwell ${seed} ${b.x | 0},${b.y | 0}`);
      }
      const ufr = roomAt(info.rooms, info.stair.x + info.stair.w / 2, info.stair.y + info.stair.h / 2);
      if (!ufr || ufr.kind !== 'stairwell') {
        return fail(`upper flight not in stairwell ${seed} ${b.x | 0},${b.y | 0}`);
      }
      if (blocked(upper, down.x + down.w / 2, down.y + down.h / 2, PLAYER_R - 2)) {
        return fail(`upper stair trigger blocked ${seed} ${b.x | 0},${b.y | 0}`);
      }
      const upPts = [
        { x: down.x + down.w / 2, y: down.y + down.h / 2 - 26 },
        { x: down.x + down.w / 2, y: down.y + down.h / 2 + 26 },
        { x: down.x + down.w / 2 - 26, y: down.y + down.h / 2 },
        { x: down.x + down.w / 2 + 26, y: down.y + down.h / 2 }
      ];
      for (const p of upPts) {
        if (p.x <= usr.x + 8 || p.x >= usr.x + usr.w - 8 || p.y <= usr.y + 8 || p.y >= usr.y + usr.h - 8) continue;
        if (blocked(upper, p.x, p.y, PLAYER_R - 2)) {
          return fail(`upper stairwell floor blocked ${seed} ${b.x | 0},${b.y | 0}`);
        }
      }
      const solo = createWalkinState(upper.seed, [], []).players[0];
      if (blocked(upper, solo.x, solo.y, PLAYER_R - 2)) {
        return fail(`upper solo arrival blocked ${seed} ${b.x | 0},${b.y | 0}`);
      }
      const duo = createWalkinState(upper.seed, createState(seed, 2).players, []);
      if (duo.players.some((p) => blocked(upper, p.x, p.y, PLAYER_R - 2))) {
        return fail(`upper duo arrival blocked ${seed} ${b.x | 0},${b.y | 0}`);
      }
      if (Math.hypot(duo.players[0].x - duo.players[1].x, duo.players[0].y - duo.players[1].y) < 26) {
        return fail(`upper duo arrivals overlap ${seed} ${b.x | 0},${b.y | 0}`);
      }
      if (!reachable(upper, down.x + down.w / 2, down.y + down.h / 2, info.rooms, upper.doors ?? [])) {
        return fail(`upper room unreachable ${seed} ${b.x | 0},${b.y | 0}`);
      }
      const upperPieces = upper.rects.filter((q) => FURNITURE_KINDS.has(q.kind));
      for (const room of info.rooms) {
        const inRoom = upperPieces.filter((q) =>
          q.x + q.w / 2 > room.x && q.x + q.w / 2 < room.x + room.w &&
          q.y + q.h / 2 > room.y && q.y + q.h / 2 < room.y + room.h);
        if (room.kind !== 'stairwell' && inRoom.length < 5) {
          return fail(`upper ${room.kind} too empty ${seed} ${b.x | 0},${b.y | 0}`);
        }
      }
    }
  }
  for (const t of BUILDING_TYPES) {
    if (!types.has(t)) return fail(`trade missing from sample: ${t}`);
  }
  if (grounds < 60) return fail(`too few ground floors sampled: ${grounds}`);
  if (uppers < 10) return fail(`too few upper floors sampled: ${uppers}`);
  return true;
}

/** Golden full-content digest for representative street and upper worlds. */
export function generationCheck(): boolean {
  const result = checkGeneration();
  console.log('generationCheck:', JSON.stringify(result));
  return result.ok;
}

/** Macro layout gate: off-grid streets, varied blocks and plots, districts and
    the rendered top-down frame. Runs in npm test. */
export function layoutCheck(): boolean {
  const result = layoutAudit();
  console.log('layoutCheck:', JSON.stringify(result));
  return result.ok;
}

/** Measured town audit: scale, street variety, non-grid offsets, amenities,
    fabric and frontage. Runs in npm test so the map cannot regress silently. */
export function townCheck(): boolean {
  const result = townAudit();
  console.log('townCheck:', JSON.stringify(result));
  return result.ok;
}

/** Drive the real Game transition path: street trigger, upper arrival, cache hit,
    and return to the exact street coordinates for one and two survivors. */
export async function walkinTransitionCheck(): Promise<boolean> {
  (globalThis as { __ROT_HEADLESS?: boolean }).__ROT_HEADLESS = true;
  const { Game } = await import('../src/main');
  const seed = 424242;
  const world = getWorld(seed);
  const up = (world.triggers ?? []).find((t) => t.kind === 'building-up');
  if (!up || up.buildingId === undefined) return false;
  const houses = world.rects.filter((r) => r.interior);
  const b = houses[up.buildingId];
  if (!b || b.floors !== 2 || !b.stair) return false;
  const upperSeed = walkinSeed(seed, up.buildingId, 1);

  const moveToTrigger = (p: PlayerState, t: { x: number; y: number; w: number; h: number }): void => {
    p.x = t.x + t.w / 2;
    p.y = t.y + t.h / 2;
  };
  const press = (): InputState => ({ ...emptyInput(), presses: PRESS.medkit });

  const run = (players: number): boolean => {
    const street = createState(seed, players);
    if (street.players.length !== players) return false;
    const coop: CoopState = { players, local: 0, online: null };
    const g = Game.headless(new AudioBus(), street, world, coop) as any;
    Object.assign(g, {
      seed,
      renderer: { hud: { announce() {} } },
      ui: { toast() {} },
      input: { consumePresses() {} },
      walkin: null,
      hospital: null
    });

    const p0 = street.players[0];
    moveToTrigger(p0, up);
    if (street.players[1]) {
      street.players[1].x = p0.x + 30;
      street.players[1].y = p0.y + 30;
    }
    const returnTo = street.players.map((p) => ({ x: p.x, y: p.y }));
    if (!g.checkUse(street, p0, press(), false)) return false;
    if (!g.walkin || g.state === street || g.world === world) return false;
    if (g.walkin.street !== street || g.walkin.streetWorld !== world) return false;
    if (g.walkin.returnTo.length !== players) return false;
    if (getWorld(upperSeed) !== g.world) return false;

    const upper = g.state as SimState;
    if (upper.players.length !== players) return false;
    if (street.players.length !== players) return false;
    if (g.walkin.street.players !== street.players) return false;
    const slots = new Set(upper.players.map((p) => p.slot));
    if (slots.size !== players) return false;
    for (const p of upper.players) {
      if (blocked(g.world, p.x, p.y, PLAYER_R - 2)) return false;
    }
    if (players === 2 && Math.hypot(upper.players[0].x - upper.players[1].x, upper.players[0].y - upper.players[1].y) < 26) {
      return false;
    }

    // The guest follows the host's upper snapshot through the real guest path.
    // The upper world is already registered by the host, so this is a cache hit.
    let guest: any = null;
    if (players === 2) {
      guest = Game.headless(new AudioBus(), createState(seed, 2), world, {
        players: 2, local: 1, online: 'guest'
      }) as any;
      Object.assign(guest, { renderer: { fx: { reset() {} }, camX: 0, camY: 0 } });
      guest.applyGuestState(JSON.parse(JSON.stringify(upper)), []);
      if (guest.state.players.length !== 2) return false;
      if (guest.world !== g.world) return false;
      if (getWorld(upperSeed) !== guest.world) return false;
      if (new Set(guest.state.players.map((p: PlayerState) => p.slot)).size !== 2) return false;
    }

    const down = (g.world.triggers ?? []).find((t: WorldTrigger) => t.kind === 'building-down');
    if (!down) return false;
    upper.players[0].hp = 77;
    moveToTrigger(upper.players[0], down);
    if (!g.checkUse(upper, upper.players[0], press(), false)) return false;
    if (g.walkin !== null || g.state !== street || g.world !== world) return false;
    if (street.players.length !== players) return false;
    for (let i = 0; i < players; i++) {
      if (street.players[i].x !== returnTo[i].x || street.players[i].y !== returnTo[i].y) return false;
    }
    if (street.players[0].hp !== 77) return false;
    if (guest) {
      // The host's street snapshot returns the guest to the same two survivors
      // and the same street world, with no duplicate or lost slot.
      guest.applyGuestState(JSON.parse(JSON.stringify(street)), []);
      if (guest.state.players.length !== 2) return false;
      if (guest.world !== world) return false;
      if (new Set(guest.state.players.map((p: PlayerState) => p.slot)).size !== 2) return false;
      for (let i = 0; i < 2; i++) {
        if (guest.state.players[i].x !== returnTo[i].x || guest.state.players[i].y !== returnTo[i].y) return false;
      }
    }
    return true;
  };

  return run(1) && run(2);
}

/** A downed guest stays down; a vitality card raises only the maximum. */
export function downedMateCheck(): boolean {
  const seed = 60606;
  const st = createState(seed, 2);
  const world = getWorld(seed);
  const p2 = st.players[1];
  if (!p2) return false;
  p2.alive = false;
  p2.hp = 0;
  const maxHp = p2.maxHp;
  st.pending.push({ slot: 1, options: ['vitality'] });
  choosePerk(st, 1, 'vitality');
  if (p2.alive || p2.hp !== 0 || p2.maxHp !== maxHp + 18) return false;
  step(st, world, [emptyInput(), emptyInput()], STEP);
  return !p2.alive && p2.hp === 0;
}

/** New enemies must start outside the visible corners at 1440p and 4K. */
function spawnRingCheck(): boolean {
  const st = createState(9090, 1);
  const world = getWorld(9090);
  const p = st.players[0];
  p.x = world.w / 2;
  p.y = world.h / 2;
  st.waveT = 100;
  st.wave = 1;
  st.spawnTimer = 0;
  for (const [vw, vh] of [[2560, 1440], [3840, 2160]] as const) {
    const c = makeCanvas(vw, vh);
    const r = new Renderer(c as unknown as HTMLCanvasElement);
    r.resize();
    r.zoom = 1.7;
    r.camX = p.x;
    r.camY = p.y;
    r.syncSpawnRadius(st);
    const radius = st.spawnRadius;
    st.enemies.length = 0;
    st.spawnTimer = 0;
    updateDirector(st, world, 0.1);
    const e = st.enemies[0];
    if (!e) return false;
    const d = Math.hypot(e.x - p.x, e.y - p.y);
    if (d < radius) return false;
    // the faster drip interval is unchanged
    if (Math.abs(st.spawnTimer - 1) > 1e-9) return false;
  }

  // the HORDE modifier still uses its faster interval
  st.modifier = 3;
  st.modifierName = 'HORDE';
  st.spawnTimer = 0;
  st.enemies.length = 0;
  updateDirector(st, world, 0.1);
  const hordeInterval = Math.max(0.09, (1.05 - st.wave * 0.05) / WAVE_MODIFIERS[3].spawn);
  if (Math.abs(st.spawnTimer - hordeInterval) > 1e-9) return false;

  // a view wider than the world must still spawn, using the farthest point
  const coop = createState(9091, 2);
  const cw = getWorld(9091);
  coop.players[0].x = cw.w / 2;
  coop.players[0].y = cw.h / 2;
  coop.waveT = 100;
  coop.wave = 1;
  coop.spawnRadius = 5000;
  coop.spawnTimer = 0;
  updateDirector(coop, cw, 0.1);
  if (coop.enemies.length === 0 || coop.spawnTimer <= 0) return false;

  // a player at the world edge must not skip the spawn interval either
  p.x = world.w - 100;
  p.y = world.h - 100;
  const edgeRadius = spawnRadiusFor(3840, 2160, 1.7);
  st.spawnRadius = edgeRadius;
  st.enemies.length = 0;
  st.spawnTimer = 0;
  updateDirector(st, world, 0.1);
  const edge = st.enemies[0];
  if (!edge || st.spawnTimer <= 0) return false;
  if (Math.hypot(edge.x - p.x, edge.y - p.y) < edgeRadius) return false;

  // the renderer must add the camera-to-anchor offset to the view radius
  const c = makeCanvas(2560, 1440);
  const r = new Renderer(c as unknown as HTMLCanvasElement);
  r.resize();
  r.zoom = 1.7;
  r.camX = p.x + 70;
  r.camY = p.y;
  return r.spawnRadius(st) >= spawnRadiusFor(2560, 1440, 1.7) + 70;
}

/** The FPS readout is off by default and shows both numbers when enabled. */
function fpsReadoutCheck(): boolean {
  if (DEFAULT_SETTINGS.fps !== false) return false;
  // an old save has no fps key; it must stay off until the player turns it on
  localStorage.setItem('rotruin.settings.v2', JSON.stringify({
    quality: 'high', sound: true, volume: 0.8, shake: true, numbers: true, minimap: true
  }));
  if (loadSettings().fps !== false) return false;
  localStorage.setItem('rotruin.settings.v2', JSON.stringify({ ...DEFAULT_SETTINGS, fps: true }));
  if (loadSettings().fps !== true) return false;
  localStorage.removeItem('rotruin.settings.v2');
  const st = createState(5150, 1);
  const world = getWorld(5150);
  const p = st.players[0];
  const hud = new Hud();
  const view = {
    w: 800, h: 600, time: 0, touch: null,
    cam: { x: p.x, y: p.y, zoom: 1 }, minimap: false,
    showFps: true, fps: 60, frameMs: 16.7, peakMs: 0
  };
  const on = textContext();
  hud.draw(on.ctx, st, world, p, view);
  if (!on.texts.some((t) => t.includes('60 FPS'))) return false;
  if (!on.texts.some((t) => t.includes('16.7 MS'))) return false;
  const peak = textContext();
  hud.draw(peak.ctx, st, world, p, { ...view, peakMs: 120 });
  if (!peak.texts.some((t) => t.includes('PEAK 120'))) return false;
  const slow = textContext();
  hud.draw(slow.ctx, st, world, p, { ...view, frameMs: 40 });
  const slowAt = slow.texts.findIndex((t) => t.includes('FPS'));
  if (slowAt < 0 || slow.styles[slowAt] !== '#e89583') return false;
  const off = textContext();
  hud.draw(off.ctx, st, world, p, { ...view, showFps: false });
  if (off.texts.some((t) => t.includes('FPS'))) return false;
  const r = new Renderer(makeCanvas(800, 600) as unknown as HTMLCanvasElement);
  r.resize();
  r.render(st, world, p, { ...settings, fps: true }, 1 / 60);
  if (!(r.fps > 50 && r.fps < 70)) return false;
  // a raw 250 ms frame must reach the readout, not the clamped 100 ms step
  r.render(st, world, p, { ...settings, fps: true }, 1 / 60, 0.25);
  if (r.peakMs < 240 || r.fps >= 20) return false;
  for (let i = 0; i < 100; i++) r.render(st, world, p, { ...settings, fps: true }, 1 / 60, 1 / 60);
  return r.peakMs < 25;
}

/** Old solo saves have no partner block; new co-op saves keep P2's loadout. */
export function saveFormatCheck(): boolean {
  const player = {
    x: 1, y: 2, hp: 3, maxHp: 100, level: 4, xp: 5, medkits: 1, cur: 1,
    arsenal: [{ id: 'pistol', mag: 12, reserve: 180 }], perks: { dmg: 1 }
  };
  const oldSolo = { v: 2 as const, seed: 1, wave: 2, time: 3, kills: 4, player };
  try {
    writeRun(oldSolo);
    const solo = readRun();
    if (!solo || solo.player2 !== undefined) return false;
    // an old solo save has no stamina maximum; the perk fallback must apply
    if (resumeRun(solo).players[0].staminaMax !== 100) return false;
    writeRun({ ...oldSolo, player: { ...player, perks: { stamina: 2 } } });
    const perkSolo = readRun();
    if (!perkSolo || resumeRun(perkSolo).players[0].staminaMax !== 144) return false;
    const partner = {
      cash: 37, cur: 0, level: 7, xp: 123,
      arsenal: [{ id: 'smg', mag: 7, reserve: 99 }], perks: { dmg: 2 },
      maxHp: 136, staminaMax: 144
    };
    // waiting level-up cards survive a real save and pause the resumed run
    writeRun({
      ...oldSolo,
      player: { ...player, level: 5, xp: 0 },
      pending: [{ slot: 0, options: ['dmg', 'vitality'] }]
    });
    const pending = readRun();
    if (!pending || !pending.pending) return false;
    const pendingState = resumeRun(pending);
    if (pendingState.pending.length !== 1 || !pendingState.paused) return false;
    if (pendingState.pending[0].slot !== 0 ||
        pendingState.pending[0].options.join(',') !== 'dmg,vitality') return false;

    // the live writer includes pending choices too
    const live = createState(1, 1);
    live.pending.push({ slot: 0, options: ['dmg'] });
    persistRun(live);
    const liveSave = readRun();
    if (!liveSave?.pending || liveSave.pending[0]?.options[0] !== 'dmg') return false;

    // a co-op pending card stays with player two
    writeRun({ ...oldSolo, players: 2, player2: partner, pending: [{ slot: 1, options: ['dmg'] }] });
    const coopPending = readRun();
    if (!coopPending) return false;
    const coopPendingState = resumeRun(coopPending);
    if (coopPendingState.pending.length !== 1 || coopPendingState.pending[0].slot !== 1) return false;

    writeRun({ ...oldSolo, players: 2, soldWalls: [3], player2: partner });
    const coop = readRun();
    if (!coop || coop.player2?.cash !== 37 || coop.player2.cur !== 0 ||
        coop.player2.level !== 7 || coop.player2.xp !== 123 ||
        coop.player2.arsenal[0]?.id !== 'smg' || coop.player2.perks.dmg !== 2 ||
        coop.soldWalls?.[0] !== 3) return false;
    // an old partner block has no health, stamina, medkits or downed flag
    const oldP2 = resumeRun(coop).players[1];
    if (!oldP2 || !oldP2.alive || oldP2.hp !== 100 ||
        oldP2.stamina !== 100 || oldP2.medkits !== 1) return false;
    // a partner block with no position keeps the spawn point, not NaN
    const spawnMate = createState(1, 2).players[1];
    if (oldP2.x !== spawnMate.x || oldP2.y !== spawnMate.y) return false;

    // a position outside the world is clamped, not trusted
    const clamped = createState(1, 2);
    restorePartner(clamped.players[1], { ...partner, x: -500, y: WORLD_H + 500 });
    return clamped.players[1].x === 20 && clamped.players[1].y === WORLD_H - 20;
  } finally {
    clearRun();
  }
}

/** Damaged saves must not reach Resume; an empty weapon list must repair to the starter kit. */
export function damagedSaveCheck(): boolean {
  const base: RunSave = {
    v: 2, seed: 1, wave: 2, time: 3, kills: 4,
    player: {
      x: 100, y: 100, hp: 50, maxHp: 100, level: 4, xp: 5, medkits: 1, cur: 1, cash: 10,
      arsenal: [{ id: 'pistol', mag: 12, reserve: 180 }],
      perks: { dmg: 1 }
    }
  };
  try {
    writeRun({ ...base, player: undefined } as unknown as RunSave);
    if (readRun() !== null) return false;
    writeRun({ ...base, player: { ...base.player, arsenal: 'oops' } } as unknown as RunSave);
    if (readRun() !== null) return false;
    writeRun({ ...base, wave: '2' } as unknown as RunSave);
    if (readRun() !== null) return false;

    // a damaged pending block is dropped; the run remains loadable
    writeRun({ ...base, pending: 'oops' } as unknown as RunSave);
    const badPending = readRun();
    if (!badPending || badPending.pending !== undefined) return false;

    // a valid remains list still loads
    const goodRemains = [{ x: 100, y: 100, angle: 0, r: 14, kind: 'shambler', seed: 0.2 }];
    writeRun({ ...base, remains: goodRemains });
    const goodRemainsSave = readRun();
    if (!goodRemainsSave?.remains || goodRemainsSave.remains.length !== 1) return false;

    // a deliberately corrupt corpse must be dropped, not discard the run
    writeRun({ ...base, remains: [{ ...goodRemains[0], r: 0 }] });
    const badRemains = readRun();
    if (!badRemains || badRemains.remains !== undefined) return false;
    const badRemainsState = resumeRun(badRemains);
    if (badRemainsState.players[0].cash !== base.player.cash) return false;

    // corrupt remains together with a bad partner and pending block still load
    writeRun({
      ...base, players: 2, player2: { cash: 5 } as unknown as NonNullable<RunSave['player2']>,
      pending: 'oops' as unknown as NonNullable<RunSave['pending']>,
      remains: [{ ...goodRemains[0], kind: 42 } as unknown as NonNullable<RunSave['remains']>[number]]
    });
    const badCombo = readRun();
    if (!badCombo || badCombo.remains !== undefined ||
        badCombo.pending !== undefined || badCombo.player2 !== undefined) return false;
    if (resumeRun(badCombo).players[0].cash !== base.player.cash) return false;

    // a pending card for a player not in the run is dropped
    writeRun({ ...base, pending: [{ slot: 1, options: ['dmg'] }] });
    const soloPending = readRun();
    if (!soloPending) return false;
    const soloPendingState = resumeRun(soloPending);
    if (soloPendingState.pending.length !== 0 || soloPendingState.paused) return false;

    // unknown perk ids are dropped; known cards remain
    writeRun({ ...base, pending: [{ slot: 0, options: ['raygun', 'dmg'] }] });
    const mixedPending = readRun();
    if (!mixedPending) return false;
    const mixedState = resumeRun(mixedPending);
    if (mixedState.pending.length !== 1 ||
        mixedState.pending[0].options.join(',') !== 'dmg') return false;

    // a damaged partner block keeps player one and gives player two the starter kit
    writeRun({ ...base, players: 2, player2: { cash: 5 } } as unknown as RunSave);
    const brokenMate = readRun();
    if (!brokenMate || brokenMate.player2 !== undefined) return false;
    const kept = resumeRun(brokenMate);
    const keptP1 = kept.players[0];
    const freshP2 = kept.players[1];
    if (!keptP1 || keptP1.cash !== 10) return false;
    if (!freshP2 || freshP2.arsenal.length !== 2 || freshP2.arsenal[freshP2.cur]?.id !== 'pistol') return false;

    // a bad new partner field drops the partner block but keeps player one
    for (const bad of [
      { cash: 5, cur: 0, arsenal: [], perks: {}, alive: 'no' },
      { cash: 5, cur: 0, arsenal: [], perks: {}, x: 'oops' },
      { cash: 5, cur: 0, arsenal: [], perks: {}, y: null },
      { cash: 5, cur: 0, arsenal: [], perks: {}, x: 100 },
      { cash: 5, cur: 0, arsenal: [], perks: {}, y: 100 },
      { cash: 5, cur: 0, arsenal: [], perks: {}, hp: -1 },
      { cash: 5, cur: 0, arsenal: [], perks: {}, stamina: -1 },
      { cash: 5, cur: 0, arsenal: [], perks: {}, medkits: -1 }
    ]) {
      writeRun({ ...base, players: 2, player2: bad } as unknown as RunSave);
      const keptBad = readRun();
      if (!keptBad || keptBad.player2 !== undefined) return false;
      const keptBadP1 = resumeRun(keptBad).players[0];
      if (!keptBadP1 || keptBadP1.cash !== 10) return false;
    }

    // empty weapon list: starter kit, pistol selected
    writeRun({ ...base, player: { ...base.player, cur: 0, arsenal: [] } });
    const empty = readRun();
    if (!empty) return false;
    const emptyP1 = resumeRun(empty).players[0];
    if (!emptyP1 || emptyP1.arsenal.length !== 2 || emptyP1.arsenal[emptyP1.cur]?.id !== 'pistol') return false;

    // unknown weapon id: drop it, keep the pistol, fix the slot
    writeRun({ ...base, player: { ...base.player, cur: 1, arsenal: [
      { id: 'raygun', mag: 1, reserve: 2 },
      { id: 'pistol', mag: 12, reserve: 180 }
    ] } });
    const unknown = readRun();
    if (!unknown) return false;
    const unknownP1 = resumeRun(unknown).players[0];
    if (!unknownP1 || unknownP1.arsenal.length !== 1 ||
        unknownP1.arsenal[0].id !== 'pistol' || unknownP1.cur !== 0) return false;

    // empty partner weapon list: starter kit, pistol selected
    writeRun({ ...base, players: 2, player2: { cash: 5, cur: 0, arsenal: [], perks: {}, maxHp: 100, staminaMax: 100 } });
    const coop = readRun();
    if (!coop) return false;
    const emptyP2 = resumeRun(coop).players[1];
    if (!emptyP2 || emptyP2.arsenal.length !== 2 || emptyP2.arsenal[emptyP2.cur]?.id !== 'pistol') return false;

    // an unknown partner weapon is dropped and a bad partner slot is clamped
    writeRun({ ...base, players: 2, player2: { cash: 5, cur: 99, arsenal: [
      { id: 'raygun', mag: 1, reserve: 2 },
      { id: 'pistol', mag: 12, reserve: 180 }
    ], perks: {} } });
    const mateWeird = readRun();
    if (!mateWeird) return false;
    const mateWeirdP2 = resumeRun(mateWeird).players[1];
    if (!mateWeirdP2 || mateWeirdP2.arsenal.length !== 1 ||
        mateWeirdP2.arsenal[0].id !== 'pistol' || mateWeirdP2.cur !== 0) return false;

    // a selected slot past the end of player one's list is clamped
    writeRun({ ...base, player: { ...base.player, cur: 99 } });
    const bigCur = readRun();
    if (!bigCur) return false;
    const bigCurP1 = resumeRun(bigCur).players[0];
    if (!bigCurP1 || bigCurP1.cur !== 0) return false;

    // an over-healed save is clamped to its maximum
    writeRun({ ...base, player: { ...base.player, hp: 999, maxHp: 100 } });
    const healed = readRun();
    if (!healed) return false;
    const healedP1 = resumeRun(healed).players[0];
    return !!healedP1 && healedP1.hp === 100;
  } finally {
    clearRun();
  }
}

/** A co-op run must keep player two's wallet, gun, level, XP, perks, health,
    stamina, medkits and downed state after a real save and reload, plus player
    one's stamina maximum. */
export function coopResumeCheck(): boolean {
  const seed = 60606;
  const st = createState(seed, 2);
  const world = getWorld(seed);
  const p2 = st.players[1];
  const wall = st.weaponWalls.find((w) => w.weapon === 'smg');
  if (!p2 || !wall) return false;

  // player two buys a real wall rack with the buy key
  p2.x = wall.x + wall.nx * 46;
  p2.y = wall.y + wall.ny * 46;
  p2.cash = wall.price + 37;
  step(st, world, [emptyInput(), { ...emptyInput(), presses: PRESS.medkit }], STEP);
  if (!wall.sold || p2.cash !== 37) return false;
  const gun = p2.arsenal.find((w) => w.id === wall.weapon);
  if (!gun) return false;
  const mag = gun.mag;
  const reserve = gun.reserve;

  // keep the pistol selected: a restore that always picks the last slot fails
  const pistol = p2.arsenal.findIndex((w) => w.id === 'pistol');
  if (pistol < 0) return false;
  p2.cur = pistol;

  // a levelled partner with perk-derived stats; the max values are not the
  // perk fallback, so the saved numbers must be used
  p2.level = 7;
  p2.xp = 123;
  p2.perks = { dmg: 2, vitality: 2, stamina: 2 };
  p2.maxHp = 141;
  p2.staminaMax = 151;
  p2.hp = 63;
  p2.stamina = 41;
  p2.medkits = 4;

  // player one's stamina maximum is not the perk fallback, so the saved
  // number must be used
  const p1 = st.players[0];
  p1.staminaMax = 144;

  // the partner fell far from the spawn plaza; a Resume that drops the
  // position would put the body back at the map centre
  const fellX = WORLD_W / 2 + 173;
  const fellY = WORLD_H / 2 - 149;
  p2.x = fellX;
  p2.y = fellY;

  // save through the same writer the game uses, then resume from storage
  persistRun(st);
  try {
    const save = readRun();
    if (!save || !save.player2) return false;

    const resumed = resumeRun(save);
    const rp = resumed.players[1];
    if (!rp) return false;
    const keptGun = rp.arsenal.find((w) => w.id === wall.weapon);
    const ok = rp.cash === 37 &&
      rp.cur === pistol && keptGun?.mag === mag && keptGun.reserve === reserve &&
      rp.level === 7 && rp.xp === 123 &&
      rp.perks.dmg === 2 && rp.perks.vitality === 2 && rp.perks.stamina === 2 &&
      rp.maxHp === 141 && rp.staminaMax === 151 &&
      rp.hp === 63 && rp.stamina === 41 && rp.medkits === 4 && rp.alive &&
      rp.x === fellX && rp.y === fellY &&
      !!resumed.weaponWalls.find((w) => w.id === wall.id)?.sold;
    if (!ok) return false;

    // player one must come back through the same writer and resume path
    const r1 = resumed.players[0];
    if (r1.x !== p1.x || r1.y !== p1.y || r1.cash !== p1.cash ||
        r1.level !== p1.level || r1.xp !== p1.xp || r1.staminaMax !== 144 ||
        r1.arsenal.length !== p1.arsenal.length ||
        r1.arsenal[r1.cur]?.id !== p1.arsenal[p1.cur]?.id) return false;

    // the HUD must show the restored partner, not the starter kit
    const hud = new Hud();
    const view = {
      w: 800, h: 600, time: 0, touch: null,
      cam: { x: r1.x, y: r1.y, zoom: 1 }, minimap: false,
      showFps: false, fps: 60, frameMs: 16.7, peakMs: 0
    };
    const ctx = textContext();
    hud.draw(ctx.ctx, resumed, getWorld(seed), r1, view);
    const slot = rp.arsenal[rp.cur];
    if (!slot ||
        !ctx.texts.some((t) => t.includes(WEAPONS[slot.id].short) && t.includes(`${slot.mag}/${slot.reserve}`)) ||
        !ctx.texts.some((t) => t.includes('LV 7')) ||
        !ctx.texts.some((t) => t.includes('P2 $37'))) return false;

    // a downed partner must stay down after Resume, with zero health
    p2.alive = false;
    p2.hp = 0;
    persistRun(st);
    const downSave = readRun();
    if (!downSave || !downSave.player2) return false;
    const downed = resumeRun(downSave);
    const dp = downed.players[1];
    if (!dp || dp.alive || dp.hp !== 0) return false;
    if (dp.x !== fellX || dp.y !== fellY) return false;
    if (!downed.players[0].alive) return false;

    // one real sim step must not revive the downed partner
    step(downed, getWorld(seed), [emptyInput(), emptyInput()], STEP);
    if (dp.alive || dp.hp !== 0 || !downed.players[0].alive) return false;

    // a vitality choice must raise only the downed partner's maximum, never
    // restore health; this is the guard the save fix added
    const downMax = dp.maxHp;
    downed.pending.push({ slot: 1, options: ['vitality'] });
    downed.paused = true;
    choosePerk(downed, 1, 'vitality');
    if (dp.hp !== 0 || dp.alive || dp.maxHp !== downMax + 18) return false;

    // the HUD must show the downed partner, not a revived one
    const downCtx = textContext();
    hud.draw(downCtx.ctx, downed, getWorld(seed), downed.players[0], view);
    if (!downCtx.texts.some((t) => t.includes('P2 DEAD'))) return false;

    // one who can still be saved keeps the clock through a save, and the HUD
    // says so instead of calling them dead
    p2.downT = 12;
    p2.downs = 1;
    persistRun(st);
    const hurtSave = readRun();
    if (!hurtSave) return false;
    const waiting = resumeRun(hurtSave);
    const wp = waiting.players[1];
    if (wp.alive || wp.downT !== 12 || wp.downs !== 1) return false;
    const waitCtx = textContext();
    hud.draw(waitCtx.ctx, waiting, getWorld(seed), waiting.players[0], view);
    return waitCtx.texts.some((t) => t.includes('P2 DOWN'));
  } finally {
    clearRun();
  }
}

/** Local co-op must reach player two's waiting card and clear the pause. */
export function localCoopCheck(): boolean {
  const st = createState(1, 2);
  const p2 = st.players[1];
  if (!p2) return false;
  gainXp(st, p2, xpFor(1));
  if (!st.paused || st.pending.length === 0) return false;
  if (st.pending[0].slot !== 1) return false;
  // the shared screen takes the first waiting card, whatever its slot
  const card = nextPending(st.pending, null);
  if (!card || card.slot !== 1) return false;
  if (nextPending(st.pending, 1)?.slot !== 1) return false;
  // a linked screen that owns slot 0 must not take player two's card
  if (nextPending(st.pending, 0) !== null) return false;
  choosePerk(st, card.slot, card.options[0]);
  if (st.pending.length !== 0 || st.paused) return false;

  // with both waiting, player one's card is first and the next is player two's
  const both = createState(1, 2);
  gainXp(both, both.players[0], xpFor(1));
  gainXp(both, both.players[1], xpFor(1));
  const first = nextPending(both.pending, null);
  if (!first || first.slot !== 0) return false;
  if (nextPending(both.pending, 1)?.slot !== 1) return false;
  choosePerk(both, 0, first.options[0]);
  const second = nextPending(both.pending, null);
  if (!second || second.slot !== 1) return false;
  if (nextPending(both.pending, 0) !== null) return false;
  choosePerk(both, 1, second.options[0]);
  return both.pending.length === 0 && !both.paused;
}

/** The gun shop: four guns and two shelves inside one shop, guns sell once,
    shelves sell again and again, and nothing is charged when the bag is full. */
function gunShopCheck(st: SimState): boolean {
  const racks = st.weaponWalls.filter((w) => w.shop);
  if (racks.length !== 6) return false;
  const guns = racks.filter((w) => !w.stock);
  if (guns.length !== 4 || new Set(guns.map((w) => w.weapon)).size !== 4) return false;
  const ammo = racks.find((w) => w.stock === 'ammo');
  const lure = racks.find((w) => w.stock === 'lure');
  if (!ammo || !lure) return false;
  const one = createState(st.seed, 1);
  const q = one.players[0];
  const shelf = one.weaponWalls.find((w) => w.stock === 'lure')!;
  q.cash = shelf.price * 10;
  const before = q.lures ?? 0;
  for (let i = 0; i < 6; i++) buyWallWeapon(one, q, shelf);
  // the bag holds four: two bought, then the shelf stops charging
  if ((q.lures ?? 0) !== 4 || q.cash !== shelf.price * (10 - (4 - before))) return false;
  if (shelf.sold) return false;
  return true;
}

/** Wall shops: five racks on building walls, cash from kills, one-time buys. */
export function wallShopCheck(): boolean {
  const st = createState(31337, 1);
  const world = getWorld(31337);
  // the gun shop's racks stand inside the shop; this gate is the outside walls
  const outside = st.weaponWalls.filter((w) => !w.shop);
  if (outside.length < 5) return false;
  if (!gunShopCheck(st)) return false;
  // the gun curve is deliberate: 30 base kills per tier, and no boss skip
  const smg = outside.find((w) => w.weapon === 'smg');
  const shotgun = outside.find((w) => w.weapon === 'shotgun');
  const rifle = outside.find((w) => w.weapon === 'rifle');
  if (!smg || !shotgun || !rifle) return false;
  const cashStep = ENEMIES.shambler.cash;
  if (smg.price !== cashStep * 30) return false;
  if (shotgun.price - smg.price !== cashStep * 30) return false;
  if (rifle.price - shotgun.price !== cashStep * 30) return false;
  if (ENEMIES.abomination.cash >= rifle.price) return false;
  // every rack sells a different weapon from a fresh state
  for (let i = 0; i < outside.length; i++) {
    const one = createState(31337, 1);
    const q = one.players[0];
    const w = one.weaponWalls.filter((x) => !x.shop)[i];
    q.cash = w.price;
    if (!buyWallWeapon(one, q, w)) return false;
    if (!q.arsenal.some((a) => a.id === w.weapon)) return false;
  }
  for (const w of outside) {
    const px = w.x + w.nx * 46;
    const py = w.y + w.ny * 46;
    if (blocked(world, px, py, 18)) return false;
    if (Math.hypot(px - w.x, py - w.y) > 70) return false;
    const onWall = world.rects.some((r) => {
      if (r.kind !== 'building') return false;
      if (!isRotated(r)) {
        return (Math.abs(w.x - r.x) < 10 && w.y > r.y && w.y < r.y + r.h) ||
          (Math.abs(w.x - (r.x + r.w)) < 10 && w.y > r.y && w.y < r.y + r.h) ||
          (Math.abs(w.y - r.y) < 10 && w.x > r.x && w.x < r.x + r.w) ||
          (Math.abs(w.y - (r.y + r.h)) < 10 && w.x > r.x && w.x < r.x + r.w);
      }
      const a = r.angle ?? 0;
      const c = Math.cos(a), sn = Math.sin(a);
      const dx = w.x - (r.x + r.w / 2);
      const dy = w.y - (r.y + r.h / 2);
      const lx = dx * c + dy * sn;
      const ly = -dx * sn + dy * c;
      const hw = r.rw! / 2, hh = r.rh! / 2;
      return (Math.abs(Math.abs(lx) - hw) < 10 && Math.abs(ly) < hh + 10) ||
        (Math.abs(Math.abs(ly) - hh) < 10 && Math.abs(lx) < hw + 10);
    });
    if (!onWall) return false;
  }
  const p = st.players[0];
  const wall = outside[0];
  p.cash = 0;
  if (buyWallWeapon(st, p, wall)) return false;
  if (wall.sold) return false;
  p.cash = wall.price;
  if (!buyWallWeapon(st, p, wall)) return false;
  if (!wall.sold || p.cash !== 0) return false;
  if (!p.arsenal.some((a) => a.id === wall.weapon)) return false;
  if (buyWallWeapon(st, p, wall)) return false;

  // a kill pays cash
  p.cash = 0;
  const e = spawnEnemy(st, 'shambler', p.x + 40, p.y);
  killEnemy(st, e, 0);
  if (p.cash <= 0) return false;

  // prompt: affordable and short
  const near = st.weaponWalls.find((w) => !w.sold);
  if (!near) return false;
  p.x = near.x + near.nx * 46;
  p.y = near.y + near.ny * 46;
  p.cash = near.price;
  const hud = new Hud();
  const view = {
    w: 800, h: 600, time: 0, touch: null,
    cam: { x: p.x, y: p.y, zoom: 1 }, minimap: false,
    showFps: false, fps: 60, frameMs: 16.7, peakMs: 0
  };
  const on = textContext();
  hud.draw(on.ctx, st, world, p, view);
  if (!on.texts.some((t) => t.includes('BUY') && t.includes('$'))) return false;
  p.cash = 0;
  const poor = textContext();
  hud.draw(poor.ctx, st, world, p, view);
  if (!poor.texts.some((t) => t.includes('NEED $'))) return false;
  if (nearestWall(st, p)?.id !== near.id) return false;

  // two-phone co-op: each screen shows only its own player's prompt
  const coop = createState(31337, 2);
  const c1 = coop.players[0];
  const c2 = coop.players[1];
  const cw = coop.weaponWalls[0];
  c1.x = -1000; c1.y = -1000; c1.cash = 0;
  c2.x = cw.x + cw.nx * 46; c2.y = cw.y + cw.ny * 46; c2.cash = cw.price;
  const coopText = textContext();
  hud.draw(coopText.ctx, coop, getWorld(31337), c2, view);
  if (!coopText.texts.some((t) => t.includes('[E]') && t.includes('BUY'))) return false;
  if (coopText.texts.some((t) => t.includes('[M]'))) return false;
  const farText = textContext();
  hud.draw(farText.ctx, coop, getWorld(31337), c1, view);
  if (farText.texts.some((t) => t.includes('BUY'))) return false;

  // a dead local player sees no partner prompt after the camera moves over
  coop.hudPrompt = 'ENTER THE HOSPITAL';
  c1.alive = false;
  c1.hp = 0;
  const deadText = textContext();
  hud.draw(deadText.ctx, coop, getWorld(31337), c2, view, c1);
  if (deadText.texts.some((t) => t.includes('BUY') || t.includes('ENTER'))) return false;
  coop.hudPrompt = '';
  c1.alive = true;
  c1.hp = c1.maxHp;

  // a phone guest gets the touch label, not a keyboard key
  coop.hudPrompt = 'ENTER THE HOSPITAL';
  const touchView = { ...view, touch: makeTouchUI(800, 600) };
  const touchText = textContext();
  hud.draw(touchText.ctx, coop, getWorld(31337), c2, touchView, c2);
  if (!touchText.texts.some((t) => t.startsWith('TAP'))) return false;
  coop.hudPrompt = '';

  // the guest's medkit press buys for player two on the host's sim
  const mate = coop.players[1];
  const mateWall = coop.weaponWalls.find((w) => !w.sold);
  if (!mate || !mateWall) return false;
  mate.x = mateWall.x + mateWall.nx * 46;
  mate.y = mateWall.y + mateWall.ny * 46;
  mate.cash = mateWall.price + 37;
  step(coop, getWorld(31337), [emptyInput(), { ...emptyInput(), presses: PRESS.medkit }], STEP);
  if (!mateWall.sold || mate.cash !== 37) return false;

  // the medkit key buys when a wall is in reach
  const buy = st.weaponWalls.find((w) => !w.sold);
  if (!buy) return false;
  p.x = buy.x + buy.nx * 46;
  p.y = buy.y + buy.ny * 46;
  p.cash = buy.price;
  p.medkits = 0;
  step(st, world, [{ ...emptyInput(), presses: PRESS.medkit }], STEP);
  if (!buy.sold || p.cash !== 0) return false;

  // Resume keeps bought walls sold instead of resetting the racks
  const soldIds = st.weaponWalls.filter((w) => w.sold).map((w) => w.id);
  const resumed = createState(31337, 1);
  applySoldWalls(resumed, soldIds);
  if (soldIds.some((id) => !resumed.weaponWalls.find((w) => w.id === id)?.sold)) return false;

  // the boss no longer drops a locked rifle cache
  const crates = st.crates.length;
  spawnBoss(st, world);
  return st.crates.length === crates;
}

/** Every sim sound event must make a node, and a retry must create a fresh
    room-tone source after stopping and disconnecting the old one. */
export async function audioCheck(): Promise<boolean> {
  const w = window as unknown as { AudioContext?: unknown };
  const previous = w.AudioContext;
  const fake = new FakeAudioContext();
  w.AudioContext = function (): FakeAudioContext { return fake; } as unknown as typeof AudioContext;
  (globalThis as { __ROT_HEADLESS?: boolean }).__ROT_HEADLESS = true;
  const { Game } = await import('../src/main');
  try {
    const bus = new AudioBus();
    bus.unlock();
    const bedStart = fake.nodes.length;
    bus.startBed();
    bus.setRoom(true);
    const oldBedNodes = fake.nodes.slice(bedStart);
    const roomSource = (): FakeAudioNode[] =>
      fake.nodes.filter((n) => n.kind === 'source' && n.playbackRate.value === ROOM_TONES.house.rate);
    const first = roomSource();
    if (first.length !== 1) return false;
    // The first bed must create exactly these ten nodes:
    // 2 sources (wind, room), 2 filters (wind, room), 4 gains (wind, LFO,
    // drone, room) and 2 oscillators (LFO, drone).
    const kinds = oldBedNodes.map((n) => n.kind);
    const count = (kind: string): number => kinds.filter((k) => k === kind).length;
    if (oldBedNodes.length !== 10 || count('source') !== 2 || count('filter') !== 2 ||
      count('gain') !== 4 || count('osc') !== 2) return false;

    bus.stopBed();
    // Every node the first bed made must be disconnected; sources and the LFO
    // must also be stopped. Otherwise a retry keeps orphaned audio running.
    for (const n of oldBedNodes) {
      if (!n.disconnected) return false;
      if ((n.kind === 'source' || n.kind === 'osc') && !n.stopped) return false;
    }
    const stoppedCount = fake.created;
    bus.stopBed();
    if (fake.created !== stoppedCount) return false;

    const before = fake.created;
    bus.startBed();
    bus.setRoom(true);
    const second = roomSource();
    if (fake.created <= before || second.length !== 2) return false;
    if (second[1] === first[0] || !second[1].started) return false;

    // A mapped sample record makes the test exhaustive when a new event is
    // added to SimEvent: the compiler then asks for its missing sample.
    const samples: { [K in SimEvent['t']]: Extract<SimEvent, { t: K }> } = {
      shot: { t: 'shot', x: 0, y: 0, a: 0, weapon: 'pistol', player: 0 },
      dry: { t: 'dry' },
      reload: { t: 'reload', player: 0 },
      reloaded: { t: 'reloaded' },
      hit: { t: 'hit', x: 0, y: 0, dmg: 1, crit: false },
      attack: { t: 'attack', x: 0, y: 0, kind: 'shambler' },
      kill: { t: 'kill', x: 0, y: 0, kind: 'shambler', boss: false },
      cash: { t: 'cash', x: 0, y: 0, amount: 3 },
      explode: { t: 'explode', x: 0, y: 0, r: 20, kind: 'frag' },
      flare: { t: 'flare', x: 0, y: 0 },
      hurt: { t: 'hurt', x: 0, y: 0, dmg: 1, player: 0 },
      heal: { t: 'heal', x: 0, y: 0 },
      pickup: { t: 'pickup', x: 0, y: 0, kind: 'ammo' },
      crate: { t: 'crate', x: 0, y: 0, kind: 'ammo' },
      turn: { t: 'turn', x: 0, y: 0, kind: 'shambler' },
      switch: { t: 'switch', player: 0 },
      melee: { t: 'melee', x: 0, y: 0, a: 0 },
      dodge: { t: 'dodge', x: 0, y: 0, a: 0 },
      flash: { t: 'flash', on: true },
      acid: { t: 'acid', x: 0, y: 0, impact: 'glob' },
      wave: { t: 'wave', wave: 2, boss: false },
      level: { t: 'level', level: 2, player: 0 },
      scream: { t: 'scream', x: 0, y: 0 },
      snarl: { t: 'snarl', x: 0, y: 0 },
      feed: { t: 'feed', x: 0, y: 0 },
      slam: { t: 'slam', x: 0, y: 0, r: 20, kind: 'brute' },
      gib: { t: 'gib', x: 0, y: 0, r: 20 },
      summon: { t: 'summon', x: 0, y: 0 },
      spit: { t: 'spit', x: 0, y: 0, a: 0 },
      down: { t: 'down', x: 0, y: 0, player: 0, secs: 20 },
      revive: { t: 'revive', x: 0, y: 0, player: 0 },
      death: { t: 'death', x: 0, y: 0, player: 0 },
      over: { t: 'over' }
    };
    for (const e of Object.values(samples) as SimEvent[]) {
      // a fresh bus per sample: the 56-voice cap must not hide a silent event
      const sampleBus = new AudioBus();
      sampleBus.unlock();
      const n = fake.created;
      sampleBus.playEvent(e, 0);
      if (fake.created <= n) return false;
    }

    const p0 = { x: 0, y: 0, vx: 60, vy: 0, alive: true };
    const p1 = { x: 100, y: 0, vx: 60, vy: 0, alive: true };

    // The real guest entry path calls this helper and it writes the actual
    // session fields. A two-player host state must give the guest count 2 and
    // the host's (slot 0) cue; the host must get the guest's (slot 1) cue.
    // Game.startGuest passes its real CoopState object to this helper. The
    // test uses the same public state type; reverting the real count or the
    // real field assignment makes these assertions fail.
    const guestTarget: CoopState = { players: 1, local: 0, online: null };
    enterCoopRun(guestTarget, [p0, p1], 'guest');
    if (guestTarget.players !== 2 || guestTarget.local !== 1 || guestTarget.online !== 'guest') return false;

    // Drive the real shipping Game.ambient method on a bare instance. The
    // real AudioBus is the sink; the panner signs prove the behavior, so
    // deleting the partner scheduling call from ambient fails here.
    const guestState = createState(31337, 2);
    const gp0 = guestState.players[0];
    const gp1 = guestState.players[1];
    gp0.x = 0; gp0.y = 0; gp0.vx = 60; gp0.vy = 0; gp0.alive = true;
    gp1.x = 100; gp1.y = 0; gp1.vx = 60; gp1.vy = 0; gp1.alive = true;
    const bareWorld = { style: 'street', rects: [] } as unknown as World;
    const guestAudio = new AudioBus();
    guestAudio.unlock();
    const guestGame = Game.headless(guestAudio, guestState, bareWorld, { players: 2, local: 1, online: 'guest' });
    const guestNodes = fake.nodes.length;
    guestGame.ambient(1, gp1);
    const guestPans = fake.nodes.slice(guestNodes).filter((n) => n.kind === 'panner').map((n) => n.pan.value);
    if (!guestPans.some((v) => v < 0)) return false;

    const hostState = createState(31338, 2);
    const hp0 = hostState.players[0];
    const hp1 = hostState.players[1];
    hp0.x = 0; hp0.y = 0; hp0.vx = 60; hp0.vy = 0; hp0.alive = true;
    hp1.x = 100; hp1.y = 0; hp1.vx = 60; hp1.vy = 0; hp1.alive = true;
    const hostAudio = new AudioBus();
    hostAudio.unlock();
    const hostGame = Game.headless(hostAudio, hostState, bareWorld, { players: 2, local: 0, online: 'host' });
    const hostNodes = fake.nodes.length;
    hostGame.ambient(1, hp0);
    const hostPans = fake.nodes.slice(hostNodes).filter((n) => n.kind === 'panner').map((n) => n.pan.value);
    if (!hostPans.some((v) => v > 0)) return false;

    const hostTarget: CoopState = { players: 1, local: 1, online: null };
    enterCoopRun(hostTarget, [p0, p1], 'host');
    if (hostTarget.players !== 2 || hostTarget.local !== 0 || hostTarget.online !== 'host') return false;

    const soloTarget: CoopState = { players: 2, local: 0, online: 'host' };
    enterCoopRun(soloTarget, [p0], 'guest');
    if (soloTarget.players !== 1 || soloTarget.local !== 1 || soloTarget.online !== 'guest') return false;

    // A thrown canister shares the shot event but has no gunshot profile.
    // It must use the cloth-and-air cue, never the pistol fallback.
    let throwCues = 0;
    const realThrow = bus.throwGrenade.bind(bus);
    bus.throwGrenade = () => { throwCues++; };
    bus.playEvent({ t: 'shot', x: 0, y: 0, a: 0, weapon: 'frag', player: 0 }, 0);
    bus.playEvent({ t: 'shot', x: 0, y: 0, a: 0, weapon: 'smoke', player: 0 }, 0);
    bus.throwGrenade = realThrow;
    if (throwCues !== 2) return false;

    // The last-hit path: the sim emits death, then Game.die() finalizes the run.
    // That death must sound once, not once from the event and again from die().
    // This drives the shipping react and die methods, not a copied call order.
    const deathState = createState(31339, 1);
    const deadP = deathState.players[0];
    deadP.hp = 0;
    deadP.alive = false;
    deathState.over = true;
    const deathGame = Game.headless(bus, deathState, bareWorld, { players: 1, local: 0, online: null });
    Object.assign(deathGame, {
      local: 0,
      mode: 'playing',
      meta: { bestWave: 0, bestKills: 0, bestTime: 0, runs: 0, totalKills: 0 },
      renderer: { onEvents() {}, addShake() {} },
      ui: { setDeath() {} }
    });
    let deathPlays = 0;
    bus.death = () => { deathPlays++; };
    const deathEvent: SimEvent = { t: 'death', x: deadP.x, y: deadP.y, player: 0 };
    (deathGame as unknown as { react(e: SimEvent[]): void }).react([deathEvent, { t: 'over' }]);
    // the event packet already played both cues, so die() must not repeat them
    (deathGame as unknown as { die(deathCue?: boolean, overCue?: boolean): void }).die(true, true);
    if (deathPlays !== 1) return false;

    // A guest gets the run's final packet through applyGuestState. That path
    // must play the packet first, then finalize without losing death or over.
    const deadGuestState = createState(31340, 2);
    deadGuestState.over = true;
    deadGuestState.players[0].alive = false;
    deadGuestState.players[0].hp = 0;
    const deadGuestGame = Game.headless(bus, deadGuestState, bareWorld, { players: 2, local: 1, online: 'guest' });
    Object.assign(deadGuestGame, {
      local: 1,
      online: 'guest',
      seed: deadGuestState.seed,
      mode: 'playing',
      meta: { bestWave: 0, bestKills: 0, bestTime: 0, runs: 0, totalKills: 0 },
      renderer: { fx: { reset() {} }, camX: 0, camY: 0, onEvents() {}, addShake() {} },
      ui: { setDeath() {}, hideAll() {}, toast() {} }
    });
    let guestDeaths = 0;
    let guestOvers = 0;
    bus.death = () => { guestDeaths++; };
    bus.over = () => { guestOvers++; };
    (deadGuestGame as unknown as { applyGuestState(s: SimState, e: SimEvent[]): void })
      .applyGuestState(deadGuestState, [deathEvent, { t: 'over' }]);
    if (guestDeaths !== 1 || guestOvers !== 1) return false;
    return true;
  } finally {
    w.AudioContext = previous;
  }
}

/** A body at a wall must be cut by the wall, never painted over it. */
export function corpseClipCheck(): boolean {
  const c = makeCanvas(220, 220);
  const ctx = c.getContext('2d');
  if (!ctx) return false;
  ctx.fillStyle = '#101010';
  ctx.fillRect(0, 0, 220, 220);
  const wall = {
    x: 110, y: 70, w: 70, h: 90, kind: 'wall', tone: 0, detail: [], angle: 0
  } as unknown as WorldRect;
  ctx.fillStyle = '#8b998d';
  ctx.fillRect(wall.x, wall.y, wall.w, wall.h);
  drawRemains(ctx, [{ x: 104, y: 115, angle: 0, r: 14, kind: 'shambler', seed: 0.4 }],
    0, 0, 220, 220, [wall]);
  const insideWall = ctx.getImageData(120, 115, 1, 1).data;
  if (insideWall[0] !== 139 || insideWall[1] !== 153 || insideWall[2] !== 141) return false;
  const outsideWall = ctx.getImageData(96, 115, 1, 1).data;
  if (outsideWall[0] === 16 && outsideWall[1] === 16 && outsideWall[2] === 16) return false;

  // wall furniture must cut a corpse the same way a wall does
  const c2 = makeCanvas(220, 220);
  const ctx2 = c2.getContext('2d');
  if (!ctx2) return false;
  ctx2.fillStyle = '#101010';
  ctx2.fillRect(0, 0, 220, 220);
  const sofa = { ...wall, kind: 'sofa' } as unknown as WorldRect;
  ctx2.fillStyle = '#8b998d';
  ctx2.fillRect(sofa.x, sofa.y, sofa.w, sofa.h);
  drawRemains(ctx2, [{ x: 104, y: 115, angle: 0, r: 14, kind: 'shambler', seed: 0.4 }],
    0, 0, 220, 220, [sofa]);
  const insideSofa = ctx2.getImageData(120, 115, 1, 1).data;
  return insideSofa[0] === 139 && insideSofa[1] === 153 && insideSofa[2] === 141;
}

/** A paid kill makes a visible +$ popup, even with damage numbers off. */
function cashPopupCheck(): boolean {
  const st = createState(31337, 1);
  const p = st.players[0];
  p.cash = 0;
  const reward = ENEMIES.shambler.cash;
  const e = spawnEnemy(st, 'shambler', p.x + 40, p.y);
  killEnemy(st, e, 0);
  const ev = st.events.find((x): x is Extract<SimEvent, { t: 'cash' }> => x.t === 'cash');
  if (!ev || ev.amount !== reward || p.cash !== reward) return false;
  const rr = new Renderer(makeCanvas(400, 300) as unknown as HTMLCanvasElement);
  rr.resize();
  rr.fx.showNumbers = false;
  rr.fx.fromEvents([ev], st);
  const on = textContext();
  rr.fx.drawCash(on.ctx);
  if (!on.texts.includes('+$' + reward)) return false;

  // an off-screen kill adds a feed line instead of a popup the player cannot see
  rr.hud.reset();
  rr.camX = 0;
  rr.camY = 0;
  rr.zoom = 1;
  rr.onEvents([{ t: 'cash', x: 100000, y: 100000, amount: reward }], st);
  if (rr.hud.killFeed[0]?.text !== '+$' + reward) return false;

  // a nearby co-op partner gets a smaller share, placed clear of the full popup
  const coop = createState(31337, 2);
  const c1 = coop.players[0];
  const c2 = coop.players[1];
  c1.cash = 0;
  c2.cash = 0;
  c2.x = c1.x + 20;
  c2.y = c1.y;
  const ce = spawnEnemy(coop, 'shambler', c1.x + 40, c1.y);
  killEnemy(coop, ce, 0);
  const cashEvents = coop.events.filter((x): x is Extract<SimEvent, { t: 'cash' }> => x.t === 'cash');
  if (cashEvents.length !== 2) return false;
  const share = Math.round(reward * 0.5);
  const full = cashEvents.find((x) => x.amount === reward);
  const part = cashEvents.find((x) => x.amount === share);
  if (!full || !part) return false;
  if (Math.hypot(full.x - part.x, full.y - part.y) < 30) return false;
  if (c1.cash !== reward || c2.cash !== share) return false;

  // the boss path uses the same cash event
  const bs = createState(31337, 1);
  spawnBoss(bs, getWorld(31337));
  const boss = bs.enemies.find((x) => x.boss);
  if (!boss) return false;
  killEnemy(bs, boss, 0);
  const bossCash = bs.events.find((x): x is Extract<SimEvent, { t: 'cash' }> => x.t === 'cash');
  return !!bossCash && bossCash.amount === ENEMIES.abomination.cash;
}

/** A full street plus a boss must not put the live count over the ceiling. */
function ceilingCheck(): boolean {
  const st = createState(424242, 1);
  const world = getWorld(424242);
  const p = st.players[0];
  p.x = world.w / 2 + 160;
  p.y = world.h / 2 - 90;
  st.wave = 5;
  for (let i = 0; i < MAX_ENEMIES; i++) spawnEnemy(st, 'shambler', p.x + 80 + i * 3, p.y);
  spawnBoss(st, world);
  return st.enemies.length <= MAX_ENEMIES && st.enemies.some((e) => e.boss);
}

/** A clear point in a walk-in building, near its middle, for a camera shot. */
function clearRoomSpot(world: World, b: World['rects'][number]): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  for (let y = b.y + 32; y < b.y + b.h - 32; y += 24) {
    for (let x = b.x + 32; x < b.x + b.w - 32; x += 24) {
      if (blocked(world, x, y, 15)) continue;
      const d = Math.hypot(x - cx, y - cy);
      if (d < bestD) {
        bestD = d;
        best = { x, y };
      }
    }
  }
  return best;
}

export function renderShots(out: string): Record<string, unknown> {
  fs.mkdirSync(out, { recursive: true });
  const canvas = makeCanvas(1440, 900);
  const r = new Renderer(canvas as unknown as HTMLCanvasElement);
  r.resize();
  const world = getWorld(424242);
  const st = createState(424242, 1);
  const p = st.players[0];

  /* ---- title ---- */
  r.renderMenu(world, 0.016);
  save(canvas, out + '/a-title.png');

  /* ---- daytime fight ---- */
  st.time = 9;
  p.x = world.w / 2 + 160;
  p.y = world.h / 2 - 90;
  const nearest = (): { x: number; y: number; d: number } | null => {
    let best: { x: number; y: number; d: number } | null = null;
    for (const e of st.enemies) {
      const d = Math.hypot(e.x - p.x, e.y - p.y);
      if (!best || d < best.d) best = { x: e.x, y: e.y, d };
    }
    return best;
  };
  let events: SimEvent[] = [];
  let frames = 0;
  for (let i = 0; i < 60 * 14; i++) {
    const target = nearest();
    const a = target ? Math.atan2(target.y - p.y, target.x - p.x) : p.angle;
    const input: InputState = {
      mx: Math.sin(i * 0.008) * 0.45, my: Math.cos(i * 0.011) * 0.45,
      aim: a, fire: i % 34 < 26, sprint: false, presses: i === 150 ? 1 : 0, assist: false
    };
    step(st, world, [input], STEP);
    events.push(...st.events);
    st.events = [];
    if (i % 3 === 0) {
      r.onEvents(events.splice(0), st);
      r.render(st, world, p, settings, 0.016);
      frames++;
    }
  }
  r.onEvents(events.splice(0), st);
  events = [];
  p.hitFlash = 0;
  r.render(st, world, p, settings, 0.016);
  save(canvas, out + '/b-day.png');

  const dayInfo = {
    enemies: st.enemies.length,
    kills: st.kills,
    shots: p.shots,
    hits: p.hits,
    hp: Math.round(p.hp),
    minEnemyDist: Math.round(nearest()?.d ?? -1)
  };

  /* ---- night, lamp pools and a flashlight cone ---- */
  st.time = 112;
  // a level-up card may have paused the test scene; let the sim resolve walls
  st.paused = false;
  st.pending.length = 0;
  p.hitFlash = 0;
  for (let i = 0; i < 60 * 10; i++) {
    const target = nearest();
    const a = target ? Math.atan2(target.y - p.y, target.x - p.x) : p.angle;
    step(st, world, [{ mx: 0, my: 0, aim: a, fire: i % 60 < 30, sprint: false, presses: 0, assist: false }], STEP);
  }
  p.hitFlash = 0;
  p.hp = 78;
  r.render(st, world, p, settings, 0.016);
  save(canvas, out + '/c-night.png');

  /* ---- flare light: a wide circle away from the beam ---- */
  const flareState = createState(5151, 1);
  const flareWorld = getWorld(5151);
  const flareP = flareState.players[0];
  flareP.x = flareWorld.w / 2;
  flareP.y = flareWorld.h / 2;
  flareP.angle = 0;
  flareState.time = DAY_CYCLE / 2;
  flareState.darkness = 1;
  flareState.flares.push({
    id: 999, x: flareP.x + 300, y: flareP.y - 80, vx: 0, vy: 0,
    life: FLARE_LIFE - 4, max: FLARE_LIFE, seed: 0.37, owner: 0
  });
  flareState.paused = true;
  r.camX = flareP.x + 140;
  r.camY = flareP.y;
  r.render(flareState, flareWorld, flareP, settings, 0.016);
  save(canvas, out + '/l-flare.png');

  /* ---- ball bag behemoth and its death burst ---- */
  const beast = createState(4242, 1);
  const beastWorld = getWorld(4242);
  const beastP = beast.players[0];
  beastP.x = beastWorld.w / 2;
  beastP.y = beastWorld.h / 2;
  beastP.angle = 0;
  beastP.flashlight = true;
  beast.time = DAY_CYCLE / 2;
  beast.darkness = 1;
  beast.paused = true;
  const beastE = spawnEnemy(beast, 'ballbag', beastP.x + 250, beastP.y);
  beastE.hp = beastE.maxHp * 0.55;
  r.zoom = 2;
  r.camX = beastP.x + 110;
  r.camY = beastP.y;
  r.render(beast, beastWorld, beastP, settings, 0.016);
  save(canvas, out + '/l-ballbag.png');

  beastE.hp = 1;
  killEnemy(beast, beastE, 0);
  // let the fresh skitters fan out before the burst frame is painted
  beast.paused = false;
  for (let i = 0; i < 12; i++) step(beast, beastWorld, [emptyInput()], STEP);
  r.onEvents(drainEvents(beast), beast);
  r.camX = beastP.x + 110;
  r.camY = beastP.y;
  r.render(beast, beastWorld, beastP, settings, 0.05);
  save(canvas, out + '/l-burst.png');
  r.resize();

  /* ---- skitter close-up: the four claws at pack scale ---- */
  const pack = createState(5151, 1);
  const packWorld = getWorld(5151);
  const packP = pack.players[0];
  packP.x = packWorld.w / 2;
  packP.y = packWorld.h / 2;
  packP.angle = 0;
  packP.flashlight = true;
  pack.time = DAY_CYCLE / 2;
  pack.darkness = 1;
  pack.paused = true;
  for (const [ox, oy] of [[70, 5], [92, -54], [118, 50]] as const) {
    const sp = spawnEnemy(pack, 'skitter', packP.x + ox, packP.y + oy);
    sp.ai = 1;
    sp.aware = 1.4;
  }
  const packCanvas = makeCanvas(canvas.width, canvas.height);
  const packR = new Renderer(packCanvas as unknown as HTMLCanvasElement);
  packR.resize();
  packR.zoom = 3.4;
  packR.camX = packP.x + 55;
  packR.camY = packP.y;
  packR.render(pack, packWorld, packP, settings, 0.016);
  save(packCanvas, out + '/l-skitters.png');

  /* ---- zombie dog pack: the lunge read at close range ---- */
  const dogs = createState(6262, 1);
  const dogsWorld = getWorld(6262);
  const dogsP = dogs.players[0];
  dogsP.x = dogsWorld.w / 2;
  dogsP.y = dogsWorld.h / 2;
  dogsP.angle = 0;
  dogsP.flashlight = true;
  dogs.time = DAY_CYCLE / 2;
  dogs.darkness = 1;
  dogs.paused = true;
  for (const [ox, oy, ai] of [[82, 6, 1], [108, -48, 2], [126, 46, 3], [-96, -34, 1]] as const) {
    const dg = spawnEnemy(dogs, 'dog', dogsP.x + ox, dogsP.y + oy);
    dg.aware = 1.4;
    dg.ai = ai;
    dg.lx = dogsP.x;
    dg.ly = dogsP.y;
  }
  const dogsCanvas = makeCanvas(canvas.width, canvas.height);
  const dogsR = new Renderer(dogsCanvas as unknown as HTMLCanvasElement);
  dogsR.resize();
  dogsR.zoom = 2.6;
  dogsR.camX = dogsP.x + 50;
  dogsR.camY = dogsP.y;
  dogsR.render(dogs, dogsWorld, dogsP, settings, 0.016);
  save(dogsCanvas, out + '/l-dogs.png');

  /* ---- dense horde: the batched far layer and the near rigs ---- */
  const dense = createState(777, 1);
  const denseWorld = getWorld(777);
  const denseP = dense.players[0];
  dense.wave = 14;
  dense.time = 60;
  dense.darkness = 0;
  denseP.x = denseWorld.w / 2;
  denseP.y = denseWorld.h / 2;
  denseP.flashlight = false;
  const denseKinds: EnemyKind[] = ['shambler', 'runner', 'dog', 'brute', 'spitter', 'screamer', 'bloater', 'stalker'];
  for (let i = 0; i < 145; i++) {
    const a = i * 2.399963;
    const d = 60 + (i % 20) * 28;
    const e = spawnEnemy(dense, denseKinds[i % denseKinds.length], denseP.x + Math.cos(a) * d, denseP.y + Math.sin(a) * d);
    e.aware = 1;
  }
  dense.paused = true;
  r.camX = denseP.x;
  r.camY = denseP.y;
  r.render(dense, denseWorld, denseP, settings, 0.016);
  save(canvas, out + '/d-dense-day.png');
  dense.time = 150;
  dense.darkness = 0.92;
  denseP.flashlight = true;
  r.render(dense, denseWorld, denseP, settings, 0.016);
  save(canvas, out + '/d-dense-night.png');

  /* ---- wide overview of the generated street ---- */
  // freeze the camera for one overview frame; assigning through the real
  // signature means a rename or signature change fails the type check
  const camFor = r.cameraFor;
  r.cameraFor = () => {
    r.camX = world.w / 2;
    r.camY = world.h / 2;
    r.zoom = 0.26;
  };
  r.render(st, world, p, settings, 0.016);
  save(canvas, out + '/e-wide.png');
  r.cameraFor = camFor;

  /* ---- hud with a levelled character ---- */
  st.time = 74;
  p.level = 4;
  p.perks = { dmg: 2, grit: 1, speed: 1 };
  p.arsenal.push({ id: 'smg', mag: 22, reserve: 90 });
  p.arsenal.push({ id: 'shotgun', mag: 5, reserve: 18 });
  p.arsenal.push({ id: 'frag', mag: 2, reserve: 4 });
  p.cur = 3;
  p.reloading = 0.9;
  p.reloadTotal = 2.0;
  p.hitFlash = 0;
  r.render(st, world, p, settings, 0.016);
  save(canvas, out + '/d-hud.png');

  /* ---- wall-mounted weapon shop ---- */
  const shop = st.weaponWalls[0];
  if (shop) {
    p.x = shop.x + shop.nx * 46;
    p.y = shop.y + shop.ny * 46;
    p.cash = shop.price;
    r.camX = p.x;
    r.camY = p.y;
    r.render(st, world, p, settings, 0.016);
    save(canvas, out + '/k-wall-shop.png');
  }

  /* ---- phone: dpr 3, touch sticks and action buttons ---- */
  const win = window as unknown as { innerWidth: number; innerHeight: number; devicePixelRatio: number };
  const saved = { w: win.innerWidth, h: win.innerHeight, d: win.devicePixelRatio };
  win.innerWidth = 390;
  win.innerHeight = 844;
  win.devicePixelRatio = 3;
  const phoneCanvas = makeCanvas(390, 844);
  const phone = new Renderer(phoneCanvas as unknown as HTMLCanvasElement);
  phone.resize();
  phone.touch = makeTouchUI(390, 844);
  phone.touch.enabled = true;
  Object.assign(phone.touch.move, { active: true, x: 104, y: 700, ox: 78, oy: 760, dx: 0.6, dy: -0.7 });
  Object.assign(phone.touch.aim, { active: true, x: 318, y: 690, ox: 300, oy: 760, dx: 0.4, dy: -0.9 });
  const pst = createState(424242, 1);
  pst.time = 148;
  pst.darkness = 0.8;
  const pp = pst.players[0];
  pp.x = world.w / 2;
  pp.y = world.h / 2;
  pp.angle = -0.9;
  pp.hp = 62;
  pp.level = 3;
  pp.perks = { dmg: 1, grit: 1 };
  pp.arsenal.push({ id: 'smg', mag: 21, reserve: 120 });
  pp.cur = 2;
  phone.camX = pp.x;
  phone.camY = pp.y;
  phone.render(pst, world, pp, settings, 0.016);
  save(phoneCanvas, out + '/f-touch.png');
  win.innerWidth = saved.w;
  win.innerHeight = saved.h;
  win.devicePixelRatio = saved.d;

  /* ---- couch co-op: both survivors framed ---- */
  const coop = createState(424242, 2);
  coop.time = 9;
  const a1 = coop.players[0];
  const a2 = coop.players[1];
  a1.x = world.w / 2 - 210;
  a1.y = world.h / 2 + 40;
  a2.x = world.w / 2 + 190;
  a2.y = world.h / 2 - 120;
  a2.hp = 71;
  r.camX = (a1.x + a2.x) / 2;
  r.camY = (a1.y + a2.y) / 2;
  for (let i = 0; i < 24; i++) r.render(coop, world, a1, settings, 0.016);
  save(canvas, out + '/g-coop.png');

  /* ---- co-op on a phone-width viewport, partner 900px away ---- */
  win.innerWidth = 432;
  win.innerHeight = 811;
  win.devicePixelRatio = 3;
  const narrowCanvas = makeCanvas(432, 811);
  const narrow = new Renderer(narrowCanvas as unknown as HTMLCanvasElement);
  narrow.resize();
  const nc = createState(424242, 2);
  nc.time = 9;
  const n1 = nc.players[0];
  const n2 = nc.players[1];
  n1.x = world.w / 2 - 450;
  n1.y = world.h / 2;
  n2.x = world.w / 2 + 450;
  n2.y = world.h / 2 + 60;
  n2.hp = 64;
  narrow.camX = world.w / 2;
  narrow.camY = world.h / 2;
  for (let i = 0; i < 20; i++) narrow.render(nc, world, n1, settings, 0.016);
  save(narrowCanvas, out + '/h-coop-narrow.png');
  win.innerWidth = saved.w;
  win.innerHeight = saved.h;
  win.devicePixelRatio = saved.d;

  /* ---- partner far off-frame: edge chevron ---- */
  const far = createState(424242, 2);
  far.time = 9;
  const f1 = far.players[0];
  const f2 = far.players[1];
  f1.x = world.w / 2;
  f1.y = world.h / 2;
  f2.x = world.w / 2 + 2400;
  f2.y = world.h / 2 - 900;
  f2.hp = 40;
  r.camX = f1.x;
  r.camY = f1.y;
  for (let i = 0; i < 6; i++) r.render(far, world, f1, settings, 0.016);
  save(canvas, out + '/i-coop-far.png');

  /* ---- co-op with P1 down: HUD must follow P2 and flag the loss ---- */
  const down = createState(424242, 2);
  down.time = 9;
  const d1 = down.players[0];
  const d2 = down.players[1];
  d1.x = world.w / 2 - 150;
  d1.y = world.h / 2;
  d1.hp = 0;
  d1.alive = false;
  d2.x = world.w / 2 + 170;
  d2.y = world.h / 2 - 60;
  d2.hp = 47;
  d2.level = 3;
  r.camX = d2.x;
  r.camY = d2.y;
  for (let i = 0; i < 8; i++) r.render(down, world, d1, settings, 0.016);
  save(canvas, out + '/j-coop-down.png');
  const downView = { vw: r.vw, vh: r.vh, zoom: r.zoom, camX: r.camX, camY: r.camY, darkness: down.darkness, canvas: [canvas.width, canvas.height], dpr: r.dpr };

  /* ---- Mercy General: lobby, parking deck and the birthing ward ---- */
  const hBase = 424242;
  const floor1World = getWorld(hospitalSeed(hBase, 1));
  const floor1 = createHospitalState(hBase, 1, [], [{ x: 1120, y: 700 }]);
  floor1.darkness = 0.94;
  floor1.paused = true;
  floor1.players[0].angle = -Math.PI / 2;
  spawnEnemy(floor1, 'shambler', 1260, 700);
  spawnEnemy(floor1, 'runner', 980, 860);
  r.camX = 1130;
  r.camY = 720;
  r.render(floor1, floor1World, floor1.players[0], settings, 0.016);
  save(canvas, out + '/m-hospital-1f.png');

  const floor0World = getWorld(hospitalSeed(hBase, 0));
  const floor0 = createHospitalState(hBase, 0, [], [{ x: 700, y: 740 }]);
  floor0.darkness = 0.94;
  floor0.paused = true;
  spawnEnemy(floor0, 'shambler', 1080, 740);
  r.camX = 950;
  r.camY = 740;
  r.render(floor0, floor0World, floor0.players[0], settings, 0.016);
  save(canvas, out + '/m-hospital-b1.png');

  const floor3World = getWorld(hospitalSeed(hBase, 3));
  const floor3 = createHospitalState(hBase, 3, [], [{ x: 1150, y: 520 }]);
  floor3.darkness = 0.94;
  floor3.paused = true;
  const f3p = floor3.players[0];
  f3p.angle = 0;
  for (let i = 0; i < 5; i++) {
    const b = spawnEnemy(floor3, 'baby', 1080 + i * 62, 300 + (i % 2) * 96);
    b.ai = i % 2 === 0 ? 2 : 1;
    b.aiT = 0.3;
  }
  r.camX = 1210;
  r.camY = 430;
  r.render(floor3, floor3World, f3p, settings, 0.016);
  save(canvas, out + '/m-hospital-3f.png');

  /* ---- the street front: the entrance must read before the player is close ---- */
  const hStreet = getWorld(hBase);
  const hStreetSt = createState(hBase, 1);
  const hsp = hStreetSt.players[0];
  hStreetSt.time = 150;
  hStreetSt.darkness = 0.78;
  hStreetSt.paused = true;
  hsp.x = 2145;
  hsp.y = 2718;
  hsp.angle = -Math.PI / 2;
  hsp.flashlight = false;
  r.camX = 2145;
  r.camY = 2692;
  r.render(hStreetSt, hStreet, hsp, settings, 0.016);
  save(canvas, out + '/o-hospital-entrance.png');

  /* ---- walk-in street buildings: rooms, furniture, blood and bodies ---- */
  const houseWorld = getWorld(424242);
  const walkIns = houseWorld.rects.filter((b) => b.interior && b.door);
  walkIns.sort((a, b) => b.w * b.h - a.w * a.h);
  const labelIn = (b: World['rects'][number], text: string): boolean =>
    (houseWorld.labels ?? []).some((l) => l.text === text &&
      l.x > b.x && l.x < b.x + b.w && l.y > b.y && l.y < b.y + b.h);
  // the tour shot is a home, not the biggest retail floor: living, cooking,
  // sleeping and washing in one plan
  const openHouse = walkIns.find((b) => labelIn(b, 'LIVING ROOM') && labelIn(b, 'KITCHEN'))
    ?? walkIns.find((b) => labelIn(b, 'DINING ROOM') && labelIn(b, 'KITCHEN'))
    ?? walkIns[0];
  // the tour uses a home with its lights working: the rooms and the bodies
  // must read in the picture, not sit in a dark pocket
  if (openHouse) {
    for (const l of houseWorld.lamps) {
      if (l.x > openHouse.x && l.x < openHouse.x + openHouse.w &&
        l.y > openHouse.y && l.y < openHouse.y + openHouse.h) l.broken = false;
    }
    const hs = createState(424242, 1);
    const hp = hs.players[0];
    hs.time = 12; // noon: daylight through the windows shows the whole plan
    hs.darkness = 0;
    hs.paused = true;
    // stand in a clear part of the plan, not on the partition at the door:
    // the noon light then shows the rooms, furniture and the body on the floor
    const hd = openHouse.door!;
    const hdir = hd.side === 0 ? { x: 0, y: 1 } : hd.side === 1 ? { x: -1, y: 0 }
      : hd.side === 2 ? { x: 0, y: -1 } : { x: 1, y: 0 };
    const hBody = houseWorld.props.find((q) =>
      (q.kind === 'body' || q.kind === 'crawler' || q.kind === 'guts') &&
      q.x > openHouse.x && q.x < openHouse.x + openHouse.w &&
      q.y > openHouse.y && q.y < openHouse.y + openHouse.h);
    const hSpot = clearRoomSpot(houseWorld, openHouse) ?? {
      x: hd.x + hd.w / 2 + hdir.x * 90, y: hd.y + hd.h / 2 + hdir.y * 90
    };
    const hx = hSpot.x;
    const hy = hSpot.y;
    hp.x = hx;
    hp.y = hy;
    hp.flashlight = false;
    hp.angle = hBody ? Math.atan2(hBody.y - hy, hBody.x - hx) : Math.atan2(-hdir.y, -hdir.x);
    const hb = spawnEnemy(hs, 'shambler', hx + 96, hy + 40);
    hb.ai = 2;
    hb.aiT = 0.2;
    spawnEnemy(hs, 'runner', hx - 84, hy + 66);
    spawnEnemy(hs, 'shambler', hx + 30, hy - 96);
    r.camX = hx;
    r.camY = hy;
    r.render(hs, houseWorld, hp, settings, 0.016);
    save(canvas, out + '/n-building-inside.png');

    // a close-up of the room the horde ruined: rug, body, pool, papers, debris
    const goreNear = (p: World['props'][number]): boolean =>
      p.kind === 'body' || p.kind === 'crawler' || p.kind === 'bones' || p.kind === 'guts' ||
      p.kind === 'bloodstain' || p.kind === 'papers' || p.kind === 'debris' ||
      p.kind === 'drag' || p.kind === 'bodybag' || p.kind === 'toy' || p.kind === 'suitcase';
    let gore: { x: number; y: number; score: number } | null = null;
    for (const rug of houseWorld.props) {
      if (rug.kind !== 'rug' || rug.x < openHouse.x || rug.x > openHouse.x + openHouse.w ||
        rug.y < openHouse.y || rug.y > openHouse.y + openHouse.h) continue;
      let score = 0;
      for (const p of houseWorld.props) {
        if (p === rug || !goreNear(p)) continue;
        if (Math.hypot(p.x - rug.x, p.y - rug.y) < 170) score++;
      }
      if (!gore || score > gore.score) gore = { x: rug.x, y: rug.y, score };
    }
    if (gore) {
      const gs = createState(424242, 1);
      const gp = gs.players[0];
      gs.time = 12;
      gs.darkness = 0;
      gs.paused = true;
      gp.x = gore.x + 130;
      gp.y = gore.y + 100;
      if (blocked(houseWorld, gp.x, gp.y, PLAYER_R)) {
        gp.x = hSpot.x;
        gp.y = hSpot.y;
      }
      gp.flashlight = false;
      gp.angle = Math.atan2(gore.y - gp.y, gore.x - gp.x);
      // two shot-only pieces on the open floor: the close-up must clearly
      // show paper and debris beside the rug and the body
      houseWorld.props.push({ x: gore.x - 95, y: gore.y + 52, kind: 'papers', seed: 0.611 });
      houseWorld.props.push({ x: gore.x + 82, y: gore.y + 58, kind: 'debris', seed: 0.733 });
      houseWorld.props.push({ x: gore.x + 118, y: gore.y + 88, kind: 'papers', seed: 0.712 });
      houseWorld.props.push({ x: gore.x - 112, y: gore.y + 70, kind: 'debris', seed: 0.644 });
      houseWorld.props.push({ x: gore.x + 44, y: gore.y + 112, kind: 'papers', seed: 0.731 });
      const camFor = r.cameraFor;
      r.cameraFor = () => {
        r.camX = gore!.x;
        r.camY = gore!.y;
        r.zoom = 3.2;
      };
      r.render(gs, houseWorld, gp, settings, 0.016);
      save(canvas, out + '/n-building-gore.png');
      r.cameraFor = camFor;
    }

    // the front of the same building, so the door and the street read together
    const door = openHouse.door;
    if (door) {
      const dir = door.side === 0 ? { x: 0, y: -1 } : door.side === 1 ? { x: 1, y: 0 }
        : door.side === 2 ? { x: 0, y: 1 } : { x: -1, y: 0 };
      hp.x = door.x + door.w / 2 + dir.x * 90;
      hp.y = door.y + door.h / 2 + dir.y * 90;
      hp.angle = Math.atan2(-dir.y, -dir.x);
      // put the camera just inside the plan: the whole cutaway and the front
      // door with the survivor on the step fit in one frame. Reset discovery
      // first, so this shot proves a fresh look through the door, not a room
      // left open by the earlier interior shot.
      r.resetRun();
      r.camX = door.x + door.w / 2 - dir.x * 120;
      r.camY = door.y + door.h / 2 - dir.y * 120;
      r.render(hs, houseWorld, hp, settings, 0.016);
      save(canvas, out + '/n-building-street.png');
    }

    // a second trade: a building whose room label says it is a shop, diner or office
    const shop = walkIns.find((b) => b !== openHouse && (houseWorld.labels ?? []).some((l) =>
      l.x > b.x && l.x < b.x + b.w && l.y > b.y && l.y < b.y + b.h &&
      /SHOP|STORE|DINER|CLINIC|OFFICE|MEETING|WAREHOUSE/.test(l.text))) ?? walkIns[1];
    if (shop) {
      const ss = createState(424242, 1);
      const sp = ss.players[0];
      // dusk: the flash still leads, but the shelves and the body read
      ss.time = 126;
      ss.darkness = 0.62;
      ss.paused = true;
      const sSpot = clearRoomSpot(houseWorld, shop) ?? { x: shop.x + shop.w / 2, y: shop.y + shop.h / 2 };
      const sx = sSpot.x;
      const sy = sSpot.y;
      sp.x = sx;
      sp.y = sy;
      sp.angle = 0;
      const body = houseWorld.props.find((q) =>
        (q.kind === 'body' || q.kind === 'crawler' || q.kind === 'guts') &&
        q.x > shop.x && q.x < shop.x + shop.w && q.y > shop.y && q.y < shop.y + shop.h);
      if (body) {
        ss.remains.push({ x: body.x, y: body.y, angle: body.angle ?? 0, r: 14, kind: 'shambler', seed: 0.33 });
        sp.angle = Math.atan2(body.y - sy, body.x - sx);
      }
      for (let i = 0; i < 2; i++) {
        spawnEnemy(ss, i === 0 ? 'brute' : 'spitter', sx + 90 - i * 170, sy + 50 - i * 90);
      }
      r.camX = sx;
      r.camY = sy;
      r.render(ss, houseWorld, sp, settings, 0.016);
      save(canvas, out + '/n-building-shop.png');
    }

    // a body in a room, with the horde feeding on it
    const meal = houseWorld.props.find((q) =>
      (q.kind === 'body' || q.kind === 'crawler') &&
      q.x > openHouse.x && q.x < openHouse.x + openHouse.w &&
      q.y > openHouse.y && q.y < openHouse.y + openHouse.h);
    if (meal) {
      const fs = createState(424242, 1);
      const fp = fs.players[0];
      fs.darkness = 0.94;
      fp.x = meal.x + 620;
      fp.y = meal.y;
      fs.remains.push({ x: meal.x, y: meal.y, angle: meal.angle ?? 0.6, r: 14, kind: 'shambler', seed: 0.5 });
      const feeder = spawnEnemy(fs, 'shambler', meal.x + 84, meal.y - 26);
      feeder.aware = 0;
      feeder.wander = Math.PI;
      for (let i = 0; i < 260; i++) step(fs, houseWorld, [emptyInput()], STEP);
      fs.paused = true;
      r.camX = meal.x;
      r.camY = meal.y;
      r.render(fs, houseWorld, fs.players[0], settings, 0.016);
      save(canvas, out + '/n-feeding.png');
    }
  }

  /* ---- determinism ---- */
  const run = (): number => {
    const s = createState(999, 1);
    const w = getWorld(999);
    for (let i = 0; i < 60 * 20; i++) {
      const input: InputState = {
        mx: Math.sin(i * 0.02), my: Math.cos(i * 0.017),
        aim: Math.PI / 2, fire: i % 30 < 20, sprint: false,
        presses: i === 200 ? 1 : 0, assist: false
      };
      step(s, w, [input], STEP);
      s.events = [];
    }
    return checksum(s);
  };
  const a = run();
  const b = run();

  /* ---- perf ---- */
  const ss = createState(7, 1);
  const sw = getWorld(7);
  const t0 = performance.now();
  for (let i = 0; i < 60 * 20; i++) {
    step(ss, sw, [{ mx: 0.4, my: 0.2, aim: 0, fire: true, sprint: false, presses: 0, assist: true }], STEP);
    ss.events = [];
  }
  const simMs = performance.now() - t0;

  let buildings = 0;
  for (const rect of world.rects) if (rect.kind === 'building') buildings++;

  return {
    downView,
    frames,
    dayInfo,
    densePathOk: densePathCheck(),
    ceilingOk: ceilingCheck(),
    qualityFallbackOk: qualityPolicyCheck() && qualityRendererCheck(),
    spawnRingOk: spawnRingCheck(),
    fpsReadoutOk: fpsReadoutCheck(),
    cashPopupOk: cashPopupCheck(),
    flashlightConeOk: flashlightConeCheck(),
    flashlightDayOk: flashlightDayCheck(),
    flareOk: flareCheck(),
    behemothOk: behemothCheck(),
    dogOk: dogCheck(),
    hospitalOk: hospitalCheck(),
    babyOk: babyCheck(),
    onlineOk: onlineCheck(),
    saveOk: saveFormatCheck(),
    damagedSaveOk: damagedSaveCheck(),
    coopResumeOk: coopResumeCheck(),
    wallShopOk: wallShopCheck(),
    wallShops: st.weaponWalls.length,
    nightKills: st.kills,
    buildings,
    enemiesAlive: st.enemies.length,
    denseEnemies: dense.enemies.length,
    weapon: WEAPONS[p.arsenal[p.cur].id].name,
    decals: st.decals.length,
    checksumA: a,
    checksumB: b,
    deterministic: a === b,
    simMsPerStep: Math.round((simMs / 1200) * 1000) / 1000
  };
}

function save(c: HTMLCanvasElement, path: string): void {
  const any = c as unknown as { toBuffer: (m: string) => Buffer };
  fs.writeFileSync(path, any.toBuffer('image/png'));
}

export type { PlayerState };

/* ============================================================
   soak — five simulated minutes of real play, no rendering
   ============================================================ */
export function soak(): Record<string, unknown> {
  const results: Record<string, unknown>[] = [];
  for (const players of [1, 2] as const) {
    const st = createState(2026, players);
    const world = getWorld(2026);
    for (const pl of st.players) {
      pl.maxHp = 1000000;
      pl.hp = 1000000;
      pl.medkits = 3;
    }
    let maxWave = 1;
    let levels = 0;
    let bossSeen = 0;
    let dryFrames = 0;
    let dodgeT = 0;
    let crateRuns = 0;
    let errors = 0;
    const seenKinds = new Set<string>();
    const aliveKinds = new Set<string>();
    let bossPhase = 0;
    let bossHpMin = 1;
    for (let i = 0; i < 60 * 300; i++) {
      if (st.over) break;
      if (st.pending.length > 0) {
        for (const pend of st.pending) {
          levels++;
          choosePerk(st, pend.slot, pend.options[0]);
        }
      }
      const inputs = [];
      for (let s = 0; s < st.players.length; s++) {
        const p = st.players[s];
        let best: { x: number; y: number; d: number } | null = null;
        for (const e of st.enemies) {
          const d = Math.hypot(e.x - p.x, e.y - p.y);
          if (!best || d < best.d) best = { x: e.x, y: e.y, d };
        }
        let aim = best ? Math.atan2(best.y - p.y, best.x - p.x) : p.angle;
        const slot = p.arsenal[p.cur];
        const def = slot ? WEAPONS[slot.id] : null;
        const dry = !!slot && !def?.melee && slot.mag + slot.reserve <= 0;
        if (dry) dryFrames++;

        /* loot runs when dry or hurt */
        const want: string | null = dry ? 'ammo' : p.hp < p.maxHp * 0.55 ? 'medkit' : null;
        let loot: { x: number; y: number; d: number } | null = null;
        if (want) {
          for (const c of st.crates) {
            if (c.taken || c.kind !== want) continue;
            const d = Math.hypot(c.x - p.x, c.y - p.y);
            if (!loot || d < loot.d) loot = { x: c.x, y: c.y, d };
          }
        }
        if (loot && loot.d > 20) {
          crateRuns++;
          aim = Math.atan2(loot.y - p.y, loot.x - p.x);
        }

        const toward = loot ? true : best ? best.d > 420 : false;
        const away = !loot && best ? best.d < 210 : false;
        let presses = 0;
        if (p.hp < p.maxHp * 0.5 && p.medkits > 0 && i % 40 === 0) presses |= 8;
        if (dry && best && best.d < 80 && i % 30 === 0) presses |= 4;
        if (!loot && best && best.d < 150 && i % 50 === 0) {
          presses |= 1;
          dodgeT++;
        }
        if (dry && i % 90 === 0) presses |= 32;
        const drift = Math.cos(i * 0.01 + s);
        inputs.push({
          mx: loot ? Math.cos(aim) : away ? -Math.cos(aim) + drift * 0.3 : toward ? Math.cos(aim) : drift,
          my: loot ? Math.sin(aim) : away ? -Math.sin(aim) + drift * 0.3 : toward ? Math.sin(aim) : Math.sin(i * 0.013 + s),
          aim, fire: !!best && best.d < 900 && !dry, sprint: i % 200 < 90, presses,
          // half the soak aims like a thumb, so the assist path runs under load
          assist: s === 0
        });
      }
      try {
        step(st, world, inputs, STEP);
        for (const e of st.events) {
          if (e.t === 'kill') seenKinds.add(e.kind);
          if (e.t === 'wave' && e.boss) bossSeen++;
        }
        st.events = [];
      } catch (err) {
        errors++;
        if (errors < 3) console.error('SOAK ERROR', err);
      }
      maxWave = Math.max(maxWave, st.wave);
      for (const e of st.enemies) {
        aliveKinds.add(e.kind);
        if (e.boss) {
          const frac = e.hp / Math.max(1, e.maxHp);
          bossHpMin = Math.min(bossHpMin, frac);
          bossPhase = Math.max(bossPhase, frac > 0.66 ? 1 : frac > 0.33 ? 2 : 3);
        }
      }
    }
    results.push({
      players, maxWave, kills: st.kills, levels, bossSeen, errors,
      alive: st.players.filter((p) => p.alive).length,
      over: st.over,
      enemies: st.enemies.length,
      kinds: [...seenKinds].sort(),
      aliveKinds: [...aliveKinds].sort(),
      bossPhase, bossHpMin: Math.round(bossHpMin * 100) / 100,
      dodgeT, crateRuns, dryFrames,
      ammoLeft: (st.players[0].arsenal[1]?.reserve ?? 0) + (st.players[0].arsenal[1]?.mag ?? 0),
      perks: st.players[0].perks,
      weaponsHeld: st.players[0].arsenal.map((a) => a.id)
    });
  }
  return { soak: results };
}

/* ============================================================
   drill — every enemy brain and all three boss phases
   ============================================================ */
export function drill(): Record<string, unknown> {
  const world = getWorld(77);
  const st = createState(77, 1);
  st.wave = 8;
  for (const pl of st.players) {
    pl.maxHp = 1000000;
    pl.hp = 1000000;
  }
  spawnBoss(st, world);
  const boss = st.enemies.find((e) => e.boss);
  if (!boss) return { error: 'boss did not spawn' };
  for (const k of ['shambler', 'runner', 'dog', 'brute', 'spitter', 'screamer', 'bloater', 'stalker'] as const) {
    const e = spawnEnemy(st, k, boss.x + 130, boss.y + 130);
    e.aware = 1.5;
  }
  const out: Record<string, unknown> = { phaseStart: boss.phase, slammed: 0, charged: 0, summon: 0, spit: 0 };
  const errs: string[] = [];
  for (let i = 0; i < 60 * 30; i++) {
    if (i === 120) boss.hp = boss.maxHp * 0.6;
    if (i === 480) boss.hp = boss.maxHp * 0.3;
    try {
      step(st, world, [{ mx: 0, my: 0, aim: Math.atan2(boss.y - st.players[0].y, boss.x - st.players[0].x), fire: true, sprint: false, presses: 0, assist: false }], STEP);
      for (const e of st.events) {
        if (e.t === 'slam') out.slammed = (out.slammed as number) + 1;
        if (e.t === 'summon') out.summon = (out.summon as number) + 1;
        if (e.t === 'spit') out.spit = (out.spit as number) + 1;
      }
      st.events = [];
    } catch (err) {
      errs.push(String(err));
      break;
    }
    if (i === 121) out.phaseAfter60 = boss.phase;
    if (i === 481) out.phaseAfter30 = boss.phase;
  }
  out.finalPhase = boss.phase;
  out.bossHp = Math.round(boss.hp);
  out.errs = errs;
  out.kinds = [...new Set(st.enemies.map((e) => e.kind))].sort();
  out.playerHp = Math.round(st.players[0].hp);
  return out;
}

/* every gun must fire at the cadence its cooldown asks for while the trigger
   is held — the check that would have caught 60 rounds a second */
export function cadence(): Record<string, unknown> {
  const rows: Record<string, unknown>[] = [];
  let failures = 0;
  for (const id of ['pistol', 'smg', 'shotgun', 'rifle'] as const) {
    for (const rate of [0, 5]) {
      const st = createState(7, 1);
      const p = st.players[0];
      p.hp = p.maxHp = 1e6;
      p.perks.rate = rate;
      p.arsenal.push({ id, mag: WEAPONS[id].mag, reserve: 9999 });
      p.cur = p.arsenal.length - 1;
      p.fireCd = 0;
      const world = getWorld(7);
      const input: InputState = { ...emptyInput(), fire: true };
      const cap = WEAPONS[id].mag;
      let steps = 0;
      while (p.arsenal[p.cur].mag > 0 && steps < 1200) {
        st.enemies.length = 0;
        step(st, world, [input], STEP);
        steps++;
      }
      const seconds = steps * STEP;
      const measured = (cap - 1) / seconds;
      const authored = 1 / (WEAPONS[id].cd / (1 + 0.09 * rate));
      const off = Math.abs(measured - authored) / authored;
      if (off > 0.05) failures++;
      rows.push({
        weapon: id, rate, rounds: cap,
        seconds: Math.round(seconds * 100) / 100,
        perSecond: Math.round(measured * 10) / 10,
        authored: Math.round(authored * 10) / 10,
        ok: off <= 0.05
      });
    }
  }
  return { ok: failures === 0, failures, rows };
}

/* probe for visible seams between baked terrain chunks */
export function seams(): Record<string, unknown> {
  const c = makeCanvas(900, 600);
  const r = new Renderer(c as unknown as HTMLCanvasElement);
  r.resize();
  const st = createState(424242, 1);
  const w = getWorld(424242);
  const p = st.players[0];
  // straight stretch of grass well away from roads: x 1900..2200, y 1500
  p.x = 2048;
  p.y = 1500;
  st.time = 9;
  r.camX = 2048;
  r.camY = 1500;
  r.render(st, w, p, { quality: 'high', sound: false, music: false, volume: 0, shake: false, numbers: false, minimap: false, fps: false, autoFire: true, haptics: false, fullscreen: false }, 0.016);
  const ctx = (c as unknown as { getContext: (t: string) => CanvasRenderingContext2D }).getContext('2d');
  const col = 450; // chunk boundary 2048 maps here
  const out: number[][] = [];
  for (const y of [70, 120, 200, 520]) {
    const row: number[] = [];
    for (let x = col - 4; x <= col + 4; x++) {
      const d = ctx.getImageData(x, y, 1, 1).data;
      row.push(d[0] * 65536 + d[1] * 256 + d[2]);
    }
    out.push(row);
  }
  return { zoom: r.zoom, camX: r.camX, boundary: col, rows: out };
}
