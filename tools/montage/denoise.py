#!/usr/bin/env python3
"""Нейросетевое шумоподавление голоса: DeepFilterNet3 (tools/bin/deep-filter, ставит
scripts/install_deepfilter.sh). Берёт любой вход ffmpeg, отдаёт моно WAV 48 кГц.

    tools/montage/denoise.py IN.m4a OUT.wav              # шум −24 дБ (по умолчанию)
    tools/montage/denoise.py IN.m4a OUT.wav --atten 100  # без ограничения: паузы в цифровую тишину

Когда брать вместо afftdn (voice.py --filters): широкополосный нестационарный шум — улица,
клавиатура, комната с эхом, гул, который «плавает». Стационарный тональный гул проще и
честнее режется bandreject по noise_scan.py.
--atten — потолок подавления, дБ. 15–30 звучит естественно; 100 даёт «вакуум» в паузах
и может съедать согласные и вдохи. Модель работает только на 48 кГц — ресемплинг тут.
Задержку STFT компенсируем (-D), поэтому таймкоды WhisperX остаются валидными.
Скорость на CPU ~15× реального времени.
Громкость сеть не трогает (голос ±0.5 дБ), поэтому выход приводится к --lufs (по умолчанию −14,
как voice.py) двухпроходным loudnorm, пик ≤ −1.5 dBTP; --lufs 0 — оставить уровень исходника.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile

BIN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bin", "deep-filter")


def loudnorm(src, dst, lufs=-14.0, tp=-1.5):
    """Двухпроходный loudnorm: замер, затем линейное усиление до lufs (если позволяет пик)."""
    base = f"loudnorm=I={lufs:g}:TP={tp:g}:LRA=11"
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", src, "-af", base + ":print_format=json",
                        "-f", "null", "-"], capture_output=True, text=True, check=True)
    e = r.stderr; m = json.loads(e[e.rindex("{"):e.rindex("}") + 1])
    af = (f"{base}:measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}"
          f":measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true,aresample=48000")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-af", af, "-ac", "1", "-c:a", "pcm_s16le", dst],
                   check=True)


def deep_filter(src, dst, atten=24.0, pf=False, lufs=-14.0):
    """src: любой аудио/видеофайл; dst: моно WAV 48 кГц, pcm_s16le. lufs=None/0 — без нормализации."""
    if not os.access(BIN, os.X_OK):
        sys.exit(f"нет {os.path.normpath(BIN)} — запусти scripts/install_deepfilter.sh")
    with tempfile.TemporaryDirectory() as d:
        wav = os.path.join(d, "in.wav")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-vn", "-ac", "1", "-ar", "48000",
                        "-c:a", "pcm_s16le", wav], check=True)
        cmd = [BIN, "-D", "-a", f"{atten:g}", "-o", os.path.join(d, "out"), wav]
        if pf:
            cmd.insert(1, "--pf")
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        out = os.path.join(d, "out", "in.wav")
        if lufs:
            loudnorm(out, dst, lufs)
        else:
            shutil.move(out, dst)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src"); ap.add_argument("dst")
    ap.add_argument("--atten", type=float, default=24, help="потолок подавления шума, дБ (100 — без потолка)")
    ap.add_argument("--pf", action="store_true", help="пост-фильтр: ещё сильнее давит остаток шума")
    ap.add_argument("--lufs", type=float, default=-14, help="целевая громкость, LUFS (0 — не нормализовать)")
    a = ap.parse_args()
    deep_filter(a.src, a.dst, a.atten, a.pf, a.lufs)
    print(a.dst)


if __name__ == "__main__":
    main()
