import type { Settings } from '../core';

/* ============================================================
   automatic quality fallback

   Dense night hordes cost more than the frame budget on some
   machines. This watches the real frame interval and steps the
   renderer down in three stages. It steps back up after the dense
   night clears, not while it is still on screen. It never changes
   the simulation or the enemy cap.
   ============================================================ */

export type Quality = Settings['quality'];

/** One row per fallback stage: render scale and full-detail rig budget. */
export const STAGES = [
  { scale: 1, detail: 35 },
  { scale: 0.85, detail: 20 },
  { scale: 0.7, detail: 10 }
] as const;

/** A dense night horde is the only place the fallback is allowed to start. */
export const DENSE_NIGHT_ENEMIES = 100;
const NIGHT_LEVEL = 0.5;

const SLOW_MS = 22;       // below ~45 fps
const FAST_MS = 17;       // above ~59 fps
const SLOW_HOLD = 1.0;    // seconds of slow frames before a step down
const FAST_HOLD = 2.5;    // seconds of fast frames before a step up
const STEP_HOLD = 0.8;    // do not change again immediately
const FRAME_WINDOW = 45;  // frames in the rolling average (~0.75 s at 60 fps)

const ORDER: Quality[] = ['low', 'med', 'high'];

export class QualityFallback {
  /** 0 = full quality, 2 = strongest fallback. */
  stage = 0;
  /** windowed frame interval, exposed for the debug readout */
  avgMs = 1000 / 60;

  private slowT = 0;
  private fastT = 0;
  private holdT = 0;
  private frames = new Float32Array(FRAME_WINDOW);
  private frameAt = 0;
  private frameCount = 0;
  private sumMs = 0;

  reset(): void {
    this.stage = 0;
    this.avgMs = 1000 / 60;
    this.slowT = 0;
    this.fastT = 0;
    this.holdT = 0;
    this.frameAt = 0;
    this.frameCount = 0;
    this.sumMs = 0;
  }

  /** Feed one rendered frame. Returns the new stage. */
  update(dt: number, night: number, enemies: number): number {
    if (!(dt > 0) || !isFinite(dt)) return this.stage;
    const ms = Math.min(120, dt * 1000);
    // the mean over the window follows sustained drag and still counts the
    // occasional long frame that an exponential average would hide
    // a rolling sum: the old code added 45 numbers on every frame
    if (this.frameCount === FRAME_WINDOW) this.sumMs -= this.frames[this.frameAt];
    this.frames[this.frameAt] = ms;
    this.frameAt = (this.frameAt + 1) % FRAME_WINDOW;
    if (this.frameCount < FRAME_WINDOW) this.frameCount++;
    this.sumMs += ms;
    this.avgMs = this.sumMs / this.frameCount;

    if (this.holdT > 0) {
      this.holdT -= dt;
      this.slowT = 0;
      this.fastT = 0;
      return this.stage;
    }

    const denseNight = night >= NIGHT_LEVEL && enemies >= DENSE_NIGHT_ENEMIES;
    if (denseNight && this.avgMs > SLOW_MS) this.slowT += dt;
    else this.slowT = 0;

    if (this.stage < STAGES.length - 1 && this.slowT >= SLOW_HOLD) {
      this.stage++;
      this.slowT = 0;
      this.fastT = 0;
      this.holdT = STEP_HOLD;
      return this.stage;
    }

    // do not climb back into the slow stage while the same dense night is
    // still on screen: that would trade frames for quality in a loop
    if (this.stage > 0 && !denseNight && this.avgMs < FAST_MS) this.fastT += dt;
    else this.fastT = 0;

    if (this.stage > 0 && this.fastT >= FAST_HOLD) {
      this.stage--;
      this.slowT = 0;
      this.fastT = 0;
      this.holdT = STEP_HOLD;
    }
    return this.stage;
  }

  /** Paint quality for this stage, capped by the player's setting. */
  quality(ceiling: Quality): Quality {
    return ORDER[Math.max(0, ORDER.indexOf(ceiling) - this.stage)];
  }
}
