#!/usr/bin/env -S uv run --quiet --with numpy python
"""Анализ шума закадра: где паузы, какие тональные пики в шуме, сколько шума против голоса по полосам.
Печатает готовую строку --filters для tools/montage/voice.py.

    tools/montage/noise_scan.py IN.m4a
    tools/montage/noise_scan.py IN.m4a --hp 70 --nr 8      # частота среза ФВЧ, сила afftdn (0 — без него)

Как читать: пики «+N dB над соседями» ниже ~300 Гц — гул (сеть, вентилятор, вибрация стойки),
их режем узким bandreject; полосы с SNR < 20 дБ выше 2 кГц — шипение, его берёт мягкий afftdn.
ФВЧ ставим ниже основного тона голоса (у мужского ≈ 90–150 Гц): 60–80 Гц.
"""
import argparse
import subprocess

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view as sw

SR = 48000


def load(p):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                       capture_output=True, check=True)
    return np.frombuffer(r.stdout, np.float32)


def spectrum(seg, n=32768):
    hop = n // 4
    fr = [np.abs(np.fft.rfft(seg[i:i + n] * np.hanning(n))) ** 2 for i in range(0, len(seg) - n, hop)]
    return np.fft.rfftfreq(n, 1 / SR), np.mean(fr, 0)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("--hp", type=float, default=70)
    ap.add_argument("--nr", type=float, default=8)
    ap.add_argument("--min-pause", type=float, default=0.3, help="мин. длина паузы для замера шума, с")
    ap.add_argument("--min-excess", type=float, default=8, help="порог пика над соседями, дБ")
    a = ap.parse_args()

    x = load(a.src)
    hop = int(0.02 * SR); n = len(x) // hop
    fr = x[:n * hop].reshape(n, hop)
    db = 20 * np.log10(np.sqrt((fr ** 2).mean(1)) + 1e-9)
    thr = np.percentile(db, 10) + 8
    # шум берём только из пауз ≥ --min-pause: в коротких щелях между словами — хвосты речи
    q = db < thr; mask = np.zeros(n, bool); i = 0
    while i < n:
        j = i
        while j < n and q[j] == q[i]:
            j += 1
        if q[i] and (j - i) * 0.02 >= a.min_pause:
            mask[i:j] = True
        i = j
    quiet, loud = fr[mask].ravel(), fr[db > np.percentile(db, 60)].ravel()
    print(f"уровень (20 мс): 10% {np.percentile(db, 10):.1f} дБ, медиана {np.median(db):.1f}, 90% {np.percentile(db, 90):.1f}")
    print(f"паузы: порог {thr:.1f} дБ, {len(quiet) / SR:.1f} с из {len(x) / SR:.1f} с\n")

    f, S = spectrum(quiet)
    _, V = spectrum(loud)
    Sd = 10 * np.log10(S + 1e-20)
    w = 61
    ex = Sd - np.median(sw(np.pad(Sd, w // 2, mode="edge"), w), 1)
    peaks = [k for k in range(2, len(ex) - 2)
             if ex[k] > a.min_excess and ex[k] == ex[k - 2:k + 3].max() and 20 < f[k] < 1000]
    print("тональные пики шума (20–1000 Гц):")
    for k in peaks:
        print(f"  {f[k]:8.1f} Гц  +{ex[k]:.1f} дБ над соседями")

    print("\nполоса, Гц      шум    голос   SNR")
    for lo, hi in [(20, 80), (80, 200), (200, 500), (500, 1000), (1000, 2000), (2000, 4000),
                   (4000, 8000), (8000, 12000), (12000, 20000)]:
        m = (f >= lo) & (f < hi)
        sn, sv = S[m].mean(), V[m].mean()
        print(f"  {lo:5}-{hi:<5}  {10 * np.log10(sn):6.1f}  {10 * np.log10(sv):6.1f}  {10 * np.log10(sv / sn):5.1f}")

    # пик ниже ФВЧ режем всё равно: 2×2 полюса дают лишь ~−12 дБ/окт, тон в 1 октаве ниже среза слышен
    parts = [f"highpass=f={a.hp:g}:poles=2", f"highpass=f={a.hp:g}:poles=2"]
    for k in peaks:
        q = 8 if f[k] < 60 else 15 if f[k] < 120 else 25
        parts.append(f"bandreject=f={f[k]:.1f}:width_type=q:w={q}")
    if a.nr > 0:
        parts.append(f"afftdn=nr={a.nr:g}:nf=-50:tn=1")
    parts += ["loudnorm=I=-14:TP=-1.5:LRA=11", "aresample=48000"]
    print("\n--filters для tools/montage/voice.py:")
    print('  "' + ",".join(parts) + '"')


if __name__ == "__main__":
    main()
