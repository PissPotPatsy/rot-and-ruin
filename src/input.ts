import { PRESS, clamp, emptyInput, type InputState } from './core';
import { safeInsets, type Insets } from './phone';

/* ============================================================
   input — one local player on mouse and keys, or touch on a phone.
   A second local player uses a gamepad or the keys on the right of
   the keyboard. A two-phone guest uses the same layout for player two.

   One layout function sizes every touch circle and ring, and one
   aim function turns whichever device was used last into an angle.
   ============================================================ */

export interface TouchStick {
  active: boolean;
  id: number;
  /** where the thumb went down, in CSS pixels */
  ox: number;
  oy: number;
  /** where the thumb is now */
  x: number;
  y: number;
  /** clamped offset from the origin, each in [-1,1] */
  dx: number;
  dy: number;
  /** resting place and ring radius, so the HUD draws what the input laid out */
  hx: number;
  hy: number;
  r: number;
  /** the frame moved under a live thumb: drop the old origin on the next move */
  reanchor: boolean;
}

export interface TouchButton {
  id: string;
  x: number;
  y: number;
  r: number;
  label: string;
  /** when it was last pressed (performance.now), for the press flash */
  at?: number;
}

export interface TouchFrame {
  /** the weapon readout, in CSS pixels */
  strip: { x: number; y: number; w: number; h: number };
  /** top of the vitals block */
  vitalsY: number;
  /** top of the partner chip */
  mateY: number;
  /** clear of the notch: extra room at the left, right and top edges */
  left: number;
  right: number;
  top: number;
  /** where the kill feed starts, under the radar */
  feedY: number;
}

export interface TouchUI {
  enabled: boolean;
  move: TouchStick;
  aim: TouchStick;
  buttons: TouchButton[];
  /** where the HUD puts its touch readouts, so input and HUD cannot drift apart */
  frame: TouchFrame;
}

