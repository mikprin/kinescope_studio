#!/usr/bin/env python3
"""Переносит стоковые видео с телефона из папки Syncthing в VideoStock.

Папка синхронизируется в обе стороны, поэтому перенос удаляет клип и из синхронизируемой
папки на телефоне: после него единственная копия этой папки лежит в VideoStock.

Переносятся только видео с именем камеры Pixel (PXL_*). Не трогаются: каталог shorts/
(он едет в обратную сторону, на телефон), готовые ролики с другими именами, фото, аудио
и временные файлы Syncthing. Подкаталоги сохраняются: Videos/GeruniSep/x → VideoStock/GeruniSep/x.

  phone_to_stock.py --dry-run     показать, что будет перенесено
  phone_to_stock.py               перенести всё, что лежит без изменений дольше --settle секунд
"""
import argparse
import filecmp
import os
import sys
import time
from pathlib import Path

SRC = Path("/mnt/file_store/pixel10sync/Videos")
DST = Path("/mnt/file_store/VideoStock")
VIDEO = {".mp4", ".mov", ".mkv", ".webm"}
KEEP_DIRS = {"shorts"}


def is_stock(rel: Path) -> bool:
    return (
        rel.name.startswith("PXL_")
        and rel.suffix.lower() in VIDEO
        and ".sync-conflict-" not in rel.name
        and not any(p.lower() in KEEP_DIRS or p.startswith(".") for p in rel.parts[:-1])
    )


def free_name(path: Path) -> Path:
    n = 1
    while (new := path.with_name(f"{path.stem}__{n}{path.suffix}")).exists():
        n += 1
    return new


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", type=Path, default=SRC)
    ap.add_argument("--dst", type=Path, default=DST)
    ap.add_argument("--settle", type=float, default=300,
                    help="не трогать файлы, менявшиеся за последние N секунд (по умолчанию 300)")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    for d in (a.src, a.dst):
        if not d.is_dir():
            print(f"нет каталога {d} (диск не смонтирован?)", file=sys.stderr)
            return 1

    moved = size = errors = 0
    for f in sorted(a.src.rglob("*")):
        rel = f.relative_to(a.src)
        if not is_stock(rel) or f.is_symlink() or not f.is_file():
            continue
        try:
            st = f.stat()
            # ctime: Syncthing сохраняет mtime телефона, а ctime — момент появления файла здесь
            if time.time() - max(st.st_ctime, st.st_mtime) < a.settle:
                print(f"ждёт    {rel}")
                continue
            out = a.dst / rel
            same = False
            if out.exists():
                same = filecmp.cmp(f, out, shallow=False)
                if not same:
                    out = free_name(out)
            if not a.dry_run:
                if same:
                    f.unlink()
                else:
                    out.parent.mkdir(parents=True, exist_ok=True)
                    os.rename(f, out)  # один диск: мгновенно и без копирования
            print(f"{'уже есть' if same else 'перенос'} {rel} → {out}")
            moved += 1
            size += st.st_size
        except OSError as e:
            print(f"ошибка  {rel}: {e}", file=sys.stderr)
            errors += 1
    if moved:
        print(f"{'будет перенесено' if a.dry_run else 'перенесено'}: {moved}, {size / 1e9:.2f} ГБ")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
