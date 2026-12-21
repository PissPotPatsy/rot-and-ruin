"""Cut, clean and encode the game's recorded sounds.

Usage: python3 -I scripts/cutsfx.py <outdir>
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


def main(out):
    os.makedirs(out, exist_ok=True)
    total = 0
    for name, spec in CLIPS.items():
        src, start, length, fade_from = spec[:4]
        x = load(src)
        s = first_onset(x) if start is None else max(0, int((start - 0.006) * SR))
        seg = x[s:s + int(length * SR)].copy()
        n = len(seg)
        fi = int(0.003 * SR)
        seg[:fi] *= np.linspace(0, 1, fi)
        f0 = int(n * fade_from)
        seg[f0:] *= 0.5 * (1 + np.cos(np.linspace(0, np.pi, n - f0)))
        seg = highpass(seg)
        if len(spec) > 4 and spec[4] == "comp":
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
