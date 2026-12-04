#!/usr/bin/env python3
"""Сценарий (markdown) → HTML-суфлёр для чтения закадра, с компьютера или с телефона.

    scripts/prompter.py <script.md> [-o OUT.html] [--wpm 125] [--open] [--serve [PORT]]

Выход по умолчанию: рядом со сценарием, <имя>.prompter.html. Файл самодостаточный
(без внешних ссылок), открывается в любом браузере.

На телефон:
  * --serve — после сборки раздаёт файл по локальной сети и печатает адрес вида
    http://192.168.x.x:8765/; открыть его в браузере телефона в той же Wi-Fi.
    Ctrl+C — остановить. Сценарий виден всем в этой сети, пока сервер запущен.
  * или переслать сам .html себе (Telegram, почта) и открыть в браузере.

Что попадает в суфлёр:
  * только нумерованные разделы «## 1. …», «## 2. …» (шапка «Формат» и хвост
    «Карта кадров», «Чего не хватает» пропускаются; если нумерованных нет — берётся всё);
  * обычные абзацы — текст для чтения, крупно; **жирное** — якоря, подсвечены;
  * строки «> …» — пометки для монтажа, мелко на плашке;
  * абзацы с 🔎 / ⚠️ / «Источник:», списки и таблицы — заметки для себя, мелко в рамке.

Управление:
  телефон — тап по тексту: старт/пауза; внизу скорость (сл/мин), шрифт A/A, меню ☰
  (оглавление, пометки, тема, линия чтения, зеркало). Пока идёт прокрутка, экран не гаснет
  (Wake Lock; работает на file:// и https, по http из локальной сети браузер его не даёт).
  клавиатура — Пробел, ↑/↓ скорость, +/− шрифт, PgUp/PgDn разделы, D T G M, C меню.
"""
from __future__ import annotations

import argparse
import html
import json
import re
import http.server
import socket
import subprocess
import sys
from pathlib import Path

NOTE_PREFIXES = ("🔎", "⚠️", "⚠", "Источник:", "- ", "* ", "|", "1. ")
SECTION_RE = re.compile(r"^##\s+(\d+)\.\s*(.+?)\s*$")
TIMING_RE = re.compile(r"\s*\(([^()]*\d:\d\d[^()]*)\)\s*$")


def inline(text: str) -> str:
    """Минимальный inline-markdown: ссылки → текст, `код`, **якоря**."""
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    out = html.escape(text, quote=False)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    out = re.sub(r"\*\*(.+?)\*\*", r"<mark>\1</mark>", out)
    return out


def words(text: str) -> int:
    plain = re.sub(r"[*`]", "", text)
    return len(re.findall(r"[\wА-Яа-яЁё]+(?:[-–][\wА-Яа-яЁё]+)*", plain))


def parse(md: str):
    lines = md.splitlines()
    title = next((l[2:].strip() for l in lines if l.startswith("# ")), "Сценарий")

    sections, cur, any_numbered = [], None, False
    for line in lines:
        if line.startswith("## "):
            m = SECTION_RE.match(line)
            if m:
                any_numbered = True
                name = m.group(2)
                tm = TIMING_RE.search(name)
                timing = tm.group(1) if tm else ""
                name = TIMING_RE.sub("", name)
                cur = {"num": m.group(1), "name": name, "timing": timing, "lines": []}
                sections.append(cur)
            else:
                cur = {"num": "", "name": line[3:].strip(), "timing": "", "lines": [], "extra": True}
                sections.append(cur)
            continue
        if cur is not None:
            cur["lines"].append(line)

    if any_numbered:
        sections = [s for s in sections if not s.get("extra")]
    elif not sections:  # вообще без разделов — один общий
        sections = [{"num": "", "name": title, "timing": "", "lines": lines}]

    for s in sections:
        s["blocks"] = to_blocks(s.pop("lines"))
        s["words"] = sum(words(t) for kind, t in s["blocks"] if kind == "say")
    return title, sections


