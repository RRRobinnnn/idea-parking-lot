"""Opt-in text generation through the signed-in loopback service."""
from dataclasses import dataclass, field
import http.client
import json
from pathlib import Path
import secrets
import ssl
import sys
import threading
import time

from local_models import LocalModelError, completion_text, generation_request, parse_generation


ENDPOINTS = {"deepseek": ("api.deepseek.com", ""), "openai": ("api.openai.com", "/v1")}
# A model list also includes embeddings, audio, images and models for other APIs.
CHAT_MODELS = {
    "deepseek": ("deepseek-flash", "deepseek-v4-pro", "deepseek-v4-flash"),
    "openai": ("gpt-5-mini", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-luna",
               "gpt-5.4-mini", "gpt-5.4", "gpt-5.2", "gpt-5", "gpt-5-nano", "gpt-4.1-mini",
               "gpt-4.1", "gpt-4.1-nano", "gpt-4o-mini", "gpt-4o"),
}


def tls_context():
    trust = ssl.create_default_context()
    if sys.platform == "darwin" and Path("/etc/ssl/cert.pem").is_file():
        trust.load_verify_locations("/etc/ssl/cert.pem")
    return trust


def request(provider, key, body=None):
    host, prefix = ENDPOINTS[provider]
    # Fixed TLS hosts only. Do not forward credentials on redirects or replay a billable request.
    conn = http.client.HTTPSConnection(host, timeout=15 if body is None else 135, context=tls_context())
    try:
        headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}
        if body is None:
            conn.request("GET", prefix + "/models", headers=headers)
        else:
            conn.request("POST", prefix + "/chat/completions", body=json.dumps(body).encode(), headers=headers)
        response = conn.getresponse()
        if response.status in (401, 403):
            raise LocalModelError("API Key 无效或没有访问权限，请检查密钥和项目权限。")
        if response.status == 402:
            raise LocalModelError("API 账户余额不足，请检查服务商账户。")
        if response.status == 429:
            raise LocalModelError("API 请求过于频繁或额度不足，请稍后重试或检查配额。")
        if response.status in (400, 404, 422):
            raise LocalModelError("服务商未接受请求，请刷新模型列表或更换模型。")
        if response.status != 200:
            raise LocalModelError("API 服务暂时不可用，请稍后重试。")
        raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise LocalModelError("API 回复过长，请缩短输入后重试。")
        result = json.loads(raw)
        if not isinstance(result, dict):
            raise LocalModelError("无法解析 API 回复，请稍后重试。")
        return result
    except (OSError, http.client.HTTPException):
        raise LocalModelError("无法连接 API 服务，请检查网络后重试。") from None
    except (json.JSONDecodeError, UnicodeError, RecursionError):
        raise LocalModelError("无法解析 API 回复，请稍后重试。") from None
    finally:
        conn.close()


@dataclass
class Connection:
    expires: int
    key: str = field(default="", repr=False)
    connection_id: str = ""
    models: tuple = ()
    connecting: bool = False

    def status(self):
        if not self.key:
            return {"configured": False, "models": []}
        return {"configured": True, "models": list(self.models), "connectionId": self.connection_id}


class CloudConnections:
    """One in-memory entry per provider and session token hash, never per account."""
    def __init__(self):
        self._entries = {}
        self._lock = threading.Lock()

    def forget(self, session=None):
        now = time.time()
        with self._lock:
            for slot, entry in list(self._entries.items()):
                if slot[0] == session or entry.expires <= now:
                    del self._entries[slot]

    def _confirmed_key(self, slot, data):
        with self._lock:
            entry = self._entries.get(slot)
            if (not entry or not entry.key or entry.expires <= time.time()
                    or data.get("connectionId") != entry.connection_id):
                raise LocalModelError("AI 连接已更改，请重新确认服务和模型后再发送。")
            if data["model"] not in entry.models:
                raise LocalModelError("请选择连接后列出的可用模型。")
            return entry.key

    def handle(self, action, data, session, expires):
        provider = data.get("provider")
        if not isinstance(provider, str) or provider not in ENDPOINTS:
            raise LocalModelError("请选择 DeepSeek 或 OpenAI。")
        slot = session, provider
        self.forget()
        if action == "run":
            if set(data) != {"provider", "model", "mode", "card", "connectionId"}:
                raise LocalModelError("请重新确认 AI 连接、模型和操作后再发送。")
            mode, _, body = generation_request(data)
            if provider == "deepseek":
                body["thinking"] = {"type": "disabled"}
            else:
                body.pop("temperature")
                body["store"] = False
            # Another tab can rotate a key and even switch back during generation.
            key = self._confirmed_key(slot, data)
            answer = parse_generation(mode, completion_text(request(provider, key, body)))
            if json.dumps(key)[1:-1] in json.dumps(answer, ensure_ascii=False):
                raise LocalModelError("API 返回异常内容，已丢弃。")
            self._confirmed_key(slot, data)
            return answer

        with self._lock:
            entry = self._entries.get(slot)
            if action in ("cloud-status", "cloud-disconnect") and set(data) == {"provider"}:
                if action == "cloud-disconnect":
                    self._entries.pop(slot, None)
                    entry = None
                return entry.status() if entry else {"configured": False, "models": []}
            if action == "cloud-connect" and data.keys() <= {"provider", "apiKey"}:
                key = data.get("apiKey", entry.key if entry else "")
                if not isinstance(key, str) or not 8 <= len(key) <= 1024 or not all("!" <= c <= "~" for c in key):
                    raise LocalModelError("请填写有效的 API Key。")
                if entry and entry.connecting:
                    raise LocalModelError("正在验证连接，请稍候。")
                if not entry:
                    if len(self._entries) >= 64:
                        raise LocalModelError("同时连接的服务过多，请先断开闲置连接。")
                    entry = self._entries[slot] = Connection(expires)
                entry.connecting = True
            else:
                raise LocalModelError("请检查 API 设置。")

        # Keep the previous working key while testing a replacement. Never resurrect
        # a connection if the user signed out or disconnected during the request.
        try:
            listing = request(provider, key).get("data")
            if not isinstance(listing, list):
                raise LocalModelError("服务商未返回模型列表。")
            available = {m["id"] for m in listing if isinstance(m, dict) and isinstance(m.get("id"), str)}
            models = tuple(model for model in CHAT_MODELS[provider] if model in available)
            if not models:
                raise LocalModelError("此密钥没有可用的兼容文本模型，请检查模型权限。")
            with self._lock:
                if self._entries.get(slot) is not entry or entry.expires <= time.time():
                    raise LocalModelError("连接已结束，请重新设置。")
                if entry.key != key:
                    entry.connection_id = secrets.token_hex(16)
                entry.key, entry.models = key, models
                return entry.status()
        finally:
            with self._lock:
                entry.connecting = False
                if not entry.key and self._entries.get(slot) is entry:
                    del self._entries[slot]
