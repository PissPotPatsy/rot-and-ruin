/* ============================================================
   Stair flights

   A wide flight runs along the long axis of its stairwell rectangle:
   a real head landing at the low-coordinate end, open treads below it,
   a shallow threshold at the foot, and a handrail with balusters and
   newel posts down both sides. The generator keeps the whole footprint
   clear of the walls, so no end or side runs into solid wall.
   ============================================================ */

export type StairPalette = {
  base: string; edge: string; stringer: string; stringerLight: string;
  landing: string; landingAlt: string; landingEdge: string; seam: string;
  treadA: string; treadB: string; riser: string; nosing: string; grain: string;
  threshold: string; thresholdEdge: string;
  rail: string; railLight: string; railShadow: string;
  baluster: string; balusterLight: string;
  newel: string; newelLight: string; arrow: string;
};

const TIMBER: StairPalette = {
  base: '#2b241c', edge: '#17130f', stringer: '#1d1812', stringerLight: '#4a3d2e',
  landing: '#7a674d', landingAlt: '#6e5b43', landingEdge: '#a58c68', seam: 'rgba(20,14,9,0.42)',
  treadA: '#8a7457', treadB: '#7b674c', riser: 'rgba(10,7,5,0.62)', nosing: 'rgba(255,238,205,0.4)',
  grain: 'rgba(45,33,22,0.26)', threshold: '#6a5842', thresholdEdge: '#a38c69',
  rail: '#b99a70', railLight: 'rgba(255,242,214,0.62)', railShadow: 'rgba(10,7,5,0.4)',
  baluster: '#6f5a41', balusterLight: 'rgba(236,218,186,0.42)',
  newel: '#8b6f4d', newelLight: 'rgba(255,238,205,0.55)', arrow: 'rgba(238,190,104,0.68)'
};

const STEEL: StairPalette = {
  base: '#252b2a', edge: '#101514', stringer: '#1a201f', stringerLight: '#4c5855',
  landing: '#6a7471', landingAlt: '#606a67', landingEdge: '#97a39f', seam: 'rgba(8,12,11,0.44)',
  treadA: '#7f8a86', treadB: '#717c78', riser: 'rgba(6,10,9,0.62)', nosing: 'rgba(238,247,243,0.42)',
  grain: 'rgba(18,24,22,0.24)', threshold: '#5c6663', thresholdEdge: '#9ba8a3',
  rail: '#c3ceca', railLight: 'rgba(248,255,252,0.68)', railShadow: 'rgba(6,10,9,0.42)',
  baluster: '#697572', balusterLight: 'rgba(238,247,243,0.4)',
  newel: '#8e9a96', newelLight: 'rgba(248,255,252,0.6)', arrow: 'rgba(234,188,98,0.72)'
};

export interface StairLayout {
  horizontal: boolean;
  length: number;
  width: number;
  landing: number;
  lip: number;
  run: number;
  steps: number;
  wood: boolean;
  palette: StairPalette;
}

/** Shared layout for the painter and the render gate: landing depth, tread
    count, rail band and the palette used by drawStairs. */
export function stairLayout(w: number, h: number, wood: boolean): StairLayout {
  const horizontal = w >= h;
  const length = horizontal ? w : h;
  const width = horizontal ? h : w;
  const landing = Math.max(34, Math.min(width * 0.64, length * 0.46));
  const lip = Math.max(8, Math.min(12, length * 0.065));
  const run = Math.max(24, length - landing - lip);
  const steps = Math.max(6, Math.min(18, Math.round(run / 12)));
  return {
    horizontal, length, width, landing, lip, run, steps,
    wood, palette: wood ? TIMBER : STEEL
  };
}

