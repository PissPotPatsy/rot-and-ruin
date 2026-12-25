import { TAU, clamp } from '../core';
/** Minimap dots refresh this often, in seconds of game time. */
const MAP_DOT_PERIOD = 0.1;
import { DODGE_COST, WAVE_MODIFIERS, WEAPONS, flashlightLit, xpFor } from '../sim/config';
import type { PlayerState, SimState, WeaponWall, World } from '../sim/types';
import type { TouchUI } from '../input';
import { dayPhase } from '../sim/state';
import { canReach, isDown } from '../sim/revive';
import { floorSwapUnder, magSize, nearestWall, swapTarget } from '../sim/act';
import { hiddenAt, type RoomView } from './rooms';
import { framesOverlap } from '../sim/geom';

/* ============================================================
   hud — drawn in CSS pixels over the scene. Thin rules, amber
   accents, condensed numerals. Reads as an instrument panel.
   ============================================================ */

const AMBER = '#e8b45a';
const INK = '#e9e4d5';
const DIM = 'rgba(214,216,200,0.55)';
const BLOOD = '#c4553e';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';
const DISPLAY = '"Arial Narrow", "Roboto Condensed", "DejaVu Sans", system-ui, sans-serif';

/** True when a world rect touches any room in the list. */
function overlapsAny(
  rooms: readonly RoomView[], r: { x: number; y: number; w: number; h: number; angle?: number; rw?: number; rh?: number; rotCos?: number; rotSin?: number }
): boolean {
  for (const room of rooms) if (framesOverlap(r, room)) return true;
  return false;
}

/** The one place that decides what the light chip says. */
export function flashlightLabel(on: boolean, lit: boolean, compact: boolean): string {
  if (!on) return '○ LIGHT OFF';
  if (lit) return '◉ LIGHT ON';
  return compact ? '◉ NO BEAM' : '◉ LIGHT ON · NO BEAM';
}

/** off: nothing to do now. on: ready. hot: this is the one you want. */
type ButtonTone = 'off' | 'on' | 'hot';

/** One picture per touch button, drawn in a box from -s to s. */
function drawButtonIcon(g: CanvasRenderingContext2D, id: string, s: number, ink: string): void {
  g.strokeStyle = ink;
  g.fillStyle = ink;
  g.lineWidth = Math.max(1.3, s * 0.24);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const line = (...p: number[]): void => {
    g.beginPath();
    g.moveTo(p[0] * s, p[1] * s);
    for (let i = 2; i < p.length; i += 2) g.lineTo(p[i] * s, p[i + 1] * s);
    g.stroke();
  };
  const arc = (x: number, y: number, r: number, a: number, b: number): void => {
    g.beginPath();
    g.arc(x * s, y * s, r * s, a, b);
    g.stroke();
  };
  switch (id) {
    case 'medkit':
      g.fillRect(-0.3 * s, -0.95 * s, 0.6 * s, 1.9 * s);
      g.fillRect(-0.95 * s, -0.3 * s, 1.9 * s, 0.6 * s);
      break;
    case 'use':
      // a hand's worth of arrow into a tray
      line(0, -1, 0, 0.35);
      line(-0.5, -0.12, 0, 0.38, 0.5, -0.12);
      line(-0.95, 0.35, -0.95, 0.95, 0.95, 0.95, 0.95, 0.35);
      break;
    case 'dodge':
      line(-0.95, -0.7, -0.25, 0, -0.95, 0.7);
      line(0.1, -0.7, 0.8, 0, 0.1, 0.7);
      break;
    case 'reload':
      // three quarters of a turn, with the arrow head on its open end
      arc(0, 0, 0.78, -Math.PI * 0.2, Math.PI * 1.25);
      g.beginPath();
      g.moveTo(1.12 * s, -0.62 * s);
      g.lineTo(0.28 * s, -0.3 * s);
      g.lineTo(0.94 * s, 0.22 * s);
      g.closePath();
      g.fill();
      break;
    case 'melee':
      g.beginPath();
      g.moveTo(1 * s, -1 * s);
      g.lineTo(-0.2 * s, -0.12 * s);
      g.lineTo(0.12 * s, 0.24 * s);
      g.closePath();
      g.fill();
      line(-0.42, -0.2, 0.2, 0.46);
      line(-0.16, 0.16, -0.86, 0.9);
      break;
    case 'swap':
      line(-0.85, -0.42, 0.85, -0.42);
      line(0.45, -0.86, 0.9, -0.42, 0.45, 0.02);
      line(0.85, 0.52, -0.85, 0.52);
      line(-0.45, 0.08, -0.9, 0.52, -0.45, 0.96);
      break;
    case 'flare':
      line(-0.75, 0.95, 0.12, 0.02);
      line(0.45, -0.32, 0.5, -0.95);
      line(0.5, -0.28, 1, -0.62);
      line(0.52, -0.2, 1, 0.12);
      line(0.2, -0.42, -0.1, -0.9);
      break;
    case 'lure':
      g.beginPath();
      g.arc(-0.55 * s, 0, 0.34 * s, 0, TAU);
      g.fill();
      arc(-0.55, 0, 0.82, -0.8, 0.8);
      arc(-0.55, 0, 1.35, -0.7, 0.7);
      break;
    case 'craft':
      line(-0.8, 0.9, 0.2, -0.18);
      g.save();
      g.lineWidth *= 1.9;
      line(-0.24, -0.72, 0.72, 0.18);
      g.restore();
      break;
    case 'pause':
      g.fillRect(-0.62 * s, -0.8 * s, 0.42 * s, 1.6 * s);
      g.fillRect(0.2 * s, -0.8 * s, 0.42 * s, 1.6 * s);
      break;
    case 'light': {
      // a torch held at a slant, throwing a solid beam
      g.save();
      g.rotate(-Math.PI / 4);
      g.fillRect(-1.25 * s, -0.24 * s, 0.85 * s, 0.48 * s);
      g.beginPath();
      g.moveTo(-0.44 * s, -0.24 * s);
      g.lineTo(-0.12 * s, -0.46 * s);
      g.lineTo(-0.12 * s, 0.46 * s);
      g.lineTo(-0.44 * s, 0.24 * s);
      g.closePath();
      g.fill();
      g.globalAlpha *= 0.5;
      g.beginPath();
      g.moveTo(0.06 * s, -0.42 * s);
      g.lineTo(1.35 * s, -0.95 * s);
      g.lineTo(1.35 * s, 0.95 * s);
      g.lineTo(0.06 * s, 0.42 * s);
      g.closePath();
      g.fill();
      g.restore();
      break;
    }
  }
}

/** Everything the HUD needs from the frame: one object instead of nine arguments. */
export interface HudView {
  /** CSS pixels, which is the space the HUD draws in */
  w: number;
  h: number;
  time: number;
  touch: TouchUI | null;
  cam: { x: number; y: number; zoom: number };
  minimap: boolean;
  /** room ceilings still closed this frame; loot and enemies under them stay off the map */
  hidden?: readonly RoomView[];
  /** rooms already opened: only their interior walls and furniture reach the map */
  visible?: readonly RoomView[];
  showFps: boolean;
  fps: number;
  frameMs: number;
  peakMs: number;
}

/** The view plus the one decision every draw call needs: is this a small screen? */
export interface HudLayout extends HudView {
  compact: boolean;
}

export class Hud {
  hitMarker = 0;
  bannerText = '';
  bannerSub = '';
  banner = 0;
  hint = 0;
  killFeed: { text: string; life: number }[] = [];
  aimX = 0;
  aimY = 0;
  /** The minimap plate is static until a room opens or the layout changes. */
  private mapPlate: HTMLCanvasElement | null = null;
  private mapPlateKey = '';
  private mapPlateRooms: readonly RoomView[] = [];
  private mapPlateRoomCount = -2;

