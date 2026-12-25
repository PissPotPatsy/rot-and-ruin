import { clamp, mulberry32 } from '../core';
import { FLARE_MAX, LURE_MAX, WEAPONS } from './config';
import { addAmmo } from './act';
import { boardUp } from './barricade';
import { cornersOf, isRotated } from './geom';
import type { PlayerState, SimEvent, SimState, World, WorldRect } from './types';

/* ============================================================
   scavenging and crafting. Shelves, cabinets, wardrobes, desks,
   fridges and the like hold materials. Stand still beside one
   for a moment and you go through it; each one can be searched
   once per run. Materials make the things the street eats:
   noisemakers, bandages, pipe bombs, flares, ammo, and a nail
   bat that turns the knife into something heavier.
   ============================================================ */

export const MATS = ['scrap', 'tape', 'cloth', 'chem', 'parts', 'nails'] as const;
export type Mat = typeof MATS[number];
export type Mats = Partial<Record<Mat, number>>;
/** the most of one material a survivor can carry */
export const MAT_MAX = 12;

export const MAT_NAMES: Record<Mat, string> = {
  scrap: 'SCRAP', tape: 'TAPE', cloth: 'CLOTH', chem: 'CHEM', parts: 'PARTS', nails: 'NAILS'
};

export interface Recipe {
  id: string;
  name: string;
  desc: string;
  cost: Mats;
}

export const RECIPES: Recipe[] = [
  { id: 'lure', name: 'NOISEMAKER', desc: 'Beeps for 10s; the horde goes to it', cost: { parts: 1, tape: 1, scrap: 1 } },
  { id: 'bandage', name: 'BANDAGE', desc: '+1 medkit', cost: { cloth: 2, chem: 1 } },
  { id: 'pipe', name: 'PIPE BOMB', desc: '+1 frag grenade', cost: { scrap: 2, chem: 2, tape: 1 } },
  { id: 'flare', name: 'ROAD FLARE', desc: '+1 flare', cost: { chem: 1, cloth: 1 } },
  { id: 'ammo', name: 'HANDLOADS', desc: 'Half a box for every gun', cost: { scrap: 2, chem: 1 } },
  { id: 'bat', name: 'NAIL BAT', desc: 'Melee hits much harder and reaches further', cost: { scrap: 1, nails: 3, tape: 2 } },
  { id: 'board', name: 'BOARD UP', desc: 'Planks across the doorway you stand in', cost: { scrap: 2, nails: 2 } },
  { id: 'molotov', name: 'MOLOTOV', desc: '+1 fire bottle: burns the dead for 6s', cost: { chem: 2, cloth: 1, scrap: 1 } }
];

/** What each kind of furniture tends to hold, as weights. */
const HOLDS: Record<string, Partial<Record<Mat, number>>> = {
  shelf: { scrap: 3, tape: 3, parts: 2, nails: 2, chem: 1 },
  cabinet: { chem: 3, cloth: 2, tape: 1, parts: 1 },
  wardrobe: { cloth: 4, tape: 1 },
  locker: { cloth: 2, tape: 2, scrap: 1, parts: 1 },
  desk: { parts: 3, tape: 3, scrap: 1 },
  fridge: { chem: 2, parts: 1 },
  counter: { chem: 2, cloth: 1, tape: 1, scrap: 1 },
  crate: { scrap: 3, nails: 3, parts: 1, tape: 1 },
  bin: { scrap: 2, cloth: 1, chem: 1, tape: 1 },
  washer: { cloth: 3, chem: 1 },
  stove: { chem: 1, scrap: 1 },
  tv: { parts: 3 },
  monitor: { parts: 3 }
};

/** Every shelf and crate in the hardware store holds the bench's staples. */
const HARDWARE_HOLDS: Partial<Record<Mat, number>> = { nails: 4, tape: 4, scrap: 3, parts: 2, chem: 1 };

/** One container a survivor can go through. */
export interface Searchable {
  /** index into this list, stable for the world */
  id: number;
  rect: WorldRect;
  /** shops and warehouses are stocked: more in each search */
  rich: boolean;
  /** the hardware store: the best of everything a bench needs */
  hardware?: boolean;
}

const CACHE = new WeakMap<World, Searchable[]>();
/** Containers bucketed by 256 px cell, so a step looks at a handful, not all of them. */
const GRID = new WeakMap<World, Map<number, Searchable[]>>();
const GCELL = 256;

