"""Минимальный клиент YouTube Data API v3 и Analytics API v2 на стандартной библиотеке.

google-api-python-client не используется: установка через uv на этой машине виснет,
а REST хватает. Сеть до googleapis здесь работает только по IPv4, поэтому
getaddrinfo принудительно ограничен AF_INET.

Секреты (docs/standards/SECRETS.md):
  secrets/youtube/token.json        OAuth refresh token (создаёт `--login`)
  secrets/youtube/client_secret*.json  OAuth-клиент Desktop app
  secrets/youtube/api_key.json      {"api_key": ...} — для комментариев
                                    (с OAuth-скоупом youtube.readonly commentThreads даёт 403)
"""

from __future__ import annotations

import base64
import datetime as dt
import glob
import hashlib
import http.server
import json
import os
import secrets as pysecrets
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SECRETS = ROOT / "secrets" / "youtube"
TOKEN = SECRETS / "token.json"
SCOPES = [
    "https://www.googleapis.com/auth/yt-analytics.readonly",
    "https://www.googleapis.com/auth/youtube.readonly",
]

_orig_getaddrinfo = socket.getaddrinfo


def _ipv4_only(host, port, family=0, *args, **kwargs):
    return _orig_getaddrinfo(host, port, socket.AF_INET, *args, **kwargs)


socket.getaddrinfo = _ipv4_only


class AuthExpired(RuntimeError):
    pass


def _client() -> dict:
    files = glob.glob(str(SECRETS / "client_secret*.json"))
    if not files:
        raise SystemExit(f"нет OAuth-клиента в {SECRETS}/client_secret*.json")
    return json.loads(Path(files[0]).read_text())["installed"]


def _post_form(url: str, data: dict) -> dict:
    req = urllib.request.Request(url, data=urllib.parse.urlencode(data).encode(), method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        if "invalid_grant" in body:
            raise AuthExpired(
                "refresh token отозван или истёк (приложение в статусе Testing живёт 7 дней). "
                "Запусти: python3 tools/analytics/fetch.py --login"
            ) from None
        raise RuntimeError(f"{url}: HTTP {e.code}: {body[:300]}") from None


def _save_token(tok: dict) -> None:
    SECRETS.mkdir(parents=True, exist_ok=True)
    TOKEN.write_text(json.dumps(tok, indent=2))
    os.chmod(TOKEN, 0o600)


def login() -> None:
    """Вход через loopback с PKCE: печатает ссылку, ждёт редиректа на 127.0.0.1."""
    c = _client()
    verifier = pysecrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = pysecrets.token_urlsafe(16)
    got: dict = {}

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            got.update({k: v[0] for k, v in q.items()})
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write("Готово, окно можно закрыть.".encode())

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    redirect = f"http://127.0.0.1:{srv.server_port}"
    url = c["auth_uri"] + "?" + urllib.parse.urlencode({
        "client_id": c["client_id"], "redirect_uri": redirect, "response_type": "code",
        "scope": " ".join(SCOPES), "access_type": "offline", "prompt": "consent",
        "code_challenge": challenge, "code_challenge_method": "S256", "state": state,
    })
    print("Открой ссылку и войди аккаунтом владельца канала:\n\n" + url + "\n", flush=True)
    t = threading.Thread(target=srv.handle_request)
    t.start()
    t.join(timeout=600)
    srv.server_close()
    if got.get("state") != state or "code" not in got:
        raise SystemExit(f"вход не завершён: {got.get('error', 'нет кода')}")
    r = _post_form(c["token_uri"], {
        "code": got["code"], "client_id": c["client_id"], "client_secret": c["client_secret"],
        "redirect_uri": redirect, "grant_type": "authorization_code", "code_verifier": verifier,
    })
    _save_token({
        "refresh_token": r["refresh_token"], "token": r["access_token"],
        "expiry": (dt.datetime.now(dt.timezone.utc) + dt.timedelta(seconds=r["expires_in"])).isoformat(),
        "obtained": dt.datetime.now(dt.timezone.utc).isoformat(),
        "token_uri": c["token_uri"], "scopes": SCOPES,
    })
    print(f"токен сохранён в {TOKEN.relative_to(ROOT)}")


class Api:
    def __init__(self) -> None:
        if not TOKEN.exists():
            raise AuthExpired("нет secrets/youtube/token.json. Запусти: python3 tools/analytics/fetch.py --login")
        self.tok = json.loads(TOKEN.read_text())
        self.key = json.loads((SECRETS / "api_key.json").read_text())["api_key"]
        self._lock = threading.Lock()
        self._access = None
        self._access_until = 0.0

    def access_token(self) -> str:
        with self._lock:
            if self._access and time.time() < self._access_until - 60:
                return self._access
            c = _client()
            r = _post_form(c["token_uri"], {
                "refresh_token": self.tok["refresh_token"], "client_id": c["client_id"],
                "client_secret": c["client_secret"], "grant_type": "refresh_token",
            })
            self._access = r["access_token"]
            self._access_until = time.time() + r["expires_in"]
            return self._access

    def _get(self, url: str, params: dict, oauth: bool) -> dict:
        params = {k: v for k, v in params.items() if v is not None}
        headers = {}
        if oauth:
            headers["Authorization"] = "Bearer " + self.access_token()
        else:
            params["key"] = self.key
        full = url + "?" + urllib.parse.urlencode(params)
        for attempt in range(4):
            try:
                with urllib.request.urlopen(urllib.request.Request(full, headers=headers), timeout=120) as r:
                    return json.loads(r.read())
            except urllib.error.HTTPError as e:
                body = e.read().decode(errors="replace")
                if e.code >= 500 and attempt < 3:
                    time.sleep(2 * (attempt + 1))
                    continue
                raise RuntimeError(f"HTTP {e.code}: {body[:400]}") from None
            except (urllib.error.URLError, TimeoutError, socket.timeout):
                if attempt == 3:
                    raise
                time.sleep(2 * (attempt + 1))
        raise RuntimeError("unreachable")

    # --- Data API v3 -------------------------------------------------------
    def data(self, path: str, oauth: bool = True, **params) -> dict:
        return self._get("https://www.googleapis.com/youtube/v3/" + path, params, oauth)

    # --- Analytics API v2 --------------------------------------------------
    def report(self, start: str, end: str, metrics: str, dimensions: str | None = None,
               filters: str | None = None, sort: str | None = None, max_results: int | None = None) -> list[dict]:
        r = self._get("https://youtubeanalytics.googleapis.com/v2/reports", {
            "ids": "channel==MINE", "startDate": start, "endDate": end, "metrics": metrics,
            "dimensions": dimensions, "filters": filters, "sort": sort, "maxResults": max_results,
        }, oauth=True)
        names = [h["name"] for h in r.get("columnHeaders", [])]
        return [dict(zip(names, row)) for row in r.get("rows", []) or []]
