import { TAU, clamp, hash2 } from '../core';
import { insideRect } from '../sim/geom';
import type { PlayerState, World, WorldRect } from '../sim/types';
import { drawHouseRoof } from './roofs';

/* ============================================================
   room visibility

   A floor plan is not the same as a clear view. Every room starts
   under its own roof/ceiling panel. It opens when a survivor walks
   inside, or when they look into it through a door from close by.
   A room that has opened once stays known for the rest of the run.
   ============================================================ */

export interface RoomView {
  x: number;
  y: number;
  w: number;
  h: number;
  /** painted name or room trade, for debugging and tests */
  name: string;
  angle?: number;
  rw?: number;
  rh?: number;
  rotCos?: number;
  rotSin?: number;
  /** The walk-in house that owns this room, when it is on the street floor. */
  house?: WorldRect;
  /** The street building that owns this room (houses, shops, clinics...). */
  building?: WorldRect;
}

/** A closed house roof: drawn whole while every room is unseen, or clipped to
    the rooms that are still closed once the survivor opens part of the house. */
export interface HouseRoofCover {
  building: WorldRect;
  rooms: RoomView[];
  full: boolean;
}

export interface RoomScene {
  seed: number;
  rooms: RoomView[];
  walls: WorldRect[];
}

/** How far a survivor can look through a doorway. */
export const PEER_RANGE = 460;
/** A room must be in front of the survivor before it counts as a look. */
const PEER_FACING = 0.18;

export function pointInRoom(r: RoomView, x: number, y: number, pad = 0): boolean {
  if (r.angle && r.rw !== undefined && r.rh !== undefined) {
    return insideRect(r, x, y, -pad);
  }
  return x >= r.x - pad && x <= r.x + r.w + pad &&
    y >= r.y - pad && y <= r.y + r.h + pad;
}

/** Collect every room on the current floor. The order is stable for a seed. */
export function roomScene(world: World): RoomScene {
  const rooms: RoomView[] = [];
  if (world.hospital) {
    for (const r of world.hospital.rooms) {
      rooms.push({ x: r.x, y: r.y, w: r.w, h: r.h, name: r.name });
    }
  } else if (world.walkin) {
    for (const r of world.walkin.rooms) {
      rooms.push({ x: r.x, y: r.y, w: r.w, h: r.h, name: r.name });
    }
  } else {
    for (const b of world.rects) {
      if (!b.interior || !b.rooms) continue;
      for (const r of b.rooms) {
        rooms.push({
          x: r.x, y: r.y, w: r.w, h: r.h, name: r.style.toUpperCase(),
          angle: r.angle, rw: r.rw, rh: r.rh,
          rotCos: r.angle ? Math.cos(r.angle) : undefined, rotSin: r.angle ? Math.sin(r.angle) : undefined,
          house: b.use === 'house' ? b : undefined,
          building: b
        });
      }
    }
  }
  return {
    seed: world.seed,
    rooms,
    walls: world.rects.filter((r) => r.kind === 'wall' && !r.pass)
  };
}

