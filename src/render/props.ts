import { TAU, clamp, hash2, rrPath } from '../core';
import { drawStairs } from './stairs';
import { ENEMIES } from '../sim/config';
import { GARMENT_HALF_H, GARMENT_HALF_W } from '../sim/furniture';
import { CEILING_LAMP, RUG } from '../sim/propFootprint';
import type { Barricade,
  Crate, Flare, Lamp, Pickup, Remain, SimState, WallMark, WeaponId, WeaponWall,
  World, WorldCircle, WorldProp, WorldRect
} from '../sim/types';

/* ============================================================
   props — the street itself. Everything is drawn from primitives
   with a consistent moon-from-the-north-west key light.
   ============================================================ */

const MOON = { x: -0.55, y: -0.83 };

export interface View {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function drawBuilding(ctx: CanvasRenderingContext2D, b: WorldRect): void {
  const { x, y, w, h } = b;
  if (b.interior) {
    drawInteriorFloor(ctx, b);
    return;
  }
  const tone = 0.55 + b.tone * 0.8;

  // long shadow away from the moon
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  rrPath(ctx, x + 16, y + 20, w, h, 4);
  ctx.fill();

  // facade / roof slab
  ctx.fillStyle = `rgb(${(40 * tone) | 0},${(44 * tone) | 0},${(42 * tone) | 0})`;
  rrPath(ctx, x, y, w, h, 4);
  ctx.fill();

  // parapet inner roof
  ctx.fillStyle = `rgb(${(62 * tone) | 0},${(67 * tone) | 0},${(63 * tone) | 0})`;
  rrPath(ctx, x + 7, y + 7, w - 14, h - 14, 3);
  ctx.fill();

  // moonlit edges
  ctx.strokeStyle = 'rgba(184,204,196,0.20)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + 3, y + h - 6);
  ctx.lineTo(x + 3, y + 3);
  ctx.lineTo(x + w - 6, y + 3);
  ctx.stroke();

  // grime streaks
  const streaks = 5;
  for (let i = 0; i < streaks; i++) {
    const sx = x + 12 + hash2(x + i, y, 4) * (w - 24);
    const sh = 20 + hash2(x, y + i, 8) * Math.min(90, h * 0.5);
    ctx.fillStyle = `rgba(10,12,11,${0.10 + hash2(i, x, 2) * 0.12})`;
    ctx.fillRect(sx, y + 8, 3 + hash2(i, y, 6) * 5, sh);
  }

  // roof furniture
  for (const d of b.detail) {
    ctx.fillStyle = 'rgba(8,10,9,0.55)';
    ctx.fillRect(d.x + 4, d.y + 5, d.w, d.h);
    if (d.glass) {
      // dirty skylight catching the moon
      const grad = ctx.createLinearGradient(d.x, d.y, d.x + d.w, d.y + d.h);
      grad.addColorStop(0, 'rgba(140,176,184,0.46)');
      grad.addColorStop(0.5, 'rgba(58,80,86,0.30)');
      grad.addColorStop(1, 'rgba(24,36,40,0.44)');
      ctx.fillStyle = grad;
      ctx.fillRect(d.x, d.y, d.w, d.h);
      ctx.strokeStyle = 'rgba(10,14,14,0.6)';
      ctx.lineWidth = 1;
      ctx.strokeRect(d.x + 0.5, d.y + 0.5, d.w - 1, d.h - 1);
      ctx.beginPath();
      ctx.moveTo(d.x, d.y + d.h / 2);
      ctx.lineTo(d.x + d.w, d.y + d.h / 2);
      ctx.stroke();
    } else {
      ctx.fillStyle = `rgb(${(58 * tone) | 0},${(60 * tone) | 0},${(56 * tone) | 0})`;
      ctx.fillRect(d.x, d.y, d.w, d.h);
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 1;
      for (let yy = d.y + 6; yy < d.y + d.h - 2; yy += 6) {
        ctx.beginPath();
        ctx.moveTo(d.x + 3, yy);
        ctx.lineTo(d.x + d.w - 3, yy);
        ctx.stroke();
      }
    }
  }

  // gravel, vents and tanks make a roof read as a roof
  for (let i = 0; i < 26; i++) {
    const gx = x + 14 + hash2(x + i, y + 3, 12) * (w - 28);
    const gy = y + 14 + hash2(x + 5, y + i, 15) * (h - 28);
    ctx.fillStyle = hash2(i, x, y) < 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.10)';
    ctx.fillRect(gx, gy, 2 + hash2(i, 1, 2) * 3, 2 + hash2(i, 3, 4) * 2);
  }
  if (w > 260 && h > 230) {
    const tx = x + w * 0.76;
    const ty = y + h * 0.28;
    const tr = 14 + hash2(x, y, 7) * 8;
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(tx + 5, ty + 6, tr, tr * 0.8, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#3d4a44';
    ctx.beginPath();
    ctx.arc(tx, ty, tr, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(170,190,178,0.25)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(tx, ty, tr * 0.72, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = '#26302c';
    ctx.beginPath();
    ctx.arc(tx, ty, tr * 0.24, 0, TAU);
    ctx.fill();
  }
  if (w > 300) {
    ctx.strokeStyle = 'rgba(120,134,126,0.30)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x + w * 0.18, y + h * 0.72);
    ctx.lineTo(x + w * 0.18, y + h * 0.44);
    ctx.lineTo(x + w * 0.3, y + h * 0.36);
    ctx.stroke();
  }

  // the one hospital in town has a front you cannot miss from the road
  if (b.tag === 'hospital' && b.door) drawHospitalEntrance(ctx, b);

  // the one hospital in town wears its name on the roof
  if (b.tag === 'hospital') {
    const cx = x + w * 0.5;
    const cy = y + h * 0.74;
    ctx.fillStyle = 'rgba(14,19,18,0.62)';
    ctx.fillRect(cx - 252, cy - 36, 504, 72);
    ctx.strokeStyle = 'rgba(198,214,208,0.26)';
    ctx.lineWidth = 2;
    ctx.strokeRect(cx - 252, cy - 36, 504, 72);
    ctx.fillStyle = 'rgba(198,64,52,0.92)';
    ctx.fillRect(cx - 220, cy - 8, 44, 15);
    ctx.fillRect(cx - 205, cy - 23, 15, 45);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(228,234,226,0.84)';
    ctx.font = '800 26px "Arial Narrow", system-ui, sans-serif';
    ctx.fillText('MERCY GENERAL', cx + 24, cy - 4);
    ctx.font = '700 11px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(198,214,206,0.58)';
    ctx.fillText('EMERGENCY  ·  AMBULANCE BAY  ·  B1 PARKING', cx + 24, cy + 18);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // roof edge highlight + outline
  ctx.strokeStyle = 'rgba(172,192,182,0.16)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x + 9.5, y + 9.5, w - 19, h - 19);
  ctx.strokeStyle = 'rgba(4,6,5,0.85)';
  ctx.lineWidth = 3;
  rrPath(ctx, x, y, w, h, 4);
  ctx.stroke();
}

/** A walk-in building seen with its roof off: worn floor, room scuffs, a mat. */
function drawInteriorFloor(ctx: CanvasRenderingContext2D, b: WorldRect): void {
  if (b.angle && b.rw !== undefined && b.rh !== undefined) {
    // Turn the whole floor, door threshold included, around the house centre.
    ctx.save();
    ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
    ctx.rotate(b.angle);
    const c = Math.cos(b.angle), sn = Math.sin(b.angle);
    let door = b.door;
    if (door) {
      const dx = door.x + door.w / 2 - (b.x + b.w / 2);
      const dy = door.y + door.h / 2 - (b.y + b.h / 2);
      const lx = dx * c + dy * sn;
      const ly = -dx * sn + dy * c;
      const dw = door.rw ?? door.w, dh = door.rh ?? door.h;
      door = { ...door, x: lx - dw / 2, y: ly - dh / 2, w: dw, h: dh };
    }
    const local: WorldRect = {
      ...b, x: -b.rw / 2, y: -b.rh / 2, w: b.rw, h: b.rh,
      angle: 0, rw: undefined, rh: undefined, door
    };
    drawInteriorFloor(ctx, local);
    ctx.restore();
    return;
  }
  const { x, y, w, h } = b;
  ctx.fillStyle = 'rgba(0,0,0,0.52)';
  rrPath(ctx, x + 10, y + 13, w, h, 3);
  ctx.fill();

  const surface = b.floor ?? (hash2(x | 0, y | 0, 41) < 0.34 ? 'wood' : 'tile');
  const base = surface === 'wood'
    ? ['#4e4437', '#433a2e', '#59503f']
    : surface === 'carpet'
      ? ['#424743', '#3a403c', '#4b514c']
      : surface === 'concrete'
        ? ['#454640', '#3d3f39', '#4e5048']
        : ['#484b47', '#3f4240', '#555852'];
  ctx.fillStyle = base[0];
  ctx.fillRect(x, y, w, h);

  // boards, carpet, tile or a bare concrete slab, chosen by the trade
  ctx.strokeStyle = surface === 'carpet' ? 'rgba(12,14,12,0.10)' : 'rgba(12,14,12,0.30)';
  ctx.lineWidth = 1;
  const step = surface === 'wood' ? 22 : surface === 'carpet' ? 0 : surface === 'concrete' ? 0 : 48;
  if (step > 0) {
    for (let yy = y + step; yy < y + h; yy += step) {
      ctx.beginPath();
      ctx.moveTo(x, yy);
      ctx.lineTo(x + w, yy);
      ctx.stroke();
    }
    if (surface === 'tile') {
      for (let xx = x + step; xx < x + w; xx += step) {
        ctx.beginPath();
        ctx.moveTo(xx, y);
        ctx.lineTo(xx, y + h);
        ctx.stroke();
      }
    }
  } else if (surface === 'carpet') {
    for (let i = 0; i < 8; i++) {
      const gx = x + 20 + hash2(x + i, y + 5, 51) * Math.max(1, w - 40);
      const gy = y + 20 + hash2(x + 7, y + i, 57) * Math.max(1, h - 40);
      ctx.fillStyle = 'rgba(190,196,178,0.035)';
      ctx.fillRect(gx, gy, 3 + hash2(i, 3, 2) * 9, 1);
    }
  }

  // water damage, scuffs and the dust of a place nobody cleaned
  for (let i = 0; i < 18; i++) {
    const gx = x + 12 + hash2(x + i, y + 3, 51) * Math.max(1, w - 24);
    const gy = y + 12 + hash2(x + 5, y + i, 57) * Math.max(1, h - 24);
    const gr = 8 + hash2(i, x, y) * 26;
    ctx.fillStyle = `rgba(10,12,10,${0.06 + hash2(i, 2, 7) * 0.12})`;
    ctx.beginPath();
    ctx.ellipse(gx, gy, gr, gr * 0.55, hash2(i, 9, 3) * TAU, 0, TAU);
    ctx.fill();
    if (i % 3 === 0) {
      ctx.fillStyle = base[2];
      ctx.globalAlpha = 0.35;
      ctx.fillRect(gx + 4, gy - 2, 3 + hash2(i, 5, 2) * 6, 1.5);
      ctx.globalAlpha = 1;
    }
  }

  if (b.door) {
    const d = b.door;
    ctx.fillStyle = '#6b6758';
    ctx.fillRect(d.x, d.y, d.w, d.h);
    ctx.fillStyle = 'rgba(20,22,18,0.35)';
    if (d.w > d.h) ctx.fillRect(d.x + 4, d.y + d.h * 0.55, d.w - 8, d.h * 0.3);
    else ctx.fillRect(d.x + d.w * 0.55, d.y + 4, d.w * 0.3, d.h - 8);
    ctx.strokeStyle = 'rgba(210,200,176,0.2)';
    ctx.lineWidth = 1;
    ctx.strokeRect(d.x + 0.5, d.y + 0.5, d.w - 1, d.h - 1);
  }

  if (b.landmark) drawLandmark(ctx, b);

  ctx.strokeStyle = 'rgba(8,10,9,0.82)';
  ctx.lineWidth = 3;
  rrPath(ctx, x, y, w, h, 3);
  ctx.stroke();
}

/** A solid landmark still needs a face: a steeple, a marquee, a motel row. */
function drawLandmark(ctx: CanvasRenderingContext2D, b: WorldRect): void {
  const { x, y, w, h } = b;
  if (b.landmark === 'church') {
    const cx = x + w * 0.3;
    const cy = y + h * 0.42;
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(cx - 26, cy - 24, 68, 68);
    ctx.fillStyle = '#4a4f48';
    ctx.fillRect(cx - 34, cy - 34, 68, 68);
    ctx.fillStyle = '#5c625a';
    ctx.fillRect(cx - 26, cy - 26, 52, 52);
    ctx.fillStyle = '#3a3f3a';
    ctx.beginPath();
    ctx.moveTo(cx - 30, cy - 30);
    ctx.lineTo(cx, cy - 96);
    ctx.lineTo(cx + 30, cy - 30);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(210,220,210,0.25)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - 30, cy - 30);
    ctx.lineTo(cx, cy - 96);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(220,210,180,0.55)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 96);
    ctx.lineTo(cx, cy - 120);
    ctx.moveTo(cx - 10, cy - 110);
    ctx.lineTo(cx + 10, cy - 110);
    ctx.stroke();
    ctx.fillStyle = 'rgba(180,140,90,0.35)';
    ctx.beginPath();
    ctx.arc(cx, cy + 2, 10, 0, TAU);
    ctx.fill();
  } else if (b.landmark === 'cinema') {
    const my = y + h - 26;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(x + 46, my + 8, w - 80, 26);
    ctx.fillStyle = '#2a2620';
    ctx.fillRect(x + 40, my, w - 80, 26);
    ctx.fillStyle = 'rgba(232,180,90,0.55)';
    for (let i = 0; i < 12; i++) ctx.fillRect(x + 52 + i * ((w - 104) / 12), my + 5, 6, 4);
    ctx.fillStyle = 'rgba(240,220,170,0.75)';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('CINEMA', x + w / 2, my + 19);
    ctx.textAlign = 'left';
  } else if (b.landmark === 'motel') {
    for (let i = 0; i < 6; i++) {
      const dx = x + 50 + i * ((w - 100) / 6);
      ctx.fillStyle = '#1c1a16';
      ctx.fillRect(dx, y + h - 16, 34, 12);
      ctx.fillStyle = 'rgba(232,180,90,0.25)';
      ctx.fillRect(dx + 4, y + h - 13, 26, 2);
    }
    ctx.fillStyle = 'rgba(232,120,90,0.55)';
    ctx.fillRect(x + w - 90, y + 18, 60, 26);
    ctx.fillStyle = 'rgba(255,230,190,0.8)';
    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('MOTEL', x + w - 60, y + 36);
    ctx.textAlign = 'left';
  } else if (b.landmark === 'gas') {
    ctx.fillStyle = '#2a2e2a';
    ctx.fillRect(x + w - 70, y + 20, 44, 70);
    ctx.fillStyle = 'rgba(232,180,90,0.6)';
    ctx.fillRect(x + w - 64, y + 28, 32, 10);
    ctx.fillStyle = 'rgba(200,210,200,0.25)';
    ctx.fillRect(x + w - 64, y + 44, 32, 4);
    ctx.fillRect(x + w - 64, y + 54, 24, 4);
    ctx.fillStyle = '#1e2220';
    ctx.fillRect(x + 30, y + h - 18, w - 60, 14);
  } else if (b.landmark === 'station') {
    ctx.fillStyle = 'rgba(232,180,90,0.5)';
    ctx.beginPath();
    ctx.arc(x + w / 2, y + 40, 16, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(30,30,26,0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y + 40);
    ctx.lineTo(x + w / 2, y + 30);
    ctx.moveTo(x + w / 2, y + 40);
    ctx.lineTo(x + w / 2 + 8, y + 44);
    ctx.stroke();
  }
}

/**
 * The only night-dependent part of a building: the lit windows inside its
 * skylights. The body itself bakes once per chunk, this stays per frame.
 */
export function drawBuildingGlow(ctx: CanvasRenderingContext2D, b: WorldRect, night: number): void {
  if (b.interior) return;
  if (night <= 0.4) return;
  if (b.tag === 'hospital' && b.door) {
    const cx = b.door.x + b.door.w / 2;
    const cy = b.y + b.h + 8;
    // the canopy burns steady: the one door you must find should not blink
    const lit = 0.82;
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 170);
    glow.addColorStop(0, `rgba(255,196,104,${(0.20 * night * lit).toFixed(3)})`);
    glow.addColorStop(0.45, `rgba(255,176,82,${(0.10 * night * lit).toFixed(3)})`);
    glow.addColorStop(1, 'rgba(255,160,70,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(cx - 170, cy - 170, 340, 340);
    ctx.fillStyle = `rgba(255,226,164,${(0.55 * night * lit).toFixed(3)})`;
    ctx.fillRect(cx - 84, b.y + b.h + 1, 168, 3);
  }
  for (const d of b.detail) {
    if (!d.glass) continue;
    const lit = hash2(d.x | 0, d.y | 0, 21);
    if (lit >= 0.55) continue;
    // the old window wobble ran 0.64–0.80; a fixed level in that band keeps
    // each lit window its own brightness, and the row is still not flat
    ctx.fillStyle = `rgba(232,178,92,${(0.20 * night * (0.64 + lit * 0.29)).toFixed(3)})`;
    ctx.fillRect(d.x + d.w * 0.12, d.y + d.h * 0.12, d.w * 0.34, d.h * 0.34);
  }
}

/** The ambulance-bay entrance: lit doors, a canopy, a red cross and a
    painted approach lane. This is the one door the player must never miss. */
function drawHospitalEntrance(ctx: CanvasRenderingContext2D, b: WorldRect): void {
  const d = b.door;
  if (!d) return;
  const edge = b.y + b.h;
  const cx = d.x + d.w / 2;
  const laneW = 304;
  const laneH = 78;

  // concrete drop-off apron, clear of the road
  ctx.fillStyle = '#4d554f';
  ctx.fillRect(cx - laneW / 2, edge + 4, laneW, laneH);
  ctx.fillStyle = 'rgba(8,12,10,0.25)';
  ctx.fillRect(cx - laneW / 2, edge + 4, laneW, 4);
  ctx.fillStyle = 'rgba(255,255,255,0.045)';
  for (let i = 0; i < 6; i++) {
    ctx.fillRect(cx - laneW / 2 + 16 + i * 48, edge + 12, 22, 2);
  }

  // red kerb blocks frame the ambulance lane
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#b5483c' : '#c9c7b7';
    ctx.fillRect(cx - laneW / 2 - 8, edge + 8 + i * 14, 7, 12);
    ctx.fillRect(cx + laneW / 2 + 1, edge + 8 + i * 14, 7, 12);
  }

  // painted red drop-off box and two chevrons pointing at the doors
  ctx.strokeStyle = 'rgba(184,72,58,0.72)';
  ctx.lineWidth = 3;
  ctx.strokeRect(cx - 132, edge + 18, 264, 50);
  ctx.fillStyle = 'rgba(208,196,164,0.34)';
  for (const ox of [-46, 46]) {
    ctx.beginPath();
    ctx.moveTo(cx + ox, edge + 50);
    ctx.lineTo(cx + ox - 15, edge + 65);
    ctx.lineTo(cx + ox + 15, edge + 65);
    ctx.closePath();
    ctx.fill();
  }

  // canopy shadow and its open steel frame: the glass doors stay readable
  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.fillRect(cx - 136, edge + 30, 272, 18);
  ctx.strokeStyle = '#6d7972';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx - 134, edge + 4);
  ctx.lineTo(cx + 134, edge + 4);
  ctx.moveTo(cx - 134, edge + 4);
  ctx.lineTo(cx - 134, edge + 40);
  ctx.moveTo(cx + 134, edge + 4);
  ctx.lineTo(cx + 134, edge + 40);
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(158,172,164,0.42)';
  for (let x = cx - 88; x <= cx + 88; x += 44) {
    ctx.beginPath();
    ctx.moveTo(x, edge + 5);
    ctx.lineTo(x, edge + 31);
    ctx.stroke();
  }
  ctx.fillStyle = '#333d38';
  ctx.fillRect(cx - 138, edge + 38, 10, 10);
  ctx.fillRect(cx + 128, edge + 38, 10, 10);

  // glazed double doors, warm light behind them
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(cx - 72, edge - 12, 144, 35);
  ctx.fillStyle = 'rgba(104,158,154,0.62)';
  ctx.fillRect(cx - 66, edge - 8, 63, 26);
  ctx.fillRect(cx + 3, edge - 8, 63, 26);
  ctx.fillStyle = 'rgba(238,198,126,0.28)';
  ctx.fillRect(cx - 58, edge - 4, 47, 18);
  ctx.fillRect(cx + 11, edge - 4, 47, 18);
  ctx.strokeStyle = '#b8a66f';
  ctx.lineWidth = 2;
  ctx.strokeRect(cx - 66.5, edge - 8.5, 64, 27);
  ctx.strokeRect(cx + 2.5, edge - 8.5, 64, 27);
  ctx.fillStyle = '#d9cba6';
  ctx.fillRect(cx - 3, edge - 6, 2, 22);
  ctx.fillRect(cx + 1, edge - 6, 2, 22);

  // the illuminated emergency sign sits above the canopy
  const sw = 264;
  const sy = edge - 58;
  ctx.fillStyle = 'rgba(10,16,14,0.92)';
  ctx.fillRect(cx - sw / 2, sy, sw, 38);
  ctx.strokeStyle = 'rgba(196,72,56,0.9)';
  ctx.lineWidth = 2;
  ctx.strokeRect(cx - sw / 2 + 0.5, sy + 0.5, sw - 1, 37);
  ctx.fillStyle = 'rgba(200,54,42,0.96)';
  ctx.fillRect(cx - 116, sy + 9, 18, 20);
  ctx.fillRect(cx - 109, sy + 3, 4, 32);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f0e8d2';
  ctx.font = '800 20px "Arial Narrow", system-ui, sans-serif';
  ctx.fillText('EMERGENCY', cx + 18, sy + 16);
  ctx.fillStyle = 'rgba(232,180,90,0.78)';
  ctx.font = '700 9px ui-monospace, monospace';
  ctx.fillText('AMBULANCE  ·  ENTRANCE', cx + 18, sy + 30);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // a low light bar under the canopy
  ctx.fillStyle = 'rgba(255,212,140,0.42)';
  ctx.fillRect(cx - 84, edge + 2, 168, 3);
}

export function drawFence(ctx: CanvasRenderingContext2D, r: WorldRect): void {
  const horiz = r.w > r.h;
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.fillRect(r.x + 5, r.y + 6, r.w, r.h);
  // posts
  const step = 54;
  ctx.fillStyle = '#4c5149';
  if (horiz) {
    for (let x = r.x; x <= r.x + r.w; x += step) ctx.fillRect(x - 2, r.y - 4, 4, r.h + 8);
  } else {
    for (let y = r.y; y <= r.y + r.h; y += step) ctx.fillRect(r.x - 4, y - 2, r.w + 8, 4);
  }
  // mesh
  ctx.strokeStyle = 'rgba(150,162,150,0.24)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (horiz) {
    for (let x = r.x; x <= r.x + r.w; x += 11) {
      ctx.moveTo(x, r.y);
      ctx.lineTo(x + 16, r.y + r.h);
    }
    ctx.moveTo(r.x, r.y + r.h / 2);
    ctx.lineTo(r.x + r.w, r.y + r.h / 2);
  } else {
    for (let y = r.y; y <= r.y + r.h; y += 11) {
      ctx.moveTo(r.x, y);
      ctx.lineTo(r.x + r.w, y + 16);
    }
    ctx.moveTo(r.x + r.w / 2, r.y);
    ctx.lineTo(r.x + r.w / 2, r.y + r.h);
  }
  ctx.stroke();
  ctx.fillStyle = 'rgba(60,66,58,0.55)';
  ctx.fillRect(r.x, r.y, r.w, r.h);
}

