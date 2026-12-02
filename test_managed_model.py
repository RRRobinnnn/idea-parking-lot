import hashlib
import http.client
import io
import json
from pathlib import Path
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

from local_models import LocalModelError, handle
from managed_model import Artifact, ManagedModel, ManagedModelError, MODEL_NAME, download


class HTTPBody(io.BytesIO):
    def __init__(self, data, partial=False):
        super().__init__(data)
        self.status = 206 if partial else 200
        self.headers = {"Content-Range":"bytes 2-5/6"} if partial else {}

    def geturl(self):
        return "https://example.test/asset"


class ManagedModelTest(unittest.TestCase):
    def test_partial_retry_ranges_restart_and_checksum(self):
        asset = Artifact("https://example.test/asset", 6, hashlib.sha256(b"abcdef").hexdigest())
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / "asset.part"
            with patch("managed_model.urlopen", return_value=HTTPBody(b"ab")):
                with self.assertRaisesRegex(ManagedModelError,"中断"):
                    download(asset, target, lambda n: None)
            with patch("managed_model.urlopen", return_value=HTTPBody(b"cdef", partial=True)) as request:
                download(asset, target, lambda n: None)
                self.assertEqual(request.call_args.args[0].get_header("Range"), "bytes=2-")
            self.assertEqual(target.read_bytes(), b"abcdef")
            target.write_bytes(b"XY")
            with patch("managed_model.urlopen", return_value=HTTPBody(b"abcdef")):
                download(asset, target, lambda n: None)
            target.write_bytes(b"broken")
            with patch("managed_model.urlopen", side_effect=AssertionError):
                with self.assertRaisesRegex(ManagedModelError,"校验"):
                    download(asset, target, lambda n: None)
            self.assertFalse(target.exists())

    @patch("managed_model.urlopen", side_effect=AssertionError("unexpected network request"))
    def test_only_explicit_install_downloads_and_duplicate_calls_share_one_thread(self, _):
        with tempfile.TemporaryDirectory() as temp, patch("managed_model.Thread") as worker:
            model = ManagedModel(Path(temp))
            model.runtime = Artifact("https://example.test/asset", 30, "0" * 64)
            self.assertEqual(handle("managed-status", {}, model)["state"], "missing")
            self.assertEqual(handle("models", {"provider":"builtin"}, model), {"models":[]})
            self.assertFalse(model.folder.exists())
            with self.assertRaises(LocalModelError):
                handle("managed-install", {"url":"https://example.test"}, model)
            for _ in range(2):
                self.assertEqual(handle("managed-install", {}, model)["state"],"downloading")
            worker.return_value.start.assert_called_once()

    def test_builtin_results_use_existing_validation(self):
        with tempfile.TemporaryDirectory() as temp:
            model = ManagedModel(Path(temp))
            data = {"provider":"builtin", "model":MODEL_NAME, "mode":"clean", "card":{"idea":"原句"}}
            with patch.object(model, "run", return_value='{"idea":"整理稿"}'):
                self.assertEqual(handle("run", data, model), {"idea":"整理稿"})
            with patch.object(model, "run", return_value='{"idea":""}'):
                with self.assertRaises(LocalModelError):
                    handle("run", data, model)

    def test_split_accepts_only_editable_nonempty_ideas(self):
        with tempfile.TemporaryDirectory() as temp:
            model = ManagedModel(Path(temp))
            data = {"provider":"builtin", "model":MODEL_NAME, "mode":"split", "card":{"idea":"人工样例"}}
            for ideas in [[" 单条 "], ["看电影。", "Write a poem."]]:
                with self.subTest(ideas=ideas), patch.object(model, "run", return_value=json.dumps({"ideas":ideas})):
                    self.assertEqual(handle("run", data, model), {"ideas":[s.strip() for s in ideas]})
            for ideas in [None, "一条", [], [" "], ["完整", 2], ["超过上限"] * 13, ["x" * 20_001]]:
                with self.subTest(), patch.object(model, "run", return_value=json.dumps({"ideas":ideas})):
                    with self.assertRaisesRegex(LocalModelError, "原文仍可使用"):
                        handle("run", data, model)

    def test_outline_returns_markdown_for_selected_notes(self):
        with tempfile.TemporaryDirectory() as temp:
            model = ManagedModel(Path(temp))
            selection = json.dumps([{"idea":"去公园", "nextStep":"查开放时间"}, {"idea":"沿途拍照"}])
            data = {"provider":"builtin", "model":MODEL_NAME, "mode":"outline", "card":{"idea":selection}}
            markdown = "# 周末计划\n\n- 查开放时间\n- 沿途拍照"
            with patch.object(model, "run", return_value=markdown) as run:
                self.assertEqual(handle("run", data, model), {"text":markdown})
                self.assertEqual(run.call_args.args[2]["idea"], selection)

    def test_install_endpoint_requires_a_signed_in_local_owner_and_fixed_inputs(self):
        from server import make_server
        with tempfile.TemporaryDirectory() as temp, make_server("127.0.0.1", 0, Path(temp)) as server:
            Thread(target=server.serve_forever, kwargs={"poll_interval":0.01}, daemon=True).start()
            self.addCleanup(server.shutdown)
            origin = f"http://127.0.0.1:{server.server_port}"
            def post(route, data, **headers):
                conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=10)
                try:
                    conn.request("POST", route, json.dumps(data), {"Content-Type":"application/json","Origin":origin, **headers})
                    response = conn.getresponse()
                    return response.status, json.loads(response.read()), response.getheader("Set-Cookie")
                finally:
                    conn.close()
            install = "/api/local-ai/managed-install"
            with patch("managed_model.urlopen", side_effect=AssertionError("unexpected download")):
                self.assertEqual(post(install,{})[0],401)
                code, account, cookie = post("/api/register", {"email":"model@example.test","password":"local-test-password"})
                self.assertEqual(code,201)
                headers = {"Cookie":cookie.split(";")[0], "X-Parking-User":str(account["user"]["id"]),
                           "X-Parking-Account":account["user"]["accountKey"]}
                self.assertEqual(post(install, {}, **{**headers,"Origin":"https://elsewhere.test"})[0],403)
                self.assertEqual(post(install, {"url":"https://elsewhere.test"}, **headers)[0],422)
                status = post("/api/local-ai/managed-status", {}, **headers)
                self.assertEqual((status[0],status[1]["state"]),(200,"missing"))
                self.assertEqual(post("/api/local-ai/models", {"provider":"builtin"}, **headers)[1],{"models":[]})
                self.assertFalse(server.managed_model.folder.exists())


if __name__ == "__main__":
    unittest.main()
