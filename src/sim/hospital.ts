import { circleRect, mulberry32, rectsOverlap } from '../core';
import { CELL } from './config';
import { FURNITURE_KINDS } from './furniture';
import { clearFloorLampSpot } from './lampSpot';
import { markTouchesArea } from './propFootprint';
import { placeRoomLabel, type LabelBlocker } from './labels';
import type {
  HospitalRoom, Lamp, WallMark, World, WorldLabel, WorldProp, WorldRect, WorldTrigger
} from './types';

/* ============================================================
   Mercy General — an enterable hospital interior.
   Every floor is its own world: four real levels joined by a
   stairwell you have to run and an elevator that answers a call.
   The street keeps the same seed, so the same town always has
   the same hospital on the same corner.
   ============================================================ */

export const HOSPITAL_W = 2000;
export const HOSPITAL_H = 1400;
export const FLOOR_COUNT = 4;
/** Street seeds are 32-bit, so hospital seeds sit above 2^32 and never collide. */
export const HOSPITAL_TAG = 0x100000000;
const BASE_LIMIT = 0x08000000;

export const FLOORS = [
  { name: 'PARKING GARAGE', short: 'B1' },
  { name: 'EMERGENCY DEPARTMENT', short: '1F' },
  { name: 'SURGERY & ICU', short: '2F' },
  { name: 'BIRTHING WARD', short: '3F' }
];

/** Clear landing below the stair flight where the player arrives. */
export const STAIRWELL_LANDING = { x: 54, y: 646, w: 196, h: 82 };
/** The hospital stair flight: wide treads, head landing and foot threshold. */
export const STAIRWELL_FLIGHT = { x: 64, y: 140, w: 176, h: 480 };
/** Interior stairwell floor between the west shell wall and the stair wall. */
export const STAIRWELL_BOUNDS = { x: 54, y: 70, w: 196, h: 1260 };
/** Open stairwell floor below the landing, kept clear for the B1 room name. */
export const STAIRWELL_LABEL_BOX = { x: 54, y: 734, w: 196, h: 64 };
/** Painted STAIRS word on the open floor above the flight head. */
export const STAIRWELL_PAINT = { x: 152, y: 128 };

/** Where the street door leaves you, and where it puts you back. */
export const LOBBY_SPAWN = { x: 1120, y: 1180 };
export const STREET_DOOR = { x: 2145, y: 2660 };
export const STAIRS_ARRIVAL = { x: 170, y: 700 };
export const ELEVATOR_ARRIVAL = { x: 1600, y: 740 };

/** The clear floor in front of a room's corridor door; furniture and room
    names stay out of this lane on every hospital floor. */
export function hospitalDoorLane(room: Pick<HospitalRoom, 'x' | 'y' | 'w' | 'h'>): LabelBlocker {
  const cx = room.x + room.w / 2;
  return room.y < 620
    ? { x: cx - 86, y: room.y + room.h - 140, w: 172, h: 162 }
    : { x: cx - 86, y: room.y, w: 172, h: 162 };
}

export function hospitalSeed(base: number, floor: number): number {
  const b = ((Math.floor(base) >>> 0) % BASE_LIMIT + BASE_LIMIT) % BASE_LIMIT;
  const f = Math.max(0, Math.min(FLOOR_COUNT - 1, Math.floor(floor)));
  return HOSPITAL_TAG + b * 8 + f;
}

export function isHospitalSeed(seed: number): boolean {
  return seed >= HOSPITAL_TAG && seed < HOSPITAL_TAG + BASE_LIMIT * 8;
}

export function decodeHospitalSeed(seed: number): { base: number; floor: number } {
  const n = Math.max(0, Math.floor(seed) - HOSPITAL_TAG);
  const floor = n % 8;
  return { floor: Math.min(floor, FLOOR_COUNT - 1), base: Math.floor(n / 8) };
}

type RoomKind =
  | 'lobby' | 'waiting' | 'er' | 'or' | 'icu' | 'ward' | 'birthing'
  | 'nursery' | 'nicu' | 'exam' | 'supply' | 'office' | 'xray'
  | 'pharmacy' | 'security' | 'recovery' | 'chapel' | 'parking'
  | 'laboratory' | 'morgue';

interface RoomSpec {
  name: string;
  kind: RoomKind;
}

const NORTH_X = [270, 680, 1090, 1500, 1910];
const SOUTH_X = [270, 610, 950, 1290, 1630, 1910];
const ROOM_TOP = 70;
const ROOM_TOP_H = 540;
const ROOM_BOTTOM = 850;
const ROOM_BOTTOM_H = 480;
const WALL = 22;
const LIFT_X = 1792;

/** Floor rectangle of the ward corridor between the north and south walls.
    It stops at the lift shaft so corridor light cannot wash the lift car. */
export const CORRIDOR_FLOOR = {
  x: NORTH_X[0],
  y: ROOM_TOP + ROOM_TOP_H + WALL,
  w: LIFT_X - NORTH_X[0],
  h: ROOM_BOTTOM - WALL - (ROOM_TOP + ROOM_TOP_H + WALL)
} as const;

