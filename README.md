# Rot & Ruin

## ▶ [Play now](https://pisspotpatsy.github.io/rot-and-ruin/)

**https://pisspotpatsy.github.io/rot-and-ruin/**: free, no account, no download.
It runs in any modern browser, on a phone or a computer.

**Co-op with a friend anywhere:** both of you open the link and tap
**Online co-op**. One taps **Host a room** and reads out the 5-character code;
the other types it under **Join a night** and taps **Join**. The host then taps
**Start the night**. The phones link directly to each other, so it works best
on Wi-Fi; some mobile networks block the direct link.

**Install it like an app:** open the link on the phone, then *Add to Home
Screen* (Safari's share menu, or the Chrome menu). It opens full screen in
landscape and plays offline (co-op still needs internet).


A top-down co-op zombie survival shooter that runs entirely in the browser. The
street, the loot and the horde are generated at boot: no backend, no accounts, no
tracking.

## Play it on a phone

Every push to `main` builds the game and publishes `dist/` to GitHub Pages
(`.github/workflows/pages.yml`). Open the Pages address on the phone, then
**Add to Home Screen** (Safari share menu, or the Chrome menu). It opens full
screen in landscape and plays offline. For co-op, both phones open the game,
one hosts and reads out the code, the other joins with it.

## Play the build

Open `dist/index.html` — double-click it, or drag it into a browser tab. The
script and styles are inlined, so the game plays offline from any folder, on
desktop or phone, and can be pinned as a bookmark.

`index.html` is the game on its own, but keep the rest of `dist/` next to it: the
manifest, service worker and icons are what let a browser install it as an app.
That install needs the folder served over http, because browsers skip service
workers on `file://`:

```sh
python3 -m http.server -d dist     # http://localhost:8000
```

## Run it locally

Node 20 or newer.

```sh
npm ci          # install dependencies
npm run dev     # http://localhost:3000 with hot reload
```

## Rebuild

```sh
npm run build   # type-check everything, then write dist/index.html
```

`npm run typecheck` runs those checks on their own: the app first, then the
headless frame harness in `scripts/`.

## Performance budget

```sh
npm run bench   # headless frame times and canvas calls, checked by the budget
```

A run fails when a frame time or a canvas-call count is over its limit. Canvas 2D
has no draw-call counter, so the bench counts canvas calls per frame and uses that
count in place of draw calls. Each limit is a measured baseline plus a tolerance:
1% for call counts, because that count repeats exactly; 25% for frame times, and
30% for the cold phone pass, which is the noisiest. Frame times move about 10%
between runs on the shared VM here, and more on a loaded machine. The call count
covers the heavy gameplay frame, the title screen and the dense night. The budget
is in `scripts/budget.ts`. After a deliberate speed change, run the bench three
times on an idle machine, take the median and update the baseline. A different
host needs its own baselines.

## Sound

Every sound in the game is a real recording: guns, reloads, each kind of
zombie's own voice, death and attack, dogs, hits, explosions, the survivor's
cries, footsteps, doors, pickups, the wind and the menus. The title screen has
its own theme, and an in-game theme comes back every few minutes of play (turn
music off under Calibrate). All of it is built into the page, so it still plays
offline. Sources and licences are in [`src/sfx/CREDITS.md`](src/sfx/CREDITS.md):
mostly CC0, plus three CC BY 3.0 packs by Michel Baradari (apollo-music.de).
The old built-in synth sounds only stand in for the first moment after the
first tap, while the recordings decode.

## Controls

Keyboard, mouse or touch — the field manual on the start screen covers the
bindings.

## Two-phone co-op

One phone hosts a room; the other joins with the five-character code. Game data
goes phone to phone over WebRTC. The PeerJS cloud only introduces the phones, so
neither player needs an account. Either phone can use the hospital doors, use
the lift or run the stairs; both screens follow the new floor. The lift opens a
floor picker, so one press reaches any floor from B1 to 3F.

The link pings every second and treats four silent seconds as dead, then the
guest rejoins the same room for up to six tries (about 23 seconds). After that
it returns to the title; the room stays open, so the code can be entered again.
A phone that locks or hides sends an away message, and the partner waits instead
of dropping the link. For networks that block direct links, build with a TURN
relay and optionally your own PeerJS broker:

```sh
VITE_TURN_URL=turn:turn.example.com:3478 \
VITE_TURN_USER=short-lived-user \
VITE_TURN_PASS=short-lived-pass \
VITE_PEER_HOST=peer.example.com \
VITE_PEER_PORT=443 \
VITE_PEER_PATH=/ \
VITE_PEER_SECURE=1 \
VITE_PEER_KEY=peerjs \
  npm run build
```

TURN needs the URL, user and password together; a URL on its own is ignored.
These values are compiled into the page. Do not commit a TURN secret; use a
short-lived credential from your TURN provider. Without the `VITE_PEER_*`
values the game uses the public PeerJS broker.
