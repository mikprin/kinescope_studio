#!/usr/bin/env python3
"""Публикует пост в Telegram-канал от имени бота.

Текст поста — файл в формате Telegram HTML (<b>, <i>, <a href>, переносы строк).
Первая ссылка в тексте даёт превью (для YouTube — обложка ролика).

    python3 tools/publish/telegram.py POST.html --dry-run   # проверить доступ и показать текст
    python3 tools/publish/telegram.py POST.html             # опубликовать
    python3 tools/publish/telegram.py POST.html --silent    # без звука уведомления
    python3 tools/publish/telegram.py --delete 42           # удалить пост по message_id

Токен и канал — в .env: TELEGRAM_BOT_TOKEN, TELEGRAM_CHANNEL (например @ee_craft).
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load_env() -> None:
    env = ROOT / ".env"
    if not env.exists():
        return
    for line in env.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def call(method: str, **params) -> dict:
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    data = urllib.parse.urlencode(params).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/{method}", data=data)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            res = json.load(r)
    except urllib.error.HTTPError as e:
        res = json.load(e)
    if not res.get("ok"):
        sys.exit(f"Telegram {method}: {res.get('description')}")
    return res["result"]


def check_access(channel: str) -> None:
    me = call("getMe")
    member = call("getChatMember", chat_id=channel, user_id=me["id"])
    if member.get("status") != "administrator" or not member.get("can_post_messages"):
        sys.exit(f"@{me['username']} не может публиковать в {channel}: {member.get('status')}")
    print(f"✓ @{me['username']} → {channel}: можно публиковать")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("post", nargs="?", type=Path, help="файл с текстом поста (Telegram HTML)")
    ap.add_argument("--dry-run", action="store_true", help="не публиковать, только проверить")
    ap.add_argument("--silent", action="store_true", help="без звука уведомления")
    ap.add_argument("--no-preview", action="store_true", help="без превью ссылки")
    ap.add_argument("--delete", type=int, metavar="MESSAGE_ID", help="удалить пост")
    a = ap.parse_args()

    load_env()
    channel = os.environ.get("TELEGRAM_CHANNEL", "@ee_craft")

    if a.delete:
        call("deleteMessage", chat_id=channel, message_id=a.delete)
        print(f"✓ удалён пост {a.delete} в {channel}")
        return
    if not a.post:
        ap.error("нужен файл поста")

    text = a.post.read_text().strip()
    check_access(channel)
    if a.dry_run:
        print("--- текст поста ---\n" + text)
        return

    msg = call(
        "sendMessage", chat_id=channel, text=text, parse_mode="HTML",
        disable_notification=str(a.silent).lower(),
        link_preview_options=json.dumps({"is_disabled": a.no_preview, "prefer_large_media": True}),
    )
    url = f"https://t.me/{channel.lstrip('@')}/{msg['message_id']}"
    print(f"✓ опубликовано: {url} (message_id={msg['message_id']})")


if __name__ == "__main__":
    main()
