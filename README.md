# Rot & Ruin

A top-down zombie survival shooter for one or two players. It runs in the
browser on a phone or a computer: free, no account, no download.

## ▶ [Play now](https://pisspotpatsy.github.io/rot-and-ruin/)

**Put it on your phone:** open the link, then choose **Add to Home Screen** from
Safari's share menu or the Chrome menu. It opens full screen in landscape and
works offline.

**Play co-op:** both players open the link and tap **Online co-op**.

1. One player taps **Host a room** and reads out the 5-character code.
2. The other types it under **Join a night** and taps **Join**.
3. The host taps **Start the night**.

If your partner goes down, get to them and stand still to pick them up.

Co-op needs internet and works best on Wi-Fi.

## Controls

On a phone, use the on-screen sticks and buttons. On a computer:

| Key | Action |
| --- | --- |
| W A S D | Move |
| Mouse | Aim, hold to fire |
| Shift / Space | Sprint / dodge |
| R | Reload |
| 1–7 or Tab | Change weapon |
| Q | Melee |
| E | Use a medkit, buy or swap a gun, open hospital doors |
| F / G / T | Flashlight / flare / noisemaker |
| C | Craft |
| Esc | Pause |

The **Field manual** on the start screen has the full list.

## Run your own copy on GitHub

1. Press **Fork** at the top of this page. If you already have a repo called
   `rot-and-ruin`, rename the old one first (its **Settings → General**).
2. In your fork, open the **Actions** tab and enable workflows.
3. Go to **Settings → Pages** and set **Source** to **GitHub Actions**.
4. Go to **Actions → pages → Run workflow**.

After a few minutes the game is at `https://YOUR-USERNAME.github.io/rot-and-ruin/`.
Change the **Play now** link above to that address. Every push to `main` updates
the game, and **Sync fork** pulls in new versions from here.

## Change the game

Needs Node 20 or newer.

```sh
npm ci          # install
npm run dev     # play it at http://localhost:3000
npm test        # run the checks
npm run build   # write the finished game to dist/
```

More detail, including co-op on networks that block it, is in
[docs/DEVELOPING.md](docs/DEVELOPING.md).
