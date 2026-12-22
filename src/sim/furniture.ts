import { circleHitsFrame, clampInside, cornersOf, insideRect, isRotated, localSize, trigOf, type FrameRect } from './geom';
import type { World, WorldRect } from './types';

/** One furniture taxonomy for the simulation, the renderer checks and the
    interior audit. A new kind must be added here, not to a local copy. */
export const FURNITURE_KINDS = new Set<string>([
  'bed', 'table', 'crib', 'desk', 'gurney', 'chair', 'cabinet', 'shelf',
  'counter', 'sofa', 'fridge', 'stove', 'sink', 'toilet', 'bathtub',
  'wardrobe', 'tv', 'iv', 'washer', 'plant', 'bench', 'locker', 'crate',
  'bin', 'monitor', 'curtain', 'scanner', 'screen'
]);

/** Solid furniture that can carry dropped clothing during a feed. */
export const CLOTHING_FURNITURE = new Set<string>([
  'bed', 'sofa', 'chair', 'table', 'desk', 'counter', 'bench', 'cabinet',
  'shelf', 'wardrobe', 'gurney', 'crib', 'locker'
]);

/** The interior audit also counts the hospital parking structures. */
export const INTERIOR_FURNITURE = new Set<string>([
  ...FURNITURE_KINDS, 'car', 'pillar'
]);

/** A dropped garment's rotated footprint, shared by placement and the gates. */
export const GARMENT_HALF_W = 11;
export const GARMENT_HALF_H = 8;

/** A solid surface big enough to carry a dropped garment without hanging off. */
export function clothingSurface(q: WorldRect): boolean {
  if (!CLOTHING_FURNITURE.has(q.kind) || q.pass) return false;
  const size = localSize(q);
  return size.w >= GARMENT_HALF_W * 2 + 4 && size.h >= GARMENT_HALF_H * 2 + 4;
}

/** World corners of a dropped garment's rotated footprint. */
export function garmentCorners(x: number, y: number, angle = 0): { x: number; y: number }[] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return ([
    [-GARMENT_HALF_W, -GARMENT_HALF_H], [GARMENT_HALF_W, -GARMENT_HALF_H],
    [GARMENT_HALF_W, GARMENT_HALF_H], [-GARMENT_HALF_W, GARMENT_HALF_H]
  ] as [number, number][]).map(([lx, ly]) => ({
    x: x + lx * c - ly * s,
    y: y + lx * s + ly * c
  }));
}

/** Every corner of the garment at this pose sits inside the furniture top. */
export function garmentInFrame(q: FrameRect, x: number, y: number, angle: number): boolean {
  return garmentCorners(x, y, angle).every((p) => insideRect(q, p.x, p.y, 0.5));
}

/** Every corner of the dropped garment sits inside the room's own frame. */
export function garmentInRoom(room: FrameRect, x: number, y: number, angle: number): boolean {
  return garmentCorners(x, y, angle).every((p) => insideRect(room, p.x, p.y, 0.5));
}

/** Place a dropped garment on a furniture top, aligned to that piece's frame. */
export function placeGarment(
  q: WorldRect, rand: () => number
): { x: number; y: number; angle: number } | null {
  if (!clothingSurface(q)) return null;
  const size = localSize(q);
  // Hold the rotated footprint inside the top even at the largest jitter.
  const mx = Math.max(0, size.w / 2 - GARMENT_HALF_W - 1.1);
  const my = Math.max(0, size.h / 2 - GARMENT_HALF_H - 1.1);
  const lx = (rand() * 2 - 1) * Math.min(4, mx);
  const ly = (rand() * 2 - 1) * Math.min(3, my);
  const { c, s } = trigOf(q);
  const cx = q.x + q.w / 2;
  const cy = q.y + q.h / 2;
  const angle = (q.angle ?? 0) + (rand() - 0.5) * 0.2;
  const x = cx + lx * c - ly * s;
  const y = cy + lx * s + ly * c;
  if (garmentInFrame(q, x, y, angle)) return { x, y, angle };
  const base = q.angle ?? 0;
  return garmentInFrame(q, cx, cy, base) ? { x: cx, y: cy, angle: base } : null;
}

