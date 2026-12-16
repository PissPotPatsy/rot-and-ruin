import type { Barricade, PlayerState, SimState, World } from './types';

/** Hit points of a fresh barricade: four walkers need about six seconds. */
export const BARRICADE_HP = 140;
/** Damage a touching zombie does per second, by kind. */
const BASH: Record<string, number> = { brute: 26, abomination: 60, bloater: 12, dog: 4, baby: 2 };
const BASH_DEFAULT = 6;
/** People climbing over planks move at this share of their speed. */
export const CLIMB_SLOW = 0.55;

/** The doorway the player is standing in, or -1. */
export function doorAt(world: World, x: number, y: number): number {
  const doors = world.doors ?? [];
  for (let i = 0; i < doors.length; i++) {
    const d = doors[i];
    if (x > d.x - 14 && x < d.x + d.w + 14 && y > d.y - 14 && y < d.y + d.h + 14) return i;
  }
  return -1;
}

/** Nails planks across the player's doorway. False when there is none or it is boarded already. */
export function boardUp(st: SimState, world: World, p: PlayerState): boolean {
  const i = doorAt(world, p.x, p.y);
  if (i < 0) return false;
  st.barricades ??= [];
  if (st.barricades.some((b) => b.door === i)) return false;
  const d = world.doors![i];
  // keep the planks to the wall's own thickness
  const wide = d.w > d.h;
  const t = 18;
  const rect = wide
    ? { x: d.x, y: d.y + d.h / 2 - t / 2, w: d.w, h: t }
    : { x: d.x + d.w / 2 - t / 2, y: d.y, w: t, h: d.h };
  st.barricades.push({ id: st.nextId++, door: i, ...rect, hp: BARRICADE_HP, max: BARRICADE_HP, bashT: 0 });
  return true;
}

/** True when this barricade's doorway exists in the given world. */
export function barricadeHere(world: World, b: Barricade): boolean {
  const d = world.doors?.[b.door];
  return !!d && b.x >= d.x - 1 && b.x + b.w <= d.x + d.w + 1 && b.y >= d.y - 1 && b.y + b.h <= d.y + d.h + 1;
}

/** True when a point is on a barricade, so the player is climbing over it. */
export function onBarricade(st: SimState, world: World, x: number, y: number, pad = 0): boolean {
  for (const b of st.barricades ?? []) {
    if (!barricadeHere(world, b)) continue;
    if (x > b.x - pad && x < b.x + b.w + pad && y > b.y - pad && y < b.y + b.h + pad) return true;
  }
  return false;
}

/** Keeps zombies on their own side of the planks, lets them wear the planks down. */
export function updateBarricades(st: SimState, world: World, dt: number): void {
  const list = st.barricades;
  if (!list || list.length === 0) return;
  for (let i = list.length - 1; i >= 0; i--) {
    const b = list[i];
    // planks belong to the street; inside a store or upstairs they sleep
    if (!barricadeHere(world, b)) continue;
    b.bashT += dt;
    let bashing = 0;
    for (const e of st.enemies) {
      if (e.hp <= 0) continue;
      const r = e.r;
      if (e.x < b.x - r || e.x > b.x + b.w + r || e.y < b.y - r || e.y > b.y + b.h + r) continue;
      // push out along the planks' thin axis, back to the side the body came from
      if (b.w > b.h) {
        const mid = b.y + b.h / 2;
        e.y = e.y < mid ? b.y - r : b.y + b.h + r;
        e.vy = 0;
      } else {
        const mid = b.x + b.w / 2;
        e.x = e.x < mid ? b.x - r : b.x + b.w + r;
        e.vx = 0;
      }
      bashing++;
      b.hp -= (e.boss ? 400 : BASH[e.kind] ?? BASH_DEFAULT) * dt;
    }
    if (bashing > 0 && b.bashT > 0.55) {
      b.bashT = 0;
      st.events.push({ t: 'hit', x: b.x + b.w / 2, y: b.y + b.h / 2, dmg: 4, crit: false, target: 'wood' });
    }
    if (b.hp <= 0) {
      st.events.push({ t: 'hit', x: b.x + b.w / 2, y: b.y + b.h / 2, dmg: 30, crit: true, target: 'wood' });
      list.splice(i, 1);
    }
  }
}

/** Saved barricades are only kept when they still sit on a real doorway. */
export function restoreBarricades(world: World, raw: unknown): Barricade[] {
  if (!Array.isArray(raw)) return [];
  const out: Barricade[] = [];
  const doors = world.doors ?? [];
  for (const q of raw) {
    const r = q as Partial<Barricade>;
    if (typeof r.door !== 'number' || !doors[r.door] || out.some((b) => b.door === r.door)) continue;
    const d = doors[r.door];
    const wide = d.w > d.h;
    const hp = Number.isFinite(r.hp) ? Math.max(1, Math.min(BARRICADE_HP, r.hp!)) : BARRICADE_HP;
    out.push({
      id: typeof r.id === 'number' ? r.id : out.length + 1, door: r.door,
      ...(wide ? { x: d.x, y: d.y + d.h / 2 - 9, w: d.w, h: 18 } : { x: d.x + d.w / 2 - 9, y: d.y, w: 18, h: d.h }),
      hp, max: BARRICADE_HP, bashT: 0
    });
  }
  return out;
}
