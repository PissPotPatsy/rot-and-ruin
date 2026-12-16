import { hash2 } from '../core';
import type { WorldRect } from '../sim/types';

/** True overhead roof drawing for the houses, driven by the house data itself.
    Every shape and colour comes from the WorldRect placed from TOWN_HOUSES. */

function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * f)));
  const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * f)));
  const b = Math.max(0, Math.min(255, Math.round((n & 255) * f)));
  return `rgb(${r},${g},${b})`;
}

function poly(ctx: CanvasRenderingContext2D, pts: [number, number][], fill: string): void {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

export function drawHouseRoof(ctx: CanvasRenderingContext2D, b: WorldRect): void {
  if (b.kind !== 'building' || b.use !== 'house' || !b.roofForm || !b.roofColor) return;
  const form = b.roofForm;
  const col = b.roofColor;
  const light = shade(col, 1.22);
  const mid = shade(col, 1.0);
  const dark = shade(col, 0.76);
  const deep = shade(col, 0.56);
  // The roof uses the house's true local width/depth; x/y/w/h are only the
  // world bounds of the rotated footprint.
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const w = b.rw ?? b.w;
  const h = b.rh ?? b.h;
  const x0 = -w / 2;
  const y0 = -h / 2;
  const x1 = w / 2;
  const y1 = h / 2;
  const longX = w >= h;

  // ground shadow, cast away from the moon
  ctx.save();
  ctx.translate(cx + 13, cy + 17);
  ctx.rotate(b.angle);
  ctx.fillStyle = 'rgba(0,0,0,0.46)';
  ctx.fillRect(x0 - 3, y0 - 3, w + 6, h + 6);
  ctx.restore();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(b.angle);

  // eaves and fascia
  ctx.fillStyle = '#2a2520';
  ctx.fillRect(x0 - 5, y0 - 5, w + 10, h + 10);
  ctx.fillStyle = deep;
  ctx.fillRect(x0, y0, w, h);

  if (form === 'flat') {
    // parapet wall around a flat roof deck
    ctx.fillStyle = mid;
    ctx.fillRect(x0, y0, w, h);
    ctx.fillStyle = deep;
    ctx.fillRect(x0 + 12, y0 + 12, w - 24, h - 24);
    ctx.fillStyle = shade(col, 0.92);
    ctx.fillRect(x0 + 19, y0 + 19, w - 38, h - 38);
    ctx.strokeStyle = 'rgba(10,12,12,0.5)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x0 + 19, y0 + 19, w - 38, h - 38);
    // gravel flecks
    for (let i = 0; i < 34; i++) {
      const gx = x0 + 26 + hash2(b.x + i, b.y, 2) * (w - 52);
      const gy = y0 + 26 + hash2(b.x, b.y + i, 5) * (h - 52);
      ctx.fillStyle = hash2(i, b.x, b.y) < 0.5 ? 'rgba(230,226,210,0.10)' : 'rgba(0,0,0,0.16)';
      ctx.fillRect(gx, gy, 3 + hash2(i, 7, 1) * 5, 2 + hash2(i, 2, 8) * 3);
    }
    // roof plant: AC box, duct and vent pipe
    const ax = x0 + w * 0.18;
    const ay = y0 + h * 0.22;
    const aw = Math.max(34, Math.min(66, w * 0.12));
    const ah = Math.max(26, Math.min(48, h * 0.12));
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(ax + 5, ay + 6, aw, ah);
    ctx.fillStyle = '#58605c';
    ctx.fillRect(ax, ay, aw, ah);
    ctx.strokeStyle = 'rgba(200,214,206,0.25)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ax + 2, ay + 2, aw - 4, ah - 4);
    ctx.fillStyle = '#303834';
    for (let gy2 = ay + 6; gy2 < ay + ah - 4; gy2 += 6) ctx.fillRect(ax + 5, gy2, aw - 10, 2);
    const vx = x0 + w * 0.7;
    const vy = y0 + h * 0.26;
    ctx.fillStyle = '#3d4642';
    ctx.beginPath();
    ctx.arc(vx, vy, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(190,204,196,0.28)';
    ctx.lineWidth = 2;
    ctx.stroke();
  } else if (form === 'hip') {
    // four slopes meeting at a short ridge
    const alongX = longX;
    const inset = (alongX ? h : w) * 0.42;
    const halfRidge = (alongX ? w : h) * 0.24;
    if (alongX) {
      const ymid = 0;
      poly(ctx, [[x0, y0], [x1, y0], [halfRidge, ymid], [-halfRidge, ymid]], light);
      poly(ctx, [[x0, y1], [x1, y1], [halfRidge, ymid], [-halfRidge, ymid]], dark);
      poly(ctx, [[x0, y0], [-halfRidge, ymid], [x0, y1]], mid);
      poly(ctx, [[x1, y0], [halfRidge, ymid], [x1, y1]], mid);
      ctx.strokeStyle = 'rgba(16,14,12,0.35)';
      ctx.lineWidth = 3;
      for (let i = 1; i < 7; i++) {
        const sx = x0 + (w * i) / 7;
        if (Math.abs(sx) < halfRidge) {
          ctx.beginPath();
          ctx.moveTo(sx, y0); ctx.lineTo(sx, ymid); ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(sx, ymid); ctx.lineTo(sx, y1); ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(sx, y0); ctx.lineTo(sx < 0 ? x0 + inset * 0.45 : x1 - inset * 0.45, ymid); ctx.stroke();
        }
      }
      ctx.strokeStyle = 'rgba(236,228,210,0.28)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-halfRidge, ymid); ctx.lineTo(halfRidge, ymid); ctx.stroke();
      ctx.strokeStyle = 'rgba(18,14,10,0.42)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x0, y0); ctx.lineTo(halfRidge, ymid); ctx.lineTo(x1, y0); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x0, y1); ctx.lineTo(halfRidge, ymid); ctx.lineTo(x1, y1); ctx.stroke();
    } else {
      poly(ctx, [[x0, y0], [x0, y1], [0, halfRidge], [0, -halfRidge]], light);
      poly(ctx, [[x1, y0], [x1, y1], [0, halfRidge], [0, -halfRidge]], dark);
      poly(ctx, [[x0, y0], [0, -halfRidge], [x1, y0]], mid);
      poly(ctx, [[x0, y1], [0, halfRidge], [x1, y1]], mid);
      ctx.strokeStyle = 'rgba(16,14,12,0.35)';
      ctx.lineWidth = 3;
      for (let i = 1; i < 7; i++) {
        const sy = y0 + (h * i) / 7;
        if (Math.abs(sy) < halfRidge) {
          ctx.beginPath();
          ctx.moveTo(x0, sy); ctx.lineTo(0, sy); ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(0, sy); ctx.lineTo(x1, sy); ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(x0, sy); ctx.lineTo(0, sy < 0 ? y0 + inset * 0.45 : y1 - inset * 0.45); ctx.stroke();
        }
      }
      ctx.strokeStyle = 'rgba(236,228,210,0.28)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(0, -halfRidge); ctx.lineTo(0, halfRidge); ctx.stroke();
      ctx.strokeStyle = 'rgba(18,14,10,0.42)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x0, y0); ctx.lineTo(0, halfRidge); ctx.lineTo(x0, y1); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x1, y0); ctx.lineTo(0, halfRidge); ctx.lineTo(x1, y1); ctx.stroke();
    }
  } else {
    // gable: two planes meeting at a ridge along the long axis
    if (longX) {
      poly(ctx, [[x0, y0], [x1, y0], [x1, 0], [x0, 0]], light);
      poly(ctx, [[x0, y1], [x1, y1], [x1, 0], [x0, 0]], dark);
      ctx.strokeStyle = 'rgba(16,14,12,0.22)';
      ctx.lineWidth = 2;
      for (let i = 1; i < 10; i++) {
        const sx = x0 + (w * i) / 10;
        ctx.beginPath();
        ctx.moveTo(sx, y0); ctx.lineTo(sx, 0); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(sx, y1); ctx.lineTo(sx, 0); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(244,236,216,0.30)';
      ctx.fillRect(x0 + 4, -3, w - 8, 6);
      ctx.fillStyle = 'rgba(12,10,8,0.40)';
      ctx.fillRect(x0, -5, w, 3);
      ctx.fillRect(x0, 2, w, 3);
      // gable end caps
      poly(ctx, [[x0, y0], [x0 + Math.min(w * 0.12, 46), 0], [x0, y1]], deep);
      poly(ctx, [[x1, y0], [x1 - Math.min(w * 0.12, 46), 0], [x1, y1]], deep);
    } else {
      poly(ctx, [[x0, y0], [x0, y1], [0, y1], [0, y0]], light);
      poly(ctx, [[x1, y0], [x1, y1], [0, y1], [0, y0]], dark);
      ctx.strokeStyle = 'rgba(16,14,12,0.22)';
      ctx.lineWidth = 2;
      for (let i = 1; i < 10; i++) {
        const sy = y0 + (h * i) / 10;
        ctx.beginPath();
        ctx.moveTo(x0, sy); ctx.lineTo(0, sy); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x1, sy); ctx.lineTo(0, sy); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(244,236,216,0.30)';
      ctx.fillRect(-3, y0 + 4, 6, h - 8);
      ctx.fillStyle = 'rgba(12,10,8,0.40)';
      ctx.fillRect(-5, y0, 3, h);
      ctx.fillRect(2, y0, 3, h);
      poly(ctx, [[x0, y0], [0, y0 + Math.min(h * 0.12, 46)], [x1, y0]], deep);
      poly(ctx, [[x0, y1], [0, y1 - Math.min(h * 0.12, 46)], [x1, y1]], deep);
    }
  }

  if (form === 'cross') {
    // a perpendicular wing cuts across the main gable, with its own ridge
    const side = hash2(b.x | 0, b.y | 0, 13) < 0.5 ? -1 : 1;
    if (longX) {
      const wx = side * w * 0.14;
      const ww = Math.max(120, Math.min(w * 0.42, 250));
      const xa = Math.max(x0 + 18, wx - ww / 2);
      const xb = Math.min(x1 - 18, wx + ww / 2);
      poly(ctx, [[xa, y0], [wx, y0], [wx, y1], [xa, y1]], shade(col, 1.34));
      poly(ctx, [[wx, y0], [xb, y0], [xb, y1], [wx, y1]], shade(col, 0.9));
      ctx.strokeStyle = 'rgba(246,238,218,0.42)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(wx, y0 + 4); ctx.lineTo(wx, y1 - 4); ctx.stroke();
      ctx.strokeStyle = 'rgba(14,12,10,0.55)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(xa, y0); ctx.lineTo(xa, y1); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(xb, y0); ctx.lineTo(xb, y1); ctx.stroke();
      // gable end caps on the cross wing
      ctx.fillStyle = deep;
      ctx.fillRect(xa, y0 - 4, xb - xa, 10);
      ctx.fillRect(xa, y1 - 6, xb - xa, 10);
    } else {
      const wy = side * h * 0.14;
      const wh = Math.max(120, Math.min(h * 0.42, 250));
      const ya = Math.max(y0 + 18, wy - wh / 2);
      const yb = Math.min(y1 - 18, wy + wh / 2);
      poly(ctx, [[x0, ya], [x0, wy], [x1, wy], [x1, ya]], shade(col, 1.34));
      poly(ctx, [[x0, wy], [x0, yb], [x1, yb], [x1, wy]], shade(col, 0.9));
      ctx.strokeStyle = 'rgba(246,238,218,0.42)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(x0 + 4, wy); ctx.lineTo(x1 - 4, wy); ctx.stroke();
      ctx.strokeStyle = 'rgba(14,12,10,0.55)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(x0, ya); ctx.lineTo(x1, ya); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x0, yb); ctx.lineTo(x1, yb); ctx.stroke();
      ctx.fillStyle = deep;
      ctx.fillRect(x0 - 4, ya, 10, yb - ya);
      ctx.fillRect(x1 - 6, ya, 10, yb - ya);
    }
  }

  // brick chimney for the pitched roofs
  if (form !== 'flat') {
    const chx = longX ? x0 + w * 0.7 : x0 + w * 0.22;
    const chy = longX ? y0 + h * 0.22 : y0 + h * 0.72;
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(chx + 5, chy + 6, 26, 24);
    ctx.fillStyle = shade(col, 0.7);
    ctx.fillRect(chx, chy, 26, 24);
    ctx.strokeStyle = 'rgba(20,16,12,0.6)';
    ctx.lineWidth = 2;
    ctx.strokeRect(chx, chy, 26, 24);
    ctx.fillStyle = '#1c1814';
    ctx.fillRect(chx + 6, chy + 5, 14, 14);
  }

  // crisp eave outline
  ctx.strokeStyle = 'rgba(12,10,8,0.62)';
  ctx.lineWidth = 5;
  ctx.strokeRect(x0, y0, w, h);
  ctx.restore();
}