const PLAN: Record<number, { n: RoomSpec[]; s: RoomSpec[] }> = {
  1: {
    n: [
      { name: 'RECEPTION', kind: 'lobby' },
      { name: 'WAITING ROOM', kind: 'waiting' },
      { name: 'TRIAGE', kind: 'er' },
      { name: 'SECURITY', kind: 'security' }
    ],
    s: [
      { name: 'ER BAY 1', kind: 'er' },
      { name: 'X-RAY', kind: 'xray' },
      { name: 'ENTRANCE', kind: 'lobby' },
      { name: 'PHARMACY', kind: 'pharmacy' },
      { name: 'CAFETERIA', kind: 'waiting' }
    ]
  },
  2: {
    n: [
      { name: 'OPERATING 1', kind: 'or' },
      { name: 'OPERATING 2', kind: 'or' },
      { name: 'INTENSIVE CARE', kind: 'icu' },
      { name: 'RECOVERY', kind: 'recovery' }
    ],
    s: [
      { name: 'WARD A', kind: 'ward' },
      { name: 'WARD B', kind: 'ward' },
      { name: 'LABORATORY', kind: 'laboratory' },
      { name: 'CT SCAN', kind: 'xray' },
      { name: 'MORGUE', kind: 'morgue' }
    ]
  },
  3: {
    n: [
      { name: 'BIRTHING 1', kind: 'birthing' },
      { name: 'BIRTHING 2', kind: 'birthing' },
      { name: 'NURSERY', kind: 'nursery' },
      { name: 'MATERNITY WARD', kind: 'ward' }
    ],
    s: [
      { name: 'NEONATAL ICU', kind: 'nicu' },
      { name: 'EXAM ROOM', kind: 'exam' },
      { name: 'WAITING ROOM', kind: 'waiting' },
      { name: 'SUPPLY', kind: 'supply' },
      { name: 'CHAPEL', kind: 'chapel' }
    ]
  }
};

