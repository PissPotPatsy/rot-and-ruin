/* ============================================================
   Interior audit

   The contract is fixed, not sampled from the generator: every
   buildable structure type is listed here with the room roles it
   must have, and every generated ground floor, upper floor and
   hospital floor in the fixed seed set is checked against that
   list. Each room must contain its own furniture inside its own
   bounds, clear of every doorway, and each real kill must leave
   blood and a body in the room where it happened and nowhere else.

   The expected lists below are deliberately independent of the
   generation tables. Deleting a furnishing entry from the game
   makes this audit fail instead of making the expectation shrink
   with it.
   ============================================================ */

import { PLAYER_R } from '../src/sim/config';
import { killEnemy } from '../src/sim/act';
import { spawnEnemy } from '../src/sim/spawn';
import {
  createHospitalState, createState, createWalkinState, getWorld
} from '../src/sim/state';
import { blocked } from '../src/sim/world';
import { FLOORS, STAIRWELL_LABEL_BOX, hospitalSeed } from '../src/sim/hospital';
import { labelMetrics } from '../src/sim/labels';
import { UPPER_PLAN, walkinSeed } from '../src/sim/walkin';
import { FURNITURE_KINDS, INTERIOR_FURNITURE } from '../src/sim/furniture';
import {
  BUILDING_TYPES, PLAN, PLAN_NO_STAIRS, ROOM_NAME, ROOM_REQUIRED, TWO_STOREY_TYPES,
  type BuildingType, type RoomStyle
} from '../src/sim/buildings';
import type { SimState, World, WorldRect } from '../src/sim/types';
import { cornersOf, framesOverlap, insideRect, isRotated, localSize, trigOf } from '../src/sim/geom';

type Shape = { x: number; y: number; w: number; h: number; angle?: number; rw?: number; rh?: number; rotCos?: number; rotSin?: number };
type RoomRef = Shape & { name: string; kind: string };

const SEEDS = [60606, 424242, 7, 9090, 2026, 1337, 1678387664, 11, 22, 33, 44];
const HOSPITAL_BASES = [727272, 1337, 2024];

/** A real home or workplace, independent of the generator's PLAN table. */
/** Compact tagged shells with a program of their own, written out here so a
    change to the game's table cannot shrink the expectation with it. */
const GROUND_BY_TAG: Record<string, RoomStyle[]> = {
  hardware: ['shop', 'stock'],
  police: ['reception', 'office', 'storage']
};

/** Scopes of the compact shells: their lots sit at x 7190 on the bypass strip. */
const COMPACT_AT = ['at 7190,2130', 'at 7190,3420'];
function compactScope(scope: string): boolean {
  return COMPACT_AT.some((k) => scope.includes(k));
}

const GROUND_BASE: Record<BuildingType, RoomStyle[]> = {
  house: ['entry', 'living', 'kitchen', 'bedroom', 'bedroom', 'bath'],
  shop: ['shop', 'stock', 'break', 'bath'],
  office: ['reception', 'office', 'meeting', 'storage', 'break', 'bath'],
  clinic: ['waiting', 'exam', 'exam', 'treatment', 'break', 'bath'],
  diner: ['diner', 'prep', 'stock', 'bath'],
  warehouse: ['warehouse', 'storage', 'office', 'break', 'bath']
};

/** The first ground room is the public hall the street door must open into. */
const HALL_ROLE: Record<BuildingType, RoomStyle> = {
  house: 'entry', shop: 'shop', office: 'reception', clinic: 'waiting',
  diner: 'diner', warehouse: 'warehouse'
};

const UPPER_BASE: Record<BuildingType, RoomStyle[]> = {
  house: ['stairwell', 'bedroom', 'bedroom', 'bath', 'office', 'storage'],
  shop: ['stairwell', 'stock', 'break', 'office', 'bath'],
  office: ['stairwell', 'office', 'meeting', 'break', 'storage', 'bath'],
  clinic: ['stairwell', 'exam', 'exam', 'treatment', 'office', 'bath'],
  diner: ['stairwell', 'stock', 'office', 'break', 'bath'],
  warehouse: ['stairwell', 'storage', 'office', 'break', 'bath', 'stock']
};

/** Minimum pieces that make each room read as its real-life role. */
const ROOM_MIN: Record<RoomStyle, [string, number][]> = {
  entry: [['table', 1], ['cabinet', 1], ['plant', 1], ['bin', 1]],
  reception: [['desk', 1], ['chair', 1], ['bench', 1], ['plant', 1]],
  treatment: [['gurney', 1], ['cabinet', 1], ['sink', 1], ['iv', 1], ['chair', 1]],
  stairwell: [['bench', 1], ['cabinet', 1], ['plant', 1], ['bin', 1], ['shelf', 1], ['chair', 1]],
  living: [['sofa', 1], ['tv', 1], ['table', 1], ['chair', 1], ['bin', 1]],
  kitchen: [['counter', 1], ['stove', 1], ['fridge', 1], ['sink', 1], ['table', 1], ['chair', 1], ['cabinet', 1], ['bin', 1]],
  bedroom: [['bed', 1], ['wardrobe', 1], ['desk', 1], ['chair', 1], ['cabinet', 1], ['bin', 1]],
  bath: [['bathtub', 1], ['toilet', 1], ['sink', 1], ['cabinet', 1], ['shelf', 1], ['bin', 1], ['chair', 1], ['plant', 1]],
  shop: [['counter', 1], ['shelf', 2], ['fridge', 1], ['cabinet', 1]],
  stock: [['shelf', 2], ['locker', 1], ['crate', 1]],
  storage: [['shelf', 2], ['locker', 1], ['crate', 1]],
  office: [['desk', 1], ['chair', 1], ['cabinet', 1], ['shelf', 1], ['bin', 1]],
  meeting: [['table', 1], ['chair', 2], ['cabinet', 1]],
  waiting: [['bench', 1], ['sofa', 1], ['plant', 1]],
  exam: [['gurney', 1], ['desk', 1], ['chair', 1], ['cabinet', 1]],
  diner: [['counter', 1], ['table', 1], ['chair', 1], ['bin', 1]],
  prep: [['counter', 1], ['stove', 1], ['fridge', 1], ['sink', 1]],
  warehouse: [['shelf', 2], ['locker', 1], ['crate', 2]],
  break: [['table', 1], ['chair', 2], ['fridge', 1], ['counter', 1], ['bin', 1], ['plant', 1], ['shelf', 1], ['tv', 1]],
  lounge: [['table', 1], ['chair', 1], ['fridge', 1], ['counter', 1]]
};

/** A room is not "furnished" with one lonely chair. */
const ROOM_TOTAL: Partial<Record<RoomStyle, number>> = {
  entry: 12,
  reception: 14,
  stairwell: 6,
  bath: 8,
  exam: 14,
  treatment: 14,
  kitchen: 8,
  bedroom: 6,
  living: 12,
  meeting: 14,
  office: 16,
  stock: 14,
  storage: 14,
  waiting: 14,
  warehouse: 15,
  shop: 18,
  diner: 14,
  prep: 11,
  break: 15
};

const HOSPITAL_ROLES: string[][] = [
  ['parking'],
  ['lobby', 'waiting', 'er', 'security', 'er', 'xray', 'lobby', 'pharmacy', 'waiting'],
  ['or', 'or', 'icu', 'recovery', 'ward', 'ward', 'laboratory', 'xray', 'morgue'],
  ['birthing', 'birthing', 'nursery', 'ward', 'nicu', 'exam', 'waiting', 'supply', 'chapel']
];