/** Draw one stair rectangle in the current (possibly rotated) canvas frame. */
export function drawStairs(
  ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, wood: boolean
): void {
  const layout = stairLayout(w, h, wood);
  const horizontal = layout.horizontal;
  const L = layout.length;
  const W = layout.width;
  const landing = layout.landing;
  const lip = layout.lip;
  const run = layout.run;
  const steps = layout.steps;
  const pal = layout.palette;

  // Map (along the flight, across the flight) to canvas coordinates.
  const band = (a0: number, a1: number, c0: number, c1: number, fill: string): void => {
    if (a1 <= a0 || c1 <= c0) return;
    ctx.fillStyle = fill;
    if (horizontal) ctx.fillRect(x + a0, y + c0, a1 - a0, c1 - c0);
    else ctx.fillRect(x + c0, y + a0, c1 - c0, a1 - a0);
  };

  // Dark rim, then the flight deck and full-length side stringers.
  band(0, L, 0, W, pal.edge);
  band(2, L - 2, 2, W - 2, pal.base);
  band(0, L, 0, 5, pal.stringer);
  band(0, L, W - 5, W, pal.stringer);
  band(3, L - 3, 0, 1.5, pal.stringerLight);
  band(3, L - 3, W - 1.5, W, pal.stringerLight);

  // Head landing at the low-coordinate end: deep enough to turn on.
  const step = run / steps;

  band(3, landing, 5, W - 5, pal.landing);
  // Laid deck boards across the landing, with alternating tone and seams.
  let panel = 0;
  for (let c = 5; c < W - 5 - 0.01; c += 17, panel++) {
    const c1 = Math.min(W - 5, c + 17);
    if (panel % 2 === 1) band(3, landing, c, c1, pal.landingAlt);
    ctx.fillStyle = pal.seam;
    if (horizontal) ctx.fillRect(x + 4, y + c, landing - 7, 1);
    else ctx.fillRect(x + c, y + 4, 1, landing - 7);
  }
  band(3, landing, 5, 7.5, pal.landingEdge);
  band(3, landing, W - 7.5, W - 5, pal.landingEdge);
  band(landing - 3, landing, 5, W - 5, pal.landingEdge);
  band(landing, landing + 2, 5, W - 5, pal.seam);

  // Painted arrow on the landing, pointing up the flight toward the head.
  const ca = landing * 0.5;
  const cc = W * 0.5;
  const arrow: [number, number][] = [
    [ca - 10, cc], [ca + 1, cc - 8.5], [ca + 1, cc - 3.5],
    [ca + 10, cc - 3.5], [ca + 10, cc + 3.5], [ca + 1, cc + 3.5],
    [ca + 1, cc + 8.5]
  ];
  ctx.fillStyle = pal.arrow;
  ctx.beginPath();
  arrow.forEach(([a, c], i) => {
    const px = horizontal ? x + a : x + c;
    const py = horizontal ? y + c : y + a;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.fill();

  // Full-width treads: lit nosing, dark riser, subtle side shading and grain.
  for (let i = 0; i < steps; i++) {
    const a0 = landing + i * step;
    const a1 = a0 + step;
    band(a0, a1, 5, W - 5, i % 2 === 0 ? pal.treadA : pal.treadB);
    band(a0, a1, 5, 10, 'rgba(0,0,0,0.14)');
    band(a0, a1, W - 10, W - 5, 'rgba(0,0,0,0.14)');
    band(a0 + step * 0.56, a0 + step * 0.56 + 1, W * 0.28, W * 0.72, pal.grain);
    band(a0, a0 + 2, 5, W - 5, pal.riser);
    band(a1 - 1.5, a1, 5, W - 5, pal.seam);
    band(a0 + 2, a0 + 3.2, 6, W - 6, pal.nosing);
  }

  // Shallow foot threshold, then the dark outer rim.
  band(L - lip, L, 5, W - 5, pal.threshold);
  band(L - lip, L - lip + 2, 5, W - 5, pal.thresholdEdge);
  band(L - 2, L, 5, W - 5, pal.edge);

  // Balusters just inside both handrails, from the landing head to the foot.
  for (let ba = 6; ba < L - 8; ba += 12) {
    band(ba, ba + 2, 6, 9, pal.baluster);
    band(ba, ba + 1, 6, 7.5, pal.balusterLight);
    band(ba, ba + 2, W - 9, W - 6, pal.baluster);
    band(ba, ba + 1, W - 7.5, W - 6, pal.balusterLight);
  }

  // Handrails run the whole flight on both sides, with a shadow and highlight.
  band(3, L - 4, 6, 8.5, pal.railShadow);
  band(3, L - 4, W - 8.5, W - 6, pal.railShadow);
  band(2, L - 3, 1.5, 6, pal.rail);
  band(2, L - 3, W - 6, W - 1.5, pal.rail);
  band(2, L - 3, 2.6, 3.6, pal.railLight);
  band(2, L - 3, W - 3.6, W - 2.6, pal.railLight);

  // Newel posts at the four corners, on top of the rails.
  const posts: [number, number][] = [
    [1, 1], [1, W - 10], [L - 10, 1], [L - 10, W - 10]
  ];
  for (const [pa, pc] of posts) {
    band(pa + 1.5, pa + 10.5, pc + 1.5, pc + 10.5, 'rgba(0,0,0,0.34)');
    band(pa, pa + 9, pc, pc + 9, pal.newel);
    band(pa + 1, pa + 3, pc + 1, pc + 8, pal.newelLight);
    band(pa + 1, pa + 8, pc + 1, pc + 2, pal.newelLight);
    band(pa + 3, pa + 6, pc + 3, pc + 6, pal.railShadow);
  }
}