/** Build one hospital floor as a plain world. No state, no DOM. */
export function genHospitalFloor(base: number, floor: number): World {
  const f = Math.max(0, Math.min(FLOOR_COUNT - 1, Math.floor(floor)));
  const meta = FLOORS[f];
  const seed = hospitalSeed(base, f);
  const rand = mulberry32(seed ^ 0x51ab3d);
  const rects: WorldRect[] = [];
  const lamps: Lamp[] = [];
  const labels: WorldLabel[] = [];
  const triggers: WorldTrigger[] = [];
  const rooms: HospitalRoom[] = [];
  const props: WorldProp[] = [];

  const add = (x: number, y: number, w: number, h: number, kind: WorldRect['kind'], pass = false, color?: string): void => {
    const r: WorldRect = { x, y, w, h, kind, tone: 0.5, detail: [], angle: 0, color };
    if (pass) r.pass = true;
    rects.push(r);
  };
  const wall = (x: number, y: number, w: number, h: number): void => add(x, y, w, h, 'wall');

  /* ---- shell ---- */
  // The west wall sits further out so the stairwell holds a wide flight
  // with floor and rails on both sides, never flush against the stair wall.
  wall(24, 40, HOSPITAL_W - 64, 30);
  wall(24, 40, 30, HOSPITAL_H - 80);
  wall(HOSPITAL_W - 70, 40, 30, HOSPITAL_H - 80);
  wall(24, HOSPITAL_H - 70, HOSPITAL_W - 64, 30);
  if (f === 1) {
    // the ambulance doors are shut: press E at them to step out to the street
    add(1080, HOSPITAL_H - 70, 120, 30, 'elevator');
    triggers.push({ kind: 'exit-hospital', x: 1074, y: 1262, w: 132, h: 62, label: 'EXIT TO THE STREET' });
    labels.push({ x: 1140, y: 1242, text: 'AMBULANCE EXIT', size: 13, color: 'rgba(255,210,150,0.5)' });
  }

  /* ---- stairwell, west end ---- */
  // 176px wide with a 10px floor strip and rail to the stair wall.
  add(STAIRWELL_FLIGHT.x, STAIRWELL_FLIGHT.y, STAIRWELL_FLIGHT.w, STAIRWELL_FLIGHT.h, 'stairs', true);
  wall(250, 118, 18, 502);
  labels.push({ x: STAIRWELL_PAINT.x, y: STAIRWELL_PAINT.y, text: 'STAIRS', size: 12 });
  triggers.push({ kind: 'stairs-up', x: 64, y: 86, w: 176, h: 58, label: 'STAIRS UP' });
  triggers.push({ kind: 'stairs-down', x: 64, y: 588, w: 176, h: 58, label: 'STAIRS DOWN' });
  // Shared clear-floor rule: the tube sits on the open strip above the head
  // of the flight, sideways from the arrival, never on treads or the landing.
  const lampSpot = clearFloorLampSpot({
    room: {
      x: STAIRWELL_FLIGHT.x - 10, y: STAIRWELL_FLIGHT.y - 40,
      w: STAIRWELL_FLIGHT.w + 20, h: 40
    },
    prefer: { x: STAIRWELL_FLIGHT.x + 28, y: STAIRWELL_FLIGHT.y - 20 },
    stair: STAIRWELL_FLIGHT,
    avoid: [{ x: STAIRWELL_PAINT.x, y: STAIRWELL_PAINT.y, r: 42 }],
    edge: 12, stairPad: 0
  });
  lamps.push({ x: lampSpot.x, y: lampSpot.y, broken: rand() < 0.4, seed: rand(), kind: 'ceiling' });

  /* ---- elevator, east end ---- */
  add(LIFT_X, 672, 136, 136, 'elevator');
  add(1758, 690, 16, 110, 'wall', true); // the call panel is wall decor, not a blocker
  wall(LIFT_X, 650, 136, 20);
  triggers.push({ kind: 'elevator-up', x: 1664, y: 688, w: 48, h: 124, label: 'ELEVATOR' });
  triggers.push({ kind: 'elevator-down', x: 1712, y: 688, w: 48, h: 124, label: 'ELEVATOR' });
  labels.push({ x: 1690, y: 666, text: 'ELEVATOR', size: 11 });
  labels.push({ x: 1688, y: 706, text: '▲', size: 16 });
  labels.push({ x: 1736, y: 706, text: '▼', size: 16 });
  lamps.push({ x: 1750, y: 640, broken: rand() < 0.35, seed: rand(), kind: 'ceiling' });

  const furnish = (room: HospitalRoom, kind: RoomKind, top: boolean): void => {
    const x = room.x;
    const y = room.y;
    const w = room.w;
    const h = room.h;
    const far = top ? y + 30 : y + h - 74;
    const bed = (bx: number, by: number): void => add(bx, by, 92, 44, 'bed');
    const crib = (bx: number, by: number): void => add(bx, by, 46, 30, 'crib');
    const desk = (bx: number, by: number, dw = 120, dh = 44): void => add(bx, by, dw, dh, 'desk');
    const table = (bx: number, by: number, tw = 200, th = 90): void => add(bx, by, tw, th, 'table');

    switch (kind) {
      case 'ward':
      case 'birthing':
      case 'icu':
      case 'recovery': {
        // A real bay: bed, nightstand, drip stand, visitor chair, patient
        // monitor and a privacy curtain on its own track. The curtain is
        // decor (pass) so it never narrows the horde's path.
        const n = Math.max(1, Math.min(3, Math.floor((w - 40) / 138)));
        for (let i = 0; i < n; i++) {
          const bx = x + 24 + i * 138;
          bed(bx, far);
          add(bx, far + (top ? 48 : -26), 26, 22, 'cabinet');
          add(bx + 96, far + 12, 14, 14, 'iv');
          add(bx + 96, far + 34, 20, 20, 'chair');
          add(bx + 30, far + (top ? -16 : 48), 18, 12, 'monitor');
          add(bx + 124, far - 6, 8, 56, 'curtain', true);
        }
        add(x + w - 46, y + 30, 30, 70, 'locker');
        break;
      }
      case 'er': {
        bed(x + 28, far);
        bed(x + 154, far);
        // keep the trolley and chair inside a narrow ER bay: the old x+292
        // gurney crossed the divider in the 326px south rooms and was removed
        add(x + w - 78, far + 4, 66, 34, 'gurney');
        add(x + 124, far + 10, 14, 14, 'iv');
        add(x + 6, far + 12, 20, 20, 'chair');
        // the work desk sits on the side wall, clear of the corridor lane
        desk(x + w - 66, y + h / 2 - 15, 54, 30);
        add(x + 16, top ? y + h - 40 : y + 20, 30, 24, 'cabinet');
        // one monitor per bed and a curtain between the bays
        add(x + 30, far + (top ? -16 : 48), 18, 12, 'monitor');
        add(x + 156, far + (top ? -16 : 48), 18, 12, 'monitor');
        add(x + 140, far - 6, 8, 56, 'curtain', true);
        add(x + 16, top ? y + h - 72 : y + 52, 16, 16, 'bin');
        break;
      }
      case 'or': {
        table(x + w / 2 - 100, y + h / 2 - 50);
        add(x + 34, far, 66, 34, 'gurney');
        add(x + w - 104, far, 66, 34, 'gurney');
        desk(x + w / 2 - 55, top ? y + 26 : y + h - 68, 110, 38);
        add(x + 26, y + h / 2 - 40, 26, 20, 'sink');
        add(x + w - 58, y + h / 2 - 50, 34, 24, 'cabinet');
        // anaesthetic monitor, instrument cupboard, stool and a waste bin
        add(x + 26, y + h / 2 + 30, 18, 14, 'monitor');
        add(x + w - 58, y + h / 2 + 10, 34, 24, 'cabinet');
        add(x + w - 56, y + h / 2 + 50, 18, 18, 'chair');
        add(x + 16, top ? y + h - 40 : y + 20, 16, 16, 'bin');
        break;
      }
      case 'nursery': {
        for (let row = 0; row < 2; row++) {
          for (let col = 0; col < 3; col++) {
            if (w < 380 && col === 2) continue;
            crib(x + 34 + col * 100, y + h / 2 - 60 + row * 78);
          }
        }
        // the nurse's station and changing corner, clear of the door lane
        desk(x + w - 62, y + h / 2 - 15, 52, 30);
        add(x + w - 44, y + h / 2 + 20, 18, 18, 'chair');
        add(x + 16, top ? y + h - 40 : y + 20, 28, 24, 'cabinet');
        add(x + 16, top ? y + h - 72 : y + 52, 22, 22, 'sink');
        break;
      }
      case 'nicu': {
        // four incubators in the half away from the corridor door, plus the
        // nurse's station, chair, cabinet and sink on the side walls: the
        // old top row sat in the door lane and was removed
        const row = top ? y + 40 : y + h - 190;
        for (let r = 0; r < 2; r++) {
          for (let col = 0; col < 2; col++) crib(x + 30 + col * 96, row + r * 80);
        }
        desk(x + w - 62, y + h / 2 - 15, 52, 30);
        add(x + w - 44, y + h / 2 + 18, 18, 18, 'chair');
        add(x + 16, top ? y + h - 40 : y + 20, 28, 24, 'cabinet');
        add(x + w - 64, y + h - 40, 26, 20, 'sink');
        break;
      }
      case 'exam': {
        // exam table, stool, work counter with a sink, supply cabinet,
        // patient monitor and a waste bin: the room a real exam needs
        add(x + 30, far, 66, 34, 'gurney');
        const sideY = top ? y + 30 : y + h - 130;
        add(x + w - 64, sideY, 54, 20, 'counter');
        add(x + w - 64, sideY + 26, 26, 20, 'sink');
        add(x + w - 64, sideY + 52, 40, 24, 'cabinet');
        add(x + 30, far + (top ? -16 : 48), 18, 12, 'monitor');
        add(x + 16, top ? y + h - 40 : y + 20, 16, 16, 'bin');
        add(x + w - 44, y + h / 2 + 24, 18, 18, 'chair');
        break;
      }
      case 'supply':
      case 'pharmacy':
      case 'laboratory': {
        for (let i = 0; i < 3; i++) desk(x + 26 + i * 74, y + 24, 26, 120);
        if (kind === 'laboratory') table(x + w - 220, y + h / 2 - 45, 180, 90);
        for (let i = 0; i < 2; i++) desk(x + 26 + i * 74, y + h - 150, 26, 120);
        // storage wall: shelving, a cabinet and a sink, all off the door lane
        add(x + w - 64, y + 30, 54, 20, 'shelf');
        add(x + w - 64, y + 56, 54, 20, 'shelf');
        add(x + w - 64, y + 82, 40, 24, 'cabinet');
        add(x + w - 64, y + h - 60, 26, 20, 'sink');
        add(x + w - 56, y + h / 2 + 30, 18, 18, 'chair');
        if (kind === 'pharmacy') add(x + w - 64, y + 112, 40, 28, 'fridge');
        if (kind === 'supply') {
          add(x + w - 64, y + 112, 26, 26, 'crate');
          add(x + w - 32, y + 112, 22, 44, 'locker');
        }
        break;
      }
      case 'morgue': {
        // cold drawers along the far wall and one trolley left out
        for (let i = 0; i < 3; i++) add(x + 22 + i * 64, far, 52, 40, 'crib');
        add(x + w / 2 - 34, y + h / 2 - 18, 68, 36, 'gurney');
        desk(x + w - 60, y + h / 2 - 46, 26, 92);
        add(x + w - 96, y + 30, 30, 70, 'locker');
        add(x + 16, y + 30, 26, 20, 'sink');
        add(x + w - 64, y + h - 44, 54, 20, 'shelf');
        add(x + w - 56, y + 180, 18, 18, 'chair');
        break;
      }
      case 'office': {
        desk(x + 30, y + 34);
        desk(x + 30, y + h - 80);
        desk(x + w - 60, y + h / 2 - 60, 26, 120);
        add(x + 50, y + 82, 20, 20, 'chair');
        add(x + 50, y + h - 32, 20, 20, 'chair');
        add(x + w - 52, y + 24, 22, 22, 'plant');
        break;
      }
      case 'security': {
        // a real guard room: two desks, a monitor bank, lockers, the key
        // cabinet, a coffee counter and a bin. The second desk sits off the
        // centre door lane so the corridor stays open.
        desk(x + 30, y + 34);
        desk(x + 16, y + h - 80, 90, 44);
        desk(x + w - 60, y + h / 2 - 20, 26, 120);
        add(x + 50, y + 82, 20, 20, 'chair');
        add(x + 30, y + h - 32, 20, 20, 'chair');
        add(x + 160, y + 34, 18, 14, 'monitor');
        add(x + 184, y + 34, 18, 14, 'monitor');
        add(x + w - 46, y + 30, 30, 70, 'locker');
        add(x + w - 46, y + 110, 30, 70, 'locker');
        add(x + w - 52, y + 190, 40, 24, 'cabinet');
        add(x + w - 64, y + h - 60, 54, 20, 'counter');
        add(x + 10, y + h - 24, 16, 16, 'bin');
        break;
      }
      case 'waiting': {
        // three benches stacked on the wall away from the door, not in the
        // 172px centre lane the old layout put them under, plus the low
        // tables, plant and bins a real waiting room keeps out
        const benchY = top ? y + 36 : y + h - 70;
        const step = top ? 38 : -38;
        for (let i = 0; i < 3; i++) add(x + 20, benchY + i * step, 120, 30, 'bench');
        add(x + w - 100, benchY + (top ? 10 : -32), 56, 26, 'table');
        add(x + w - 100, benchY + (top ? 48 : -70), 56, 26, 'table');
        desk(x + w - 60, y + h / 2 - 46, 26, 92);
        add(x + 16, top ? y + 150 : y + h - 40, 22, 22, 'plant');
        add(x + w - 120, y + 30, 36, 14, 'tv');
        add(x + 44, top ? y + 30 : y + h - 40, 16, 16, 'bin');
        add(x + w - 30, top ? y + h - 40 : y + 30, 16, 16, 'bin');
        break;
      }
      case 'lobby': {
        if (top) {
          // reception: counter on the far wall, clear of the corridor door
          desk(x + 26, y + 26, Math.min(260, w - 100), 44);
          desk(x + w - 56, y + h - 130, 26, 92);
          desk(x + w - 190, y + h - 70, 150, 32);
        } else {
          // entrance hall: leave the lane from the corridor door to the
          // ambulance doors empty, or the way in is the way out
          desk(x + 22, y + 40, 26, 120);
          desk(x + 22, y + h - 170, 26, 120);
          desk(x + w - 48, y + 60, 26, 110);
        }
        // a seating row, a plant, a wall screen, a cabinet and bins
        add(x + 16, y + h / 2 - 11, 62, 22, 'bench');
        add(x + 16, y + h / 2 + 20, 62, 22, 'bench');
        add(x + w - 78, y + h / 2 + 20, 62, 22, 'bench');
        add(x + 16, top ? y + 80 : y + h - 44, 22, 22, 'plant');
        add(x + 10, y + h / 2 - 32, 36, 14, 'tv');
        add(top ? x + 16 : x + w - 64, y + h - 44, 40, 24, 'cabinet');
        add(x + w - 30, y + 30, 16, 16, 'bin');
        add(x + 44, top ? y + 30 : y + h - 40, 16, 16, 'bin');
        break;
      }
      case 'xray': {
        // the gantry in the middle, the table beside it, the console and
        // lead screen on the side wall, cabinets and a bin on the other
        add(x + w / 2 - 48, y + h / 2 - 48, 96, 96, 'scanner');
        add(x + 8, y + h / 2 - 22, 70, 44, 'table');
        desk(x + w - 62, y + h / 2 - 15, 52, 30);
        add(x + w - 70, y + h / 2 + 34, 40, 14, 'screen');
        add(x + w - 56, y + h / 2 + 56, 18, 18, 'chair');
        add(x + 16, top ? y + 30 : y + h - 50, 40, 24, 'cabinet');
        add(x + 16, top ? y + 60 : y + h - 80, 40, 24, 'cabinet');
        add(x + 8, top ? y + h - 40 : y + 20, 34, 20, 'shelf');
        add(x + w - 30, top ? y + 30 : y + h - 40, 16, 16, 'bin');
        break;
      }
      case 'chapel': {
        // two rows of pews in the half away from the door, with a centre aisle
        const pewY = top ? y + 170 : y + h - 260;
        const pewW = Math.min(110, (w - 30) / 2);
        for (let row = 0; row < 2; row++) {
          for (let col = 0; col < 2; col++) {
            add(x + 10 + col * (pewW + 10), pewY + row * 38, pewW, 26, 'bench');
          }
        }
        // altar at the far end and a vestry cupboard on each side wall
        table(x + w / 2 - 50, top ? y + 30 : y + h - 100, 100, 44);
        add(x + 10, y + 30, 30, 24, 'cabinet');
        add(x + w - 40, y + 30, 30, 24, 'cabinet');
        add(x + 10, y + h - 70, 22, 22, 'plant');
        break;
      }
      default:
        break;
    }
  };

  /** Never let a bed or counter sit in the 160px doorway lane: a sealed door
      breaks the horde's pathfinding into that room. */
  const clearDoorLane = (room: HospitalRoom): void => {
    const lane = hospitalDoorLane(room);
    for (let i = rects.length - 1; i >= 0; i--) {
      const r = rects[i];
      if (r.kind === 'wall' || r.kind === 'pillar' || r.kind === 'car' ||
        r.kind === 'elevator' || r.kind === 'stairs') continue;
      if (r.x < lane.x + lane.w && r.x + r.w > lane.x &&
        r.y < lane.y + lane.h && r.y + r.h > lane.y) {
        rects.splice(i, 1);
      }
    }
  };

  if (f === 0) {
    /* ---- open parking deck: pillars, bays, dead cars ---- */
    const room: HospitalRoom = { name: 'PARKING GARAGE', kind: 'parking', x: 300, y: 70, w: 1610, h: 1240 };
    rooms.push(room);
    labels.push({ x: 1090, y: 620, text: 'PARKING  B1', size: 30, color: 'rgba(190,206,204,0.2)' });
    labels.push({ x: 1090, y: 648, text: 'NO EXIT  ·  CARS ONLY', size: 12 });
    for (const px of [420, 720, 1020, 1320, 1620]) {
      for (const py of [300, 560, 900, 1160]) {
        add(px, py, 44, 44, 'pillar', false);
        labels.push({ x: px + 22, y: py + 30, text: 'B' + (1 + Math.floor((py - 260) / 220)), size: 9 });
      }
    }
    const carColors = ['#56616b', '#6b5344', '#445a4c', '#5a4a60', '#6a6553', '#4c4048'];
    for (const row of [200, 360, 520, 880, 1040, 1200]) {
      for (let i = 0; i < 6; i++) {
        const cx = 330 + i * 210;
        if (row === 520 && i < 2) continue;      // keep the stair run clear
        if (row > 600 && i > 3) continue;        // keep the elevator clear
        if (rand() < 0.28) continue;             // empty bays
        const flip = rand() < 0.5;
        add(cx, row, flip ? 78 : 36, flip ? 36 : 78, 'car', false, carColors[Math.floor(rand() * carColors.length)]);
      }
    }
    // the maintenance corner and the wait by the lift: a bench, a bin, a
    // crate and a shelf, the things a garage actually keeps on the deck
    add(320, 640, 62, 22, 'bench');
    add(320, 670, 16, 16, 'bin');
    add(350, 670, 26, 26, 'crate');
    add(320, 700, 52, 20, 'shelf');
    add(1700, 840, 62, 22, 'bench');
    add(1770, 840, 16, 16, 'bin');
    for (const lx of [360, 700, 1040, 1380, 1760]) {
      for (const ly of [210, 520, 930, 1230]) {
        if (rand() < 0.22) continue;
        lamps.push({ x: lx, y: ly, broken: rand() < 0.55, seed: rand(), kind: 'ceiling' });
      }
    }
    const landing = placeRoomLabel('STAIRWELL', 12, STAIRWELL_LABEL_BOX, [],
      { prefer: 'top-center', margin: 8 });
    labels.push({ x: landing.x, y: landing.y, text: 'STAIRWELL', size: 12 });
    labels.push({ x: 1750, y: 640, text: 'LIFT', size: 12 });
  } else {
    const plan = PLAN[f];
    const northDoors: number[] = [];
    const southDoors: number[] = [];

    for (let i = 0; i < 4; i++) {
      const x0 = NORTH_X[i] + (i === 0 ? 0 : 14);
      const x1 = NORTH_X[i + 1] - (i === 3 ? 0 : 14);
      const room: HospitalRoom = {
        name: plan.n[i].name, kind: plan.n[i].kind,
        x: x0, y: ROOM_TOP, w: x1 - x0, h: ROOM_TOP_H
      };
      rooms.push(room);
      northDoors.push(x0 + room.w / 2);
      lamps.push({
        x: x0 + room.w / 2, y: room.y + room.h / 2,
        broken: rand() < 0.34, seed: rand(), kind: 'ceiling'
      });
      furnish(room, plan.n[i].kind, true);
      clearDoorLane(room);
    }

    for (let i = 0; i < 5; i++) {
      const x0 = SOUTH_X[i] + (i === 0 ? 0 : 14);
      const x1 = SOUTH_X[i + 1] - (i === 4 ? 0 : 14);
      const room: HospitalRoom = {
        name: plan.s[i].name, kind: plan.s[i].kind,
        x: x0, y: ROOM_BOTTOM, w: x1 - x0, h: ROOM_BOTTOM_H
      };
      rooms.push(room);
      southDoors.push(x0 + room.w / 2);
      lamps.push({
        x: x0 + room.w / 2, y: room.y + room.h / 2,
        broken: rand() < 0.38, seed: rand(), kind: 'ceiling'
      });
      furnish(room, plan.s[i].kind, false);
      clearDoorLane(room);
    }

    // room dividers
    for (const x of NORTH_X.slice(1, 4)) wall(x - WALL / 2, ROOM_TOP, WALL, ROOM_TOP_H);
    for (const x of SOUTH_X.slice(1, 5)) wall(x - WALL / 2, ROOM_BOTTOM, WALL, ROOM_BOTTOM_H);

    // corridor walls with a doorway into every room
    const runWall = (y: number, x0: number, x1: number, doors: number[]): void => {
      let cur = x0;
      for (const c of [...doors].sort((a, b) => a - b)) {
        // wide twin doors leave whole pathfinding cells free after inflation
        const a = c - 80;
        const b = c + 80;
        if (a > cur) wall(cur, y, a - cur, WALL);
        cur = b;
      }
      if (cur < x1) wall(cur, y, x1 - cur, WALL);
    };
    runWall(610, 270, 1930, northDoors);
    runWall(828, 270, 1930, southDoors);

    // Room names are painted on clear floor inside each room, never over a
    // bed, gurney or sink where the letters disappear into the furniture.
    for (const room of rooms) {
      const size = room.y < 700 ? 15 : 14;
      const blockers: LabelBlocker[] = rects.filter((q) =>
        FURNITURE_KINDS.has(q.kind) &&
        q.x < room.x + room.w && q.x + q.w > room.x &&
        q.y < room.y + room.h && q.y + q.h > room.y);
      blockers.push({ ...hospitalDoorLane(room), kind: 'door' });
      const spot = placeRoomLabel(room.name, size, room, blockers,
        { prefer: 'top-center', margin: 10, gap: 4 });
      labels.push({ x: spot.x, y: spot.y, text: room.name, size });
    }

    /* Corridor ceiling tubes: this is the floor's lit spine. A skip or a run
       of dead tubes left the 2F stair end dark, so keep a fixture in every
       bay, keep the stair and lift ends working, and allow one dead bay at a
       time in the middle. The corridor still reads damaged, never unlit. */
    let deadBay = false;
    for (let x = 380; x < 1850; x += 240) {
      const endBay = x <= 620 || x >= 1580;
      const broken = !endBay && (deadBay = !deadBay);
      lamps.push({ x, y: 730, broken, seed: rand(), kind: 'ceiling' });
    }
    labels.push({
      x: 1090, y: 700, text: `MERCY GENERAL · ${meta.short}`,
      size: 18, color: 'rgba(206,222,218,0.24)'
    });
    labels.push({ x: 1090, y: 780, text: meta.name, size: 12, color: 'rgba(206,222,218,0.16)' });

    /* The corridor was the retreat, not just the place the blood ran to.
       A patient fell by the stairs, another by the lift, and their belongings
       stayed where they dropped. */
    props.push({ x: 620, y: 790, kind: 'body', seed: rand(), angle: Math.PI * 0.5 });
    props.push({ x: 1430, y: 792, kind: 'crawler', seed: rand(), angle: Math.PI * 0.5 });
    props.push({ x: 1090, y: 684, kind: 'wheelchair', seed: rand(), angle: 0.38 });
    props.push({ x: 1510, y: 674, kind: 'suitcase', seed: rand(), angle: -0.42 });
    props.push({ x: 820, y: 688, kind: 'papers', seed: rand(), angle: 1.1 });
    props.push({ x: 1660, y: 792, kind: 'debris', seed: rand(), angle: 0.72 });
  }

  /* ---- the people who did not get out: bodies, bags and dropped belongings ---- */
  const propSpot = (room: HospitalRoom, pad: number): { x: number; y: number } | null => {
    for (let i = 0; i < 24; i++) {
      const x = room.x + pad + rand() * Math.max(4, room.w - pad * 2);
      const y = room.y + pad + rand() * Math.max(4, room.h - pad * 2);
      if (rects.some((q) => circleRect(x, y, 9, q.x, q.y, q.w, q.h))) continue;
      return { x, y };
    }
    return null;
  };
  const ROOM_GORE: WorldProp['kind'][] = ['body', 'crawler', 'bones', 'guts', 'bodybag'];
  const ROOM_JUNK: WorldProp['kind'][] = ['papers', 'debris', 'suitcase', 'cart', 'wheelchair'];
  // Only the rooms where the floor was actually lost carry bodies and blood.
  // A clean ward keeps its furniture and clutter, not a body in every bed.
  const goreRooms = new Set<number>();
  const goreSalt = Math.abs(Math.floor(seed * 0.37 + f * 19));
  for (let i = 0; i < rooms.length; i++) {
    if ((goreSalt + i * 11) % 5 < 2) goreRooms.add(i);
  }
  goreRooms.add(goreSalt % Math.max(1, rooms.length));
  if (f === 0) goreRooms.add(0);
  for (const [roomIndex, room] of rooms.entries()) {
    const count = goreRooms.has(roomIndex)
      ? (room.kind === 'parking' ? 4 : 1 + (rand() < 0.45 ? 1 : 0))
      : 0;
    for (let i = 0; i < count; i++) {
      const spot = propSpot(room, 40);
      if (!spot) continue;
      const kind = ROOM_GORE[Math.floor(rand() * ROOM_GORE.length)];
      props.push({ x: spot.x, y: spot.y, kind, seed: rand(), angle: rand() * Math.PI * 2 });
    }
    if (rand() < 0.72) {
      const spot = propSpot(room, 32);
      if (spot) props.push({
        x: spot.x, y: spot.y, kind: ROOM_JUNK[Math.floor(rand() * ROOM_JUNK.length)],
        seed: rand(), angle: rand() * Math.PI * 2
      });
    }
  }

  /* ---- one piece of furniture per spot ----
     The room plans are hand-written, so a late chair or drip stand can land
     inside a bed. Drop the later piece instead of leaving two solids in one
     place: the room still reads, and the horde gets its floor back. */
  for (let i = rects.length - 1; i >= 0; i--) {
    const r = rects[i];
    if (!FURNITURE_KINDS.has(r.kind)) continue;
    for (let j = 0; j < rects.length; j++) {
      if (i === j) continue;
      const q = rects[j];
      if (q.pass) continue;
      if (!rectsOverlap(r.x, r.y, r.w, r.h, q.x, q.y, q.w, q.h)) continue;
      rects.splice(i, 1);
      break;
    }
  }

  /* ---- solid grid ---- */
  const cols = Math.ceil(HOSPITAL_W / CELL);
  const rows = Math.ceil(HOSPITAL_H / CELL);
  const solid = new Uint8Array(cols * rows);
  const mark = (x: number, y: number, w: number, h: number, inflate: number): void => {
    const x0 = Math.max(0, Math.floor((x - inflate) / CELL));
    const x1 = Math.min(cols - 1, Math.floor((x + w + inflate) / CELL));
    const y0 = Math.max(0, Math.floor((y - inflate) / CELL));
    const y1 = Math.min(rows - 1, Math.floor((y + h + inflate) / CELL));
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) solid[cy * cols + cx] = 1;
  };
  for (const r of rects) {
    if (r.pass) continue;
    // tight inflation on purpose: a bed may not eat the only free floor cell
    const pad = r.kind === 'wall' ? 6
      : r.kind === 'car' ? 26
      : r.kind === 'pillar' ? 10
      : r.kind === 'elevator' ? 0
      : 2;
    mark(r.x, r.y, r.w, r.h, pad);
  }

  return {
    seed, w: HOSPITAL_W, h: HOSPITAL_H,
    rects, circles: [], lamps,
    roadsH: [], roadsV: [],
    style: 'hospital',
    hospital: { base, floor: f, name: meta.name, short: meta.short, rooms },
    wallMarks: seedWallMarks(rects, rand, f === 0),
    labels, triggers, props,
    cell: CELL, cols, rows, solid
  };
}