/** The furniture a real hospital room needs, independent of the furnishing switch. */
const HOSPITAL_MIN: Record<string, [string, number][]> = {
  lobby: [['desk', 2], ['bench', 2], ['plant', 1], ['tv', 1], ['cabinet', 1], ['bin', 1]],
  waiting: [['bench', 3], ['desk', 1], ['table', 1], ['plant', 1], ['bin', 1]],
  er: [['bed', 2], ['gurney', 1], ['chair', 1], ['cabinet', 1], ['monitor', 1], ['bin', 1]],
  or: [['table', 1], ['gurney', 2], ['sink', 1], ['cabinet', 1], ['monitor', 1], ['bin', 1], ['chair', 1]],
  icu: [['bed', 1], ['cabinet', 1], ['chair', 1], ['iv', 1], ['monitor', 1], ['curtain', 1], ['locker', 1]],
  ward: [['bed', 1], ['cabinet', 1], ['chair', 1], ['iv', 1], ['monitor', 1], ['curtain', 1], ['locker', 1]],
  birthing: [['bed', 1], ['cabinet', 1], ['chair', 1], ['iv', 1], ['monitor', 1], ['curtain', 1], ['locker', 1]],
  recovery: [['bed', 1], ['cabinet', 1], ['chair', 1], ['iv', 1], ['monitor', 1], ['curtain', 1], ['locker', 1]],
  nursery: [['crib', 4], ['desk', 1], ['chair', 1], ['cabinet', 1], ['sink', 1]],
  nicu: [['crib', 4], ['desk', 1], ['chair', 1], ['cabinet', 1], ['sink', 1]],
  exam: [['gurney', 1], ['counter', 1], ['sink', 1], ['cabinet', 1], ['monitor', 1], ['bin', 1], ['chair', 1]],
  supply: [['shelf', 1], ['crate', 1], ['cabinet', 1], ['sink', 1]],
  pharmacy: [['shelf', 1], ['fridge', 1], ['cabinet', 1], ['sink', 1]],
  laboratory: [['desk', 2], ['table', 1], ['shelf', 1], ['sink', 1]],
  morgue: [['crib', 2], ['gurney', 1], ['sink', 1], ['shelf', 1]],
  office: [['desk', 2], ['chair', 2], ['plant', 1]],
  security: [['desk', 2], ['chair', 2], ['monitor', 2], ['locker', 2], ['cabinet', 1], ['counter', 1], ['bin', 1]],
  xray: [['scanner', 1], ['table', 1], ['desk', 1], ['screen', 1], ['cabinet', 1], ['chair', 1], ['shelf', 1], ['bin', 1]],
  chapel: [['bench', 2], ['table', 1], ['cabinet', 1]],
  parking: [['car', 1], ['pillar', 1], ['bench', 1], ['bin', 1], ['crate', 1], ['shelf', 1]]
};

const HOSPITAL_TOTAL: Record<string, number> = {
  lobby: 9, waiting: 9, er: 11, or: 10, icu: 13, ward: 7, birthing: 13, recovery: 13,
  nursery: 10, nicu: 8, exam: 7, supply: 10, pharmacy: 9, laboratory: 8,
  morgue: 7, office: 5, security: 12, xray: 9, chapel: 8, parking: 45
};

const INDOOR_GORE = new Set<string>([
  'body', 'crawler', 'bones', 'guts', 'bodybag', 'bloodstain', 'drag'
]);

type CountName = 'missingRoles' | 'unfurnished' | 'outOfBounds' | 'doorBlocked' | 'labelClipped' | 'unwalkable' | 'goreLess' | 'other';

export interface InteriorCoverage {
  interior: string;
  rooms: number;
  furniture: number;
  required: number;
  minPieces: number;
  emptyRooms: number;
  underRooms: number;
  ok: boolean;
}

export interface FurnishRow {
  /** building trade, or 'hospital' */
  type: string;
  /** room style or hospital role */
  room: string;
  rooms: number;
  furniture: number;
  kinds: number;
  /** fewest pieces found in any one room of this type */
  minPieces: number;
  /** checked-in floor this room type must not drop below */
  baseline: number;
  ok: boolean;
}

export interface InteriorAuditResult {
  ok: boolean;
  structures: number;
  types: string[];
  rooms: number;
  goreSites: number;
  roles: string[];
  bad: number;
  counts: Record<CountName, number>;
  coverage: InteriorCoverage[];
  furnish: FurnishRow[];
  failures: string[];
}

/** Measured furniture per building type and room type: the leanest room, the
    total pieces and the distinct prop kinds. The table is deliberately
    independent of the generator, so removing furniture makes the audit red
    instead of moving the floor down with it. */
interface FurnishBaseline {
  /** fewest pieces in one room of this type */
  min: number;
  /** total pieces across every generated room of this type */
  pieces: number;
  /** distinct furniture kinds across the type */
  kinds: number;
}

const FURNISH_BASELINE: Record<string, FurnishBaseline> = {
  'clinic::bath': { min: 14, pieces: 374, kinds: 9 },
  'clinic::break': { min: 16, pieces: 176, kinds: 9 },
  'clinic::exam': { min: 14, pieces: 660, kinds: 7 },
  'clinic::office': { min: 22, pieces: 242, kinds: 6 },
  'clinic::stairwell': { min: 7, pieces: 231, kinds: 6 },
  'clinic::treatment': { min: 14, pieces: 319, kinds: 6 },
  'clinic::waiting': { min: 14, pieces: 154, kinds: 6 },
  'diner::bath': { min: 20, pieces: 220, kinds: 9 },
  'diner::diner': { min: 14, pieces: 154, kinds: 7 },
  'diner::prep': { min: 11, pieces: 121, kinds: 8 },
  'diner::stock': { min: 14, pieces: 154, kinds: 4 },
  'hospital::birthing': { min: 13, pieces: 78, kinds: 7 },
  'hospital::chapel': { min: 8, pieces: 24, kinds: 4 },
  'hospital::er': { min: 11, pieces: 66, kinds: 9 },
  'hospital::exam': { min: 7, pieces: 21, kinds: 7 },
  'hospital::icu': { min: 13, pieces: 39, kinds: 7 },
  'hospital::laboratory': { min: 8, pieces: 24, kinds: 5 },
  'hospital::lobby': { min: 9, pieces: 60, kinds: 6 },
  'hospital::morgue': { min: 7, pieces: 21, kinds: 5 },
  'hospital::nicu': { min: 8, pieces: 24, kinds: 5 },
  'hospital::nursery': { min: 10, pieces: 30, kinds: 5 },
  'hospital::or': { min: 10, pieces: 60, kinds: 8 },
  'hospital::parking': { min: 45, pieces: 138, kinds: 6 },
  'hospital::pharmacy': { min: 9, pieces: 27, kinds: 6 },
  'hospital::recovery': { min: 13, pieces: 39, kinds: 7 },
  'hospital::security': { min: 12, pieces: 36, kinds: 7 },
  'hospital::supply': { min: 10, pieces: 30, kinds: 7 },
  'hospital::waiting': { min: 9, pieces: 81, kinds: 6 },
  'hospital::ward': { min: 7, pieces: 99, kinds: 7 },
  'hospital::xray': { min: 9, pieces: 54, kinds: 8 },
  'house::bath': { min: 8, pieces: 242, kinds: 9 },
  'house::bedroom': { min: 6, pieces: 550, kinds: 9 },
  'house::entry': { min: 13, pieces: 143, kinds: 7 },
  'house::kitchen': { min: 9, pieces: 99, kinds: 9 },
  'house::living': { min: 14, pieces: 154, kinds: 8 },
  'office::bath': { min: 10, pieces: 330, kinds: 9 },
  'office::break': { min: 16, pieces: 352, kinds: 9 },
  'office::meeting': { min: 14, pieces: 330, kinds: 5 },
  'office::office': { min: 22, pieces: 484, kinds: 6 },
  'office::reception': { min: 14, pieces: 154, kinds: 7 },
  'office::stairwell': { min: 6, pieces: 220, kinds: 6 },
  'office::storage': { min: 14, pieces: 363, kinds: 5 },
  'shop::bath': { min: 14, pieces: 374, kinds: 9 },
  'shop::break': { min: 16, pieces: 352, kinds: 9 },
  'shop::office': { min: 22, pieces: 242, kinds: 6 },
  'shop::shop': { min: 18, pieces: 198, kinds: 8 },
  'shop::stairwell': { min: 14, pieces: 319, kinds: 6 },
  'shop::stock': { min: 18, pieces: 396, kinds: 5 },
  'warehouse::bath': { min: 14, pieces: 154, kinds: 9 },
  'warehouse::break': { min: 16, pieces: 176, kinds: 9 },
  'warehouse::office': { min: 22, pieces: 242, kinds: 6 },
  'warehouse::storage': { min: 14, pieces: 154, kinds: 4 },
  'warehouse::warehouse': { min: 15, pieces: 165, kinds: 4 }
};

