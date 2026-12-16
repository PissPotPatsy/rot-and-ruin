/* ============================================================
   Room-name label audit

   Every floor names its rooms on the floor itself. The text box
   must sit wholly inside the room that owns it, clear of every
   wall and every doorway lane. This audit keeps its own lane
   geometry so it checks the generator instead of trusting the
   same helper the placement uses.
   ============================================================ */

import { ROOM_NAME, type RoomStyle } from '../src/sim/buildings';
import {
  FLOOR_COUNT, STAIRWELL_LABEL_BOX, hospitalSeed
} from '../src/sim/hospital';
import { labelMetrics } from '../src/sim/labels';
import {
  aabbOfObb, cornersOf, framesOverlap, insideRect, type FrameRect
} from '../src/sim/geom';
import type { World, WorldLabel } from '../src/sim/types';

export interface RoomLabelAudit {
  /** Room-name labels found and checked. */
  checked: number;
  /** Street, upper and hospital floors covered. */
  floors: number;
  /** Total problems found; issues keeps the first few for the report. */
  problems: number;
  issues: string[];
}

function labelBox(l: WorldLabel): FrameRect {
  const { halfW, halfH } = labelMetrics(l.text, l.size ?? 14);
  const w = halfW * 2;
  const h = halfH * 2;
  const angle = l.angle ?? 0;
  if (!angle) return { x: l.x - halfW, y: l.y - halfH, w, h };
  return {
    x: l.x - halfW, y: l.y - halfH, w, h,
    angle, rw: w, rh: h, rotCos: Math.cos(angle), rotSin: Math.sin(angle)
  };
}

/** The clear floor in front of a doorway, 48px past the jambs. */
function doorLane(d: NonNullable<World['doors']>[number]): FrameRect {
  const angle = d.angle ?? 0;
  const rotated = angle !== 0 && d.rw !== undefined && d.rh !== undefined;
  const lw = rotated ? d.rw! : d.w;
  const lh = rotated ? d.rh! : d.h;
  const wide = lw > lh;
  const laneW = wide ? lw : lw + 96;
  const laneH = wide ? lh + 96 : lh;
  const cx = d.x + d.w / 2;
  const cy = d.y + d.h / 2;
  if (!angle) {
    return { x: cx - laneW / 2, y: cy - laneH / 2, w: laneW, h: laneH };
  }
  const a = aabbOfObb(cx, cy, laneW, laneH, angle);
  return {
    ...a, angle, rw: laneW, rh: laneH,
    rotCos: Math.cos(angle), rotSin: Math.sin(angle)
  };
}

/** The clear lane at a hospital room's corridor door. */
function hospitalLane(room: { x: number; y: number; w: number; h: number }): FrameRect {
  const cx = room.x + room.w / 2;
  return room.y < 620
    ? { x: cx - 86, y: room.y + room.h - 140, w: 172, h: 162 }
    : { x: cx - 86, y: room.y, w: 172, h: 162 };
}

/** Every room-name label must fit inside its own room and stay off walls
    and doorway lanes. Covers street floors, walk-in upper floors and all
    hospital floors; the result lists the first problems for the gate. */
