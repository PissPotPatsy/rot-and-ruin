import { TAU, hash2, mulberry32 } from '../core';
import type { Decal, Road, World, WorldCircle, WorldRect } from '../sim/types';
import type { Atlas } from './atlas';
import {
  drawBuilding, drawBush, drawCar, drawContainer, drawFence, drawFountain, drawHospitalRect,
  drawJunk, drawPond, drawRock, drawTree, drawWallMarks, drawWatertower
} from './props';
import { drawHouseRoof } from './roofs';

/* ============================================================
   terrain — visible chunks are baked once into 512px canvases.
   The street keeps every crack between frames and costs one
   drawImage per chunk after that.
   ============================================================ */

const CHUNK = 512;
const MAX_CHUNKS = 34;
/** How far past the view the ground is made ready, in world pixels: about two
    seconds of sprinting. */
const AHEAD = 384;
/** Fixed shapes painted between two looks at the clock. */
const SLICE = 6;

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
// how far a shape can spill past its own box (shadows, outlines, canopies)
const BLEED = 48;

/* A bucket index over a town's props, rects and circles. A town never changes
   after it is generated, so the index is built once per world. A stain used
   to walk every prop, rect and tree in the town to repaint a 100px box; now it
   reads the few buckets under the box. Candidates come back in their original
   array order and still pass the exact `misses` test, so the paint order and
   the pixels are the same. */
const SHAPE_CELL = 256;
interface ShapeIndex {
  cols: number;
  props: Map<number, number[]>;
  rects: Map<number, number[]>;
  circles: Map<number, number[]>;
}
const SHAPE_INDEX = new WeakMap<World, ShapeIndex>();

function addBox(m: Map<number, number[]>, cols: number, i: number, x0: number, y0: number, x1: number, y1: number): void {
  const c0 = Math.max(0, Math.floor(x0 / SHAPE_CELL)), c1 = Math.max(0, Math.floor(x1 / SHAPE_CELL));
  const r0 = Math.max(0, Math.floor(y0 / SHAPE_CELL)), r1 = Math.max(0, Math.floor(y1 / SHAPE_CELL));
  for (let r = r0; r <= r1; r++) {
    for (let c = Math.min(c0, cols - 1); c <= Math.min(c1, cols - 1); c++) {
      const k = r * cols + c;
      let list = m.get(k);
      if (!list) m.set(k, (list = []));
      list.push(i);
    }
  }
}

function shapeIndex(world: World): ShapeIndex {
  let ix = SHAPE_INDEX.get(world);
  if (ix) return ix;
  const cols = Math.ceil(world.w / SHAPE_CELL) + 1;
  ix = { cols, props: new Map(), rects: new Map(), circles: new Map() };
  // each box is the widest `misses` can accept: the shape plus BLEED (and
  // the hospital canopy's extra reach), one pixel more for rounding
  const B = BLEED + 1;
  world.props.forEach((p, i) => addBox(ix!.props, cols, i, p.x - 64 - B, p.y - 64 - B, p.x + 64 + B, p.y + 64 + B));
  world.rects.forEach((r, i) => {
    const bleed = r.tag === 'hospital' ? 100 : 0;
    addBox(ix!.rects, cols, i, r.x - B, r.y - B, r.x + r.w + B, r.y + r.h + bleed + B);
  });
  world.circles.forEach((o, i) => addBox(ix!.circles, cols, i, o.x - o.r - B, o.y - o.r - B, o.x + o.r + B, o.y + o.r + B));
  SHAPE_INDEX.set(world, ix);
  return ix;
}

/** Indices in the buckets under a box, ascending and without repeats. */
function shapesIn(m: Map<number, number[]>, cols: number, x0: number, y0: number, x1: number, y1: number, out: number[]): number[] {
  out.length = 0;
  const c0 = Math.max(0, Math.floor(x0 / SHAPE_CELL)), c1 = Math.min(cols - 1, Math.max(0, Math.floor(x1 / SHAPE_CELL)));
  const r0 = Math.max(0, Math.floor(y0 / SHAPE_CELL)), r1 = Math.max(0, Math.floor(y1 / SHAPE_CELL));
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const list = m.get(r * cols + c);
      if (list) for (const i of list) out.push(i);
    }
  }
  out.sort((a, b) => a - b);
  let n = 0;
  for (let k = 0; k < out.length; k++) if (k === 0 || out[k] !== out[k - 1]) out[n++] = out[k];
  out.length = n;
  return out;
}

/** The seed of one chunk's ground scatter, shared by every chunk that paints it. */
function chunkSeed(cx: number, cy: number): number {
  return (Math.imul(cx + 7, 374761393) ^ Math.imul(cy + 3, 668265263)) >>> 0;
}


/** Farthest paint of a blood stamp: stretched main pool plus its satellites. */
function decalReach(r: number, smear: number): number {
  return r * (smear * 1.25 + 1.65);
}

/** Flat ground: people bleed on it. */
function isFloor(r: WorldRect): boolean {
  return r.kind === 'plaza' || r.kind === 'parking' || r.kind === 'path' || (r.kind === 'building' && !!r.interior);
}

