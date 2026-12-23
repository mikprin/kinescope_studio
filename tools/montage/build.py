#!/usr/bin/env -S uv run --quiet --with pyyaml python
"""Черновой монтаж эпизода по 02_shots/shots.yaml: ffmpeg + карточки tools/infographics.

    tools/montage/build.py episodes/<id>                 # все шоты + склейка + звук
    tools/montage/build.py episodes/<id> --only s060,s130  # перерендерить отдельные шоты
    tools/montage/build.py episodes/<id> --preview       # 960x540, быстро

Синхронная камера (выпуск снят на камеру, голос писался отдельно):
    camera: {src: 00_input/cam.MP4, sync: 01_alignment/camera_sync.json}   # sync — tools/montage/camsync.py --edl
    - {id: s010, t: 0.0, kind: cam}               # кадр камеры точно под голосом, без in
    - {id: s020, t: 5.2, kind: cam, punch: 1.15}  # на каждом вырезе паузы (джамп-кат) чередовать 1.0 / 1.15
      zoom: 1.1 — постоянный наезд; focus: [x, y] — центр наезда в долях кадра (по умолчанию 0.5, 0.4)

Вариант звука (например, с подложкой): 02_shots/mix_<имя>.yaml с ключом music: [...] — дорожки добавляются к music
из shots.yaml, экспорт пишется рядом как <episode>_draft[_preview]_<имя>.mp4; видео то же.
    tools/montage/build.py episodes/<id> --preview --mix bed --audio-only   # только пересвести звук на готовое видео

Выход: 05_renders/shots/<id>.mp4, 06_edit/export/<episode>_draft.mp4.
Шоты режутся по кадрам (round(t*fps)), поэтому сумма длительностей точно равна закадру.
"""
import argparse
import concurrent.futures as cf
import datetime
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[2]
RENDER = REPO / "tools/infographics/render.py"
SCENE = REPO / "tools/scene/render.py"
FONT = REPO / "tools/infographics/assets/fonts"
FPS = 30
W, H = 1920, 1080
PLATE = "0x303030"
RUNTIME_HASH = hashlib.sha1(b"".join(p.read_bytes() for p in sorted((REPO / "tools/infographics/runtime").glob("*")) if p.is_file())).hexdigest()[:10]


def run(cmd, **kw):
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if r.returncode:
        sys.stderr.write(" ".join(map(str, cmd)) + "\n" + r.stderr[-3000:] + "\n")
        raise RuntimeError(f"command failed: {cmd[0]}")
    return r


