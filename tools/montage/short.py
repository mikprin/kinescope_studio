#!/usr/bin/env -S uv run --quiet --with pyyaml python
"""Вертикальный шорт 1080x1920 по 02_shots/short.yaml: картинки с медленным зумом,
надписи и пословные субтитры (ASS/libass), звук с нормализацией громкости.

    tools/montage/short.py episodes/<id>             # → out из short.yaml
    tools/montage/short.py episodes/<id> --still 30  # кадр на 30-й секунде в PNG (проверка вёрстки)

Шоты режутся по кадрам (round(t*fps)), сумма длительностей равна end.

Шот — картинка (`img`, медленный зум) или отрезок видео (`video` + `in`, секунды исходника).
У видеошота может быть `panel` — видео сцены движка под ним (сплит: сверху видео высотой
1920 − высота панели, кроп по `crop_y` от верха кадра исходника, снизу панель с её начала).
Звук всегда из `audio`: для синхрона его склеивают из тех же отрезков заранее.
`sub_y` — центр строки субтитров (по умолчанию 1250).
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[2]
FONTS = REPO / "tools/infographics/assets/fonts"
FPS, W, H = 30, 1080, 1920
ZOOM = 0.07

# палитра tools/infographics/runtime/tokens.css в ASS (&HBBGGRR&)
INK, AMBER, ALERT, BG = "&HE8EEF1&", "&H3FB2FF&", "&H4A5BFF&", "&H303030&"


def run(cmd):
    r = subprocess.run([str(c) for c in cmd], capture_output=True, text=True)
    if r.returncode:
        sys.stderr.write(" ".join(map(str, cmd)) + "\n" + r.stderr[-3000:] + "\n")
        sys.exit(1)


def ts(t):
    t = max(0.0, t)
    return f"{int(t // 3600)}:{int(t % 3600 // 60):02d}:{t % 60:05.2f}"


def markup(s, base=INK):
    return (s.replace("{a}", rf"{{\c{AMBER}}}").replace("{/a}", rf"{{\c{base}}}")
             .replace("{r}", rf"{{\c{ALERT}}}").replace("{/r}", rf"{{\c{base}}}"))


def chunks(words, fix):
    """Слова → группы по 1–3 слова: разрыв после знака препинания или по длине."""
    out, cur = [], []
    for w in words:
        if "start" not in w:          # WhisperX не выровнял (цифры, тире) — приклеиваем к соседу
            if cur:
                cur[-1]["word"] += " " + w["word"]
            continue
        raw = w["word"].strip()
        if raw in ("–", "—", "-"):
            continue
        core = re.sub(r"[.,!?…]+$", "", raw)
        word = fix.get(core.lower(), core)
        cur.append({"word": word, "start": w["start"], "end": w["end"]})
        text = " ".join(x["word"] for x in cur)
        short = len(core) <= 1        # предлог/союз из одной буквы не оставляем в конце группы
        if not short and (raw != core or len(cur) >= 3 or len(text) >= 14):
            out.append(cur)
            cur = []
    if cur:
        out.append(cur)
    return out


def ass(cfg, ep):
    words = json.loads((ep / cfg["words"]).read_text())["word_segments"]
    groups = chunks(words, {k.lower(): v for k, v in (cfg.get("fix") or {}).items()})
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {W}
PlayResY: {H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: sub,Montserrat ExtraBold,84,{INK},{INK},&H00181818&,&H00000000&,0,0,0,0,100,100,0,0,1,7,0,5,90,90,0,1
Style: head,Montserrat ExtraBold,62,{INK},{INK},{BG},{BG},0,0,0,0,100,100,2,0,3,22,0,8,90,90,230,1
Style: code,JetBrains Mono,92,{INK},{INK},{BG},{BG},1,0,0,0,100,100,0,0,3,26,0,8,90,90,230,1
Style: alert,Montserrat ExtraBold,64,{INK},{INK},{BG},{BG},0,0,0,0,100,100,1,0,3,26,0,8,90,90,230,1
Style: cta,Montserrat ExtraBold,60,{AMBER},{AMBER},&H00181818&,&H00000000&,0,0,0,0,100,100,3,0,1,6,0,5,90,90,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    ev = []
    for t in cfg.get("titles", []):
        fade = r"{\fad(120,0)}"
        txt = t["text"]
        if t["style"] == "cta":
            # стрелка к ссылке «Связанное видео»: плавно ходит вниз, без пружины
            fade = r"{\fad(150,0)\pos(540,1520)}"
        ev.append(f"Dialogue: 1,{ts(t['t'])},{ts(t['end'])},{t['style']},,0,0,0,,{fade}{markup(txt)}")
    # субтитры: группа на экране, текущее слово — янтарём
    for gi, g in enumerate(groups):
        g_end = groups[gi + 1][0]["start"] if gi + 1 < len(groups) else g[-1]["end"] + 0.4
        g_end = min(g_end, g[-1]["end"] + 0.6)
        for wi, w in enumerate(g):
            a = w["start"] if wi else g[0]["start"]
            b = g[wi + 1]["start"] if wi + 1 < len(g) else g_end
            parts = [rf"{{\c{AMBER}}}{x['word'].upper()}{{\c{INK}}}" if xi == wi else x["word"].upper()
                     for xi, x in enumerate(g)]
            pop = r"{\fscx108\fscy108\t(0,90,\fscx100\fscy100)}" if wi == 0 else ""
            ev.append(f"Dialogue: 0,{ts(a)},{ts(b)},sub,,0,0,0,,{{\\pos(540,{cfg.get('sub_y', 1250)})}}{pop}"
                      + " ".join(parts))
    return head + "\n".join(ev) + "\n"


def video_shot(ep, s, n, out):
    """Отрезок видео (кадр исходника 1080×1920 после поворота) + необязательная панель снизу."""
    src = ["-ss", f"{s['in']:.4f}", "-i", ep / s["video"]]
    if "panel" not in s:
        vf = f"[0:v]fps={FPS},scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},format=yuv420p[v]"
        run(["ffmpeg", "-v", "error", "-y", *src, "-filter_complex", vf, "-map", "[v]", "-frames:v", n,
             "-an", "-c:v", "libx264", "-crf", "14", "-preset", "medium", out])
        return out
    ph = int(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=height",
                             "-of", "csv=p=0", str(ep / s["panel"])], capture_output=True, text=True).stdout.strip())
    top = H - ph
    vf = (f"[0:v]fps={FPS},scale={W}:-2,crop={W}:{top}:0:{s.get('crop_y', 0)},setsar=1[t];"
          f"[1:v]fps={FPS},setsar=1,tpad=stop_mode=clone:stop=3[b];[t][b]vstack,format=yuv420p[v]")
    run(["ffmpeg", "-v", "error", "-y", *src, "-ss", f"{s.get('panel_in', 0):.4f}", "-i", ep / s["panel"],
         "-filter_complex", vf, "-map", "[v]", "-frames:v", n, "-an", "-c:v", "libx264", "-crf", "14",
         "-preset", "medium", out])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("episode", type=Path)
    ap.add_argument("--spec", default="02_shots/short.yaml")
    ap.add_argument("--still", type=float, help="только кадр на этой секунде → scratch PNG рядом с out")
    a = ap.parse_args()
    ep = a.episode.resolve()
    cfg = yaml.safe_load((ep / a.spec).read_text())
    work = ep / "05_renders/short"
    work.mkdir(parents=True, exist_ok=True)

    shots = cfg["shots"]
    for i, s in enumerate(shots):
        t1 = shots[i + 1]["t"] if i + 1 < len(shots) else cfg["end"]
        s["frames"] = round(t1 * FPS) - round(s["t"] * FPS)

    sub = work / "short.ass"
    sub.write_text(ass(cfg, ep))

    # 1. шоты: картинка → кадр 9:16 с медленным зумом (апскейл ×2 перед zoompan убирает дрожание)
    clips = []
    for s in shots:
        n = s["frames"]
        z = f"1+{ZOOM}*on/{n}" if s.get("zoom", "in") == "in" else f"{1 + ZOOM}-{ZOOM}*on/{n}"
        out = work / f"{s['id']}.mp4"
        if "video" in s:
            clips.append(video_shot(ep, s, n, out))
            continue
        vf = (f"scale={2 * W}:{2 * H}:force_original_aspect_ratio=increase,crop={2 * W}:{2 * H},"
              f"zoompan=z='{z}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s={W}x{H}:fps={FPS},"
              f"format=yuv420p")
        run(["ffmpeg", "-v", "error", "-y", "-loop", "1", "-framerate", FPS, "-i", ep / s["img"],
             "-vf", vf, "-frames:v", n, "-c:v", "libx264", "-crf", "14", "-preset", "medium", out])
        clips.append(out)

    lst = work / "concat.txt"
    lst.write_text("".join(f"file '{c}'\n" for c in clips))
    subf = f"ass='{sub}':fontsdir='{FONTS}'"

    if a.still is not None:
        png = work / f"still_{a.still:05.2f}.png"
        run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst,
             "-vf", f"select='gte(t,{a.still})',{subf}", "-frames:v", "1", png])
        print(png)
        return

    # 2. склейка + надписи + звук (−14 LUFS: норма YouTube)
    dst = ep / cfg["out"]
    dst.parent.mkdir(parents=True, exist_ok=True)
    run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst,
         "-i", ep / cfg["audio"], "-vf", subf,
         "-af", "loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000",
         "-map", "0:v", "-map", "1:a", "-t", cfg["end"],
         "-c:v", "libx264", "-crf", "18", "-preset", "slow", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", dst])
    print(dst)


if __name__ == "__main__":
    main()
