import { rngNext } from '../core';
import { blocked } from './world';
import type { HospitalRoom, SimState, World } from './types';

/** A new floor should not put a zombie within arm's reach of the arrival point. */
export const HOSPITAL_ARRIVAL_CLEARANCE = 240;

/**
 * Pick an open point in a room. Enemy spawns pass a keep-away radius so the
 * survivor is not attacked before the floor loads. A very tight room falls
 * back to its farthest open point, so the room never silently loses its enemy.
 */
export function hospitalRoomSpot(
  world: World,
  st: SimState,
  room: HospitalRoom,
  pad: number,
  keepAway = 0
): { x: number; y: number } | null {
  let fallback: { x: number; y: number } | null = null;
  let fallbackGap = -1;
  for (let i = 0; i < 40; i++) {
    const x = room.x + pad + rngNext(st) * Math.max(10, room.w - pad * 2);
    const y = room.y + pad + rngNext(st) * Math.max(10, room.h - pad * 2);
    if (blocked(world, x, y, 20)) continue;
    if (keepAway <= 0) return { x, y };
    let gap = Infinity;
    for (const p of st.players) {
      if (!p.alive) continue;
      gap = Math.min(gap, Math.hypot(x - p.x, y - p.y));
    }
    if (gap >= keepAway) return { x, y };
    if (gap > fallbackGap) {
      fallbackGap = gap;
      fallback = { x, y };
    }
  }
  return fallback;
}
