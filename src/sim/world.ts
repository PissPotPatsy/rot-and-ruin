import { circleRect, clamp, dist, mulberry32, rectsOverlap } from '../core';
import { perf } from './perf';
import { aabbOfObb, circleHitsFrame, cornersOf, frameSegDist, framesOverlap, insideRect, isRotated, rotateAround, rotateRectAround } from './geom';
import { carveSteps } from './buildings';
import { CELL, WORLD_H, WORLD_W } from './config';
import { FURNITURE_KINDS } from './furniture';
import type {
  Road, RoomZone, SimState, StepSurface, WallMark, World, WorldCircle, WorldLabel, WorldProp, WorldRect, WorldTrigger
} from './types';

/* ============================================================
   world generation — one town, one seed, every time

   The old map was a 3x3 grid of identical blocks. This is a town:
   a bypass around the edge, four radial avenues, a diagonal main
   street, a market square, a park, a cemetery, a school, a rail
   line and an industrial estate. The roads are polylines, so the
   layout is not a grid and no two blocks are the same shape.
   ============================================================ */

const RING: Road = {
  points: [
    // A bypass that follows the land: each side bows and dips instead of
    // running a straight axis line. The crossing midpoints stay on the ring.
    // The north side is pushed inward to leave a real suburb outside the
    // bypass: a residential lane, a row of homes and their back gardens.
    { x: 600, y: 1020 }, { x: 1600, y: 1020 }, { x: 2400, y: 1020 }, { x: 2900, y: 960 },
    { x: 3840, y: 1020 }, { x: 4700, y: 1080 }, { x: 5400, y: 1020 }, { x: 6080, y: 1020 },
    { x: 6980, y: 1020 }, { x: 6980, y: 1600 }, { x: 6980, y: 2300 }, { x: 7040, y: 2900 }, { x: 6980, y: 3840 },
    { x: 6920, y: 4700 }, { x: 6980, y: 5300 }, { x: 6980, y: 6080 },
    { x: 6080, y: 6980 }, { x: 5400, y: 6980 }, { x: 4800, y: 7040 }, { x: 3840, y: 6980 },
    { x: 2900, y: 6920 }, { x: 2300, y: 6980 }, { x: 1600, y: 6980 },
    { x: 600, y: 6080 }, { x: 600, y: 5300 }, { x: 540, y: 4700 }, { x: 600, y: 3840 },
    { x: 540, y: 3100 }, { x: 520, y: 2500 }, { x: 600, y: 2000 }, { x: 600, y: 1600 }
  ],
  w: 220, closed: true
};

const MAIN: Road = {
  // Main Street now turns north at the east end and joins East Avenue, so it
  // no longer slices the East Terraces row in half. The west end starts just
  // inside the ring and joins the existing Main link.
  points: [
    { x: 1200, y: 6480 }, { x: 1600, y: 6080 }, { x: 3200, y: 4480 },
    { x: 4480, y: 4480 }, { x: 5600, y: 4480 }, { x: 5600, y: 3780 },
    { x: 5680, y: 3780 }
  ],
  w: 260
};

const AVENUES: Road[] = [
  // Each avenue dog-legs around the buildings it serves, so no radial is a
  // single straight axis line all the way from the ring to the square.
  { points: [{ x: 3840, y: 1020 }, { x: 3900, y: 1200 }, { x: 3900, y: 1700 }, { x: 3840, y: 2200 }, { x: 3840, y: 3300 }], w: 190 },
  { points: [{ x: 3840, y: 6980 }, { x: 3840, y: 6300 }, { x: 3900, y: 6050 }, { x: 3900, y: 5950 }, { x: 3840, y: 5900 }, { x: 3840, y: 4380 }], w: 190 },
  { points: [{ x: 6980, y: 3840 }, { x: 6500, y: 3840 }, { x: 6050, y: 3840 }, { x: 5600, y: 3780 }, { x: 5000, y: 3780 }, { x: 4480, y: 3840 }], w: 190 },
  { points: [{ x: 600, y: 3840 }, { x: 1200, y: 3840 }, { x: 1800, y: 3790 }, { x: 2400, y: 3790 }, { x: 3200, y: 3840 }], w: 190 }
];

const LANES: Road[] = [
  // the hospital drive: from the ambulance door down to the main street
  { points: [{ x: 2145, y: 2774 }, { x: 2145, y: 5650 }], w: 150 },
  // industrial access, joined to the South Avenue and the ring east
  { points: [{ x: 3840, y: 5950 }, { x: 4500, y: 5950 }, { x: 6980, y: 5950 }], w: 180 }
];

/* East Terraces: a zigzag residential street inside the eastern bypass,
   serving a tight row of homes on its east side and two infill homes on the
   old police lot. It joins the ring at the north and the industrial lane at
   the south, and crosses East Avenue in the middle. */
const EAST_TERRACE: Road = {
  points: [
    { x: 5760, y: 1020 }, { x: 5880, y: 1700 }, { x: 5790, y: 2300 },
    { x: 5900, y: 2900 }, { x: 5810, y: 3500 }, { x: 5920, y: 4100 },
    { x: 5830, y: 4700 }, { x: 5940, y: 5300 }, { x: 5840, y: 5950 }
  ],
  w: 100, id: 'residential-loop'
};
/* North Homes: a lane outside the pushed-in north bypass, with a row of
   homes facing it and back gardens against the ring. */
const NORTH_BYPASS_LANE: Road = {
  points: [
    { x: 1450, y: 120 }, { x: 1750, y: 60 }, { x: 2050, y: 120 },
    { x: 2350, y: 60 }, { x: 2650, y: 120 }, { x: 2950, y: 60 },
    { x: 3250, y: 120 }, { x: 3550, y: 60 }, { x: 3850, y: 120 },
    { x: 4150, y: 60 }, { x: 4450, y: 120 }, { x: 4750, y: 60 },
    { x: 5050, y: 120 }, { x: 5350, y: 60 }, { x: 5650, y: 120 },
    { x: 5950, y: 60 }, { x: 6250, y: 120 }, { x: 6550, y: 60 },
    { x: 6850, y: 120 }, { x: 7150, y: 60 }, { x: 7350, y: 120 }
  ],
  w: 90, id: 'north-bypass-lane'
};
const NORTH_WEST_LINK: Road = {
  points: [{ x: 1450, y: 120 }, { x: 1100, y: 1020 }], w: 90, id: 'north-west-link'
};
const NORTH_EAST_LINK: Road = {
  // swings outside the last home and joins the ring at the north-east corner
  points: [{ x: 7350, y: 120 }, { x: 7500, y: 300 }, { x: 7500, y: 1020 }, { x: 6980, y: 1020 }],
  w: 90, id: 'north-east-link'
};
/* West Terraces: a north-south lane between the West Avenue and Main Street,
   serving three homes on its west side. */
const WEST_TERRACE: Road = {
  points: [
    { x: 1800, y: 3840 }, { x: 1700, y: 4250 }, { x: 1800, y: 4700 },
    { x: 1690, y: 5150 }, { x: 1780, y: 5600 }, { x: 1710, y: 5970 }
  ],
  w: 100, id: 'west-terrace'
};
/* West Mews: a shallow arch off the ring and the West Avenue, with two homes
   on the old cemetery block and their gardens against the hospital. */
const WEST_MEWS: Road = {
  points: [
    { x: 600, y: 3840 }, { x: 960, y: 3760 }, { x: 2100, y: 3560 }, { x: 2330, y: 3840 }
  ],
  w: 100, id: 'west-mews'
};
/* South Terraces: a zigzag lane off Main Street, serving three homes whose
   back gardens run down to the railway. */
const SOUTH_TERRACE: Road = {
  points: [
    { x: 1780, y: 5900 }, { x: 2050, y: 5965 }, { x: 2300, y: 5880 },
    { x: 2550, y: 5965 }, { x: 2800, y: 5880 }, { x: 3050, y: 5965 },
    { x: 3300, y: 5880 }, { x: 3600, y: 5965 }, { x: 3840, y: 5900 }
  ],
  w: 100, id: 'residential-cul-de-sac'
};
/* Two short courts keep the network from becoming a pure through-route and
   give the south-west wedge the small lanes a real town has. */
const WEST_COURT: Road = {
  points: [{ x: 2400, y: 5280 }, { x: 2150, y: 5350 }, { x: 2050, y: 5500 }],
  w: 90, id: 'west-court'
};
const SOUTH_WEST_COURT: Road = {
  points: [{ x: 2080, y: 5600 }, { x: 1900, y: 5650 }, { x: 1900, y: 5800 }],
  w: 80, id: 'south-west-court'
};
/* A bent cul-de-sac off the West Avenue, serving the library and the back of
   the Main Street shops without cutting through either building. It ends
   well short of the square link so it reads as a court, not a near-miss. */
const CUL_DE_SAC: Road = {
  points: [{ x: 3100, y: 3840 }, { x: 3000, y: 4050 }, { x: 3000, y: 4200 }],
  w: 120, id: 'cul-de-sac'
};

const MAIN_CUL_DE_SAC: Road = {
  points: [{ x: 5200, y: 4480 }, { x: 5200, y: 4200 }],
  w: 100, id: 'main-cul-de-sac'
};
/* A short square link closes the west avenue into the Main, splitting the
   oversized central/SW block; it stops just short of the bent cul-de-sac. */
const SQUARE_LINK: Road = {
  points: [{ x: 3230, y: 3840 }, { x: 3230, y: 4480 }],
  w: 120, id: 'square-link'
};
/* A back lane from the north avenue to the top of the hospital drive,
   passing north of the hospital car park so it splits the huge NW half
   without cutting the lot or duplicating the drive. */
const NORTH_WEST_LANE: Road = {
  points: [{ x: 3840, y: 2715 }, { x: 2220, y: 2715 }],
  w: 60, id: 'north-west-lane'
};
/* Two diagonal streets through the open wedges of the north and south-west
   quarters, so the network is not just axis lines with small jogs. */
const NORTH_RIDGE_DIAGONAL: Road = {
  points: [{ x: 3840, y: 1500 }, { x: 5000, y: 1050 }],
  w: 100, id: 'north-ridge-diagonal'
};
/* The Main Street's south-west end used to stop 636px inside the bypass.
   This short angled link ties it to the ring, so no arterial road dead-ends. */
const MAIN_LINK: Road = {
  points: [{ x: 1600, y: 6080 }, { x: 1150, y: 6530 }], w: 150
};

const RAIL: Road = {
  points: [{ x: 700, y: 6860 }, { x: 6980, y: 6860 }],
  w: 110, kind: 'rail'
};

const PATHS: Road[] = [
  {
    points: [
      { x: 4700, y: 1200 }, { x: 5500, y: 1200 }, { x: 5700, y: 1600 }, { x: 5700, y: 2200 },
      { x: 5300, y: 2300 }, { x: 4700, y: 2300 }, { x: 4500, y: 2000 }, { x: 4500, y: 1600 }
    ],
    w: 40, kind: 'path', closed: true
  }
];

/* A short back lane between two North Homes lots ties the bypass lane to the
   ring road, so the long row reads as a street with a corner, not a wall. */
const NORTH_COURT: Road = {
  points: [{ x: 4543, y: 80 }, { x: 4543, y: 1035 }],
  w: 76, id: 'north-court'
};

const TOWN_ROADS: Road[] = [
  RING, MAIN, ...AVENUES, ...LANES, EAST_TERRACE, NORTH_BYPASS_LANE, NORTH_COURT,
  NORTH_WEST_LINK, NORTH_EAST_LINK, WEST_TERRACE, WEST_MEWS, SOUTH_TERRACE,
  WEST_COURT, SOUTH_WEST_COURT, CUL_DE_SAC, MAIN_CUL_DE_SAC, SQUARE_LINK, NORTH_WEST_LANE,
  NORTH_RIDGE_DIAGONAL, MAIN_LINK, RAIL, ...PATHS
];
/** Street centre lines that carry kerb cars and lamps. The park path and the
    railway are not roads. */
const DRIVABLE: Road[] = [
  RING, MAIN, ...AVENUES, ...LANES, EAST_TERRACE, NORTH_BYPASS_LANE, NORTH_COURT,
  NORTH_WEST_LINK, NORTH_EAST_LINK, WEST_TERRACE, WEST_MEWS, SOUTH_TERRACE,
  WEST_COURT, SOUTH_WEST_COURT, CUL_DE_SAC, MAIN_CUL_DE_SAC, SQUARE_LINK, NORTH_WEST_LANE,
  NORTH_RIDGE_DIAGONAL, MAIN_LINK
];

