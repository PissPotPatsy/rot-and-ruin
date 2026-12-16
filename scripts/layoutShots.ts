/* Fresh macro-layout evidence: the whole town top-down from the shipped
   terrain renderer, with inspection labels and a district/amenity legend,
   plus a repeatable flythrough GIF and two street-level views. The gate runs
   layoutShots so the overview image, GIF and its checks cannot rot. */
import fs from 'node:fs';
import { DEFAULT_SETTINGS, type Settings } from '../src/core';
import { STEP } from '../src/sim/config';
import { createState, getWorld, tickPhase } from '../src/sim/state';
import { Renderer } from '../src/render/renderer';
import { makeCanvas } from './headless';
import { LAYOUT_SEED, layoutAudit, renderTownMapCanvas } from './layoutAudit';
import { townAudit } from './townAudit';
import type { World } from '../src/sim/types';
// @ts-expect-error gifenc ships no type declarations
import gifenc from 'gifenc';

const gifLib = gifenc as {
  GIFEncoder: () => {
    writeFrame(index: Uint8Array, w: number, h: number, opts: { palette: number[][]; delay: number }): void;
    finish(): void;
    bytes(): Uint8Array;
  };
  quantize: (data: Uint8ClampedArray, colors: number) => number[][];
  applyPalette: (data: Uint8ClampedArray, palette: number[][]) => Uint8Array;
};

type Canvas2 = {
  width: number;
  height: number;
  getContext(t: '2d'): CanvasRenderingContext2D;
  toBuffer(m: string): Buffer;
};

const settings: Settings = {
  ...DEFAULT_SETTINGS, quality: 'high', sound: false, volume: 0, minimap: false
};
const W = 1600;
const H = 900;

const MAP = 2048;
const BOARD_W = 2320;
const MAP_X = (BOARD_W - MAP) / 2;
const MAP_Y = 160;
const BOARD_H = MAP_Y + MAP + 330;
const GIF_W = 720;
const GIF_H = 720;
const GIF_FRAMES = 44;

interface LabelBox { x: number; y: number; w: number; h: number }

/** Place one caption without covering an earlier caption. The caller supplies
    a shrinking font ladder, so a dense district still gets a readable name. */
function placeCaption(
  ctx: CanvasRenderingContext2D, text: string, px: number, py: number,
  width: number, height: number, boxes: LabelBox[], sizes: number[]
): { box: LabelBox; size: number } | null {
  for (const size of sizes) {
    ctx.font = `700 ${size}px Arial, sans-serif`;
    const bw = Math.ceil(ctx.measureText(text).width) + 16;
    const bh = size + 10;
    const step = bh + 4;
    const offsets = [0, -step, step, -step * 2, step * 2, -step * 3, step * 3, -step * 4, step * 4];
    for (const dy of offsets) {
      for (const dx of [0, -bw * 0.35, bw * 0.35, -bw * 0.7, bw * 0.7]) {
        const cx = Math.max(bw / 2 + 4, Math.min(width - bw / 2 - 4, px + dx));
        const cy = Math.max(bh / 2 + 4, Math.min(height - bh / 2 - 4, py + dy));
        const box = { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh };
        const clash = boxes.some((b) =>
          box.x < b.x + b.w + 4 && box.x + box.w + 4 > b.x &&
          box.y < b.y + b.h + 3 && box.y + box.h + 3 > b.y);
        if (!clash) return { box, size };
      }
    }
  }
  return null;
}

const shortLabel = (text: string): string =>
  text.startsWith('MERCY GENERAL') ? 'MERCY GENERAL HOSPITAL'
    : text === 'LINCOLN HIGH' ? 'LINCOLN HIGH SCHOOL'
      : text === "ST. MARY'S" ? "ST. MARY'S CHURCH"
        : text;