def h(*parts):
    return hashlib.sha1(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()[:10]


def font_file():
    for p in ("/usr/share/fonts/julietaula-montserrat-fonts/Montserrat-SemiBold.otf",
              "/usr/share/fonts/julietaula-montserrat-fonts/Montserrat-Bold.otf"):
        if Path(p).exists():
            return p
    return FONT / "Montserrat.ttf"


class Build:
    def __init__(self, ep: Path, preview: bool):
        self.ep = ep
        self.cfg = yaml.safe_load((ep / "02_shots/shots.yaml").read_text())
        self.out = ep / "05_renders"
        self.preview = preview
        self.w, self.h = (960, 540) if preview else (W, H)
        self.sd = "shots_preview" if preview else "shots"
        self.cam = None
        if "camera" in self.cfg:
            c = self.cfg["camera"]
            self.cam = {"src": self.path(c["src"]), **json.loads(self.path(c["sync"]).read_text())}
        shots = self.cfg["shots"]
        end = self.cfg["end"]
        for i, s in enumerate(shots):
            s["t_end"] = shots[i + 1]["t"] if i + 1 < len(shots) else end
            f0, f1 = round(s["t"] * FPS), round(s["t_end"] * FPS)
            s["frames"] = f1 - f0
            s["dur"] = s["frames"] / FPS

    def path(self, p):
        p = Path(p)
        return p if p.is_absolute() else self.ep / p

    # ── источники ──────────────────────────────────────────────
    def still(self, name):
        spec = self.cfg["images"][name]
        if isinstance(spec, str):
            spec = {"path": spec}
        src = self.path(spec["path"])
        if "crop" in spec:  # [x, y, w, h] в пикселях исходника
            x, y, cw, ch_ = spec["crop"]
            dst = self.out / "stills" / f"{name}_crop_{h(spec)}.png"
            if not dst.exists():
                run(["ffmpeg", "-v", "error", "-y", "-i", src, "-vf", f"crop={cw}:{ch_}:{x}:{y}", dst])
            src = dst
        if spec.get("grade") != "neutral":
            return src
        dst = self.out / "stills" / f"{name}_neutral.png"
        if not dst.exists():
            L = "(0.3*r(X,Y)+0.59*g(X,Y)+0.11*b(X,Y))"
            # синие пиксели (фон-«чертёж») → нейтральный графит под #303030, янтарь не трогаем;
            # плавная маска по «синеве» убирает ореолы вокруг свечения
            m = "clip((b(X,Y)-r(X,Y))/24,0,1)"
            ch = lambda c: f"{c}(X,Y)*(1-{m})+({L}*1.25+12)*{m}"
            run(["ffmpeg", "-v", "error", "-y", "-i", src, "-vf",
                 f"format=rgb24,geq=r='{ch('r')}':g='{ch('g')}':b='{ch('b')}'", dst])
        return dst

    def photo_still(self, name, caption):
        dst = self.out / "stills" / f"photo_{name}_{h(caption)}.png"
        if dst.exists():
            return dst
        src = self.still(name)
        cap = caption.replace(":", r"\:").replace("'", "’")
        # белая подложка 1000×860; у вертикальных фото — по ширине фото (+50 px с боков)
        vf = (f"[1:v]scale=900:820:force_original_aspect_ratio=decrease,format=rgba,"
              f"pad=w=iw+100:h=860:x=(ow-iw)/2:y=(oh-ih)/2:color=white[p];"
              f"[0:v][p]overlay=(W-w)/2:70")
        if cap:  # без подписи — когда имя уже на плашке (lowers)
            vf += (f",drawtext=fontfile='{font_file()}':text='{cap}':fontcolor=0xF1EEE8:fontsize=46:"
                   f"x=(w-text_w)/2:y=965")
        run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={PLATE}:s={W}x{H}:d=1",
             "-i", src, "-filter_complex", vf, "-frames:v", "1", dst])
        return dst

    def card_stem(self, s):
        base = yaml.safe_load((self.ep / "03_assets/cards" / f"{s['card']}.yaml").read_text())
        defaults = yaml.safe_load((self.ep / "03_assets/cards/_defaults.yaml").read_text()) or {}
        spec = {**defaults, **base}
        last = 0.0
        for key in ("at", "edge_at", "hl_at"):
            if key in s:
                rel = [round(max(0.0, a - s["t"]), 2) for a in s[key]]
                spec[key] = rel
                last = max([last] + [r for r in rel if r < s["dur"]])
            else:  # тайминги из самой спеки (уже относительные)
                last = max([last] + [r for r in spec.get(key, []) if r < s["dur"]])
        # рендерим только анимацию + запас, остальное держим стоп-кадром
        spec["duration"] = round(min(s["dur"], max(last + 2.5, 4.5)), 2)
        key = h(spec, RUNTIME_HASH)  # правка шаблонов/стиля тоже инвалидирует кэш
        return spec, f"{s['id']}_{s['card']}_{key}"

    def scene_stem(self, s):
        """Сцена движка 03_assets/scenes/<имя>.yaml; рендерится не длиннее шота, хвост — стоп-кадр."""
        sdir = self.ep / "03_assets/scenes"
        spec = yaml.safe_load((sdir / f"{s['scene']}.yaml").read_text())
        spec["duration"] = round(min(spec.get("duration", s["dur"]), s["dur"]), 2)
        # копия спеки рендерится из 05_renders/scenes: относительный путь модели считаем от 03_assets/scenes
        src = (spec.get("model") or {}).get("src")
        if src and not Path(src).is_absolute() and (sdir / src).exists():
            spec["model"]["src"] = str((sdir / src).resolve())
        code = [p.read_bytes() for p in sorted((REPO / "tools/scene").glob("s*/**/*")) if p.suffix in (".js", ".py") and "specs" not in p.parts]
        key = h(spec, hashlib.sha1(b"".join(code)).hexdigest(), RUNTIME_HASH)
        return spec, f"{s['scene']}_{key}"

    def scene_mp4(self, s):
        spec, stem = self.scene_stem(s)
        d = self.out / "scenes"
        mp4 = d / "_render" / f"{stem}.mp4"
        if not mp4.exists():
            yml = d / f"{stem}.yaml"
            yml.write_text(yaml.safe_dump(spec, allow_unicode=True, sort_keys=False))
            run([SCENE, yml, "--mp4", "-o", d / "_render"], cwd=REPO)
        return mp4

    def lower_stem(self, name):
        src = self.ep / "03_assets/lowers"
        key = h((src / f"{name}.yaml").read_text(), (src / "_defaults.yaml").read_text(), RUNTIME_HASH)
        return f"{name}_{key}"

    def live_cache(self):
        """Имена (stem) рендеров cards/ и lowers/, которые нужны текущему shots.yaml.
        Всё остальное в 05_renders/{cards,lowers} — устаревший кэш (tools/episode/clean.py)."""
        cards = {self.card_stem(s)[1] for s in self.cfg["shots"] if s["kind"] == "card"}
        lowers = {self.lower_stem(n) for s in self.cfg["shots"] for n, *_ in s.get("lowers", [])}
        scenes = {self.scene_stem(s)[1] for s in self.cfg["shots"] if s["kind"] == "scene"}
        return {"cards": cards, "lowers": lowers, "scenes": scenes}

    def card_mov(self, s):
        spec, stem = self.card_stem(s)
        d = self.out / "cards"
        mov = d / "_render" / f"{stem}.mov"
        if not mov.exists():
            yml = d / f"{stem}.yaml"
            yml.write_text(yaml.safe_dump(spec, allow_unicode=True, sort_keys=False))
            run([RENDER, yml, "--mov", "-o", d / "_render"], cwd=REPO)
        return mov

    def lower_mov(self, name):
        d = self.out / "lowers"
        src = self.ep / "03_assets/lowers"
        stem = self.lower_stem(name)
        mov = d / "_render" / f"{stem}.mov"
        if not mov.exists():
            shutil.copy(src / f"{name}.yaml", d / f"{stem}.yaml")
            shutil.copy(src / "_defaults.yaml", d / "_defaults.yaml")
            run([RENDER, d / f"{stem}.yaml", "--mov", "-o", d / "_render"], cwd=REPO)
        return mov

    def cam_pieces(self, t0, t1):
        """Куски камеры под отрезком [t0, t1) чистого закадра: [(cam_start, dur, номер куска)]."""
        out = []
        for i, g in enumerate(self.cam["segments"]):
            a, b = max(t0, g["t"]), min(t1, g["t"] + g["dur"])
            if b - a > 1e-3:
                out.append((g["cam"] + (a - g["t"]) * self.cam["a"], b - a, i))
        return out

    # ── шот ────────────────────────────────────────────────────
    def shot(self, s):
        out = self.out / self.sd / f"{s['id']}.mp4"
        w, hh, n, dur = self.w, self.h, s["frames"], s["dur"]
        inputs, fc = [], []
        k = s["kind"]
        if k == "clip":
            src = self.path(self.cfg["sources"][s["src"]])
            sp = s.get("speed", 1.0)  # 0.5 — замедление вдвое (кадры 60p не теряются)
            inputs += ["-ss", str(s["in"]), "-t", f"{dur * sp + 1:.3f}", "-i", src]
            crop = f"crop={s['crop']}," if s.get("crop") else ""  # "w:h:x:y" — например, срезать поля записи экрана
            slow = f"setpts=PTS/{sp},tpad=stop_mode=clone:stop_duration=2," if sp != 1.0 else "tpad=stop_mode=clone:stop_duration=2,"
            fc.append(f"[0:v]{crop}{slow}fps={FPS},setsar=1,split[a][b];"
                      f"[a]scale={w}:-2,crop={w}:{hh},gblur=sigma={40 * w // W},eq=brightness=-0.18:saturation=0.8[bg];"
                      f"[b]scale=-2:{hh}[fg];[bg][fg]overlay=(W-w)/2:0[v0]")
        elif k == "cam":
            pieces = self.cam_pieces(s["t"], s["t_end"])
            fx, fy = s.get("focus", [0.5, 0.4])
            for j, (c0, d, gi) in enumerate(pieces):
                inputs += ["-ss", f"{c0:.3f}", "-t", f"{d + 0.05:.3f}", "-i", self.cam["src"]]
                z = s.get("zoom", 1.0) * (s["punch"] if s.get("punch") and gi % 2 else 1.0)
                zw, zh = int(w * z) // 2 * 2, int(hh * z) // 2 * 2
                fc.append(f"[{j}:v]fps={FPS},scale={zw}:{zh},crop={w}:{hh}:{int((zw - w) * fx)}:{int((zh - hh) * fy)},"
                          f"setsar=1,trim=duration={d:.4f},setpts=PTS-STARTPTS[p{j}]")
            fc.append("".join(f"[p{j}]" for j in range(len(pieces))) + f"concat=n={len(pieces)}:v=1:a=0,"
                      f"tpad=stop_mode=clone:stop_duration=1[v0]")
        elif k in ("image", "photo"):
            img = self.still(s["img"]) if k == "image" else self.photo_still(s["img"], s.get("caption", ""))
            z = 0.06 if k == "image" else 0.03
            fit = s.get("fit")
            big = self.out / "stills" / f"{Path(img).stem}_{h(str(img))}_{2 * w}{'_blur' if fit == 'blur' else ''}.png"
            if fit == "blur" and not big.exists():
                # вертикальная/квадратная картинка по центру на размытом и затемнённом фоне самой себя
                run(["ffmpeg", "-v", "error", "-y", "-i", img, "-filter_complex",
                     f"[0:v]format=rgb24,split[a][b];"
                     f"[a]scale={2 * w}:{2 * hh}:force_original_aspect_ratio=increase,crop={2 * w}:{2 * hh},"
                     f"gblur=sigma=60,eq=brightness=-0.2:saturation=0.7[bg];"
                     f"[b]scale=-2:{2 * hh}:flags=lanczos[fg];[bg][fg]overlay=(W-w)/2:0", big])
            if not big.exists():
                run(["ffmpeg", "-v", "error", "-y", "-i", img, "-vf",
                     f"format=rgb24,scale={2 * w}:{2 * hh}:force_original_aspect_ratio=increase:flags=lanczos,"
                     f"crop={2 * w}:{2 * hh}", big])
            inputs += ["-i", big]
            fc.append(f"[0:v]"
                      f"zoompan=z='1+{z}*on/{max(n, 1)}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d={n + FPS}:s={w}x{hh}:fps={FPS},"
                      f"setsar=1[v0]")
        elif k == "card":
            mov = self.card_mov(s)
            inputs += ["-i", mov]
            fc.append(f"[0:v]fps={FPS},scale={w}:{hh},format=yuva420p,"
                      f"tpad=stop_mode=clone:stop_duration={dur + 1:.3f}[c];"
                      f"color=c={PLATE}:s={w}x{hh}:r={FPS}:d={dur + 1:.3f}[pl];[pl][c]overlay=0:0:shortest=1[v0]")
        elif k == "scene":
            inputs += ["-i", self.scene_mp4(s)]
            fc.append(f"[0:v]fps={FPS},scale={w}:{hh},tpad=stop_mode=clone:stop_duration={dur + 1:.3f}[v0]")
        elif k == "black":
            inputs += ["-f", "lavfi", "-t", f"{dur + 1:.3f}", "-i", f"color=c=black:s={w}x{hh}:r={FPS}"]
            fc.append("[0:v]null[v0]")
        else:
            raise ValueError(k)
        cur = "v0"
        for j, (name, at, dl) in enumerate(s.get("lowers", [])):
            idx = len([x for x in inputs if x == "-i"])
            inputs += ["-i", self.lower_mov(name)]
            off = max(0.0, at - s["t"])
            fc.append(f"[{idx}:v]fps={FPS},scale={w}:{hh},format=yuva420p,"
                      f"tpad=stop_mode=clone:stop_duration={dl:.3f},trim=duration={dl:.3f},"
                      f"fade=out:st={dl - 0.35:.3f}:d=0.35:alpha=1,setpts=PTS-STARTPTS+{off:.3f}/TB[l{j}];"
                      f"[{cur}][l{j}]overlay=0:0:eof_action=pass[o{j}]")
            cur = f"o{j}"
        post = [f"trim=end_frame={n}", "setpts=PTS-STARTPTS"]
        if s.get("fade_in"):
            post.append(f"fade=in:st=0:d={s['fade_in']}")
        if s.get("fade_out"):
            post.append(f"fade=out:st={dur - s['fade_out']:.3f}:d={s['fade_out']}")
        post.append("format=yuv420p")
        fc.append(f"[{cur}]{','.join(post)}[out]")
        run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(fc), "-map", "[out]",
             "-an", "-c:v", "libx264", "-preset", "veryfast" if self.preview else "medium",
             "-crf", "16", "-r", str(FPS), "-frames:v", str(n), out])
        got = int(run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
                       "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", out]).stdout.strip().strip(",").split(",")[0])
        if got != n:
            raise RuntimeError(f"{s['id']}: {got} кадров вместо {n}")
        return s["id"]

    def build(self, only=None, jobs=4, mix=None, audio_only=False):
        if mix:
            extra = yaml.safe_load((self.ep / "02_shots" / f"mix_{mix}.yaml").read_text()) or {}
            self.cfg["music"] = self.cfg.get("music", []) + extra.get("music", [])
        silent = self.out / self.sd / "_video.mp4"
        if not audio_only:
            self.build_video(only, jobs, silent)
        elif not silent.exists():
            raise SystemExit(f"--audio-only: нет {silent}, сначала собрать видео")
        self.mux(silent, mix)

    def build_video(self, only, jobs, silent):
        for d in (self.sd, "stills", "cards/_render", "lowers/_render", "scenes/_render"):
            (self.out / d).mkdir(parents=True, exist_ok=True)
        shots = self.cfg["shots"]
        todo = [s for s in shots if not only or s["id"] in only]
        # карточки и плашки рендерим заранее последовательно (Chromium тяжёлый)
        for s in todo:
            if s["kind"] == "card":
                self.card_mov(s)
            for name, *_ in s.get("lowers", []):
                self.lower_mov(name)
        scenes = {self.scene_stem(s)[1]: s for s in todo if s["kind"] == "scene"}
        with cf.ThreadPoolExecutor(jobs) as ex:
            for f in cf.as_completed([ex.submit(self.scene_mp4, s) for s in scenes.values()]):
                print("▣", f.result().stem, flush=True)
        with cf.ThreadPoolExecutor(jobs) as ex:
            for f in cf.as_completed([ex.submit(self.shot, s) for s in todo]):
                print("✓", f.result(), flush=True)
        lst = self.out / self.sd / "concat.txt"
        lst.write_text("".join(f"file '{s['id']}.mp4'\n" for s in shots))
        run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", silent])

    def mux(self, silent, mix=None):
        exp = self.ep / "06_edit/export"
        exp.mkdir(parents=True, exist_ok=True)
        tag = ("_preview" if self.preview else "") + (f"_{mix}" if mix else "")
        final = exp / f"{self.ep.name}_draft{tag}.mp4"
        end = self.cfg["end"]
        inputs = ["-i", silent, "-i", self.path(self.cfg.get("voiceover", "00_input/voiceover.wav"))]
        # голос нормализуется отдельно и дополняется тишиной до end (хвост под конечную заставку)
        fc = [f"[1:a]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo,"
              f"apad,atrim=end={end:.3f}[vo]"]
        mix = ["[vo]"]
        for j, m in enumerate(self.cfg.get("music", [])):
            # music: {path, t, in, until?, gain_db, duck_until?, gain_after_db?, ramp?, fade_in, fade_out}
            # until — где дорожка кончается (с fade_out перед ним); по умолчанию end
            # gain_db — уровень под голосом; после duck_until плавно (ramp, с) поднимается до gain_after_db
            inputs += ["-i", self.path(m["path"])]
            t0, dur = m["t"], m.get("until", end) - m["t"]
            g0, g1 = m.get("gain_db", -22), m.get("gain_after_db", m.get("gain_db", -22))
            tu, rp = m.get("duck_until", end), m.get("ramp", 2.0)
            vol = (f"pow(10,({g0}+({g1}-({g0}))*clip((t-{tu})/{rp},0,1))/20)")
            fc.append(f"[{j + 2}:a]atrim=start={m.get('in', 0)}:duration={dur:.3f},asetpts=PTS-STARTPTS,"
                      f"aresample=48000,aformat=channel_layouts=stereo,"
                      f"afade=in:d={m.get('fade_in', 2)},afade=out:st={dur - m.get('fade_out', 4):.3f}:d={m.get('fade_out', 4)},"
                      f"adelay={round(t0 * 1000)}:all=1,volume='{vol}':eval=frame[m{j}]")
            mix.append(f"[m{j}]")
        fc.append(f"{''.join(mix)}amix=inputs={len(mix)}:normalize=0:duration=first,"
                  f"alimiter=limit=0.89:level=false[a]")
        run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(fc),
             "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k",
             "-movflags", "+faststart", "-t", f"{end:.3f}", final])
        self.write_meta(final, mix)
        print("→", final)

    def write_meta(self, final, mix=None):
        """Происхождение экспорта (EPISODE_DATA.md §4): версия кода и какие рендеры карточек/плашек
        вошли в монтаж. По нему tools/episode/clean.py понимает, какой кэш реально использован."""
        def git(*a):
            r = subprocess.run(["git", "-C", REPO, *a], capture_output=True, text=True)
            return r.stdout.strip() if r.returncode == 0 else None
        renders = sorted({str(p.relative_to(self.ep)) for s in self.cfg["shots"] for p in
                          ([self.out / "cards/_render" / f"{self.card_stem(s)[1]}.mov"] if s["kind"] == "card" else [])
                          + ([self.out / "scenes/_render" / f"{self.scene_stem(s)[1]}.mp4"] if s["kind"] == "scene" else [])
                          + [self.out / "lowers/_render" / f"{self.lower_stem(n)}.mov" for n, *_ in s.get("lowers", [])]})
        meta = {
            "artifact": str(final.relative_to(self.ep)),
            "step": "montage.build",
            "params": {"preview": self.preview, "mix": mix},
            "code": {"commit": git("rev-parse", "HEAD"),
                     "dirty_tools": bool(git("status", "--porcelain", "--", "tools")),
                     "runtime_hash": RUNTIME_HASH},
            "inputs": [{"path": "02_shots/shots.yaml",
                        "sha256": hashlib.sha256((self.ep / "02_shots/shots.yaml").read_bytes()).hexdigest()}],
            "renders": renders,
            "created_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        Path(f"{final}.meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("episode")
    ap.add_argument("--only")
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("-j", "--jobs", type=int, default=4)
    ap.add_argument("--mix", help="вариант звука: 02_shots/mix_<имя>.yaml (доп. дорожки music)")
    ap.add_argument("--audio-only", action="store_true", help="не пересобирать видео, только свести звук")
    a = ap.parse_args()
    b = Build(Path(a.episode).resolve(), a.preview)
    b.build(set(a.only.split(",")) if a.only else None, a.jobs, a.mix, a.audio_only)


if __name__ == "__main__":
    main()
