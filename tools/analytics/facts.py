#!/usr/bin/env python3
"""Сводка фактов по снимку и горячие комментарии. Сеть не нужна.

    python3 tools/analytics/facts.py            # последний снимок против предыдущего
    python3 tools/analytics/facts.py 2026-12-15 # конкретный снимок

Пишет в $KSTUDIO_DATA/analytics/:
  snapshots/<дата>.facts.md   таблицы без выводов: канал, дни, свежие видео, трафик,
                              удержание, поиск, соседи, гео. Основа для отчёта
                              docs/generated/strategy/<дата>_channel-analytics.md
  comments_hot.md             горячие и неотвеченные комментарии (перезаписывается)
"""

from __future__ import annotations

import datetime as dt
import json
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from fetch import COMMENTS, OUT, SNAP  # noqa: E402

LONG_SEC = 180          # длиннее — «длинное видео» (удержание, подписки на 1 000)
HOT_DAYS = 14           # окно «горячих» комментариев
UNANSWERED_DAYS = 30
RET_POINTS = (0.01, 0.11, 0.31, 0.51, 0.71, 0.91)

TRAFFIC_RU = {
    "SUBSCRIBER": "Главная и «Подписки»", "RELATED_VIDEO": "Похожие видео", "YT_SEARCH": "Поиск YouTube",
    "EXT_URL": "Внешние сайты", "NO_LINK_OTHER": "Прямые / без источника", "SHORTS": "Лента Shorts",
    "PLAYLIST": "Плейлисты", "YT_CHANNEL": "Страница канала", "NOTIFICATION": "Уведомления",
    "END_SCREEN": "Конечные заставки", "YT_OTHER_PAGE": "Другие страницы YouTube", "HASHTAGS": "Хэштеги",
    "ANNOTATION": "Подсказки", "SOUND_PAGE": "Страница звука", "CAMPAIGN_CARD": "Карточки кампаний",
    "VIDEO_REMIXES": "Ремиксы", "SHORTS_CONTENT_LINKS": "Ссылки из Shorts", "IMMERSIVE_LIVE": "Трансляции",
}


def n(x) -> str:
    if x is None or x == "":
        return "—"
    if isinstance(x, float):
        return f"{x:,.1f}".replace(",", " ").replace(".", ",")
    return f"{x:,}".replace(",", " ")


def pct(a, b) -> str:
    return "—" if not b else f"{100 * a / b:.1f}%".replace(".", ",")


def mmss(s) -> str:
    if s is None:
        return "—"
    s = int(s)
    return f"{s // 60}:{s % 60:02d}"


def rows(x) -> list:
    return x if isinstance(x, list) else []


def table(head: list[str], body: list[list]) -> str:
    out = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in body]
    return "\n".join(out)


def load(date: str | None) -> tuple[dict, dict, str]:
    snaps = sorted(SNAP.glob("*.json"))
    if not snaps:
        sys.exit("нет снимков: сначала fetch.py")
    cur = next((p for p in snaps if p.stem == date), None) if date else snaps[-1]
    if cur is None:
        sys.exit(f"нет снимка {date}")
    older = [p for p in snaps if p.stem < cur.stem]
    prev = json.loads(older[-1].read_text()) if older else {}
    if older:
        prev["_date"] = older[-1].stem
    return json.loads(cur.read_text()), prev, cur.stem