/** Liang–Barsky: does the segment from a to b cross this wall? */
function segmentHitsRect(
  ax: number, ay: number, bx: number, by: number, q: WorldRect
): boolean {
  if (q.angle && q.rw !== undefined && q.rh !== undefined) {
    const c = q.rotCos ?? Math.cos(q.angle);
    const s = q.rotSin ?? Math.sin(q.angle);
    const cx = q.x + q.w / 2;
    const cy = q.y + q.h / 2;
    const lx0 = (ax - cx) * c + (ay - cy) * s;
    const ly0 = -(ax - cx) * s + (ay - cy) * c;
    const lx1 = (bx - cx) * c + (by - cy) * s;
    const ly1 = -(bx - cx) * s + (by - cy) * c;
    return segmentHitsRect(lx0, ly0, lx1, ly1, {
      ...q, x: -q.rw / 2, y: -q.rh / 2, w: q.rw, h: q.rh, angle: 0, rw: undefined, rh: undefined
    });
  }
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const sides: [number, number][] = [
    [-dx, ax - q.x],
    [dx, q.x + q.w - ax],
    [-dy, ay - q.y],
    [dy, q.y + q.h - ay]
  ];
  for (const [p, s] of sides) {
    if (Math.abs(p) < 1e-9) {
      if (s < 0) return false;
      continue;
    }
    const t = s / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return t1 > t0 + 1e-5;
}

/** True when no wall stands between the two points. Furniture does not block
    a top-down look; walls and closed door frames do. */
export function clearSight(scene: RoomScene, ax: number, ay: number, bx: number, by: number): boolean {
  const x0 = Math.min(ax, bx);
  const y0 = Math.min(ay, by);
  const x1 = Math.max(ax, bx);
  const y1 = Math.max(ay, by);
  for (const q of scene.walls) {
    if (q.x + q.w < x0 || q.x > x1 || q.y + q.h < y0 || q.y > y1) continue;
    if (segmentHitsRect(ax, ay, bx, by, q)) return false;
  }
  return true;
}

function nearestPoint(room: RoomView, x: number, y: number): { x: number; y: number; d: number } {
  if (room.angle && room.rw !== undefined && room.rh !== undefined) {
    const c = room.rotCos ?? Math.cos(room.angle);
    const s = room.rotSin ?? Math.sin(room.angle);
    const cx = room.x + room.w / 2;
    const cy = room.y + room.h / 2;
    const wx = x - cx;
    const wy = y - cy;
    const lx = clamp(wx * c + wy * s, -room.rw / 2, room.rw / 2);
    const ly = clamp(-wx * s + wy * c, -room.rh / 2, room.rh / 2);
    const px = cx + lx * c - ly * s;
    const py = cy + lx * s + ly * c;
    return { x: px, y: py, d: Math.hypot(px - x, py - y) };
  }
  const px = clamp(x, room.x, room.x + room.w);
  const py = clamp(y, room.y, room.y + room.h);
  return { x: px, y: py, d: Math.hypot(px - x, py - y) };
}

/**
 * Is this room open to the local survivor right now?
 *
 * Walking inside opens it. Looking into it through a doorway opens it too:
 * the survivor must be close, face the room (or aim inside it), and have a
 * clear wall-free line to it. Once opened, the caller keeps it in `seen`.
 */
export function roomInSight(
  scene: RoomScene,
  room: RoomView,
  p: Pick<PlayerState, 'x' | 'y' | 'angle'>,
  aim?: { x: number; y: number }
): boolean {
  if (pointInRoom(room, p.x, p.y, 2)) return true;
  const near = nearestPoint(room, p.x, p.y);
  if (near.d > PEER_RANGE) return false;

  const aimed = !!aim && pointInRoom(room, aim.x, aim.y, 2);
  if (aimed && clearSight(scene, p.x, p.y, aim!.x, aim!.y)) return true;

  const facing = near.d > 0.001
    ? (Math.cos(p.angle) * (near.x - p.x) + Math.sin(p.angle) * (near.y - p.y)) / near.d
    : 1;
  if (!aimed && facing < PEER_FACING) return false;

  // Probe the middle of each edge as well as the centre. A door is centred on
  // its wall, so the edge probes line up with the opening even in a big room.
  const cx = room.x + room.w / 2;
  const cy = room.y + room.h / 2;
  const ix = Math.min(28, room.w * 0.12);
  const iy = Math.min(28, room.h * 0.12);
  const localProbes = [
    [0, 0],
    [0, -room.h / 2 + iy],
    [0, room.h / 2 - iy],
    [-room.w / 2 + ix, 0],
    [room.w / 2 - ix, 0]
  ];
  const c = room.angle ? (room.rotCos ?? Math.cos(room.angle)) : 1;
  const sn = room.angle ? (room.rotSin ?? Math.sin(room.angle)) : 0;
  for (const [lx, ly] of localProbes) {
    const x = cx + lx * c - ly * sn;
    const y = cy + lx * sn + ly * c;
    if (clearSight(scene, p.x, p.y, x, y)) return true;
  }
  return false;
}

/**
 * Opaque roof/ceiling panels for rooms that have not opened yet. All panels
 * share one path per material, so a whole building costs a handful of canvas
 * calls instead of dozens per room. The panels are drawn after lighting, so
 * furniture, blood, lamps, enemies and corpses underneath stay unseen.
 */
const ROOF_TILE = 128;
const roofPatterns = new WeakMap<CanvasRenderingContext2D, CanvasPattern>();

/** A dropped ceiling, not a hedge: four acoustic panels with pin holes, one
    water stain and one vent. The four panels vary, so the repeat is not a
    green speckled field over every unseen hospital room. */
function roofPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  const hit = roofPatterns.get(ctx);
  if (hit) return hit;
  const tile = document.createElement('canvas');
  tile.width = ROOF_TILE;
  tile.height = ROOF_TILE;
  const g = tile.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#343a3c';
  g.fillRect(0, 0, ROOF_TILE, ROOF_TILE);
  for (let ty = 0; ty < ROOF_TILE; ty += 64) {
    for (let tx = 0; tx < ROOF_TILE; tx += 64) {
      const v = hash2(tx, ty, 3);
      g.fillStyle = v < 0.5 ? '#373d3f' : '#313739';
      g.fillRect(tx + 1, ty + 1, 62, 62);
      // acoustic pin holes, not leaves
      g.fillStyle = 'rgba(18,22,24,0.45)';
      for (let y = ty + 10; y < ty + 58; y += 8) {
        for (let x = tx + 10; x < tx + 58; x += 8) g.fillRect(x, y, 1.1, 1.1);
      }
      if (v > 0.72) {
        const grad = g.createRadialGradient(tx + 30, ty + 26, 2, tx + 30, ty + 26, 24);
        grad.addColorStop(0, 'rgba(20,18,14,0.34)');
        grad.addColorStop(1, 'rgba(20,18,14,0)');
        g.fillStyle = grad;
        g.fillRect(tx + 2, ty + 2, 60, 60);
      }
      if (v < 0.18) {
        g.fillStyle = 'rgba(12,16,18,0.55)';
        g.fillRect(tx + 20, ty + 24, 24, 16);
        g.fillStyle = 'rgba(160,172,166,0.16)';
        for (let i = 0; i < 3; i++) g.fillRect(tx + 23, ty + 27 + i * 4, 18, 1.5);
      }
    }
  }
  g.strokeStyle = 'rgba(10,13,15,0.5)';
  g.lineWidth = 2;
  g.beginPath();
  for (let p = 0; p <= ROOF_TILE; p += 64) {
    g.moveTo(p, 0);
    g.lineTo(p, ROOF_TILE);
    g.moveTo(0, p);
    g.lineTo(ROOF_TILE, p);
  }
  g.stroke();
  const p = ctx.createPattern(tile, 'repeat');
  if (p) roofPatterns.set(ctx, p);
  return p;
}

