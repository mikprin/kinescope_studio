#!/usr/bin/env -S uv run --quiet --with numpy python
"""Синхронизация камеры с закадром, записанным отдельно (телефон, рекордер, петличка).

    tools/montage/camsync.py CAMERA.mp4 VOICE.m4a -o 01_alignment/camera_sync.json
    tools/montage/camsync.py CAMERA.mp4 VOICE.m4a --edl 01_alignment/voiceover.edl.json -o ...

Звук камеры служит опорой: он писался тем же голосом в той же комнате, поэтому совпадает с
закадром по форме волны. Шаги:
  1. Оба файла → моно 16 кГц. Грубое смещение — GCC-PHAT по всей длине (устойчив к разнице
     микрофонов: сравнивает фазу, а не громкость/тембр).
  2. Окна по --win с шагом --hop: в каждом ищется локальное смещение ±--search вокруг грубого,
     с субсэмпловой параболой. Окна с тишиной или слабым пиком (PSR < --min-psr) выкидываются.
  3. По хорошим окнам — линейная модель cam_t = a·vo_t + b (a ≠ 1: часы устройств расходятся,
     обычно десятки ppm, ~10–30 мс на 6 минутах). Выбросы > 20 мс отсеиваются, модель
     пересчитывается. В JSON — остатки по окнам: если max_resid_ms > ~15, проверить глазами.
  4. С --edl (выход voice.py) время чистого закадра (после вырезания пауз) пересчитывается в
     сырое и дальше в камеру: пишется монтажный список segments — куски камеры, идущие подряд
     под чистым голосом. Каждый вырез паузы в камере = джамп-кат.

Выход (JSON): a, b, drift_ppm, windows[...], и при --edl segments:
  [{"t": начало в чистом закадре, "dur": длительность, "cam": начало в камере}, ...]
Этим файлом пользуется tools/montage/build.py (шоты kind: cam, см. шапку build.py).

Проверка: `--probe T` печатает время камеры для момента T закадра (чистого, если дан --edl).
"""
import argparse
import json
import subprocess
import sys

import numpy as np

SR = 16000


def load(p, sr=SR):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                       capture_output=True, check=True)
    return np.frombuffer(r.stdout, np.float32).copy()


def gcc_phat(x, y, max_lag=None):
    """Смещение y относительно x (в сэмплах, >0: событие в y позже, чем в x) и острота пика (PSR)."""
    n = 1 << int(np.ceil(np.log2(len(x) + len(y))))
    X, Y = np.fft.rfft(x, n), np.fft.rfft(y, n)
    R = Y * np.conj(X)
    R /= np.abs(R) + 1e-12
    cc = np.fft.irfft(R, n)
    cc = np.concatenate([cc[-(len(x) - 1):], cc[:len(y)]])  # лаги -(len(x)-1) … len(y)-1
    lags = np.arange(-(len(x) - 1), len(y))
    if max_lag is not None:
        m = np.abs(lags) <= max_lag
        cc, lags = cc[m], lags[m]
    i = int(np.argmax(cc))
    frac = 0.0
    if 0 < i < len(cc) - 1:  # парабола по трём точкам → доли сэмпла
        a, b, c = cc[i - 1], cc[i], cc[i + 1]
        d = a - 2 * b + c
        frac = 0.5 * (a - c) / d if d else 0.0
    side = np.delete(cc, slice(max(0, i - 40), i + 41))
    psr = float((cc[i] - side.mean()) / (side.std() + 1e-12)) if len(side) else 0.0
    return lags[i] + frac, psr


def fit(vo_t, cam_t):
    A = np.vstack([vo_t, np.ones_like(vo_t)]).T
    a, b = np.linalg.lstsq(A, cam_t, rcond=None)[0]
    return float(a), float(b)


def keep_segments(edl):
    """Куски сырого закадра, оставшиеся после вырезов voice.py: [(raw_start, raw_end, clean_start)]."""
    out, t, clean = [], 0.0, 0.0
    for s, e in edl["cuts"]:
        if s > t:
            out.append((t, s, clean))
            clean += s - t
        t = e
    if edl["in_s"] > t:
        out.append((t, edl["in_s"], clean))
    return out


