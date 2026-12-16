/* ============================================================
   Clear-floor lamp placement

   One shared rule for every ceiling tube that hangs in a stairwell:
   the tube keeps its preferred spot only when its whole fixture halo
   is on open floor, clear of the flight, furniture, walls and
   arrival points. Otherwise the rule picks the open floor cell
   farthest from the flight and the arrival, away from existing
   fixtures. The return value is never a blocked point: it must clear
   the flight halo, blockers and arrival points. Narrow gaps get a
   finer second search grid; if the room has no clear floor at all,
   the rule throws instead of returning an overlapping fixture.
   ============================================================ */

import { CEILING_LAMP } from './propFootprint';

export type SpotRect = { x: number; y: number; w: number; h: number };
export type SpotPoint = { x: number; y: number; r?: number };

export interface LampSpotOptions {
  /** Allowed floor region for the fixture centre. */
  room: SpotRect;
  /** Preferred spot, for example the room centre or a side bay. */
  prefer: { x: number; y: number };
  /** Flight footprint to keep clear of the fixture halo. */
  stair?: SpotRect;
  /** Solid furniture or wall pieces to keep clear. */
  blockers?: readonly SpotRect[];
  /** Door or stair lanes to avoid when another clear cell exists. */
  lanes?: readonly SpotRect[];
  /** Points to stay away from, such as existing lamps or the stair arrival. */
  avoid?: readonly SpotPoint[];
  /** Inset from the room edge. Default 16. */
  edge?: number;
  /** Extra clearance beyond the fixture halo. Default 0. */
  stairPad?: number;
  /** Clearance from blockers. Default 8. */
  blockPad?: number;
  /** Clearance from lanes. Default 8. */
  lanePad?: number;
  /** Grid step for the search. Default 8. */
  step?: number;
  /** Half-size of the drawn fixture footprint; defaults to the ceiling halo. */
  fixtureHalf?: { x: number; y: number };
}

function inside(q: SpotRect, x: number, y: number, pad: number): boolean {
  return x >= q.x - pad && x <= q.x + q.w + pad && y >= q.y - pad && y <= q.y + q.h + pad;
}

/** True when the fixture halo at (x, y) overlaps the flight rectangle. */
export function lampHaloOverlapsStair(
  o: LampSpotOptions, x: number, y: number
): boolean {
  if (!o.stair) return false;
  const hw = o.fixtureHalf?.x ?? CEILING_LAMP.haloW / 2;
  const hh = o.fixtureHalf?.y ?? CEILING_LAMP.haloH / 2;
  const pad = o.stairPad ?? 0;
  return x + hw > o.stair.x - pad && x - hw < o.stair.x + o.stair.w + pad &&
    y + hh > o.stair.y - pad && y - hh < o.stair.y + o.stair.h + pad;
}

/** True when the fixture centre sits on open floor and clears every obstacle. */
export function lampSpotClear(o: LampSpotOptions, x: number, y: number, useLanes = true): boolean {
  const edge = o.edge ?? 16;
  if (x < o.room.x + edge || x > o.room.x + o.room.w - edge ||
      y < o.room.y + edge || y > o.room.y + o.room.h - edge) return false;
  if (lampHaloOverlapsStair(o, x, y)) return false;
  if ((o.blockers ?? []).some((q) => inside(q, x, y, o.blockPad ?? 8))) return false;
  if ((o.avoid ?? []).some((a) => {
    const dx = x - a.x;
    const dy = y - a.y;
    const r = a.r ?? 30;
    return dx * dx + dy * dy < r * r;
  })) return false;
  if (useLanes && (o.lanes ?? []).some((l) => inside(l, x, y, o.lanePad ?? 8))) return false;
  return true;
}

/** Return the preferred clear spot, or the best open-floor fallback. */
export function clearFloorLampSpot(o: LampSpotOptions): { x: number; y: number } {
  const prefer = o.prefer;
  // A clear preferred spot stays put even if it sits in a door lane; only a
  // blocked spot moves, so ordinary room centres do not drift.
  if (lampSpotClear(o, prefer.x, prefer.y, false)) return { x: prefer.x, y: prefer.y };

  const edge = o.edge ?? 16;
  // Coarse grid first (stable placement), then a fine grid for narrow strips.
  // The only relaxed rule is the soft door lane; every returned point still
  // clears the room inset, the flight halo, blockers and arrival points.
  for (const step of [o.step ?? 8, 2]) {
    for (let pass = 0; pass < 2; pass++) {
      let best: { x: number; y: number } | null = null;
      let bestScore = -Infinity;
      for (let y = o.room.y + edge; y <= o.room.y + o.room.h - edge; y += step) {
        for (let x = o.room.x + edge; x <= o.room.x + o.room.w - edge; x += step) {
          if (!lampSpotClear(o, x, y, pass === 0)) continue;
          let score = 0;
          if (o.stair) {
            const dx = Math.max(o.stair.x - x, 0, x - (o.stair.x + o.stair.w));
            const dy = Math.max(o.stair.y - y, 0, y - (o.stair.y + o.stair.h));
            score += dx * dx + dy * dy;
          }
          for (const a of o.avoid ?? []) {
            const d = Math.hypot(x - a.x, y - a.y) - (a.r ?? 30);
            score += Math.min(Math.max(d, 0), 64) * 24;
          }
          if (score > bestScore) {
            bestScore = score;
            best = { x, y };
          }
        }
      }
      if (best) return best;
    }
  }

  // A room with no clear floor cannot hold a compliant fixture. Fail loudly so
  // callers never receive a blocked point (for example a spot on the flight).
  throw new Error(`clearFloorLampSpot: no clear floor spot in ${o.room.w}x${o.room.h} room`);
}