const furnishKey = (type: string, room: string): string => `${type}::${room}`;

function overlap(a: Shape, b: Shape, pad = 0): boolean {
  return framesOverlap(a, b, pad);
}

function inside(a: Shape, b: Shape, tol = 0): boolean {
  if (!isRotated(a) && !isRotated(b)) {
    return a.x >= b.x - tol && a.y >= b.y - tol &&
      a.x + a.w <= b.x + b.w + tol && a.y + a.h <= b.y + b.h + tol;
  }
  const { c, s } = trigOf(b);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const bs = localSize(b);
  const hw = bs.w / 2 + tol;
  const hh = bs.h / 2 + tol;
  for (const p of cornersOf(a)) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    if (Math.abs(dx * c + dy * s) > hw || Math.abs(-dx * s + dy * c) > hh) return false;
  }
  return true;
}

function centreIn(q: WorldRect, room: RoomRef): boolean {
  const x = q.x + q.w / 2;
  const y = q.y + q.h / 2;
  if (isRotated(room)) return insideRect(room, x, y, 0.001);
  return x > room.x && x < room.x + room.w && y > room.y && y < room.y + room.h;
}

function pointInRoom(room: RoomRef, x: number, y: number): boolean {
  if (isRotated(room)) return insideRect(room, x, y, 0.0001);
  return x > room.x && x < room.x + room.w && y > room.y && y < room.y + room.h;
}

function furnitureIn(world: World, room: RoomRef): WorldRect[] {
  return world.rects.filter((q) => INTERIOR_FURNITURE.has(q.kind) && centreIn(q, room));
}

function sorted(values: string[]): string {
  return values.slice().sort().join('|');
}

/**
 * The audit result is also the failure report. A red run names the exact
 * structure, seed and room for every gap, so a broken furnishing table or a
 * missing gore call is never a vague red.
 */
