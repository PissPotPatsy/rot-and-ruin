/* ============================================================
   walk-in street buildings

   Every named block on the street used to be a solid roof. Here a
   building is carved into a real floor plan: an outer wall with a front
   door, up to seven rooms off a central hall, doors between them,
   furniture that fits the trade, and the aftermath of the people who
   died inside. The same street seed always gives the same rooms, and a
   furnishing change never re-rolls the trades or the aftermath.
   ============================================================ */

import { TAU, circleRect, hash2 } from '../core';
import { aabbOfObb, framesOverlap, rotateRectAround } from './geom';
import { PLAYER_R } from './config';
import { clearFloorLampSpot } from './lampSpot';
import { CEILING_LAMP, markTouchesArea, propOverlapsRect, relocatePropClearOfFlights } from './propFootprint';
import { doorwayLane, placeRoomLabel, type LabelBlocker } from './labels';

/** The four grid neighbours, in the order every flood fill here walks them.
    A fresh array of pairs per cell was most of the cold town build. */
const N4X = [1, -1, 0, 0] as const;
const N4Y = [0, 0, 1, -1] as const;
import type {
  Lamp, PropKind, RectKind, WallMark, WorldCircle, WorldLabel, WorldProp, WorldRect
} from './types';

/** Every trade the street generator can build. This is the single source for
    BuildingType and is enumerated by the interior gate. */
export const BUILDING_TYPES = [
  'house', 'shop', 'office', 'clinic', 'diner', 'warehouse'
] as const;

export type BuildingType = typeof BUILDING_TYPES[number];

/** Street trades that can get a staircase. Houses, diners and warehouses stay
    single-storey in normal play, but all trades keep an upper-floor program. */
export const TWO_STOREY_TYPES: readonly BuildingType[] = ['shop', 'office', 'clinic'];

export type RoomStyle =
  | 'entry' | 'reception' | 'treatment' | 'stairwell'
  | 'living' | 'kitchen' | 'bedroom' | 'bath'
  | 'shop' | 'stock' | 'office' | 'meeting'
  | 'waiting' | 'exam' | 'diner' | 'prep'
  | 'warehouse' | 'break' | 'storage' | 'lounge';

interface CarveWorld {
  rects: WorldRect[];
  circles: WorldCircle[];
  props: WorldProp[];
  labels: WorldLabel[];
  lamps: Lamp[];
  wallMarks: WallMark[];
}

export interface Doorway {
  x: number;
  y: number;
  w: number;
  h: number;
  angle?: number;
  rw?: number;
  rh?: number;
}

export interface StairInfo {
  x: number;
  y: number;
  w: number;
  h: number;
  /** the part a survivor stands on to change floor */
  trigger: Doorway;
  room: RoomStyle;
}

export interface CarveResult {
  doors: Doorway[];
  stairs?: StairInfo;
}

export interface CarveOptions {
  /** force a trade for an upper-floor plan */
  type?: BuildingType;
  /** different room program for an upper floor */
  styles?: RoomStyle[];
  /** true builds a stair flight and reserves its approach */
  stairs?: boolean;
  /** an upper floor has no street door: the stairs are the way in */
  noDoor?: boolean;
}

/** The clear floor a front door needs: the full opening, 104px into the room. */
export function frontDoorCorridor(door: Doorway, side: number, depth = 104): Doorway {
  if (side === 1) return { x: door.x - depth, y: door.y, w: door.w + depth, h: door.h };
  if (side === 2) return { x: door.x, y: door.y - depth, w: door.w, h: door.h + depth };
  if (side === 3) return { x: door.x, y: door.y, w: door.w + depth, h: door.h };
  return { x: door.x, y: door.y, w: door.w, h: door.h + depth };
}

/** Full ground-floor program for each trade. The first style is the entry hall
    that the street door opens into; every other room opens off that hall. */
export const PLAN: Record<BuildingType, RoomStyle[]> = {
  house: ['entry', 'living', 'kitchen', 'bedroom', 'bedroom', 'bath', 'stairwell'],
  shop: ['shop', 'stock', 'break', 'bath', 'stairwell'],
  office: ['reception', 'office', 'meeting', 'storage', 'break', 'bath', 'stairwell'],
  clinic: ['waiting', 'exam', 'exam', 'treatment', 'break', 'bath', 'stairwell'],
  diner: ['diner', 'prep', 'stock', 'bath'],
  warehouse: ['warehouse', 'storage', 'office', 'break', 'bath']
};

/** Small tagged shells on the bypass strip that open up with a compact
    program of their own: the hardware store is a sales floor and a stock
    room, the police station a front desk, an office and a lock-up store. */
export const TAG_PLAN: Record<string, RoomStyle[]> = {
  hardware: ['shop', 'stock'],
  police: ['reception', 'office', 'storage']
};

/** The plan for a one-storey shop has no stairwell. */
export const PLAN_NO_STAIRS: Record<BuildingType, RoomStyle[]> = {
  ...PLAN,
  shop: ['shop', 'stock', 'break', 'bath']
};

export const ROOM_NAME: Record<RoomStyle, string> = {
  entry: 'ENTRY HALL', reception: 'RECEPTION', treatment: 'TREATMENT ROOM',
  stairwell: 'STAIRWELL',
  living: 'LIVING ROOM', kitchen: 'KITCHEN', bedroom: 'BEDROOM', bath: 'BATHROOM',
  shop: 'SHOP FLOOR', stock: 'STORE ROOM', office: 'OFFICE', meeting: 'MEETING ROOM',
  waiting: 'WAITING ROOM', exam: 'EXAM ROOM', diner: 'DINING ROOM', prep: 'KITCHEN',
  warehouse: 'WAREHOUSE FLOOR', break: 'STAFF ROOM', storage: 'STORAGE', lounge: 'LOUNGE'
};

/** What every room of a trade must contain to read as that room in real life. */
export const ROOM_REQUIRED: Record<RoomStyle, [RectKind, number][]> = {
  entry: [['table', 1], ['cabinet', 1], ['plant', 1], ['bin', 1]],
  reception: [['desk', 1], ['chair', 1], ['bench', 1], ['plant', 1]],
  treatment: [['gurney', 1], ['cabinet', 1], ['sink', 1], ['iv', 1], ['chair', 1]],
  stairwell: [['bench', 1], ['cabinet', 1], ['plant', 1], ['bin', 1], ['shelf', 1], ['chair', 1]],
  living: [['sofa', 1], ['tv', 1], ['table', 1], ['chair', 1], ['bin', 1], ['shelf', 1], ['cabinet', 1]],
  kitchen: [['counter', 1], ['stove', 1], ['fridge', 1], ['sink', 1], ['table', 1], ['chair', 1], ['cabinet', 1], ['bin', 1], ['plant', 1]],
  bedroom: [['bed', 1], ['wardrobe', 1], ['desk', 1], ['chair', 1], ['cabinet', 1], ['bin', 1], ['shelf', 1]],
  bath: [['bathtub', 1], ['toilet', 1], ['sink', 1], ['cabinet', 1], ['shelf', 1], ['bin', 1], ['chair', 1], ['plant', 1]],
  shop: [['counter', 1], ['shelf', 2], ['fridge', 1], ['cabinet', 1]],
  stock: [['shelf', 2], ['locker', 1], ['crate', 4], ['table', 1], ['chair', 1], ['plant', 1]],
  storage: [['shelf', 2], ['locker', 1], ['crate', 1]],
  office: [['desk', 1], ['chair', 1], ['cabinet', 1], ['shelf', 1], ['bin', 1], ['plant', 1]],
  meeting: [['table', 1], ['chair', 2], ['cabinet', 1]],
  waiting: [['bench', 1], ['sofa', 1], ['plant', 1]],
  exam: [['gurney', 1], ['desk', 1], ['chair', 1], ['cabinet', 1]],
  diner: [['counter', 1], ['table', 1], ['chair', 1], ['bin', 1]],
  prep: [['counter', 1], ['stove', 1], ['fridge', 1], ['sink', 1]],
  warehouse: [['shelf', 2], ['locker', 1], ['crate', 2]],
  break: [['table', 1], ['chair', 2], ['fridge', 1], ['counter', 1], ['bin', 1], ['plant', 1], ['shelf', 1], ['tv', 1], ['cabinet', 1]],
  lounge: [['table', 1], ['chair', 1], ['fridge', 1], ['counter', 1]]
};

/** Compact pieces that fit the small walk-in rooms without reading as toys. */
const REQUIRED_SIZE: Partial<Record<RectKind, [number, number]>> = {
  sofa: [72, 28], tv: [30, 12], table: [62, 36], chair: [18, 18],
  shelf: [52, 20], cabinet: [28, 20], counter: [76, 30], stove: [28, 26],
  fridge: [28, 28], sink: [22, 18], bed: [76, 40], wardrobe: [38, 20],
  desk: [58, 26], bathtub: [54, 26], toilet: [20, 22], bench: [62, 22],
  plant: [16, 16], gurney: [56, 30], locker: [26, 48], crate: [26, 26],
  iv: [14, 14], washer: [28, 28], bin: [16, 16], monitor: [18, 14],
  curtain: [8, 56], scanner: [96, 96], screen: [40, 14]
};

const PREFERRED_WALL: Partial<Record<RectKind, 'n' | 's' | 'w' | 'e'>> = {
  sofa: 'n', tv: 's', shelf: 'w', cabinet: 'e', counter: 'n', stove: 'w',
  fridge: 'e', sink: 'e', bed: 'n', wardrobe: 'e', desk: 'n', bathtub: 'n',
  toilet: 'w', bench: 'n', plant: 'e', gurney: 'n', locker: 'e', crate: 's',
  washer: 'e', iv: 'e', bin: 'e', monitor: 'e', curtain: 'e',
  scanner: 'n', screen: 'e'
};

/** The extras that make the required set feel lived in, not just compliant. */
const ROOM_EXTRAS: Record<RoomStyle, [RectKind, number, 'n' | 's' | 'w' | 'e'][]> = {
  entry: [['shelf', 2, 'w'], ['plant', 2, 'e'], ['chair', 2, 's'], ['cabinet', 2, 'n']],
  reception: [['bench', 2, 's'], ['plant', 2, 'e'], ['tv', 1, 'n'], ['cabinet', 2, 'w'], ['chair', 1, 's'], ['bin', 1, 'e']],
  treatment: [['iv', 2, 'e'], ['sink', 1, 'w'], ['cabinet', 2, 's'], ['chair', 2, 'e'], ['plant', 1, 'w']],
  stairwell: [['bench', 2, 'w'], ['plant', 2, 'e'], ['shelf', 2, 's'], ['cabinet', 2, 'n']],
  living: [['plant', 2, 'e'], ['chair', 3, 's'], ['shelf', 2, 'w'], ['cabinet', 2, 'e'], ['bin', 1, 'e']],
  kitchen: [['shelf', 3, 's'], ['plant', 2, 'e'], ['chair', 3, 's'], ['cabinet', 2, 'e']],
  bedroom: [['tv', 1, 'e'], ['plant', 2, 'w'], ['chair', 3, 's'], ['shelf', 3, 'w'], ['cabinet', 2, 'e']],
  bath: [['washer', 1, 'e'], ['cabinet', 3, 'e'], ['plant', 2, 'w'], ['shelf', 3, 's'], ['chair', 1, 'e']],
  shop: [['shelf', 3, 'e'], ['plant', 2, 'w'], ['cabinet', 3, 's'], ['chair', 2, 's'], ['bin', 1, 'e']],
  stock: [['crate', 4, 's'], ['cabinet', 2, 'w'], ['shelf', 3, 'e'], ['locker', 1, 'e'], ['bin', 1, 'e']],
  storage: [['crate', 4, 's'], ['cabinet', 2, 'w'], ['shelf', 3, 'e'], ['locker', 1, 'e'], ['bin', 1, 'e']],
  office: [['desk', 2, 's'], ['plant', 2, 'e'], ['chair', 3, 's'], ['shelf', 3, 'w'], ['cabinet', 2, 'e'], ['bin', 1, 'e']],
  meeting: [['tv', 1, 'n'], ['plant', 2, 'e'], ['chair', 4, 's'], ['cabinet', 2, 'w']],
  waiting: [['bench', 2, 'n'], ['tv', 1, 'e'], ['plant', 2, 'w'], ['sofa', 2, 's'], ['chair', 1, 's'], ['bin', 1, 'e']],
  exam: [['iv', 2, 'e'], ['sink', 1, 'e'], ['plant', 2, 'w'], ['cabinet', 3, 's'], ['chair', 2, 's']],
  diner: [['bench', 2, 'n'], ['cabinet', 1, 'w'], ['plant', 2, 's'], ['chair', 3, 's']],
  prep: [['shelf', 3, 's'], ['cabinet', 2, 'e'], ['plant', 1, 'w'], ['chair', 1, 's']],
  warehouse: [['crate', 2, 's'], ['table', 1, 's'], ['locker', 2, 'e'], ['shelf', 2, 'w']],
  break: [['plant', 2, 'e'], ['cabinet', 2, 's'], ['chair', 3, 's'], ['shelf', 2, 'w'], ['bin', 1, 's']],
  lounge: [['plant', 2, 'e'], ['cabinet', 2, 's'], ['chair', 3, 's'], ['shelf', 2, 'w']]
};

