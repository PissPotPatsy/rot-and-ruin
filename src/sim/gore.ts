/* Ambient gore: old blood on the street and in every hospital room. This is
   decoration only — it never touches the sim RNG the fights use. */
import { TAU, rngNext, rngRange } from '../core';
import { WORLD_H, WORLD_W } from './config';
import type { SimState, World } from './types';
import { blocked } from './world';
import { insideRect } from './geom';

interface BloodBox {
  x0: number; y0: number; x1: number; y1: number;
  rMin: number; rMax: number; aMin: number; aMax: number;
}

/** True when a point is inside a walk-in building floor. Street blood must
    stop at the threshold: indoor stains come from indoor bodies and kills. */
function insideInterior(world: World, x: number, y: number): boolean {
  return world.rects.some((r) => r.interior && insideRect(r, x, y));
}

const INDOOR_GORE = new Set<string>(['body', 'crawler', 'bones', 'guts', 'bodybag', 'bloodstain', 'drag']);

/** A room earns its own blood only when a body or an old kill mark is there. */
function hasGore(world: World, room: { x: number; y: number; w: number; h: number; angle?: number; rw?: number; rh?: number }): boolean {
  return world.props.some((p) => INDOOR_GORE.has(p.kind) && insideRect(room, p.x, p.y));
}

/** One gore splat. smear > 1 pulls it out along rot into a drag mark. */
function bloodSplat(
  st: SimState, x: number, y: number, r: number, smear: number, rot: number, alpha: number
): void {
  st.decals.push({ x, y, r, rot, alpha, kind: 'blood', smear });
}

/** Random splats in a box, kept off walls, beds and cars. */
function scatterBlood(
  st: SimState, world: World, count: number, box: BloodBox, avoidInteriors = false
): void {
  for (let i = 0; i < count; i++) {
    const x = rngRange(st, box.x0, box.x1);
    const y = rngRange(st, box.y0, box.y1);
    if (blocked(world, x, y, 4)) continue;
    if (avoidInteriors && insideInterior(world, x, y)) continue;
    bloodSplat(st, x, y, rngRange(st, box.rMin, box.rMax),
      rngNext(st) < 0.26 ? rngRange(st, 1.4, 2.6) : 1,
      rngNext(st) * TAU, rngRange(st, box.aMin, box.aMax));
  }
}

/** A body dragged along one line: fat at the start, thin and faint at the end. */
function bloodSmear(
  st: SimState, x: number, y: number, len: number, angle: number, r: number,
  world?: World, clip?: { x: number; y: number; w: number; h: number }
): void {
  const steps = 3 + Math.floor(rngNext(st) * 3);
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const sx = x + Math.cos(angle) * len * t + (rngNext(st) - 0.5) * 6;
    const sy = y + Math.sin(angle) * len * t + (rngNext(st) - 0.5) * 6;
    if (world && insideInterior(world, sx, sy)) continue;
    if (clip && (sx <= clip.x || sx >= clip.x + clip.w || sy <= clip.y || sy >= clip.y + clip.h)) continue;
    bloodSplat(st,
      sx, sy,
      r * (0.4 + 0.4 * (1 - t)),
      1.3 + 0.4 * (1 - t),
      angle + (rngNext(st) - 0.5) * 0.3,
      0.08 + 0.07 * (1 - t));
  }
}