const TOWN_CROSSINGS = [
  { x: 3840, y: 1020, angle: 0 },
  { x: 3840, y: 6980, angle: 0 },
  { x: 6980, y: 3840, angle: Math.PI / 2 },
  { x: 600, y: 3840, angle: Math.PI / 2 },
  { x: 3840, y: 3300, angle: 0 },
  { x: 3840, y: 4380, angle: 0 },
  { x: 4480, y: 3840, angle: Math.PI / 2 },
  { x: 3200, y: 3840, angle: Math.PI / 2 },
  { x: 3200, y: 4480, angle: Math.PI / 4 },
  { x: 4480, y: 4480, angle: -Math.PI / 4 },
  { x: 3400, y: 4480, angle: 0 },
  { x: 5180, y: 3780, angle: Math.PI / 2 },
  { x: 3840, y: 5500, angle: 0 },
  { x: 5890, y: 3780, angle: 0 },
  { x: 5880, y: 5950, angle: 0 },
  { x: 1800, y: 3840, angle: Math.PI / 2 },
  { x: 1710, y: 5970, angle: Math.PI / 4 },
  { x: 1780, y: 5900, angle: Math.PI / 4 },
  { x: 3840, y: 5900, angle: 0 },
  { x: 2330, y: 3840, angle: Math.PI / 2 },
  // level crossing where the South Avenue crosses the railway
  { x: 3840, y: 6860, angle: 0 }
];

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segmentsCross(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number
): boolean {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = o(ax, ay, bx, by, cx, cy);
  const o2 = o(ax, ay, bx, by, dx, dy);
  const o3 = o(cx, cy, dx, dy, ax, ay);
  const o4 = o(cx, cy, dx, dy, bx, by);
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
}

/** Shortest distance between a segment and an axis-aligned rectangle. */
function segRectDist(
  ax: number, ay: number, bx: number, by: number,
  rx: number, ry: number, rw: number, rh: number
): number {
  const inside = (px: number, py: number): boolean =>
    px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
  if (inside(ax, ay) || inside(bx, by)) return 0;
  if (segmentsCross(ax, ay, bx, by, rx, ry, rx + rw, ry)) return 0;
  if (segmentsCross(ax, ay, bx, by, rx + rw, ry, rx + rw, ry + rh)) return 0;
  if (segmentsCross(ax, ay, bx, by, rx + rw, ry + rh, rx, ry + rh)) return 0;
  if (segmentsCross(ax, ay, bx, by, rx, ry + rh, rx, ry)) return 0;
  const pointRect = (px: number, py: number): number => Math.hypot(
    Math.max(rx - px, 0, px - (rx + rw)),
    Math.max(ry - py, 0, py - (ry + rh))
  );
  let best = Math.min(pointRect(ax, ay), pointRect(bx, by));
  for (const [cx, cy] of [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]]) {
    best = Math.min(best, segDist(cx, cy, ax, ay, bx, by));
  }
  return best;
}