const WALL = 18;
const PART = 16;
const INNER_DOOR = 104;
const FRONT_DOOR = 116;

interface Room {
  x: number;
  y: number;
  w: number;
  h: number;
  style: RoomStyle;
}

interface Face {
  x: number;
  y: number;
  face: number;
  along: number;
  len: number;
}

/** Axis-aligned piece used for both walls and furniture. */
function rect(x: number, y: number, w: number, h: number, kind: WorldRect['kind'], tone: number): WorldRect {
  return { x, y, w, h, kind, tone, detail: [], angle: 0 };
}

function inside(q: { x: number; y: number; w: number; h: number }, x: number, y: number, pad: number): boolean {
  return x >= q.x - pad && x <= q.x + q.w + pad && y >= q.y - pad && y <= q.y + q.h + pad;
}

function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, pad: number): boolean {
  return a.x - pad < b.x + b.w && a.x + a.w + pad > b.x && a.y - pad < b.y + b.h && a.y + a.h + pad > b.y;
}


/**
 * Carve every street building into rooms. Mutates the arrays the street
 * generator owns and returns the doorways whose coarse-grid cells must be
 * cleared so the horde can path through them.
 */
export function carveBuildingInteriors(
  world: CarveWorld,
  rand: () => number,
  opts: CarveOptions = {}
): CarveResult {
  const steps = carveSteps(world, rand, opts);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The same work with a pause before each building, for a caller that has a
    screen to keep moving. The town does not depend on the pauses. */
export function* carveSteps(
  world: CarveWorld,
  rand: () => number,
  opts: CarveOptions = {}
): Generator<void, CarveResult> {
  const doors: Doorway[] = [];
  let stairsOut: StairInfo | undefined;
  // A tag names a facade or trade, not a sealed box. Landmarks, the hospital
  // (its own trigger) and the small service sheds stay solid. Every house gets
  // a floor plan; a shopfront earns one when its lot is deep enough for the
  // audited shop and stock rooms. The small tagged pharmacy, hardware and
  // diner stay closed shells. The car wash has a 650px-deep lot, so it carves.
  const buildings = world.rects.filter((r) => r.kind === 'building' &&
    !r.landmark && r.tag !== 'hospital' && !r.interior &&
    (r.use === 'house' || !r.tag || r.tag === 'carwash' || TAG_PLAN[r.tag] !== undefined));
  for (const b of buildings) {
    // a previous apron pass may have removed this marker; never carve a ghost
    if (!world.rects.includes(b)) continue;
    yield;
    // A rotated house is carved in its own local frame, then the whole
    // floor plan turns once around the lot centre. The building rect holds
    // its world AABB in x/y/w/h and its local dimensions in rw/rh.
    const rotAngle = b.angle ?? 0;
    const rotated = rotAngle !== 0 && b.rw !== undefined && b.rh !== undefined;
    const rotCx = b.x + b.w / 2;
    const rotCy = b.y + b.h / 2;
    const beforeRects = rotated ? new Set(world.rects) : null;
    const propsStart = world.props.length;
    const labelsStart = world.labels.length;
    const lampsStart = world.lamps.length;
    const marksStart = world.wallMarks.length;
    const doorStart = doors.length;
    if (rotated) {
      b.x = rotCx - b.rw! / 2;
      b.y = rotCy - b.rh! / 2;
      b.w = b.rw!;
      b.h = b.rh!;
    }
    if (b.w < 190 || b.h < 180) continue;
    b.interior = true;
    b.pass = true;
    b.detail = [];

    // The trade comes from the building's own position, not the shared street
    // RNG: a stair or furnishing change must never re-roll every later trade.
    // A hand-placed landmark can name its trade before the carver runs; the
    // position hash still picks the trade for every procedural building.
    const forced = b.use && (BUILDING_TYPES as readonly string[]).includes(b.use)
      ? b.use as BuildingType : undefined;
    const type = opts.type ?? forced ??
      BUILDING_TYPES[Math.floor(hash2(b.x, b.y, 7) * BUILDING_TYPES.length) % BUILDING_TYPES.length];
    const noDoor = opts.noDoor === true;
    // A full ground program needs a real footprint. Every street building is
    // now placed large enough for it; this check also keeps test-sized shells
    // from asking for a stairwell they cannot hold.
    // 0.74 keeps the same two-storey share (21 of 31 shops) as the verified
    // world set; the position hash means a furnishing change cannot re-roll it
    // Every home is a single-storey walk-in floor; only offices, clinics and
    // the larger shops take a stairwell. This is a trade rule, not a house
    // footprint size, so every varied lot keeps its living/kitchen/bed bays.
    const wantsStairs = opts.stairs === true || (opts.stairs === undefined &&
      TWO_STOREY_TYPES.includes(type) &&
      (type !== 'shop' || hash2(b.x, b.y, 11) < 0.74) && b.w >= 620 && b.h >= 560);
    const plan = opts.styles ?? (b.tag ? TAG_PLAN[b.tag] : undefined) ??
      (wantsStairs ? PLAN[type] : PLAN_NO_STAIRS[type]);
    const styles = plan.filter((s) => wantsStairs || s !== 'stairwell');
    // Keep the front door inside one room bay. A door centred on the room
    // divide opens across two rooms and eats the only clear wall in both.
    const T = WALL;
    let doorAt = 0.5;
    const ix = b.x + T;
    const iy = b.y + T;
    const iw = b.w - T * 2;
    const ih = b.h - T * 2;
    // A shop or diner is a working floor: its public hall is 200px on the
    // left (280px for the short car wash lot), and the front door must be
    // cut over that hall. The offset is needed before the outer walls are
    // cut, so compute it per side here instead of after the door exists.
    // A narrow house keeps only as much hall as the 116px front door needs;
    // every other trade keeps a full 200px service hall.
    const houseSide = b.doorSide === 1 || b.doorSide === 3;
    const houseSpan = houseSide ? b.h : b.w;
    // a compact tagged shell: the front room takes half the floor along the
    // door wall, the back rooms stack beside it at full depth
    const compact = !!(b.tag && TAG_PLAN[b.tag]);
    const hallW = compact ? Math.round((b.w - T * 2) * 0.56)
      : b.tag === 'carwash' ? 280
      : type === 'house' && houseSpan < 580
        ? Math.max(houseSide ? 140 : 132, Math.round(houseSpan * 0.27))
      : 200;
    const sideHallPlan = (type === 'shop' || type === 'diner') && b.w <= 1100;
    const doorAtFor = (side: number): number =>
      sideHallPlan && side !== 1 && side !== 3 ? (T + hallW / 2) / b.w : 0.5;
    const gapAlong = (len: number, at = 0.5): { a: number; b: number } => {
      const gap = Math.min(FRONT_DOOR, len - 40);
      const c = Math.max(gap / 2 + 20, Math.min(len - gap / 2 - 20, len * at));
      return { a: c - gap / 2, b: c + gap / 2 };
    };

    const around: Doorway[] = [];
    /* Pick a side with open ground. A door that opens into the next building
       is a wall with a handle: keep every facade walkable instead of deleting
       the neighbour to make room. */
    const apronFor = (side: number): { x: number; y: number; w: number; h: number } => {
      const len = side === 0 || side === 2 ? b.w : b.h;
      const g = gapAlong(len, doorAtFor(side));
      const c = (g.a + g.b) / 2;
      const span = 210;
      const depth = 132;
      if (side === 0) return { x: b.x + c - span / 2, y: b.y - depth, w: span, h: depth };
      if (side === 2) return { x: b.x + c - span / 2, y: b.y + b.h, w: span, h: depth };
      if (side === 3) return { x: b.x - depth, y: b.y + c - span / 2, w: depth, h: span };
      return { x: b.x + b.w, y: b.y + c - span / 2, w: depth, h: span };
    };
    const order = [0, 1, 2, 3];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const doorSide = noDoor ? -1 : (b.doorSide ?? order.find((side) => {
      const ap = apronFor(side);
      return !world.rects.some((q) => q.kind === 'building' && q !== b && overlaps(q, ap, 8));
    }) ?? order[0]);
    const sideW = doorSide === 1 || doorSide === 3;

    /* ---------- outer walls with the front door ---------- */
    const wallRun = (x: number, y: number, w: number, h: number): void => {
      world.rects.push(rect(x, y, w, h, 'wall', 0.5));
    };

    // north / south
    for (const north of [true, false]) {
      const y = north ? b.y : b.y + b.h - T;
      const doorHere = !noDoor && doorSide === (north ? 0 : 2);
      if (doorHere) {
        const g = gapAlong(b.w, doorAtFor(doorSide));
        if (g.a > 0) wallRun(b.x, y, g.a, T);
        if (g.b < b.w) wallRun(b.x + g.b, y, b.w - g.b, T);
        around.push({ x: b.x + g.a, y: y - 8, w: g.b - g.a, h: T + 16 });
        doors.push({ x: b.x + g.a, y: y - 8, w: g.b - g.a, h: T + 16 });
      } else {
        wallRun(b.x, y, b.w, T);
      }
    }
    // west / east
    for (const west of [true, false]) {
      const x = west ? b.x : b.x + b.w - T;
      const doorHere = !noDoor && doorSide === (west ? 3 : 1);
      if (doorHere) {
        const g = gapAlong(b.h, doorAtFor(doorSide));
        if (g.a > 0) wallRun(x, b.y, T, g.a);
        if (g.b < b.h) wallRun(x, b.y + g.b, T, b.h - g.b);
        around.push({ x: x - 8, y: b.y + g.a, w: T + 16, h: g.b - g.a });
        doors.push({ x: x - 8, y: b.y + g.a, w: T + 16, h: g.b - g.a });
      } else {
        wallRun(x, b.y, T, b.h);
      }
    }

    if (around.length > 0) {
      b.door = { ...around[0], side: doorSide };
      /* keep the walk to the door clear: a tree, car or container parked on
         the threshold would hide the entrance and split the flow field */
      const d = around[0];
      const out = doorSide === 0 ? { x: 0, y: -1 } : doorSide === 1 ? { x: 1, y: 0 }
        : doorSide === 2 ? { x: 0, y: 1 } : { x: -1, y: 0 };
      const span = 210;
      const depth = 132;
      const apron = out.x !== 0
        ? { x: out.x > 0 ? d.x + d.w : d.x - depth, y: d.y + d.h / 2 - span / 2, w: depth, h: span }
        : { x: d.x + d.w / 2 - span / 2, y: out.y > 0 ? d.y + d.h : d.y - depth, w: span, h: depth };
      for (let i = world.rects.length - 1; i >= 0; i--) {
        const q = world.rects[i];
        if (q === b || q.interior) continue;
        // only street clutter moves for a door. A building, a wall or a piece
        // of furniture belongs to someone else: deleting it leaves a floor
        // plan with no building around it and a hole in the solid grid.
        if (q.kind !== 'car' && q.kind !== 'container' && q.kind !== 'fence') continue;
        if (!overlaps(q, apron, 2)) continue;
        world.rects.splice(i, 1);
      }
      for (let i = world.circles.length - 1; i >= 0; i--) {
        const c = world.circles[i];
        if (!circleRect(c.x, c.y, c.r + 3, apron.x, apron.y, apron.w, apron.h)) continue;
        world.circles.splice(i, 1);
      }
    }

    /* ---------- entry hall with rooms off both sides ---------- */
    // A single corridor from the street door gives every trade a real front
    // room and a back stairwell. The old 2x2 grid turned a large footprint
    // into two giant rooms; this gives seven real rooms without cramping.
    // A shop or diner is a working floor: put its service hall on one side so
    // the stock, staff and bathroom rooms get the full depth of the lot, not a
    // half-width slice. That is what lets a deep high-street lot pass the
    // audited 18-piece stock and 14-piece bath baselines. The front door sits
    // on the hall, not the centre of the facade.
    // Only working shop/diner floors get the service hall. A house keeps its
    // original cross-hall plan, so its living room is not split into a narrow
    // slice and the stairwell still has room for a real flight.
    const vertical = compact || (doorSide !== 1 && doorSide !== 3);
    const sideHall = compact || (sideHallPlan && vertical);
    doorAt = doorAtFor(doorSide);
    const sideStyles = styles.slice(1);
    // Small houses take a 2/3 split: living and kitchen share the top row, so
    // even a 600x600 house has a 14-piece living room. The 700x650 house
    // keeps the centred split that already gives it 14. Other trades keep
    // the centred split so the TOWN HALL office keeps its 16/10/6 rooms.
    const firstCount = type === 'house' ? 2 : Math.ceil(sideStyles.length / 2);
    const firstStyles = sideStyles.slice(0, firstCount);
    const secondStyles = sideStyles.slice(firstCount);
    const rooms: Room[] = [];
    const hall: Room = vertical
      ? { x: sideHall ? ix : ix + (iw - hallW) / 2, y: iy, w: hallW, h: ih, style: styles[0] }
      : sideHall
        ? { x: doorSide === 1 ? ix + iw - hallW : ix, y: iy, w: hallW, h: ih, style: styles[0] }
        : { x: ix, y: iy + (ih - hallW) / 2, w: iw, h: hallW, style: styles[0] };
    const addDoor = (x: number, y: number, w: number, h: number): void => {
      const d = { x, y, w, h };
      around.push(d);
      doors.push(d);
    };
    const wallDoorVertical = (x: number, room: Room): void => {
      const gap = Math.min(INNER_DOOR, Math.max(64, room.h - 40));
      const gs = room.y + room.h / 2 - gap / 2;
      if (gs > room.y + 6) wallRun(x, room.y, PART, gs - room.y);
      if (room.y + room.h - gs - gap > 6) wallRun(x, gs + gap, PART, room.y + room.h - gs - gap);
      addDoor(x - 8, gs, PART + 16, gap);
    };
    const wallDoorHorizontal = (y: number, room: Room): void => {
      const gap = Math.min(INNER_DOOR, Math.max(64, room.w - 40));
      const gs = room.x + room.w / 2 - gap / 2;
      if (gs > room.x + 6) wallRun(room.x, y, gs - room.x, PART);
      if (room.x + room.w - gs - gap > 6) wallRun(gs + gap, y, room.x + room.w - gs - gap, PART);
      addDoor(gs, y - 8, gap, PART + 16);
    };

    if (vertical) {
      const sideW = sideHall ? iw - hallW - PART : (iw - hallW - PART * 2) / 2;
      const rightX = hall.x + hallW + PART;
      // A bathroom does not need the same depth as a bedroom or an office.
      // Weighting the rows keeps the wet room compact and gives the space to
      // the working rooms, instead of leaving one giant tiled box upstairs.
      const weightsFor = (list: RoomStyle[]): number[] => list.map((s) =>
        s === 'bath' ? 1 : s === 'storage' ? 1.16
          : s === 'office' ? 1.08 : s === 'stock' ? 1.14 : 1);
      const heightsFor = (list: RoomStyle[]): number[] => {
        const usable = ih - PART * Math.max(0, list.length - 1);
        const weights = weightsFor(list);
        const total = weights.reduce((a, b) => a + b, 0) || 1;
        return weights.map((w) => usable * w / total);
      };
      const leftHeights = heightsFor(sideHall ? [] : firstStyles);
      const rightHeights = heightsFor(sideHall ? sideStyles : secondStyles);
      let leftY = iy;
      let rightY = iy;
      const leftRooms = (sideHall ? [] : firstStyles).map((style, i) => {
        const room = { x: ix, y: leftY, w: sideW, h: leftHeights[i], style };
        leftY += leftHeights[i] + PART;
        return room;
      });
      const rightRooms = (sideHall ? sideStyles : secondStyles).map((style, i) => {
        const room = { x: rightX, y: rightY, w: sideW, h: rightHeights[i], style };
        rightY += rightHeights[i] + PART;
        return room;
      });
      for (const room of leftRooms) wallDoorVertical(hall.x - PART, room);
      for (const room of rightRooms) wallDoorVertical(hall.x + hallW, room);
      for (let i = 1; i < leftRooms.length; i++) {
        wallRun(ix, leftRooms[i].y - PART / 2, sideW, PART);
      }
      for (let i = 1; i < rightRooms.length; i++) {
        wallRun(rightX, rightRooms[i].y - PART / 2, sideW, PART);
      }
      rooms.push(hall, ...leftRooms, ...rightRooms);
    } else {
      const sideH = (ih - hallW - PART * 2) / 2;
      const bottomY = hall.y + hallW + PART;
      const cellW = (n: number): number => (iw - PART * Math.max(0, n - 1)) / Math.max(1, n);
      const topW = cellW(firstStyles.length);
      const bottomW = cellW(secondStyles.length);
      const topRooms = firstStyles.map((style, i) => ({
        x: ix + i * (topW + PART), y: iy, w: topW, h: sideH, style
      }));
      const bottomRooms = secondStyles.map((style, i) => ({
        x: ix + i * (bottomW + PART), y: bottomY, w: bottomW, h: sideH, style
      }));
      for (const room of topRooms) wallDoorHorizontal(hall.y - PART, room);
      for (const room of bottomRooms) wallDoorHorizontal(hall.y + hallW, room);
      for (let i = 1; i < topRooms.length; i++) {
        wallRun(topRooms[i].x - PART / 2, iy, PART, sideH);
      }
      for (let i = 1; i < bottomRooms.length; i++) {
        wallRun(bottomRooms[i].x - PART / 2, bottomY, PART, sideH);
      }
      rooms.push(hall, ...topRooms, ...bottomRooms);
    }

    /* The entry hall is centred under the front door, so no partition crosses
       the 116px threshold. The old trim pass is kept for safety. */
    if (around.length > 0) {
      const front = around[0];
      const clear = frontDoorCorridor(front, doorSide);
      const hits = world.rects.filter((q) =>
        q.kind === 'wall' && q.x > b.x + 2 && q.y > b.y + 2 &&
        q.x + q.w < b.x + b.w - 2 && q.y + q.h < b.y + b.h - 2 &&
        q.x < clear.x + clear.w && q.x + q.w > clear.x &&
        q.y < clear.y + clear.h && q.y + q.h > clear.y);
      for (const q of hits) {
        const i = world.rects.indexOf(q);
        if (i < 0) continue;
        world.rects.splice(i, 1);
        if (q.w >= q.h) {
          if (clear.x - q.x >= 6) world.rects.push(rect(q.x, q.y, clear.x - q.x, q.h, 'wall', q.tone));
          const rx = clear.x + clear.w;
          if (q.x + q.w - rx >= 6) world.rects.push(rect(rx, q.y, q.x + q.w - rx, q.h, 'wall', q.tone));
        } else {
          if (clear.y - q.y >= 6) world.rects.push(rect(q.x, q.y, q.w, clear.y - q.y, 'wall', q.tone));
          const by = clear.y + clear.h;
          if (q.y + q.h - by >= 6) world.rects.push(rect(q.x, by, q.w, q.y + q.h - by, 'wall', q.tone));
        }
        const gx = Math.max(q.x, clear.x);
        const gy = Math.max(q.y, clear.y);
        const gw = Math.min(q.x + q.w, clear.x + clear.w) - gx;
        const gh = Math.min(q.y + q.h, clear.y + clear.h) - gy;
        if (gw > 0 && gh > 0) addDoor(gx, gy, gw, gh);
      }
    }

    b.use = type;
    b.floor = type === 'house' || type === 'diner' ? 'wood'
      : type === 'office' || type === 'clinic' ? 'carpet'
        : type === 'shop' ? 'tile' : 'concrete';
    b.rooms = rooms.map((q) => ({ x: q.x, y: q.y, w: q.w, h: q.h, style: q.style }));

    /* ---------- stairs in their own stairwell ---------- */
    // A flight in a working room reads as clutter. Every two-storey trade now
    // has a dedicated stairwell room, and the flight never leaves that room.
    let stairs: StairInfo | undefined;
    if (wantsStairs) {
      const room = rooms.find((q) => q.style === 'stairwell');
      const doorLanes = around.map((d) => doorwayLane(d));
      if (room) {
        // A real flight, not a ladder: the treads are wide enough for two
        // shoulders and the head landing sits clear of the wall it faces.
        // Run the long axis along the longer side of the stairwell and keep
        // floor open at the head, the foot and both rail sides.
        const vertical = room.h >= room.w;
        const across = vertical ? room.w : room.h;
        const along = vertical ? room.h : room.w;
        // Shallow stairwells keep a shorter run and a little more side floor
        // so the room still fits its full furniture set beside the flight.
        const shallow = across < 145;
        const sideClear = shallow ? 8 : 16;
        const HEAD_CLEAR = 24;
        const FOOT_CLEAR = shallow ? 56 : 44;
        const width = shallow ? 96 : Math.max(84, Math.min(112, Math.floor(across - sideClear * 2)));
        const preferred = shallow ? 124 : 220;
        const length = Math.min(preferred, Math.max(width + 34, Math.floor(along - HEAD_CLEAR - FOOT_CLEAR)));
        const form = vertical ? { w: width, h: length } : { w: length, h: width };
        const xs = vertical
          ? [room.x + sideClear, room.x + room.w - form.w - sideClear]
          : [room.x + HEAD_CLEAR, room.x + room.w - form.w - FOOT_CLEAR];
        const ys = vertical
          ? [room.y + HEAD_CLEAR, room.y + room.h - form.h - FOOT_CLEAR]
          : [room.y + sideClear, room.y + room.h - form.h - sideClear];
        const corners = xs.flatMap((cx) => ys.map((cy) =>
          ({ x: cx, y: cy, w: form.w, h: form.h })));
        // A walk-in upper floor has no street door. Its flight sits mid-room
        // along the long axis so real floor shows at the head and the foot
        // instead of pinning either end against an end wall.
        const centered = {
          x: room.x + (room.w - form.w) / 2, y: room.y + (room.h - form.h) / 2,
          w: form.w, h: form.h
        };
        const fits = (c: { x: number; y: number; w: number; h: number }): boolean =>
          c.x >= room.x + 8 && c.y >= room.y + 8 &&
          c.x + c.w <= room.x + room.w - 8 && c.y + c.h <= room.y + room.h - 8;
        // Pick the fitting corner with the most open floor beyond the foot,
        // not merely the first that fits: a stair should never be forced
        // against the wall when another corner gives the flight room.
        const footGap = (c: { x: number; y: number; w: number; h: number }): number =>
          vertical ? room.y + room.h - (c.y + c.h) : room.x + room.w - (c.x + c.w);
        const clear = corners.filter((c) => fits(c) && !doorLanes.some((l) => overlaps(c, l, 10)));
        const pool = clear.length > 0 ? clear : corners.filter(fits);
        let open: { x: number; y: number; w: number; h: number } | undefined;
        // Centring across the room leaves an equal side floor on both rails
        // (44px in the standard 200px upper stairwell), so side doors stay
        // reachable on either side of the flight.
        if (noDoor && fits(centered)) {
          open = centered;
        } else {
          for (const c of pool) if (!open || footGap(c) > footGap(open)) open = c;
        }
        if (open) {
          const flight = rect(Math.round(open.x), Math.round(open.y), open.w, open.h, 'stairs', rand());
          flight.pass = true;
          world.rects.push(flight);
          const trigger = flight.w >= flight.h
            ? { x: flight.x, y: flight.y + 6, w: Math.min(44, flight.w), h: flight.h - 12 }
            : { x: flight.x + 6, y: flight.y, w: flight.w - 12, h: Math.min(44, flight.h) };
          stairs = { x: flight.x, y: flight.y, w: flight.w, h: flight.h, trigger, room: 'stairwell' };
          stairsOut = stairs;
        }
      }
    }
    b.floors = stairs ? 2 : 1;
    if (stairs) b.stair = { x: stairs.x, y: stairs.y, w: stairs.w, h: stairs.h };

    /* ---------- furnishing ---------- */
    // Only rectangles that can touch this building matter to its room BFS.
    // Scanning the whole street for every 8px cell was the cold-build cost.
    const blockers: WorldRect[] = world.rects.filter((q) =>
      !q.pass && q.x < b.x + b.w + 16 && q.y < b.y + b.h + 16 &&
      q.x + q.w > b.x - 16 && q.y + q.h > b.y - 16);
    const dropBlocker = (q: WorldRect): void => {
      const i = blockers.indexOf(q);
      if (i >= 0) blockers.splice(i, 1);
    };
    const placed: WorldRect[] = [];
    const extras: WorldRect[] = [];
    // Bays an extra failed to use because it would seal the room. The next
    // attempt at the same kind steps past them instead of retrying the bay.
    const refused: { x: number; y: number; w: number; h: number }[] = [];
    // Keep the approach to every doorway clear, not only the 34px opening. A
    // counter or sofa 15px inside the door otherwise makes the room a box.
    const lanes = around.slice();
    // the entry hall is the only route from the street door to every back
    // room. Keep a continuous centre lane even when the trade wants a counter
    // or reception desk against both walls. A narrow-frontage house hall is
    // only 132px wide: a 48px centre lane plus its placement pad would block
    // the required table in every bay, so rely on the door lanes, pocket seal
    // and strict street-to-room walk proof there instead.
    const narrowHouseHall = type === 'house' && houseSpan < 580;
    if (!narrowHouseHall) lanes.push({ x: hall.x + hall.w / 2 - 24, y: hall.y, w: 48, h: hall.h });
    // a flight is not a shelf: keep its whole footprint and approach clear
    if (stairs) lanes.push({ x: stairs.x - 10, y: stairs.y - 10, w: stairs.w + 20, h: stairs.h + 20 });
    const APPROACH = 48;
    for (const d of around) {
      // Keep the whole opening and both jambs walkable, not just the middle:
      // furniture may stand beside the frame, never inside the 116px opening.
      if (d.w > d.h) {
        lanes.push({ x: d.x, y: d.y - APPROACH, w: d.w, h: d.h + APPROACH * 2 });
      } else {
        lanes.push({ x: d.x - APPROACH, y: d.y, w: d.w + APPROACH * 2, h: d.h });
      }
    }
    const canPlace = (x: number, y: number, w: number, h: number, room: Room, pad: number, flush = false): boolean => {
      const q = { x, y, w, h };
      if (flush) {
        // Wall pieces sit on the inner wall face. A 10px gap behind a chair
        // is narrower than the player body and becomes an unreachable pocket.
        if (q.x < room.x || q.y < room.y) return false;
        if (q.x + q.w > room.x + room.w || q.y + q.h > room.y + room.h) return false;
      } else {
        if (q.x < room.x + 8 || q.y < room.y + 8) return false;
        if (q.x + q.w > room.x + room.w - 8 || q.y + q.h > room.y + room.h - 8) return false;
      }
      for (const lane of lanes) if (overlaps(q, lane, 12)) return false;
      for (const other of placed) if (overlaps(q, other, pad)) return false;
      for (const other of refused) if (overlaps(q, other, pad)) return false;
      return true;
    };
    // `overlaps` adds this pad to the other rect, so 26 here keeps a full
    // player diameter free. 8px let a stove and table leave a 23px slot.
    const put = (kind: WorldRect['kind'], x: number, y: number, w: number, h: number, room: Room, pad = 26, flush = false): boolean => {
      // test the exact integer rectangle that will exist in the world: checking
      // a float and then rounding can move a table half a pixel into a lane
      const qx = Math.round(x);
      const qy = Math.round(y);
      const qw = Math.round(w);
      const qh = Math.round(h);
      if (!canPlace(qx, qy, qw, qh, room, pad, flush)) return false;
      // Tone comes from the piece's own position, never the shared RNG: a
      // furnishing change must not re-roll the trades, door sides or the
      // aftermath of every later building.
      const q = rect(qx, qy, qw, qh, kind, hash2(qx, qy, 7));
      // a dining or meeting table is timber, not a hospital trolley
      if (kind === 'table') q.color = '#6b4a30';
      placed.push(q);
      world.rects.push(q);
      blockers.push(q);
      return true;
    };
    // Wall faces do not move while a room is furnished. Cache them per room
    // and side: the old loop scanned every wall in the world for every piece.
    const wallFaceCache = new Map<string, number>();
    // A room object keeps its own four faces: building the text key for every
    // tentative piece was most of this lookup. A room seen for the first time
    // still goes through the text key, so two room objects with the same
    // rectangle share one answer exactly as before.
    const roomFaces = new WeakMap<Room, Partial<Record<'n' | 's' | 'w' | 'e', number>>>();
    const wallFace = (room: Room, side: 'n' | 's' | 'w' | 'e'): number => {
      let faces = roomFaces.get(room);
      const quick = faces?.[side];
      if (quick !== undefined) return quick;
      if (!faces) roomFaces.set(room, (faces = {}));
      const cacheKey = `${room.x},${room.y},${room.w},${room.h}:${side}`;
      const cached = wallFaceCache.get(cacheKey);
      if (cached !== undefined) {
        faces[side] = cached;
        return cached;
      }
      let face = side === 'w' ? room.x : side === 'e' ? room.x + room.w
        : side === 'n' ? room.y : room.y + room.h;
      for (const q of world.rects) {
        if (q.kind !== 'wall') continue;
        if (side === 'w' || side === 'e') {
          if (q.y >= room.y + room.h || q.y + q.h <= room.y) continue;
          if (side === 'w' && q.x <= room.x + 20 && q.x + q.w >= room.x - 20) face = Math.max(face, q.x + q.w);
          if (side === 'e' && q.x <= room.x + room.w + 20 && q.x + q.w >= room.x + room.w - 20) face = Math.min(face, q.x);
        } else {
          if (q.x >= room.x + room.w || q.x + q.w <= room.x) continue;
          if (side === 'n' && q.y <= room.y + 20 && q.y + q.h >= room.y - 20) face = Math.max(face, q.y + q.h);
          if (side === 's' && q.y <= room.y + room.h + 20 && q.y + q.h >= room.y + room.h - 20) face = Math.min(face, q.y);
        }
      }
      wallFaceCache.set(cacheKey, face);
      faces[side] = face;
      return face;
    };
    const putAgainst = (
      kind: WorldRect['kind'], w: number, h: number, room: Room, side: 'n' | 's' | 'w' | 'e', along: number
    ): boolean => {
      // Pieces along the same wall may stand shoulder to shoulder; the walkway
      // in front of them stays clear. Only tables and floor pieces need 26px.
      // Sit on the real inner wall face: a fixed 10px gap is narrower than the
      // player body and becomes an unreachable pocket behind the piece. The
      // original 600x600 west-door homes keep their checked 10px baseline.
      const legacy = b.use !== 'house' ||
        (room.style === 'stairwell' && (b.rooms ?? []).some((r) => r.style === 'stairwell')) ||
        (b.w === 600 && b.h === 600 && b.doorSide === 3);
      const inset = legacy ? 10 : 1;
      if (side === 'n') return put(kind, room.x + along, legacy ? room.y + inset : wallFace(room, 'n') + inset, w, h, room, 6, !legacy);
      if (side === 's') return put(kind, room.x + along, legacy ? room.y + room.h - h - inset : wallFace(room, 's') - h - inset, w, h, room, 6, !legacy);
      if (side === 'w') return put(kind, legacy ? room.x + inset : wallFace(room, 'w') + inset, room.y + along, w, h, room, 6, !legacy);
      return put(kind, legacy ? room.x + room.w - w - inset : wallFace(room, 'e') - w - inset, room.y + along, w, h, room, 6, !legacy);
    };
    /* A table set that tries the middle, then a corner: a door lane through
       the middle must not leave a dining room with no table at all. */
    const tableSet = (w: number, h: number, room: Room): boolean => {
      // A full table with chairs needs room on every side. In a narrow room a
      // 160px board plus chairs seals the path from the door; use a cafe table.
      if (room.w - w < 76 || room.h - h < 76) {
        w = Math.max(56, Math.min(w, 72));
        h = Math.max(34, Math.min(h, 42));
      }
      // Corner tables sit close to both walls. On upper floors an 18px offset
      // left a thin diagonal sliver at the table corner that a player body
      // cannot enter; upper tables hug the wall, while street layouts keep
      // their checked baseline spacing.
      const edge = b.use === 'house' && !(b.rooms ?? []).some((r) => r.style === 'stairwell')
        ? 1
        : (noDoor ? 12 : 18);
      const spots = [
        { x: room.x + room.w / 2 - w / 2, y: room.y + room.h / 2 - h / 2 },
        { x: room.x + edge, y: room.y + room.h - h - edge },
        { x: room.x + room.w - w - edge, y: room.y + edge },
        { x: room.x + edge, y: room.y + edge },
        { x: room.x + room.w - w - edge, y: room.y + room.h - h - edge }
      ];
      // Put the table away from the doors first. A table centred in front of
      // the only door, with chairs each side, can seal the room.
      const laneGap = (s: { x: number; y: number }): number => {
        let best = Infinity;
        for (const l of lanes) {
          const dx = Math.max(l.x - (s.x + w), 0, s.x - (l.x + l.w));
          const dy = Math.max(l.y - (s.y + h), 0, s.y - (l.y + l.h));
          best = Math.min(best, Math.hypot(dx, dy));
        }
        return best;
      };
      // A shallow, wide room (the car wash back rooms) needs its table at an
      // end, not in the middle: an end table leaves one open floor for the
      // shelves and crates and keeps the walk from the door clear.
      const shallowWide = room.h < 150 && room.w >= room.h * 1.6;
      const edgeSpots = shallowWide
        ? [
          { x: room.x + room.w - w - edge, y: room.y + room.h / 2 - h / 2 },
          { x: room.x + edge, y: room.y + room.h / 2 - h / 2 }
        ]
        : [];
      const ordered = [...edgeSpots, ...spots.slice().sort((a, b) => laneGap(b) - laneGap(a))];
      // Chairs sit on the long sides, not the ends: an end chair in a narrow
      // room sits in the side gap and seals the walkway. In a wide, shallow
      // room the table is turned: side chairs keep the top and bottom walks
      // open, so a 111px stock room is not split in two by one table set.
      const wideRoom = room.w >= room.h * 1.8;
      const setChairs = (s: { x: number; y: number }, tw: number, th: number): void => {
        if (wideRoom) {
          const cy = s.y + th / 2;
          put('chair', s.x - 24, cy - 10, 20, 20, room, 0);
          put('chair', s.x + tw + 4, cy - 10, 20, 20, room, 0);
        } else {
          const cx = s.x + tw / 2;
          put('chair', cx - 10, s.y - 24, 20, 20, room, 0);
          put('chair', cx - 10, s.y + th + 4, 20, 20, room, 0);
        }
      };
      for (const s of ordered) {
        if (!put('table', s.x, s.y, w, h, room)) continue;
        setChairs(s, w, h);
        return true;
      }
      // Try a smaller table instead of ignoring a door lane: a blocked room
      // door is worse than a room with a small table, or with none.
      const sw = Math.max(56, Math.min(w, 72));
      const sh = Math.max(34, Math.min(h, 42));
      for (const s of ordered) {
        const x = Math.max(room.x + edge, Math.min(room.x + room.w - sw - edge, s.x + (w - sw) / 2));
        const y = Math.max(room.y + edge, Math.min(room.y + room.h - sh - edge, s.y + (h - sh) / 2));
        // put() -> canPlace() already tests the door lanes, including this
        // clamped corner; do not duplicate that check here.
        if (!put('table', x, y, sw, sh, room)) continue;
        setChairs({ x, y }, sw, sh);
        return true;
      }
      return false;
    };

    // Not every room is a kill room. A deterministic subset gets the bodies,
    // blood and debris of the people who died there; the rest stay clean-ish
    // and keep only everyday clutter, so a later real kill is what stains them.
    const goreRooms = new Set<number>();
    if (rooms.length > 0) {
      const salt = Math.abs(Math.floor(b.x * 0.37 + b.y * 0.73 + b.w * 0.11 + b.h * 0.19));
      for (let i = 0; i < rooms.length; i++) {
        if ((salt + i * 17) % 5 < 2) goreRooms.add(i);
      }
      goreRooms.add(salt % rooms.length);
    }
    for (const [roomIndex, room] of rooms.entries()) {
      // Refused bays belong to the room that tried them, never to the next room.
      refused.length = 0;
      // A rug under the furniture keeps a large room from reading as a bare
      // box, even when the required pieces sit against the walls.
      if (room.style !== 'shop' && room.style !== 'warehouse' &&
        room.style !== 'kitchen' && room.style !== 'prep') {
        const horizontal = room.w >= room.h;
        const len = horizontal ? room.w : room.h;
        const count = len > 520 ? 3 : len > 300 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          const t = (i + 1) / (count + 1);
          const rx = horizontal ? room.x + room.w * t : room.x + room.w / 2;
          const ry = horizontal ? room.y + room.h / 2 : room.y + room.h * t;
          // A rug is decor, never a stair cover. This shared rule runs on the
          // street and the upper walk-in, so neither floor needs a late
          // filter that misses the half laid across the flight.
          if (stairs && rx > stairs.x - 60 && rx < stairs.x + stairs.w + 60 &&
            ry > stairs.y - 60 && ry < stairs.y + stairs.h + 60) continue;
          world.props.push({ x: rx, y: ry, kind: 'rug', seed: rand(), angle: 0 });
        }
      }

      const roomFurniture = (): WorldRect[] => placed.filter((q) =>
        q.x + q.w / 2 > room.x && q.x + q.w / 2 < room.x + room.w &&
        q.y + q.h / 2 > room.y && q.y + q.h / 2 < room.y + room.h);
      const countKind = (kind: RectKind): number =>
        roomFurniture().filter((q) => q.kind === kind).length;
      const fitPiece = (
        kind: RectKind, pref: 'n' | 's' | 'w' | 'e'
      ): boolean => {
        const dims = REQUIRED_SIZE[kind] ?? [36, 24];
        const tryWalls = (
          pw: number, ph: number, sides: ('n' | 's' | 'w' | 'e')[]
        ): boolean => {
          for (const side of sides) {
            const alongLen = side === 'n' || side === 's' ? room.w : room.h;
            const span = side === 'n' || side === 's' ? pw : ph;
            if (span > alongLen - 16) continue;
            const max = Math.max(8, alongLen - span - 10);
            const spots: number[] = [];
            for (let at = 8; at <= max; at += 12) spots.push(at);
            spots.push(max);
            for (const along of spots) {
              if (putAgainst(kind, pw, ph, room, side, Math.round(along))) return true;
            }
          }
          return false;
        };
        const scales = room.style === 'stock' ? [0.8, 0.72, 0.64]
          : room.style === 'bedroom' || room.style === 'bath'
            ? [0.86, 0.78, 0.68]
            : room.style === 'living' || room.style === 'shop'
              ? [0.9, 0.82, 0.72]
              : [1, 0.84, 0.7];
        for (const scale of scales) {
          const w = Math.max(14, Math.round(dims[0] * scale));
          const h = Math.max(12, Math.round(dims[1] * scale));
          const sides: ('n' | 's' | 'w' | 'e')[] = [pref, 'n', 'e', 's', 'w'];
          if (tryWalls(w, h, sides)) return true;
          // A stairwell can be too narrow for a horizontal bench beside the
          // full front-door opening. Turn the piece onto a side wall before
          // giving up: a 22x62 bench fits the 33px strip a 62x22 one cannot.
          if (room.style === 'stairwell' && tryWalls(h, w, ['w', 'e'])) return true;
          const corners = [
            { x: room.x + 8, y: room.y + 8 },
            { x: room.x + room.w - w - 8, y: room.y + 8 },
            { x: room.x + 8, y: room.y + room.h - h - 8 },
            { x: room.x + room.w - w - 8, y: room.y + room.h - h - 8 }
          ];
          for (const c of corners) if (put(kind, c.x, c.y, w, h, room, 4)) return true;
          // if the planned wall slots are taken, walk the whole room floor and
          // keep the piece close to a wall: this finds narrow clear bays that
          // a fixed set of corners misses.
          for (let gy = room.y + 8; gy <= room.y + room.h - h - 8; gy += 8) {
            for (let gx = room.x + 8; gx <= room.x + room.w - w - 8; gx += 8) {
              const nearWall = gx <= room.x + 14 || gx + w >= room.x + room.w - 14 ||
                gy <= room.y + 14 || gy + h >= room.y + room.h - 14;
              if (!nearWall) continue;
              if (put(kind, gx, gy, w, h, room, 4)) return true;
            }
          }
        }
        return false;
      };
      const fitTableFloor = (): boolean => {
        const tw = Math.min(36, Math.max(30, room.w - 60));
        const th = Math.min(26, Math.max(20, room.h - 60));
        for (let gy = room.y + 12; gy <= room.y + room.h - th - 12; gy += 8) {
          for (let gx = room.x + 12; gx <= room.x + room.w - tw - 12; gx += 8) {
            if (put('table', gx, gy, tw, th, room, 4)) return true;
          }
        }
        return false;
      };
      const ensure = (kind: RectKind, need: number): boolean => {
        for (let guard = 0; guard < 8 && countKind(kind) < need; guard++) {
          let ok = false;
          if (kind === 'table') {
            const tw = Math.min(66, Math.max(46, room.w - 44));
            const th = Math.min(40, Math.max(30, room.h - 44));
            ok = tableSet(tw, th, room);
          }
          if (!ok) ok = fitPiece(kind, PREFERRED_WALL[kind] ?? 'n');
          if (!ok && kind === 'table') ok = fitTableFloor();
          if (!ok) return false;
        }
        return countKind(kind) >= need;
      };
      // The room grid never changes size while furniture is placed, so keep
      // its buffers for every tentative piece instead of allocating the same
      // typed arrays on each check. This is the hot path of the cold build.
      const rcStep = 8;
      const rcGx0 = b.x + 8;
      const rcGy0 = b.y + 8;
      const rcX0 = rcGx0 + Math.ceil((room.x + 8 - rcGx0) / rcStep) * rcStep;
      const rcY0 = rcGy0 + Math.ceil((room.y + 8 - rcGy0) / rcStep) * rcStep;
      const rcCols = Math.max(1, Math.floor((room.x + room.w - 8 - rcX0) / rcStep) + 1);
      const rcRows = Math.max(1, Math.floor((room.y + room.h - 8 - rcY0) / rcStep) + 1);
      const rcOpen = new Uint8Array(rcCols * rcRows);
      const rcSeen = new Uint8Array(rcCols * rcRows);
      const rcQueue = new Int32Array(rcCols * rcRows);
      const rcPocket = new Uint8Array(rcCols * rcRows);
      const rcStack: number[] = [];
      const roomReachable = (): boolean => {
        // Street rooms use the finer grid and reject any pocket; upper rooms
        // keep the older heuristic during placement, and the gate's strict
        // walk-in proof checks the finished floor at the player radius.
        const step = rcStep;
        const x0 = rcX0;
        const y0 = rcY0;
        const cols = rcCols;
        const rows = rcRows;
        // Cache the open grid for this walk. Every BFS, centre-patch and pocket
        // scan below used to re-test all blockers at every cell; one pass is
        // enough and keeps the cold town build inside its performance budget.
        const open = rcOpen;
        open.fill(1);
        // Rasterise each blocker into the room grid once. Testing every cell
        // against every piece was the hot loop of the cold town build.
        for (const q of blockers) {
          const bx0 = Math.max(0, Math.floor((q.x - PLAYER_R - x0) / step));
          const bx1 = Math.min(cols - 1, Math.ceil((q.x + q.w + PLAYER_R - x0) / step));
          const by0 = Math.max(0, Math.floor((q.y - PLAYER_R - y0) / step));
          const by1 = Math.min(rows - 1, Math.ceil((q.y + q.h + PLAYER_R - y0) / step));
          for (let cy = by0; cy <= by1; cy++) {
            const y = y0 + cy * step;
            for (let cx = bx0; cx <= bx1; cx++) {
              const idx = cy * cols + cx;
              if (open[idx] && circleRect(x0 + cx * step, y, PLAYER_R, q.x, q.y, q.w, q.h)) open[idx] = 0;
            }
          }
        }
        let freeTotal = 0;
        for (let i = 0; i < open.length; i++) if (open[i]) freeTotal++;
        const free = (cx: number, cy: number): boolean =>
          cx >= 0 && cy >= 0 && cx < cols && cy < rows && open[cy * cols + cx] === 1;
        // A wall doorway straddles the 16px partition, so its centre sits
        // 8px outside the room rectangle. Use a small margin; otherwise a
        // side room looks doorless and its furniture may seal its only door.
        const doorPad = 20;
        const doors = around.filter((d) => {
          const cx = d.x + d.w / 2;
          const cy = d.y + d.h / 2;
          return cx > room.x - doorPad && cx < room.x + room.w + doorPad &&
            cy > room.y - doorPad && cy < room.y + room.h + doorPad;
        });
        if (doors.length === 0) return true;
        const seen = rcSeen;
        seen.fill(0);
        const queue = rcQueue;
        let head = 0;
        let tail = 0;
        // Seed the whole open centre patch, not one arbitrary cell: a table
        // can sit on the centre and the nearest free cell may be on the far
        // side of it, which made a good room look sealed.
        const seedNear = (px: number, py: number, radius: number): void => {
          const cx = Math.round((px - x0) / step);
          const cy = Math.round((py - y0) / step);
          for (let dy = -radius; dy <= radius; dy++) {
            for (let dx = -radius; dx <= radius; dx++) {
              const nx = cx + dx;
              const ny = cy + dy;
              if (!free(nx, ny)) continue;
              const ni = ny * cols + nx;
              if (seen[ni]) continue;
              seen[ni] = 1;
              queue[tail++] = ni;
            }
          }
        };
        const reachedNear = (px: number, py: number, radius: number): boolean => {
          const cx = Math.round((px - x0) / step);
          const cy = Math.round((py - y0) / step);
          for (let dy = -radius; dy <= radius; dy++) {
            for (let dx = -radius; dx <= radius; dx++) {
              if (!free(cx + dx, cy + dy)) continue;
              if (seen[(cy + dy) * cols + cx + dx] === 1) return true;
            }
          }
          return false;
        };
        // Walk in from the room's own first door. Seeding the centre instead
        // would start a second component on the far side of a table and let
        // a split room look reachable.
        const first = doors[0];
        seedNear(first.x + first.w / 2, first.y + first.h / 2, 4);
        if (tail === 0) return false;
        while (head < tail) {
          const idx = queue[head++];
          const cx = idx % cols;
          const cy = (idx / cols) | 0;
          for (let k = 0; k < 4; k++) {
            const dx = N4X[k];
            const dy = N4Y[k];
            const nx = cx + dx;
            const ny = cy + dy;
            if (!free(nx, ny)) continue;
            const ni = ny * cols + nx;
            if (seen[ni]) continue;
            seen[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (!doors.every((d) => reachedNear(d.x + d.w / 2, d.y + d.h / 2, 4))) return false;
        // Every open cell in the centre patch must belong to that walk: a
        // crate wall that fences off the middle of the store is a maze.
        const cx = Math.round((room.x + room.w / 2 - x0) / step);
        const cy = Math.round((room.y + room.h / 2 - y0) / step);
        let openCentre = 0;
        for (let dy = -5; dy <= 5; dy++) {
          for (let dx = -5; dx <= 5; dx++) {
            if (!free(cx + dx, cy + dy)) continue;
            openCentre++;
            if (seen[(cy + dy) * cols + cx + dx] !== 1) return false;
          }
        }
        if (openCentre === 0) return false;
        // Centre and doorway reachability alone still lets a crate run or a
        // bench fence off a back bay. Measure every free-floor component and
        // reject an extra that strands a large block (the batch audit proves
        // the final room with zero tolerance at the real player radius).
        const pocketSeen = rcPocket;
        pocketSeen.fill(0);
        const stack = rcStack;
        let largestPocket = 0;
        for (let cy2 = 0; cy2 < rows; cy2++) {
          for (let cx2 = 0; cx2 < cols; cx2++) {
            const start = cy2 * cols + cx2;
            if (!free(cx2, cy2) || seen[start] || pocketSeen[start]) continue;
            stack.length = 0;
            stack.push(start);
            pocketSeen[start] = 1;
            let size = 0;
            while (stack.length > 0) {
              const cell = stack.pop()!;
              size++;
              const px = cell % cols;
              const py = (cell / cols) | 0;
              for (let k = 0; k < 4; k++) {
                const dx = N4X[k];
                const dy = N4Y[k];
                const nx2 = px + dx;
                const ny2 = py + dy;
                if (!free(nx2, ny2)) continue;
                const ni = ny2 * cols + nx2;
                if (seen[ni] || pocketSeen[ni]) continue;
                pocketSeen[ni] = 1;
                stack.push(ni);
              }
            }
            largestPocket = Math.max(largestPocket, size);
          }
        }
        return freeTotal === 0 || (noDoor
          ? largestPocket / freeTotal <= 0.05
          : largestPocket === 0);
      };
      // an office holds more desks and chairs than a bedroom; the cap still
      // stops a room turning into a maze
      // A shop's sales floor, stock room and bath are working rooms: they
      // carry their audited 18/18/14-piece baselines in a 600px-deep lot once
      // the room is no longer capped at a generic bedroom's 14 pieces.
      const cap = room.style === 'office' ? 23 : room.style === 'break' ? 16
        : room.style === 'stock' ? 24
        : room.style === 'shop' || room.style === 'bath' ? 20
        : room.w * room.h > 120000 ? 20 : 14;
      const addExtra = (kind: RectKind, count: number, side: 'n' | 's' | 'w' | 'e'): void => {
        for (let i = 0; i < count && roomFurniture().length < cap; i++) {
          let kept = false;
          // Try bay after bay: a rejected piece marks its bay as refused, so a
          // shallow room can still fill the wall further along.
          for (let attempt = 0; attempt < 16 && !kept; attempt++) {
            const before = placed.length;
            if (kind === 'table') {
              if (!tableSet(Math.min(62, Math.max(44, room.w - 44)), Math.min(38, Math.max(28, room.h - 44)), room)) fitPiece(kind, side);
            } else fitPiece(kind, side);
            if (placed.length === before) break;
            const added = placed.slice(before);
            // an extra may not turn a room into a maze
            if (roomReachable()) {
              extras.push(...added);
              kept = true;
            } else {
              for (const q of added) {
                placed.pop();
                const wi = world.rects.indexOf(q);
                if (wi >= 0) world.rects.splice(wi, 1);
                dropBlocker(q);
                refused.push(q);
              }
            }
          }
          if (!kept) break;
        }
      };

      // Required items go in first: a compact real room beats a wide empty one.
      // In a shallow, wide room put the table in before the wall pieces, so it
      // takes an end bay and the shelves pack the free wall instead of boxing
      // the table into the middle of the room.
      const req = ROOM_REQUIRED[room.style];
      const shallowWideRoom = room.h < 150 && room.w >= room.h * 1.6;
      const reqOrder = shallowWideRoom
        ? [...req].sort((a, b) => (a[0] === 'table' ? 0 : 1) - (b[0] === 'table' ? 0 : 1))
        : req;
      for (const [kind, need] of reqOrder) ensure(kind, need);

      // Large rooms need furniture in the middle, not only a ring of shelves
      // against the walls. These are floor islands: desks, benches, crates and
      // extra treatment tables. put() still keeps every door lane clear.
      const floorSet: Partial<Record<RoomStyle, [RectKind, number][]>> = {
        office: [['desk', 3], ['chair', 4], ['bin', 1]],
        kitchen: [['cabinet', 1], ['chair', 1], ['bin', 1]],
        storage: [['crate', 4]],
        stock: [['crate', 8], ['shelf', 2], ['bin', 1]],
        waiting: [['bench', 2], ['chair', 2]],
        reception: [['bench', 2], ['chair', 1]],
        entry: [['bench', 1], ['chair', 1], ['plant', 1]],
        stairwell: [['bench', 2], ['chair', 2], ['plant', 2], ['shelf', 1]],
        diner: [['table', 1], ['chair', 2]],
        warehouse: [['crate', 5], ['bin', 2], ['chair', 1]],
        shop: [['crate', 2], ['table', 1]],
        exam: [['gurney', 1], ['chair', 1]],
        treatment: [['gurney', 2]],
        break: [['chair', 5], ['bin', 1], ['cabinet', 1]],
        meeting: [['chair', 3]],
        living: [['sofa', 1], ['tv', 1], ['table', 1], ['chair', 8], ['plant', 9], ['bin', 2], ['shelf', 1], ['cabinet', 1]],
        bedroom: [['chair', 2]],
        // A bathroom bench and side table add the missing ninth kind and the
        // last two pieces the original 14-piece shop-bath baseline expects.
        bath: [['cabinet', 1], ['plant', 1], ['bench', 1], ['table', 1], ['chair', 1]]
      };
      const addFloorExtra = (kind: RectKind, count: number): void => {
        const dims = REQUIRED_SIZE[kind] ?? [36, 24];
        const w = Math.round(dims[0]);
        const h = Math.round(dims[1]);
        const spots = [
          { x: room.x + room.w * 0.25 - w / 2, y: room.y + room.h * 0.5 - h / 2 },
          { x: room.x + room.w * 0.75 - w / 2, y: room.y + room.h * 0.5 - h / 2 },
          { x: room.x + room.w * 0.5 - w / 2, y: room.y + room.h * 0.25 - h / 2 },
          { x: room.x + room.w * 0.5 - w / 2, y: room.y + room.h * 0.75 - h / 2 },
          { x: room.x + room.w * 0.3 - w / 2, y: room.y + room.h * 0.3 - h / 2 },
          { x: room.x + room.w * 0.7 - w / 2, y: room.y + room.h * 0.3 - h / 2 },
          { x: room.x + room.w * 0.3 - w / 2, y: room.y + room.h * 0.7 - h / 2 },
          { x: room.x + room.w * 0.7 - w / 2, y: room.y + room.h * 0.7 - h / 2 }
        ];
        for (let i = 0; i < count && roomFurniture().length < cap; i++) {
          let kept = false;
          for (let attempt = 0; attempt < 12 && !kept; attempt++) {
            const start = placed.length;
            let ok = false;
            for (const s of spots) {
              if (put(kind, s.x, s.y, w, h, room, 26)) { ok = true; break; }
            }
            if (!ok) {
              // A warehouse is a long service hall with a centre walk lane; its
              // spare floor sits against the side walls, where the generic
              // 34px/44px floor grid never looked. Search the wall inset there.
              const inset = room.style === 'warehouse' ? 8 : 34;
              const stride = room.style === 'warehouse' ? 16 : 44;
              for (let gy = room.y + inset; gy <= room.y + room.h - h - inset && !ok; gy += stride) {
                for (let gx = room.x + inset; gx <= room.x + room.w - w - inset; gx += stride) {
                  if (put(kind, gx, gy, w, h, room, 26)) { ok = true; break; }
                }
              }
            }
            if (!ok) break;
            const added = placed.slice(start);
            if (roomReachable()) {
              extras.push(...added);
              kept = true;
            } else {
              for (const q of added) {
                placed.pop();
                const wi = world.rects.indexOf(q);
                if (wi >= 0) world.rects.splice(wi, 1);
                dropBlocker(q);
                refused.push(q);
              }
            }
          }
          if (!kept) break;
        }
      };
      for (const [kind, count] of floorSet[room.style] ?? []) addFloorExtra(kind, count);
      for (const [kind, count, side] of ROOM_EXTRAS[room.style]) addExtra(kind, count, side);

      // Final pocket seal: required pieces can still leave a sub-player sliver
      // behind a chair or shelf. Fill only the unreachable free cells with a
      // thin wall, so the room keeps its audited furniture and the walk-in
      // proof sees no free pocket at the real player radius.
      const sealPockets = (): void => {
        // Wall off furniture slivers that the 8px placement grid cannot see
        // but the 1px strict gate can; this applies to house rooms too now
        // that narrow lots and varied depths make tighter room shapes.
        const x0 = Math.floor(room.x);
        const y0 = Math.floor(room.y);
        const x1 = Math.ceil(room.x + room.w);
        const y1 = Math.ceil(room.y + room.h);
        const cols = x1 - x0;
        const rows = y1 - y0;
        if (cols <= 0 || rows <= 0) return;
        const local = world.rects.filter((q) => !q.pass &&
          q.x < room.x + room.w + PLAYER_R && q.x + q.w > room.x - PLAYER_R &&
          q.y < room.y + room.h + PLAYER_R && q.y + q.h > room.y - PLAYER_R);
        const roomDoors = around.filter((d) => {
          const cx = d.x + d.w / 2;
          const cy = d.y + d.h / 2;
          return cx > room.x - 20 && cx < room.x + room.w + 20 &&
            cy > room.y - 20 && cy < room.y + room.h + 20;
        });
        // Flood the 4px floor lattice from the room's doors and wall off any
        // free cell that cannot be reached. The strict walk probes the same
        // lattice, so no trapped probe point survives as floor.
        const pStep = 4;
        const pCols = Math.max(1, Math.floor((room.w - 2) / pStep));
        const pRows = Math.max(1, Math.floor((room.h - 2) / pStep));
        const pOpen = new Uint8Array(pCols * pRows);
        pOpen.fill(1);
        for (const q of local) {
          const bx0 = Math.max(0, Math.floor((q.x - PLAYER_R - x0) / pStep));
          const bx1 = Math.min(pCols - 1, Math.ceil((q.x + q.w + PLAYER_R - x0) / pStep));
          const by0 = Math.max(0, Math.floor((q.y - PLAYER_R - y0) / pStep));
          const by1 = Math.min(pRows - 1, Math.ceil((q.y + q.h + PLAYER_R - y0) / pStep));
          for (let cy = by0; cy <= by1; cy++) {
            const py = y0 + cy * pStep;
            for (let cx = bx0; cx <= bx1; cx++) {
              const idx = cy * pCols + cx;
              if (pOpen[idx] && circleRect(x0 + cx * pStep, py, PLAYER_R, q.x, q.y, q.w, q.h)) pOpen[idx] = 0;
            }
          }
        }
        const pFree = (cx: number, cy: number): boolean => {
          if (cx < 0 || cy < 0 || cx >= pCols || cy >= pRows) return false;
          const px = x0 + cx * pStep;
          const py = y0 + cy * pStep;
          if (px <= room.x + 4 || py <= room.y + 4 || px >= room.x + room.w - 4 || py >= room.y + room.h - 4) return false;
          return pOpen[cy * pCols + cx] === 1;
        };
        const pSeen = new Uint8Array(pCols * pRows);
        const pQueue = new Int32Array(pCols * pRows);
        let pHead = 0, pTail = 0;
        const pSeed = (px: number, py: number): void => {
          const ccx = Math.round((px - x0) / pStep);
          const ccy = Math.round((py - y0) / pStep);
          for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              const nx = ccx + dx;
              const ny = ccy + dy;
              if (!pFree(nx, ny)) continue;
              const idx = ny * pCols + nx;
              if (pSeen[idx]) continue;
              pSeen[idx] = 1;
              pQueue[pTail++] = idx;
            }
          }
        };
        if (roomDoors.length) for (const d of roomDoors) {
          const sx = Math.max(room.x + PLAYER_R + 2, Math.min(room.x + room.w - PLAYER_R - 2, d.x + d.w / 2));
          const sy = Math.max(room.y + PLAYER_R + 2, Math.min(room.y + room.h - PLAYER_R - 2, d.y + d.h / 2));
          if (sx > room.x && sx < room.x + room.w && sy > room.y && sy < room.y + room.h) pSeed(sx, sy);
        } else pSeed(room.x + room.w / 2, room.y + room.h / 2);
        if (pTail === 0) return;
        while (pHead < pTail) {
          const idx = pQueue[pHead++];
          const cx = idx % pCols;
          const cy = (idx / pCols) | 0;
          for (let k = 0; k < 4; k++) {
            const dx = N4X[k];
            const dy = N4Y[k];
            const nx = cx + dx;
            const ny = cy + dy;
            if (!pFree(nx, ny)) continue;
            const ni = ny * pCols + nx;
            if (pSeen[ni]) continue;
            pSeen[ni] = 1;
            pQueue[pTail++] = ni;
          }
        }
        // Seal every unreachable 4px floor cell with a matching wall block.
        // The strict walk probes on this same 4px lattice, so a trapped probe
        // point is now solid instead of a live pocket.
        const nearDoor = (px: number, py: number): boolean => roomDoors.some((d) =>
          Math.hypot(px - (d.x + d.w / 2), py - (d.y + d.h / 2)) < 80);
        for (let cy = 0; cy < pRows; cy++) {
          let run = -1;
          for (let cx = 0; cx <= pCols; cx++) {
            const open = cx < pCols && pFree(cx, cy) && !pSeen[cy * pCols + cx] &&
              !nearDoor(x0 + cx * pStep + 2, y0 + cy * pStep + 2);
            if (open && run < 0) run = cx;
            if (!open && run >= 0) {
              world.rects.push({
                x: x0 + run * pStep, y: y0 + cy * pStep,
                w: (cx - run) * pStep, h: pStep,
                kind: 'wall', tone: 0.5, detail: [], angle: 0
              });
              run = -1;
            }
          }
        }
      };
      // Wall off sub-player slivers left between furniture and the room edge.
      // The raster grid is one pass, not the old per-cell blocker test.
      sealPockets();

      // Required pieces and extras were placed above; no one-shot pass remains.

      // one ceiling tube per room, often dead, and the room's name on the floor.
      // A stairwell tube uses the shared clear-floor rule: open floor, never
      // over the flight, furniture, walls or a doorway lane.
      const center = { x: room.x + room.w / 2, y: room.y + room.h / 2 };
      const stairHere = stairs &&
        stairs.x < room.x + room.w && stairs.x + stairs.w > room.x &&
        stairs.y < room.y + room.h && stairs.y + stairs.h > room.y ? stairs : undefined;
      const lampSpot = stairHere
        ? clearFloorLampSpot({
          room, prefer: center, stair: stairHere, blockers: placed, lanes,
          stairPad: 6, blockPad: 8, lanePad: 8
        })
        : center;
      world.lamps.push({
        x: lampSpot.x,
        y: lampSpot.y,
        broken: rand() < 0.42,
        seed: rand(),
        kind: 'ceiling'
      });
      const label = ROOM_NAME[room.style];
      // Fit the whole word, not just its anchor, on clear floor inside the
      // room. A name centred over a bathtub, bed or chair loses letters in
      // the furniture colour and reads as cut off.
      const labelBlockers: LabelBlocker[] = [];
      for (const q of placed) {
        if (q.x < room.x + room.w && q.x + q.w > room.x &&
          q.y < room.y + room.h && q.y + q.h > room.y) labelBlockers.push(q);
      }
      if (stairs && stairs.x < room.x + room.w && stairs.x + stairs.w > room.x &&
        stairs.y < room.y + room.h && stairs.y + stairs.h > room.y) {
        labelBlockers.push({ x: stairs.x, y: stairs.y, w: stairs.w, h: stairs.h, kind: 'stairs' });
      }
      for (const q of world.rects) {
        if (q.kind !== 'wall') continue;
        if (q.x < room.x + room.w && q.x + q.w > room.x &&
          q.y < room.y + room.h && q.y + q.h > room.y) labelBlockers.push(q);
      }
      // Keep the painted name off every doorway lane so it never sits across
      // the threshold, whether the door is on a side wall or a room end.
      for (const d of around) labelBlockers.push({ ...doorwayLane(d), kind: 'door' });
      // In a stairwell the tube is often pushed to an edge bay; keep the
      // painted room name clear of that fixture halo.
      if (stairHere) for (const l of world.lamps) {
        if (l.x > room.x && l.x < room.x + room.w && l.y > room.y && l.y < room.y + room.h) {
          labelBlockers.push({
            x: l.x - CEILING_LAMP.haloW / 2, y: l.y - CEILING_LAMP.haloH / 2,
            w: CEILING_LAMP.haloW, h: CEILING_LAMP.haloH, kind: 'lamp'
          });
        }
      }
      const labelSpot = placeRoomLabel(label, 10, room, labelBlockers, { margin: 8, gap: 4 });
      world.labels.push({
        x: labelSpot.x, y: labelSpot.y, text: label, size: 10,
        color: 'rgba(198,212,204,0.34)'
      });

      /* ---------- what the horde left ---------- */
      // Walls that a 10px body anywhere in this room could touch; every spot
      // below lies within the room grown by its pad plus a few pixels.
      const spotWalls = world.rects.filter((q) => q.kind === 'wall' &&
        q.x < room.x + room.w + 64 && q.x + q.w > room.x - 64 &&
        q.y < room.y + room.h + 64 && q.y + q.h > room.y - 64);
      const freeSpot = (pad: number): { x: number; y: number } | null => {
        for (let i = 0; i < 24; i++) {
          const x = room.x + pad + rand() * Math.max(4, room.w - pad * 2);
          const y = room.y + pad + rand() * Math.max(4, room.h - pad * 2);
          if (placed.some((q) => inside(q, x, y, 6))) continue;
          if (lanes.some((l) => inside(l, x, y, 8))) continue;
          // a body must lie on the floor, not half inside a wall
          if (spotWalls.some((q) => circleRect(x, y, 10, q.x, q.y, q.w, q.h))) continue;
          return { x, y };
        }
        return null;
      };
      if (goreRooms.has(roomIndex)) {
        const gore: PropKind = rand() < 0.55 ? 'body' : rand() < 0.35 ? 'crawler'
          : rand() < 0.45 ? 'bones' : 'guts';
        const spot = freeSpot(18);
        if (spot) {
          world.props.push({ x: spot.x, y: spot.y, kind: gore, seed: rand(), angle: rand() * TAU });
          if (rand() < 0.55) {
            world.props.push({
              x: spot.x + (rand() - 0.5) * 52,
              y: spot.y + (rand() - 0.5) * 36,
              kind: 'papers', seed: rand(), angle: rand() * TAU
            });
          }
          if (rand() < 0.4) {
            world.props.push({
              x: spot.x + 24, y: spot.y + 14, kind: 'debris', seed: rand(), angle: rand() * TAU
            });
          }
        }
        if (rand() < 0.34) {
          const bag = freeSpot(24);
          if (bag) world.props.push({ x: bag.x, y: bag.y, kind: 'bodybag', seed: rand(), angle: rand() * TAU });
        }
        // dried pools, and the drag that took someone out of the room
        if (rand() < 0.9) {
          const stain = freeSpot(24);
          if (stain) world.props.push({ x: stain.x, y: stain.y, kind: 'bloodstain', seed: rand(), angle: rand() * TAU });
        }
        if (rand() < 0.5) {
          const stain = freeSpot(24);
          if (stain) world.props.push({ x: stain.x, y: stain.y, kind: 'bloodstain', seed: rand(), angle: rand() * TAU });
        }
        const dragged = freeSpot(18);
        if (dragged && spot) {
          const a = Math.atan2(spot.y - dragged.y, spot.x - dragged.x);
          world.props.push({ x: dragged.x, y: dragged.y, kind: 'drag', seed: rand(), angle: a });
        }
      }
      // loose paper and rubble along the walls, the way a fight scatters a room
      if (rand() < 0.9) {
        const junk = freeSpot(14);
        if (junk) {
          world.props.push({
            x: junk.x, y: junk.y, kind: rand() < 0.55 ? 'papers' : 'debris',
            seed: rand(), angle: rand() * TAU
          });
        }
      }
      if (rand() < 0.5) {
        const junk = freeSpot(14);
        if (junk) {
          world.props.push({
            x: junk.x, y: junk.y, kind: 'debris', seed: rand(), angle: rand() * TAU
          });
        }
      }
      // dropped belongings: suitcases by the door, toys in a child's room
      if (rand() < 0.4) {
        const drop = freeSpot(16);
        if (drop) {
          const kind: PropKind = room.style === 'bedroom' || room.style === 'living'
            ? (rand() < 0.5 ? 'toy' : 'suitcase')
            : (rand() < 0.45 ? 'suitcase' : 'cart');
          world.props.push({ x: drop.x, y: drop.y, kind, seed: rand(), angle: rand() * TAU });
        }
      }
    }

    /* ---------- whole-building reachability ---------- */
    const unreachableRoom = (): Room | null => {
      const startRect = around[0] ?? (stairs
        ? { x: stairs.trigger.x, y: stairs.trigger.y, w: stairs.trigger.w, h: stairs.trigger.h }
        : null);
      if (!startRect) return null;
      const out = doorSide === 0 ? { x: 0, y: -1 } : doorSide === 1 ? { x: 1, y: 0 }
        : doorSide === 2 ? { x: 0, y: 1 } : doorSide === 3 ? { x: -1, y: 0 } : { x: 0, y: 0 };
      const step = 8;
      const x0 = b.x + 8;
      const y0 = b.y + 8;
      const cols = Math.max(1, Math.ceil((b.w - 16) / step));
      const rows = Math.max(1, Math.ceil((b.h - 16) / step));
      // One raster of every blocker for the whole-building walk: the same
      // grid is queried by every seed, neighbour and room-centre check, so
      // testing every blocker again at every cell was pure cold-build cost.
      const open = new Uint8Array(cols * rows);
      open.fill(1);
      for (const q of blockers) {
        const bx0 = Math.max(0, Math.floor((q.x - 12 - x0) / step));
        const bx1 = Math.min(cols - 1, Math.ceil((q.x + q.w + 12 - x0) / step));
        const by0 = Math.max(0, Math.floor((q.y - 12 - y0) / step));
        const by1 = Math.min(rows - 1, Math.ceil((q.y + q.h + 12 - y0) / step));
        for (let cy = by0; cy <= by1; cy++) {
          const y = y0 + cy * step;
          for (let cx = bx0; cx <= bx1; cx++) {
            const idx = cy * cols + cx;
            if (open[idx] && circleRect(x0 + cx * step, y, 12, q.x, q.y, q.w, q.h)) open[idx] = 0;
          }
        }
      }
      const free = (cx: number, cy: number): boolean =>
        cx >= 0 && cy >= 0 && cx < cols && cy < rows && open[cy * cols + cx] === 1;
      const sx = startRect.x + startRect.w / 2 - out.x * 22;
      const sy = startRect.y + startRect.h / 2 - out.y * 22;
      const seen = new Uint8Array(cols * rows);
      const queue = new Int32Array(cols * rows);
      let head = 0;
      let tail = 0;
      const seedNear = (px: number, py: number, radius: number): void => {
        const cx = Math.round((px - x0) / step);
        const cy = Math.round((py - y0) / step);
        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (!free(nx, ny)) continue;
            const ni = ny * cols + nx;
            if (seen[ni]) continue;
            seen[ni] = 1;
            queue[tail++] = ni;
          }
        }
      };
      const reachedNear = (px: number, py: number, radius: number): boolean => {
        const cx = Math.round((px - x0) / step);
        const cy = Math.round((py - y0) / step);
        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            if (!free(cx + dx, cy + dy)) continue;
            if (seen[(cy + dy) * cols + cx + dx] === 1) return true;
          }
        }
        return false;
      };
      seedNear(sx, sy, 3);
      if (tail === 0) return null;
      while (head < tail) {
        const idx = queue[head++];
        const cx = idx % cols;
        const cy = (idx / cols) | 0;
        for (let k = 0; k < 4; k++) {
          const dx = N4X[k];
          const dy = N4Y[k];
          const nx = cx + dx;
          const ny = cy + dy;
          if (!free(nx, ny)) continue;
          const ni = ny * cols + nx;
          if (seen[ni]) continue;
          seen[ni] = 1;
          queue[tail++] = ni;
        }
      }
      for (const room of rooms) {
        // Reaching any open cell in the centre patch counts: one fixed
        // nearest cell can sit on the wrong side of a stock-room crate stack.
        if (!reachedNear(room.x + room.w / 2, room.y + room.h / 2, 5)) return room;
      }
      return null;
    };
    // Optional pieces are the only ones allowed to give way; required pieces
    // were already checked by the room rules. Only the room that cannot be
    // reached loses pieces, newest first, so one crowded room never strips
    // the furniture from the rooms after it.
    while (extras.length > 0) {
      const bad = unreachableRoom();
      if (!bad) break;
      let pick = -1;
      for (let i = extras.length - 1; i >= 0; i--) {
        const q = extras[i];
        const cx = q.x + q.w / 2;
        const cy = q.y + q.h / 2;
        if (cx > bad.x && cx < bad.x + bad.w && cy > bad.y && cy < bad.y + bad.h) {
          pick = i;
          break;
        }
      }
      if (pick < 0) break;
      const [q] = extras.splice(pick, 1);
      if (!q) break;
      const i = world.rects.indexOf(q);
      if (i >= 0) world.rects.splice(i, 1);
      const p = placed.indexOf(q);
      if (p >= 0) placed.splice(p, 1);
      dropBlocker(q);
    }

    /* ---------- blood at eye level on the inner wall faces ---------- */
    const faces: Face[] = [];
    for (const q of world.rects) {
      if (!inside(b, q.x + q.w / 2, q.y + q.h / 2, 0)) continue;
      if (q.kind !== 'wall') continue;
      if (q.w >= q.h && q.w >= 70) {
        faces.push({ x: q.x + q.w / 2, y: q.y, face: Math.PI, along: 0, len: q.w });
        faces.push({ x: q.x + q.w / 2, y: q.y + q.h, face: 0, along: 0, len: q.w });
      } else if (q.h > q.w && q.h >= 70) {
        faces.push({ x: q.x, y: q.y + q.h / 2, face: Math.PI / 2, along: Math.PI / 2, len: q.h });
        faces.push({ x: q.x + q.w, y: q.y + q.h / 2, face: -Math.PI / 2, along: Math.PI / 2, len: q.h });
      }
    }
    const markCount = 2 + Math.floor(rand() * 3);
    for (let i = 0; i < markCount && faces.length > 0; i++) {
      const f = faces[Math.floor(rand() * faces.length)];
      const kind: WallMark['kind'] = rand() < 0.5 ? 'hand' : 'drag';
      const size = kind === 'hand' ? 14 + rand() * 8 : Math.min(26 + rand() * 62, f.len * 0.6);
      const openX = f.x - Math.sin(f.face) * 16;
      const openY = f.y + Math.cos(f.face) * 16;
      // only the face that looks into the building carries a mark
      if (!inside(b, openX, openY, -2)) continue;
      if (placed.some((q) => inside(q, openX, openY, 2))) continue;
      world.wallMarks.push({
        x: f.x, y: f.y, face: f.face, along: f.along, kind, size,
        alpha: 0.5 + rand() * 0.3
      });
    }

    // a paper trail out of the front door
    if (!noDoor) {
      if (sideW) {
        world.props.push({
          x: b.x + (doorSide === 1 ? b.w + 20 : -20),
          y: b.y + b.h * doorAt,
          kind: 'debris', seed: rand(), angle: rand() * TAU
        });
      } else {
        world.props.push({
          x: b.x + b.w * doorAt,
          y: b.y + (doorSide === 2 ? b.h + 20 : -20),
          kind: 'debris', seed: rand(), angle: rand() * TAU
        });
      }
    }

    if (rotated) {
      // Merge furniture pairs that leave only a sub-player slit (a corridor
      // narrower than a few pixels). A rigid turn changes the world-grid phase
      // of the strict 1px flood, so such a slit can read as a free probe point
      // that no 1px path reaches. Filling the slit in the local frame closes
      // it geometrically instead of leaving a live pocket after the turn.
      const freshFurn = world.rects.filter((r) => !beforeRects!.has(r) && r.kind !== 'wall');
      const localDoors = doors.slice(doorStart);
      const farFromDoors = (px: number, py: number): boolean => localDoors.every((d) => {
        const dx = px - (d.x + d.w / 2);
        const dy = py - (d.y + d.h / 2);
        return Math.hypot(dx, dy) > 84;
      });
      const nearDoorLocal = (x: number, y: number, w: number, h: number): boolean =>
        !farFromDoors(x + w / 2, y + h / 2) ||
        x <= b.x + 2 || y <= b.y + 2 || x + w >= b.x + b.w - 2 || y + h >= b.y + b.h - 2 ||
        world.rects.some((r) => r !== b && r.kind !== 'building' && framesOverlap(r, { x, y, w, h }, 0));
      const localWalls = world.rects.filter((r) => r !== b && r.kind === 'wall' &&
        (r.angle ?? 0) === 0 && framesOverlap(r, b, 0));
      // A piece standing 25-31px from a wall leaves a free strip too narrow
      // for the 1px flood to enter but wide enough for a 4px probe after the
      // turn. Nudge it flush toward the wall (or open the gap wider) so the
      // slit disappears geometrically.
      const nudgeValid = (q: WorldRect, self: WorldRect): boolean => {
        if (q.x < b.x + 2 || q.y < b.y + 2 || q.x + q.w > b.x + b.w - 2 || q.y + q.h > b.y + b.h - 2) return false;
        for (const r of world.rects) {
          if (r === self || r === b || r.kind === 'building' || r.kind === 'wall') continue;
          if (framesOverlap(r, q, 0)) return false;
        }
        for (const d of localDoors) {
          const dx = Math.max(d.x - (q.x + q.w), q.x - (d.x + d.w), 0);
          const dy = Math.max(d.y - (q.y + q.h), q.y - (d.y + d.h), 0);
          if (Math.hypot(dx, dy) < 28) return false;
        }
        return true;
      };
      for (const a of freshFurn) {
        for (const wl of localWalls) {
          const oy0 = Math.max(a.y, wl.y);
          const oy1 = Math.min(a.y + a.h, wl.y + wl.h);
          if (oy1 - oy0 > 4) {
            const gap = wl.x >= a.x + a.w ? wl.x - (a.x + a.w) : a.x >= wl.x + wl.w ? a.x - (wl.x + wl.w) : -1;
            if (gap >= PLAYER_R * 2 - 1 && gap <= PLAYER_R * 2 + 5) {
              const toward = wl.x >= a.x + a.w ? gap - PLAYER_R * 2 + 2 : -(gap - PLAYER_R * 2 + 2);
              const test = { ...a, x: a.x + toward };
              if (nudgeValid(test, a)) { a.x += toward; break; }
              const away = wl.x >= a.x + a.w ? -(PLAYER_R * 2 + 6 - gap) : PLAYER_R * 2 + 6 - gap;
              const test2 = { ...a, x: a.x + away };
              if (nudgeValid(test2, a)) { a.x += away; break; }
            }
          }
          const ox0 = Math.max(a.x, wl.x);
          const ox1 = Math.min(a.x + a.w, wl.x + wl.w);
          if (ox1 - ox0 > 4) {
            const gap = wl.y >= a.y + a.h ? wl.y - (a.y + a.h) : a.y >= wl.y + wl.h ? a.y - (wl.y + wl.h) : -1;
            if (gap >= PLAYER_R * 2 - 1 && gap <= PLAYER_R * 2 + 5) {
              const toward = wl.y >= a.y + a.h ? gap - PLAYER_R * 2 + 2 : -(gap - PLAYER_R * 2 + 2);
              const test = { ...a, y: a.y + toward };
              if (nudgeValid(test, a)) { a.y += toward; break; }
              const away = wl.y >= a.y + a.h ? -(PLAYER_R * 2 + 6 - gap) : PLAYER_R * 2 + 6 - gap;
              const test2 = { ...a, y: a.y + away };
              if (nudgeValid(test2, a)) { a.y += away; break; }
            }
          }
        }
      }
      for (let i = 0; i < freshFurn.length; i++) {
        for (let j = i + 1; j < freshFurn.length; j++) {
          const a = freshFurn[i];
          const b2 = freshFurn[j];
          const oy0 = Math.max(a.y, b2.y);
          const oy1 = Math.min(a.y + a.h, b2.y + b2.h);
          if (oy1 - oy0 > 4) {
            const gap = b2.x >= a.x + a.w ? b2.x - (a.x + a.w) : a.x >= b2.x + b2.w ? a.x - (b2.x + b2.w) : -1;
            if (gap >= PLAYER_R * 2 - 1 && gap <= PLAYER_R * 2 + 5) {
              const gx = b2.x >= a.x ? a.x + a.w : b2.x + b2.w;
              if (!nearDoorLocal(gx, oy0, gap, oy1 - oy0)) {
                world.rects.push({
                  x: gx + 0.01, y: oy0 + 0.01, w: gap - 0.02, h: oy1 - oy0 - 0.02,
                  kind: 'wall', tone: 0.5, detail: [], angle: 0
                });
              }
            }
          }
          const ox0 = Math.max(a.x, b2.x);
          const ox1 = Math.min(a.x + a.w, b2.x + b2.w);
          if (ox1 - ox0 > 4) {
            const gap = b2.y >= a.y + a.h ? b2.y - (a.y + a.h) : a.y >= b2.y + b2.h ? a.y - (b2.y + b2.h) : -1;
            if (gap >= PLAYER_R * 2 - 1 && gap <= PLAYER_R * 2 + 5) {
              const gy = b2.y >= a.y ? a.y + a.h : b2.y + b2.h;
              if (!nearDoorLocal(ox0, gy, ox1 - ox0, gap)) {
                world.rects.push({
                  x: ox0 + 0.01, y: gy + 0.01, w: ox1 - ox0 - 0.02, h: gap - 0.02,
                  kind: 'wall', tone: 0.5, detail: [], angle: 0
                });
              }
            }
          }
        }
      }
      // Gap-seal walls above were added after the room names were painted.
      // Fit each name again against every local piece so it stays on clear
      // floor and inside its room before the lot turns.
      for (const room of b.rooms ?? []) {
        const text = ROOM_NAME[room.style as RoomStyle];
        if (!text) continue;
        const label = world.labels.slice(labelsStart).find((l) =>
          l.text === text && l.x >= room.x && l.x <= room.x + room.w &&
          l.y >= room.y && l.y <= room.y + room.h);
        if (!label) continue;
        const blockers: LabelBlocker[] = world.rects.filter((q) =>
          q !== b && q.kind !== 'building' &&
          q.x < room.x + room.w && q.x + q.w > room.x &&
          q.y < room.y + room.h && q.y + q.h > room.y);
        for (const d of around) blockers.push({ ...doorwayLane(d), kind: 'door' });
        const spot = placeRoomLabel(text, label.size ?? 10, room, blockers, { margin: 8, gap: 4 });
        label.x = spot.x; label.y = spot.y;
      }
      const c = Math.cos(rotAngle);
      const sn = Math.sin(rotAngle);
      const toWorld = (px: number, py: number): { x: number; y: number } => {
        const dx = px - rotCx;
        const dy = py - rotCy;
        return { x: rotCx + dx * c - dy * sn, y: rotCy + dx * sn + dy * c };
      };
      const turn = (q: { x: number; y: number; w: number; h: number }): void => {
        const nr = rotateRectAround(q, rotCx, rotCy, rotAngle);
        q.x = nr.x; q.y = nr.y; q.w = nr.w; q.h = nr.h;
        const ext = q as typeof q & { rw?: number; rh?: number; angle?: number; rotCos?: number; rotSin?: number };
        ext.rw = nr.rw; ext.rh = nr.rh; ext.angle = nr.angle;
        ext.rotCos = nr.rotCos; ext.rotSin = nr.rotSin;
      };
      for (const q of world.rects) {
        if (!beforeRects!.has(q)) turn(q);
      }
      const localW = b.rw!;
      const localH = b.rh!;
      const aabb = aabbOfObb(rotCx, rotCy, localW, localH, rotAngle);
      b.x = aabb.x; b.y = aabb.y; b.w = aabb.w; b.h = aabb.h;
      b.angle = rotAngle; b.rotCos = c; b.rotSin = sn;
      if (b.rooms) for (const r of b.rooms) turn(r);
      if (b.door) turn(b.door);
      for (let i = doorStart; i < doors.length; i++) turn(doors[i]);
      for (let i = labelsStart; i < world.labels.length; i++) {
        const l = world.labels[i];
        const p = toWorld(l.x, l.y);
        l.x = p.x; l.y = p.y;
        l.angle = (l.angle ?? 0) + rotAngle;
      }
      for (let i = lampsStart; i < world.lamps.length; i++) {
        const l = world.lamps[i];
        const p = toWorld(l.x, l.y);
        l.x = p.x; l.y = p.y;
      }
      for (let i = marksStart; i < world.wallMarks.length; i++) {
        const m = world.wallMarks[i];
        const p = toWorld(m.x, m.y);
        m.x = p.x; m.y = p.y;
        m.face += rotAngle; m.along += rotAngle;
      }
      for (let i = propsStart; i < world.props.length; i++) {
        const pr = world.props[i];
        const p = toWorld(pr.x, pr.y);
        pr.x = p.x; pr.y = p.y;
        pr.angle = (pr.angle ?? 0) + rotAngle;
      }
    }
  }
  // The street flights share the clear-floor rule too: a hand print or drag
  // on a wall beside a flight must not reach across the treads. Filter once
  // after every lot has turned, so rotated stairs use their world footprint.
  const stairFlights = world.rects.filter((q) => q.kind === 'stairs');
  if (stairFlights.length) {
    const cleanMarks = world.wallMarks.filter((m) =>
      !stairFlights.some((s) => markTouchesArea(m, s)));
    world.wallMarks.splice(0, world.wallMarks.length, ...cleanMarks);
    // Floor gore obeys the same clear-floor rule as lamps: a bodybag, drag,
    // papers cluster or corpse that reaches a flight moves to the nearest
    // open floor in its own stairwell room (and is dropped only if none).
    for (let i = 0; i < world.props.length; i++) {
      const p = world.props[i];
      if (!stairFlights.some((s) => propOverlapsRect(p, s, 1))) continue;
      const b = world.rects.find((q) => q.kind === 'building' && q.interior &&
        q.rooms && inside(q, p.x, p.y, 0));
      const room = b?.rooms?.find((r) => r.style === 'stairwell') ?? b;
      if (!room) { world.props.splice(i, 1); i--; continue; }
      const moved = relocatePropClearOfFlights(p, stairFlights, room, world.rects, world.props);
      if (moved) world.props[i] = moved;
      else { world.props.splice(i, 1); i--; }
    }
  }
  return { doors, stairs: stairsOut };
}
