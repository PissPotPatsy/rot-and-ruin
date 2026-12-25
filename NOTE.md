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
- **Auto-attack (Settings, on by default):** when a zombie is in range of the
  weapon in hand, in front of you and in clear sight, you attack it without
  touching the trigger. On a phone your survivor faces the way you run, so
  running at a zombie fights it. It never fires through walls or at things
  behind you, never wastes thrown weapons, and stops when a gun is empty.
- **Board up doors:** stand in any doorway on the street and make BOARD UP
  (2 scrap, 2 nails). Zombies have to bash through: four walkers took about
  11 s instead of 3 s in the test, and brutes break planks fast. You and your
  partner climb over your own planks at half speed. Barricades are saved.
- **Survivors are saved** with the run, and followers come with you into
  stores, upstairs and to the hospital.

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

Town
- Every house that has room gets a driveway to the road (21 of 30 on the test
  seed), about half with a car parked in it. Shops, offices, the clinic and
  the diner get a side lot with one or two cars.
- The hardware store and the police station can be entered. The hardware
  store's shelves are the best place for nails, tape and scrap; the police
  station always has a rifle, a shotgun and an SMG lying in it.
- The old car wash on the market street is the GUN SHOP.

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

## Speed and co-op data (later the same morning)

- Phones draw at 1.5x their screen's CSS pixels instead of 2x. On a 160-zombie
  night in Chrome a frame went from 27.1 ms to 18.8 ms. Mouse screens keep 2x.
- Split up, the guest phone is sent only the zombies, bullets, grenades and
  gas within 1800 px of its survivor (bosses always). In the test the guest got
  17 of 84 zombies and each update was 56% of its full size. A dead guest
  still gets everything, so it can watch the host.
- Street lamps cast their shadow shapes once per town instead of every frame.
- Touch right stick: with auto-attack on (the default) it only turns you and
  your gun. You fire by yourself when a zombie is in front of you, in range and
  in sight. Holding a grenade, let go of the stick to throw it. With auto-attack
  off in Options, the stick fires as it used to. Checked in Chrome with
  `scripts/aimstick-check.py` (no shots with nothing ahead, shots at a zombie
  ahead, none at one behind, one grenade per release).
- The minimap costs about 0.4 ms of JavaScript a frame on a 160-zombie night.

## Speed pass and senses (06:20)

Measured in Chrome at phone size (1.5x, 160 zombies at night, flashlight on):
about 18 ms a frame before this pass, about 14 ms after.
- Phones skip the full-screen film grain: about 3 ms a frame.
- Minimap dots (zombies, survivors, crates, racks, flares) redraw 10 times a
  second into their own layer; the player arrow stays live.
- Zombies more than 1600 px from every living player think every 4th step
  (bosses always at full rate). Normal play with the holdouts: about 0.24 ms
  of simulation a step before, 0.12 ms after.

Senses
- No smell. A zombie knows where you are by sight, by sound, or by touching
  you. Before, anything within 130 px always knew, through walls.
- A screamer rouses others within 600 px (was 1200).
- Sound that passes through a building's walls, doors or barricades keeps a
  quarter of its reach (a pistol fired indoors carries about 225 px outside
  instead of 900); from inside one building into another, a sixteenth.
- Explosions are heard at 8x their blast radius (up to 1600 px).
- Walking is silent; running is heard within 320 px a few times a second
  (the Muffled perk shrinks it like gunfire).

Lighting: the flashlight and each player's own glow reuse last frame's shadow
shape while the player stands still (under a quarter pixel and a fifth of a
degree of change). Standing still, the lighting script went from about 2.7 ms
to 1.5 ms a frame. Fewer flashlight rays on phones was tried and left out:
it saved only about 5%, because wall corners make up most of a beam's cost.

Survivors cost about 4% of the simulation themselves; most of their cost is
the four zombies each holdout starts with, which the far-zombie rule now
handles.

## Second night's fixes (2026-12-17)

- Zombies no longer stick to you. Two causes: dogs, skitters and babies ran
  as fast as a running survivor or faster, and nothing pushed a zombie back
  out of a player's body, so a fast one ended up on top of you. Now a zombie
  can touch you and bite but is pushed back out every step, and no ordinary
  zombie cruises faster than 185 (a running survivor does 206) at any wave.
