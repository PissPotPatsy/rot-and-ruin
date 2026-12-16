/* Visual evidence for impact feedback: one live firing scene, a frame
   sequence for a GIF, and a plate of the four surface bursts. This drives the
   real game step, the real renderer and the real FX. It is a developer tool,
   not part of the test suite. */

import fs from 'node:fs';
import { DEFAULT_SETTINGS, emptyInput, type Settings } from '../src/core';
import { STEP } from '../src/sim/config';
import { createState, getWorld } from '../src/sim/state';
import { drainEvents, step } from '../src/sim/step';
import { blocked } from '../src/sim/world';
import { FX } from '../src/render/fx';
import { getAtlas } from '../src/render/atlas';
import { Renderer } from '../src/render/renderer';
import { makeCanvas } from './headless';

const settings: Settings = { ...DEFAULT_SETTINGS, sound: false, volume: 0 };

export function impactShots(): Record<string, unknown> {
  const base = 727272;
  const world = getWorld(base);
  const st = createState(base, 1);
  st.paused = false;
  st.enemies.length = 0;
  st.waveT = 999;
  st.projectiles.length = 0;
  (globalThis.window as unknown as { devicePixelRatio: number }).devicePixelRatio = 1;
  const p = st.players[0];
  // The glazed emergency doors are a glass surface a bullet can really reach.
  const hospital = world.rects.find((r) =>
    r.kind === 'building' && r.tag === 'hospital' && r.door?.side === 2
  );
  if (!hospital || !hospital.door) return { ok: false, note: 'no glass door' };
  const door = hospital.door;
  const stand = { x: door.x + door.w / 2, y: hospital.y + hospital.h + 96 };
  if (blocked(world, stand.x, stand.y, 16)) return { ok: false, note: 'door lane blocked' };
  p.x = stand.x;
  p.y = stand.y;
  p.angle = -Math.PI / 2;
  // daylight keeps the pale shards and brass readable; a beam would blow them out
  p.flashlight = false;
  p.arsenal = [{ id: 'rifle', mag: 25, reserve: 0 }];
  p.cur = 0;
  st.time = 0;
  st.darkness = 0;
  const canvas = makeCanvas(960, 600);
  const r = new Renderer(canvas as unknown as HTMLCanvasElement);
  r.resize();
  r.cameraFor = () => {};
  r.camX = p.x;
  r.camY = p.y - 62;
  r.zoom = 1.9;
  const dir = '.tmp/impact-gif';
  fs.mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  let still = 0;
  let shardPixels = 0;
  let brassPixels = 0;
  const countPixels = (
    x0: number, y0: number, x1: number, y1: number,
    pred: (r: number, g: number, b: number) => boolean
  ): number => {
    // read the renderer's own context: a second getContext() with different
    // attributes is not the same surface on every canvas backend
    const pixels = r.ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    // a projected world point is fractional; a fractional array index reads
    // undefined, so every box edge is rounded to a real pixel first
    const left = Math.max(0, Math.floor(x0));
    const top = Math.max(0, Math.floor(y0));
    const right = Math.min(canvas.width, Math.ceil(x1));
    const bottom = Math.min(canvas.height, Math.ceil(y1));
    let n = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const q = (y * canvas.width + x) * 4;
        if (pred(pixels[q], pixels[q + 1], pixels[q + 2])) n++;
      }
    }
    return n;
  };
  const mx = r.vw / 2 + (door.x + door.w / 2 - r.camX) * r.zoom;
  const my = r.vh / 2 + (hospital.y + hospital.h - r.camY) * r.zoom;
  const px = r.vw / 2 + (p.x - r.camX) * r.zoom;
  const py = r.vh / 2 + (p.y - r.camY) * r.zoom;
  // Baseline: the same door with no shot. The impact must add bright pixels.
  step(st, world, [emptyInput(p.angle)], STEP);
  r.onEvents(drainEvents(st), st);
  r.render(st, world, p, settings, STEP, STEP);
  const baselineBright = countPixels(mx - 60, my - 55, mx + 60, my - 16,
    (rr, gg, bb) => rr + gg + bb > 620);
  for (let i = 0; i < 54; i++) {
    step(st, world, [{ ...emptyInput(p.angle), fire: i < 48 }], STEP);
    const events = drainEvents(st);
    r.onEvents(events, st);
    r.render(st, world, p, settings, STEP, STEP);
    if (i === 30) {
      shardPixels = countPixels(mx - 60, my - 55, mx + 60, my - 16,
        (rr, gg, bb) => rr + gg + bb > 620) - baselineBright;
      brassPixels = countPixels(px + 15, py - 70, px + 180, py + 40,
        (rr, gg, bb) => rr > 140 && rr < 235 && gg > 100 && gg < 200 && bb > 45 && bb < 125);
      fs.mkdirSync('shots', { recursive: true });
      fs.writeFileSync('shots/impact-fire.png', (canvas as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));
      still = i;
    }
    if (i >= 6 && i % 2 === 0) {
      const name = `${dir}/${String((i - 6) / 2).padStart(2, '0')}.png`;
      fs.writeFileSync(name, (canvas as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));
      files.push(name);
    }
  }

  // one plate, four surfaces, all painted by the shipped FX
  const plate = makeCanvas(900, 460);
  const g = plate.getContext('2d')!;
  g.fillStyle = '#121814';
  g.fillRect(0, 0, 900, 460);
  g.strokeStyle = 'rgba(190,204,196,0.16)';
  g.lineWidth = 1;
  g.strokeRect(12.5, 12.5, 875, 435);
  const pfx = new FX(getAtlas(g));
  const rows: { label: string; note: string; target: 'flesh' | 'wood' | 'metal' | 'glass'; dmg: number }[] = [
    { label: 'FLESH', note: 'blood spray; the number appears in play', target: 'flesh', dmg: 27 },
    { label: 'WOOD', note: 'splinters and dust', target: 'wood', dmg: 0 },
    { label: 'METAL', note: 'hot sparks and a flash ring', target: 'metal', dmg: 0 },
    { label: 'GLASS', note: 'pale shards and glints', target: 'glass', dmg: 0 }
  ];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const y = 92 + i * 90;
    g.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.028)' : 'rgba(0,0,0,0.10)';
    g.fillRect(20, y - 48, 860, 84);
    g.fillStyle = 'rgba(224,232,220,0.9)';
    g.font = '700 20px ui-monospace, monospace';
    g.fillText(row.label, 38, y - 8);
    g.fillStyle = 'rgba(156,170,160,0.62)';
    g.font = '400 12px ui-monospace, monospace';
    g.fillText(row.note, 38, y + 12);
    // paint the burst at 2.8x so a 20 px effect reads on the plate
    g.save();
    g.translate(560, y - 12);
    g.scale(2.8, 2.8);
    pfx.reset();
    pfx.showNumbers = false;
    pfx.fromEvents([{ t: 'hit', x: 0, y: 0, dmg: row.dmg, crit: false, target: row.target }], st);
    pfx.update(0.05);
    pfx.drawBack(g);
    pfx.draw(g);
    g.restore();
  }
  fs.mkdirSync('shots', { recursive: true });
  fs.writeFileSync('shots/impact-materials.png', (plate as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));

  const ok = files.length > 0 && shardPixels >= 3 && brassPixels >= 2;
  return {
    ok, frames: files.length, still, shardPixels, brassPixels,
    plate: 'shots/impact-materials.png'
  };
}

