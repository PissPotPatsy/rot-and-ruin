import { barricadeHere } from '../sim/barricade';
import { TAU, clamp, damp, type Settings } from '../core';
import type { TouchUI } from '../input';
import { REVIVE_TIME, WEAPONS, flashlightPower } from '../sim/config';
import { downShare, isDown } from '../sim/revive';
import type { EnemyState, Flare, Lamp, PlayerState, SimEvent, SimState, World, WorldRect } from '../sim/types';
import { blocked, buildingAt } from '../sim/world';
import { SEARCH_TIME, searchables } from '../sim/craft';
import { insideRect, isRotated } from '../sim/geom';
import { getAtlas, grainOffset, type Atlas } from './atlas';
import { Lighting, ceilingPoolReach, type Light } from './light';
import { Terrain } from './terrain';
import { FX } from './fx';
import { Hud } from './hud';
import { drawEnemy, drawPlayer, drawSimpleHorde, enemyAcquired, enemyPaints } from './actors';
import { drawRoomCovers, roomInSight, roomScene, type HouseRoofCover, type RoomScene, type RoomView } from './rooms';
import { QualityFallback, STAGES, type Quality } from './quality';
import {
  drawBarrel, drawBuildingGlow, drawCloud, drawCrate, drawFeedMarks, drawJunk,
  drawFlare, drawLamp, drawPickup, drawRemains, drawStreetLamps,
  drawWeaponWall, drawFloorWeapon, drawBarricade, lampLight, type View
} from './props';

/** Framebuffer ceiling in device pixels: keeps high-DPI windows off the frame budget. */
const MAX_PIXELS = 2600000;
/** Above this many enemies on screen, only the nearest few keep the full rig. */
/** Supersampling ceiling on touch screens; see resize(). */
export const PHONE_DPR = 1.5;
const DENSE_HORDE = 55;

/* A town never changes after it is built: its buildings and its walk-in
   interiors are listed once, in town order, instead of filtered out of every
   rect on every frame. */
const BUILDINGS = new WeakMap<World, WorldRect[]>();
const INTERIORS = new WeakMap<World, WorldRect[]>();
const CENTRES = new WeakMap<object, Float64Array>();
function buildingsOf(world: World): WorldRect[] {
  let list = BUILDINGS.get(world);
  if (!list) BUILDINGS.set(world, (list = world.rects.filter((r) => r.kind === 'building')));
  return list;
}
function interiorsOf(world: World): WorldRect[] {
  let list = INTERIORS.get(world);
  if (!list) INTERIORS.set(world, (list = world.rects.filter((r) => r.interior)));
  return list;
}
/** Extra world distance beyond the screen corner before a spawn is allowed. */
const SPAWN_MARGIN = 140;

/** The minimum spawn distance for a view: its corner radius plus a margin. */
export function spawnRadiusFor(vw: number, vh: number, zoom: number): number {
  return Math.hypot(vw / 2 / zoom, vh / 2 / zoom) + SPAWN_MARGIN;
}

/** The cone starts a little ahead of the body, but never inside a wall: a
    player pressed against a wall would otherwise light the building interior. */
const FLASHLIGHT_AHEAD = 14;
export function flashlightOrigin(world: World, p: PlayerState): { x: number; y: number } {
  const x = p.x + Math.cos(p.angle) * FLASHLIGHT_AHEAD;
  const y = p.y + Math.sin(p.angle) * FLASHLIGHT_AHEAD;
  // inside a wall, or close enough that the cast's 0.6px guard would skip it:
  // start at the body instead so an angled beam cannot pass through the corner
  return blocked(world, x, y, 1) ? { x: p.x, y: p.y } : { x, y };
}

/** A burning flare is a warm, wide point light. */
export function flareLight(f: Flare, time: number): Light {
  if (f.lure) {
    // the noisemaker's LED: a small red pulse in time with the beep
    const on = Math.sin(time * TAU * 2) > 0.15;
    return { x: f.x, y: f.y, r: 70, color: [255, 50, 40], intensity: on ? 0.75 : 0.15 };
  }
  const age = f.max - f.life;
  const fadeIn = Math.min(1, 0.5 + age / 0.4);
  const fadeOut = Math.min(1, f.life / 2.5);
  const flicker = 0.82 + Math.sin(time * 18 + f.seed * 37) * 0.1 + Math.sin(time * 6.7 + f.seed * 13) * 0.06;
  return {
    x: f.x, y: f.y, r: 560, color: [255, 116, 58],
    intensity: 1.15 * fadeIn * fadeOut * Math.max(0.55, flicker)
  };
}

type Actor = { y: number; e: SimState['enemies'][number] | null; p: PlayerState | null };

