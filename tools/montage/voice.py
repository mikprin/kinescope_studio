#!/usr/bin/env -S uv run --quiet --with numpy python
"""Voice-over cleanup: trim long pauses, notch out hum, reduce noise, normalize loudness.

    tools/montage/voice.py IN.m4a OUT.wav --edl OUT.edl.json [--words words.json --words-out words_cut.json]
    tools/montage/voice.py IN.m4a OUT.wav --edl OUT.edl.json --df 24     # neural denoiser (recommended for noisy rooms)

Pipeline:
  1. Pause detection on the ORIGINAL audio: RMS in 20 ms frames, threshold = 10th percentile + 8 dB.
     Pauses >= --min are shortened to --keep (the middle of the pause is kept); joins use a 15 ms
     equal-power crossfade. Leading silence is trimmed to --lead, trailing silence to --tail.
  2. Denoising, one of two modes:
     - default (classic DSP): the FILTERS chain below — high-pass, narrow notch filters on hum
       peaks, light spectral denoise (ffmpeg afftdn), loudness normalization. The notch
       frequencies are tuned for episode 2026-12-gemini-no-api (hum at 44/72/171 Hz); for a new
       mic/room run tools/montage/noise_scan.py IN.m4a and pass its output via --filters.
     - --df DB (neural): first runs DeepFilterNet3, a deep-learning speech enhancement model
       (tools/montage/denoise.py, binary installed by scripts/install_deepfilter.sh), then the
       lighter FILTERS_DF chain (high-pass + loudness only; the model already removes hum, hiss
       and room noise). Much stronger on non-stationary noise (street, keyboard, room echo,
       drifting hum) than the DSP chain. DB caps how much noise is removed: 15-30 sounds natural,
       24 is the tested default; 100 = no cap, pauses go to digital silence and speech sounds dry.
       Cuts are unaffected (step 1 runs before the model) and timing is preserved sample-exact.
     - still not clean enough (music, TV, other voices, clatter behind the voice): run
       tools/montage/enhance.py (ClearerVoice MossFormer2, heavier) on the source first, then
       voice.py on its output without --df.
  3. With --words, WhisperX word timestamps (word_segments) are remapped to the trimmed timeline.

Short-video workflow: noise_scan.py -> voice.py (audio + words_cut.json) -> adjust t/end in
02_shots/short.yaml (cut images inside pauses, by hand) -> short.py.
"""
import argparse, json, subprocess, sys, wave
import numpy as np
from denoise import deep_filter

SR = 48000
# Classic DSP chain (default): 2x 2-pole high-pass, hum notches, afftdn, loudnorm to -14 LUFS.
FILTERS = ("highpass=f=70:poles=2,highpass=f=70:poles=2,"
           "bandreject=f=43.9:width_type=q:w=8,bandreject=f=71.8:width_type=q:w=15,"
           "bandreject=f=171.4:width_type=q:w=25,afftdn=nr=8:nf=-50:tn=1,"
           "loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000")
# Chain used after DeepFilterNet (--df): the model handles noise, so only high-pass + loudnorm.
FILTERS_DF = ("highpass=f=70:poles=2,highpass=f=70:poles=2,"
              "loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000")


def load(p):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                       capture_output=True, check=True)
    return np.frombuffer(r.stdout, np.float32).copy()


def find_cuts(x, a):
    hop = int(0.02 * SR); n = len(x) // hop
    db = 20 * np.log10(np.sqrt((x[:n * hop].reshape(n, hop) ** 2).mean(1)) + 1e-9)
    thr = float(np.percentile(db, 10) + 8)
    q = db < thr
    runs, i = [], 0
    while i < n:
        if q[i]:
            j = i
            while j < n and q[j]:
                j += 1
            runs.append((i * 0.02, j * 0.02)); i = j
        else:
            i += 1
    m = []
    for s, e in runs:                              # merge pauses separated by <= 40 ms
        if m and s - m[-1][1] <= 0.04:
            m[-1] = (m[-1][0], e)
        else:
            m.append((s, e))
    dur = len(x) / SR; cuts = []
    for s, e in m:
        if s <= 0.0:
            cuts.append((0.0, max(0.0, e - a.lead)))
        elif e >= dur - 0.05:
            if e - s > a.tail:
                cuts.append((s + a.tail, dur))
        elif e - s >= a.min:
            cuts.append((s + a.keep / 2, e - a.keep / 2))
    return thr, [(round(s, 3), round(e, 3)) for s, e in cuts if e - s > 0.02]


