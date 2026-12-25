/* ============================================================
   phone — the parts of a phone the game has to look after:
   how often to draw, the buzz in your hand, a screen that must
   not go to sleep, full screen, and the notch.
   ============================================================ */

const FRAME_MS = 1000 / 60;
const WINDOW = 48;

/**
 * Decides which screen refreshes get a drawn frame, and steadies the clock.
 *
 * The game steps 60 times a second. A 120 Hz phone asks for twice that many
 * frames, and every second one would show almost the same picture for the full
 * price in heat and battery. The pacer draws every second refresh there. A
 * 90 Hz screen keeps every refresh: skipping would leave it at 45.
 */
export class FramePacer {
  /** draw one of every this many refreshes */
  divisor = 1;
  private iv = new Float32Array(WINDOW);
  private at = 0;
  private count = 0;
  private lastNow = 0;
  private tick = 0;
  /** time the snapped clock still owes the real one, in seconds */
  private debt = 0;

  /** Call once per refresh. False: this refresh is skipped. */
  shouldDraw(now: number): boolean {
    const gap = now - this.lastNow;
    this.lastNow = now;
    if (gap > 2 && gap < 100) {
      this.iv[this.at] = gap;
      this.at = (this.at + 1) % WINDOW;
      if (this.count < WINDOW) this.count++;
      if (this.count === WINDOW && this.at === 0) this.measure();
    }
    this.tick = (this.tick + 1) % this.divisor;
    return this.tick === 0;
  }

  /** The screen's own interval is the short end of what we see: slow frames
      only ever make a gap longer. */
  private measure(): void {
    const s = Array.from(this.iv).sort((a, b) => a - b);
    const refresh = s[WINDOW >> 2];
    this.divisor = Math.max(1, Math.floor(FRAME_MS / refresh + 0.15));
  }

  /**
   * Browser timestamps wobble by up to a millisecond. Fed raw into a fixed
   * 60 Hz step, that wobble makes some frames run no step and the next run two,
   * which the eye reads as a stutter. Snap a gap that is nearly a whole number
   * of steps to exactly that, and pay any real drift back a step at a time.
   */
  steady(dt: number): number {
    const k = Math.round(dt * 60);
    if (k < 1 || k > 3 || Math.abs(dt * 60 - k) > 0.15) return dt;
    let out = k / 60;
    this.debt += dt - out;
    if (this.debt > 1 / 60) {
      out += 1 / 60;
      this.debt -= 1 / 60;
    } else if (this.debt < -1 / 60 && k > 1) {
      out -= 1 / 60;
      this.debt += 1 / 60;
    } else if (this.debt < -1 / 60) {
      // one step owed back and only one to give: skip it once
      out = 0;
      this.debt += 1 / 60;
    }
    return out;
  }
}

/* ---------------- vibration ---------------- */

export type Buzz = 'tap' | 'shotgun' | 'hurt' | 'blast' | 'boss' | 'level' | 'death';

/** Patterns in ms (on, off, on ...) and how much each one matters. */
const BUZZ: Record<Buzz, { p: number | number[]; rank: number; hold: number }> = {
  tap: { p: 8, rank: 0, hold: 40 },
  shotgun: { p: 16, rank: 1, hold: 90 },
  hurt: { p: 34, rank: 2, hold: 140 },
  level: { p: [14, 50, 22], rank: 2, hold: 160 },
  blast: { p: 55, rank: 3, hold: 160 },
  boss: { p: [60, 70, 60, 70, 140], rank: 4, hold: 500 },
  death: { p: [80, 60, 220], rank: 5, hold: 600 }
};

/** Android phones buzz. iPhones have no vibration for web pages: a no-op. */
export class Haptics {
  enabled = true;
  private until = 0;
  private rank = -1;

  play(kind: Buzz, now = performance.now()): boolean {
    if (!this.enabled || typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
    const b = BUZZ[kind];
    // a new buzz replaces the running one, so a small one must not cut a big one
    if (now < this.until && b.rank <= this.rank) return false;
    this.until = now + b.hold;
    this.rank = b.rank;
    try {
      return navigator.vibrate(b.p);
    } catch {
      return false;
    }
  }
}

/* ---------------- a screen that stays on ---------------- */

/** Holds the screen awake while `want` is true. The browser drops the lock
    whenever the page hides, so it is asked for again on return. */
export class KeepAwake {
  private lock: WakeLockSentinel | null = null;
  private want = false;
  private asking = false;

  constructor() {
    document.addEventListener('visibilitychange', () => void this.sync());
  }

  set(on: boolean): void {
    if (this.want === on) return;
    this.want = on;
    void this.sync();
  }

  get held(): boolean {
    return this.lock !== null;
  }

  private async sync(): Promise<void> {
    if (!this.want) {
      const l = this.lock;
      this.lock = null;
      l?.release().catch(() => { /* already gone */ });
      return;
    }
    if (this.lock || this.asking || document.hidden || !('wakeLock' in navigator)) return;
    this.asking = true;
    try {
      const l = await navigator.wakeLock.request('screen');
      l.addEventListener('release', () => {
        if (this.lock === l) this.lock = null;
      });
      if (this.want) this.lock = l;
      else l.release().catch(() => { /* already gone */ });
    } catch {
      /* low battery or not allowed: the game still runs */
    } finally {
      this.asking = false;
    }
  }
}

/* ---------------- full screen, sideways ---------------- */

/** Android browsers only; must run inside a tap. An installed app is already
    full screen, and an iPhone has no full screen for web pages. */
export function goFullscreen(): void {
  const el = document.documentElement;
  if (document.fullscreenElement || typeof el.requestFullscreen !== 'function') return;
  if (window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches) return;
  el.requestFullscreen({ navigationUI: 'hide' }).then(() => {
    const o = screen.orientation as ScreenOrientation & { lock?: (k: string) => Promise<void> };
    return o?.lock?.('landscape');
  }).catch(() => { /* refused: play in the page as before */ });
}

/* ---------------- the notch ---------------- */

export interface Insets { l: number; r: number; t: number; b: number }

let probe: HTMLElement | null = null;

/** Safe-area insets in CSS pixels: how far a notch, a camera hole or the home
    bar reaches into the screen. The canvas has to ask; CSS cannot tell it. */
export function safeInsets(): Insets {
  if (!probe) {
    probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;' +
      'padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
    document.body.appendChild(probe);
  }
  const s = getComputedStyle(probe);
  const px = (v: string): number => Math.min(80, Math.max(0, parseFloat(v) || 0));
  return { l: px(s.paddingLeft), r: px(s.paddingRight), t: px(s.paddingTop), b: px(s.paddingBottom) };
}
