#!/usr/bin/env -S uv run --quiet --with pyyaml python
"""Чистка восстановимого кэша эпизода. По умолчанию только показывает, что удалит.

    tools/episode/clean.py episodes/<id>                  # уровень stale, сухой прогон
    tools/episode/clean.py episodes/<id> --level cards    # + все рендеры карточек и плашек
    tools/episode/clean.py episodes/<id> --level renders --yes   # весь 05_renders, удалить
    tools/episode/clean.py episodes --all                 # сводка по всем эпизодам

Уровни (каждый включает предыдущий):
  stale    устаревший кэш: рендеры карточек и плашек, которые не нужны текущему shots.yaml
           и не вошли в экспорт (для каждой карточки без «живого» рендера остаётся самый
           свежий — им собран монтаж прошлой версией шаблонов), 05_renders/shots_preview, *_preview.mp4,
           05_renders/shots/_video.mp4, черновик *_draft.mp4, совпадающий байт-в-байт с *_v<N>.mp4.
  cards    + все рендеры 05_renders/{cards,lowers} (ProRes 4444, основной вес эпизода).
           Нарезанные шоты остаются: build.py --only <шот> перерендерит одну карточку.
  renders  + весь 05_renders (шоты, stills, short) и *_draft.mp4, если есть финальный *_v<N>.mp4.

Восстановление монтажа: tools/montage/build.py episodes/<id> (и short.py для шорта) —
карточки перерендерятся по хэшу из 03_assets/cards + shots.yaml.
Перед уровнями cards/renders проверяется, что все входы shots.yaml/short.yaml на месте
(исходники, картинки, закадр, музыка, спеки карточек); иначе отказ (--force — удалить всё равно).
Не трогает: 00_input, 01_*, 02_shots, 03_assets, gfx, 07_publish, финальные экспорты.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path

from common import (EXPORT, code_version, human, inputs, live_cache, log_event,
                    redundant_drafts, final_exports, run_id, size)

LEVELS = ("stale", "cards", "renders")


HASH = re.compile(r"^(.*)_[0-9a-f]{10}$")


def keep_stems(ep: Path, kind: str, live: set[str]) -> set[str]:
    """Какие рендеры уровня stale не трогает:
    - те, что нужны текущему shots.yaml с текущим кодом (build.py их переиспользует);
    - те, что вошли в экспорт по 06_edit/export/*.meta.json (build.py пишет его с 2026-12-05);
    - для карточки/плашки, у которой нет ни того ни другого, — самый свежий рендер: монтаж собирали
      другой версией шаблонов (tools/infographics/runtime), и это единственная точная копия кадра."""
    keep = set(live)
    for m in (ep / EXPORT).glob("*.meta.json"):
        try:
            keep |= {Path(r).name.split(".")[0] for r in json.loads(m.read_text()).get("renders", [])}
        except (ValueError, AttributeError):
            pass
    movs = sorted((ep / "05_renders" / kind / "_render").glob("*.mov"), key=lambda p: p.stat().st_mtime)
    prefix = lambda s: (m := HASH.match(s)) and m.group(1) or s   # ранние сборки писали без хэша
    newest = {prefix(p.stem): p.stem for p in movs}                  # sorted по mtime → последний
    wanted = {prefix(s) for s in live}                                  # карточки текущего shots.yaml
    covered = {prefix(s) for s in keep & {p.stem for p in movs}}        # у них есть пригодный рендер
    keep |= {stem for pf, stem in newest.items() if pf in wanted - covered}
    return keep


def plan(ep: Path, level: str) -> list[tuple[str, Path]]:
    r = ep / "05_renders"
    out: list[tuple[str, Path]] = []
    lv = LEVELS.index(level)

    live = live_cache(ep)
    for kind in ("cards", "lowers"):
        d = r / kind
        if not d.exists():
            continue
        if lv >= 1:
            out.append((f"{kind}: все рендеры", d))
            continue
        if live is None:
            continue
        keep = keep_stems(ep, kind, live[kind])
        for f in [*d.iterdir(), *(d / "_render").glob("*")]:
            if f.is_dir() or f.name.startswith("_"):
                continue
            if f.name.split(".")[0] not in keep:
                out.append((f"{kind}: устаревший хэш", f))

    for p in [r / "shots_preview", r / "shots/_video.mp4", *r.glob("short/still_*.png"), *r.glob("shorts/*/still_*.png")]:
        if p.exists():
            out.append(("превью / промежуточное", p))
    exp = ep / EXPORT
    for p in exp.glob("*_preview.mp4"):
        out.append(("экспорт-превью", p))
    for p in redundant_drafts(ep):
        out.append(("черновик = копия *_v<N>.mp4", p))

    if lv >= 2:
        for p in r.iterdir() if r.exists() else []:
            if p.name not in ("cards", "lowers"):
                out.append(("05_renders", p))
        if final_exports(ep):
            for p in exp.glob("*_draft.mp4"):
                out.append(("черновик (есть *_v<N>.mp4)", p))

    # убрать дубли и то, что уже лежит внутри удаляемого каталога
    seen: dict[Path, str] = {}
    for cat, p in out:
        seen.setdefault(p, cat)
    dirs = [p for p in seen if p.is_dir()]
    return [(c, p) for p, c in seen.items()
            if not any(p != d and d in p.parents for d in dirs)]


