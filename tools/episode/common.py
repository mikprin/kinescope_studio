"""Общее для tools/episode/clean.py и archive.py: что эпизод читает при сборке,
что в нём является восстановимым кэшем, размеры, версия кода."""
from __future__ import annotations

import json
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools/montage"))

SHOTS = "02_shots/shots.yaml"
SHORT = "02_shots/short.yaml"
EXPORT = "06_edit/export"


@dataclass(frozen=True)
class Ref:
    role: str   # source | image | voiceover | music | card | lower | short-img | short-audio | short-words
    raw: str    # как записано в YAML
    path: Path  # абсолютный путь


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def run_id():
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def human(n: int) -> str:
    for u in ("B", "K", "M", "G", "T"):
        if abs(n) < 1024 or u == "T":
            return f"{n:.1f}{u}" if u not in ("B",) else f"{n}B"
        n /= 1024
    return str(n)


def size(p: Path) -> int:
    if p.is_symlink() or p.is_file():
        return p.lstat().st_size
    return sum(f.lstat().st_size for f in p.rglob("*") if f.is_file() or f.is_symlink())


def resolve(ep: Path, p: str) -> Path:
    q = Path(p).expanduser()
    return (q if q.is_absolute() else ep / q).resolve()


def inputs(ep: Path) -> list[Ref]:
    """Все файлы, которые читают build.py (shots.yaml) и short.py (short.yaml).
    Без них монтаж из YAML не восстановить."""
    refs: list[Ref] = []
    f = ep / SHOTS
    if f.exists():
        cfg = yaml.safe_load(f.read_text()) or {}
        for k, v in (cfg.get("sources") or {}).items():
            refs.append(Ref("source", v, resolve(ep, v)))
        for k, v in (cfg.get("images") or {}).items():
            v = v if isinstance(v, str) else v["path"]
            refs.append(Ref("image", v, resolve(ep, v)))
        vo = cfg.get("voiceover", "00_input/voiceover.wav")
        refs.append(Ref("voiceover", vo, resolve(ep, vo)))
        for m in cfg.get("music") or []:
            refs.append(Ref("music", m["path"], resolve(ep, m["path"])))
        shots = cfg.get("shots") or []
        if any(s.get("kind") == "card" for s in shots):
            refs.append(Ref("card", "03_assets/cards/_defaults.yaml", ep / "03_assets/cards/_defaults.yaml"))
        if any(s.get("lowers") for s in shots):
            refs.append(Ref("lower", "03_assets/lowers/_defaults.yaml", ep / "03_assets/lowers/_defaults.yaml"))
        for s in shots:
            if s.get("kind") == "card":
                r = f"03_assets/cards/{s['card']}.yaml"
                refs.append(Ref("card", r, ep / r))
            for name, *_ in s.get("lowers") or []:
                r = f"03_assets/lowers/{name}.yaml"
                refs.append(Ref("lower", r, ep / r))
    for f in [ep / SHORT, *sorted(ep.glob("shorts/*/short.yaml"))]:
        if not f.exists():
            continue
        cfg = yaml.safe_load(f.read_text()) or {}
        for s in cfg.get("shots") or []:
            for key in ("img", "video", "panel"):
                if s.get(key):
                    refs.append(Ref(f"short-{key}", s[key], resolve(ep, s[key])))
        for m in cfg.get("music") or []:
            refs.append(Ref("short-music", m["path"], resolve(ep, m["path"])))
        if cfg.get("voice"):
            refs.append(Ref("short-voice", cfg["voice"]["src"], resolve(ep, cfg["voice"]["src"])))
        for key, role in (("audio", "short-audio"), ("words", "short-words")):
            if cfg.get(key):
                refs.append(Ref(role, cfg[key], resolve(ep, cfg[key])))
    seen, out = set(), []
    for r in refs:
        if r.path not in seen:
            seen.add(r.path)
            out.append(r)
    return out


def is_inside(p: Path, root: Path) -> bool:
    try:
        p.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def live_cache(ep: Path) -> dict[str, set[str]] | None:
    """stem-ы рендеров карточек и плашек, на которые ссылается текущий shots.yaml (через build.py)."""
    if not (ep / SHOTS).exists():
        return None
    from build import Build  # tools/montage/build.py
    return Build(ep, preview=False).live_cache()


def final_exports(ep: Path) -> list[Path]:
    """Финальные экспорты: *_v<N>.mp4 (в т.ч. шорты). Черновики и превью сюда не входят."""
    d = ep / EXPORT
    return sorted(p for p in d.glob("*_v[0-9]*.mp4")) if d.exists() else []


def redundant_drafts(ep: Path) -> list[Path]:
    """*_draft.mp4, байт-в-байт совпадающие с одним из *_v<N>.mp4 (экспорт = переименованный черновик)."""
    d = ep / EXPORT
    if not d.exists():
        return []
    finals = final_exports(ep)
    out = []
    for dr in d.glob("*_draft.mp4"):
        for v in finals:
            if v.stat().st_size == dr.stat().st_size and same_bytes(v, dr):
                out.append(dr)
                break
    return out


def same_bytes(a: Path, b: Path, chunk=1 << 22) -> bool:
    with a.open("rb") as fa, b.open("rb") as fb:
        while True:
            x, y = fa.read(chunk), fb.read(chunk)
            if x != y:
                return False
            if not x:
                return True


def code_version() -> dict:
    def git(*a):
        r = subprocess.run(["git", "-C", REPO, *a], capture_output=True, text=True)
        return r.stdout.strip() if r.returncode == 0 else None
    dirty = git("status", "--porcelain", "--", "tools", "scripts")
    return {"commit": git("rev-parse", "HEAD"), "dirty_tools": bool(dirty)}


def log_event(ep: Path, rid: str, **ev):
    """Строка в runs/<run_id>.jsonl (EPISODE_DATA.md §7)."""
    d = ep / "runs"
    d.mkdir(exist_ok=True)
    with (d / f"{rid}.jsonl").open("a") as f:
        f.write(json.dumps({"ts": now_iso(), "run_id": rid, **ev}, ensure_ascii=False) + "\n")