function drawMapLabels(
  ctx: CanvasRenderingContext2D, world: World, width: number, height: number
): { drawn: number; districts: number; expectedLabels: number; expectedDistricts: number; missing: string[] } {
  const scale = Math.min(width / world.w, height / world.h);
  ctx.save();
  // renderTownMapCanvas leaves its world-to-map scale on the context; labels
  // are already in map pixels, so they must draw in the identity transform.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const all = world.labels ?? [];
  const districtLabels = all.filter((l) => l.role === 'district');
  const majorLabels = all.filter((l) => l.role === 'major');
  const districtNames = new Set(districtLabels.map((l) => l.text));
  const boxes: LabelBox[] = [];
  const missing: string[] = [];
  let districts = 0;
  // Low-contrast district names give the eye the shape of the town first.
  for (const d of districtLabels) {
    const placed = placeCaption(ctx, d.text, d.x * scale, d.y * scale, width, height, boxes, [34, 30, 26, 22]);
    if (!placed) { missing.push(d.text); continue; }
    boxes.push(placed.box);
    ctx.font = `700 ${placed.size}px Arial, sans-serif`;
    ctx.fillStyle = 'rgba(244, 234, 205, 0.34)';
    ctx.strokeStyle = 'rgba(10, 14, 12, 0.65)';
    ctx.lineWidth = 5;
    ctx.strokeText(d.text, placed.box.x + placed.box.w / 2, placed.box.y + placed.box.h / 2);
    ctx.fillText(d.text, placed.box.x + placed.box.w / 2, placed.box.y + placed.box.h / 2);
    districts++;
  }
  // Major civic, commercial and open-space labels, with collision avoidance.
  let drawn = 0;
  for (const l of majorLabels) {
    const text = shortLabel(l.text);
    // A district caption with the same name already names this landmark.
    if (districtNames.has(l.text)) { drawn++; continue; }
    const placed = placeCaption(ctx, text, l.x * scale, l.y * scale, width, height, boxes, [17, 15, 13, 11]);
    if (!placed) { missing.push(l.text); continue; }
    boxes.push(placed.box);
    ctx.fillStyle = 'rgba(9, 13, 11, 0.78)';
    ctx.fillRect(placed.box.x, placed.box.y, placed.box.w, placed.box.h);
    ctx.strokeStyle = 'rgba(196, 170, 104, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(placed.box.x + 0.5, placed.box.y + 0.5, placed.box.w - 1, placed.box.h - 1);
    ctx.font = `700 ${placed.size}px Arial, sans-serif`;
    ctx.fillStyle = '#f1e8d4';
    ctx.fillText(text, placed.box.x + placed.box.w / 2, placed.box.y + placed.box.h / 2 + 0.5);
    drawn++;
  }
  ctx.restore();
  return {
    drawn, districts, expectedLabels: majorLabels.length,
    expectedDistricts: districtLabels.length, missing
  };
}

