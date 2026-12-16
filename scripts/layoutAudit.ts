/* Macro layout audit for the fixed town. Measured from the real roads,
   buildings, districts and the shipped top-down terrain render. The gate fails
   if the street network drifts back toward axis-aligned grid streets, if the
   blocks lose their variety, or if the town loses its range (main street,
   civic core, park, parking, industrial estate, rail, landmarks, dead ends). */
import { getWorld } from '../src/sim/state';
import { Renderer } from '../src/render/renderer';
import type { Road, WorldRect } from '../src/sim/types';
import { localSize } from '../src/sim/geom';
import { makeCanvas } from './headless';

export const LAYOUT_SEED = 424242;
const WANT_W = 7680;
const WANT_H = 7680;

type Pt = { x: number; y: number };
interface RSeg { a: Pt; b: Pt; w: number; roadId: number; road: Road; h: number; len: number; }

const norm = (a: number): number => ((a % 180) + 180) % 180;
const isStreet = (r: Road): boolean => r.kind !== 'rail' && r.kind !== 'path';
const cross = (o: Pt, a: Pt, b: Pt): number =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const pointSegDist = (p: Pt, a: Pt, b: Pt): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
};
const segmentsCross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean => {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = o(ax, ay, bx, by, cx, cy);
  const o2 = o(ax, ay, bx, by, dx, dy);
  const o3 = o(cx, cy, dx, dy, ax, ay);
  const o4 = o(cx, cy, dx, dy, bx, by);
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
};
const segRectDist = (ax: number, ay: number, bx: number, by: number, rx: number, ry: number, rw: number, rh: number): number => {
  const inside = (px: number, py: number): boolean => px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
  if (inside(ax, ay) || inside(bx, by)) return 0;
  if (segmentsCross(ax, ay, bx, by, rx, ry, rx + rw, ry)) return 0;
  if (segmentsCross(ax, ay, bx, by, rx + rw, ry, rx + rw, ry + rh)) return 0;
  if (segmentsCross(ax, ay, bx, by, rx + rw, ry + rh, rx, ry + rh)) return 0;
  if (segmentsCross(ax, ay, bx, by, rx, ry + rh, rx, ry)) return 0;
  const pointRect = (px: number, py: number): number => Math.hypot(Math.max(rx - px, 0, px - (rx + rw)), Math.max(ry - py, 0, py - (ry + rh)));
  let best = Math.min(pointRect(ax, ay), pointRect(bx, by));
  for (const [cx, cy] of [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]]) {
    best = Math.min(best, pointSegDist({ x: cx, y: cy }, { x: ax, y: ay }, { x: bx, y: by }));
  }
  return best;
};

function streetSegsOf(roads: readonly Road[]): RSeg[] {
  const out: RSeg[] = [];
  roads.forEach((road, roadId) => {
    if (!isStreet(road)) return;
    const pts = road.closed ? [...road.points, road.points[0]] : road.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 1) continue;
      out.push({ a, b, w: road.w, roadId, road, h: norm(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI), len });
    }
  });
  return out;
}

/** Render the whole town top-down with the shipped terrain renderer. */
export function renderTownMapCanvas(size = 1024) {
  const world = getWorld(LAYOUT_SEED);
  const canvas = makeCanvas(size, size);
  const renderer = new Renderer(canvas as unknown as HTMLCanvasElement);
  const ctx = renderer.ctx;
  const scale = size / Math.max(world.w, world.h);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = '#0d1210';
  ctx.fillRect(0, 0, world.w, world.h);
  renderer.terrain.draw(ctx, world, { x0: 0, y0: 0, x1: world.w, y1: world.h }, { roofs: true });
  // The survey looks down on real roofs: each house carries its own roof form,
  // colour and angle from the town's house data, drawn by the shipped renderer.
  return canvas;
}

const mean = (xs: number[]): number => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
const cv = (xs: number[]): number => {
  if (!xs.length) return 0;
  const m = mean(xs);
  return m === 0 ? 0 : Math.sqrt(mean(xs.map((v) => (v - m) ** 2))) / m;
};
const centroidOf = (rs: WorldRect[]): Pt => ({
  x: Math.round(mean(rs.map((r) => r.x + r.w / 2))),
  y: Math.round(mean(rs.map((r) => r.y + r.h / 2)))
});