/** Nearest clear floor point inside a room: not in a wall, furniture or other
    solid, so dropped belongings lie on the floor rather than inside a table. */
export interface ClearFloorSpot {
  x: number;
  y: number;
  /** false only when no open point with this radius exists in the room */
  clear: boolean;
}

export function clearFloorSpot(
  world: World, room: FrameRect, x: number, y: number, margin = 12, radius = 6
): ClearFloorSpot {
  const base = clampInside(room, x, y, margin);
  // Every point tested below is clamped inside the room frame, so only solids
  // whose bounds reach the room (grown by the radius) can touch one. Gather
  // them once; the old test scanned every rect and tree in the town per point.
  const corners = cornersOf(room);
  let rx0 = Infinity, ry0 = Infinity, rx1 = -Infinity, ry1 = -Infinity;
  for (const k of corners) {
    rx0 = Math.min(rx0, k.x); ry0 = Math.min(ry0, k.y);
    rx1 = Math.max(rx1, k.x); ry1 = Math.max(ry1, k.y);
  }
  // a room narrower than twice the margin clamps a point up to `margin` past its edge
  const g = radius + margin + 2;
  rx0 -= g; ry0 -= g; rx1 += g; ry1 += g;
  const nearRects: WorldRect[] = [];
  for (const q of world.rects) {
    if (q.pass) continue;
    let qx0 = q.x, qy0 = q.y, qx1 = q.x + q.w, qy1 = q.y + q.h;
    if (isRotated(q)) {
      qx0 = Infinity; qy0 = Infinity; qx1 = -Infinity; qy1 = -Infinity;
      for (const k of cornersOf(q)) {
        qx0 = Math.min(qx0, k.x); qy0 = Math.min(qy0, k.y);
        qx1 = Math.max(qx1, k.x); qy1 = Math.max(qy1, k.y);
      }
    }
    if (qx1 < rx0 || qx0 > rx1 || qy1 < ry0 || qy0 > ry1) continue;
    nearRects.push(q);
  }
  const nearCircles = world.circles.filter((c) => c.kind !== 'bush' &&
    c.x + c.r > rx0 && c.x - c.r < rx1 && c.y + c.r > ry0 && c.y - c.r < ry1);
  const solid = (px: number, py: number): boolean => {
    if (px < radius || py < radius || px > world.w - radius || py > world.h - radius) return true;
    for (const q of nearRects) {
      if (circleHitsFrame(q, px, py, radius)) return true;
    }
    for (const c of nearCircles) {
      if (Math.hypot(px - c.x, py - c.y) < c.r + radius) return true;
    }
    return false;
  };
  if (!solid(base.x, base.y)) return { x: base.x, y: base.y, clear: true };
  for (let ring = 1; ring <= 8; ring++) {
    const d = ring * Math.max(4, radius * 0.75);
    const n = 8 + ring * 2;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + ring * 0.37;
      const p = clampInside(room, base.x + Math.cos(a) * d, base.y + Math.sin(a) * d, margin);
      if (!solid(p.x, p.y)) return { x: p.x, y: p.y, clear: true };
    }
  }
  // A cramped room can miss every ring: scan the whole room frame and keep
  // the nearest clear point instead of returning a point inside a table.
  const size = localSize(room);
  const { c, s } = trigOf(room);
  const cx = room.x + room.w / 2;
  const cy = room.y + room.h / 2;
  const stride = Math.max(6, radius);
  let best: ClearFloorSpot = { x: base.x, y: base.y, clear: false };
  let bestD = Infinity;
  for (let ly = -size.h / 2 + margin; ly <= size.h / 2 - margin; ly += stride) {
    for (let lx = -size.w / 2 + margin; lx <= size.w / 2 - margin; lx += stride) {
      const px = cx + lx * c - ly * s;
      const py = cy + lx * s + ly * c;
      if (solid(px, py)) continue;
      const d = Math.hypot(px - base.x, py - base.y);
      if (d < bestD) { bestD = d; best = { x: px, y: py, clear: true }; }
    }
  }
  return best;
}