def missing_inputs(ep: Path):
    return [r for r in inputs(ep) if not r.path.exists()]


def report(ep: Path, items):
    by: dict[str, list[int]] = {}
    total = 0
    for cat, p in items:
        n = size(p)
        total += n
        by.setdefault(cat, [0, 0])
        by[cat][0] += 1
        by[cat][1] += n
    for cat, (cnt, n) in by.items():
        print(f"  {human(n):>8}  {cnt:>4} шт.  {cat}")
    return total


def clean_one(ep: Path, level: str, yes: bool, force: bool, verbose: bool) -> int:
    items = plan(ep, level)
    print(f"── {ep.name}   ({human(size(ep))} всего, уровень {level})")
    if not items:
        print("  нечего чистить")
        return 0
    if verbose:
        for cat, p in items:
            print(f"  - {p.relative_to(ep)}")
    total = report(ep, items)
    print(f"  {human(total):>8}  итого к удалению")

    if LEVELS.index(level) >= 1:
        miss = missing_inputs(ep)
        if miss:
            print(f"  ⚠ монтаж нельзя будет восстановить: нет {len(miss)} входов shots.yaml/short.yaml:")
            for m in miss:
                print(f"      {m.role:<10} {m.raw}")
            if not force:
                print("  ✗ отказ (верните файлы или --force)")
                return 0

    if not yes:
        print("  (сухой прогон; удалить: --yes)")
        return 0
    for _, p in items:
        shutil.rmtree(p) if p.is_dir() and not p.is_symlink() else p.unlink()
    rid = run_id()
    log_event(ep, rid, step="clean", event="done", level=level, freed_bytes=total,
              removed=[str(p.relative_to(ep)) for _, p in items], code=code_version())
    print(f"  ✓ удалено {human(total)}; восстановить: tools/montage/build.py {ep}")
    return total


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("path", type=Path, help="каталог эпизода (или episodes/ вместе с --all)")
    ap.add_argument("--level", choices=LEVELS, default="stale")
    ap.add_argument("--all", action="store_true", help="path — каталог эпизодов, пройти по всем")
    ap.add_argument("--yes", action="store_true", help="действительно удалить")
    ap.add_argument("--force", action="store_true", help="удалить, даже если входы для пересборки отсутствуют")
    ap.add_argument("-v", "--verbose", action="store_true", help="перечислить файлы")
    a = ap.parse_args()
    root = a.path.resolve()
    eps = sorted(p for p in root.iterdir() if (p / "episode.yaml").exists() or (p / "05_renders").exists()) \
        if a.all else [root]
    if not a.all and not root.is_dir():
        sys.exit(f"нет каталога {root}")
    total = sum(clean_one(ep, a.level, a.yes, a.force, a.verbose) for ep in eps)
    if a.all and a.yes:
        print(f"══ освобождено {human(total)}")


if __name__ == "__main__":
    main()
