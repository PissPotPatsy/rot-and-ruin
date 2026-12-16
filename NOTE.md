# Status note

Date: 2026-12-16
Branch: freebuff/e2a40e9bf94eec4d0c80d0c7

This zip is a full snapshot of the game source and the built `dist` folder.
Changes are not committed.

## What is in this build

- The playfield renderer now draws house roofs from the room view.
  Closed houses show their full roof. Partly opened houses clip the roof to
  the rooms that are still closed.
- House layouts have more variety: wider and deeper footprints, angled and
  corner homes, and real breaks in the rows.
- A new playfield roof check runs in the `visibility` gate.
- `npm run build` passes. The built game is in `dist/index.html` and was
  built from the current source in this zip. The open `feeding` test below
  is a test gate failure, not a build error.

## Checks that passed

- Type check and `npm run build`
- `visibility` (includes the new house roof check)
- `housewalk`, `interior`, `interiorbatch`, `interiorbatch2`, `walkin`, `frontage`
- `town` and `layout`
- `generation` with the refreshed golden file
- Shot checks, run with `node scripts/runframes.mjs <mode>`:
  `townmap`, `layoutshots`, `frontageshots`
- `npm test` targets before `feeding` all passed.

## Known open issue

`npm test` failed at the `feeding` target after the house layout changes.
Two cases fail the feeding evidence check:

- `house`: debris pixels, wall paint and wall mark pixels are below the gate.
- `store`: the final blood pool is smaller than the mid-meal pool.

The clinic and upper-floor cases pass. The `corpse` and `online` targets
did not run because the test chain stopped at `feeding`.

## What I am doing next

I am fixing the feeding evidence checks for the `house` and `store` cases
without lowering the gate. After that I will rerun the failed checks,
refresh the affected shots, and repackage the zip.

## How to run

1. Unzip this folder.
2. Open `rot-and-ruin/dist/index.html` in a browser to play the built game.
3. For development: run `npm install`, then `npm run dev`.
4. Run `npm test` to run the full gate chain.
