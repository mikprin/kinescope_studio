#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.50", "pyyaml>=6", "pillow>=10"]
# ///
"""Рендер инфографики «Мастерская» из YAML-спеки.

    tools/infographics/render.py SPEC.yaml [SPEC2.yaml | DIR ...] [опции]

По умолчанию делает финальный кадр (PNG) и контактный лист анимации (sheet.png):
этого хватает, чтобы проверить карточку глазами. Видео — флагами --mov / --mp4.

Выход: <каталог спеки>/_render/<имя>.{png,sheet.png,mov,mp4,html,meta.json}
или каталог из --out. Подробно: tools/infographics/README.md
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import yaml
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

TOOL_VERSION = "0.1.0"
HERE = Path(__file__).resolve().parent
RUNTIME = HERE / "runtime"
W, H = 1920, 1080
BG = "0x303030"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def runtime_hash() -> str:
    h = hashlib.sha256()
    for p in sorted(RUNTIME.rglob("*")) + sorted((HERE / "assets").rglob("*")):
        if p.is_file():
            h.update(p.name.encode())
            h.update(p.read_bytes())
    return h.hexdigest()[:16]


def load_spec(path: Path) -> dict:
    """Спека = _defaults.yaml из того же каталога (если есть) + сама спека."""
    spec: dict = {}
    defaults = path.parent / "_defaults.yaml"
    if defaults.exists() and defaults != path:
        spec.update(yaml.safe_load(defaults.read_text()) or {})
    data = yaml.safe_load(path.read_text())
    if not isinstance(data, dict) or "template" not in data:
        raise SystemExit(f"{path}: в спеке нет поля template")
    spec.update(data)
    return spec


def collect(inputs: list[str]) -> list[Path]:
    out: list[Path] = []
    for s in inputs:
        p = Path(s)
        if p.is_dir():
            out += sorted(x for x in p.glob("*.y*ml") if not x.name.startswith("_"))
        elif p.exists():
            out.append(p)
        else:
            raise SystemExit(f"нет файла {p}")
    return out


class Stage:
    """Страница Chromium с загруженным runtime. Одна на весь запуск."""

    def __init__(self, pw, scale: float = 1.0):
        self.browser = pw.chromium.launch()
        self.page = self.browser.new_page(viewport={"width": W, "height": H}, device_scale_factor=scale)
        self.errors: list[str] = []
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.on("console", lambda m: m.type == "error" and self.errors.append(m.text))

    def load(self, spec: dict) -> dict:
        self.errors.clear()
        self.page.goto((RUNTIME / "index.html").as_uri())
        try:
            info = self.page.evaluate("spec => KS.load(spec)", spec)
        except Exception as e:  # noqa: BLE001
            raise SystemExit(f"ошибка в шаблоне: {e}\n" + "\n".join(self.errors)) from e
        if self.errors:
            raise SystemExit("ошибки на странице:\n" + "\n".join(self.errors))
        return info

    def frame(self, t: float) -> bytes:
        self.page.evaluate("t => KS.seek(t)", t)
        return self.page.locator("#stage").screenshot(type="png", omit_background=True)

    def close(self):
        self.browser.close()


def contact_sheet(stage: Stage, end: float, duration: float, n: int = 8) -> Image.Image:
    """Сетка кадров анимации появления + финальный кадр: проверка без просмотра видео."""
    times = [round(end * (i + 1) / (n - 1), 2) for i in range(n - 1)] + [duration]
    tw, th = 640, 360
    cols = 4
    rows = (len(times) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * tw + (cols + 1) * 12, rows * (th + 40) + 12), (17, 17, 17))
    d = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype(str(HERE / "assets/fonts/JetBrainsMono.ttf"), 20)
    except OSError:
        font = ImageFont.load_default()
    for i, t in enumerate(times):
        img = Image.open(io.BytesIO(stage.frame(t))).convert("RGBA")
        bg = Image.new("RGBA", img.size, (48, 48, 48, 255))
        bg.alpha_composite(img)
        thumb = bg.convert("RGB").resize((tw, th), Image.LANCZOS)
        x = 12 + (i % cols) * (tw + 12)
        y = 12 + (i // cols) * (th + 40)
        sheet.paste(thumb, (x, y))
        d.text((x, y + th + 6), f"t = {t:.2f} c" + ("  (финал)" if i == len(times) - 1 else ""), fill=(200, 200, 200), font=font)
    return sheet


def encode(stage: Stage, duration: float, fps: int, out: Path, kind: str):
    if not shutil.which("ffmpeg"):
        raise SystemExit("нужен ffmpeg")
    if kind == "mov":  # мастер для монтажа: ProRes 4444 с альфа-каналом
        args = ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", "-vendor", "apl0"]
        filt = []
    else:  # превью: H.264 поверх фона
        args = ["-c:v", "libx264", "-crf", "18", "-preset", "medium", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
        filt = ["-filter_complex", f"color=c={BG}:s={W}x{H}:r={fps}[b];[b][0:v]overlay=shortest=1"]
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", str(fps), "-i", "-", *filt, *args, str(out)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    frames = round(duration * fps)
    for i in range(frames):
        proc.stdin.write(stage.frame(i / fps))
        if i % fps == 0:
            print(f"\r  {out.suffix[1:]} {i}/{frames}", end="", file=sys.stderr, flush=True)
    proc.stdin.close()
    if proc.wait() != 0:
        raise SystemExit(f"ffmpeg завершился с ошибкой ({out})")
    print(f"\r  {out.suffix[1:]} {frames}/{frames}", file=sys.stderr)


def dev_html(spec: dict, out: Path):
    """Страница с ползунком времени: открыть в браузере и покрутить анимацию."""
    rt = RUNTIME.as_uri()
    html = (RUNTIME / "index.html").read_text()
    html = html.replace('href="', f'href="{rt}/').replace('src="', f'src="{rt}/')
    html = html.replace("</body>", f"<script>window.KS_SPEC = {json.dumps(spec, ensure_ascii=False)};</script>\n"
                                   f'<script src="{rt}/dev.js"></script>\n</body>')
    out.write_text(html)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("specs", nargs="+", help="YAML-спеки или каталоги с ними (файлы на _ пропускаются)")
    ap.add_argument("-o", "--out", help="каталог вывода (по умолчанию <каталог спеки>/_render)")
    ap.add_argument("--mov", action="store_true", help="ProRes 4444 с альфой — для монтажа")
    ap.add_argument("--mp4", action="store_true", help="H.264-превью поверх фона")
    ap.add_argument("--html", action="store_true", help="страница с ползунком времени")
    ap.add_argument("--no-sheet", action="store_true", help="не делать контактный лист")
    ap.add_argument("--at", type=float, help="момент для PNG (по умолчанию — конец карточки)")
    ap.add_argument("--fps", type=int, help="кадров в секунду (по умолчанию из спеки или 30)")
    ap.add_argument("--bg", choices=["plate", "none"], help="переопределить фон: plate — фон канала, none — прозрачный")
    a = ap.parse_args()

    paths = collect(a.specs)
    rt_hash = runtime_hash()
    with sync_playwright() as pw:
        stage = Stage(pw)
        for path in paths:
            t0 = time.time()
            spec = load_spec(path)
            if a.bg:
                spec["bg"] = a.bg
            out_dir = Path(a.out) if a.out else path.parent / "_render"
            out_dir.mkdir(parents=True, exist_ok=True)
            name = path.stem
            info = stage.load(spec)
            dur, end = info["duration"], info["end"]
            fps = a.fps or int(spec.get("fps", 30))
            outputs = {}

            png = out_dir / f"{name}.png"
            png.write_bytes(stage.frame(a.at if a.at is not None else dur))
            outputs["png"] = png
            if not a.no_sheet:
                sp = out_dir / f"{name}.sheet.png"
                contact_sheet(stage, end, dur).save(sp)
                outputs["sheet"] = sp
            if a.html:
                hp = out_dir / f"{name}.html"
                dev_html(spec, hp)
                outputs["html"] = hp
            if a.mov:
                outputs["mov"] = out_dir / f"{name}.mov"
                encode(stage, dur, fps, outputs["mov"], "mov")
            if a.mp4:
                outputs["mp4"] = out_dir / f"{name}.mp4"
                encode(stage, dur, fps, outputs["mp4"], "mp4")

            meta = {
                "artifact": str(png.name),
                "step": "infographics.render",
                "step_version": TOOL_VERSION,
                "runtime": rt_hash,
                "inputs": [{"path": str(path), "sha256": sha256(path.read_bytes())}],
                "params": {"fps": fps, "bg": spec.get("bg", "plate"), "template": spec["template"]},
                "duration_s": dur,
                "anim_end_s": end,
                "outputs": {k: {"path": v.name, "sha256": sha256(v.read_bytes())} for k, v in outputs.items()},
                "producer": {"kind": "tool", "name": "tools/infographics/render.py"},
                "render_time_s": round(time.time() - t0, 2),
                "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
            (out_dir / f"{name}.meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2))
            print(f"✓ {name}  {spec['template']}  {dur:.2f} c  → " + ", ".join(str(v) for v in outputs.values()))
        stage.close()


if __name__ == "__main__":
    main()
