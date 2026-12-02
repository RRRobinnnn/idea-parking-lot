from contextlib import closing
import http.client
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import Mock, patch

from server import Handler, Problem, ROOT, claim_legacy, digest, initialize, make_server, open_db


class IdeaServerTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.data_dir = Path(temp.name)
        self.server = make_server("127.0.0.1", 0, self.data_dir)
        Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def call(self, method, path, data=None, cookie="", **extra):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        headers = {"Content-Type": "application/json", "Cookie": cookie, **extra}
        try:
            conn.request(method, path, json.dumps(data) if data is not None else None, headers)
            response = conn.getresponse()
            body = response.read()
            if response.getheader("Content-Type").startswith("application/json"):
                body = json.loads(body)
            return response.status, body, response.getheader("Set-Cookie") or ""
        finally:
            conn.close()

    def signup(self, email="a@example.test"):
        data = {"email": email, "password": "临时测试长密码-example"}
        status, session, header = self.call("POST", "/api/register", data)
        self.assertEqual(status, 201, session)
        return session["user"], header.split(";")[0], data

    def test_signup_login_logout_and_csrf(self):
        self.assertEqual(self.call("GET", "/api/session")[1], {"authorized": False, "user": None})
        self.assertEqual(self.call("GET", "/api/ideas")[0], 401)
        self.assertEqual(self.call("GET", "/api/session", Host="evil.test")[0], 403)
        user, cookie, credentials = self.signup()
        self.assertEqual(self.call("GET", "/api/ideas", cookie=cookie)[1], {"ideas": []})
        self.assertEqual(self.call("GET", "/api/session", cookie=cookie)[1]["user"], user)
        self.assertEqual(self.call("POST", "/api/login", credentials, Origin="https://other.example")[0], 403)
        self.assertEqual(self.call("POST", "/api/login", {**credentials, "password": "wrong-password"})[0], 401)
        self.assertEqual(self.call("POST", "/api/register", credentials)[0], 409)
        status, _, header = self.call("POST", "/api/login", credentials, cookie)
        self.assertEqual(status, 200)
        new_cookie = header.split(";")[0]
        self.assertNotEqual(cookie, new_cookie)
        self.assertEqual(self.call("GET", "/api/ideas", cookie=cookie)[0], 401)
        self.assertEqual(self.call("POST", "/api/logout", {}, new_cookie)[0], 200)
        self.assertEqual(self.call("GET", "/api/ideas", cookie=new_cookie)[0], 401)
        with closing(open_db(self.server.db_path)) as db:
            row = db.execute("SELECT * FROM users").fetchone()
            self.assertNotEqual(row["verifier"], credentials["password"])
            self.assertEqual(len(row["salt"]), 32)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0], 0)

    def test_tenants_retry_original_review_and_conflict(self):
        a, cookie_a, _ = self.signup()
        b, cookie_b, _ = self.signup("b@example.test")
        draft = {"idea": "  地铁灵感  ", "tags": [" 田野 ", "田野"], "requestId": "same"}
        status, saved, _ = self.call("POST", "/api/ideas", draft, cookie_a)
        self.assertEqual(status, 201)
        self.assertEqual(saved["requestId"], draft["requestId"])
        self.assertEqual((saved["original"], saved["idea"], saved["tags"]), ("  地铁灵感  ", "地铁灵感", ["田野"]))
        self.assertEqual(self.call("POST", "/api/ideas", draft, cookie_a)[:2], (200, saved))
        self.assertEqual(self.call("POST", "/api/ideas", {**draft, "idea": "B"}, cookie_b)[0], 201)
        self.assertEqual([r["idea"] for r in self.call("GET", "/api/ideas", cookie=cookie_b)[1]["ideas"]], ["B"])
        path = f"/api/ideas/{saved['id']}"
        self.assertEqual(self.call("PATCH", path, {"version": 1, "idea": "wrong"}, cookie_b)[0], 404)
        self.assertEqual(self.call("POST", "/api/ideas", draft, cookie_a, **{"X-Parking-User": str(b["id"])})[0], 403)
        self.assertEqual(self.call("PATCH", path, {"version": 1, "original": "新原文"}, cookie_a)[0], 400)
        data = {"version": 1, "idea": "整理", "reviewedAt": True, "status": "active", "notes": "讨论记录", "archived": True}
        status, edited, _ = self.call("PATCH", path, data, cookie_a, **{"X-Parking-User": str(a["id"])})
        self.assertEqual((status, edited["version"], edited["status"], edited["original"]), (200, 2, "active", draft["idea"]))
        self.assertTrue(edited["reviewedAt"].endswith("Z"))
        status, conflict, _ = self.call("PATCH", path, data, cookie_a)
        self.assertEqual((status, conflict["current"]), (409, edited))
        self.assertEqual(self.call("PATCH", path, {"version": 2, "status": "invalid"}, cookie_a)[0], 400)
        initialize(self.data_dir)
        self.assertEqual(self.call("GET", "/api/ideas", cookie=cookie_a)[1]["ideas"], [edited])

    def test_deleted_record_keeps_original_and_archive_with_version_and_owner_checks(self):
        _, owner, _ = self.signup()
        _, other, _ = self.signup("other@example.test")
        draft = {"idea": "已整理", "original": "草稿原文", "source": "一本书", "nextStep": "访谈",
                 "archived": True, "status": "active", "tags": ["读书"], "notes": "笔记", "requestId": "once"}
        _, before, _ = self.call("POST", "/api/ideas", draft, owner)
        uri = f"/api/ideas/{before['id']}"
        self.assertIs(before["deleted"], False)
        change = {"version": before["version"], "deleted": True}
        self.assertEqual(self.call("PATCH", uri, change, other)[0], 404)
        self.assertEqual(self.call("PATCH", uri, {**change, "deleted": 1}, owner)[0], 400)
        status, trashed, _ = self.call("PATCH", uri, change, owner)
        self.assertEqual(status, 200)
        self.assertIs(trashed["deleted"], True)
        self.assertEqual(self.call("PATCH", uri, change, owner)[0], 409)
        self.assertEqual(self.call("GET", "/api/ideas", cookie=owner)[1]["ideas"], [trashed])
        self.assertEqual(self.call("GET", "/api/ideas", cookie=other)[1]["ideas"], [])
        self.assertEqual(self.call("POST", "/api/ideas", draft, owner)[:2], (200, trashed))
        status, restored, _ = self.call("PATCH", uri, {"version": trashed["version"], "deleted": False}, owner)
        self.assertEqual(status, 200)
        self.assertEqual(restored, {**before, "version": before["version"] + 2, "updatedAt": restored["updatedAt"]})

    def test_v2_upgrade_preserves_archive_and_creates_one_backup(self):
        folder = self.data_dir / "v2"
        folder.mkdir()
        path = folder / "ideas.sqlite3"
        with closing(open_db(path)) as db, db:
            db.executescript((ROOT / "cloud/schema.sql").read_text(encoding="utf-8"))
            db.execute("INSERT INTO ideas(idea,original,archived,version) VALUES('旧记录','旧原文',1,7)")
            db.execute("PRAGMA user_version=2")
        initialize(folder)
        initialize(folder)
        with closing(open_db(path)) as upgraded:
            self.assertEqual(upgraded.execute("PRAGMA user_version").fetchone()[0], 3)
            self.assertEqual(tuple(upgraded.execute("SELECT idea,original,archived,version,deleted FROM ideas").fetchone()),
                             ("旧记录", "旧原文", 1, 7, 0))
        backup, = folder.glob("ideas-before-trash-*.sqlite3")
        with closing(open_db(backup)) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 2)
            self.assertEqual(db.execute("SELECT original FROM ideas").fetchone()[0], "旧原文")

    def test_production_origin_and_expiry(self):
        with patch.object(self.server, "origin", "https://parking.example"), patch.object(self.server, "cookie_name", "__Host-parking_session"):
            headers = {"Host": "parking.example", "Origin": "https://parking.example"}
            status, _, cookie = self.call("POST", "/api/register", {"email":"tls@example.test","password":"long-password"}, **headers)
            self.assertEqual(status, 201)
            self.assertIn("; Secure", cookie)
            self.assertIn("HttpOnly", cookie)
            self.assertTrue(cookie.startswith("__Host-"))
            self.assertEqual(self.call("GET", "/api/session", **{"Host":"other.test","X-Forwarded-Host":"parking.example"})[0], 403)
            cookie = cookie.split(";")[0]
            with closing(open_db(self.server.db_path)) as db, db:
                self.assertEqual(db.execute("SELECT tokenHash FROM sessions").fetchone()[0], digest(cookie.split("=")[1]))
                db.execute("UPDATE sessions SET expires=0")
            self.assertFalse(self.call("GET", "/api/session", cookie=cookie, **headers)[1]["authorized"])

    def test_limits_and_private_paths(self):
        with closing(open_db(self.server.db_path)) as db, db:
            db.execute("INSERT INTO auth_limits VALUES (?,2147483647,12)", ("login-email-"+digest("a@example.test"),))
        self.assertEqual(self.call("POST", "/api/login", {"email":"a@example.test","password":"long-password"})[0], 429)
        for path in ("/.data/ideas.sqlite3", "/seed.json", "/../server.py"):
            self.assertEqual(self.call("GET", path)[0], 404)

    def test_account_key_across_databases(self):
        first, cookie, _ = self.signup()
        self.assertRegex(first["accountKey"], r"^[0-9a-f]{32}$")
        headers = {"X-Parking-User": str(first["id"]), "X-Parking-Account": first["accountKey"]}
        second_path = initialize(self.data_dir / "second")
        with patch.object(self.server, "db_path", second_path):
            second, other_cookie, data = self.signup()
            self.assertEqual((first["id"], first["email"]), (second["id"], second["email"]))
            self.assertNotEqual(first["accountKey"], second["accountKey"])
            self.assertEqual(self.call("POST", "/api/ideas", {"idea":"private draft"}, other_cookie, **headers)[0], 403)
            self.assertEqual(self.call("GET", "/api/ideas", cookie=other_cookie)[1]["ideas"], [])
            self.assertEqual(self.call("POST", "/api/login", data)[1]["user"], second)
        self.assertEqual(self.call("GET", "/api/session", cookie=cookie, **headers)[1]["user"], first)

    def test_current_accounts_gain_stable_keys(self):
        folder = self.data_dir / "old-accounts"
        folder.mkdir()
        path = folder / "ideas.sqlite3"
        schema = (ROOT / "cloud/schema.sql").read_text().replace(" accountKey TEXT NOT NULL UNIQUE,", "")
        with closing(open_db(path)) as db, db:
            db.executescript(schema)
            db.executemany("INSERT INTO users (email,salt,verifier,rounds) VALUES(?,?,?,600000)",
                           [(f"{i}@example.test", "00"*16, "00"*32) for i in (1,2)])
            db.execute("INSERT INTO ideas(ownerId,idea,original) VALUES(1,'private','original')")
            db.execute("PRAGMA user_version=1")
        initialize(folder)
        with closing(open_db(path)) as db:
            keys = [r[0] for r in db.execute("SELECT accountKey FROM users ORDER BY id")]
            self.assertEqual(len(set(keys)), 2)
            for key in keys:
                self.assertRegex(key, r"^[a-f0-9]{32}$")
            self.assertEqual(db.execute("SELECT ownerId FROM ideas").fetchone()[0], 1)
        initialize(folder)
        with closing(open_db(path)) as db:
            self.assertEqual(keys, [r[0] for r in db.execute("SELECT accountKey FROM users ORDER BY id")])
        backup, = folder.glob("ideas-before-account-key-*.sqlite3")
        with closing(open_db(backup)) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 1)

    def test_local_model_routes_require_local_origin_session_and_identity(self):
        user, cookie, _ = self.signup()
        origin = f"http://127.0.0.1:{self.server.server_port}"
        headers = {"Origin": origin, "X-Parking-User": str(user["id"]), "X-Parking-Account": user["accountKey"]}
        fake = Mock()
        with patch.dict(sys.modules, {"local_models": fake}):
            for action in ("models", "run", "transcribe"):
                fake.handle.return_value = {"models":["test"]} if action == "models" else {"text":"local only"}
                result = self.call("POST", "/api/local-ai/"+action, {"sample":"本机"}, cookie, **headers)
                self.assertEqual(result[:2], (200, fake.handle.return_value))
                fake.handle.assert_called_with(action, {"sample":"本机"})
            path = "/api/local-ai/run"
            self.assertEqual(self.call("POST", path, {}, Origin=origin)[0], 401)
            self.assertEqual(self.call("POST", path, {}, cookie, Origin=origin)[0], 403)
            self.assertEqual(self.call("POST", path, {}, cookie, **{**headers, "X-Parking-Account":"0"*32})[0], 403)
            self.assertEqual(self.call("POST", path, {}, cookie, **{**headers, "Origin":"https://other.test"})[0], 403)
            self.assertEqual(self.call("POST", path, {}, cookie, **{k:v for k,v in headers.items() if k != "Origin"})[0], 403)
            lan = f"192.168.1.10:{self.server.server_port}"
            self.assertEqual(self.call("POST", path, {}, cookie, **{**headers,"Host":lan,"Origin":"http://"+lan})[0], 404)
            setup = Handler.setup
            def remote_peer(handler):
                setup(handler)
                handler.client_address = ("192.168.1.10", handler.client_address[1])
            with patch.object(Handler, "setup", remote_peer):
                self.assertEqual(self.call("POST", path, {}, cookie, **headers)[0], 404)
            with patch.object(self.server, "origin", "https://parking.example"):
                self.assertEqual(self.call("POST", path, {}, cookie, **{**headers,"Host":"parking.example","Origin":"https://parking.example"})[0], 404)
            self.assertEqual(self.call("POST", path, {}, cookie, **{**headers, "Content-Length": "1000001"})[0], 413)
            large = {"audio": "a" * 1000001}
            self.assertEqual(self.call("POST", "/api/local-ai/transcribe", large, cookie, **headers)[0], 200)
            self.assertEqual(self.call("POST", "/api/local-ai/transcribe", {}, cookie, **{**headers,"Content-Length": str(6*1024*1024+1)})[0], 413)
            fake.handle.side_effect = OSError("synthetic-private-path")
            status, body, _ = self.call("POST", path, {}, cookie, **headers)
            self.assertEqual(status, 503)
            self.assertNotIn("synthetic-private-path", json.dumps(body))
            public_error = type("WebTranscriptionError", (ValueError,), {"__module__":"web_transcribe","status":422})
            fake.handle.side_effect = public_error("录音时长超出限制。")
            response = self.call("POST", "/api/local-ai/transcribe", {}, cookie, **headers)
            self.assertEqual(response[:2], (422, {"error":"录音时长超出限制。"}))

    def test_legacy_backup_unowned_and_claim(self):
        folder = self.data_dir / "legacy"
        folder.mkdir()
        path = folder / "ideas.sqlite3"
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript("""CREATE TABLE settings(name TEXT PRIMARY KEY,value TEXT);
                INSERT INTO settings VALUES('pair_key','retired');
                CREATE TABLE requests(requestId TEXT PRIMARY KEY,ideaId INTEGER);
                INSERT INTO requests VALUES('old-request',42);
                CREATE TABLE ideas(id INTEGER PRIMARY KEY,idea TEXT,source TEXT,nextStep TEXT,archived INTEGER,version INTEGER,createdAt TEXT,updatedAt TEXT);
                INSERT INTO ideas VALUES(42,'旧记录','fieldwork','',0,2,NULL,NULL);""")
        attempt = subprocess.run([sys.executable, "-B", str(ROOT / "server.py"), "--data-dir", str(folder),
                                  "--claim-legacy", "a@example.test", "--password-stdin"],
                                 input="long-test-password\n", text=True, capture_output=True)
        self.assertEqual(attempt.returncode, 1)
        self.assertIn("正常启动", attempt.stderr)
        with closing(open_db(path)) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 0)
        self.assertEqual(list(folder.glob("ideas-before-*.sqlite3")), [])
        initialize(folder)
        initialize(folder)
        backups = list(folder.glob("ideas-before-accounts-*.sqlite3"))
        self.assertEqual(len(backups), 1)
        with closing(open_db(backups[0])) as backup:
            self.assertEqual(backup.execute("SELECT requestId FROM requests").fetchone()[0], "old-request")
            self.assertEqual(backup.execute("SELECT idea FROM ideas").fetchone()[0], "旧记录")
        with patch.object(self.server, "db_path", path):
            _, cookie, credentials = self.signup()
            self.assertEqual(self.call("GET", "/api/ideas", cookie=cookie)[1]["ideas"], [])
            with self.assertRaises(Problem):
                claim_legacy(path, credentials["email"], "wrong-password")
            self.assertEqual(claim_legacy(path, **credentials), 1)
            self.assertEqual(claim_legacy(path, **credentials), 0)
            record = self.call("GET", "/api/ideas", cookie=cookie)[1]["ideas"][0]
            self.assertEqual((record["original"], record["version"], record["id"]), ("旧记录", 2, 42))
            self.assertEqual(self.call("POST", "/api/ideas", {"idea":"retry","requestId":"old-request"}, cookie)[:2], (200, record))


if __name__ == "__main__":
    unittest.main()
