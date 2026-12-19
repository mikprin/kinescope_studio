#!/usr/bin/env python3
"""Снимок аналитики канала и догрузка комментариев.

    python3 tools/analytics/fetch.py              # снимок + комментарии (только изменившиеся видео)
    python3 tools/analytics/fetch.py --all-comments  # перечитать комментарии всех видео
    python3 tools/analytics/fetch.py --no-comments
    python3 tools/analytics/fetch.py --comments-only
    python3 tools/analytics/fetch.py --login      # новый OAuth-токен (раз в 7 дней, пока клиент в Testing)

Пишет в $KSTUDIO_DATA/analytics/ (по умолчанию kstudio_data/analytics/, вне git репозитория):
  snapshots/<дата>.json   снимок: публичные счётчики, аналитика по видео и каналу
  comments.jsonl          накопительное хранилище комментариев с авторами
После выгрузки запусти facts.py — он соберёт сводку фактов и горячие комментарии.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import ytapi  # noqa: E402

OUT = Path(os.environ.get("KSTUDIO_DATA") or ytapi.ROOT / "kstudio_data") / "analytics"
SNAP = OUT / "snapshots"
COMMENTS = OUT / "comments.jsonl"
RECENT_DAYS = 150          # по этим видео — подробная аналитика (удержание, трафик, гео)
NEW_VIDEO_COMMENT_DAYS = 30  # комментарии свежих видео перечитываются всегда

VIDEO_METRICS = ("views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,"
                 "subscribersGained,subscribersLost,likes,comments,shares")


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def safe(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except ytapi.AuthExpired:
        raise
    except Exception as e:  # noqa: BLE001 — ошибка отдельного отчёта не валит весь снимок
        return {"error": str(e)[:500]}


def iso_seconds(d: str) -> int:
    """PT1H2M3S → секунды."""
    import re
    m = re.fullmatch(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", d or "")
    if not m:
        return 0
    days, h, mi, s = (int(x or 0) for x in m.groups())
    return days * 86400 + h * 3600 + mi * 60 + s


# --- публичные данные -------------------------------------------------------

def channel_and_videos(api: ytapi.Api) -> tuple[dict, dict]:
    ch = api.data("channels", part="snippet,statistics,contentDetails", mine="true")["items"][0]
    uploads = ch["contentDetails"]["relatedPlaylists"]["uploads"]
    ids, token = [], None
    while True:
        r = api.data("playlistItems", part="contentDetails", playlistId=uploads, maxResults=50, pageToken=token)
        ids += [i["contentDetails"]["videoId"] for i in r["items"]]
        token = r.get("nextPageToken")
        if not token:
            break
    videos = {}
    for i in range(0, len(ids), 50):
        r = api.data("videos", part="snippet,contentDetails,statistics,status", id=",".join(ids[i:i + 50]))
        for v in r["items"]:
            st = v.get("statistics", {})
            videos[v["id"]] = {
                "title": v["snippet"]["title"],
                "published": v["snippet"]["publishedAt"][:10],
                "sec": iso_seconds(v["contentDetails"]["duration"]),
                "privacy": v["status"]["privacyStatus"],
                "views_pub": int(st.get("viewCount", 0)),
                "comments_pub": int(st.get("commentCount", 0)),
                "likes_pub": int(st.get("likeCount", 0)),
            }
    videos = dict(sorted(videos.items(), key=lambda kv: kv[1]["published"], reverse=True))
    channel = {"id": ch["id"], "title": ch["snippet"]["title"], "stats": ch["statistics"]}
    return channel, videos


# --- аналитика --------------------------------------------------------------

def recent_video(api: ytapi.Api, vid: str, published: str, end: str) -> dict:
    f = f"video=={vid}"
    rep = api.report
    return {
        "daily": safe(rep, published, end, "views,estimatedMinutesWatched,subscribersGained,subscribersLost", "day", f),
        "traffic": safe(rep, published, end, "views,estimatedMinutesWatched", "insightTrafficSourceType", f, "-views"),
        "search": safe(rep, published, end, "views", "insightTrafficSourceDetail",
                       f + ";insightTrafficSourceType==YT_SEARCH", "-views", 20),
        "ext": safe(rep, published, end, "views", "insightTrafficSourceDetail",
                    f + ";insightTrafficSourceType==EXT_URL", "-views", 10),
        "related": safe(rep, published, end, "views", "insightTrafficSourceDetail",
                        f + ";insightTrafficSourceType==RELATED_VIDEO", "-views", 10),
        "retention": safe(rep, published, end, "audienceWatchRatio,relativeRetentionPerformance",
                          "elapsedVideoTimeRatio", f + ";audienceType==ORGANIC"),
        "subs": safe(rep, published, end, "views,estimatedMinutesWatched", "subscribedStatus", f),
        "geo": safe(rep, published, end, "views", "country", f, "-views", 5),
        "demo": safe(rep, published, end, "viewerPercentage", "ageGroup,gender", f),
    }


def analytics(api: ytapi.Api, videos: dict, today: dt.date) -> dict:
    end = today.isoformat()
    d28 = (today - dt.timedelta(days=28)).isoformat()
    d90 = (today - dt.timedelta(days=90)).isoformat()
    d365 = (today - dt.timedelta(days=365)).isoformat()
    rep = api.report
    jobs = {
        "per_video_lifetime": (rep, "2010-01-01", end, VIDEO_METRICS, "video", None, "-views", 200),
        "per_video_28d": (rep, d28, end, VIDEO_METRICS, "video", None, "-views", 200),
        "daily_365": (rep, d365, end, "views,estimatedMinutesWatched,subscribersGained,subscribersLost", "day"),
        "geo_28": (rep, d28, end, "views,estimatedMinutesWatched", "country", None, "-views", 10),
        "demo_28": (rep, d28, end, "viewerPercentage", "ageGroup,gender"),
        "subscribed_28": (rep, d28, end, "views,estimatedMinutesWatched", "subscribedStatus"),
        "traffic_28": (rep, d28, end, "views,estimatedMinutesWatched", "insightTrafficSourceType", None, "-views"),
        "traffic_90": (rep, d90, end, "views,estimatedMinutesWatched", "insightTrafficSourceType", None, "-views"),
        "search_28": (rep, d28, end, "views", "insightTrafficSourceDetail",
                      "insightTrafficSourceType==YT_SEARCH", "-views", 25),
        "ext_28": (rep, d28, end, "views", "insightTrafficSourceDetail",
                   "insightTrafficSourceType==EXT_URL", "-views", 25),
        "related_28": (rep, d28, end, "views", "insightTrafficSourceDetail",
                       "insightTrafficSourceType==RELATED_VIDEO", "-views", 25),
    }
    cutoff = (today - dt.timedelta(days=RECENT_DAYS)).isoformat()
    recent_ids = [v for v, m in videos.items() if m["published"] >= cutoff and m["privacy"] == "public"]
    out: dict = {}
    with ThreadPoolExecutor(6) as ex:
        futs = {k: ex.submit(safe, *job) for k, job in jobs.items()}
        rfuts = {v: ex.submit(recent_video, api, v, videos[v]["published"], end) for v in recent_ids}
        for k, f in futs.items():
            out[k] = f.result()
        out["recent"] = {v: f.result() for v, f in rfuts.items()}
    return out


def neighbour_titles(api: ytapi.Api, snap: dict) -> dict:
    """Видео из «Похожих» — id в отчётах; расшифровываем в «канал — название»."""
    ids = set()
    for rows in [snap.get("related_28")] + [r.get("related") for r in snap.get("recent", {}).values()]:
        if isinstance(rows, list):
            ids |= {r["insightTrafficSourceDetail"] for r in rows}
    ids -= set(snap["videos"])
    out, ids = {}, sorted(ids)
    for i in range(0, len(ids), 50):
        r = safe(api.data, "videos", part="snippet", id=",".join(ids[i:i + 50]))
        for v in (r.get("items", []) if isinstance(r, dict) else []):
            out[v["id"]] = f'{v["snippet"]["channelTitle"]} — {v["snippet"]["title"]}'
    return out


# --- комментарии ------------------------------------------------------------

def load_comments() -> dict:
    if not COMMENTS.exists():
        return {}
    return {c["id"]: c for c in map(json.loads, COMMENTS.read_text().splitlines()) if c}


def save_comments(store: dict, videos: dict) -> None:
    pub = {v: m["published"] for v, m in videos.items()}
    rows = sorted(store.values(), key=lambda c: (pub.get(c["video"], ""), c["video"],
                                                 c.get("parent") or c["id"], c.get("parent") is not None,
                                                 c["published"]), reverse=False)
    COMMENTS.write_text("".join(json.dumps(c, ensure_ascii=False, sort_keys=True) + "\n" for c in rows))


def _record(sn: dict, cid: str, vid: str, parent: str | None, owner: str) -> dict:
    return {
        "id": cid, "video": vid, "parent": parent,
        "published": sn["publishedAt"], "updated": sn.get("updatedAt"),
        "text": sn.get("textOriginal") or sn.get("textDisplay", ""),
        "likes": sn.get("likeCount", 0),
        "author": sn.get("authorDisplayName", ""),
        "author_channel": (sn.get("authorChannelId") or {}).get("value", ""),
        "by_owner": (sn.get("authorChannelId") or {}).get("value") == owner,
    }


def fetch_video_comments(api: ytapi.Api, vid: str, owner: str) -> list[dict]:
    rows, token = [], None
    while True:
        r = api.data("commentThreads", oauth=False, part="snippet,replies", videoId=vid, maxResults=100,
                     order="time", textFormat="plainText", pageToken=token)
        for th in r.get("items", []):
            top = th["snippet"]["topLevelComment"]
            rec = _record(top["snippet"], top["id"], vid, None, owner)
            rec["reply_count"] = th["snippet"].get("totalReplyCount", 0)
            rows.append(rec)
            inline = th.get("replies", {}).get("comments", [])
            if rec["reply_count"] > len(inline):
                inline, rt = [], None
                while True:
                    rr = api.data("comments", oauth=False, part="snippet", parentId=top["id"], maxResults=100,
                                  textFormat="plainText", pageToken=rt)
                    inline += rr.get("items", [])
                    rt = rr.get("nextPageToken")
                    if not rt:
                        break
            rows += [_record(c["snippet"], c["id"], vid, top["id"], owner) for c in inline]
        token = r.get("nextPageToken")
        if not token:
            break
    return rows


def update_comments(api: ytapi.Api, channel: dict, videos: dict, prev_videos: dict, today: dt.date,
                    all_videos: bool) -> dict:
    store = load_comments()
    seen_videos = {c["video"] for c in store.values()}
    fresh = (today - dt.timedelta(days=NEW_VIDEO_COMMENT_DAYS)).isoformat()
    todo = [v for v, m in videos.items() if m["privacy"] == "public" and m["comments_pub"] > 0 and (
        all_videos or v not in seen_videos or m["published"] >= fresh
        or m["comments_pub"] != prev_videos.get(v, {}).get("comments_pub"))]
    log(f"комментарии: {len(todo)} видео")
    now = today.isoformat()
    stats = {"videos": len(todo), "new": 0, "updated": 0, "gone": 0, "errors": {}}
    with ThreadPoolExecutor(4) as ex:
        results = {v: ex.submit(safe, fetch_video_comments, api, v, channel["id"]) for v in todo}
    for vid, f in results.items():
        rows = f.result()
        if isinstance(rows, dict):
            stats["errors"][vid] = rows["error"]
            continue
        ids = set()
        for rec in rows:
            ids.add(rec["id"])
            old = store.get(rec["id"])
            if old is None:
                rec["first_seen"] = now
                stats["new"] += 1
            else:
                rec["first_seen"] = old["first_seen"]
                if old.get("likes") != rec["likes"] or old.get("text") != rec["text"]:
                    stats["updated"] += 1
            rec["last_seen"] = now
            store[rec["id"]] = rec
        for c in store.values():  # удалённые автором или модерацией: оставляем, но помечаем
            if c["video"] == vid and c["id"] not in ids and not c.get("gone_since"):
                c["gone_since"] = now
                stats["gone"] += 1
    save_comments(store, videos)
    stats["total"] = len(store)
    return stats


# --- main -------------------------------------------------------------------

def latest_snapshot(before: str) -> dict:
    snaps = sorted(p for p in SNAP.glob("*.json") if p.stem < before)
    return json.loads(snaps[-1].read_text()) if snaps else {}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--login", action="store_true")
    ap.add_argument("--no-comments", action="store_true")
    ap.add_argument("--comments-only", action="store_true")
    ap.add_argument("--all-comments", action="store_true")
    args = ap.parse_args()
    if args.login:
        ytapi.login()
        return
    try:
        api = ytapi.Api()
        today = dt.date.today()
        SNAP.mkdir(parents=True, exist_ok=True)
        prev = latest_snapshot(today.isoformat())
        log("публичные счётчики…")
        channel, videos = channel_and_videos(api)
        snap = {"fetched": dt.datetime.now().isoformat(timespec="seconds"), "channel": channel, "videos": videos}
        if not args.comments_only:
            log(f"аналитика: {len(videos)} видео…")
            snap.update(analytics(api, videos, today))
            snap["neighbours"] = neighbour_titles(api, snap)
            path = SNAP / f"{today.isoformat()}.json"
            path.write_text(json.dumps(snap, ensure_ascii=False, indent=1))
            log(f"снимок: {path.relative_to(ytapi.ROOT)}")
        if not args.no_comments:
            st = update_comments(api, channel, videos, prev.get("videos", {}), today, args.all_comments)
            log(f"комментарии: +{st['new']} новых, {st['updated']} изменились, {st['gone']} исчезли, "
                f"всего {st['total']}" + (f", ошибки: {st['errors']}" if st["errors"] else ""))
    except ytapi.AuthExpired as e:
        sys.exit(f"ошибка входа: {e}")


if __name__ == "__main__":
    main()
