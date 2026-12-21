"""Cut, clean and encode the game's recorded sounds.

Usage: python3 -I scripts/cutsfx.py <outdir> [clip names...]
The source paths below are where the CC0 downloads were unpacked (see
src/sfx/CREDITS.md for the pages); point them at your own copies to re-cut.
Each clip: source file, start (s), length (s), fade-out start (fraction of
length). Audio is read through ffmpeg as mono float, trimmed, given a 3 ms
fade in and a cosine fade out, high-passed at 40 Hz, peak-normalised to
-1 dBFS and written as mono MP3 (32 kHz, VBR). Prints size and early RMS.
"""
import os
import subprocess
import sys

import numpy as np

SR = 32000
LIB = "/home/claude/sfx-x/Prepared_SFX_Library/Prepared SFX Library"
RAW = "/home/claude/sfx-raw"
DOG = "/home/claude/sfx-x/dog"
KEN = "/home/claude/sfx-x2/OGG"
X = "/home/claude/dlx"
Z = f"{X}/zombies/zombies"
AP = f"{X}/arcade/Voice Effects Zombie-Skeleton-Monster Human Male"
C1 = f"{X}/creature1"
C2 = f"{X}/creature2"
BM = f"{X}/baradari-mon/monster"
BH = f"{X}/baradari-hum/player"
GH = f"{X}/ghost/qubodup-GhostMoans/wav"
TR = f"{X}/troll"
BR = f"{X}/breaking"
SL = f"{X}/slime"
UI = f"{X}/ui/Audio"
UI2 = f"{X}/ui2"
HT = f"{X}/hits/hits"
SQ = f"{X}/squish/impsplat"
SP = f"{X}/splatter/extreme_splatter"
SW = f"{X}/swishes/swishes"
LU = f"{X}/levelup"

# name: (source, start, length, fade_from) ; start None = auto (first onset - 6 ms)
CLIPS = {
    # guns: one isolated report each, with the room tail
    "pistol1": (f"{LIB}/Walther PPQ/X_31P.wav", 1.084, 0.70, 0.35),
    "pistol2": (f"{LIB}/Walther PPQ/X_31P.wav", 5.241, 0.70, 0.35),
    "pistol3": (f"{LIB}/Walther PPQ/X_39P.wav", 6.443, 0.70, 0.35),
    "smg1": (f"{LIB}/Carl Gustav M45/G_31P.wav", 0.308, 0.55, 0.30),
    "smg2": (f"{LIB}/Carl Gustav M45/G_31P.wav", 3.499, 0.55, 0.30),
    "smg3": (f"{LIB}/Carl Gustav M45/G_31P.wav", 6.726, 0.55, 0.30),
    "shotgun1": (f"{LIB}/Mossberg/N_30P.wav", 1.695, 1.05, 0.35),
    "shotgun2": (f"{LIB}/Mossberg/N_30P.wav", 4.959, 1.05, 0.35),
    "rifle1": (f"{LIB}/AR-15/D_24P.wav", 0.547, 0.80, 0.35),
    "rifle2": (f"{LIB}/AR-15/D_24P.wav", 3.909, 0.80, 0.35),
    "rifle3": (f"{LIB}/AR-15/D_32P.wav", 0.702, 0.80, 0.35),
    # reloads and the pump
    "reloadPistol": (f"{RAW}/gunreload1.wav", None, 1.55, 0.92, "comp"),
    "reloadRifle": (f"{RAW}/assaultriflereload1_0.wav", None, 1.52, 0.92, "comp"),
    "pump": (f"{RAW}/shotguncock_0.wav", None, 0.47, 0.85),
    # the dead
    "zombie1": (f"{RAW}/01_zombey.mp3", None, 1.08, 0.75),
    "zombie2": (f"{RAW}/02_zombey.mp3", None, 1.12, 0.75),
    "zombie3": (f"{RAW}/03_zombey.mp3", None, 1.10, 0.75),
    "zombie4": (f"{RAW}/04_zombey_0.mp3", None, 1.22, 0.75),
    "zombie5": (f"{RAW}/06_zombey.mp3", None, 1.30, 0.75),
    "zombie6": (f"{RAW}/07_zombey.mp3", None, 1.50, 0.75),
    # dogs
    "dogGrowl": (f"{DOG}_0/dog/dog-growl.flac", None, 0.58, 0.75),
    "dogGrumble": (f"{DOG}_0/dog/dog-grumble.flac", None, 0.60, 0.75),
    "dogSnarl": (f"{DOG}_0/dog/dog-snarl.flac", None, 0.70, 0.75),
    "dogGrowl2": (f"{RAW}/dog-growl.ogg", None, 0.60, 0.75),
    "dogBark1": (f"{DOG}/Dog/Dog Bark 1.wav", None, 0.21, 0.70),
    "dogBark2": (f"{DOG}/Dog/Dog Bark 2.wav", None, 0.33, 0.70),
    "dogBark3": (f"{DOG}/Dog/Dog Bark.wav", None, 0.39, 0.70),
    # feet, cloth, glass, doors
    "step1": (f"{KEN}/footstep00.ogg", None, 0.30, 0.6),
    "step2": (f"{KEN}/footstep02.ogg", None, 0.30, 0.6),
    "step3": (f"{KEN}/footstep05.ogg", None, 0.30, 0.6),
    "step4": (f"{KEN}/footstep07.ogg", None, 0.30, 0.6),
    "cloth": (f"{KEN}/clothBelt.ogg", None, 0.45, 0.7),
    "toss": (f"{KEN}/cloth1.ogg", None, 0.40, 0.7),
    "glass": ("/home/claude/sfx-raw2/glass_breaking.wav", None, 0.95, 0.55),
    "doorClose": (f"{KEN}/doorClose_2.ogg", None, 0.60, 0.7),
}

