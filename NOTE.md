# Status note

Date: 2026-12-16
Built for: two phones, landscape, online co-op.

`dist/index.html` is built from the source in this folder. Open it on a phone
(or serve `dist/` over http to install it as an app). Co-op needs both phones
online; on the same Wi-Fi is most reliable. Some mobile networks block the
direct phone-to-phone link; see the TURN notes in the README if that happens.

## New in this build

Gameplay
- **Noisemaker (LURE button, T key):** thrown like a flare, it beeps for 10 s.
  Every zombie in earshot that is not already on a survivor goes to it.
  Bosses ignore it. Start with 2; signal crates, the gun shop and the craft
  bench give more.
- **Gun shop:** the smallest shop on the market street (signed GUN SHOP). It
  stocks four random guns at random prices, plus ammo and noisemaker shelves
  that never run out.
- **Guns around town:** about 14 guns lie in rooms around town (offices, the
  warehouse, the clinic, the diner and some houses). Walk over one to take it.
- **Survivors:** five holdouts start in buildings around town with zombies
  already closing in. You hear their gunfire, and they show on the minimap once
  you're close. Reach one and they follow and fight; their kills pay you. If
  they die, they rise like anyone else.
- **Scavenging and crafting:** stand still beside a shelf, cabinet, desk,
  wardrobe or fridge to search it for scrap, tape, cloth, chemicals, parts and
  nails. Shops and warehouses are the richest. The MAKE button (C key) opens the
  bench without pausing: noisemaker, bandage, pipe bomb, flare, handloads and
  a nail bat.

AI
- Zombies that lost a trail, or never had one, no longer stand frozen on one
  spot. They amble, drift toward the living, and still need to see, hear or
  smell you before they charge. Measured on a phone-sized view: frozen time
  dropped from 90–98% to 4–9%.
- Co-op path-finding: zombies chasing player two follow a path to player two.
  Before, they walked toward player one, closing on player two at ~0 px/s;
  now it's 40–50 px/s.
- Runner and stalker lunges can no longer bite through a thin wall. The boss
  slam no longer hits through walls or dead players, and its charge no longer
  shoves a survivor into a building. Two players squeezing past each other
  can't push one into a wall.

Co-op
- The guest phone used to receive the game events (shots, hits, deaths,
  explosions, sounds) from only one frame in four. Every event now reaches it.
- The guest smooths the world between the host's 15 updates a second instead
  of drawing it in jumps.
- Guest input is validated on the host, so a bad packet can't put NaN into a
  position and wreck the run on both phones.
- The co-op lobby no longer runs off the left edge of a narrow phone.

Visuals
- Ground textures tile seamlessly. The grass, asphalt and concrete used to show
  a grid of squares where the 384 px texture repeated, and ground tiles now
  overlap by a pixel at phone zoom.
- Roofs darken at night. They used to keep their daylight colour at midnight.
- Buildings stay shut to anyone outside them: no peeking through doors, and
  rooms close again when you leave. A downed survivor still sees the room they
  fell in.
- Blood pools no longer vanish mid-fight. When the floor is full, the faintest
  old splatter goes first instead of the oldest mark.
- "TOWN SQUARE" was printed twice on top of itself; now it's printed once.
- The app manifest asks for landscape.

Tests
- `npm test` no longer dies on a fresh checkout at `interiorbatch` (the shots
  folder did not exist yet).
- New gate coverage: the gun shop check inside the `wall` gate. Fingerprint and
  pins refreshed where the town deliberately changed.

## Checks

Every `npm test` gate passes except `feeding`, which was already failing
before this work (see below).

## Known open items

- `feeding`: the `house` and `store` cases fail pixel thresholds tuned on the
  old house layouts (wall paint, debris pixels, and the final pool measured
  under the last bone). The scenes look right in the stills; the measurement
  needs re-tuning or re-pinning to new rooms.
- `npm run bench`: the 0.30 ms sim-step budget is borderline on this machine
  for the original code too (0.29–0.33 ms). Re-baseline on the machine that
  owns the budget.
- Survivors are not saved: a resumed run places fresh holdouts. Followers don't
  come with you to hospital or upper floors.
- Building layouts, parking and base building: see
  `docs/PLAN-buildings-and-bases.md`.
