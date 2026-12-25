import type { Settings } from '../core';

/* ============================================================
   automatic quality fallback

   Dense night hordes cost more than the frame budget on some
   machines. This watches the real frame interval and steps the
   renderer down in three stages. It steps back up after the dense
   night clears, not while it is still on screen. It never changes
   the simulation or the enemy cap.

   A phone may be slow anywhere, not only in a dense night, so there
   it may step down on any sustained drag. That step is a trial: a
   phone held at 30 fps by its battery saver gains nothing from a
   blurrier picture, so the step is undone when it does not help.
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

const PHONE_HOLD = 2;     // seconds of slow frames before a phone steps down
const TRIAL = 2.6;        // seconds a phone step gets to prove itself
const TRIAL_GAIN = 0.92;  // it must cut the frame time to this share
const LOCK = 120;         // seconds to leave a phone alone after a failed trial
const RELAPSE = 20;       // slowing down again this soon doubles the climb wait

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
  /** a phone step on trial: the frame time before it and the time left */
  private trialMs = 0;
  private trialT = 0;
  private lockT = 0;
  /** how much longer than FAST_HOLD the next climb waits, and time since one */
  private patience = 1;
  private sinceClimb = Infinity;

  reset(): void {
    this.stage = 0;
    this.avgMs = 1000 / 60;
    this.slowT = 0;
    this.fastT = 0;
    this.holdT = 0;
    this.frameAt = 0;
    this.frameCount = 0;
    this.sumMs = 0;
    this.trialMs = 0;
    this.trialT = 0;
    this.lockT = 0;
    this.patience = 1;
    this.sinceClimb = Infinity;
  }

  /** Feed one rendered frame. Returns the new stage. */
  update(dt: number, night: number, enemies: number, phone = false): number {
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

    this.sinceClimb += dt;
    this.lockT = Math.max(0, this.lockT - dt);
    if (this.trialT > 0) {
      this.trialT -= dt;
      if (this.trialT <= 0 && this.avgMs > this.trialMs * TRIAL_GAIN) {
        // the picture got softer and nothing got faster: give it back
        this.stage = Math.max(0, this.stage - 1);
        this.lockT = LOCK;
        this.holdT = STEP_HOLD;
        this.slowT = 0;
        this.fastT = 0;
        return this.stage;
      }
    }

    if (this.holdT > 0) {
      this.holdT -= dt;
      this.slowT = 0;
      this.fastT = 0;
      return this.stage;
    }

    const denseNight = night >= NIGHT_LEVEL && enemies >= DENSE_NIGHT_ENEMIES;
    const onTrial = phone && !denseNight;
    const may = denseNight || (phone && this.lockT <= 0 && this.trialT <= 0);
    if (may && this.avgMs > SLOW_MS) this.slowT += dt;
    else this.slowT = 0;

    if (this.stage < STAGES.length - 1 && this.slowT >= (onTrial ? PHONE_HOLD : SLOW_HOLD)) {
      this.stage++;
      if (onTrial) {
        this.trialMs = this.avgMs;
        this.trialT = TRIAL;
        if (this.sinceClimb < RELAPSE) this.patience = Math.min(24, this.patience * 2);
      }
      this.slowT = 0;
      this.fastT = 0;
      this.holdT = STEP_HOLD;
      return this.stage;
    }

    // do not climb back into the slow stage while the same dense night is
    // still on screen: that would trade frames for quality in a loop
    if (this.stage > 0 && !denseNight && this.avgMs < FAST_MS) this.fastT += dt;
    else this.fastT = 0;

    if (this.stage > 0 && this.fastT >= FAST_HOLD * this.patience) {
      this.stage--;
      this.sinceClimb = 0;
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