/** Keys whose browser default would scroll or tab away from the game. */
const SWALLOW_KEYS = new Set(['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'space', 'tab']);

/** Stick dead zones and the drag length that counts as a full push. */
const MOVE_DEAD = 0.16;
const AIM_DEAD = 0.18;
const SPRINT_PUSH = 0.92;
const STICK_RANGE = 58;

const emptyStick = (): TouchStick => ({
  active: false, id: -1, ox: 0, oy: 0, x: 0, y: 0, dx: 0, dy: 0,
  hx: 0, hy: 0, r: 0, reanchor: false
});

const TOUCH_ACTION: Record<string, number> = {
  medkit: PRESS.medkit,
  light: PRESS.flash,
  flare: PRESS.flare,
  lure: PRESS.lure,
  craft: PRESS.craft,
  dodge: PRESS.dodge,
  reload: PRESS.reload,
  melee: PRESS.melee,
  swap: PRESS.cycle
};

/**
 * Place every touch control and every touch readout for a viewport. Mutates in
 * place so a finger that is already down keeps its stick across a rotation or a
 * resize. Sizes key off the short side, so a landscape phone gets thumb-sized
 * controls instead of desktop-sized ones.
 */
const NO_INSET: Insets = { l: 0, r: 0, t: 0, b: 0 };
/** the radar's box on a small screen, from the HUD */
const RADAR = 92;
const EDGE = 12;

function layoutTouch(t: TouchUI, vw: number, vh: number, inset: Insets = NO_INSET): TouchUI {
  const short = Math.min(vw, vh);
  const sr = clamp(short * 0.085, 30, 46);
  // the stick's name sits under its ring; the home bar needs its own room
  const sy = vh - sr - 22 - Math.max(0, inset.b - 8);
  // the pad lives in the band between the radar above and the thumb rest below,
  // and shrinks to fit when a landscape phone leaves it very little room
  const padBottom = Math.min(vh - 84, sy - sr - 8);
  const r = clamp(Math.min(short * 0.057, (padBottom - 112 - inset.t) / 4.3), 18, 32);
  const gap = r * 2.3;
  const right = vw - r - EDGE - inset.r;
  const bottom = padBottom - r;
  const padTop = bottom - gap - r;
  // pause and the flashlight sit beside the radar on a sideways phone, where a
  // thumb reaches them but never brushes them; upright, the wave clock is there,
  // so they go under it
  const sr2 = 17;
  const wide = vw >= 620;
  const sideX = wide ? vw - inset.r - EDGE - RADAR - 14 - sr2 : vw - inset.r - EDGE - sr2;
  const sideY = wide ? inset.t + EDGE + sr2 : inset.t + EDGE + RADAR + 12 + sr2;
  const step = sr2 * 2 + 12;
  t.buttons = [
    { id: 'medkit', x: right, y: bottom, r, label: 'HEAL' },
    { id: 'dodge', x: right - gap, y: bottom, r, label: 'DODGE' },
    { id: 'reload', x: right - gap * 2, y: bottom, r, label: 'RELOAD' },
    { id: 'melee', x: right - gap * 0.5, y: bottom - gap, r, label: 'MELEE' },
    { id: 'swap', x: right - gap * 1.5, y: bottom - gap, r, label: 'SWAP' },
    { id: 'flare', x: right - gap * 2.5, y: bottom - gap, r, label: 'FLARE' },
    { id: 'lure', x: right - gap * 3, y: bottom, r, label: 'LURE' },
    { id: 'craft', x: right - gap * 3.5, y: bottom - gap, r, label: 'MAKE' },
    { id: 'pause', x: sideX, y: sideY, r: sr2, label: '' },
    { id: 'light', x: wide ? sideX : sideX - step, y: wide ? sideY + step : sideY, r: sr2, label: '' }
  ];
  Object.assign(t.move, { hx: sr + 22 + inset.l, hy: sy, r: sr });
  Object.assign(t.aim, { hx: vw - sr - 22 - inset.r, hy: sy, r: sr });
  for (const s of [t.move, t.aim]) {
    if (!s.active) continue;
    // a rotation moves the whole frame under the thumb: stop steering until it moves
    s.ox = s.x;
    s.oy = s.y;
    s.dx = 0;
    s.dy = 0;
    s.reanchor = true;
  }
  // the readout sits left of the pad and above the thumbs; 160 is the highest it
  // may go before it would cross the vitals
  const stripW = Math.round(clamp(vw * 0.46, 132, 214));
  // upright there is no room beside the pad: the readout moves up over it
  const beside = 12 + inset.l + stripW < right - gap * 3.5 - r - 6;
  const stripY = Math.max(beside ? padTop : padTop - 52, 160 + inset.t);
  t.frame = {
    strip: { x: 12 + inset.l, y: stripY, w: stripW, h: 42 },
    vitalsY: 134 + inset.t,
    mateY: clamp(sy - sr - 46, stripY + 58, vh - 60),
    left: inset.l,
    right: inset.r,
    top: inset.t,
    feedY: inset.t + EDGE + RADAR + (wide ? 18 : 18 + step)
  };
  return t;
}

export function makeTouchUI(vw: number, vh: number, inset?: Insets): TouchUI {
  return layoutTouch({
    enabled: false, move: emptyStick(), aim: emptyStick(), buttons: [],
    frame: { strip: { x: 0, y: 0, w: 0, h: 0 }, vitalsY: 0, mateY: 0, left: 0, right: 0, top: 0, feedY: 0 }
  }, vw, vh, inset);
}

export class Input {
  keys = new Set<string>();
  mouse = { x: 0, y: 0, down: false };
  touch: TouchUI = makeTouchUI(window.innerWidth, window.innerHeight);
  /** True only during a two-player run on this device: P2 keys and pad sit out solo. */
  partner = false;
  private presses1 = 0;
  private presses2 = 0;
  private p2angle = -Math.PI / 2;
  private padPrev: boolean[] = [];
  /** A dialog owns the keyboard. Game keys must not queue behind it. */
  private modal = false;
  private vw = 800;
  private vh = 600;
  /** canvas box origin, measured on resize only: pointermove can fire 200x a
      second, and a layout read on every one of them is pure waste */
  private originX = 0;
  private originY = 0;
  onPause: (() => void) | null = null;
  onAnyInput: (() => void) | null = null;
  /** a touch button was pressed: the game answers with a tick in the hand */
  onButton: (() => void) | null = null;
  private wheel = 0;
  /** pointers currently down, so a stick whose pointer vanished can be freed */
  private down = new Set<number>();

  constructor(private canvas: HTMLCanvasElement) {
    this.touch.enabled = window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(pointer: fine)').matches;
    // with the cursor parked at the middle of the screen the first shot aims
    // where the player is looking instead of at the top-left corner
    this.mouse.x = window.innerWidth / 2;
    this.mouse.y = window.innerHeight / 2;
    this.measure();
    this.bind();
  }

  private measure(): void {
    const r = this.canvas.getBoundingClientRect();
    this.originX = r.left;
    this.originY = r.top;
  }

  resize(vw: number, vh: number): void {
    this.vw = vw;
    this.vh = vh;
    this.measure();
    layoutTouch(this.touch, vw, vh, safeInsets());
  }

  /**
   * Tell the input whether this run has a partner on this device. Only the run
   * knows that, and inferring it from a stray player-two key used to hand
   * player one's arrows to a player who was not in the game.
   */
  setPartner(on: boolean): void {
    if (this.partner === on) return;
    this.partner = on;
    this.padPrev = [];
    if (!on) this.p2angle = -Math.PI / 2;
  }

  /**
   * A run is starting. Player two only exists in co-op, and any press queued
   * while an overlay held the screen must not fire into the fresh run — a
   * flashlight press on the death screen used to spawn the next run lit. A pad
   * button already held counts as down, not as a fresh press either.
   */
  beginRun(partner: boolean): void {
    this.setPartner(partner);
    this.consumePresses();
    const pad = this.gamepad();
    this.padPrev = pad ? pad.buttons.map((b) => b.pressed) : [];
  }

  /**
   * Drop the presses the simulation has just consumed. They are events, not
   * held keys, so a frame that runs no step must leave them queued for the next
   * one instead of swallowing the input.
   */
  consumePresses(): void {
    this.presses1 = 0;
    this.presses2 = 0;
  }

  /** A dialog owns the keyboard. Ignore game keys and drop input that would fire on resume. */
  setModal(on: boolean): void {
    if (this.modal === on) return;
    this.modal = on;
    this.keys.clear();
    this.mouse.down = false;
    this.releaseSticks();
    this.presses1 = 0;
    this.presses2 = 0;
    if (on) {
      this.padPrev = [];
    } else {
      // A button held during the dialog is already down, not a fresh press.
      const pad = this.gamepad();
      this.padPrev = pad ? pad.buttons.map((b) => b.pressed) : [];
    }
  }

  private keyAction(e: KeyboardEvent, down: boolean): void {
    if (this.modal) {
      if (down) this.onAnyInput?.();
      return;
    }
    const k = e.key.toLowerCase();
    if (down) {
      this.onAnyInput?.();
      if (!e.repeat) {
        if (k === 'escape') {
          this.onPause?.();
          return;
        }
        if (k === ' ' || k === 'spacebar') this.presses1 |= PRESS.dodge;
        if (k === 'r') this.presses1 |= PRESS.reload;
        if (k === 'q') this.presses1 |= PRESS.melee;
        if (k === 'e') this.presses1 |= PRESS.medkit;
        if (k === 'f') this.presses1 |= PRESS.flash;
        if (k === 'g') this.presses1 |= PRESS.flare;
        if (k === 't') this.presses1 |= PRESS.lure;
        if (k === 'c') this.presses1 |= PRESS.craft;
        if (k === 'tab') {
          e.preventDefault();
          this.presses1 |= PRESS.cycle;
        }
        const digit = parseInt(k, 10);
        if (digit >= 1 && digit <= 7) this.presses1 |= PRESS.slot1 << (digit - 1);
        // player two only exists in a two-player run, so these keys sit out solo
        if (this.partner) {
          if (k === '.') this.presses2 |= PRESS.dodge;
          if (k === ',') this.presses2 |= PRESS.reload;
          if (k === 'm') this.presses2 |= PRESS.medkit;
          if (k === 'n') this.presses2 |= PRESS.melee;
          if (k === 'p') this.presses2 |= PRESS.flash;
        }
      }
      this.keys.add(k);
      if (SWALLOW_KEYS.has(k)) e.preventDefault();
    } else {
      this.keys.delete(k);
    }
  }

  private bind(): void {
    window.addEventListener('keydown', (e) => this.keyAction(e, true));
    window.addEventListener('keyup', (e) => this.keyAction(e, false));
    // a missed pointerup would otherwise leave a stick held down and the player
    // walking into the horde on their own
    const release = (): void => {
      this.keys.clear();
      this.mouse.down = false;
      this.releaseSticks();
      // a press queued before a blur or a hidden phone must not fire on return
      this.presses1 = 0;
      this.presses2 = 0;
    };
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) release();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const q = this.localPoint(e);
      this.mouse.x = q.x;
      this.mouse.y = q.y;
      // hybrid laptops: moving the mouse hands the aim back, but never while a
      // thumb is on a stick
      if (e.pointerType === 'mouse' && !this.touch.move.active && !this.touch.aim.active) {
        this.touch.enabled = false;
      }
      this.handleTouchMove(e, q);
    });
    this.canvas.addEventListener('pointerdown', (e) => {
      this.onAnyInput?.();
      this.down.add(e.pointerId);
      this.releaseSticks(true);
      const q = this.localPoint(e);
      this.mouse.x = q.x;
      this.mouse.y = q.y;
      // hybrid laptops: whichever device was pressed last owns the aim
      if (e.pointerType === 'touch') this.touch.enabled = true;
      else if (e.pointerType === 'mouse') this.touch.enabled = false;
      if (e.pointerType === 'touch') this.handleTouchDown(e, q);
      else if (e.button === 0) this.mouse.down = true;
    });
    window.addEventListener('pointerup', (e) => {
      this.down.delete(e.pointerId);
      if (e.pointerType === 'touch') this.handleTouchUp(e);
      else if (e.button === 0) this.mouse.down = false;
    });
    window.addEventListener('pointercancel', (e) => {
      this.down.delete(e.pointerId);
      if (e.pointerType === 'touch') this.handleTouchUp(e);
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.wheel += e.deltaY;
      if (Math.abs(this.wheel) > 40) {
        this.presses1 |= PRESS.cycle;
        this.wheel = 0;
      }
    }, { passive: false });
  }

  /** Canvas-local point, from the box measured at the last resize. */
  private localPoint(e: PointerEvent): { x: number; y: number } {
    return { x: e.clientX - this.originX, y: e.clientY - this.originY };
  }

  private stickFor(id: number): TouchStick | null {
    if (this.touch.move.id === id) return this.touch.move;
    if (this.touch.aim.id === id) return this.touch.aim;
    return null;
  }

  private releaseStick(s: TouchStick, onlyLost: boolean): void {
    if (!s.active) return;
    if (onlyLost && this.down.has(s.id)) return;
    s.active = false;
    s.id = -1;
    s.dx = 0;
    s.dy = 0;
    s.reanchor = false;
  }

  /** Free both sticks. `onlyLost` spares one whose pointer is still down. */
  private releaseSticks(onlyLost = false): void {
    this.releaseStick(this.touch.move, onlyLost);
    this.releaseStick(this.touch.aim, onlyLost);
  }

  private handleTouchDown(e: PointerEvent, q: { x: number; y: number }): void {
    // the pads can overlap by a few pixels at the smallest sizes: take the nearest
    let hit: TouchButton | null = null;
    let hitD = Infinity;
    for (const b of this.touch.buttons) {
      const d = Math.hypot(q.x - b.x, q.y - b.y);
      // the small corner buttons still get a thumb-sized target
      if (d < Math.max(b.r * 1.3, 24) && d < hitD) {
        hitD = d;
        hit = b;
      }
    }
    if (hit) {
      hit.at = performance.now();
      this.onButton?.();
      if (hit.id === 'pause') {
        this.onPause?.();
        return;
      }
      const bit = TOUCH_ACTION[hit.id];
      if (bit) this.presses1 |= bit;
      return;
    }
    const stick = q.x > this.vw * 0.5 ? this.touch.aim : this.touch.move;
    if (stick.active) return;
    stick.active = true;
    stick.id = e.pointerId;
    stick.ox = q.x;
    stick.oy = q.y;
    stick.x = q.x;
    stick.y = q.y;
    stick.dx = 0;
    stick.dy = 0;
  }

  private handleTouchMove(e: PointerEvent, q: { x: number; y: number }): void {
    const stick = this.stickFor(e.pointerId);
    if (!stick) return;
    stick.x = q.x;
    stick.y = q.y;
    if (stick.reanchor) {
      // the layout changed under this thumb: grip again where it is now
      stick.reanchor = false;
      stick.ox = q.x;
      stick.oy = q.y;
    }
    stick.dx = clamp((q.x - stick.ox) / STICK_RANGE, -1, 1);
    stick.dy = clamp((q.y - stick.oy) / STICK_RANGE, -1, 1);
  }

  private handleTouchUp(e: PointerEvent): void {
    const stick = this.stickFor(e.pointerId);
    if (!stick) return;
    stick.active = false;
    stick.id = -1;
    stick.dx = 0;
    stick.dy = 0;
  }

  /** Set once a page that embeds the game refuses controllers. */
  private padsBlocked = false;

  private gamepad(): Gamepad | null {
    if (this.padsBlocked || !navigator.getGamepads) return null;
    let pads: (Gamepad | null)[];
    try {
      pads = navigator.getGamepads();
    } catch {
      // A chat or file preview can forbid controllers, and asking then throws.
      // The answer cannot change while the page is open, so ask once.
      this.padsBlocked = true;
      return null;
    }
    for (const p of pads) {
      if (p && p.connected && p.mapping === 'standard') return p;
    }
    for (const p of pads) {
      if (p && p.connected) return p;
    }
    return null;
  }

  /**
   * The local player's aim for this frame, in world radians. The right thumb decides
   * on a touch screen and the cursor decides on a mouse. Releasing the aim
   * stick keeps the last angle instead of snapping at a stale cursor.
   */
  aim(px: number, py: number, camX: number, camY: number, zoom: number, last: number): number {
    if (!this.touch.enabled) {
      const w = this.pointerWorld(camX, camY, zoom);
      return Math.atan2(w.y - py, w.x - px);
    }
    const a = this.touch.aim;
    if (a.active && Math.hypot(a.dx, a.dy) > AIM_DEAD) return Math.atan2(a.dy, a.dx);
    // no thumb on the aim stick: look where you run, so running into the
    // horde fights it (auto-attack fires at what you face)
    const m = this.touch.move;
    if (m.active && Math.hypot(m.dx, m.dy) > MOVE_DEAD) return Math.atan2(m.dy, m.dx);
    return last;
  }

  /** With auto-attack on, the touch aim stick only turns you; it never fires. */
  aimOnly = true;
  /** Set each frame by the game: the weapon in hand is a grenade. */
  holdingThrown = false;
  private aimWasPushed = false;
  private throwPolls = 0;

  /** Build this frame's input for player one. */
  poll(): InputState {
    const k = this.keys;
    const p1 = emptyInput();
    p1.presses = this.presses1;
    // a thumb is not a mouse, so the sim may help it find the target
    p1.assist = this.touch.enabled;

    let mx = 0;
    let my = 0;
    // arrows are player two's aim keys in co-op, so player one keeps WASD
    if (k.has('w') || (!this.partner && k.has('arrowup'))) my -= 1;
    if (k.has('s') || (!this.partner && k.has('arrowdown'))) my += 1;
    if (k.has('a') || (!this.partner && k.has('arrowleft'))) mx -= 1;
    if (k.has('d') || (!this.partner && k.has('arrowright'))) mx += 1;

    const move = this.touch.move;
    const push = this.touch.enabled && move.active ? Math.hypot(move.dx, move.dy) : 0;
    if (push > MOVE_DEAD) {
      mx += move.dx;
      my += move.dy;
    }
    p1.mx = clamp(mx, -1, 1);
    p1.my = clamp(my, -1, 1);
    p1.sprint = k.has('shift') || push > SPRINT_PUSH;
    p1.fire = this.mouse.down;
    if (this.touch.enabled) {
      const pushed = this.touch.aim.active && Math.hypot(this.touch.aim.dx, this.touch.aim.dy) > AIM_DEAD;
      if (!this.aimOnly) {
        // auto-attack off: the right stick is the trigger, as before
        p1.fire = pushed;
      } else if (this.holdingThrown && this.aimWasPushed && !pushed) {
        // a grenade is never thrown on its own: letting go of the stick throws
        // it where the stick last pointed. The trigger stays down for a few
        // polls, so a frame that runs no sim step cannot swallow the throw;
        // the grenade's own cooldown keeps it to one.
        this.throwPolls = 4;
      }
      if (this.throwPolls > 0) {
        this.throwPolls--;
        p1.fire = true;
      }
      this.aimWasPushed = pushed;
    }
    return p1;
  }

  /**
   * Build player two's input for this frame on this device. Returns null in a
   * solo run, so a stray pad cannot move a survivor who is not in the game.
   */
  pollPartner(): InputState | null {
    if (!this.partner) return null;
    const k = this.keys;
    const pad = this.gamepad();
    const p2 = emptyInput(this.p2angle);
    p2.presses = this.presses2;
    if (!pad) {
      if (k.has('j')) p2.mx -= 1;
      if (k.has('l')) p2.mx += 1;
      if (k.has('i')) p2.my -= 1;
      if (k.has('k')) p2.my += 1;
      let ax = 0;
      let ay = 0;
      if (k.has('arrowleft')) ax -= 1;
      if (k.has('arrowright')) ax += 1;
      if (k.has('arrowup')) ay -= 1;
      if (k.has('arrowdown')) ay += 1;
      if (ax !== 0 || ay !== 0) this.p2angle = Math.atan2(ay, ax);
      p2.aim = this.p2angle;
      p2.fire = k.has('/');
      p2.sprint = k.has('shift');
    } else {
      p2.assist = true;
      const ax = pad.axes[0] ?? 0;
      const ay = pad.axes[1] ?? 0;
      if (Math.hypot(ax, ay) > 0.18) {
        p2.mx = ax;
        p2.my = ay;
      }
      const rx = pad.axes[2] ?? 0;
      const ry = pad.axes[3] ?? 0;
      if (Math.hypot(rx, ry) > 0.22) this.p2angle = Math.atan2(ry, rx);
      // right stick idle: face the way the left stick runs
      else if (Math.hypot(ax, ay) > 0.18) this.p2angle = Math.atan2(ay, ax);
      p2.aim = this.p2angle;
      const b = pad.buttons;
      const pressed = (i: number): boolean => !!b[i] && b[i].pressed;
      p2.fire = pressed(7) || pressed(6);
      p2.sprint = pressed(10) || Math.hypot(ax, ay) > 0.94;
      const edge = (i: number, bit: number): void => {
        // keep the edge in the persistent mask: a frame that runs no sim
        // step must not swallow it before the next step can read it
        if (pressed(i) && !this.padPrev[i]) this.presses2 |= bit;
        this.padPrev[i] = pressed(i);
      };
      edge(0, PRESS.dodge);
      edge(2, PRESS.reload);
      edge(3, PRESS.medkit);
      edge(1, PRESS.melee);
      edge(4, PRESS.flash);
      edge(5, PRESS.cycle);
      // the new edges joined the persistent mask above, so this frame must
      // return the updated mask, not the one read before the edges ran
      p2.presses = this.presses2;
    }
    return p2;
  }

  /** The cursor in world space, for the crosshair. */
  pointerWorld(camX: number, camY: number, zoom: number): { x: number; y: number } {
    return {
      x: camX + (this.mouse.x - this.vw / 2) / zoom,
      y: camY + (this.mouse.y - this.vh / 2) / zoom
    };
  }
}