const HOSPITAL_CEILING_TILE = 256;
const hospitalPatterns = new WeakMap<CanvasRenderingContext2D, CanvasPattern>();

/** A dark hospital suspended ceiling, not a hedge: cool charcoal acoustic
    tiles on a metal T-bar grid, unlit recessed troffer lights, a slatted air
    vent, sprinkler heads, a smoke detector, one missing tile and a water
    stain. The pattern repeats every four tiles, with each room cropping it at
    a different world offset for variety. */
function hospitalCeilingPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  const hit = hospitalPatterns.get(ctx);
  if (hit) return hit;
  const S = HOSPITAL_CEILING_TILE;
  const tile = document.createElement('canvas');
  tile.width = S;
  tile.height = S;
  const g = tile.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#11161a';
  g.fillRect(0, 0, S, S);
  const shades = ['#252d34', '#222a30', '#283139', '#20282e'];
  for (let ty = 0; ty < 4; ty++) {
    for (let tx = 0; tx < 4; tx++) {
      const x = tx * 64;
      const y = ty * 64;
      const v = hash2(tx, ty, 41);
      g.fillStyle = shades[Math.floor(v * shades.length) % shades.length];
      g.fillRect(x + 2, y + 2, 60, 60);
      // soft bevel: light catches the top and left edge of each panel
      g.fillStyle = 'rgba(160,184,198,0.06)';
      g.fillRect(x + 2, y + 2, 60, 2);
      g.fillRect(x + 2, y + 2, 2, 60);
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fillRect(x + 2, y + 60, 60, 2);
      g.fillRect(x + 60, y + 2, 2, 60);
      // sparse acoustic grain, not a leafy speckle
      for (let i = 0; i < 7; i++) {
        const nx = x + 8 + Math.floor(hash2(tx * 17 + i, ty * 13, 43) * 48);
        const ny = y + 8 + Math.floor(hash2(tx * 11 + i, ty * 19, 47) * 48);
        g.fillStyle = i % 2 ? 'rgba(0,0,0,0.14)' : 'rgba(170,194,208,0.04)';
        g.fillRect(nx, ny, 1.5, 1.5);
      }
      if (v > 0.86) {
        g.strokeStyle = 'rgba(8,11,13,0.6)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(x + 15, y + 12);
        g.lineTo(x + 27, y + 26);
        g.lineTo(x + 23, y + 37);
        g.lineTo(x + 35, y + 52);
        g.stroke();
      }
      if (v < 0.10) {
        // missing tile: dark plenum with a conduit and a loose cable
        g.fillStyle = '#0c1115';
        g.fillRect(x + 2, y + 2, 60, 60);
        g.strokeStyle = 'rgba(104,126,140,0.36)';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(x + 8, y + 18);
        g.quadraticCurveTo(x + 28, y + 36, x + 52, y + 26);
        g.stroke();
        g.strokeStyle = 'rgba(6,9,11,0.85)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(x + 12, y + 44);
        g.lineTo(x + 24, y + 36);
        g.lineTo(x + 33, y + 48);
        g.stroke();
      }
    }
  }
  // T-bar grid between the four-by-four panels
  g.strokeStyle = '#0e1317';
  g.lineWidth = 4;
  g.beginPath();
  for (let p = 0; p < S; p += 64) {
    g.moveTo(p, 0); g.lineTo(p, S);
    g.moveTo(0, p); g.lineTo(S, p);
  }
  g.stroke();
  g.strokeStyle = 'rgba(118,142,156,0.20)';
  g.lineWidth = 1;
  g.beginPath();
  for (let p = 64; p < S; p += 64) {
    g.moveTo(p - 3, 0); g.lineTo(p - 3, S);
    g.moveTo(0, p - 3); g.lineTo(S, p - 3);
  }
  g.stroke();

  // recessed fluorescent troffer lights, switched off in an unseen ward:
  // a flat frosted diffuser with two dim tube bands, not a slatted vent
  const troffer = (lx: number, ly: number): void => {
    g.fillStyle = '#0d1216';
    g.fillRect(lx - 26, ly - 15, 52, 30);
    g.fillStyle = '#38454d';
    g.fillRect(lx - 23, ly - 12, 46, 24);
    g.fillStyle = '#4c5a63';
    g.fillRect(lx - 20, ly - 9, 40, 18);
    g.fillStyle = 'rgba(158,182,194,0.26)';
    g.fillRect(lx - 18, ly - 7, 36, 6);
    g.fillStyle = 'rgba(132,156,168,0.20)';
    g.fillRect(lx - 18, ly + 2, 36, 5);
    g.fillStyle = 'rgba(11,16,19,0.5)';
    g.fillRect(lx - 19, ly - 1, 38, 1.5);
    g.fillStyle = 'rgba(170,194,206,0.38)';
    for (const [dx, dy] of [[-23, -12], [23, -12], [-23, 12], [23, 12]]) {
      g.fillRect(lx + dx - 1, ly + dy - 1, 2, 2);
    }
  };
  troffer(96, 96);
  troffer(224, 224);

  // slatted return-air grille
  g.fillStyle = '#0d1216';
  g.fillRect(137, 211, 46, 26);
  g.fillStyle = '#1d252b';
  g.fillRect(140, 214, 40, 20);
  g.strokeStyle = 'rgba(124,148,162,0.44)';
  g.lineWidth = 1.6;
  g.beginPath();
  for (let i = 0; i < 5; i++) {
    g.moveTo(143, 217 + i * 3.7);
    g.lineTo(177, 217 + i * 3.7);
  }
  g.stroke();
  g.strokeStyle = 'rgba(8,11,13,0.7)';
  g.lineWidth = 1;
  g.strokeRect(140.5, 214.5, 39, 19);

  // sprinkler heads and a smoke detector
  const sprinkler = (sx: number, sy: number): void => {
    g.strokeStyle = 'rgba(170,194,206,0.46)';
    g.lineWidth = 1.4;
    g.beginPath();
    g.arc(sx, sy, 3.2, 0, TAU);
    g.stroke();
    g.fillStyle = 'rgba(12,17,20,0.8)';
    g.beginPath();
    g.arc(sx, sy, 1.2, 0, TAU);
    g.fill();
  };
  sprinkler(32, 32);
  sprinkler(160, 160);
  sprinkler(224, 96);
  g.fillStyle = '#39454d';
  g.beginPath();
  g.arc(32, 224, 5, 0, TAU);
  g.fill();
  g.strokeStyle = 'rgba(164,188,200,0.34)';
  g.lineWidth = 1;
  g.beginPath();
  g.arc(32, 224, 3, 0, TAU);
  g.stroke();
  g.fillStyle = 'rgba(10,14,17,0.75)';
  g.fillRect(30, 220, 4, 1.2);
  g.fillRect(30, 223, 4, 1.2);
  g.fillRect(30, 226, 4, 1.2);

  // old water stain spread across two tiles
  const stain = g.createRadialGradient(208, 56, 3, 208, 56, 32);
  stain.addColorStop(0, 'rgba(46,37,27,0.42)');
  stain.addColorStop(0.62, 'rgba(40,32,24,0.24)');
  stain.addColorStop(1, 'rgba(40,32,24,0)');
  g.fillStyle = stain;
  g.beginPath();
  g.ellipse(208, 56, 32, 23, 0.35, 0, TAU);
  g.fill();
  g.strokeStyle = 'rgba(72,58,40,0.24)';
  g.lineWidth = 1.4;
  g.beginPath();
  g.ellipse(208, 56, 22, 15, 0.35, 0, TAU);
  g.stroke();

  const p = ctx.createPattern(tile, 'repeat');
  if (p) hospitalPatterns.set(ctx, p);
  return p;
}