/** The street fell before you got here: splats, drags and clusters at the fronts. */
export function seedStreetBlood(st: SimState, world: World): void {
  scatterBlood(st, world, 90, {
    x0: 110, y0: 110, x1: WORLD_W - 110, y1: WORLD_H - 110,
    rMin: 5, rMax: 19, aMin: 0.1, aMax: 0.22
  }, true);
  for (let i = 0; i < 12; i++) {
    const x = rngRange(st, 160, WORLD_W - 160);
    const y = rngRange(st, 160, WORLD_H - 160);
    if (blocked(world, x, y, 10)) continue;
    bloodSmear(st, x, y, rngRange(st, 50, 140), rngNext(st) * TAU, rngRange(st, 6, 10), world);
  }
  /* clusters where people tried to get inside */
  const fronts = world.rects.filter((r) => r.kind === 'building' && r.w > 140 && r.h > 140);
  for (let i = 0; i < 4 && fronts.length > 0; i++) {
    const b = fronts[Math.floor(rngNext(st) * fronts.length)];
    const x = b.x + rngRange(st, 30, Math.max(31, b.w - 30));
    const y = b.y + b.h + 30;
    scatterBlood(st, world, 7, {
      x0: x - 70, y0: y - 20, x1: x + 70, y1: y + 80,
      rMin: 5, rMax: 18, aMin: 0.1, aMax: 0.2
    }, true);
    bloodSmear(st, x, y + 8, rngRange(st, 50, 120), Math.PI / 2, rngRange(st, 6, 10), world);
  }
  /* something was dragged out of the ambulance bay */
  bloodSmear(st, 2145, 2700, 190, Math.PI / 2, 12, world);
  bloodSmear(st, 2110, 2720, 120, Math.PI / 2 + 0.2, 9, world);

  /* a pool under the bodies, not under every bag */
  for (const p of world.props) {
    if (p.kind !== 'body' && p.kind !== 'crawler' && p.kind !== 'guts' && p.kind !== 'bones') continue;
    if (rngNext(st) > 0.5) continue;
    bloodSplat(st, p.x, p.y + 2, rngRange(st, 9, 22),
      rngNext(st) < 0.35 ? rngRange(st, 1.3, 2.1) : 1,
      (p.angle ?? rngNext(st) * TAU), rngRange(st, 0.16, 0.3));
  }
}

/** An upper floor was lost room by room too: pools, drags and a trail to the stairs. */
export function seedWalkinBlood(st: SimState, world: World): void {
  const info = world.walkin;
  if (!info) return;
  for (const room of info.rooms) {
    if (!hasGore(world, room)) continue;
    scatterBlood(st, world, 5 + Math.floor(rngNext(st) * 4), {
      x0: room.x + 30, y0: room.y + 30,
      x1: Math.max(room.x + 31, room.x + room.w - 30),
      y1: Math.max(room.y + 31, room.y + room.h - 30),
      rMin: 4, rMax: 15, aMin: 0.12, aMax: 0.26
    });
    if (rngNext(st) < 0.55) {
      bloodSmear(st, room.x + room.w / 2 + rngRange(st, -24, 24),
        room.y + room.h / 2 + rngRange(st, -24, 24),
        rngRange(st, 40, 130), rngNext(st) * TAU, rngRange(st, 5, 10), undefined, room);
    }
  }

  /* The landing did not just have a body: the body was pulled toward the
     flight. Keep the drag inside the stairwell and put fresh marks at the
     stair mouth so the trail reads from either direction. */
  const stairRoom = info.rooms.find((r) => r.kind === 'stairwell');
  if (!stairRoom || !hasGore(world, stairRoom)) return;
  const stairX = info.stair.x + info.stair.w / 2;
  const stairY = info.stair.y + info.stair.h / 2;
  let body: World['props'][number] | undefined;
  let bodyDist = Infinity;
  for (const p of world.props) {
    if (p.kind !== 'body' && p.kind !== 'crawler' && p.kind !== 'guts' && p.kind !== 'bones') continue;
    if (p.x <= stairRoom.x || p.x >= stairRoom.x + stairRoom.w ||
      p.y <= stairRoom.y || p.y >= stairRoom.y + stairRoom.h) continue;
    const d = Math.hypot(p.x - stairX, p.y - stairY);
    if (d < bodyDist) {
      body = p;
      bodyDist = d;
    }
  }
  const towardLanding = body
    ? Math.atan2(body.y - stairY, body.x - stairX)
    : rngNext(st) * TAU;
  const reach = body
    ? Math.min(180, Math.hypot(body.x - stairX, body.y - stairY) + 22)
    : 110;
  bloodSmear(st, stairX + Math.cos(towardLanding) * 10,
    stairY + Math.sin(towardLanding) * 10,
    Math.max(48, reach), towardLanding, 8, undefined, stairRoom);
  bloodSmear(st, stairX + Math.cos(towardLanding + 0.22) * 8,
    stairY + Math.sin(towardLanding + 0.22) * 8,
    Math.max(36, reach * 0.72), towardLanding + 0.22, 5, undefined, stairRoom);
  for (let i = 0; i < 3; i++) {
    const x = stairX + rngRange(st, -30, 30);
    const y = stairY + rngRange(st, -24, 26);
    if (x <= stairRoom.x || x >= stairRoom.x + stairRoom.w ||
      y <= stairRoom.y || y >= stairRoom.y + stairRoom.h ||
      blocked(world, x, y, 3)) continue;
    bloodSplat(st, x, y, rngRange(st, 5, 13),
      rngNext(st) < 0.4 ? rngRange(st, 1.3, 2.2) : 1,
      rngNext(st) * TAU, rngRange(st, 0.13, 0.26));
  }
}

