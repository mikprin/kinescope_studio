# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.45"]
# ///
"""Сгенерировать картинку в Gemini через уже открытый браузер пользователя (CDP).

Браузер (Brave/Chrome) запущен с --remote-debugging-port, в нём открыта вкладка
gemini.google.com и выполнен вход. Скрипт вставляет промпт, ждёт картинку,
сохраняет её в исходном разрешении и пишет рядом <file>.meta.json.

    uv run skills/own/gemini-image/scripts/gemini_image.py \
        --out <path.png> [--new-chat] [--timeout 240] [--port 9222] "<prompt>"

Коды выхода: 0 — сохранено; 2 — нет браузера/вкладки/входа; 3 — Gemini ответил
без картинки (текст ответа в stderr); 4 — таймаут.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

GEMINI = "https://gemini.google.com/app"
EDITOR = "rich-textarea div[contenteditable='true']:visible, div[contenteditable='true']:visible"
STEP_VERSION = "0.1.0"
MIN_SIDE = 512  # всё, что меньше, — аватарки и превью


def die(code: int, msg: str) -> None:
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(code)


def free_path(path: Path) -> Path:
    """Не перезаписывать: a.png → a_v2.png → a_v3.png …"""
    if not path.exists():
        return path
    n = 2
    while (cand := path.with_name(f"{path.stem}_v{n}{path.suffix}")).exists():
        n += 1
    return cand


def big_images(pg: Page) -> list[str]:
    return pg.locator("img").evaluate_all(
        f"els => els.filter(e => e.complete && Math.min(e.naturalWidth, e.naturalHeight) >= {MIN_SIDE})"
        ".map(e => e.src)"
    )


def last_response_text(pg: Page) -> str:
    try:
        loc = pg.locator("message-content, model-response").last
        return loc.inner_text(timeout=2000).strip()
    except Exception:
        return ""


def busy(pg: Page) -> bool:
    """Gemini ещё отвечает: видна кнопка остановки."""
    return pg.locator(
        "button[aria-label*='Stop' i], button[aria-label*='Останов' i]"
    ).filter(visible=True).count() > 0


def fetch_png(pg: Page, src: str) -> tuple[bytes, list[int]]:
    """Картинка в исходном разрешении. blob: — через canvas; http — через сессию браузера."""
    try:
        res = pg.evaluate(
            """src => {
              const e = [...document.images].filter(i => i.src === src).pop();
              const c = document.createElement('canvas');
              c.width = e.naturalWidth; c.height = e.naturalHeight;
              c.getContext('2d').drawImage(e, 0, 0);
              return [c.toDataURL('image/png'), e.naturalWidth, e.naturalHeight];
            }""",
            src,
        )
        return base64.b64decode(res[0].split(",", 1)[1]), [res[1], res[2]]
    except Exception:
        pass  # canvas tainted (cross-origin) — качаем запросом с куками браузера
    url = src.split("=")[0] + "=s0" if "googleusercontent.com" in src else src
    r = pg.context.request.get(url)
    if not r.ok:
        r = pg.context.request.get(src)
    if not r.ok:
        die(3, f"не удалось скачать картинку: HTTP {r.status} {src[:100]}")
    return r.body(), []


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("prompt", nargs="?", help="промпт; или --prompt-file")
    ap.add_argument("--prompt-file", type=Path)
    ap.add_argument("--out", type=Path, required=True, help="куда сохранить .png (не перезаписывается)")
    ap.add_argument("--new-chat", action="store_true", help="начать новый чат (без контекста прошлых картинок)")
    ap.add_argument("--timeout", type=int, default=240, help="сек ожидания картинки")
    ap.add_argument("--port", type=int, default=9222)
    a = ap.parse_args()

    prompt = a.prompt_file.read_text().strip() if a.prompt_file else (a.prompt or "").strip()
    if not prompt:
        die(1, "пустой промпт")

    cdp = f"http://127.0.0.1:{a.port}"
    try:
        urllib.request.urlopen(f"{cdp}/json/version", timeout=3).read()
    except Exception:
        die(2, f"нет браузера на {cdp}: запустите brave-browser --remote-debugging-port={a.port} "
               '--user-data-dir="$HOME/.config/brave-debug"')

    t0 = time.time()
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(cdp)
        pages = [pg for ctx in browser.contexts for pg in ctx.pages if "gemini.google.com" in pg.url]
        if pages:
            pg = pages[0]
        else:
            pg = browser.contexts[0].new_page()
            pg.goto(GEMINI)
        pg.bring_to_front()

        if a.new_chat:
            pg.goto(GEMINI)
        if "accounts.google.com" in pg.url:
            die(2, "Gemini просит войти в аккаунт — войдите во вкладке и повторите")
        try:
            pg.wait_for_selector(EDITOR, timeout=20000)
        except Exception:
            die(2, f"не найдено поле ввода Gemini (вход выполнен?), url={pg.url}")

        before = set(big_images(pg))
        ed = pg.locator(EDITOR).first
        ed.click()
        ed.fill(prompt)
        time.sleep(0.5)
        pg.keyboard.press("Enter")
        url = pg.url
        print(f"→ промпт отправлен, жду до {a.timeout} с …", file=sys.stderr)

        src = None
        idle_since = None
        deadline = time.time() + a.timeout
        time.sleep(5)
        while time.time() < deadline:
            new = [s for s in big_images(pg) if s not in before]
            if new:
                src = new[-1]
                time.sleep(2)  # догрузка
                break
            # ответ закончился, а картинки нет → текстовый ответ (отказ, уточнение)
            if busy(pg):
                idle_since = None
            else:
                idle_since = idle_since or time.time()
                if time.time() - idle_since > 15:
                    die(3, "Gemini ответил без картинки:\n" + last_response_text(pg)[:2000])
            time.sleep(2)
        if not src:
            die(4, f"картинка не появилась за {a.timeout} с")

        data, size = fetch_png(pg, src)
        chat_url = pg.url or url

    out = free_path(a.out.expanduser().resolve())
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()
    meta = {
        "artifact": out.name,
        "sha256": sha,
        "step": "gemini_image",
        "step_version": STEP_VERSION,
        "inputs": [],
        "params": {"prompt": prompt, "new_chat": a.new_chat, "size": size},
        "producer": {"kind": "web", "model": "gemini", "url": chat_url},
        "cost_usd": 0,
        "duration_s": round(time.time() - t0, 1),
        "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "edited_by": None,
    }
    out.with_name(out.name + ".meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({"path": str(out), "size": size, "sha256": sha, "chat": chat_url}, ensure_ascii=False))


if __name__ == "__main__":
    main()
