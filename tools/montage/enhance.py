#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["clearvoice==0.1.2", "torch", "torchaudio", "torchvision", "numpy<2", "soundfile"]
# [tool.uv.sources]
# torch = { index = "pytorch-cpu" }
# torchaudio = { index = "pytorch-cpu" }
# torchvision = { index = "pytorch-cpu" }
# [[tool.uv.index]]
# name = "pytorch-cpu"
# url = "https://download.pytorch.org/whl/cpu"
# explicit = true
# ///
"""Heavy neural speech enhancement: ClearerVoice-Studio models (MossFormer2 by default).

    tools/montage/enhance.py IN.m4a OUT.wav                          # MossFormer2_SE_48K, noise -24 dB, -14 LUFS
    tools/montage/enhance.py IN.m4a OUT.wav --mix 100                # no cap: fully "dry" model output
    tools/montage/enhance.py IN.m4a OUT.wav --model MossFormerGAN_SE_16K

When to use it (escalation ladder for voice cleanup):
  1. voice.py default DSP filters   - steady hum/hiss in a quiet room.
  2. denoise.py / voice.py --df 24  - DeepFilterNet3: fast (~15x realtime), handles most noise.
  3. enhance.py (this script)       - the user is still unhappy with the voice: non-stationary
     background SOUNDS (music, TV, other voices, clatter, traffic, reverb) that must be pulled
     away from the voice to make it clearer. Slower and more invasive (the model re-synthesizes
     the voice), so listen to the result before using it.

Models (--model):
  MossFormer2_SE_48K    default; full-band 48 kHz speech enhancement, best quality for video.
  MossFormerGAN_SE_16K  16 kHz, alternative character; output is upsampled but has no highs > 8 kHz.
  FRCRN_SE_16K          16 kHz, older/lighter.

--mix DB caps noise removal the same way deep-filter's -a does: a little of the original is mixed
back in (gain -DB) so pauses keep some room tone. 24 is the tested-by-ear sweet spot for
DeepFilterNet; 100 = pure model output (tends to sound dry).
Loudness: the model does NOT normalize level (it keeps roughly the input level), so the output
is brought to --lufs (default -14, same as voice.py) with two-pass loudnorm, peak <= -1.5 dBTP.

Runtime: uv builds a cached Python 3.12 + CPU-only PyTorch env on first run (~1.5 GB, once).
Model weights are downloaded from Hugging Face (alibabasglab/<model>) on first use into
$KSTUDIO_CACHE/clearvoice (default ~/.cache/kinescope_studio/clearvoice). CPU-only: no NVIDIA here.
"""
import argparse
import contextlib
import json
import os
import subprocess
import sys
import tempfile
import time

import numpy as np
import soundfile as sf

MODELS = {"MossFormer2_SE_48K": 48000, "MossFormerGAN_SE_16K": 16000, "FRCRN_SE_16K": 16000}
SR = 48000
CACHE = os.path.join(os.environ.get("KSTUDIO_CACHE", os.path.expanduser("~/.cache/kinescope_studio")),
                     "clearvoice")


def ff_load(path, sr):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                       capture_output=True, check=True)
    return np.frombuffer(r.stdout, np.float32).copy()


def loudnorm(src, dst, lufs=-14.0, tp=-1.5):
    """Two-pass loudnorm: measure, then apply a linear gain towards lufs (limited by the peak ceiling)."""
    base = f"loudnorm=I={lufs:g}:TP={tp:g}:LRA=11"
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", src, "-af", base + ":print_format=json",
                        "-f", "null", "-"], capture_output=True, text=True, check=True)
    e = r.stderr; m = json.loads(e[e.rindex("{"):e.rindex("}") + 1])
    af = (f"{base}:measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}"
          f":measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true,aresample={SR}")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-af", af, "-ac", "1", "-c:a", "pcm_s16le", dst],
                   check=True)


def run_model(model, wav_path):
    """Run a ClearerVoice SE model on a mono WAV at the model's rate; returns float32 mono."""
    os.makedirs(CACHE, exist_ok=True)
    cwd = os.getcwd()
    os.chdir(CACHE)                     # clearvoice resolves checkpoints/<model> relative to CWD
    try:
        with contextlib.redirect_stdout(sys.stderr):   # keep stdout clean: only our JSON result
            from clearvoice import ClearVoice
            cv = ClearVoice(task="speech_enhancement", model_names=[model])
            out = cv(input_path=wav_path, online_write=False)
    finally:
        os.chdir(cwd)
    return np.asarray(out, np.float32).reshape(-1)


def enhance(src, dst, model="MossFormer2_SE_48K", mix=24.0, lufs=-14.0):
    msr = MODELS[model]
    with tempfile.TemporaryDirectory() as d:
        x = ff_load(src, msr)
        inp = os.path.join(d, "in.wav")
        sf.write(inp, x, msr, subtype="FLOAT")
        t = time.time()
        y = run_model(model, inp)
        dt = time.time() - t
        n = min(len(x), len(y)); y = y[:n]
        if mix < 100:                   # residual mix-back caps noise reduction at ~mix dB
            y = y + 10 ** (-mix / 20) * (x[:n] - y)
        raw = os.path.join(d, "out_raw.wav")
        sf.write(raw, y, msr, subtype="FLOAT")
        if lufs:
            loudnorm(raw, dst, lufs)
        else:
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", raw, "-ar", str(SR), "-c:a", "pcm_s16le", dst],
                           check=True)
    return {"out": dst, "model": model, "in_s": round(len(x) / msr, 3), "model_s": round(dt, 1),
            "realtime_x": round(len(x) / msr / dt, 2)}


def main():
    fmt = type("Fmt", (argparse.RawDescriptionHelpFormatter, argparse.ArgumentDefaultsHelpFormatter), {})
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=fmt)
    ap.add_argument("src", help="input audio/video (anything ffmpeg reads)")
    ap.add_argument("dst", help="output mono WAV, 48 kHz")
    ap.add_argument("--model", default="MossFormer2_SE_48K", choices=list(MODELS))
    ap.add_argument("--mix", type=float, default=24, help="max noise reduction, dB (100 = pure model output)")
    ap.add_argument("--lufs", type=float, default=-14, help="target loudness, LUFS (0 = keep model level)")
    a = ap.parse_args()
    print(json.dumps(enhance(a.src, a.dst, a.model, a.mix, a.lufs)))


if __name__ == "__main__":
    sys.exit(main())