# ---- second pass (2026-12-21): every kind its own voice, and the rest of the mix
def _whole(path, fade=0.8, *flags):
    return (path, None, None, fade, *flags)

def _many(prefix, paths, fade=0.8):
    return {f"{prefix}{i + 1}": _whole(p, fade) for i, p in enumerate(paths)}

CLIPS.update(_many("vShambler", [f"{Z}/zombie-{n}.wav" for n in (1, 3, 4, 15, 20, 21, 22)]))
CLIPS.update(_many("dShambler", [f"{AP}/zombieDeath1.wav", f"{AP}/zombieDeath3.wav"]))
CLIPS.update(_many("aShambler", [f"{AP}/zombieYell8.wav", f"{Z}/zombie-24.wav"]))
CLIPS.update(_many("vRunner", [f"{AP}/zombieYell{n}.wav" for n in (1, 2, 3, 4, 5, 9)] + [f"{Z}/zombie-10.wav", f"{Z}/zombie-13.wav"]))
CLIPS.update(_many("dRunner", [f"{AP}/zombieDeath2.wav", f"{AP}/zombieDeath4.wav"]))
CLIPS.update(_many("aRunner", [f"{AP}/zombieYell7.wav", f"{Z}/zombie-11.wav"]))
CLIPS.update(_many("vBrute", [f"{C1}/roar_02.ogg", f"{C2}/roar_06.ogg", f"{C2}/grunt_06.ogg", f"{C2}/grunt_08.ogg", f"{C1}/grunt_03.ogg"]))
CLIPS.update(_many("dBrute", [f"{BM}/deathr.wav", f"{BM}/deaths.wav"]))
CLIPS.update(_many("aBrute", [f"{C1}/roar_01.ogg", f"{C2}/grunt_07.ogg"]))
CLIPS.update(_many("vSpitter", [f"{C1}/burble_01.ogg", f"{C1}/burble_02.ogg", f"{C1}/burp_01.ogg", f"{C2}/slime_08.ogg"]))
CLIPS.update(_many("dSpitter", [f"{C2}/die_03.ogg", f"{BM}/deathd.wav"]))
CLIPS.update(_many("aSpitter", [f"{C1}/spit_02.ogg"]))
CLIPS.update(_many("spit", [f"{C1}/spit_01.ogg", f"{C1}/spit_03.ogg"]))
CLIPS.update(_many("vScreamer", [f"{C1}/scream_02.ogg", f"{C1}/alien_03.ogg", f"{C1}/howl.ogg"]))
CLIPS.update(_many("dScreamer", [f"{C2}/die_02.ogg", f"{C2}/die_04.ogg"]))
CLIPS.update(_many("aScreamer", [f"{C2}/alien_08.ogg"]))
for i, st in enumerate((0.45, 3.1, 6.2)):
    CLIPS[f"scream{i + 1}"] = (f"{X}/scream/scream_horror1_0.mp3", st, 1.3, 0.6)