def facts(s: dict, prev: dict, date: str) -> str:
    v, pv = s["videos"], prev.get("videos", {})
    st, pst = s["channel"]["stats"], prev.get("channel", {}).get("stats", {})
    daily = rows(s.get("daily_365"))
    lag = daily[-1]["day"] if daily else "?"
    prev_date = prev.get("_date", "—")
    L = [
        "---",
        f"source: [snapshots/{date}.json" + (f", snapshots/{prev_date}.json" if prev else "") + "]",
        "generated_by: tools/analytics/facts.py",
        "reviewed_by:",
        "status: draft",
        "---", "",
        f"# Факты по каналу — {date}", "",
        f"Снимок {s.get('fetched', date)}, предыдущий — {prev_date}. Аналитика API есть по {lag} включительно; "
        "публичные счётчики — на момент снимка. Только цифры, выводы — в отчёте.", "",
        "## Канал", "",
        table(["", "Сейчас", "Было", "Δ"], [
            [k_ru, n(int(st.get(k, 0))), n(int(pst[k])) if k in pst else "—",
             n(int(st.get(k, 0)) - int(pst[k])) if k in pst else "—"]
            for k, k_ru in (("subscriberCount", "Подписчики"), ("viewCount", "Просмотры"), ("videoCount", "Видео"))
        ]), "",
    ]

    # дни
    if daily:
        last = daily[-14:]
        L += ["## Последние 14 дней (API)", "",
              table(["День", "Просмотры", "Минуты", "+подп.", "−отп."],
                    [[d["day"][5:], n(d["views"]), n(d["estimatedMinutesWatched"]), n(d["subscribersGained"]),
                      n(d["subscribersLost"])] for d in last]), ""]
        def agg(chunk):
            return [sum(d[k] for d in chunk) for k in ("views", "estimatedMinutesWatched", "subscribersGained",
                                                        "subscribersLost")]
        periods = [("последние 7 дней", daily[-7:]), ("7 дней до них", daily[-14:-7]),
                   ("30–60 дней назад", daily[-60:-30]), ("60–90 дней назад", daily[-90:-60])]
        L += ["### По периодам", "", table(["Период", "Просмотры", "Минуты", "+подп.", "−отп.", "отп./подп."],
              [[name, *map(n, a := agg(ch)), pct(a[3], a[2])] for name, ch in periods if ch]), ""]

    # свежие видео
    lt = {r["video"]: r for r in rows(s.get("per_video_lifetime"))}
    recent = s.get("recent", {})
    body = []
    for vid in recent:
        m = v[vid]
        a = lt.get(vid, {})
        views_api = a.get("views")
        subs = a.get("subscribersGained")
        dv = m["views_pub"] - pv[vid]["views_pub"] if vid in pv else None
        body.append([m["published"][5:], m["title"][:60], mmss(m["sec"]),
                     f"{n(views_api)} → **{n(m['views_pub'])}**", n(dv) if dv is not None else "новое",
                     pct(a["averageViewPercentage"], 100) if a else "—", mmss(a.get("averageViewDuration")),
                     n(subs), f"{1000 * subs / views_api:.1f}".replace(".", ",") if subs and views_api else "—",
                     n(m["comments_pub"])])
    L += ["## Видео за 150 дней", "",
          "Просмотры: аналитика API → публичный счётчик; Δ — прирост публичного счётчика с прошлого снимка.", "",
          table(["Дата", "Видео", "Длит.", "Просмотры", "Δ", "% досм.", "Ср. время", "+подп.", "на 1 000",
                 "Комм."], body), ""]

    # трафик
    def traffic_table(vids):
        heads, cols = ["Источник"], []
        for vid in vids:
            tr = rows(recent[vid]["traffic"])
            tot = sum(r["views"] for r in tr) or 1
            cols.append({r["insightTrafficSourceType"]: r["views"] / tot for r in tr})
            heads.append(v[vid]["title"][:28])
        keys = sorted({k for c in cols for k in c}, key=lambda k: -sum(c.get(k, 0) for c in cols))
        return table(heads, [[TRAFFIC_RU.get(k, k)] + [pct(c.get(k, 0), 1) for c in cols] for k in keys])
    long_recent = [vid for vid in recent if v[vid]["sec"] > LONG_SEC and rows(recent[vid]["traffic"])][:5]
    if long_recent:
        L += ["## Источники трафика, длинные видео", "", traffic_table(long_recent), ""]
        sub_line = []
        for vid in long_recent:
            sb = {r["subscribedStatus"]: r["views"] for r in rows(recent[vid]["subs"])}
            sub_line.append(f"{v[vid]['title'][:40]} — {pct(sb.get('SUBSCRIBED', 0), sum(sb.values()))}")
        L += ["Доля просмотров от подписчиков: " + "; ".join(sub_line) + ".", ""]
    tr28 = rows(s.get("traffic_28"))
    if tr28:
        tot = sum(r["views"] for r in tr28)
        L += ["### Канал за 28 дней", "", table(["Источник", "Просмотры", "Доля"],
              [[TRAFFIC_RU.get(r["insightTrafficSourceType"], r["insightTrafficSourceType"]), n(r["views"]),
                pct(r["views"], tot)] for r in tr28]), ""]
    sb = {r["subscribedStatus"]: r["views"] for r in rows(s.get("subscribed_28"))}
    if sb:
        L += [f"Просмотры от подписчиков за 28 дней: {pct(sb.get('SUBSCRIBED', 0), sum(sb.values()))}.", ""]

    # удержание
    ret_vids = [vid for vid in recent if v[vid]["sec"] > LONG_SEC and rows(recent[vid]["retention"])][:6]
    if ret_vids:
        body = []
        for p in RET_POINTS:
            line = [f"{round(p * 100)}%"]
            for vid in ret_vids:
                r = min(rows(recent[vid]["retention"]), key=lambda x: abs(x["elapsedVideoTimeRatio"] - p))
                line.append(f"{r['audienceWatchRatio'] * 100:.0f}% ({r['relativeRetentionPerformance']:.2f})".replace(".", ","))
            body.append(line)
        L += ["## Удержание (органика)", "", "Доля зрителей в точке ролика; в скобках — относительно похожих "
              "роликов YouTube (выше 0,5 — лучше аналогов).", "",
              table(["Точка"] + [v[x]["title"][:28] for x in ret_vids], body), ""]

    # поиск, соседи, внешние, гео
    srch = rows(s.get("search_28"))
    if srch:
        L += ["## Поиск за 28 дней", "", ", ".join(f"«{r['insightTrafficSourceDetail']}» {r['views']}"
                                                  for r in srch[:20]) + ".", ""]
    elif isinstance(s.get("search_28"), dict):
        L += ["## Поиск за 28 дней", "", "API вернул ошибку: " + s["search_28"]["error"][:120], ""]
    nb = s.get("neighbours", {})
    rel = rows(s.get("related_28"))
    if rel:
        L += ["## Соседи в «Похожих» за 28 дней", "",
              "Видео, рядом с которыми YouTube показывает канал, и сколько просмотров пришло оттуда.", ""]
        L += [f"- {nb.get(r['insightTrafficSourceDetail'], v.get(r['insightTrafficSourceDetail'], {}).get('title', r['insightTrafficSourceDetail']))} — {r['views']}"
              for r in rel[:15]] + [""]
    ext = rows(s.get("ext_28"))
    if ext:
        L += ["## Внешние источники за 28 дней", "", ", ".join(f"{r['insightTrafficSourceDetail']} {r['views']}"
                                                              for r in ext[:12]) + ".", ""]
    geo = rows(s.get("geo_28"))
    if geo:
        tot = sum(r["views"] for r in tr28) or sum(r["views"] for r in geo)
        L += ["## Страны за 28 дней (топ-10)", "", ", ".join(f"{r['country']} {pct(r['views'], tot)}" for r in geo)
              + ". Доли — от всех просмотров канала за 28 дней.", ""]
    return "\n".join(L)


