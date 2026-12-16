/* Oriented rectangles for genuinely rotated houses.

   A rectangular house lot is designed in a local, axis-aligned frame: walls,
   door, rooms, furniture, yard, garden, fence and mailbox. For a rotated lot
   the whole frame is turned once around the house centre. WorldRect x/y/w/h
   stay the axis-aligned bounds for broadphase grids and culling; rw/rh hold
   the true local width/depth and angle holds the yaw. Collision, rendering
   and audits use these helpers so every part shares one frame. */

export type BoxLike = {
  x: number; y: number; w: number; h: number;
  angle?: number;
};

export type FrameRect = BoxLike & {
  rw?: number; rh?: number;
  rotCos?: number; rotSin?: number;
};

export const isRotated = (q: FrameRect): boolean =>
  (q.angle ?? 0) !== 0 && q.rw !== undefined && q.rh !== undefined;

export const localSize = (q: FrameRect): { w: number; h: number } =>
  isRotated(q) ? { w: q.rw!, h: q.rh! } : { w: q.w, h: q.h };

export const centerOf = (q: BoxLike): { x: number; y: number } => ({
  x: q.x + q.w / 2, y: q.y + q.h / 2
});

export function trigOf(q: FrameRect): { c: number; s: number } {
  const c = q.rotCos ?? Math.cos(q.angle ?? 0);
  const s = q.rotSin ?? Math.sin(q.angle ?? 0);
  return { c, s };
}

/** World AABB for an oriented rectangle centred at (cx,cy). */
export function aabbOfObb(cx: number, cy: number, w: number, h: number, angle: number): {
  x: number; y: number; w: number; h: number;
} {
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  const aw = w * c + h * s;
  const ah = w * s + h * c;
  return { x: cx - aw / 2, y: cy - ah / 2, w: aw, h: ah };
}

/** Rotate a point offset around a centre. */
export function rotateAround(
  px: number, py: number, cx: number, cy: number, angle: number
): { x: number; y: number } {
  const dx = px - cx;
  const dy = py - cy;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
}

/** Transform a local-space rect (its centre is an offset from cx,cy) into a
    world-space oriented rect with a world AABB and local rw/rh. */
export function rotateRectAround(
  q: { x: number; y: number; w: number; h: number }, cx: number, cy: number, angle: number
): { x: number; y: number; w: number; h: number; rw: number; rh: number; angle: number; rotCos: number; rotSin: number } {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const ox = q.x + q.w / 2 - cx;
  const oy = q.y + q.h / 2 - cy;
  const wx = cx + ox * c - oy * s;
  const wy = cy + ox * s + oy * c;
  const aw = Math.abs(q.w * c) + Math.abs(q.h * s);
  const ah = Math.abs(q.w * s) + Math.abs(q.h * c);
  return {
    x: wx - aw / 2, y: wy - ah / 2, w: aw, h: ah,
    rw: q.w, rh: q.h, angle, rotCos: c, rotSin: s
  };
}

/** Point in a (possibly rotated) rectangle. Positive inset shrinks it. */
export function insideRect(q: FrameRect, x: number, y: number, inset = 0): boolean {
  if (!isRotated(q)) {
    return x >= q.x + inset && x <= q.x + q.w - inset &&
      y >= q.y + inset && y <= q.y + q.h - inset;
  }
  const { c, s } = trigOf(q);
  const dx = x - (q.x + q.w / 2);
  const dy = y - (q.y + q.h / 2);
  const lx = dx * c + dy * s;
  const ly = -dx * s + dy * c;
  const hw = q.rw! / 2 - inset;
  const hh = q.rh! / 2 - inset;
  return Math.abs(lx) <= hw && Math.abs(ly) <= hh;
}

/** Clamp a point into a (possibly rotated) rectangle with a margin, in the
    rectangle's own frame. For axis-aligned rectangles this is the old clamp. */
export function clampInside(q: FrameRect, x: number, y: number, margin = 0): { x: number; y: number } {
  if (!isRotated(q)) {
    return {
      x: Math.max(q.x + margin, Math.min(x, q.x + q.w - margin)),
      y: Math.max(q.y + margin, Math.min(y, q.y + q.h - margin))
    };
  }
  const { c, s } = trigOf(q);
  const cx = q.x + q.w / 2;
  const cy = q.y + q.h / 2;
  const dx = x - cx;
  const dy = y - cy;
  const lx = dx * c + dy * s;
  const ly = -dx * s + dy * c;
  const hw = q.rw! / 2 - margin;
  const hh = q.rh! / 2 - margin;
  const clx = Math.max(-hw, Math.min(hw, lx));
  const cly = Math.max(-hh, Math.min(hh, ly));
  return { x: cx + clx * c - cly * s, y: cy + clx * s + cly * c };
}

/** Exact circle (cx,cy,r) vs rectangle, oriented or axis-aligned. */
export function circleHitsFrame(q: FrameRect, cx: number, cy: number, r: number): boolean {
  if (!isRotated(q)) {
    const nx = Math.max(q.x, Math.min(cx, q.x + q.w));
    const ny = Math.max(q.y, Math.min(cy, q.y + q.h));
    const dx = cx - nx;
    const dy = cy - ny;
    return dx * dx + dy * dy <= r * r;
  }
  const { c, s } = trigOf(q);
  const dx = cx - (q.x + q.w / 2);
  const dy = cy - (q.y + q.h / 2);
  const lx = dx * c + dy * s;
  const ly = -dx * s + dy * c;
  const hw = q.rw! / 2;
  const hh = q.rh! / 2;
  const nx = Math.max(-hw, Math.min(lx, hw));
  const ny = Math.max(-hh, Math.min(ly, hh));
  const ex = lx - nx;
  const ey = ly - ny;
  return ex * ex + ey * ey <= r * r;
}