  /** The view object, reused: the HUD runs every frame and needs no fresh copy. */
  private layout: HudLayout = {
    w: 0, h: 0, time: 0, touch: null, cam: { x: 0, y: 0, zoom: 1 },
    minimap: false, showFps: false, fps: 0, frameMs: 0, peakMs: 0, compact: false
  };
  /** measured label widths, keyed by a caller prefix plus the text */
  private widths = new Map<string, number>();
  private lowHpGrad: CanvasGradient | null = null;
  private lowHpW = 0;
  private lowHpH = 0;
  private cashText = '';
  private cashSlots: number[] = [];
  private waveN = -1;
  private waveLabel = '';
  private modText = new Map<number, string>();
  /** one reusable dot list per enemy colour and radius on the minimap */
  private mapDots: { color: string; r: number; pts: number[] }[] = [];

  /** Cached text width. The caller must have set ctx.font first; the key carries
      the call site and the size, so two different fonts never share an entry. */
  private measure(ctx: CanvasRenderingContext2D, key: string, text: string): number {
    const k = key + '\u0000' + text;
    let w = this.widths.get(k);
    if (w === undefined) {
      if (this.widths.size > 256) this.widths.clear();
      w = ctx.measureText(text).width;
      this.widths.set(k, w);
    }
    return w;
  }

  /** The cash readout, rebuilt only when one of the numbers in it changes. */
  private cashLine(st: SimState, me: PlayerState): string {
    const ps = st.players;
    const slots = this.cashSlots;
    let same = slots.length === ps.length;
    if (same) {
      for (let i = 0; i < ps.length; i++) {
        if (slots[i] !== ps[i].cash) { same = false; break; }
      }
    }
    if (same && this.cashText) return this.cashText;
    slots.length = ps.length;
    if (ps.length === 1) {
      slots[0] = me.cash;
      this.cashText = '$ ' + me.cash;
      return this.cashText;
    }
    let text = '';
    for (let i = 0; i < ps.length; i++) {
      const q = ps[i];
      slots[i] = q.cash;
      text += (i > 0 ? '  ' : '') + 'P' + (q.slot + 1) + ' $' + q.cash;
    }
    this.cashText = text;
    return text;
  }

  reset(): void {
    this.hitMarker = 0;
    this.banner = 0;
    this.bannerText = '';
    this.killFeed.length = 0;
    this.hint = 9;
  }

  announce(text: string, sub = ''): void {
    this.bannerText = text;
    this.bannerSub = sub;
    this.banner = 2.6;
  }

  update(dt: number): void {
    this.hitMarker = Math.max(0, this.hitMarker - dt * 5);
    this.banner = Math.max(0, this.banner - dt);
    this.hint = Math.max(0, this.hint - dt);
    // compact in place: the feed is short, but a new array every frame is not free
    let n = 0;
    for (const k of this.killFeed) {
      k.life -= dt;
      if (k.life > 0) this.killFeed[n++] = k;
    }
    this.killFeed.length = n;
  }

  draw(ctx: CanvasRenderingContext2D, st: SimState, world: World, me: PlayerState | undefined, view: HudView, local?: PlayerState): void {
    if (!me) return;
    // the camera may follow a living partner after the local player falls;
    // prompts still belong to the local player, not the camera
    const self = local ?? me;
    // a landscape phone is short, not wide: key the compact layout off both sides
    const L = this.layout;
    L.w = view.w;
    L.h = view.h;
    L.time = view.time;
    L.touch = view.touch;
    L.cam = view.cam;
    L.minimap = view.minimap;
    L.hidden = view.hidden;
    L.visible = view.visible;
    L.showFps = view.showFps;
    L.fps = view.fps;
    L.frameMs = view.frameMs;
    L.peakMs = view.peakMs;
    L.compact = view.w < 720 || view.h < 520;

    // low health tints the scene, and nothing else: the instruments stay legible
    if (me.hp / me.maxHp < 0.3 && me.alive) {
      const pulse = 0.10 + Math.sin(view.time * 5.2) * 0.035;
      // the stops are fixed; the pulse rides on the fill alpha, so the gradient
      // is built once per canvas size instead of every frame
      let grad = this.lowHpGrad;
      if (!grad || this.lowHpW !== L.w || this.lowHpH !== L.h) {
        grad = ctx.createRadialGradient(L.w / 2, L.h / 2, Math.min(L.w, L.h) * 0.22, L.w / 2, L.h / 2, Math.max(L.w, L.h) * 0.72);
        grad.addColorStop(0, 'rgba(150,20,14,0)');
        grad.addColorStop(1, 'rgba(150,20,14,1)');
        this.lowHpGrad = grad;
        this.lowHpW = L.w;
        this.lowHpH = L.h;
      }
      ctx.save();
      ctx.globalAlpha = clamp(pulse, 0, 1);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, L.w, L.h);
      ctx.restore();
    }

