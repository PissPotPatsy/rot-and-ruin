# Plan: town layout pass, parking, and base building

## Status (2026-12-16, second build)

Done:
- Parking: driveways for houses with room for one, side lots for shops,
  offices, the clinic and the diner, with parked cars. Strips stop at the kerb
  and never cross a road, a path or another lot (the layout gate checks this).
- The hardware store and police station have interiors (compact side-hall
  shells), with their own loot: hardware staples and police guns.
- Barricades: BOARD UP on any street doorway. A runtime obstacle with hit
  points that zombies bash; people climb over it. Saved with the run.

Still open: lots-first generation (below), one recipe per building type, the
motel, cinema, bank and gas station interiors, driveways for the angled
houses, and the claim / stockpile / rest half of base building.

## 1. Building layout pass

### What looks off today

- Houses sit in rows with the same depth and setback; corner and angled homes
  exist but the street still reads as a grid of identical lots.
- Most non-house buildings on the east row (BANK, HARDWARE, ST. MARY'S, POST
  OFFICE, POLICE, MOTEL, CINEMA, GAS) are closed blocks with no interior.
- Shops and offices share one room recipe (shop floor, stock, break, bath,
  stairwell), so a diner, a supermarket and a general store feel alike inside.
- Lots have no driveways, car parks or loading bays, so parked cars are street
  props, not part of a building.

### Approach

1. **Lots first, buildings second.** Generate lots along each road polyline
   (frontage, depth and setback per district), then place a building inside
   each lot. Every lot owns its driveway or car park, so parking always matches
   a building.
2. **One recipe per building type.** Give each use its own room program:
   - house: entry, living, kitchen, 1–3 bedrooms, bath, optional garage
   - diner: dining room with booths, counter, kitchen, cooler, office
   - supermarket: aisles of shelving, checkout row, stock room, loading bay
   - hardware: aisle shelving, tool wall, lumber yard out back, office
   - gun shop: counter, locked cage, back room
   - police: front desk, offices, locker room, armoury, cells
   - clinic and pharmacy: waiting room, exams, dispensary
   - motel: a row of small rooms facing a car park
   - gas station: a small shop, canopy and pumps, its own lot
3. **Uniqueness without chaos.** Each recipe draws footprint, room order,
   mirroring and furniture style from the lot seed, so no two buildings of the
   same type share a plan. Rules (door to street, bathroom off a hall, kitchen
   beside the dining room) keep them believable.
4. **Parking per type:** houses get a driveway, sometimes with a car in it;
   shops get a front car park sized to the frontage; the supermarket and the
   motel get large marked lots; industrial units get loading bays. Parked cars
   use the existing car props and colliders.
5. **Open the east row.** Give BANK, HARDWARE, POLICE, MOTEL, CINEMA and GAS
   interiors using the recipes above. HARDWARE becomes the best crafting
   source; POLICE becomes the best place for guns and ammo.

### How to land it safely

- Build it behind a flag (`townV2`) so the old generator stays the default
  until the new one passes every gate.
- Refresh the generation golden once, on purpose, and re-pin the feeding and
  corpse rooms in the same commit.
- Add a layout audit for lots: every building has street access, every lot
  has parking that does not block a door, and no car overlaps a wall.
- Walk every building type in the stills harness (inside and out, day and
  night) before switching the flag.

## 2. Base building (Project Zomboid style)

### The loop

1. **Claim** a building by standing inside it and choosing *Claim* on the craft
   bench. One base per run (one per player in co-op, or a shared one).
2. **Barricade** doors and windows with planks (new material: `wood`, found in
   the hardware lumber yard, crates and garages) plus nails. A barricade is a
   runtime wall with hit points. Zombies that reach it stop and bash it.
3. **Stockpile:** a claimed building gets a storage box that keeps materials,
   medkits and ammo between floors and across resume.
4. **Fortify:** later recipes such as a spike strip at a door, a noise trap
   that fires a lure when tripped, and a generator that lights the base and
   draws the horde at night.
5. **Rest:** inside a sealed base with every opening barricaded, the director
   stops spawning inside view and a slow heal ticks. Waves still come and test
   the barricades.

### Engineering notes

- Runtime solids: the world grid and obstacle index are baked once per seed.
  Barricades need a small runtime overlay that `blocked`, `resolveCircle`,
  `hasLos` and the flow field all consult, rebuilt when a barricade is placed or
  broken. The flow field already rebuilds every 0.22 s, so it picks this up for
  free.
- Doors and windows: the generator knows door positions (`world.doors`).
  Windows would need to be added to the room data so they can be boarded.
- Zombie bash behaviour: a new AI state (`bash`) with its own audio cue, added
  to the lifecycle and audio coverage tables, which the gates require for every
  state.
- Save format: store claimed building id, barricades (position, hp) and the
  stockpile in the run save, validated like the existing blocks.
- Co-op: barricade placement is a sim action, sent from the guest like craft
  and perk picks.

### Order of work

1. Runtime solid overlay and tests (no gameplay change).
2. Wood and planks; barricade a door; bash AI; break and repair.
3. Claim and stockpile.
4. Fortification recipes.
5. Rest and heal rules.