- Speeds: every zombie 25% slower (dogs too), the ball bag's skitters 50%
  slower; the abomination boss is unchanged. A skitter's cover and flank
  timers doubled to match.
- Loadout: knife (or nail bat), two guns, throwables. A third gun swaps for
  the one in hand and the old one drops with its rounds; standing on a gun
  with both slots full, the use button (+ / E) swaps. Old saves load with two.
- Molotov: crafted from 2 chem, 1 cloth, 1 scrap. It breaks on the first
  wall or zombie, leaves fire for 6.5 s that burns the dead (34/s) and the
  living at a third of that. Breaking glass is heard 700 px away; key 7.
- Sounds: each weapon reloads the way it is built (pistol magazine and slide,
  SMG magazine and charging handle, shotgun shell by shell then the pump,
  rifle bolt and magazine), scaled to the real reload time. Throwables no
  longer play gun clicks when the next one comes out. The nail bat has a
  lower, heavier swing than the knife.
- The weapon panel shows what the switch button changes to next.

## Recorded sounds (2026-12-21)

- The guns, reloads, the dead, dogs, footsteps, cloth, doors and the molotov's
  glass are now real recordings: 35 CC0 clips (196 KB of MP3) in `src/sfx/`,
  credited in `src/sfx/CREDITS.md` and cut by `scripts/cutsfx.py`. Vite inlines
  them, so the game is still one offline HTML file (861 KB, was 589 KB).
- They decode after the first tap (about 80 ms on the audit machine). Until
  then, or on a browser that cannot decode MP3, every cue plays its old
  synthesized sound, so nothing waits on them.
- Guns: pistol is a Walther PPQ, SMG a Carl Gustav M45, shotgun a Mossberg
  with a recorded pump after each shot, rifle an AR-15. In a burst each report
  cuts the last one's tail (per shooter), so automatic fire stays a rattle.
- Reloads are stretched to each weapon's reload time; the shotgun loads its
  shells and ends on the recorded pump.
- The dead groan from six recorded voices, pitched by kind (a brute or the
  abomination lower, babies and skitters higher). Dogs bark when they find
  you, growl while chasing and snarl before the bite.
- Footsteps are recorded boots, muffled on carpet and brighter on tile.
- Levels were measured in Chrome against the synthesized cues (loudest 50 ms):
  guns about 1.2x their old level, the rest within about 1.3x, so the
  critical-cue margins over the ambience still hold (`CLIP_GAIN` in
  `src/audio.ts`).
- The audio gate now also hands test buffers to the sound bus and checks that
  every recorded clip is played by a cue, on the right bus, without the synth
  stacked on top, that a burst keeps one tail, that reloads fit the reload
  time, and that a brute groans lower than a shambler.

## Every sound recorded, and music (2026-12-21, evening)

- Each kind of zombie has its own recorded voice, death and attack (93 clip
  groups in all, 207 clips): shamblers moan, runners yell, brutes and the
  abomination roar, the spitter gurgles, the stalker breathes like a ghost,
  the ballbag behemoth rumbles, skitters chitter, babies coo. The six clips of
  the first pass (one voice pitched per kind) are gone.
- Everything that was still synthesized now plays a recording: bullet hits by
  material, punches and crits, kills, gore, bloater bursts, grenades, barrels,
  slams, smoke, flares, molotov fire, knife and bat swings, dodges, screams,
  spit and acid, the survivor's cries and death, heartbeat and breathing,
  pickups, medkits, cash, the shop, menu clicks, the lift, the lure beep, the
  flashlight, level-up, the night's start, the end of a run, the chewing loop,
  shell casings and shotgun shells, and the wind, room and dread beds.