export function drawRoomCovers(
  ctx: CanvasRenderingContext2D, rooms: readonly RoomView[], hospital = false,
  houseRoofs: readonly HouseRoofCover[] = [], night = 0
): void {
  if (rooms.length === 0 && houseRoofs.length === 0) return;
  // Covers are drawn after the light pass, so without this a roof kept its
  // daylight colour at midnight and glowed over a dark street. Night lays a
  // cold wash over every roof and ceiling the same way it darkens the ground.
  const nightFill = night > 0.01 ? `rgba(5,8,15,${Math.min(0.86, night).toFixed(3)})` : '';
  const over = 6;
  const boxes = rooms.map((room) => ({
    x: room.x - over,
    y: room.y - over,
    w: room.w + over * 2,
    h: room.h + over * 2
  }));

  const pattern = hospital ? hospitalCeilingPattern(ctx) : roofPattern(ctx);
  const coverFill = pattern ?? (hospital ? '#252d34' : '#343a3c');
  ctx.strokeStyle = hospital ? 'rgba(4,7,10,0.9)' : 'rgba(4,7,8,0.8)';
  ctx.lineWidth = hospital ? 2 : 1.5;
  const inset = (x: number, y: number, w: number, h: number): void => {
    if (!hospital) return;
    const band = 7;
    ctx.fillStyle = 'rgba(5,8,11,0.34)';
    ctx.fillRect(x, y, w, band);
    ctx.fillRect(x, y, band, h);
    ctx.fillRect(x + w - band, y, band, h);
    ctx.fillRect(x, y + h - band, w, band);
  };
  for (let i = 0; i < rooms.length; i++) {
    const room = rooms[i];
    const b = boxes[i];
    if (room.angle && room.rw !== undefined && room.rh !== undefined) {
      // cover the whole turned room, not its axis-aligned bounds
      ctx.save();
      ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
      ctx.rotate(room.angle);
      const lw = room.rw + over * 2;
      const lh = room.rh + over * 2;
      ctx.fillStyle = coverFill;
      ctx.beginPath();
      ctx.rect(-lw / 2, -lh / 2, lw, lh);
      ctx.fill();
      if (nightFill) {
        ctx.fillStyle = nightFill;
        ctx.fill();
      }
      inset(-lw / 2, -lh / 2, lw, lh);
      ctx.beginPath();
      ctx.rect(-lw / 2 + 1, -lh / 2 + 1, lw - 2, lh - 2);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.fillStyle = coverFill;
      ctx.beginPath();
      ctx.rect(b.x, b.y, b.w, b.h);
      ctx.fill();
      if (nightFill) {
        ctx.fillStyle = nightFill;
        ctx.fill();
      }
      inset(b.x, b.y, b.w, b.h);
      ctx.beginPath();
      ctx.rect(b.x + 1, b.y + 1, b.w - 2, b.h - 2);
      ctx.stroke();
    }
  }

  // House roofs carry the house's own form, colour and rotation into the
  // playfield. A fully closed house shows its whole roof; a partly opened
  // house keeps the roof only over the rooms that are still unseen.
  if (houseRoofs.length > 0) {
    const addRoomPath = (room: RoomView, ox: number, oy: number): void => {
      if (room.angle && room.rw !== undefined && room.rh !== undefined) {
        ctx.save();
        ctx.translate(ox + room.w / 2, oy + room.h / 2);
        ctx.rotate(room.angle);
        const lw = room.rw + over * 2;
        const lh = room.rh + over * 2;
        ctx.rect(-lw / 2, -lh / 2, lw, lh);
        ctx.restore();
      } else {
        ctx.rect(ox - over, oy - over, room.w + over * 2, room.h + over * 2);
      }
    };
    for (const roof of houseRoofs) {
      if (roof.full) {
        drawHouseRoof(ctx, roof.building);
        if (nightFill) dimRoof(ctx, roof.building, nightFill);
        continue;
      }
      if (roof.rooms.length === 0) continue;
      ctx.save();
      ctx.beginPath();
      for (const room of roof.rooms) addRoomPath(room, room.x, room.y);
      ctx.clip();
      drawHouseRoof(ctx, roof.building);
      if (nightFill) dimRoof(ctx, roof.building, nightFill);
      ctx.restore();
      // crisp roof edge where an opened room cuts into the house; edges
      // shared by two still-closed rooms are internal and stay seamless
      strokeCoverOutline(ctx, roof.rooms, roof.building, over);
    }
  }
}