export function interiorAudit(): InteriorAuditResult {
  const counts: Record<CountName, number> = {
    missingRoles: 0, unfurnished: 0, outOfBounds: 0, doorBlocked: 0, labelClipped: 0,
    unwalkable: 0, goreLess: 0, other: 0
  };
  const failures: string[] = [];
  let structures = 0;
  let rooms = 0;
  let goreSites = 0;
  const coverage: InteriorCoverage[] = [];
  const roles = new Set<string>();
  const structureTypes = new Set<string>();
  const furnish = new Map<string, {
    rooms: number; furniture: number; kinds: Set<string>; minPieces: number;
  }>();
  const noteFurnish = (type: string, room: string, pieces: WorldRect[]): void => {
    const key = furnishKey(type, room);
    const row = furnish.get(key) ??
      { rooms: 0, furniture: 0, kinds: new Set<string>(), minPieces: Infinity };
    row.rooms++;
    row.furniture += pieces.length;
    for (const q of pieces) row.kinds.add(q.kind);
    row.minPieces = Math.min(row.minPieces, pieces.length);
    furnish.set(key, row);
  };

  const fail = (kind: CountName, scope: string, detail: string): void => {
    counts[kind]++;
    if (failures.length < 80) failures.push(`${kind}: ${scope}: ${detail}`);
  };

  const countFurniture = (
    entries: ReadonlyArray<readonly [string, number]>,
    scope: string,
    label: string
  ): Map<string, number> | null => {
    const counts = new Map<string, number>();
    for (const [kind, count] of entries) {
      if (!FURNITURE_KINDS.has(kind)) {
        fail('missingRoles', scope, `${label} uses unknown furniture kind ${kind}`);
        return null;
      }
      if (!Number.isInteger(count) || count <= 0) {
        fail('missingRoles', scope, `${label} has invalid ${kind} count ${count}`);
        return null;
      }
      counts.set(kind, (counts.get(kind) ?? 0) + count);
    }
    return counts;
  };

  const checkRoleProgram = (role: string, scope: string): boolean => {
    const need = ROOM_MIN[role as RoomStyle];
    if (!need || need.length === 0) {
      fail('missingRoles', scope, `room role ${role} has no real furniture program`);
      return false;
    }
    const table = ROOM_REQUIRED[role as RoomStyle];
    if (!table || table.length === 0) {
      fail('missingRoles', scope, `room role ${role} has no furnishing entry`);
      return false;
    }
    const needCounts = countFurniture(need, scope, `room role ${role} minimum`);
    const requiredCounts = countFurniture(table, scope, `room role ${role} furnishing entry`);
    if (!needCounts || !requiredCounts) return false;
    let complete = true;
    for (const [kind, count] of needCounts) {
      const got = requiredCounts.get(kind) ?? 0;
      if (got < count) {
        fail('missingRoles', scope,
          `room role ${role} furniture requirement missing ${kind} ${got}/${count}`);
        complete = false;
      }
    }
    const total = ROOM_TOTAL[role as RoomStyle];
    if (total === undefined || total <= 0) {
      fail('missingRoles', scope, `room role ${role} has no furniture piece minimum`);
      return false;
    }
    const needTotal = [...needCounts.values()].reduce((sum, count) => sum + count, 0);
    if (total < needTotal) {
      fail('missingRoles', scope,
        `room role ${role} furniture piece minimum ${total} is below its ${needTotal} required pieces`);
      complete = false;
    }
    return complete;
  };

  // Independent program check. Enumerate the game's complete building-type
  // list, not a local subset or the generated sample: a new trade must fail
  // here even if none of the fixed seeds happens to build it.
  for (const type of BUILDING_TYPES) {
    const ground = GROUND_BASE[type];
    const upper = UPPER_BASE[type];
    if (!Array.isArray(ground) || ground.length === 0) {
      fail('missingRoles', `${type} ground`, 'trade has no expected room program');
    }
    const hall = HALL_ROLE[type];
    if (!hall || hall.length === 0) {
      fail('missingRoles', `${type} ground`, 'trade has no expected public hall');
    } else if (Array.isArray(ground) && ground.length > 0 && ground[0] !== hall) {
      fail('missingRoles', `${type} ground`, `public hall ${hall} is not the first expected room`);
    }
    if (!Array.isArray(upper) || upper.length === 0) {
      fail('missingRoles', `${type} upper`, 'trade has no expected room program');
    }
    for (const [label, plan] of [
      ['ground plan', PLAN[type]],
      ['one-storey plan', PLAN_NO_STAIRS[type]],
      ['upper plan', UPPER_PLAN[type]]
    ] as [string, RoomStyle[] | undefined][]) {
      if (!Array.isArray(plan) || plan.length === 0) {
        fail('missingRoles', `${type} ${label}`, 'trade has no room program');
      }
    }
    const all = new Set<string>([
      ...(Array.isArray(ground) ? ground : []),
      ...(Array.isArray(upper) ? upper : []),
      ...(Array.isArray(PLAN[type]) ? PLAN[type] : []),
      ...(Array.isArray(PLAN_NO_STAIRS[type]) ? PLAN_NO_STAIRS[type] : []),
      ...(Array.isArray(UPPER_PLAN[type]) ? UPPER_PLAN[type] : [])
    ]);
    for (const role of all) checkRoleProgram(role, `${type} plan`);
  }
  for (let floor = 0; floor < HOSPITAL_ROLES.length; floor++) {
    for (const role of HOSPITAL_ROLES[floor]) {
      const need = HOSPITAL_MIN[role];
      if (!need || need.length === 0 || (HOSPITAL_TOTAL[role] ?? 0) === 0) {
        fail('missingRoles', `hospital ${FLOORS[floor]?.short ?? floor}`, `room role ${role} has no real furniture program`);
      }
    }
  }

  const doorLane = (d: Shape): Shape => {
    const ang = d.angle ?? 0;
    if ((ang !== 0 && d.rw !== undefined && d.rh !== undefined) || isRotated(d)) {
      const lw = d.rw ?? d.w;
      const lh = d.rh ?? d.h;
      const horiz = lw > lh;
      const laneW = horiz ? lw : lw + 96;
      const laneH = horiz ? lh + 96 : lh;
      const cx = d.x + d.w / 2;
      const cy = d.y + d.h / 2;
      const c = Math.cos(ang);
      const sn = Math.sin(ang);
      const aw = Math.abs(laneW * c) + Math.abs(laneH * sn);
      const ah = Math.abs(laneW * sn) + Math.abs(laneH * c);
      return { x: cx - aw / 2, y: cy - ah / 2, w: aw, h: ah, angle: ang, rw: laneW, rh: laneH, rotCos: c, rotSin: sn };
    }
    return d.w > d.h
      ? { x: d.x, y: d.y - 48, w: d.w, h: d.h + 96 }
      : { x: d.x - 48, y: d.y, w: d.w + 96, h: d.h };
  };

  const hospitalLane = (room: RoomRef, top: boolean): { x: number; y: number; w: number; h: number } =>
    top
      ? { x: room.x + room.w / 2 - 86, y: room.y + room.h - 140, w: 172, h: 162 }
      : { x: room.x + room.w / 2 - 86, y: room.y, w: 172, h: 162 };

  /** A room name is centred on its anchor, so the whole glyph box must sit
      inside the room (clear of the 6px cover overhang) and off every solid
      piece: letters over a bath, bed or chair read as cut off. */
  const labelProblem = (world: World, room: RoomRef, text: string): string => {
    const labels = (world.labels ?? []).filter((l) => l.text === text && pointInRoom(room, l.x, l.y));
    if (labels.length === 0) return `no ${text} label inside the room`;
    const { c, s } = trigOf(room);
    const rcx = room.x + room.w / 2;
    const rcy = room.y + room.h / 2;
    const rsz = localSize(room);
    const margin = 6;
    const blockers = world.rects.filter((q) =>
      q.kind === 'wall' || q.kind === 'stairs' || INTERIOR_FURNITURE.has(q.kind));
    let problem = `${text} label is cut off`;
    for (const l of labels) {
      const size = l.size ?? 14;
      const { halfW, halfH } = labelMetrics(l.text, size);
      // Relative angle between the text run and the room's own frame.
      const rel = (l.angle ?? 0) - (room.angle ?? 0);
      const rc = Math.cos(rel);
      const rs = Math.sin(rel);
      const ex = Math.abs(halfW * rc) + Math.abs(halfH * rs);
      const ey = Math.abs(halfW * rs) + Math.abs(halfH * rc);
      const dx = l.x - rcx;
      const dy = l.y - rcy;
      const lx = dx * c + dy * s;
      const ly = -dx * s + dy * c;
      if (Math.abs(lx) + ex > rsz.w / 2 - margin + 0.01 ||
        Math.abs(ly) + ey > rsz.h / 2 - margin + 0.01) {
        problem = `${text} text box crosses the room edge`;
        continue;
      }
      const box: Shape = {
        x: l.x - halfW, y: l.y - halfH, w: halfW * 2, h: halfH * 2,
        ...(l.angle ? {
          angle: l.angle, rw: halfW * 2, rh: halfH * 2,
          rotCos: Math.cos(l.angle), rotSin: Math.sin(l.angle)
        } : {})
      };
      const hit = blockers.find((q) => overlap(box, q, 0));
      if (hit) {
        problem = `${text} sits on ${hit.kind} at ${hit.x | 0},${hit.y | 0}`;
        continue;
      }
      return '';
    }
    return problem;
  };
  const checkRoomLabel = (
    world: World, room: RoomRef, text: string, scope: string
  ): void => {
    const problem = labelProblem(world, room, text);
    if (problem) fail('labelClipped', scope, problem);
  };
  // Negative self-test: a clipped name and a name over a bed must be rejected.
  const probeRoom: RoomRef = { name: 'BEDROOM', kind: 'bedroom', x: 0, y: 0, w: 200, h: 100 };
  const clippedProbe = {
    labels: [{ x: 10, y: 50, text: 'BEDROOM', size: 10 }], rects: []
  } as unknown as World;
  if (!labelProblem(clippedProbe, probeRoom, 'BEDROOM')) {
    fail('other', 'label check self-test', 'clipped label was not rejected');
  }
  const coveredProbe = {
    labels: [{ x: 100, y: 50, text: 'BEDROOM', size: 10 }],
    rects: [{ x: 60, y: 40, w: 80, h: 20, kind: 'bed' }]
  } as unknown as World;
  if (!labelProblem(coveredProbe, probeRoom, 'BEDROOM')) {
    fail('other', 'label check self-test', 'label on furniture was not rejected');
  }

  const checkRooms = (
    world: World,
    roomList: RoomRef[],
    scope: string,
    doors: { x: number; y: number; w: number; h: number }[],
    minTable: Partial<Record<string, [string, number][]>>,
    totalTable: Partial<Record<string, number>>,
    bounds: Shape,
    label: string,
    group: string
  ): void => {
    // A compact tagged shell's rooms are a third the size of a high-street
    // shop's: they must still hold every role piece, and one piece per
    // 7000px of floor, instead of the big-room baselines.
    const compact = compactScope(scope);
    const roomTotal = (room: RoomRef): number => {
      if (!compact) return totalTable[room.kind] ?? 3;
      const sz = localSize(room);
      return Math.min(totalTable[room.kind] ?? 3, Math.max(4, Math.ceil((sz.w * sz.h) / 7000)));
    };
    const allFurniture = world.rects.filter((q) => INTERIOR_FURNITURE.has(q.kind) &&
      overlap(q, bounds, 0));
    const roomFurniture = roomList.map((room) => furnitureIn(world, room));
    // A piece in the structure but in no room at all is floating in a wall.
    for (const q of allFurniture) {
      if (!roomList.some((r) => centreIn(q, r))) {
        fail('outOfBounds', scope, `${q.kind} ${q.x.toFixed(1)},${q.y.toFixed(1)} is outside every room`);
      }
    }
    for (let roomIndex = 0; roomIndex < roomList.length; roomIndex++) {
      const room = roomList[roomIndex];
      rooms++;
      roles.add(room.kind);
      const inRoom = roomFurniture[roomIndex];
      // the compact shells keep their own rule and stay out of the big-trade
      // statistics their small rooms would otherwise drag down
      if (!compact) noteFurnish(group, room.kind, inRoom);
      // Every piece whose rectangle touches this room must fit inside it.
      for (const q of allFurniture) {
        if (!overlap(q, room, 0)) continue;
        if (inside(q, room, 0.75)) continue;
        fail('outOfBounds', `${scope} ${room.kind}`, `${q.kind} ${q.x.toFixed(1)},${q.y.toFixed(1)} is outside the room`);
      }
      const need = minTable[room.kind];
      if (!need || need.length === 0) {
        fail('missingRoles', `${scope} ${room.kind}`, 'no expected furniture program');
      } else {
        for (const [kind, count] of need) {
          const got = inRoom.filter((q) => q.kind === kind).length;
          if (got < count) {
            fail('unfurnished', `${scope} ${room.kind}`,
              `missing ${kind} ${got}/${count}`);
          }
        }
      }
      const total = roomTotal(room);
      if (inRoom.length < total) {
        fail('unfurnished', `${scope} ${room.kind}`,
          `only ${inRoom.length} pieces in ${localSize(room).w | 0}x${localSize(room).h | 0}, need ${total}`);
      }
      if (inRoom.length === 0) {
        fail('unfurnished', `${scope} ${room.kind}`, 'room is bare');
      }
      for (const q of inRoom) {
        if (world.rects.some((w) => w.kind === 'wall' && overlap(q, w, 0))) {
          fail('outOfBounds', `${scope} ${room.kind}`, `${q.kind} is inside a wall`);
        }
      }
      checkRoomLabel(world, room, room.name, `${scope} ${room.kind}`);
      for (const lane of doors) {
        const blockedLane = inRoom.filter((q) => overlap(q, lane, 0));
        if (blockedLane.length > 0) {
          fail('doorBlocked', `${scope} ${room.kind}`,
            `${blockedLane.map((q) => q.kind).join(',')} blocks a doorway`);
          break;
        }
      }
    }

    // One coverage row per enterable interior. This is the visible inventory:
    // a new trade, a bare floor or a starved room set turns this row red.
    const inRooms = roomFurniture.reduce((n, list) => n + list.length, 0);
    const required = roomList.reduce((n, r) =>
      n + (minTable[r.kind] ?? []).reduce((m, [, count]) => m + count, 0), 0);
    const minPieces = roomList.reduce((n, r) => n + roomTotal(r), 0);
    const emptyRooms = roomFurniture.filter((list) => list.length === 0).length;
    const underRooms = roomList.filter((r, i) => {
      const got = roomFurniture[i];
      const need = minTable[r.kind] ?? [];
      const starved = need.some(([kind, count]) => got.filter((q) => q.kind === kind).length < count);
      return starved || got.length < roomTotal(r);
    }).length;
    const row: InteriorCoverage = {
      interior: label,
      rooms: roomList.length,
      furniture: inRooms,
      required,
      minPieces,
      emptyRooms,
      underRooms,
      ok: roomList.length > 0 && inRooms >= required && inRooms >= minPieces &&
        inRooms >= roomList.length * 2 && emptyRooms === 0 && underRooms === 0
    };
    coverage.push(row);
    if (!row.ok) {
      const detail = row.rooms === 0 ? 'interior has no rooms'
        : row.furniture === 0 ? 'interior has no furniture'
        : `${row.underRooms} under-furnished, ${row.emptyRooms} empty, ` +
          `${row.furniture}/${row.minPieces} pieces`;
      fail(row.rooms === 0 ? 'missingRoles' : 'unfurnished', label, detail);
    }
  };

  /** Non-room openings still need a clear lane: the ambulance exit, the lift
      approach and the stair landings are how people enter and leave a floor. */
  const checkOpenings = (
    world: World,
    lanes: { x: number; y: number; w: number; h: number }[],
    scope: string
  ): void => {
    for (const q of world.rects) {
      if (!INTERIOR_FURNITURE.has(q.kind)) continue;
      const lane = lanes.find((l) => overlap(q, l, 0));
      if (lane) {
        fail('doorBlocked', scope, `${q.kind} blocks an entrance at ${lane.x | 0},${lane.y | 0}`);
      }
    }
  };

  const checkSet = (actual: string[], expected: string[], scope: string): void => {
    if (sorted(actual) !== sorted(expected)) {
      fail('missingRoles', scope, `expected ${sorted(expected)} got ${sorted(actual)}`);
    }
  };

  const clearPoint = (world: World, room: RoomRef): { x: number; y: number } | null => {
    let best: { x: number; y: number } | null = null;
    let bestD = Infinity;
    const step = 12;
    if (isRotated(room)) {
      const lw = room.rw!, lh = room.rh!;
      const { c, s } = trigOf(room);
      const cx = room.x + room.w / 2;
      const cy = room.y + room.h / 2;
      const pad = Math.min(48, Math.max(14, Math.min(lw, lh) * 0.24));
      for (let ly = -lh / 2 + pad; ly <= lh / 2 - pad; ly += step) {
        for (let lx = -lw / 2 + pad; lx <= lw / 2 - pad; lx += step) {
          const x = cx + lx * c - ly * s;
          const y = cy + lx * s + ly * c;
          if (blocked(world, x, y, PLAYER_R)) continue;
          const d = lx * lx + ly * ly;
          if (d < bestD) { bestD = d; best = { x, y }; }
        }
      }
      return best;
    }
    const pad = Math.min(48, Math.max(14, Math.min(room.w, room.h) * 0.24));
    const cx = room.x + room.w / 2;
    const cy = room.y + room.h / 2;
    for (let y = room.y + pad; y <= room.y + room.h - pad; y += step) {
      for (let x = room.x + pad; x <= room.x + room.w - pad; x += step) {
        if (blocked(world, x, y, PLAYER_R)) continue;
        const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
        if (d < bestD) {
          bestD = d;
          best = { x, y };
        }
      }
    }
    return best;
  };

  const decalsIn = (st: SimState, room: RoomRef): number =>
    st.decals.filter((d) => pointInRoom(room, d.x, d.y)).length;

  const remainsIn = (st: SimState, room: RoomRef): number =>
    st.remains.filter((r) => pointInRoom(room, r.x, r.y)).length;

  /** A room with no prior body and no old kill mark must have no ambient blood.
      This is the clean-room half of the promise, not just the fresh-kill half. */
  const checkAmbient = (
    world: World,
    roomList: RoomRef[],
    makeState: () => SimState,
    scope: string
  ): void => {
    const st = makeState();
    let goreRooms = 0;
    for (const room of roomList) {
      const gore = world.props.some((p) => INDOOR_GORE.has(p.kind) &&
        pointInRoom(room, p.x, p.y));
      const marks = decalsIn(st, room);
      if (gore) goreRooms++;
      else if (marks > 0) {
        fail('goreLess', `${scope} ${room.kind}`, `clean room has ${marks} ambient blood marks`);
      }
    }
    if (goreRooms === 0) fail('goreLess', scope, 'no room has a prior kill site');
  };

  const killSites = (
    world: World,
    roomList: RoomRef[],
    makeState: () => SimState,
    scope: string
  ): void => {
    const st = makeState();
    for (const room of roomList) {
      const point = clearPoint(world, room);
      if (!point) {
        fail('goreLess', `${scope} ${room.kind}`, 'no clear floor for a kill');
        continue;
      }
      const beforeDecals = roomList.map((r) => decalsIn(st, r));
      const beforeRemains = roomList.map((r) => remainsIn(st, r));
      const e = spawnEnemy(st, 'shambler', point.x, point.y);
      killEnemy(st, e, 0);
      const index = roomList.indexOf(room);
      const afterDecals = roomList.map((r) => decalsIn(st, r));
      const afterRemains = roomList.map((r) => remainsIn(st, r));
      if (afterDecals[index] <= beforeDecals[index]) {
        fail('goreLess', `${scope} ${room.kind}`, 'kill left no blood in the room');
      }
      if (afterRemains[index] <= beforeRemains[index]) {
        fail('goreLess', `${scope} ${room.kind}`, 'kill left no body in the room');
      }
      for (let i = 0; i < roomList.length; i++) {
        if (i === index) continue;
        if (afterDecals[i] > beforeDecals[i]) {
          fail('goreLess', `${scope} ${room.kind}`, `blood leaked into ${roomList[i].kind}`);
        }
        if (afterRemains[i] > beforeRemains[i]) {
          fail('goreLess', `${scope} ${room.kind}`, `body leaked into ${roomList[i].kind}`);
        }
      }
      goreSites++;
    }
  };

  /** Strict upper-floor proof: a 1px flood carrying the real player body from
      the stair arrival must reach every free 4px floor probe in every room,
      with no percentage allowance, so a furniture pocket cannot pass. */
  const strictUpperWalk = (
    world: World, roomList: RoomRef[], start: { x: number; y: number }, scope: string
  ): void => {
    if (roomList.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of roomList) {
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.w);
      maxY = Math.max(maxY, r.y + r.h);
    }
    const step = 1;
    const x0 = Math.max(0, Math.floor(minX) - 24);
    const y0 = Math.max(0, Math.floor(minY) - 24);
    const x1 = Math.min(world.w, Math.ceil(maxX) + 24);
    const y1 = Math.min(world.h, Math.ceil(maxY) + 24);
    const cols = x1 - x0;
    const rows = y1 - y0;
    if (cols <= 0 || rows <= 0) {
      fail('unwalkable', scope, 'upper floor has no walkable bounds');
      return;
    }
    const open = new Uint8Array(cols * rows);
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        if (!blocked(world, x0 + cx * step, y0 + cy * step, PLAYER_R)) {
          open[cy * cols + cx] = 1;
        }
      }
    }
    const seen = new Uint8Array(cols * rows);
    const queue = new Int32Array(cols * rows);
    let head = 0, tail = 0;
    const sCx = Math.round((start.x - x0) / step);
    const sCy = Math.round((start.y - y0) / step);
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const cx = sCx + dx, cy = sCy + dy;
        if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) continue;
        const idx = cy * cols + cx;
        if (!open[idx] || seen[idx]) continue;
        seen[idx] = 1;
        queue[tail++] = idx;
      }
    }
    if (tail === 0) {
      fail('unwalkable', scope, 'stair arrival is not on walkable floor');
      return;
    }
    // Every upper doorway must be open across its whole span and carry the real
    // player body through both jambs, 24px and 40px on either side.
    for (const d of world.doors ?? []) {
      const horiz = d.w > d.h;
      const span = horiz ? d.w : d.h;
      // A room-corner seam can leave a sub-pixel wall sliver in the generated
      // door list; it is not an opening anyone walks through.
      if (span < 48 || Math.min(d.w, d.h) < 12) continue;
      const half = span / 2 - 8;
      const cx = d.x + d.w / 2;
      const cy = d.y + d.h / 2;
      const axX = horiz ? 1 : 0;
      const axY = horiz ? 0 : 1;
      const nX = horiz ? 0 : 1;
      const nY = horiz ? 1 : 0;
      for (const k of [-1, 0, 1]) {
        if (blocked(world, cx + axX * k * half, cy + axY * k * half, 1)) {
          fail('unwalkable', scope,
            `door ${cx | 0},${cy | 0} opening is closed at its ${k === 0 ? 'centre' : 'jamb'}`);
        }
      }
      for (const side of [-1, 1]) {
        for (const depth of [24, 40]) {
          for (const k of [-1, 0, 1]) {
            const px = cx + nX * side * depth + axX * k * half;
            const py = cy + nY * side * depth + axY * k * half;
            if (blocked(world, px, py, PLAYER_R)) {
              fail('unwalkable', scope,
                `door ${cx | 0},${cy | 0} ${k === 0 ? 'centre' : 'jamb'} is not walkable at depth ${depth}`);
            }
          }
        }
      }
    }
    while (head < tail) {
      const idx = queue[head++];
      const cx = idx % cols;
      const cy = (idx / cols) | 0;
      if (cx > 0) {
        const ni = idx - 1;
        if (!seen[ni] && open[ni]) { seen[ni] = 1; queue[tail++] = ni; }
      }
      if (cx + 1 < cols) {
        const ni = idx + 1;
        if (!seen[ni] && open[ni]) { seen[ni] = 1; queue[tail++] = ni; }
      }
      if (cy > 0) {
        const ni = idx - cols;
        if (!seen[ni] && open[ni]) { seen[ni] = 1; queue[tail++] = ni; }
      }
      if (cy + 1 < rows) {
        const ni = idx + cols;
        if (!seen[ni] && open[ni]) { seen[ni] = 1; queue[tail++] = ni; }
      }
    }
    for (const room of roomList) {
      let freeCells = 0, seenCells = 0, missed = 0;
      let sample = '';
      let seenNearCentre = false;
      const centreRadius = Math.min(48, Math.max(24, Math.min(room.w, room.h) * 0.25));
      const rcx = room.x + room.w / 2;
      const rcy = room.y + room.h / 2;
      const cxMin = Math.max(0, Math.floor((room.x + 4 - x0) / step));
      const cxMax = Math.min(cols - 1, Math.ceil((room.x + room.w - 4 - x0) / step));
      const cyMin = Math.max(0, Math.floor((room.y + 4 - y0) / step));
      const cyMax = Math.min(rows - 1, Math.ceil((room.y + room.h - 4 - y0) / step));
      for (let cy = cyMin; cy <= cyMax; cy += 4) {
        for (let cx = cxMin; cx <= cxMax; cx += 4) {
          const px = x0 + cx * step, py = y0 + cy * step;
          if (!(px > room.x + 4 && px < room.x + room.w - 4 &&
            py > room.y + 4 && py < room.y + room.h - 4)) continue;
          if (!open[cy * cols + cx]) continue;
          freeCells++;
          if (!seen[cy * cols + cx]) {
            missed++;
            if (!sample) sample = `${px},${py}`;
            continue;
          }
          seenCells++;
          if (Math.hypot(px - rcx, py - rcy) <= centreRadius) seenNearCentre = true;
        }
      }
      if (freeCells > 0 && !seenNearCentre) {
        fail('unwalkable', scope, `${room.kind}: no reachable floor near the room centre`);
      }
      if (missed > 0) {
        fail('unwalkable', scope,
          `${room.kind}: ${missed}/${freeCells} sampled floor points unreachable at ${sample}`);
      }
    }
  };

  let hordeCase: { world: World; room: RoomRef; makeState: () => SimState; scope: string } | null = null;
  const seenGround = new Set<string>();
  const seenUpper = new Set<string>();

  for (const seed of SEEDS) {
    const world = getWorld(seed);
    const buildings = world.rects.filter((b) => b.interior);
    for (const b of buildings) {
      if (!b.rooms || !b.use) {
        fail('missingRoles', `seed ${seed} interior at ${b.x | 0},${b.y | 0}`,
          'enterable interior has no rooms or trade');
        continue;
      }
      structures++;
      const type = b.use as BuildingType;
      if (!Array.isArray(GROUND_BASE[type]) || GROUND_BASE[type].length === 0) {
        fail('missingRoles', `${type} ground seed ${seed}`, 'trade has no expected room program');
        continue;
      }
      seenGround.add(type);
      structureTypes.add(`${type} ground`);
      const base = (b.tag && GROUND_BY_TAG[b.tag]) || GROUND_BASE[type];
      const groundExpected = b.rooms.some((r) => r.style === 'stairwell')
        ? [...base, 'stairwell']
        : base;
      const groundScope = `${type} ground seed ${seed} at ${b.x | 0},${b.y | 0}`;
      checkSet(b.rooms.map((r) => r.style), groundExpected, groundScope);
      const groundRooms: RoomRef[] = b.rooms.map((r) => ({
        name: ROOM_NAME[r.style as RoomStyle] ?? r.style, kind: r.style, x: r.x, y: r.y, w: r.w, h: r.h,
        angle: r.angle, rw: r.rw, rh: r.rh,
        rotCos: r.angle ? Math.cos(r.angle) : undefined, rotSin: r.angle ? Math.sin(r.angle) : undefined
      }));
      // The street door must open into the public hall (the first room), not
      // into a stock room or prep kitchen behind the side wall. Check the
      // centre and both jambs, 24px inside, over the full 116px opening.
      if (b.door) {
        const fd = b.door;
        const fa = fd.angle ?? 0;
        const fc = Math.cos(fa);
        const fs = Math.sin(fa);
        const fux = fd.side === 1 ? -1 : fd.side === 3 ? 1 : 0;
        const fuy = fd.side === 0 ? 1 : fd.side === 2 ? -1 : 0;
        const inX = fux * fc - fuy * fs;
        const inY = fux * fs + fuy * fc;
        const flw = fd.rw ?? fd.w;
        const flh = fd.rh ?? fd.h;
        const horiz = flw > flh;
        const halfSpan = (horiz ? flw : flh) / 2 - 8;
        const axisX = horiz ? fc : -fs;
        const axisY = horiz ? fs : fc;
        const hall = groundRooms[0];
        const expectedHall = HALL_ROLE[type];
        const inHall = (k: number): boolean => {
          if (!hall) return false;
          const px = fd.x + fd.w / 2 + inX * 24 + axisX * k * halfSpan;
          const py = fd.y + fd.h / 2 + inY * 24 + axisY * k * halfSpan;
          return pointInRoom(hall, px, py);
        };
        if (!hall || hall.kind !== expectedHall) {
          fail('doorBlocked', groundScope,
            `first room is ${hall ? hall.kind : 'missing'}, expected public hall ${expectedHall}`);
        } else if (!inHall(-1) || !inHall(0) || !inHall(1)) {
          fail('doorBlocked', groundScope,
            `front door at ${(fd.x + fd.w / 2) | 0},${(fd.y + fd.h / 2) | 0} does not open wholly into the ${hall.kind}`);
        }
      }
      checkRooms(world, groundRooms, groundScope, (world.doors ?? []).map(doorLane),
        ROOM_MIN, ROOM_TOTAL, b, `${type} ground seed ${seed}`, type);
      checkAmbient(world, groundRooms, () => createState(seed, 1), groundScope);
      killSites(world, groundRooms, () => createState(seed, 1), groundScope);
      if (!hordeCase) {
        const living = groundRooms.find((r) => r.kind === 'living');
        if (living) {
          // The first real living room becomes the horde proof: many kills
          // must leave a clearly heavier stain than one.
          hordeCase = { world, room: living, makeState: () => createState(seed, 1), scope: groundScope };
        }
      }

      if (b.floors !== 2) continue;
      const upperSeed = walkinSeed(seed, b.walkinId ?? 0, 1);
      const upper = getWorld(upperSeed);
      const info = upper.walkin;
      if (!info) {
        fail('missingRoles', groundScope, 'two-storey building has no upper floor');
        continue;
      }
      if (!Array.isArray(UPPER_BASE[type]) || UPPER_BASE[type].length === 0) {
        fail('missingRoles', `${type} upper seed ${upperSeed}`, 'trade has no expected upper room program');
        continue;
      }
      structures++;
      seenUpper.add(type);
      structureTypes.add(`${type} upper`);
      const upperScope = `${type} upper seed ${upperSeed}`;
      checkSet(info.rooms.map((r) => r.kind), UPPER_BASE[type], upperScope);
      const upperRooms: RoomRef[] = info.rooms.map((r) => ({
        name: ROOM_NAME[r.kind as RoomStyle] ?? r.kind, kind: r.kind, x: r.x, y: r.y, w: r.w, h: r.h
      }));
      checkRooms(upper, upperRooms, upperScope, (upper.doors ?? []).map(doorLane),
        ROOM_MIN, ROOM_TOTAL, { x: 0, y: 0, w: upper.w, h: upper.h },
        `${type} upper seed ${upperSeed}`, type);
      const upperArrival = createWalkinState(upperSeed, [], []).players[0];
      strictUpperWalk(upper, upperRooms, upperArrival, upperScope);
      checkAmbient(upper, upperRooms, () => createWalkinState(upperSeed, [], []), upperScope);
      killSites(upper, upperRooms, () => createWalkinState(upperSeed, [], []), upperScope);

      // The stair landing is the floor's shared escape route. It must show a
      // prior body and a drag that reaches the flight, not just room stains.
      const landing = upperRooms.find((r) => r.kind === 'stairwell');
      if (!landing) {
        fail('missingRoles', upperScope, 'upper floor has no stairwell room');
      } else {
        const st = createWalkinState(upperSeed, [], []);
        const insideLanding = (x: number, y: number): boolean =>
          x > landing.x && x < landing.x + landing.w &&
          y > landing.y && y < landing.y + landing.h;
        const sx = info.stair.x + info.stair.w / 2;
        const sy = info.stair.y + info.stair.h / 2;
        let body: World['props'][number] | undefined;
        let bodyDist = Infinity;
        for (const p of upper.props) {
          if (p.kind !== 'body' && p.kind !== 'crawler' && p.kind !== 'guts' && p.kind !== 'bones') continue;
          if (!insideLanding(p.x, p.y)) continue;
          const d = Math.hypot(p.x - sx, p.y - sy);
          if (d < bodyDist) {
            body = p;
            bodyDist = d;
          }
        }
        const marks = decalsIn(st, landing);
        if (!body || bodyDist > 190) {
          fail('goreLess', upperScope, 'stair landing has no body close to the flight');
        } else {
          const drag = upper.props.some((p) => p.kind === 'drag' &&
            Math.hypot(p.x - body.x, p.y - body.y) < 48);
          const dx = sx - body.x;
          const dy = sy - body.y;
          let trailHits = 0;
          for (let i = 0; i < 5; i++) {
            const t = i / 4;
            const px = body.x + dx * t;
            const py = body.y + dy * t;
            if (st.decals.some((d) => (d.smear ?? 1) > 1 &&
              Math.hypot(d.x - px, d.y - py) < 26)) trailHits++;
          }
          if (!drag) fail('goreLess', upperScope, 'stair body has no drag prop');
          if (trailHits < 3) fail('goreLess', upperScope,
            `stair body has only ${trailHits}/5 drag samples`);
        }
        if (marks < 3) fail('goreLess', upperScope, `stair landing has only ${marks} blood marks`);
      }
    }
  }

  for (const type of BUILDING_TYPES) {
    if (!seenGround.has(type)) fail('missingRoles', `${type} ground`, 'trade never generated in the sample');
  }
  // Homes, diners and warehouses are single-storey by design; every trade the
  // game marks two-storey must still show a generated upper floor in the sample.
  for (const type of TWO_STOREY_TYPES) {
    if (!seenUpper.has(type)) fail('missingRoles', `${type} upper`, 'two-storey trade never generated in the sample');
  }

  // The hospital is a separate buildable structure: four real floors,
  // including the parking deck with its own vehicle storage role.
  for (const base of HOSPITAL_BASES) {
    for (let floor = 0; floor < FLOORS.length; floor++) {
      const seed = hospitalSeed(base, floor);
      const world = getWorld(seed);
      const info = world.hospital;
      if (!info) {
        fail('missingRoles', `hospital ${base} floor ${floor}`, 'no hospital info');
        continue;
      }
      structures++;
      structureTypes.add(`hospital ${info.short}`);
      const scope = `hospital ${info.short} base ${base}`;
      checkSet(info.rooms.map((r) => r.kind), HOSPITAL_ROLES[floor] ?? [], scope);
      const roomList: RoomRef[] = info.rooms.map((r) => ({
        name: r.kind === 'parking' ? 'PARKING  B1' : r.name,
        kind: r.kind, x: r.x, y: r.y, w: r.w, h: r.h
      }));
      const lanes: { x: number; y: number; w: number; h: number }[] = [];
      for (const room of roomList) {
        if (room.kind === 'parking') continue;
        lanes.push(hospitalLane(room, room.y < 620));
      }
      checkRooms(world, roomList, scope, lanes, HOSPITAL_MIN, HOSPITAL_TOTAL,
        { x: 0, y: 0, w: world.w, h: world.h }, `hospital ${info.short} base ${base}`, 'hospital');
      if (floor === 0) {
        // The parking deck stairwell is not a room in the hospital room list,
        // but its name still has to stay wholly inside the open floor box below
        // the walkable landing, clear of the arrival floor and the flight.
        checkRoomLabel(world, {
          name: 'STAIRWELL', kind: 'stairwell', ...STAIRWELL_LABEL_BOX
        }, 'STAIRWELL', scope);
      }
      checkOpenings(world, [
        { x: 1664, y: 688, w: 96, h: 124 },
        { x: 95, y: 90, w: 150, h: 60 },
        { x: 95, y: 580, w: 150, h: 70 },
        ...(floor === 1 ? [{ x: 1080, y: 1190, w: 120, h: 140 }] : [])
      ], scope);
      checkAmbient(world, roomList, () => createHospitalState(base, floor, [], []), scope);
      killSites(world, roomList, () => createHospitalState(base, floor, [], []), scope);

      // The corridor is not a room, so check it on its own: it must carry the
      // retreat's dead and their dropped belongings, not only blood splats.
      if (floor > 0) {
        const st = createHospitalState(base, floor, [], []);
        const inCorridor = (x: number, y: number): boolean =>
          x > 300 && x < 1740 && y > 645 && y < 815;
        const bodies = world.props.filter((p) =>
          (p.kind === 'body' || p.kind === 'crawler' || p.kind === 'guts' || p.kind === 'bones') &&
          inCorridor(p.x, p.y)).length;
        const litter = world.props.filter((p) =>
          (p.kind === 'wheelchair' || p.kind === 'cart' || p.kind === 'suitcase' ||
            p.kind === 'papers' || p.kind === 'debris') && inCorridor(p.x, p.y)).length;
        const marks = st.decals.filter((d) => inCorridor(d.x, d.y)).length;
        if (bodies < 2) fail('goreLess', scope, `corridor has only ${bodies} bodies`);
        if (litter < 2) fail('goreLess', scope, `corridor has only ${litter} dropped belongings`);
        if (marks < 10) fail('goreLess', scope, `corridor has only ${marks} blood marks`);
      }
    }
  }

  if (hordeCase) {
    const st = hordeCase.makeState();
    const before = decalsIn(st, hordeCase.room);
    for (let i = 0; i < 10; i++) {
      const point = clearPoint(hordeCase.world, hordeCase.room);
      if (!point) break;
      const a = (i / 10) * Math.PI * 2;
      const e = spawnEnemy(
        st, 'shambler',
        point.x + Math.cos(a) * 12, point.y + Math.sin(a) * 12
      );
      killEnemy(st, e, 0);
    }
    const after = decalsIn(st, hordeCase.room);
    if (after - before < 10) {
      fail('goreLess', hordeCase.scope, `horde left only ${after - before} new blood marks`);
    }
  }

  // Per building type and room type: rooms, total pieces, distinct kinds and
  // the leanest room. A bare type, a single-kind type or a count below the
  // checked-in floor fails here, not only in the per-instance rows above.
  const furnishRows: FurnishRow[] = [];
  const seenFurnish = new Set<string>();
  for (const key of [...furnish.keys()].sort()) {
    const row = furnish.get(key);
    if (!row) continue;
    const [type, room] = key.split('::');
    const base = FURNISH_BASELINE[key];
    if (row.furniture === 0) {
      fail('unfurnished', `${type} ${room}`, 'room type is bare');
    } else if (row.kinds.size === 0) {
      fail('unfurnished', `${type} ${room}`, 'room type has no distinct furniture kinds');
    } else if (base === undefined) {
      fail('unfurnished', `${type} ${room}`, 'room type has no furnishing baseline');
    } else {
      // The mission standard, independent of the checked-in floor: a room
      // type is never allowed to fall back to a chair and a rug.
      if (row.minPieces < 6) {
        fail('unfurnished', `${type} ${room}`,
          `fewest room has ${row.minPieces} pieces, standard is 6`);
      }
      if (row.kinds.size < 4) {
        fail('unfurnished', `${type} ${room}`,
          `${row.kinds.size} distinct kinds, standard is 4`);
      }
      if (row.minPieces < base.min) {
        fail('unfurnished', `${type} ${room}`,
          `fewest room has ${row.minPieces} pieces, baseline ${base.min}`);
      }
      if (row.furniture < base.pieces) {
        fail('unfurnished', `${type} ${room}`,
          `${row.furniture} total pieces, baseline ${base.pieces}`);
      }
      if (row.kinds.size < base.kinds) {
        fail('unfurnished', `${type} ${room}`,
          `${row.kinds.size} distinct kinds, baseline ${base.kinds}`);
      }
    }
    const ok = row.rooms > 0 && row.furniture > 0 && row.kinds.size >= 4 &&
      row.minPieces >= 6 && base !== undefined &&
      row.minPieces >= base.min && row.furniture >= base.pieces && row.kinds.size >= base.kinds;
    seenFurnish.add(key);
    furnishRows.push({
      type, room, rooms: row.rooms, furniture: row.furniture,
      kinds: row.kinds.size, minPieces: row.minPieces,
      baseline: base?.min ?? -1, ok
    });
  }
  for (const key of Object.keys(FURNISH_BASELINE)) {
    if (!seenFurnish.has(key)) {
      fail('missingRoles', key.replace('::', ' '), 'furnishing baseline for a room type that never generated');
    }
  }

  const bad = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    ok: bad === 0,
    structures,
    types: [...structureTypes].sort(),
    rooms,
    goreSites,
    roles: [...roles].sort(),
    bad,
    counts,
    coverage,
    furnish: furnishRows,
    failures
  };
}