def main():
    fmt = type("Fmt", (argparse.RawDescriptionHelpFormatter, argparse.ArgumentDefaultsHelpFormatter), {})
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=fmt)
    ap.add_argument("camera", help="видео с камеры (звук дорожки — опора)")
    ap.add_argument("voice", help="СЫРОЙ закадр, до voice.py (тот же файл, что voice.py брал на вход)")
    ap.add_argument("-o", "--out", required=True, help="куда писать JSON")
    ap.add_argument("--edl", help="EDL от voice.py: добавить segments для чистого закадра")
    ap.add_argument("--win", type=float, default=12.0, help="окно локального поиска, с")
    ap.add_argument("--hop", type=float, default=10.0, help="шаг окон, с")
    ap.add_argument("--search", type=float, default=0.25, help="поиск ± вокруг грубого смещения, с")
    ap.add_argument("--min-psr", type=float, default=8.0, help="минимальная острота пика окна")
    ap.add_argument("--probe", type=float, action="append", default=[], metavar="T",
                    help="напечатать время камеры для момента T закадра")
    a = ap.parse_args()

    cam, vo = load(a.camera), load(a.voice)
    lag, psr = gcc_phat(vo, cam)
    b0 = lag / SR  # cam_t ≈ vo_t + b0
    print(f"грубо: камера = закадр {b0:+.3f} с (PSR {psr:.0f})", file=sys.stderr)

    W, H, S = int(a.win * SR), int(a.hop * SR), int(a.search * SR)
    wins = []
    for s in range(0, len(vo) - W, H):
        seg = vo[s:s + W]
        if np.sqrt((seg ** 2).mean()) < 1e-3:
            continue
        c0 = s + int(round(b0 * SR)) - S
        if c0 < 0 or c0 + W + 2 * S > len(cam):
            continue
        ref = cam[c0:c0 + W + 2 * S]
        l, p = gcc_phat(seg, ref, max_lag=2 * S)
        vt = (s + W / 2) / SR
        wins.append({"vo": round(vt, 3), "cam": round((c0 + l + W / 2) / SR, 4), "psr": round(p, 1)})
    good = [w for w in wins if w["psr"] >= a.min_psr]
    if len(good) < 3:
        sys.exit(f"мало надёжных окон ({len(good)} из {len(wins)}): звук камеры не похож на закадр?")
    v, c = np.array([w["vo"] for w in good]), np.array([w["cam"] for w in good])
    A, B = fit(v, c)
    res = c - (A * v + B)
    ok = np.abs(res) < 0.020
    if ok.sum() >= 3 and not ok.all():
        A, B = fit(v[ok], c[ok])
    for w in wins:
        w["resid_ms"] = round((w["cam"] - (A * w["vo"] + B)) * 1000, 1)
        w["used"] = bool(w["psr"] >= a.min_psr and abs(w["resid_ms"]) < 20)
    used = [abs(w["resid_ms"]) for w in wins if w["used"]]
    out = {"camera": a.camera, "voice": a.voice, "model": "cam_t = a * voice_raw_t + b",
           "a": round(A, 8), "b": round(B, 4), "drift_ppm": round((A - 1) * 1e6, 1),
           "windows_used": len(used), "windows_total": len(wins),
           "max_resid_ms": round(max(used), 1), "rms_resid_ms": round(float(np.sqrt(np.mean(np.square(used)))), 1)}
    cam_dur = len(cam) / SR
    if a.edl:
        edl = json.load(open(a.edl))
        out["edl"] = a.edl
        segs = []
        for r0, r1, c0 in keep_segments(edl):
            cs = A * r0 + B
            if cs < 0 or A * r1 + B > cam_dur:
                print(f"! кусок закадра {r0:.2f}–{r1:.2f} выходит за камеру", file=sys.stderr)
            segs.append({"t": round(c0, 3), "dur": round(r1 - r0, 3), "cam": round(cs, 3)})
        out["segments"] = segs
    out["windows"] = wins
    json.dump(out, open(a.out, "w"), ensure_ascii=False, indent=1)
    print(f"камера = {A:.6f}·закадр {B:+.3f} с; дрейф {out['drift_ppm']:+.0f} ppm; "
          f"окон {len(used)}/{len(wins)}, остаток rms {out['rms_resid_ms']} мс, max {out['max_resid_ms']} мс",
          file=sys.stderr)
    for t in a.probe:
        if a.edl:
            seg = next((s for s in reversed(out["segments"]) if s["t"] <= t), out["segments"][0])
            print(f"{t:.3f} → камера {seg['cam'] + (t - seg['t']) * A:.3f}")
        else:
            print(f"{t:.3f} → камера {A * t + B:.3f}")


if __name__ == "__main__":
    main()
