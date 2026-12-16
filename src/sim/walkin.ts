/* ============================================================
   walk-in upper floors

   A two-storey building has a real second floor: its own walls,
   rooms, furniture, blood and a stair landing. It is a separate
   world, like a hospital floor, so the camera and collisions never
   mix the two levels. The stairs are an E-use trigger on the street
   floor and on the upper floor.

   The floor is generated from the same building type and the same
   room/furniture rules as the street floor. A stock room upstairs
   is a stock room, not a corridor with four boxes in it.
   ============================================================ */

import { mulberry32, rectsOverlap } from '../core';
import { CELL } from './config';
import { FURNITURE_KINDS } from './furniture';
import { clearFloorLampSpot, type SpotRect } from './lampSpot';
import { labelMetrics } from './labels';
import { relocatePropClearOfFlights } from './propFootprint';
import type {
  HospitalRoom, World, WorldProp, WorldRect, WorldTrigger
} from './types';
import { carveBuildingInteriors, type BuildingType, type RoomStyle } from './buildings';
import { genWorld } from './world';

export const WALKIN_TAG = 0x200000000;
const BASE_LIMIT = 0x100000000;
const ID_LIMIT = 128;

/** The second floor of each trade. The first style is the stair landing. */
export const UPPER_PLAN: Record<BuildingType, RoomStyle[]> = {
  house: ['stairwell', 'bedroom', 'bedroom', 'bath', 'office', 'storage'],
  shop: ['stairwell', 'stock', 'break', 'office', 'bath'],
  office: ['stairwell', 'office', 'meeting', 'break', 'storage', 'bath'],
  clinic: ['stairwell', 'exam', 'exam', 'treatment', 'office', 'bath'],
  diner: ['stairwell', 'stock', 'office', 'break', 'bath'],
  warehouse: ['stairwell', 'storage', 'office', 'break', 'bath', 'stock']
};

const NAMES: Record<BuildingType, string> = {
  house: 'HOUSE', shop: 'SHOP', office: 'OFFICE BLOCK',
  clinic: 'CLINIC', diner: 'DINER', warehouse: 'WAREHOUSE'
};

export function walkinSeed(base: number, buildingId: number, floor: number): number {
  // keep every bit of the street seed: the upper floor must regenerate the
  // same street to find the same building type and footprint
  const b = ((Math.floor(base) >>> 0) % BASE_LIMIT + BASE_LIMIT) % BASE_LIMIT;
  const id = ((Math.floor(buildingId) % ID_LIMIT) + ID_LIMIT) % ID_LIMIT;
  const f = Math.max(1, Math.min(2, Math.floor(floor)));
  return WALKIN_TAG + b * 256 + id * 2 + (f - 1);
}

export function isWalkinSeed(seed: number): boolean {
  return seed >= WALKIN_TAG && seed < WALKIN_TAG + BASE_LIMIT * 256;
}

export function decodeWalkinSeed(seed: number): { base: number; buildingId: number; floor: number } {
  const n = Math.max(0, Math.floor(seed) - WALKIN_TAG);
  const floor = n % 2 === 0 ? 1 : 2;
  const buildingId = Math.floor(n / 2) % ID_LIMIT;
  const base = Math.floor(n / 256);
  return { base, buildingId, floor };
}

