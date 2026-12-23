# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.45"]
# ///
"""Загрузить субтитры (перевод или язык видео, SRT с таймкодами) к видео в YouTube Studio
через уже открытый браузер пользователя (CDP, вход в Google выполнен).

    uv run skills/own/yt-studio/scripts/studio_subs.py \
        --video nyk5HMeXRNM --lang uk --srt путь.uk.srt [--draft] [--port 9222]

Путь в Studio (проверен 2026-12-19, интерфейс на русском):
  /video/<id>/translations → «Добавить перевод» → пункт языка (tp-yt-paper-item[test-id=<код>])
  → диалог языка → строка tr.manual-subtitles-row «Загруженные субтитры» → «Добавить»
  → редактор «Как вы хотите добавить субтитры?» → «Загрузить файл» (button#choose-upload-file)
  → «С временными кодами» ([name=with-timing]) → «Продолжить» → выбор файла
  → «Опубликовать» (или «Сохранить черновик»).
Язык самого видео (например ru) в меню переводов не добавляется: для него
  «Загрузить вручную» под «Язык видео: …» → сразу «Выберите тип файла субтитров» (проверено
  2026-12-22 до выбора файла; что после файла — не подтверждено).
Медленная сеть: --slow N умножает все таймауты (редактор может грузиться > 30 с).
Диалог beforeunload («Reload site?») всплывает на goto при открытом редакторе — скрипт
  его принимает (в редакторе до публикации нечего терять).

Коды выхода: 0 — опубликовано; 2 — нет браузера / Studio просит вход или не тот аккаунт;
3 — у языка уже есть субтитры (заменять руками); 4 — шаг не найден (вёрстка поменялась),
скриншот в --shots.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from playwright.sync_api import Page, TimeoutError as PwTimeout, sync_playwright

STEP_VERSION = "0.3.0"
# Подписи кнопок: RU (как у пользователя) | EN на случай смены языка интерфейса.
ADD_TRANSLATION = re.compile(r"^(Добавить перевод|Add language)$")
SUBS_ROW = "tr.manual-subtitles-row"
UPLOAD_FILE = "button#choose-upload-file"  # подпись с невидимыми символами: ^…$ по тексту не ловится
CONTINUE = re.compile(r"^(Продолжить|Continue)$")
PUBLISH = re.compile(r"^(Опубликовать|Publish)$")
DRAFT = re.compile(r"^(Сохранить черновик|Save draft)$")
UPLOAD_MANUAL = re.compile(r"^(Загрузить вручную|Upload manually)$")
HOW_TO_ADD = re.compile(r"Как вы хотите добавить субтитры|How do you want to add")


def die(code: int, msg: str, pg: Page | None = None, shots: Path | None = None) -> None:
    if pg is not None and shots is not None:
        shots.mkdir(parents=True, exist_ok=True)
        p = shots / "studio_subs_fail.png"
        pg.screenshot(path=str(p))
        msg += f" (скриншот: {p})"
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(code)


def studio_tab(browser) -> Page:
    pages = [pg for c in browser.contexts for pg in c.pages]
    for pg in pages:
        if "studio.youtube.com" in pg.url:
            return pg
    for pg in pages:
        if "youtube.com" in pg.url:
            return pg
    return browser.contexts[0].new_page()


def lang_row(pg: Page, lang_name: str):
    return pg.locator("tr", has_text=lang_name)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", required=True, help="ID видео (из studio.youtube.com/video/<id>/edit)")
    ap.add_argument("--lang", required=True, help="код языка как в Studio: uk, en, de …")
    ap.add_argument("--srt", required=True, type=Path)
    ap.add_argument("--draft", action="store_true", help="сохранить черновик вместо публикации")
    ap.add_argument("--port", type=int, default=9222)
    ap.add_argument("--slow", type=float, default=1.0,
                    help="множитель таймаутов при медленной сети (2–4)")
    ap.add_argument("--shots", type=Path, default=Path("/tmp/studio_subs"))
    a = ap.parse_args()
    srt = a.srt.resolve()
    if not srt.is_file():
        die(2, f"нет файла {srt}")
    cues = srt.read_text(encoding="utf-8").count("-->")

    with sync_playwright() as p:
        try:
            browser = p.chromium.connect_over_cdp(f"http://localhost:{a.port}")
        except Exception as e:  # noqa: BLE001
            die(2, f"нет браузера на порту {a.port}: {e}")
        pg = studio_tab(browser)
        # beforeunload («Reload site?») всплывает на goto, если с прошлого прогона открыт редактор:
        # принимаем, иначе навигация отменяется и вкладка висит под диалогом
        pg.on("dialog", lambda d: d.accept() if d.type == "beforeunload" else d.dismiss())
        pg.bring_to_front()
        T = lambda ms: int(ms * a.slow)  # noqa: E731
        pg.set_default_timeout(T(30000))
        pg.goto(f"https://studio.youtube.com/video/{a.video}/translations",
                wait_until="domcontentloaded", timeout=T(60000))
        try:
            pg.get_by_role("button", name=ADD_TRANSLATION).wait_for(timeout=T(30000))
        except PwTimeout:
            die(2, f"Studio не открыла страницу языков (сейчас {pg.url}): нужен вход "
                   "или выбран аккаунт без канала", pg, a.shots)

        # 1. язык: пункт меню «Добавить перевод» по ISO-коду (не зависит от языка интерфейса)
        pg.get_by_role("button", name=ADD_TRANSLATION).click()
        item = pg.locator(f"tp-yt-paper-item[test-id='{a.lang}']")
        try:
            item.wait_for(state="attached", timeout=T(10000))
        except PwTimeout:
            die(4, f"в меню языков нет кода {a.lang!r}", pg, a.shots)
        lang_name = item.inner_text().strip()
        original = pg.get_by_text(re.compile(rf"^(Язык видео|Video language): {re.escape(lang_name)}$"))
        is_original = bool(original.count())
        if is_original:
            # язык самого видео: не перевод, а «Загрузить вручную»
            pg.keyboard.press("Escape")
            pg.get_by_role("button", name=UPLOAD_MANUAL).click()
        elif lang_row(pg, lang_name).count():
            # язык уже в таблице: пункт меню может быть неактивен; открываем строку
            pg.keyboard.press("Escape")
            row = lang_row(pg, lang_name).first
            if not re.fullmatch(r"[–-]?", row.locator("td").nth(2).inner_text().strip()):
                die(3, f"у языка «{lang_name}» уже есть субтитры: {row.inner_text()!r}")
            row.click()  # непроверенный путь: открывает диалог языка
        else:
            item.scroll_into_view_if_needed()
            item.click()

        # 2–3. перевод: диалог языка → «Загруженные субтитры» → «Добавить» → редактор → «Загрузить файл».
        # Язык видео: «Загрузить вручную» сразу открывает выбор типа файла (шаг ниже).
        if not is_original:
            try:
                sub_row = pg.locator(SUBS_ROW)
                sub_row.wait_for(timeout=T(15000))
                sub_row.get_by_role("button").first.click()
                pg.get_by_text(HOW_TO_ADD).wait_for(timeout=T(30000))
            except PwTimeout:
                die(4, "не открылся редактор субтитров", pg, a.shots)
            try:
                pg.locator(UPLOAD_FILE).click(timeout=T(30000))
            except PwTimeout:
                die(4, "нет пункта «Загрузить файл» (медленная сеть? попробуй --slow 3)", pg, a.shots)
        kind = pg.locator("tp-yt-paper-dialog:visible").filter(has=pg.locator("[name=with-timing]"))
        try:
            kind.wait_for(timeout=T(10000))
            kind.locator("[name=with-timing]").click()
            with pg.expect_file_chooser(timeout=T(10000)) as fc:
                kind.get_by_role("button", name=CONTINUE).click()
            fc.value.set_files(str(srt))
        except PwTimeout:
            die(4, "не прошёл выбор типа файла / окно выбора файла", pg, a.shots)

        # 4. редактор должен показать первую реплику файла
        first = next((l for l in srt.read_text(encoding="utf-8").splitlines()
                      if l.strip() and not l.strip().isdigit() and "-->" not in l), "")
        # реплики — поля ввода в shadow DOM: текст в value, get_by_text их не видит
        probe = " ".join(first.split())[:25]
        try:
            pg.wait_for_function("""(s) => { const walk = (r) => { for (const e of r.querySelectorAll('*')) {
                if (e.shadowRoot && walk(e.shadowRoot)) return true;
                const v = (e.value ?? (e.children.length ? '' : e.textContent)) || '';
                if (String(v).replace(/\\s+/g, ' ').includes(s)) return true; } return false; };
                return walk(document); }""", arg=probe, timeout=T(30000), polling=1000)
        except PwTimeout:
            die(4, f"после загрузки не видно первой реплики {first[:30]!r}", pg, a.shots)

        # 5. опубликовать / черновик
        # заголовок с названием языка после загрузки бывает пустым — якорь только кнопка
        btn = pg.get_by_role("button", name=DRAFT if a.draft else PUBLISH).locator("visible=true").last
        btn.click()
        try:
            btn.wait_for(state="hidden", timeout=T(60000))
        except PwTimeout:
            die(4, "редактор не закрылся после публикации", pg, a.shots)
        pg.wait_for_timeout(2000)
        status = ("язык видео" if is_original else
                  lang_row(pg, lang_name).first.inner_text().replace("\n", " | "))
        a.shots.mkdir(parents=True, exist_ok=True)
        pg.screenshot(path=str(a.shots / "studio_subs_done.png"))
        print(json.dumps({"video": a.video, "lang": a.lang, "lang_name": lang_name,
                          "srt": str(srt), "cues": cues, "draft": a.draft,
                          "row": status, "step_version": STEP_VERSION}, ensure_ascii=False))


if __name__ == "__main__":
    main()