/** True when the mark's origin lies on one of the four faces of a wall or pillar. */
export function wallMarkOnRect(m: WallMark, r: WorldRect): boolean {
  const onH = (Math.abs(m.y - r.y) < 0.01 || Math.abs(m.y - (r.y + r.h)) < 0.01) &&
    m.x >= r.x - 0.01 && m.x <= r.x + r.w + 0.01;
  const onV = (Math.abs(m.x - r.x) < 0.01 || Math.abs(m.x - (r.x + r.w)) < 0.01) &&
    m.y >= r.y - 0.01 && m.y <= r.y + r.h + 0.01;
  return onH || onV;
}

/** The point just off the open face of a wall mark; the test uses the same rule. */
export function wallMarkOpenPoint(m: WallMark): { x: number; y: number } {
  // the fingers point into the wall; the open side is the opposite of that
  return { x: m.x - Math.sin(m.face) * 16, y: m.y + Math.cos(m.face) * 16 };
}

/** True when the mark sits on a corridor wall face, at the walker's eye line. */
export function wallMarkOnCorridor(m: WallMark): boolean {
  const horizontal = Math.abs(m.face) < 0.01 || Math.abs(Math.abs(m.face) - Math.PI) < 0.01;
  return horizontal && (Math.abs(m.y - (ROOM_TOP + ROOM_TOP_H + WALL)) < 0.01 ||
    Math.abs(m.y - (ROOM_BOTTOM - WALL)) < 0.01);
}