/** Every room, doorway, corridor and the lift lobby wear the fight that lost the building. */
export function seedHospitalBlood(st: SimState, world: World): void {
  const info = world.hospital;
  if (!info) return;
  for (const room of info.rooms) {
    if (!hasGore(world, room)) continue;
    if (room.kind === 'parking') {
      scatterBlood(st, world, 40, {
        x0: room.x + 30, y0: room.y + 30, x1: room.x + room.w - 30, y1: room.y + room.h - 30,
        rMin: 5, rMax: 24, aMin: 0.1, aMax: 0.2
      });
      for (let i = 0; i < 4; i++) {
        bloodSmear(st, rngRange(st, 350, 1850), rngRange(st, 120, 1250),
          rngRange(st, 60, 160), rngNext(st) * TAU, rngRange(st, 6, 11));
      }
      bloodSmear(st, 1600, 840, 90, Math.PI / 2, 9);
      /* pools beside the parked cars and pillars */
      for (const r of world.rects) {
        if (r.kind !== 'car' && r.kind !== 'pillar') continue;
        if (rngNext(st) > 0.4) continue;
        const x = r.x + r.w / 2 + rngRange(st, -26, 26);
        const y = r.y + r.h + rngRange(st, 6, 22);
        if (blocked(world, x, y, 4)) continue;
        bloodSplat(st, x, y, rngRange(st, 7, 16), 1, rngNext(st) * TAU, rngRange(st, 0.12, 0.22));
      }
      continue;
    }
    scatterBlood(st, world, 16 + Math.floor(rngNext(st) * 6), {
      x0: room.x + 34, y0: room.y + 34, x1: room.x + room.w - 34, y1: room.y + room.h - 34,
      rMin: 4, rMax: 13, aMin: 0.13, aMax: 0.26
    });
    const north = room.y < 620;
    const doorY = north ? room.y + room.h : room.y;
    const away = north ? -Math.PI / 2 : Math.PI / 2;
    bloodSmear(st, room.x + room.w / 2 + rngRange(st, -18, 18), doorY + (north ? -6 : 6),
      rngRange(st, 40, 100), away, rngRange(st, 6, 9), undefined, room);
  }
  /* the corridor saw the retreat: pools and long drags */
  scatterBlood(st, world, 20, {
    x0: 300, y0: 645, x1: 1740, y1: 815,
    rMin: 5, rMax: 15, aMin: 0.13, aMax: 0.24
  });
  for (let i = 0; i < 5; i++) {
    bloodSmear(st, rngRange(st, 360, 1600), rngRange(st, 660, 800),
      rngRange(st, 70, 160), rngNext(st) < 0.5 ? 0 : Math.PI, rngRange(st, 6, 10));
  }
  /* the lift lobby and the stairwell */
  scatterBlood(st, world, 9, {
    x0: 1600, y0: 640, x1: 1760, y1: 820,
    rMin: 5, rMax: 15, aMin: 0.12, aMax: 0.22
  });
  scatterBlood(st, world, 7, {
    x0: 150, y0: 640, x1: 300, y1: 820,
    rMin: 5, rMax: 14, aMin: 0.12, aMax: 0.22
  });
  /* the bodies left against the beds, the desks and the walls */
  for (const p of world.props) {
    if (p.kind !== 'body' && p.kind !== 'crawler' && p.kind !== 'guts') continue;
    if (rngNext(st) > 0.6) continue;
    bloodSplat(st, p.x, p.y + 2, rngRange(st, 10, 24),
      rngNext(st) < 0.4 ? rngRange(st, 1.3, 2.2) : 1,
      (p.angle ?? 0) + rngNext(st), rngRange(st, 0.16, 0.3));
    if (p.kind === 'body' && rngNext(st) < 0.5) {
      bloodSmear(st, p.x, p.y, rngRange(st, 24, 70), (p.angle ?? 0) + rngRange(st, -0.5, 0.5), 7);
    }
  }
}
