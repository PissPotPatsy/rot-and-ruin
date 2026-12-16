import { resolveCircle } from './sim/world';
import type { SimState, World } from './sim/types';

/* ============================================================
   guest smoothing — the host sends the world 15 times a second.
   Drawn as-is, every body on the guest phone moves in 66 ms
   jumps. Between snapshots the guest carries each survivor,
   enemy and bullet along its own velocity (capped, and pushed
   out of walls), and when the next snapshot lands it eases the
   small correction away instead of snapping. Only the drawn
   copy moves: the guest never steps the sim, and the next
   snapshot replaces everything.
   ============================================================ */

/** Never carry a body further than this past its snapshot. */
const MAX_AHEAD = 0.12;
/** A correction this large is a teleport (door, knockback): snap it. */
const SNAP_DIST = 90;
/** How fast a correction fades, per second. */
const EASE = 14;

interface Base { x: number; y: number; ox: number; oy: number }

export class GuestSmoother {
  private enemies = new Map<number, Base>();
  private players: (Base | null)[] = [];
  private shots = new Map<number, { x: number; y: number; px: number; py: number }>();
  private mates = new Map<number, Base>();
  private age = 0;
  private seed = -1;

  /** A new snapshot arrived. Remember its true positions and keep the gap
      between what was on screen and the new truth as an offset to ease out. */
  snapshot(st: SimState, prev: SimState | null): void {
    const same = prev !== null && prev.seed === st.seed && this.seed === st.seed;
    this.seed = st.seed;
    this.age = 0;

    const nextEnemies = new Map<number, Base>();
    const drawn = new Map<number, { x: number; y: number }>();
    if (same && prev) for (const e of prev.enemies) drawn.set(e.id, e);
    for (const e of st.enemies) {
      const old = drawn.get(e.id);
      nextEnemies.set(e.id, offsetFrom(e.x, e.y, old));
    }
    this.enemies = nextEnemies;

    this.players = st.players.map((p, i) => {
      const old = same && prev ? prev.players[i] : undefined;
      return offsetFrom(p.x, p.y, old && old.alive === p.alive ? old : undefined);
    });

    this.shots.clear();
    for (const s of st.projectiles) this.shots.set(s.id, { x: s.x, y: s.y, px: s.px, py: s.py });

    const nextMates = new Map<number, Base>();
    const drawnMates = new Map<number, { x: number; y: number }>();
    if (same && prev) for (const m of prev.survivors ?? []) drawnMates.set(m.id, m);
    for (const m of st.survivors ?? []) nextMates.set(m.id, offsetFrom(m.x, m.y, drawnMates.get(m.id)));
    this.mates = nextMates;
  }

  /** Move the drawn copy for this frame. */
  frame(st: SimState, world: World, dt: number): void {
    if (st.paused || st.over) return;
    this.age = Math.min(MAX_AHEAD, this.age + dt);
    const t = this.age;
    const fade = Math.exp(-EASE * dt);

    for (const e of st.enemies) {
      const b = this.enemies.get(e.id);
      if (!b) continue;
      b.ox *= fade;
      b.oy *= fade;
      e.x = b.x + e.vx * t + b.ox;
      e.y = b.y + e.vy * t + b.oy;
      if (e.hp > 0) resolveCircle(world, e);
    }
    for (let i = 0; i < st.players.length; i++) {
      const p = st.players[i];
      const b = this.players[i];
      if (!b || !p.alive) continue;
      b.ox *= fade;
      b.oy *= fade;
      p.x = b.x + p.vx * t + b.ox;
      p.y = b.y + p.vy * t + b.oy;
      resolveCircle(world, p);
    }
    for (const m of st.survivors ?? []) {
      const b = this.mates.get(m.id);
      if (!b || !m.alive) continue;
      b.ox *= fade;
      b.oy *= fade;
      m.x = b.x + m.vx * t + b.ox;
      m.y = b.y + m.vy * t + b.oy;
      resolveCircle(world, m);
    }
    for (const s of st.projectiles) {
      const b = this.shots.get(s.id);
      if (!b) continue;
      const dx = s.vx * t;
      const dy = s.vy * t;
      s.x = b.x + dx;
      s.y = b.y + dy;
      s.px = b.px + dx;
      s.py = b.py + dy;
    }
  }

  reset(): void {
    this.enemies.clear();
    this.players = [];
    this.shots.clear();
    this.mates.clear();
    this.seed = -1;
    this.age = 0;
  }
}

function offsetFrom(x: number, y: number, old: { x: number; y: number } | undefined): Base {
  if (!old) return { x, y, ox: 0, oy: 0 };
  const ox = old.x - x;
  const oy = old.y - y;
  if (ox * ox + oy * oy > SNAP_DIST * SNAP_DIST) return { x, y, ox: 0, oy: 0 };
  return { x, y, ox, oy };
}
