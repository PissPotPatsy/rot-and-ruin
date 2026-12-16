/* Fixed-town audit. The map must be a large town, not an axis-aligned lattice:
   this measures the actual street network, the amenities and the building
   fabric, and fails the build when any of them regress. frame.townCheck wires
   it into `npm test`; it is the reproducible evidence the mission asks for. */
import { getWorld } from '../src/sim/state';
import type { Road, WorldRect } from '../src/sim/types';
import { cornersOf, frameGap, frameSegDist, framesOverlap, insideRect, isRotated, localSize } from '../src/sim/geom';
import { PLAYER_R } from '../src/sim/config';
import { blocked } from '../src/sim/world';

type Pt = { x: number; y: number };
interface Seg {
  a: Pt;
  b: Pt;
  h: number;
  w: number;
  street: boolean;
  roadId: number;
}

const SEED = 424242;
const WANT_W = 7680;
const WANT_H = 7680;
const isStreet = (r: Road): boolean => r.kind !== 'rail' && r.kind !== 'path';
const norm = (a: number): number => ((a % 180) + 180) % 180;
const cross = (o: Pt, a: Pt, b: Pt): number =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const intersects = (a: Pt, b: Pt, c: Pt, d: Pt): boolean => {
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};
const pointSegDist = (p: Pt, a: Pt, b: Pt): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
};
const segSegDist = (s1: Seg, s2: Seg): number => {
  if (intersects(s1.a, s1.b, s2.a, s2.b)) return 0;
  return Math.min(
    pointSegDist(s1.a, s2.a, s2.b),
    pointSegDist(s1.b, s2.a, s2.b),
    pointSegDist(s2.a, s1.a, s1.b),
    pointSegDist(s2.b, s1.a, s1.b)
  );
};
const segRectDist = (s: Seg, r: WorldRect): number =>
  frameSegDist(r, s.a.x, s.a.y, s.b.x, s.b.y);
const rectOverlap = (a: WorldRect, b: WorldRect): boolean => framesOverlap(a, b, 0);

export interface TownReport {
  ok: boolean;
  seed: number;
  extent: string;
  roads: number;
  streetRoads: number;
  streetSegments: number;
  crossings: number;
  intersections: number;
  junctions: number;
  headings: [number, number][];
  maxHeadingShare: number;
  top2Share: number;
  angledShare: number;
  distinctHeadings: number;
  curvedRoads: number;
  bentRoads: number;
  horizontalOffsets: number[];
  horizontalGaps: number[];
  verticalOffsets: number[];
  verticalGaps: number[];
  pitchRatio: number;
  streetConnectivity: number;
  buildings: number;
  interiors: number;
  houses: number;
  enterableHouses: number;
  houseFootprints: string[];
  distinctHouseFootprints: number;
  houseWidthSpread: number;
  houseDepthSpread: number;
  narrowestHouseWidth: number;
  narrowHouseDepth: number;
  wideHouseWidth: number;
  wideHouseDepth: number;
  rotatedLots: number;
  frontPathHouses: number;
  distinctHouseWidths: number;
  distinctHouseDepths: number;
  roofForms: string[];
  roofColors: number;
  angledHouses: number;
  cornerAngledHouses: number;
  houseSetbackSpread: number;
  distinctHouseSetbacks: number;
  rowGreens: number;
  shops: number;
  shopsWithStock: number;
  mainStreetShops: number;
  mainStreetStocked: number;
  loopFrontage: number;
  shopAwnings: number;
  shopSigns: number;
  rowParking: number;
  houseDetails: number;
  clinic: number;
  rooms: number;
  roomStyles: Record<string, number>;
  uses: string[];
  tags: string[];
  amenities: Record<string, boolean>;
  missingAmenities: string[];
  failures: string[];
}

