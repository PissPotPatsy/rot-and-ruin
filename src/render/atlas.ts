import { TAU, hash2, mulberry32 } from '../core';

/* ============================================================
   atlas — every pixel in this game is generated at boot.
   No image files, no network, no fonts to load.
   ============================================================ */

export type TileKind = 'grass' | 'asphalt' | 'concrete' | 'dirt';

export interface Atlas {
  tiles: Record<TileKind, HTMLCanvasElement>;
  patterns: Record<TileKind, CanvasPattern | null>;
  glow: HTMLCanvasElement;
  smoke: HTMLCanvasElement;
  grain: HTMLCanvasElement;
  blood: HTMLCanvasElement[];
  scorch: HTMLCanvasElement;
  acid: HTMLCanvasElement;
}

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function grainNoise(g: CanvasRenderingContext2D, size: number, count: number, rand: () => number, alpha: number): void {
  for (let i = 0; i < count; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const s = 0.6 + rand() * 1.8;
    const v = rand();
    g.fillStyle = v < 0.5 ? `rgba(255,255,255,${alpha * (0.4 + rand())})` : `rgba(0,0,0,${alpha * (0.5 + rand())})`;
    g.fillRect(x, y, s, s * (0.5 + rand()));
  }
}


/** A repeating ground tile with no seams. Each generator scatters blobs,
    blades and cracks at random points; whatever crossed an edge used to be
    cut off there, so the repeat showed every 384px as a faint square across
    the whole town. The detail is drawn onto a 3x3 canvas around the tile,
    then every spilled part is folded back in from the opposite edge. */
function seamless(S: number, bg: string, draw: (g: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const c = canvas(S, S);
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, S, S);
  const big = canvas(S * 3, S * 3);
  const bg2 = big.getContext('2d')!;
  bg2.translate(S, S);
  draw(bg2);
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      g.drawImage(big, (ox - 1) * S, (oy - 1) * S);
    }
  }
  return c;
}

function grassTile(): HTMLCanvasElement {
  const S = 384;
  const rand = mulberry32(0x51ee);
  return seamless(S, '#2b3a25', (g) => {
    // broad damp patches
    for (let i = 0; i < 90; i++) {
      const x = rand() * S;
      const y = rand() * S;
      const r = 18 + rand() * 62;
      const t = rand();
      g.fillStyle = t < 0.45
        ? `rgba(${38 + rand() * 14 | 0},${52 + rand() * 18 | 0},${28 + rand() * 10 | 0},${0.25 + rand() * 0.3})`
        : `rgba(${24 + rand() * 8 | 0},${34 + rand() * 10 | 0},${18 + rand() * 6 | 0},${0.3 + rand() * 0.3})`;
      g.beginPath();
      g.ellipse(x, y, r, r * (0.5 + rand() * 0.55), rand() * TAU, 0, TAU);
      g.fill();
    }
    // dry straw and blades
    for (let i = 0; i < 2600; i++) {
      const x = rand() * S;
      const y = rand() * S;
      const h = 2 + rand() * 5;
      const lean = (rand() - 0.5) * 3;
      const t = rand();
      g.strokeStyle = t < 0.35
        ? `rgba(${96 + rand() * 40 | 0},${104 + rand() * 34 | 0},${62 + rand() * 20 | 0},${0.18 + rand() * 0.22})`
        : t < 0.75
          ? `rgba(${46 + rand() * 20 | 0},${62 + rand() * 22 | 0},${34 + rand() * 12 | 0},${0.35 + rand() * 0.3})`
          : `rgba(10,16,9,${0.3 + rand() * 0.3})`;
      g.lineWidth = 0.9 + rand() * 0.7;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + lean, y - h);
      g.stroke();
    }
    grainNoise(g, S, 1500, rand, 0.05);
  });
}