function onRoad(roads: readonly Road[], x: number, y: number, pad: number): boolean {
  for (const r of roads) {
    const half = r.w / 2 + pad;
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

function roadClear(roads: readonly Road[], x: number, y: number, w: number, h: number, pad: number): boolean {
  for (const r of roads) {
    const half = r.w / 2 + pad;
    for (let i = 0; i < r.points.length - 1; i++) {
      const a = r.points[i];
      const b = r.points[i + 1];
      if (segRectDist(a.x, a.y, b.x, b.y, x, y, w, h) < half) return false;
    }
    if (r.closed && r.points.length > 2) {
      const a = r.points[r.points.length - 1];
      const b = r.points[0];
      if (segRectDist(a.x, a.y, b.x, b.y, x, y, w, h) < half) return false;
    }
  }
  return true;
}

interface TownSpec {
  x: number;
  y: number;
  w: number;
  h: number;
  use?: string;
  tag?: string;
  landmark?: string;
  doorSide?: number;
  label?: string;
  tone?: number;
  /** which side the back garden sits on; defaults to the side opposite the door */
  gardenSide?: 'n' | 's' | 'e' | 'w';
  /** real roof form, colour and yaw for a house lot (drawn by the overhead map) */
  roof?: 'gable' | 'hip' | 'flat' | 'cross';
  roofColor?: string;
  roofAngle?: number;
}

/** The civic and commercial core. Every walk-in building names its trade and
    the side its front door faces, so the town reads as a plan, not a hash. */
const TOWN_BUILDINGS: TownSpec[] = [
  { x: 4000, y: 2920, w: 900, h: 600, use: 'office', doorSide: 2, label: 'TOWN HALL' },
  { x: 2800, y: 1800, w: 800, h: 650, use: 'warehouse', doorSide: 2, label: 'FIRE DEPT' },
  // the library moves to a small civic lot beside the park path; its old lot
  // becomes a home on the West Terraces edge
  { x: 4600, y: 2360, w: 300, h: 450, use: 'office', doorSide: 2, label: 'LIBRARY', tag: 'library' },
  // the school steps south with the pushed-in north bypass; it keeps a 20px
  // gap to the hospital and a 34px gap to the fire station
  { x: 2700, y: 1166, w: 1000, h: 600, use: 'warehouse', doorSide: 0, label: 'LINCOLN HIGH', tag: 'school' },
  { x: 2329, y: 3000, w: 700, h: 650, use: 'clinic', doorSide: 0, label: 'CLINIC' },
  { x: 3069, y: 2900, w: 600, h: 500, use: 'shop', doorSide: 0, label: 'PHARMACY', tag: 'pharmacy' },
  // the west end of the high street: the deep lot carries the general store's
  // sales floor and its audited 18-piece stock room behind the frontage
  { x: 2900, y: 5080, w: 810, h: 650, use: 'shop', doorSide: 0, label: 'GENERAL STORE' },
  { x: 4600, y: 4650, w: 1100, h: 700, use: 'shop', doorSide: 0, label: 'SUPERMARKET' },
  // the former gas lot is now the diner: 650px of depth gives the kitchen a
  // service hall and the 20-piece staff bath its baseline
  { x: 3980, y: 4650, w: 600, h: 650, use: 'diner', doorSide: 0, label: 'DINER' },
  { x: 4050, y: 6500, w: 800, h: 200, tag: 'station', landmark: 'station', doorSide: 0, label: 'RAIL STATION' },
  // the garage and the station forecourt take the 810px depth the car wash
  // needs for its shop floor and stock/back room
  { x: 3990, y: 5400, w: 810, h: 400, use: 'shop', tag: 'carwash', doorSide: 0, label: 'GUN SHOP' },
  // garages and service sheds: solid utility buildings, the way a real town
  // keeps its depots, buses and plows out of the shopfront row
  { x: 4100, y: 1600, w: 300, h: 180, tag: 'garage', label: 'BUS GARAGE' },
  { x: 4820, y: 5380, w: 400, h: 250, tag: 'garage', label: 'GARAGE' },
  { x: 5750, y: 6250, w: 400, h: 300, tag: 'garage', label: 'INDUSTRIAL GARAGE' },
  // The bypass service strip: the civic and commercial buildings that used to
  // sit on the east strip move out to the ring, leaving the interior for the
  // East Terraces homes. Each shell is shallow enough for the 460px verge.
  { x: 7190, y: 1700, w: 420, h: 400, use: 'office', doorSide: 3, label: 'BANK', tag: 'bank' },
  { x: 7190, y: 2130, w: 420, h: 400, use: 'shop', doorSide: 3, label: 'HARDWARE', tag: 'hardware' },
  { x: 7190, y: 2560, w: 420, h: 400, tag: 'church', landmark: 'church', doorSide: 3, label: "ST. MARY'S" },
  { x: 7190, y: 2990, w: 420, h: 400, use: 'office', doorSide: 3, label: 'POST OFFICE', tag: 'postoffice' },
  { x: 7190, y: 3420, w: 420, h: 400, use: 'office', doorSide: 3, label: 'POLICE', tag: 'police' },
  { x: 7190, y: 3850, w: 420, h: 400, tag: 'motel', landmark: 'motel', doorSide: 3, label: 'MOTEL' },
  { x: 7190, y: 4280, w: 420, h: 400, tag: 'cinema', landmark: 'cinema', doorSide: 3, label: 'CINEMA' },
  { x: 7190, y: 4710, w: 420, h: 400, tag: 'gas', landmark: 'gas', doorSide: 3, label: 'GAS' },
  // the works move to the bypass verge; the old industrial lot becomes a
  // worker's home on the industrial lane
  { x: 7190, y: 5640, w: 420, h: 600, use: 'warehouse', doorSide: 3, label: 'INDUSTRIAL PARK', tag: 'warehouse' },
  { x: 6170, y: 6075, w: 300, h: 300, use: 'warehouse', doorSide: 0, label: 'WORKS SHED', tag: 'warehouse' },
  { x: 7190, y: 6270, w: 420, h: 300, tag: 'garage', label: 'INDUSTRIAL GARAGE' }
];

/** Homes on the quiet edges. Each one is a real walk-in house. */
export const TOWN_HOUSES: TownSpec[] = [
  // North Homes: eight lots of different widths, depths and setbacks, facing
  // the bypass lane. Real roof data drives the overhead drawing.
  { x: 1508, y: 200, w: 820, h: 560, use: 'house', doorSide: 0, tag: 'house', roof: 'cross', roofColor: '#9c5642' },
  { x: 2350, y: 200, w: 580, h: 590, use: 'house', doorSide: 0, tag: 'house', roof: 'hip', roofColor: '#4d6070' },
  { x: 3073, y: 200, w: 580, h: 600, use: 'house', doorSide: 0, tag: 'house', roof: 'flat', roofColor: '#5b6e50' },
  { x: 3728, y: 200, w: 740, h: 590, use: 'house', doorSide: 0, tag: 'house', roof: 'gable', roofColor: '#6f5b47' },
  { x: 4618, y: 230, w: 600, h: 600, use: 'house', doorSide: 0, tag: 'house', roof: 'cross', roofColor: '#3f6b68' },
  { x: 5323, y: 250, w: 620, h: 540, use: 'house', doorSide: 0, tag: 'house', roof: 'hip', roofColor: '#9a6a47' },
  { x: 5983, y: 205, w: 580, h: 610, use: 'house', doorSide: 0, tag: 'house', roof: 'gable', roofColor: '#928875' },
  { x: 6625, y: 250, w: 640, h: 560, use: 'house', doorSide: 0, gardenSide: 'e', tag: 'house', roof: 'cross', roofColor: '#44474a', roofAngle: 9 },
  // East Terraces: four homes north of East Avenue, three south of it; the
  // deep lots give narrow frontages through to broad detached houses.
  { x: 6040, y: 1235, w: 760, h: 520, use: 'house', doorSide: 3, gardenSide: 'n', tag: 'house', roof: 'cross', roofColor: '#9a6a47', roofAngle: 6 },
  { x: 5965, y: 1818, w: 810, h: 460, use: 'house', doorSide: 3, tag: 'house', roof: 'gable', roofColor: '#4d6070' },
  { x: 5990, y: 2359, w: 840, h: 800, use: 'house', doorSide: 3, gardenSide: 'n', tag: 'house', roof: 'hip', roofColor: '#5b6e50' },
  { x: 6020, y: 3182, w: 680, h: 520, use: 'house', doorSide: 3, tag: 'house', roof: 'flat', roofColor: '#7e4a44' },
  { x: 6040, y: 3970, w: 700, h: 540, use: 'house', doorSide: 3, tag: 'house', roof: 'cross', roofColor: '#928875' },
  { x: 6012, y: 4580, w: 740, h: 620, use: 'house', doorSide: 3, tag: 'house', roof: 'gable', roofColor: '#44474a' },
  { x: 6047, y: 5330, w: 740, h: 460, use: 'house', doorSide: 3, gardenSide: 'n', tag: 'house', roof: 'hip', roofColor: '#3f6b68', roofAngle: -5.5 },
  // East Terraces west infill: two homes on the old police lot, facing east.
  { x: 4950, y: 2400, w: 660, h: 520, use: 'house', doorSide: 1, gardenSide: 'n', tag: 'house', roof: 'gable', roofColor: '#7e4a44' },
  { x: 4970, y: 3020, w: 700, h: 520, use: 'house', doorSide: 1, gardenSide: 's', tag: 'house', roof: 'hip', roofColor: '#5c6b76', roofAngle: -12 },
  // West Terraces: three homes on the west side of the new lane.
  { x: 810, y: 4040, w: 750, h: 540, use: 'house', doorSide: 1, tag: 'house', roof: 'hip', roofColor: '#5b6e50', roofAngle: -11 },
  { x: 780, y: 4670, w: 820, h: 620, use: 'house', doorSide: 1, tag: 'house', roof: 'gable', roofColor: '#6f5b47' },
  { x: 820, y: 5380, w: 760, h: 460, use: 'house', doorSide: 1, tag: 'house', roof: 'cross', roofColor: '#4d6070' },
  // West Mews: two homes on the old cemetery block, facing the arch lane.
  { x: 800, y: 2630, w: 460, h: 880, use: 'house', doorSide: 2, tag: 'house', roof: 'gable', roofColor: '#9c5642' },
  { x: 1350, y: 2832, w: 600, h: 600, use: 'house', doorSide: 2, tag: 'house', roof: 'hip', roofColor: '#5c6b76', roofAngle: -11 },
  // South Terraces: three homes above the railway, facing the zigzag lane.
  { x: 1848, y: 6065, w: 580, h: 620, use: 'house', doorSide: 0, tag: 'house', roof: 'cross', roofColor: '#5b6e50' },
  { x: 2540, y: 6055, w: 540, h: 680, use: 'house', doorSide: 0, tag: 'house', roof: 'gable', roofColor: '#7e4a44' },
  { x: 3130, y: 6060, w: 580, h: 640, use: 'house', doorSide: 0, tag: 'house', roof: 'flat', roofColor: '#6f5b47' },
  // the works house on the industrial lane, on the old industrial lot
  { x: 5000, y: 6100, w: 700, h: 560, use: 'house', doorSide: 0, tag: 'house', roof: 'hip', roofColor: '#928875' },
  // the old library lot, now a home on the West Terraces edge
  { x: 2265, y: 3990, w: 630, h: 560, use: 'house', doorSide: 3, gardenSide: 'n', tag: 'house', roof: 'cross', roofColor: '#9a6a47' },
  // a corner lot facing the north-west link, tucked at an angle to the road
  { x: 280, y: 250, w: 740, h: 520, use: 'house', doorSide: 1, tag: 'house', roof: 'hip', roofColor: '#4d6070', roofAngle: -14 },
  // the two original homes that stay
  { x: 940, y: 1680, w: 560, h: 620, use: 'house', doorSide: 3, gardenSide: 's', tag: 'house', roof: 'gable', roofColor: '#5c6b76' },
  { x: 3980, y: 2300, w: 580, h: 600, use: 'house', doorSide: 3, gardenSide: 'n', tag: 'house', roof: 'hip', roofColor: '#7e4a44' }
];

export function genWorld(seed: number): World {
  const steps = worldSteps(seed);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** A town in pieces, one building at a time; see `carveSteps`. */
export function* worldSteps(seed: number): Generator<void, World> {
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const roads = TOWN_ROADS;
  const rects: WorldRect[] = [];
  const circles: WorldCircle[] = [];
  const lamps: World['lamps'] = [];
  const triggers: WorldTrigger[] = [];
  const labels: WorldLabel[] = [];
  const wallMarks: WallMark[] = [];
  const props: WorldProp[] = [];

  /* ---- Mercy General: one guaranteed large building on the north-west edge.
     It is pushed first, so no procedural building can take its corner. ---- */
  const HOSP = { x: 1580, y: 1580, w: 1100, h: 1050 };
  const hospitalDetail: WorldRect['detail'] = [];
  for (let i = 0; i < 5; i++) {
    hospitalDetail.push({ x: HOSP.x + 80 + i * 190, y: HOSP.y + 150, w: 96, h: 44, glass: true });
    hospitalDetail.push({ x: HOSP.x + 80 + i * 190, y: HOSP.y + 600, w: 96, h: 44, glass: true });
  }
  hospitalDetail.push({ x: HOSP.x + 450, y: HOSP.y + 420, w: 200, h: 150, glass: true });
  rects.push({
    x: HOSP.x, y: HOSP.y, w: HOSP.w, h: HOSP.h,
    kind: 'building', tone: 0.52, detail: hospitalDetail, angle: 0, color: '#7c8a85', tag: 'hospital',
    door: { x: 2074, y: 2612, w: 142, h: 96, side: 2 }
  });
  triggers.push({
    kind: 'enter-hospital', x: 2074, y: 2612, w: 142, h: 96,
    label: 'ENTER MERCY GENERAL'
  });
  labels.push({ x: 2145, y: 2722, text: 'MERCY GENERAL  ·  EMERGENCY', size: 22, color: 'rgba(228,222,206,0.26)', role: 'major' });
  labels.push({ x: 2145, y: 2748, text: 'AMBULANCE BAY  ·  KEEP CLEAR', size: 13, color: 'rgba(228,222,206,0.18)' });
  labels.push({ x: 2145, y: 2780, text: '▲  EMERGENCY ENTRANCE  ▲', size: 14, color: 'rgba(232,180,90,0.52)' });

  const apron = { x: 1985, y: 2604, w: 320, h: 170 };

  /* ---- the square, the park and the works: fixed public ground ---- */
  rects.push({ x: 3300, y: 3500, w: 1060, h: 780, kind: 'plaza', tone: 0.5, detail: [], angle: 0, pass: true });
  circles.push({ x: 3450, y: 3950, r: 110, kind: 'fountain', seed: rand() });
  rects.push({ x: 4230, y: 3650, w: 80, h: 80, kind: 'statue', tone: 0.5, detail: [], angle: 0 });
  for (const [bx, by] of [[3450, 3550], [4250, 3550], [3450, 4200], [4250, 4200], [3700, 4250], [4000, 4250]]) {
    rects.push({ x: bx, y: by, w: 62, h: 22, kind: 'parkbench', tone: 0.5, detail: [], angle: 0 });
  }
  for (const [px, py] of [[3380, 3580], [4320, 3580], [3380, 4180], [4320, 4180]]) {
    rects.push({ x: px, y: py, w: 40, h: 40, kind: 'planter', tone: 0.5, detail: [], angle: 0 });
  }
  rects.push({ x: 3350, y: 4200, w: 180, h: 60, kind: 'busstop', tone: 0.5, detail: [], angle: 0 });
  rects.push({ x: 4200, y: 3600, w: 100, h: 80, kind: 'kiosk', tone: 0.5, detail: [], angle: 0 });

  circles.push({ x: 5100, y: 1900, r: 260, kind: 'pond', seed: rand() });
  rects.push({ x: 4750, y: 1400, w: 200, h: 200, kind: 'bandstand', tone: 0.5, detail: [], angle: 0 });
  rects.push({ x: 4700, y: 2350, w: 300, h: 300, kind: 'playground', tone: 0.5, detail: [], angle: 0, pass: true });
  // a second, smaller play garden inside Riverside Park: the pocket park
  rects.push({ x: 5430, y: 1710, w: 190, h: 180, kind: 'playground', tone: 0.5, detail: [], angle: 0, pass: true });
  for (const [bx, by] of [[5100, 1580], [5100, 2180], [4780, 1900], [5420, 1900]]) {
    rects.push({ x: bx - 31, y: by - 11, w: 62, h: 22, kind: 'parkbench', tone: 0.5, detail: [], angle: 0 });
  }

  circles.push({ x: 6400, y: 6600, r: 150, kind: 'watertower', seed: rand() });
  rects.push({ x: 3960, y: 6700, w: 640, h: 45, kind: 'platform', tone: 0.5, detail: [], angle: 0, pass: true });
  rects.push({ x: 4800, y: 6755, w: 260, h: 90, kind: 'train', tone: 0.5, detail: [], angle: 0 });
  rects.push({ x: 5100, y: 6755, w: 300, h: 90, kind: 'train', tone: 0.5, detail: [], angle: 0 });
  rects.push({ x: 5450, y: 6755, w: 300, h: 90, kind: 'train', tone: 0.5, detail: [], angle: 0 });

  // parking: the supermarket lot and two bays on the bypass service strip
  rects.push({ x: 4600, y: 5350, w: 1100, h: 300, kind: 'parking', tone: 0.5, detail: [], angle: 0, pass: true });
  rects.push({ x: 7190, y: 5100, w: 420, h: 220, kind: 'parking', tone: 0.5, detail: [], angle: 0, pass: true });
  rects.push({ x: 7190, y: 5340, w: 420, h: 220, kind: 'parking', tone: 0.5, detail: [], angle: 0, pass: true });
  rects.push({ x: 2300, y: 1800, w: 400, h: 200, kind: 'track', tone: 0.5, detail: [], angle: 0, pass: true });

  const canPlace = (x: number, y: number, w: number, h: number, pad: number): boolean => {
    if (x < 60 || y < 60 || x + w > WORLD_W - 60 || y + h > WORLD_H - 60) return false;
    if (!roadClear(roads, x, y, w, h, Math.max(pad, 34))) return false;
    if (rects.some((q) => !q.pass && rectsOverlap(x - pad, y - pad, w + pad * 2, h + pad * 2, q.x, q.y, q.w, q.h))) return false;
    if (circleRect(apron.x + apron.w / 2, apron.y + apron.h / 2, apron.w / 2, x, y, w, h)) return false;
    if (circleRect(3840, 3840, 300, x, y, w, h)) return false;
    for (const c of circles) if (circleRect(c.x, c.y, c.r + pad, x, y, w, h)) return false;
    return true;
  };

  const roadHit = (x: number, y: number, w: number, h: number, pad: number): string => {
    for (let ri = 0; ri < roads.length; ri++) {
      const r = roads[ri];
      const half = r.w / 2 + Math.max(pad, 34);
      for (let i = 0; i < r.points.length - 1; i++) {
        const a = r.points[i];
        const b = r.points[i + 1];
        if (segRectDist(a.x, a.y, b.x, b.y, x, y, w, h) < half) return `road ${ri} ${r.kind ?? 'street'} seg ${i}`;
      }
      if (r.closed && r.points.length > 2) {
        const a = r.points[r.points.length - 1];
        const b = r.points[0];
        if (segRectDist(a.x, a.y, b.x, b.y, x, y, w, h) < half) return `road ${ri} ${r.kind ?? 'street'} close`;
      }
    }
    return 'road';
  };

  const why = (x: number, y: number, w: number, h: number, pad: number): string => {
    if (x < 60 || y < 60 || x + w > WORLD_W - 60 || y + h > WORLD_H - 60) return 'bounds';
    if (!roadClear(roads, x, y, w, h, Math.max(pad, 34))) return roadHit(x, y, w, h, pad);
    const hit = rects.find((q) => !q.pass &&
      rectsOverlap(x - pad, y - pad, w + pad * 2, h + pad * 2, q.x, q.y, q.w, q.h));
    if (hit) return `rect ${hit.kind} ${hit.x},${hit.y}`;
    if (circleRect(apron.x + apron.w / 2, apron.y + apron.h / 2, apron.w / 2, x, y, w, h)) return 'apron';
    if (circleRect(3840, 3840, 300, x, y, w, h)) return 'spawn';
    for (const c of circles) {
      if (circleRect(c.x, c.y, c.r + pad, x, y, w, h)) return `circle ${c.kind}`;
    }
    return 'ok';
  };

  const MAJOR_LABELS = new Set([
    'TOWN HALL', 'POLICE', 'FIRE DEPT', 'LIBRARY', 'BANK', 'POST OFFICE',
    'LINCOLN HIGH', 'CLINIC', 'PHARMACY', 'HARDWARE', 'GENERAL STORE',
    'SUPERMARKET', 'DINER', 'INDUSTRIAL PARK', "ST. MARY'S", 'CINEMA',
    'MOTEL', 'GAS', 'RAIL STATION', 'CAR WASH', 'BUS GARAGE'
  ]);
  const place = (s: TownSpec): boolean => {
    const angle = s.use === 'house' && s.roofAngle ? (s.roofAngle * Math.PI) / 180 : 0;
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    const aabb = angle ? aabbOfObb(cx, cy, s.w, s.h, angle) : { x: s.x, y: s.y, w: s.w, h: s.h };
    if (!canPlace(aabb.x, aabb.y, aabb.w, aabb.h, 20)) {
      console.warn(`town: ${s.label ?? s.use ?? s.tag} at ${s.x},${s.y} does not fit (${why(aabb.x, aabb.y, aabb.w, aabb.h, 20)})`);
      return false;
    }
    const details: WorldRect['detail'] = [];
    const dn = 2 + Math.floor(rand() * 4);
    for (let d = 0; d < dn; d++) {
      const dw = 20 + rand() * 42;
      const dh = 16 + rand() * 34;
      details.push({
        x: s.x + 12 + rand() * Math.max(1, s.w - dw - 24),
        y: s.y + 12 + rand() * Math.max(1, s.h - dh - 24),
        w: dw, h: dh, glass: rand() < 0.72
      });
    }
    rects.push({
      x: aabb.x, y: aabb.y, w: aabb.w, h: aabb.h, kind: 'building', tone: s.tone ?? rand(),
      detail: details, angle,
      rw: angle ? s.w : undefined, rh: angle ? s.h : undefined,
      rotCos: angle ? Math.cos(angle) : undefined, rotSin: angle ? Math.sin(angle) : undefined,
      tag: s.tag, landmark: s.landmark, use: s.use, doorSide: s.doorSide,
      roofForm: s.use === 'house' ? s.roof : undefined,
      roofColor: s.use === 'house' ? s.roofColor : undefined
    });
    if (s.label) {
      const side = s.doorSide ?? 2;
      const lx = side === 1 ? s.x + s.w + 70 : side === 3 ? s.x - 70 : s.x + s.w / 2;
      const ly = side === 0 ? s.y - 40 : side === 2 ? s.y + s.h + 50 : s.y + s.h / 2;
      labels.push({
        x: lx, y: ly, text: s.label, size: 18, color: 'rgba(228,222,206,0.30)',
        role: MAJOR_LABELS.has(s.label) ? 'major' : undefined
      });
    }
    return true;
  };

  for (const s of TOWN_BUILDINGS) place(s);
  const placedHouses = TOWN_HOUSES.filter((s) => place(s));

  /* ---- every home gets a front yard, a back garden, a fence and a mailbox.
     These are passable ground shapes plus small solid details, so the row
     reads as lived-in housing from above without blocking the walk-in. ---- */
  const houseRand = mulberry32((seed ^ 0x5bd1e995) >>> 0);
  const houseLots = new Map<TownSpec, { rects: WorldRect[]; props: WorldProp[] }>();
  const pendingPaths: { q: WorldRect; cx: number; cy: number; angle: number }[] = [];
  const placements = rects.filter((r) => r.kind === 'building');
  const pathRoadSegs: { ax: number; ay: number; bx: number; by: number; half: number }[] = [];
  for (const r of roads) {
    const pts = r.closed ? [...r.points, r.points[0]] : r.points;
    for (let i = 0; i < pts.length - 1; i++) {
      if (Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y) < 1) continue;
      pathRoadSegs.push({ ax: pts[i].x, ay: pts[i].y, bx: pts[i + 1].x, by: pts[i + 1].y, half: r.w / 2 });
    }
  }
  const FRONT_PATH_W = 56;
  const FRONT_PATH_STRIPS = 8;
  const MAX_FRONT_PATH = 1200;
  const addHouseDetails = (s: TownSpec): void => {
    const lotRectStart = rects.length;
    const lotPropStart = props.length;
    const side = s.doorSide ?? 2;
    const front = side === 0
      ? { x: s.x + 20, y: s.y - 34, w: s.w - 40, h: 30 }
      : side === 2
        ? { x: s.x + 20, y: s.y + s.h + 4, w: s.w - 40, h: 30 }
        : side === 1
          ? { x: s.x + s.w + 4, y: s.y + 20, w: 30, h: s.h - 40 }
          : { x: s.x - 34, y: s.y + 20, w: 30, h: s.h - 40 };
    rects.push({ ...front, kind: 'yard', tone: 0.5, detail: [], angle: 0, pass: true, face: side });
    // Rotated corner lots and the narrow West Mews frontage get a real paved
    // front path in the house's own local frame. Each strip runs from the door
    // threshold line out to the street edge; the strips stop exactly at the
    // nearest carriageway boundary, so the path follows a curved or oblique
    // kerb without ever crossing into the road interior.
    const lotAngle = s.use === 'house' && s.roofAngle ? (s.roofAngle * Math.PI) / 180 : 0;
    const narrowLot = s.w <= 500 && s.h >= 720;
    if (s.use === 'house' && (lotAngle !== 0 || narrowLot)) {
      const cx = s.x + s.w / 2;
      const cy = s.y + s.h / 2;
      const stripW = FRONT_PATH_W / FRONT_PATH_STRIPS;
      const stripAt = (t0: number, t1: number, length: number): { x: number; y: number; w: number; h: number } => {
        if (side === 0) return { x: cx + t0, y: s.y - 8 - length, w: t1 - t0, h: length };
        if (side === 2) return { x: cx + t0, y: s.y + s.h + 8, w: t1 - t0, h: length };
        if (side === 1) return { x: s.x + s.w + 8, y: cy + t0, w: length, h: t1 - t0 };
        return { x: s.x - 8 - length, y: cy + t0, w: length, h: t1 - t0 };
      };
      const stripWorld = (rect: { x: number; y: number; w: number; h: number }): WorldRect =>
        lotAngle !== 0
          ? { ...rotateRectAround(rect, cx, cy, lotAngle), kind: 'path', tone: 0.5, detail: [], pass: true, tag: 'front-path', face: side } as WorldRect
          : { ...rect, kind: 'path', tone: 0.5, detail: [], angle: 0, pass: true, tag: 'front-path', face: side };
      // Only nearby road segments and buildings can touch a front path; the
      // coarse prefilter keeps path generation cheap (well inside the cold
      // generation budget) without changing the exact clearance test.
      const reach = MAX_FRONT_PATH + 240;
      const nearRoadSegs = pathRoadSegs.filter((sg) =>
        Math.max(sg.ax, sg.bx) >= s.x - reach && Math.min(sg.ax, sg.bx) <= s.x + s.w + reach &&
        Math.max(sg.ay, sg.by) >= s.y - reach && Math.min(sg.ay, sg.by) <= s.y + s.h + reach);
      const nearPlacements = placements.filter((b) =>
        b.x + b.w >= s.x - reach && b.x <= s.x + s.w + reach &&
        b.y + b.h >= s.y - reach && b.y <= s.y + s.h + reach);
      const clearOfRoadsAndBuildings = (q: WorldRect): boolean =>
        nearRoadSegs.every((sg) => frameSegDist(q, sg.ax, sg.ay, sg.bx, sg.by) >= sg.half - 1e-7) &&
        nearPlacements.every((b) => !framesOverlap(q, b));
      const pathOwner = `${Math.round(cx * 100)}:${Math.round(cy * 100)}`;
      for (let i = 0; i < FRONT_PATH_STRIPS; i++) {
        const t0 = -FRONT_PATH_W / 2 + i * stripW;
        const t1 = t0 + stripW;
        const make = (len: number): WorldRect => stripWorld(stripAt(t0, t1, len));
        let hi = 48;
        while (hi < MAX_FRONT_PATH && clearOfRoadsAndBuildings(make(hi))) {
          hi = Math.min(MAX_FRONT_PATH, hi * 2);
        }
        let lo = 0;
        if (clearOfRoadsAndBuildings(make(hi))) {
          lo = hi; // safe all the way to the cap
        } else {
          for (let k = 0; k < 22; k++) {
            const mid = (lo + hi) / 2;
            if (clearOfRoadsAndBuildings(make(mid))) lo = mid;
            else hi = mid;
          }
        }
        if (lo < 12) continue;
        const local = stripAt(t0, t1, lo);
        pendingPaths.push({
          q: { ...local, kind: 'path', tone: 0.5, detail: [], angle: 0, pass: true, tag: 'front-path', face: side, pathOf: pathOwner },
          cx, cy, angle: lotAngle
        });
      }
    }
    const gs = s.gardenSide ?? (side === 0 ? 's' : side === 2 ? 'n' : side === 1 ? 'w' : 'e');
    // Keep every back garden at least 28,200px² even on the narrow lots.
    const gDepth = Math.max(48, Math.ceil(28200 / (gs === 'n' || gs === 's' ? s.w - 32 : s.h - 32)));
    const back = gs === 's'
      ? { x: s.x + 16, y: s.y + s.h + 8, w: s.w - 32, h: gDepth }
      : gs === 'n'
        ? { x: s.x + 16, y: s.y - 8 - gDepth, w: s.w - 32, h: gDepth }
        : gs === 'w'
          ? { x: s.x - 8 - gDepth, y: s.y + 16, w: gDepth, h: s.h - 32 }
          : { x: s.x + s.w + 8, y: s.y + 16, w: gDepth, h: s.h - 32 };
    rects.push({ ...back, kind: 'garden', tone: 0.5, detail: [], angle: 0, pass: true });
    // a low back fence, only where it stays clear of the carriageway
    const fence = gs === 's'
      ? { x: s.x + 20, y: s.y + s.h + gDepth + 6, w: s.w - 40, h: 10 }
      : gs === 'n'
        ? { x: s.x + 20, y: s.y - gDepth - 16, w: s.w - 40, h: 10 }
        : gs === 'w'
          ? { x: s.x - gDepth - 16, y: s.y + 20, w: 10, h: s.h - 40 }
          : { x: s.x + s.w + gDepth + 6, y: s.y + 20, w: 10, h: s.h - 40 };
    // House-lot details use their own stream, so lot edits never disturb the
    // shared town stream that places street props and greenery.
    const fenceTone = houseRand();
    if (!onRoad(roads, fence.x + fence.w / 2, fence.y + fence.h / 2, 12)) {
      rects.push({ ...fence, kind: 'fence', tone: fenceTone, detail: [], angle: 0 });
    }
    const planters = side === 0
      ? [[s.x + 8, s.y - 30], [s.x + s.w - 32, s.y - 30]]
      : side === 2
        ? [[s.x + 8, s.y + s.h + 6], [s.x + s.w - 32, s.y + s.h + 6]]
        : side === 1
          ? [[s.x + s.w + 6, s.y + 8], [s.x + s.w + 6, s.y + s.h - 32]]
          : [[s.x - 30, s.y + 8], [s.x - 30, s.y + s.h - 32]];
    for (const [px, py] of planters) {
      rects.push({ x: px, y: py, w: 24, h: 24, kind: 'planter', tone: 0.5, detail: [], angle: 0 });
    }
    const mx = side === 1 ? s.x + s.w + 24 : side === 3 ? s.x - 24 : s.x + s.w / 2;
    const my = side === 0 ? s.y - 24 : side === 2 ? s.y + s.h + 24 : s.y + s.h / 2;
    props.push({ x: mx, y: my, kind: 'mailbox', seed: houseRand() });
    houseLots.set(s, { rects: rects.slice(lotRectStart), props: props.slice(lotPropStart) });
  };
  for (const s of placedHouses) addHouseDetails(s);
  // Row-break greens: every house-scale gap between neighbouring frontages
  // becomes a shared green or footpath. Each is inset from the houses, so no
  // strip ever crosses or touches a building footprint, and lane gaps stay road.
  for (let i = 0; i < placedHouses.length; i++) {
    for (let j = i + 1; j < placedHouses.length; j++) {
      const a = placedHouses[i];
      const b = placedHouses[j];
      // A rotated lot owns its gap in its own turned frame; the straight
      // row-break green pass only fills gaps between axis-aligned frontages.
      if ((a.roofAngle ?? 0) !== 0 || (b.roofAngle ?? 0) !== 0) continue;
      if ((a.doorSide ?? 2) !== (b.doorSide ?? 2)) continue;
      const ds = a.doorSide ?? 2;
      let gap: { x: number; y: number; w: number; h: number } | null = null;
      if (ds === 0 || ds === 2) {
        if (Math.abs(a.y - b.y) > 160) continue;
        const [l, r] = a.x <= b.x ? [a, b] : [b, a];
        const g = r.x - (l.x + l.w);
        const y0 = Math.max(l.y, r.y) + 24;
        const y1 = Math.min(l.y + l.h, r.y + r.h) - 24;
        const blocked = placedHouses.some((o) => o !== a && o !== b &&
          (o.doorSide ?? 2) === ds && Math.abs(o.y - l.y) <= 160 &&
          o.x > l.x && o.x < r.x);
        if (!blocked && g >= 56 && g <= 280 && y1 - y0 >= 260) {
          gap = { x: l.x + l.w + 14, y: y0, w: g - 28, h: y1 - y0 };
        }
      } else {
        if (Math.abs(a.x - b.x) > 160) continue;
        const [t, u] = a.y <= b.y ? [a, b] : [b, a];
        const g = u.y - (t.y + t.h);
        const x0 = Math.max(t.x, u.x) + 24;
        const x1 = Math.min(t.x + t.w, u.x + u.w) - 24;
        const blocked = placedHouses.some((o) => o !== a && o !== b &&
          (o.doorSide ?? 2) === ds && Math.abs(o.x - t.x) <= 160 &&
          o.y > t.y && o.y < u.y);
        if (!blocked && g >= 56 && g <= 280 && x1 - x0 >= 260) {
          gap = { x: x0, y: t.y + t.h + 14, w: x1 - x0, h: g - 28 };
        }
      }
      if (!gap || gap.w < 28 || gap.h < 28) continue;
      if (!roadClear(roads, gap.x, gap.y, gap.w, gap.h, 2)) continue;
      rects.push({
        ...gap, kind: 'garden', tone: 0.5, detail: [], angle: 0, pass: true, tag: 'row-green'
      });
    }
  }

  /* ---- high-street register: awnings, shop signs and forecourt planters.
     These are passable street furniture, not buildings, so they never touch
     the walk-in carve or the road-clearance test for the shops. ---- */
  for (const [mx, my, mw] of [[2890, 5035, 810], [3970, 4610, 600], [4640, 4555, 1100]]) {
    rects.push({ x: mx, y: my, w: mw, h: 40, kind: 'marquee', tone: 0.5, detail: [], angle: 0, pass: true });
  }
  for (const [sx, sy] of [[2920, 5000], [4000, 4625], [4670, 4510]]) {
    props.push({ x: sx, y: sy, kind: 'sign', seed: rand() });
  }
  for (const [px, py] of [[3070, 4990], [4160, 4620], [5100, 4490]]) {
    rects.push({ x: px, y: py, w: 34, h: 34, kind: 'planter', tone: 0.5, detail: [], angle: 0 });
  }

  /* ---- fences: a wall with one gate, tactical cover ---- */
  const fenceYard = (x: number, y: number, w: number, h: number, gate: 'n' | 's' | 'e' | 'w', gateW: number): void => {
    const t = 14;
    const add = (fx: number, fy: number, fw: number, fh: number): void => {
      rects.push({ x: fx, y: fy, w: fw, h: fh, kind: 'fence', tone: rand(), detail: [], angle: 0 });
    };
    const gx = gate === 'e' ? x + w - t : gate === 'w' ? x : x + (w - gateW) / 2;
    const gy = gate === 'n' ? y : gate === 's' ? y + h - t : y + (h - gateW) / 2;
    if (gate === 'n') {
      add(x, y, gx - x, t);
      add(gx + gateW, y, x + w - gx - gateW, t);
    } else add(x, y, w, t);
    if (gate === 's') {
      add(x, y + h - t, gx - x, t);
      add(gx + gateW, y + h - t, x + w - gx - gateW, t);
    } else add(x, y + h - t, w, t);
    if (gate === 'w') {
      add(x, y, t, gy - y);
      add(x, gy + gateW, t, y + h - gy - gateW);
    } else add(x, y, t, h);
    if (gate === 'e') {
      add(x + w - t, y, t, gy - y);
      add(x + w - t, gy + gateW, t, y + h - gy - gateW);
    } else add(x + w - t, y, t, h);
  };

  // cemetery, moved to the quiet outer west verge
  fenceYard(40, 4100, 480, 900, 'e', 120);
  for (let gy = 0; gy < 8; gy++) {
    for (let gx = 0; gx < 4; gx++) {
      props.push({ x: 100 + gx * 90, y: 4180 + gy * 95, kind: 'grave', seed: rand() });
    }
  }
  labels.push({ x: 280, y: 5000, text: 'CEMETERY', size: 16, color: 'rgba(228,222,206,0.24)', role: 'major' });
  // the square is named once, by its OLD TOWN SQUARE district caption below;
  // a second 'TOWN SQUARE' at the same point printed the two names on top of each other
  labels.push({ x: 5280, y: 1520, text: 'RIVERSIDE PARK', size: 20, color: 'rgba(228,222,206,0.24)', role: 'major' });
  labels.push({ x: 5520, y: 1600, text: 'POCKET PARK', size: 14, color: 'rgba(228,222,206,0.24)', role: 'major' });

  // neighbourhood captions: the overview derives every district from these
  const district = (text: string, x: number, y: number): void => {
    labels.push({ x, y, text, size: 30, color: 'rgba(244,234,205,0.34)', role: 'district' });
  };
  district('NORTH HOMES', 4300, 430);
  district('CIVIC QUARTER', 3500, 2650);
  district('OLD TOWN SQUARE', 3850, 4300);
  district('MARKET ROW', 4400, 5050);
  district('RIVERSIDE PARK', 5300, 1150);
  district('EAST TERRACES', 6350, 3000);
  district('WEST TERRACES', 1250, 4900);
  district('WEST MEWS', 1500, 3200);
  district('SOUTH TERRACES', 2800, 6400);
  district('WORKS & RAIL', 5400, 6250);

  // scrapyard: beside the works, clear of the new homes
  fenceYard(4600, 6150, 280, 450, 'n', 140);
  for (let i = 0; i < 4; i++) {
    rects.push({
      x: 4620 + (i % 2) * 140, y: 6230 + Math.floor(i / 2) * 90, w: 110, h: 64,
      kind: 'container', tone: rand(), detail: [], angle: 0,
      color: ['#6a4a3a', '#3e5a52', '#4a4f63', '#6b5a2e'][i]
    });
  }
  labels.push({ x: 4740, y: 6260, text: 'SCRAPYARD', size: 13, color: 'rgba(228,222,206,0.24)', role: 'major' });

  // playground equipment
  props.push({ x: 4760, y: 2260, kind: 'slide', seed: rand() });
  props.push({ x: 4880, y: 2360, kind: 'swing', seed: rand() });
  props.push({ x: 4930, y: 2260, kind: 'seesaw', seed: rand() });
  // pocket park equipment
  props.push({ x: 5460, y: 1750, kind: 'slide', seed: rand() });
  props.push({ x: 5540, y: 1810, kind: 'swing', seed: rand() });
  props.push({ x: 5560, y: 1740, kind: 'seesaw', seed: rand() });

  // traffic lights at the main junctions
  for (const c of TOWN_CROSSINGS) {
    props.push({ x: c.x + 46, y: c.y + 46, kind: 'trafficlight', seed: rand() });
  }

  // porch awnings on the two original homes, so they match the new rows
  for (const [ax, ay] of [[2860, 6105], [2620, 6420]]) {
    rects.push({ x: ax, y: ay, w: 140, h: 40, kind: 'marquee', tone: 0.5, detail: [], angle: 0, pass: true });
  }

  /* ---- cars: parked along the kerb and in the lots ---- */
  const CAR_COLORS = ['#56616b', '#6b5344', '#445a4c', '#5a4a60', '#6a6553', '#4c4048'];
  const addCar = (x: number, y: number, angle: number): void => {
    const w = 74;
    const h = 34;
    if (x < 40 || y < 40 || x + w > WORLD_W - 40 || y + h > WORLD_H - 40) return;
    if (rects.some((q) => rectsOverlap(x - 8, y - 8, w + 16, h + 16, q.x, q.y, q.w, q.h))) return;
    if (circleRect(apron.x + apron.w / 2, apron.y + apron.h / 2, apron.w / 2, x, y, w, h)) return;
    rects.push({
      x, y, w, h, kind: 'car', tone: rand(), detail: [], angle,
      color: CAR_COLORS[Math.floor(rand() * CAR_COLORS.length)]
    });
  };
  for (const road of DRIVABLE) {
    for (let i = 0; i < road.points.length - 1; i++) {
      const a = road.points[i];
      const b = road.points[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const nx = -Math.sin(angle);
      const ny = Math.cos(angle);
      for (let d = 180; d < len - 120; d += 260) {
        if (rand() > 0.42) continue;
        const side = rand() < 0.5 ? 1 : -1;
        const off = road.w / 2 - 34;
        const cx = a.x + (b.x - a.x) * (d / len) + nx * off * side;
        const cy = a.y + (b.y - a.y) * (d / len) + ny * off * side;
        addCar(cx - 37, cy - 17, angle);
      }
    }
  }
  // the supermarket lot and the bypass service bays
  for (let i = 0; i < 8; i++) addCar(4740 + i * 130, 5350, 0);
  for (let i = 0; i < 3; i++) addCar(7200, 5150 + i * 70, Math.PI / 2);
  for (let i = 0; i < 3; i++) addCar(7200, 5390 + i * 70, Math.PI / 2);

  /* ---- street lamps, staggered along every street ---- */
  const addLamp = (x: number, y: number): void => {
    if (lamps.some((l) => dist(l.x, l.y, x, y) < 210)) return;
    if (x > apron.x && x < apron.x + apron.w && y > apron.y && y < apron.y + apron.h) return;
    lamps.push({ x, y, broken: rand() < 0.18, seed: rand(), kind: 'street' });
  };
  for (const road of DRIVABLE) {
    for (let i = 0; i < road.points.length - 1; i++) {
      const a = road.points[i];
      const b = road.points[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const nx = -Math.sin(angle);
      const ny = Math.cos(angle);
      for (let d = 120; d < len - 80; d += 470) {
        const side = (Math.floor(d / 470) % 2 === 0) ? 1 : -1;
        const off = road.w / 2 + 26;
        addLamp(a.x + (b.x - a.x) * (d / len) + nx * off * side, a.y + (b.y - a.y) * (d / len) + ny * off * side);
      }
    }
  }

  /* ---- keep the hospital door apron clear ---- */
  for (let i = rects.length - 1; i >= 0; i--) {
    const r = rects[i];
    if (r.tag === 'hospital') continue;
    if (!rectsOverlap(apron.x, apron.y, apron.w, apron.h, r.x, r.y, r.w, r.h)) continue;
    rects.splice(i, 1);
  }
  for (let i = lamps.length - 1; i >= 0; i--) {
    const l = lamps[i];
    if (l.x > apron.x && l.x < apron.x + apron.w &&
      l.y > apron.y && l.y < apron.y + apron.h) lamps.splice(i, 1);
  }
  lamps.push({ x: 2360, y: 2672, broken: false, seed: rand(), kind: 'street' });
  lamps.push({ x: 1960, y: 2688, broken: false, seed: 0.6145, kind: 'street' });

  /* ---- greenery and rubble ---- */
  const keepClear = [
    { x: 3300, y: 3500, w: 1100, h: 800 }, // square
    { x: 4700, y: 5300, w: 1100, h: 300 }, // supermarket lot
    { x: 2300, y: 1800, w: 400, h: 200 }   // school track
  ];
  const fits = (x: number, y: number, r: number): boolean => {
    if (onRoad(roads, x, y, r + 8)) return false;
    if (rects.some((q) => circleRect(x, y, r + 14, q.x, q.y, q.w, q.h))) return false;
    if (keepClear.some((q) => circleRect(x, y, r + 10, q.x, q.y, q.w, q.h))) return false;
    if (circleRect(3840, 3840, 300, x, y, 1, 1)) return false;
    for (const c of circles) if (dist(x, y, c.x, c.y) < c.r + r + 12) return false;
    return true;
  };

  for (let i = 0; i < 620; i++) {
    const x = 90 + rand() * (WORLD_W - 180);
    const y = 90 + rand() * (WORLD_H - 180);
    const r = 14 + rand() * 15;
    if (!fits(x, y, r)) continue;
    circles.push({ x, y, r, kind: 'tree', seed: rand() });
  }
  for (let i = 0; i < 300; i++) {
    const x = 90 + rand() * (WORLD_W - 180);
    const y = 90 + rand() * (WORLD_H - 180);
    const r = 9 + rand() * 9;
    if (!fits(x, y, r)) continue;
    circles.push({ x, y, r, kind: 'bush', seed: rand() });
  }
  for (let i = 0; i < 150; i++) {
    const x = 90 + rand() * (WORLD_W - 180);
    const y = 90 + rand() * (WORLD_H - 180);
    const r = 8 + rand() * 12;
    if (!fits(x, y, r)) continue;
    circles.push({ x, y, r, kind: 'rock', seed: rand() });
  }
  for (let i = 0; i < 80; i++) {
    const x = 4600 + rand() * 280;
    const y = 6150 + rand() * 450;
    if (!fits(x, y, 13)) continue;
    circles.push({ x, y, r: 12 + rand() * 4, kind: 'barrel', seed: rand() });
  }

  /* ---- tiny street junk (cosmetic) ---- */
  const kinds: WorldProp['kind'][] = ['trash', 'puddle', 'sign', 'hydrant'];
  // The rects do not change while the junk is strewn: bucket them once so each
  // spot tests only the rects around it instead of the whole town.
  const JB = 256;
  const jCols = Math.ceil(WORLD_W / JB) + 1;
  const jBuckets = new Map<number, WorldRect[]>();
  for (const q of rects) {
    const c0 = Math.max(0, Math.floor((q.x - 8) / JB)), c1 = Math.max(0, Math.floor((q.x + q.w + 8) / JB));
    const r0 = Math.max(0, Math.floor((q.y - 8) / JB)), r1 = Math.max(0, Math.floor((q.y + q.h + 8) / JB));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = r * jCols + c;
        let list = jBuckets.get(k);
        if (!list) jBuckets.set(k, (list = []));
        list.push(q);
      }
    }
  }
  const junkHits = (x: number, y: number): boolean => {
    const list = jBuckets.get(Math.floor(y / JB) * jCols + Math.floor(x / JB));
    return !!list && list.some((q) => circleRect(x, y, 6, q.x, q.y, q.w, q.h));
  };
  for (let i = 0; i < 420; i++) {
    const x = 60 + rand() * (WORLD_W - 120);
    const y = 60 + rand() * (WORLD_H - 120);
    if (junkHits(x, y)) continue;
    props.push({ x, y, kind: kinds[Math.floor(rand() * kinds.length)], seed: rand() });
  }

  /* ---- every building gets a real floor plan you can walk into ---- */
  // Building interiors get their own seeded stream: house-lot edits cannot
  // reshuffle shop furniture or feeding evidence.
  const carveRand = mulberry32((seed ^ 0x6d2b79f5) >>> 0);
  const carved = yield* carveSteps({ rects, circles, props, labels, lamps, wallMarks }, carveRand);
  // Turn each rotated house's local yard, garden, fence, planters and mailbox
  // with the same frame the carver used for its walls, door and rooms.
  for (const s of placedHouses) {
    if (!s.roofAngle) continue;
    const lot = houseLots.get(s);
    if (!lot) continue;
    const angle = (s.roofAngle * Math.PI) / 180;
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    const dropLot = new Set<WorldRect>();
    for (const q of lot.rects) {
      Object.assign(q, rotateRectAround(q, cx, cy, angle));
      if (q.kind === 'fence') {
        // the clearance test ran in the old frame; re-check the fence line in
        // its final world position before accepting it
        const pts = cornersOf(q);
        const blockedByRoad = onRoad(roads, q.x + q.w / 2, q.y + q.h / 2, 2) ||
          pts.some((pt) => onRoad(roads, pt.x, pt.y, 0));
        if (blockedByRoad) dropLot.add(q);
      }
    }
    if (dropLot.size) {
      for (let i = rects.length - 1; i >= 0; i--) if (dropLot.has(rects[i])) rects.splice(i, 1);
    }
    for (const p of lot.props) {
      const np = rotateAround(p.x, p.y, cx, cy, angle);
      p.x = np.x;
      p.y = np.y;
      p.angle = (p.angle ?? 0) + angle;
    }
  }
  // Append real front paths only now: cars, greenery, junk and interiors were
  // placed from the pre-path estate, so adding paths cannot reshuffle any
  // unrelated content. Rotated strips are turned in their own house frame.
  for (const p of pendingPaths) {
    if (p.angle !== 0) Object.assign(p.q, rotateRectAround(p.q, p.cx, p.cy, p.angle));
    rects.push(p.q);
  }

  /* ---- parking: a driveway for every house that has room for one, and a
     side lot for shops, offices, the clinic and the diner. Each strip must
     run clear from the building to a drivable road, and a car stands on
     about half of them. A private stream keeps every other placement. ---- */
  addParking(rects, mulberry32((seed ^ 0x9a7c3e11) >>> 0));
  const doors = carved.doors;
  // stable ids let a saved run or a co-op guest regenerate the same upper floor
  let walkinId = 0;
  for (const b of rects) {
    if (!b.interior) continue;
    b.walkinId = walkinId;
    if (b.floors === 2 && b.stair) {
      const s = b.stair;
      const trigger = s.w >= s.h
        ? { x: s.x, y: s.y + 6, w: Math.min(44, s.w), h: s.h - 12 }
        : { x: s.x + 6, y: s.y, w: s.w - 12, h: Math.min(44, s.h) };
      triggers.push({
        kind: 'building-up',
        x: trigger.x, y: trigger.y, w: trigger.w, h: trigger.h,
        label: 'GO UPSTAIRS', buildingId: walkinId
      });
    }
    walkinId++;
  }

  /* ---- solid grid for pathfinding and terrain ---- */
  const cols = Math.ceil(WORLD_W / CELL);
  const rows = Math.ceil(WORLD_H / CELL);
  const solid = new Uint8Array(cols * rows);
  const markRect = (x: number, y: number, w: number, h: number, inflate: number): void => {
    const x0 = Math.max(0, Math.floor((x - inflate) / CELL));
    const x1 = Math.min(cols - 1, Math.floor((x + w + inflate) / CELL));
    const y0 = Math.max(0, Math.floor((y - inflate) / CELL));
    const y1 = Math.min(rows - 1, Math.floor((y + h + inflate) / CELL));
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) solid[cy * cols + cx] = 1;
  };
  // Furniture is small compared with a 64px flow cell. Mark only cells whose
  // centre is inside it: a table then costs one or two cells, not the four its
  // bounding box touches. Real collision still uses the full rectangle below.
  const markFurniture = (x: number, y: number, w: number, h: number): void => {
    const x0 = Math.max(0, Math.floor(x / CELL));
    const x1 = Math.min(cols - 1, Math.floor((x + w - 0.001) / CELL));
    const y0 = Math.max(0, Math.floor(y / CELL));
    const y1 = Math.min(rows - 1, Math.floor((y + h - 0.001) / CELL));
    for (let cy = y0; cy <= y1; cy++) {
      const py = cy * CELL + CELL / 2;
      if (py < y || py > y + h) continue;
      for (let cx = x0; cx <= x1; cx++) {
        const px = cx * CELL + CELL / 2;
        if (px >= x && px <= x + w) solid[cy * cols + cx] = 1;
      }
    }
  };
  // Oriented parts of a rotated house mark only cells whose centre lies in
  // the true turned shape, not the corners of its axis-aligned bounds.
  const markObb = (r: WorldRect, inflate: number): void => {
    const c = r.rotCos ?? Math.cos(r.angle);
    const s = r.rotSin ?? Math.sin(r.angle);
    const hw = r.rw! / 2 + inflate;
    const hh = r.rh! / 2 + inflate;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const ex = Math.abs(c) * hw + Math.abs(s) * hh;
    const ey = Math.abs(s) * hw + Math.abs(c) * hh;
    const x0 = Math.max(0, Math.floor((cx - ex) / CELL));
    const x1 = Math.min(cols - 1, Math.floor((cx + ex) / CELL));
    const y0 = Math.max(0, Math.floor((cy - ey) / CELL));
    const y1 = Math.min(rows - 1, Math.floor((cy + ey) / CELL));
    for (let cyi = y0; cyi <= y1; cyi++) {
      for (let cxi = x0; cxi <= x1; cxi++) {
        const px = cxi * CELL + CELL / 2 - cx;
        const py = cyi * CELL + CELL / 2 - cy;
        if (Math.abs(px * c + py * s) <= hw && Math.abs(-px * s + py * c) <= hh) {
          solid[cyi * cols + cxi] = 1;
        }
      }
    }
  };
  for (const r of rects) {
    if (r.pass) continue;
    if (FURNITURE_KINDS.has(r.kind)) {
      if (isRotated(r)) markObb(r, 0);
      else markFurniture(r.x, r.y, r.w, r.h);
      continue;
    }
    // a room wall is 18px: the street's 30px inflation would seal a small
    // floor plan. Only the big street shapes need that much clearance.
    const pad = r.kind === 'fence' ? 8
      : r.kind === 'wall' ? 6
      : r.kind === 'car' || r.kind === 'container' || r.kind === 'building' ? 30
      : 2;
    if (isRotated(r)) markObb(r, pad);
    else markRect(r.x, r.y, r.w, r.h, pad);
  }
  for (const c of circles) {
    if (c.kind === 'bush') continue;
    markRect(c.x - c.r, c.y - c.r, c.r * 2, c.r * 2, 14);
  }
  // an interior doorway must stay open whatever the wall inflation does to
  // the 64px cells around it: clear each opening after every wall is marked
  for (const d of doors) {
    // clear every cell the opening touches, not only cells wholly inside it:
    // a 34px-deep door band would otherwise round away to no row at all
    const x0 = Math.max(0, Math.floor(d.x / CELL));
    const x1 = Math.min(cols - 1, Math.floor((d.x + d.w - 0.001) / CELL));
    const y0 = Math.max(0, Math.floor(d.y / CELL));
    const y1 = Math.min(rows - 1, Math.floor((d.y + d.h - 0.001) / CELL));
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) solid[cy * cols + cx] = 0;
  }
  // the spawn plaza is always walkable
  const pc = Math.floor(WORLD_W / 2 / CELL);
  const pr = Math.floor(WORLD_H / 2 / CELL);
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) solid[(pr + y) * cols + (pc + x)] = 0;

  return {
    seed, w: WORLD_W, h: WORLD_H,
    rects, circles, lamps,
    roadsH: [], roadsV: [],
    roads, crossings: TOWN_CROSSINGS,
    triggers, labels, wallMarks,
    cell: CELL, cols, rows, solid, props, doors
  };
}