CLIPS.update(_many("vBloater", [f"{Z}/zombie-16.wav", f"{Z}/zombie-18.wav", f"{C1}/burp_02.ogg"]))
CLIPS.update(_many("dBloater", [f"{BM}/deathb.wav"]))
CLIPS["aBloater1"] = (f"{C1}/burp_01.ogg", None, 0.45, 0.6)
CLIPS["vStalker1"] = (f"{GH}/qubodup-GhostMoan05.wav", None, 1.7, 0.7)
CLIPS["vStalker2"] = (f"{GH}/qubodup-GhostMoan01.wav", None, 1.5, 0.6)
CLIPS["vStalker3"] = _whole(f"{C1}/breath.ogg")
CLIPS["vStalker4"] = _whole(f"{C2}/breath_02.ogg")
CLIPS.update(_many("dStalker", [f"{BM}/deathe.wav"]))
CLIPS.update(_many("aStalker", [f"{C2}/alien_12.ogg"]))
for i, (st, ln) in enumerate(((6.91, 1.55), (14.10, 1.6), (16.82, 1.6), (21.69, 1.6))):
    CLIPS[f"vBallbag{i + 1}"] = (f"{TR}/troll-idle-noises_0.ogg", st, ln, 0.7)
CLIPS["dBallbag1"] = (f"{TR}/troll-roars_0.ogg", 7.08, 1.63, 0.7)
CLIPS["aBallbag1"] = (f"{TR}/troll-roars_0.ogg", 9.37, 0.82, 0.7)
CLIPS.update(_many("vSkitter", [f"{C1}/bug_04.ogg", f"{C2}/bug_10.ogg", f"{C2}/bug_12.ogg", f"{C2}/bug_08.ogg", f"{C1}/bug_01.ogg"]))
CLIPS.update(_many("dSkitter", [f"{C2}/bug_05.ogg", f"{C2}/bug_13.ogg"]))
CLIPS.update(_many("aSkitter", [f"{C1}/bug_02.ogg", f"{C2}/attack_01.ogg"]))
CLIPS.update(_many("vBaby", [f"{X}/baby/baby01.ogg", f"{C1}/cute_03.ogg", f"{C1}/cute_09.ogg", f"{C1}/cute_05.ogg"]))
CLIPS.update(_many("dBaby", [f"{C2}/die_01.ogg"]))
CLIPS.update(_many("aBaby", [f"{C1}/hurt_03.ogg"]))
CLIPS.update(_many("vAbomination", [f"{C2}/roar_04.ogg", f"{C2}/roar_05.ogg", f"{C1}/monster_07.ogg", f"{C2}/monster_20.ogg"]))
CLIPS["vAbomination5"] = (f"{TR}/troll-roars_0.ogg", 1.86, 1.06, 0.7)
CLIPS["dAbomination1"] = (f"{TR}/troll-roars_0.ogg", 0.02, 1.0, 0.7)
CLIPS["dAbomination2"] = (f"{TR}/troll-roars_0.ogg", 3.60, 1.04, 0.7)
CLIPS["aAbomination1"] = (f"{TR}/troll-roars_0.ogg", 5.35, 1.01, 0.7)
CLIPS["dDog1"] = (f"{DOG}/Dog/Sad Dog.wav", None, 0.7, 0.5)
# the player
CLIPS.update(_many("pain", [f"{BH}/pain{n}.wav" for n in range(1, 7)]))
CLIPS.update(_many("die", [f"{BH}/die1.wav", f"{BH}/die2.wav"]))
CLIPS["heart1"] = (f"{X}/heart/heartbeat_slow_0.wav", 0.0, 0.62, 0.7)
CLIPS["breath1"] = (f"{X}/breath/breathing_tired.wav", 0.0, 1.6, 0.8)
CLIPS["breath2"] = (f"{X}/breath/breathing_tired.wav", 1.58, 1.58, 0.8)
# hits, gore, swings, falls
CLIPS.update(_many("punch", [f"{HT}/hit{n:02d}.mp3.flac" for n in (20, 35, 2, 7)], 0.4))
CLIPS.update(_many("crit", [f"{HT}/hit{n:02d}.mp3.flac" for n in (9, 11)], 0.4))
CLIPS.update(_many("splat", [f"{SQ}/impactsplat0{n}.mp3.flac" for n in (1, 2, 3, 4, 5, 6)], 0.5))
CLIPS["gore1"] = (f"{SP}/crack11.mp3.flac", None, 1.2, 0.5)
CLIPS["gore2"] = (f"{SP}/crack12.mp3.flac", None, 1.2, 0.5)
CLIPS.update(_many("hitWood", [f"{BR}/bfh1_wood_hit_0{n}.ogg" for n in (1, 2, 3)], 0.6))
CLIPS.update(_many("hitMetal", [f"{BR}/bfh1_metal_hit_0{n}.ogg" for n in (1, 2, 3, 4)], 0.6))
CLIPS.update(_many("hitGlass", [f"{BR}/bfh1_glass_hit_0{n}.ogg" for n in (1, 2)] + [f"{BR}/bfh1_glass_breaking_01.ogg"], 0.6))
CLIPS.update(_many("fall", [f"{BR}/bfh1_falling_0{n}.ogg" for n in (1, 2, 3)], 0.6))
CLIPS.update(_many("swish", [f"{SW}/swish-{n}.wav" for n in (1, 3, 4, 7, 8, 9)], 0.6))
CLIPS.update(_many("casing", [f"{BR}/bfh1_metal_hit_0{n}.ogg" for n in (5, 6)], 0.3))
CLIPS.update(_many("shell", [f"{KEN}/beltHandle1.ogg", f"{KEN}/beltHandle2.ogg"], 0.7))
# explosions, fire, acid
CLIPS["boom1"] = (f"{X}/explosions/explosions/explode.wav", None, None, 0.5)
CLIPS["boomSmall1"] = (f"{X}/explosions/explosions/explodemini.wav", None, None, 0.5)
CLIPS["fire1"] = (f"{X}/fire/fire-1.wav", None, 1.6, 0.5)
CLIPS["stomp1"] = (f"{C2}/stomp_01.ogg", None, None, 0.7)
CLIPS.update(_many("slime", [f"{SL}/slime_01.ogg", f"{SL}/slime_05.ogg", f"{SL}/slime_10.ogg"], 0.7))
CLIPS.update(_many("bubble", [f"{SL}/bubble_01.ogg", f"{SL}/bubble_02.ogg", f"{SL}/bubble_03.ogg"], 0.7))
CLIPS.update(_many("eat", [f"{C1}/eat_01.ogg", f"{C1}/eat_02.ogg", f"{C1}/eat_04.ogg"], 0.7))
CLIPS["howl1"] = (f"{C1}/howl.ogg", None, None, 0.7)
CLIPS["rise1"] = (f"{Z}/zombie-17.wav", None, None, 0.8)
CLIPS["moan1"] = (f"{GH}/qubodup-GhostMoan01.wav", None, 3.0, 0.6)
CLIPS["moan2"] = (f"{GH}/qubodup-GhostMoan05.wav", None, None, 0.6)
# interface, pickups, gear
CLIPS.update(_many("click", [f"{UI}/click_00{n}.ogg" for n in (1, 2, 3)], 0.8))
CLIPS["bong1"] = (f"{UI}/bong_001.ogg", None, None, 0.8)
CLIPS.update(_many("confirm", [f"{UI}/confirmation_001.ogg", f"{UI}/confirmation_002.ogg"], 0.8))
CLIPS["tick1"] = (f"{UI}/tick_001.ogg", None, None, 0.8)
CLIPS.update(_many("flashClick", [f"{UI2}/switch3.wav", f"{UI2}/switch7.wav"], 0.8))
CLIPS["dryClick1"] = (f"{X}/metal/metal_interactions/metal_button_press1.wav", None, None, 0.8)
CLIPS["gunGrab1"] = (f"{X}/metal/metal_interactions/metal_interaction1.wav", None, None, 0.8)
CLIPS.update(_many("coins", [f"{KEN}/handleCoins.ogg", f"{KEN}/handleCoins2.ogg"], 0.8))
CLIPS["latch1"] = (f"{KEN}/metalLatch.ogg", None, None, 0.8)
CLIPS["leather1"] = (f"{KEN}/handleSmallLeather2.ogg", None, None, 0.8)
CLIPS["creak1"] = (f"{KEN}/creak1.ogg", None, None, 0.8)
CLIPS["beep1"] = (f"{X}/beep/beep.wav", None, None, 0.9)
CLIPS["ready1"] = (f"{LU}/Rise02.aif", None, 0.9, 0.6)
CLIPS["levelUp1"] = (f"{LU}/Rise04.aif", None, 1.6, 0.6)
# beds: seamless loops
CLIPS["windLoop"] = (f"{X}/wind/wind/Wind.ogg", 0.35, 5.6, 1.0, "loop")
CLIPS["dreadLoop"] = (f"{GH}/qubodup-GhostMoan02.wav", 0.0, 5.0, 1.0, "loop")
CLIPS["feedLoop"] = ("concat", [f"{C1}/eat_01.ogg", f"{SQ}/impactsplat03.mp3.flac", f"{C1}/eat_04.ogg", f"{SQ}/impactsplat06.mp3.flac", f"{C1}/eat_02.ogg"], None, 1.0, "loop")