/** Four world corners of a (possibly rotated) rectangle, clockwise. */
export function cornersOf(q: FrameRect): { x: number; y: number }[] {
  if (!isRotated(q)) {
    return [
      { x: q.x, y: q.y },
      { x: q.x + q.w, y: q.y },
      { x: q.x + q.w, y: q.y + q.h },
      { x: q.x, y: q.y + q.h }
    ];
  }
  const { c, s } = trigOf(q);
  const cx = q.x + q.w / 2;
  const cy = q.y + q.h / 2;
  const hw = q.rw! / 2;
  const hh = q.rh! / 2;
  const local: [number, number][] = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  return local.map(([lx, ly]) => ({ x: cx + lx * c - ly * s, y: cy + lx * s + ly * c }));
}

/** Separating-axis overlap for two (possibly rotated) rectangles. Optional
    pad expands the first rectangle on every side, matching the old audit
    helper's gap tolerance. */
export function framesOverlap(a: FrameRect, b: FrameRect, pad = 0): boolean {
  if (!isRotated(a) && !isRotated(b)) {
    return a.x - pad < b.x + b.w && a.x + a.w + pad > b.x &&
      a.y - pad < b.y + b.h && a.y + a.h + pad > b.y;
  }
  return satOverlap(a, b, pad);
}

function satOverlap(a: FrameRect, b: FrameRect, pad = 0): boolean {
  const da = localSize(a);
  const db = localSize(b);
  const ax = a.x + a.w / 2, ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2, by = b.y + b.h / 2;
  const aa = a.angle ?? 0;
  const ba = b.angle ?? 0;
  const axes: [number, number][] = [
    [Math.cos(aa), Math.sin(aa)], [-Math.sin(aa), Math.cos(aa)],
    [Math.cos(ba), Math.sin(ba)], [-Math.sin(ba), Math.cos(ba)]
  ];
  const dx = bx - ax;
  const dy = by - ay;
  // A tiny tolerance keeps two rotated shapes that touch exactly (a wall block
  // against a bin, a strip against a facade) from reading as an overlap because
  // of floating point noise after the rigid turn; 1e-4px is far below any real
  // geometry overlap the audits care about.
  const EPS = 1e-4;
  for (const [ux, uy] of axes) {
    const ra = (da.w / 2 + pad) * Math.abs(Math.cos(aa) * ux + Math.sin(aa) * uy) +
      (da.h / 2 + pad) * Math.abs(-Math.sin(aa) * ux + Math.cos(aa) * uy);
    const rb = db.w / 2 * Math.abs(Math.cos(ba) * ux + Math.sin(ba) * uy) +
      db.h / 2 * Math.abs(-Math.sin(ba) * ux + Math.cos(ba) * uy);
    if (Math.abs(dx * ux + dy * uy) >= ra + rb - EPS) return false;
  }
  return true;
}

export function pointSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segsCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

function segSegDist(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number {
  if (segsCross(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    pointSegDist(ax, ay, cx, cy, dx, dy),
    pointSegDist(bx, by, cx, cy, dx, dy),
    pointSegDist(cx, cy, ax, ay, bx, by),
    pointSegDist(dx, dy, ax, ay, bx, by)
  );
}

function pointInConvex(px: number, py: number, pts: { x: number; y: number }[]): boolean {
  let sign = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const o = orient(a.x, a.y, b.x, b.y, px, py);
    if (Math.abs(o) < 1e-9) continue;
    const s = o > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** True Euclidean distance between two (possibly rotated) rectangles. */
export function frameGap(a: FrameRect, b: FrameRect): number {
  if (!isRotated(a) && !isRotated(b)) {
    const dx = Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w));
    const dy = Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h));
    return Math.hypot(dx, dy);
  }
  if (framesOverlap(a, b, 0)) return 0;
  const pa = cornersOf(a);
  const pb = cornersOf(b);
  if (pointInConvex(pa[0].x, pa[0].y, pb) || pointInConvex(pb[0].x, pb[0].y, pa)) return 0;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const a0 = pa[i], a1 = pa[(i + 1) % 4];
    for (let j = 0; j < 4; j++) {
      const b0 = pb[j], b1 = pb[(j + 1) % 4];
      best = Math.min(best, segSegDist(a0.x, a0.y, a1.x, a1.y, b0.x, b0.y, b1.x, b1.y));
    }
  }
  return best;
}

/** Exact distance from a segment to a (possibly rotated) rectangle. */
export function frameSegDist(q: FrameRect, ax: number, ay: number, bx: number, by: number): number {
  if (insideRect(q, ax, ay) || insideRect(q, bx, by)) return 0;
  const pts = cornersOf(q);
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4];
    if (segsCross(ax, ay, bx, by, a.x, a.y, b.x, b.y)) return 0;
  }
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4];
    best = Math.min(best, segSegDist(ax, ay, bx, by, a.x, a.y, b.x, b.y));
  }
  return best;
}