def hot(s: dict, date: str) -> str:
    if not COMMENTS.exists():
        return ""
    v = s["videos"]
    cs = [json.loads(line) for line in COMMENTS.read_text().splitlines() if line]
    replies = defaultdict(list)
    for c in cs:
        if c["parent"]:
            replies[c["parent"]].append(c)
    today = dt.date.fromisoformat(date)
    def since(days):
        return (today - dt.timedelta(days=days)).isoformat()
    tops = [c for c in cs if not c["parent"] and not c["by_owner"] and not c.get("gone_since")]
    answered = {c["id"] for c in tops if any(r["by_owner"] for r in replies[c["id"]])}
    def score(c):
        return c["likes"] + 2 * c.get("reply_count", 0)
    def line(c):
        t = " ".join(c["text"].split())
        t = t if len(t) <= 400 else t[:400] + "…"
        mark = "✓" if c["id"] in answered else "·"
        return (f"- {mark} **{c['likes']}** 👍 · {c.get('reply_count', 0)} отв. · {c['published'][:10]} · "
                f"{c.get('author') or '?'} · "
                f"[{v.get(c['video'], {}).get('title', c['video'])[:40]}](https://youtu.be/{c['video']}"
                f"?lc={c['id']})  \n  {t}")
    new = sorted((c for c in tops if c["published"][:10] >= since(HOT_DAYS)), key=score, reverse=True)
    unans = sorted((c for c in tops if c["published"][:10] >= since(UNANSWERED_DAYS) and "?" in c["text"]
                    and c["id"] not in answered), key=score, reverse=True)
    per = defaultdict(lambda: [0, 0])
    for c in cs:
        if c["published"][:10] >= since(7):
            per[c["video"]][0] += 1
            per[c["video"]][1] += c["by_owner"]
    L = [
        "---",
        "source: [comments.jsonl, snapshots/" + date + ".json]",
        "generated_by: tools/analytics/facts.py",
        "reviewed_by:",
        "status: draft",
        "---", "",
        f"# Горячие комментарии — {date}", "",
        f"Всего в хранилище {n(len(cs))} комментариев, из них твоих {n(sum(c['by_owner'] for c in cs))}. "
        "✓ — в ветке есть твой ответ, · — нет. Ссылка ведёт прямо к комментарию.", "",
        "## За 7 дней по видео", "",
        table(["Видео", "Комментариев", "Твоих"], [[v.get(k, {}).get("title", k)[:60], a, b] for k, (a, b) in
                                                  sorted(per.items(), key=lambda kv: -kv[1][0])]), "",
    ]
    for vid, m in v.items():  # свежие видео — свой топ, иначе их заглушает вирусный ролик
        if m["published"] < since(HOT_DAYS):
            break
        top = [c for c in new if c["video"] == vid][:8]
        if top:
            L += [f"## Свежее видео: {m['title']}", "", *map(line, top), ""]
    L += [
        f"## Горячие за {HOT_DAYS} дней по всему каналу (лайки + 2 × ответы), топ-40", "",
        *map(line, new[:40]), "",
        f"## Неотвеченные вопросы за {UNANSWERED_DAYS} дней, топ-30", "",
        *map(line, unans[:30]), "",
    ]
    return "\n".join(L)


def main() -> None:
    s, prev, date = load(sys.argv[1] if len(sys.argv) > 1 else None)
    f = SNAP / f"{date}.facts.md"
    f.write_text(facts(s, prev, date))
    h = hot(s, date)
    if h:
        (OUT / "comments_hot.md").write_text(h)
    print(f"{f}\n{OUT / 'comments_hot.md'}")


if __name__ == "__main__":
    main()
