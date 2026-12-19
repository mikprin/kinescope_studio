#!/usr/bin/env -S uv run --quiet --with pyyaml python
"""Архивация эпизода в один самодостаточный .tar.zst с манифестом и проверкой.

    tools/episode/archive.py create  episodes/<id> [--dest DIR] [--renders none|used|all] [--remove]
    tools/episode/archive.py verify  <архив>.tar.zst
    tools/episode/archive.py info    <архив>.tar.zst
    tools/episode/archive.py restore <архив>.tar.zst [--into episodes] [--put-external]

Что попадает в архив (<id>/ внутри tar):
  - весь каталог эпизода, кроме восстановимого кэша: 05_renders/, *_preview.mp4,
    *_draft.mp4 — байт-в-байт копии *_v<N>.mp4.
    --renders used: оставить рендеры, которыми собран монтаж (всё, кроме clean.py --level stale) —
    нужно, если монтаж собран другой версией шаблонов и его надо повторить кадр в кадр;
    --renders all: взять всё;
  - <id>/_archive/external/ — файлы вне эпизода, на которые ссылаются shots.yaml/short.yaml
    (записи OBS, видео с телефона, треки из library): без них монтаж не пересобрать;
  - <id>/_archive/code/ — tools/ и scripts/ рабочего дерева (включая незакоммиченное):
    карточки рендерятся шаблонами tools/infographics/runtime, а их хэш входит в имя рендера;
  - <id>/_archive/ARCHIVE.json — манифест: sha256 и размер каждого файла, карта внешних файлов,
    версия кода, что исключено и как пересобрать. Он же лежит рядом: <архив>.tar.zst.json.

create пишет во временный .part, проверяет архив полным чтением (zstd + sha256 каждого файла)
и только потом переименовывает. --remove удаляет каталог эпизода после успешной проверки
(внешние файлы не трогает). Каталог назначения: --dest, $KSTUDIO_ARCHIVE или kstudio_data/archive.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path

from common import (EXPORT, REPO, code_version, human, inputs, is_inside, log_event, now_iso,
                    redundant_drafts, run_id, size)

FORMAT = 1
META = "_archive"


class Hashing(io.RawIOBase):
    """Читает файл и считает sha256 на лету (tarfile читает его ровно один раз)."""

    def __init__(self, f):
        self.f, self.h, self.n = f, hashlib.sha256(), 0

    def readable(self):
        return True

    def readinto(self, b):
        k = self.f.readinto(b)
        if k:
            self.h.update(memoryview(b)[:k])
            self.n += k
        return k


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        while chunk := f.read(1 << 22):
            h.update(chunk)
    return h.hexdigest()


def default_dest() -> Path:
    return Path(os.environ.get("KSTUDIO_ARCHIVE", REPO / "kstudio_data/archive"))


# ── create ────────────────────────────────────────────────────────────
def collect(ep: Path, renders: str):
    """→ (файлы эпизода [(path, arcname)], исключено {правило: [rel]})"""
    excluded: dict[str, list[str]] = {}
    skip: set[Path] = set()
    if renders == "used":
        from clean import plan
        stale = [p for _, p in plan(ep, "stale")]
        if stale:
            excluded["устаревший кэш (clean.py --level stale)"] = [str(p.relative_to(ep)) for p in stale]
        skip |= set(stale)
    elif renders == "none":
        r = ep / "05_renders"
        if r.exists():
            excluded["05_renders (пересобирается build.py / short.py)"] = [str(r.relative_to(ep))]
            skip.add(r)
        prev = list((ep / EXPORT).glob("*_preview.mp4"))
        dup = redundant_drafts(ep)
        if prev:
            excluded["*_preview.mp4"] = [str(p.relative_to(ep)) for p in prev]
        if dup:
            excluded["*_draft.mp4 = копия *_v<N>.mp4"] = [str(p.relative_to(ep)) for p in dup]
        skip |= set(prev) | set(dup)
    files = []
    for root, dirs, names in os.walk(ep):
        root = Path(root)
        dirs[:] = sorted(d for d in dirs if root / d not in skip and d != "__pycache__"
                         and not (root == ep and d == META))
        if root != ep and not names and not dirs:
            files.append((root, f"{ep.name}/{root.relative_to(ep)}"))   # пустой каталог (например, в .git)
        for n in sorted(names):
            p = root / n
            if p in skip or p.suffix == ".pyc":
                continue
            files.append((p, f"{ep.name}/{p.relative_to(ep)}"))
    return files, excluded


def code_files():
    r = subprocess.run(["git", "-C", REPO, "ls-files", "-co", "--exclude-standard", "-z", "tools", "scripts"],
                       capture_output=True, text=True, check=True)
    return [REPO / f for f in r.stdout.split("\0") if f and (REPO / f).is_file()]


def create(a):
    ep = a.episode.resolve()
    if not ep.is_dir():
        sys.exit(f"нет каталога {ep}")
    eid = ep.name
    dest = (a.dest or default_dest()).resolve()
    dest.mkdir(parents=True, exist_ok=True)
    if is_inside(dest, ep):
        sys.exit("каталог назначения внутри эпизода")

    files, excluded = collect(ep, a.renders)
    entries = [(p, arc, "episode", None) for p, arc in files]

    external, missing = [], []
    used = set()
    for r in inputs(ep):
        if is_inside(r.path, ep):
            continue
        if not r.path.exists():
            missing.append({"role": r.role, "raw": r.raw, "original": str(r.path)})
            continue
        name = r.path.name
        i = 1
        while name in used:
            i += 1
            name = f"{r.path.stem}__{i}{r.path.suffix}"
        used.add(name)
        arc = f"{eid}/{META}/external/{name}"
        entries.append((r.path, arc, "external", r))
        external.append({"role": r.role, "raw": r.raw, "original": str(r.path), "archived": arc})
    if not a.no_code:
        for p in code_files():
            entries.append((p, f"{eid}/{META}/code/{p.relative_to(REPO)}", "code", None))

    total = sum(p.stat().st_size for p, *_ in entries)
    free = shutil.disk_usage(dest).free
    print(f"── {eid}: {len(entries)} файлов, {human(total)} до сжатия "
          f"(эпизод {human(size(ep))}; внешних {len(external)}) → {dest}")
    for rule, paths in excluded.items():
        print(f"  исключено: {rule}: {human(sum(size(ep / x) for x in paths))}")
    for m in missing:
        print(f"  ⚠ внешний файл не найден, в архив не попадёт: {m['role']} {m['raw']}")
    if total > free:
        sys.exit(f"на {dest} свободно {human(free)}, нужно до {human(total)}")

    stamp = now_iso().replace(":", "").replace("-", "")[:15]
    out = dest / f"{eid}__{stamp}.tar.zst"
    part = out.with_name(out.name + ".part")
    manifest = {
        "format": FORMAT, "episode": eid, "created_at": now_iso(), "source": str(ep),
        "code": code_version(), "renders": a.renders,
        "excluded": excluded, "external": external, "missing_external": missing,
        "rebuild": ([f"tools/montage/build.py episodes/{eid}"] if (ep / "02_shots/shots.yaml").exists() else [])
                   + ([f"tools/montage/short.py episodes/{eid}"] if (ep / "02_shots/short.yaml").exists() else []),
        "files": [],
    }

    zstd = subprocess.Popen(["zstd", "-q", "-T0", f"-{a.level}", "-f", "-o", part], stdin=subprocess.PIPE)
    done = 0
    try:
        with tarfile.open(fileobj=zstd.stdin, mode="w|", format=tarfile.PAX_FORMAT) as tar:
            for p, arc, kind, _ in entries:
                ti = tar.gettarinfo(p, arcname=arc)
                if ti.isreg():
                    with p.open("rb") as f:
                        hf = Hashing(f)
                        tar.addfile(ti, io.BufferedReader(hf, 1 << 20))
                    if hf.n != ti.size:
                        raise RuntimeError(f"{p}: файл изменился во время архивации")
                    manifest["files"].append({"path": arc, "size": ti.size, "sha256": hf.h.hexdigest(), "kind": kind})
                    done += ti.size
                    if ti.size > 200 << 20:
                        print(f"  {human(done):>8} / {human(total)}  {arc}", flush=True)
                else:
                    tar.addfile(ti)  # пустой каталог, симлинк
                    manifest["files"].append({"path": arc, "size": 0, "sha256": None, "kind": kind,
                                              "link": ti.linkname or None})
            data = json.dumps(manifest, ensure_ascii=False, indent=1).encode()
            ti = tarfile.TarInfo(f"{eid}/{META}/ARCHIVE.json")
            ti.size, ti.mtime = len(data), int(time.time())
            tar.addfile(ti, io.BytesIO(data))
    finally:
        zstd.stdin.close()
        rc = zstd.wait()
    if rc:
        part.unlink(missing_ok=True)
        sys.exit("zstd завершился с ошибкой")

    print(f"  записано {human(part.stat().st_size)}, проверка…", flush=True)
    bad = verify_stream(part, manifest)
    if bad:
        print("\n".join(f"  ✗ {b}" for b in bad[:20]))
        sys.exit(f"проверка не прошла, архив оставлен как {part}")
    part.rename(out)
    Path(f"{out}.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1))
    ratio = out.stat().st_size / max(total, 1)
    print(f"  ✓ {out}  ({human(out.stat().st_size)}, {ratio:.0%} от исходного, проверен)")
    log_event(ep, run_id(), step="archive", event="done", archive=str(out), bytes=out.stat().st_size,
              files=len(manifest["files"]), code=manifest["code"])
    # журнал запуска дописан после упаковки — в архиве его строки нет, это нормально

    if a.remove:
        if not a.yes:
            ans = input(f"  удалить {ep} ({human(size(ep))})? Внешние файлы останутся. [y/N] ")
            if ans.strip().lower() not in ("y", "yes", "д", "да"):
                print("  каталог оставлен")
                return
        shutil.rmtree(ep)
        print(f"  ✓ {ep} удалён; восстановить: tools/episode/archive.py restore {out}")


# ── verify / info ─────────────────────────────────────────────────────
def read_manifest(arch: Path) -> dict:
    side = Path(f"{arch}.json")
    if side.exists():
        return json.loads(side.read_text())
    z = subprocess.Popen(["zstd", "-dcq", arch], stdout=subprocess.PIPE)
    try:
        with tarfile.open(fileobj=z.stdout, mode="r|") as tar:
            for m in tar:
                if m.name.endswith(f"/{META}/ARCHIVE.json"):
                    return json.loads(tar.extractfile(m).read())
    finally:
        z.kill()
        z.wait()
    sys.exit(f"{arch}: нет ARCHIVE.json")


def verify_stream(arch: Path, manifest: dict) -> list[str]:
    want = {f["path"]: f for f in manifest["files"]}
    seen, bad = set(), []
    z = subprocess.Popen(["zstd", "-dcq", arch], stdout=subprocess.PIPE)
    with tarfile.open(fileobj=z.stdout, mode="r|") as tar:
        for m in tar:
            if m.name.endswith(f"/{META}/ARCHIVE.json"):
                continue
            f = want.get(m.name)
            if f is None:
                bad.append(f"лишний файл {m.name}")
                continue
            seen.add(m.name)
            if m.isreg():
                h = hashlib.sha256()
                src = tar.extractfile(m)
                while chunk := src.read(1 << 22):
                    h.update(chunk)
                if h.hexdigest() != f["sha256"]:
                    bad.append(f"sha256 не совпал: {m.name}")
    if z.wait():
        bad.append("zstd: ошибка распаковки")
    bad += [f"нет в архиве: {p}" for p in want.keys() - seen]
    return bad


def verify(a):
    m = read_manifest(a.archive)
    bad = verify_stream(a.archive, m)
    if bad:
        print("\n".join(f"✗ {b}" for b in bad))
        sys.exit(1)
    print(f"✓ {a.archive.name}: {len(m['files'])} файлов, sha256 совпадают")


def info(a):
    m = read_manifest(a.archive)
    by = {}
    for f in m["files"]:
        by.setdefault(f["kind"], [0, 0])
        by[f["kind"]][0] += 1
        by[f["kind"]][1] += f["size"]
    print(f"{m['episode']}  создан {m['created_at']}  код {str(m['code'].get('commit'))[:10]}"
          f"{' (+незакоммиченное)' if m['code'].get('dirty_tools') else ''}")
    print(f"архив {human(a.archive.stat().st_size)}; рендеры: {m.get('renders')}")
    for k, (n, s) in by.items():
        print(f"  {k:<9} {n:>5} файлов  {human(s):>8}")
    for rule, paths in m["excluded"].items():
        print(f"  исключено: {rule} ({len(paths)})")
    for e in m["external"]:
        print(f"  внешний {e['role']:<10} {e['original']}")
    for e in m["missing_external"]:
        print(f"  ⚠ не попал (не найден при архивации): {e['role']} {e['raw']}")
    if m["rebuild"]:
        print("пересборка:", *m["rebuild"], sep="\n  ")


# ── restore ───────────────────────────────────────────────────────────
def restore(a):
    arch = a.archive.resolve()
    m = read_manifest(arch)
    into = (a.into or REPO / "episodes").resolve()
    ep = into / m["episode"]
    if ep.exists():
        sys.exit(f"{ep} уже существует — удалите/переименуйте его или укажите --into")
    into.mkdir(parents=True, exist_ok=True)
    z = subprocess.Popen(["zstd", "-dcq", arch], stdout=subprocess.PIPE)
    with tarfile.open(fileobj=z.stdout, mode="r|") as tar:
        for mem in tar:
            if not mem.name.startswith(m["episode"] + "/"):
                sys.exit(f"посторонний путь в архиве: {mem.name}")
            tar.extract(mem, into, filter="data")
    if z.wait():
        sys.exit("zstd: ошибка распаковки")
    bad = [f["path"] for f in m["files"] if f["sha256"] and sha256_file(into / f["path"]) != f["sha256"]]
    if bad:
        sys.exit("✗ sha256 не совпал после распаковки:\n  " + "\n  ".join(bad))
    print(f"✓ распаковано в {ep}, sha256 совпадают ({len(m['files'])} файлов)")

    for e in m["external"]:
        orig, arc = Path(e["original"]), into / e["archived"]
        if orig.exists():
            state = "на месте" if orig.stat().st_size == arc.stat().st_size else "⚠ на месте, но другого размера"
        elif a.put_external:
            orig.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(arc, orig)
            state = "скопирован на место"
        else:
            state = f"нет — лежит в {e['archived']} (--put-external вернёт на место)"
        print(f"  внешний {e['role']:<10} {orig}: {state}")
    dirty = m["code"].get("dirty_tools")
    print(f"код сборки: commit {m['code'].get('commit')}{' + незакоммиченные правки' if dirty else ''};"
          f" снимок tools/ и scripts/ — {m['episode']}/{META}/code/")
    if m["rebuild"]:
        print("пересборка монтажа:", *m["rebuild"], sep="\n  ")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("create", help="упаковать эпизод")
    c.add_argument("episode", type=Path)
    c.add_argument("--dest", type=Path, help="каталог для архива (по умолчанию $KSTUDIO_ARCHIVE или kstudio_data/archive)")
    c.add_argument("--renders", choices=("none", "used", "all"), default="none",
                   help="none — без 05_renders (по умолчанию); used — без устаревшего кэша: точные кадры "
                        "смонтированных карточек; all — всё как есть")
    c.add_argument("--no-code", action="store_true", help="не класть снимок tools/ и scripts/")
    c.add_argument("--level", type=int, default=3, help="уровень zstd (видео почти не сжимается; 3 — быстро)")
    c.add_argument("--remove", action="store_true", help="после успешной проверки удалить каталог эпизода")
    c.add_argument("--yes", action="store_true", help="не спрашивать подтверждение для --remove")
    for name, fn in (("verify", "проверить sha256 всех файлов"), ("info", "показать манифест")):
        p = sub.add_parser(name, help=fn)
        p.add_argument("archive", type=Path)
    r = sub.add_parser("restore", help="распаковать эпизод")
    r.add_argument("archive", type=Path)
    r.add_argument("--into", type=Path, help="куда (по умолчанию episodes/)")
    r.add_argument("--put-external", action="store_true", help="вернуть внешние файлы по исходным путям, если их нет")
    a = ap.parse_args()
    {"create": create, "verify": verify, "info": info, "restore": restore}[a.cmd](a)


if __name__ == "__main__":
    main()