/** Blood left at eye level: hands and long drags on the walls around the rooms.
    The garage has few walls, so its pillars carry hands in the open bays too. */
function seedWallMarks(rects: WorldRect[], rand: () => number, garage: boolean): WallMark[] {
  const out: WallMark[] = [];
  const corridor = (ROOM_TOP + ROOM_TOP_H + ROOM_BOTTOM) / 2;
  const walls = rects.filter((r) => r.kind === 'wall' && !r.pass && Math.max(r.w, r.h) >= 84);
  const pillars = garage ? rects.filter((r) => r.kind === 'pillar' && !r.pass) : [];
  // a mark needs clear floor in front of it: no wall, bed, car or lift car in the way
  const solids = rects.filter((r) => !r.pass);
  const clearOpen = (x: number, y: number): boolean =>
    !solids.some((r) => x >= r.x - 2 && x <= r.x + r.w + 2 && y >= r.y - 2 && y <= r.y + r.h + 2);

  // The stair flight and its walkable landing stay clear of wall marks too;
  // reject a candidate during placement so the top-up loops still hit the
  // required mark, palm and drag counts on other valid faces.
  const stairAreas = [STAIRWELL_FLIGHT, STAIRWELL_LANDING];
  const markClear = (m: WallMark): boolean =>
    !stairAreas.some((s) => markTouchesArea(m, s));

  /** The open side a walker sees; the fingers point from it into the wall. */
  const faceOf = (r: WorldRect): { face: number; along: number } => {
    const horiz = r.w >= r.h;
    if (horiz) {
      if (r.y <= 41) return { face: 0, along: 0 };              // shell top: the inside is below
      if (r.y + r.h >= HOSPITAL_H - 41) return { face: Math.PI, along: 0 };
      const below = r.y + r.h / 2 < corridor;                    // corridor walls face the walk
      return { face: below ? 0 : Math.PI, along: 0 };
    }
    if (r.x <= 41) return { face: -Math.PI / 2, along: Math.PI / 2 }; // shell west: inside right
    if (r.x + r.w >= HOSPITAL_W - 41) return { face: Math.PI / 2, along: Math.PI / 2 };
    if (rand() < 0.5) return { face: Math.PI / 2, along: Math.PI / 2 };
    return { face: -Math.PI / 2, along: Math.PI / 2 };
  };

  /** A hand on one of the four faces of a parking pillar, wherever the floor is clear. */
  const addPillar = (r: WorldRect): boolean => {
    const size = 20 + rand() * 9;
    const alpha = 0.74 + rand() * 0.18;
    const start = Math.floor(rand() * 4);
    for (let i = 0; i < 4; i++) {
      const face = (start + i) % 4;
      const along = face % 2 === 0 ? 0 : Math.PI / 2;
      const t = 0.25 + rand() * 0.5;
      const mark: WallMark = face === 0
        ? { x: r.x + r.w * t, y: r.y + r.h, face: 0, along, kind: 'hand', size, alpha }
        : face === 1
          ? { x: r.x + r.w * t, y: r.y, face: Math.PI, along, kind: 'hand', size, alpha }
          : face === 2
            ? { x: r.x, y: r.y + r.h * t, face: Math.PI / 2, along, kind: 'hand', size, alpha }
            : { x: r.x + r.w, y: r.y + r.h * t, face: -Math.PI / 2, along, kind: 'hand', size, alpha };
      const open = wallMarkOpenPoint(mark);
      if (!clearOpen(open.x, open.y)) continue;
      if (!markClear(mark)) continue;
      out.push(mark);
      return true;
    }
    return false;
  };

  const add = (r: WorldRect, kind: WallMark['kind'], t: number): boolean => {
    const f = faceOf(r);
    const horiz = f.along === 0;
    const len = horiz ? r.w : r.h;
    if (len < 64) return false;
    const size = kind === 'hand'
      ? (garage ? 20 + rand() * 9 : 15 + rand() * 6)
      : Math.min((garage ? 58 : 40) + rand() * 68, len * 0.72);
    const half = kind === 'hand' ? size : size / 2;
    const pMin = Math.min(len / 2, half + 6);
    const p = Math.min(len - pMin, Math.max(pMin, len * (0.2 + t * 0.6)));
    const x = horiz ? r.x + p : (f.face === Math.PI / 2 ? r.x : r.x + r.w);
    const y = horiz ? (f.face === 0 ? r.y + r.h : r.y) : r.y + p;
    const mark: WallMark = {
      x, y, face: f.face, along: f.along, kind, size,
      alpha: (garage ? 0.72 : 0.56) + rand() * (garage ? 0.2 : 0.24)
    };
    const open = wallMarkOpenPoint(mark);
    if (!clearOpen(open.x, open.y)) return false;
    if (!markClear(mark)) return false;
    out.push(mark);
    return true;
  };

  // the corridor walls first: these hands sit at the walker's eye line
  const corridorWalls = walls.filter((r) => r.w >= r.h && r.y > 560 && r.y < 900);
  for (const r of corridorWalls) {
    if (out.length >= 15) break;
    const n = r.w > 260 ? (rand() < 0.72 ? 2 : 1) : (rand() < 0.8 ? 1 : 0);
    for (let i = 0; i < n && out.length < 17; i++) {
      add(r, rand() < 0.62 ? 'hand' : 'drag', rand());
    }
  }
  // room dividers, the stair wall and the shell's inner faces: a few at the sides
  for (const r of walls) {
    if (out.length >= 17) break;
    if (corridorWalls.includes(r)) continue;
    if (rand() > 0.55) continue;
    add(r, rand() < 0.55 ? 'hand' : 'drag', rand());
  }
  if (garage) {
    // open parking: palms on the pillars read at eye level from every lane
    const order = pillars.slice();
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
    let palms = 0;
    for (const r of order) {
      if (palms >= 6) break;
      // a skipped pillar only shortens the list; the loop still finds six
      if (rand() < 0.2) continue;
      if (addPillar(r)) palms++;
    }
    // two long drags along the empty shell walls: one is not a pattern
    let drags = out.filter((m) => m.kind === 'drag').length;
    for (let i = 0; drags < 2 && i < walls.length; i++) {
      if (add(walls[i], 'drag', 0.2 + i * 0.17)) drags++;
    }
    // fill the open deck to eight marks, even when a car blocks a pillar face
    for (const r of pillars) {
      if (out.length >= 8) break;
      addPillar(r);
    }
  }
  // the walk itself must carry blood on every floor with a corridor
  if (!out.some(wallMarkOnCorridor)) {
    for (const r of corridorWalls) {
      if (add(r, rand() < 0.5 ? 'hand' : 'drag', 0.5)) break;
    }
  }
  // every floor keeps both marks, even when the rolls come up short
  if (!out.some((m) => m.kind === 'hand')) {
    for (const r of [...corridorWalls, ...walls]) if (add(r, 'hand', 0.45)) break;
  }
  if (!out.some((m) => m.kind === 'drag')) {
    for (const r of [...corridorWalls, ...walls]) if (add(r, 'drag', 0.55)) break;
  }
  // the garage carries eight marks; every other floor keeps four
  const minMarks = garage ? 8 : 4;
  for (const r of [...corridorWalls, ...walls]) {
    if (out.length >= minMarks) break;
    add(r, rand() < 0.5 ? 'hand' : 'drag', rand());
  }
  return out;
}