def to_blocks(lines: list[str]):
    """Группы строк между пустыми строками → [(kind, text)], kind ∈ say|cue|note."""
    groups, buf = [], []
    for line in lines + [""]:
        if line.strip():
            buf.append(line.rstrip())
        elif buf:
            groups.append(buf)
            buf = []

    blocks = []
    for g in groups:
        if all(re.fullmatch(r"-{3,}|\*{3,}", l.strip()) for l in g):
            continue
        if g[0].startswith(">"):
            text = " ".join(l.lstrip(">").strip() for l in g)
            blocks.append(("cue", text))
        elif g[0].startswith("[") and g[-1].rstrip().endswith("]"):
            # абзац целиком в квадратных скобках — подсказка для монтажа: [плашка: …], [ТВОЁ: …]
            blocks.append(("cue", " ".join(l.strip() for l in g)[1:-1]))
        elif g[0].startswith(NOTE_PREFIXES):
            for l in g:  # заметки — построчно, их часто пишут подряд без пустой строки
                blocks.append(("note", l.strip()))
        else:
            blocks.append(("say", " ".join(l.strip() for l in g)))
    return blocks


def fmt_dur(sec: float) -> str:
    sec = int(round(sec))
    return f"{sec // 60}:{sec % 60:02d}"


def render(title: str, sections, wpm: int) -> str:
    total_words = sum(s["words"] for s in sections)
    toc, body = [], []
    for i, s in enumerate(sections):
        sid = f"s{i}"
        dur = fmt_dur(s["words"] / wpm * 60)
        label = f"{s['num']}. {s['name']}" if s["num"] else s["name"]
        toc.append(
            f'<a href="#{sid}"><span class="n">{html.escape(s["num"])}</span>'
            f'<span>{html.escape(s["name"])}</span><span class="t">{dur}</span></a>'
        )
        meta = " · ".join(x for x in (s["timing"], f"≈{dur} чтения", f"{s['words']} сл.") if x)
        parts = [
            f'<section id="{sid}" data-label="{html.escape(label)}">',
            f'<h2><span class="num">{html.escape(s["num"])}</span>{html.escape(s["name"])}</h2>',
            f'<div class="meta">{html.escape(meta)}</div>',
        ]
        for kind, text in s["blocks"]:
            tag = "p" if kind == "say" else "div"
            parts.append(f'<{tag} class="{kind}">{inline(text)}</{tag}>')
        parts.append("</section>")
        body.append("\n".join(parts))

    summary = f"{total_words} слов · ≈{fmt_dur(total_words / wpm * 60)} при {wpm} сл/мин"
    return (
        TEMPLATE.replace("%TITLE%", html.escape(title))
        .replace("%SUMMARY%", html.escape(summary))
        .replace("%TOC%", "\n".join(toc))
        .replace("%BODY%", "\n".join(body))
        .replace("%WPM%", json.dumps(wpm))
    )