def load(path):
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
        capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def first_onset(x):
    pk = np.abs(x).max() or 1.0
    idx = np.argmax(np.abs(x) > pk * 0.06)
    return max(0, idx - int(SR * 0.006))


def highpass(x, fc=40.0):
    a = np.exp(-2 * np.pi * fc / SR)
    y = np.empty_like(x)
    prev_x = prev_y = 0.0
    for i, v in enumerate(x):
        prev_y = a * (prev_y + v - prev_x)
        prev_x = v
        y[i] = prev_y
    return y


def compress(x, ratio=3.0, max_boost_db=20.0):
    """Lift the quiet clicks of a reload toward its loudest hit."""
    win = int(SR * 0.012)
    env = np.sqrt(np.convolve(x * x, np.ones(win) / win, mode="same")) + 1e-6
    ref = env.max()
    db = 20 * np.log10(env / ref)
    gain_db = np.minimum(-db * (1 - 1 / ratio), max_boost_db)
    gain_db[db < -48] = 0.0  # leave the room noise alone
    smooth = np.convolve(gain_db, np.ones(win * 2) / (win * 2), mode="same")
    return x * 10 ** (smooth / 20)


def make_loop(x, xf=0.35):
    """Crossfade the tail into the head so the clip loops without a click."""
    n = int(xf * SR)
    if len(x) < 3 * n:
        return x
    head, body, tail = x[:n], x[n:-n], x[-n:]
    w = np.linspace(0, 1, n)
    return np.concatenate([body, tail * (1 - w) + head * w])