/* ============================================================
   collision index — a 128px hash grid over every solid shape
   ============================================================ */

interface Index {
  grid: Map<number, number[]>;
  gs: number;
  // one slot per rect and circle, so a query dedupes in O(1) instead of
  // scanning the list it is still building
  stamp: Int32Array;
  gen: number;
}
const INDEX_CACHE = new Map<number, Index>();

function key(gx: number, gy: number): number {
  return (gx + 512) * 4096 + (gy + 512);
}

export function worldIndex(world: World): Index {
  const hit = INDEX_CACHE.get(world.seed);
  if (hit) return hit;
  const gs = NEAR_GRID;
  const grid = new Map<number, number[]>();
  const push = (gx: number, gy: number, i: number): void => {
    const k = key(gx, gy);
    const arr = grid.get(k);
    if (arr) arr.push(i);
    else grid.set(k, [i]);
  };
  world.rects.forEach((r, i) => {
    if (r.pass) return;
    const x0 = Math.floor(r.x / gs);
    const x1 = Math.floor((r.x + r.w) / gs);
    const y0 = Math.floor(r.y / gs);
    const y1 = Math.floor((r.y + r.h) / gs);
    for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) push(gx, gy, i);
  });
  world.circles.forEach((c, i) => {
    if (c.kind === 'bush') return;
    const x0 = Math.floor((c.x - c.r) / gs);
    const x1 = Math.floor((c.x + c.r) / gs);
    const y0 = Math.floor((c.y - c.r) / gs);
    const y1 = Math.floor((c.y + c.r) / gs);
    for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) push(gx, gy, world.rects.length + i);
  });
  const idx: Index = {
    grid, gs,
    stamp: new Int32Array(world.rects.length + world.circles.length),
    gen: 0
  };
  INDEX_CACHE.set(world.seed, idx);
  return idx;
}

