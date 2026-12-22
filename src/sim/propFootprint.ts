/* ============================================================
   Prop footprints and stair clearance

   One shared footprint table for floor props. The renderer and the
   stair gate both use these sizes, so a bodybag, drag, cluster of
   papers or rug cannot look clear in a test while touching a stair
   flight in the scene. The relocation rule moves an overlapping
   prop to the nearest open floor inside the same room, or drops it
   when the room has no free floor.
   ============================================================ */

import { hash2 } from '../core';
import { framesOverlap, type FrameRect } from './geom';
import { FURNITURE_KINDS } from './furniture';
import type { WorldProp, WorldRect } from './types';

export type Box = { x: number; y: number; w: number; h: number };

/** The ceiling tube drawn by render/props.ts: fixture 30×16, halo 44×24. */
export const CEILING_LAMP = {
  fixtureW: 30, fixtureH: 16, tubeW: 24, tubeH: 10, haloW: 44, haloH: 24
} as const;

/** Floor rug drawn by render/props.ts, shared with the flight-clearance gate. */
export const RUG = { w: 120, h: 80 } as const;

function obb(cx: number, cy: number, hw: number, hh: number, angle = 0, ox = 0, oy = 0): FrameRect {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const x = cx + c * ox - s * oy;
  const y = cy + s * ox + c * oy;
  const w = hw * 2;
  const h = hh * 2;
  return { x: x - hw, y: y - hh, w, h, rw: w, rh: h, angle };
}

/** Axis-aligned bounds of a footprint, used to keep it inside its room. */
function bounds(fp: FrameRect): { x0: number; y0: number; x1: number; y1: number } {
  const cx = fp.x + fp.w / 2;
  const cy = fp.y + fp.h / 2;
  const hw = (fp.rw ?? fp.w) / 2;
  const hh = (fp.rh ?? fp.h) / 2;
  const c = Math.abs(Math.cos(fp.angle ?? 0));
  const s = Math.abs(Math.sin(fp.angle ?? 0));
  const ex = hw * c + hh * s;
  const ey = hw * s + hh * c;
  return { x0: cx - ex, y0: cy - ey, x1: cx + ex, y1: cy + ey };
}

/** Conservative drawn footprint of a floor prop, matching render/props.ts sizes. */
export function propFootprint(p: WorldProp): FrameRect {
  const angle = p.angle ?? 0;
  const seed = Math.floor(p.seed * 9999);
  switch (p.kind) {
    case 'rug':
      return obb(p.x, p.y, RUG.w / 2, RUG.h / 2, angle);
    case 'bodybag':
      return obb(p.x, p.y, 31, 14, angle);
    case 'body':
    case 'crawler': {
      const r = 15 + hash2(seed, 2, 5) * 6;
      return obb(p.x, p.y, r * 1.55, r * 1.25, angle);
    }
    case 'bones':
      return obb(p.x, p.y, 26, 14, angle);
    case 'guts':
      return obb(p.x, p.y, 22, 18, angle);
    case 'bloodstain':
      return obb(p.x, p.y, 36, 30, 0);
    case 'drag': {
      const len = 44 + hash2(seed | 0, 1, 1) * 42;
      return obb(p.x, p.y, len / 2 + 4, 10, angle, len / 2, -2);
    }
    case 'papers':
      return obb(p.x, p.y, 20, 15, 0);
    case 'debris':
      return obb(p.x, p.y, 22, 16, 0);
    case 'suitcase':
      return obb(p.x, p.y, 16, 12, angle);
    case 'bag':
      return obb(p.x, p.y, 12, 9, angle);
    case 'shoe':
      return obb(p.x, p.y, 11, 6, angle);
    case 'toy':
      return obb(p.x, p.y, 13, 10, angle);
    case 'cart':
      return obb(p.x, p.y, 20, 17, angle);
    default:
      return obb(p.x, p.y, 18, 15, angle);
  }
}

export function propOverlapsRect(p: WorldProp, rect: FrameRect, pad = 0): boolean {
  return framesOverlap(propFootprint(p), rect, pad);
}

/** True when a wall mark's bone-drag or hand print box can reach a floor area. */
export function markTouchesArea(m: { x: number; y: number; size: number }, area: Box): boolean {
  const half = m.size / 2;
  return m.x - half < area.x + area.w && m.x + half > area.x &&
    m.y - half < area.y + area.h && m.y + half > area.y;
}

/** The pieces a candidate in this room could touch: furniture and walls, and
    the other props' footprints, kept only when their bounds reach the room.
    A candidate is first held inside the room (2 px in from every side), so a
    piece whose bounds stay clear of the room grown by a few pixels can never
    overlap it. The old test checked every rect and prop in the town, and
    rebuilt every prop's footprint, at every grid point. */
function nearRoom(
  room: Box, rects: readonly WorldRect[], others: readonly WorldProp[]
): { walls: readonly FrameRect[]; feet: readonly FrameRect[] } {
  const M = 8;
  const x0 = room.x - M, y0 = room.y - M, x1 = room.x + room.w + M, y1 = room.y + room.h + M;
  const touches = (q: FrameRect): boolean => {
    const bb = bounds(q);
    return bb.x1 > x0 && bb.x0 < x1 && bb.y1 > y0 && bb.y0 < y1;
  };
  const walls: FrameRect[] = [];
  for (const q of rects) {
    if (q.kind === 'stairs' || q.kind === 'building') continue;
    if (q.kind !== 'wall' && !FURNITURE_KINDS.has(q.kind)) continue;
    if (touches(q)) walls.push(q);
  }
  const feet: FrameRect[] = [];
  for (const o of others) {
    const fp = propFootprint(o);
    if (touches(fp)) feet.push(fp);
  }
  return { walls, feet };
}

function clearAt(
  candidate: WorldProp, flights: readonly Box[], room: Box,
  near: { walls: readonly FrameRect[]; feet: readonly FrameRect[] }
): boolean {
  const fp = propFootprint(candidate);
  const bb = bounds(fp);
  if (bb.x0 < room.x + 2 || bb.y0 < room.y + 2 ||
      bb.x1 > room.x + room.w - 2 || bb.y1 > room.y + room.h - 2) return false;
  if (flights.some((f) => framesOverlap(fp, f, 2))) return false;
  for (const q of near.walls) if (framesOverlap(fp, q, 1)) return false;
  for (const o of near.feet) if (framesOverlap(fp, o, 0)) return false;
  return true;
}

/** Return a copy of the prop on the nearest clear floor in its room, or null
    when it already clears every flight or no clear floor exists. */
export function relocatePropClearOfFlights<T extends WorldProp>(
  p: T, flights: readonly Box[], room: Box,
  rects: readonly WorldRect[], props: readonly WorldProp[]
): T | null {
  const fp = propFootprint(p);
  if (!flights.some((f) => framesOverlap(fp, f, 2))) return p;
  const near = nearRoom(room, rects, props.filter((o) => o !== p));
  let best: T | null = null;
  let bestD = Infinity;
  for (const step of [8, 4, 2]) {
    const inset = Math.min(8, room.w / 4, room.h / 4);
    for (let y = room.y + inset; y <= room.y + room.h - inset; y += step) {
      for (let x = room.x + inset; x <= room.x + room.w - inset; x += step) {
        const cand = { ...p, x, y };
        const d = (x - p.x) * (x - p.x) + (y - p.y) * (y - p.y);
        if (d >= bestD) continue;
        if (!clearAt(cand, flights, room, near)) continue;
        best = cand;
        bestD = d;
      }
    }
    if (best) return best;
  }
  return null;
}
