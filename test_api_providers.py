import json
from threading import Event, Thread
import time
import unittest
from unittest.mock import Mock, patch

import test_server
from api_providers import CloudConnections
from local_models import LocalModelError


class CloudTest(unittest.TestCase):
    call = test_server.IdeaServerTest.call
    signup = test_server.IdeaServerTest.signup

    def setUp(self):
        test_server.IdeaServerTest.setUp(self)
        self.https = self.enterContext(patch("api_providers.http.client.HTTPSConnection"))
        self.ids = {}
        self.user, self.cookie, self.login = self.signup()
        self.headers = {"Origin": f"http://127.0.0.1:{self.server.server_port}",
                        "X-Parking-User": str(self.user["id"]), "X-Parking-Account": self.user["accountKey"]}

    def response(self, payload, status=200):
        response = Mock(status=status)
        response.read.return_value = json.dumps(payload).encode()
        self.https.return_value.getresponse.return_value = response
        return response

    def post(self, action, provider="openai", cookie=None, **fields):
        return self.call("POST", "/api/local-ai/" + action, {"provider": provider, **fields},
                         self.cookie if cookie is None else cookie, **self.headers)[:2]

    def connect(self, provider="openai"):
        model = "gpt-6.3-astra" if provider == "openai" else "deepseek-flash"
        self.response({"data": [{"id": model}, {"id": "speech-only"}]})
        code, result = self.post("cloud-connect", provider, apiKey="synthetic-" + provider)
        self.assertEqual(code, 200)
        self.ids[provider] = result["connectionId"]
        self.assertRegex(self.ids[provider], r"^[0-9a-f]{32}$")
        self.assertEqual(result, {"configured": True, "models": [model], "connectionId": self.ids[provider]})
        self.assertEqual(self.post("cloud-status", provider), (200, result))
        host, path = ("api.openai.com", "/v1/models") if provider == "openai" else ("api.deepseek.com", "/models")
        self.assertEqual(self.https.call_args.args, (host,))
        query = self.https.return_value.request.call_args
        self.assertEqual(query.args, ("GET", path))
        self.assertNotIn("body", query.kwargs)
        return model

    def test_two_services_requests_and_validation(self):
        models = {name: self.connect(name) for name in ("openai", "deepseek")}
        for provider, model in models.items():
            for mode, result in (("split", {"ideas": ["第一条", "第二条"]}),
                                 ("card", {"idea": "原文", "source": "", "nextStep": ""}),
                                 ("clean", {"idea": "清理原句。"}), ("outline", {"text": "# 主题\n- 原话"})):
                content = result.get("text", json.dumps(result))
                self.response({"choices": [{"message": {"content": content}, "finish_reason": "stop"}]})
                data = {"idea": "正文", "source": "来源", "nextStep": "", "hidden": "不应上传"}
                self.assertEqual(self.post("run", provider, mode=mode, card=data, model=model,
                                           connectionId=self.ids[provider]), (200, result))
                call = self.https.return_value.request.call_args
                self.assertEqual(call.args, ("POST", ("/v1" if provider == "openai" else "") + "/chat/completions"))
                self.assertEqual(call.kwargs["headers"]["Authorization"], "Bearer synthetic-" + provider)
                payload = json.loads(call.kwargs["body"])
                self.assertNotIn("synthetic-", str(payload))
                self.assertNotIn(self.ids[provider], str(payload))
                self.assertEqual(json.loads(payload["messages"][1]["content"]), {k: data[k] for k in ("idea", "source", "nextStep")})
                self.assertEqual(payload.get("response_format"), None if mode == "outline" else {"type": "json_object"})
                if provider == "openai":
                    self.assertIs(payload["store"], False)
                    self.assertNotIn("temperature", payload)
                else:
                    self.assertEqual(payload["thinking"], {"type": "disabled"})

        self.https.reset_mock()
        for mode, model, idea in (("unknown", models["openai"], "text"), ("clean", "bad", "text"),
                                  ("split", models["openai"], ""), ("clean", models["openai"], "文" * 20001)):
            self.assertEqual(self.post("run", model=model, mode=mode, card={"idea": idea},
                                       connectionId=self.ids["openai"])[0], 422)
        self.assertEqual(self.post("cloud-status", "deepseek")[1]["models"], ["deepseek-flash"])
        self.assertEqual(self.post("cloud-disconnect", "openai")[1]["configured"], False)
        self.assertEqual(self.post("cloud-status", "deepseek")[1]["configured"], True)
        self.https.assert_not_called()
        self.assertNotIn(b"synthetic-", self.server.db_path.read_bytes())

    def test_same_model_key_rotation_invalidates_prior_consent(self):
        model = self.connect()
        first = self.ids["openai"]
        self.assertEqual(self.post("cloud-connect")[1]["connectionId"], first)
        self.assertEqual(self.post("cloud-connect", apiKey="synthetic-openai")[1]["connectionId"], first)
        second = self.post("cloud-connect", apiKey="synthetic-second")[1]["connectionId"]
        self.assertNotEqual(first, second)
        data = {"mode": "outline", "model": model, "card": {"idea": "第一条"}}
        self.https.reset_mock()
        for stale in ({}, {"connectionId": first}, {"connectionId": None}, {"connectionId": []}):
            code, error = self.post("run", **data, **stale)
            self.assertEqual(code, 422)
            self.assertIn("重新确认", str(error))
        self.https.assert_not_called()
        self.response({"choices": [{"message": {"content": "# 新提纲"}}]})
        self.assertEqual(self.post("run", **data, connectionId=second), (200, {"text": "# 新提纲"}))
        self.assertEqual(self.https.return_value.request.call_args.kwargs["headers"]["Authorization"],
                         "Bearer synthetic-second")
        self.assertEqual(self.post("cloud-disconnect"), (200, {"configured": False, "models": []}))
        self.connect()
        self.assertNotIn(self.ids["openai"], (first, second))
        self.https.reset_mock()
        self.assertEqual(self.post("run", **data, connectionId=first)[0], 422)
        self.https.assert_not_called()

    def test_keys_are_session_scoped_and_revoked(self):
        self.connect()
        status, _, header = self.call("POST", "/api/login", self.login)
        self.assertEqual(status, 200)
        other = header.split(";")[0]
        self.assertFalse(self.post("cloud-status", cookie=other)[1]["configured"])
        self.assertTrue(self.post("cloud-status")[1]["configured"])
        self.assertEqual(self.call("POST", "/api/login", self.login, self.cookie)[0], 200)
        self.assertFalse(self.server.cloud._entries)
        self.cookie = other
        self.connect()
        self.assertEqual(self.call("POST", "/api/logout", {}, self.cookie)[0], 200)
        self.assertFalse(self.server.cloud._entries)

    def test_origin_session_identity_and_body_guards(self):
        path = "/api/local-ai/cloud-connect"
        data = {"provider":"openai", "apiKey":"synthetic-secret"}
        for headers in ({"Origin":"https://other.test"}, {"X-Parking-Account":"other"}):
            self.assertEqual(self.call("POST", path, data, self.cookie, **{**self.headers, **headers})[0], 403)
        self.assertEqual(self.call("POST", path, data, Origin=self.headers["Origin"])[0], 401)
        self.assertEqual(self.call("POST", path, data, self.cookie, Origin=self.headers["Origin"])[0], 403)
        lan = f"192.168.1.10:{self.server.server_port}"
        self.assertEqual(self.call("POST", path, data, self.cookie, **{**self.headers, "Host":lan, "Origin":"http://"+lan})[0], 404)
        for payload in ({"provider": []}, {**data, "apiKey":"invalid\r\nkey"}, {**data, "baseUrl":"https://other.test"}):
            self.assertEqual(self.call("POST",path,payload,self.cookie,**self.headers)[0],422)
        self.https.assert_not_called()

    def test_failed_rotation_error_redaction_and_no_retries(self):
        model = self.connect()
        for status in (301, 401, 403, 402, 429, 503):
            self.response({"error":"synthetic-private-detail"}, status)
            self.https.reset_mock()
            code, body = self.post("cloud-connect", apiKey="synthetic-replacement")
            self.assertEqual(code, 422)
            self.assertNotIn("synthetic-", str(body))
            self.assertEqual(self.https.return_value.request.call_count, 1)
        self.response({"data":[{"id":model}]})
        self.assertEqual(self.post("cloud-connect")[1]["connectionId"], self.ids["openai"])
        self.assertEqual(self.https.return_value.request.call_args.kwargs["headers"]["Authorization"], "Bearer synthetic-openai")
        for content in ("{}", "", '{"ideas":[""]}', '{"ideas":["synthetic-openai"]}'):
            self.response({"choices":[{"message":{"content": content}}]})
            status, body = self.post("run", model=model, mode="split", card={"idea":"原文"}, connectionId=self.ids["openai"])
            self.assertEqual(status, 422)
            self.assertNotIn("synthetic-", str(body))
        self.response({"choices": [{"message": {"content": "Bearer synthetic-openai"}}]})
        status, body = self.post("run", model=model, mode="outline", card={"idea": "原文"}, connectionId=self.ids["openai"])
        self.assertEqual(status, 422)
        self.assertNotIn("synthetic-", str(body))
        self.https.return_value.request.side_effect = TimeoutError("synthetic-private-detail")
        code, body = self.post("cloud-connect")
        self.assertEqual(code, 422)
        self.assertNotIn("synthetic-", str(body))

    def test_pending_connection_cannot_undo_disconnect(self):
        response = self.response({"data":[{"id":"gpt-5-mini"}]})
        self.check_disconnect(response, "cloud-connect", apiKey="synthetic-openai")

    def test_pending_run_discarded_after_disconnect(self):
        model = self.connect()
        response = self.response({"choices": [{"message": {"content": "# 未完成的提纲"}}]})
        self.check_disconnect(response, "run", model=model, mode="outline", card={"idea": "原文"},
                              connectionId=self.ids["openai"])

    def test_inflight_rotation_back_to_original_key_still_discards_result(self):
        model = self.connect()
        initial = self.ids["openai"]
        response = self.response({"choices": [{"message": {"content": "# 已失效"}}]})

        def rotate_before_reply(_):
            self.response({"data": [{"id": model}]})
            self.post("cloud-connect", apiKey="synthetic-second")
            self.connect()
            return response.read.return_value

        response.read.side_effect = rotate_before_reply
        code, error = self.post("run", model=model, mode="outline", card={"idea": "原文"}, connectionId=initial)
        self.assertNotEqual(self.ids["openai"], initial)
        self.assertEqual(code, 422)
        self.assertIn("重新确认", str(error))
        self.assertNotIn("已失效", str(error))

    def check_disconnect(self, response, action, **fields):
        started, proceed, replies = Event(), Event(), []

        def delay():
            started.set()
            proceed.wait(4)
            return response

        self.https.return_value.getresponse.side_effect = delay
        worker = Thread(target=lambda: replies.append(self.post(action, **fields)))
        worker.start()
        try:
            self.assertTrue(started.wait(3))
            self.assertFalse(self.post("cloud-disconnect")[1]["configured"])
        finally:
            proceed.set()
            worker.join(4)
        self.assertEqual(replies[0][0],422)
        self.assertFalse(self.post("cloud-status")[1]["configured"])

    def test_expiry_and_capacity(self):
        cache = CloudConnections()
        deadline = time.time()+10
        self.response({"data":[{"id":"gpt-5-mini"}]})
        for i in range(64):
            cache.handle("cloud-connect", {"provider":"openai","apiKey":"synthetic-test"}, str(i), deadline)
        with self.assertRaises(LocalModelError):
            cache.handle("cloud-connect", {"provider":"openai","apiKey":"synthetic-test"}, "overflow", deadline)
        with patch("api_providers.time.time", return_value=deadline+1):
            cache.forget()
        self.assertFalse(cache._entries)
