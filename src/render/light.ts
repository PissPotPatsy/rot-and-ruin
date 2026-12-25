import { TAU } from '../core';
import type { World } from '../sim/types';
import { nearbyObstacles } from '../sim/world';
import { cornersOf, insideRect, isRotated, type FrameRect } from '../sim/geom';
import { CORRIDOR_FLOOR } from '../sim/hospital';

/* ============================================================
   lighting — a half-resolution darkness layer with real
   visibility polygons. Lamplight stops at walls; the flashlight
   carves a cone through the street; a soft moon ambient keeps
   the unlit world readable instead of pitch black.
   ============================================================ */

export interface Light {
  x: number;
  y: number;
  r: number;
  color: [number, number, number];
  intensity: number;
  angle?: number;
  cone?: number;
  soft?: number;
  /** ambient fill: no shadow casting, no hot core */
  ambient?: boolean;
  /** a lamp fixture: it must keep a pool when one is in reach of the camera */
  lamp?: boolean;
  /** a ceiling tube: its pool fills the room or corridor that owns it */
  ceiling?: boolean;
}

export interface Cam {
  x: number;
  y: number;
  zoom: number;
  dpr: number;
  vw: number;
  vh: number;
}

/** Rank a light for the cast slots: its reach, weighted by how close that
    reach is to the camera. A tube over your head outranks a street head down
    the road, so the fixture you see lit always lights the floor under it. */
function relevanceOf(l: Light, cx: number, cy: number): number {
  const dx = l.x - cx;
  const dy = l.y - cy;
  return (l.intensity * l.r) / (1 + Math.sqrt(dx * dx + dy * dy) / l.r);
}

const SEG_CACHE: number[] = [];
const ANG_CACHE: number[] = [];
/** The sorted fan being cast: its angles, their directions, the reach so far. */
let FAN = new Float64Array(0);
let FAN_X = new Float64Array(0);
let FAN_Y = new Float64Array(0);
let FAN_D = new Float64Array(0);
/** The visibility cast's own obstacle scratch; never shared with the sim. */
const NEAR_LIGHTS: number[] = [];
const MAX_LIGHTS = { low: 6, med: 10, high: 12 } as const;
/** Close high-quality views get extra slots so every room or corridor tube keeps its pool. */
const CLOSE_MAX_LIGHTS = 16;
/** Views wider than this many world px are establishing shots; keep them dark. */
const WIDE_VIEW_WIDTH = 1800;

interface Pool {
  poly: number[];
  walls: number[];
  direct: boolean;
}

const CEILING_ROOMS = new WeakMap<World, Map<string, number[]>>();

function roomPoly(q: FrameRect): number[] {
  const out: number[] = [];
  for (const p of cornersOf(q)) out.push(p.x, p.y);
  return out;
}

/** Polygon of the room or corridor that owns a ceiling tube. Returns null
    for open spaces with no room record, which keep the ray-cast pool. */
function ceilingRoomPoly(world: World, x: number, y: number): number[] | null {
  for (const b of world.rects) {
    if (!b.rooms) continue;
    if (isRotated(b)) {
      if (!insideRect(b, x, y, -4)) continue;
    } else if (x < b.x - 4 || x > b.x + b.w + 4 || y < b.y - 4 || y > b.y + b.h + 4) continue;
    for (const r of b.rooms) {
      if (insideRect(r, x, y, 0)) return roomPoly(r);
    }
  }
  const h = world.hospital;
  if (h) {
    for (const r of h.rooms) {
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return roomPoly(r);
    }
    // The ward corridor is the floor's lit spine. Its floor ends at the lift
    // shaft, but tubes near the lift still own the corridor polygon.
    const c = CORRIDOR_FLOOR;
    if (h.floor !== 0 && y > c.y && y < c.y + c.h &&
        x > c.x - 2 && x < c.x + c.w + 138) {
      return [c.x, c.y, c.x + c.w, c.y, c.x + c.w, c.y + c.h, c.x, c.y + c.h];
    }
  }
  return null;
}