/** The night wash over one house roof: its turned footprint plus the eaves. */
function dimRoof(ctx: CanvasRenderingContext2D, b: WorldRect, fill: string): void {
  const w = (b.rw ?? b.w) + 10;
  const h = (b.rh ?? b.h) + 10;
  ctx.save();
  ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
  ctx.rotate(b.angle ?? 0);
  ctx.fillStyle = fill;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();
}

/** Stroke only the outer edges of the closed-room union of a house roof. */
function strokeCoverOutline(
  ctx: CanvasRenderingContext2D, rooms: readonly RoomView[], building: WorldRect, over: number
): void {
  const angle = building.angle ?? 0;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const bcx = building.x + building.w / 2;
  const bcy = building.y + building.h / 2;
  const local = rooms.map((room) => {
    const cx = room.x + room.w / 2;
    const cy = room.y + room.h / 2;
    const dx = cx - bcx;
    const dy = cy - bcy;
    const lx = dx * c + dy * s;
    const ly = -dx * s + dy * c;
    const hw = (room.angle && room.rw !== undefined ? room.rw : room.w) / 2 + over;
    const hh = (room.angle && room.rh !== undefined ? room.rh : room.h) / 2 + over;
    return { x0: lx - hw, x1: lx + hw, y0: ly - hh, y1: ly + hh };
  });
  const covered = (x: number, y: number, self: number): boolean => {
    for (let j = 0; j < local.length; j++) {
      if (j === self) continue;
      const q = local[j];
      if (x > q.x0 + 0.01 && x < q.x1 - 0.01 && y > q.y0 + 0.01 && y < q.y1 - 0.01) return true;
    }
    return false;
  };
  ctx.save();
  ctx.translate(bcx, bcy);
  if (angle) ctx.rotate(angle);
  ctx.beginPath();
  for (let i = 0; i < local.length; i++) {
    const r = local[i];
    for (const y of [r.y0, r.y1]) {
      const xs = [r.x0, r.x1];
      for (let j = 0; j < local.length; j++) {
        if (j === i) continue;
        const q = local[j];
        if (q.y0 < y && y < q.y1) {
          if (q.x0 > r.x0 && q.x0 < r.x1) xs.push(q.x0);
          if (q.x1 > r.x0 && q.x1 < r.x1) xs.push(q.x1);
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k++) {
        const a = xs[k];
        const b = xs[k + 1];
        if (b - a < 0.05 || covered((a + b) / 2, y, i)) continue;
        ctx.moveTo(a, y);
        ctx.lineTo(b, y);
      }
    }
    for (const x of [r.x0, r.x1]) {
      const ys = [r.y0, r.y1];
      for (let j = 0; j < local.length; j++) {
        if (j === i) continue;
        const q = local[j];
        if (q.x0 < x && x < q.x1) {
          if (q.y0 > r.y0 && q.y0 < r.y1) ys.push(q.y0);
          if (q.y1 > r.y0 && q.y1 < r.y1) ys.push(q.y1);
        }
      }
      ys.sort((a, b) => a - b);
      for (let k = 0; k + 1 < ys.length; k++) {
        const a = ys[k];
        const b = ys[k + 1];
        if (b - a < 0.05 || covered(x, (a + b) / 2, i)) continue;
        ctx.moveTo(x, a);
        ctx.lineTo(x, b);
      }
    }
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(4,7,8,0.8)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/** Small helper used by the HUD minimap as well as the renderer. */
export function hiddenAt(
  rooms: readonly RoomView[] | undefined, x: number, y: number, pad = 0
): boolean {
  if (!rooms) return false;
  for (const r of rooms) if (pointInRoom(r, x, y, pad)) return true;
  return false;
}