export interface LayoutReport {
  ok: boolean;
  extent: string;
  streetRoads: number;
  streetSegments: number;
  streetLength: number;
  axisSegments: number;
  axisShare: number;
  nearAxisShare: number;
  nearAxisLengthShare: number;
  top2Share: number;
  angledShare: number;
  maxHeadingShare: number;
  distinctHeadings: number;
  curvedRoads: number;
  bentRoads: number;
  junctions: number;
  orthogonalJunctions: number;
  orthogonalJunctionShare: number;
  intersections: number;
  roadOverlaps: number;
  streetConnectivity: number;
  deadEnds: number;
  culDeSacs: number;
  deadEndShare: number;
  deadEndMinGap: number;
  deadEndsAt: Pt[];
  blocks: number;
  blockAreas: number[];
  blockAreaCV: number;
  largestBlockShare: number;
  rectangularBlocks: number;
  rectangularBlockShare: number;
  distinctBlockAreas: number;
  buildings: number;
  distinctFootprints: number;
  topFootprintShare: number;
  footprintAreaCV: number;
  distinctAspects: number;
  distinctHouseFootprints: number;
  mainStreetLength: number;
  landmarks: number;
  parkingLots: number;
  industrialCluster: number;
  industrialCentroid: Pt;
  parkCentroid: Pt;
  parkLabelDistance: number;
  railCentroid: Pt;
  commercialMain: number;
  civicCore: number;
  civicCentroid: Pt;
  houses: number;
  outerHouses: number;
  builtCoverageX: number;
  builtCoverageY: number;
  quadrantsWithBuildings: number;
  map: {
    greenShare: number;
    darkShare: number;
    waterShare: number;
    brightShare: number;
    mean: number;
    quadrantsGreen: number[];
  };
  failures: string[];
}