/** Scratch list for the collision helpers, which read it at once. Every call
    passes a buffer explicitly, so no caller can be surprised by another query
    overwriting the list it still holds. */
const NEAR: number[] = [];
const NEAR_GRID = 128;
/** Reused stable order for one collision resolve; no per-call allocation. */
const RESOLVE_ORDER: number[] = [];

/** A nested query is always a bug: the inner call clears a scratch list while
    the outer caller still reads it. A simple depth counter fails loudly and
    costs less than a per-list Set on every steering query. */
let NEAR_ACTIVE = 0;

export function nearbyObstacles(
  world: World, x: number, y: number, pad: number, out: number[]
): number[] {
  if (NEAR_ACTIVE > 0) {
    throw new Error('nearbyObstacles: re-entered with a live scratch list');
  }
  NEAR_ACTIVE++;
  try {
    return nearbyObstaclesInto(world, x, y, pad, out);
  } finally {
    NEAR_ACTIVE--;
  }
}

function nearbyObstaclesInto(
  world: World, x: number, y: number, pad: number, out: number[]
): number[] {
  if (perf.enabled) perf.obstacleQueries++;
  const idx = worldIndex(world);
  const gs = idx.gs;
  out.length = 0;
  let gen = idx.gen + 1;
  if (gen > 0x7ffffffe) {
    idx.stamp.fill(0);
    gen = 1;
  }
  idx.gen = gen;
  const x0 = Math.floor((x - pad) / gs);
  const x1 = Math.floor((x + pad) / gs);
  const y0 = Math.floor((y - pad) / gs);
  const y1 = Math.floor((y + pad) / gs);
  for (let gy = y0; gy <= y1; gy++) {
    for (let gx = x0; gx <= x1; gx++) {
      const arr = idx.grid.get(key(gx, gy));
      if (!arr) continue;
      for (const i of arr) {
        if (idx.stamp[i] === gen) continue;
        idx.stamp[i] = gen;
        out.push(i);
      }
    }
  }
  return out;
}