interface FlashLight {
  x: number;
  y: number;
  r: number;
  life: number;
  max: number;
  color: [number, number, number];
}

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly atlas: Atlas;
  readonly terrain: Terrain;
  readonly lighting = new Lighting();
  readonly fx: FX;
  readonly hud = new Hud();
  readonly qualityFallback = new QualityFallback();
  /** paint quality after the player's setting and any fallback are combined */
  quality: Quality = 'high';

  dpr = 1;
  /** device pixel ratio this frame was sized for, so a DPR change can be noticed */
  deviceRatio = 1;
  vw = 800;
  vh = 600;
  camX = 0;
  camY = 0;
  zoom = 1;
  shake = 0;
  time = 0;
  /** smoothed frame time in milliseconds, for the optional readout */
  frameMs = 0;
  fps = 0;
  /** worst frame time in the last 1.5 s, so a short hitch is visible */
  peakMs = 0;
  private peakHold = 0;
  private renderScale = 1;
  /** a touch screen: lighter post effects, 1.5x supersampling */
  phone = false;
  private lastSeed = -1;
  /** rooms already walked into or looked into, kept for this run */
  private roomSeen = new Map<number, Set<number>>();
  private roomCache: RoomScene | null = null;
  private hiddenRooms: RoomView[] = [];
  private visibleRooms: RoomView[] = [];
  private coverRooms: RoomView[] = [];
  private houseRoofs: HouseRoofCover[] = [];
  /** street buildings a local survivor stands in this frame */
  private insideBuildings = new Set<WorldRect>();
  private houseGroups = new Map<WorldRect, { building: WorldRect; closed: RoomView[]; open: boolean }>();
  private flash: FlashLight[] = [];
  private lightBuf: Light[] = [];
  private streetLamps: Lamp[] = [];
  private grainPat: CanvasPattern | null = null;
  private fogGrad: CanvasGradient | null = null;
  private fogW = 0;
  private fogH = 0;
  private actorBuf: Actor[] = [];
  private nearBuf: Actor[] = [];
  private detailSet = new Set<number>();
  private simpleBuf: EnemyState[] = [];
  pointerWorld = { x: 0, y: 0 };
  touch: TouchUI | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.atlas = getAtlas(this.ctx);
    this.terrain = new Terrain(this.atlas);
    this.fx = new FX(this.atlas);
  }

  resize(): void {
    // the canvas is sized by CSS (fixed, full viewport), so measure its box: a
    // rotation or a collapsing phone toolbar changes no window property we can trust
    const box = this.canvas.getBoundingClientRect();
    this.vw = Math.round(box.width) || window.innerWidth;
    this.vh = Math.round(box.height) || window.innerHeight;
    // supersample up to 2x, then scale down until the framebuffer fits the budget:
    // a 4K window at 2x DPR would otherwise be 33 Mpx of Canvas2D every frame
    this.deviceRatio = window.devicePixelRatio || 1;
    // A phone screen is small and dense: 1.5x already looks crisp there, and it
    // paints about 44% fewer pixels than 2x every frame (31% faster frames in
    // Chrome on a 160-zombie night). Mouse screens keep the full 2x.
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    this.phone = coarse;
    const ceiling = coarse ? PHONE_DPR : 2;
    const capped = Math.min(Math.min(ceiling, this.deviceRatio), Math.sqrt(MAX_PIXELS / (this.vw * this.vh)));
    this.dpr = capped * this.renderScale;
    this.canvas.width = Math.max(2, Math.round(this.vw * this.dpr));
    this.canvas.height = Math.max(2, Math.round(this.vh * this.dpr));
  }

  resetRun(): void {
    this.fx.reset();
    this.hud.reset();
    this.flash.length = 0;
    this.shake = 0;
    this.frameMs = 0;
    this.fps = 0;
    this.peakMs = 0;
    this.peakHold = 0;
    this.roomSeen.clear();
    this.roomCache = null;
    this.hiddenRooms.length = 0;
    this.visibleRooms.length = 0;
    this.coverRooms.length = 0;
    this.houseRoofs.length = 0;
    this.resetQuality();
  }

  /** Return to full render quality; used on a new run and on the title screen. */
  resetQuality(): void {
    this.qualityFallback.reset();
    this.quality = 'high';
    if (this.renderScale !== 1) {
      this.renderScale = 1;
      this.resize();
    }
  }

  addShake(n: number): void {
    this.shake = Math.min(22, this.shake + n);
  }

  onEvents(events: SimEvent[], st: SimState): void {
    for (const e of events) {
      if (e.t === 'explode') {
        const smoke = e.kind === 'smoke';
        this.flash.push({
          x: e.x, y: e.y,
          r: smoke ? 150 : e.r * 1.5,
          life: smoke ? 0.25 : 0.34,
          max: smoke ? 0.25 : 0.34,
          color: smoke ? [200, 210, 200] : [255, 176, 96]
        });
        if (!smoke) this.addShake(9);
      } else if (e.t === 'hurt') {
        this.addShake(6);
      } else if (e.t === 'kill' && e.boss) {
        this.addShake(14);
      } else if (e.t === 'gib') {
        this.addShake(12);
        this.flash.push({
          x: e.x, y: e.y, r: e.r * 3, life: 0.3, max: 0.3, color: [255, 110, 70]
        });
      } else if (e.t === 'slam') {
        this.addShake(5);
      } else if (e.t === 'shot') {
        if (e.npc) { /* someone else's gun does not shake your camera */ }
        else if (e.weapon === 'shotgun') this.addShake(2.6);
        else if (e.weapon === 'rifle') this.addShake(1.1);
        else if (e.weapon === 'pistol') this.addShake(0.7);
      } else if (e.t === 'hit') {
        // only a living target confirms a hit; a wall or a barrel is not one
        if ((e.target ?? 'flesh') === 'flesh' && e.dmg > 0) this.hud.hitMarker = 1;
      } else if (e.t === 'cash' && !this.cashOnScreen(e.x, e.y)) {
        this.hud.addCash(e.amount);
      }
    }
    this.fx.fromEvents(events, st);
  }

  cameraFor(me: PlayerState | undefined, dt: number, settings: Settings): void {
    const base = this.vw < 760
      ? clamp(this.vw / 560, 0.72, 1.1)
      : clamp(Math.min(this.vw / 1040, this.vh / 680), 0.9, 1.7);
    this.zoom = base;
    // the local survivor leads the camera in the direction they face; a corpse
    // does not, and the camera settles on it quickly instead of drifting
    const lead = me && me.alive ? 70 : 0;
    const tx = me ? me.x + Math.cos(me.angle) * lead : 0;
    const ty = me ? me.y + Math.sin(me.angle) * lead : 0;
    const k = lead > 0 ? 0.0009 : 0.2;
    this.camX = damp(this.camX, tx, k, dt);
    this.camY = damp(this.camY, ty, k, dt);
    if (!isFinite(this.camX) || !isFinite(this.camY)) {
      this.camX = tx;
      this.camY = ty;
    }
    this.shake *= Math.pow(0.0025, dt);
    if (!settings.shake) this.shake = 0;
  }

  private worldTransform(ctx: CanvasRenderingContext2D): void {
    const dpr = this.dpr;
    const scale = this.zoom * dpr;
    const sx = (Math.sin(this.time * 61.3) * 0.7 + Math.sin(this.time * 23.7) * 0.3) * this.shake * dpr;
    const sy = (Math.cos(this.time * 57.1) * 0.7 + Math.cos(this.time * 19.3) * 0.3) * this.shake * dpr;
    ctx.setTransform(scale, 0, 0, scale, (this.vw * dpr) / 2 + sx, (this.vh * dpr) / 2 + sy);
    ctx.translate(-this.camX, -this.camY);
  }

  /** Between frames: get the ground ahead of the survivor ready. */
  prepare(world: World, ms: number): void {
    if (this.lastSeed === world.seed) this.terrain.prepare(world, this.view(), ms);
  }

  private view(): View {
    const hw = this.vw / 2 / this.zoom;
    const hh = this.vh / 2 / this.zoom;
    return { x0: this.camX - hw - 80, y0: this.camY - hh - 80, x1: this.camX + hw + 80, y1: this.camY + hh + 80 };
  }

  private sampleFrame(frameDt: number): void {
    const ms = frameDt * 1000;
    if (!(ms > 0) || !isFinite(ms)) return;
    this.frameMs = this.frameMs > 0 ? this.frameMs * 0.8 + ms * 0.2 : ms;
    this.fps = 1000 / Math.max(0.001, this.frameMs);
    this.peakHold = Math.max(0, this.peakHold - frameDt);
    if (ms > this.peakMs) {
      this.peakMs = ms;
      this.peakHold = 1.5;
    }
    if (this.peakHold === 0) this.peakMs = 0;
  }

  /** Write the current view radius into the simulation before a step. */
  syncSpawnRadius(st: SimState): void {
    st.spawnRadius = this.spawnRadius(st);
  }

  /** Minimum spawn distance for the current viewport, zoom and camera offset. */
  spawnRadius(st: SimState): number {
    const base = spawnRadiusFor(this.vw, this.vh, this.zoom);
    const anchor = st.players.find((p) => p.alive) ?? st.players[0];
    if (!anchor) return base;
    // spawns are placed around the anchor player, not the camera; cover the
    // distance between them as well as the screen corner
    return base + Math.hypot(anchor.x - this.camX, anchor.y - this.camY);
  }

  private inView(v: View, x: number, y: number, pad: number): boolean {
    return x + pad > v.x0 && x - pad < v.x1 && y + pad > v.y0 && y - pad < v.y1;
  }

  private cashOnScreen(x: number, y: number): boolean {
    const sx = (x - this.camX) * this.zoom + this.vw / 2;
    const sy = (y - this.camY) * this.zoom + this.vh / 2;
    return sx > 20 && sx < this.vw - 20 && sy > 20 && sy < this.vh - 20;
  }

  /* ============================================================
     main frame
     ============================================================ */

  render(
    st: SimState, world: World, focused: PlayerState | undefined, settings: Settings,
    dt: number, frameDt = dt, localPlayers?: readonly PlayerState[],
    aimOwner?: PlayerState
  ): void {
    this.sampleFrame(frameDt);
    // when player one goes down, the camera and HUD follow whoever is still standing
    // a survivor who is only down keeps their own screen: they wait where they
    // fell. On one shared screen the camera stays with whoever is standing.
    const waits = !!focused && isDown(focused) && (!localPlayers || localPlayers.includes(focused));
    const me = focused && (focused.alive || waits) ? focused : st.players.find((q) => q.alive) ?? focused;
    this.time += dt;
    if (this.lastSeed !== world.seed) {
      this.terrain.reset();
      this.lastSeed = world.seed;
    }
    if (this.touch?.enabled && me) {
      // no mouse on a phone: the crosshair sits out along the aim stick
      this.pointerWorld = {
        x: me.x + Math.cos(me.angle) * 260,
        y: me.y + Math.sin(me.angle) * 260
      };
    }
    this.cameraFor(me, dt, settings);
    this.fx.showNumbers = settings.numbers;
    this.fx.update(dt);
    this.hud.update(dt);

    const ctx = this.ctx;
    const v = this.view();
    const night = st.darkness;

    /* --- actors, sorted by depth; built once before any paint so a quality
       stage change can resize the buffer safely --- */
    this.actorBuf.length = 0;
    for (const e of st.enemies) {
      // Keep the old 90 px floor for the LOD set, but never drop a rig whose
      // reach or camera shake is larger before the reach-aware cull sees it.
      if (!enemyAcquired(v, e, this.shake / this.zoom)) continue;
      this.actorBuf.push({ y: e.y, e, p: null });
    }
    for (const p of st.players) {
      if (!p.alive && !isDown(p)) continue;
      // a body on the ground lies under everyone standing near it
      this.actorBuf.push({ y: p.alive ? p.y : p.y - 40, e: null, p });
    }
    // other survivors share the player's body rig (it reads only pose fields)
    for (const s of st.survivors ?? []) {
      if (!s.alive || !this.inView(v, s.x, s.y, 60)) continue;
      this.actorBuf.push({ y: s.y, e: null, p: s as unknown as PlayerState });
    }
    this.actorBuf.sort((a, b) => a.y - b.y);
    let enemiesInView = 0;
    for (const a of this.actorBuf) if (a.e) enemiesInView++;
    // a paused frame has dt 0; a live one is judged on the real gap between frames
    this.updateQuality(dt > 0 ? frameDt : 0, night, enemiesInView, settings);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0a0f0b';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    this.worldTransform(ctx);

    // the frame is already cleared to the void colour, and every in-world pixel
    // is covered by a baked chunk. The old ground fillRect was painted over by
    // the chunk blits in the same frame, so it cost a full-screen fill for nothing.
    this.terrain.stampNewDecals(world, st.decals);
    this.terrain.draw(ctx, world, v);
    // runtime victim debris is not baked into the seed's terrain
    for (const prop of st.aftermath) {
      if (prop.x < v.x0 - 64 || prop.x > v.x1 + 64 || prop.y < v.y0 - 64 || prop.y > v.y1 + 64) continue;
      drawJunk(ctx, prop);
    }
    this.drawWorldLabels(ctx, world, v);
    // runtime feeding spatter sits on the low walls above the baked room
    if (st.feedMarks && st.feedMarks.length > 0) {
      drawFeedMarks(ctx, st.feedMarks, v.x0 - 40, v.y0 - 40, v.x1 + 40, v.y1 + 40);
    }
    // bodies from this run lie on the floor, under every living thing
    // a corpse's pool reaches past its centre; keep a margin so it does not
    // pop at the edge of the view
    drawRemains(ctx, st.remains, v.x0 - 60, v.y0 - 60, v.x1 + 60, v.y1 + 60, world.rects);

    /* --- the street is already in the chunk images; only the lit windows
       change with the clock, so they stay per frame --- */
    this.drawBuildingGlows(ctx, world, v, night);

    const blackout = st.modifierName === 'BLACKOUT';
    const street = this.streetLamps;
    street.length = 0;
    for (const l of world.lamps) {
      if (!this.inView(v, l.x, l.y, 40)) continue;
      // kind is optional: no kind means a street lamp, the same default
      // drawLamp uses. Only a real ceiling tube takes the ceiling draw.
      if (l.kind === 'ceiling') drawLamp(ctx, l.x, l.y, night, l.broken || blackout, 'ceiling');
      else street.push(l);
    }
    if (street.length > 0) drawStreetLamps(ctx, street, night, blackout);

    for (const b of st.barrels) {
      if (!b.alive || !this.inView(v, b.x, b.y, 24)) continue;
      drawBarrel(ctx, b.x, b.y, b.seed);
    }

    for (const c of st.crates) {
      if (c.taken || !this.inView(v, c.x, c.y, 70)) continue;
      drawCrate(ctx, c);
    }
    for (const k of st.pickups) {
      if (!this.inView(v, k.x, k.y, 30)) continue;
      drawPickup(ctx, k, this.time);
    }
    for (const f of st.floorWeapons ?? []) {
      if (f.taken || !this.inView(v, f.x, f.y, 40)) continue;
      drawFloorWeapon(ctx, f, this.time);
    }
    for (const b of st.barricades ?? []) {
      if (!this.inView(v, b.x + b.w / 2, b.y + b.h / 2, Math.max(b.w, b.h)) || !barricadeHere(world, b)) continue;
      drawBarricade(ctx, b);
    }
    const wallCash = st.players.reduce((max, q) => Math.max(max, q.alive ? q.cash : 0), 0);
    for (const w of st.weaponWalls) {
      if (!this.inView(v, w.x, w.y, 80)) continue;
      drawWeaponWall(ctx, w, wallCash);
    }

    // a packed horde keeps the full rig on the enemies nearest the camera and
    // drops the fine work on the rest; normal crowds keep every detail
    const detailed = this.detailSet;
    detailed.clear();
    const fullDetail = STAGES[this.qualityFallback.stage].detail;
    if (enemiesInView > DENSE_HORDE) {
      const near = this.nearBuf;
      near.length = 0;
      for (const a of this.actorBuf) if (a.e) near.push(a);
      near.sort((a, b) => {
        const ax = a.e!.x - this.camX, ay = a.e!.y - this.camY;
        const bx = b.e!.x - this.camX, by = b.e!.y - this.camY;
        return ax * ax + ay * ay - (bx * bx + by * by);
      });
      for (let i = 0; i < fullDetail && i < near.length; i++) detailed.add(near[i].e!.id);
    }
    const isDetailed = (e: EnemyState): boolean =>
      enemiesInView <= DENSE_HORDE || e.boss || detailed.has(e.id);
    /* A rig paints only inside rigReach: a claw tip, a wind-up ring or a hurt
       bar. The old 90 px pad sat on top of the view's own 80 px margin, so a rig
       up to 170 px off-screen still paid a full paint. Cull at the real reach;
       the LOD lists and counters keep the old set, so the work removed landed on
       no pixel. */
    const halfW = this.vw / 2 / this.zoom;
    const halfH = this.vh / 2 / this.zoom;
    // the world-space shake offset: the whole world can slide this far
    const shakeW = this.shake / this.zoom;
    const paints = (e: EnemyState): boolean =>
      enemyPaints(e, this.camX, this.camY, halfW, halfH, shakeW);
    // far enemies go down first as one batched silhouette layer; the near rigs
    // and the players then draw over it in depth order
    const simple = this.simpleBuf;
    simple.length = 0;
    for (const a of this.actorBuf) {
      if (a.e && !isDetailed(a.e) && paints(a.e)) simple.push(a.e);
    }
    drawSimpleHorde(ctx, simple, this.time);
    for (const a of this.actorBuf) {
      if (a.e) {
        if (isDetailed(a.e) && paints(a.e)) drawEnemy(ctx, a.e, this.time, true);
      } else if (a.p) drawPlayer(ctx, a.p, this.time);
    }
    this.drawSurvivorTags(ctx, st, v);
    if (me) this.drawSearchHints(ctx, st, world, me);
    this.drawDownRings(ctx, st);

    /* --- projectiles --- */
    this.drawProjectiles(ctx, st);
    this.drawGrenades(ctx, st);
    this.drawFlares(ctx, st, v);

    this.fx.drawBack(ctx);
    this.fx.draw(ctx);

    /* --- smoke sits above bodies and below the light --- */
    for (const c of st.clouds) {
      if (!this.inView(v, c.x, c.y, c.r)) continue;
      drawCloud(ctx, c, this.atlas.smoke, this.time);
    }

    /* --- lighting --- */
    if (night > 0.01) {
      const lights = this.collectLights(st, world, me, night, v, dt);
      this.lighting.render(ctx, {
        x: this.camX, y: this.camY, zoom: this.zoom, dpr: this.dpr, vw: this.vw, vh: this.vh
      }, world, lights, night, this.quality);
    }

    /* --- cash floats under the ceilings, so a closed room cannot leak it --- */
    this.worldTransform(ctx);
    this.fx.drawCash(ctx);

    /* --- room ceilings: only the rooms a local survivor has opened --- */
    this.drawRoomCovers(ctx, world, localPlayers ?? (me ? [me] : []), v, aimOwner, st.darkness);

    /* --- post --- */
    this.post(st, me, night);
    this.worldTransform(ctx);
    this.drawHud(st, world, me, settings, focused);
  }

  private updateQuality(dt: number, night: number, enemies: number, settings: Settings): void {
    const stage = this.qualityFallback.update(dt, night, enemies, this.phone);
    const scale = STAGES[stage].scale;
    if (scale !== this.renderScale) {
      this.renderScale = scale;
      // a buffer change clears the context; this runs before the frame paints
      this.resize();
    }
    this.quality = this.qualityFallback.quality(settings.quality);
  }

  /* ============================================================
     pieces
     ============================================================ */

  private collectLights(
    st: SimState, world: World, me: PlayerState | undefined, night: number, v: View, dt: number
  ): Light[] {
    const lights = this.lightBuf;
    lights.length = 0;
    const blackout = st.modifierName === 'BLACKOUT';
    const hospital = world.style === 'hospital';
    const indoorFloor = hospital || world.style === 'walkin';
    // a walk-in building has a roof over the survivor too: its ambient is a
    // cold trickle, so the ceiling tubes, the beam and a flare do the work
    const inside = indoorFloor || (!!me && interiorsOf(world).some((r) =>
      (isRotated(r)
        ? insideRect(r, me.x, me.y, 8)
        : me.x > r.x + 8 && me.x < r.x + r.w - 8 &&
          me.y > r.y + 8 && me.y < r.y + r.h - 8)));
    // the beam fades in with the dark instead of popping on at dusk
    const torch = flashlightPower(night);

    // moon ambient: no shadows, just enough to read the street by. Indoors the
    // ambient is a cold trickle, so the flashlight and flares do the work.
    lights.push({
      x: this.camX, y: this.camY,
      r: Math.max(this.vw, this.vh) / this.zoom * (inside ? 0.7 : 0.78),
      color: inside ? [132, 154, 184] : [120, 152, 186],
      // daylight still reaches a room through its windows; at night only the
      // tubes, the beam and a flare hold the dark back
      intensity: hospital ? 0.14 : world.style === 'walkin' ? 0.32 : inside ? 0.18 + (1 - night) * 0.22 : 0.34 + night * 0.08, ambient: true
    });

    if (!blackout) {
      for (const l of world.lamps) {
        if (l.broken) continue;
        if (l.kind === 'ceiling') {
          const r = ceilingPoolReach(world, l.x, l.y);
          if (!this.inView(v, l.x, l.y, r)) continue;
          lights.push({
            x: l.x, y: l.y, r: r,
            color: [206, 226, 222],
            // every ceiling tube shares one level; the style sets its base reach
            intensity: lampLight('ceiling', night).pool, lamp: true, ceiling: true
          });
        } else {
          if (!this.inView(v, l.x, l.y, 340)) continue;
          lights.push({
            x: l.x, y: l.y, r: 340, color: [255, 202, 132],
            intensity: lampLight('street', night).pool, lamp: true
          });
        }
      }
    }

    for (const pl of st.players) {
      if (isDown(pl)) {
        // a dim red glow, so a fallen partner can be found in the dark
        lights.push({ x: pl.x, y: pl.y, r: 150, color: [255, 92, 66], intensity: 0.55 });
      }
      if (!pl.alive) continue;
      if (pl.flashlight) {
        // a noon beam would be a bright cone with nothing to light up, so it
        // starts at zero and reaches full strength as the street darkens
        if (torch > 0) {
          const a = pl.angle;
          const o = flashlightOrigin(world, pl);
          lights.push({
            x: o.x, y: o.y,
            r: 820, angle: a, cone: 0.5,
            color: [255, 238, 206], intensity: torch
          });
          lights.push({ x: pl.x, y: pl.y, r: 138, color: [190, 210, 210], intensity: 0.52 * torch });
        }
      } else {
        lights.push({ x: pl.x, y: pl.y, r: 108, color: [150, 176, 190], intensity: 0.3 });
      }
      if (pl.muzzle > 0) {
        const slot = pl.arsenal[pl.cur];
        const def = slot ? WEAPONS[slot.id] : WEAPONS.pistol;
        lights.push({
          x: pl.x + Math.cos(pl.angle) * 26, y: pl.y + Math.sin(pl.angle) * 26,
          r: 200 + def.shake * 22, color: [255, 214, 150],
          intensity: Math.min(1, pl.muzzle / 0.05) * 0.95
        });
      }
    }

    for (const b of st.enemies) {
      if (!b.boss) continue;
      lights.push({
        x: b.x, y: b.y, r: 240, color: [255, 110, 70],
        intensity: 0.5 + Math.sin(this.time * 3) * 0.08
      });
    }
    for (const c of st.clouds) {
      if (c.kind === 'fire') {
        // fire lights the street around it and flickers
        const k = Math.min(1, (c.max - c.life) / 0.25) * Math.min(1, c.life / 1.5);
        lights.push({
          x: c.x, y: c.y, r: c.r * 2.4, color: [255, 150, 70],
          intensity: k * (0.72 + Math.sin(this.time * 17 + c.seed * 9) * 0.06 + Math.sin(this.time * 7.3) * 0.05)
        });
        continue;
      }
      if (c.kind !== 'toxic') continue;
      lights.push({ x: c.x, y: c.y, r: c.r * 0.9, color: [150, 210, 70], intensity: 0.28 });
    }
    for (const g of st.grenades) {
      lights.push({ x: g.x, y: g.y, r: 90, color: [255, 180, 90], intensity: 0.5 });
    }
    for (const f of st.flares) lights.push(flareLight(f, this.time));
    for (let i = this.flash.length - 1; i >= 0; i--) {
      const f = this.flash[i];
      f.life -= dt;
      if (f.life <= 0) {
        this.flash.splice(i, 1);
        continue;
      }
      const t = f.life / f.max;
      lights.push({ x: f.x, y: f.y, r: f.r * (1.15 - t * 0.3), color: f.color, intensity: t * 0.98 });
    }
    return lights;
  }

  /** One cached scene per floor: rooms and the walls that block a look. */
  private sceneFor(world: World): RoomScene {
    if (!this.roomCache || this.roomCache.seed !== world.seed) {
      this.roomCache = roomScene(world);
    }
    return this.roomCache;
  }

  private seenFor(seed: number): Set<number> {
    let set = this.roomSeen.get(seed);
    if (!set) {
      set = new Set<number>();
      this.roomSeen.set(seed, set);
    }
    return set;
  }

  /** Put a roof over every room no local survivor has opened yet. This runs
      after the light pass and before post, so a hidden room cannot leak
      furniture, blood, loot, enemies or lamp glow through its ceiling. */
  private drawRoomCovers(
    ctx: CanvasRenderingContext2D, world: World, eyes: readonly PlayerState[], v: View,
    aimOwner?: PlayerState, night = 0
  ): void {
    const scene = this.sceneFor(world);
    const seen = this.seenFor(world.seed);
    const hidden = this.hiddenRooms;
    const visible = this.visibleRooms;
    const covers = this.coverRooms;
    const roofs = this.houseRoofs;
    const groups = this.houseGroups;
    hidden.length = 0;
    visible.length = 0;
    covers.length = 0;
    roofs.length = 0;
    groups.clear();
    // On the street a building is shut to anyone outside it: no peeking
    // through a door or window, and no room stays open after you leave.
    // Inside, rooms open as you see into them, and stay open until you go.
    const street = world.style !== 'hospital' && world.style !== 'walkin';
    const inside = this.insideBuildings;
    inside.clear();
    if (street) {
      // a downed survivor still sees the room it fell in
      for (const eye of eyes) {
        const b = buildingAt(world, eye.x, eye.y);
        if (b) inside.add(b);
      }
    }
    for (let i = 0; i < scene.rooms.length; i++) {
      const room = scene.rooms[i];
      let isOpen = false;
      if (street && room.building && !inside.has(room.building)) {
        seen.delete(i);
      } else if (eyes.length > 0) {
        if (seen.has(i)) {
          isOpen = true;
        } else {
          for (const eye of eyes) {
            if (!eye.alive) continue;
            if (roomInSight(scene, room, eye, eye === aimOwner ? this.pointerWorld : undefined)) {
              isOpen = true;
              break;
            }
          }
          if (isOpen) seen.add(i);
        }
      }
      if (isOpen) visible.push(room);
      else {
        // keep every closed room in the list so the minimap cannot reveal loot
        // or enemies in a room that is merely off screen
        hidden.push(room);
      }
      // Walk-in houses carry their own roof art: group their rooms so the
      // roof is drawn whole while closed and clipped to the closed rooms once
      // the survivor has opened part of the house.
      if (room.house) {
        let group = groups.get(room.house);
        if (!group) {
          group = { building: room.house, closed: [], open: false };
          groups.set(room.house, group);
        }
        if (isOpen) group.open = true;
        else group.closed.push(room);
        continue;
      }
      if (isOpen) continue;
      if (room.x + room.w < v.x0 || room.x > v.x1 ||
        room.y + room.h < v.y0 || room.y > v.y1) continue;
      covers.push(room);
    }
    for (const group of groups.values()) {
      if (group.closed.length === 0) continue;
      const b = group.building;
      // roof shadow and eaves reach a little past the walls
      if (b.x + b.w + 80 < v.x0 || b.x - 80 > v.x1 ||
        b.y + b.h + 80 < v.y0 || b.y - 80 > v.y1) continue;
      roofs.push({ building: b, rooms: group.open ? group.closed : [], full: !group.open });
    }
    if (roofs.length > 1) {
      roofs.sort((a, b) => (a.building.y + a.building.h / 2) - (b.building.y + b.building.h / 2));
    }
    drawRoomCovers(ctx, covers, world.style === 'hospital', roofs, street ? night * 0.8 : 0);
  }

  /** Room names and floor markings painted on the floor, under the actors. */
  /** Scavenging feedback for this phone's survivor: unsearched furniture
      close by gets a faint amber edge, a search in progress fills a ring,
      and what it found floats above the head. */
  private drawSearchHints(ctx: CanvasRenderingContext2D, st: SimState, world: World, me: PlayerState): void {
    const list = searchables(world);
    if (list.length === 0 || !me.alive) return;
    const done = st.searched ?? [];
    ctx.save();
    ctx.strokeStyle = 'rgba(232,180,90,0.42)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    // the furniture never moves: its centres sit in one flat list, so a frame
    // does not visit every wardrobe in town
    let at = CENTRES.get(list);
    if (!at) {
      at = new Float64Array(list.length * 2);
      for (let i = 0; i < list.length; i++) {
        const r = list[i].rect;
        at[i * 2] = r.x + r.w / 2;
        at[i * 2 + 1] = r.y + r.h / 2;
      }
      CENTRES.set(list, at);
    }
    for (let i = 0; i < list.length; i++) {
      const cx = at[i * 2];
      const cy = at[i * 2 + 1];
      if (Math.abs(cx - me.x) > 150 || Math.abs(cy - me.y) > 150) continue;
      const s = list[i];
      const r = s.rect;
      if (done.includes(s.id)) continue;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(r.angle ?? 0);
      const w = (r.rw ?? r.w) + 6;
      const h = (r.rh ?? r.h) + 6;
      ctx.strokeRect(-w / 2, -h / 2, w, h);
      ctx.restore();
    }
    ctx.setLineDash([]);
    const t = me.searchT ?? 0;
    if (t > 0) {
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(me.x, me.y, 24, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(232,180,90,0.95)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(me.x, me.y, 24, -Math.PI / 2, -Math.PI / 2 + TAU * Math.min(1, t / SEARCH_TIME));
      ctx.stroke();
    }
    if ((me.lootT ?? 0) > 0 && me.lootMsg) {
      const a = Math.min(1, (me.lootT ?? 0) / 0.5);
      ctx.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const y = me.y - 40 - (2.2 - (me.lootT ?? 0)) * 8;
      const w = ctx.measureText(me.lootMsg).width + 12;
      ctx.fillStyle = `rgba(6,9,8,${(0.75 * a).toFixed(3)})`;
      ctx.fillRect(me.x - w / 2, y - 8, w, 16);
      ctx.fillStyle = `rgba(240,214,170,${a.toFixed(3)})`;
      ctx.fillText(me.lootMsg, me.x, y);
    }
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /** Time left as a draining red ring; help given as a green one filling. */
  private drawDownRings(ctx: CanvasRenderingContext2D, st: SimState): void {
    for (const p of st.players) {
      if (!isDown(p)) continue;
      const top = -Math.PI / 2;
      ctx.save();
      ctx.lineCap = 'butt';
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 38, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(226,84,58,0.95)';
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 38, top, top + TAU * downShare(p));
      ctx.stroke();
      const help = Math.min(1, (p.reviveT ?? 0) / REVIVE_TIME);
      if (help > 0) {
        ctx.strokeStyle = 'rgba(176,226,130,0.98)';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 31, top, top + TAU * help);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /** A survivor's jacket colour, name and health. Drawn before the ceilings,
      so a holdout in a closed room stays a sound, not a name on the roof. */
  private drawSurvivorTags(ctx: CanvasRenderingContext2D, st: SimState, v: View): void {
    const list = st.survivors;
    if (!list || list.length === 0) return;
    const LOOKS = ['#c46a3a', '#3a7ac4', '#b8a23a', '#9a4ab0'];
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 9px ui-monospace, Menlo, Consolas, monospace';
    for (const s of list) {
      if (!s.alive || !this.inView(v, s.x, s.y, 60)) continue;
      // a coloured vest over the borrowed body, so a survivor never reads as a player
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.angle);
      ctx.fillStyle = LOOKS[s.look % LOOKS.length];
      ctx.globalAlpha = 0.82;
      ctx.beginPath();
      ctx.ellipse(-2, 0, 7.5, 10.5, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
      const following = s.leader >= 0;
      const y = s.y - 30;
      const label = following ? s.name : s.name + ' · HOLDING OUT';
      const w = ctx.measureText(label).width + 10;
      ctx.fillStyle = 'rgba(6,9,8,0.7)';
      ctx.fillRect(s.x - w / 2, y - 7, w, 13);
      ctx.fillStyle = following ? 'rgba(150,220,200,0.95)' : 'rgba(240,214,170,0.9)';
      ctx.fillText(label, s.x, y);
      // health
      const f = Math.max(0, s.hp / s.maxHp);
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(s.x - 16, y + 7, 32, 3);
      ctx.fillStyle = f > 0.5 ? '#7fc47a' : f > 0.25 ? '#e0b04a' : '#d0543c';
      ctx.fillRect(s.x - 16, y + 7, 32 * f, 3);
    }
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  private drawWorldLabels(ctx: CanvasRenderingContext2D, world: World, v: View): void {
    const labels = world.labels;
    if (!labels || labels.length === 0) return;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const l of labels) {
      if (l.x < v.x0 || l.x > v.x1 || l.y < v.y0 || l.y > v.y1) continue;
      ctx.font = `700 ${l.size ?? 14}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.fillStyle = l.color ?? 'rgba(198,212,208,0.3)';
      if (l.angle) {
        ctx.save();
        ctx.translate(l.x, l.y);
        ctx.rotate(l.angle);
        ctx.fillText(l.text, 0, 0);
        ctx.restore();
      } else ctx.fillText(l.text, l.x, l.y);
    }
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  private drawBuildingGlows(
    ctx: CanvasRenderingContext2D, world: World, v: View, night: number
  ): void {
    if (night <= 0.4) return;
    for (const r of buildingsOf(world)) {
      if (r.x + r.w < v.x0 || r.x > v.x1 || r.y + r.h < v.y0 || r.y > v.y1) continue;
      drawBuildingGlow(ctx, r, night);
    }
  }

  private drawProjectiles(ctx: CanvasRenderingContext2D, st: SimState): void {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // Every tracer has the same colour and width, so all of them share two
    // paths. The old code made a fresh linear gradient for each bullet; the
    // gradient cost more than the stroke it painted.
    ctx.strokeStyle = 'rgba(255,196,110,0.22)';
    ctx.lineWidth = 4.4;
    ctx.beginPath();
    for (const b of st.projectiles) {
      if (b.kind !== 'bullet') continue;
      const sp = Math.hypot(b.vx, b.vy) || 1;
      const nx = b.vx / sp;
      const ny = b.vy / sp;
      ctx.moveTo(b.x - nx * 26, b.y - ny * 26);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,246,214,0.95)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const b of st.projectiles) {
      if (b.kind !== 'bullet') continue;
      const sp = Math.hypot(b.vx, b.vy) || 1;
      const nx = b.vx / sp;
      const ny = b.vy / sp;
      ctx.moveTo(b.x - nx * 14, b.y - ny * 14);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
    for (const b of st.projectiles) {
      if (b.kind === 'bullet') continue;
      ctx.fillStyle = 'rgba(160,220,80,0.85)';
      ctx.beginPath();
      ctx.arc(b.x, b.y, 5.5, 0, TAU);
      ctx.fill();
      ctx.fillStyle = 'rgba(200,240,120,0.35)';
      ctx.beginPath();
      ctx.arc(b.x - b.vx * 0.02, b.y - b.vy * 0.02, 3.4, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawFlares(ctx: CanvasRenderingContext2D, st: SimState, v: View): void {
    for (const f of st.flares) {
      if (!this.inView(v, f.x, f.y, 40)) continue;
      drawFlare(ctx, f, this.time);
    }
  }

  private drawGrenades(ctx: CanvasRenderingContext2D, st: SimState): void {
    for (const g of st.grenades) {
      ctx.save();
      ctx.translate(g.x, g.y);
      ctx.rotate(g.spin);
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath();
      ctx.ellipse(3, 4, 6, 4, 0, 0, TAU);
      ctx.fill();
      if (g.kind === 'molotov') {
        // a green bottle with a burning rag in its neck
        ctx.fillStyle = '#3f6a44';
        ctx.beginPath();
        ctx.ellipse(-1, 0, 6.5, 3.6, 0, 0, TAU);
        ctx.fill();
        ctx.fillRect(4, -1.6, 4, 3.2);
        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = 'rgba(200,230,200,0.35)';
        ctx.fillRect(-4, -2.4, 5, 1.2);
        ctx.restore();
        const fl = 0.7 + Math.sin(this.time * 31 + g.id) * 0.3;
        ctx.fillStyle = `rgba(255,170,60,${0.85 * fl})`;
        ctx.beginPath();
        ctx.arc(g.x + Math.cos(g.spin) * 8, g.y + Math.sin(g.spin) * 8, 3.2 * fl, 0, TAU);
        ctx.fill();
        continue;
      }
      ctx.fillStyle = g.kind === 'frag' ? '#5d5136' : '#78807a';
      ctx.beginPath();
      ctx.ellipse(0, 0, 6, 4.6, 0, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
      // blinking fuse
      const blink = Math.sin(g.fuse * 26) > 0.2;
      if (blink) {
        ctx.fillStyle = '#ff8a5a';
        ctx.beginPath();
        ctx.arc(g.x, g.y, 2, 0, TAU);
        ctx.fill();
      }
    }
  }

  private post(st: SimState, me: PlayerState | undefined, night: number): void {
    const ctx = this.ctx;
    const pxW = this.canvas.width;
    const pxH = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // a breath of sodium warmth so the grade never goes flat blue. Phones skip
    // it: an overlay blend has to read every pixel back, it measured about
    // 1 ms of a 14 ms phone-size night frame in Chrome, and a 3-4% warm tint
    // does not show on a small screen.
    if (!this.phone) {
      ctx.save();
      ctx.globalCompositeOperation = 'overlay';
      ctx.fillStyle = `rgba(255,196,132,${(0.028 + night * 0.012).toFixed(3)})`;
      ctx.fillRect(0, 0, pxW, pxH);
      ctx.restore();
    }

    // fog modifier: the gradient depends only on the canvas size
    if (st.modifierName === 'FOG') {
      if (!this.fogGrad || this.fogW !== pxW || this.fogH !== pxH) {
        this.fogW = pxW;
        this.fogH = pxH;
        const grad = ctx.createRadialGradient(pxW / 2, pxH / 2, Math.min(pxW, pxH) * 0.1, pxW / 2, pxH / 2, Math.max(pxW, pxH) * 0.8);
        grad.addColorStop(0, 'rgba(150,164,160,0.02)');
        grad.addColorStop(0.6, 'rgba(150,164,160,0.07)');
        grad.addColorStop(1, 'rgba(150,164,160,0.14)');
        this.fogGrad = grad;
      }
      ctx.fillStyle = this.fogGrad;
      ctx.fillRect(0, 0, pxW, pxH);
    }

    // film grain: one cached pattern, and only the pixels that are on screen.
    // The old path created the pattern every frame and painted a 128px overscan.
    // phones skip it: a 5% grain is hard to see on a small screen, and the
    // full-screen pattern fill cost about 3 ms of an 18 ms frame in Chrome
    if (this.quality !== 'low' && !this.phone) {
      if (!this.grainPat) this.grainPat = ctx.createPattern(this.atlas.grain, 'repeat');
      if (this.grainPat) {
        const [ox, oy] = grainOffset(this.time);
        ctx.save();
        ctx.globalAlpha = 0.05;
        ctx.translate(-ox, -oy);
        ctx.fillStyle = this.grainPat;
        ctx.fillRect(ox, oy, pxW, pxH);
        ctx.restore();
      }
    }

    // damage flash
    if (me && me.hitFlash > 0) {
      const a = Math.min(0.5, me.hitFlash * 0.42);
      const grad = ctx.createRadialGradient(pxW / 2, pxH / 2, Math.min(pxW, pxH) * 0.16, pxW / 2, pxH / 2, Math.max(pxW, pxH) * 0.7);
      grad.addColorStop(0, 'rgba(160,24,16,0)');
      grad.addColorStop(1, `rgba(160,24,16,${a.toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, pxW, pxH);
    }
  }

  private drawHud(st: SimState, world: World, me: PlayerState | undefined, settings: Settings, local?: PlayerState): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // aim point in screen space
    if (me) {
      const sx = (this.pointerWorld.x - this.camX) * this.zoom + this.vw / 2;
      const sy = (this.pointerWorld.y - this.camY) * this.zoom + this.vh / 2;
      this.hud.aimX = sx;
      this.hud.aimY = sy;
      if (this.touch?.enabled) {
        // a phone is short: the point 260 ahead lands on the wave clock or off
        // the screen. Slide it back along the aim until it is in the clear.
        const ox = (me.x - this.camX) * this.zoom + this.vw / 2;
        const oy = (me.y - this.camY) * this.zoom + this.vh / 2;
        const dx = sx - ox;
        const dy = sy - oy;
        let k = 1;
        if (dy < 0) k = Math.min(k, (oy - 58) / -dy);
        else if (dy > 0) k = Math.min(k, (this.vh - 22 - oy) / dy);
        if (dx < 0) k = Math.min(k, (ox - 22) / -dx);
        else if (dx > 0) k = Math.min(k, (this.vw - 22 - ox) / dx);
        k = Math.max(0.2, k);
        this.hud.aimX = ox + dx * k;
        this.hud.aimY = oy + dy * k;
      }
    }
    this.hud.draw(ctx, st, world, me, {
      w: this.vw,
      h: this.vh,
      time: this.time,
      touch: this.touch?.enabled ? this.touch : null,
      cam: { x: this.camX, y: this.camY, zoom: this.zoom },
      minimap: settings.minimap,
      hidden: this.hiddenRooms,
      visible: this.visibleRooms,
      showFps: settings.fps,
      fps: this.fps,
      frameMs: this.frameMs,
      peakMs: this.peakMs
    }, local);
  }

  /* ============================================================
     title backdrop
     ============================================================ */

  renderMenu(world: World, dt: number): void {
    this.time += dt;
    if (this.lastSeed !== world.seed) {
      this.terrain.reset();
      this.lastSeed = world.seed;
    }
    const ctx = this.ctx;
    const t = this.time;
    this.zoom = clamp(Math.min(this.vw / 1500, this.vh / 950), 0.6, 1.1);
    this.camX = world.w / 2 + Math.cos(t * 0.055) * 620;
    this.camY = world.h / 2 + Math.sin(t * 0.045) * 520;
    this.shake = 0;

    const v = this.view();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#080c09';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.worldTransform(ctx);
    this.terrain.draw(ctx, world, v);

    this.drawBuildingGlows(ctx, world, v, 0.9);
    for (const l of world.lamps) {
      if (this.inView(v, l.x, l.y, 40)) drawLamp(ctx, l.x, l.y, 0.95, false, l.kind);
    }

    // a few drifting embers for life
    if (Math.random() < 0.35) {
      const x = this.camX + (Math.random() - 0.5) * 1200;
      const y = this.camY + (Math.random() - 0.5) * 800;
      this.fx.burst(x, y, 'ember', 1, 26, 1.6, 1.2, 'rgba(232,180,90,0.6)', TAU);
    }
    this.fx.update(dt);
    this.fx.draw(ctx);

    const lights: Light[] = [];
    lights.push({
      x: this.camX, y: this.camY,
      r: Math.max(this.vw, this.vh) / this.zoom,
      color: [120, 152, 186], intensity: 1, ambient: true
    });
    for (const l of world.lamps) {
      if (l.kind === 'ceiling') {
        const r = ceilingPoolReach(world, l.x, l.y);
        if (!this.inView(v, l.x, l.y, r)) continue;
        lights.push({
          x: l.x, y: l.y, r,
          color: [255, 202, 132], intensity: lampLight('ceiling', 0.95).pool,
          lamp: true, ceiling: true
        });
      } else {
        if (!this.inView(v, l.x, l.y, 340)) continue;
        lights.push({ x: l.x, y: l.y, r: 330, color: [255, 202, 132], intensity: lampLight(l.kind ?? 'street', 0.95).pool, lamp: true });
      }
    }
    this.lighting.render(ctx, {
      x: this.camX, y: this.camY, zoom: this.zoom, dpr: this.dpr, vw: this.vw, vh: this.vh
    }, world, lights, 0.7, 'high', false);

    // the title view is outside every building: its rooms keep their roofs
    this.worldTransform(ctx);
    this.drawRoomCovers(ctx, world, [], v);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const grad = ctx.createRadialGradient(
      this.canvas.width / 2, this.canvas.height * 0.42, Math.min(this.canvas.width, this.canvas.height) * 0.1,
      this.canvas.width / 2, this.canvas.height * 0.5, Math.max(this.canvas.width, this.canvas.height) * 0.72
    );
    grad.addColorStop(0, 'rgba(6,10,8,0.10)');
    grad.addColorStop(1, 'rgba(4,6,5,0.86)');
    this.ctx.fillStyle = grad;
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }
}