export function drawContainer(ctx: CanvasRenderingContext2D, r: WorldRect): void {
  const col = r.color || '#3e5a52';
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  rrPath(ctx, r.x + 10, r.y + 12, r.w, r.h, 2);
  ctx.fill();
  ctx.fillStyle = col;
  rrPath(ctx, r.x, r.y, r.w, r.h, 2);
  ctx.fill();
  // corrugation
  ctx.strokeStyle = 'rgba(0,0,0,0.32)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (r.w > r.h) {
    for (let x = r.x + 7; x < r.x + r.w; x += 9) {
      ctx.moveTo(x, r.y + 4);
      ctx.lineTo(x, r.y + r.h - 4);
    }
  } else {
    for (let y = r.y + 7; y < r.y + r.h; y += 9) {
      ctx.moveTo(r.x + 4, y);
      ctx.lineTo(r.x + r.w - 4, y);
    }
  }
  ctx.stroke();
  // rust
  for (let i = 0; i < 8; i++) {
    const rx = r.x + hash2(i, r.x | 0, 3) * r.w;
    const ry = r.y + hash2(i, r.y | 0, 5) * r.h;
    ctx.fillStyle = `rgba(${86 + hash2(i, 1, 1) * 40 | 0},${44 + hash2(i, 2, 2) * 20 | 0},${26 | 0},${0.16 + hash2(i, 3, 3) * 0.22})`;
    ctx.beginPath();
    ctx.ellipse(rx, ry, 4 + hash2(i, 4, 4) * 12, 3 + hash2(i, 5, 5) * 7, hash2(i, 6, 6) * TAU, 0, TAU);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(6,8,7,0.8)';
  ctx.lineWidth = 2.5;
  rrPath(ctx, r.x, r.y, r.w, r.h, 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(200,214,200,0.14)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(r.x + 2, r.y + r.h - 2);
  ctx.lineTo(r.x + 2, r.y + 2);
  ctx.lineTo(r.x + r.w - 2, r.y + 2);
  ctx.stroke();
}

export function drawCar(ctx: CanvasRenderingContext2D, r: WorldRect): void {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const horiz = r.w > r.h;
  const col = r.color || '#56616b';
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((r.angle ?? 0) + (horiz ? 0 : Math.PI / 2));
  const w = horiz ? r.w : r.h;
  const h = horiz ? r.h : r.w;

  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  rrPath(ctx, -w / 2 + 6, -h / 2 + 8, w, h, 9);
  ctx.fill();

  // tyres
  ctx.fillStyle = '#15171a';
  ctx.fillRect(-w / 2 + 6, -h / 2 - 2, 14, 6);
  ctx.fillRect(w / 2 - 20, -h / 2 - 2, 14, 6);
  ctx.fillRect(-w / 2 + 6, h / 2 - 4, 14, 6);
  ctx.fillRect(w / 2 - 20, h / 2 - 4, 14, 6);

  // body
  const grad = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  grad.addColorStop(0, shade(col, 1.25));
  grad.addColorStop(0.45, col);
  grad.addColorStop(1, shade(col, 0.62));
  ctx.fillStyle = grad;
  rrPath(ctx, -w / 2, -h / 2, w, h, 8);
  ctx.fill();

  // cabin glass
  ctx.fillStyle = 'rgba(126,156,164,0.30)';
  rrPath(ctx, -w * 0.16, -h / 2 + 4, w * 0.34, h - 8, 4);
  ctx.fill();
  ctx.fillStyle = 'rgba(18,26,28,0.6)';
  rrPath(ctx, -w * 0.05, -h / 2 + 6, w * 0.14, h - 12, 3);
  ctx.fill();

  // bonnet & boot lines
  ctx.strokeStyle = 'rgba(0,0,0,0.4)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(-w * 0.34, -h / 2 + 4);
  ctx.lineTo(-w * 0.34, h / 2 - 4);
  ctx.moveTo(w * 0.3, -h / 2 + 4);
  ctx.lineTo(w * 0.3, h / 2 - 4);
  ctx.stroke();

  // rust bloom
  ctx.fillStyle = 'rgba(96,52,30,0.30)';
  ctx.beginPath();
  ctx.ellipse(w * 0.24, h * 0.1, w * 0.15, h * 0.24, 0.4, 0, TAU);
  ctx.fill();

  // rim light
  ctx.strokeStyle = 'rgba(206,222,214,0.22)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-w / 2 + 4, h / 2 - 2);
  ctx.lineTo(-w / 2 + 4, -h / 2 + 2);
  ctx.lineTo(w / 2 - 6, -h / 2 + 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(5,7,8,0.85)';
  ctx.lineWidth = 2.2;
  rrPath(ctx, -w / 2, -h / 2, w, h, 8);
  ctx.stroke();
  ctx.restore();
}

function shade(hex: string, mul: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = clamp(((n >> 16) & 255) * mul, 0, 255) | 0;
  const g = clamp(((n >> 8) & 255) * mul, 0, 255) | 0;
  const b = clamp((n & 255) * mul, 0, 255) | 0;
  return `rgb(${r},${g},${b})`;
}

export function drawTree(ctx: CanvasRenderingContext2D, t: WorldCircle): void {
  const r = t.r;
  ctx.fillStyle = 'rgba(0,0,0,0.38)';
  ctx.beginPath();
  ctx.ellipse(t.x + MOON.x * -r * 0.7, t.y + MOON.y * -r * 0.7 + r * 0.3, r * 1.05, r * 0.9, 0, 0, TAU);
  ctx.fill();

  // trunk
  ctx.fillStyle = '#2c2419';
  ctx.beginPath();
  ctx.arc(t.x + r * 0.1, t.y + r * 0.2, r * 0.22, 0, TAU);
  ctx.fill();

  // canopy: layered blobs
  const seed = Math.floor(t.seed * 10000);
  for (let layer = 0; layer < 3; layer++) {
    const scale = 1 - layer * 0.22;
    const ox = (hash2(seed, layer, 1) - 0.5) * r * 0.3;
    const oy = (hash2(seed, layer, 2) - 0.5) * r * 0.3;
    const col = layer === 0 ? '#22301a' : layer === 1 ? '#2e3e24' : '#3d502e';
    ctx.fillStyle = col;
    ctx.beginPath();
    const points = 7;
    for (let i = 0; i <= points; i++) {
      const a = (i / points) * TAU;
      const rr = r * scale * (0.78 + hash2(seed + i, layer, 3) * 0.34);
      const px = t.x + ox + Math.cos(a) * rr;
      const py = t.y + oy + Math.sin(a) * rr * 0.92;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }
  // moonlit crown
  ctx.fillStyle = 'rgba(146,188,132,0.22)';
  ctx.beginPath();
  ctx.ellipse(t.x - r * 0.28, t.y - r * 0.3, r * 0.5, r * 0.36, -0.5, 0, TAU);
  ctx.fill();
  // dead branches
  ctx.strokeStyle = 'rgba(24,20,14,0.8)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(t.x, t.y + r * 0.2);
  ctx.lineTo(t.x + r * 0.55, t.y - r * 0.5);
  ctx.stroke();
}

export function drawBush(ctx: CanvasRenderingContext2D, b: WorldCircle): void {
  const r = b.r;
  const seed = Math.floor(b.seed * 1000);
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath();
  ctx.ellipse(b.x + 3, b.y + 4, r * 1.05, r * 0.7, 0, 0, TAU);
  ctx.fill();
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i === 0 ? '#1d2818' : i === 1 ? '#28351f' : '#324126';
    const a = hash2(seed, i, 1) * TAU;
    const d = hash2(seed, i, 2) * r * 0.4;
    ctx.beginPath();
    ctx.ellipse(b.x + Math.cos(a) * d, b.y + Math.sin(a) * d, r * (0.55 + hash2(seed, i, 3) * 0.3), r * 0.5, a, 0, TAU);
    ctx.fill();
  }
}

export function drawRock(ctx: CanvasRenderingContext2D, rk: WorldCircle): void {
  const r = rk.r;
  const seed = Math.floor(rk.seed * 7000);
  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.beginPath();
  ctx.ellipse(rk.x + 4, rk.y + 5, r * 1.05, r * 0.8, 0, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  const pts = 7;
  for (let i = 0; i <= pts; i++) {
    const a = (i / pts) * TAU;
    const rr = r * (0.78 + hash2(seed, i, 4) * 0.4);
    const px = rk.x + Math.cos(a) * rr;
    const py = rk.y + Math.sin(a) * rr * 0.86;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  const grad = ctx.createLinearGradient(rk.x - r, rk.y - r, rk.x + r, rk.y + r);
  grad.addColorStop(0, '#5c635e');
  grad.addColorStop(0.6, '#3d4340');
  grad.addColorStop(1, '#23282a');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = 'rgba(8,10,10,0.7)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.fillStyle = 'rgba(190,206,196,0.14)';
  ctx.beginPath();
  ctx.ellipse(rk.x - r * 0.25, rk.y - r * 0.3, r * 0.4, r * 0.24, -0.6, 0, TAU);
  ctx.fill();
}

export function drawFountain(ctx: CanvasRenderingContext2D, f: WorldCircle): void {
  const r = f.r;
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath();
  ctx.ellipse(f.x + 6, f.y + 8, r * 1.05, r * 0.85, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#5a5f58';
  ctx.beginPath();
  ctx.arc(f.x, f.y, r, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#6a7068';
  ctx.beginPath();
  ctx.arc(f.x, f.y, r * 0.9, 0, TAU);
  ctx.fill();
  const grad = ctx.createRadialGradient(f.x - r * 0.2, f.y - r * 0.2, 0, f.x, f.y, r * 0.8);
  grad.addColorStop(0, 'rgba(120,160,160,0.55)');
  grad.addColorStop(1, 'rgba(40,70,72,0.6)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(f.x, f.y, r * 0.78, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(190,220,210,0.25)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(f.x, f.y, r * (0.25 + i * 0.18), 0, TAU);
    ctx.stroke();
  }
  ctx.fillStyle = '#4a4f48';
  ctx.beginPath();
  ctx.arc(f.x, f.y, r * 0.16, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200,230,220,0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(f.x, f.y);
  ctx.lineTo(f.x, f.y - r * 0.5);
  ctx.stroke();
  ctx.fillStyle = 'rgba(200,230,220,0.25)';
  ctx.beginPath();
  ctx.arc(f.x, f.y - r * 0.5, r * 0.12, 0, TAU);
  ctx.fill();
}

export function drawPond(ctx: CanvasRenderingContext2D, p: WorldCircle): void {
  const r = p.r;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath();
  ctx.ellipse(p.x + 5, p.y + 7, r * 1.05, r * 0.9, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#3a3a2e';
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, r, r * 0.86, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#2a3436';
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, r * 0.9, r * 0.76, 0, 0, TAU);
  ctx.fill();
  const grad = ctx.createRadialGradient(p.x - r * 0.2, p.y - r * 0.2, 0, p.x, p.y, r * 0.8);
  grad.addColorStop(0, 'rgba(60,90,92,0.55)');
  grad.addColorStop(1, 'rgba(18,30,32,0.75)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, r * 0.82, r * 0.68, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = 'rgba(170,210,200,0.12)';
  ctx.beginPath();
  ctx.ellipse(p.x - r * 0.25, p.y - r * 0.2, r * 0.3, r * 0.08, -0.4, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(80,90,50,0.6)';
  ctx.lineWidth = 2;
  const seed = Math.floor(p.seed * 999);
  for (let i = 0; i < 10; i++) {
    const a = hash2(seed, i, 3) * TAU;
    const d = r * (0.82 + hash2(seed, i, 5) * 0.12);
    const x = p.x + Math.cos(a) * d;
    const y = p.y + Math.sin(a) * d * 0.8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (hash2(i, 2, 7) - 0.5) * 6, y - 10 - hash2(i, 4, 9) * 8);
    ctx.stroke();
  }
}

export function drawWatertower(ctx: CanvasRenderingContext2D, w: WorldCircle): void {
  const r = w.r;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(w.x + r * 0.35, w.y + r * 0.4, r * 1.05, r * 0.8, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#3a3f3a';
  ctx.lineWidth = 8;
  for (const [dx, dy] of [[-0.8, -0.8], [0.8, -0.8], [-0.8, 0.8], [0.8, 0.8]]) {
    ctx.beginPath();
    ctx.moveTo(w.x + dx * r, w.y + dy * r);
    ctx.lineTo(w.x + dx * r * 0.62, w.y + dy * r * 0.62);
    ctx.stroke();
  }
  ctx.fillStyle = '#4a4f48';
  ctx.beginPath();
  ctx.arc(w.x, w.y, r * 0.62, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#5c625a';
  ctx.beginPath();
  ctx.arc(w.x - r * 0.08, w.y - r * 0.08, r * 0.52, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#3a3f3a';
  ctx.beginPath();
  ctx.arc(w.x, w.y, r * 0.3, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(210,216,200,0.2)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(w.x, w.y, r * 0.62, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(180,190,180,0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w.x + r * 0.62, w.y);
  ctx.lineTo(w.x + r * 0.9, w.y);
  ctx.stroke();
}

export function drawBarrel(ctx: CanvasRenderingContext2D, x: number, y: number, seed: number): void {
  const r = 12;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(x + 4, y + 5, r * 1.05, r * 0.8, 0, 0, TAU);
  ctx.fill();
  const grad = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
  grad.addColorStop(0, '#a4473a');
  grad.addColorStop(0.55, '#7d2f26');
  grad.addColorStop(1, '#48201b');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(20,10,8,0.8)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(230,180,150,0.22)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.6, 0, TAU);
  ctx.stroke();
  // hazmat mark
  ctx.fillStyle = `rgba(240,214,120,${0.3 + hash2(seed | 0, 1, 1) * 0.3})`;
  ctx.beginPath();
  ctx.moveTo(x, y - 5);
  ctx.lineTo(x + 4, y + 3);
  ctx.lineTo(x - 4, y + 3);
  ctx.closePath();
  ctx.fill();
}

export function drawCrate(ctx: CanvasRenderingContext2D, c: Crate): void {
  // a cache marker burns steady. A pulse would read as a moving light, and only
  // fire, flares, fuses and monster auras are allowed to move.
  const size = 16;
  ctx.fillStyle = 'rgba(150,210,120,0.11)';
  ctx.beginPath();
  ctx.arc(c.x, c.y, size + 15.5, 0, TAU);
  ctx.fill();

  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  rrPath(ctx, -size + 4, -size + 6, size * 2, size * 2, 3);
  ctx.fill();
  ctx.fillStyle = '#5f4a2f';
  rrPath(ctx, -size, -size, size * 2, size * 2, 3);
  ctx.fill();
  ctx.fillStyle = '#4a3823';
  ctx.fillRect(-size, -3, size * 2, 5);
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-size, -size);
  ctx.lineTo(size, size);
  ctx.moveTo(size, -size);
  ctx.lineTo(-size, size);
  ctx.stroke();
  ctx.strokeStyle = '#8b7048';
  ctx.lineWidth = 2;
  rrPath(ctx, -size, -size, size * 2, size * 2, 3);
  ctx.stroke();
  ctx.fillStyle = c.kind === 'medkit' ? '#cfe0c8' : c.kind === 'flare' ? '#e0705a' : '#e0c98a';
  ctx.fillRect(-4, -4, 8, 8);
  ctx.restore();
}

function drawGunIcon(ctx: CanvasRenderingContext2D, id: WeaponId): void {
  ctx.fillStyle = '#dfe6d4';
  if (id === 'shotgun') {
    ctx.fillRect(-20, -2, 40, 4);
    ctx.fillRect(-20, -1, 10, 9);
    ctx.fillRect(8, -4, 12, 3);
  } else if (id === 'rifle') {
    ctx.fillRect(-22, -2, 44, 4);
    ctx.fillRect(-8, 2, 9, 5);
    ctx.fillRect(4, -6, 8, 3);
    ctx.fillRect(14, 2, 3, 7);
  } else if (id === 'smg') {
    ctx.fillRect(-18, -2, 36, 4);
    ctx.fillRect(-6, 2, 7, 7);
    ctx.fillRect(-3, -6, 6, 2);
  } else if (id === 'molotov') {
    ctx.fillRect(-5, -6, 10, 14);
    ctx.fillRect(-2, -11, 4, 5);
    ctx.fillStyle = '#e8903a';
    ctx.fillRect(-3, -13, 6, 3);
  } else if (id === 'frag' || id === 'smoke') {
    ctx.fillRect(-8, -9, 16, 18);
    ctx.fillStyle = '#3a4338';
    ctx.fillRect(-4, -11, 8, 3);
    ctx.fillStyle = id === 'frag' ? '#e0705a' : '#a8b8ac';
    ctx.fillRect(-5, -2, 10, 3);
  } else {
    ctx.fillRect(-12, -2, 24, 4);
    ctx.fillRect(-4, 2, 5, 5);
  }
}

/** A gun-shop shelf: a stack of ammo boxes, or a noisemaker on a hook. */
function drawStockIcon(ctx: CanvasRenderingContext2D, stock: 'ammo' | 'lure'): void {
  if (stock === 'ammo') {
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = i === 1 ? '#a8823c' : '#8a6a30';
      ctx.fillRect(-19 + i * 13, -7, 11, 14);
      ctx.fillStyle = '#e8d6a0';
      ctx.fillRect(-17 + i * 13, -2, 7, 3);
    }
    return;
  }
  ctx.fillStyle = '#5d6468';
  ctx.fillRect(-7, -6, 14, 12);
  ctx.fillStyle = '#d8cfb6';
  ctx.beginPath();
  ctx.arc(0, 0, 4.4, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#ff3b2e';
  ctx.beginPath();
  ctx.arc(0, -8.5, 2, 0, TAU);
  ctx.fill();
}

/** A gun left on a floor: lying at an angle, with a faint amber ring so it
    reads as something to pick up once the room is open. */
export function drawFloorWeapon(
  ctx: CanvasRenderingContext2D, f: { x: number; y: number; angle: number; weapon: WeaponId }, time: number
): void {
  const pulse = 0.5 + 0.5 * Math.sin(time * 3 + f.x * 0.01);
  ctx.save();
  ctx.translate(f.x, f.y);
  ctx.strokeStyle = `rgba(232,180,90,${(0.25 + pulse * 0.3).toFixed(3)})`;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(0, 0, 26, 0, TAU);
  ctx.stroke();
  ctx.rotate(f.angle);
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.save();
  ctx.translate(2, 3);
  drawGunShadow(ctx, f.weapon);
  ctx.restore();
  drawGunIcon(ctx, f.weapon);
  ctx.restore();
}

function drawGunShadow(ctx: CanvasRenderingContext2D, id: WeaponId): void {
  const len = id === 'rifle' ? 44 : id === 'shotgun' ? 40 : id === 'smg' ? 36 : id === 'frag' || id === 'smoke' || id === 'molotov' ? 16 : 24;
  ctx.fillRect(-len / 2, -4, len, 8);
}

/** Measured price tags, keyed by their text: the same few labels every frame. */
const wallLabelW = new Map<string, number>();

/** A gun rack bolted to a building wall, with its cash price. */
export function drawWeaponWall(
  ctx: CanvasRenderingContext2D, w: WeaponWall, cash: number
): void {
  ctx.save();
  ctx.translate(w.x, w.y);
  ctx.rotate(w.angle);
  if (!w.sold && cash >= w.price) {
    // the affordable marker holds still: a price glow is not a light source
    ctx.fillStyle = 'rgba(232,180,90,0.08)';
    ctx.beginPath();
    ctx.arc(0, 0, 36, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  rrPath(ctx, -30, -14, 60, 28, 3);
  ctx.fill();
  ctx.fillStyle = w.sold ? '#252b26' : '#3a4338';
  rrPath(ctx, -28, -12, 56, 24, 2);
  ctx.fill();
  ctx.strokeStyle = w.sold ? 'rgba(130,140,130,0.25)' : 'rgba(232,180,90,0.55)';
  ctx.lineWidth = 1.5;
  rrPath(ctx, -28, -12, 56, 24, 2);
  ctx.stroke();
  if (!w.sold && w.stock) {
    drawStockIcon(ctx, w.stock);
  } else if (!w.sold) {
    drawGunIcon(ctx, w.weapon);
    ctx.strokeStyle = 'rgba(232,180,90,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-22, -9);
    ctx.lineTo(-22, 9);
    ctx.moveTo(22, -9);
    ctx.lineTo(22, 9);
    ctx.stroke();
  }
  ctx.restore();

  const tx = w.x + w.nx * 26;
  const ty = w.y + w.ny * 26;
  const label = w.sold ? 'SOLD' : '$' + w.price;
  ctx.font = '700 8px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let tw = wallLabelW.get(label);
  if (tw === undefined) {
    if (wallLabelW.size > 32) wallLabelW.clear();
    tw = ctx.measureText(label).width;
    wallLabelW.set(label, tw);
  }
  tw += 8;
  ctx.fillStyle = 'rgba(6,10,8,0.72)';
  ctx.fillRect(tx - tw / 2, ty - 6, tw, 12);
  ctx.fillStyle = w.sold
    ? 'rgba(160,170,160,0.35)'
    : cash >= w.price ? 'rgba(232,180,90,0.95)' : 'rgba(196,85,62,0.8)';
  ctx.fillText(label, tx, ty);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

export function drawPickup(ctx: CanvasRenderingContext2D, k: Pickup, time: number): void {
  const bob = Math.sin(time * 3.4 + k.bob) * 2.5;
  const y = k.y + bob;
  ctx.fillStyle = 'rgba(0,0,0,0.36)';
  ctx.beginPath();
  ctx.ellipse(k.x + 2, k.y + 6, 10, 5, 0, 0, TAU);
  ctx.fill();
  ctx.save();
  ctx.translate(k.x, y);
  if (k.kind === 'ammo') {
    ctx.fillStyle = '#8a7238';
    rrPath(ctx, -8, -6, 16, 12, 2);
    ctx.fill();
    ctx.fillStyle = '#d9c274';
    ctx.fillRect(-6, -4, 12, 3);
    ctx.fillStyle = '#4a3f22';
    ctx.fillRect(-6, 1, 12, 2);
  } else if (k.kind === 'medkit') {
    ctx.fillStyle = '#d6ded2';
    rrPath(ctx, -8, -7, 16, 14, 2);
    ctx.fill();
    ctx.fillStyle = '#b4463a';
    ctx.fillRect(-1.8, -4, 3.6, 8);
    ctx.fillRect(-5, -1.8, 10, 3.6);
  } else if (k.kind === 'flare') {
    ctx.fillStyle = '#7a2620';
    rrPath(ctx, -4, -9, 8, 18, 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,140,70,0.35)';
    ctx.beginPath();
    ctx.arc(0, -10, 7, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#ffd0a0';
    ctx.beginPath();
    ctx.arc(0, -11, 2.4 + Math.sin(time * 12 + k.bob) * 0.5, 0, TAU);
    ctx.fill();
  } else {
    ctx.fillStyle = '#4e5d3a';
    rrPath(ctx, -6, -8, 12, 16, 3);
    ctx.fill();
    ctx.fillStyle = '#9fb070';
    ctx.fillRect(-3, -6, 6, 3);
    ctx.fillStyle = '#e0c98a';
    ctx.fillRect(-2, -1, 4, 5);
  }
  ctx.restore();
}

/** The flare's ground pool: the same radial ramp every frame, so it is baked
    once and scaled. The flicker rides on globalAlpha, which multiplies it. */
let flareGlow: HTMLCanvasElement | null = null;
function flareGlowSprite(): HTMLCanvasElement {
  if (flareGlow) return flareGlow;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(255,180,90,0.34)');
  grad.addColorStop(0.55, 'rgba(255,100,45,0.13)');
  grad.addColorStop(1, 'rgba(255,60,20,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  flareGlow = c;
  return c;
}

export function drawFlare(ctx: CanvasRenderingContext2D, f: Flare, time: number): void {
  if (f.lure) {
    drawLure(ctx, f, time);
    return;
  }
  const flick = 0.8 + Math.sin(time * 17 + f.seed * 41) * 0.12 + Math.sin(time * 6.4 + f.seed * 13) * 0.08;
  const fade = Math.min(1, f.life / 2.5);
  ctx.save();
  ctx.translate(f.x, f.y);
  // a hot pool on the ground; the lighting layer casts the real shadowed light
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = clamp(flick * fade, 0, 1);
  ctx.drawImage(flareGlowSprite(), -30, -30, 60, 60);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.rotate(f.seed * TAU);
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(3, 4, 7, 4, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#7a2620';
  rrPath(ctx, -4, -10, 8, 20, 2);
  ctx.fill();
  ctx.fillStyle = '#b4463a';
  ctx.fillRect(-2, -7, 4, 8);
  ctx.fillStyle = '#f0c98a';
  ctx.fillRect(-1.5, 3, 3, 5);
  ctx.fillStyle = `rgba(255,120,54,${(0.7 * flick * fade).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(0, -14, 4.5, 0, TAU);
  ctx.fill();
  ctx.fillStyle = `rgba(255,244,190,${(flick * fade).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(0, -13, 2.2, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** The steady output of every lamp, as a fraction of full. The drawn fixture
    and the light pool it casts both multiply their base level by this one
    value, so a lamp can never show one brightness and cast another. It is the
    mean of the old per-lamp sine wobble, so a room reads as bright as before. */
export const LAMP_LEVEL = 0.86;

/** How far a street lamp has come on as the street darkens. The fixture head
    and the pool it casts both scale by this one curve, so a lamp at dusk can
    never show a full head above a half-lit pool. */
export function lampNight(night: number): number {
  return clamp(night * 1.4, 0, 1);
}

/** The one owner of every lamp's light. A fixture's alpha, its halo's alpha
    and the intensity of the pool it casts all come from this call, so the
    fixture and its own pool cannot drift apart. `tube` holds one level all
    night; a street head fades in on `lampNight` as the street darkens. */
export interface LampLight {
  /** alpha of the fixture body */
  fixture: number;
  /** alpha of the soft halo around the fixture */
  halo: number;
  /** intensity of the light pool the lamp casts */
  pool: number;
}

const TUBE_LEVEL = 0.9 * LAMP_LEVEL;       // 0.774
const TUBE_HALO_LEVEL = 0.13 * LAMP_LEVEL; // 0.112
/** Drawn head and halo at full night. The base is the old steady mean. */
const HEAD_LEVEL = 0.5;
const HEAD_HALO_LEVEL = 0.16;
const STREET_POOL_LEVEL = 0.88 * LAMP_LEVEL;

export function lampLight(kind: 'street' | 'ceiling', night: number): LampLight {
  if (kind === 'ceiling') {
    return { fixture: TUBE_LEVEL, halo: TUBE_HALO_LEVEL, pool: TUBE_LEVEL };
  }
  const ramp = lampNight(night);
  return { fixture: HEAD_LEVEL * ramp, halo: HEAD_HALO_LEVEL * ramp, pool: STREET_POOL_LEVEL * ramp };
}

/** Fixture colours: the tube level is fixed, so its two strings are built
    once from the same owner; the street head rides globalAlpha because its
    level follows dusk. */
const TUBE_LIGHT = lampLight('ceiling', 0);
const TUBE_GLOW = `rgba(234,242,224,${TUBE_LIGHT.fixture.toFixed(3)})`;
const TUBE_HALO = `rgba(206,230,224,${TUBE_LIGHT.halo.toFixed(3)})`;
const HEAD_GLOW = 'rgb(255,214,140)';

/** A lamp burns steady: a tube, a street head and the hospital canopy all hold
    one level all night. Fire, a flare and a grenade fuse still move, because
    those do. */
export function drawLamp(
  ctx: CanvasRenderingContext2D, x: number, y: number, night: number,
  broken: boolean, kind: 'street' | 'ceiling' = 'street'
): void {
  const light = lampLight(kind, night);
  if (kind === 'ceiling') {
    // a flat ceiling tube seen from above: no pole, no head, just a fixture
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(x - CEILING_LAMP.fixtureW / 2, y - CEILING_LAMP.fixtureH / 2,
      CEILING_LAMP.fixtureW, CEILING_LAMP.fixtureH);
    if (broken) {
      ctx.fillStyle = '#232a28';
      ctx.fillRect(x - CEILING_LAMP.tubeW / 2, y - CEILING_LAMP.tubeH / 2,
        CEILING_LAMP.tubeW, CEILING_LAMP.tubeH);
      ctx.strokeStyle = 'rgba(150,166,160,0.3)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x - 8, y - 4);
      ctx.lineTo(x + 4, y + 3);
      ctx.moveTo(x + 1, y - 5);
      ctx.lineTo(x - 5, y + 4);
      ctx.stroke();
      return;
    }
    ctx.fillStyle = TUBE_GLOW;
    ctx.fillRect(x - CEILING_LAMP.tubeW / 2, y - CEILING_LAMP.tubeH / 2,
      CEILING_LAMP.tubeW, CEILING_LAMP.tubeH);
    ctx.fillStyle = TUBE_HALO;
    ctx.fillRect(x - CEILING_LAMP.haloW / 2, y - CEILING_LAMP.haloH / 2,
      CEILING_LAMP.haloW, CEILING_LAMP.haloH);
    return;
  }
  const on = night > 0.18 && !broken;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(x + 8, y + 8, 9, 5, 0, 0, TAU);
  ctx.fill();
  // pole: the same 5 px stub a butt-capped stroke drew, in one call
  ctx.fillStyle = '#3a3f3a';
  ctx.fillRect(x - 2.5, y - 4, 5, 4);
  ctx.fillStyle = '#4a504a';
  ctx.beginPath();
  ctx.arc(x, y, 7, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#252a26';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // head glow, on the same dusk ramp and level as the pool it casts
  if (on) {
    ctx.save();
    ctx.fillStyle = HEAD_GLOW;
    ctx.globalAlpha = light.fixture;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = light.halo;
    ctx.beginPath();
    ctx.arc(x, y, 16, 0, TAU);
    ctx.fill();
    ctx.restore();
  } else {
    ctx.fillStyle = 'rgba(70,74,70,0.9)';
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, TAU);
    ctx.fill();
  }
}

/** Street lamps in view: the unlit ones share five paints — a path per part —
    because every lamp in that state uses the same colour. Lit lamps keep the
    per-lamp draw. Lamps never overlap, so the order between them is free. */
const UNLIT_LAMPS: Lamp[] = [];
export function drawStreetLamps(
  ctx: CanvasRenderingContext2D, lamps: readonly Lamp[], night: number, blackout: boolean
): void {
  if (lamps.length === 0) return;
  const unlit = UNLIT_LAMPS;
  unlit.length = 0;
  for (const l of lamps) {
    if (night > 0.18 && !blackout && !l.broken) drawLamp(ctx, l.x, l.y, night, false, 'street');
    else unlit.push(l);
  }
  if (unlit.length === 0) return;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  for (const l of unlit) {
    ctx.moveTo(l.x + 17, l.y + 8);
    ctx.ellipse(l.x + 8, l.y + 8, 9, 5, 0, 0, TAU);
  }
  ctx.fill();
  // one fillRect per pole keeps the exact same AA as the single draw; a rect
  // in a path rasterised half a level differently on its fractional edges
  ctx.fillStyle = '#3a3f3a';
  for (const l of unlit) ctx.fillRect(l.x - 2.5, l.y - 4, 5, 4);
  ctx.fillStyle = '#4a504a';
  ctx.beginPath();
  for (const l of unlit) {
    ctx.moveTo(l.x + 7, l.y);
    ctx.arc(l.x, l.y, 7, 0, TAU);
  }
  ctx.fill();
  ctx.strokeStyle = '#252a26';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = 'rgba(70,74,70,0.9)';
  ctx.beginPath();
  for (const l of unlit) {
    ctx.moveTo(l.x + 4, l.y);
    ctx.arc(l.x, l.y, 4, 0, TAU);
  }
  ctx.fill();
}

/* ============================================================
   hospital interior — walls, beds, cribs and the stair flight
   ============================================================ */

/** Blood on the walls: palms at the corridor line and long drags along the rooms. */
export function drawWallMarks(
  ctx: CanvasRenderingContext2D, world: World, x0: number, y0: number, x1: number, y1: number
): void {
  const marks = world.wallMarks;
  if (!marks) return;
  drawMarkSet(ctx, marks, x0, y0, x1, y1);
}

/** Runtime feeding spatter: the same hand and drag paint, added to the wall
    while a real corpse is consumed. */
export function drawFeedMarks(
  ctx: CanvasRenderingContext2D, marks: readonly WallMark[],
  x0: number, y0: number, x1: number, y1: number
): void {
  drawMarkSet(ctx, marks, x0, y0, x1, y1);
}

function drawMarkSet(
  ctx: CanvasRenderingContext2D, marks: readonly WallMark[],
  x0: number, y0: number, x1: number, y1: number
): void {
  for (const m of marks) {
    const reach = m.kind === 'hand' ? m.size * 2 : m.size * 0.5 + 16;
    if (m.x + reach < x0 || m.x - reach > x1 || m.y + reach < y0 || m.y - reach > y1) continue;
    ctx.save();
    ctx.translate(m.x, m.y);
    if (m.kind === 'hand') {
      ctx.rotate(m.face);
      drawHandMark(ctx, m.size, m.alpha);
    } else {
      ctx.rotate(m.along);
      drawDragMark(ctx, m);
    }
    ctx.restore();
  }
}

function drawHandMark(ctx: CanvasRenderingContext2D, R: number, alpha: number): void {
  const a = Math.min(1, alpha);
  ctx.save();
  // wrist dragged along the open edge, then four fingers pressed into the wall
  ctx.fillStyle = `rgba(112,20,15,${a * 0.55})`;
  ctx.beginPath();
  ctx.ellipse(0, 0.2 * R, 0.27 * R, 0.12 * R, 0, 0, TAU);
  ctx.fill();
  for (let i = 0; i < 4; i++) {
    const fx = (-0.21 + i * 0.14) * R;
    const tip = (-0.72 - (i === 1 || i === 2 ? 0.14 : 0)) * R;
    ctx.fillStyle = `rgba(126,24,17,${a})`;
    ctx.beginPath();
    ctx.ellipse(fx, (-0.18 * R + tip) / 2, 0.062 * R, (tip + 0.18 * R) / -2, 0, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = `rgba(122,22,16,${a})`;
  ctx.beginPath();
  ctx.ellipse(-0.36 * R, -0.08 * R, 0.085 * R, 0.22 * R, 0.7, 0, TAU);
  ctx.fill();
  ctx.fillStyle = `rgba(132,26,19,${a})`;
  ctx.beginPath();
  ctx.ellipse(0, -0.04 * R, 0.3 * R, 0.24 * R, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = `rgba(200,66,46,${a * 0.25})`;
  ctx.beginPath();
  ctx.ellipse(-0.06 * R, -0.1 * R, 0.11 * R, 0.07 * R, -0.25, 0, TAU);
  ctx.fill();
  // runs down onto the floor at the wall base
  ctx.strokeStyle = `rgba(104,18,13,${a * 0.82})`;
  ctx.lineWidth = Math.max(1, R * 0.085);
  for (let i = 0; i < 3; i++) {
    const dx = (-0.13 + i * 0.13) * R;
    const dy = (0.24 + (i === 1 ? 0.1 : 0)) * R;
    ctx.beginPath();
    ctx.moveTo(dx, 0.18 * R);
    ctx.lineTo(dx + (i - 1) * 0.02 * R, dy + 0.28 * R);
    ctx.stroke();
    ctx.fillStyle = `rgba(112,20,15,${a})`;
    ctx.beginPath();
    ctx.arc(dx + (i - 1) * 0.02 * R, dy + 0.3 * R, Math.max(0.8, R * 0.055), 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawDragMark(ctx: CanvasRenderingContext2D, m: WallMark): void {
  const len = m.size;
  // +1 or -1: which side of the drag edge is inside the wall
  const intoWall = -Math.cos(m.face - m.along);
  const inner = intoWall * 2;
  ctx.strokeStyle = `rgba(112,20,14,${m.alpha})`;
  ctx.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    ctx.globalAlpha = m.alpha * (0.95 - i * 0.22);
    ctx.lineWidth = 5.6 - i * 1.3;
    const off = inner + intoWall * (i - 1) * 1.4;
    ctx.beginPath();
    ctx.moveTo(-len / 2, off);
    ctx.quadraticCurveTo(-len * 0.1, off + (i - 1) * 2.6, len / 2, off - (i - 1) * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // droplets thrown toward the open floor
  ctx.fillStyle = `rgba(112,20,15,${Math.min(1, m.alpha * 0.9)})`;
  for (let i = 0; i < 5; i++) {
    const dx = (-0.42 + i * 0.21) * len;
    const dy = -inner * (2 + (i % 3) * 2);
    ctx.beginPath();
    ctx.arc(dx, dy, 0.9 + (i % 3) * 0.5, 0, TAU);
    ctx.fill();
  }
  // a print at one end: the hand that tried to stop the drag
  ctx.translate(len / 2 - 9, -inner);
  ctx.rotate(m.face - m.along);
  drawHandMark(ctx, Math.min(14, 10 + len * 0.03), m.alpha);
}

export function drawHospitalRect(ctx: CanvasRenderingContext2D, r: WorldRect, wood = true): void {
  const { x, y, w, h } = r;

  if (r.kind === 'plaza') {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(x + 4, y + 6, w, h);
    ctx.fillStyle = '#4a4c46';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#55574f';
    ctx.fillRect(x + 6, y + 6, w - 12, h - 12);
    ctx.strokeStyle = 'rgba(20,22,20,0.35)';
    ctx.lineWidth = 1.5;
    for (let gx = x + 60; gx < x + w; gx += 60) {
      ctx.beginPath(); ctx.moveTo(gx, y + 6); ctx.lineTo(gx, y + h - 6); ctx.stroke();
    }
    for (let gy = y + 60; gy < y + h; gy += 60) {
      ctx.beginPath(); ctx.moveTo(x + 6, gy); ctx.lineTo(x + w - 6, gy); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(200,206,190,0.18)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
    return;
  }

  if (r.kind === 'parking') {
    ctx.fillStyle = '#33352f';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(210,210,190,0.28)';
    ctx.lineWidth = 2;
    if (w >= h) {
      for (let px = x + 30; px < x + w - 20; px += 70) {
        ctx.beginPath(); ctx.moveTo(px, y + 10); ctx.lineTo(px, y + h - 10); ctx.stroke();
      }
    } else {
      for (let py = y + 30; py < y + h - 20; py += 70) {
        ctx.beginPath(); ctx.moveTo(x + 10, py); ctx.lineTo(x + w - 10, py); ctx.stroke();
      }
    }
    ctx.strokeStyle = 'rgba(200,206,190,0.14)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
    return;
  }

  if (r.kind === 'canopy') {
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(x + 8, y + 10, w, h);
    ctx.fillStyle = 'rgba(60,66,62,0.55)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(210,216,200,0.28)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
    ctx.fillStyle = '#2a2e2a';
    for (const [px, py] of [[x + 14, y + 14], [x + w - 26, y + 14], [x + 14, y + h - 26], [x + w - 26, y + h - 26]]) {
      ctx.fillRect(px, py, 12, 12);
    }
    ctx.fillStyle = 'rgba(232,180,90,0.18)';
    ctx.fillRect(x + 20, y + h / 2 - 3, w - 40, 6);
    return;
  }

  if (r.kind === 'pump') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x + 3, y + 4, w, h);
    ctx.fillStyle = '#5a5f58';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#2a2e2a';
    ctx.fillRect(x + 4, y + 4, w - 8, 12);
    ctx.fillStyle = 'rgba(232,180,90,0.55)';
    ctx.fillRect(x + 6, y + 7, w - 12, 5);
    ctx.strokeStyle = '#1a1d1a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x + w - 4, y + 18);
    ctx.quadraticCurveTo(x + w + 8, y + 30, x + w - 2, y + h - 6);
    ctx.stroke();
    return;
  }

  if (r.kind === 'kiosk') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x + 4, y + 5, w, h);
    ctx.fillStyle = '#4a4f48';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#2a2e2a';
    ctx.fillRect(x + 6, y + 6, w - 12, h - 12);
    ctx.fillStyle = 'rgba(180,200,190,0.25)';
    ctx.fillRect(x + 10, y + 10, w - 20, h * 0.4);
    ctx.fillStyle = 'rgba(232,180,90,0.35)';
    ctx.fillRect(x + 10, y + h - 18, w - 20, 4);
    return;
  }

  if (r.kind === 'busstop') {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(x + 4, y + 5, w, h);
    ctx.fillStyle = 'rgba(70,78,72,0.75)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(210,216,200,0.25)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    ctx.fillStyle = '#2a2e2a';
    ctx.fillRect(x + 8, y + h - 16, w - 16, 8);
    ctx.fillStyle = 'rgba(232,180,90,0.4)';
    ctx.fillRect(x + 8, y + 6, 40, 6);
    return;
  }

  if (r.kind === 'statue') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath();
    ctx.ellipse(x + w / 2 + 5, y + h / 2 + 7, w * 0.55, h * 0.4, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#4a4f48';
    ctx.fillRect(x + 8, y + h - 18, w - 16, 18);
    ctx.fillStyle = '#5c625a';
    ctx.fillRect(x + 14, y + h - 26, w - 28, 8);
    ctx.fillStyle = '#6a7068';
    ctx.beginPath();
    ctx.arc(x + w / 2, y + 18, 8, 0, TAU);
    ctx.fill();
    ctx.fillRect(x + w / 2 - 7, y + 24, 14, 26);
    ctx.strokeStyle = '#6a7068';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(x + w / 2 - 6, y + 30);
    ctx.lineTo(x + w / 2 - 16, y + 18);
    ctx.moveTo(x + w / 2 + 6, y + 30);
    ctx.lineTo(x + w / 2 + 16, y + 18);
    ctx.stroke();
    return;
  }

  if (r.kind === 'bandstand') {
    const cx = x + w / 2;
    const cy = y + h / 2;
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath();
    ctx.ellipse(cx + 6, cy + 8, w * 0.55, h * 0.5, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#4a4f48';
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + Math.PI / 8;
      const px = cx + Math.cos(a) * w * 0.46;
      const py = cy + Math.sin(a) * h * 0.46;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#5c625a';
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + Math.PI / 8;
      const px = cx + Math.cos(a) * w * 0.36;
      const py = cy + Math.sin(a) * h * 0.36;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(60,66,60,0.8)';
    ctx.beginPath();
    ctx.arc(cx, cy, w * 0.3, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(210,216,200,0.2)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, w * 0.3, 0, TAU);
    ctx.stroke();
    return;
  }

  if (r.kind === 'transformer') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x + 4, y + 5, w, h);
    ctx.fillStyle = '#4a4f48';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#5c625a';
    ctx.fillRect(x + 6, y + 6, w - 12, h - 12);
    ctx.strokeStyle = 'rgba(20,24,20,0.6)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(x + 12 + i * ((w - 24) / 3), y + 10);
      ctx.lineTo(x + 12 + i * ((w - 24) / 3), y + h - 10);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(232,180,90,0.4)';
    ctx.fillRect(x + 8, y + 8, 10, 4);
    return;
  }

  if (r.kind === 'train') {
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(x + 5, y + 7, w, h);
    ctx.fillStyle = '#3a3f3a';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#4a4f48';
    ctx.fillRect(x + 4, y + 4, w - 8, h - 8);
    ctx.fillStyle = 'rgba(150,180,180,0.25)';
    for (let i = 0; i < 4; i++) ctx.fillRect(x + 14 + i * ((w - 28) / 4), y + 10, (w - 28) / 4 - 8, h * 0.35);
    ctx.fillStyle = 'rgba(232,180,90,0.35)';
    ctx.fillRect(x + 6, y + h * 0.62, w - 12, 4);
    ctx.fillStyle = '#15171a';
    for (let i = 0; i < 3; i++) ctx.fillRect(x + 20 + i * ((w - 40) / 2), y + h - 6, 16, 6);
    return;
  }

  if (r.kind === 'platform') {
    ctx.fillStyle = '#4a4c46';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(210,210,190,0.2)';
    ctx.fillRect(x, y, w, 4);
    ctx.fillStyle = 'rgba(232,180,90,0.35)';
    ctx.fillRect(x, y + h - 6, w, 6);
    ctx.strokeStyle = 'rgba(20,22,20,0.3)';
    ctx.lineWidth = 1;
    for (let px = x + 40; px < x + w; px += 40) {
      ctx.beginPath(); ctx.moveTo(px, y + 4); ctx.lineTo(px, y + h - 6); ctx.stroke();
    }
    return;
  }

  if (r.kind === 'marquee') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x + 4, y + 5, w, h);
    ctx.fillStyle = '#2a2620';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(232,180,90,0.5)';
    ctx.fillRect(x + 6, y + 6, w - 12, 4);
    return;
  }

  if (r.kind === 'playground') {
    ctx.fillStyle = 'rgba(60,54,40,0.55)';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(150,120,70,0.25)';
    ctx.fillRect(x + 8, y + 8, w - 16, h - 16);
    ctx.strokeStyle = 'rgba(210,190,140,0.25)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
    return;
  }

  if (r.kind === 'garden') {
    // a back garden: dark soil beds, a lawn strip and a low hedge
    ctx.fillStyle = '#2f3a26';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#3b4a2c';
    ctx.fillRect(x + 4, y + 4, w - 8, h - 8);
    ctx.strokeStyle = 'rgba(20,26,16,0.45)';
    ctx.lineWidth = 2;
    for (let gy = y + 16; gy < y + h - 8; gy += 22) {
      ctx.beginPath();
      ctx.moveTo(x + 10, gy);
      ctx.lineTo(x + w - 10, gy);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(126,150,84,0.30)';
    for (let i = 0; i < 6; i++) {
      const gx = x + 12 + hash2(x + i, y, 71) * Math.max(1, w - 24);
      const gy = y + 12 + hash2(x, y + i, 73) * Math.max(1, h - 24);
      ctx.fillRect(gx, gy, 4 + hash2(i, 2, 3) * 8, 2);
    }
    ctx.strokeStyle = 'rgba(8,12,8,0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    return;
  }

  if (r.kind === 'path') {
    // a real paved front path strip; strips meet at the street boundary
    ctx.fillStyle = '#7b715d';
    ctx.fillRect(x - 0.35, y - 0.35, w + 0.7, h + 0.7);
    ctx.fillStyle = 'rgba(188,178,150,0.16)';
    if (w >= h) ctx.fillRect(x, y + 1, w, Math.max(1, h - 2));
    else ctx.fillRect(x + 1, y, Math.max(1, w - 2), h);
    ctx.fillStyle = 'rgba(48,44,36,0.28)';
    if (w >= h) {
      for (let px = x + 14; px < x + w - 3; px += 24) ctx.fillRect(px, y, 1.4, h);
    } else {
      for (let py = y + 14; py < y + h - 3; py += 24) ctx.fillRect(x, py, w, 1.4);
    }
    return;
  }

  if (r.kind === 'yard') {
    // a worn front yard: patchy grass, a path to the door and a low kerb
    ctx.fillStyle = '#39422d';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(104,120,72,0.28)';
    for (let i = 0; i < 7; i++) {
      const gx = x + 6 + hash2(x + i, y, 81) * Math.max(1, w - 12);
      const gy = y + 6 + hash2(x, y + i, 83) * Math.max(1, h - 12);
      ctx.beginPath();
      ctx.ellipse(gx, gy, 5 + hash2(i, 1, 2) * 10, 3 + hash2(i, 3, 4) * 5, 0, 0, TAU);
      ctx.fill();
    }
    // The path runs from the street side to the door in the yard's own local
    // frame, so a rotated house gets a rotated front walk.
    ctx.fillStyle = 'rgba(120,112,92,0.42)';
    if (r.face === 1 || r.face === 3) ctx.fillRect(x, y + h / 2 - 14, w, 28);
    else ctx.fillRect(x + w / 2 - 14, y, 28, h);
    ctx.strokeStyle = 'rgba(8,12,8,0.35)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    return;
  }

  if (r.kind === 'track') {
    ctx.fillStyle = '#3a2a24';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#6a3a2e';
    ctx.fillRect(x + 8, y + 8, w - 16, h - 16);
    ctx.strokeStyle = 'rgba(220,210,190,0.35)';
    ctx.lineWidth = 2;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(x + 8, y + 8 + i * ((h - 16) / 4));
      ctx.lineTo(x + w - 8, y + 8 + i * ((h - 16) / 4));
      ctx.stroke();
    }
    return;
  }

  if (r.kind === 'wall') {
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.fillRect(x + 3, y + 4, w, h);
    ctx.fillStyle = '#586260';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(200,216,210,0.14)';
    ctx.fillRect(x + 1, y + 1, Math.max(0, w - 2), 2);
    ctx.fillStyle = 'rgba(10,14,13,0.45)';
    ctx.fillRect(x, y + h - 2, w, 2);
    // grime runs down the long faces
    if (w > h) {
      for (let i = 0; i < 2; i++) {
        const sx = x + 18 + hash2(x + i, y, 3) * Math.max(1, w - 36);
        ctx.fillStyle = 'rgba(20,26,24,0.22)';
        ctx.fillRect(sx, y + 2, 2 + hash2(i, y, 5) * 3, h - 4);
      }
    }
    return;
  }

  if (r.kind === 'stairs') {
    drawStairs(ctx, x, y, w, h, wood);
    return;
  }

  if (r.kind === 'elevator') {
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(x + 4, y + 5, w, h);
    ctx.fillStyle = '#3b4442';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#7d8a86';
    ctx.fillRect(x + 6, y + 6, w / 2 - 9, h - 12);
    ctx.fillRect(x + w / 2 + 3, y + 6, w / 2 - 9, h - 12);
    ctx.strokeStyle = 'rgba(8,12,11,0.75)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y + 4);
    ctx.lineTo(x + w / 2, y + h - 4);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(206,222,214,0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 6.5, y + 6.5, w / 2 - 10, h - 13);
    ctx.strokeRect(x + w / 2 + 3.5, y + 6.5, w / 2 - 10, h - 13);
    ctx.fillStyle = 'rgba(232,180,90,0.75)';
    ctx.fillRect(x + w / 2 - 2, y + 12, 4, 3);
    return;
  }

  if (r.kind === 'bed' || r.kind === 'gurney') {
    const narrow = r.kind === 'gurney';
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    ctx.fillRect(x + 3, y + 4, w, h);
    ctx.fillStyle = '#7d8782';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#c9cec2';
    ctx.fillRect(x + 3, y + 3, w - 6, h - 6);
    // pillow at the head end and a folded blanket
    ctx.fillStyle = '#e4e6da';
    ctx.fillRect(x + 5, y + 5, narrow ? 12 : 18, h - 10);
    ctx.fillStyle = '#6d7a72';
    ctx.fillRect(x + (narrow ? 20 : 30), y + 6, w - (narrow ? 26 : 38), h - 12);
    ctx.strokeStyle = 'rgba(20,26,24,0.45)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    if (narrow) {
      ctx.fillStyle = '#2b302e';
      for (const wx of [x + 8, x + w - 14]) {
        ctx.beginPath();
        ctx.arc(wx, y + h + 1, 3, 0, TAU);
        ctx.fill();
      }
    }
    // one rail on the window side
    ctx.strokeStyle = 'rgba(190,204,198,0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + 4, y + 1);
    ctx.lineTo(x + w - 4, y + 1);
    ctx.stroke();
    return;
  }

  if (r.kind === 'crib') {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#8d9892';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#b9c2b9';
    ctx.fillRect(x + 3, y + 3, w - 6, h - 6);
    ctx.strokeStyle = 'rgba(226,234,224,0.55)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(x + 5 + i * ((w - 10) / 3), y + 1);
      ctx.lineTo(x + 5 + i * ((w - 10) / 3), y + h - 1);
      ctx.stroke();
    }
    ctx.fillStyle = '#dfe4d6';
    ctx.fillRect(x + 6, y + h / 2 - 4, w - 12, 8);
    return;
  }

  if (r.kind === 'table') {
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    ctx.fillRect(x + 3, y + 4, w, h);
    if (r.color) {
      // a timber dining or meeting table: grain, edge, and what was left on it
      const tone = 0.72 + hash2(x | 0, y | 0, 91) * 0.24;
      ctx.fillStyle = `rgb(${(94 * tone) | 0},${(64 * tone) | 0},${(41 * tone) | 0})`;
      rrPath(ctx, x, y, w, h, 3);
      ctx.fill();
      ctx.strokeStyle = 'rgba(28,18,10,0.5)';
      ctx.lineWidth = 1;
      for (let yy = y + 7; yy < y + h - 3; yy += 7) {
        ctx.beginPath();
        ctx.moveTo(x + 4, yy);
        ctx.lineTo(x + w - 4, yy + hash2(x | 0, yy | 0, 3) * 2);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(210,190,150,0.12)';
      ctx.fillRect(x + 3, y + 2, w - 6, 3);
      // a plate and a cold mug
      ctx.fillStyle = 'rgba(214,210,190,0.55)';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.3, y + h * 0.45, w * 0.1, h * 0.16, 0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#5b5142';
      ctx.beginPath();
      ctx.arc(x + w * 0.68, y + h * 0.5, Math.min(w, h) * 0.1, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(18,12,8,0.55)';
      ctx.lineWidth = 1.2;
      rrPath(ctx, x, y, w, h, 3);
      ctx.stroke();
      return;
    }
    ctx.fillStyle = '#7f8b86';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#aeb8b1';
    ctx.fillRect(x + 4, y + 4, w - 8, h - 8);
    ctx.fillStyle = 'rgba(226,236,226,0.25)';
    ctx.fillRect(x + 8, y + 8, w - 16, 4);
    // a tray of tools left out
    ctx.fillStyle = '#5d6a64';
    ctx.fillRect(x + w * 0.55, y + h * 0.3, w * 0.24, h * 0.3);
    ctx.fillStyle = '#cfd8ce';
    ctx.fillRect(x + w * 0.58, y + h * 0.36, w * 0.16, 2);
    ctx.fillRect(x + w * 0.58, y + h * 0.45, w * 0.11, 2);
    ctx.strokeStyle = 'rgba(18,22,20,0.5)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    return;
  }

  if (r.kind === 'desk') {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#4b4238';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#5f5446';
    ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
    ctx.strokeStyle = 'rgba(196,184,160,0.18)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 3; i++) {
      ctx.beginPath();
      const yy = y + (h / 3) * i;
      ctx.moveTo(x + 3, yy);
      ctx.lineTo(x + w - 3, yy);
      ctx.stroke();
    }
    return;
  }

  if (r.kind === 'pillar') {
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(x + 5, y + 5, w, h);
    ctx.fillStyle = '#5e6663';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#6f7874';
    ctx.fillRect(x + 4, y + 4, w - 8, h - 8);
    // hazard band and a splash of old blood
    ctx.fillStyle = 'rgba(206,176,74,0.4)';
    ctx.fillRect(x + 4, y + h * 0.44, w - 8, 5);
    ctx.fillStyle = 'rgba(96,24,20,0.28)';
    ctx.beginPath();
    ctx.ellipse(x + w * 0.35, y + h * 0.8, w * 0.22, h * 0.14, 0.4, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(10,14,13,0.6)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    return;
  }

  if (r.kind === 'chair') {
    ctx.fillStyle = 'rgba(0,0,0,0.36)';
    ctx.fillRect(x + 3, y + 4, w, h);
    ctx.fillStyle = '#5a4f40';
    ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
    ctx.fillStyle = '#756653';
    ctx.fillRect(x + 4, y + 4, w - 8, h - 10);
    ctx.fillStyle = '#3f362b';
    ctx.fillRect(x + 3, y + 2, w - 6, 4);
    return;
  }
  if (r.kind === 'cabinet') {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#7d8780';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#98a39b';
    ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
    ctx.strokeStyle = 'rgba(20,26,23,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y + 3);
    ctx.lineTo(x + w / 2, y + h - 3);
    ctx.stroke();
    ctx.fillStyle = '#3a423d';
    ctx.fillRect(x + w / 2 - 6, y + h / 2 - 1, 4, 2);
    ctx.fillRect(x + w / 2 + 2, y + h / 2 - 1, 4, 2);
    return;
  }
  if (r.kind === 'shelf') {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#4b3d2d';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#342a1f';
    ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
    const bays = Math.max(2, Math.floor(w / 34));
    for (let i = 0; i < bays; i++) {
      const bx = x + 4 + i * ((w - 8) / bays);
      ctx.fillStyle = i % 2 === 0 ? '#5a4a35' : '#4a3c2a';
      ctx.fillRect(bx, y + 4, (w - 8) / bays - 2, h - 8);
      if (hash2(i, x | 0, y | 0) < 0.6) {
        ctx.fillStyle = ['#7a5a3a', '#6d6a54', '#54606a'][i % 3];
        ctx.fillRect(bx + 3, y + 6, Math.max(3, (w - 8) / bays - 10), h - 12);
      }
    }
    return;
  }
  if (r.kind === 'counter') {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#6f6a5a';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#a8a189';
    ctx.fillRect(x + 2, y + 2, w - 4, Math.max(8, h * 0.5));
    ctx.fillStyle = 'rgba(230,236,220,0.16)';
    ctx.fillRect(x + 4, y + 3, w - 8, 3);
    ctx.fillStyle = '#4f4a3d';
    ctx.fillRect(x + 4, y + h * 0.55, w - 8, h * 0.4);
    ctx.strokeStyle = 'rgba(20,22,18,0.45)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(x + (w / 3) * i, y + h * 0.58);
      ctx.lineTo(x + (w / 3) * i, y + h - 3);
      ctx.stroke();
    }
    return;
  }
  if (r.kind === 'sofa') {
    ctx.fillStyle = 'rgba(0,0,0,0.36)';
    ctx.fillRect(x + 3, y + 4, w, h);
    ctx.fillStyle = '#3f4b46';
    rrPath(ctx, x, y, w, h, 5);
    ctx.fill();
    ctx.fillStyle = '#56655e';
    rrPath(ctx, x + 4, y + 5, w - 8, h - 10, 4);
    ctx.fill();
    const seats = Math.max(2, Math.floor(w / 34));
    for (let i = 1; i < seats; i++) {
      ctx.strokeStyle = 'rgba(16,22,19,0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + (w / seats) * i, y + 6);
      ctx.lineTo(x + (w / seats) * i, y + h - 6);
      ctx.stroke();
    }
    ctx.fillStyle = '#2e3833';
    ctx.fillRect(x, y, 5, h);
    ctx.fillRect(x + w - 5, y, 5, h);
    return;
  }
  if (r.kind === 'fridge') {
    ctx.fillStyle = 'rgba(0,0,0,0.36)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#9aa39a';
    rrPath(ctx, x, y, w, h, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(30,36,32,0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 2.5, y + 2.5, w - 5, h - 5);
    ctx.fillStyle = 'rgba(96,52,30,0.25)';
    ctx.beginPath();
    ctx.ellipse(x + w * 0.35, y + h * 0.72, w * 0.16, h * 0.12, 0.5, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#3a423d';
    ctx.fillRect(x + w - 8, y + 6, 2, h * 0.32);
    return;
  }
  if (r.kind === 'stove') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#41474a';
    rrPath(ctx, x, y, w, h, 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(8,10,10,0.6)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 4; i++) {
      const bx = x + w * (i % 2 === 0 ? 0.28 : 0.72);
      const by = y + h * (i < 2 ? 0.3 : 0.7);
      ctx.beginPath();
      ctx.arc(bx, by, Math.min(w, h) * 0.13, 0, TAU);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(200,210,206,0.2)';
    ctx.fillRect(x + 3, y + h - 5, w - 6, 2);
    return;
  }
  if (r.kind === 'sink') {
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#a6b0aa';
    rrPath(ctx, x, y, w, h, 3);
    ctx.fill();
    ctx.fillStyle = '#4d5a56';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w * 0.32, h * 0.28, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#77847e';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x + w / 2, y + h * 0.35, w * 0.1, 0, TAU);
    ctx.stroke();
    return;
  }
  if (r.kind === 'toilet') {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#b6c0b8';
    ctx.fillRect(x + 2, y, w - 4, h * 0.32);
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h * 0.64, w * 0.34, h * 0.3, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#7e8b84';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h * 0.63, w * 0.2, h * 0.18, 0, 0, TAU);
    ctx.fill();
    return;
  }
  if (r.kind === 'bathtub') {
    ctx.fillStyle = 'rgba(0,0,0,0.36)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#c4ccc4';
    rrPath(ctx, x, y, w, h, 6);
    ctx.fill();
    ctx.fillStyle = '#4a5a58';
    rrPath(ctx, x + 4, y + 4, w - 8, h - 8, 4);
    ctx.fill();
    ctx.fillStyle = 'rgba(126,26,20,0.28)';
    ctx.beginPath();
    ctx.ellipse(x + w * 0.62, y + h * 0.58, w * 0.22, h * 0.18, 0.2, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(220,230,224,0.28)';
    ctx.fillRect(x + 6, y + 5, w - 12, 2);
    return;
  }
  if (r.kind === 'wardrobe') {
    ctx.fillStyle = 'rgba(0,0,0,0.36)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#5b4632';
    rrPath(ctx, x, y, w, h, 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(24,16,10,0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y + 2);
    ctx.lineTo(x + w / 2, y + h - 2);
    ctx.stroke();
    ctx.fillStyle = '#b8a06a';
    ctx.fillRect(x + w / 2 - 6, y + h / 2 - 1, 3, 2);
    ctx.fillRect(x + w / 2 + 3, y + h / 2 - 1, 3, 2);
    return;
  }
  if (r.kind === 'tv') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#20262a';
    rrPath(ctx, x, y, w, h, 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(104,148,158,0.28)';
    ctx.fillRect(x + 3, y + 3, w - 6, h - 6);
    ctx.strokeStyle = 'rgba(190,214,214,0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 3, y + h * 0.55);
    ctx.lineTo(x + w - 3, y + h * 0.55);
    ctx.stroke();
    return;
  }
  if (r.kind === 'iv') {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.beginPath();
    ctx.arc(x + w / 2 + 2, y + h / 2 + 3, w * 0.4, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#8d9a94';
    ctx.fillRect(x + w / 2 - 1, y + 2, 2, h - 4);
    ctx.fillRect(x + 2, y + h - 7, w - 4, 2);
    ctx.fillStyle = 'rgba(206,222,214,0.65)';
    ctx.fillRect(x + 3, y + 2, w * 0.3, h * 0.36);
    ctx.fillStyle = 'rgba(160,54,40,0.4)';
    ctx.fillRect(x + 4, y + h * 0.3, w * 0.22, 1);
    return;
  }
  if (r.kind === 'washer') {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#b0b8b0';
    rrPath(ctx, x, y, w, h, 2);
    ctx.fill();
    ctx.strokeStyle = '#5a635d';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.28, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = '#3d4642';
    ctx.beginPath();
    ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.2, 0, TAU);
    ctx.fill();
    return;
  }
  if (r.kind === 'plant' || r.kind === 'planter') {
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.beginPath();
    ctx.ellipse(x + w / 2 + 2, y + h / 2 + 3, w * 0.42, h * 0.36, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#5b4430';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w * 0.28, h * 0.26, 0, 0, TAU);
    ctx.fill();
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU + 0.4;
      ctx.fillStyle = i % 2 === 0 ? '#38472e' : '#2b3824';
      ctx.beginPath();
      ctx.ellipse(x + w / 2 + Math.cos(a) * w * 0.22, y + h / 2 + Math.sin(a) * h * 0.2, w * 0.24, h * 0.14, a, 0, TAU);
      ctx.fill();
    }
    return;
  }
  if (r.kind === 'bench' || r.kind === 'parkbench') {
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#4e4333';
    ctx.fillRect(x, y, w, h);
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#6e5d45' : '#63533e';
      ctx.fillRect(x + 2, y + 2 + i * ((h - 4) / 3), w - 4, (h - 4) / 3 - 2);
    }
    ctx.fillStyle = '#2d2a22';
    ctx.fillRect(x + 4, y + h - 3, 4, 3);
    ctx.fillRect(x + w - 8, y + h - 3, 4, 3);
    return;
  }
  if (r.kind === 'locker') {
    ctx.fillStyle = 'rgba(0,0,0,0.36)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#56645e';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(14,20,18,0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 2.5, y + 3.5, w - 5, h - 7);
    ctx.fillStyle = 'rgba(10,14,12,0.4)';
    for (let i = 0; i < 4; i++) ctx.fillRect(x + 5, y + 7 + i * 4, w - 10, 1.5);
    ctx.fillStyle = '#b0a46a';
    ctx.fillRect(x + w - 8, y + h * 0.5, 3, 5);
    return;
  }
  if (r.kind === 'crate') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x + 3, y + 4, w, h);
    ctx.fillStyle = '#6b4d2f';
    rrPath(ctx, x, y, w, h, 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(28,18,10,0.65)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
    ctx.beginPath();
    ctx.moveTo(x + 3, y + 3);
    ctx.lineTo(x + w - 3, y + h - 3);
    ctx.moveTo(x + w - 3, y + 3);
    ctx.lineTo(x + 3, y + h - 3);
    ctx.stroke();
    ctx.fillStyle = '#8b7650';
    ctx.fillRect(x + 2, y + 2, w - 4, 3);
    ctx.fillRect(x + 2, y + h - 5, w - 4, 3);
    ctx.fillStyle = 'rgba(196,184,146,0.45)';
    ctx.fillRect(x + w * 0.28, y + h * 0.38, w * 0.44, 2);
    return;
  }
  if (r.kind === 'dumpster') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x + 3, y + 4, w, h);
    ctx.fillStyle = '#3c4a3c';
    rrPath(ctx, x, y, w, h, 3);
    ctx.fill();
    ctx.fillStyle = '#4c5c48';
    ctx.fillRect(x + 3, y + 3, w - 6, h - 9);
    ctx.strokeStyle = 'rgba(14,18,14,0.6)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 3, y + h * 0.45);
    ctx.lineTo(x + w - 3, y + h * 0.45);
    ctx.stroke();
    ctx.fillStyle = 'rgba(120,54,30,0.35)';
    ctx.fillRect(x + 10, y + 8, w * 0.22, h * 0.2);
    return;
  }
  if (r.kind === 'bin') {
    ctx.fillStyle = 'rgba(0,0,0,0.36)';
    ctx.beginPath();
    ctx.ellipse(x + w / 2 + 2, y + h / 2 + 3, w * 0.46, h * 0.42, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#4a524e';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w * 0.44, h * 0.4, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#2c322f';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2 - 1, w * 0.32, h * 0.28, 0, 0, TAU);
    ctx.fill();
    // a liner folded over the rim
    ctx.strokeStyle = 'rgba(206,214,206,0.5)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x + w / 2, y + h / 2, w * 0.4, 0.2, Math.PI - 0.2);
    ctx.stroke();
    return;
  }
  if (r.kind === 'monitor') {
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#20262a';
    rrPath(ctx, x, y, w, h, 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(96,168,150,0.32)';
    ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
    // the trace: a flat line with one spike, the way a monitor reads
    ctx.strokeStyle = 'rgba(150,232,196,0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 2, y + h * 0.62);
    ctx.lineTo(x + w * 0.3, y + h * 0.62);
    ctx.lineTo(x + w * 0.42, y + h * 0.3);
    ctx.lineTo(x + w * 0.54, y + h * 0.78);
    ctx.lineTo(x + w * 0.66, y + h * 0.62);
    ctx.lineTo(x + w - 2, y + h * 0.62);
    ctx.stroke();
    ctx.fillStyle = '#3a423d';
    ctx.fillRect(x + w / 2 - 1, y + h, 2, 3);
    return;
  }
  if (r.kind === 'curtain') {
    // a ceiling track with the curtain pulled back: folds, not a solid wall
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(x + 1, y + 2, w, h);
    ctx.fillStyle = 'rgba(150,178,170,0.5)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(226,236,228,0.35)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const yy = y + (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(x, yy);
      ctx.lineTo(x + w, yy + 1);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(120,146,140,0.55)';
    ctx.fillRect(x, y, w, 2);
    return;
  }
  if (r.kind === 'scanner') {
    // an imaging gantry seen from above: a ring with a bore and a table slot
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.beginPath();
    ctx.ellipse(x + w / 2 + 3, y + h / 2 + 4, w * 0.5, h * 0.5, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#8d9892';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w * 0.5, h * 0.5, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#3d4642';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w * 0.3, h * 0.3, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#1d2321';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w * 0.22, h * 0.22, 0, 0, TAU);
    ctx.fill();
    // the patient table runs through the bore
    ctx.fillStyle = '#b9c2b9';
    ctx.fillRect(x + w / 2 - w * 0.46, y + h / 2 - 4, w * 0.92, 8);
    ctx.strokeStyle = 'rgba(20,26,24,0.5)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w * 0.5, h * 0.5, 0, 0, TAU);
    ctx.stroke();
    return;
  }
  if (r.kind === 'screen') {
    // a lead screen on castors: a pale panel with a viewing window
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(x + 2, y + 3, w, h);
    ctx.fillStyle = '#9aa8a2';
    rrPath(ctx, x, y, w, h, 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(206,222,214,0.35)';
    ctx.fillRect(x + 3, y + 3, w - 6, h * 0.4);
    ctx.strokeStyle = 'rgba(30,38,34,0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 3.5, y + 3.5, w - 7, h * 0.4 - 1);
    ctx.fillStyle = '#3a423d';
    ctx.fillRect(x + 4, y + h - 2, 4, 3);
    ctx.fillRect(x + w - 8, y + h - 2, 4, 3);
    return;
  }

  drawCar(ctx, r);
}

export function drawJunk(ctx: CanvasRenderingContext2D, p: WorldProp): void {
  const townJunk = p.kind === 'grave' || p.kind === 'trafficlight' || p.kind === 'mailbox' ||
    p.kind === 'slide' || p.kind === 'swing' || p.kind === 'seesaw';
  if (!townJunk && p.kind !== 'trash' && p.kind !== 'puddle' && p.kind !== 'sign' && p.kind !== 'hydrant') {
    drawAftermath(ctx, p);
    return;
  }
  const s = p.seed;
  if (p.kind === 'trash') {
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(p.x + 2, p.y + 3, 7, 4, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#2a2e2a';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, 6 + s * 3, 4 + s * 2, s * TAU, 0, TAU);
    ctx.fill();
  } else if (p.kind === 'puddle') {
    ctx.fillStyle = `rgba(${26 + s * 20 | 0},${38 + s * 22 | 0},${42 + s * 20 | 0},0.28)`;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, 14 + s * 18, 7 + s * 9, s * TAU, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(150,190,190,0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(p.x - 2, p.y - 2, 10 + s * 12, 4 + s * 5, s * TAU, 0, Math.PI);
    ctx.stroke();
  } else if (p.kind === 'sign') {
    ctx.strokeStyle = '#4a4f48';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x, p.y - 22);
    ctx.stroke();
    ctx.fillStyle = '#575d54';
    ctx.fillRect(p.x - 9, p.y - 34, 18, 12);
    ctx.fillStyle = 'rgba(210,190,140,0.25)';
    ctx.fillRect(p.x - 6, p.y - 31, 12, 2);
    ctx.fillRect(p.x - 6, p.y - 27, 8, 2);
  } else if (p.kind === 'hydrant') {
    ctx.fillStyle = '#8a3a30';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#6a2a22';
    ctx.fillRect(p.x - 7, p.y - 2, 14, 4);
  } else if (p.kind === 'grave') {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(p.x + 2, p.y + 4, 10, 5, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#5a5f58';
    ctx.fillRect(p.x - 7, p.y - 14, 14, 18);
    ctx.fillStyle = '#6a7068';
    ctx.fillRect(p.x - 5, p.y - 12, 10, 14);
    ctx.fillStyle = 'rgba(20,24,20,0.5)';
    ctx.fillRect(p.x - 3, p.y - 8, 6, 2);
    ctx.fillRect(p.x - 1, p.y - 11, 2, 8);
  } else if (p.kind === 'trafficlight') {
    ctx.strokeStyle = '#2a2e2a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x, p.y - 34);
    ctx.stroke();
    ctx.fillStyle = '#1a1d1a';
    ctx.fillRect(p.x - 7, p.y - 52, 14, 22);
    ctx.fillStyle = 'rgba(220,70,50,0.7)';
    ctx.beginPath(); ctx.arc(p.x, p.y - 47, 3, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(220,180,60,0.5)';
    ctx.beginPath(); ctx.arc(p.x, p.y - 41, 3, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(80,200,110,0.5)';
    ctx.beginPath(); ctx.arc(p.x, p.y - 35, 3, 0, TAU); ctx.fill();
  } else if (p.kind === 'mailbox') {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle ?? 0);
    ctx.strokeStyle = '#3a3f3a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -18);
    ctx.stroke();
    ctx.fillStyle = '#4a5a52';
    ctx.fillRect(-8, -28, 16, 12);
    ctx.fillStyle = 'rgba(232,180,90,0.4)';
    ctx.fillRect(-5, -25, 10, 2);
    ctx.restore();
  } else if (p.kind === 'slide') {
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.ellipse(p.x + 3, p.y + 4, 20, 10, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#5a5f58';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(p.x - 14, p.y + 6);
    ctx.lineTo(p.x - 14, p.y - 18);
    ctx.lineTo(p.x + 10, p.y - 18);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(180,190,180,0.5)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(p.x + 10, p.y - 18);
    ctx.lineTo(p.x + 20, p.y + 6);
    ctx.stroke();
  } else if (p.kind === 'swing') {
    ctx.strokeStyle = '#5a5f58';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(p.x - 22, p.y + 6);
    ctx.lineTo(p.x - 16, p.y - 26);
    ctx.lineTo(p.x + 16, p.y - 26);
    ctx.lineTo(p.x + 22, p.y + 6);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(180,190,180,0.4)';
    ctx.lineWidth = 2;
    for (const sx of [-8, 8]) {
      ctx.beginPath();
      ctx.moveTo(p.x + sx, p.y - 26);
      ctx.lineTo(p.x + sx, p.y - 8);
      ctx.stroke();
      ctx.fillStyle = '#3a3f3a';
      ctx.fillRect(p.x + sx - 6, p.y - 8, 12, 3);
    }
  } else if (p.kind === 'seesaw') {
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.ellipse(p.x + 3, p.y + 4, 22, 8, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#5a5f58';
    ctx.beginPath();
    ctx.moveTo(p.x - 4, p.y + 4);
    ctx.lineTo(p.x, p.y - 10);
    ctx.lineTo(p.x + 4, p.y + 4);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#6a7068';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(p.x - 24, p.y - 6);
    ctx.lineTo(p.x + 24, p.y + 2);
    ctx.stroke();
  }
}

// a puff centre sits at most 0.62r out and a puff is at most 0.66r across, so
// the sprite has to cover 1.28r each way or the smoke is clipped square
const CLOUD_SPAN = 2.6;
const cloudSprites = new WeakMap<object, HTMLCanvasElement>();

export function drawCloud(ctx: CanvasRenderingContext2D, c: SimState['clouds'][number], atlasSmoke: HTMLCanvasElement, time: number): void {
  if (c.kind === 'fire') {
    drawFire(ctx, c, time);
    return;
  }
  const fade = Math.min(1, c.life / 0.8) * Math.min(1, (c.max - c.life) / 0.25);
  if (fade <= 0.002) return;
  let sprite = cloudSprites.get(c);
  if (!sprite) {
    // enough pixels that the sprite is not upscaled on screen
    const res = Math.max(128, Math.min(512, Math.round(c.r * 1.6)));
    sprite = document.createElement('canvas');
    sprite.width = res;
    sprite.height = res;
    const g = sprite.getContext('2d')!;
    const seed = Math.floor(c.seed * 9999);
    const puffs = c.kind === 'smoke' ? 14 : 8;
    // sprite pixels per unit of cloud radius
    const k = res / CLOUD_SPAN;
    for (let i = 0; i < puffs; i++) {
      const a = hash2(seed, i, 1) * TAU;
      const d = Math.sqrt(hash2(seed, i, 2)) * 0.62;
      const r = 0.32 + hash2(seed, i, 3) * 0.34;
      g.globalAlpha = c.kind === 'smoke' ? 0.20 : 0.24;
      g.drawImage(
        atlasSmoke,
        (Math.cos(a) * d - r) * k + res / 2,
        (Math.sin(a) * d - r) * k + res / 2,
        r * 2 * k, r * 2 * k
      );
    }
    if (c.kind === 'toxic') {
      g.globalAlpha = 0.20;
      g.fillStyle = '#9ac83a';
      g.beginPath();
      g.arc(res / 2, res / 2, 0.6 * k, 0, TAU);
      g.fill();
    }
    cloudSprites.set(c, sprite);
  }
  const span = c.r * CLOUD_SPAN;
  // alpha inside save(): the layer below inherits whatever we leave behind
  ctx.save();
  ctx.globalAlpha *= fade;
  ctx.translate(c.x, c.y);
  // the puff cloud swirls, slowly
  ctx.rotate(time * 0.06);
  ctx.drawImage(sprite, -span / 2, -span / 2, span, span);
  ctx.restore();
}

/* ============================================================
   aftermath — bodies, bags, bone and the things people dropped
   ============================================================ */

function bloodPool(
  ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rot = 0, seed = 0
): void {
  // a pool with a direction and shoulders, not the same horizontal oval twice
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = 'rgba(58,10,8,0.52)';
  for (let i = 0; i < 3; i++) {
    const k = hash2(seed | 0, i, 3);
    const a = (i - 1) * 0.55 + (k - 0.5) * 0.35;
    const rr = r * (0.95 + hash2(seed | 0, i, 5) * 0.42);
    ctx.beginPath();
    ctx.ellipse(Math.cos(a) * r * 0.35, Math.sin(a) * r * 0.22 + 2,
      rr * (1.15 + k * 0.3), rr * (0.55 + k * 0.25), a * 0.7, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(118,24,17,0.42)';
  for (let i = 0; i < 2; i++) {
    const k = hash2(seed | 0, i + 4, 7);
    ctx.beginPath();
    ctx.ellipse(-r * 0.18 + (k - 0.5) * r * 0.5, 1 + (k - 0.5) * r * 0.2,
      r * (0.8 + k * 0.35), r * (0.45 + k * 0.2), 0.2 + k * 0.8, 0, TAU);
    ctx.fill();
  }
  // a few thrown droplets make the pool edge irregular
  ctx.fillStyle = 'rgba(104,20,14,0.5)';
  for (let i = 0; i < 4; i++) {
    const a = hash2(seed | 0, i, 11) * TAU;
    const d = r * (1.15 + hash2(seed | 0, i, 13) * 0.55);
    ctx.beginPath();
    ctx.ellipse(Math.cos(a) * d, Math.sin(a) * d * 0.6,
      1.2 + hash2(seed | 0, i, 17) * 2.6, 0.8 + hash2(seed | 0, i, 19) * 1.6, a, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

interface CorpsePalette {
  body: string;
  dark: string;
  skin: string;
  accent: string;
}

/** The people who lived here, in the clothes they died in. */
const VICTIM_PALETTES: CorpsePalette[] = [
  { body: '#4f5b66', dark: '#2b333b', skin: '#c6a483', accent: '#d9c9b0' },
  { body: '#6a3a32', dark: '#3a201c', skin: '#b98a6b', accent: '#e0b090' },
  { body: '#5a5443', dark: '#302d24', skin: '#a97f60', accent: '#cbb27e' },
  { body: '#3f4a3a', dark: '#232a20', skin: '#c8ab8a', accent: '#e4d2b0' },
  { body: '#55465e', dark: '#2c2333', skin: '#bb9678', accent: '#d6b8d0' }
];

/** Dropped clothes keep the victim's cool indoor palette but vary by seed. */
const GARMENT_PALETTES: { body: string; dark: string; light: string }[] = [
  { body: '#4f6a8c', dark: '#33485f', light: '#8ca4bd' },
  { body: '#4a6f78', dark: '#2f4a52', light: '#88aeb0' },
  { body: '#5b5682', dark: '#3a3558', light: '#9991b8' },
  { body: '#3f6780', dark: '#294553', light: '#84a7b8' },
  { body: '#53617e', dark: '#343e55', light: '#8f9cb8' }
];

/** A body in its own local space: head toward +x. */
function drawCorpse(
  ctx: CanvasRenderingContext2D, r: number, seed: number, pal: CorpsePalette, half = false
): void {
  const j = (hash2(seed | 0, 7, 3) - 0.5) * 0.5;
  bloodPool(ctx, 0, 2, r * (half ? 0.7 : 0.95), hash2(seed, 11, 4) * TAU, seed);

  if (half) {
    // dragged from the waist: one arm still reaching
    ctx.fillStyle = pal.body;
    ctx.beginPath();
    ctx.ellipse(-r * 0.15, 0, r * 0.62, r * 0.5, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = pal.skin;
    ctx.lineWidth = Math.max(3, r * 0.2);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-r * 0.4, -r * 0.25);
    ctx.lineTo(-r * 1.15, -r * 0.55);
    ctx.moveTo(-r * 0.2, r * 0.2);
    ctx.lineTo(-r * 0.95, r * 0.5);
    ctx.stroke();
    ctx.fillStyle = pal.skin;
    ctx.beginPath();
    ctx.arc(r * 0.35, -r * 0.1, r * 0.34, 0, TAU);
    ctx.fill();
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.arc(r * 0.44, -r * 0.18, r * 0.07, 0, TAU);
    ctx.fill();
    return;
  }

  // torso and hips
  ctx.fillStyle = pal.body;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 1.06, r * 0.6, j, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(r * 0.72, r * 0.1, r * 0.34, r * 0.45, 0.25, 0, TAU);
  ctx.fill();

  // the clothes they died in: collar, belt, buttons and a torn hem
  ctx.strokeStyle = pal.dark;
  ctx.lineWidth = Math.max(1.4, r * 0.09);
  ctx.beginPath();
  ctx.moveTo(r * 0.38, -r * 0.34);
  ctx.lineTo(r * 0.62, 0);
  ctx.lineTo(r * 0.38, r * 0.34);
  ctx.stroke();
  ctx.fillStyle = 'rgba(18,16,14,0.42)';
  ctx.beginPath();
  ctx.ellipse(-r * 0.36, 0, r * 0.1, r * 0.54, j, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.accent;
  ctx.beginPath();
  ctx.arc(-r * 0.36, -r * 0.08, r * 0.055, 0, TAU);
  ctx.arc(-r * 0.36, r * 0.14, r * 0.055, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = pal.dark;
  ctx.lineWidth = Math.max(1, r * 0.06);
  ctx.beginPath();
  ctx.moveTo(-r * 0.8, -r * 0.5);
  ctx.lineTo(-r * 0.95, 0);
  ctx.lineTo(-r * 0.8, r * 0.48);
  ctx.stroke();

  // arms flung out, legs bent where they fell
  ctx.strokeStyle = pal.skin;
  ctx.lineWidth = Math.max(3, r * 0.21);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-r * 0.2, -r * 0.3);
  ctx.lineTo(-r * 0.55, -r * 0.95);
  ctx.moveTo(-r * 0.35, r * 0.25);
  ctx.lineTo(-r * 1.02, r * 0.8);
  ctx.moveTo(r * 0.55, -r * 0.3);
  ctx.lineTo(r * 1.18, -r * 0.62);
  ctx.moveTo(r * 0.55, r * 0.3);
  ctx.lineTo(r * 1.05, r * 0.88);
  ctx.stroke();
  // sleeves cover the upper arms; forearms and hands stay bare
  ctx.strokeStyle = pal.body;
  ctx.lineWidth = Math.max(3.4, r * 0.25);
  ctx.beginPath();
  ctx.moveTo(-r * 0.2, -r * 0.3);
  ctx.lineTo(-r * 0.36, -r * 0.59);
  ctx.moveTo(-r * 0.35, r * 0.25);
  ctx.lineTo(-r * 0.65, r * 0.5);
  ctx.moveTo(r * 0.55, -r * 0.3);
  ctx.lineTo(r * 0.83, -r * 0.44);
  ctx.moveTo(r * 0.55, r * 0.3);
  ctx.lineTo(r * 0.78, r * 0.56);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(18,16,14,0.32)';
  ctx.lineWidth = Math.max(1, r * 0.06);
  ctx.beginPath();
  ctx.moveTo(-r * 0.36, -r * 0.59);
  ctx.lineTo(-r * 0.25, -r * 0.5);
  ctx.moveTo(-r * 0.65, r * 0.5);
  ctx.lineTo(-r * 0.55, r * 0.44);
  ctx.stroke();
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(-r * 0.55, -r * 0.95, r * 0.16, r * 0.12, -0.4, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.skin;
  ctx.beginPath();
  ctx.ellipse(r * 1.2, -r * 0.64, r * 0.14, r * 0.11, 0.3, 0, TAU);
  ctx.fill();

  // head, jaw slack, one eye catching the light
  ctx.fillStyle = pal.skin;
  ctx.beginPath();
  ctx.arc(r * 1.24, -r * 0.02, r * 0.38, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(r * 1.48, r * 0.1, r * 0.2, r * 0.12, 0.2, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.accent;
  ctx.beginPath();
  ctx.arc(r * 1.32, -r * 0.16, r * 0.075, 0, TAU);
  ctx.fill();
  // torn cloth and a splash of fresh red
  ctx.fillStyle = 'rgba(96,18,14,0.55)';
  ctx.beginPath();
  ctx.ellipse(r * 0.1, r * 0.08, r * 0.42, r * 0.22, -0.3, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(150,36,26,0.45)';
  ctx.lineWidth = Math.max(1, r * 0.07);
  ctx.beginPath();
  ctx.moveTo(-r * 0.9, r * 0.7);
  ctx.lineTo(-r * 1.5, r * 1.2);
  ctx.stroke();
}

function drawAftermath(ctx: CanvasRenderingContext2D, p: WorldProp): void {
  const seed = Math.floor(p.seed * 9999);
  const x = p.x;
  const y = p.y;
  if (p.kind === 'shoe') {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0.5);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(2, 3, 10, 5, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#26282c';
    rrPath(ctx, -10, -5, 20, 10, 3);
    ctx.fill();
    ctx.fillStyle = '#141619';
    ctx.beginPath();
    ctx.ellipse(8, 0, 3.6, 4.4, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#6a625a';
    rrPath(ctx, -9, 3, 18, 2.6, 1);
    ctx.fill();
    ctx.strokeStyle = 'rgba(190,180,160,0.5)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(-5, -3);
    ctx.lineTo(2, -3);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (p.kind === 'clothing') {
    // a torn shirt or jacket folded on a top; colour and cut vary by seed
    const look = Math.floor(hash2(seed, 22, 7) * GARMENT_PALETTES.length) % GARMENT_PALETTES.length;
    const gp = GARMENT_PALETTES[look];
    const jacket = hash2(seed, 23, 9) > 0.48;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0.2);
    ctx.fillStyle = 'rgba(0,0,0,0.26)';
    // Inset the shadow so antialiasing cannot paint past the shared footprint.
    rrPath(ctx, -GARMENT_HALF_W + 0.35, -GARMENT_HALF_H + 0.5,
      GARMENT_HALF_W * 2 - 0.7, GARMENT_HALF_H * 2 - 1, 4);
    ctx.fill();
    // The cloth points are drawn in the shared 11 x 8 half-size frame, then
    // scaled with the sim constants so art and gate can never disagree.
    ctx.scale(GARMENT_HALF_W / 11, GARMENT_HALF_H / 8);
    ctx.fillStyle = gp.body;
    ctx.beginPath();
    if (jacket) {
      ctx.moveTo(-10, -6);
      ctx.lineTo(4.5, -7);
      ctx.lineTo(10, -1.5);
      ctx.lineTo(5, 7);
      ctx.lineTo(-10, 5.5);
    } else {
      ctx.moveTo(-9, -5.5);
      ctx.lineTo(4, -6.5);
      ctx.lineTo(9.5, -1);
      ctx.lineTo(4.5, 6.2);
      ctx.lineTo(-9.5, 5);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = gp.dark;
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (jacket) {
      ctx.moveTo(1.5, -6.4); ctx.lineTo(6.4, -1.2); ctx.lineTo(2.4, 5.8);
      ctx.moveTo(-7.8, -4.8); ctx.lineTo(-8.6, 0); ctx.lineTo(-7.8, 4.2);
    } else {
      ctx.moveTo(2, -5.8); ctx.lineTo(-7, 5);
      ctx.moveTo(4, -6); ctx.lineTo(7, -6.4);
      ctx.moveTo(-6, 4.6); ctx.lineTo(-8.6, 6.4);
    }
    ctx.stroke();
    ctx.fillStyle = gp.light;
    ctx.beginPath();
    ctx.ellipse(3.6, -2.8, 2, 1.1, -0.4, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#d6ceb8';
    for (let i = 0; i < 3; i++) ctx.fillRect(-3.3 + i * 2.7, 0.4, 1.1, 1.2);
    ctx.strokeStyle = 'rgba(18,22,26,0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-6, -2.4); ctx.lineTo(1, -1.4);
    ctx.moveTo(-5.5, 2.4); ctx.lineTo(2, 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(118,28,20,0.6)';
    ctx.beginPath();
    ctx.ellipse(-2.4, 1.4, 3.4, 2.1, 0.5, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(126,30,22,0.55)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-4.6, 0.2); ctx.lineTo(2.2, 4.4);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (p.kind === 'bag') {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0.4);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    rrPath(ctx, -10, -6, 22, 15, 3);
    ctx.fill();
    ctx.fillStyle = '#7a5a33';
    rrPath(ctx, -11, -8, 22, 16, 3);
    ctx.fill();
    ctx.fillStyle = '#5c4224';
    rrPath(ctx, -9, -6, 18, 4, 1);
    ctx.fill();
    ctx.strokeStyle = '#3a2a18';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-6, -8);
    ctx.quadraticCurveTo(-2, -16, 4, -8);
    ctx.stroke();
    ctx.fillStyle = '#c9a85c';
    ctx.fillRect(2, -1, 2.4, 3);
    ctx.restore();
    return;
  }
  if (p.kind === 'bone') {
    // a long bone and a rib shard, clean enough to name
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0.7);
    ctx.fillStyle = 'rgba(0,0,0,0.24)';
    ctx.beginPath();
    ctx.ellipse(2, 3, 10, 4, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#d8cfb4';
    rrPath(ctx, -9, -2, 18, 4, 2);
    ctx.fill();
    for (const sx of [-9, 9]) {
      ctx.beginPath();
      ctx.arc(sx, -2.2, 2.4, 0, TAU);
      ctx.arc(sx, 2.2, 2.4, 0, TAU);
      ctx.fill();
    }
    ctx.strokeStyle = '#8c826c';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-5, 0);
    ctx.lineTo(3, 1);
    ctx.stroke();
    ctx.fillStyle = '#c9c0a8';
    ctx.beginPath();
    ctx.moveTo(3, 7);
    ctx.quadraticCurveTo(9, 9, 13, 5);
    ctx.quadraticCurveTo(8, 5, 5, 3);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return;
  }
  if (p.kind === 'rug') {
    // a worn rug under the table: one of the few things the horde walked on
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    rrPath(ctx, -RUG.w / 2 + 2, -RUG.h / 2 + 2, RUG.w, RUG.h, 3);
    ctx.fill();
    ctx.fillStyle = '#5c3b2e';
    rrPath(ctx, -RUG.w / 2, -RUG.h / 2, RUG.w, RUG.h, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(190,150,96,0.5)';
    ctx.lineWidth = 2;
    rrPath(ctx, -RUG.w / 2 + 7, -RUG.h / 2 + 7, RUG.w - 14, RUG.h - 14, 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(120,54,36,0.45)';
    ctx.lineWidth = 1;
    for (let i = -2; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 18, -26);
      ctx.lineTo(i * 18 + 10, 26);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  if (p.kind === 'body' || p.kind === 'crawler') {
    // most of the dead are the people who lived here; a few already turned
    const pal = hash2(seed, 3, 9) < 0.62
      ? VICTIM_PALETTES[Math.floor(hash2(seed, 4, 8) * VICTIM_PALETTES.length)]
      : ENEMIES.shambler.palette;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? seed);
    drawCorpse(ctx, 15 + hash2(seed, 2, 5) * 6, seed, pal, p.kind === 'crawler');
    ctx.restore();
    return;
  }
  if (p.kind === 'bodybag') {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0);
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    rrPath(ctx, -30, -10, 60, 24, 5);
    ctx.fill();
    ctx.fillStyle = '#1f2320';
    rrPath(ctx, -30, -12, 60, 24, 5);
    ctx.fill();
    ctx.strokeStyle = 'rgba(150,160,152,0.35)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-26, 0);
    ctx.lineTo(26, 0);
    ctx.stroke();
    ctx.fillStyle = '#b8a46a';
    ctx.fillRect(20, -3, 4, 6);
    ctx.fillStyle = 'rgba(128,26,20,0.4)';
    ctx.beginPath();
    ctx.ellipse(-14, 6, 12, 5, 0.2, 0, TAU);
    ctx.fill();
    ctx.restore();
    return;
  }
  if (p.kind === 'bones') {
    bloodPool(ctx, x, y, 7, p.angle ?? 0, seed);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0);
    ctx.fillStyle = '#b9b19a';
    ctx.beginPath();
    ctx.arc(9, -3, 6, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#2a2822';
    ctx.beginPath();
    ctx.arc(7, -4, 1.5, 0, TAU);
    ctx.arc(11.5, -4, 1.5, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#a49c86';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(-4 - i * 2.5, -8 + i * 1.2);
      ctx.lineTo(-22 - i * 2, 4 - i * 3);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  if (p.kind === 'guts') {
    bloodPool(ctx, x, y, 9, p.angle ?? 0, seed);
    ctx.fillStyle = 'rgba(126,30,22,0.82)';
    for (let i = 0; i < 6; i++) {
      const a = hash2(seed, i, 2) * TAU;
      const rr = 3 + hash2(seed, i, 3) * 8;
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a) * rr, y + Math.sin(a) * rr * 0.6, 4 + hash2(seed, i, 4) * 5, 3 + hash2(seed, i, 5) * 3, a, 0, TAU);
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(180,66,50,0.6)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x - 8, y + 2);
    ctx.quadraticCurveTo(x, y - 8, x + 9, y + 1);
    ctx.stroke();
    return;
  }
  if (p.kind === 'bloodstain') {
    // seed here is already the integer salt, not the 0..1 prop seed
    bloodPool(ctx, x, y, 10 + hash2(seed, 21, 2) * 12, p.angle ?? 0, seed);
    for (let i = 0; i < 5; i++) {
      const a = hash2(seed, i, 6) * TAU;
      const rr = 12 + hash2(seed, i, 7) * 18;
      ctx.fillStyle = `rgba(104,20,14,${0.22 + hash2(seed, i, 8) * 0.2})`;
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a) * rr, y + Math.sin(a) * rr * 0.6, 2 + hash2(seed, i, 9) * 4, 1 + hash2(seed, i, 10) * 3, a, 0, TAU);
      ctx.fill();
    }
    return;
  }
  if (p.kind === 'drag') {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0);
    const len = 44 + hash2(seed | 0, 1, 1) * 42;
    ctx.strokeStyle = 'rgba(92,18,13,0.5)';
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      ctx.globalAlpha = 0.5 - i * 0.11;
      ctx.lineWidth = 6 - i * 1.4;
      ctx.beginPath();
      ctx.moveTo(0, (i - 1) * 2.4);
      ctx.quadraticCurveTo(len * 0.5, (i - 1) * 4, len, (i - 1) * 1.6);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(112,22,16,0.5)';
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(len * (0.2 + i * 0.22), -6 - (i % 2) * 4, 1 + (i % 2) * 0.7, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return;
  }
  if (p.kind === 'papers') {
    for (let i = 0; i < 4; i++) {
      const a = hash2(seed, i, 1) * TAU;
      const px = x + Math.cos(a) * hash2(seed, i, 2) * 13;
      const py = y + Math.sin(a) * hash2(seed, i, 3) * 9;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(hash2(seed, i, 4) * TAU);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(206,204,186,0.72)' : 'rgba(178,176,158,0.66)';
      ctx.fillRect(-5, -3.5, 10, 7);
      ctx.fillStyle = 'rgba(70,74,66,0.4)';
      ctx.fillRect(-3.5, -2, 7, 1);
      ctx.fillRect(-3.5, 0, 5, 1);
      ctx.restore();
    }
    return;
  }
  if (p.kind === 'debris') {
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(x + 2, y + 2, 15, 8, 0, 0, TAU);
    ctx.fill();
    for (let i = 0; i < 7; i++) {
      const a = hash2(seed, i, 1) * TAU;
      const rr = 2 + hash2(seed, i, 2) * 14;
      ctx.fillStyle = i % 3 === 0 ? '#6a6254' : i % 3 === 1 ? '#4d483e' : '#7c7462';
      ctx.save();
      ctx.translate(x + Math.cos(a) * rr, y + Math.sin(a) * rr * 0.6);
      ctx.rotate(a);
      ctx.fillRect(-3, -1.5, 6 + hash2(seed, i, 3) * 7, 3);
      ctx.restore();
    }
    return;
  }
  if (p.kind === 'suitcase') {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0.4);
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    rrPath(ctx, -14, -8, 30, 20, 3);
    ctx.fill();
    ctx.fillStyle = '#5c4632';
    rrPath(ctx, -15, -10, 30, 20, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(20,14,10,0.6)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-15, -2);
    ctx.lineTo(15, -2);
    ctx.stroke();
    ctx.fillStyle = '#26221d';
    ctx.fillRect(-4, -14, 8, 4);
    ctx.fillStyle = 'rgba(196,178,120,0.5)';
    ctx.fillRect(-1, -6, 3, 4);
    ctx.restore();
    return;
  }
  if (p.kind === 'toy') {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0.7);
    if (hash2(seed, 1, 1) < 0.5) {
      // a small plush bear on its side
      ctx.fillStyle = '#8a6a4a';
      ctx.beginPath();
      ctx.arc(0, 0, 7, 0, TAU);
      ctx.arc(6, -5, 4, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#5c4430';
      ctx.beginPath();
      ctx.arc(-5, 4, 2.4, 0, TAU);
      ctx.arc(4, 5, 2.2, 0, TAU);
      ctx.fill();
    } else {
      ctx.fillStyle = '#7a2f28';
      rrPath(ctx, -8, -5, 17, 10, 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(200,220,220,0.4)';
      ctx.fillRect(-4, -3, 5, 5);
      ctx.fillStyle = '#1d1b18';
      ctx.beginPath();
      ctx.arc(-5, 5, 2.4, 0, TAU);
      ctx.arc(6, 5, 2.4, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return;
  }
  if (p.kind === 'wheelchair') {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0.3);
    ctx.strokeStyle = '#8a938c';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(-7, 3, 9, 0, TAU);
    ctx.arc(9, 3, 9, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = '#3d4642';
    rrPath(ctx, -9, -11, 18, 12, 2);
    ctx.fill();
    ctx.strokeStyle = '#6d766f';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(9, -10);
    ctx.lineTo(13, -20);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (p.kind === 'cart') {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle ?? 0.2);
    ctx.strokeStyle = '#8f9a94';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-14, -10);
    ctx.lineTo(14, -10);
    ctx.lineTo(11, 5);
    ctx.lineTo(-11, 5);
    ctx.closePath();
    ctx.stroke();
    for (let i = -8; i <= 8; i += 5) {
      ctx.beginPath();
      ctx.moveTo(i, -9);
      ctx.lineTo(i + 1, 4);
      ctx.stroke();
    }
    ctx.fillStyle = '#242826';
    ctx.beginPath();
    ctx.arc(-8, 9, 2.6, 0, TAU);
    ctx.arc(7, 9, 2.6, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(160,176,168,0.5)';
    ctx.beginPath();
    ctx.moveTo(-14, -10);
    ctx.lineTo(-18, -18);
    ctx.stroke();
    ctx.restore();
  }
}

/** Fixed things that stand above a body: walls, counters and other furniture. */
const CORPSE_BLOCKERS = new Set<string>([
  'wall', 'bed', 'table', 'crib', 'desk', 'gurney', 'pillar', 'stairs', 'elevator',
  'chair', 'cabinet', 'shelf', 'counter', 'sofa', 'fridge', 'stove', 'sink',
  'toilet', 'bathtub', 'wardrobe', 'tv', 'iv', 'washer', 'plant', 'bench',
  'locker', 'bin', 'monitor', 'scanner', 'screen', 'dumpster'
]);

/** Bodies from the current run, drawn under the living. A wall or a piece of
    furniture cuts the dead body at its near edge instead of being painted over. */
const REMAIN_HOLES = new WeakMap<Remain, {
  blockers: readonly WorldRect[]; x: number; y: number; reach: number; holes: readonly WorldRect[];
}>();

export function drawRemains(
  ctx: CanvasRenderingContext2D, remains: readonly Remain[],
  x0: number, y0: number, x1: number, y1: number,
  blockers: readonly WorldRect[] = []
): void {
  for (const r of remains) {
    if (r.x < x0 || r.x > x1 || r.y < y0 || r.y > y1) continue;
    const reach = Math.max(24, r.r * 2.4);
    // The walls and furniture a body is cut around do not move, and neither
    // does the body: find them once, not by walking the whole town per body
    // per frame (the top script cost of a fight with bodies on screen).
    let hit = REMAIN_HOLES.get(r);
    if (!hit || hit.blockers !== blockers || hit.x !== r.x || hit.y !== r.y || hit.reach !== reach) {
      const found: WorldRect[] = [];
      for (const q of blockers) {
        if (!CORPSE_BLOCKERS.has(q.kind)) continue;
        if (q.x > r.x + reach || q.x + q.w < r.x - reach ||
            q.y > r.y + reach || q.y + q.h < r.y - reach) continue;
        found.push(q);
      }
      hit = { blockers, x: r.x, y: r.y, reach, holes: found };
      REMAIN_HOLES.set(r, hit);
    }
    const holes = hit.holes;
    ctx.save();
    if (holes.length > 0) {
      ctx.beginPath();
      ctx.rect(r.x - reach, r.y - reach, reach * 2, reach * 2);
      for (const q of holes) ctx.rect(q.x, q.y, q.w, q.h);
      ctx.clip('evenodd');
    }
    ctx.translate(r.x, r.y);
    ctx.rotate(r.angle);
    // A downed survivor is a person, not a green enemy corpse: the same
    // clothed palettes the room's own dead use.
    const seed = Math.floor(r.seed * 9999);
    const pal = r.source === 'victim'
      ? VICTIM_PALETTES[Math.floor(hash2(seed, 4, 8) * VICTIM_PALETTES.length)]
      : ENEMIES[r.kind].palette;
    drawCorpse(ctx, Math.max(8, r.r * 1.05), seed, pal, false);
    ctx.restore();
  }
}

/** A taped-up noisemaker: an old alarm clock strapped to a can, red LED
    blinking with every beep, and sound rings while it is still going. */
function drawLure(ctx: CanvasRenderingContext2D, f: Flare, time: number): void {
  const on = Math.sin(time * TAU * 2) > 0.15;
  ctx.save();
  ctx.translate(f.x, f.y);
  // sound rings: one per beep, spreading and fading
  const ph = (time * 2) % 1;
  if (f.life > 0) {
    for (let k = 0; k < 2; k++) {
      const t = (ph + k * 0.5) % 1;
      ctx.strokeStyle = `rgba(255,90,70,${(0.42 * (1 - t)).toFixed(3)})`;
      ctx.lineWidth = 2.2 * (1 - t) + 0.6;
      ctx.beginPath();
      ctx.arc(0, 0, 12 + t * 46, 0, TAU);
      ctx.stroke();
    }
  }
  ctx.rotate(f.seed * TAU);
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(3, 4, 9, 6, 0, 0, TAU);
  ctx.fill();
  // the can
  ctx.fillStyle = '#5d6468';
  rrPath(ctx, -7, -6, 14, 12, 3);
  ctx.fill();
  ctx.fillStyle = '#8b9296';
  ctx.fillRect(-7, -2, 14, 2);
  // the clock face and its bells
  ctx.fillStyle = '#d8cfb6';
  ctx.beginPath();
  ctx.arc(0, 0, 4.6, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#b99a4a';
  ctx.beginPath();
  ctx.arc(-4.5, -5, 2.2, 0, TAU);
  ctx.arc(4.5, -5, 2.2, 0, TAU);
  ctx.fill();
  // duct tape
  ctx.fillStyle = 'rgba(150,150,140,0.85)';
  ctx.fillRect(-8, 3, 16, 2.4);
  // the LED
  ctx.fillStyle = on ? '#ff3b2e' : '#5a1612';
  ctx.beginPath();
  ctx.arc(0, -8.5, 2, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** Planks nailed across a doorway; they split and fall away as the dead bash them. */
export function drawBarricade(ctx: CanvasRenderingContext2D, b: Barricade): void {
  const wide = b.w > b.h;
  const len = wide ? b.w : b.h;
  const health = Math.max(0, b.hp / b.max);
  // three planks while whole, two when hurt, one at the end
  const planks = health > 0.66 ? 3 : health > 0.33 ? 2 : 1;
  ctx.save();
  ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
  if (!wide) ctx.rotate(Math.PI / 2);
  // shadow under the boards
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(-len / 2 + 2, -6, len, 14);
  const tilt = [-0.09, 0.07, -0.03];
  const shift = [-5, 1, 6];
  const tone = ['#8a6a46', '#7a5c3c', '#937250'];
  for (let i = 0; i < planks; i++) {
    ctx.save();
    ctx.translate(0, shift[i]);
    ctx.rotate(tilt[i]);
    const pl = len + 10;
    ctx.fillStyle = tone[i];
    ctx.fillRect(-pl / 2, -3.5, pl, 7);
    // grain and a darker edge
    ctx.fillStyle = 'rgba(40,24,10,0.45)';
    ctx.fillRect(-pl / 2, 2, pl, 1.5);
    ctx.fillStyle = 'rgba(255,235,200,0.12)';
    ctx.fillRect(-pl / 2, -3.5, pl, 1.2);
    // nail heads near each end
    ctx.fillStyle = '#c9c4b8';
    for (const nx of [-pl / 2 + 5, pl / 2 - 5]) {
      ctx.beginPath();
      ctx.arc(nx, 0, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  // splits once the planks are worn
  if (health < 0.8) {
    ctx.strokeStyle = 'rgba(30,16,6,0.8)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    const cracks = health < 0.4 ? 3 : 1;
    for (let k = 0; k < cracks; k++) {
      const cx = (-0.3 + k * 0.3) * len;
      ctx.moveTo(cx, -6);
      ctx.lineTo(cx + 4, -1);
      ctx.lineTo(cx - 2, 3);
      ctx.lineTo(cx + 3, 8);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** A molotov's pool: scorched ground, a low orange glow and licking flames
    that die down over the last second and a half. */
export function drawFire(ctx: CanvasRenderingContext2D, c: SimState['clouds'][number], time: number): void {
  const age = c.max - c.life;
  const grow = Math.min(1, age / 0.25);
  const fade = Math.min(1, c.life / 1.5);
  const k = grow * fade;
  if (k <= 0.01) return;
  const seed = Math.floor(c.seed * 9999);
  const r = c.r * 0.82;
  ctx.save();
  ctx.translate(c.x, c.y);
  // scorch: the ground goes dark where the fuel spread
  ctx.globalAlpha = 0.5 * grow;
  ctx.fillStyle = '#120c08';
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 1.02, r * 0.9, c.seed * 3, 0, TAU);
  ctx.fill();
  // heat glow
  const glow = ctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r * 1.1);
  glow.addColorStop(0, `rgba(255,150,60,${0.42 * k})`);
  glow.addColorStop(0.6, `rgba(220,90,30,${0.22 * k})`);
  glow.addColorStop(1, 'rgba(160,50,20,0)');
  ctx.globalAlpha = 1;
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.1, 0, TAU);
  ctx.fill();
  // tongues of flame, each flickering on its own beat
  const tongues = 16;
  for (let i = 0; i < tongues; i++) {
    const a = hash2(seed, i, 1) * TAU;
    const d = Math.sqrt(hash2(seed, i, 2)) * r * 0.85;
    const beat = time * (5 + hash2(seed, i, 3) * 4) + i * 1.7;
    const h = (7 + hash2(seed, i, 4) * 9) * (0.7 + 0.3 * Math.sin(beat)) * k;
    if (h < 1) continue;
    const x = Math.cos(a) * d;
    const y = Math.sin(a) * d;
    const w = h * 0.55;
    // outer orange, inner yellow
    ctx.fillStyle = `rgba(240,110,30,${0.75 * k})`;
    ctx.beginPath();
    ctx.moveTo(x - w, y + w * 0.4);
    ctx.quadraticCurveTo(x - w * 0.6, y - h * 0.6, x + Math.sin(beat) * 2, y - h * 1.5);
    ctx.quadraticCurveTo(x + w * 0.6, y - h * 0.6, x + w, y + w * 0.4);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = `rgba(255,214,110,${0.8 * k})`;
    ctx.beginPath();
    ctx.ellipse(x, y - h * 0.2, w * 0.45, h * 0.45, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}