export interface RoomAt {
  x: number; y: number; w: number; h: number;
  name: string;
  kind: string;
  angle?: number; rw?: number; rh?: number; rotCos?: number; rotSin?: number;
}

/** The real room under a point, or null for the street and door gaps. */
export function roomAt(world: World, x: number, y: number): RoomAt | null {
  const inside = (r: { x: number; y: number; w: number; h: number }): boolean =>
    x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  const frame = (r: { x: number; y: number; w: number; h: number; angle?: number; rw?: number; rh?: number; rotCos?: number; rotSin?: number }): Pick<RoomAt, 'angle' | 'rw' | 'rh' | 'rotCos' | 'rotSin'> =>
    isRotated(r) ? { angle: r.angle, rw: r.rw, rh: r.rh, rotCos: r.rotCos, rotSin: r.rotSin } : {};
  if (world.hospital) {
    for (const r of world.hospital.rooms) {
      if (inside(r)) return { x: r.x, y: r.y, w: r.w, h: r.h, name: r.name, kind: r.kind };
    }
  }
  if (world.walkin) {
    for (const r of world.walkin.rooms) {
      if (inside(r)) return { x: r.x, y: r.y, w: r.w, h: r.h, name: r.name, kind: r.kind };
    }
  }
  for (const b of world.rects) {
    if (!b.interior || !b.rooms) continue;
    for (const r of b.rooms) {
      if (insideRect(r, x, y)) {
        return { x: r.x, y: r.y, w: r.w, h: r.h, name: r.style, kind: r.style, ...frame(r) };
      }
    }
  }
  return null;
}