def splice(x, cuts):
    dur = len(x) / SR; F = int(0.015 * SR); keep, t = [], 0.0
    for s, e in cuts:
        keep.append((t, s)); t = e
    keep.append((t, dur))
    out = np.zeros(0, np.float32)
    for s, e in keep:
        seg = x[int(s * SR):int(e * SR)]
        if not len(out) or len(seg) < F:
            out = np.concatenate([out, seg]); continue
        w = np.linspace(0, np.pi / 2, F)
        out = np.concatenate([out[:-F], out[-F:] * np.cos(w) + seg[:F] * np.sin(w), seg[F:]])
    return out


def remap(t, cuts):
    """Source time -> time after cuts (a time inside a cut snaps to the cut start)."""
    shift = 0.0
    for s, e in cuts:
        if t >= e:
            shift += e - s
        elif t > s:
            return round(s - shift, 3)
    return round(t - shift, 3)


def main():
    fmt = type("Fmt", (argparse.RawDescriptionHelpFormatter, argparse.ArgumentDefaultsHelpFormatter), {})
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=fmt)
    ap.add_argument("src", help="input audio/video (anything ffmpeg reads)")
    ap.add_argument("dst", help="output audio file")
    ap.add_argument("--edl", required=True, help="where to write the edit decision list (cuts, filters) as JSON")
    ap.add_argument("--min", type=float, default=0.55, help="shortest pause to trim, s")
    ap.add_argument("--keep", type=float, default=0.35, help="pause length left after trimming, s")
    ap.add_argument("--lead", type=float, default=0.20, help="silence kept before the first word, s")
    ap.add_argument("--tail", type=float, default=0.45, help="silence kept after the last word, s")
    ap.add_argument("--filters", help="ffmpeg -af chain; default FILTERS, or FILTERS_DF with --df")
    ap.add_argument("--df", type=float, metavar="DB",
                    help="use the neural denoiser DeepFilterNet3 instead of the DSP noise filters; "
                         "DB = max noise reduction in dB (15-30 natural, 24 recommended, 100 = no cap)")
    ap.add_argument("--cut", action="append", default=[], metavar="A-B",
                    help="extra region to remove (flubs, retakes), source seconds; repeatable. "
                         "Merged with the pause cuts; words inside are dropped from --words-out")
    ap.add_argument("--words", help="WhisperX JSON with word_segments to remap to the trimmed timeline")
    ap.add_argument("--words-out", help="where to write the remapped WhisperX JSON")
    a = ap.parse_args()
    a.filters = a.filters or (FILTERS_DF if a.df is not None else FILTERS)
    x = load(a.src)
    thr, cuts = find_cuts(x, a)
    manual = [tuple(float(v) for v in c.split("-")) for c in a.cut]
    merged = []
    for c0, c1 in sorted(cuts + manual):
        if merged and c0 <= merged[-1][1] + 0.02:
            merged[-1] = (merged[-1][0], max(merged[-1][1], c1))
        else:
            merged.append((c0, c1))
    cuts = [(round(c0, 3), round(c1, 3)) for c0, c1 in merged]
    raw = splice(x, cuts)
    tmp = a.dst + ".raw.wav"
    with wave.open(tmp, "wb") as wv:
        wv.setnchannels(1); wv.setsampwidth(2); wv.setframerate(SR)
        wv.writeframes((np.clip(raw, -1, 1) * 32767).astype("<i2").tobytes())
    if a.df is not None:
        deep_filter(tmp, tmp, a.df, lufs=None)  # loudness is handled by loudnorm in --filters
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", tmp, "-af", a.filters, a.dst], check=True)
    subprocess.run(["rm", tmp])
    edl = {"source": a.src, "threshold_db": round(thr, 1),
           "rule": {"min_pause_s": a.min, "keep_s": a.keep, "lead_s": a.lead, "tail_s": a.tail, "xfade_ms": 15},
           "deepfilter_atten_db": a.df, "filters": a.filters, "manual_cuts": manual, "cuts": cuts, "removed_s": round(sum(e - s for s, e in cuts), 3),
           "in_s": round(len(x) / SR, 3), "out_s": round(len(raw) / SR, 3)}
    json.dump(edl, open(a.edl, "w"), ensure_ascii=False, indent=1)
    if a.words:
        d = json.load(open(a.words))
        inside = lambda w: any(c0 - 0.05 <= w.get("start", -1) and w.get("end", 1e9) <= c1 + 0.3 for c0, c1 in manual)
        d["word_segments"] = [w for w in d["word_segments"] if not inside(w)]
        for w in d["word_segments"]:
            for k in ("start", "end"):
                if k in w:
                    w[k] = remap(w[k], cuts)
        d["remapped_by"] = a.edl
        json.dump(d, open(a.words_out, "w"), ensure_ascii=False, indent=1)
    for s, e in cuts:
        print(f"cut {s:6.2f}-{e:6.2f} ({e - s:.2f}s)", file=sys.stderr)
    print(json.dumps({"out": a.dst, "in_s": edl["in_s"], "out_s": edl["out_s"]}))


if __name__ == "__main__":
    main()