function asphaltTile(): HTMLCanvasElement {
  const S = 384;
  const rand = mulberry32(0xa5fa);
  return seamless(S, '#232629', (g) => {
    for (let i = 0; i < 260; i++) {
      const x = rand() * S;
      const y = rand() * S;
      const r = 8 + rand() * 40;
      g.fillStyle = rand() < 0.5
        ? `rgba(30,33,34,${0.25 + rand() * 0.35})`
        : `rgba(14,16,17,${0.2 + rand() * 0.35})`;
      g.beginPath();
      g.ellipse(x, y, r, r * (0.6 + rand() * 0.5), rand() * TAU, 0, TAU);
      g.fill();
    }
    // aggregate
    for (let i = 0; i < 5000; i++) {
      const x = rand() * S;
      const y = rand() * S;
      const v = rand();
      g.fillStyle = v < 0.5
        ? `rgba(${110 + rand() * 50 | 0},${112 + rand() * 46 | 0},${108 + rand() * 40 | 0},${0.08 + rand() * 0.14})`
        : `rgba(6,7,8,${0.2 + rand() * 0.3})`;
      g.fillRect(x, y, 1 + rand() * 1.6, 1 + rand() * 1.6);
    }
    // cracks
    for (let i = 0; i < 9; i++) {
      let x = rand() * S;
      let y = rand() * S;
      let a = rand() * TAU;
      g.strokeStyle = `rgba(8,9,10,${0.5 + rand() * 0.4})`;
      g.lineWidth = 0.8 + rand() * 1.4;
      g.beginPath();
      g.moveTo(x, y);
      for (let k = 0; k < 9; k++) {
        a += (rand() - 0.5) * 1.1;
        x += Math.cos(a) * (7 + rand() * 16);
        y += Math.sin(a) * (7 + rand() * 16);
        g.lineTo(x, y);
      }
      g.stroke();
    }
    grainNoise(g, S, 1800, rand, 0.035);
  });
}

function concreteTile(): HTMLCanvasElement {
  const S = 384;
  const rand = mulberry32(0xc0ac);
  return seamless(S, '#36393b', (g) => {
    for (let i = 0; i < 140; i++) {
      const x = rand() * S;
      const y = rand() * S;
      const r = 10 + rand() * 50;
      g.fillStyle = rand() < 0.5
        ? `rgba(46,48,46,${0.2 + rand() * 0.3})`
        : `rgba(20,22,21,${0.2 + rand() * 0.3})`;
      g.beginPath();
      g.ellipse(x, y, r, r * 0.7, rand() * TAU, 0, TAU);
      g.fill();
    }
    grainNoise(g, S, 2600, rand, 0.035);
    // expansion joints
    g.strokeStyle = 'rgba(12,14,13,0.55)';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, S / 2);
    g.lineTo(S, S / 2);
    g.stroke();
    g.beginPath();
    g.moveTo(S / 2, 0);
    g.lineTo(S / 2, S);
    g.stroke();
  });
}

function dirtTile(): HTMLCanvasElement {
  const S = 384;
  const rand = mulberry32(0xd1a7);
  return seamless(S, '#332c1e', (g) => {
    for (let i = 0; i < 180; i++) {
      const x = rand() * S;
      const y = rand() * S;
      const r = 6 + rand() * 44;
      g.fillStyle = rand() < 0.5
        ? `rgba(${54 + rand() * 20 | 0},${46 + rand() * 16 | 0},${30 + rand() * 10 | 0},${0.2 + rand() * 0.3})`
        : `rgba(${26 + rand() * 10 | 0},${22 + rand() * 8 | 0},${14 + rand() * 6 | 0},${0.25 + rand() * 0.3})`;
      g.beginPath();
      g.ellipse(x, y, r, r * 0.6, rand() * TAU, 0, TAU);
      g.fill();
    }
    for (let i = 0; i < 900; i++) {
      const x = rand() * S;
      const y = rand() * S;
      g.fillStyle = `rgba(${80 + rand() * 40 | 0},${72 + rand() * 30 | 0},${52 + rand() * 20 | 0},${0.12 + rand() * 0.25})`;
      g.fillRect(x, y, 1 + rand() * 2, 1 + rand() * 2);
    }
  });
}

