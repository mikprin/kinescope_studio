#!/usr/bin/env python3
"""Кривые удержания всех видео канала и поиск мест, где зрители уходят.

    python3 tools/analytics/retention.py fetch               # догрузить новые и изменившиеся кривые
    python3 tools/analytics/retention.py fetch --all         # перекачать все
    python3 tools/analytics/retention.py fetch --video ID …
    python3 tools/analytics/retention.py show m8aUOmw_j0c    # разбор одного видео: провалы, главы, шоты, текст
    python3 tools/analytics/retention.py show episodes/2026-12-ddr5
    python3 tools/analytics/retention.py patterns            # сводка по всем видео: что общего у провалов

Пишет в $KSTUDIO_DATA/analytics/retention/ (по умолчанию kstudio_data/analytics/retention/):
  <id>.json        кривые: все зрители, подписчики, не подписчики, первые 7 дней; история ключевых точек
  <id>.md, <id>.svg   разбор видео (show)
  patterns.md      сводка по каналу (patterns)

Кривая — 100 точек elapsedVideoTimeRatio (шаг 1 % длины ролика). На точку пять метрик:
  awr    audienceWatchRatio: доля зрителей, смотрящих этот момент (пересмотры дают > 1)
  rrp    relativeRetentionPerformance: удержание против роликов YouTube той же длины, 0.5 — средне
  start  startedWatching, stop stoppedWatching: сколько раз начали / закончили просмотр в этом сегменте
  imp    totalSegmentImpressions: сколько раз сегмент показали
Контекст для разбора берётся из эпизода, если ролик в нём указан (episode.yaml → publish.youtube):
главы из 07_publish/metadata.md, шоты из 02_shots/shots.yaml, текст из 07_publish/*.ru.srt.
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import re
import statistics as st
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import fetch  # noqa: E402  (OUT, channel_and_videos, safe, log)
import ytapi  # noqa: E402

RET = fetch.OUT / "retention"
EPISODES = ytapi.ROOT / "episodes"
BASE_METRICS = "audienceWatchRatio,relativeRetentionPerformance,totalSegmentImpressions"
SEGMENTS = {"all": None, "subscribed": "subscribedStatus==SUBSCRIBED", "unsubscribed": "subscribedStatus==UNSUBSCRIBED"}
MIN_AGE_DAYS = 3        # раньше у Analytics API данных ещё нет
FRESH_DAYS = 30         # свежие видео перекачиваются при каждом запуске
REFETCH_GROWTH = 0.10   # старые — если просмотров стало больше на 10 %
REFETCH_MAX_AGE = 90    # или если кривая старше 90 дней
SHORT_SEC = 180
STREAM_SEC = 3600       # длиннее — стримы, в сводке отдельно
INTRO_SEC = 45          # интро падает круто всегда; его разбирает таблица «Первая минута»
END_SCREEN_SEC = 20     # последние секунды: конечная заставка, уход там ожидаем
MIN_IMP = 150           # меньше показов сегмента — шум, провалы не ищем
log = fetch.log


# --- выгрузка ---------------------------------------------------------------

def curve(api: ytapi.Api, vid: str, start: str, end: str, extra: str | None) -> dict:
    """awr, rrp, imp — всегда; start/stop — отдельным запросом: у роликов с малой аудиторией
    YouTube их скрывает, и в общем запросе пропадала бы вся кривая. Тогда start/stop = None."""
    f = f"video=={vid}" + (f";{extra}" if extra else "")
    rows = api.report(start, end, BASE_METRICS, "elapsedVideoTimeRatio", f)
    if not rows:
        return {}
    rows.sort(key=lambda r: r["elapsedVideoTimeRatio"])
    out = {"ratio": [round(r["elapsedVideoTimeRatio"], 2) for r in rows],
           "awr": [round(r.get("audienceWatchRatio") or 0, 4) for r in rows],
           "rrp": [round(r.get("relativeRetentionPerformance") or 0, 4) for r in rows],
           "imp": [int(r.get("totalSegmentImpressions") or 0) for r in rows], "start": None, "stop": None}
    ss = fetch.safe(api.report, start, end, "startedWatching,stoppedWatching", "elapsedVideoTimeRatio", f)
    if isinstance(ss, list) and len(ss) == len(rows):
        ss.sort(key=lambda r: r["elapsedVideoTimeRatio"])
        out["start"] = [int(r.get("startedWatching") or 0) for r in ss]
        out["stop"] = [int(r.get("stoppedWatching") or 0) for r in ss]
    return out


def at_time(c: dict, sec: float, t: float) -> float | None:
    """awr в момент t секунд (линейная интерполяция между точками)."""
    if not c or not sec:
        return None
    xs = [r * sec for r in c["ratio"]]
    ys = c["awr"]
    if t <= xs[0]:
        return ys[0]
    for i in range(1, len(xs)):
        if t <= xs[i]:
            k = (t - xs[i - 1]) / (xs[i] - xs[i - 1])
            return round(ys[i - 1] + k * (ys[i] - ys[i - 1]), 4)
    return ys[-1]


def key_points(c: dict, sec: int) -> dict:
    return {"30s": at_time(c, sec, 30), "60s": at_time(c, sec, 60),
            "25%": at_time(c, sec, sec * .25), "50%": at_time(c, sec, sec * .5), "75%": at_time(c, sec, sec * .75)}


def fetch_video(api: ytapi.Api, vid: str, meta: dict, old: dict, today: dt.date) -> dict:
    end = today.isoformat()
    pub = meta["published"]
    rec = {"video": vid, "title": meta["title"], "published": pub, "sec": meta["sec"],
           "fetched": end, "views_pub": meta["views_pub"]}
    tot = api.report(pub, end, "views,averageViewDuration,averageViewPercentage,estimatedMinutesWatched",
                     None, f"video=={vid}")
    rec["totals"] = tot[0] if tot else {}
    rec["curves"] = {name: curve(api, vid, pub, end, flt) for name, flt in SEGMENTS.items()}
    age = (today - dt.date.fromisoformat(pub)).days
    if old.get("curves", {}).get("first7d"):
        rec["curves"]["first7d"] = old["curves"]["first7d"]   # окно закрыто, кривая больше не меняется
    elif age >= 7 + MIN_AGE_DAYS:
        d7 = (dt.date.fromisoformat(pub) + dt.timedelta(days=6)).isoformat()
        rec["curves"]["first7d"] = curve(api, vid, pub, d7, None)
    hist = [h for h in old.get("history", []) if h["date"] != end]
    hist.append({"date": end, "views": rec["totals"].get("views"), "avg_pct": rec["totals"].get("averageViewPercentage"),
                 **key_points(rec["curves"]["all"], meta["sec"])})
    rec["history"] = hist
    return rec


def need_refetch(meta: dict, old: dict, today: dt.date) -> bool:
    if not old or not old.get("curves", {}).get("all"):
        return True
    age = (today - dt.date.fromisoformat(meta["published"])).days
    if age <= FRESH_DAYS:
        return True
    if (today - dt.date.fromisoformat(old["fetched"])).days > REFETCH_MAX_AGE:
        return True
    return meta["views_pub"] >= old.get("views_pub", 0) * (1 + REFETCH_GROWTH) + 20


def load(vid: str) -> dict:
    p = RET / f"{vid}.json"
    return json.loads(p.read_text()) if p.exists() else {}


def cmd_fetch(args) -> None:
    api = ytapi.Api()
    today = dt.date.today()
    RET.mkdir(parents=True, exist_ok=True)
    log("список видео…")
    _, videos = fetch.channel_and_videos(api)
    cutoff = (today - dt.timedelta(days=MIN_AGE_DAYS)).isoformat()
    todo = []
    for vid, m in videos.items():
        if args.video and vid not in args.video:
            continue
        if m["privacy"] != "public" or m["published"] > cutoff:
            continue
        if args.all or args.video or need_refetch(m, load(vid), today):
            todo.append(vid)
    log(f"удержание: {len(todo)} видео из {len(videos)}")
    done, empty, errors = 0, [], {}
    with ThreadPoolExecutor(6) as ex:
        futs = {v: ex.submit(fetch.safe, fetch_video, api, v, videos[v], load(v), today) for v in todo}
        for v, f in futs.items():
            rec = f.result()
            if "error" in rec:
                errors[v] = rec["error"]
                continue
            if not rec["curves"]["all"]:
                empty.append(v)
            (RET / f"{v}.json").write_text(json.dumps(rec, ensure_ascii=False, separators=(",", ":")))
            done += 1
    log(f"готово: {done} кривых" + (f", без данных: {len(empty)}" if empty else "")
        + (f", ошибки: {errors}" if errors else ""))
    log(f"→ {RET.relative_to(ytapi.ROOT) if RET.is_relative_to(ytapi.ROOT) else RET}")


# --- контекст эпизода -------------------------------------------------------

def episode_index() -> dict:
    """id ролика → (каталог эпизода, роль: main | short)."""
    import yaml
    idx = {}
    for p in sorted(EPISODES.glob("*/episode.yaml")):
        try:
            y = yaml.safe_load(p.read_text()) or {}
        except Exception:  # noqa: BLE001
            continue
        pub = y.get("publish") or {}
        if isinstance(pub.get("youtube"), str):
            idx[pub["youtube"]] = (p.parent, "main")

        def walk(o):
            if isinstance(o, dict):
                for k, v in o.items():
                    if k == "youtube" and isinstance(v, str):
                        idx.setdefault(v, (p.parent, "short"))
                    walk(v)
            elif isinstance(o, list):
                for v in o:
                    if isinstance(v, str) and re.fullmatch(r"[\w-]{11}", v):
                        idx.setdefault(v, (p.parent, "short"))
                    walk(v)
        walk(pub.get("shorts"))
        walk(y.get("shorts"))
    return idx


def parse_ts(s: str) -> float:
    parts = [float(x) for x in s.split(":")]
    t = 0.0
    for x in parts:
        t = t * 60 + x
    return t


def chapters(ep: Path) -> list[tuple[float, str]]:
    p = ep / "07_publish" / "metadata.md"
    if not p.exists():
        return []
    out: list[tuple[float, str]] = []
    for line in p.read_text().splitlines():
        m = re.match(r"^\s*[-*]?\s*((?:\d+:)?\d{1,2}:\d\d)\s+[—–-]?\s*(.+)$", line)
        if not m:
            if out and line.strip().startswith("#"):
                break   # первый блок глав кончился (дальше переводы)
            continue
        t = parse_ts(m.group(1))
        if out and t <= out[-1][0]:
            break
        out.append((t, m.group(2).strip()))
    return out if len(out) >= 2 else []


def shots(ep: Path) -> tuple[list[dict], float | None]:
    import yaml
    p = ep / "02_shots" / "shots.yaml"
    if not p.exists():
        return [], None
    y = yaml.safe_load(p.read_text()) or {}
    sh = [s for s in y.get("shots") or [] if isinstance(s, dict) and "t" in s]
    sh.sort(key=lambda s: s["t"])
    end = y.get("end")
    for a, b in zip(sh, sh[1:] + [None]):
        a["t_end"] = b["t"] if b else (end or a["t"] + 5)
    return sh, end


def shot_label(s: dict) -> str:
    what = s.get("card") or s.get("src") or s.get("image") or ""
    return f'{s["id"]} {s.get("kind", "?")}' + (f" {what}" if what else "")


def card_type(s: dict) -> str:
    """020_statement-replies → statement; для не-карточек — kind."""
    if s.get("kind") == "card" and s.get("card"):
        m = re.match(r"^\d+[a-z]?_([a-z]+)", str(s["card"]))
        return "card:" + (m.group(1) if m else str(s["card"]))
    return s.get("kind", "?")


def srt(ep: Path) -> list[tuple[float, float, str]]:
    files = sorted((ep / "07_publish").glob("*.ru.srt"))
    if not files:
        return []
    out = []
    for block in re.split(r"\n\s*\n", files[0].read_text(encoding="utf-8-sig")):
        lines = block.strip().splitlines()
        for i, ln in enumerate(lines):
            m = re.match(r"(\d+:\d\d:\d\d[,.]\d+)\s*-->\s*(\d+:\d\d:\d\d[,.]\d+)", ln)
            if m:
                a, b = (parse_ts(x.replace(",", ".")) for x in m.groups())
                out.append((a, b, " ".join(lines[i + 1:]).strip()))
                break
    return out


def context(vid: str) -> dict:
    ep, role = episode_index().get(vid, (None, None))
    if not ep:
        return {}
    ctx = {"episode": ep, "role": role, "chapters": [], "shots": [], "srt": [], "shots_end": None}
    if role == "main":
        ctx["chapters"] = chapters(ep)
        ctx["shots"], ctx["shots_end"] = shots(ep)
        ctx["srt"] = srt(ep)
    return ctx


# --- анализ -----------------------------------------------------------------

def mmss(t: float) -> str:
    t = max(0, int(round(t)))
    return f"{t // 60}:{t % 60:02d}"


def analyze(rec: dict) -> dict:
    """Провалы: где уходит больше зрителей, чем обычно в этом месте ролика.

    Потерю на шаге считаем относительной (доля оставшихся, ушедшая за минуту): естественное
    затухание кривой примерно экспоненциальное, и относительная потеря на ровном участке почти
    постоянна. Норма для шага — медиана соседних ±6 шагов; провал — превышение нормы больше чем
    на 3 MAD и минимум на 1,5 %/мин. Соседние шаги-провалы склеиваются в одно событие.
    """
    c = rec["curves"]["all"]
    sec = rec["sec"]
    n = len(c["awr"])
    w = sec / 100
    a = c["awr"]
    rate = [0.0] * n        # доля оставшихся, ушедшая за минуту
    for i in range(1, n):
        if a[i - 1] > 0:
            rate[i] = (a[i - 1] - a[i]) / a[i - 1] / (w / 60)
    excess = [0.0] * n
    flagged = [False] * n
    for i in range(1, n):
        lo, hi = max(1, i - 6), min(n, i + 7)
        nb = [rate[j] for j in range(lo, hi) if j != i]
        if not nb:
            continue
        med = st.median(nb)
        mad = st.median([abs(x - med) for x in nb]) or 0.01
        excess[i] = rate[i] - med
        t_end = c["ratio"][i] * sec
        ok = t_end - w > INTRO_SEC and t_end < sec - END_SCREEN_SEC and c["imp"][i] >= MIN_IMP
        flagged[i] = ok and excess[i] > max(3 * mad, 0.015)
    events = []
    i = 1
    while i < n:
        if not flagged[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and flagged[j + 1]:
            j += 1
        lost = sum(excess[k] * (w / 60) * a[k - 1] for k in range(i, j + 1))
        stops = sum(c["stop"][k] for k in range(i, j + 1)) if c.get("stop") else None
        imp = max(c["imp"][k] for k in range(i, j + 1))
        drop = sum((a[k - 1] - a[k]) for k in range(i, j + 1))
        events.append({"i0": i, "i1": j, "t0": (c["ratio"][i] - .01) * sec, "t1": c["ratio"][j] * sec,
                       "lost": lost, "drop": drop, "stop_share": (stops / imp if imp else 0) if stops is not None else None, "awr": a[i - 1]})
        i = j + 1
    events.sort(key=lambda e: -e["lost"])
    rises = []
    for i in range(1, n):
        t_end = c["ratio"][i] * sec
        if a[i] - a[i - 1] > 0.01 and c["imp"][i] >= MIN_IMP and t_end < sec - END_SCREEN_SEC:
            rises.append({"t0": (c["ratio"][i] - .01) * sec, "t1": t_end, "gain": a[i] - a[i - 1]})
    rises.sort(key=lambda r: -r["gain"])
    return {"rate": rate, "excess": excess, "events": events, "rises": rises, "w": w}


def text_in(ctx: dict, t0: float, t1: float, limit: int = 220) -> str:
    s = " ".join(x[2] for x in ctx.get("srt", []) if x[1] > t0 and x[0] < t1)
    s = re.sub(r"\s+", " ", s)
    return s if len(s) <= limit else s[:limit].rsplit(" ", 1)[0] + " …"


def chapter_at(ctx: dict, t: float) -> str:
    ch = [c for c in ctx.get("chapters", []) if c[0] <= t]
    return ch[-1][1] if ch else ""


def shots_in(ctx: dict, t0: float, t1: float) -> list[dict]:
    return [s for s in ctx.get("shots", []) if s["t_end"] > t0 and s["t"] < t1]


def segment_lag_note(rec: dict, ctx: dict) -> str | None:
    end = ctx.get("shots_end")
    if end and abs(end - rec["sec"]) > 3:
        return (f"Длина ролика на YouTube {mmss(rec['sec'])}, а в shots.yaml {mmss(end)}: "
                "загруженная версия отличается от монтажного листа, привязка шотов к времени может съехать.")
    return None


# --- SVG ---------------------------------------------------------------------

def svg(rec: dict, an: dict, ctx: dict) -> str:
    W, H, L, R, T, B = 1100, 420, 56, 140, 28, 44
    pw, ph = W - L - R, H - T - B
    sec = rec["sec"]
    curves = rec["curves"]
    ymax = max(1.0, max(curves["all"]["awr"]) * 1.05)
    X = lambda t: L + pw * t / sec  # noqa: E731
    Y = lambda v: T + ph * (1 - v / ymax)  # noqa: E731
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" font-family="system-ui,sans-serif" '
         f'font-size="12"><rect width="{W}" height="{H}" fill="#ffffff"/>',
         f'<text x="{L}" y="18" fill="#191919" font-size="14" font-weight="600">'
         f'{html.escape(rec["title"][:90])}</text>']
    for v in [x / 10 for x in range(0, int(ymax * 10) + 1, 2)]:
        o.append(f'<line x1="{L}" x2="{L + pw}" y1="{Y(v):.1f}" y2="{Y(v):.1f}" stroke="#ececec"/>'
                 f'<text x="{L - 6}" y="{Y(v) + 4:.1f}" text-anchor="end" fill="#666">{int(v * 100)}%</text>')
    step = 60 if sec > 300 else (30 if sec > 120 else 10)
    for t in range(0, sec + 1, step):
        o.append(f'<text x="{X(t):.1f}" y="{T + ph + 16}" text-anchor="middle" fill="#666">{mmss(t)}</text>')
    for t, name in ctx.get("chapters", []):
        o.append(f'<line x1="{X(t):.1f}" x2="{X(t):.1f}" y1="{T}" y2="{T + ph}" stroke="#c9c9c9" '
                 f'stroke-dasharray="2 3"><title>{mmss(t)} {html.escape(name)}</title></line>')
    for k, e in enumerate(an["events"][:8], 1):
        x0, x1 = X(e["t0"]), X(e["t1"])
        o.append(f'<rect x="{x0:.1f}" y="{T}" width="{max(2, x1 - x0):.1f}" height="{ph}" fill="#dc3c3d" '
                 f'fill-opacity="0.10"/><text x="{(x0 + x1) / 2:.1f}" y="{T + 12}" text-anchor="middle" '
                 f'fill="#191919" font-weight="600">{k}</text>')
    styles = {"all": ("#257de0", "", "все"), "subscribed": ("#f47230", ' stroke-dasharray="6 4"', "подписчики")}
    for name, (color, dash, label) in styles.items():
        c = curves.get(name)
        if not c:
            continue
        pts = " ".join(f"{X(r * sec):.1f},{Y(v):.1f}" for r, v in zip(c["ratio"], c["awr"]))
        o.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="2"{dash}/>')
        o.append(f'<text x="{L + pw + 6}" y="{Y(c["awr"][-1]) + 4:.1f}" fill="#191919">{label}</text>')
    c = curves["all"]
    for i, (r, v) in enumerate(zip(c["ratio"], c["awr"])):
        t1 = r * sec
        sh = shots_in(ctx, t1 - an["w"], t1)
        tip = f'{mmss(t1 - an["w"])}–{mmss(t1)} · {v * 100:.1f}% · ушло {an["rate"][i] * 100:.1f}%/мин'
        if sh:
            tip += " · " + ", ".join(shot_label(s) for s in sh)
        o.append(f'<rect x="{X(t1 - an["w"]):.1f}" y="{T}" width="{pw / 100:.2f}" height="{ph}" fill="transparent">'
                 f'<title>{html.escape(tip)}</title></rect>')
    o.append("</svg>")
    return "\n".join(o)


# --- show ----------------------------------------------------------------------

def resolve(target: str) -> str:
    if re.fullmatch(r"[\w-]{11}", target) and (RET / f"{target}.json").exists():
        return target
    p = Path(target)
    if not p.exists():
        p = EPISODES / target
    if (p / "episode.yaml").exists():
        for vid, (ep, role) in episode_index().items():
            if ep.resolve() == p.resolve() and role == "main":
                return vid
        sys.exit(f"в {p}/episode.yaml нет publish.youtube")
    sys.exit(f"нет кривой для {target}: сначала retention.py fetch")


def pct(v: float | None) -> str:
    return "—" if v is None else f"{v * 100:.0f}%"


def report(vid: str) -> str:
    rec = load(vid)
    if not rec.get("curves", {}).get("all"):
        return f"# {vid}\n\nНет данных удержания (видео младше {MIN_AGE_DAYS} дней или без просмотров).\n"
    ctx = context(vid)
    an = analyze(rec)
    sec = rec["sec"]
    cs = rec["curves"]
    tot = rec.get("totals", {})
    kp = key_points(cs["all"], sec)
    rrp = st.mean(cs["all"]["rrp"])
    md = [f"# Удержание: {rec['title']}", "",
          f"`{vid}` · опубликовано {rec['published']} · {mmss(sec)} · кривая от {rec['fetched']}"
          + (f" · эпизод `{ctx['episode'].relative_to(ytapi.ROOT)}`" if ctx else ""), "",
          f"![кривая]({vid}.svg)", ""]
    note = segment_lag_note(rec, ctx)
    if note:
        md += [f"> ⚠ {note}", ""]
    md += ["| | 30 с | 1 мин | 25 % | 50 % | 75 % | ср. % просмотра | ср. время | просмотры | RRP |",
           "|---|---|---|---|---|---|---|---|---|---|",
           f"| все | {pct(kp['30s'])} | {pct(kp['60s'])} | {pct(kp['25%'])} | {pct(kp['50%'])} | {pct(kp['75%'])} | "
           f"{tot.get('averageViewPercentage', '—')} | {mmss(tot.get('averageViewDuration', 0))} | "
           f"{tot.get('views', '—')} | {rrp:.2f} |"]
    for name, label in (("subscribed", "подписчики"), ("unsubscribed", "не подписчики"), ("first7d", "первые 7 дней")):
        c = cs.get(name)
        if c:
            k = key_points(c, sec)
            md.append(f"| {label} | {pct(k['30s'])} | {pct(k['60s'])} | {pct(k['25%'])} | {pct(k['50%'])} | "
                      f"{pct(k['75%'])} | | | | {st.mean(c['rrp']):.2f} |")
    md += ["", "RRP — удержание против роликов YouTube той же длины: 0,5 — средне, выше — лучше.", ""]

    md += ["## Провалы", "",
           "Места, где за шаг ушло заметно больше зрителей, чем на соседних участках. «Сверх нормы» — сколько "
           "процентов аудитории ролика ушло сверх обычного темпа. «Доля выходов» — stoppedWatching / показы "
           "сегмента: если она мала при большой потере, зрители не закрыли видео, а перемотали дальше.", ""]
    if not an["events"]:
        md += ["Явных провалов нет: кривая затухает ровно (или у сегментов меньше "
               f"{MIN_IMP} показов, и данные шумные).", ""]
    for k, e in enumerate(an["events"][:8], 1):
        if e["stop_share"] is None:
            kind = "уход или перемотка (YouTube скрыл выходы: мало зрителей)"
        else:
            kind = "перемотка" if e["stop_share"] < 0.4 * (e["drop"] / max(e["awr"], 1e-6)) else "уход"
        kind = kind.replace("перемотка", "скорее перемотка")
        md.append(f"### {k}. {mmss(e['t0'])}–{mmss(e['t1'])} · сверх нормы {e['lost'] * 100:.1f} % · {kind}")
        md.append("")
        md.append(f"Удержание {e['awr'] * 100:.0f}% → {(e['awr'] - e['drop']) * 100:.0f}%"
                  + (f", доля выходов {e['stop_share'] * 100:.1f}%." if e["stop_share"] is not None else "."))
        ch = chapter_at(ctx, e["t0"])
        if ch:
            md.append(f"Глава: {ch}.")
        sh = shots_in(ctx, e["t0"], e["t1"])
        if sh:
            md.append("Шоты: " + ", ".join(f"`{shot_label(s)}` ({mmss(s['t'])})" for s in sh) + ".")
        tx = text_in(ctx, e["t0"] - an["w"], e["t1"])
        if tx:
            md.append(f"Текст: «{tx}»")
        md.append("")
    c = cs["all"]
    first = [i for i, r in enumerate(c["ratio"]) if (r - .01) * sec < 60]
    if sec > SHORT_SEC and first:
        md += ["## Первая минута", "", "| время | удержание | ушло за шаг, п.п. | текст |", "|---|---|---|---|"]
        prev = 1.0
        for i in first:
            t0, t1 = (c["ratio"][i] - .01) * sec, c["ratio"][i] * sec
            md.append(f"| {mmss(t0)}–{mmss(t1)} | {pct(c['awr'][i])} | {(prev - c['awr'][i]) * 100:.1f} | "
                      f"{text_in(ctx, t0, t1, 120).replace('|', '/')} |")
            prev = c["awr"][i]
        md.append("")
    if an["rises"]:
        md += ["## Пересматривают", "", "Места, где кривая растёт: сюда перематывают или смотрят повторно.", ""]
        for r in an["rises"][:5]:
            tx = text_in(ctx, r["t0"], r["t1"], 160)
            md.append(f"- {mmss(r['t0'])}–{mmss(r['t1'])}: +{r['gain'] * 100:.1f} п.п."
                      + (f" — {chapter_at(ctx, r['t0'])}" if chapter_at(ctx, r['t0']) else "")
                      + (f" — «{tx}»" if tx else ""))
        md.append("")
    if ctx.get("chapters"):
        md += ["## По главам", "", "| глава | начало | удержание на входе | потеря внутри главы, %/мин |", "|---|---|---|---|"]
        chs = ctx["chapters"] + [(sec, "")]
        for (t0, name), (t1, _) in zip(chs, chs[1:]):
            a0, a1 = at_time(cs["all"], sec, t0 + .1), at_time(cs["all"], sec, t1 - .1)
            dur = max(1, t1 - t0) / 60
            loss = (a0 - a1) / a0 / dur * 100 if a0 else 0
            md.append(f"| {name} | {mmss(t0)} | {pct(a0)} | {loss:.1f} |")
        md.append("")
    if len(rec.get("history", [])) > 1:
        md += ["## История", "", "| дата | просмотры | ср. % | 30 с | 50 % |", "|---|---|---|---|---|"]
        for h in rec["history"]:
            md.append(f"| {h['date']} | {h.get('views')} | {h.get('avg_pct')} | {pct(h.get('30s'))} | {pct(h.get('50%'))} |")
        md.append("")
    (RET / f"{vid}.svg").write_text(svg(rec, an, ctx))
    out = "\n".join(md)
    (RET / f"{vid}.md").write_text(out)
    return out


def cmd_show(args) -> None:
    for t in args.target:
        print(report(resolve(t)))
        log(f"→ {RET / (resolve(t) + '.md')}")


# --- patterns ------------------------------------------------------------------

def med(xs):
    xs = [x for x in xs if x is not None]
    return st.median(xs) if xs else None


def cmd_patterns(args) -> None:
    recs = [json.loads(p.read_text()) for p in sorted(RET.glob("*.json"))]
    recs = [r for r in recs if r.get("curves", {}).get("all")]
    recs.sort(key=lambda r: r["published"], reverse=True)
    longs = [r for r in recs if SHORT_SEC < r["sec"] <= STREAM_SEC]
    streams = [r for r in recs if r["sec"] > STREAM_SEC]
    shorts = [r for r in recs if r["sec"] <= SHORT_SEC]
    md = ["# Удержание: закономерности по каналу", "",
          f"Кривых: {len(recs)} (длинных {len(longs)}, коротких ≤ {SHORT_SEC} с — {len(shorts)}, стримов — {len(streams)}). "
          f"Собрано {dt.date.today().isoformat()} из `retention/*.json`. Только факты, выводы — в отчёте.", ""]

    def row(r):
        kp = key_points(r["curves"]["all"], r["sec"])
        an = analyze(r)
        top = an["events"][0] if an["events"] else None
        sub, uns = r["curves"].get("subscribed"), r["curves"].get("unsubscribed")
        gap = None
        if sub and uns and sub["imp"] and sub["imp"][0] >= MIN_IMP:
            gap = (key_points(sub, r["sec"])["50%"] or 0) - (key_points(uns, r["sec"])["50%"] or 0)
        return kp, an, top, gap

    md += ["## Длинные видео", "",
           "| опубл. | видео | длина | просм. | ср. % | 30 с | 1 мин | 50 % | RRP | подп.−неподп. на 50 % | главный провал |",
           "|---|---|---|---|---|---|---|---|---|---|---|"]
    stats = []
    for r in longs:
        kp, an, top, gap = row(r)
        rrp = st.mean(r["curves"]["all"]["rrp"])
        stats.append((r, kp, rrp))
        tp = f"{mmss(top['t0'])} ({top['t0'] / r['sec'] * 100:.0f} %), {top['lost'] * 100:.1f} %" if top else ""
        md.append(f"| {r['published']} | [{r['title'][:48]}](https://youtu.be/{r['video']}) | {mmss(r['sec'])} | "
                  f"{r.get('totals', {}).get('views', '')} | {r.get('totals', {}).get('averageViewPercentage', 0):.0f} | "
                  f"{pct(kp['30s'])} | {pct(kp['60s'])} | {pct(kp['50%'])} | {rrp:.2f} | "
                  f"{'' if gap is None else f'{gap * 100:+.0f} п.п.'} | {tp} |")
    md.append("")

    md += ["## Длина и удержание", "", "| длина | видео | медиана ср. % | медиана 30 с | медиана 50 % | медиана RRP |",
           "|---|---|---|---|---|---|"]
    for lo, hi, label in ((180, 300, "3–5 мин"), (300, 600, "5–10 мин"), (600, 900, "10–15 мин"),
                          (900, 1200, "15–20 мин"), (1200, 10 ** 6, "> 20 мин")):
        g = [s for s in stats if lo < s[0]["sec"] <= hi]
        if g:
            md.append(f"| {label} | {len(g)} | {med([s[0].get('totals', {}).get('averageViewPercentage') for s in g]) or 0:.0f} | "
                      f"{pct(med([s[1]['30s'] for s in g]))} | {pct(med([s[1]['50%'] for s in g]))} | "
                      f"{med([s[2] for s in g]):.2f} |")
    md.append("")

    md += ["## Где по длине ролика случаются провалы", "",
           "Все провалы длинных видео, по десятой части ролика: сколько их и сколько аудитории ушло сверх нормы.", "",
           "| часть ролика | провалов | сверх нормы, сумма % |", "|---|---|---|"]
    buckets = [[0, 0.0] for _ in range(10)]
    for r in longs:
        for e in analyze(r)["events"]:
            b = min(9, int(e["t0"] / r["sec"] * 10))
            buckets[b][0] += 1
            buckets[b][1] += e["lost"]
    for b, (cnt, lost) in enumerate(buckets):
        md.append(f"| {b * 10}–{b * 10 + 10} % | {cnt} | {lost * 100:.1f} |")
    md.append("")

    # шоты и главы — только для эпизодов с монтажным листом
    idx = episode_index()
    by_kind: dict[str, list[float]] = {}
    ch_edge, ch_body = [], []
    first_sec_card, rest_card = [], []
    eps = []
    for r in longs:
        ep = idx.get(r["video"])
        if not ep or ep[1] != "main":
            continue
        ctx = context(r["video"])
        if not ctx["shots"] and not ctx["chapters"]:
            continue
        if segment_lag_note(r, ctx):
            continue
        eps.append(r)
        an = analyze(r)
        c = r["curves"]["all"]
        for i in range(1, len(c["awr"])):
            t1 = c["ratio"][i] * r["sec"]
            t0 = t1 - an["w"]
            if t0 < INTRO_SEC or t1 > r["sec"] - END_SCREEN_SEC or c["imp"][i] < MIN_IMP:
                continue
            mid = (t0 + t1) / 2
            sh = [s for s in ctx["shots"] if s["t"] <= mid < s["t_end"]]
            if sh:
                by_kind.setdefault(card_type(sh[0]), []).append(an["excess"][i])
            if ctx["chapters"]:
                edge = any(abs(mid - t) <= max(an["w"], 8) for t, _ in ctx["chapters"][1:])
                (ch_edge if edge else ch_body).append(an["excess"][i])
    if eps:
        md += ["## Тип кадра и уход (эпизоды с монтажным листом)", "",
               f"Эпизоды: {', '.join(r['video'] for r in eps)}. Для каждого шага кривой берётся шот в его середине; "
               "«превышение» — темп ухода минус норма соседних участков, %/мин. Плюс — уходят чаще обычного.", "",
               "Минус на титрах глав — не обязательно «титры держат»: сюда перематывают по таймкодам, "
               "и приток перемотавших маскирует уход.", "",
               "| тип кадра | шагов | среднее превышение, %/мин |", "|---|---|---|"]
        for k, xs in sorted(by_kind.items(), key=lambda kv: -st.mean(kv[1])):
            md.append(f"| {k} | {len(xs)} | {st.mean(xs) * 100:+.2f} |")
        md.append("")
        if ch_edge and ch_body:
            md += [f"Стыки глав (±8 с): {len(ch_edge)} шагов, среднее превышение {st.mean(ch_edge) * 100:+.2f} %/мин; "
                   f"внутри глав: {len(ch_body)} шагов, {st.mean(ch_body) * 100:+.2f} %/мин.", ""]

    if shorts:
        md += ["## Короткие", "", "| опубл. | видео | длина | просм. | ср. % | awr в конце | RRP |", "|---|---|---|---|---|---|---|"]
        for r in shorts[:40]:
            c = r["curves"]["all"]
            md.append(f"| {r['published']} | [{r['title'][:48]}](https://youtu.be/{r['video']}) | {r['sec']} с | "
                      f"{r.get('totals', {}).get('views', '')} | {r.get('totals', {}).get('averageViewPercentage', 0):.0f} | "
                      f"{pct(c['awr'][-1])} | {st.mean(c['rrp']):.2f} |")
        md.append("")
    (RET / "patterns.md").write_text("\n".join(md))
    print("\n".join(md))
    log(f"→ {RET / 'patterns.md'}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fetch")
    f.add_argument("--all", action="store_true")
    f.add_argument("--video", nargs="+")
    s = sub.add_parser("show")
    s.add_argument("target", nargs="+", help="id ролика или каталог эпизода")
    sub.add_parser("patterns")
    args = ap.parse_args()
    try:
        {"fetch": cmd_fetch, "show": cmd_show, "patterns": cmd_patterns}[args.cmd](args)
    except ytapi.AuthExpired as e:
        sys.exit(f"ошибка входа: {e}")


if __name__ == "__main__":
    main()
