#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.50", "pyyaml>=6", "pillow>=10"]
# ///
"""Рендер сцен движка (прототип): YAML → Chromium (WebGL на GPU) → PNG / контактный лист / видео.

  tools/scene/render.py tools/scene/specs/ddr5            # PNG финального кадра + sheet + lint
  tools/scene/render.py spec.yaml --mp4                   # плюс видео
  tools/scene/render.py spec.yaml --at 2.0                # кадр в момент t

Рядом пишется <имя>.lint.json: перекрытия подписей, подписи шире корпуса и т. п.
"""
import argparse, base64, hashlib, io, json, os, re, shutil, subprocess, sys, time
from pathlib import Path

import yaml
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
GPU_ARGS = ["--use-angle=vulkan", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"]


def ensure_bundle():
    dist = ROOT / "dist/scene.js"
    src = max(p.stat().st_mtime for p in (ROOT / "src").rglob("*.js"))
    if not dist.exists() or dist.stat().st_mtime < src:
        if not (ROOT / "node_modules").exists():
            subprocess.run(["npm", "install", "--silent"], cwd=ROOT, check=True)
        subprocess.run(["node", "build.mjs"], cwd=ROOT, check=True)


def sculta_bin():
    """Путь к sculta: $SCULTA, PATH или локальная сборка ~/git/sculta."""
    for c in (os.environ.get("SCULTA"), shutil.which("sculta"), str(Path.home() / "git/sculta/target/release/sculta")):
        if c and Path(c).exists(): return c
    sys.exit("sculta не найден: задайте $SCULTA или соберите ~/git/sculta (cargo build --release)")


def build_model(src, spec_dir):
    """Sculta-Pipe → GLB (все части сцены), кэш по хэшу исходника. Возвращает (base64, лог eval)."""
    p = next((q for q in (spec_dir / src, ROOT / "models" / src) if q.exists()), None)
    if not p: sys.exit(f"model: не найден {src}")
    code = p.read_bytes()
    cache = ROOT / ".cache"; cache.mkdir(exist_ok=True)
    glb = cache / f"{p.stem}.{hashlib.sha1(code).hexdigest()[:12]}.glb"
    log = ""
    if not glb.exists():
        t0 = time.time()
        r = subprocess.run([sculta_bin(), "eval", "--strict", "--scene", "--out", str(glb)], input=code, capture_output=True)
        if r.returncode: sys.exit(f"sculta: {p.name}\n{r.stdout.decode()}{r.stderr.decode()}")
        log = f"  sculta: {p.name} → {glb.name} за {time.time() - t0:.2f} с"
    return base64.b64encode(glb.read_bytes()).decode(), log


def collect(inputs):
    out = []
    for i in map(Path, inputs):
        out += sorted(p for p in i.glob("*.yaml") if not p.name.startswith("_")) if i.is_dir() else [i]
    return out


def dedupe(lint):
    """Одна запись на нарушение: t — первый момент, ts — все моменты, где оно есть."""
    out = {}
    for e in lint:
        k = json.dumps({k: v for k, v in e.items() if k not in ("t", "cover", "zoom")}, ensure_ascii=False, sort_keys=True)
        k = re.sub(r"\d+(?:[.,]\d+)?", "#", k)   # «t = 1.05 нс» и «t = 3.68 нс» — одно и то же нарушение
        if k in out: out[k]["ts"].append(e["t"])
        else: out[k] = {**e, "ts": [e["t"]]}
    for e in out.values(): e["t"] = min(e["ts"]); e["ts"] = sorted(set(e["ts"]))
    return sorted(out.values(), key=lambda e: (e["t"], e["rule"]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("specs", nargs="+")
    ap.add_argument("--at", type=float)
    ap.add_argument("--mp4", action="store_true")
    ap.add_argument("--mov", action="store_true")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--cpu", action="store_true", help="SwiftShader вместо GPU")
    ap.add_argument("-o", "--out")
    a = ap.parse_args()
    ensure_bundle()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=[] if a.cpu else GPU_ARGS)
        page = browser.new_page(viewport={"width": 1920, "height": 1080})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and errors.append(m.text))
        for sp in collect(a.specs):
            spec = yaml.safe_load(sp.read_text())
            if "spice" in spec:
                sys.path.insert(0, str(ROOT / "sim"))
                import ngspice
                t0 = time.time(); spec["__sim"] = ngspice.run(spec["spice"])
                print(f"  ngspice: {len(spec['spice']['cases'])} вар. за {time.time() - t0:.1f} с · " + "; ".join(f"{k}: выброс {c['meta']['overshoot_pct']}%, уст. {c['meta']['settle_ns']} нс" for k, c in spec["__sim"]["cases"].items()))
            if "model" in spec:
                spec["__glb"], log = build_model(spec["model"]["src"], sp.parent)
                if log: print(log)
            out = Path(a.out) if a.out else sp.parent / "_render"
            out.mkdir(parents=True, exist_ok=True)
            W, H = spec.get("size", [1920, 1080])
            page.set_viewport_size({"width": W, "height": H})
            page.goto((ROOT / "index.html").as_uri())
            try:
                info = page.evaluate("s => KS.load(s)", spec)
            except Exception as e:
                print(f"✗ {sp.name}: {e}"); continue
            dur = info["duration"]
            stage = page.locator("#stage")
            shot = lambda t: (page.evaluate("t => KS.seek(t)", t), stage.screenshot(type="png", omit_background=True))[1]
            t_end = a.at if a.at is not None else dur
            t0 = time.time(); png = shot(t_end); dt = time.time() - t0
            (out / f"{sp.stem}.png").write_bytes(png)
            lint = []
            add_lint = lambda: lint.extend(page.evaluate("() => KS.lint()"))
            add_lint()
            # контактный лист 4×2; lint — в каждом его моменте (наезды, сборка, развёртка)
            ts = [dur * (i + 1) / 8 for i in range(8)]
            sheet = Image.new("RGBA", (W, H), (17, 17, 17, 255))
            tw, th = W // 4, H // 4
            for i, t in enumerate(ts):
                im = Image.open(io.BytesIO(shot(t))).convert("RGBA").resize((tw, th))
                add_lint()
                sheet.alpha_composite(im, ((i % 4) * tw, (i // 4) * th + th))
            sheet.save(out / f"{sp.stem}.sheet.png")
            lint = dedupe(lint)
            (out / f"{sp.stem}.lint.json").write_text(json.dumps({"lint": lint, "inspect": page.evaluate("() => KS.inspect()")}, ensure_ascii=False, indent=1))
            perf = page.evaluate("() => KS.perf()")
            msg = f"✓ {sp.name}: {info['parts']} корп., {info['traces']} дор., кадр {dt:.2f} с, подписи ≤ {perf} мс, lint {len(lint)}" + (f"\n  stats: {json.dumps(info['stats'], ensure_ascii=False)}" if info.get("stats") else "")
            for kind in [k for k in ("mp4", "mov") if getattr(a, k)]:
                vargs = ["-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p"] if kind == "mp4" else ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le"]
                ff = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", str(a.fps), "-i", "-", *vargs, str(out / f"{sp.stem}.{kind}")], stdin=subprocess.PIPE)
                t0 = time.time(); n = int(dur * a.fps)
                for f in range(n):
                    ff.stdin.write(shot(f / a.fps))
                ff.stdin.close(); ff.wait()
                msg += f", {kind} {n} кадров за {time.time() - t0:.0f} с"
            print(msg)
            for e in errors: print("  JS:", e)
            errors.clear()
        browser.close()


if __name__ == "__main__":
    sys.exit(main())