    this.drawVitals(ctx, L, st, me, view.time);
    this.drawPlace(ctx, L, st);
    this.drawUsePrompt(ctx, L, st, self);
    this.drawWeapon(ctx, L, me);
    this.drawWave(ctx, L, st);
    this.drawWallPrompts(ctx, L, st, self);
    if (view.showFps) this.drawFps(ctx, L, view);
    if (me.alive) this.drawCrosshair(ctx, L, me);
    if (st.players.length > 1) this.drawMate(ctx, L, st, me);
    if (view.touch) this.drawTouch(ctx, view.touch, st, self);
    if (st.players.length > 1) this.drawTags(ctx, L, st, view.cam);
    if (view.minimap) this.drawMinimap(ctx, L, st, world, me);
    this.drawBanner(ctx, L);
    if (st.players.length > 1) this.drawDown(ctx, L, st, world, self);
    this.drawKillFeed(ctx, L);
    if (this.hint > 0) this.drawHint(ctx, L);
  }

  /* ---------------- vitals ---------------- */

  private drawVitals(ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState, p: PlayerState, time: number): void {
    const pad = L.compact ? 14 : 24;
    const x = pad + (L.touch ? L.touch.frame.left : 0);
    // on a phone the bottom corners belong to the thumbs
    const y = L.touch ? L.touch.frame.vitalsY : L.h - pad;
    const barW = L.compact ? 148 : 208;
    const barH = 9;

    // level chip
    const lvX = x;
    const lvY = y - 34 - barH - 26;
    ctx.font = `800 11px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = AMBER;
    ctx.fillText(`LV ${p.level}`, lvX, lvY - 6);
    ctx.font = `800 ${st.players.length > 1 ? 9 : 11}px ${MONO}`;
    ctx.fillStyle = st.players.some((q) => q.alive && q.cash > 0) ? AMBER : 'rgba(214,216,200,0.4)';
    ctx.fillText(this.cashLine(st, p), x, y - barH - 34);
    const need = xpFor(p.level);
    this.bar(ctx, lvX, lvY, L.compact ? 92 : 128, 3, clamp(p.xp / need, 0, 1), 'rgba(232,180,90,0.85)', 'rgba(232,180,90,0.16)');
    let perkCount = 0;
    for (const k in p.perks) perkCount += p.perks[k];
    if (perkCount > 0) {
      ctx.fillStyle = 'rgba(232,180,90,0.42)';
      ctx.font = `700 9px ${MONO}`;
      ctx.fillText(String(perkCount) + ' UPGRADES', lvX + (L.compact ? 100 : 136), lvY + 3);
    }

    // health
    const hpPct = clamp(p.hp / p.maxHp, 0, 1);
    const hurt = hpPct < 0.34;
    ctx.fillStyle = 'rgba(4,7,5,0.55)';
    ctx.fillRect(x - 5, y - 5 - barH, barW + 10, barH + 10);
    this.bar(ctx, x, y - barH, barW, barH, hpPct, hurt ? BLOOD : '#a8c07a', 'rgba(255,255,255,0.07)');
    // segment ticks: one path, one stroke
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 4; i++) {
      ctx.moveTo(x + (barW / 4) * i, y - barH);
      ctx.lineTo(x + (barW / 4) * i, y);
    }
    ctx.stroke();
    ctx.font = `800 26px ${DISPLAY}`;
    ctx.fillStyle = hurt ? '#e89583' : INK;
    ctx.textAlign = 'left';
    ctx.fillText(String(Math.ceil(p.hp)), x, y - barH - 9);
    ctx.font = `700 9px ${MONO}`;
    ctx.fillStyle = DIM;
    ctx.textAlign = 'right';
    ctx.fillText('HEALTH', x + barW, y - barH - 11);
    ctx.textAlign = 'left';

    // stamina
    const stY = y + 4;
    this.bar(ctx, x, stY, barW * 0.72, 3, clamp(p.stamina / p.staminaMax, 0, 1), '#7fb2a8', 'rgba(127,178,168,0.15)');
    if (p.stamina < 22) {
      ctx.fillStyle = `rgba(232,180,90,${0.4 + Math.sin(time * 9) * 0.2})`;
      ctx.font = `700 8px ${MONO}`;
      ctx.fillText('WINDED', x + barW * 0.72 + 8, stY + 3);
    }

    // on a phone the buttons carry the medkits, the light, flares and lures
    if (L.touch) return;

    // medkits: sockets then crosses, one fill per state instead of one per shape
    const kitX = x + barW + 16;
    const kitY = y - barH - 4;
    const kits = Math.min(3, p.medkits);
    ctx.fillStyle = 'rgba(214,222,210,0.85)';
    ctx.beginPath();
    for (let i = 0; i < kits; i++) ctx.rect(kitX + i * 13, kitY, 10, 10);
    ctx.fill();
    ctx.fillStyle = '#b4463a';
    ctx.beginPath();
    for (let i = 0; i < kits; i++) {
      ctx.rect(kitX + i * 13 + 4, kitY + 2.4, 2, 5.2);
      ctx.rect(kitX + i * 13 + 2.6, kitY + 4, 5.2, 2);
    }
    ctx.fill();
    if (kits < 3) {
      ctx.fillStyle = 'rgba(214,222,210,0.14)';
      ctx.beginPath();
      for (let i = kits; i < 3; i++) ctx.rect(kitX + i * 13, kitY, 10, 10);
      ctx.fill();
      ctx.fillStyle = 'rgba(180,70,58,0.2)';
      ctx.beginPath();
      for (let i = kits; i < 3; i++) {
        ctx.rect(kitX + i * 13 + 4, kitY + 2.4, 2, 5.2);
        ctx.rect(kitX + i * 13 + 2.6, kitY + 4, 5.2, 2);
      }
      ctx.fill();
    }
    if (p.medkits > 3) {
      ctx.fillStyle = DIM;
      ctx.font = `700 9px ${MONO}`;
      ctx.fillText('+' + (p.medkits - 3), kitX + 41, kitY + 9);
    }

    // flashlight and flares. A lamp that is on but washed out by daylight
    // must not read as a working beam.
    ctx.font = `700 9px ${MONO}`;
    const lit = p.flashlight && flashlightLit(st.darkness);
    ctx.fillStyle = p.flashlight
      ? (lit ? AMBER : 'rgba(232,180,90,0.55)')
      : 'rgba(160,164,150,0.4)';
    ctx.textAlign = 'left';
    ctx.fillText(flashlightLabel(p.flashlight, lit, L.compact), kitX, kitY - 14);
    ctx.fillStyle = p.flares > 0 ? 'rgba(232,137,94,0.9)' : 'rgba(160,164,150,0.4)';
    ctx.fillText(`▮ FLARES ${p.flares}`, kitX, kitY - 2);
    const lures = p.lures ?? 0;
    ctx.fillStyle = lures > 0 ? 'rgba(255,96,80,0.9)' : 'rgba(160,164,150,0.4)';
    ctx.fillText(`◍ LURES ${lures}`, kitX + (L.compact ? 66 : 82), kitY - 2);
  }

  /* ---------------- where am I / what can I use ---------------- */

  private drawPlace(ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState): void {
    if (!st.hudPlace) return;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = `800 ${L.compact ? 9 : 11}px ${MONO}`;
    ctx.fillStyle = 'rgba(4,8,7,0.55)';
    const w = this.measure(ctx, 'place' + (L.compact ? 'c' : 'n'), st.hudPlace);
    ctx.fillRect(L.w / 2 - w / 2 - 10, (L.compact ? 9 : 13), w + 20, L.compact ? 14 : 17);
    ctx.fillStyle = 'rgba(198,224,220,0.72)';
    ctx.fillText(st.hudPlace, L.w / 2, L.compact ? 20 : 26);
    ctx.restore();
    ctx.textAlign = 'left';
  }

  private drawUsePrompt(ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState, me: PlayerState): void {
    if (!st.hudPrompt || !me.alive) return;
    const action = L.touch ? 'TAP USE  ·  ' : 'E  ·  ';
    const text = action + st.hudPrompt;
    // keep clear of the wall-shop row under it on short screens
    const y = L.touch
      ? L.touch.frame.strip.y - 42
      : L.h - (L.compact ? 190 : 104);
    ctx.save();
    ctx.font = `800 10px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = this.measure(ctx, 'use', text) + 26;
    ctx.fillStyle = 'rgba(6,11,9,0.85)';
    ctx.fillRect(L.w / 2 - w / 2, y - 13, w, 26);
    ctx.strokeStyle = 'rgba(232,180,90,0.7)';
    ctx.lineWidth = 1;
    ctx.strokeRect(L.w / 2 - w / 2 + 0.5, y - 12.5, w - 1, 25);
    ctx.fillStyle = AMBER;
    ctx.fillText(text, L.w / 2, y);
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /* ---------------- player two ---------------- */

  private drawMate(ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState, me: PlayerState | undefined): void {
    const p = st.players[0] === me ? st.players[1] : st.players[0];
    if (!p) return;
    const name = 'P' + (p.slot + 1);
    const x = (L.compact ? 14 : 24) + (L.touch ? L.touch.frame.left : 0);
    const y = L.touch ? L.touch.frame.mateY : 56;
    ctx.textAlign = 'left';
    ctx.font = `800 10px ${MONO}`;
    ctx.fillStyle = p.alive ? AMBER : 'rgba(196,85,62,0.8)';
    ctx.fillText(p.alive ? name : isDown(p) ? `${name} DOWN  ${Math.ceil(p.downT ?? 0)}s` : name + ' DEAD', x, y - 8);
    this.bar(ctx, x, y, 118, 5, clamp(p.hp / p.maxHp, 0, 1), p.alive ? '#a8c07a' : BLOOD, 'rgba(255,255,255,0.08)');
    ctx.font = `700 9px ${MONO}`;
    ctx.fillStyle = DIM;
    ctx.fillText(`${Math.ceil(p.hp)}  LV ${p.level}`, x + 126, y + 5);
    const slot = p.arsenal[p.cur];
    if (slot) {
      ctx.fillStyle = 'rgba(232,180,90,0.5)';
      ctx.font = `700 8px ${MONO}`;
      ctx.fillText(`${WEAPONS[slot.id].short} ${slot.mag}/${slot.reserve}`, x, y + 18);
    }
    // the partner can throw flares too: show the count beside the weapon
    ctx.textAlign = 'right';
    ctx.fillStyle = p.flares > 0 ? 'rgba(232,137,94,0.9)' : 'rgba(160,164,150,0.4)';
    ctx.font = `700 8px ${MONO}`;
    ctx.fillText(`▮ ${p.flares}`, x + 118, y + 18);
    ctx.textAlign = 'left';
  }

  /* ---------------- touch controls ---------------- */

  private drawTouch(ctx: CanvasRenderingContext2D, t: TouchUI, st: SimState, me: PlayerState): void {
    // the input laid these circles out; the HUD only draws them where they live
    const stick = (s: TouchUI['move'], label: string): void => {
      const R = s.r;
      const ox = s.active ? s.ox : s.hx;
      const oy = s.active ? s.oy : s.hy;
      const a = s.active ? 0.46 : 0.18;
      ctx.strokeStyle = `rgba(232,180,90,${a})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ox, oy, R, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = `rgba(232,180,90,${a * 0.45})`;
      ctx.beginPath();
      ctx.arc(ox, oy, R * 0.58, 0, TAU);
      ctx.stroke();
      let kx = ox;
      let ky = oy;
      if (s.active) {
        const dx = s.x - s.ox;
        const dy = s.y - s.oy;
        const d = Math.hypot(dx, dy) || 1;
        const lim = Math.min(R * 0.82, d);
        kx = ox + (dx / d) * lim;
        ky = oy + (dy / d) * lim;
      }
      ctx.fillStyle = `rgba(232,180,90,${s.active ? 0.26 : 0.1})`;
      ctx.beginPath();
      ctx.arc(kx, ky, R * 0.38, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = `rgba(232,180,90,${s.active ? 0.72 : 0.3})`;
      ctx.beginPath();
      ctx.arc(kx, ky, R * 0.38, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = `rgba(214,216,200,${s.active ? 0.55 : 0.3})`;
      ctx.font = `700 8px ${MONO}`;
      ctx.textAlign = 'center';
      // the name sits under the ring, clear of the action pad above, and only
      // while it is at rest: with a thumb on it the stick is obvious
      if (!s.active) ctx.fillText(label, s.hx, s.hy + R + 13);
    };
    stick(t.move, 'MOVE');
    stick(t.aim, 'AIM');

    const now = typeof performance === 'undefined' ? 0 : performance.now();
    for (const b of t.buttons) {
      const k = this.buttonLook(b.id, st, me);
      const label = k.label ?? b.label;
      // a plate, its picture and its word never change on their own: one image
      const img = this.buttonSprite(ctx, b.id, label, b.r, k.tone);
      const half = b.r + 3;
      ctx.drawImage(img, b.x - half, b.y - half, half * 2, half * 2);
      if (b.at !== undefined && now - b.at < 140) {
        ctx.fillStyle = `rgba(255,226,160,${0.34 * (1 - (now - b.at) / 140)})`;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, TAU);
        ctx.fill();
      }
      if (k.count !== undefined && k.count > 0) {
        const cx = b.x + b.r * 0.72;
        const cy = b.y - b.r * 0.72;
        ctx.fillStyle = AMBER;
        ctx.beginPath();
        ctx.arc(cx, cy, 7, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#15120a';
        ctx.font = `800 9px ${MONO}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(Math.min(99, k.count)), cx, cy + 0.5);
        ctx.textBaseline = 'alphabetic';
      }
    }
    ctx.textAlign = 'left';
  }

  /** What a button says right now: its word, how it is lit, and how many are left. */
  private buttonLook(id: string, st: SimState, p: PlayerState): { tone: ButtonTone; label?: string; count?: number } {
    // on the ground nothing works but the pause
    if (!p.alive) return { tone: id === 'pause' ? 'on' : 'off' };
    switch (id) {
      case 'medkit': {
        // the same button opens, buys and swaps when something is underfoot
        const near = p.alive && (!!st.hudPrompt || !!floorSwapUnder(st, p) || !!nearestWall(st, p));
        if (near) return { tone: 'hot', label: 'USE' };
        const hurt = p.hp < p.maxHp * 0.45;
        return { tone: p.medkits <= 0 ? 'off' : hurt ? 'hot' : 'on', count: p.medkits };
      }
      case 'dodge':
        return { tone: p.dodgeCd > 0 || p.stamina < DODGE_COST ? 'off' : 'on' };
      case 'reload': {
        const slot = p.arsenal[p.cur];
        if (!slot || WEAPONS[slot.id].melee || slot.reserve <= 0) return { tone: 'off' };
        const cap = magSize(p, slot.id);
        if (p.reloading > 0 || slot.mag >= cap) return { tone: 'off' };
        return { tone: slot.mag <= cap * 0.25 ? 'hot' : 'on' };
      }
      case 'flare':
        return { tone: p.flares > 0 ? 'on' : 'off', count: p.flares };
      case 'lure':
        return { tone: (p.lures ?? 0) > 0 ? 'on' : 'off', count: p.lures ?? 0 };
      case 'light':
        // lit only when the beam really shows: by day the lamp gives nothing
        return { tone: !p.flashlight ? 'off' : flashlightLit(st.darkness) ? 'hot' : 'on' };
      default:
        return { tone: 'on' };
    }
  }

  private buttonSprites = new Map<string, HTMLCanvasElement>();

  private buttonSprite(
    ctx: CanvasRenderingContext2D, id: string, label: string, r: number, tone: ButtonTone
  ): HTMLCanvasElement {
    // a test canvas may only record text and know no transform
    const dpr = ctx.getTransform()?.a || 1;
    const key = `${id}|${label}|${r.toFixed(2)}|${tone}|${dpr.toFixed(3)}`;
    let c = this.buttonSprites.get(key);
    if (c) return c;
    // a rotation or a quality step changes the size: old sizes are dead weight
    if (this.buttonSprites.size > 80) this.buttonSprites.clear();
    c = document.createElement('canvas');
    const half = r + 3;
    c.width = c.height = Math.max(1, Math.ceil(half * 2 * dpr));
    const g = c.getContext('2d')!;
    g.setTransform(c.width / (half * 2), 0, 0, c.width / (half * 2), c.width / 2, c.width / 2);
    g.fillStyle = tone === 'hot' ? 'rgba(74,48,14,0.78)' : 'rgba(8,12,10,0.6)';
    g.beginPath();
    g.arc(0, 0, r, 0, TAU);
    g.fill();
    g.strokeStyle = tone === 'hot' ? 'rgba(255,206,120,0.95)' : tone === 'on' ? 'rgba(232,180,90,0.5)' : 'rgba(200,200,180,0.2)';
    g.lineWidth = tone === 'hot' ? 2 : 1.4;
    g.stroke();
    const ink = tone === 'hot' ? '#ffe2a8' : tone === 'on' ? 'rgba(240,236,220,0.92)' : 'rgba(214,216,200,0.36)';
    g.save();
    if (label) g.translate(0, -r * 0.2);
    const s = label ? r * 0.44 : r * 0.52;
    drawButtonIcon(g, label === 'USE' ? 'use' : id, s, ink);
    g.restore();
    if (label) {
      g.fillStyle = ink;
      g.font = `800 ${Math.max(6.5, r * 0.33).toFixed(1)}px ${MONO}`;
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillText(label, 0, r * 0.7);
    }
    this.buttonSprites.set(key, c);
    return c;
  }

  /* ---------------- down and revive ---------------- */

  /** One line that says what to do: to the one on the ground, and to the one
      who can help. It sits high, clear of the fight and the thumbs. */
  private drawDown(ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState, world: World, self: PlayerState): void {
    const mate = st.players[0] === self ? st.players[1] : st.players[0];
    if (!mate) return;
    let head = '';
    let sub = '';
    let ink = '#f0a08a';
    if (isDown(self)) {
      const who = 'P' + (mate.slot + 1);
      const helped = self.reviveBy === mate.slot;
      head = helped ? `${who} HAS YOU` : `YOU ARE DOWN  ${Math.ceil(self.downT ?? 0)}`;
      sub = helped ? 'HOLD ON' : `${who} can pick you up`;
      if (helped) ink = '#c4e69a';
    } else if (self.alive && isDown(mate)) {
      const who = 'P' + (mate.slot + 1);
      if (mate.reviveBy === self.slot) {
        head = `PICKING UP ${who}`;
        sub = 'stay still';
        ink = '#c4e69a';
      } else {
        head = `${who} IS DOWN  ${Math.ceil(mate.downT ?? 0)}`;
        sub = canReach(world, self, mate) ? 'stand still to pick them up' : 'get to them';
      }
    } else return;
    const y = L.h * (L.compact ? 0.24 : 0.2);
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${L.compact ? 19 : 26}px ${DISPLAY}`;
    const w = Math.max(ctx.measureText(head).width, 150) + 30;
    ctx.fillStyle = 'rgba(8,8,7,0.62)';
    ctx.fillRect(L.w / 2 - w / 2, y - 17, w, 44);
    ctx.fillStyle = ink;
    ctx.fillRect(L.w / 2 - w / 2, y - 17, w, 1.5);
    ctx.fillText(head, L.w / 2, y);
    ctx.font = `700 ${L.compact ? 10 : 12}px ${MONO}`;
    ctx.fillStyle = 'rgba(236,232,214,0.86)';
    ctx.fillText(sub, L.w / 2, y + 17);
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /* ---------------- player tags in co-op ---------------- */

  private drawTags(
    ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState,
    cam: { x: number; y: number; zoom: number }
  ): void {
    for (const p of st.players) {
      const down = isDown(p);
      if (!p.alive && !down) continue;
      const x = (p.x - cam.x) * cam.zoom + L.w / 2;
      const y = (p.y - cam.y) * cam.zoom + L.h / 2;
      const name = 'P' + (p.slot + 1) + (down ? ` ${Math.ceil(p.downT ?? 0)}s` : '');
      // a fallen partner's marker is red and beats, so it is never just an arrow
      const ink = down ? `rgba(240,96,68,${(0.75 + 0.25 * Math.sin(L.time * 7)).toFixed(2)})` : 'rgba(232,180,90,0.9)';
      const margin = 30;
      const inside = x > margin && x < L.w - margin && y > margin && y < L.h - margin;
      if (!inside) {
        // partner is off-frame: point at them from the screen edge
        const cx = L.w / 2;
        const cy = L.h / 2;
        const a = Math.atan2(y - cy, x - cx);
        const hw = Math.max(20, L.w / 2 - margin);
        const hh = Math.max(20, L.h / 2 - margin);
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        // walk the ray until it hits whichever screen edge comes first
        const t = Math.min(hw / Math.max(1e-4, Math.abs(ca)), hh / Math.max(1e-4, Math.abs(sa)));
        const ex = cx + ca * t;
        // on a phone the lower corners belong to the thumbs: keep the marker above them
        const ey = Math.min(cy + sa * t, L.touch ? L.touch.frame.strip.y - 16 : Infinity);
        ctx.save();
        ctx.translate(ex, ey);
        ctx.rotate(a);
        ctx.fillStyle = ink;
        if (down) ctx.scale(1.5, 1.5);
        ctx.beginPath();
        ctx.moveTo(11, 0);
        ctx.lineTo(-5, -7);
        ctx.lineTo(-5, 7);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        ctx.font = `800 ${down ? 12 : 9}px ${MONO}`;
        ctx.textAlign = 'center';
        ctx.fillStyle = ink;
        ctx.fillText(name, ex - ca * (down ? 34 : 18), ey - sa * (down ? 24 : 18) + 3);
        ctx.textAlign = 'left';
        continue;
      }
      ctx.fillStyle = 'rgba(232,180,90,0.55)';
      ctx.fillRect(x - 0.5, y - 34, 1, 10);
      ctx.font = `800 9px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.fillStyle = down ? ink : p.slot === 0 ? 'rgba(233,228,213,0.75)' : 'rgba(232,180,90,0.9)';
      // clear of the ring round a fallen survivor
      ctx.fillText(name, x, y - (down ? 44 : 38));
      ctx.textAlign = 'left';
    }
  }

  /* ---------------- weapon ---------------- */

  /**
   * The weapon panel, drawn into whatever rect the layout hands it: the tag
   * bottom-right on a desktop, the wide low strip the touch layout reserves.
   */
  private weaponPanel(
    ctx: CanvasRenderingContext2D, p: PlayerState, r: { x: number; y: number; w: number; h: number }
  ): void {
    const slot = p.arsenal[p.cur];
    if (!slot) return;
    const def = WEAPONS[slot.id];
    const isMelee = !!def.melee;
    const cap = isMelee ? 0 : magSize(p, slot.id);
    const small = r.h < 60;
    const tight = r.h < 75;
    const { x, y, w, h } = r;
    const right = x + w;
    // the small strip: the count sits clear above the row of rounds
    const magY = small ? y + 31 : y + h - (tight ? 20 : 22);

    ctx.fillStyle = 'rgba(5,9,7,0.62)';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(232,180,90,0.5)';
    ctx.fillRect(x, y, w, 1);
    if (!small) ctx.fillRect(x, y, 1.5, h); // amber spine

    const labelX = x + (small ? 10 : 12);
    ctx.textAlign = 'left';
    ctx.font = `800 ${small ? 9 : 10}px ${MONO}`;
    ctx.fillStyle = AMBER;
    ctx.fillText(small ? def.short : def.name, labelX, y + 16);
    // what the switch button changes to: with two guns, a knife and throwables
    // it is not always obvious which comes next
    if (p.arsenal.length > 1) {
      const next = p.arsenal[(p.cur + 1) % p.arsenal.length];
      if (next) {
        ctx.textAlign = 'right';
        ctx.font = `700 8px ${MONO}`;
        ctx.fillStyle = 'rgba(214,216,200,0.5)';
        ctx.fillText(`NEXT ${WEAPONS[next.id].short}`, right - (small ? 8 : 10), y + 15);
        ctx.textAlign = 'left';
      }
    }

    if (isMelee) {
      ctx.textAlign = 'right';
      ctx.font = `800 ${small ? 20 : tight ? 28 : 34}px ${DISPLAY}`;
      ctx.fillStyle = INK;
      ctx.fillText('∞', right - (small ? 12 : 14), magY);
      if (!small) {
        ctx.font = `700 9px ${MONO}`;
        ctx.fillStyle = DIM;
        ctx.fillText('SILENT', right - 40, magY - 4);
      }
    } else {
      ctx.font = `700 8px ${MONO}`;
      ctx.fillStyle = 'rgba(214,216,200,0.42)';
      ctx.fillText('MAG ' + cap, labelX, y + 27);

      ctx.textAlign = 'right';
      ctx.font = `800 ${small ? 19 : tight ? 30 : 36}px ${DISPLAY}`;
      ctx.fillStyle = slot.mag === 0 ? '#d08a7a' : INK;
      ctx.fillText(String(slot.mag), right - (small ? 44 : 60), magY);
      ctx.font = `700 ${small ? 10 : tight ? 12 : 14}px ${MONO}`;
      ctx.fillStyle = DIM;
      ctx.fillText('/ ' + slot.reserve, right - (small ? 10 : 12), magY);

      // one pip per round, capped, along the bottom edge. Two paths for the
      // two brightnesses, not one call per pip: the same cells and colours.
      const pips = Math.min(cap, small ? 18 : 24);
      const pipPad = small ? 10 : 12;
      const step = (w - pipPad * 2) / pips;
      const lit = Math.round((slot.mag / cap) * pips);
      const pipY = y + h - (small ? 6.5 : 12);
      const pipW = Math.max(1.4, step - 1.3);
      const pipH = small ? 2.6 : 3;
      if (lit > 0) {
        ctx.fillStyle = 'rgba(232,180,90,0.85)';
        ctx.beginPath();
        for (let i = 0; i < lit; i++) ctx.rect(x + pipPad + i * step, pipY, pipW, pipH);
        ctx.fill();
      }
      if (lit < pips) {
        ctx.fillStyle = 'rgba(232,180,90,0.15)';
        ctx.beginPath();
        for (let i = lit; i < pips; i++) ctx.rect(x + pipPad + i * step, pipY, pipW, pipH);
        ctx.fill();
      }
    }

    if (p.reloading > 0) {
      const t = 1 - p.reloading / Math.max(0.001, p.reloadTotal);
      const ringX = right - (small ? 14 : 22);
      const ringY = y + (small ? 13 : 22);
      const ringR = small ? 7 : 10;
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = small ? 2 : 2.5;
      ctx.beginPath();
      ctx.arc(ringX, ringY, ringR, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = AMBER;
      ctx.beginPath();
      ctx.arc(ringX, ringY, ringR, -Math.PI / 2, -Math.PI / 2 + t * TAU);
      ctx.stroke();
    }
    ctx.textAlign = 'left';
  }

  private drawWeapon(ctx: CanvasRenderingContext2D, L: HudLayout, p: PlayerState): void {
    if (!p.arsenal[p.cur]) return;
    if (L.touch) {
      this.weaponPanel(ctx, p, L.touch.frame.strip);
      return;
    }

    const pad = L.compact ? 12 : 22;
    const panelW = L.compact ? 186 : 238;
    const panelH = L.compact ? 70 : 78;
    const right = L.w - pad;
    const y = L.h - pad - panelH;
    this.weaponPanel(ctx, p, { x: right - panelW, y, w: panelW, h: panelH });

    // weapon slots, laid out right to left above the panel
    let ix = right - 8;
    const iy = y - 19;
    ctx.textAlign = 'center';
    ctx.font = `700 8px ${MONO}`;
    for (let i = p.arsenal.length - 1; i >= 0; i--) {
      const wd = WEAPONS[p.arsenal[i].id];
      const tw = Math.max(26, this.measure(ctx, 'slot', wd.short) + 12);
      ix -= tw;
      const active = i === p.cur;
      ctx.fillStyle = active ? 'rgba(232,180,90,0.92)' : 'rgba(8,12,10,0.7)';
      ctx.fillRect(ix, iy, tw - 3, 14);
      ctx.fillStyle = active ? '#141208' : 'rgba(200,204,190,0.55)';
      ctx.fillText(wd.short, ix + (tw - 3) / 2, iy + 10);
      ix -= 3;
    }
  }

  /* ---------------- wave / clock ---------------- */

  private drawWave(ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState): void {
    // indoors there is no wave clock; the floor name owns the top of the screen
    if (st.hudPlace) return;
    const cx = L.w / 2;
    const y = L.compact ? 24 : 26;
    ctx.textAlign = 'center';
    ctx.font = `800 ${L.compact ? 13 : 15}px ${MONO}`;
    ctx.fillStyle = INK;
    if (this.waveN !== st.wave) {
      this.waveN = st.wave;
      this.waveLabel = 'WAVE ' + st.wave;
    }
    ctx.fillText(this.waveLabel, cx, y);
    const lw = this.measure(ctx, 'wave' + (L.compact ? 'c' : 'n'), this.waveLabel);

    // wave progress
    const pct = clamp(1 - st.waveT / st.waveDur, 0, 1);
    const barW = 132;
    this.bar(ctx, cx - barW / 2, y + 7, barW, 2, pct, AMBER, 'rgba(232,180,90,0.15)');

    // clock + phase: the run starts at noon and midnight is the deepest dark
    const phase = dayPhase(st.time);
    const hh = Math.floor(phase.hour);
    const mm = Math.floor((phase.hour - hh) * 60);
    const clock = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
    ctx.font = `700 9px ${MONO}`;
    ctx.fillStyle = 'rgba(200,206,190,0.7)';
    ctx.textAlign = 'left';
    ctx.fillText(clock, cx - lw / 2 - 52, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = phase.name === 'MIDNIGHT'
      ? 'rgba(214,150,128,0.95)'
      : phase.name === 'NIGHT' ? 'rgba(150,190,220,0.75)' : 'rgba(232,180,90,0.6)';
    ctx.fillText(phase.name, cx + lw / 2 + 52, y);

    if (st.modifierName) {
      const mod = WAVE_MODIFIERS[st.modifier];
      let text = this.modText.get(st.modifier);
      if (text === undefined) {
        text = mod.name + ' — ' + mod.desc.toUpperCase();
        this.modText.set(st.modifier, text);
      }
      ctx.textAlign = 'center';
      ctx.font = `700 8.5px ${MONO}`;
      ctx.fillStyle = 'rgba(196,85,62,0.85)';
      ctx.fillText(text, cx, y + 20);
    }

    // boss bar
    const boss = st.enemies.find((e) => e.boss);
    if (boss) {
      const bw = Math.min(420, L.w - 80);
      const by = L.h - (L.compact ? 92 : 104);
      ctx.fillStyle = 'rgba(6,9,7,0.7)';
      ctx.fillRect(L.w / 2 - bw / 2 - 2, by - 2, bw + 4, 12);
      this.bar(ctx, L.w / 2 - bw / 2, by, bw, 8, clamp(boss.hp / boss.maxHp, 0, 1), '#c4553e', 'rgba(196,85,62,0.14)');
      ctx.textAlign = 'center';
      ctx.font = `800 10px ${MONO}`;
      ctx.fillStyle = '#e8b9ad';
      ctx.fillText('ABOMINATION', L.w / 2, by - 7);
    }
  }

  /* ---------------- wall shop prompt ---------------- */

  private drawWallPrompts(ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState, me: PlayerState): void {
    if (!me.alive) return;
    const y = L.touch
      ? L.touch.frame.strip.y + L.touch.frame.strip.h + 16
      : L.h - (L.compact ? 142 : 64);
    // a gun on the floor with both slots full: the use button swaps
    const swap = floorSwapUnder(st, me);
    if (swap) {
      const out = swapTarget(me, swap.weapon);
      const action = L.touch ? 'TAP USE TO SWAP' : '[E] SWAP';
      this.promptBox(ctx, L, `${action} ${out ? WEAPONS[out.id].short : ''} FOR ${WEAPONS[swap.weapon].short}`, true, y);
      return;
    }
    const w = nearestWall(st, me);
    if (!w) return;
    this.wallPrompt(ctx, L, me, w, y);
  }

  private wallPrompt(
    ctx: CanvasRenderingContext2D, L: HudLayout,
    p: PlayerState, wall: WeaponWall, y: number
  ): void {
    const def = WEAPONS[wall.weapon];
    const can = p.cash >= wall.price;
    const action = L.touch ? 'TAP USE TO BUY' : '[E] BUY';
    const name = wall.stock === 'ammo' ? 'AMMO' : wall.stock === 'lure' ? 'NOISEMAKER' : def.short;
    // a third gun replaces one: say which
    const out = wall.stock ? null : swapTarget(p, wall.weapon);
    const drops = out ? ` · DROPS ${WEAPONS[out.id].short}` : '';
    const text = can
      ? `${action} ${name}  $${wall.price}${drops}`
      : `NEED $${wall.price} FOR ${name}`;
    this.promptBox(ctx, L, text, can, y);
  }

  private promptBox(ctx: CanvasRenderingContext2D, L: HudLayout, text: string, can: boolean, y: number): void {
    ctx.font = `800 10px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = this.measure(ctx, 'wall', text) + 24;
    ctx.fillStyle = 'rgba(6,10,8,0.82)';
    ctx.fillRect(L.w / 2 - w / 2, y - 12, w, 24);
    ctx.strokeStyle = can ? 'rgba(232,180,90,0.75)' : 'rgba(196,85,62,0.65)';
    ctx.lineWidth = 1;
    ctx.strokeRect(L.w / 2 - w / 2 + 0.5, y - 11.5, w - 1, 23);
    ctx.fillStyle = can ? AMBER : '#e89583';
    ctx.fillText(text, L.w / 2, y);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /* ---------------- performance readout ---------------- */

  private drawFps(ctx: CanvasRenderingContext2D, L: HudLayout, view: HudView): void {
    const x = (L.compact ? 14 : 24) + (L.touch ? L.touch.frame.left : 0);
    // above the vitals, not at the top: the start toast can cover the top row
    const y = L.touch ? L.touch.frame.vitalsY - 88 : L.h - (L.compact ? 102 : 112);
    const peak = view.peakMs > 25 && view.peakMs > view.frameMs * 1.35
      ? ` · PEAK ${Math.round(view.peakMs)}`
      : '';
    const text = `${Math.round(view.fps)} FPS · ${view.frameMs.toFixed(1)} MS${peak}`;
    ctx.font = `700 9px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const w = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(5,9,7,0.55)';
    ctx.fillRect(x - 5, y - 10, w + 10, 14);
    ctx.fillStyle = view.frameMs > 25 || view.peakMs > 50 ? '#e89583' : 'rgba(232,180,90,0.8)';
    ctx.fillText(text, x, y);
  }

  /* ---------------- crosshair ---------------- */

  private drawCrosshair(ctx: CanvasRenderingContext2D, L: HudLayout, p: PlayerState): void {
    const x = this.aimX;
    const y = this.aimY;
    if (x < 4 || y < 4 || x > L.w - 4 || y > L.h - 4) return;
    const slot = p.arsenal[p.cur];
    const def = slot ? WEAPONS[slot.id] : WEAPONS.pistol;
    const spread = def.melee ? 12 : 6 + def.spread * 150 + p.recoil * 1.4;
    ctx.save();
    ctx.strokeStyle = p.reloading > 0 ? 'rgba(232,180,90,0.45)' : 'rgba(236,240,224,0.8)';
    ctx.lineWidth = 1.4;
    // all four ticks go into one path, so they cost one stroke
    ctx.beginPath();
    ctx.moveTo(x + spread, y);
    ctx.lineTo(x + spread + 6, y);
    ctx.moveTo(x - spread, y);
    ctx.lineTo(x - spread - 6, y);
    ctx.moveTo(x, y + spread);
    ctx.lineTo(x, y + spread + 6);
    ctx.moveTo(x, y - spread);
    ctx.lineTo(x, y - spread - 6);
    ctx.stroke();
    ctx.fillStyle = 'rgba(236,240,224,0.9)';
    ctx.fillRect(x - 1, y - 1, 2, 2);
    if (this.hitMarker > 0) {
      ctx.strokeStyle = `rgba(255,214,140,${this.hitMarker})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + 5, y + 5);
      ctx.lineTo(x + 11, y + 11);
      ctx.moveTo(x - 5, y + 5);
      ctx.lineTo(x - 11, y + 11);
      ctx.moveTo(x + 5, y - 5);
      ctx.lineTo(x + 11, y - 11);
      ctx.moveTo(x - 5, y - 5);
      ctx.lineTo(x - 11, y - 11);
      ctx.stroke();
    }
    ctx.restore();
  }

  private mapDotLayer: HTMLCanvasElement | null = null;
  private mapDotT = -1;
  private mapDotKey = '';

  private drawMapDots(
    ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState, me: PlayerState,
    x: number, y: number, size: number, s: number
  ): void {
    const m = ctx.getTransform();
    const k = Math.max(0.5, Math.hypot(m.a, m.b));
    const px = Math.ceil((size + 8) * k);
    const key = `${px}|${size}|${L.hidden ? L.hidden.length : 0}`;
    if (!this.mapDotLayer) this.mapDotLayer = document.createElement('canvas');
    const layer = this.mapDotLayer;
    const stale = key !== this.mapDotKey || st.time < this.mapDotT || st.time - this.mapDotT >= MAP_DOT_PERIOD;
    if (stale) {
      if (layer.width !== px || layer.height !== px) {
        layer.width = px;
        layer.height = px;
      }
      const g = layer.getContext('2d');
      if (g) {
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, px, px);
        // the same drawing as before, shifted so the map's corner sits 4 px in
        g.setTransform(k, 0, 0, k, (4 - x) * k, (4 - y) * k);
        this.paintMapDots(g, L, st, me, x, y, s);
      }
      this.mapDotT = st.time;
      this.mapDotKey = key;
    }
    ctx.drawImage(layer, x - 4, y - 4, size + 8, size + 8);
  }

  private paintMapDots(
    ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState, me: PlayerState,
    x: number, y: number, s: number
  ): void {
    // supply caches: one colour, one fill
    ctx.fillStyle = 'rgba(232,180,90,0.45)';
    ctx.beginPath();
    for (const c of st.crates) {
      if (c.taken || hiddenAt(L.hidden, c.x, c.y, 6)) continue;
      ctx.rect(x + c.x * s - 1, y + c.y * s - 1, 2.4, 2.4);
    }
    ctx.fill();
    ctx.fillStyle = 'rgba(138,217,232,0.9)';
    ctx.beginPath();
    for (const w of st.weaponWalls) {
      if (w.sold || hiddenAt(L.hidden, w.x, w.y, 14)) continue;
      ctx.rect(x + w.x * s - 1.2, y + w.y * s - 1.2, 2.4, 2.4);
    }
    ctx.fill();
    // burning flares
    if (st.flares.length > 0) {
      ctx.fillStyle = 'rgba(255,120,60,0.9)';
      ctx.beginPath();
      for (const f of st.flares) {
        if (hiddenAt(L.hidden, f.x, f.y, 4)) continue;
        const fx = x + f.x * s;
        const fy = y + f.y * s;
        ctx.moveTo(fx + 2.2, fy);
        ctx.arc(fx, fy, 2.2, 0, TAU);
      }
      ctx.fill();
    }
    // enemies: collected per colour and size, then one fill for each of those
    const dots = this.mapDots;
    for (const d of dots) d.pts.length = 0;
    for (const e of st.enemies) {
      const dx = e.x - me.x;
      const dy = e.y - me.y;
      if (dx * dx + dy * dy > 2250000) continue;
      if (hiddenAt(L.hidden, e.x, e.y, e.r)) continue;
      const color = e.boss ? '#ff7a5a'
        : e.kind === 'ballbag' ? '#e0a45a'
        : e.kind === 'dog' ? '#d9a05a'
        : e.kind === 'skitter' ? '#ff8a64'
        : e.kind === 'screamer' ? '#e4a6d8' : 'rgba(196,85,62,0.85)';
      const r = e.boss ? 3.4 : e.kind === 'ballbag' ? 2.8
        : e.kind === 'dog' ? 1.3 : e.kind === 'skitter' ? 1.1 : 1.7;
      let dot = null;
      for (const d of dots) {
        if (d.r === r && d.color === color) { dot = d; break; }
      }
      if (!dot) {
        dot = { color, r, pts: [] };
        dots.push(dot);
      }
      dot.pts.push(x + e.x * s, y + e.y * s);
    }
    for (const d of dots) {
      const pts = d.pts;
      if (pts.length === 0) continue;
      ctx.fillStyle = d.color;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        ctx.moveTo(pts[i] + d.r, pts[i + 1]);
        ctx.arc(pts[i], pts[i + 1], d.r, 0, TAU);
      }
      ctx.fill();
    }
    // other survivors: followers always, holdouts once their gunfight is in earshot
    for (const sv of st.survivors ?? []) {
      if (!sv.alive) continue;
      const near = Math.hypot(sv.x - me.x, sv.y - me.y) < 1700;
      if (sv.leader < 0 && !near) continue;
      ctx.fillStyle = sv.leader >= 0 ? 'rgba(130,220,200,0.95)' : 'rgba(240,214,170,0.85)';
      ctx.beginPath();
      ctx.arc(x + sv.x * s, y + sv.y * s, 2, 0, TAU);
      ctx.fill();
    }
  }

  /* ---------------- minimap ---------------- */

  private drawMinimap(ctx: CanvasRenderingContext2D, L: HudLayout, st: SimState, world: World, me: PlayerState): void {
    const size = L.compact ? 92 : 148;
    const pad = L.compact ? 12 : 22;
    const x = L.w - size - pad - (L.touch ? L.touch.frame.right : 0);
    const y = pad + (L.touch ? L.touch.frame.top : 0);
    const s = size / world.w;

    ctx.save();
    /* The plate — background, roads, building footprints and the interior
       plan of every opened room — changes only when a room opens, the run
       changes or the layout changes. Bake it once and blit one image a
       frame: the old per-frame fill of ~200 rects cost ~1.7 ms on a phone. */
    const visible = L.visible;
    const vlen = visible ? visible.length : -1;
    let sameRooms = vlen === this.mapPlateRoomCount;
    if (sameRooms && visible) {
      for (let i = 0; i < visible.length; i++) {
        if (visible[i] !== this.mapPlateRooms[i]) { sameRooms = false; break; }
      }
    }
    const dpr = ctx.getTransform().a || 1;
    const plateKey = world.seed + '|' + x + '|' + y + '|' + size + '|' + dpr;
    let plate = this.mapPlate;
    if (!plate || plateKey !== this.mapPlateKey || !sameRooms) {
      plate = document.createElement('canvas');
      plate.width = Math.max(1, Math.round(size * dpr));
      plate.height = Math.max(1, Math.round(size * dpr));
      const g = plate.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, -x * dpr, -y * dpr);
      g.fillStyle = 'rgba(6,10,8,0.72)';
      g.fillRect(x, y, size, size);
      g.save();
      g.beginPath();
      g.rect(x, y, size, size);
      g.clip();
      // roads and buildings: one stroke per road, one fill per layer
      g.strokeStyle = 'rgba(120,126,112,0.18)';
      g.lineCap = 'round';
      g.lineJoin = 'round';
      if (world.roads?.length) {
        for (const r of world.roads) {
          g.lineWidth = Math.max(1, r.w * s);
          g.beginPath();
          g.moveTo(x + r.points[0].x * s, y + r.points[0].y * s);
          for (let i = 1; i < r.points.length; i++) {
            g.lineTo(x + r.points[i].x * s, y + r.points[i].y * s);
          }
          if (r.closed) g.closePath();
          g.stroke();
        }
      } else {
        g.fillStyle = 'rgba(120,126,112,0.18)';
        g.beginPath();
        for (const r of world.roadsV) g.rect(x + r.x * s, y, Math.max(1, r.w * s), size);
        for (const r of world.roadsH) g.rect(x, y + r.y * s, size, Math.max(1, r.h * s));
        g.fill();
      }
      g.fillStyle = 'rgba(150,158,140,0.22)';
      g.beginPath();
      for (const r of world.rects) {
        if (r.kind === 'fence') continue;
        // a closed room keeps only its building footprint: no inner walls or
        // furniture, and no room-sized block that would give the plan away
        if (r.kind !== 'building' && r.interior && visible &&
          !overlapsAny(visible, r)) continue;
        g.rect(x + r.x * s, y + r.y * s, Math.max(1, r.w * s), Math.max(1, r.h * s));
      }
      g.fill();
      g.restore();
      this.mapPlate = plate;
      this.mapPlateKey = plateKey;
      this.mapPlateRoomCount = vlen;
      this.mapPlateRooms = visible ? visible.slice() : [];
    }
    ctx.drawImage(plate, x, y, size, size);
    ctx.beginPath();
    ctx.rect(x, y, size, size);
    ctx.clip();
    /* Crates, racks, flares, zombies and other survivors change all the
       time but a 148 px map does not need them 60 times a second: draw them
       into their own layer ten times a second and blit it in between. */
    this.drawMapDots(ctx, L, st, me, x, y, size, s);
    // player
    ctx.fillStyle = '#e9e4d5';
    ctx.beginPath();
    ctx.arc(x + me.x * s, y + me.y * s, 2.6, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(233,228,213,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + me.x * s, y + me.y * s);
    ctx.lineTo(x + me.x * s + Math.cos(me.angle) * 8, y + me.y * s + Math.sin(me.angle) * 8);
    ctx.stroke();

    // scan sweep
    const sweep = (st.time * 0.28) % 1;
    const grad = ctx.createLinearGradient(x, y, x, y + size);
    grad.addColorStop(0, 'rgba(138,217,232,0)');
    grad.addColorStop(clamp(sweep, 0.01, 0.98), 'rgba(138,217,232,0)');
    grad.addColorStop(clamp(sweep + 0.12, 0.02, 1), 'rgba(138,217,232,0.10)');
    grad.addColorStop(1, 'rgba(138,217,232,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, size, size);
    ctx.restore();

    // frame
    ctx.strokeStyle = 'rgba(232,180,90,0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
    ctx.strokeStyle = 'rgba(232,180,90,0.7)';
    // all four corner brackets in one path: same marks, one stroke
    ctx.beginPath();
    for (const [cx, cy, dx, dy] of [
      [x, y, 1, 1], [x + size, y, -1, 1], [x, y + size, 1, -1], [x + size, y + size, -1, -1]
    ] as [number, number, number, number][]) {
      ctx.moveTo(cx + dx * 7, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * 7);
    }
    ctx.stroke();
    ctx.font = `700 8px ${MONO}`;
    ctx.fillStyle = 'rgba(232,180,90,0.5)';
    ctx.textAlign = 'left';
    ctx.fillText(world.hospital ? 'MERCY GENERAL ' + world.hospital.short : 'SECTOR 7', x + 4, y + size - 5);
  }

  /* ---------------- banner + feed ---------------- */

  private drawBanner(ctx: CanvasRenderingContext2D, L: HudLayout): void {
    if (this.banner <= 0) return;
    const t = this.banner;
    const a = t > 2.1 ? (2.6 - t) / 0.5 : Math.min(1, t / 0.7);
    ctx.save();
    ctx.globalAlpha = clamp(a, 0, 1);
    ctx.textAlign = 'center';
    // on a phone the vitals sit at the top-left, so the banner drops below them,
    // and a short screen gets a smaller banner so it clears the weapon readout
    const y = L.touch ? Math.max(L.h * 0.3, L.touch.frame.vitalsY + 50) : L.h * 0.3;
    ctx.font = `900 ${L.h < 420 ? 24 : L.compact ? 30 : 46}px ${DISPLAY}`;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillText(this.bannerText, L.w / 2 + 2, y + 2);
    ctx.fillStyle = INK;
    ctx.fillText(this.bannerText, L.w / 2, y);
    if (this.bannerSub) {
      ctx.font = `700 11px ${MONO}`;
      ctx.fillStyle = AMBER;
      ctx.fillText(this.bannerSub, L.w / 2, y + 20);
    }
    ctx.restore();
  }

  private drawKillFeed(ctx: CanvasRenderingContext2D, L: HudLayout): void {
    const x = L.w - (L.compact ? 14 : 24) - (L.touch ? L.touch.frame.right : 0);
    let y = L.touch ? L.touch.frame.feedY : L.h * 0.42;
    ctx.textAlign = 'right';
    for (const k of this.killFeed) {
      const a = clamp(k.life / 0.6, 0, 1);
      ctx.globalAlpha = a;
      ctx.font = `700 10px ${MONO}`;
      ctx.fillStyle = AMBER;
      ctx.fillText(k.text, x, y);
      y += 14;
    }
    ctx.globalAlpha = 1;
  }

  private drawHint(ctx: CanvasRenderingContext2D, L: HudLayout): void {
    // on a phone the sticks are drawn; a text banner would sit on top of them
    if (L.touch) return;
    const a = clamp(this.hint / 1.4, 0, 1);
    ctx.save();
    ctx.globalAlpha = a * 0.85;
    ctx.textAlign = 'center';
    ctx.font = `700 10px ${MONO}`;
    ctx.fillStyle = 'rgba(210,214,198,0.8)';
    const text = L.compact
      ? 'WASD MOVE · MOUSE AIM · SPACE DODGE · R RELOAD · G FLARE · T LURE · C MAKE'
      : 'WASD MOVE · MOUSE AIM · SHIFT SPRINT · SPACE DODGE · R RELOAD · G FLARE · T LURE · C MAKE · E MEDKIT/BUY · F LIGHT · Q KNIFE';
    ctx.fillText(text, L.w / 2, L.h - (L.compact ? 116 : 34));
    ctx.restore();
  }

  /* ---------------- primitives ---------------- */

  private bar(
    ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number,
    pct: number, color: string, bg: string
  ): void {
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w * clamp(pct, 0, 1), h);
    // a slight top highlight reads as glass
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(x, y, w * clamp(pct, 0, 1), Math.max(1, h * 0.3));
  }

  addKill(kind: string): void {
    this.killFeed.unshift({ text: '× ' + kind, life: 2.2 });
    if (this.killFeed.length > 5) this.killFeed.pop();
  }

  addCash(amount: number): void {
    this.killFeed.unshift({ text: '+$' + amount, life: 2.2 });
    if (this.killFeed.length > 5) this.killFeed.pop();
  }
}
