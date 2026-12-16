import { mulberry32 } from '../core';
import { clearFloorSpot } from './furniture';
import { isRotated } from './geom';
import type { FloorWeapon, SimState, WeaponId, World, WorldRect } from './types';

/* ============================================================
   loot that is not in a crate: the gun shop's stock and guns
   left lying in rooms around town. Placed once per run from
   the seed with a private generator, so the fight's RNG and
   every other placement stay exactly as they were.
   ============================================================ */

/** The building that sells guns: the old car wash lot on the market street,
    signed GUN SHOP; failing that, the smallest street shop. */
export function gunShop(world: World): WorldRect | null {
  const named = world.rects.find((b) => b.kind === 'building' && b.tag === 'carwash' && b.interior &&
    b.rooms?.some((r) => r.style === 'shop' && !r.angle));
  if (named) return named;
  let best: WorldRect | null = null;
  for (const b of world.rects) {
    if (b.kind !== 'building' || b.use !== 'shop' || !b.interior || !b.rooms) continue;
    if (isRotated(b)) continue;
    if (!b.rooms.some((r) => r.style === 'shop' && !r.angle)) continue;
    if (!best || b.w * b.h < best.w * best.h) best = b;
  }
  return best;
}

const SHOP_GUNS: { id: WeaponId; price: number }[] = [
  { id: 'smg', price: 170 },
  { id: 'shotgun', price: 320 },
  { id: 'rifle', price: 480 },
  { id: 'frag', price: 130 },
  { id: 'smoke', price: 90 }
];

/** What a room of each building type is likely to hide. */
const FINDS: Record<string, { id: WeaponId; w: number }[]> = {
  house: [{ id: 'shotgun', w: 5 }, { id: 'smg', w: 2 }, { id: 'rifle', w: 2 }, { id: 'frag', w: 1 }],
  office: [{ id: 'smg', w: 3 }, { id: 'smoke', w: 2 }, { id: 'frag', w: 1 }],
  warehouse: [{ id: 'shotgun', w: 2 }, { id: 'frag', w: 3 }, { id: 'rifle', w: 1 }],
  clinic: [{ id: 'smoke', w: 3 }, { id: 'smg', w: 1 }],
  diner: [{ id: 'shotgun', w: 3 }],
  shop: [{ id: 'smg', w: 2 }, { id: 'shotgun', w: 2 }]
};
/** The chance a building of each type has a gun lying in it. */
/** Tagged buildings that override their trade's finds. */
const TAG_FINDS: Record<string, { id: WeaponId; w: number }[]> = {
  police: [{ id: 'rifle', w: 3 }, { id: 'shotgun', w: 3 }, { id: 'smg', w: 2 }]
};
const FIND_CHANCE: Record<string, number> = {
  house: 0.4, office: 0.8, warehouse: 1, clinic: 0.6, diner: 0.7, shop: 0.5
};

export function placeLoot(st: SimState, world: World, nextId: () => number): void {
  const rand = mulberry32((st.seed ^ 0x6a11c0de) >>> 0);
  const shop = gunShop(world);

  /* ---- the gun shop: four guns on the back wall, two repeat shelves ---- */
  if (shop) {
    const room = shop.rooms!.find((r) => r.style === 'shop' && !r.angle)!;
    const pool = [...SHOP_GUNS];
    const picks: { id: WeaponId; price: number }[] = [];
    while (picks.length < 4 && pool.length > 0) {
      picks.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
    }
    const items: { weapon: WeaponId; price: number; stock?: 'ammo' | 'lure' }[] = picks.map((g) => ({
      weapon: g.id, price: Math.round(g.price * (0.8 + rand() * 0.4) / 5) * 5
    }));
    items.push({ weapon: 'pistol', price: 40, stock: 'ammo' });
    items.push({ weapon: 'pistol', price: 35, stock: 'lure' });
    const step = room.w / (items.length + 1);
    items.forEach((it, i) => {
      st.weaponWalls.push({
        id: nextId(), x: room.x + step * (i + 1), y: room.y + 16,
        nx: 0, ny: 1, angle: 0, weapon: it.weapon, price: it.price, sold: false, shop: true,
        ...(it.stock ? { stock: it.stock } : {})
      });
    });
  }

  /* ---- guns left lying around town ---- */
  const found: FloorWeapon[] = (st.floorWeapons = []);
  for (const b of world.rects) {
    if (b.kind !== 'building' || !b.interior || !b.rooms || b.rooms.length === 0) continue;
    if (b === shop) continue;
    const use = String(b.use);
    const tagged = b.tag ? TAG_FINDS[b.tag] : undefined;
    const table = tagged ?? FINDS[use];
    const chance = tagged ? 1 : FIND_CHANCE[use] ?? 0;
    const roll = rand();
    const roomPick = rand();
    const kindPick = rand();
    const angle = rand() * Math.PI * 2;
    if (!table || roll >= chance) continue;
    // bathrooms and stairwells are passed through, not searched
    const rooms = b.rooms.filter((r) => r.style !== 'bath' && r.style !== 'stairwell');
    if (rooms.length === 0) continue;
    const room = rooms[Math.floor(roomPick * rooms.length)];
    let total = 0;
    for (const t of table) total += t.w;
    let k = kindPick * total;
    let weapon = table[0].id;
    for (const t of table) {
      k -= t.w;
      if (k <= 0) {
        weapon = t.id;
        break;
      }
    }
    const spot = clearFloorSpot(world, room, room.x + room.w / 2, room.y + room.h / 2, 18, 12);
    if (!spot.clear) continue;
    found.push({ id: nextId(), x: spot.x, y: spot.y, angle, weapon, taken: false });
  }
}