function searchGrid(world: World): Map<number, Searchable[]> {
  const hit = GRID.get(world);
  if (hit) return hit;
  const grid = new Map<number, Searchable[]>();
  for (const s of searchables(world)) {
    const r = s.rect;
    const x0 = Math.floor((r.x - 60) / GCELL), x1 = Math.floor((r.x + r.w + 60) / GCELL);
    const y0 = Math.floor((r.y - 60) / GCELL), y1 = Math.floor((r.y + r.h + 60) / GCELL);
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const k = gy * 4096 + gx;
        let bucket = grid.get(k);
        if (!bucket) grid.set(k, (bucket = []));
        bucket.push(s);
      }
    }
  }
  GRID.set(world, grid);
  return grid;
}

/** Every searchable piece of furniture inside a street building. */
export function searchables(world: World): Searchable[] {
  const hit = CACHE.get(world);
  if (hit) return hit;
  const out: Searchable[] = [];
  if (world.style !== 'hospital' && world.style !== 'walkin') {
    const buildings = world.rects.filter((b) => b.kind === 'building' && b.interior && b.rooms);
    for (const q of world.rects) {
      if (!HOLDS[q.kind]) continue;
      const cx = q.x + q.w / 2;
      const cy = q.y + q.h / 2;
      const home = buildings.find((b) => cx > b.x && cx < b.x + b.w && cy > b.y && cy < b.y + b.h);
      if (!home) continue;
      out.push({
        id: out.length, rect: q,
        rich: home.use === 'shop' || home.use === 'warehouse',
        hardware: home.tag === 'hardware' || undefined
      });
    }
  }
  CACHE.set(world, out);
  return out;
}

/** Distance from a point to a (possibly turned) piece of furniture. */
function edgeDist(q: WorldRect, x: number, y: number): number {
  if (!isRotated(q)) {
    const dx = Math.max(q.x - x, 0, x - (q.x + q.w));
    const dy = Math.max(q.y - y, 0, y - (q.y + q.h));
    return Math.hypot(dx, dy);
  }
  // a turned piece: distance to its corner hull, close enough for "beside it"
  const c = cornersOf(q);
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = c[i];
    const b = c[(i + 1) % 4];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const l2 = vx * vx + vy * vy || 1;
    const t = clamp(((x - a.x) * vx + (y - a.y) * vy) / l2, 0, 1);
    best = Math.min(best, Math.hypot(x - (a.x + vx * t), y - (a.y + vy * t)));
  }
  return best;
}

/** Seconds of standing still to go through one container. */
export const SEARCH_TIME = 0.9;
const REACH = 30;

function addEvent(st: SimState, e: SimEvent): void {
  if (st.events.length < 400) st.events.push(e);
}

/** Players beside furniture they have not been through yet search it. */
export function updateSearch(st: SimState, world: World, dt: number): void {
  if (searchables(world).length === 0) return;
  const grid = searchGrid(world);
  const done = (st.searched ??= []);
  for (const p of st.players) {
    p.lootT = Math.max(0, (p.lootT ?? 0) - dt);
    if (!p.alive) continue;
    // hands busy with a fallen partner do not go through drawers as well
    const helping = st.players.some((q) => !q.alive && (q.downT ?? 0) > 0 && q.reviveBy === p.slot);
    const slow = !helping && Math.hypot(p.vx, p.vy) < 45 && p.dodgeT <= 0 && p.reloading <= 0;
    let near: Searchable | null = null;
    let nd = REACH;
    const list = grid.get(Math.floor(p.y / GCELL) * 4096 + Math.floor(p.x / GCELL));
    if (list) for (const s of list) {
      const r = s.rect;
      if (Math.abs(r.x + r.w / 2 - p.x) > r.w / 2 + 60 || Math.abs(r.y + r.h / 2 - p.y) > r.h / 2 + 60) continue;
      if (done.includes(s.id)) continue;
      const d = edgeDist(r, p.x, p.y) - p.r;
      if (d < nd) {
        nd = d;
        near = s;
      }
    }
    if (!near || !slow) {
      p.searchT = 0;
      p.searchAt = near ? near.id : -1;
      continue;
    }
    if (p.searchAt !== near.id) p.searchT = 0;
    p.searchAt = near.id;
    p.searchT = (p.searchT ?? 0) + dt;
    if (p.searchT < SEARCH_TIME) continue;
    p.searchT = 0;
    done.push(near.id);
    lootFrom(st, p, near);
  }
}