export function checkRoomLabels(world: World, tag: string): RoomLabelAudit {
  const audit: RoomLabelAudit = { checked: 0, floors: 1, problems: 0, issues: [] };
  const labels = world.labels ?? [];
  const walls = world.rects.filter((q) => q.kind === 'wall');
  const lanes = (world.doors ?? []).map(doorLane);
  const style = world.style ?? 'street';
  type ExpectedRoom = FrameRect & { text: string; kind: string };
  const rooms: ExpectedRoom[] = [];
  const add = (room: FrameRect, text: string, kind: string): void => {
    rooms.push({ ...room, text, kind });
  };
  if (style === 'hospital' && world.hospital) {
    for (const r of world.hospital.rooms) {
      add(r, r.kind === 'parking' ? 'PARKING  B1' : r.name, r.kind);
      if (r.kind !== 'parking') lanes.push(hospitalLane(r));
    }
    if (world.hospital.floor === 0) add(STAIRWELL_LABEL_BOX, 'STAIRWELL', 'stairwell');
  } else if (style === 'walkin' && world.walkin) {
    for (const r of world.walkin.rooms) {
      const text = ROOM_NAME[r.kind as RoomStyle];
      if (text) add(r, text, r.kind);
    }
  } else {
    for (const b of world.rects) {
      if (!b.interior || !b.rooms) continue;
      for (const r of b.rooms) {
        const text = ROOM_NAME[r.style as RoomStyle];
        if (text) add(r, text, r.style);
      }
    }
  }
  const problem = (msg: string): void => {
    audit.problems++;
    if (audit.issues.length < 24) audit.issues.push(`${tag} ${msg}`);
  };
  for (const room of rooms) {
    const found = labels.filter((l) => l.text === room.text && insideRect(room, l.x, l.y, 0));
    if (found.length !== 1) {
      problem(`${room.kind} has ${found.length} ${room.text} labels`);
      continue;
    }
    audit.checked++;
    const l = found[0];
    const box = labelBox(l);
    if (!cornersOf(box).every((p) => insideRect(room, p.x, p.y, 0.01))) {
      problem(`${l.text} text box crosses its ${room.kind} room edge`);
      continue;
    }
    const wall = walls.find((q) => framesOverlap(box, q, 0));
    if (wall) {
      problem(`${l.text} sits on a wall in ${room.kind}`);
      continue;
    }
    if (lanes.some((q) => framesOverlap(box, q, 0))) {
      problem(`${l.text} sits over a doorway in ${room.kind}`);
    }
  }
  return audit;
}

/** Negative self-test: a bad label over an edge, a wall or a doorway must
    each fail, and a clean label must pass. Returns null when all pass. */
export function roomLabelSelfTest(): string | null {
  const make = (
    label: { x: number; y: number },
    walls: { x: number; y: number; w: number; h: number }[] = [],
    doors: { x: number; y: number; w: number; h: number }[] = []
  ): World => ({
    style: 'street',
    labels: [{ x: label.x, y: label.y, text: 'OFFICE', size: 10 }],
    rects: [
      {
        x: 20, y: 20, w: 200, h: 120, kind: 'building', tone: 0.5,
        detail: [], angle: 0, interior: true,
        rooms: [{ x: 20, y: 20, w: 200, h: 120, style: 'office' }]
      },
      ...walls.map((q) => ({ ...q, kind: 'wall', tone: 0.5, detail: [], angle: 0 }))
    ],
    doors
  } as unknown as World);
  const clean = checkRoomLabels(make({ x: 120, y: 80 }), 'self');
  if (clean.checked !== 1 || clean.problems !== 0) return 'clean label rejected';
  const edge = checkRoomLabels(make({ x: 25, y: 80 }), 'self');
  if (edge.checked !== 1 || !edge.issues.some((i) => i.includes('room edge'))) return 'clipped label passed';
  const wall = checkRoomLabels(make({ x: 120, y: 80 }, [{ x: 100, y: 70, w: 40, h: 20 }]), 'self');
  if (!wall.issues.some((i) => i.includes('wall'))) return 'label over a wall passed';
  const door = checkRoomLabels(
    make({ x: 60, y: 82 }, [], [{ x: 20, y: 70, w: 24, h: 24 }]), 'self'
  );
  if (!door.issues.some((i) => i.includes('doorway'))) return 'label over a doorway passed';
  return null;
}

/** Audit every floor of every seed/base in the sweep and merge the counts. */
export function mergeRoomLabels(into: RoomLabelAudit, part: RoomLabelAudit): void {
  into.checked += part.checked;
  into.floors += part.floors;
  into.problems += part.problems;
  for (const issue of part.issues) if (into.issues.length < 24) into.issues.push(issue);
}

export function auditHospitalLabels(
  into: RoomLabelAudit, bases: readonly number[], build: (seed: number) => World
): void {
  for (const base of bases) {
    for (let floor = 0; floor < FLOOR_COUNT; floor++) {
      mergeRoomLabels(into, checkRoomLabels(build(hospitalSeed(base, floor)), `hospital:${base}:${floor}`));
    }
  }
}