export function layoutAudit(): LayoutReport {
  const world = getWorld(LAYOUT_SEED);
  const roads = world.roads ?? [];
  const segs = streetSegsOf(roads);
  const streetRoads = roads.filter(isStreet);
  const totalStreetLength = segs.reduce((a, s) => a + s.len, 0);
  const streetLength = Math.round(totalStreetLength);

  /* ---- street direction variety ---- */
  const bins = new Map<number, number>();
  for (const s of segs) {
    const bin = Math.round(s.h / 5) * 5;
    bins.set(bin, (bins.get(bin) ?? 0) + 1);
  }
  const sorted = [...bins.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const maxHeadingShare = sorted[0] ? sorted[0][1] / segs.length : 1;
  const top2Share = sorted.length >= 2 ? (sorted[0][1] + sorted[1][1]) / segs.length : 1;
  const axisDist = (h: number): number => Math.min(h, Math.abs(h - 90), 180 - h);
  const axisSegments = segs.filter((s) => axisDist(s.h) < 2).length;
  const axisShare = segs.length ? axisSegments / segs.length : 1;
  // ±7.5° is wide enough to catch a grid with small jitter or short jogs.
  // Gate both the count share and the length-weighted share; a few long
  // near-axis arterials must not hide behind many short diagonal stubs.
  const nearAxis = segs.filter((s) => axisDist(s.h) <= 7.5);
  const nearAxisShare = segs.length ? nearAxis.length / segs.length : 1;
  const nearAxisLengthShare = totalStreetLength ? nearAxis.reduce((a, s) => a + s.len, 0) / totalStreetLength : 1;
  const angledShare = 1 - top2Share;
  const bends = (minHeadings: number): number => streetRoads.filter((r) => {
    const pts = r.closed ? [...r.points, r.points[0]] : r.points;
    if (pts.length - 1 < (minHeadings === 2 ? 2 : 3)) return false;
    const hs = new Set<number>();
    for (let i = 0; i < pts.length - 1; i++) {
      hs.add(Math.round(norm(Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x) * 180 / Math.PI) / 5) * 5);
    }
    return hs.size >= minHeadings;
  }).length;
  const bentRoads = bends(2);
  const curvedRoads = bends(3);

  /* ---- junctions and angles ---- */
  let junctions = 0;
  let orthogonalJunctions = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (segs[i].roadId === segs[j].roadId) continue;
      const d = Math.min(
        pointSegDist(segs[i].a, segs[j].a, segs[j].b),
        pointSegDist(segs[i].b, segs[j].a, segs[j].b),
        pointSegDist(segs[j].a, segs[i].a, segs[i].b),
        pointSegDist(segs[j].b, segs[i].a, segs[i].b)
      );
      // joined when carriageways meet, like townAudit
      const intersects = ((cross(segs[i].a, segs[i].b, segs[j].a) > 0) !== (cross(segs[i].a, segs[i].b, segs[j].b) > 0)) &&
        ((cross(segs[j].a, segs[j].b, segs[i].a) > 0) !== (cross(segs[j].a, segs[j].b, segs[i].b) > 0));
      const joined = intersects || d <= (segs[i].w + segs[j].w) / 2 + 1;
      if (!joined) continue;
      junctions++;
      let diff = Math.abs(segs[i].h - segs[j].h) % 180;
      if (diff > 90) diff = 180 - diff;
      if (Math.abs(diff - 90) <= 10) orthogonalJunctions++;
    }
  }
  const orthogonalJunctionShare = junctions ? orthogonalJunctions / junctions : 1;

  // proper crossings: two roads that cross in the middle (not just meet)
  let properCrossings = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (segs[i].roadId === segs[j].roadId) continue;
      const a = cross(segs[i].a, segs[i].b, segs[j].a);
      const b = cross(segs[i].a, segs[i].b, segs[j].b);
      const c = cross(segs[j].a, segs[j].b, segs[i].a);
      const d = cross(segs[j].a, segs[j].b, segs[i].b);
      if (((a > 0 && b < 0) || (a < 0 && b > 0)) && ((c > 0 && d < 0) || (c < 0 && d > 0))) properCrossings++;
    }
  }

  /* ---- connectivity ---- */
  const parent = segs.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const intersects = ((cross(segs[i].a, segs[i].b, segs[j].a) > 0) !== (cross(segs[i].a, segs[i].b, segs[j].b) > 0)) &&
        ((cross(segs[j].a, segs[j].b, segs[i].a) > 0) !== (cross(segs[j].a, segs[j].b, segs[i].b) > 0));
      const d = intersects ? 0 : Math.min(
        pointSegDist(segs[i].a, segs[j].a, segs[j].b),
        pointSegDist(segs[i].b, segs[j].a, segs[j].b),
        pointSegDist(segs[j].a, segs[i].a, segs[i].b),
        pointSegDist(segs[j].b, segs[i].a, segs[i].b)
      );
      if (d <= (segs[i].w + segs[j].w) / 2 + 1) {
        const ra = find(i); const rb = find(j);
        if (ra !== rb) parent[rb] = ra;
      }
    }
  }
  const comp = new Map<number, number>();
  for (let i = 0; i < segs.length; i++) comp.set(find(i), (comp.get(find(i)) ?? 0) + 1);
  const largest = Math.max(0, ...comp.values());
  const streetConnectivity = segs.length ? largest / segs.length : 0;

  /* ---- dead ends and cul-de-sacs ---- */
  const deadEndsAt: Pt[] = [];
  const deadRoadIds = new Set<number>();
  let deadEndMinGap = Infinity;
  streetRoads.forEach((r) => {
    if (r.closed) return;
    const idx = roads.indexOf(r);
    const ends = [r.points[0], r.points[r.points.length - 1]];
    ends.forEach((p, which) => {
      let joined = false;
      for (const s of segs) {
        if (s.roadId === idx) {
          // ignore only this road's own adjacent segment at this end
          const isStartAdj = which === 0 && s.a.x === p.x && s.a.y === p.y;
          const isEndAdj = which === 1 && s.b.x === p.x && s.b.y === p.y;
          if (isStartAdj || isEndAdj) continue;
        }
        if (pointSegDist(p, s.a, s.b) <= (r.w + s.w) / 2 + 1) { joined = true; break; }
      }
      if (!joined) {
        deadEndsAt.push({ x: Math.round(p.x), y: Math.round(p.y) });
        deadRoadIds.add(idx);
        // Clear gap from this dead-end cap to any other carriageway. A tiny
        // gap reads as a broken connection, not a deliberate court.
        for (const s of segs) {
          if (s.roadId === idx) continue;
          deadEndMinGap = Math.min(deadEndMinGap, pointSegDist(p, s.a, s.b) - (r.w + s.w) / 2);
        }
      }
    });
  });
  if (!Number.isFinite(deadEndMinGap)) deadEndMinGap = 0;
  deadEndMinGap = Math.round(deadEndMinGap);
  const endpoints = streetRoads.reduce((n, r) => n + (r.closed ? 0 : 2), 0);
  const deadEnds = deadEndsAt.length;
  const deadEndShare = endpoints ? deadEnds / endpoints : 0;
  // Short dead-end spurs (cul-de-sacs and courts), not long avenues that end at the square.
  const roadLength = (r: Road): number => {
    const pts = r.closed ? [...r.points, r.points[0]] : r.points;
    let len = 0;
    for (let i = 0; i < pts.length - 1; i++) len += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    return len;
  };
  const culDeSacs = [...deadRoadIds].filter((id) => roadLength(roads[id]) <= 900).length;

  /* ---- blocks: flood fill the non-road cells inside the ring ---- */
  const CELL = 32;
  const GW = Math.ceil(world.w / CELL);
  const GH = Math.ceil(world.h / CELL);
  const roadMask = new Uint8Array(GW * GH);
  for (let gy = 0; gy < GH; gy++) {
    for (let gx = 0; gx < GW; gx++) {
      const p = { x: (gx + 0.5) * CELL, y: (gy + 0.5) * CELL };
      for (const s of segs) {
        if (pointSegDist(p, s.a, s.b) <= s.w / 2) { roadMask[gy * GW + gx] = 1; break; }
      }
    }
  }
  const seen = new Uint8Array(GW * GH);
  const compsRaw: { cells: number; x0: number; y0: number; x1: number; y1: number; edge: boolean }[] = [];
  const nbr = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let i = 0; i < GW * GH; i++) {
    if (seen[i] || roadMask[i]) continue;
    const stack = [i];
    seen[i] = 1;
    let cells = 0; let x0 = GW; let y0 = GH; let x1 = 0; let y1 = 0; let edge = false;
    while (stack.length) {
      const q = stack.pop()!;
      const x = q % GW; const y = (q - x) / GW;
      cells++;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === GW - 1 || y === GH - 1) edge = true;
      for (const [dx, dy] of nbr) {
        const nx = x + dx; const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= GW || ny >= GH) continue;
        const ni = ny * GW + nx;
        if (seen[ni] || roadMask[ni]) continue;
        seen[ni] = 1; stack.push(ni);
      }
    }
    // 64 cells (65k px²) drops road-junction slivers that are not real blocks.
    if (!edge && cells >= 64) compsRaw.push({ cells, x0, y0, x1, y1, edge });
  }
  const blockAreas = compsRaw.map((c) => c.cells * CELL * CELL).sort((a, b) => b - a);
  const totalBlockArea = blockAreas.reduce((a, b) => a + b, 0);
  const blockAreaCV = cv(blockAreas);
  const largestBlockShare = totalBlockArea ? (blockAreas[0] ?? 0) / totalBlockArea : 1;
  const rectangularBlocks = compsRaw.filter((c) => c.cells / ((c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1)) >= 0.85).length;
  const rectangularBlockShare = compsRaw.length ? rectangularBlocks / compsRaw.length : 1;
  const distinctBlockAreas = new Set(blockAreas.map((a) => Math.round(a / 50000))).size;

  /* ---- plots ---- */
  const buildings = world.rects.filter((r) => r.kind === 'building');
  const houses = buildings.filter((b) => b.use === 'house');
  const dims = (b: WorldRect): { w: number; h: number } => localSize(b);
  const footprints = buildings.map((b) => { const d = dims(b); return `${d.w}x${d.h}`; });
  const fpCounts = new Map<string, number>();
  for (const f of footprints) fpCounts.set(f, (fpCounts.get(f) ?? 0) + 1);
  const topFootprintShare = Math.max(0, ...fpCounts.values()) / buildings.length;
  const footprintAreaCV = cv(buildings.map((b) => { const d = dims(b); return d.w * d.h; }));
  const aspects = new Set(buildings.map((b) => { const d = dims(b); return Math.round((Math.max(d.w, d.h) / Math.min(d.w, d.h)) * 100); }));
  const distinctHouseFootprints = new Set(houses.map((b) => { const d = dims(b); return `${d.w}x${d.h}`; })).size;
  const minX = Math.min(...buildings.map((b) => b.x));
  const minY = Math.min(...buildings.map((b) => b.y));
  const maxX = Math.max(...buildings.map((b) => b.x + b.w));
  const maxY = Math.max(...buildings.map((b) => b.y + b.h));
  const builtCoverageX = (maxX - minX) / world.w;
  const builtCoverageY = (maxY - minY) / world.h;
  const quadrants = new Set(buildings.map((b) => `${b.x + b.w / 2 < world.w / 2 ? 'w' : 'e'}${b.y + b.h / 2 < world.h / 2 ? 'n' : 's'}`));
  const quadrantsWithBuildings = quadrants.size;

  /* ---- districts and range ---- */
  const mainRoad = streetRoads.reduce((a, b) => (b.w > a.w ? b : a), streetRoads[0]);
  const mainSegs = streetSegsOf([mainRoad]);
  const mainStreetLength = Math.round(mainSegs.reduce((a, s) => a + s.len, 0));
  const labels = (world.labels ?? []).map((l) => l.text);
  const tagOf = (b: WorldRect): string => b.tag ?? '';
  const commercial = buildings.filter((b) => b.use === 'shop' || b.use === 'diner');
  const commercialMain = commercial.filter((b) =>
    mainSegs.some((s) => segRectDist(s.a.x, s.a.y, s.b.x, s.b.y, b.x, b.y, b.w, b.h) <= 300)).length;
  const landmarks = buildings.filter((b) => Boolean(b.landmark)).length;
  const parkingLots = world.rects.filter((r) => r.kind === 'parking').length;
  const warehouse = buildings.filter((b) => tagOf(b) === 'warehouse');
  const industrial = buildings.filter((b) => {
    if (tagOf(b) === 'warehouse') return true;
    if (tagOf(b) !== 'garage') return false;
    return warehouse.some((w) => Math.hypot(b.x + b.w / 2 - (w.x + w.w / 2), b.y + b.h / 2 - (w.y + w.h / 2)) <= 1500);
  });
  const industrialCentroid = centroidOf(industrial);
  const pond = (world.circles ?? []).find((c) => c.kind === 'pond');
  const parkFeatures = world.rects.filter((r) => r.kind === 'bandstand' || r.kind === 'playground');
  const parkCentroid = pond ? { x: Math.round(pond.x), y: Math.round(pond.y) } : { x: 0, y: 0 };
  const parkLabel = (world.labels ?? []).find((l) => l.text === 'RIVERSIDE PARK');
  const parkLabelDistance = parkLabel && pond
    ? Math.round(Math.hypot(parkLabel.x - pond.x, parkLabel.y - pond.y)) : 9999;
  // Street carriageways must not cut across parking, platforms, the plaza or
  // the running track; these are the surface-level layout defects the road
  // geometry can otherwise hide.
  const surfaceKinds = new Set(['parking', 'platform', 'plaza', 'track']);
  let roadOverlaps = 0;
  for (const s of segs) {
    for (const r of world.rects) {
      if (!surfaceKinds.has(r.kind ?? '')) continue;
      if (segRectDist(s.a.x, s.a.y, s.b.x, s.b.y, r.x, r.y, r.w, r.h) < s.w / 2) roadOverlaps++;
    }
  }
  const rail = roads.find((r) => r.kind === 'rail');
  const railPts = rail ? rail.points : [];
  const railMid = railPts.length ? railPts.reduce((a, p) => ({ x: a.x + p.x / railPts.length, y: a.y + p.y / railPts.length }), { x: 0, y: 0 }) : { x: 0, y: 0 };
  const railCentroid = { x: Math.round(railMid.x), y: Math.round(railMid.y) };
  // Civic buildings are found from their town labels, then matched to the
  // nearest building; labels sit 40-70px off the frontage, not on the rect.
  const civicNames = ['TOWN HALL', 'FIRE DEPT', 'CLINIC', 'PHARMACY', 'LIBRARY', 'POLICE', 'LINCOLN HIGH', 'MERCY GENERAL', 'BANK', 'POST OFFICE'];
  const rectPointDist = (p: Pt, b: WorldRect): number => Math.hypot(
    Math.max(b.x - p.x, 0, p.x - (b.x + b.w)), Math.max(b.y - p.y, 0, p.y - (b.y + b.h)));
  const civicSet = new Set<WorldRect>();
  for (const name of civicNames) {
    const lab = (world.labels ?? []).find((l) => l.text.includes(name));
    if (!lab) continue;
    let best: WorldRect | null = null; let bd = 500;
    for (const b of buildings) {
      const d = rectPointDist({ x: lab.x, y: lab.y }, b);
      if (d < bd) { bd = d; best = b; }
    }
    if (best) civicSet.add(best);
  }
  const civic = [...civicSet];
  const civicCore = civic.filter((b) =>
    Math.hypot(b.x + b.w / 2 - 3850, b.y + b.h / 2 - 3900) <= 2700).length;
  const civicCentroid = centroidOf(civic);
  const outerHouses = houses.filter((h) =>
    Math.hypot(h.x + h.w / 2 - world.w / 2, h.y + h.h / 2 - world.h / 2) >= 2000).length;

  /* ---- rendered top-down pixels ---- */
  const mapCanvas = renderTownMapCanvas(1024);
  const mctx = mapCanvas.getContext('2d')!;
  const img = mctx.getImageData(0, 0, 1024, 1024).data;
  let green = 0; let dark = 0; let water = 0; let bright = 0; let sum = 0;
  const qGreen = [0, 0, 0, 0]; const qAll = [0, 0, 0, 0];
  for (let y = 0; y < 1024; y++) {
    for (let x = 0; x < 1024; x++) {
      const i = (y * 1024 + x) * 4;
      const r = img[i]; const g = img[i + 1]; const b = img[i + 2];
      sum += r + g + b;
      const isGreen = g > r + 2 && g > b + 12 && g > 30;
      if (isGreen) green++;
      if (!isGreen && r < 55 && g < 60 && b < 65) dark++;
      // the pond reads dark teal (46,65,67): blue above red, near green
      if (b > r + 12 && b >= g - 2 && b > 35) water++;
      if (r + g + b > 480) bright++;
      const q = (x >= 512 ? 1 : 0) + (y >= 512 ? 2 : 0);
      qAll[q]++;
      if (isGreen) qGreen[q]++;
    }
  }
  const total = 1024 * 1024;
  const map = {
    greenShare: Number((green / total).toFixed(3)),
    darkShare: Number((dark / total).toFixed(3)),
    waterShare: Number((water / total).toFixed(4)),
    brightShare: Number((bright / total).toFixed(3)),
    mean: Math.round(sum / (total * 3) * 10) / 10,
    quadrantsGreen: qGreen.map((v, i) => Number((v / qAll[i]).toFixed(3)))
  };

  /* ---- gate ---- */
  const failures: string[] = [];
  const fail = (m: string): void => { failures.push(m); };
  if (world.w !== WANT_W || world.h !== WANT_H) fail(`extent ${world.w}x${world.h}`);
  if (streetRoads.length < 18) fail(`only ${streetRoads.length} street roads`);
  if (streetLength < 28000) fail(`street length only ${streetLength}`);
  if (axisShare > 0.48) fail(`axis-aligned street share ${(axisShare * 100).toFixed(1)}% (grid drift)`);
  if (nearAxisShare > 0.70) fail(`near-axis street segments ${(nearAxisShare * 100).toFixed(1)}% (grid drift)`);
  if (nearAxisLengthShare > 0.65) fail(`near-axis street length ${(nearAxisLengthShare * 100).toFixed(1)}% (grid drift)`);
  if (top2Share > 0.50) fail(`two headings are ${(top2Share * 100).toFixed(1)}% of streets (grid drift)`);
  if (angledShare < 0.50) fail(`angled street share only ${(angledShare * 100).toFixed(1)}%`);
  if (maxHeadingShare > 0.30) fail(`one heading is ${(maxHeadingShare * 100).toFixed(1)}% of streets`);
  if (bins.size < 14) fail(`only ${bins.size} distinct street headings`);
  if (curvedRoads < 4) fail(`only ${curvedRoads} curved roads`);
  if (bentRoads < 8) fail(`only ${bentRoads} bent or curved roads`);
  if (orthogonalJunctionShare > 0.72) fail(`orthogonal junctions ${(orthogonalJunctionShare * 100).toFixed(1)}% (grid drift)`);
  if (streetConnectivity < 0.99) fail(`street connectivity ${(streetConnectivity * 100).toFixed(1)}%`);
  if (deadEnds < 3) fail(`only ${deadEnds} dead ends`);
  if (deadEndShare > 0.40) fail(`dead ends are ${(deadEndShare * 100).toFixed(1)}% of endpoints`);
  if (deadEndMinGap < 60) fail(`a dead end stops ${deadEndMinGap}px from another road (near-miss)`);
  if (roadOverlaps > 0) fail(`street carriageway cuts parking/platform/plaza (${roadOverlaps} segments)`);
  if (culDeSacs < 2) fail(`only ${culDeSacs} cul-de-sac roads`);
  if (blockAreas.length < 6) fail(`only ${blockAreas.length} blocks`);
  if (blockAreaCV < 0.40) fail(`block area variety CV ${blockAreaCV.toFixed(2)}`);
  if (largestBlockShare > 0.35) fail(`one block is ${(largestBlockShare * 100).toFixed(1)}% of block area`);
  if (rectangularBlockShare > 0.55) fail(`${(rectangularBlockShare * 100).toFixed(1)}% of blocks are rectangular`);
  if (distinctBlockAreas < 5) fail(`only ${distinctBlockAreas} distinct block sizes`);
  if (buildings.length < 31) fail(`only ${buildings.length} buildings`);
  if (fpCounts.size < 16) fail(`only ${fpCounts.size} distinct building footprints`);
  if (topFootprintShare > 0.22) fail(`top footprint is ${(topFootprintShare * 100).toFixed(1)}% of buildings`);
  if (footprintAreaCV < 0.30) fail(`footprint area variety CV ${footprintAreaCV.toFixed(2)}`);
  if (aspects.size < 5) fail(`only ${aspects.size} distinct building aspects`);
  if (mainStreetLength < 6000) fail(`main street length only ${mainStreetLength}`);
  if (landmarks < 5) fail(`only ${landmarks} landmark buildings`);
  if (parkingLots < 3) fail(`only ${parkingLots} parking lots`);
  if (industrial.length < 3) fail(`industrial cluster only ${industrial.length} buildings`);
  if (!(industrialCentroid.x > 4500 && industrialCentroid.y > 5200)) fail(`industrial district not in the south-east (${industrialCentroid.x},${industrialCentroid.y})`);
  if (!(parkCentroid.x > 4400 && parkCentroid.y < 3000)) fail(`park not in the north-east (${parkCentroid.x},${parkCentroid.y})`);
  if (!(railCentroid.y > 6400)) fail(`rail not along the south edge (y ${railCentroid.y})`);
  if (!(pond && parkFeatures.length >= 2)) fail('park lacks pond/bandstand/playgrounds');
  if (parkLabelDistance > 900) fail(`RIVERSIDE PARK label is ${parkLabelDistance}px from the park pond`);
  if (commercialMain < 3) fail(`only ${commercialMain} commercial buildings on Main Street`);
  if (civicCore < 7) fail(`civic core only ${civicCore} buildings near the square`);
  if (!(labels.includes('TOWN HALL') && labels.includes('INDUSTRIAL PARK') && labels.includes('CEMETERY') && labels.includes('RIVERSIDE PARK'))) {
    fail('district labels missing');
  }
  if (houses.length < 30) fail(`only ${houses.length} houses (density floor 30)`);
  if (houses.length <= buildings.length - houses.length) fail('homes do not outnumber civic/industrial buildings');
  if (outerHouses < 24) fail(`only ${outerHouses} houses in the outer neighbourhoods`);
  if (distinctHouseFootprints < 22) fail(`only ${distinctHouseFootprints} distinct house footprints`);
  if (builtCoverageX < 0.65 || builtCoverageY < 0.65) fail(`building spread ${(builtCoverageX * 100).toFixed(0)}%x${(builtCoverageY * 100).toFixed(0)}%`);
  if (quadrantsWithBuildings < 4) fail(`buildings only in ${quadrantsWithBuildings} quadrants`);
  if (map.greenShare < 0.25) fail(`rendered map green only ${(map.greenShare * 100).toFixed(1)}%`);
  if (map.darkShare < 0.08) fail(`rendered map roads/dark only ${(map.darkShare * 100).toFixed(1)}%`);
  if (map.waterShare < 0.001) fail(`rendered map water only ${(map.waterShare * 100).toFixed(2)}%`);
  if (map.quadrantsGreen.some((g) => g < 0.15)) fail(`rendered map has a bare quadrant (${map.quadrantsGreen.join('/')})`);

  return {
    ok: failures.length === 0,
    extent: `${world.w}x${world.h}`,
    streetRoads: streetRoads.length,
    streetSegments: segs.length,
    streetLength,
    axisSegments,
    axisShare: Number(axisShare.toFixed(3)),
    nearAxisShare: Number(nearAxisShare.toFixed(3)),
    nearAxisLengthShare: Number(nearAxisLengthShare.toFixed(3)),
    top2Share: Number(top2Share.toFixed(3)),
    angledShare: Number(angledShare.toFixed(3)),
    maxHeadingShare: Number(maxHeadingShare.toFixed(3)),
    distinctHeadings: bins.size,
    curvedRoads,
    bentRoads,
    junctions,
    orthogonalJunctions,
    orthogonalJunctionShare: Number(orthogonalJunctionShare.toFixed(3)),
    intersections: properCrossings,
    roadOverlaps,
    streetConnectivity: Number(streetConnectivity.toFixed(3)),
    deadEnds,
    culDeSacs,
    deadEndShare: Number(deadEndShare.toFixed(3)),
    deadEndMinGap,
    deadEndsAt,
    blocks: blockAreas.length,
    blockAreas: blockAreas.map((a) => Math.round(a / 1000)),
    blockAreaCV: Number(blockAreaCV.toFixed(3)),
    largestBlockShare: Number(largestBlockShare.toFixed(3)),
    rectangularBlocks,
    rectangularBlockShare: Number(rectangularBlockShare.toFixed(3)),
    distinctBlockAreas,
    buildings: buildings.length,
    distinctFootprints: fpCounts.size,
    topFootprintShare: Number(topFootprintShare.toFixed(3)),
    footprintAreaCV: Number(footprintAreaCV.toFixed(3)),
    distinctAspects: aspects.size,
    distinctHouseFootprints,
    mainStreetLength,
    landmarks,
    parkingLots,
    industrialCluster: industrial.length,
    industrialCentroid,
    parkCentroid,
    parkLabelDistance,
    railCentroid,
    commercialMain,
    civicCore,
    civicCentroid,
    houses: houses.length,
    outerHouses,
    builtCoverageX: Number(builtCoverageX.toFixed(3)),
    builtCoverageY: Number(builtCoverageY.toFixed(3)),
    quadrantsWithBuildings,
    map,
    failures
  };
}