function drawFrameText(
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number,
  size: number, color: string, weight = '700', align: CanvasTextAlign = 'left'
): void {
  ctx.font = `${weight} ${size}px Arial, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, x, y);
}

function makeOverview(
  world: World, raw: Canvas2, audit: ReturnType<typeof layoutAudit>, town: ReturnType<typeof townAudit>
): {
  canvas: Canvas2; labels: number; districts: number;
  expectedLabels: number; expectedDistricts: number; missing: string[];
} {
  const rctx = raw.getContext('2d');
  const marks = drawMapLabels(rctx, world, MAP, MAP);
  const districtNames = (world.labels ?? []).filter((l) => l.role === 'district').map((l) => l.text);
  const board = makeCanvas(BOARD_W, BOARD_H) as unknown as Canvas2;
  const ctx = board.getContext('2d');
  ctx.fillStyle = '#0b100e';
  ctx.fillRect(0, 0, BOARD_W, BOARD_H);
  // frame around the map
  ctx.fillStyle = '#161d18';
  ctx.fillRect(MAP_X - 10, MAP_Y - 10, MAP + 20, MAP + 20);
  ctx.strokeStyle = '#3c4234';
  ctx.lineWidth = 2;
  ctx.strokeRect(MAP_X - 9, MAP_Y - 9, MAP + 18, MAP + 18);
  ctx.drawImage(raw as unknown as CanvasImageSource, MAP_X, MAP_Y, MAP, MAP);

  drawFrameText(ctx, 'ROT & RUIN  ·  TOWN OVERVIEW', MAP_X, 62, 34, '#f2e7cd');
  drawFrameText(ctx, 'SEED 424242  ·  7680 × 7680 WORLD  ·  ONE CONNECTED OFF-GRID TOWN',
    MAP_X, 96, 16, '#b9af95', '600');
  drawFrameText(ctx, 'TOP-DOWN SURVEY  ·  RAIL  ·  POND  ·  RING ROAD', MAP_X + MAP, 96, 15,
    '#b9af95', '600', 'right');

  const y0 = MAP_Y + MAP + 38;
  drawFrameText(ctx,
    `${audit.streetRoads} STREETS  ·  ${Math.round(audit.streetLength / 1000)} KM OF ROAD  ·  ` +
    `${audit.distinctHeadings} HEADINGS  ·  ${Math.round(audit.angledShare * 100)}% ANGLED  ·  ` +
    `${audit.blocks} BLOCKS  ·  ${audit.buildings} BUILDINGS  ·  ${audit.houses} HOMES`,
    MAP_X, y0, 21, '#f2e7cd');
  drawFrameText(ctx,
    `STREET CONNECTIVITY ${Math.round(audit.streetConnectivity * 100)}%  ·  ` +
    `AXIS-ALIGNED SEGMENTS ${Math.round(audit.axisShare * 100)}%  ·  ` +
    `RECTANGULAR BLOCKS ${Math.round(audit.rectangularBlockShare * 100)}%  ·  ` +
    `LANDMARKS ${audit.landmarks}  ·  TOWN AMENITIES ${Object.values(town.amenities).filter(Boolean).length}/${Object.keys(town.amenities).length}`,
    MAP_X, y0 + 28, 14, '#aeb5a3', '600');
  const rows = [
    ['CIVIC', 'Town Hall · Police · Fire Dept · Library · Bank · Post Office · Lincoln High · St. Mary\'s Church · Mercy General Hospital · Clinic'],
    ['MARKET & DAILY LIFE', 'Market Row · Diner · Supermarket · General Store · Pharmacy · Hardware · Motel · Cinema · Gas · Car Wash · Rail Station'],
    ['OPEN SPACE', 'Riverside Park & pond · Town Square · Pocket Park · Cemetery · Playgrounds · Ball field & track'],
    ['DISTRICTS', districtNames.join(' · ')]
  ];
  rows.forEach((row, i) => {
    const yy = y0 + 68 + i * 28;
    drawFrameText(ctx, row[0], MAP_X, yy, 13, '#c9aa64', '700');
    drawFrameText(ctx, row[1], MAP_X + 190, yy, 14, '#d8d2c0', '500');
  });
  drawFrameText(ctx,
    'Terrain, buildings, cars, trees and rail rendered by the shipped top-down renderer; names overlaid for inspection.',
    MAP_X, BOARD_H - 20, 12, '#7f8a7c', '500');
  return {
    canvas: board, labels: marks.drawn, districts: marks.districts,
    expectedLabels: marks.expectedLabels, expectedDistricts: marks.expectedDistricts,
    missing: marks.missing
  };
}

function makeFlythrough(
  raw: Canvas2, world: World
): { bytes: Buffer; frames: number; uniqueFrames: number } {
  const canvas = makeCanvas(GIF_W, GIF_H) as unknown as Canvas2;
  const ctx = canvas.getContext('2d');
  const rctx = raw.getContext('2d');
  const palette = gifLib.quantize(rctx.getImageData(0, 0, MAP, MAP).data, 128);
  const gif = gifLib.GIFEncoder();
  const districts = (world.labels ?? []).filter((l) => l.role === 'district');
  const nearestDistrict = (cx: number, cy: number): string => {
    let best = 'TOWN';
    let bestD = Infinity;
    for (const d of districts) {
      const dist = Math.hypot(d.x - cx, d.y - cy);
      if (dist < bestD) { bestD = dist; best = d.text; }
    }
    return best;
  };
  const keys = [
    { t: 0.00, cx: 1024, cy: 1024, zoom: GIF_W / MAP, area: 'WHOLE TOWN' },
    { t: 0.20, cx: 560, cy: 520, zoom: 0.72, area: nearestDistrict(560, 520) },
    { t: 0.42, cx: 1260, cy: 560, zoom: 0.72, area: nearestDistrict(1260, 560) },
    { t: 0.64, cx: 960, cy: 1150, zoom: 0.68, area: nearestDistrict(960, 1150) },
    { t: 0.84, cx: 1380, cy: 1450, zoom: 0.68, area: nearestDistrict(1380, 1450) },
    { t: 1.00, cx: 1024, cy: 1024, zoom: GIF_W / MAP, area: 'WHOLE TOWN' }
  ];
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
  const smooth = (u: number): number => u * u * (3 - 2 * u);
  const frameHashes = new Set<number>();
  for (let i = 0; i < GIF_FRAMES; i++) {
    const t = i / (GIF_FRAMES - 1);
    let a = keys[0];
    let b = keys[keys.length - 1];
    for (let k = 0; k < keys.length - 1; k++) {
      if (t >= keys[k].t && t <= keys[k + 1].t) { a = keys[k]; b = keys[k + 1]; break; }
    }
    const span = Math.max(1e-6, b.t - a.t);
    const u = smooth(clamp((t - a.t) / span, 0, 1));
    const zoom = a.zoom + (b.zoom - a.zoom) * u;
    const cx = a.cx + (b.cx - a.cx) * u;
    const cy = a.cy + (b.cy - a.cy) * u;
    const sw = GIF_W / zoom;
    const sh = GIF_H / zoom;
    const sx = clamp(cx - sw / 2, 0, MAP - sw);
    const sy = clamp(cy - sh / 2, 0, MAP - sh);
    ctx.fillStyle = '#0b100e';
    ctx.fillRect(0, 0, GIF_W, GIF_H);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(raw as unknown as CanvasImageSource, sx, sy, sw, sh, 0, 0, GIF_W, GIF_H);
    // compact caption and progress bar
    ctx.fillStyle = 'rgba(8, 12, 10, 0.76)';
    ctx.fillRect(0, 0, GIF_W, 40);
    ctx.fillStyle = 'rgba(8, 12, 10, 0.70)';
    ctx.fillRect(0, GIF_H - 34, GIF_W, 34);
    drawFrameText(ctx, 'TOWN OVERVIEW  ·  SEED 424242', 14, 26, 17, '#f2e7cd');
    drawFrameText(ctx, (u < 0.5 ? a.area : b.area), GIF_W - 14, 25, 12, '#cfb578', '700', 'right');
    drawFrameText(ctx, 'OFF-GRID STREET NETWORK  ·  CIVIC · MARKET · PARK · RAIL', 14, GIF_H - 12, 12,
      '#d8d2c0', '600');
    ctx.fillStyle = '#c9aa64';
    ctx.fillRect(0, GIF_H - 3, Math.round(GIF_W * t), 3);
    const data = ctx.getImageData(0, 0, GIF_W, GIF_H).data;
    let hash = 2166136261 >>> 0;
    for (let k = 0; k < data.length; k += 97) {
      hash = Math.imul(hash ^ data[k], 16777619) >>> 0;
    }
    frameHashes.add(hash);
    const index = gifLib.applyPalette(data, palette);
    gif.writeFrame(index, GIF_W, GIF_H, { palette, delay: 110 });
  }
  gif.finish();
  return { bytes: Buffer.from(gif.bytes()), frames: GIF_FRAMES, uniqueFrames: frameHashes.size };
}

interface View { name: string; camX: number; camY: number; px: number; py: number; zoom: number; angle: number; }
const VIEWS: View[] = [
  // Civic core: town hall, library, clinic, pharmacy and the square on Main Street.
  { name: 'town-civic', camX: 3650, camY: 3800, px: 3650, py: 4520, zoom: 0.55, angle: -Math.PI / 2 },
  // South-east works: industrial park, garages, water tower, station and rail.
  { name: 'town-industrial', camX: 5100, camY: 6200, px: 5100, py: 5950, zoom: 0.8, angle: -Math.PI / 2 }
];

export function layoutShots(): {
  ok: boolean;
  stills: string[];
  gif: string;
  overview: {
    width: number; height: number; mapSize: number; labels: number; districts: number;
    expectedLabels: number; expectedDistricts: number;
    gifFrames: number; gifUniqueFrames: number; gifBytes: number; mapBytes: number;
  };
  failures: string[];
  audit: {
    ok: boolean; extent: string; streetRoads: number; streetLength: number;
    distinctHeadings: number; angledShare: number; blocks: number;
    buildings: number; houses: number; landmarks: number;
  };
} {
  const audit = layoutAudit();
  const town = townAudit();
  const stills: string[] = [];
  const failures: string[] = [];
  const world = getWorld(LAYOUT_SEED);
  const raw = renderTownMapCanvas(MAP) as unknown as Canvas2;
  const overview = makeOverview(world, raw, audit, town);
  const mapFile = 'shots/town-layout.png';
  const mapBuffer = overview.canvas.toBuffer('image/png');
  fs.writeFileSync(mapFile, mapBuffer);
  stills.push(mapFile);

  const fly = makeFlythrough(raw, world);
  const gifFile = 'shots/town-flythrough.gif';
  fs.writeFileSync(gifFile, fly.bytes);

  if (!audit.ok) failures.push(`layout audit failed: ${audit.failures.join('; ')}`);
  if (!town.ok) failures.push(`town audit failed: ${town.failures.join('; ')}`);
  if (town.missingAmenities.length) {
    failures.push(`missing amenities: ${town.missingAmenities.join(', ')}`);
  }
  if (audit.streetConnectivity < 0.99) failures.push('street network is not one connected piece');
  if (audit.angledShare < 0.5) failures.push('street network is too axis-aligned');
  if (audit.rectangularBlockShare > 0.55) failures.push('too many blocks are rectangular');
  if (audit.buildings < 31) failures.push(`only ${audit.buildings} buildings`);
  if (audit.houses < 30) failures.push(`only ${audit.houses} homes (density floor 30)`);
  if (town.enterableHouses < 30) failures.push(`only ${town.enterableHouses} enterable homes (density floor 30)`);
  if (audit.houses <= audit.buildings - audit.houses) failures.push('homes do not outnumber civic/industrial buildings');
  if (audit.distinctHouseFootprints < 22) failures.push(`only ${audit.distinctHouseFootprints} distinct house footprints`);
  if (town.houseDetails < town.houses) failures.push(`only ${town.houseDetails}/${town.houses} homes have yard detail`);
  if (town.loopFrontage < 24) failures.push(`only ${town.loopFrontage} homes front residential streets`);
  if (overview.labels !== overview.expectedLabels) {
    failures.push(`only ${overview.labels}/${overview.expectedLabels} major labels drawn`);
  }
  if (overview.districts !== overview.expectedDistricts) {
    failures.push(`only ${overview.districts}/${overview.expectedDistricts} district labels drawn`);
  }
  if (overview.missing.length) failures.push(`labels dropped: ${overview.missing.join(', ')}`);
  if (mapBuffer.length < 250_000) failures.push(`overview PNG too small (${mapBuffer.length} bytes)`);
  if (fly.frames < 30) failures.push(`flythrough has only ${fly.frames} frames`);
  if (fly.uniqueFrames < 16) failures.push(`flythrough has only ${fly.uniqueFrames} distinct frames`);
  if (fly.bytes.length < 150_000) failures.push(`flythrough GIF too small (${fly.bytes.length} bytes)`);
  if (overview.canvas.width !== BOARD_W || overview.canvas.height !== BOARD_H) {
    failures.push('overview dimensions changed');
  }

  const st = createState(LAYOUT_SEED, 1);
  st.paused = false;
  st.enemies.length = 0;
  st.waveT = 999;
  st.time = 0;
  tickPhase(st);
  const p = st.players[0];
  p.hp = 1000;
  p.maxHp = 1000;
  p.flashlight = false;
  p.arsenal = [{ id: 'rifle', mag: 25, reserve: 0 }];
  p.cur = 0;
  const canvas = makeCanvas(W, H);
  const r = new Renderer(canvas as unknown as HTMLCanvasElement);
  r.resize();
  r.cameraFor = () => {};
  for (const v of VIEWS) {
    p.x = v.px;
    p.y = v.py;
    p.angle = v.angle;
    r.camX = v.camX;
    r.camY = v.camY;
    r.zoom = v.zoom;
    r.render(st, world, p, settings, STEP, STEP);
    const file = `shots/${v.name}.png`;
    const buf = (canvas as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png');
    fs.writeFileSync(file, buf);
    if (buf.length < 50_000) failures.push(`${v.name} view is too small`);
    stills.push(file);
  }
  return {
    ok: failures.length === 0,
    stills,
    gif: gifFile,
    overview: {
      width: BOARD_W, height: BOARD_H, mapSize: MAP, labels: overview.labels,
      districts: overview.districts, expectedLabels: overview.expectedLabels,
      expectedDistricts: overview.expectedDistricts, gifFrames: fly.frames,
      gifUniqueFrames: fly.uniqueFrames, gifBytes: fly.bytes.length,
      mapBytes: mapBuffer.length
    },
    failures,
    audit: {
      ok: audit.ok, extent: audit.extent, streetRoads: audit.streetRoads,
      streetLength: audit.streetLength, distinctHeadings: audit.distinctHeadings,
      angledShare: audit.angledShare, blocks: audit.blocks, buildings: audit.buildings,
      houses: audit.houses, landmarks: audit.landmarks
    }
  };
}