function radial(size: number, stops: [number, string][]): HTMLCanvasElement {
  const c = canvas(size, size);
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [p, col] of stops) grad.addColorStop(p, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

function smokeSprite(): HTMLCanvasElement {
  const S = 192;
  const c = canvas(S, S);
  const g = c.getContext('2d')!;
  const rand = mulberry32(0x5f0c);
  for (let i = 0; i < 26; i++) {
    const x = S / 2 + (rand() - 0.5) * S * 0.5;
    const y = S / 2 + (rand() - 0.5) * S * 0.5;
    const r = S * (0.1 + rand() * 0.24);
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(214,220,210,${0.16 + rand() * 0.1})`);
    grad.addColorStop(1, 'rgba(200,208,198,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fill();
  }
  return c;
}

function bloodSprite(seed: number): HTMLCanvasElement {
  const S = 160;
  const c = canvas(S, S);
  const g = c.getContext('2d')!;
  const rand = mulberry32((Math.imul(seed, 0x9e3779b1) ^ 0x51ed) >>> 0);
  const cx = S / 2;
  const cy = S / 2;
  const kind = seed % 6;
  const baseRot = rand() * TAU;
  const red = (alpha: number, lo = 60, spread = 36): string =>
    `rgba(${Math.floor(lo + rand() * spread)},${Math.floor(8 + rand() * 9)},${Math.floor(7 + rand() * 7)},${alpha.toFixed(2)})`;
  // A ragged pool outline: harmonic lobes plus per-vertex jitter, so no two
  // pools share a round chain of ellipses.
  const blob = (
    bx: number, by: number, rx: number, ry: number, rot: number,
    lobes: number, rough: number, fill: string
  ): void => {
    const n = 26;
    const phase = rand() * TAU;
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    g.fillStyle = fill;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const wob = 1 + 0.22 * Math.sin(a * lobes + phase) +
        0.11 * Math.sin(a * (lobes + 2) - phase * 1.5) + (rand() - 0.5) * rough;
      const px = Math.cos(a) * rx * wob;
      const py = Math.sin(a) * ry * wob;
      const x = bx + px * cr - py * sr;
      const y = by + px * sr + py * cr;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
    g.fill();
  };
  // Tapered cast-off arm from the pool edge.
  const arm = (ang: number, len: number, width: number, alpha: number): void => {
    const bend = (rand() - 0.5) * 0.45;
    g.save();
    g.translate(cx, cy);
    g.rotate(ang);
    g.fillStyle = red(alpha);
    g.beginPath();
    g.moveTo(0, -width);
    g.quadraticCurveTo(len * 0.52, -width * 0.55 + len * bend * 0.18, len, len * bend * 0.1);
    g.quadraticCurveTo(len * 0.55, width * 0.55 + len * bend * 0.18, 0, width);
    g.closePath();
    g.fill();
    g.restore();
  };
  // A drop: round when small, stretched with a tail toward the pool when it
  // flew far enough to string out.
  const drop = (d: number, ang: number, size: number, stretch: number, alpha: number): void => {
    const x = cx + Math.cos(ang) * d;
    const y = cy + Math.sin(ang) * d;
    g.save();
    g.translate(x, y);
    g.rotate(ang);
    g.fillStyle = red(alpha, 56, 34);
    g.beginPath();
    g.ellipse(0, 0, size * stretch, size, 0, 0, TAU);
    g.fill();
    if (stretch > 1.15) {
      g.beginPath();
      g.moveTo(0, -size * 0.85);
      g.lineTo(-size * (stretch + 1.5), 0);
      g.lineTo(0, size * 0.85);
      g.closePath();
      g.fill();
    }
    g.restore();
  };

  // Three to eight tapered arms: radial bursts spread all round, cast-off
  // pools throw a fan in one direction, and a puddle keeps short drips.
  const armCount = kind === 4 ? 3 : kind === 1 ? 5 : kind === 2 ? 6 : kind === 3 ? 5 : kind === 5 ? 8 : 7;
  for (let i = 0; i < armCount; i++) {
    let ang: number;
    if (kind === 1 || kind === 4) {
      ang = baseRot + (i - (armCount - 1) / 2) * 0.42 + (rand() - 0.5) * 0.18;
    } else {
      ang = baseRot + (i / armCount) * TAU + (rand() - 0.5) * 0.55;
    }
    const len = kind === 4 ? 18 + rand() * 22 : kind === 3 ? 26 + rand() * 30 : 30 + rand() * 26;
    const width = kind === 4 ? 2.2 + rand() * 2.6 : 3 + rand() * 4.6;
    arm(ang, len, width, 0.58 + rand() * 0.3);
  }

  // Central pool with an asymmetric halo, side lobes and a dark wet centre.
  const coreR = S * (kind === 4 ? 0.13 + rand() * 0.032 : 0.168 + rand() * 0.045);
  const coreRot = kind === 1 ? baseRot : kind === 2 ? baseRot + Math.PI / 2 : rand() * TAU;
  const coreY = coreR * (0.72 + rand() * 0.38);
  blob(cx, cy, coreR * 1.36, coreY * 1.36, coreRot, 3 + Math.floor(rand() * 3), 0.4, red(0.42));
  if (kind === 2) {
    const dx = Math.cos(baseRot) * coreR * 0.95;
    const dy = Math.sin(baseRot) * coreR * 0.95;
    blob(cx + dx, cy + dy, coreR * 0.8, coreY * 0.75, baseRot, 3, 0.26, red(0.8));
    blob(cx + dx * 0.55, cy + dy * 0.55, coreR * 0.42, coreY * 0.35, baseRot, 2, 0.2, red(0.68));
  }
  const sideLobes = 4 + Math.floor(rand() * 2);
  for (let i = 0; i < sideLobes; i++) {
    const a = baseRot + (i / sideLobes) * TAU + (rand() - 0.5) * 0.9;
    const off = coreR * (0.4 + rand() * 0.3);
    const rr = coreR * (0.46 + rand() * 0.3);
    if (off + rr * 1.55 > 67) continue;
    blob(cx + Math.cos(a) * off, cy + Math.sin(a) * off, rr, rr * (0.62 + rand() * 0.38),
      a + (rand() - 0.5) * 0.5, 3, 0.38, red(0.82));
  }
  blob(cx, cy, coreR * 1.08, coreY * 1.08, coreRot, kind === 0 ? 6 : 4,
    0.36, red(0.56, 56, 32));
  blob(cx, cy, coreR, coreY, coreRot, kind === 0 ? 5 : kind === 5 ? 6 : 3,
    kind === 3 ? 0.42 : 0.26, red(0.9, 56, 32));
  blob(cx, cy, coreR * 0.56, coreY * 0.56, coreRot, 3, 0.24, red(0.62, 40, 24));

  // Small satellite pools thrown beyond the main pool.
  const chunks = kind === 3 ? 3 : kind === 5 ? 5 : 3 + Math.floor(rand() * 2);
  for (let i = 0; i < chunks; i++) {
    const a = kind === 1 || kind === 4
      ? baseRot + (rand() - 0.5) * (kind === 4 ? 1.3 : 1.7)
      : rand() * TAU;
    const rr = coreR * (0.15 + rand() * 0.16);
    const d = Math.min(coreR * (1.3 + rand() * 0.65), 67 - rr * 1.5);
    if (d < coreR * 1.02) continue;
    blob(cx + Math.cos(a) * d, cy + Math.sin(a) * d, rr * 1.35, rr, a, 2, 0.34, red(0.72, 52, 32));
  }

  // Spray: fine droplets and stretched drops, biased along the cast-off fan
  // for directional sprites and scattered all round for an impact splat.
  const spray = kind === 4 ? 76 : kind === 1 ? 58 : kind === 5 ? 60 : 50;
  for (let i = 0; i < spray + Math.floor(rand() * 16); i++) {
    let a: number;
    if (kind === 1) a = baseRot + (rand() - 0.5) * 1.6;
    else if (kind === 4) a = baseRot + (rand() - 0.5) * 1.15;
    else if (kind === 5) {
      a = baseRot + ((i % armCount) / armCount) * TAU + (rand() - 0.5) * 0.36;
    } else a = rand() * TAU;
    const d = Math.min(67, coreR * (1.04 + rand() * 1.3));
    const size = kind === 4 ? 0.65 + Math.pow(rand(), 2.4) * 1.5 : 0.7 + Math.pow(rand(), 2.1) * 2.9;
    const stretch = size > 1.4 ? 1.2 + rand() * 1.1 : 1 + rand() * 0.22;
    if (d + size * stretch > 68) continue;
    drop(d, a, size, stretch, 0.46 + rand() * 0.42);
  }
  return c;
}

function scorchSprite(): HTMLCanvasElement {
  const S = 192;
  const c = canvas(S, S);
  const g = c.getContext('2d')!;
  const rand = mulberry32(0xb17e);
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(8,8,7,0.85)');
  grad.addColorStop(0.55, 'rgba(12,11,9,0.55)');
  grad.addColorStop(1, 'rgba(12,11,9,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 60; i++) {
    const a = rand() * TAU;
    const d = S / 2 * (0.4 + rand() * 0.55);
    g.strokeStyle = `rgba(20,18,16,${0.2 + rand() * 0.4})`;
    g.lineWidth = 1 + rand() * 2;
    g.beginPath();
    g.moveTo(S / 2 + Math.cos(a) * d * 0.5, S / 2 + Math.sin(a) * d * 0.5);
    g.lineTo(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d);
    g.stroke();
  }
  return c;
}

function acidSprite(): HTMLCanvasElement {
  const S = 160;
  const c = canvas(S, S);
  const g = c.getContext('2d')!;
  const rand = mulberry32(0xac1d);
  for (let i = 0; i < 14; i++) {
    const x = S / 2 + (rand() - 0.5) * S * 0.5;
    const y = S / 2 + (rand() - 0.5) * S * 0.5;
    const r = S * (0.08 + rand() * 0.2);
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, 'rgba(150,210,60,0.55)');
    grad.addColorStop(1, 'rgba(110,170,40,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fill();
  }
  return c;
}

function grainSprite(): HTMLCanvasElement {
  const S = 128;
  const c = canvas(S, S);
  const g = c.getContext('2d')!;
  const rand = mulberry32(0x6a17);
  for (let i = 0; i < 5200; i++) {
    const v = rand();
    g.fillStyle = v < 0.5 ? `rgba(255,255,255,${rand() * 0.5})` : `rgba(0,0,0,${rand() * 0.6})`;
    g.fillRect(rand() * S, rand() * S, 1, 1);
  }
  return c;
}

let cached: Atlas | null = null;

export function getAtlas(ctx: CanvasRenderingContext2D): Atlas {
  if (cached) return cached;
  const tiles: Record<TileKind, HTMLCanvasElement> = {
    grass: grassTile(),
    asphalt: asphaltTile(),
    concrete: concreteTile(),
    dirt: dirtTile()
  };
  const patterns = {} as Record<TileKind, CanvasPattern | null>;
  for (const k of Object.keys(tiles) as TileKind[]) {
    patterns[k] = ctx.createPattern(tiles[k], 'repeat');
  }
  cached = {
    tiles,
    patterns,
    glow: radial(256, [
      [0, 'rgba(255,255,255,1)'],
      [0.35, 'rgba(255,255,255,0.55)'],
      [0.72, 'rgba(255,255,255,0.14)'],
      [1, 'rgba(255,255,255,0)']
    ]),
    smoke: smokeSprite(),
    grain: grainSprite(),
    blood: Array.from({ length: 8 }, (_, i) => bloodSprite(i + 1)),
    scorch: scorchSprite(),
    acid: acidSprite()
  };
  return cached;
}

/** Deterministic light grain so the noise never pops between frames. */
export function grainOffset(t: number): [number, number] {
  return [hash2(Math.floor(t * 12), 1, 3) * 128, hash2(Math.floor(t * 12), 2, 7) * 128];
}