const ROOM_ZONES = new Set<RoomZone>([
  'house', 'shop', 'office', 'clinic', 'diner', 'warehouse', 'hospital'
]);

/** The acoustic zone under a point. Interiors keep the trade they were built
    for, so a house, shop and hospital never share one room tone. */
export function roomZoneAt(world: World, x: number, y: number): RoomZone {
  if (world.style === 'hospital') return 'hospital';
  if (world.style === 'walkin') {
    const type = world.walkin?.type;
    return type && ROOM_ZONES.has(type as RoomZone) ? type as RoomZone : 'house';
  }
  for (const b of world.rects) {
    if (!b.interior) continue;
    if (isRotated(b) ? !insideRect(b, x, y, 8)
      : (x < b.x + 8 || x > b.x + b.w - 8 || y < b.y + 8 || y > b.y + b.h - 8)) continue;
    const use = b.use;
    return use && ROOM_ZONES.has(use as RoomZone) ? use as RoomZone : 'house';
  }
  return 'street';
}

/** The boot surface under a point. The trade decides the indoor floor; the
    street is always wet asphalt. */
export function floorAt(world: World, x: number, y: number): StepSurface {
  if (world.style === 'hospital') return world.hospital?.floor === 0 ? 'concrete' : 'tile';
  if (world.style === 'walkin') {
    switch (world.walkin?.type) {
      case 'house': return 'wood';
      case 'office': return 'carpet';
      case 'warehouse': return 'concrete';
      case 'shop':
      case 'clinic':
      case 'diner': return 'tile';
      default: return 'concrete';
    }
  }
  for (const b of world.rects) {
    if (!b.interior) continue;
    if (isRotated(b) ? !insideRect(b, x, y, 8)
      : (x < b.x + 8 || x > b.x + b.w - 8 || y < b.y + 8 || y > b.y + b.h - 8)) continue;
    return b.floor ?? 'concrete';
  }
  return 'asphalt';
}

export function blocked(world: World, x: number, y: number, r: number): boolean {
  if (perf.enabled) perf.blockedCalls++;
  if (x < r || y < r || x > world.w - r || y > world.h - r) return true;
  // Only shapes that can touch the body matter; a 40px pad pulled extra
  // furniture and fence pieces into every steering query.
  const list = nearbyObstacles(world, x, y, r + 2, NEAR);
  return blockedIn(world, list, x, y, r);
}

/** Same test as blocked(), against an obstacle list the caller already has.
    The list may hold extra entries; every exact shape test still runs, so a
    larger query cannot change the answer. */
export function blockedIn(world: World, list: readonly number[], x: number, y: number, r: number): boolean {
  if (perf.enabled) perf.blockedShapes += list.length;
  if (x < r || y < r || x > world.w - r || y > world.h - r) return true;
  const nr = world.rects.length;
  for (const i of list) {
    if (i < nr) {
      const q = world.rects[i];
      if (q.pass) continue;
      if (isRotated(q) ? circleHitsFrame(q, x, y, r) : circleRect(x, y, r, q.x, q.y, q.w, q.h)) return true;
    } else {
      const c = world.circles[i - nr];
      if (c.kind === 'bush') continue;
      if (dist(x, y, c.x, c.y) < c.r + r) return true;
    }
  }
  return false;
}

/** Push an entity out of every solid it overlaps. Mutates position. */
export function resolveCircle(world: World, e: { x: number; y: number; r: number }): void {
  // Counts only calls that had to query the obstacle grid. Steering reuses
  // its own list through resolveCircleIn(), so a falling count here means
  // duplicate queries were removed.
  if (perf.enabled) perf.resolveQueries++;
  e.x = clamp(e.x, e.r + 2, world.w - e.r - 2);
  e.y = clamp(e.y, e.r + 2, world.h - e.r - 2);
  resolveCircleIn(world, e, nearbyObstacles(world, e.x, e.y, e.r + 60, NEAR));
}

/** Resolve against an obstacle list a caller already owns. This is the same
    public contract as resolveCircle(): bounds are clamped here too. Extra
    list entries are harmless because every exact shape test still runs. */
export function resolveCircleIn(
  world: World, e: { x: number; y: number; r: number }, list: readonly number[]
): void {
  // A resolution happens even when the caller already has the obstacle list.
  // resolveQueries stays the grid-query count; resolveCalls is the contract
  // count that lets a differential check prove both entry points run.
  if (perf.enabled) perf.resolveCalls++;
  e.x = clamp(e.x, e.r + 2, world.w - e.r - 2);
  e.y = clamp(e.y, e.r + 2, world.h - e.r - 2);
  const nr = world.rects.length;
  // Canonical order, on purpose. The pre-sort loop pushed in the caller's
  // list order: obstacle-grid cell order for a query, snapshot order for
  // steering. Two callers with the same shapes in different orders could
  // resolve a body to different places. Shape id order is the same for every
  // caller, so both steering paths push in one order. A list already in id
  // order keeps the old push order exactly. The equivalence audit compares
  // this against a frozen copy of the old loop; the buffer is reused.
  const ordered = RESOLVE_ORDER;
  ordered.length = 0;
  let sorted = true;
  let previous = -1;
  for (const i of list) {
    if (i < nr) {
      if (world.rects[i].pass) continue;
    } else if (world.circles[i - nr].kind === 'bush') continue;
    if (i < previous) sorted = false;
    previous = i;
    ordered.push(i);
  }
  // The lists are short (tens of ids): an in-place insertion sort gives the
  // same ascending order without the work array Array.sort allocates per call.
  if (!sorted) {
    for (let k = 1; k < ordered.length; k++) {
      const v = ordered[k];
      let m = k - 1;
      while (m >= 0 && ordered[m] > v) {
        ordered[m + 1] = ordered[m];
        m--;
      }
      ordered[m + 1] = v;
    }
  }
  // Work on locals and write the body back once: a double stored to an object
  // field can box a fresh number, and the loop below moves a body many times.
  let ex = e.x;
  let ey = e.y;
  const er = e.r;
  for (let pass = 0; pass < 2; pass++) {
    for (const i of ordered) {
      if (i < nr) {
        const q = world.rects[i];
        if (isRotated(q)) {
          const c = q.rotCos ?? Math.cos(q.angle);
          const s = q.rotSin ?? Math.sin(q.angle);
          const cx = q.x + q.w / 2;
          const cy = q.y + q.h / 2;
          const hw = q.rw! / 2;
          const hh = q.rh! / 2;
          const wx = ex - cx;
          const wy = ey - cy;
          let lx = wx * c + wy * s;
          let ly = -wx * s + wy * c;
          const nx = clamp(lx, -hw, hw);
          const ny = clamp(ly, -hh, hh);
          const dx = lx - nx;
          const dy = ly - ny;
          const d2 = dx * dx + dy * dy;
          if (d2 >= er * er) continue;
          if (d2 > 0.0001) {
            const d = Math.sqrt(d2);
            lx += (dx / d) * (er - d);
            ly += (dy / d) * (er - d);
          } else {
            // centre is inside the turned rect: exit through its nearest face
            const left = lx + hw;
            const right = hw - lx;
            const top = ly + hh;
            const bottom = hh - ly;
            const m = Math.min(left, right, top, bottom);
            if (m === left) lx = -hw - er;
            else if (m === right) lx = hw + er;
            else if (m === top) ly = -hh - er;
            else ly = hh + er;
          }
          ex = cx + lx * c - ly * s;
          ey = cy + lx * s + ly * c;
          continue;
        }
        const nx = clamp(ex, q.x, q.x + q.w);
        const ny = clamp(ey, q.y, q.y + q.h);
        const dx = ex - nx;
        const dy = ey - ny;
        const d2 = dx * dx + dy * dy;
        if (d2 >= er * er) continue;
        if (d2 > 0.0001) {
          const d = Math.sqrt(d2);
          ex += (dx / d) * (er - d);
          ey += (dy / d) * (er - d);
        } else {
          // centre is inside the rect: exit through the nearest face
          const left = ex - q.x;
          const right = q.x + q.w - ex;
          const top = ey - q.y;
          const bottom = q.y + q.h - ey;
          const m = Math.min(left, right, top, bottom);
          if (m === left) ex = q.x - er;
          else if (m === right) ex = q.x + q.w + er;
          else if (m === top) ey = q.y - er;
          else ey = q.y + q.h + er;
        }
      } else {
        const c = world.circles[i - nr];
        const dx = ex - c.x;
        const dy = ey - c.y;
        const d = Math.hypot(dx, dy);
        const min = c.r + er;
        if (d < min) {
          const nx = d > 0.001 ? dx / d : 1;
          const ny = d > 0.001 ? dy / d : 0;
          ex = c.x + nx * min;
          ey = c.y + ny * min;
        }
      }
    }
  }
  e.x = ex;
  e.y = ey;
}

/* ============================================================
   flow field — BFS from the player over the coarse grid
   ============================================================ */

const DIRS: [number, number][] = [
  [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]
];

/** BFS queue shared by every flow rebuild; it only grows when a bigger
    world arrives, instead of allocating 65 KB on each rebuild. */
let FLOW_QUEUE = new Int32Array(0);

export function buildFlow(state: SimState, world: World): void {
  const { cols, rows } = world;
  const flow = state.flow;
  const target = state.players.findIndex((p) => p.alive);
  if (target < 0) {
    if (state.flowTarget >= 0) flow.fill(0);
    state.flowTarget = -1;
    state.flowCx = -1;
    state.flowCy = -1;
    return;
  }
  const tx = clamp(Math.floor(state.players[target].x / world.cell), 0, cols - 1);
  const ty = clamp(Math.floor(state.players[target].y / world.cell), 0, rows - 1);
  // The field is a function of the target cell, not the player's exact
  // position. A one-cell drift does not invalidate it: the old field still
  // points at the neighbouring cell and flowDir's direct chase covers the
  // last 64 px, so rebuilding for every cell crossing was repeated BFS work.
  // Rebuild only when the target has moved two cells or more. On the open
  // avenues this halves the number of floods without changing their reach.
  const nearCell = Math.abs(tx - state.flowCx) <= 1 && Math.abs(ty - state.flowCy) <= 1;
  // Keep the target identity correct even when the field is reused: two
  // players in the same cell still have the same valid field.
  state.flowTarget = target;
  if (nearCell) {
    buildFlow2(state, world, target);
    return;
  }
  if (perf.enabled) perf.flowBuilds++;
  flow.fill(0);
  state.flowCx = tx;
  state.flowCy = ty;
  floodFlow(world, flow, tx, ty);
  buildFlow2(state, world, target);
}

/** One breadth-first flood from a target cell. */
function floodFlow(world: World, flow: Uint8Array, tx: number, ty: number): void {
  const { cols, rows, solid } = world;
  const need = cols * rows;
  if (FLOW_QUEUE.length < need) FLOW_QUEUE = new Int32Array(need);
  const queue = FLOW_QUEUE;
  let head = 0;
  let tail = 0;
  const start = ty * cols + tx;
  flow[start] = 255; // reached marker
  queue[tail++] = start;
  if (perf.enabled) perf.flowVisited++;
  // A town-sized map has far more open cells than the old grid. Cap the
  // flood at the active radius; cells beyond it fall back to the direct
  // chase in flowDir, so a stale field never strands a far enemy.
  const maxCells = Math.min(need, 9000);
  while (head < tail && tail < maxCells) {
    const cur = queue[head++];
    const cx = cur % cols;
    const cy = (cur - cx) / cols;
    for (let d = 0; d < 8; d++) {
      const dx = DIRS[d][0];
      const dy = DIRS[d][1];
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const ni = ny * cols + nx;
      if (flow[ni] !== 0 || solid[ni]) continue;
      if (dx !== 0 && dy !== 0) {
        // no corner cutting through solid cells
        if (solid[cy * cols + nx] || solid[ny * cols + cx]) continue;
      }
      // direction stored points from the new cell back toward the source
      flow[ni] = ((d + 4) & 7) + 1;
      queue[tail++] = ni;
      if (perf.enabled) perf.flowVisited++;
    }
  }
  flow[start] = 255;
}

