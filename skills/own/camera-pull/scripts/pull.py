#!/usr/bin/env python3
"""Скачать видео/фото с камеры, подключённой по USB (Canon EOS M50 и др. PTP-камеры).

Проверенный путь: GNOME сам монтирует камеру через GVFS (gvfs-gphoto2 + libgphoto2),
файлы видны в /run/user/<uid>/gvfs/gphoto2:host=<камера>/DCIM/<папка>/.
Список и даты берём оттуда, копируем `gio copy --preserve` (дата съёмки сохраняется),
сначала во временный *.part, потом переименование. Уже скачанные файлы того же размера
пропускаются, так что повторный запуск безопасен. С камеры ничего не удаляется.

Примеры:
  pull.py --dest episodes/<id>/00_input/camera              # снятое сегодня
  pull.py --dest DIR --date 2026-12-19                      # за конкретный день
  pull.py --dest DIR --latest 1                             # последний файл
  pull.py --dest DIR --names MVI_8951 MVI_8952 --dry-run    # конкретные файлы, только показать
"""
import argparse
import datetime as dt
import os
import re
import subprocess
import sys
from pathlib import Path

EXTS = {"video": {".mp4", ".mov"}, "photo": {".jpg", ".jpeg", ".cr3", ".cr2", ".heif", ".hif"}}


def find_camera_roots() -> list[Path]:
    gvfs = Path(f"/run/user/{os.getuid()}/gvfs")
    roots = sorted(p for p in gvfs.glob("gphoto2:host=*") if p.is_dir()) if gvfs.is_dir() else []
    if roots:
        return roots
    # Камера подключена, но не смонтирована (например, после gio mount -u) — смонтировать.
    out = subprocess.run(["gio", "mount", "-li"], capture_output=True, text=True).stdout
    uris = sorted(set(re.findall(r"gphoto2://\S+", out)))
    for uri in uris:
        subprocess.run(["gio", "mount", uri], capture_output=True)
    return sorted(p for p in gvfs.glob("gphoto2:host=*") if p.is_dir()) if gvfs.is_dir() else []


def human(n: float) -> str:
    for u in ("B", "KB", "MB", "GB"):
        if n < 1024 or u == "GB":
            return f"{n:.1f} {u}" if u != "B" else f"{int(n)} B"
        n /= 1024
    return str(n)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dest", required=True, help="куда класть файлы (создаётся)")
    sel = ap.add_mutually_exclusive_group()
    sel.add_argument("--date", help="день съёмки YYYY-MM-DD (по умолчанию сегодня)")
    sel.add_argument("--latest", type=int, metavar="N", help="N самых свежих файлов")
    sel.add_argument("--names", nargs="+", help="имена файлов (можно без расширения)")
    sel.add_argument("--all", action="store_true", help="все файлы")
    ap.add_argument("--kind", choices=["video", "photo", "all"], default="all", help="что брать")
    ap.add_argument("--dry-run", action="store_true", help="только показать список")
    ap.add_argument("--list", action="store_true", help="показать последние 20 файлов на камере и выйти")
    a = ap.parse_args()

    roots = find_camera_roots()
    if not roots:
        sys.exit("Камера не найдена в GVFS. Проверь: камера включена, кабель USB, `lsusb | grep -i canon`,\n"
                 "`gio mount -li | grep gphoto2`. Если камеру держит gphoto2 — дождаться/закрыть его.")
    if len(roots) > 1:
        print(f"! несколько камер, беру первую: {[r.name for r in roots]}", file=sys.stderr)
    root = roots[0]

    exts = EXTS["video"] | EXTS["photo"] if a.kind == "all" else EXTS[a.kind]
    files = []
    for f in sorted((root / "DCIM").glob("*/*")):
        if f.suffix.lower() in exts:
            st = f.stat()
            files.append((f, st.st_size, dt.datetime.fromtimestamp(st.st_mtime)))
    files.sort(key=lambda x: x[2])

    if a.list:
        for f, size, t in files[-20:]:
            print(f"{t:%Y-%m-%d %H:%M:%S}  {human(size):>9}  {f.parent.name}/{f.name}")
        return 0

    if a.latest:
        picked = files[-a.latest:]
    elif a.names:
        want = {n.upper() for n in a.names}
        picked = [x for x in files if x[0].name.upper() in want or x[0].stem.upper() in want]
        missing = want - {x[0].name.upper() for x in picked} - {x[0].stem.upper() for x in picked}
        if missing:
            print(f"! не найдены на камере: {sorted(missing)}", file=sys.stderr)
    elif a.all:
        picked = files
    else:
        day = dt.date.fromisoformat(a.date) if a.date else dt.date.today()
        picked = [x for x in files if x[2].date() == day]

    if not picked:
        print("Нечего качать (по фильтру ничего не нашлось). Последние файлы на камере:")
        for f, size, t in files[-5:]:
            print(f"  {t:%Y-%m-%d %H:%M:%S}  {human(size):>9}  {f.name}")
        return 1

    dest = Path(a.dest)
    total = sum(s for _, s, _ in picked)
    print(f"Камера: {root.name}\n{len(picked)} файлов, {human(total)} → {dest}")
    if a.dry_run:
        for f, size, t in picked:
            print(f"  {t:%Y-%m-%d %H:%M:%S}  {human(size):>9}  {f.name}")
        return 0

    dest.mkdir(parents=True, exist_ok=True)
    done = skipped = 0
    errors = []
    for i, (f, size, t) in enumerate(picked, 1):
        out = dest / f.name
        if out.exists() and out.stat().st_size == size:
            skipped += 1
            print(f"[{i}/{len(picked)}] {f.name}: уже есть, пропуск")
            continue
        part = dest / (f.name + ".part")
        r = subprocess.run(["gio", "copy", "--preserve", "-T", f.as_uri(), str(part)],
                           capture_output=True, text=True)
        if r.returncode != 0 or not part.exists() or part.stat().st_size != size:
            got = part.stat().st_size if part.exists() else 0
            errors.append(f"{f.name}: {r.stderr.strip() or f'размер {got} != {size}'}")
            part.unlink(missing_ok=True)
            print(f"[{i}/{len(picked)}] {f.name}: ОШИБКА")
            continue
        part.rename(out)
        os.utime(out, (t.timestamp(), t.timestamp()))
        done += 1
        print(f"[{i}/{len(picked)}] {f.name}  {human(size)}  {t:%H:%M:%S}")

    print(f"\nСкачано {done}, пропущено {skipped}, ошибок {len(errors)}")
    for e in errors:
        print("  ! " + e)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
