/* Shared headless still renderer for the shot gates. */

import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, type Settings } from '../src/core';
import { Renderer } from '../src/render/renderer';
import { makeCanvas } from './headless';
import type { PlayerState, SimState, World } from '../src/sim/types';

const stillSettings: Settings = { ...DEFAULT_SETTINGS, quality: 'high', sound: false, volume: 0 };

export interface StillOptions {
  world: World;
  st: SimState;
  player: PlayerState;
  camX: number;
  camY: number;
  /** Pin the camera (and zoom) if given; otherwise keep the game camera. */
  zoom?: number;
  width?: number;
  height?: number;
  frames?: number;
  out?: string;
  live?: string;
}

export function saveCanvas(canvas: HTMLCanvasElement, out: string): void {
  const dir = path.dirname(out);
  if (dir) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(out, (canvas as unknown as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));
}

/** Render one still with the shipped renderer and save its PNG copies. */
export function renderStill(o: StillOptions): { canvas: HTMLCanvasElement; renderer: Renderer } {
  const canvas = makeCanvas(o.width ?? 1280, o.height ?? 800);
  const r = new Renderer(canvas);
  r.resize();
  r.resetRun();
  if (o.zoom !== undefined) {
    r.cameraFor = () => {
      r.camX = o.camX;
      r.camY = o.camY;
      r.zoom = o.zoom as number;
    };
  } else {
    r.camX = o.camX;
    r.camY = o.camY;
  }
  const frames = o.frames ?? 3;
  for (let i = 0; i < frames; i++) r.render(o.st, o.world, o.player, stillSettings, 0.016, 0.016, [o.player]);
  if (o.out) saveCanvas(canvas, o.out);
  if (o.live && o.live !== o.out) saveCanvas(canvas, o.live);
  return { canvas, renderer: r };
}
