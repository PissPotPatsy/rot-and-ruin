import { TAU, clamp, hash2 } from '../core';
import { ENEMIES, FEED_CHEW_RATE, FEED_ENTER, TURN_RISE, WEAPONS } from '../sim/config';
import type { EnemyState, PlayerState } from '../sim/types';
import { enemyAIState, type EnemyAIState } from '../sim/lifecycle';

/* ============================================================
   actors — hand-built rigs rather than sprites. Legs step, arms
   reach, heads track, and each horror has its own silhouette.
   ============================================================ */

const SKIN = '#b98f6b';
const SKIN_DARK = '#8a6549';
const JACKET = '#55684a';
const JACKET_DARK = '#2d3724';
const JEANS = '#2b3138';

/* The still parts of a humanoid rig — torso, belly, head and skull — keep one
   shape for every enemy of the same bulk. Cache them as Path2D and paint each
   with one call instead of beginPath, ellipse, paint. Same geometry, same
   pixels, half the calls for those four shapes. */
interface RigPaths {
  torso: Path2D;
  belly: Path2D;
  head: Path2D;
  skull: Path2D;
}
const RIG_PATHS = new Map<number, RigPaths>();

function rigPaths(bulk: number): RigPaths {
  const key = Math.round(bulk * 100);
  const hit = RIG_PATHS.get(key);
  if (hit) return hit;
  const ell = (x: number, y: number, rx: number, ry: number): Path2D => {
    const p = new Path2D();
    p.ellipse(x, y, rx, ry, 0, 0, TAU);
    return p;
  };
  const made: RigPaths = {
    torso: ell(0, 0, 10 * bulk, 8.4 * bulk),
    belly: ell(-3.4, 0, 7 * bulk, 7.6 * bulk),
    head: ell(7.4, 0, 5.2, 4.8),
    skull: ell(8.8, 0, 2.4, 3.4)
  };
  RIG_PATHS.set(key, made);
  return made;
}