TEMPLATE = r"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#121110">
<meta name="color-scheme" content="dark light">
<title>%TITLE% — суфлёр</title>
<style>
  :root {
    --fs: 26px;
    --bg: #121110; --fg: #f3f0e8; --dim: #9a958a; --mark: #ffd34d; --on-mark: #1a1505;
    --panel: #1c1b19; --panel-2: #262421; --line: #34322e; --guide: rgba(255, 211, 77, .08);
    --pad: max(20px, env(safe-area-inset-left));
    --hud-h: 64px;
    color-scheme: dark;
  }
  body.light {
    --bg: #fbfaf6; --fg: #1b1a17; --dim: #6c675d; --mark: #9a5400; --on-mark: #fff;
    --panel: #f1eee6; --panel-2: #e6e2d8; --line: #d9d4c8; --guide: rgba(154, 84, 0, .07);
    color-scheme: light;
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; scrollbar-color: var(--line) var(--bg); }
  body {
    margin: 0; background: var(--bg); color: var(--fg);
    font-family: "Noto Sans", -apple-system, system-ui, "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased; -webkit-tap-highlight-color: transparent;
  }
  ::selection { background: var(--mark); color: var(--on-mark); }
  :focus-visible { outline: 2px solid var(--mark); outline-offset: 2px; }

  main {
    max-width: calc(28em + 2 * var(--pad)); margin: 0 auto;
    padding: 33dvh var(--pad) 75dvh; font-size: var(--fs);
    padding-right: max(20px, env(safe-area-inset-right));
  }
  body.mirror main { transform: scaleX(-1); }

  header.top { margin-bottom: 2em; }
  header.top h1 { font-size: max(.75em, 20px); font-weight: 700; margin: 0 0 .4em; line-height: 1.2; text-wrap: balance; }
  header.top .sum { font-size: max(.45em, 13px); color: var(--dim); }

  section { margin: 0 0 1.6em; padding-top: 1em; border-top: 1px solid var(--line); scroll-margin-top: 33dvh; }
  h2 { font-size: max(.6em, 15px); font-weight: 700; margin: 0 0 .2em; color: var(--dim); line-height: 1.3; text-wrap: balance; }
  h2 .num { color: var(--mark); margin-right: .4em; font-variant-numeric: tabular-nums; }
  .meta { font-size: max(.4em, 12px); color: var(--dim); margin-bottom: 1.1em; font-variant-numeric: tabular-nums; }

  p.say { line-height: 1.5; margin: 0 0 .85em; font-weight: 450; hyphens: manual; overflow-wrap: break-word; }
  mark { background: none; color: var(--mark); font-weight: 700; }

  .cue, .note {
    font-size: max(.45em, 13px); line-height: 1.45; color: var(--dim);
    margin: -.2em 0 1.6em; padding: .55em .8em; border-radius: 8px; overflow-wrap: anywhere;
  }
  .cue { background: var(--panel); }
  .note { border: 1px dashed var(--line); }
  .cue mark, .note mark { color: inherit; }
  code { font-family: "JetBrains Mono", "Noto Sans Mono", ui-monospace, monospace; font-size: .92em; color: var(--fg); }
  body.no-cues .cue, body.no-cues .note { display: none; }

  /* линия чтения: одна строка текста на трети экрана */
  #guide {
    position: fixed; left: 0; right: 0; top: 33dvh; height: calc(var(--fs) * 1.5);
    pointer-events: none; background: var(--guide);
    border-top: 1px solid color-mix(in srgb, var(--mark) 55%, transparent);
  }
  body.no-guide #guide { display: none; }

  #bar { position: fixed; top: 0; left: 0; height: 3px; width: 0; background: var(--mark); z-index: 3; }

  /* нижняя панель */
  #hud {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 4;
    padding: 6px max(10px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(10px, env(safe-area-inset-left));
    background: color-mix(in srgb, var(--bg) 88%, transparent);
    -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
    border-top: 1px solid var(--line);
    font-size: 13px; color: var(--dim);
  }
  #hud > * { transition: opacity .3s cubic-bezier(.16, 1, .3, 1); }
  body.playing #hud > * { opacity: .4; }
  @media (hover: hover) { body.playing #hud:hover > * { opacity: 1; } }
  .status { display: flex; gap: 10px; align-items: baseline; padding: 0 4px 6px; font-variant-numeric: tabular-nums; }
  .status .sec { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--fg); }
  .row { display: flex; gap: 8px; align-items: center; justify-content: space-between; }
  .grp { display: flex; align-items: center; background: var(--panel); border-radius: 12px; }
  .grp .val { min-width: 4.2em; text-align: center; font-variant-numeric: tabular-nums; color: var(--fg); line-height: 1.1; }
  .grp .val small { display: block; font-size: 10px; color: var(--dim); }
  button {
    font: inherit; color: var(--fg); background: none; border: 0; border-radius: 12px;
    min-width: 44px; height: 44px; padding: 0 10px; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    touch-action: manipulation;
  }
  button:active { background: var(--panel-2); }
  @media (hover: hover) { button:hover { background: var(--panel-2); } }
  button svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  #play { background: var(--mark); color: var(--on-mark); min-width: 56px; }
  #play svg { fill: currentColor; stroke: none; }
  .aa { font-weight: 700; letter-spacing: -.02em; }
  .aa.small { font-size: 13px; } .aa.big { font-size: 19px; }

  /* лист настроек и оглавления */
  #sheet {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 6; max-height: 78dvh; overflow: auto;
    background: var(--panel); border-top: 1px solid var(--line); border-radius: 16px 16px 0 0;
    padding: 8px max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
    font-size: 15px; transform: translateY(105%); visibility: hidden;
    transition: transform .35s cubic-bezier(.16, 1, .3, 1), visibility 0s .35s;
  }
  body.sheet-on #sheet { transform: none; visibility: visible; transition: transform .35s cubic-bezier(.16, 1, .3, 1); }
  #scrim { position: fixed; inset: 0; z-index: 5; background: rgba(0, 0, 0, .45); opacity: 0; pointer-events: none; transition: opacity .3s; }
  body.sheet-on #scrim { opacity: 1; pointer-events: auto; }
  #sheet .handle { width: 40px; height: 4px; border-radius: 2px; background: var(--line); margin: 4px auto 12px; }
  #sheet h3 { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--dim); margin: 14px 0 6px; font-weight: 600; }
  .toggles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
  .toggles button { justify-content: flex-start; text-align: left; background: var(--panel-2); height: 48px; padding: 0 14px; }
  .toggles button[aria-pressed="true"] { box-shadow: inset 0 0 0 2px var(--mark); }
  .toggles button .st { margin-left: auto; color: var(--dim); font-size: 13px; }
  #toc a {
    display: flex; gap: 10px; align-items: baseline; color: var(--fg); text-decoration: none;
    padding: 11px 4px; border-bottom: 1px solid var(--line); font-variant-numeric: tabular-nums;
  }
  #toc a .n { color: var(--mark); min-width: 1.5em; font-weight: 700; }
  #toc a .t { margin-left: auto; color: var(--dim); font-size: 13px; white-space: nowrap; }
  #toc a.cur { color: var(--mark); }
  .keys { color: var(--dim); font-size: 13px; line-height: 1.7; }
  kbd { font-family: inherit; border: 1px solid var(--line); border-radius: 4px; padding: 0 .35em; color: var(--fg); }
  @media (pointer: coarse) { .keys { display: none; } }

  /* телефон боком: статус в одну строку с кнопками, чтобы панель не съедала экран */
  @media (max-height: 520px) and (min-width: 600px) {
    #hud { display: flex; align-items: center; gap: 12px; padding-top: 4px; padding-bottom: max(4px, env(safe-area-inset-bottom)); }
    #hud .row { gap: 8px; }
    #hud .status { order: 1; flex: 1; min-width: 0; padding: 0; }
  }

  @media (prefers-reduced-motion: reduce) { #hud, #sheet, #scrim { transition: none; } }

  @media print {
    #hud, #guide, #sheet, #scrim, #bar { display: none !important; }
    body { --bg: #fff; --fg: #000; --mark: #000; --dim: #555; --panel: #f2f2f2; --line: #ccc; background: #fff; color: #000; }
    main { padding: 0; max-width: none; font-size: 18pt; }
    h2 { break-after: avoid; }
    mark { text-decoration: underline; }
  }
</style>
</head>
<body>
<div id="bar"></div>
<div id="guide"></div>
<main id="text">
  <header class="top"><h1>%TITLE%</h1><div class="sum">%SUMMARY%</div></header>
  %BODY%
</main>

<div id="hud">
  <div class="status"><span class="sec" id="cur"></span><span id="left"></span></div>
  <div class="row">
    <button id="play" aria-label="Старт / пауза">
      <svg viewBox="0 0 24 24" id="ico-play"><path d="M7 4.5v15l12.5-7.5z"/></svg>
      <svg viewBox="0 0 24 24" id="ico-pause" hidden><rect x="6" y="4.5" width="4" height="15" rx="1"/><rect x="14" y="4.5" width="4" height="15" rx="1"/></svg>
    </button>
    <div class="grp" aria-label="Скорость">
      <button id="slower" aria-label="Медленнее"><svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button>
      <span class="val" id="speed"></span>
      <button id="faster" aria-label="Быстрее"><svg viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg></button>
    </div>
    <div class="grp" aria-label="Размер шрифта">
      <button id="smaller" aria-label="Шрифт меньше"><span class="aa small">A</span></button>
      <button id="bigger" aria-label="Шрифт больше"><span class="aa big">A</span></button>
    </div>
    <button id="menu" aria-label="Оглавление и настройки">
      <svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg>
    </button>
  </div>
</div>

<div id="scrim"></div>
<div id="sheet" role="dialog" aria-label="Оглавление и настройки">
  <div class="handle"></div>
  <div class="toggles">
    <button data-t="cues">Пометки монтажа <span class="st"></span></button>
    <button data-t="light">Светлая тема <span class="st"></span></button>
    <button data-t="guide">Линия чтения <span class="st"></span></button>
    <button data-t="mirror">Зеркало <span class="st"></span></button>
  </div>
  <h3>Разделы</h3>
  <nav id="toc">%TOC%</nav>
  <h3>Как пользоваться</h3>
  <div class="keys-touch" style="color:var(--dim);font-size:13px;line-height:1.6">
    Тап по тексту — старт или пауза. Пальцем можно листать и во время прокрутки: она продолжится, когда отпустите.
    Скорость — в словах в минуту, от размера шрифта не зависит. Пока идёт прокрутка, экран не гаснет.
  </div>
  <div class="keys" style="margin-top:8px">
    <kbd>Пробел</kbd> старт / пауза · <kbd>↑</kbd><kbd>↓</kbd> скорость · <kbd>+</kbd><kbd>−</kbd> шрифт ·
    <kbd>PgUp</kbd><kbd>PgDn</kbd> разделы · <kbd>D</kbd> пометки · <kbd>T</kbd> тема · <kbd>M</kbd> зеркало ·
    <kbd>G</kbd> линия · <kbd>C</kbd> это меню · <kbd>Home</kbd> в начало
  </div>
</div>

<script>
(() => {
  const WPM = %WPM%;
  const KEY = "prompter:v2:" + location.pathname;
  // ~6–8 слов в строке на телефоне, не больше ~12 строк по высоте экрана
  const autoFs = () => Math.round(Math.min(40, Math.max(20, Math.min(innerWidth / 15, innerHeight / 12))));
  const st = Object.assign({fs: null, wpm: WPM, light: false, cues: true, mirror: false, guide: true},
    JSON.parse(localStorage.getItem(KEY) || "{}"));
  const $ = (id) => document.getElementById(id);
  const body = document.body, docEl = document.documentElement;
  const sections = [...document.querySelectorAll("section")];
  const paras = [...document.querySelectorAll("p.say")].map((p) => ({p, w: p.textContent.split(/\s+/).filter(Boolean).length}));
  const totalWords = paras.reduce((a, x) => a + x.w, 0);
  const tocLinks = [...document.querySelectorAll("#toc a")];
  let playing = false, touching = false, last = 0, acc = 0, pxPerWord = 1, wake = null;

  const fs = () => st.fs || autoFs();
  const save = () => localStorage.setItem(KEY, JSON.stringify(st));

  function measure() {  // сколько пикселей прокрутки приходится на одно слово при текущей вёрстке
    const first = sections[0], lastS = sections[sections.length - 1];
    const h = lastS.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
    pxPerWord = totalWords ? h / totalWords : 1;
  }

  function apply() {
    docEl.style.setProperty("--fs", fs() + "px");
    body.classList.toggle("light", st.light);
    body.classList.toggle("no-cues", !st.cues);
    body.classList.toggle("mirror", st.mirror);
    body.classList.toggle("no-guide", !st.guide);
    document.querySelector('meta[name="theme-color"]').content = st.light ? "#fbfaf6" : "#121110";
    $("speed").innerHTML = st.wpm + "<small>сл/мин</small>";
    document.querySelectorAll("[data-t]").forEach((b) => {
      const on = !!st[b.dataset.t];
      b.setAttribute("aria-pressed", on);
      b.querySelector(".st").textContent = on ? "вкл" : "выкл";
    });
    save(); measure();
  }

  function current() {
    const y = innerHeight / 3 + 2;
    let idx = 0;
    sections.forEach((s, i) => { if (s.getBoundingClientRect().top <= y) idx = i; });
    return idx;
  }

  function hud() {
    const max = docEl.scrollHeight - innerHeight;
    $("bar").style.width = (max > 0 ? scrollY / max * 100 : 0) + "%";
    const i = current();
    $("cur").textContent = sections[i] ? sections[i].dataset.label : "";
    tocLinks.forEach((a, j) => a.classList.toggle("cur", j === i));
    const y = innerHeight / 3;
    let w = 0;
    for (const {p, w: n} of paras) {
      const r = p.getBoundingClientRect();
      if (r.bottom <= y) continue;
      w += r.top >= y ? n : n * (r.bottom - y) / r.height;
    }
    const sec = Math.round(w / st.wpm * 60);
    $("left").textContent = "≈" + Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
  }

  function tick(t) {
    if (!playing) return;
    const dt = last ? Math.min(.1, (t - last) / 1000) : 0;
    last = t;
    if (!touching) {
      acc += st.wpm / 60 * pxPerWord * dt;
      if (acc >= 1) { const step = Math.floor(acc); acc -= step; scrollBy(0, step); }
      if (innerHeight + scrollY >= docEl.scrollHeight - 2) setPlaying(false);
    }
    requestAnimationFrame(tick);
  }

  async function lockScreen(on) {
    try {
      if (on && "wakeLock" in navigator && !wake) {
        wake = await navigator.wakeLock.request("screen");
        wake.addEventListener("release", () => { wake = null; });
      } else if (!on && wake) { await wake.release(); wake = null; }
    } catch (e) { /* нет https или запрещено — просто без блокировки */ }
  }

  function setPlaying(on) {
    playing = on; last = 0;
    body.classList.toggle("playing", on);
    $("ico-play").toggleAttribute("hidden", on); $("ico-pause").toggleAttribute("hidden", !on);
    lockScreen(on);
    if (on) requestAnimationFrame(tick);
  }

  function toSection(i) {
    i = Math.max(0, Math.min(sections.length - 1, i));
    scrollTo(0, sections[i].getBoundingClientRect().top + scrollY - innerHeight / 3 + 1);
  }

  function keepPlace(fn) {  // при смене шрифта текущая строка остаётся на линии чтения
    const y = innerHeight / 3;
    const el = paras.map((x) => x.p).find((p) => p.getBoundingClientRect().bottom > y);
    const r = el && el.getBoundingClientRect();
    const frac = r ? (y - r.top) / r.height : 0;
    fn(); apply();
    if (el) { const r2 = el.getBoundingClientRect(); scrollBy(0, r2.top + frac * r2.height - y); }
    hud();
  }

  const speed = (d) => { st.wpm = Math.max(40, Math.min(300, st.wpm + d)); apply(); hud(); };
  const font = (d) => keepPlace(() => { st.fs = Math.max(16, Math.min(120, fs() + d)); });
  const toggleSetting = (k) => {
    if (k === "cues") keepPlace(() => { st.cues = !st.cues; });
    else { st[k] = !st[k]; apply(); hud(); }
  };
  const sheet = (on = !body.classList.contains("sheet-on")) => body.classList.toggle("sheet-on", on);

  $("play").onclick = () => setPlaying(!playing);
  $("slower").onclick = () => speed(-5);
  $("faster").onclick = () => speed(5);
  $("smaller").onclick = () => font(-2);
  $("bigger").onclick = () => font(2);
  $("menu").onclick = () => sheet();
  $("scrim").onclick = () => sheet(false);
  document.querySelectorAll("[data-t]").forEach((b) => b.onclick = () => toggleSetting(b.dataset.t));
  tocLinks.forEach((a, i) => a.onclick = (e) => { e.preventDefault(); sheet(false); toSection(i); });

  // тап по тексту — старт/пауза; выделение текста и прокрутку пальцем не считаем
  $("text").addEventListener("click", () => {
    if (String(getSelection())) return;
    setPlaying(!playing);
  });
  addEventListener("touchstart", (e) => { if (!(e.target.closest && e.target.closest("#hud, #sheet"))) touching = true; }, {passive: true});
  addEventListener("touchend", () => { touching = false; last = 0; }, {passive: true});
  addEventListener("touchcancel", () => { touching = false; last = 0; }, {passive: true});
  addEventListener("wheel", () => { last = 0; }, {passive: true});
  document.addEventListener("visibilitychange", () => { if (!document.hidden && playing) lockScreen(true); });

  addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const map = {
      " ": () => setPlaying(!playing),
      "arrowup": () => speed(5), "arrowdown": () => speed(-5),
      "+": () => font(2), "=": () => font(2), "-": () => font(-2), "_": () => font(-2),
      "pagedown": () => toSection(current() + 1), "]": () => toSection(current() + 1), "ъ": () => toSection(current() + 1),
      "pageup": () => toSection(current() - 1), "[": () => toSection(current() - 1), "х": () => toSection(current() - 1),
      "home": () => scrollTo(0, 0),
      "d": () => toggleSetting("cues"), "в": () => toggleSetting("cues"),
      "t": () => toggleSetting("light"), "е": () => toggleSetting("light"),
      "m": () => toggleSetting("mirror"), "ь": () => toggleSetting("mirror"),
      "g": () => toggleSetting("guide"), "п": () => toggleSetting("guide"),
      "c": () => sheet(), "с": () => sheet(), "h": () => sheet(), "р": () => sheet(), "?": () => sheet(),
      "escape": () => sheet(false),
    };
    const fn = map[k];
    if (!fn) return;
    e.preventDefault();
    fn();
  });

  addEventListener("scroll", hud, {passive: true});
  addEventListener("resize", () => { apply(); hud(); });
  apply(); hud();
})();
</script>
</body>
</html>
"""


def main() -> int:
    ap = argparse.ArgumentParser(description="Сценарий markdown → HTML-суфлёр")
    ap.add_argument("script", type=Path, help="путь к script.md")
    ap.add_argument("-o", "--out", type=Path, help="куда писать (по умолчанию <имя>.prompter.html рядом)")
    ap.add_argument("--wpm", type=int, default=125, help="темп чтения для оценки времени, слов/мин (125)")
    ap.add_argument("--open", action="store_true", help="открыть в браузере после сборки")
    ap.add_argument("--serve", nargs="?", const=8765, type=int, metavar="PORT",
                    help="раздать по локальной сети для телефона (порт по умолчанию 8765)")
    args = ap.parse_args()

    src = args.script
    if not src.is_file():
        print(f"error: нет файла {src}", file=sys.stderr)
        return 1
    title, sections = parse(src.read_text(encoding="utf-8"))
    out = args.out or src.with_name(src.stem + ".prompter.html")
    out.write_text(render(title, sections, args.wpm), encoding="utf-8")

    total = sum(s["words"] for s in sections)
    print(f"{out}  ({len(sections)} разделов, {total} слов, ≈{fmt_dur(total / args.wpm * 60)})")
    if args.open:
        subprocess.Popen(["xdg-open", str(out)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if args.serve:
        serve(out, args.serve)
    return 0


def lan_ip() -> str:
    """IP этой машины в локальной сети (пакеты никуда не уходят, UDP connect только выбирает интерфейс)."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def serve(path: Path, port: int) -> None:
    path = path.resolve()

    class Handler(http.server.SimpleHTTPRequestHandler):
        def do_GET(self):  # отдаём только суфлёр, остальной каталог эпизода наружу не светим
            if self.path.split("?")[0] not in ("/", "/" + path.name):
                self.send_error(404)
                return
            data = path.read_bytes()  # читается заново: пересобрали — обновили страницу на телефоне
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *a):
            pass

    srv = http.server.ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"телефон в той же Wi-Fi: http://{lan_ip()}:{port}/   (Ctrl+C — стоп)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print()


if __name__ == "__main__":
    sys.exit(main())