function lootFrom(st: SimState, p: PlayerState, s: Searchable): void {
  // each container's contents come from the seed and its own id, so a
  // search never moves the fight's random stream
  const rand = mulberry32((Math.imul(st.seed, 2654435761) ^ Math.imul(s.id + 1, 40503)) >>> 0);
  const holds = s.hardware ? HARDWARE_HOLDS : HOLDS[s.rect.kind] ?? {};
  const kinds = Object.keys(holds) as Mat[];
  let total = 0;
  for (const k of kinds) total += holds[k]!;
  const mats = (p.mats ??= {});
  const got: Partial<Record<Mat, number>> = {};
  // an empty drawer now and then, more from a stocked shop
  const n = s.hardware ? 3 + (rand() < 0.5 ? 1 : 0)
    : rand() < 0.15 ? 0 : (s.rich ? 2 : 1) + (rand() < 0.45 ? 1 : 0);
  for (let i = 0; i < n; i++) {
    let r = rand() * total;
    let pick = kinds[0];
    for (const k of kinds) {
      r -= holds[k]!;
      if (r <= 0) {
        pick = k;
        break;
      }
    }
    const room = MAT_MAX - (mats[pick] ?? 0);
    if (room <= 0) continue;
    mats[pick] = (mats[pick] ?? 0) + 1;
    got[pick] = (got[pick] ?? 0) + 1;
  }
  const parts = (Object.keys(got) as Mat[]).map((k) => `+${got[k]} ${MAT_NAMES[k]}`);
  p.lootMsg = parts.length > 0 ? parts.join('  ') : 'NOTHING USEFUL';
  p.lootT = 2.2;
  const cx = s.rect.x + s.rect.w / 2;
  const cy = s.rect.y + s.rect.h / 2;
  addEvent(st, { t: 'pickup', x: cx, y: cy, kind: parts.length > 0 ? 'ammo' : 'medkit' });
}

export function canCraft(p: PlayerState, r: Recipe): boolean {
  if (r.id === 'bat' && p.nailBat) return false;
  for (const k of Object.keys(r.cost) as Mat[]) {
    if ((p.mats?.[k] ?? 0) < r.cost[k]!) return false;
  }
  return true;
}

/** Make one thing. Returns false (and spends nothing) if it cannot be made
    or the result would not fit in the bag. */
export function craft(st: SimState, slot: number, id: string, world?: World): boolean {
  const p = st.players[slot];
  const r = RECIPES.find((q) => q.id === id);
  if (!p || !p.alive || !r || !canCraft(p, r)) return false;
  let ok = true;
  if (id === 'lure') {
    if ((p.lures ?? 0) >= LURE_MAX) ok = false;
    else p.lures = (p.lures ?? 0) + 1;
  } else if (id === 'bandage') {
    if (p.medkits >= 5) ok = false;
    else p.medkits++;
  } else if (id === 'pipe') {
    const frag = p.arsenal.find((w) => w.id === 'frag');
    if (frag) {
      if (frag.reserve >= WEAPONS.frag.reserveMax) ok = false;
      else frag.reserve++;
    } else p.arsenal.push({ id: 'frag', mag: 1, reserve: 0 });
  } else if (id === 'flare') {
    if (p.flares >= FLARE_MAX) ok = false;
    else p.flares++;
  } else if (id === 'ammo') {
    ok = addAmmo(p, 0.5);
  } else if (id === 'bat') {
    // a second bat would only waste the nails
    if (p.nailBat) ok = false;
    else p.nailBat = true;
  } else if (id === 'molotov') {
    const bottle = p.arsenal.find((w) => w.id === 'molotov');
    if (bottle) {
      if (bottle.mag + bottle.reserve >= WEAPONS.molotov.reserveMax) ok = false;
      else if (bottle.mag <= 0) bottle.mag = 1;
      else bottle.reserve++;
    } else p.arsenal.push({ id: 'molotov', mag: 1, reserve: 0 });
  } else if (id === 'board') {
    if (!world || !boardUp(st, world, p)) {
      p.lootMsg = 'STAND IN A DOORWAY';
      p.lootT = 1.6;
      return false;
    }
  }
  if (!ok) return false;
  for (const k of Object.keys(r.cost) as Mat[]) p.mats![k] = (p.mats![k] ?? 0) - r.cost[k]!;
  p.lootMsg = `MADE ${r.name}`;
  p.lootT = 1.8;
  addEvent(st, { t: 'pickup', x: p.x, y: p.y, kind: 'ammo' });
  return true;
}