/** Paint a shape, in its own turned local frame if it stands at an angle. */
function turned(g: CanvasRenderingContext2D, r: WorldRect, paint: (q: WorldRect) => void): void {
  if (!r.angle || r.rw === undefined || r.rh === undefined) {
    paint(r);
    return;
  }
  g.save();
  g.translate(r.x + r.w / 2, r.y + r.h / 2);
  g.rotate(r.angle);
  paint({
    ...r, x: -r.rw / 2, y: -r.rh / 2, w: r.rw, h: r.rh,
    angle: 0, rw: undefined, rh: undefined
  });
  g.restore();
}

interface Box { x0: number; y0: number; x1: number; y1: number }

/** World distance from a view to a chunk: 0 when any of it is inside. */
function chunkGap(key: number, v: Box): number {
  const x = (key % 4096) * CHUNK;
  const y = Math.floor(key / 4096) * CHUNK;
  return Math.max(v.x0 - x - CHUNK, x - v.x1, 0) + Math.max(v.y0 - y - CHUNK, y - v.y1, 0);
}

export class Terrain {
  // a numeric key: cx,cy are small, so one multiply beats a string per chunk
  private chunks = new Map<number, HTMLCanvasElement>();
  /** the chunk being made ahead of time, a slice per frame */
  private job: { key: number; canvas: HTMLCanvasElement; steps: Iterator<void>; world: World } | null = null;
  // blood is permanent paint on the street: each new decal is stamped into the
  // chunk image once, and replayed if that chunk is ever baked again
  private stamps = new Map<number, Decal[]>();
  private stampEntries = 0;
  private seenDecals = new WeakSet<object>();
  /** splats waiting for their place on a finished chunk */
  private wet: { d: Decal; key: number }[] = [];
  /** How many of them to paint in one frame. The game loop sets a small number;
      a still picture paints them all. */
  stampsPerFrame = Infinity;
  private lastDecal: Decal | null = null;

  constructor(private atlas: Atlas) {}

  /** Paint one chunk, pausing between pieces so that a caller with little time
      can carry on next frame. The result does not depend on the pauses. */
  private *bake(c: HTMLCanvasElement, world: World, cx: number, cy: number): Generator<void> {
    c.width = CHUNK;
    c.height = CHUNK;
    const g = c.getContext('2d')!;
    const ox = cx * CHUNK;
    const oy = cy * CHUNK;
    g.translate(-ox, -oy);
    const A = this.atlas;

    if (world.style === 'hospital') {
      this.bakeHospitalGround(g, ox, oy);
    } else if (world.style === 'walkin') {
      this.bakeWalkinGround(g, world, ox, oy);
    } else {
    // base ground
    g.fillStyle = A.patterns.grass!;
    g.fillRect(ox, oy, CHUNK, CHUNK);

    // dirt shoulders between blocks and roads
    const rand = mulberry32(chunkSeed(cx, cy));

    /* ---- roads ---- */
    this.drawRoads(g, world, ox, oy);

    /* ---- wet patches and dirt ----
       A patch reaches up to 70px past its centre, so one near a chunk edge
       spills into the neighbour. Each chunk used to draw only its own
       patches, which cut every spilling patch off in a straight line along
       the 512px grid: the street showed its seams as faint squares. Now a
       chunk paints its neighbours' patches too, from the same seeds. */
    for (let ny = -1; ny <= 1; ny++) {
      for (let nx = -1; nx <= 1; nx++) {
        const own = nx === 0 && ny === 0;
        const r2 = own ? rand : mulberry32(chunkSeed(cx + nx, cy + ny));
        this.paintPatches(g, r2, (cx + nx) * CHUNK, (cy + ny) * CHUNK, ox, oy);
      }
      yield;
    }

    /* ---- detail scatter: tufts, stones, litter, cracks ---- */
    const onRoad = (x: number, y: number): boolean => {
      if (world.roads?.length) {
        for (const r of world.roads) {
          const half = r.w / 2 + 32;
          for (let i = 0; i < r.points.length - 1; i++) {
            const a = r.points[i];
            const b = r.points[i + 1];
            if (segDist(x, y, a.x, a.y, b.x, b.y) < half) return true;
          }
          if (r.closed && r.points.length > 2) {
            const a = r.points[r.points.length - 1];
            const b = r.points[0];
            if (segDist(x, y, a.x, a.y, b.x, b.y) < half) return true;
          }
        }
        return false;
      }
      for (const r of world.roadsV) if (x > r.x - 32 && x < r.x + r.w + 32) return true;
      for (const r of world.roadsH) if (y > r.y - 32 && y < r.y + r.h + 32) return true;
      return false;
    };

    for (let i = 0; i < 520; i++) {
      if (i % 40 === 0) yield;
      const x = ox + hash2(cx * 977 + i, cy * 131, 11) * CHUNK;
      const y = oy + hash2(cx * 53 + i, cy * 911, 17) * CHUNK;
      const r = hash2(i, cx * 31 + cy, 5);
      if (onRoad(x, y)) {
        // road litter: grit, glass, cracks
        if (r < 0.5) {
          g.fillStyle = `rgba(${90 + r * 80 | 0},${94 + r * 70 | 0},${88 + r * 60 | 0},${0.10 + r * 0.16})`;
          g.fillRect(x, y, 1.2 + r * 2, 1.2 + r * 1.4);
        } else if (r < 0.72) {
          g.strokeStyle = `rgba(10,11,12,${0.25 + r * 0.3})`;
          g.lineWidth = 0.8 + r;
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x + (r - 0.5) * 26, y + (hash2(i, 3, 9) - 0.5) * 26);
          g.stroke();
        } else {
          g.fillStyle = `rgba(180,186,170,${0.05 + r * 0.07})`;
          g.fillRect(x, y, 2 + r * 3, 1 + r * 2);
        }
      } else {
        // grass: tufts and stones and dead leaves
        if (r < 0.72) {
          const h = 3 + r * 7;
          const lean = (hash2(i, 4, 13) - 0.5) * 7;
          g.strokeStyle = r < 0.35
            ? `rgba(${64 + r * 60 | 0},${82 + r * 50 | 0},${44 + r * 30 | 0},${0.4 + r * 0.3})`
            : `rgba(${40 + r * 30 | 0},${54 + r * 26 | 0},${30 + r * 14 | 0},${0.5 + r * 0.3})`;
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x + lean, y - h);
          g.stroke();
        } else if (r < 0.86) {
          g.fillStyle = `rgba(${96 + r * 40 | 0},${88 + r * 30 | 0},${70 + r * 20 | 0},${0.18 + r * 0.2})`;
          g.beginPath();
          g.ellipse(x, y, 2 + r * 3, 1.4 + r * 2, r * TAU, 0, TAU);
          g.fill();
        } else if (r < 0.94) {
          g.fillStyle = `rgba(${108 + r * 50 | 0},${76 + r * 30 | 0},${38 + r * 20 | 0},${0.24 + r * 0.2})`;
          g.beginPath();
          g.ellipse(x, y, 1.6 + r * 2, 0.9 + r, r * TAU, 0, TAU);
          g.fill();
        }
      }
    }