/** Measures the fixed town and returns the evidence plus a pass/fail result. */
export function townAudit(): TownReport {
  const world = getWorld(SEED);
  const roads = world.roads ?? [];
  const crossings = world.crossings ?? [];
  const segs: Seg[] = [];
  roads.forEach((r, roadId) => {
    const pts = r.closed ? [...r.points, r.points[0]] : r.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const h = norm((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI);
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1) continue;
      segs.push({ a, b, h, w: r.w, street: isStreet(r), roadId });
    }
  });
  const streetSegs = segs.filter((s) => s.street);
  const bins = new Map<number, number>();
  for (const s of streetSegs) {
    const bin = Math.round(s.h / 5) * 5;
    bins.set(bin, (bins.get(bin) ?? 0) + 1);
  }
  const sortedBins = [...bins.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const maxHeadingShare = sortedBins[0] ? sortedBins[0][1] / streetSegs.length : 1;
  const top2Share = sortedBins.length >= 2
    ? (sortedBins[0][1] + sortedBins[1][1]) / streetSegs.length
    : 1;
  const angledShare = 1 - top2Share;
  const isHorizontal = (h: number): boolean => h < 2 || h > 178;
  const isVertical = (h: number): boolean => Math.abs(h - 90) < 2;
  const uniqSorted = (nums: number[]): number[] =>
    [...new Set(nums.map((n) => Math.round(n)))].sort((a, b) => a - b);
  const gaps = (nums: number[]): number[] => nums.slice(1).map((n, i) => n - nums[i]);
  const horizontalOffsets = uniqSorted(streetSegs.filter((s) => isHorizontal(s.h))
    .map((s) => (s.a.y + s.b.y) / 2));
  const verticalOffsets = uniqSorted(streetSegs.filter((s) => isVertical(s.h))
    .map((s) => (s.a.x + s.b.x) / 2));
  const horizontalGaps = gaps(horizontalOffsets);
  const verticalGaps = gaps(verticalOffsets);
  const allGaps = [...horizontalGaps, ...verticalGaps].filter((g) => g > 0);
  const pitchRatio = allGaps.length
    ? Math.max(...allGaps) / Math.min(...allGaps)
    : 1;
  const bentRoads = roads.filter((r) => {
    if (!isStreet(r)) return false;
    const pts = r.closed ? [...r.points, r.points[0]] : r.points;
    if (pts.length - 1 < 2) return false;
    const hs = new Set<number>();
    for (let i = 0; i < pts.length - 1; i++) {
      const h = norm((Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x) * 180) / Math.PI);
      hs.add(Math.round(h / 5) * 5);
    }
    return hs.size >= 2;
  }).length;
  const curvedRoads = roads.filter((r) => {
    if (!isStreet(r)) return false;
    const pts = r.closed ? [...r.points, r.points[0]] : r.points;
    if (pts.length - 1 < 3) return false;
    const hs = new Set<number>();
    for (let i = 0; i < pts.length - 1; i++) {
      const h = norm((Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x) * 180) / Math.PI);
      hs.add(Math.round(h / 5) * 5);
    }
    return hs.size >= 3;
  }).length;
  let intersections = 0;
  for (let i = 0; i < streetSegs.length; i++) {
    for (let j = i + 1; j < streetSegs.length; j++) {
      if (intersects(streetSegs[i].a, streetSegs[i].b, streetSegs[j].a, streetSegs[j].b)) {
        intersections++;
      }
    }
  }
  // Street surfaces count as joined when their carriageways meet, so a short
  // entry that starts just inside a wide road is connected, as it is on the map.
  const parent = streetSegs.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  let junctions = 0;
  for (let i = 0; i < streetSegs.length; i++) {
    for (let j = i + 1; j < streetSegs.length; j++) {
      const joined = segSegDist(streetSegs[i], streetSegs[j]) <=
        (streetSegs[i].w + streetSegs[j].w) / 2 + 1;
      if (!joined) continue;
      union(i, j);
      if (streetSegs[i].roadId !== streetSegs[j].roadId) junctions++;
    }
  }
  const comp = new Map<number, number>();
  for (let i = 0; i < streetSegs.length; i++) {
    const r = find(i);
    comp.set(r, (comp.get(r) ?? 0) + 1);
  }
  const largest = Math.max(0, ...comp.values());
  const streetConnectivity = streetSegs.length ? largest / streetSegs.length : 0;

  const buildings = world.rects.filter((r) => r.kind === 'building');
  const interiors = buildings.filter((b) => b.interior);
  const houses = buildings.filter((b) => b.use === 'house');
  const enterableHouses = houses.filter((b) => b.interior);
  const shops = buildings.filter((b) => b.use === 'shop');
  const rooms = buildings.flatMap((b) => b.rooms ?? []);
  const roomStyles: Record<string, number> = {};
  for (const r of rooms) roomStyles[r.style] = (roomStyles[r.style] ?? 0) + 1;
  const labels = (world.labels ?? []).map((l) => l.text).join(' | ');
  const tagSet = new Set(buildings.map((b) => b.tag).filter(Boolean));
  const uses = [...new Set(buildings.map((b) => b.use).filter((u): u is string => Boolean(u)))].sort();
  const tags = [...tagSet].filter((t): t is string => Boolean(t)).sort();
  const circles = world.circles ?? [];
  const rectKinds = (kind: string): number => world.rects.filter((r) => r.kind === kind).length;
  // Main Street is the widest carriageway in the fixed town.
  const mainRoad = roads.filter(isStreet).reduce((a, b) => (b.w > a.w ? b : a), roads[0]);
  const mainSegs = segs.filter((s) => s.street && s.w === mainRoad.w);
  // Main Street's commercial frontage: a stocked diner is a high-street unit,
  // not a closed shell, so it counts beside the shops.
  const commercial = buildings.filter((b) => b.use === 'shop' || b.use === 'diner');
  const mainShops = commercial.filter((b) =>
    mainSegs.some((s) => segRectDist(s, b) <= 300)).length;
  const mainStocked = commercial.filter((b) =>
    mainSegs.some((s) => segRectDist(s, b) <= 300) &&
    (b.rooms ?? []).some((r) => r.style === 'stock')).length;
  const shopsWithStock = shops.filter((b) =>
    (b.rooms ?? []).some((r) => r.style === 'stock')).length;
  const frontageRoads = roads.filter((r) =>
    r.id === 'residential-loop' || r.id === 'residential-loop-north' ||
    r.id === 'residential-loop-south' || r.id === 'residential-cul-de-sac' ||
    r.id === 'cul-de-sac' || r.id === 'east-terrace' || r.id === 'west-terrace' ||
    r.id === 'west-mews' || r.id === 'south-terrace' || r.id === 'north-bypass-lane' ||
    r.id === 'north-west-link' || r.id === 'north-east-link' ||
    r.id === 'west-court' || r.id === 'south-west-court' || r.id === 'main-cul-de-sac');
  const frontageSegs = segs.filter((s) => frontageRoads.includes(roads[s.roadId]));
  const loopFrontage = buildings.filter((b) => b.interior &&
    frontageSegs.some((s) => segRectDist(s, b) <= 160)).length;
  const shopAwnings = world.rects.filter((r) => r.kind === 'marquee' &&
    commercial.some((b) => r.x < b.x + b.w + 80 && r.x + r.w > b.x - 80 &&
      r.y < b.y + b.h + 80 && r.y + r.h > b.y - 80)).length;
  const shopSigns = (world.props ?? []).filter((p) => p.kind === 'sign' &&
    mainShops > 0 && commercial.some((b) =>
      p.x > b.x - 120 && p.x < b.x + b.w + 120 &&
      p.y > b.y - 120 && p.y < b.y + b.h + 120)).length;
  const rowParking = world.rects.filter((r) => r.kind === 'parking' &&
    shops.some((b) => r.x < b.x + b.w + 500 && r.x + r.w > b.x - 500 &&
      r.y < b.y + b.h + 500 && r.y + r.h > b.y - 500)).length;
  // A real yard is passable garden/yard ground with area, set off from the
  // next house. A planter beside the front door no longer counts.
  const gapTo = (g: WorldRect, o: WorldRect): number => frameGap(g, o);
  // Housing variety: real footprint proportions, true roof data on every home,
  // mixed roof shapes/colours between neighbours, angled corner lots, and
  // house-scale row-break greens that stay clear of every building and road.
  const houseWidths = houses.map((h) => localSize(h).w);
  const houseDepths = houses.map((h) => localSize(h).h);
  const houseWidthSpread = Math.max(...houseWidths) / Math.min(...houseWidths);
  const houseDepthSpread = Math.max(...houseDepths) / Math.min(...houseDepths);
  const distinctHouseWidths = new Set(houseWidths).size;
  const distinctHouseDepths = new Set(houseDepths).size;
  const missingRoof = houses.filter((h) => !h.roofForm || !h.roofColor).length;
  const roofFormCounts = new Map<string, number>();
  for (const h of houses) if (h.roofForm) roofFormCounts.set(h.roofForm, (roofFormCounts.get(h.roofForm) ?? 0) + 1);
  const roofForms = [...roofFormCounts.keys()].sort();
  const roofColors = new Set(houses.map((h) => h.roofColor).filter(Boolean)).size;
  const nearSameRoof: string[] = [];
  for (let i = 0; i < houses.length; i++) {
    for (let j = i + 1; j < houses.length; j++) {
      const a = houses[i];
      const b = houses[j];
      if (gapTo(a, b) > 190) continue;
      if (a.roofColor === b.roofColor || a.roofForm === b.roofForm) {
        nearSameRoof.push(`${a.x},${a.y}/${b.x},${b.y}`);
      }
    }
  }
  const angled = houses.filter((h) => Math.abs(h.angle) > 0.08);
  // A corner lot is angled and sits beside two different non-collinear
  // streets, not merely near two segments of the same road.
  const isCornerLot = (h: WorldRect): boolean => {
    const near = segs.filter((s) => roads[s.roadId]?.kind !== 'rail' &&
      segRectDist(s, h) <= s.w / 2 + 260);
    for (let i = 0; i < near.length; i++) {
      for (let j = i + 1; j < near.length; j++) {
        if (near[i].roadId === near[j].roadId) continue;
        const ha = Math.atan2(near[i].b.y - near[i].a.y, near[i].b.x - near[i].a.x);
        const hb = Math.atan2(near[j].b.y - near[j].a.y, near[j].b.x - near[j].a.x);
        let diff = Math.abs(ha - hb) % Math.PI;
        if (diff > Math.PI / 2) diff = Math.PI - diff;
        if (diff >= Math.PI / 12) return true;
      }
    }
    return false;
  };
  const cornerAngledHouses = angled.filter(isCornerLot).length;
  // Front setback variation: distance from the door's street-facing threshold
  // to the nearest carriageway edge. Measured from real house door data.
  // The outward door normal turns with the house frame, so setback is measured
  // from the real rotated threshold, not from an axis-aligned approximation.
  const doorOut = (d: NonNullable<WorldRect['door']>): Pt => {
    const cx = d.x + d.w / 2;
    const cy = d.y + d.h / 2;
    const a = d.angle ?? 0;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    const ux = d.side === 1 ? 1 : d.side === 3 ? -1 : 0;
    const uy = d.side === 0 ? -1 : d.side === 2 ? 1 : 0;
    const wx = ux * c - uy * sn;
    const wy = ux * sn + uy * c;
    const half = d.side === 1 || d.side === 3 ? (d.rw ?? d.w) / 2 : (d.rh ?? d.h) / 2;
    return { x: cx + wx * (half + 60), y: cy + wy * (half + 60) };
  };
  const houseSetbacks = houses.map((h) => {
    const d = h.door;
    if (!d) return 0;
    const out = doorOut(d);
    return Math.min(...streetSegs.map((s) => Math.max(0, pointSegDist(out, s.a, s.b) - s.w / 2)));
  });
  const houseSetbackSpread = Math.max(...houseSetbacks) - Math.min(...houseSetbacks);
  const distinctHouseSetbacks = new Set(houseSetbacks.map((v) => Math.round(v / 8))).size;
  const rowGreens = world.rects.filter((r) => r.kind === 'garden' && r.tag === 'row-green');
  const greenTouching = world.rects.filter((r) =>
    (r.kind === 'garden' || r.kind === 'yard') && r.pass &&
    buildings.some((b) => gapTo(r, b) < 3));
  const greenOnRoad = world.rects.filter((r) =>
    (r.kind === 'garden' || r.kind === 'yard') && r.pass &&
    segs.some((s) => segRectDist(s, r) < s.w / 2));
  const houseYards = houses.filter((h) => {
    const gardens = world.rects.filter((r) => r.kind === 'garden' &&
      r.x < h.x + h.w + 140 && r.x + r.w > h.x - 140 &&
      r.y < h.y + h.h + 140 && r.y + r.h > h.y - 140);
    return gardens.some((g) => {
      const gs = localSize(g);
      return gs.w * gs.h >= 28000 && gapTo(g, h) <= 16 &&
        buildings.every((o) => o === h || gapTo(g, o) >= 24);
    });
  }).length;
  const houseFronts = houses.filter((h) => {
    const fronts = world.rects.filter((r) => r.kind === 'yard' &&
      r.x < h.x + h.w + 100 && r.x + r.w > h.x - 100 &&
      r.y < h.y + h.h + 100 && r.y + r.h > h.y - 100);
    return fronts.some((g) => {
      const fs = localSize(g);
      return fs.w * fs.h >= 12000 && gapTo(g, h) <= 12 &&
        buildings.every((o) => o === h || gapTo(g, o) >= 12);
    });
  }).length;
  const houseDetails = Math.min(houseYards, houseFronts);
  // Green strips and yards are floor-level details, never paint over a home.
  const greenOnBuilding = world.rects.filter((r) =>
    (r.kind === 'garden' || r.kind === 'yard') && r.pass &&
    buildings.some((b) => rectOverlap(r, b)));
  const clinic = buildings.filter((b) => b.use === 'clinic').length;
  const clinicRooms = rooms.filter((r) =>
    r.style === 'exam' || r.style === 'treatment' || r.style === 'waiting').length;
  const distinctFootprints = new Set(buildings.map((b) => {
    const s = localSize(b);
    return `${Math.round(s.w)}x${Math.round(s.h)}`;
  })).size;
  const houseFootprints = houses.map((b) => {
    const s = localSize(b);
    return `${Math.round(s.w)}x${Math.round(s.h)}`;
  });
  const distinctHouseFootprints = new Set(houseFootprints).size;
  // Real rotated lots: every turned house must carry one shared turned frame
  // through its footprint, door, rooms, walls, yard, garden, fence and mailbox.
  const lotNear = (h: WorldRect, r: WorldRect): boolean =>
    r.x < h.x + h.w + 180 && r.x + r.w > h.x - 180 &&
    r.y < h.y + h.h + 180 && r.y + r.h > h.y - 180;
  const rotatedLots = houses.filter((h) => isRotated(h) && Math.abs(h.angle ?? 0) > 0.08);
  const rotatedFailures: string[] = [];
  if (rotatedLots.length < 4) rotatedFailures.push(`only ${rotatedLots.length} genuinely rotated house lots (need at least 4)`);
  for (const h of rotatedLots) {
    const a = h.angle ?? 0;
    const same = (q: { angle?: number }): boolean => Math.abs((q.angle ?? 0) - a) < 1e-4;
    if (!h.rw || !h.rh || !same(h)) rotatedFailures.push(`${nameOf(h)} lacks local frame`);
    const hw = (h.rw ?? h.w) / 2;
    const hh = (h.rh ?? h.h) / 2;
    const hcx = h.x + h.w / 2;
    const hcy = h.y + h.h / 2;
    const hc = Math.cos(a), hs = Math.sin(a);
    const localOf = (x: number, y: number): Pt => ({
      x: (x - hcx) * hc + (y - hcy) * hs,
      y: -(x - hcx) * hs + (y - hcy) * hc
    });
    const d = h.door;
    if (!d || !same(d) || !d.rw || !d.rh) rotatedFailures.push(`${nameOf(h)} door not turned`);
    if (!h.rooms || h.rooms.length === 0 || h.rooms.some((r) => !same(r) || !r.rw || !r.rh)) {
      rotatedFailures.push(`${nameOf(h)} rooms not turned`);
    } else if (h.rooms.some((r) => {
      const l = localOf(r.x + r.w / 2, r.y + r.h / 2);
      return Math.abs(l.x) > hw + 2 || Math.abs(l.y) > hh + 2;
    })) {
      rotatedFailures.push(`${nameOf(h)} rooms off the shared frame`);
    }
    if (d && d.side !== undefined) {
      const ld = localOf(d.x + d.w / 2, d.y + d.h / 2);
      const sideSign = d.side === 0 ? -1 : d.side === 1 ? 1 : d.side === 2 ? 1 : -1;
      const alongOk = d.side === 0 || d.side === 2 ? Math.abs(ld.x) <= hw + 2 : Math.abs(ld.y) <= hh + 2;
      const outCoord = d.side === 0 || d.side === 2 ? ld.y * sideSign : ld.x * sideSign;
      const wallCoord = d.side === 0 || d.side === 2 ? hh : hw;
      if (!alongOk || outCoord < wallCoord - 40 || outCoord > wallCoord + 40) {
        rotatedFailures.push(`${nameOf(h)} door off the shared frame`);
      }
    }
    const nearR = world.rects.filter((r) => lotNear(h, r) && same(r));
    const walls = nearR.filter((r) => r.kind === 'wall' && !r.pass);
    const garden = nearR.filter((r) => r.kind === 'garden' && r.pass);
    const yard = nearR.filter((r) => r.kind === 'yard' && r.pass);
    const fence = nearR.filter((r) => r.kind === 'fence');
    if (walls.length < 4) rotatedFailures.push(`${nameOf(h)} walls not turned`);
    else if (walls.some((r) => {
      const l = localOf(r.x + r.w / 2, r.y + r.h / 2);
      return Math.abs(l.x) > hw + 24 || Math.abs(l.y) > hh + 24;
    })) rotatedFailures.push(`${nameOf(h)} walls off the shared frame`);
    if (garden.length === 0) rotatedFailures.push(`${nameOf(h)} garden not turned`);
    else if (!garden.some((g) => gapTo(g, h) <= 16)) {
      rotatedFailures.push(`${nameOf(h)} garden detached from house`);
    }
    if (yard.length === 0) rotatedFailures.push(`${nameOf(h)} yard not turned`);
    else if (!yard.some((g) => gapTo(g, h) <= 12)) rotatedFailures.push(`${nameOf(h)} yard detached from house`);
    if (fence.length === 0) rotatedFailures.push(`${nameOf(h)} fence not turned`);
    else if (fence.some((f) => {
      const pts = [cornersOf(f)[0], cornersOf(f)[1], cornersOf(f)[2], cornersOf(f)[3],
        { x: f.x + f.w / 2, y: f.y + f.h / 2 }];
      return pts.some((pt) => segs.some((s) => pointSegDist(pt, s.a, s.b) < s.w / 2));
    })) rotatedFailures.push(`${nameOf(h)} fence on a carriageway`);
    const mailProp = (world.props ?? []).find((p) => p.kind === 'mailbox' &&
      p.x > h.x - 220 && p.x < h.x + h.w + 220 &&
      p.y > h.y - 220 && p.y < h.y + h.h + 220 &&
      Math.abs((p.angle ?? 0) - a) < 1e-4);
    if (!mailProp) rotatedFailures.push(`${nameOf(h)} mailbox not turned`);
    else if (d) {
      const lm = localOf(mailProp.x, mailProp.y);
      const outside = d.side === 0 ? lm.y < -hh : d.side === 1 ? lm.x > hw : d.side === 2 ? lm.y > hh : lm.x < -hw;
      const within = d.side === 0 || d.side === 2 ? Math.abs(lm.x) <= hw + 60 : Math.abs(lm.y) <= hh + 60;
      if (!outside || !within) rotatedFailures.push(`${nameOf(h)} mailbox off the front frame`);
    }
  }
  const narrowHouse = houses.find((h) => {
    const s = localSize(h);
    return h.interior && s.w <= 500 && s.h >= 720;
  });
  const wideHouse = houses.find((h) => {
    const s = localSize(h);
    return h.interior && s.w >= 800 && s.h >= 800;
  });

  /* ---- real front paths for every rotated lot and the narrow home ----
     This is not an angle check: each target home must have real paved path
     geometry in its own local frame from the door threshold line to the
     edge of the street it fronts. The gate traces the path centerline in
     world space, checks that a player-width cross-section exists along the
     whole route, and verifies no path piece overlaps a building footprint
     or enters a road surface. */
  const pathFailures: string[] = [];
  const pathTargets: WorldRect[] = [...rotatedLots];
  const narrowPathHouses = houses.filter((h) => {
    const s = localSize(h);
    return h.interior && s.w <= 500 && s.h >= 720;
  });
  for (const nh of narrowPathHouses) if (!pathTargets.includes(nh)) pathTargets.push(nh);
  if (!narrowPathHouses.length) pathFailures.push('narrow house missing for front path proof');
  const pathRects = world.rects.filter((r) => r.kind === 'path' && r.tag === 'front-path' && r.pass);
  const pathTouchTol = 0.12;
  const pathRoadTol = 0.06;
  const minCorridorW = PLAYER_R * 2;
  let frontPathHouses = 0;
  for (const h of pathTargets) {
    const a = h.angle ?? 0;
    const hc = Math.cos(a), hsn = Math.sin(a);
    const hcx = h.x + h.w / 2;
    const hcy = h.y + h.h / 2;
    const toLocal = (x: number, y: number): Pt => ({
      x: (x - hcx) * hc + (y - hcy) * hsn,
      y: -(x - hcx) * hsn + (y - hcy) * hc
    });
    const toWorldLocal = (lx: number, ly: number): Pt => ({
      x: hcx + lx * hc - ly * hsn,
      y: hcy + lx * hsn + ly * hc
    });
    const d = h.door;
    if (!d) { pathFailures.push(`${nameOf(h)} has no door for its front path`); continue; }
    const side = d.side ?? 0;
    const dsiz = localSize(d);
    const dLocal = toLocal(d.x + d.w / 2, d.y + d.h / 2);
    const outLocal = side === 0 ? { x: 0, y: -1 } : side === 1 ? { x: 1, y: 0 }
      : side === 2 ? { x: 0, y: 1 } : { x: -1, y: 0 };
    const outW = {
      x: outLocal.x * hc - outLocal.y * hsn,
      y: outLocal.x * hsn + outLocal.y * hc
    };
    const doorDoorU = side === 0 ? -dLocal.y : side === 1 ? dLocal.x : side === 2 ? dLocal.y : -dLocal.x;
    const doorThick = side === 0 || side === 2 ? dsiz.h : dsiz.w;
    const thresholdU = doorDoorU + doorThick / 2;
    const v0 = side === 0 || side === 2 ? dLocal.x : dLocal.y;
    const localRange = (q: WorldRect): { u0: number; u1: number; v0: number; v1: number } | null => {
      if (Math.abs((q.angle ?? 0) - a) > 1e-4) return null;
      const qs = { x: q.rw ?? q.w, y: q.rh ?? q.h };
      const c = toLocal(q.x + q.w / 2, q.y + q.h / 2);
      const x0 = c.x - qs.x / 2, x1 = c.x + qs.x / 2;
      const y0 = c.y - qs.y / 2, y1 = c.y + qs.y / 2;
      if (side === 0) return { u0: -y1, u1: -y0, v0: x0, v1: x1 };
      if (side === 1) return { u0: x0, u1: x1, v0: y0, v1: y1 };
      if (side === 2) return { u0: y0, u1: y1, v0: x0, v1: x1 };
      return { u0: -x1, u1: -x0, v0: y0, v1: y1 };
    };
    const ownerKey = `${Math.round(hcx * 100)}:${Math.round(hcy * 100)}`;
    const candidates = pathRects.filter((r) => r.pathOf === ownerKey);
    const strips: { q: WorldRect; l: { u0: number; u1: number; v0: number; v1: number } }[] = [];
    for (const q of candidates) {
      const lr = localRange(q);
      if (!lr || q.face !== side) { pathFailures.push(`${nameOf(h)} has a path strip off the house frame`); continue; }
      if (Math.abs(lr.u0 - thresholdU) > 0.75) {
        pathFailures.push(`${nameOf(h)} path strip is gapped from the door threshold (${(lr.u0 - thresholdU).toFixed(2)}px)`);
        continue;
      }
      if (lr.u1 - lr.u0 < 12) {
        pathFailures.push(`${nameOf(h)} path strip is too short`);
        continue;
      }
      strips.push({ q, l: lr });
    }
    if (strips.length === 0) {
      pathFailures.push(`${nameOf(h)} has no real front path from its door to its street`);
      continue;
    }
    // Continuous walkable width across the door, centered on the door line.
    const merged = (ints: [number, number][], gap = 0.25): [number, number][] => {
      const sorted = ints.slice().sort((p, q) => p[0] - q[0]);
      const out: [number, number][] = [];
      for (const iv of sorted) {
        const last = out[out.length - 1];
        if (!last || iv[0] > last[1] + gap) out.push([iv[0], iv[1]]);
        else last[1] = Math.max(last[1], iv[1]);
      }
      return out;
    };
    const doorCover = merged(strips.map((s) => [s.l.v0, s.l.v1] as [number, number]));
    const doorComp = doorCover.find((iv) => v0 >= iv[0] - 0.25 && v0 <= iv[1] + 0.25);
    if (doorCover.length !== 1 || !doorComp) {
      pathFailures.push(`${nameOf(h)} front path has a gap across the door width`);
    } else if (doorComp[1] - doorComp[0] < minCorridorW) {
      pathFailures.push(`${nameOf(h)} front path is only ${(doorComp[1] - doorComp[0]).toFixed(1)}px wide (need ${minCorridorW})`);
    } else if (Math.abs((doorComp[0] + doorComp[1]) / 2 - v0) > 2) {
      pathFailures.push(`${nameOf(h)} front path is not centered on the door line`);
    }
    // Every strip must stay out of road interiors and building footprints, and
    // at least one strip must touch the street edge this house fronts.
    let touchesStreet = false;
    let clearAll = true;
    let onRoad = false;
    let onBuilding = false;
    for (const { q } of strips) {
      for (const b of buildings) if (framesOverlap(q, b)) onBuilding = true;
      for (const sg of segs) {
        const gap = segRectDist(sg, q) - sg.w / 2;
        if (gap < -pathRoadTol) onRoad = true;
        if (sg.street && Math.abs(gap) <= pathTouchTol) touchesStreet = true;
      }
      clearAll = clearAll && !onRoad && !onBuilding;
    }
    if (onBuilding) { pathFailures.push(`${nameOf(h)} front path crosses a building footprint`); clearAll = false; }
    if (onRoad) { pathFailures.push(`${nameOf(h)} front path enters a road interior`); clearAll = false; }
    if (!touchesStreet) { pathFailures.push(`${nameOf(h)} front path does not reach the street edge`); clearAll = false; }
    // Trace the real centerline outward from the door threshold to its street.
    const T = toWorldLocal(
      side === 0 ? v0 : side === 1 ? thresholdU : side === 2 ? v0 : -thresholdU,
      side === 0 ? -thresholdU : side === 1 ? v0 : side === 2 ? thresholdU : v0
    );
    let tEdge = -1;
    const dt = 0.25;
    const inStreetAt = (t: number): boolean => {
      const px = T.x + outW.x * t;
      const py = T.y + outW.y * t;
      return streetSegs.some((sg) => pointSegDist({ x: px, y: py }, sg.a, sg.b) <= sg.w / 2);
    };
    for (let t = 0; t <= 1200; t += dt) {
      if (inStreetAt(t)) {
        let lo = Math.max(0, t - dt), hi = t;
        for (let k = 0; k < 24; k++) {
          const mid = (lo + hi) / 2;
          if (inStreetAt(mid)) hi = mid; else lo = mid;
        }
        tEdge = lo;
        break;
      }
    }
    if (tEdge <= 0) {
      pathFailures.push(`${nameOf(h)} front path centerline never reaches a street boundary`);
      clearAll = false;
    } else {
      // The path covers the centerline from the threshold to the street edge.
      let centerCovered = true;
      let coverMissT = -1;
      for (let t = 0; t <= tEdge + 1e-6; t += 0.5) {
        const px = T.x + outW.x * t;
        const py = T.y + outW.y * t;
        if (!strips.some(({ q }) => insideRect(q, px, py, -0.12))) {
          centerCovered = false; coverMissT = t; break;
        }
      }
      if (!centerCovered) {
        pathFailures.push(`${nameOf(h)} front path centerline has a gap ${coverMissT.toFixed(1)}px from the threshold`);
        clearAll = false;
      }
      // At every step along the route a player-width cross-section stays in
      // the path and the collision geometry lets a player body pass.
      let widthOk = true;
      let blockedAt = -1;
      const tangW = { x: -outW.y, y: outW.x };
      for (let t = 0; t <= tEdge + 1e-6; t += 1) {
        const px = T.x + outW.x * t;
        const py = T.y + outW.y * t;
        const bodyOff = PLAYER_R - 1;
        if (blocked(world, px, py, PLAYER_R) ||
            blocked(world, px + tangW.x * bodyOff, py + tangW.y * bodyOff, PLAYER_R) ||
            blocked(world, px - tangW.x * bodyOff, py - tangW.y * bodyOff, PLAYER_R)) {
          blockedAt = t; break;
        }
        const u = thresholdU + t;
        const active = strips.filter((st) => u >= st.l.u0 - 0.08 && u <= st.l.u1 + 0.08)
          .map((st) => [st.l.v0, st.l.v1] as [number, number]);
        const comps = merged(active, 0.25);
        const section = comps.find((iv) => v0 >= iv[0] - 0.3 && v0 <= iv[1] + 0.3);
        if (!section || section[1] - section[0] < minCorridorW) { widthOk = false; break; }
      }
      if (!widthOk) {
        pathFailures.push(`${nameOf(h)} front path narrows below a player-width corridor`);
        clearAll = false;
      }
      if (blockedAt >= 0) {
        pathFailures.push(`${nameOf(h)} front path is blocked ${blockedAt.toFixed(0)}px from the door`);
        clearAll = false;
      }
      // The door opening itself must pass a player body from the threshold in.
      let doorBlocked = false;
      for (let t = 0; t <= doorThick + 24; t += 2) {
        const px = T.x - outW.x * t;
        const py = T.y - outW.y * t;
        if (blocked(world, px, py, PLAYER_R)) { doorBlocked = true; break; }
      }
      if (doorBlocked) {
        pathFailures.push(`${nameOf(h)} door opening is not traversable from the front path`);
        clearAll = false;
      }
    }
    if (clearAll) frontPathHouses++;
  }

  const overlaps: string[] = [];
  for (let i = 0; i < buildings.length; i++) {
    for (let j = i + 1; j < buildings.length; j++) {
      if (rectOverlap(buildings[i], buildings[j])) {
        overlaps.push(`${nameOf(buildings[i])} / ${nameOf(buildings[j])}`);
      }
    }
  }
  const roadOverlaps = buildings.filter((b) =>
    streetSegs.some((s) => segRectDist(s, b) < s.w / 2)).map(nameOf);
  const missingDoors = interiors.filter((b) => !b.door).map(nameOf);
  const frontages = interiors.filter((b) => b.door).map((b) => {
    const out = doorOut(b.door!);
    const nearest = Math.min(...streetSegs.map((s) => pointSegDist(out, s.a, s.b)));
    return { name: nameOf(b), nearest };
  });
  const maxFrontage = frontages.length
    ? Math.max(...frontages.map((f) => f.nearest))
    : 0;
  const farFront = frontages.filter((f) => f.nearest > 900).map((f) => f.name);

  const amenity = (ok: boolean): boolean => ok;
  const amenities: Record<string, boolean> = {
    hospital: amenity(tagSet.has('hospital') && labels.includes('MERCY GENERAL')),
    clinic: amenity(clinic >= 1 && clinicRooms >= 3),
    townHall: amenity(labels.includes('TOWN HALL')),
    fireDept: amenity(labels.includes('FIRE DEPT')),
    police: amenity(tagSet.has('police')),
    library: amenity(tagSet.has('library')),
    bank: amenity(tagSet.has('bank')),
    postOffice: amenity(tagSet.has('postoffice')),
    school: amenity(tagSet.has('school') && labels.includes('LINCOLN HIGH')),
    pharmacy: amenity(tagSet.has('pharmacy')),
    hardware: amenity(tagSet.has('hardware')),
    carWash: amenity(tagSet.has('carwash')),
    industrial: amenity(tagSet.has('warehouse') && labels.includes('INDUSTRIAL PARK')),
    diner: amenity(uses.includes('diner')),
    supermarket: amenity(labels.includes('SUPERMARKET')),
    church: amenity(tagSet.has('church')),
    cinema: amenity(tagSet.has('cinema')),
    motel: amenity(tagSet.has('motel')),
    gas: amenity(tagSet.has('gas')),
    rail: amenity(roads.some((r) => r.kind === 'rail')),
    station: amenity(tagSet.has('station')),
    cemetery: amenity(labels.includes('CEMETERY')),
    square: amenity(rectKinds('plaza') >= 1 && circles.some((c) => c.kind === 'fountain')),
    park: amenity(labels.includes('RIVERSIDE PARK') && circles.some((c) => c.kind === 'pond')),
    playground: amenity(rectKinds('playground') >= 1),
    pocketPark: amenity(labels.includes('POCKET PARK') && rectKinds('playground') >= 2),
    bandstand: amenity(rectKinds('bandstand') >= 1),
    waterTower: amenity(circles.some((c) => c.kind === 'watertower')),
    schoolTrack: amenity(rectKinds('track') >= 1),
    busStop: amenity(rectKinds('busstop') >= 1),
    houses: amenity(enterableHouses.length >= 30),
    shops: amenity(shops.length >= 5),
    stockRoom: amenity(shopsWithStock >= 3),
    mainStreetShop: amenity(mainShops >= 3),
    highStreet: amenity(shopAwnings >= 3 && shopSigns >= 3 && rowParking >= 1),
    hotel: amenity(tagSet.has('motel')),
    scrapyard: amenity(rectKinds('container') >= 4),
    garage: amenity(tagSet.has('garage')),
    busGarage: amenity(labels.includes('BUS GARAGE'))
  };
  const missingAmenities = Object.entries(amenities)
    .filter(([, ok]) => !ok).map(([k]) => k);

  const failures: string[] = [];
  const fail = (msg: string): void => { failures.push(msg); };
  for (const msg of pathFailures) fail(msg);
  if (world.w !== WANT_W || world.h !== WANT_H) fail(`extent ${world.w}x${world.h}, want ${WANT_W}x${WANT_H}`);
  if (roads.length < 16) fail(`only ${roads.length} roads`);
  if (streetSegs.length < 36) fail(`only ${streetSegs.length} street segments`);
  if (crossings.length < 12) fail(`only ${crossings.length} marked crossings`);
  if (intersections < 6) fail(`only ${intersections} proper street intersections`);
  if (junctions < 24) fail(`only ${junctions} joined street junctions`);
  if (maxHeadingShare > 0.35) fail(`one heading is ${(maxHeadingShare * 100).toFixed(1)}% of streets`);
  if (top2Share > 0.65) fail(`two headings are ${(top2Share * 100).toFixed(1)}% of streets`);
  if (angledShare < 0.35) fail(`only ${(angledShare * 100).toFixed(1)}% angled/other streets`);
  if (bins.size < 10) fail(`only ${bins.size} distinct street headings`);
  if (curvedRoads < 3) fail(`only ${curvedRoads} curved or bent roads`);
  if (bentRoads < 5) fail(`only ${bentRoads} roads with a bend or curve`);
  if (horizontalOffsets.length < 8) fail(`only ${horizontalOffsets.length} horizontal offsets`);
  if (verticalOffsets.length < 10) fail(`only ${verticalOffsets.length} vertical offsets`);
  if (pitchRatio < 3) fail(`street pitches are too uniform (max/min gap ${pitchRatio.toFixed(2)})`);
  if (streetConnectivity < 0.99) fail(`street network connectivity ${(streetConnectivity * 100).toFixed(1)}%`);
  if (buildings.length < 31) fail(`only ${buildings.length} buildings`);
  if (interiors.length < 12) fail(`only ${interiors.length} enterable interiors`);
  if (houses.length < 30) fail(`only ${houses.length} houses (density floor 30)`);
  if (enterableHouses.length < 30) fail(`only ${enterableHouses.length} enterable houses (density floor 30)`);
  if (enterableHouses.length < houses.length) fail('a house has no enterable interior');
  if (houses.length <= buildings.length - houses.length) fail('homes do not outnumber civic/industrial buildings');
  if (distinctHouseFootprints < 22) fail(`only ${distinctHouseFootprints} distinct house footprints`);
  if (shops.length < 5) fail(`only ${shops.length} shops`);
  if (shopsWithStock < 3) fail(`only ${shopsWithStock} shops have a stock room`);
  if (mainShops < 3) fail(`only ${mainShops} shops front Main Street`);
  if (mainStocked < 3) fail(`only ${mainStocked} Main Street shops have a stock room`);
  if (shopAwnings < 3) fail(`only ${shopAwnings} shop awnings`);
  if (shopSigns < 3) fail(`only ${shopSigns} shop signs`);
  if (rowParking < 1) fail('no parking or delivery access beside the shop row');
  if (houseYards < houses.length) fail(`only ${houseYards}/${houses.length} houses have a real back garden`);
  if (houseFronts < houses.length) fail(`only ${houseFronts}/${houses.length} houses have a real front yard`);
  if (greenOnBuilding.length) fail(`${greenOnBuilding.length} garden/yard strips overlap a building`);
  if (greenTouching.length) fail(`${greenTouching.length} garden/yard strips touch a building`);
  if (greenOnRoad.length) fail(`${greenOnRoad.length} garden/yard strips overlap a carriageway`);
  if (rowGreens.length < 6) fail(`only ${rowGreens.length} house-scale row-break greens`);
  if (rowGreens.some((g) => Math.min(g.w, g.h) < 28 || Math.max(g.w, g.h) < 260)) {
    fail('a row-break green is a thin sliver');
  }
  if (houseWidthSpread < 1.35 || houseDepthSpread < 1.4) {
    fail(`house footprint spreads too narrow (${houseWidthSpread.toFixed(2)}w x ${houseDepthSpread.toFixed(2)}d)`);
  }
  if (distinctHouseWidths < 8 || distinctHouseDepths < 8) {
    fail(`only ${distinctHouseWidths} house widths / ${distinctHouseDepths} depths`);
  }
  if (!narrowHouse) fail('no enterable home with a narrow <=500 frontage and deep plan');
  if (!wideHouse) fail('no enterable detached home 800+ wide and deep');
  if (rotatedFailures.length) fail(`rotated lot frames incomplete: ${rotatedFailures.join('; ')}`);
  if (missingRoof > 0) fail(`${missingRoof} homes have no real roof form/colour data`);
  if (roofForms.length < 4 || !['gable', 'hip', 'flat', 'cross'].every((f) => (roofFormCounts.get(f) ?? 0) >= 2)) {
    fail(`roof forms lack range (${[...roofFormCounts.entries()].map(([f, n]) => `${f}:${n}`).join(', ')})`);
  }
  if (roofColors < 8) fail(`only ${roofColors} distinct roof colours`);
  if (nearSameRoof.length) fail(`neighbouring homes share roof form/colour (${nearSameRoof.join('; ')})`);
  if (angled.length < 5) fail(`only ${angled.length} angled homes`);
  if (cornerAngledHouses < 4) fail(`only ${cornerAngledHouses} angled homes sit on corner lots`);
  if (houseSetbackSpread < 60 || distinctHouseSetbacks < 8) {
    fail(`house setbacks lack range (spread ${houseSetbackSpread.toFixed(0)}px, ${distinctHouseSetbacks} bands)`);
  }
  // Every home is single-storey by design. The all-house walk covers every
  // room on that floor; if a two-storey home is added, the upper-floor proof
  // must be extended before this gate may pass again.
  const twoStoreyHouses = houses.filter((b) => b.floors === 2).length;
  if (twoStoreyHouses > 0) fail(`${twoStoreyHouses} two-storey houses need the all-house upper walk proof`);
  if (loopFrontage < 24) fail(`only ${loopFrontage} homes front residential streets`);
  if (rooms.length < 60) fail(`only ${rooms.length} interior rooms`);
  if (clinic < 1 || clinicRooms < 3) fail('the clinic is missing its exam/treatment/waiting rooms');
  if (distinctFootprints < 10) fail(`only ${distinctFootprints} distinct building footprints`);
  if (missingAmenities.length) fail(`missing amenities: ${missingAmenities.join(', ')}`);
  if (overlaps.length) fail(`overlapping buildings: ${overlaps.join('; ')}`);
  if (roadOverlaps.length) fail(`buildings on a road: ${roadOverlaps.join(', ')}`);
  if (missingDoors.length) fail(`interiors without a door: ${missingDoors.join(', ')}`);
  if (farFront.length) fail(`front doors far from a street (${maxFrontage.toFixed(0)}px): ${farFront.join(', ')}`);

  return {
    ok: failures.length === 0,
    seed: SEED,
    extent: `${world.w}x${world.h}`,
    roads: roads.length,
    streetRoads: roads.filter(isStreet).length,
    streetSegments: streetSegs.length,
    crossings: crossings.length,
    intersections,
    junctions,
    headings: sortedBins,
    maxHeadingShare: Number(maxHeadingShare.toFixed(3)),
    top2Share: Number(top2Share.toFixed(3)),
    angledShare: Number(angledShare.toFixed(3)),
    distinctHeadings: bins.size,
    curvedRoads,
    bentRoads,
    horizontalOffsets,
    horizontalGaps,
    verticalOffsets,
    verticalGaps,
    pitchRatio: Number(pitchRatio.toFixed(2)),
    streetConnectivity: Number(streetConnectivity.toFixed(3)),
    buildings: buildings.length,
    interiors: interiors.length,
    houses: houses.length,
    enterableHouses: enterableHouses.length,
    houseFootprints,
    distinctHouseFootprints,
    houseWidthSpread: Number(houseWidthSpread.toFixed(3)),
    houseDepthSpread: Number(houseDepthSpread.toFixed(3)),
    narrowestHouseWidth: Math.round(Math.min(...houseWidths)),
    narrowHouseDepth: narrowHouse ? Math.round(localSize(narrowHouse).h) : 0,
    wideHouseWidth: wideHouse ? Math.round(localSize(wideHouse).w) : 0,
    wideHouseDepth: wideHouse ? Math.round(localSize(wideHouse).h) : 0,
    rotatedLots: rotatedLots.length,
    frontPathHouses,
    distinctHouseWidths,
    distinctHouseDepths,
    roofForms,
    roofColors,
    angledHouses: angled.length,
    cornerAngledHouses,
    houseSetbackSpread: Number(houseSetbackSpread.toFixed(1)),
    distinctHouseSetbacks,
    rowGreens: rowGreens.length,
    shops: shops.length,
    shopsWithStock,
    mainStreetShops: mainShops,
    mainStreetStocked: mainStocked,
    loopFrontage,
    shopAwnings,
    shopSigns,
    rowParking,
    houseDetails,
    clinic,
    rooms: rooms.length,
    roomStyles,
    uses,
    tags,
    amenities,
    missingAmenities,
    failures
  };
}

const nameOf = (b: WorldRect): string =>
  b.tag ?? b.use ?? `${Math.round(b.x)},${Math.round(b.y)}`;