/** Build the upper floor for one street building. */
export function genWalkinFloor(
  base: number, buildingId: number, floor = 1, sourceBuilding?: WorldRect
): World {
  // the host already owns the street: pass the source building so a stair
  // press does not regenerate the whole town in the update loop
  let source = sourceBuilding;
  if (!source) {
    const street = genWorld(base);
    const houses = street.rects.filter((r) => r.interior);
    source = houses[buildingId % Math.max(1, houses.length)];
  }
  const type = (source?.use as BuildingType | undefined) ?? 'house';
  const seed = walkinSeed(base, buildingId, floor);
  const rand = mulberry32(seed ^ 0x6d2b79f5);

  const W = source ? Math.max(980, Math.min(1360, Math.round(source.w * 2.05))) : 1120;
  const H = source ? Math.max(780, Math.min(1040, Math.round(source.h * 2.1))) : 900;
  const bx = 78;
  const by = 78;
  const bw = W - bx * 2;
  const bh = H - by * 2;

  const rects: WorldRect[] = [];
  const props: WorldProp[] = [];
  const labels: World['labels'] = [];
  const lamps: World['lamps'] = [];
  const wallMarks: World['wallMarks'] = [];
  const triggers: WorldTrigger[] = [];
  const circles: World['circles'] = [];

  const building: WorldRect = {
    x: bx, y: by, w: bw, h: bh, kind: 'building', tone: 0.5,
    detail: [], angle: 0, interior: false
  };
  rects.push(building);

  const carved = carveBuildingInteriors(
    { rects, circles, props, labels: labels!, lamps, wallMarks: wallMarks! }, rand,
    { type, styles: UPPER_PLAN[type], stairs: true, noDoor: true }
  );

  const b = rects.find((r) => r.kind === 'building');
  const stair = carved.stairs ?? (b?.stair
    ? {
      x: b.stair.x, y: b.stair.y, w: b.stair.w, h: b.stair.h,
      trigger: { x: b.stair.x, y: b.stair.y, w: b.stair.w, h: 44 },
      room: 'office' as RoomStyle
    }
    : undefined);

  if (stair) {
    triggers.push({
      kind: 'building-down',
      x: stair.trigger.x, y: stair.trigger.y, w: stair.trigger.w, h: stair.trigger.h,
      label: 'STAIRS DOWN', buildingId
    });
  }

  const rooms: HospitalRoom[] = (b?.rooms ?? []).map((r) => ({
    name: r.style.replace(/^./, (c) => c.toUpperCase()),
    kind: r.style, x: r.x, y: r.y, w: r.w, h: r.h
  }));

  // An upper floor is lived-in, not abandoned in total black. Keep most tubes
  // working and add a second one to the long hall and the largest rooms.
  for (const l of lamps) if (l.kind === 'ceiling') l.broken = rand() < 0.2;
  for (const r of b?.rooms ?? []) {
    const stairHere = stair &&
      stair.x < r.x + r.w && stair.x + stair.w > r.x &&
      stair.y < r.y + r.h && stair.y + stair.h > r.y ? stair : undefined;
    // Extra stairwell tubes obey the shared clear-floor rule: open floor,
    // clear of the flight, furniture, walls and the fixtures already placed.
    const placeExtra = (y: number): { x: number; y: number } => {
      const prefer = { x: r.x + r.w / 2, y };
      if (!stairHere) return prefer;
      const room = { x: r.x, y: r.y, w: r.w, h: r.h };
      const blockers: SpotRect[] = [];
      for (const q of rects) {
        if (q.kind !== 'wall' && !FURNITURE_KINDS.has(q.kind)) continue;
        if (q.x < r.x + r.w && q.x + q.w > r.x && q.y < r.y + r.h && q.y + q.h > r.y) blockers.push(q);
      }
      // Extra tubes must not cover a painted room name either.
      for (const lab of labels) {
        if (lab.x <= r.x || lab.x >= r.x + r.w || lab.y <= r.y || lab.y >= r.y + r.h) continue;
        const m = labelMetrics(lab.text, lab.size ?? 12);
        blockers.push({
          x: lab.x - m.halfW - 4, y: lab.y - m.halfH - 4,
          w: m.halfW * 2 + 8, h: m.halfH * 2 + 8
        });
      }
      const avoid = lamps.filter((l) => l.x > r.x && l.x < r.x + r.w && l.y > r.y && l.y < r.y + r.h)
        .map((l) => ({ x: l.x, y: l.y, r: 28 }));
      for (const p of props) {
        if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) avoid.push({ x: p.x, y: p.y, r: 20 });
      }
      return clearFloorLampSpot({
        room, prefer, stair: stairHere, blockers, avoid, stairPad: 6, blockPad: 8
      });
    };
    if (r.w * r.h > 120000) {
      const spot = placeExtra(r.y + r.h * 0.25);
      lamps.push({
        x: spot.x, y: spot.y,
        broken: rand() < 0.2, seed: rand(), kind: 'ceiling'
      });
    }
    if (r.h > 600) {
      const spot = placeExtra(r.y + r.h * 0.75);
      lamps.push({
        x: spot.x, y: spot.y,
        broken: rand() < 0.2, seed: rand(), kind: 'ceiling'
      });
    }
  }

  const wallSeeds = wallMarks ?? [];
  const labelsList = labels ?? [];
  // Room names come from the carver already fitted to their own room and
  // clear of furniture. Do not re-centre them here: the top-centre spot is
  // where the bath, bed and desk sit, which washed the letters out.

  /* solid grid: walls tight, furniture one cell at most, stairs walkable */
  const cols = Math.ceil(W / CELL);
  const rows = Math.ceil(H / CELL);
  const solid = new Uint8Array(cols * rows);
  const mark = (x: number, y: number, w: number, h: number, inflate: number): void => {
    const x0 = Math.max(0, Math.floor((x - inflate) / CELL));
    const x1 = Math.min(cols - 1, Math.floor((x + w + inflate) / CELL));
    const y0 = Math.max(0, Math.floor((y - inflate) / CELL));
    const y1 = Math.min(rows - 1, Math.floor((y + h + inflate) / CELL));
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) solid[cy * cols + cx] = 1;
  };
  for (const r of rects) {
    if (r.pass || r.kind === 'building' || r.kind === 'stairs') continue;
    if (FURNITURE_KINDS.has(r.kind)) {
      // one cell for a table or bed, not the inflated four around it
      const x0 = Math.max(0, Math.floor(r.x / CELL));
      const x1 = Math.min(cols - 1, Math.floor((r.x + r.w - 0.001) / CELL));
      const y0 = Math.max(0, Math.floor(r.y / CELL));
      const y1 = Math.min(rows - 1, Math.floor((r.y + r.h - 0.001) / CELL));
      for (let cy = y0; cy <= y1; cy++) {
        const py = cy * CELL + CELL / 2;
        if (py < r.y || py > r.y + r.h) continue;
        for (let cx = x0; cx <= x1; cx++) {
          const px = cx * CELL + CELL / 2;
          if (px >= r.x && px <= r.x + r.w) solid[cy * cols + cx] = 1;
        }
      }
      continue;
    }
    mark(r.x, r.y, r.w, r.h, r.kind === 'wall' ? 6 : 2);
  }
  for (const d of carved.doors) {
    const x0 = Math.max(0, Math.floor(d.x / CELL));
    const x1 = Math.min(cols - 1, Math.floor((d.x + d.w) / CELL));
    const y0 = Math.max(0, Math.floor(d.y / CELL));
    const y1 = Math.min(rows - 1, Math.floor((d.y + d.h) / CELL));
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) solid[cy * cols + cx] = 0;
  }

  /* a few loose objects that the furniture pass did not place */
  for (let i = 0; i < 4 && rooms.length > 0; i++) {
    const room = rooms[Math.floor(rand() * rooms.length)];
    for (let tries = 0; tries < 12; tries++) {
      const x = room.x + 20 + rand() * Math.max(1, room.w - 40);
      const y = room.y + 20 + rand() * Math.max(1, room.h - 40);
      if (rects.some((q) => !q.pass && q.kind !== 'building' && rectsOverlap(x - 8, y - 8, 16, 16, q.x, q.y, q.w, q.h))) continue;
      props.push({
        x, y, kind: rand() < 0.42 ? 'papers' : rand() < 0.5 ? 'debris' : 'suitcase',
        seed: rand(), angle: rand() * Math.PI * 2
      });
      break;
    }
  }

  /* The upper floor was lost room by room too, but only in the rooms that
     actually fell. These bodies are the record the blood pass reads, so a
     clean room stays clean and a fight room gets a real kill site. */
  // The stairwell gets a single authored kill site below. Remove any random
  // room gore the shared carver left here so the landing body and its drag
  // have one clear owner.
  const stairRoom = rooms.find((r) => r.kind === 'stairwell');
  if (stairRoom) {
    const landingGore = new Set<string>([
      'body', 'crawler', 'bones', 'guts', 'bodybag', 'bloodstain', 'drag'
    ]);
    for (let i = props.length - 1; i >= 0; i--) {
      const p = props[i];
      if (landingGore.has(p.kind) &&
        p.x > stairRoom.x && p.x < stairRoom.x + stairRoom.w &&
        p.y > stairRoom.y && p.y < stairRoom.y + stairRoom.h) props.splice(i, 1);
    }
  }

  const GORE: WorldProp['kind'][] = ['body', 'crawler', 'bones', 'guts'];
  const goreRooms = new Set<number>();
  const goreSalt = Math.abs(Math.floor(seed * 0.31 + buildingId * 7));
  for (let i = 0; i < rooms.length; i++) {
    if ((goreSalt + i * 13) % 5 < 2) goreRooms.add(i);
  }
  goreRooms.add(goreSalt % Math.max(1, rooms.length));
  for (const [roomIndex, room] of rooms.entries()) {
    if (!goreRooms.has(roomIndex)) continue;
    // The stair landing gets one deliberate body placed close to the flight
    // below, so the drag can read as a continuous trail.
    if (room.kind === 'stairwell') continue;
    const count = 1 + (rand() < 0.35 ? 1 : 0);
    for (let n = 0; n < count; n++) {
      for (let tries = 0; tries < 24; tries++) {
        const x = room.x + 30 + rand() * Math.max(1, room.w - 60);
        const y = room.y + 30 + rand() * Math.max(1, room.h - 60);
        if (rects.some((q) => !q.pass && q.kind !== 'building' &&
          rectsOverlap(x - 9, y - 9, 18, 18, q.x, q.y, q.w, q.h))) continue;
        props.push({ x, y, kind: GORE[Math.floor(rand() * GORE.length)], seed: rand(), angle: rand() * Math.PI * 2 });
        break;
      }
    }
  }

  /* Every survivor crossed the stair landing. Put the body on the open side
     of the flight, not somewhere else in the stairwell. */
  const fallbackW = stairRoom ? Math.min(112, Math.max(64, stairRoom.w - 16)) : 112;
  const fallbackH = stairRoom ? Math.min(220, Math.max(96, stairRoom.h - 48)) : 220;
  const fallbackStair = stairRoom
    ? {
      x: stairRoom.x + (stairRoom.w - fallbackW) / 2,
      y: stairRoom.y + (stairRoom.h - fallbackH) / 2,
      w: fallbackW,
      h: fallbackH
    }
    : { x: bx, y: by, w: 112, h: 220 };
  let stairBody: WorldProp | undefined;
  if (stairRoom) {
    const seat = stair ?? fallbackStair;
    const side = seat.y + seat.h / 2 > stairRoom.y + stairRoom.h / 2 ? -1 : 1;
    const cx = seat.x + seat.w / 2;
    const edge = side < 0 ? seat.y : seat.y + seat.h;
    for (let tries = 0; tries < 64; tries++) {
      const x = cx + (rand() - 0.5) * (seat.w + 40);
      // Keep the whole corpse footprint (max radius ~42px) clear of the flight.
      const y = edge + side * (48 + rand() * 14);
      if (x < stairRoom.x + 20 || x > stairRoom.x + stairRoom.w - 20 ||
        y < stairRoom.y + 20 || y > stairRoom.y + stairRoom.h - 20) continue;
      if (x > seat.x - 14 && x < seat.x + seat.w + 14 &&
        y > seat.y - 14 && y < seat.y + seat.h + 14) continue;
      if (rects.some((q) => !q.pass && q.kind !== 'building' &&
        rectsOverlap(x - 9, y - 9, 18, 18, q.x, q.y, q.w, q.h))) continue;
      const angle = Math.atan2(seat.y + seat.h / 2 - y, cx - x) + (rand() - 0.5) * 0.8;
      stairBody = { x, y, kind: rand() < 0.8 ? 'body' : 'crawler', seed: rand(), angle };
      break;
    }
    // Keep the fallback inside the stairwell and within one body length of
    // the flight, even when the furniture pass left no sampled spot.
    if (!stairBody) {
      const side = seat.y + seat.h / 2 > stairRoom.y + stairRoom.h / 2 ? -1 : 1;
      const x = Math.max(stairRoom.x + 20, Math.min(stairRoom.x + stairRoom.w - 20, seat.x + seat.w / 2));
      const y = Math.max(stairRoom.y + 20, Math.min(stairRoom.y + stairRoom.h - 20,
        seat.y + (side < 0 ? -52 : seat.h + 52)));
      stairBody = { x, y, kind: 'body', seed: rand(), angle: rand() * Math.PI * 2 };
    }
  }
  if (stairRoom && stairBody) {
    // Put the drag prop down before the body so the corpse covers its start.
    const scx = stair ? stair.x + stair.w / 2 : stairRoom.x + stairRoom.w / 2;
    const scy = stair ? stair.y + stair.h / 2 : stairRoom.y + stairRoom.h / 2;
    // Point the drag prop away from the flight so its drawn smear never
    // crosses the treads; the floor decals still trail from the flight.
    const dragAngle = Math.atan2(stairBody.y - scy, stairBody.x - scx);
    props.push({
      x: stairBody.x, y: stairBody.y, kind: 'drag',
      seed: Math.floor(rand() * 1e9), angle: dragAngle
    });
    props.push(stairBody);
    props.push({
      x: stairBody.x + 16, y: stairBody.y + 10, kind: 'papers',
      seed: rand(), angle: rand() * Math.PI * 2
    });
  }
  if (stairRoom && stair) {
    const clean: WorldProp[] = [];
    for (const p of props) {
      const moved = relocatePropClearOfFlights(p, [stair], stairRoom, rects, props);
      if (moved) clean.push(moved);
    }
    props.splice(0, props.length, ...clean);
  }

  return {
    seed, w: W, h: H,
    rects, circles, lamps,
    roadsH: [], roadsV: [],
    style: 'walkin',
    walkin: {
      base, buildingId, floor: 1, floors: 2, type,
      name: `${NAMES[type]} · UPPER FLOOR`, rooms, stair: stair ?? fallbackStair
    },
    wallMarks: wallSeeds,
    labels: labelsList,
    triggers, props,
    cell: CELL, cols, rows, solid,
    doors: carved.doors
  };
}