function ceilingRoomCached(world: World, x: number, y: number): number[] | null {
  let cache = CEILING_ROOMS.get(world);
  if (!cache) {
    cache = new Map();
    CEILING_ROOMS.set(world, cache);
  }
  const key = `${Math.round(x * 10)},${Math.round(y * 10)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const poly = ceilingRoomPoly(world, x, y);
  if (poly) cache.set(key, poly);
  return poly;
}

/** Single owner of a ceiling tube's reach: culling, slot sorting, the
    darkness cut and the warm wash all use this value. */
export function ceilingPoolReach(world: World, x: number, y: number): number {
  const base = world.style === 'walkin' ? 320 : 258;
  const poly = ceilingRoomCached(world, x, y);
  if (!poly) return base;
  let far = 0;
  for (let p = 0; p < poly.length; p += 2) {
    const d = Math.hypot(poly[p] - x, poly[p + 1] - y);
    if (d > far) far = d;
  }
  // Let the tube's pool reach the far corners of its room. Long corridors are
  // covered by several tubes, so the cap keeps their pools an even band.
  return Math.max(base, Math.min(far * 1.12, base * 1.8));
}

function tracePool(g: CanvasRenderingContext2D, l: { x: number; y: number }, pts: number[], direct: boolean): void {
  if (direct) {
    g.moveTo(pts[0], pts[1]);
    for (let p = 2; p < pts.length; p += 2) g.lineTo(pts[p], pts[p + 1]);
  } else {
    g.moveTo(l.x, l.y);
    for (let p = 0; p < pts.length; p += 2) g.lineTo(pts[p], pts[p + 1]);
  }
}

/** Cast shapes of fixed lamps, per town. */
const LAMP_POLYS = new WeakMap<World, Map<string, number[]>>();

/** Recently cast shapes of moving lights kept for reuse. */
const STILL_KEEP = 8;

/** First index in the fan at or past an angle. */
function fanFrom(a: number, n: number): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (FAN[mid] < a) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Shorten rays `from`..`to` of the fan where one wall edge stops them. */
function castEdge(ox: number, oy: number, i: number, from: number, to: number): void {
  const wx = SEG_CACHE[i] - ox;
  const wy = SEG_CACHE[i + 1] - oy;
  const sx = SEG_CACHE[i + 2] - SEG_CACHE[i];
  const sy = SEG_CACHE[i + 3] - SEG_CACHE[i + 1];
  const reach = wx * sy - wy * sx;
  for (let k = from; k < to; k++) {
    const dx = FAN_X[k];
    const dy = FAN_Y[k];
    const den = dx * sy - dy * sx;
    if (Math.abs(den) < 1e-9) continue;
    const t = reach / den;
    if (t <= 0.6 || t >= FAN_D[k]) continue;
    const u = (wx * dy - wy * dx) / den;
    if (u < 0 || u > 1) continue;
    FAN_D[k] = t;
  }
}

/** Cast the whole fan. A wall edge only stops the rays between its two ends,
    so each edge visits those and no others. Testing every ray against every
    edge gave the same shape for about 8 ms of a slow phone's night frame. */
function castFan(ox: number, oy: number, max: number, n: number): void {
  if (n === 0) return;
  const first = FAN[0];
  const last = FAN[n - 1];
  for (let i = 0; i < SEG_CACHE.length; i += 4) {
    const ax = SEG_CACHE[i] - ox;
    const ay = SEG_CACHE[i + 1] - oy;
    const bx = SEG_CACHE[i + 2] - ox;
    const by = SEG_CACHE[i + 3] - oy;
    const sx = bx - ax;
    const sy = by - ay;
    const len2 = sx * sx + sy * sy;
    const k = len2 > 0 ? Math.max(0, Math.min(1, -(ax * sx + ay * sy) / len2)) : 0;
    const nx = ax + sx * k;
    const ny = ay + sy * k;
    const near2 = nx * nx + ny * ny;
    if (near2 > (max + 1) * (max + 1)) continue;   // the whole edge is out of reach
    if (near2 < 4) {
      // standing on the edge: its two ends say nothing useful about the angle
      castEdge(ox, oy, i, 0, n);
      continue;
    }
    const a = Math.atan2(ay, ax);
    let turn = Math.atan2(by, bx) - a;
    if (turn > Math.PI) turn -= TAU;
    else if (turn < -Math.PI) turn += TAU;
    // the slack is far wider than any rounding and far finer than a ray step
    let lo = Math.min(a, a + turn) - 1e-6;
    let hi = Math.max(a, a + turn) + 1e-6;
    const back = Math.ceil((hi - TAU - first) / TAU);
    lo -= back * TAU;
    hi -= back * TAU;
    for (; lo <= last; lo += TAU, hi += TAU) {
      if (hi >= first) castEdge(ox, oy, i, fanFrom(lo, n), fanFrom(hi, n));
    }
  }
}

/** How far, in world pixels, a trimmed outline may stray from the cast one. */
const TRIM = 0.01;

/** Drop the points that sit on the straight line between their neighbours:
    several rays land on every wall, and only its ends shape the light. The
    canvas gets a path a fraction as long, twice for every light. One walk
    along the outline: from the last kept point, every point passed narrows
    the directions that still run within TRIM of all of them. */
export function trimmed(pts: number[]): number[] {
  const n = pts.length;
  if (n <= 8) return pts;
  const out = [pts[0], pts[1]];
  let ax = pts[0];
  let ay = pts[1];
  let base = 0;      // the direction the slack is measured from
  let lo = -Infinity;
  let hi = Infinity;
  let far = 0;       // how far along that direction the outline has come
  for (let i = 2; i < n; i += 2) {
    let dx = pts[i] - ax;
    let dy = pts[i + 1] - ay;
    let d = Math.hypot(dx, dy);
    let turn = 0;
    if (far > 0) {
      turn = Math.atan2(dy, dx) - base;
      if (turn > Math.PI) turn -= TAU;
      else if (turn < -Math.PI) turn += TAU;
    }
    if (far > 0 && (d < far || turn < lo || turn > hi)) {
      // the line bends here: the point before this one is a real corner
      ax = pts[i - 2];
      ay = pts[i - 1];
      out.push(ax, ay);
      far = 0;
      dx = pts[i] - ax;
      dy = pts[i + 1] - ay;
      d = Math.hypot(dx, dy);
      turn = 0;
    }
    if (d < TRIM) continue;
    if (far === 0) {
      base = Math.atan2(dy, dx);
      lo = -Infinity;
      hi = Infinity;
    }
    const slack = Math.asin(Math.min(1, TRIM / d));
    lo = Math.max(lo, turn - slack);
    hi = Math.min(hi, turn + slack);
    far = d;
  }
  // a beam that meets one flat wall comes down to that wall's two ends, and an
  // outline needs three points to count as a shape
  if (out.length < 4) out.push((out[0] + pts[n - 2]) / 2, (out[1] + pts[n - 1]) / 2);
  out.push(pts[n - 2], pts[n - 1]);
  return out;
}

export class Lighting {
  private frame = 0;
  private stillWorld: World | null = null;
  private still: { x: number; y: number; r: number; angle: number; cone?: number; rays: number; walls: boolean; poly: number[]; used: number }[] = [];

  private layer: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private s = 0.5;
  private pools: Pool[] = [];
  private nearBuf: Light[] = [];

  constructor() {
    this.layer = document.createElement('canvas');
    this.g = this.layer.getContext('2d')!;
  }

  render(
    main: CanvasRenderingContext2D, cam: Cam, world: World,
    lights: Light[], darkness: number, quality: 'low' | 'med' | 'high',
    relevance = true
  ): void {
    const pxW = Math.max(2, Math.round(cam.vw * cam.dpr));
    const pxH = Math.max(2, Math.round(cam.vh * cam.dpr));
    this.s = quality === 'low' ? 0.4 : quality === 'med' ? 0.5 : 0.55;
    const lw = Math.max(2, Math.round(pxW * this.s));
    const lh = Math.max(2, Math.round(pxH * this.s));
    if (this.layer.width !== lw || this.layer.height !== lh) {
      this.layer.width = lw;
      this.layer.height = lh;
    }
    const g = this.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, lw, lh);
    if (darkness <= 0.01) return;

    const nightAlpha = 0.86 * Math.min(1, darkness * 1.08);
    g.fillStyle = `rgba(7,11,19,${nightAlpha.toFixed(3)})`;
    g.fillRect(0, 0, lw, lh);

    const scale = cam.zoom * cam.dpr * this.s;
    g.setTransform(scale, 0, 0, scale, pxW * this.s * 0.5, pxH * this.s * 0.5);
    g.translate(-cam.x, -cam.y);

    const halfW = cam.vw / cam.zoom / 2;
    const halfH = cam.vh / cam.zoom / 2;
    // one reusable list: a filter/sort/slice chain built three arrays a frame
    const near = this.nearBuf;
    near.length = 0;
    const left = cam.x - halfW;
    const right = cam.x + halfW;
    const top = cam.y - halfH;
    const bottom = cam.y + halfH;
    for (const l of lights) {
      if (l.x + l.r > left && l.x - l.r < right && l.y + l.r > top && l.y - l.r < bottom) near.push(l);
    }
    /* The slots go to the lights that matter most in this view. Reach alone
       let a street head down the road outrank the tube over your head: the
       fixture was lit while the floor under it stayed dark. Weight each light
       by how close its reach is to the camera, so a nearby lamp always casts
       the pool its fixture promises. The score is computed once per light;
       solving it inside the comparator cost the title screen milliseconds.
       The title backdrop has no survivor to light, so it keeps the cheap
       reach order and its old look. */
    if (relevance) {
      near.sort((a, b) => relevanceOf(b, cam.x, cam.y) - relevanceOf(a, cam.x, cam.y));
    } else {
      near.sort((a, b) => b.intensity * b.r - a.intensity * a.r);
    }
    const wideView = cam.vw / cam.zoom > WIDE_VIEW_WIDTH;
    const maxLights = quality === 'high' && !wideView ? CLOSE_MAX_LIGHTS : MAX_LIGHTS[quality];
    if (near.length > maxLights) {
      near.length = maxLights;
      // The nearest lit fixture must keep a pool even when a brighter torch,
      // flare or street head fills every slot: the room you stand in is lit
      // by the tube over your head, not by whichever lamp reached furthest.
      // The title backdrop has no survivor to light, so it skips this.
      if (relevance) {
        let pick: Light | null = null;
        let pickD = 320 * 320;
        for (const l of lights) {
          if (!l.lamp) continue;
          if (l.x + l.r < left || l.x - l.r > right || l.y + l.r < top || l.y - l.r > bottom) continue;
          const dx = l.x - cam.x;
          const dy = l.y - cam.y;
          const d = dx * dx + dy * dy;
          if (d < pickD) { pickD = d; pick = l; }
        }
        if (pick && !near.includes(pick)) near[maxLights - 1] = pick;
      }
    }

    this.frame++;
    // fewer rays on phones was measured and left out: wall corners, not rays,
    // make up most of a beam's cost, so 34 rays saved only about 5%
    const rays = quality === 'low' ? 24 : quality === 'med' ? 34 : 46;
    this.pools.length = 0;
    for (const l of near) {
      // A ceiling tube lights the room or corridor it hangs in. Its pool is
      // clipped to that room instead of ray-cast from a point: doorway gaps
      // and wall corners used to cast long black wedges across the floor.
      // Furniture does not shadow it, and walls still keep rooms separate.
      const wallOnly = !!l.ceiling && !l.ambient;
      const roomPoly = wallOnly ? ceilingRoomCached(world, l.x, l.y) : null;
      const poly = l.ambient ? [] : roomPoly ?? this.lampPolygon(world, l, rays, wallOnly);
      this.pools.push({ poly, walls: wallOnly ? poly : [], direct: !!roomPoly });
    }

    /* --- punch holes in the darkness --- */
    g.save();
    g.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < near.length; i++) {
      const l = near[i];
      const pool = this.pools[i];
      const a = Math.min(1, l.intensity);
      const reach = l.r;
      const grad = g.createRadialGradient(l.x, l.y, 0, l.x, l.y, reach);
      const soft = l.soft ?? 0.55;
      grad.addColorStop(0, `rgba(0,0,0,${a})`);
      grad.addColorStop(soft, `rgba(0,0,0,${a * 0.72})`);
      // the old 0.86 stop sat on the straight line from `soft` to the rim
      // (0.224a there against a stated 0.22a), so it was redundant. Dropping
      // it keeps the same ramp and saves some fill work.
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad;
      g.beginPath();
      if (l.ambient) {
        g.arc(l.x, l.y, l.r, 0, TAU);
      } else {
        tracePool(g, l, pool.poly, pool.direct);
      }
      g.closePath();
      g.fill();
      if (l.lamp) {
        // A chair or gurney in the fan once threw a hard black wedge across
        // the floor. Lift the darkness inside the wall-only pool: furniture
        // stops shadowing the floor, walls still stop the light.
        const walls = pool.walls;
        if (walls.length >= 6) {
          const fill = g.createRadialGradient(l.x, l.y, 0, l.x, l.y, reach * 1.15);
          fill.addColorStop(0, 'rgba(0,0,0,0.85)');
          fill.addColorStop(0.55, 'rgba(0,0,0,0.6)');
          fill.addColorStop(0.82, 'rgba(0,0,0,0.25)');
          fill.addColorStop(1, 'rgba(0,0,0,0)');
          g.fillStyle = fill;
          g.beginPath();
          tracePool(g, l, walls, pool.direct);
          g.closePath();
          g.fill();
        }
      }
    }
    g.restore();

    /* --- warm colour and bloom onto the scene --- */
    main.save();
    main.globalCompositeOperation = 'lighter';
    for (let i = 0; i < near.length; i++) {
      const l = near[i];
      if (l.ambient) continue;
      const pool = this.pools[i];
      if (pool.poly.length < 6) continue;
      const [r, gg, b] = l.color;
      const a = Math.min(0.5, l.intensity * 0.36);
      // Skia's two-stop ramp is about 40% cheaper to raster than three stops.
      // The old 0.45 stop made the inner glow a little stronger: this wash
      // matches it from ~0.43r out and is up to ~18% dimmer between 0.13r and
      // 0.43r, where the bloom core keeps the centre hot. Small lights keep
      // the old ramp because they have no core to cover that band.
      const hasBloom = l.r > 200;
      // Street heads sit a little below the ceiling wash: full warmth on the
      // road, without washing the night street brighter than its day budget.
      const wash = hasBloom ? a * (l.ceiling ? 0.78 : 0.55) : a;
      const reach = l.r;
      const grad = main.createRadialGradient(l.x, l.y, 0, l.x, l.y, reach);
      grad.addColorStop(0, `rgba(${r},${gg},${b},${wash})`);
      if (!hasBloom) grad.addColorStop(0.45, `rgba(${r},${gg},${b},${a * 0.42})`);
      grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
      // Ceiling lamps keep their wash inside the wall-only pool; street lamps
      // use their normal visibility fan so the warm halo stays.
      const washPoly = l.ceiling && !l.ambient ? pool.walls : pool.poly;
      if (washPoly.length < 6) continue;
      main.fillStyle = grad;
      main.beginPath();
      tracePool(main, l, washPoly, pool.direct);
      main.closePath();
      main.fill();

      // a lamp gets a hot core; carried lights do not
      if (hasBloom) {
        const core = (l.ceiling ? Math.min(l.r, 258) : Math.min(l.r, 340)) * 0.13;
        const coreGrad = main.createRadialGradient(l.x, l.y, 0, l.x, l.y, core);
        coreGrad.addColorStop(0, `rgba(${r},${gg},${b},${Math.min(0.5, a * 1.6)})`);
        coreGrad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
        main.fillStyle = coreGrad;
        main.beginPath();
        main.arc(l.x, l.y, core, 0, TAU);
        main.fill();
      }
    }
    main.restore();

    /* --- composite --- */
    main.save();
    main.setTransform(1, 0, 0, 1, 0, 0);
    // The layer is soft light at half resolution. Nearest sampling skips the
    // full-screen filter: the composite drops from about 5 ms to 2 ms. On the
    // soft gradients it differs from bilinear by at most 2/255; the real dense
    // frame changes 0.01% of pixels (max 20/255, at the flashlight cone edge).
    main.imageSmoothingEnabled = false;
    main.drawImage(this.layer, 0, 0, pxW, pxH);
    main.restore();
  }

  /** Exposed for the headless cone check: the exact polygon the beam uses.
      `wallsOnly` drops furniture and props from the cast, so a lamp's fill
      can soften a chair's shadow without shining through the room wall. */
  /** A fixed lamp's shadow shape depends only on the town and the lamp, so it
      is cast once and reused; anything that moves (the flashlight, a flare,
      a muzzle flash) is cast fresh every frame. */
  private lampPolygon(world: World, l: Light, rays: number, wallsOnly: boolean): number[] {
    if (!l.lamp || l.cone !== undefined) return this.stillPolygon(world, l, rays, wallsOnly);
    let cache = LAMP_POLYS.get(world);
    if (!cache) LAMP_POLYS.set(world, (cache = new Map()));
    const key = `${l.x}|${l.y}|${l.r}|${rays}|${wallsOnly ? 1 : 0}`;
    let poly = cache.get(key);
    if (!poly) {
      if (cache.size > 600) cache.clear();
      poly = trimmed(this.visibilityPolygon(world, l, rays, wallsOnly));
      cache.set(key, poly);
    }
    return poly;
  }

  /** Moving lights (the flashlight, a player's own glow) are cast again only
      when they move or turn: a survivor standing still keeps last frame's
      shape. Under a quarter pixel and a fifth of a degree counts as still. */
  private stillPolygon(world: World, l: Light, rays: number, wallsOnly: boolean): number[] {
    if (this.stillWorld !== world) {
      this.stillWorld = world;
      this.still.length = 0;
    }
    const angle = l.angle ?? 0;
    for (const c of this.still) {
      if (c.r === l.r && c.cone === l.cone && c.rays === rays && c.walls === wallsOnly &&
        Math.abs(c.x - l.x) < 0.25 && Math.abs(c.y - l.y) < 0.25 && Math.abs(c.angle - angle) < 0.0035) {
        c.used = this.frame;
        return c.poly;
      }
    }
    const poly = trimmed(this.visibilityPolygon(world, l, rays, wallsOnly));
    // keep the few most recently used shapes: two players' beams and glows
    if (this.still.length >= STILL_KEEP) {
      let old = 0;
      for (let i = 1; i < this.still.length; i++) if (this.still[i].used < this.still[old].used) old = i;
      this.still.splice(old, 1);
    }
    this.still.push({ x: l.x, y: l.y, r: l.r, angle, cone: l.cone, rays, walls: wallsOnly, poly, used: this.frame });
    return poly;
  }

  visibilityPolygon(world: World, l: Light, rays: number, wallsOnly = false): number[] {
    SEG_CACHE.length = 0;
    ANG_CACHE.length = 0;

    const near = nearbyObstacles(world, l.x, l.y, l.r + 60, NEAR_LIGHTS);
    for (const i of near) {
      if (i >= world.rects.length) continue;
      const r = world.rects[i];
      if (wallsOnly && r.kind !== 'wall' && r.kind !== 'pillar') continue;
      if (isRotated(r)) {
        const pts = cornersOf(r);
        for (let k = 0; k < 4; k++) {
          const a = pts[k], b = pts[(k + 1) % 4];
          SEG_CACHE.push(a.x, a.y, b.x, b.y);
        }
      } else {
        SEG_CACHE.push(
          r.x, r.y, r.x + r.w, r.y,
          r.x + r.w, r.y, r.x + r.w, r.y + r.h,
          r.x + r.w, r.y + r.h, r.x, r.y + r.h,
          r.x, r.y + r.h, r.x, r.y
        );
      }
    }

    const cone = l.cone !== undefined && l.cone < Math.PI * 1.9;
    const half = cone ? (l.cone as number) : 0;
    const center = l.angle ?? 0;
    const startA = cone ? center - half : 0;
    const span = cone ? half * 2 : TAU;

    for (let i = 0; i < rays; i++) ANG_CACHE.push(startA + (i / rays) * span);

    for (let i = 0; i < SEG_CACHE.length; i += 4) {
      const cx = SEG_CACHE[i];
      const cy = SEG_CACHE[i + 1];
      const dx = cx - l.x;
      const dy = cy - l.y;
      if (dx * dx + dy * dy > (l.r + 60) * (l.r + 60)) continue;
      const a = Math.atan2(dy, dx);
      // every corner goes into the fan's own continuous angle range: a cone
      // that crosses -PI/PI used to mix raw negative corners into the sorted
      // fan, which reversed the polygon and cut the flashlight beam out
      let rel = a - center;
      rel = ((rel + Math.PI) % TAU + TAU) % TAU - Math.PI;
      if (cone && Math.abs(rel) > half) continue;
      const unwrapped = cone ? center + rel : a < 0 ? a + TAU : a;
      ANG_CACHE.push(unwrapped - 0.0009, unwrapped, unwrapped + 0.0009);
    }

    const n = ANG_CACHE.length;
    if (FAN.length < n) {
      FAN = new Float64Array(n * 2);
      FAN_X = new Float64Array(n * 2);
      FAN_Y = new Float64Array(n * 2);
      FAN_D = new Float64Array(n * 2);
    }
    for (let i = 0; i < n; i++) FAN[i] = ANG_CACHE[i];
    // a typed array sorts by number without calling back for every pair
    FAN.subarray(0, n).sort();
    for (let i = 0; i < n; i++) {
      FAN_X[i] = Math.cos(FAN[i]);
      FAN_Y[i] = Math.sin(FAN[i]);
      FAN_D[i] = l.r;
    }
    castFan(l.x, l.y, l.r, n);
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(l.x + FAN_X[i] * FAN_D[i], l.y + FAN_Y[i] * FAN_D[i]);
    /* A full-circle fan runs from 0 to just short of 2π. Close it with the
       first point, or the last ray step stays outside the polygon and every
       lamp throws a thin black wedge along the start angle across the floor.
       A real cone keeps its open edge: the dark outside the beam is intended. */
    if (!cone && out.length >= 2) out.push(out[0], out[1]);
    return out;
  }
}
