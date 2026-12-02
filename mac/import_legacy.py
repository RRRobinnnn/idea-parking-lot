"""Copy this Mac's original single-user collection into its owner's online account."""

from contextlib import closing
from getpass import getpass
from hashlib import sha256
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
import sqlite3
import sys
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, HTTPCookieProcessor, HTTPRedirectHandler, Request


SITE = "https://idea-parking-journal.vastolive25.chatgpt.site"
DATA = Path(__file__).resolve().parents[1] / ".data"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def legacy_records(directory):
    candidates = [directory / "ideas.sqlite3", *sorted(directory.glob("ideas-before-accounts-*.sqlite3"), reverse=True)]
    for path in candidates:
        if not path.is_file():
            continue
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {"ideas", "requests", "settings"}.issubset(tables) or "users" in tables:
                continue
            key = db.execute("SELECT value FROM settings WHERE name='pair_key'").fetchone()
            if not key:
                continue
            fingerprint = sha256(("legacy:" + key[0]).encode()).hexdigest()
            rows = []
            for ident, idea, source, step, archived in db.execute(
                    "SELECT id,idea,source,nextStep,archived FROM ideas ORDER BY id"):
                rows.append({"requestId": f"legacy-{fingerprint[:24]}-{ident}", "idea": idea,
                             "original": idea, "source": source, "nextStep": step, "archived": bool(archived)})
            return fingerprint, rows
    raise ValueError("没有找到本机的旧版单人数据库或升级备份。")


def migrate(directory, site=SITE):
    fingerprint, rows = legacy_records(directory)
    if not rows:
        print("旧库没有灵感。")
        return
    print(f"找到 {len(rows)} 条旧灵感。目的站点为 {site}。请先在该站点注册你的私人账号。")
    email = input("目的账号的邮箱：").strip().lower()
    password = getpass("该账号密码（输入时隐藏）：")
    client = build_opener(NoRedirect(), HTTPCookieProcessor(CookieJar()))

    def post(path, body, owner=None):
        headers = {"Content-Type": "application/json", "Origin": site}
        if owner is not None:
            headers["X-Parking-User"] = str(owner)
        request = Request(site + path, data=json.dumps(body).encode(), headers=headers, method="POST")
        with client.open(request, timeout=30) as response:
            if response.headers.get_content_type() != "application/json":
                raise ValueError("该网址未返回应用数据，请确认已打开线上站点。")
            return json.load(response)

    account = post("/api/login", {"email": email, "password": password})["user"]
    try:
        if account["email"] != email:
            raise ValueError("登录返回的账号与目的邮箱不一致。")
        print(f"即将把 {len(rows)} 条记录复制到 {email}，本机原件仍可使用。")
        if input("请再次输入目的邮箱确认：").strip().lower() != email:
            print("已取消。")
            return
        receipt = directory / ("cloud-import-" + fingerprint[:24] + ".json")
        target = {"site": site, "id": account["id"], "email": email}
        try:
            with receipt.open("x", encoding="utf-8") as output:
                json.dump(target, output)
        except FileExistsError:
            if json.loads(receipt.read_text()) != target:
                raise ValueError("这份旧库已绑定其他目的账号，请核对邮箱。")
        for row in rows:
            post("/api/ideas", row, account["id"])
        print(f"已确认 {len(rows)} 条灵感进入该私人账号。重复运行不会重复导入。")
    finally:
        try:
            post("/api/logout", {}, account["id"])
        except (HTTPError, URLError, ValueError, TimeoutError):
            pass


if __name__ == "__main__":
    os.umask(0o077)
    try:
        migrate(DATA)
    except HTTPError as error:
        sys.exit(f"服务器返回 HTTP {error.code}。请核对邮箱密码和网络，再用同一账号重试。")
    except (ValueError, KeyError, OSError, sqlite3.Error) as error:
        sys.exit(str(error))
