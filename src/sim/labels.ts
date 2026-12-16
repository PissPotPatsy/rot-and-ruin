/* ============================================================
   Painted room labels
   A room name is drawn centred on its anchor, so the anchor alone
   does not decide whether the word fits. Fit the whole text box
   inside the room and keep it off solid furniture and walls:
   letters over a bath, bed or chair wash out and read as cut off.
   ============================================================ */

export type LabelRoom = { x: number; y: number; w: number; h: number };
export type LabelBlocker = LabelRoom & { kind?: string };

/** The clear floor in front of an axis-aligned doorway, extending 48px past
    the jambs. Stair flights, furniture and room labels reserve this lane. */
export function doorwayLane(
  door: LabelRoom, depth = 48
): LabelBlocker {
  const wide = door.w > door.h;
  const laneW = wide ? door.w : door.w + depth * 2;
  const laneH = wide ? door.h + depth * 2 : door.h;
  const cx = door.x + door.w / 2;
  const cy = door.y + door.h / 2;
  return { x: cx - laneW / 2, y: cy - laneH / 2, w: laneW, h: laneH };
}

export interface LabelMetrics {
  halfW: number;
  halfH: number;
}

/** Conservative glyph box for the bold monospace label font. */
export function labelMetrics(text: string, size: number): LabelMetrics {
  return {
    halfW: text.length * size * 0.31 + 1,
    halfH: size * 0.5
  };
}

export interface PlaceLabelOptions {
  /** Space kept between the text and the room edge. */
  margin?: number;
  /** Space kept between the text and every blocker. */
  gap?: number;
  /** Start at the top-left corner (street rooms) or top centre (wards). */
  prefer?: 'top-left' | 'top-center';
}

function hits(a: LabelRoom, b: LabelRoom): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function overlapArea(a: LabelRoom, b: LabelRoom): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Centre point for a room name. The full text box stays inside the room
 * (with a margin) and clear of all blockers. Falls back to the location
 * with the least furniture overlap when a room has no fully open strip.
 */
export function placeRoomLabel(
  text: string, size: number, room: LabelRoom,
  blockers: readonly LabelBlocker[] = [], opts: PlaceLabelOptions = {}
): { x: number; y: number } {
  const { halfW, halfH } = labelMetrics(text, size);
  const margin = opts.margin ?? 8;
  const gap = opts.gap ?? 4;
  const prefer = opts.prefer ?? 'top-left';
  let minX = room.x + margin + halfW;
  let maxX = room.x + room.w - margin - halfW;
  let minY = room.y + margin + halfH;
  let maxY = room.y + room.h - margin - halfH;
  if (minX > maxX) {
    const cx = Math.max(room.x + halfW, Math.min(room.x + room.w - halfW, room.x + room.w / 2));
    minX = maxX = cx;
  }
  if (minY > maxY) {
    const cy = Math.max(room.y + halfH, Math.min(room.y + room.h - halfH, room.y + room.h / 2));
    minY = maxY = cy;
  }
  // Only the pieces inside this room can touch the label.
  const near = blockers.filter((q) =>
    q.x < room.x + room.w + gap && q.x + q.w > room.x - gap &&
    q.y < room.y + room.h + gap && q.y + q.h > room.y - gap);
  const boxAt = (x: number, y: number): LabelRoom => ({
    x: x - halfW - gap, y: y - halfH - gap,
    w: 2 * (halfW + gap), h: 2 * (halfH + gap)
  });
  const clearAt = (x: number, y: number): boolean => {
    const box = boxAt(x, y);
    for (const q of near) if (hits(box, q)) return false;
    return true;
  };
  const step = 8;
  const startX = prefer === 'top-center'
    ? Math.max(minX, Math.min(maxX, (minX + maxX) / 2))
    : minX;
  const xsFor = (s: number): number[] => {
    const xs: number[] = [];
    if (prefer === 'top-center') {
      const cx = (minX + maxX) / 2;
      xs.push(Math.max(minX, Math.min(maxX, cx)));
      for (let d = s; d <= maxX - minX + s; d += s) {
        if (cx - d >= minX - 0.001) xs.push(cx - d);
        if (cx + d <= maxX + 0.001) xs.push(cx + d);
      }
    } else {
      for (let x = minX; x <= maxX + 0.001; x += s) xs.push(Math.min(x, maxX));
      if (xs.length === 0) xs.push(startX);
    }
    return xs;
  };
  // Coarse pass first for speed, then a fine pass for tight floor strips.
  for (const s of [step, 2]) {
    const xs = xsFor(s);
    for (let y = minY; y <= maxY + 0.001; y += s) {
      const cy = Math.min(y, maxY);
      for (const x of xs) {
        if (clearAt(x, cy)) return { x, y: cy };
      }
      if (cy >= maxY) break;
    }
  }
  // No fully clear spot: keep the word inside the room and pick the least
  // covered candidate rather than sliding it under a wall.
  // No fully clear spot: keep the word inside the room and pick the least
  // covered candidate rather than sliding it under a wall or doorway. Door
  // and wall overlap is weighted first so furniture never outweighs them.
  let best = { x: startX, y: minY };
  let bestHard = Infinity;
  let bestOverlap = Infinity;
  const xs = xsFor(step);
  for (let y = minY; y <= maxY + 0.001; y += step) {
    const cy = Math.min(y, maxY);
    for (const x of xs) {
      const box = boxAt(x, cy);
      let overlap = 0;
      let hard = 0;
      for (const q of near) {
        const area = overlapArea(box, q);
        overlap += area;
        if (q.kind === 'wall' || q.kind === 'door') hard += area;
      }
      if (hard < bestHard || (hard === bestHard && overlap < bestOverlap)) {
        bestHard = hard;
        bestOverlap = overlap;
        best = { x, y: cy };
      }
      if (overlap === 0) return best;
    }
    if (cy >= maxY) break;
  }
  return best;
}
