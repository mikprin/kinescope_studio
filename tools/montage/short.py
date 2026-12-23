#!/usr/bin/env -S uv run --quiet --with pyyaml --with numpy python
"""Вертикальный шорт 1080x1920 по 02_shots/short.yaml: картинки с медленным зумом,
надписи и пословные субтитры (ASS/libass), звук с нормализацией громкости.

    tools/montage/short.py episodes/<id>             # → out из short.yaml
    tools/montage/short.py episodes/<id> 01_hack     # нарезка из эпизода: shorts/01_hack/short.yaml
    tools/montage/short.py episodes/<id> --still 30  # кадр на 30-й секунде в PNG (проверка вёрстки)

Где что лежит — docs/standards/EPISODE_DATA.md §3.7. Пути в спеке — от корня эпизода.

Шоты режутся по кадрам (round(t*fps)), сумма длительностей равна end.

Шот — картинка (`img`, медленный зум) или отрезок видео (`video` + `in`, секунды исходника).
У видеошота может быть `panel` — видео сцены движка под ним (сплит: сверху видео высотой
1920 − высота панели, кроп по `crop_y` от верха кадра исходника, снизу панель с её начала).
Звук всегда из `audio`: для синхрона его склеивают из тех же отрезков заранее.
`sub_y` — центр строки субтитров (по умолчанию 1250).

Нарезка из готового закадра (вместо `audio`/`end`):
    voice: {src: 00_input/voiceover_edit.wav, cuts: [[232.35, 236.5], …], gap: 0.08}   # секунды исходника
    tail: 2.0                    # хвост без голоса; end считается сам
    music: [{path: …, in: 6, gain_db: -22, fade_in: 1, fade_out: 2}]
Границы вырезов притягиваются к самому тихому месту (±0.12 с), слова из `words` пересчитываются. Время шотов
и надписей можно задавать секундой исходника: `v:` (и `v_end:`) вместо `t:` / `end:`.
Без голоса (только музыка): `end` + `music`, без `voice`, `audio` и `words`.
`word_fix: {558.43: "А деньги"}` — замена слова по его времени в исходнике ("" — убрать).
Видеошот: `speed: 0.5` — замедление, `cx`/`cy: 0..1` — центр кропа, `grade` — фильтр ffmpeg.
Горизонтальная сцена в вертикальном кадре: `tiles: [[x, y, w, h, X, Y, W], …]` — фрагмент исходника x,y,w,h
(пиксели исходника) шириной W в точке X,Y кадра 1080×1920; фон — цвет угла исходника (или `bg: "0x303030"`).
`until` — секунда исходника, на которой кадр замирает. У шота с `v` без `in` исходник идёт с секунды `v`.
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


def quiet(x, sr, t, r=0.12):
    """Самое тихое окно 20 мс рядом с t."""
    import numpy as np
    best = min(np.arange(t - r, t + r, 0.005),
               key=lambda c: float((x[int(max(0, c - .01) * sr):int((c + .01) * sr)] ** 2).mean()) * (1 + abs(c - t)))
    return float(best)


def cut_voice(cfg, ep, work):
    """voice.cuts → voice.wav, слова на новой шкале; возвращает функцию «секунда исходника → секунда шорта»."""
    import numpy as np
    v = cfg["voice"]
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(ep / v["src"]), "-ac", "1", "-ar", "48000",
                          "-f", "f32le", "-"], capture_output=True, check=True).stdout
    x, sr = np.frombuffer(raw, np.float32), 48000
    gap, fade = np.zeros(int(v.get("gap", 0.08) * sr), np.float32), int(.012 * sr)
    out, segs, pos = [], [], 0
    for a, b in v["cuts"]:
        a, b = quiet(x, sr, a), quiet(x, sr, b)
        c = x[int(a * sr):int(b * sr)].copy()
        c[:fade] *= np.linspace(0, 1, fade)
        c[-fade:] *= np.linspace(1, 0, fade)
        segs.append((a, b, pos / sr))
        out += [c, gap]
        pos += len(c) + len(gap)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(sr), "-ac", "1", "-i", "-",
                    str(work / "voice.wav")], input=np.concatenate(out).tobytes(), check=True)

    def at(t):
        for m in (0, 0.15):       # сначала точное попадание: у соседних вырезов допуски перекрываются
            for a, b, o in segs:
                if a - m <= t <= b + m:
                    return min(max(t, a), b) - a + o
        raise SystemExit(f"v: {t} не попадает ни в один вырез")

    words, wf = [], {round(float(k), 2): w for k, w in (cfg.get("word_fix") or {}).items()}
    for w in json.loads((ep / cfg["words"]).read_text())["word_segments"]:
        if "start" not in w:
            continue
        for a, b, o in segs:
            if a - 0.1 <= w["start"] < b - 0.05:
                txt = wf.get(round(w["start"], 2), w["word"])
                if txt:
                    words.append({"word": txt, "start": max(w["start"], a) - a + o, "end": min(w["end"], b) - a + o})
                break
    cfg["_words"] = words
    cfg["audio"] = work / "voice.wav"
    cfg["end"] = round(pos / sr + cfg.get("tail", 0), 3)
    for it in cfg["shots"] + cfg.get("titles", []):
        if "v" in it:
            it["t"] = at(it["v"])
        if "v_end" in it:
            it["end"] = at(it["v_end"])
        it.setdefault("end", cfg["end"])


def ass(cfg, ep):
    words = cfg.get("_words")
    if words is None:
        words = json.loads((ep / cfg["words"]).read_text())["word_segments"] if "words" in cfg else []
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
Style: big,Montserrat ExtraBold,96,{INK},{INK},&H00181818&,&H00000000&,0,0,0,0,100,100,1,0,1,8,0,5,80,80,0,1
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


def tiles_shot(ep, s, n, out, src):
    """Фрагменты горизонтального кадра, разложенные по вертикальному холсту."""
    bg = s.get("bg")
    if not bg:
        px = subprocess.run(["ffmpeg", "-v", "error", *map(str, src), "-frames:v", "1", "-vf",
                             "crop=60:60:20:ih-80,scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", "-"],
                            capture_output=True, check=True).stdout
        bg = "0x" + px[:3].hex()
    sp, tl = s.get("speed", 1), s["tiles"]
    trim = f"trim=duration={s['until'] - s['in']:.4f}," if "until" in s else ""
    fc = [f"color={bg}:s={W}x{H}:r={FPS}[c0]",
          f"[0:v]{trim}setpts=(PTS-STARTPTS)/{sp},fps={FPS},tpad=stop_mode=clone:stop=-1,format=gbrp,split={len(tl)}"
          + "".join(f"[s{i}]" for i in range(len(tl)))]
    for i, (x, y, w, h, tx, ty, tw) in enumerate(tl):
        fc.append(f"[s{i}]crop={w}:{h}:{x}:{y},scale={tw}:-2:flags=lanczos,setsar=1[t{i}]")
        fc.append(f"[c{i}][t{i}]overlay={tx}:{ty}:format=gbrp[c{i + 1}]")
    fc.append(f"[c{len(tl)}]format=yuv420p[v]")
    run(["ffmpeg", "-v", "error", "-y", *src, "-filter_complex", ";".join(fc), "-map", "[v]", "-frames:v", n,
         "-an", "-c:v", "libx264", "-crf", "14", "-preset", "medium", out])
    return out


def video_shot(ep, s, n, out):
    """Отрезок видео (кадр исходника 1080×1920 после поворота) + необязательная панель снизу."""
    s.setdefault("in", s.get("v"))
    src = ["-ss", f"{s['in']:.4f}", "-i", ep / s["video"]]
    if "tiles" in s:
        return tiles_shot(ep, s, n, out, src)
    if "panel" not in s:
        pts = f"setpts=(PTS-STARTPTS)/{s.get('speed', 1)},"
        crop = f"crop={W}:{H}:(iw-ow)*{s.get('cx', .5)}:(ih-oh)*{s.get('cy', .5)}"
        grade = f"{s['grade']}," if s.get("grade") else ""
        vf = (f"[0:v]{pts}fps={FPS},scale={W}:{H}:force_original_aspect_ratio=increase:flags=lanczos,{crop},{grade}"
              f"setsar=1,tpad=stop_mode=clone:stop=60,format=yuv420p[v]")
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
    ap.add_argument("short", nargs="?", help="каталог в shorts/ эпизода; без него — 02_shots/short.yaml")
    ap.add_argument("--still", type=float, help="только кадр на этой секунде → scratch PNG рядом с out")
    a = ap.parse_args()
    ep = a.episode.resolve()
    spec = ep / "shorts" / a.short / "short.yaml" if a.short else ep / "02_shots/short.yaml"
    cfg = yaml.safe_load(spec.read_text())
    work = ep / "05_renders" / (f"shorts/{a.short}" if a.short else "short")
    work.mkdir(parents=True, exist_ok=True)
    if "voice" in cfg:
        cut_voice(cfg, ep, work)

    shots = cfg["shots"]
    for i, s in enumerate(shots):
        t1 = shots[i + 1]["t"] if i + 1 < len(shots) else cfg["end"]
        s["frames"] = round(t1 * FPS) - round(s["t"] * FPS)
        if s["frames"] <= 0:      # с отрицательным -frames:v ffmpeg пишет без конца
            raise SystemExit(f"{s['id']}: {s['frames']} кадров — шоты идут не по порядку")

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
    end, inp, fc, mix = cfg["end"], [], [], []
    if "audio" in cfg:
        inp += ["-i", ep / cfg["audio"]]
        fc.append("[1:a]aresample=48000,apad[a0]")
        mix.append("[a0]")
    for m in cfg.get("music", []):
        n = len(inp) // 2 + 1
        inp += ["-i", ep / m["path"]]
        fo = m.get("fade_out", 1.5)
        fc.append(f"[{n}:a]atrim=start={m.get('in', 0)},asetpts=PTS-STARTPTS,aresample=48000,"
                  f"volume={m.get('gain_db', -22)}dB,afade=t=in:d={m.get('fade_in', .5)},"
                  f"afade=t=out:st={end - fo:.3f}:d={fo},apad[a{n}]")
        mix.append(f"[a{n}]")
    fc.append(f"{''.join(mix)}amix=inputs={len(mix)}:normalize=0,atrim=end={end},"
              "loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[a]")
    fc.append(f"[0:v]{subf}[v]")
    run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, *inp,
         "-filter_complex", ";".join(fc), "-map", "[v]", "-map", "[a]", "-t", end,
         "-c:v", "libx264", "-crf", "18", "-preset", "slow", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", dst])
    print(dst)


if __name__ == "__main__":
    main()
