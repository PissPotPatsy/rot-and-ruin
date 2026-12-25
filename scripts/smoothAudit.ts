/* The smoothness pass of 2026-12-25 moved work around: the town and the ground
   are built in slices, blood is painted a splat per frame, and shadows are cast
   a faster way. None of it may change the game. Each check here compares the
   new way with doing it all at once. */

import { genWorld, nearbyObstacles, worldSteps } from '../src/sim/world';
import { cornersOf, isRotated } from '../src/sim/geom';
import { getAtlas } from '../src/render/atlas';
import { Lighting, trimmed, type Light } from '../src/render/light';
import { Terrain } from '../src/render/terrain';
import type { Decal, World } from '../src/sim/types';
import type { FeatureReport } from './featureAudit';
import { isDeepStrictEqual } from 'node:util';

/** The plain cast: this ray against every edge in reach. */
function plainReach(world: World, l: Light, a: number): number {
  const dx = Math.cos(a), dy = Math.sin(a);
  let best = l.r;
  const edge = (x3: number, y3: number, x4: number, y4: number): void => {
    const sx = x4 - x3, sy = y4 - y3;
    const den = dx * sy - dy * sx;
    if (Math.abs(den) < 1e-9) return;
    const t = ((x3 - l.x) * sy - (y3 - l.y) * sx) / den;
    const u = ((x3 - l.x) * dy - (y3 - l.y) * dx) / den;
    if (t > 0.6 && t < best && u >= 0 && u <= 1) best = t;
  };
  for (const i of nearbyObstacles(world, l.x, l.y, l.r + 60, [])) {
    const r = world.rects[i];
    if (!r) continue;
    const c = isRotated(r) ? cornersOf(r)
      : [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
    for (let k = 0; k < 4; k++) edge(c[k].x, c[k].y, c[(k + 1) % 4].x, c[(k + 1) % 4].y);
  }
  return best;
}

export function smoothCheck(fail: (m: string) => void, metrics: FeatureReport['metrics']): void {
  let seed = 7;
  const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // 1. a town built a house at a time, with another town built in the pauses
  const whole = genWorld(424242);
  const steps = worldSteps(424242);
  let pauses = 0;
  let sliced: World | null = null;
  while (!sliced) {
    const r = steps.next();
    if (r.done) sliced = r.value;
    else if (++pauses === 5) genWorld(99);
  }
  metrics.townSlices = pauses;
  if (pauses < 10) fail(`the town came in ${pauses} slices`);
  if (!isDeepStrictEqual(whole, sliced)) fail('a town built in slices differs from the same town built at once');

  // 2. shadows: every ray stops where the plain cast says
  const light = new Lighting();
  let rays = 0;
  let wrong = 0;
  let loose = 0;
  let before = 0;
  let after = 0;
  for (let i = 0; i < 240; i++) {
    const r = whole.rects[Math.floor(rnd() * whole.rects.length)];
    const l: Light = {
      x: i % 3 ? r.x + (rnd() * 1.4 - 0.2) * r.w : r.x + rnd() * r.w, y: i % 3 ? r.y + (rnd() * 1.4 - 0.2) * r.h : r.y,
      r: [138, 340, 820][i % 3], color: [255, 255, 255], intensity: 1
    };
    if (i % 2) {
      l.angle = (rnd() - 0.5) * 14;
      l.cone = 0.5;
    }
    const pts = light.visibilityPolygon(whole, l, 46);
    for (let k = 0; k < pts.length; k += 14) {
      const d = Math.hypot(pts[k] - l.x, pts[k + 1] - l.y);
      if (d < 0.01) continue;
      rays++;
      // the angle comes back through atan2, so corners may land on either side:
      // the plain cast is asked a hair to both sides too
      const a = Math.atan2(pts[k + 1] - l.y, pts[k] - l.x);
      if (![0, 1e-9, -1e-9].some((e) => Math.abs(plainReach(whole, l, a + e) - d) < 1e-3)) wrong++;
    }
    // the short outline: every cast point still lies on it
    const cut = trimmed(pts);
    before += pts.length;
    after += cut.length;
    for (let k = 0; k < pts.length; k += 2) {
      let near = Infinity;
      for (let m = 0; m < cut.length - 2; m += 2) {
        const ex = cut[m + 2] - cut[m], ey = cut[m + 3] - cut[m + 1];
        const len2 = ex * ex + ey * ey;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((pts[k] - cut[m]) * ex + (pts[k + 1] - cut[m + 1]) * ey) / len2)) : 0;
        near = Math.min(near, Math.hypot(cut[m] + ex * t - pts[k], cut[m + 1] + ey * t - pts[k + 1]));
      }
      if (near > 0.05) loose++;
    }
  }
  metrics.shadowRays = rays;
  metrics.outlineKept = Math.round((100 * after) / before) / 100;
  if (wrong > 0) fail(`${wrong} of ${rays} shadow rays stop in the wrong place`);
  if (loose > 0) fail(`${loose} outline points were trimmed off the shape`);
  const flat = trimmed([0, 0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0]);
  if (flat.length < 6) fail('a beam on one flat wall lost its shape');

  // 3. the ground: made ahead in slices and stained a splat per frame, against
  // the same ground made at once
  const view = { x0: 3400, y0: 3500, x1: 4000, y1: 3900 };
  const screen = document.createElement('canvas');
  screen.width = 600;
  screen.height = 400;
  const g = screen.getContext('2d')!;
  const atlas = getAtlas(g);
  const picture = (t: Terrain): Uint8ClampedArray => {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#000';
    g.fillRect(0, 0, 600, 400);
    g.translate(-view.x0, -view.y0);
    t.draw(g, whole, view);
    return g.getImageData(0, 0, 600, 400).data;
  };
  const same = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
    let n = 0;
    for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++;
    return n;
  };
  const once = new Terrain(atlas);
  const clean = picture(once);
  const ahead = new Terrain(atlas);
  ahead.stampsPerFrame = 1;
  let frames = 0;
  // the smallest budget there is: one slice per call
  const ready = (): number => (ahead as unknown as { chunks: Map<number, unknown> }).chunks.size;
  while (ready() < 12 && frames < 4000) {
    ahead.prepare(whole, view, 0);
    frames++;
  }
  metrics.groundSlices = frames;
  if (ready() < 12) fail(`only ${ready()} chunks were ready after ${frames} frames`);
  let off = same(clean, picture(ahead));
  if (off > 0) fail(`ground made in slices differs in ${off} pixels`);

  const blood: Decal[] = [];
  for (let i = 0; i < 30; i++) {
    blood.push({ x: view.x0 + 40 + rnd() * 520, y: view.y0 + 40 + rnd() * 320, r: 14 + rnd() * 20, rot: rnd() * 6, kind: 'blood', alpha: 0.8 } as Decal);
  }
  once.stampNewDecals(whole, blood);
  const stained = picture(once);
  if (same(clean, stained) < 2000) fail('the test blood did not show');
  let late = 0;
  do {
    ahead.stampNewDecals(whole, blood);
    late++;
  } while (late < 200 && (ahead as unknown as { wet: unknown[] }).wet.length > 0);
  metrics.bloodFrames = late;
  off = same(stained, picture(ahead));
  if (off > 0) fail(`blood painted over ${late} frames differs in ${off} pixels`);
  if (late < 5 || late > 40) fail(`a burst of 30 splats took ${late} frames`);

  // 4. blood that lands on ground still being made is not lost
  const early = new Terrain(atlas);
  early.stampsPerFrame = 1;
  for (let i = 0; i < 40; i++) early.prepare(whole, view, 0);
  for (let i = 0; i < 40; i++) {
    early.stampNewDecals(whole, blood);
    early.prepare(whole, view, 0);
  }
  const kept = same(clean, picture(early));
  if (kept < same(clean, stained) * 0.9) fail(`blood on unfinished ground was lost (${kept} pixels)`);
}