    /* ---- rubble around the chunk edges of a road ---- */
    for (let i = 0; i < 26; i++) {
      const x = ox + rand() * CHUNK;
      const y = oy + rand() * CHUNK;
      if (!onRoad(x, y)) continue;
      g.fillStyle = `rgba(${54 + rand() * 30 | 0},${52 + rand() * 26 | 0},${44 + rand() * 20 | 0},${0.3 + rand() * 0.3})`;
      g.beginPath();
      g.ellipse(x, y, 2 + rand() * 5, 1.4 + rand() * 3, rand() * TAU, 0, TAU);
      g.fill();
    }

    }

    yield;
    // blood soaks into the floor, so it goes under every wall, bed and car but
    // over the floor itself: painted before it, a room was clean again whenever
    // its ground was made a second time
    this.streetFloors(g, world, ox, oy, ox + CHUNK, oy + CHUNK);
    yield;
    const stamped = this.stamps.get(cy * 4096 + cx);
    const under = stamped ? stamped.slice() : [];
    for (const d of under) this.paintDecal(g, world, d, ox, oy, false);

    // the street itself, baked above the dirt and the stains
    yield* this.streetShapes(g, world, ox, oy, ox + CHUNK, oy + CHUNK);

    // blood that fell here while this chunk was still being made
    const now = this.stamps.get(cy * 4096 + cx);
    if (now) for (const d of now) if (!under.includes(d)) this.paintDecal(g, world, d, ox, oy);
  }

  /** The finished image of one chunk, made on the spot if it is not ready. */
  private chunk(world: World, key: number, view: Box): HTMLCanvasElement {
    const done = this.chunks.get(key);
    if (done) return done;
    const job = this.job && this.job.key === key && this.job.world === world ? this.job : this.begin(world, key);
    while (!job.steps.next().done) { /* it is on screen: finish it now */ }
    return this.keep(job, view);
  }

  private begin(world: World, key: number): NonNullable<Terrain['job']> {
    const canvas = document.createElement('canvas');
    return { key, canvas, world, steps: this.bake(canvas, world, key % 4096, Math.floor(key / 4096)) };
  }

  private keep(job: NonNullable<Terrain['job']>, view: Box): HTMLCanvasElement {
    this.chunks.set(job.key, job.canvas);
    if (this.job === job) this.job = null;
    // a fresh image already holds every splat on its list
    this.wet = this.wet.filter((w) => w.key !== job.key);
    if (this.chunks.size > MAX_CHUNKS) {
      // the farthest one goes. Dropping the oldest threw away ground that was
      // still on screen or about to be walked back to.
      let drop = job.key;
      let worst = -1;
      for (const k of this.chunks.keys()) {
        const d = chunkGap(k, view);
        if (d > worst) {
          worst = d;
          drop = k;
        }
      }
      if (drop !== job.key) this.chunks.delete(drop);
    }
    return job.canvas;
  }

  /** Get the ground just outside the view ready, for at most `ms` this frame.
      Baking a chunk when it scrolled into sight froze that one frame for about
      a tenth of a second on a slow phone. */
  prepare(world: World, view: Box, ms: number): void {
    const until = performance.now() + ms;
    do {
      if (this.job && (this.job.world !== world || this.chunks.has(this.job.key) || chunkGap(this.job.key, view) > AHEAD + CHUNK)) this.job = null;
      if (!this.job) {
        let next = -1;
        let near = Infinity;
        const cx1 = Math.floor(Math.min(world.w, view.x1 + AHEAD) / CHUNK);
        const cy1 = Math.floor(Math.min(world.h, view.y1 + AHEAD) / CHUNK);
        for (let cy = Math.max(0, Math.floor((view.y0 - AHEAD) / CHUNK)); cy <= cy1; cy++) {
          for (let cx = Math.max(0, Math.floor((view.x0 - AHEAD) / CHUNK)); cx <= cx1; cx++) {
            const key = cy * 4096 + cx;
            if (this.chunks.has(key)) continue;
            const d = chunkGap(key, view);
            if (d < near) {
              near = d;
              next = key;
            }
          }
        }
        if (next < 0) return;
        this.job = this.begin(world, next);
      }
      if (this.job.steps.next().done) {
        this.keep(this.job, view);
        return;   // the browser paints the finished image now: enough for one frame
      }
    } while (performance.now() < until);
  }

  /** One chunk's wet patches and dirt, drawn from its own seed. Consumes the
      generator exactly as the old inline loop did, so the owning chunk's
      later scatter is unchanged. Patches that cannot reach the chunk being
      baked (bx, by) are skipped after their draws are taken. */
  private paintPatches(
    g: CanvasRenderingContext2D, rand: () => number, px: number, py: number, bx: number, by: number
  ): void {
    const A = this.atlas;
    for (let i = 0; i < 14; i++) {
      const x = px + rand() * CHUNK;
      const y = py + rand() * CHUNK;
      const r = 18 + rand() * 52;
      const wet = rand() < 0.42;
      const alpha = wet ? 1 : 0.16 + rand() * 0.16;
      const ry = r * (0.35 + rand() * 0.45);
      const rot = rand() * TAU;
      if (x + r < bx || x - r > bx + CHUNK || y + r < by || y - r > by + CHUNK) continue;
      if (wet) {
        const grad = g.createRadialGradient(x, y, 0, x, y, r);
        grad.addColorStop(0, 'rgba(30,42,44,0.32)');
        grad.addColorStop(0.7, 'rgba(20,28,30,0.20)');
        grad.addColorStop(1, 'rgba(20,28,30,0)');
        g.fillStyle = grad;
      } else {
        g.fillStyle = A.patterns.dirt!;
        g.globalAlpha = alpha;
      }
      g.beginPath();
      g.ellipse(x, y, r, ry, rot, 0, TAU);
      g.fill();
      g.globalAlpha = 1;
    }
  }

  /** The town's roads are polylines: a bypass, radial avenues, a diagonal
      main street, lanes, a rail line and park paths. A thick round-joined
      stroke gives a real road with kerbs and a sidewalk on every bend. */
  private drawRoads(g: CanvasRenderingContext2D, world: World, ox: number, oy: number): void {
    const A = this.atlas;
    if (!world.roads?.length) {
      // old axis-aligned fallback, kept for a hand-built test world
      for (const r of world.roadsV) {
        g.fillStyle = A.patterns.asphalt!;
        g.fillRect(r.x, oy, r.w, CHUNK);
        g.fillStyle = A.patterns.concrete!;
        g.fillRect(r.x - 30, oy, 30, CHUNK);
        g.fillRect(r.x + r.w, oy, 30, CHUNK);
      }
      for (const r of world.roadsH) {
        g.fillStyle = A.patterns.asphalt!;
        g.fillRect(ox, r.y, CHUNK, r.h);
        g.fillStyle = A.patterns.concrete!;
        g.fillRect(ox, r.y - 30, CHUNK, 30);
        g.fillRect(ox, r.y + r.h, CHUNK, 30);
      }
      return;
    }
    // Lay every street down in passes: all sidewalks, all kerbs, all
    // carriageways, then all centre lines. If each street were drawn whole in
    // turn, the later road's kerb and sidewalk would paint across the road it
    // joins, so its end would look like it laps over that road.
    const streets: Road[] = [];
    const others: Road[] = [];
    for (const road of world.roads) {
      if (road.kind === 'rail' || road.kind === 'path') others.push(road);
      else streets.push(road);
    }
    g.lineJoin = 'round';
    g.lineCap = 'round';
    const passes: { style: string | CanvasPattern; pad: number }[] = [
      { style: A.patterns.concrete!, pad: 60 },
      { style: 'rgba(8,10,9,0.55)', pad: 8 },
      { style: A.patterns.asphalt!, pad: 0 }
    ];
    for (const pass of passes) {
      g.strokeStyle = pass.style;
      for (const road of streets) {
        g.lineWidth = road.w + pass.pad;
        this.strokeRoad(g, road);
      }
    }
    g.save();
    g.setLineDash([44, 40]);
    g.lineWidth = 5;
    g.strokeStyle = 'rgba(196,176,104,0.26)';
    for (const road of streets) this.strokeRoad(g, road);
    g.restore();
    for (const road of others) {
      if (road.kind === 'rail') {
        this.drawRail(g, road);
        continue;
      }
      g.strokeStyle = 'rgba(96,88,70,0.55)';
      g.lineWidth = road.w + 8;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      this.strokeRoad(g, road);
      g.strokeStyle = 'rgba(132,120,96,0.45)';
      g.lineWidth = road.w;
      this.strokeRoad(g, road);
    }
    // zebra crossings at the junctions
    for (const c of world.crossings ?? []) {
      g.save();
      g.translate(c.x, c.y);
      g.rotate(c.angle);
      g.fillStyle = 'rgba(214,212,190,0.30)';
      for (let i = -2; i <= 2; i++) g.fillRect(i * 18 - 4, -34, 8, 68);
      g.restore();
    }
  }

  private strokeRoad(g: CanvasRenderingContext2D, road: Road): void {
    g.beginPath();
    g.moveTo(road.points[0].x, road.points[0].y);
    for (let i = 1; i < road.points.length; i++) g.lineTo(road.points[i].x, road.points[i].y);
    if (road.closed) g.closePath();
    g.stroke();
  }

  private drawRail(g: CanvasRenderingContext2D, road: Road): void {
    g.strokeStyle = '#3a3730';
    g.lineWidth = road.w + 40;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    this.strokeRoad(g, road);
    g.strokeStyle = '#4a453a';
    g.lineWidth = road.w;
    this.strokeRoad(g, road);
    // sleepers
    for (let i = 0; i < road.points.length - 1; i++) {
      const a = road.points[i];
      const b = road.points[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const nx = -Math.sin(angle);
      const ny = Math.cos(angle);
      g.strokeStyle = 'rgba(28,24,20,0.65)';
      g.lineWidth = 6;
      for (let d = 0; d < len; d += 26) {
        const x = a.x + (b.x - a.x) * (d / len);
        const y = a.y + (b.y - a.y) * (d / len);
        g.beginPath();
        g.moveTo(x - nx * 34, y - ny * 34);
        g.lineTo(x + nx * 34, y + ny * 34);
        g.stroke();
      }
    }
    // two steel rails
    for (const off of [-22, 22]) {
      g.strokeStyle = 'rgba(150,156,150,0.55)';
      g.lineWidth = 4;
      g.beginPath();
      for (let i = 0; i < road.points.length; i++) {
        const a = road.points[i];
        const b = road.points[Math.min(i + 1, road.points.length - 1)];
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const nx = -Math.sin(angle);
        const ny = Math.cos(angle);
        const x = a.x + nx * off;
        const y = a.y + ny * off;
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
    }
  }

  draw(
    ctx: CanvasRenderingContext2D, world: World,
    view: { x0: number; y0: number; x1: number; y1: number },
    opts?: { roofs?: boolean }
  ): void {
    const cx0 = Math.floor(view.x0 / CHUNK);
    const cy0 = Math.floor(view.y0 / CHUNK);
    const cx1 = Math.floor(view.x1 / CHUNK);
    const cy1 = Math.floor(view.y1 / CHUNK);
    const scale = Math.abs(ctx.getTransform().a) || 1;
    const seam = 1 / scale;
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        if (cx < 0 || cy < 0) continue;
        if (cx * CHUNK > world.w || cy * CHUNK > world.h) continue;
        const c = this.chunk(world, cy * 4096 + cx, view);
        // blit only the slice the view can see; edge chunks are mostly off screen
        const ox = cx * CHUNK;
        const oy = cy * CHUNK;
        const sx = Math.max(0, view.x0 - ox);
        const sy = Math.max(0, view.y0 - oy);
        const sw = Math.min(CHUNK, view.x1 - ox) - sx;
        const sh = Math.min(CHUNK, view.y1 - oy) - sy;
        if (sw <= 0 || sh <= 0) continue;
        // At a fractional zoom a chunk's last column covers only part of a
        // screen pixel, the next chunk covers the rest, and the dark clear
        // colour bleeds through between them: a faint grid of seams. Stretch
        // each blit by one screen pixel so the next chunk lands on paint.
        ctx.drawImage(c, sx, sy, sw, sh, ox + sx, oy + sy, sw + seam, sh + seam);
      }
    }
    if (opts?.roofs) {
      for (const r of world.rects) {
        if (r.kind !== 'building' || r.use !== 'house' || !r.roofForm || !r.roofColor) continue;
        const pad = 72;
        if (r.x + r.w + pad < view.x0 || r.x - pad > view.x1 || r.y + r.h + pad < view.y0 || r.y - pad > view.y1) continue;
        drawHouseRoof(ctx, r);
      }
    }
  }

  /** An upper floor: boards in a home, carpet in an office, tile in a shop. */
  private bakeWalkinGround(g: CanvasRenderingContext2D, world: World, ox: number, oy: number): void {
    const type = world.walkin?.type ?? 'office';
    const rand = mulberry32((Math.imul(ox + 13, 2654435761) ^ Math.imul(oy + 5, 40503)) >>> 0);
    const wood = type === 'house' || type === 'diner';
    const concrete = type === 'warehouse' || type === 'clinic';
    g.fillStyle = wood ? '#3a2d24' : concrete ? '#3a3d38' : '#2f3430';
    g.fillRect(ox, oy, CHUNK, CHUNK);
    if (wood) {
      const PLANK = 26;
      for (let y = Math.floor(oy / PLANK) * PLANK; y < oy + CHUNK; y += PLANK) {
        const tone = 0.5 + hash2(y, 3, 7) * 0.35;
        g.fillStyle = `rgb(${58 + tone * 26 | 0},${43 + tone * 20 | 0},${31 + tone * 14 | 0})`;
        g.fillRect(ox, y, CHUNK, PLANK - 2);
        g.fillStyle = 'rgba(14,10,7,0.5)';
        g.fillRect(ox, y + PLANK - 2, CHUNK, 2);
        const seam = ox + ((y / PLANK) % 2 === 0 ? 90 : 210) + hash2(y, 9, 4) * 180;
        g.fillRect(seam, y, 2, PLANK - 2);
      }
    } else {
      const TILE = 56;
      for (let ty = Math.floor(oy / TILE) * TILE; ty < oy + CHUNK; ty += TILE) {
        for (let tx = Math.floor(ox / TILE) * TILE; tx < ox + CHUNK; tx += TILE) {
          const alt = ((tx / TILE + ty / TILE) | 0) % 2 === 0;
          g.fillStyle = concrete
            ? (alt ? '#40453f' : '#393e39')
            : (alt ? '#343a35' : '#2f3531');
          g.fillRect(tx, ty, TILE, TILE);
          g.fillStyle = 'rgba(12,16,14,0.28)';
          g.fillRect(tx, ty, TILE, 2);
          g.fillRect(tx, ty, 2, TILE);
        }
      }
    }
    for (let i = 0; i < 18; i++) {
      const x = ox + rand() * CHUNK;
      const y = oy + rand() * CHUNK;
      const r = 12 + rand() * 46;
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `rgba(10,14,12,${0.12 + rand() * 0.16})`);
      grad.addColorStop(1, 'rgba(10,14,12,0)');
      g.fillStyle = grad;
      g.beginPath();
      g.ellipse(x, y, r, r * (0.35 + rand() * 0.5), rand() * TAU, 0, TAU);
      g.fill();
    }
    for (let i = 0; i < 28; i++) {
      const x = ox + rand() * CHUNK;
      const y = oy + rand() * CHUNK;
      g.fillStyle = `rgba(190,192,176,${0.05 + rand() * 0.08})`;
      g.fillRect(x, y, 2 + rand() * 6, 1 + rand() * 3);
    }
  }

  /** A hospital floor: worn vinyl tiles, grout, old stains, dropped paper. */
  private bakeHospitalGround(g: CanvasRenderingContext2D, ox: number, oy: number): void {
    const rand = mulberry32((Math.imul(ox + 11, 2654435761) ^ Math.imul(oy + 7, 40503)) >>> 0);
    g.fillStyle = '#2b302d';
    g.fillRect(ox, oy, CHUNK, CHUNK);

    const TILE = 64;
    const tx0 = Math.floor(ox / TILE) * TILE;
    const ty0 = Math.floor(oy / TILE) * TILE;
    for (let ty = ty0; ty < oy + CHUNK; ty += TILE) {
      for (let tx = tx0; tx < ox + CHUNK; tx += TILE) {
        const alt = ((tx / TILE + ty / TILE) | 0) % 2 === 0;
        g.fillStyle = alt ? '#323835' : '#2e3431';
        g.fillRect(tx, ty, TILE, TILE);
        // scuffed tile corners
        g.fillStyle = `rgba(18,22,20,${0.10 + hash2(tx, ty, 3) * 0.12})`;
        g.fillRect(tx, ty, TILE, 2);
        g.fillRect(tx, ty, 2, TILE);
      }
    }

    // the corridor is polished and lighter under the ceiling tubes
    g.fillStyle = 'rgba(190,202,188,0.045)';
    g.fillRect(ox, 632, CHUNK, 196);

    // damp patches and drag marks
    for (let i = 0; i < 16; i++) {
      const x = ox + rand() * CHUNK;
      const y = oy + rand() * CHUNK;
      const r = 16 + rand() * 54;
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `rgba(12,20,18,${0.16 + rand() * 0.16})`);
      grad.addColorStop(1, 'rgba(12,20,18,0)');
      g.fillStyle = grad;
      g.beginPath();
      g.ellipse(x, y, r, r * (0.4 + rand() * 0.5), rand() * TAU, 0, TAU);
      g.fill();
    }
    for (let i = 0; i < 5; i++) {
      const x = ox + rand() * CHUNK;
      const y = oy + rand() * CHUNK;
      g.strokeStyle = `rgba(78,30,24,${0.10 + rand() * 0.12})`;
      g.lineWidth = 2 + rand() * 4;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (rand() - 0.5) * 90, y + (rand() - 0.5) * 40);
      g.stroke();
    }

    // dropped paper, gauze and glass
    for (let i = 0; i < 46; i++) {
      const x = ox + rand() * CHUNK;
      const y = oy + rand() * CHUNK;
      const r = rand();
      if (r < 0.55) {
        g.fillStyle = `rgba(196,198,182,${0.10 + r * 0.12})`;
        g.fillRect(x, y, 4 + r * 8, 3 + r * 4);
      } else if (r < 0.8) {
        g.fillStyle = `rgba(170,180,172,${0.16 + r * 0.12})`;
        g.fillRect(x, y, 1.5, 1.5);
      } else {
        g.fillStyle = `rgba(90,64,52,${0.14 + r * 0.1})`;
        g.fillRect(x, y, 3, 2);
      }
    }
  }

  /** Walk-in floors and paving first, before any decal or prop: a body and its
      blood must lie on the floor, not under it. The town square, the car parks
      and the garden paths used to be painted with the walls, so no blood ever
      showed on them. */
  private streetFloors(
    g: CanvasRenderingContext2D, world: World, x0: number, y0: number, x1: number, y1: number
  ): void {
    const ix = shapeIndex(world);
    for (const i of shapesIn(ix.rects, ix.cols, x0, y0, x1, y1, [])) {
      const r = world.rects[i];
      if (!isFloor(r)) continue;
      if (r.x + r.w + BLEED < x0 || r.x - BLEED > x1 || r.y + r.h + BLEED < y0 || r.y - BLEED > y1) continue;
      if (r.kind === 'building') drawBuilding(g, r);
      else turned(g, r, (q) => drawHospitalRect(g, q, world.style !== 'hospital'));
    }
  }

  /** Every fixed shape in a box of the world, in the order the street paints
      them: used to bake a chunk and to put the street back over a fresh stain.
      Buildings, foliage, cars and clutter never move, so they bake into the
      same image as the ground: a frame then costs one blit per chunk instead of
      several hundred path and fill calls. The floors are not part of it: they
      lie under the stains. */
  private *streetShapes(
    g: CanvasRenderingContext2D, world: World, x0: number, y0: number, x1: number, y1: number
  ): Generator<void> {
    // a shape is baked into every chunk it can reach, so a canopy or a roof
    // that straddles a boundary is complete across the two images
    const misses = (x: number, y: number, w: number, h: number): boolean =>
      x + w + BLEED < x0 || x - BLEED > x1 || y + h + BLEED < y0 || y - BLEED > y1;

    let done = 0;

    // bodies, blood and debris go down before the walls and furniture: a
    // corpse beside a wall must not paint its pool over the wall face
    const ix = shapeIndex(world);
    // a list of its own each time: another bake may run during a pause
    for (const i of shapesIn(ix.props, ix.cols, x0, y0, x1, y1, [])) {
      const p = world.props[i];
      // a rug is 120px wide and a body pool reaches past its centre
      if (misses(p.x - 64, p.y - 64, 128, 128)) continue;
      drawJunk(g, p);
      if (++done % SLICE === 0) yield;
    }

    const paintShape = (q: WorldRect): void => {
      if (q.kind === 'building') drawBuilding(g, q);
      else if (q.kind === 'container') drawContainer(g, q);
      else if (q.kind === 'fence') drawFence(g, q);
      else if (q.kind === 'car') drawCar(g, q);
      else drawHospitalRect(g, q, world.style !== 'hospital');
    };
    for (const ri of shapesIn(ix.rects, ix.cols, x0, y0, x1, y1, [])) {
      const r = world.rects[ri];
      // the hospital entrance reaches 78px into the ambulance lane, farther
      // than the normal shape bleed; keep the whole canopy in every chunk
      const bleed = r.tag === 'hospital' ? 100 : 0;
      if (misses(r.x, r.y, r.w, r.h + bleed)) continue;
      // the floor is already down; this pass adds walls and furniture
      if (isFloor(r)) continue;
      turned(g, r, paintShape);
      if (++done % SLICE === 0) yield;
    }

    const circles: WorldCircle[] = [];
    for (const ci of shapesIn(ix.circles, ix.cols, x0, y0, x1, y1, [])) {
      const o = world.circles[ci];
      if (misses(o.x - o.r, o.y - o.r, o.r * 2, o.r * 2)) continue;
      circles.push(o);
    }
    circles.sort((a, b) => a.y - b.y);
    for (const o of circles) {
      if (o.kind === 'tree') drawTree(g, o);
      else if (o.kind === 'bush') drawBush(g, o);
      else if (o.kind === 'rock') drawRock(g, o);
      else if (o.kind === 'fountain') drawFountain(g, o);
      else if (o.kind === 'pond') drawPond(g, o);
      else if (o.kind === 'watertower') drawWatertower(g, o);
      if (++done % SLICE === 0) yield;
    }

    // wall blood sits above the wall paint, so it reads at eye level
    if (world.wallMarks) drawWallMarks(g, world, x0, y0, x1, y1);
  }

  /** Stamp decals that appeared since the last frame into the chunk images. */
  stampNewDecals(world: World, decals: readonly Decal[]): void {
    const n = decals.length;
    if (n === 0) {
      this.lastDecal = null;
      this.wet.length = 0;
      return;
    }
    // Decals only append; the cap drops the oldest. If the one that was last is
    // still last, nothing is new, and a quiet frame walks zero decals instead
    // of up to 320 WeakSet lookups.
    const last = decals[n - 1];
    if (last === this.lastDecal) {
      if (this.wet.length > 0) this.paintWet(world);
      return;
    }
    let from = -1;
    if (this.lastDecal) {
      for (let i = n - 2; i >= 0; i--) {
        if (decals[i] === this.lastDecal) {
          from = i;
          break;
        }
      }
    }
    // the arrays keep references, so drop the ones the sim has already recycled
    if (this.stampEntries > n * 2 + 64) this.pruneStamps(decals);
    for (let di = from + 1; di < n; di++) {
      const d = decals[di];
      if (this.seenDecals.has(d)) continue;
      this.seenDecals.add(d);
      const smear = Math.max(1, d.smear ?? 1);
      // stretched main stamp plus its farthest satellite, so a seam never clips
      const reach = decalReach(d.r, smear);
      const cx0 = Math.max(0, Math.floor((d.x - reach) / CHUNK));
      const cy0 = Math.max(0, Math.floor((d.y - reach) / CHUNK));
      const cx1 = Math.floor((d.x + reach) / CHUNK);
      const cy1 = Math.floor((d.y + reach) / CHUNK);
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cy * 4096 + cx;
          const list = this.stamps.get(key);
          if (list) list.push(d);
          else this.stamps.set(key, [d]);
          this.stampEntries++;
          if (this.chunks.has(key)) this.wet.push({ d, key });
        }
      }
    }
    this.lastDecal = last;
    this.paintWet(world);
  }

  /** Put waiting blood on the ground. Each splat repaints the walls and cars it
      lies under, and a burst of kills used to do all of them in one frame. */
  private paintWet(world: World): void {
    // a long queue drains faster, so blood is never more than a blink late
    const n = Math.min(this.wet.length, Math.max(this.stampsPerFrame, Math.ceil(this.wet.length / 6)));
    for (let i = 0; i < n; i++) {
      const { d, key } = this.wet[i];
      const c = this.chunks.get(key);
      if (c) this.paintDecal(c.getContext('2d')!, world, d, (key % 4096) * CHUNK, Math.floor(key / 4096) * CHUNK);
    }
    this.wet.splice(0, n);
  }

  private pruneStamps(decals: readonly Decal[]): void {
    const live = new Set<Decal>(decals);
    let n = 0;
    for (const [key, list] of this.stamps) {
      const kept = list.filter(d => live.has(d));
      if (kept.length) { this.stamps.set(key, kept); n += kept.length; }
      else this.stamps.delete(key);
    }
    this.stampEntries = n;
  }

  private paintDecal(
    g: CanvasRenderingContext2D, world: World, d: Decal, ox: number, oy: number, redrawShapes = true
  ): void {
    const A = this.atlas;
    const img = d.kind === 'blood'
      ? A.blood[Math.floor(hash2(Math.floor(d.x * 10), Math.floor(d.y * 10), Math.floor(d.r * 7) + 13) * A.blood.length)]
      : d.kind === 'burn' ? A.scorch : A.acid;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.translate(-ox, -oy);                 // world space, like the bake
    g.globalAlpha = d.alpha;
    g.translate(d.x, d.y);
    g.rotate(d.rot);
    // a smear is the same sprite pulled out along its own x axis
    const smear = Math.max(1, d.smear ?? 1);
    const s = d.r / (img.width / 2);
    const sx = s * smear;
    const sy = s / Math.sqrt(smear);
    g.drawImage(img, -img.width * sx, -img.height * sy, img.width * sx * 2, img.height * sy * 2);
    // two or three smaller satellites break the repeat: a pool is a main
    // pool with thrown spray, not the same stamp over and over. Scorch and
    // acid are single marks; only blood throws satellites.
    if (d.kind === 'blood') {
      const seed = (Math.floor(d.x * 13) ^ Math.floor(d.y * 7)) >>> 0;
      const sats = 2 + (seed & 1);
      for (let k = 0; k < sats; k++) {
        const a = hash2(seed, k, 23) * TAU;
        const off = d.r * (0.9 + hash2(seed, k, 29) * 0.7);
        const s2 = 0.42 + hash2(seed, k, 31) * 0.22;
        g.save();
        g.translate(Math.cos(a) * off, Math.sin(a) * off * 0.7);
        g.rotate(a);
        g.globalAlpha = d.alpha * 0.6;
        g.drawImage(img, -img.width * sx * s2, -img.height * sy * s2,
          img.width * sx * s2 * 2, img.height * sy * s2 * 2);
        g.restore();
      }
    }
    g.globalAlpha = d.alpha;
    // blood lies under the street: put back whatever the stain landed on
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.translate(-ox, -oy);
    g.globalAlpha = 1;
    if (redrawShapes) {
      // a satellite can sit past 1.6r: redraw the street under all of it
      const reach = decalReach(d.r, smear);
      const pad = reach * 0.45 + 4;
      g.beginPath();
      g.rect(d.x - reach - pad, d.y - reach - pad, (reach + pad) * 2, (reach + pad) * 2);
      g.clip();
      const shapes = this.streetShapes(g, world, d.x - reach - pad, d.y - reach - pad, d.x + reach + pad, d.y + reach + pad);
      while (!shapes.next().done) { /* all of it, now */ }
    }
    g.restore();
  }

  /** Drop baked chunks (used when the world seed changes). */
  reset(): void {
    this.chunks.clear();
    this.job = null;
    this.wet.length = 0;
    this.stamps.clear();
    this.stampEntries = 0;
    this.seenDecals = new WeakSet<object>();
    this.lastDecal = null;
  }
}