- Music: the title screen loops "Chill Main Menu music" (HaelDB); in a run,
  "Zombies' March" (yd) comes back once after 50 s and then every 150-240 s of
  play, quieter, and the clock waits while paused. A Music on/off row is under
  Calibrate. The themes stream through an audio element and a gain node (iOS
  ignores an element's own volume), so they cost no decoded memory.
- Sizes: dist/index.html is 3.26 MB (was 0.86 MB): about 1.1 MB of clips and
  0.9 MB of music, base64 in the page. The clips decode in about 0.1 s on the
  audit machine; they take about 30 MB of memory once decoded.
- The synthesized sounds remain only as the fallback for the moment before the
  clips decode. The audio gate now sweeps every event, direct cue, AI state of
  every kind and the beds on fresh buses with test buffers loaded, fails if any
  recording is never played or any cue still builds an oscillator, and checks
  that no two kinds share a voice.
- Levels were measured in Chrome against the synthesized cue each one replaced
  (loudest 50 ms); each kind's voice has its own level (`VOICE_LEVEL`).
- Credits: `src/sfx/CREDITS.md` and a line at the end of the field manual
  (Michel Baradari's packs are CC BY 3.0 and need the credit).

## Deep optimization pass (2026-12-21, night)

Measured first, then one change at a time. Every town change was checked
against an exact hash of eight whole generated towns (all rects, props,
lamps, circles and state): all eight are byte-identical after every step, so
co-op hosts and guests still build the same town from a seed.

| What | Before | After |
| --- | --- | --- |
| Town generation (node, 8 seeds, mean) | 2.3-2.5 s | 1.1-1.2 s |
| Page start to game ready (Chrome, phone size, median of 4) | 2.6 s | 1.6 s |
| Audio mixing for 10 s of a horde gunfight (offline render) | 430-550 ms | 170-200 ms |
| Sounds started in that fight | 827 | about 500 |
| Live gunfight loop, 160 zombies (Chrome, ms/frame, 3 runs) | 5.2-7.3 | 4.9-5.4 |

What changed:

- Town generation: the flood fills walked a fresh array of neighbour pairs per
  cell (most of the cold build); prop relocation, parking strips, clear-floor
  spots, gore spots and street junk each scanned the whole town per candidate
  point and now test only what is near the room, building or spot (each
  prefilter is wider than the test it feeds, so the answers cannot change);
  wall faces are cached per room object as well as per text key.
- Drawing: a body's wall cut-outs are found once, not by walking every town
  rect per body per frame (the top script cost with bodies on screen); a new
  blood stain repaints the street through a per-town bucket index instead of
  walking every prop, rect and tree; buildings and walk-in interiors are listed
  once per town; phones skip the 3-4% overlay warmth pass (an overlay blend
  reads back every pixel; about 1 ms of a 14 ms phone-size night frame).
- Sound: the audio context runs at 32 kHz (every clip is cut at 32 kHz, so
  nothing is lost; a third less mixing and decoded-clip memory); a centred
  voice skips its panner; the same clip group started twice within 30 ms is
  one sound (guns are never thinned; they already keep one tail per shooter).
  The audio gate checks the thinning.
- Simulation: the circle resolver works on local coordinates and sorts its
  short obstacle list in place (it allocated a sort buffer per call). This is
  10-15% in the best runs, inside this machine's run-to-run noise.

Not changed, measured: the detailed enemy rigs are the largest single drawing
cost of a crowded night (about 2.6 ms of 14 ms here, ~560 path calls); caching
them as sprites would change their look and is left for a separate decision.

## Phone pass (2026-12-24)

Controls
- Phones could not pause and could not switch the flashlight off: both were
  keyboard keys only. Two small buttons beside the radar do it now (under it
  when the phone is upright).
- The action buttons have a picture and a word instead of a letter, show how
  many medkits, flares and noisemakers are left, dim when they would do nothing
  and glow when wanted (reload on a nearly empty magazine, HEAL when hurt, USE at
  a door, a rack or a gun on the floor).
- The canvas HUD keeps clear of a notch or camera hole. It drew underneath it.
- The aim marker no longer lands on the wave clock, and the round count no
  longer sits on the magazine bar.
- The menus use the width of a sideways phone: every title button and the co-op
  Join button fit without scrolling. Phones get their own field manual.

Smoothness (`src/phone.ts`, `src/render/quality.ts`)
- A 120 Hz phone drew every picture twice. It now draws 60 a second. A 90 Hz
  screen keeps every refresh, because skipping would leave it at 45.
- Browser frame times wobble by up to a millisecond. In a test with a 0.8 ms
  wobble at 60 Hz, 12-41% of frames ran no game step or two, which looks like a
  stutter. Near-whole gaps are snapped and real drift is paid back: now none do.
- The picture could only soften in a night horde of 100 or more. A phone may now
  step down anywhere after 2 s below 45 fps. The step is undone if it did not
  help (a battery saver holding 30 fps), and climbing back waits longer each
  time it slows again.

Phone
- The screen stays awake during a run and in the co-op lobby. A phone that
  locked while the partner picked an upgrade dropped the link.
- Android: vibration for wounds, the shotgun, blasts, the boss, a level and
  death, and full screen sideways when a run starts. Both can be turned off in
  Options. iPhones offer web pages neither.

Not changed: no rule, number or co-op message. Phones only gained the flashlight
press that keyboards already sent.

`python3 -I scripts/phone-check.py dist/index.html` checks all of this in Chrome.
`python3 -I scripts/embed-check.py dist/index.html` plays it inside a locked-down
frame, as chat and file previews do. Asking for controllers throws there, which
used to stop the game loop; the game now carries on without them.

## Revive and guns (2026-12-25)

Reviving (`src/sim/revive.ts`)
- In co-op, zero health is a fall while a partner stands. The first fall leaves
  20 s, the next 15, then 10, then 8. Standing still beside them for 2.5 s gets
  them up at 35% health with 2 s of grace. The clock waits while someone helps,
  a hit on the helper costs half a second of the work, and walls block it.
- Out of time: the old ending, that survivor is out for the run. Both down, or
  alone: the run is over, as before.
- The horde ignores a body on the ground and turns on whoever is standing.
- A fall carries through a lift and a save on the same clock. An old guest
  build still plays with a new host, but has no picture for a fall.
- Bot pairs over 30 runs: runs got no longer. A helper who was healthy and near
  saved the partner about one time in four.

Guns
- The free pistol beat both bought guns. SMG damage 13 to 18. Shotgun 14 to 18 a
  pellet, 0.80 to 0.72 s between shots, 2.1 to 1.9 s reload, and buckshot goes
  through two bodies. Prices, noise and followers' damage are unchanged.
- Kills a minute, wave 1 / 8 / 15, a steady stream of shamblers: pistol
  98 / 47 / 24, SMG 134 / 61 / 37, shotgun 154 / 80 / 58, rifle 244 / 129 / 75.
  Against one target the shotgun is still the weakest.

## Smoothness pass (2026-12-25)

- Shadows: each wall edge is tried only on the rays between its two ends, not on
  all of them. Same numbers, about 13 times faster. The outline handed to the
  canvas drops points on a straight line (within 0.01 px).
- Ground: a chunk is made ahead of the camera in slices of at most 2 ms a frame
  (`Terrain.prepare`). It used to be made whole in the frame it scrolled into
  view. The farthest chunk is dropped, not the oldest.
- Blood: one splat a frame (a long queue drains faster) instead of all at once.
- The next town is built a house at a time on the title and game-over screens
  (`prepareWorld`), so tapping Play no longer waits for all of it.
- Fixed on the way: paving was painted over blood in the town square, car parks
  and garden paths, and blood in a room vanished when its ground was made again.
  Floors now go first, then blood, then everything else.
- Tried and dropped: adding the lamp glows up on a half-size layer. It measured
  slower and changed the picture.
- `scripts/smoothAudit.ts` (in the `features` gate) holds each of these to the
  same result as doing the work all at once.

## Checks

Every `npm test` gate passes, including `feeding` (re-pinned to the new rooms)
and the new `features` gate (noisemaker, survivors and their save, crafting,
floor guns, auto-attack, barricades, co-op packet packing).

`npm run bench`: render frames are well under budget. The sim step measures
0.35-0.36 ms on the audit machine; the old code measured 0.29-0.33 ms on the
same machine, so the budget baseline moved from 0.24 to 0.30 ms (see
`scripts/budget.ts`). That is still about 2% of a 60 Hz frame.

## Known open items

- Barricades only go on street doorways, not inside stores or upstairs.
- The claim/stockpile/rest half of base building is not in yet; see
  `docs/PLAN-buildings-and-bases.md`.
- Seven houses sit at an angle and have no driveway yet.