/** A ground shadow from scalars: the paint path makes no per-actor object. */
function shadowAt(
  ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, a: number
): void {
  ctx.fillStyle = `rgba(0,0,0,${a})`;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

function shadow(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, a = 0.42): void {
  shadowAt(ctx, x + 2, y + 4, rx, ry, a);
}

/* ---------------- player ---------------- */

/** A survivor on the ground: face down, one arm still reaching. */
function drawDowned(ctx: CanvasRenderingContext2D, p: PlayerState, time: number): void {
  const reach = Math.sin(time * 1.7) * 1.6;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.angle);
  ctx.fillStyle = 'rgba(70,10,8,0.62)';
  ctx.beginPath();
  ctx.ellipse(-3, 2, 25, 17, 0.2, 0, TAU);
  ctx.fill();
  ctx.scale(1.16, 1.16);
  ctx.lineCap = 'round';
  // legs trail behind, one bent
  ctx.strokeStyle = JEANS;
  ctx.lineWidth = 6.4;
  ctx.beginPath();
  ctx.moveTo(-8, -3.4);
  ctx.lineTo(-22, -5.4);
  ctx.moveTo(-8, 3.6);
  ctx.lineTo(-15, 9);
  ctx.lineTo(-21, 6);
  ctx.stroke();
  ctx.strokeStyle = '#16181a';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-23, -5.5);
  ctx.lineTo(-25, -5.7);
  ctx.moveTo(-22, 5.6);
  ctx.lineTo(-24, 4.8);
  ctx.stroke();
  // the arm that reaches, and the one pinned under
  ctx.strokeStyle = JACKET;
  ctx.lineWidth = 4.8;
  ctx.beginPath();
  ctx.moveTo(4, -6.5);
  ctx.lineTo(13, -9.5);
  ctx.lineTo(20 + reach, -8);
  ctx.moveTo(3, 7);
  ctx.lineTo(8, 11.5);
  ctx.stroke();
  ctx.fillStyle = SKIN;
  ctx.beginPath();
  ctx.arc(22 + reach, -7.8, 2.6, 0, TAU);
  ctx.arc(9.4, 12.4, 2.4, 0, TAU);
  ctx.fill();
  // back and pack
  ctx.fillStyle = JACKET;
  ctx.beginPath();
  ctx.ellipse(-1.5, 0, 12, 8.8, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(9,11,8,0.65)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.fillStyle = '#2f3626';
  ctx.beginPath();
  ctx.ellipse(-4, 0.6, 7, 6, 0, 0, TAU);
  ctx.fill();
  // head, turned to one side
  ctx.fillStyle = SKIN_DARK;
  ctx.beginPath();
  ctx.ellipse(12.4, 1.6, 5.8, 5.4, 0, 0, TAU);
  ctx.fill();
  // a mop of dark hair is all that shows from above
  ctx.fillStyle = '#2a211a';
  ctx.beginPath();
  ctx.ellipse(11.4, 1, 5.2, 5, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
}

export function drawPlayer(ctx: CanvasRenderingContext2D, p: PlayerState, time: number): void {
  if (!p.alive) {
    drawDowned(ctx, p, time);
    return;
  }
  const flick = p.invuln > 0 && p.invuln > 0.06 && Math.floor(time * 22) % 2 === 0;
  shadow(ctx, p.x, p.y, 15, 9, 0.45);

  if (p.dodgeT > 0) {
    for (let i = 1; i <= 3; i++) {
      ctx.fillStyle = `rgba(150,180,160,${0.10 / i})`;
      ctx.beginPath();
      ctx.ellipse(p.x - Math.cos(p.dodgeDir) * 14 * i, p.y - Math.sin(p.dodgeDir) * 14 * i, 12, 10, p.dodgeDir, 0, TAU);
      ctx.fill();
    }
  }

  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.angle);
  ctx.scale(1.16, 1.16);
  if (flick) ctx.globalAlpha = 0.72;

  const step = Math.sin(p.walkPhase * 2.2);
  const step2 = Math.cos(p.walkPhase * 2.2);
  const moving = Math.min(1, Math.hypot(p.vx, p.vy) / 120);
  const bob = Math.sin(p.walkPhase * 4.4) * 1.1 * moving;
  const recoil = p.recoil * 0.5;

  // backpack
  ctx.fillStyle = '#20251c';
  ctx.beginPath();
  ctx.ellipse(-9 - recoil * 0.4, 0, 8, 7.4, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#2f3626';
  ctx.beginPath();
  ctx.ellipse(-8 - recoil * 0.4, 0, 5.4, 5.2, 0, 0, TAU);
  ctx.fill();

  // legs
  for (const s of [-1, 1]) {
    const swing = step * s * 4.2 * moving;
    ctx.fillStyle = s > 0 ? JEANS : '#232830';
    ctx.beginPath();
    ctx.ellipse(-4 + swing, s * 5, 8, 4.4, swing * 0.02, 0, TAU);
    ctx.fill();
    // boot
    ctx.fillStyle = '#16181a';
    ctx.beginPath();
    ctx.ellipse(-9 + swing, s * 5, 3.6, 3.4, 0, 0, TAU);
    ctx.fill();
  }

  // torso
  ctx.fillStyle = JACKET;
  ctx.beginPath();
  ctx.ellipse(-1, 0, 11, 9.6 + bob * 0.04, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = JACKET_DARK;
  ctx.beginPath();
  ctx.ellipse(-4, 0, 7, 8.6, 0, 0, TAU);
  ctx.fill();
  // jacket highlight
  ctx.fillStyle = 'rgba(150,180,140,0.18)';
  ctx.beginPath();
  ctx.ellipse(1, -4.4, 7.4, 2.6, -0.3, 0, TAU);
  ctx.fill();
  // shoulder plate + outline
  ctx.strokeStyle = 'rgba(9,11,8,0.65)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.ellipse(-1, 0, 11, 9.6 + bob * 0.04, 0, 0, TAU);
  ctx.stroke();
  ctx.fillStyle = 'rgba(198,222,176,0.16)';
  ctx.beginPath();
  ctx.ellipse(2, -5.2, 6.6, 2.2, -0.35, 0, TAU);
  ctx.fill();
  // harness
  ctx.strokeStyle = 'rgba(20,24,18,0.9)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-6, -7);
  ctx.lineTo(3, 2);
  ctx.moveTo(-6, 7);
  ctx.lineTo(3, -2);
  ctx.stroke();

  // arms
  const armSwing = step2 * 1.6 * moving;
  ctx.strokeStyle = JACKET;
  ctx.lineWidth = 4.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(4, -6.5);
  ctx.lineTo(11 + recoil, -4 + armSwing * 0.3);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(4, 6.5);
  ctx.lineTo(10 + recoil, 3.4 - armSwing * 0.3);
  ctx.stroke();
  // hands
  ctx.fillStyle = SKIN;
  ctx.beginPath();
  ctx.arc(11.5 + recoil, -3.6, 2.5, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(10.5 + recoil, 3.2, 2.4, 0, TAU);
  ctx.fill();

  // head
  ctx.fillStyle = SKIN_DARK;
  ctx.beginPath();
  ctx.ellipse(4.4, 0, 6.2, 5.8, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = SKIN;
  ctx.beginPath();
  ctx.ellipse(5, -0.4, 5.4, 5.1, 0, 0, TAU);
  ctx.fill();
  // beanie
  ctx.fillStyle = '#2c3530';
  ctx.beginPath();
  ctx.ellipse(3.6, 0, 5.5, 5.2, 0, Math.PI * 0.62, Math.PI * 1.38);
  ctx.fill();
  ctx.fillStyle = '#3a453d';
  ctx.beginPath();
  ctx.ellipse(2.6, 0, 2.6, 5.1, 0, Math.PI * 0.55, Math.PI * 1.45);
  ctx.fill();
  // rim light from the moon
  ctx.strokeStyle = 'rgba(190,210,200,0.32)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(5, -0.4, 5.2, -2.5, -0.7);
  ctx.stroke();

  // weapon
  drawWeapon(ctx, p, recoil);

  // melee sweep
  if (p.meleeT > 0) {
    const t = 1 - p.meleeT / 0.22;
    ctx.strokeStyle = `rgba(220,236,222,${0.55 * (1 - t)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, 32, -0.85 + t * 1.5, -0.35 + t * 1.5);
    ctx.stroke();
    ctx.strokeStyle = `rgba(255,255,255,${0.25 * (1 - t)})`;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(0, 0, 30, -0.75 + t * 1.5, -0.45 + t * 1.5);
    ctx.stroke();
  }

  // muzzle flash
  if (p.muzzle > 0) {
    const slot = p.arsenal[p.cur];
    const def = slot ? WEAPONS[slot.id] : WEAPONS.pistol;
    const len = 20 + def.shake * 1.6;
    const a = p.muzzle / 0.05;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `rgba(255,206,128,${0.55 * a})`;
    ctx.beginPath();
    ctx.moveTo(18, 0);
    ctx.lineTo(18 + len, -5 - def.shake * 0.8);
    ctx.lineTo(18 + len * 1.35, 0);
    ctx.lineTo(18 + len, 5 + def.shake * 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = `rgba(255,240,200,${0.8 * a})`;
    ctx.beginPath();
    ctx.arc(19, 0, 4 + def.shake * 0.4, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}

function drawWeapon(ctx: CanvasRenderingContext2D, p: PlayerState, recoil: number): void {
  const slot = p.arsenal[p.cur];
  if (!slot) return;
  const def = WEAPONS[slot.id];
  const x = 12 + recoil;
  ctx.save();
  ctx.translate(x, 0);
  if (def.melee) {
    ctx.strokeStyle = '#cfd6c8';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(0, -1.6);
    ctx.lineTo(15, -1.6);
    ctx.stroke();
    ctx.strokeStyle = '#4a3524';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(-4, -1.6);
    ctx.lineTo(1, -1.6);
    ctx.stroke();
    ctx.fillStyle = 'rgba(240,250,240,0.5)';
    ctx.fillRect(8, -2.4, 7, 1.2);
  } else if (def.thrown === 'molotov') {
    // a bottle by the neck, rag smouldering
    ctx.fillStyle = '#3f6a44';
    ctx.beginPath();
    ctx.ellipse(1, -1, 5.5, 3.2, 0, 0, TAU);
    ctx.fill();
    ctx.fillRect(5, -2.4, 4, 2.6);
    ctx.fillStyle = 'rgba(255,170,70,0.85)';
    ctx.beginPath();
    ctx.arc(10, -1.2, 1.8, 0, TAU);
    ctx.fill();
  } else if (def.thrown) {
    ctx.fillStyle = def.thrown === 'frag' ? '#6c5a32' : '#7d867c';
    ctx.beginPath();
    ctx.arc(1, -2, 4.4, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#3a3a30';
    ctx.fillRect(-1, -6, 3, 3);
    ctx.strokeStyle = 'rgba(230,220,180,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(1, -2, 4.4, 0, TAU);
    ctx.stroke();
  } else if (slot.id === 'shotgun') {
    ctx.fillStyle = '#3a2a1c';
    ctx.fillRect(-6, -1.6, 10, 5.2);
    ctx.fillStyle = '#4a4a48';
    ctx.fillRect(2, -2.2, 18, 4.4);
    ctx.fillStyle = '#2a2a28';
    ctx.fillRect(2, 0.4, 14, 3.2);
    ctx.fillStyle = '#6a6a66';
    ctx.fillRect(18, -1.4, 4, 2.8);
  } else if (slot.id === 'rifle') {
    ctx.fillStyle = '#2f3a3a';
    ctx.fillRect(-7, -1.8, 12, 5);
    ctx.fillStyle = '#3f4c4c';
    ctx.fillRect(3, -1.6, 24, 3.2);
    ctx.fillStyle = '#222c2c';
    ctx.fillRect(24, -1.2, 7, 2.4);
    ctx.fillStyle = '#2a3434';
    ctx.fillRect(6, 1.4, 5, 5);
    ctx.fillStyle = '#8ad9e8';
    ctx.fillRect(9, -4.4, 4, 2);
  } else if (slot.id === 'smg') {
    ctx.fillStyle = '#33302a';
    ctx.fillRect(-6, -1.6, 9, 5);
    ctx.fillStyle = '#454440';
    ctx.fillRect(2, -1.8, 15, 3.6);
    ctx.fillStyle = '#2a2a26';
    ctx.fillRect(5, 1.4, 4, 7);
    ctx.fillStyle = '#5a5852';
    ctx.fillRect(16, -1.2, 3, 2.4);
  } else {
    ctx.fillStyle = '#33312c';
    ctx.fillRect(-5, -1.6, 8, 4.6);
    ctx.fillStyle = '#4a4842';
    ctx.fillRect(2, -1.6, 13, 3.2);
    ctx.fillStyle = '#242420';
    ctx.fillRect(6, 1.4, 3.4, 5.6);
  }
  ctx.restore();
}

/* ---------------- the horde ---------------- */

/** One local-space ellipse of the common enemy rig. */
interface RigEllipse {
  x: number;
  y: number;
  rx: number;
  ry: number;
}

/** One local-space arm: the reach and the lunge-sway endpoint. */
interface RigArm {
  x1: number;
  y1: number;
  x2: number;
  /** straight endpoint used by the far layer */
  y2: number;
  /** lunging endpoint used by the detailed rig */
  detailY2: number;
}

/** The local-to-world size unit of every enemy rig. */
const RIG_UNIT = 12.2;
const ARM_DROP = 6.4;

/** The local unit of each clawed rig: its draw and its cull bound share it. */
const SKITTER_UNIT = 6;
const DOG_UNIT = 12;
const BABY_UNIT = 7;
/** The pad past the far tip that covers antialias; each derive adds its stroke
 * or claw cap separately where it applies. */
const RIG_CULL_PAD = 2.5;
/**
 * The far paw or claw tip of each clawed rig, in its local draw units. The
 * draw and the cull reach read these same numbers, so moving a tip cannot
 * outgrow its bound without the draw changing too. The pixel check still
 * measures the result, so a new shape beyond the tip fails the suite.
 */
const SKITTER_TIP_X = 12.5;
const SKITTER_TIP_Y = 10.2;
const SKITTER_SWING = 2.8;
const SKITTER_TWITCH = 0.25;
const SKITTER_SWING_Y = 0.3;
const SKITTER_STROKE = 1.7;
const SKITTER_REACH = Math.hypot(
  SKITTER_TIP_X + SKITTER_SWING + SKITTER_TWITCH,
  SKITTER_TIP_Y + (SKITTER_SWING + SKITTER_TWITCH) * SKITTER_SWING_Y
) + SKITTER_STROKE / 2 + RIG_CULL_PAD;

const DOG_LUNGE_PAW_X = 17;
const DOG_LUNGE_PAW_Y = 5.2;
const DOG_LUNGE_SWING = 0.8;
const DOG_CLAW_X = 4.4;
const DOG_CLAW_TOP = -0.8;
const DOG_CLAW_STEP = 1.1;
const DOG_CLAW_TIP_Y = DOG_CLAW_TOP + 2 * DOG_CLAW_STEP;
const DOG_REACH = Math.hypot(
  DOG_LUNGE_PAW_X + DOG_LUNGE_SWING + DOG_CLAW_X,
  DOG_LUNGE_PAW_Y + DOG_CLAW_TIP_Y
) + RIG_CULL_PAD;

const BABY_LUNGE_TIP_X = 12;
const BABY_LUNGE_TIP_Y = 4.2;
const BABY_SWING_BASE = 0.7;
const BABY_SWING_RUN = 2.2;
const BABY_CLAW_R = 0.8;
const BABY_STROKE = 1.5;
const BABY_REACH = Math.hypot(
  BABY_LUNGE_TIP_X + BABY_SWING_BASE + BABY_SWING_RUN,
  BABY_LUNGE_TIP_Y
) + Math.max(BABY_CLAW_R, BABY_STROKE / 2) + RIG_CULL_PAD;

/** The wind-up ring's maximum radius and stroke, shared by paint and cull. */
const WINDUP_MAX = 36;
const WINDUP_STROKE = 2.4;
const FAR_RING_REACH = WINDUP_MAX + WINDUP_STROKE / 2 + 2;
const NEAR_RING_REACH = WINDUP_MAX + WINDUP_STROKE / 2 + 0.3;
/** The ball bag hurt bar and ring, shared by its paint and its cull bound. */
const BALLBAG_BAR_W = 2.1;
const BALLBAG_BAR_LIFT = 14;
const BALLBAG_RING_R = 1.4;
/** The old actor-loop floor, kept so the LOD set and count do not change. */
const ACTOR_ACQUIRE_FLOOR = 90;

/** The visual frame a living actor is in. All living ai codes have a frame;
    death leaves the actor and is drawn as a remain. */
export function enemyVisualState(z: EnemyState): EnemyAIState {
  return enemyAIState(z.ai) ?? 'wander';
}

/** 0 at the start of the rise, 1 once the turned actor is on its feet. */
function turnProgress(z: EnemyState): number {
  return clamp(1 - z.aiT / TURN_RISE, 0, 1);
}

/** State-specific paint that must exist for feed, turn and detect. The base
    rig covers the locomotion states; these three need their own readable pose. */
function drawStateFrame(ctx: CanvasRenderingContext2D, z: EnemyState, state: EnemyAIState): void {
  if (state === 'feed') {
    // a broken ring and a wet crescent under the jaws: the body is being
    // opened, not merely guarded. The r+5 ring stays for the lifecycle audit.
    const fx = z.x + Math.cos(z.angle) * z.r * 0.85;
    const fy = z.y + Math.sin(z.angle) * z.r * 0.85;
    ctx.fillStyle = 'rgba(84,12,9,0.46)';
    ctx.beginPath();
    ctx.ellipse(fx, fy, z.r * 0.7, z.r * 0.4, z.angle, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(190,60,45,0.34)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(z.x, z.y, z.r + 5, i * (TAU / 3) + 0.25, i * (TAU / 3) + 1.05);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(150,32,24,0.55)';
    for (let i = 0; i < 4; i++) {
      const a = z.angle + (i - 1.5) * 0.42;
      ctx.beginPath();
      ctx.arc(z.x + Math.cos(a) * (z.r + 4), z.y + Math.sin(a) * (z.r + 4), 1.2 + i * 0.25, 0, TAU);
      ctx.fill();
    }
    // The first bite throws spatter; it fades as the jaw settles into the chew.
    const enter = clamp(z.aiT / FEED_ENTER, 0, 1);
    if (enter > 0) {
      ctx.fillStyle = `rgba(178,42,32,${0.55 * enter})`;
      for (let i = 0; i < 7; i++) {
        const a = z.angle + (i - 3) * 0.5;
        const rr = z.r + 6 + (1 - enter) * 9 + (i % 3) * 3;
        ctx.beginPath();
        ctx.arc(z.x + Math.cos(a) * rr, z.y + Math.sin(a) * rr, 1.4 + (i % 3) * 0.6, 0, TAU);
        ctx.fill();
      }
      ctx.strokeStyle = `rgba(198,66,48,${0.4 * enter})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(z.x, z.y, z.r + 3, z.angle - 1.1, z.angle + 1.1);
      ctx.stroke();
    }
  } else if (state === 'turn') {
    const rise = turnProgress(z);
    const eased = rise * rise * (3 - 2 * rise);
    // The body left behind stays on the floor and fades as the actor stands.
    ctx.save();
    ctx.translate(z.x, z.y);
    ctx.rotate(z.angle);
    ctx.globalAlpha = (1 - eased) * 0.8;
    ctx.fillStyle = 'rgba(28,24,22,0.62)';
    ctx.beginPath();
    ctx.ellipse(-z.r * 0.25, 0, z.r * 1.45, z.r * 0.78, 0.1, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(136,108,92,0.55)';
    ctx.lineWidth = Math.max(2, z.r * 0.16);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-z.r * 0.4, -z.r * 0.4);
    ctx.lineTo(-z.r * 1.05, -z.r * 0.8);
    ctx.moveTo(-z.r * 0.25, z.r * 0.45);
    ctx.lineTo(-z.r * 0.9, z.r * 0.85);
    ctx.stroke();
    ctx.restore();
    // Primary ring stays at r+8: the lifecycle audit reads this radius.
    ctx.strokeStyle = `rgba(235,120,90,${0.5 + (1 - eased) * 0.15})`;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(z.x, z.y, z.r + 8, 0, TAU);
    ctx.stroke();
    // A wake ring and flecks move outward as the push-up finishes.
    ctx.strokeStyle = `rgba(236,156,112,${0.35 * (1 - eased)})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(z.x, z.y, z.r + 9 + eased * 7, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = `rgba(232,196,156,${0.55 * (1 - eased)})`;
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i - 2) * 0.55;
      const rr = z.r + 10 + eased * 14;
      ctx.beginPath();
      ctx.arc(z.x + Math.cos(a) * rr, z.y + Math.sin(a) * rr, 1.4 * (1 - eased) + 0.6, 0, TAU);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.moveTo(z.x, z.y - z.r - 10);
    ctx.lineTo(z.x, z.y - z.r - 2 - eased * 4);
    ctx.stroke();
  } else if (state === 'detect') {
    ctx.strokeStyle = 'rgba(245,220,130,0.42)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(z.x, z.y, z.r + 4, -0.8, 0.8);
    ctx.stroke();
  }
}

function rigScale(z: EnemyState): number {
  return z.r / RIG_UNIT;
}

/**
 * The farthest a rig can paint from its center, in world px, plus a 2 px
 * antialias pad. The clawed kinds scale their whole rig by z.r / unit and
 * their reach comes from the same far-tip constants their draw uses. The ball
 * bag paints in world px; when hurt, the far points are the corners of its hurt
 * bar, not the wind-up ring. The far horde also
 * draws a generic wind-up ring unscaled, so the default covers that too. Every
 * kind also has the world-space buff ring (r + 8, 2 px stroke); at a small r
 * that ring is farther than the scaled limbs.
 */
export function rigReach(z: EnemyState): number {
  const buff = z.r + 11;
  switch (z.kind) {
    case 'skitter':
      return Math.max(SKITTER_REACH * z.r / SKITTER_UNIT, buff);
    case 'dog':
      return Math.max(DOG_REACH * z.r / DOG_UNIT, buff);
    case 'baby':
      return Math.max(BABY_REACH * z.r / BABY_UNIT, buff);
    case 'ballbag':
      return Math.max(
        z.r * BALLBAG_RING_R + WINDUP_STROKE / 2,
        Math.hypot(z.r * BALLBAG_BAR_W / 2, z.r + BALLBAG_BAR_LIFT),
        buff - 2
      ) + 2;
    default:
      // the near rig draws the ring at its local max, scaled; the far horde
      // draws it at the same max in world px. Cover both plus stroke and AA.
      return Math.max(NEAR_RING_REACH * rigScale(z) + 2, FAR_RING_REACH);
  }
}

/**
 * The actor loop's admission pad. It keeps the old 90 px floor, but a rig whose
 * reach plus camera shake is larger must still be admitted; paints() then
 * culls it at the same reach.
 */
export function actorAcquirePad(z: EnemyState, shake = 0): number {
  return Math.max(ACTOR_ACQUIRE_FLOOR, rigReach(z) + shake);
}

/** The four view bounds the renderer culls against. */
export interface ViewRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The real actor-buffer admission test, shared with the renderer. */
export function enemyAcquired(v: ViewRect, z: EnemyState, shake = 0): boolean {
  const pad = actorAcquirePad(z, shake);
  return z.x + pad > v.x0 && z.x - pad < v.x1 && z.y + pad > v.y0 && z.y - pad < v.y1;
}

/** The real paint cull, shared with the renderer. */
export function enemyPaints(
  z: EnemyState, camX: number, camY: number, halfW: number, halfH: number, shake = 0
): boolean {
  const pad = rigReach(z) + shake;
  return Math.abs(z.x - camX) <= halfW + pad && Math.abs(z.y - camY) <= halfH + pad;
}

/** One enemy's local-to-world transform, shared by every far-layer shape. */
interface RigFrame {
  s: number;
  c: number;
  sn: number;
}

/**
 * The one source of enemy body geometry. The detailed rig and the batched far
 * layer both read these same local shapes; only the paint passes differ.
 */
interface EnemyRig {
  frame: RigFrame;
  bulk: number;
  alpha: number;
  reach: number;
  legs: [RigEllipse, RigEllipse];
  torso: RigEllipse;
  belly: RigEllipse;
  head: RigEllipse;
  skull: RigEllipse;
  eyes: [RigEllipse, RigEllipse];
  arms: [RigArm, RigArm];
  armWidth: number;
  outlineWidth: number;
  /** first-bite lunge, 1 at the latch then 0; drives the body and head shifts */
  enter: number;
  /** jaw cycle, -1..1; the chew pose */
  chew: number;
  /** torso and head offsets into the meal */
  bodyShift: number;
  headShiftX: number;
  headShiftY: number;
}

const OUTLINE_COLOR = 'rgba(9,8,7,0.55)';
const ARM_WIDTH = 4.3;
const OUTLINE_WIDTH = 1.7;

function enemyRig(z: EnemyState): EnemyRig {
  const visual = enemyVisualState(z);
  const feed = visual === 'feed';
  const turning = visual === 'turn';
  const rise = turning ? turnProgress(z) : 1;
  const ease = rise * rise * (3 - 2 * rise);
  // The turn rig crouches at 74% and grows to full size as it pushes up.
  const frame = {
    s: rigScale(z) * (turning ? 0.74 + 0.26 * ease : 1),
    c: Math.cos(z.angle), sn: Math.sin(z.angle)
  };
  const enter = feed ? clamp(z.aiT / FEED_ENTER, 0, 1) : 0;
  const chew = feed ? Math.sin(z.bob * FEED_CHEW_RATE) : 0;
  const step = feed ? chew * 1.2 : Math.sin(z.bob * 3.1) * 3.4;
  const step2 = Math.cos(z.bob * 3.1) * 3.4;
  const moving = feed || turning ? 0 : Math.min(1, Math.hypot(z.vx, z.vy) / 60);
  const bulk = z.kind === 'brute' ? 1.18 : z.kind === 'bloater' ? 1.26
    : z.boss ? 1.3 : z.kind === 'runner' ? 0.86 : z.kind === 'stalker' ? 0.84 : 1;
  const reach = visual === 'windup' ? 1.35 : turning ? 0.82 + 0.18 * ease : 1;
  // one base drop for both paint passes; each side flips it with one multiply
  const armDrop = ARM_DROP * bulk;

  const leg = (side: number): RigEllipse => ({
    // feeding braces the legs back while the body drops onto the meal
    x: feed ? -7.8 + step * side + enter * 1.4 : -6 + step * side * moving,
    y: side * (feed ? 5.2 : 4.4),
    rx: 6.4 * bulk,
    ry: feed ? 3 : 3.4
  });
  const arm = (side: number): RigArm => {
    const sway = step2 * side * 0.7 * moving;
    return {
      x1: feed ? 4.4 + enter * 1.2 : 5,
      y1: side * (feed ? 5.8 : 5.2 * bulk),
      x2: feed ? 14.4 + enter * 2.4 : 13 * reach,
      y2: side * (feed ? 3.6 : armDrop),
      detailY2: feed ? side * (3.2 + chew * 1.1 + (side > 0 ? 0 : 0.5)) : side * armDrop + sway * 0.4
    };
  };

  return {
    frame,
    bulk,
    alpha: z.kind === 'stalker' && z.blind ? 0.42 : 1,
    reach,
    legs: [leg(-1), leg(1)],
    torso: { x: feed ? -1.2 : 0, y: 0, rx: (feed ? 10.2 : 10) * bulk, ry: (feed ? 8.8 : 8.4) * bulk },
    belly: { x: -3.4, y: 0, rx: 7 * bulk, ry: 7.6 * bulk },
    head: { x: feed ? 7.1 + chew * 0.9 + enter * 1.6 : turning ? 7.4 - (1 - ease) * 1.2 : 7.4, y: 0, rx: 5.2, ry: feed ? 4.4 : 4.8 },
    skull: { x: 8.8, y: 0, rx: 2.4, ry: 3.4 },
    eyes: [
      { x: 9, y: -1.6, rx: 1, ry: 1 },
      { x: 9, y: 1.6, rx: 1, ry: 1 }
    ],
    arms: [arm(-1), arm(1)],
    armWidth: ARM_WIDTH * bulk,
    outlineWidth: OUTLINE_WIDTH,
    enter,
    chew,
    bodyShift: feed ? enter * 2.6 + chew * 0.25 : 0,
    headShiftX: feed ? -0.3 + enter * 0.8 + chew * 0.9 : 0,
    headShiftY: feed ? chew * 0.6 : 0
  };
}

/** The one wind-up progress value, shared by both paint passes. */
function windupProgress(z: EnemyState): number {
  return 1 - clamp(z.aiT / (z.boss ? 0.6 : 0.55), 0, 1);
}

function windupRadius(z: EnemyState): number {
  return 20 + (1 - windupProgress(z)) * (WINDUP_MAX - 20);
}

function buffRadius(z: EnemyState): number {
  return z.r + 8;
}

type EnemyPalette = { body: string; dark: string; skin: string; accent: string };

/** A low, many-jointed skitter: four long legs, each ending in a razor claw. */
function drawSkitter(
  ctx: CanvasRenderingContext2D, z: EnemyState, time: number, detail: boolean,
  pal: EnemyPalette, alpha: number
): void {
  const s = z.r / SKITTER_UNIT;
  ctx.save();
  ctx.translate(z.x, z.y);
  ctx.rotate(z.angle);
  ctx.scale(s, s);
  ctx.globalAlpha = alpha;

  // four scuttling claws; the tips lead the stride
  for (let i = 0; i < 4; i++) {
    const side = i < 2 ? -1 : 1;
    const front = i % 2 === 0;
    const twitch = Math.sin(time * 5.5 + z.id) * SKITTER_TWITCH;
    const swing = Math.sin(z.bob * 11 + i * 1.7) * SKITTER_SWING + twitch * (front ? -1 : 1);
    const hipX = front ? 3.4 : -3.8;
    const hipY = side * 3.1;
    const kneeX = hipX + (front ? 5.2 : -3.4) + swing * 0.25;
    const kneeY = side * 7.4;
    const tipX = (front ? SKITTER_TIP_X : -9.5) + swing;
    const tipY = side * (SKITTER_TIP_Y + Math.abs(swing) * SKITTER_SWING_Y);
    ctx.strokeStyle = pal.skin;
    ctx.lineWidth = SKITTER_STROKE;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(hipX, hipY);
    ctx.lineTo(kneeX, kneeY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    const cl = Math.hypot(tipX - kneeX, tipY - kneeY) || 1;
    const nx = (tipX - kneeX) / cl;
    const ny = (tipY - kneeY) / cl;
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - nx * 3.4 - ny * 1.8, tipY - ny * 3.4 + nx * 1.8);
    ctx.lineTo(tipX - nx * 3.4 + ny * 1.8, tipY - ny * 3.4 - nx * 1.8);
    ctx.closePath();
    ctx.fill();
  }

  // low body and a wedge head, no arms
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(-1.8, 0, 4.4, 3.6, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.body;
  ctx.beginPath();
  ctx.ellipse(0, 0, 6.6, 4.4, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = OUTLINE_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(0, 0, 6.6, 4.4, 0, 0, TAU);
  ctx.stroke();
  ctx.fillStyle = pal.skin;
  ctx.beginPath();
  ctx.ellipse(5.3, 0, 3.3, 2.8, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(6.8, 0, 1.6, 1.6, 0, 0, TAU);
  ctx.fill();
  if (detail) {
    ctx.fillStyle = '#ffcf9a';
    for (const [ex, ey] of [[5.2, -1.5], [5.2, 1.5], [6.9, -1.1], [6.9, 1.1]] as [number, number][]) {
      ctx.beginPath();
      ctx.arc(ex, ey, 0.62, 0, TAU);
      ctx.fill();
    }
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(7.3, -1.4);
    ctx.lineTo(9, -2.2);
    ctx.moveTo(7.3, 1.4);
    ctx.lineTo(9, 2.2);
    ctx.stroke();
  }
  if (z.flash > 0) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `rgba(255,120,110,${z.flash * 4})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, 7, 5, 0, 0, TAU);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}

/** A lean corpse hound: four long legs, exposed ribs, a torn ear and a lunge. */
function drawDog(
  ctx: CanvasRenderingContext2D, z: EnemyState, time: number, detail: boolean,
  pal: EnemyPalette, alpha: number
): void {
  const s = z.r / DOG_UNIT;
  const visual = enemyVisualState(z);
  const lunge = visual === 'strike';
  const crouch = visual === 'windup';
  // A feeding dog drops its head and shoulders onto the meal, then works its
  // jaw. Only a feeding dog pays the head transform.
  const feed = visual === 'feed';
  const enter = feed ? clamp(z.aiT / FEED_ENTER, 0, 1) : 0;
  const chew = feed ? Math.sin(z.bob * FEED_CHEW_RATE) : 0;
  // It stays leaned into the meal after the lunge decays, so the settled pose
  // also differs from the walking pose.
  const headShift = feed ? 2.4 + enter * 6.0 + chew * 0.8 : 0;
  const jawOpen = feed ? 1 + Math.max(0, chew) * 0.9 + enter * 1.6 : 1;
  const run = Math.min(1, Math.hypot(z.vx, z.vy) / 90);
  const bodyY = crouch ? 1.6 : lunge ? -0.8 : 0;
  ctx.save();
  ctx.translate(z.x, z.y);
  ctx.rotate(z.angle);
  ctx.scale(s, s);
  ctx.globalAlpha = alpha;

  // four long legs, drawn under the body; the front pair reaches on a lunge
  for (let i = 0; i < 4; i++) {
    const front = i < 2;
    const side = i % 2 ? 1 : -1;
    const swing = Math.sin(z.bob * 13 + i * 1.9 + (front ? 0 : Math.PI)) *
      (feed ? 0.35 : lunge ? DOG_LUNGE_SWING : 0.6 + run * 2.6);
    const hipX = front ? 7.2 : -7.6;
    const hipY = side * 4.6;
    const kneeX = hipX + (front ? 3.2 : -3.2) + swing * 0.35;
    const kneeY = side * 7.2;
    const pawX = (front ? (feed ? 14.6 : lunge ? DOG_LUNGE_PAW_X : 13.2) : -14) + swing;
    const pawY = side * (lunge ? DOG_LUNGE_PAW_Y : 8.4) + (crouch ? 1.2 : 0);
    ctx.strokeStyle = pal.skin;
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(hipX, hipY);
    ctx.lineTo(kneeX, kneeY);
    ctx.lineTo(pawX, pawY);
    ctx.stroke();
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.ellipse(pawX, pawY, 2.4, 1.5, 0, 0, TAU);
    ctx.fill();
    if (detail) {
      ctx.fillStyle = pal.accent;
      for (let c = 0; c < 3; c++) {
        ctx.beginPath();
        ctx.moveTo(pawX + 1.8, pawY - DOG_CLAW_STEP + c * DOG_CLAW_STEP);
        ctx.lineTo(pawX + DOG_CLAW_X, pawY + DOG_CLAW_TOP + c * DOG_CLAW_STEP);
        ctx.lineTo(pawX + 1.8, pawY - 0.2 + c * DOG_CLAW_STEP);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  // tail, body and chest
  ctx.strokeStyle = pal.skin;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(-11.4, bodyY);
  ctx.quadraticCurveTo(-16.5 + Math.sin(time * 4.2 + z.id) * 0.7, bodyY - 2.2, -19, bodyY + 2.2);
  ctx.stroke();
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(-2, bodyY, 11, 6.2, 0, 0, TAU);
  ctx.ellipse(6.2, bodyY, 5.2, 4.8, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.body;
  ctx.beginPath();
  ctx.ellipse(-2, bodyY - 0.7, 10, 5.3, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(-8.2, bodyY - 0.4, 4.9, 4.6, 0, 0, TAU);
  ctx.fill();

  if (detail) {
    // exposed ribs and a knuckled spine (body, so outside the head group)
    ctx.strokeStyle = 'rgba(222,210,184,0.4)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      ctx.moveTo(-7 + i * 2.6, bodyY - 4.4);
      ctx.lineTo(-5.2 + i * 2.6, bodyY + 4.2);
    }
    ctx.stroke();
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      ctx.moveTo(-7.5 + i * 3.1 + 1.1, bodyY - 5.4);
      ctx.arc(-7.5 + i * 3.1, bodyY - 5.4, 1.1, 0, TAU);
    }
    ctx.fill();
  }
  // body outline stays on the body
  ctx.strokeStyle = OUTLINE_COLOR;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.ellipse(-2, bodyY - 0.7, 10, 5.3, 0, 0, TAU);
  ctx.stroke();

  // The neck stretches to keep the skull attached through the lunge.
  if (feed) {
    ctx.strokeStyle = pal.dark;
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(6, bodyY);
    ctx.lineTo(10.4 + headShift, bodyY - 0.2);
    ctx.stroke();
  }
  // neck, skull and jaw: one head group, so every head part rides the lunge
  if (feed) {
    ctx.save();
    ctx.translate(headShift, 0);
  }
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(9.8, bodyY - 0.2, 4.6, 4.2, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.skin;
  ctx.beginPath();
  ctx.ellipse(13.6, bodyY - 1.2, 4.7, 3.9, 0, 0, TAU);
  ctx.ellipse(17.5, bodyY - 0.4, 3.8, 2.6, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = OUTLINE_COLOR;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.ellipse(13.6, bodyY - 1.2, 4.7, 3.9, 0, 0, TAU);
  ctx.stroke();

  // torn ears
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.moveTo(12, bodyY - 4.2);
  ctx.lineTo(10.4, bodyY - 8.4);
  ctx.lineTo(14.6, bodyY - 5.2);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(14.2, bodyY - 3.8);
  ctx.lineTo(15.8, bodyY - 7.2);
  ctx.lineTo(17.2, bodyY - 3.6);
  ctx.closePath();
  ctx.fill();

  if (detail) {
    // wet jaw, teeth and sunken eyes (inside the head group)
    ctx.fillStyle = 'rgba(28,12,10,0.9)';
    ctx.beginPath();
    ctx.ellipse(18.2, bodyY + 1.9, 3.5, 1.5 * jawOpen, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(232,220,190,0.8)';
    for (let i = 0; i < 4; i++) {
      const tx = 16.4 + i * 1.1;
      ctx.beginPath();
      ctx.moveTo(tx, bodyY + 1.2);
      ctx.lineTo(tx + 0.5, bodyY + 2.8 + (jawOpen - 1) * 1.2);
      ctx.lineTo(tx + 0.9, bodyY + 1.2);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#ffcf9a';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(13.4, bodyY - 1.2 + side * 2.1, 0.8, 0, TAU);
      ctx.fill();
    }
    if (feed) {
      ctx.strokeStyle = `rgba(150,24,18,${0.45 + Math.max(0, chew) * 0.35})`;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(19.4, bodyY + 2.4);
      ctx.lineTo(19.8, bodyY + 4.4 + Math.max(0, chew) * 1.2);
      ctx.stroke();
    }
  }
  if (feed) ctx.restore();

  if (crouch) {
    const p = windupProgress(z);
    ctx.strokeStyle = `rgba(230,90,60,${0.2 + p * 0.34})`;
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    ctx.arc(0, bodyY, 18, 0, TAU);
    ctx.stroke();
  }
  if (z.flash > 0) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `rgba(255,120,110,${z.flash * 4})`;
    ctx.beginPath();
    ctx.ellipse(0, bodyY, 12, 7, 0, 0, TAU);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}

/** A small, fast horror in a torn hospital gown: it crawls, then pounces. */
function drawBaby(
  ctx: CanvasRenderingContext2D, z: EnemyState, time: number, detail: boolean,
  pal: EnemyPalette, alpha: number
): void {
  const s = z.r / BABY_UNIT;
  const visual = enemyVisualState(z);
  const lunge = visual === 'strike';
  const crouch = visual === 'windup';
  // Its whole head drops into the meal at the first bite, then works the jaw.
  const feed = visual === 'feed';
  const enter = feed ? clamp(z.aiT / FEED_ENTER, 0, 1) : 0;
  const chew = feed ? Math.sin(z.bob * FEED_CHEW_RATE) : 0;
  const headShift = feed ? 1.8 + enter * 4.0 + chew * 0.6 : 0;
  const jawOpen = feed ? 1 + Math.max(0, chew) * 0.8 + enter * 1.0 : 1;
  const run = Math.min(1, Math.hypot(z.vx, z.vy) / 70);
  const bodyY = crouch ? 1.4 : lunge ? -0.8 : 0;
  ctx.save();
  ctx.translate(z.x, z.y);
  ctx.rotate(z.angle);
  ctx.scale(s, s);
  ctx.globalAlpha = alpha;

  // four scrambling limbs, hands first
  for (let i = 0; i < 4; i++) {
    const front = i < 2;
    const side = i % 2 ? 1 : -1;
    const swing = Math.sin(z.bob * 16 + i * 2.1) * (BABY_SWING_BASE + run * BABY_SWING_RUN) * (feed ? 0.25 : 1);
    const hipX = front ? 2.6 : -3.2;
    const hipY = side * 3.4;
    const tipX = (front ? (lunge ? BABY_LUNGE_TIP_X : 8.4) : -7.6) + swing;
    const tipY = side * (lunge ? BABY_LUNGE_TIP_Y : 6.2);
    ctx.strokeStyle = pal.skin;
    ctx.lineWidth = BABY_STROKE;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(hipX, hipY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.arc(tipX, tipY, BABY_CLAW_R, 0, TAU);
    ctx.fill();
  }

  // gown and hunched back
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(-1.4, bodyY, 5.4, 4.4, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.body;
  ctx.beginPath();
  ctx.ellipse(0.2, bodyY, 4.6, 3.6, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = OUTLINE_COLOR;
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.ellipse(0.2, bodyY, 4.6, 3.6, 0, 0, TAU);
  ctx.stroke();

  // a dark smear where it dragged itself along (body, so outside the head group)
  if (detail && run > 0.4) {
    // a trail on the floor, not a light: keep the slow original pulse
    ctx.fillStyle = `rgba(70,20,18,${0.14 + Math.sin(time * 4 + z.id) * 0.04})`;
    ctx.beginPath();
    ctx.ellipse(-6, bodyY, 3.4, 2.1, 0, 0, TAU);
    ctx.fill();
  }

  // The short neck stretches so the big head does not float off the gown.
  if (feed) {
    ctx.strokeStyle = pal.skin;
    ctx.lineWidth = 3.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(2.4, bodyY);
    ctx.lineTo(6.2 + headShift, bodyY - 0.2);
    ctx.stroke();
  }
  // oversized head, wide jaw: one head group for skull, scalp, eyes and teeth
  if (feed) {
    ctx.save();
    ctx.translate(headShift, 0);
  }
  ctx.fillStyle = pal.skin;
  ctx.beginPath();
  ctx.ellipse(5.2, bodyY - 0.2, 3.9, 3.5, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = OUTLINE_COLOR;
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.ellipse(5.2, bodyY - 0.2, 3.9, 3.5, 0, 0, TAU);
  ctx.stroke();
  ctx.fillStyle = '#3a0e14';
  ctx.beginPath();
  ctx.ellipse(7.6, bodyY + 0.4, 1.7, 1.3 * jawOpen, 0, 0, TAU);
  ctx.fill();

  if (detail) {
    // bald scalp, sunken eyes and milk teeth (inside the head group)
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.ellipse(4.2, bodyY - 2.1, 2.3, 1.3, -0.3, 0, TAU);
    ctx.fill();
    ctx.fillStyle = pal.accent;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(7.1, bodyY + side * 1.5, 0.6, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(238,228,206,0.9)';
    for (let i = 0; i < 3; i++) {
      const tx = 7.4 + i * 0.7;
      ctx.beginPath();
      ctx.moveTo(tx, bodyY + 1.2);
      ctx.lineTo(tx + 0.4, bodyY + 2.2 + (jawOpen - 1) * 1.1);
      ctx.lineTo(tx + 0.7, bodyY + 1.2);
      ctx.closePath();
      ctx.fill();
    }
    if (feed) {
      ctx.strokeStyle = `rgba(150,24,18,${0.45 + Math.max(0, chew) * 0.35})`;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(8.6, bodyY + 1.6);
      ctx.lineTo(8.9, bodyY + 3.2 + Math.max(0, chew) * 1.1);
      ctx.stroke();
    }
  }
  if (feed) ctx.restore();

  if (crouch) {
    const p = 1 - clamp(z.aiT / 0.5, 0, 1);
    ctx.strokeStyle = `rgba(255,120,140,${0.2 + p * 0.36})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, bodyY, 13, 0, TAU);
    ctx.stroke();
  }
  if (z.flash > 0) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `rgba(255,120,110,${z.flash * 4})`;
    ctx.beginPath();
    ctx.ellipse(0, bodyY, 6, 5, 0, 0, TAU);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}

/** A walking sack of blisters and stitches, all of it a soft target. */
function drawBallbag(
  ctx: CanvasRenderingContext2D, z: EnemyState, time: number, detail: boolean,
  pal: EnemyPalette, alpha: number
): void {
  const r = z.r;
  const pulse = 1 + Math.sin(time * 2.1 + z.bob) * 0.025;
  ctx.save();
  ctx.translate(z.x, z.y);
  ctx.rotate(z.angle);
  ctx.globalAlpha = alpha;

  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  ctx.ellipse(-r * 0.08, 0, r * 0.98 * pulse, r * 0.84 * pulse, 0.08, 0, TAU);
  ctx.fill();
  ctx.fillStyle = pal.body;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.82 * pulse, r * 0.72 * pulse, 0.04, 0, TAU);
  ctx.fill();

  // the bulging lobes that give it its name
  for (const [lx, ly, lr] of [
    [-r * 0.55, -r * 0.5, r * 0.32],
    [-r * 0.55, r * 0.5, r * 0.32],
    [-r * 0.72, 0, r * 0.3]
  ] as [number, number, number][]) {
    ctx.fillStyle = pal.skin;
    ctx.beginPath();
    ctx.ellipse(lx, ly, lr, lr * 0.9, 0, 0, TAU);
    ctx.fill();
  }

  ctx.strokeStyle = 'rgba(9,8,7,0.55)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.82 * pulse, r * 0.72 * pulse, 0.04, 0, TAU);
  ctx.stroke();

  if (detail) {
    // a long seam and rough stitches across the top
    ctx.strokeStyle = 'rgba(30,20,15,0.6)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-r * 0.45, -r * 0.32);
    ctx.lineTo(r * 0.5, -r * 0.32);
    ctx.stroke();
    for (let i = -2; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(i * r * 0.18, -r * 0.4);
      ctx.lineTo(i * r * 0.18 + r * 0.06, -r * 0.24);
      ctx.stroke();
    }
    // a wet split mouth and teeth
    ctx.fillStyle = '#1d0c0a';
    ctx.beginPath();
    ctx.ellipse(r * 0.58, 0, r * 0.3, r * 0.19, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(226,216,190,0.8)';
    for (let i = 0; i < 4; i++) {
      const y = -r * 0.13 + i * r * 0.09;
      ctx.beginPath();
      ctx.moveTo(r * 0.7, y);
      ctx.lineTo(r * 0.82, y + r * 0.04);
      ctx.lineTo(r * 0.7, y + r * 0.08);
      ctx.closePath();
      ctx.fill();
    }
    // sunken little eyes
    ctx.fillStyle = 'rgba(255,196,120,0.85)';
    for (const sy of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(r * 0.36, sy * r * 0.19, 1.8, 0, TAU);
      ctx.fill();
    }
  }

  const hurt = z.hp / z.maxHp;
  if (hurt < 0.45) {
    ctx.strokeStyle = `rgba(255,120,70,${0.2 + (1 - hurt) * 0.35})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-r * 0.5, -r * 0.1);
    ctx.lineTo(-r * 0.15, r * 0.08);
    ctx.lineTo(r * 0.2, -r * 0.05);
    ctx.stroke();
  }

  if (enemyVisualState(z) === 'windup') {
    ctx.strokeStyle = 'rgba(230,90,60,0.4)';
    ctx.lineWidth = WINDUP_STROKE;
    ctx.beginPath();
    ctx.arc(0, 0, r * BALLBAG_RING_R, 0, TAU);
    ctx.stroke();
  }
  if (z.flash > 0) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `rgba(255,120,110,${z.flash * 4})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 0.9, r * 0.8, 0, 0, TAU);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.restore();
  ctx.globalAlpha = 1;

  if (z.hp < z.maxHp) {
    const w = z.r * BALLBAG_BAR_W;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(z.x - w / 2, z.y - z.r - BALLBAG_BAR_LIFT, w, 3);
    ctx.fillStyle = '#c4553e';
    ctx.fillRect(z.x - w / 2, z.y - z.r - BALLBAG_BAR_LIFT, w * clamp(z.hp / z.maxHp, 0, 1), 3);
  }
}

export function drawEnemy(
  ctx: CanvasRenderingContext2D, z: EnemyState, time: number, detail = true, stateFrame = true
): void {
  const def = ENEMIES[z.kind];
  const pal = def.palette;
  // The clawed kinds paint their own rigs, so building the shared rig for them
  // was pure waste; a ward full of babies is exactly where frames are tight.
  const special = z.kind === 'skitter' || z.kind === 'ballbag' || z.kind === 'dog' || z.kind === 'baby';
  const alpha = z.kind === 'stalker' && z.blind ? 0.42 : 1;
  const visual = enemyVisualState(z);

  // stalkers half-vanish in the dark
  ctx.globalAlpha = alpha;

  shadowAt(ctx, z.x + 2, z.y + 4, z.r * 1.02, z.r * 0.62, z.boss ? 0.5 : 0.4);
  if (stateFrame) drawStateFrame(ctx, z, visual);

  if (z.buff > 0) {
    ctx.strokeStyle = `rgba(228,166,216,${0.24 + Math.sin(time * 8) * 0.08})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(z.x, z.y, buffRadius(z), 0, TAU);
    ctx.stroke();
  }

  if (special) {
    if (z.kind === 'skitter') drawSkitter(ctx, z, time, detail, pal, alpha);
    else if (z.kind === 'dog') drawDog(ctx, z, time, detail, pal, alpha);
    else if (z.kind === 'baby') drawBaby(ctx, z, time, detail, pal, alpha);
    else drawBallbag(ctx, z, time, detail, pal, alpha);
    return;
  }
  const boss = z.boss;
  const rig = enemyRig(z);

  ctx.save();
  ctx.translate(z.x, z.y);
  ctx.rotate(z.angle);
  ctx.scale(rig.frame.s, rig.frame.s);

  // wind-up telegraph
  if (visual === 'windup') {
    const p = windupProgress(z);
    ctx.strokeStyle = `rgba(230,90,60,${0.18 + p * 0.30})`;
    ctx.lineWidth = WINDUP_STROKE;
    ctx.beginPath();
    ctx.arc(0, 0, windupRadius(z), 0, TAU);
    ctx.stroke();
  }

  // legs: both in one path, so they cost one fill instead of two
  ctx.fillStyle = pal.dark;
  ctx.beginPath();
  for (const leg of rig.legs) ctx.ellipse(leg.x, leg.y, leg.rx, leg.ry, 0, 0, TAU);
  ctx.fill();

  // The torso, arms and head drop into the meal together; the planted legs
  // stay put, so the lunge reads as a body movement, not a slide. A walking
  // enemy has no shift, so it keeps the old transform-free path.
  const bodyShift = rig.bodyShift;
  if (bodyShift !== 0) {
    ctx.save();
    ctx.translate(bodyShift, 0);
  }

  const paths = rigPaths(rig.bulk);
  // torso
  ctx.fillStyle = pal.body;
  ctx.fill(paths.torso);
  // dark under-side
  ctx.fillStyle = pal.dark;
  ctx.fill(paths.belly);

  // silhouette outline keeps them legible against grass
  ctx.strokeStyle = OUTLINE_COLOR;
  ctx.lineWidth = rig.outlineWidth;
  ctx.stroke(paths.torso);

  // exposed ribs / wounds
  if (detail) {
    ctx.strokeStyle = 'rgba(24,18,16,0.5)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      ctx.moveTo(-4 + i * 3.4, -5.6 * rig.bulk);
      ctx.lineTo(-1 + i * 3.4, 5.6 * rig.bulk);
    }
    ctx.stroke();
  }

  //   arms reaching
  ctx.strokeStyle = pal.skin;
  ctx.lineWidth = rig.armWidth;
  ctx.lineCap = 'round';
  if (detail) {
    // one arm at a time, each with its hand and claws over it: the old order
    // is part of the picture, so the batched pass is gone
    const handX = 13.5 * rig.reach;
    const handR = 2.4 * rig.bulk;
    for (const arm of rig.arms) {
      ctx.beginPath();
      ctx.moveTo(arm.x1, arm.y1);
      ctx.lineTo(arm.x2, arm.detailY2);
      ctx.stroke();
      const handY = arm.detailY2;
      ctx.fillStyle = pal.skin;
      ctx.beginPath();
      ctx.moveTo(handX + handR, handY);
      ctx.arc(handX, handY, handR, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(30,24,20,0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let c = 0; c < 3; c++) {
        const aa = -0.4 + c * 0.4;
        ctx.moveTo(14 * rig.reach, handY);
        ctx.lineTo(14 * rig.reach + Math.cos(aa) * 4, handY + Math.sin(aa) * 4);
      }
      ctx.stroke();
      ctx.strokeStyle = pal.skin;
      ctx.lineWidth = rig.armWidth;
    }
  } else {
    // one stroke for both arms: hands and claws are sub-pixel out here
    ctx.beginPath();
    for (const arm of rig.arms) {
      ctx.moveTo(arm.x1, arm.y1);
      ctx.lineTo(arm.x2, arm.y2);
    }
    ctx.stroke();
  }

  // kind-specific silhouette; fine detail only on the near rigs
  if (detail && z.kind === 'brute') {
    // each shoulder is its own paint: one path for both rasterises the pad's
    // soft edge a hair differently, and the old look is the goal
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.ellipse(2, -7.4, 6.4, 4.4, 0.4, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(2, 7.4, 6.4, 4.4, -0.4, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#8a8378';
    ctx.beginPath();
    ctx.moveTo(17.2, -6);
    ctx.arc(13, -6, 4.2, 0, TAU);
    ctx.moveTo(17.2, 6);
    ctx.arc(13, 6, 4.2, 0, TAU);
    ctx.fill();
  } else if (detail && z.kind === 'spitter') {
    ctx.fillStyle = pal.accent;
    ctx.globalAlpha = alpha * 0.32;
    ctx.beginPath();
    ctx.ellipse(1, 0, 8.4, 7.4, 0, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(180,224,90,0.6)';
    ctx.beginPath();
    ctx.arc(6, 0, 2.6, 0, TAU);
    ctx.fill();
  } else if (detail && z.kind === 'bloater') {
    ctx.fillStyle = pal.skin;
    ctx.globalAlpha = alpha * 0.5;
    ctx.beginPath();
    ctx.ellipse(-1, 0, 11, 9.6, 0, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(200,224,96,0.35)';
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = hash2(z.id, i, 2) * TAU;
      const bx = Math.cos(a) * 5, by = Math.sin(a) * 5;
      ctx.moveTo(bx + 1.6, by);
      ctx.arc(bx, by, 1.6, 0, TAU);
    }
    ctx.fill();
  } else if (detail && z.kind === 'screamer') {
    // the jaw
    ctx.fillStyle = '#3a1020';
    ctx.beginPath();
    ctx.ellipse(10, 0, 4.6, 3.4, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(240,220,230,0.5)';
    ctx.fillRect(10.4, -1.8, 2.4, 3.6);
  } else if (detail && z.kind === 'stalker') {
    ctx.fillStyle = pal.accent;
    ctx.globalAlpha = alpha * 0.85;
    ctx.beginPath();
    ctx.arc(7, -2.4, 1.5, 0, TAU);
    ctx.arc(7, 2.4, 1.5, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = alpha;
  } else if (detail && z.kind === 'abomination') {
    // horns and glowing cracks: each horn, crack and eye is its own paint, so
    // the overlap order matches the old rig exactly
    ctx.fillStyle = '#2a1410';
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(6, s * 8);
      ctx.lineTo(16, s * 12);
      ctx.lineTo(8, s * 10.4);
      ctx.closePath();
      ctx.fill();
    }
    const glow = 0.35 + Math.sin(time * 3.4) * 0.12 + (1 - z.hp / z.maxHp) * 0.3;
    ctx.strokeStyle = `rgba(255,120,60,${glow})`;
    ctx.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      const a = hash2(z.id, i, 9) * TAU;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 4, Math.sin(a) * 4);
      ctx.lineTo(Math.cos(a) * 14, Math.sin(a) * 14);
      ctx.stroke();
    }
    ctx.fillStyle = `rgba(255,150,80,${0.4 + glow * 0.4})`;
    ctx.beginPath();
    ctx.arc(10, -3, 2.2, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(10, 3, 2.2, 0, TAU);
    ctx.fill();
  }

  // The head has its own shift on top of the body drop: the first-bite lunge
  // moves it forward, then the chew rocks it and opens the jaw.
  const headShift = rig.headShiftX !== 0 || rig.headShiftY !== 0;
  if (headShift) {
    ctx.save();
    ctx.translate(rig.headShiftX, rig.headShiftY);
  }
  ctx.fillStyle = pal.skin;
  ctx.fill(paths.head);
  ctx.fillStyle = pal.dark;
  ctx.fill(paths.skull);
  // eyes: one paint each, in the old order
  ctx.fillStyle = z.kind === 'screamer' ? '#ffd0e8' : z.boss ? '#ffb07a' : 'rgba(240,248,220,0.7)';
  for (const eye of rig.eyes) {
    ctx.beginPath();
    ctx.ellipse(eye.x, eye.y + rig.chew * 0.25, eye.rx, eye.ry, 0, 0, TAU);
    ctx.fill();
  }
  // feeding: the jaw opens into the body, teeth bared and wet to the ear
  if (detail && visual === 'feed') {
    const open = 1 + Math.max(0, rig.chew) * 0.55;
    const jawY = rig.chew * 0.3;
    ctx.fillStyle = '#3a0d11';
    ctx.beginPath();
    ctx.ellipse(11.2, jawY, 2.5, 3.2 * open, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(236,226,202,0.9)';
    for (let i = 0; i < 4; i++) {
      const ty = (-2.1 + i * 1.4) * open + jawY;
      ctx.beginPath();
      ctx.moveTo(10.6, ty - 0.45);
      ctx.lineTo(12.8, ty);
      ctx.lineTo(10.6, ty + 0.45);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(126,18,13,0.75)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(8.6, -2.8);
    ctx.quadraticCurveTo(10.2, -0.8, 9.4, 2.6);
    ctx.stroke();
    // a wet string from the lower jaw, longer on the bite
    ctx.strokeStyle = `rgba(150,24,18,${0.4 + Math.max(0, rig.chew) * 0.4})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(12.2, 2.2 + jawY);
    ctx.lineTo(12.8 + rig.enter * 2, 4.2 + Math.max(0, rig.chew) * 1.4 + jawY);
    ctx.stroke();
  }
  if (headShift) ctx.restore();

  // damage flash
  if (z.flash > 0) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `rgba(255,120,110,${z.flash * 4})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, 12 * rig.bulk, 10 * rig.bulk, 0, 0, TAU);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }

  if (bodyShift !== 0) ctx.restore();
  ctx.restore();
  ctx.globalAlpha = 1;

  // health pip for tough enemies
  if (!boss && (z.kind === 'brute' || z.kind === 'bloater') && z.hp < z.maxHp) {
    const w = z.r * 2;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(z.x - w / 2, z.y - z.r - 12, w, 3);
    ctx.fillStyle = '#c4553e';
    ctx.fillRect(z.x - w / 2, z.y - z.r - 12, w * clamp(z.hp / z.maxHp, 0, 1), 3);
  }
}

/* ---------------- distant horde ---------------- */

/** One ellipse in an enemy's local rig space, added to the current path. */
function rigEllipse(
  ctx: CanvasRenderingContext2D, z: EnemyState, e: RigEllipse, f: RigFrame
): void {
  const x = z.x + (e.x * f.c - e.y * f.sn) * f.s;
  const y = z.y + (e.x * f.sn + e.y * f.c) * f.s;
  // each ellipse needs its own subpath: without the moveTo, canvas joins the
  // previous ellipse to this one with a straight line, which draws huge wedges
  // across a batched horde
  ctx.moveTo(x + f.c * e.rx * f.s, y + f.sn * e.rx * f.s);
  ctx.ellipse(x, y, e.rx * f.s, e.ry * f.s, z.angle, 0, TAU);
}

/**
 * The far half of a packed horde. It draws the same silhouettes as drawEnemy,
 * but every shape of a kind goes into one path, so a hundred distant enemies
 * cost a few dozen fills instead of a few thousand. Bosses never come here.
 */
export function drawSimpleHorde(ctx: CanvasRenderingContext2D, list: EnemyState[], time: number): void {
  if (list.length === 0) return;
  // the clawed kinds keep their own silhouettes even in the far layer
  const special: EnemyState[] = [];
  const normal: EnemyState[] = [];
  for (const z of list) {
    if (z.kind === 'skitter' || z.kind === 'ballbag' || z.kind === 'dog' || z.kind === 'baby') special.push(z);
    else normal.push(z);
  }
  for (const z of special) drawEnemy(ctx, z, time, false);
  list = normal;
  if (list.length === 0) return;
  // this pass sets alpha, caps and line widths; keep them out of the next pass
  ctx.save();
  for (const z of list) {
    const state = enemyVisualState(z);
    if (state === 'feed' || state === 'turn' || state === 'detect') drawStateFrame(ctx, z, state);
  }

  // all shadows in one pass
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath();
  for (const z of list) {
    const shx = z.x + 2;
    const shy = z.y + 4;
    const rx = z.r * 1.02;
    ctx.moveTo(shx + rx, shy);
    ctx.ellipse(shx, shy, rx, z.r * 0.62, 0, 0, TAU);
  }
  ctx.fill();

  const groups = new Map<string, EnemyState[]>();
  for (const z of list) {
    // State is part of the key: the turn rig changes scale and arm reach.
    const key = z.kind + (z.blind ? ':blind' : '') + ':' + enemyVisualState(z);
    const g = groups.get(key);
    if (g) g.push(z);
    else groups.set(key, [z]);
  }

  for (const group of groups.values()) {
    const first = group[0];
    const pal = ENEMIES[first.kind].palette;
    const rigs = group.map(enemyRig);
    const rig = rigs[0];
    const scale = rig.frame.s;
    ctx.globalAlpha = rig.alpha;

    // The belly and skull sit under the torso and head in this layer: the skull
    // is fully hidden and the belly shows only a thin rim. Opaque groups skip
    // both; a blind stalker is translucent and keeps every shape (the group key
    // includes blind, so one rig's alpha speaks for the group).
    const opaque = rig.alpha === 1;
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    for (let i = 0; i < group.length; i++) {
      const z = group[i];
      const zr = rigs[i];
      for (const leg of zr.legs) rigEllipse(ctx, z, leg, zr.frame);
      if (opaque) continue;
      rigEllipse(ctx, z, zr.belly, zr.frame);
      rigEllipse(ctx, z, zr.skull, zr.frame);
    }
    ctx.fill();

    // torso
    ctx.fillStyle = pal.body;
    ctx.beginPath();
    for (let i = 0; i < group.length; i++) rigEllipse(ctx, group[i], rigs[i].torso, rigs[i].frame);
    ctx.fill();

    // head
    ctx.fillStyle = pal.skin;
    ctx.beginPath();
    for (let i = 0; i < group.length; i++) rigEllipse(ctx, group[i], rigs[i].head, rigs[i].frame);
    ctx.fill();

    // both arms in one stroke; hands and claws are sub-pixel this far out
    ctx.strokeStyle = pal.skin;
    ctx.lineWidth = rig.armWidth * scale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < group.length; i++) {
      const z = group[i];
      const f = rigs[i].frame;
      for (const arm of rigs[i].arms) {
        ctx.moveTo(z.x + (arm.x1 * f.c - arm.y1 * f.sn) * f.s, z.y + (arm.x1 * f.sn + arm.y1 * f.c) * f.s);
        ctx.lineTo(z.x + (arm.x2 * f.c - arm.y2 * f.sn) * f.s, z.y + (arm.x2 * f.sn + arm.y2 * f.c) * f.s);
      }
    }
    ctx.stroke();

    // one outline around the whole group's torsos
    ctx.strokeStyle = OUTLINE_COLOR;
    ctx.lineWidth = rig.outlineWidth * scale;
    ctx.beginPath();
    for (let i = 0; i < group.length; i++) rigEllipse(ctx, group[i], rigs[i].torso, rigs[i].frame);
    ctx.stroke();

    // eyes
    ctx.fillStyle = first.kind === 'screamer' ? '#ffd0e8' : 'rgba(240,248,220,0.7)';
    ctx.beginPath();
    for (let i = 0; i < group.length; i++) {
      for (const eye of rigs[i].eyes) rigEllipse(ctx, group[i], eye, rigs[i].frame);
    }
    ctx.fill();
  }

  // buff rings and attack wind-ups: one shared cue per effect
  ctx.globalAlpha = 1;
  ctx.lineWidth = 2;
  ctx.strokeStyle = `rgba(228,166,216,${0.24 + Math.sin(time * 8) * 0.08})`;
  ctx.beginPath();
  let rings = false;
  for (const z of list) {
    if (z.buff <= 0) continue;
    rings = true;
    const radius = buffRadius(z);
    ctx.moveTo(z.x + radius, z.y);
    ctx.arc(z.x, z.y, radius, 0, TAU);
  }
  if (rings) ctx.stroke();

  ctx.lineWidth = WINDUP_STROKE;
  ctx.strokeStyle = 'rgba(230,90,60,0.3)';
  ctx.beginPath();
  let windups = false;
  for (const z of list) {
    if (enemyVisualState(z) !== 'windup') continue;
    windups = true;
    const radius = windupRadius(z);
    ctx.moveTo(z.x + radius, z.y);
    ctx.arc(z.x, z.y, radius, 0, TAU);
  }
  if (windups) ctx.stroke();
  ctx.restore();
}