def main(out):
    os.makedirs(out, exist_ok=True)
    total = 0
    only = set(sys.argv[2:])
    for name, spec in CLIPS.items():
        if only and name not in only:
            continue
        src, start, length, fade_from = spec[:4]
        flags = spec[4:]
        if src == "concat":
            parts = [load(p) for p in start]
            parts = [p[first_onset(p):] for p in parts]
            x = np.concatenate([np.concatenate([p, np.zeros(int(0.03 * SR))]) for p in parts])
            start = 0.0
        else:
            x = load(src)
        s = first_onset(x) if start is None else max(0, int((start - 0.006) * SR))
        seg = x[s:] if length is None else x[s:s + int(length * SR)]
        seg = seg.copy()
        # drop the quiet tail of a whole file
        env = np.abs(seg)
        tail = np.nonzero(env > env.max() * 0.01)[0]
        if length is None and "loop" not in flags and len(tail):
            seg = seg[:min(len(seg), tail[-1] + int(0.03 * SR))]
        n = len(seg)
        if "loop" in flags:
            seg = make_loop(seg)
            n = len(seg)
        else:
            fi = int(0.003 * SR)
            seg[:fi] *= np.linspace(0, 1, fi)
            f0 = int(n * fade_from)
            seg[f0:] *= 0.5 * (1 + np.cos(np.linspace(0, np.pi, n - f0)))
        seg = highpass(seg)
        if "comp" in flags:
            seg = compress(seg)
        seg *= 10 ** (-1 / 20) / (np.abs(seg).max() or 1.0)
        rms = np.sqrt(np.mean(seg[:int(0.15 * SR)] ** 2))
        pcm = (np.clip(seg, -1, 1) * 32767).astype("<i2").tobytes()
        dst = os.path.join(out, name + ".mp3")
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "-",
             "-c:a", "libmp3lame", "-q:a", "6", dst],
            input=pcm, check=True)
        size = os.path.getsize(dst)
        total += size
        print(f"{name:13s} {n / SR:5.2f}s  rms150 {20 * np.log10(rms + 1e-9):6.1f} dB  {size / 1024:5.1f} KB")
    print(f"total {total / 1024:.1f} KB in {len(CLIPS)} clips")


if __name__ == "__main__":
    main(sys.argv[1])