/** Co-op: the field toward the second living survivor. Built on the same
    cadence and with the same two-cell reuse rule as the main field. */
function buildFlow2(state: SimState, world: World, first: number): void {
  let second = -1;
  for (let i = 0; i < state.players.length; i++) {
    if (i !== first && state.players[i].alive) { second = i; break; }
  }
  if (second < 0) {
    state.flow2Target = -1;
    return;
  }
  const { cols, rows } = world;
  const tx = clamp(Math.floor(state.players[second].x / world.cell), 0, cols - 1);
  const ty = clamp(Math.floor(state.players[second].y / world.cell), 0, rows - 1);
  state.flow2Target = second;
  // Side by side (the usual co-op fight) the two fields are the same field:
  // share the main one instead of flooding the grid twice.
  if (Math.abs(tx - state.flowCx) <= 1 && Math.abs(ty - state.flowCy) <= 1) {
    state.flow2 = state.flow;
    state.flow2Cx = -1;
    state.flow2Cy = -1;
    return;
  }
  let flow = state.flow2;
  if (!flow || flow === state.flow || flow.length !== cols * rows) {
    flow = state.flow2 = new Uint8Array(cols * rows);
    state.flow2Cx = -1;
    state.flow2Cy = -1;
  }
  if (Math.abs(tx - (state.flow2Cx ?? -1)) <= 1 && Math.abs(ty - (state.flow2Cy ?? -1)) <= 1) return;
  if (perf.enabled) perf.flowBuilds++;
  flow.fill(0);
  state.flow2Cx = tx;
  state.flow2Cy = ty;
  floodFlow(world, flow, tx, ty);
}

/** Direction the horde should walk from (x,y) toward the flow target. */
export function flowDir(world: World, flow: Uint8Array, x: number, y: number): { x: number; y: number } | null {
  const cx = Math.floor(x / world.cell);
  const cy = Math.floor(y / world.cell);
  if (cx < 0 || cy < 0 || cx >= world.cols || cy >= world.rows) return null;
  const idx = cy * world.cols + cx;
  const v = flow[idx];
  if (v === 255) return null;
  if (v !== 0) return { x: DIRS[(v - 1) & 7][0], y: DIRS[(v - 1) & 7][1] };
  // A body can stand in the inflated solid margin along a wall while its
  // whole 64px cell is marked solid. The flood never reached that cell, so a
  // direct chase pushes into the wall instead of walking around it. Step to
  // the nearest reached cell that is in plain sight and is not inside the
  // wall; the next call gets a normal flow direction there.
  if (!world.solid[idx]) return null;
  let bx = 0;
  let by = 0;
  let best = Infinity;
  for (let r = 1; r <= 2; r++) {
    for (let oy = -r; oy <= r; oy++) {
      for (let ox = -r; ox <= r; ox++) {
        if (Math.max(Math.abs(ox), Math.abs(oy)) !== r) continue;
        const nx = cx + ox;
        const ny = cy + oy;
        if (nx < 0 || ny < 0 || nx >= world.cols || ny >= world.rows) continue;
        const ni = ny * world.cols + nx;
        const nv = flow[ni];
        if (nv === 0 || nv === 255 || world.solid[ni]) continue;
        const px = (nx + 0.5) * world.cell;
        const py = (ny + 0.5) * world.cell;
        let clear = true;
        const lineSteps = Math.max(3, Math.ceil(Math.hypot(px - x, py - y) / 12));
        for (let s = 1; s < lineSteps && clear; s++) {
          const t = s / lineSteps;
          if (blocked(world, x + (px - x) * t, y + (py - y) * t, 3)) clear = false;
        }
        if (!clear) continue;
        const d2 = (px - x) * (px - x) + (py - y) * (py - y);
        if (d2 < best) {
          best = d2;
          bx = px;
          by = py;
        }
      }
    }
  }
  if (best === Infinity) return null;
  return { x: bx - x, y: by - y };
}

/** Driveways and side lots, appended after everything else is placed. */
function addParking(rects: WorldRect[], rand: () => number): void {
  const COLORS = ['#56616b', '#6b5344', '#445a4c', '#5a4a60', '#6a6553', '#4c4048', '#6e3f3a', '#3d4f63'];
  const blocks = (q: WorldRect): boolean =>
    !q.pass || q.kind === 'parking' || q.kind === 'path' || q.kind === 'building' || q.kind === 'plaza';
  // Every strip and car for a building lies within REACH of it, so only the
  // rects near that building can block one. `near` holds them, gathered once
  // per building; anything pushed since (this building's own strip and cars)
  // is checked directly. The old test scanned the whole town every 8 px of
  // every strip. Same answer: a rect that misses the region misses the strip.
  const REACH = 330;
  let near: WorldRect[] = [];
  let nearFrom = 0;
  const gatherNear = (b: WorldRect): void => {
    near = rects.filter((q) => blocks(q) &&
      q.x < b.x + b.w + REACH && q.x + q.w > b.x - REACH &&
      q.y < b.y + b.h + REACH && q.y + q.h > b.y - REACH);
    nearFrom = rects.length;
  };
  const solid = (x: number, y: number, w: number, h: number, self: WorldRect): boolean => {
    for (const q of near) {
      if (q !== self && x < q.x + q.w && x + w > q.x && y < q.y + q.h && y + h > q.y) return true;
    }
    for (let i = nearFrom; i < rects.length; i++) {
      const q = rects[i];
      if (q !== self && blocks(q) && x < q.x + q.w && x + w > q.x && y < q.y + q.h && y + h > q.y) return true;
    }
    return false;
  };
  // the strip may come up to the kerb but never onto the carriageway. Each
  // road segment is tested only when its box, grown by the road's half width,
  // reaches the strip: a segment farther away cannot be under that distance.
  const roadSegs = DRIVABLE.map((r) => {
    const pts = r.closed ? [...r.points, r.points[0]] : r.points;
    const lim = r.w / 2 + 2;
    const segs: { ax: number; ay: number; bx: number; by: number; x0: number; y0: number; x1: number; y1: number }[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i].x, ay = pts[i].y, bx = pts[i + 1].x, by = pts[i + 1].y;
      segs.push({ ax, ay, bx, by,
        x0: Math.min(ax, bx) - lim, y0: Math.min(ay, by) - lim, x1: Math.max(ax, bx) + lim, y1: Math.max(ay, by) + lim });
    }
    return { lim, segs };
  });
  const hitsRoad = (x: number, y: number, w: number, h: number): boolean => {
    for (const r of roadSegs) {
      for (const g of r.segs) {
        if (g.x1 < x || g.x0 > x + w || g.y1 < y || g.y0 > y + h) continue;
        if (segRectGap(g.ax, g.ay, g.bx, g.by, x, y, w, h) < r.lim) return true;
      }
    }
    return false;
  };
  const reachesRoad = (x: number, y: number): boolean => onRoad(DRIVABLE, x, y, 16);
  const buildings = rects.filter((b) => b.kind === 'building' && b.interior && !b.angle);
  for (const b of buildings) {
    gatherNear(b);
    const house = b.use === 'house';
    const side = b.doorSide ?? 0;
    // a driveway is a car wide; a business lot holds two or three cars side by side
    const width = house ? 62 : 172;
    const inward = side === 0 ? { x: 0, y: -1 } : side === 1 ? { x: 1, y: 0 } : side === 2 ? { x: 0, y: 1 } : { x: -1, y: 0 };
    const along = side === 0 || side === 2;
    const span = along ? b.w : b.h;
    // try the two ends of the facade, then the middle of each half
    for (const t of [0.1, 0.9 - width / span, 0.3, 0.7 - width / span]) {
      const off = Math.max(10, Math.min(span - width - 10, span * t));
      let placed: WorldRect | null = null;
      for (let len = 40; len <= 300; len += 8) {
        let x: number, y: number, w: number, h: number;
        if (along) {
          w = width; h = len;
          x = b.x + off;
          y = inward.y < 0 ? b.y - 4 - len : b.y + b.h + 4;
        } else {
          w = len; h = width;
          y = b.y + off;
          x = inward.x < 0 ? b.x - 4 - len : b.x + b.w + 4;
        }
        if (solid(x, y, w, h, b) || hitsRoad(x, y, w, h)) break;
        // the far end of the strip must touch a drivable road
        const ex = along ? x + w / 2 : inward.x < 0 ? x : x + w;
        const ey = along ? (inward.y < 0 ? y : y + h) : y + h / 2;
        if (reachesRoad(ex, ey)) {
          placed = { x, y, w, h, kind: 'parking', tone: 0.5, detail: [], angle: 0, pass: true, tag: house ? 'driveway' : 'lot' };
          break;
        }
      }
      if (!placed) continue;
      rects.push(placed);
      // cars on it, nose to the building, clear of the road end
      const cars = house ? (rand() < 0.55 ? 1 : 0) : 1 + Math.floor(rand() * 2);
      for (let i = 0; i < cars; i++) {
        const cw = along ? 34 : 74;
        const ch = along ? 74 : 34;
        const slot = house ? 0 : i;
        const cx = along ? placed.x + 10 + slot * 56 + (house ? (placed.w - 34) / 2 - 10 : 0) : (inward.x < 0 ? placed.x + placed.w - cw - 8 : placed.x + 8);
        const cy = along ? (inward.y < 0 ? placed.y + placed.h - ch - 8 : placed.y + 8) : placed.y + 10 + slot * 56 + (house ? (placed.h - 34) / 2 - 10 : 0);
        if (along ? placed.h < ch + 16 : placed.w < cw + 16) continue;
        if (solid(cx - 4, cy - 4, cw + 8, ch + 8, placed)) continue;
        rects.push({
          x: cx, y: cy, w: cw, h: ch, kind: 'car', tone: rand(), detail: [], angle: 0,
          color: COLORS[Math.floor(rand() * COLORS.length)]
        });
      }
      break;
    }
  }
}

/** Distance from a segment to an axis-aligned rect (0 when they touch). */
function segRectGap(ax: number, ay: number, bx: number, by: number, x: number, y: number, w: number, h: number): number {
  const inside = (px: number, py: number): boolean => px >= x && px <= x + w && py >= y && py <= y + h;
  if (inside(ax, ay) || inside(bx, by)) return 0;
  const edges: [number, number, number, number][] = [[x, y, x + w, y], [x + w, y, x + w, y + h], [x + w, y + h, x, y + h], [x, y + h, x, y]];
  const cross = (p: number, q: number, r: number, s2: number, t: number, u: number): number => (r - p) * (u - q) - (s2 - q) * (t - p);
  for (const [cx, cy, dx, dy] of edges) {
    const d1 = cross(ax, ay, bx, by, cx, cy), d2 = cross(ax, ay, bx, by, dx, dy);
    const d3 = cross(cx, cy, dx, dy, ax, ay), d4 = cross(cx, cy, dx, dy, bx, by);
    if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  }
  let best = Math.min(segDist(ax, ay, x, y, x + w, y), segDist(ax, ay, x + w, y, x + w, y + h), segDist(ax, ay, x, y + h, x + w, y + h), segDist(ax, ay, x, y, x, y + h),
    segDist(bx, by, x, y, x + w, y), segDist(bx, by, x + w, y, x + w, y + h), segDist(bx, by, x, y + h, x + w, y + h), segDist(bx, by, x, y, x, y + h));
  // the rectangle's corners against the segment, without a fresh array per call
  best = Math.min(best, segDist(x, y, ax, ay, bx, by), segDist(x + w, y, ax, ay, bx, by),
    segDist(x, y + h, ax, ay, bx, by), segDist(x + w, y + h, ax, ay, bx, by));
  return best;
}

/** Street buildings with rooms, per world. */
const ROOMED = new WeakMap<World, WorldRect[]>();

/** The enterable building a point is inside (walls included), or null on the street. */
export function buildingAt(world: World, x: number, y: number): WorldRect | null {
  let list = ROOMED.get(world);
  if (!list) {
    list = world.rects.filter((b) => b.interior && b.rooms && b.rooms.length > 0);
    ROOMED.set(world, list);
  }
  for (const b of list) {
    if (x < b.x - 2 || x > b.x + b.w + 2 || y < b.y - 2 || y > b.y + b.h + 2) continue;
    if (!isRotated(b) || insideRect(b, x, y, -2)) return b;
  }
  return null;
}
