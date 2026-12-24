"""Run the application with only the provider transport replaced. No internet or real credentials."""
import json
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import api_providers
import local_models
import server


def fake_provider(provider, key, body=None):
    if key not in ("test-connection-" + provider, "test-alternate-" + provider):
        raise local_models.LocalModelError("API Key 无效，请重试。")
    if body is None:
        ids = ["deepseek-v4-flash", "deepseek-v4-pro"] if provider == "deepseek" else ["gpt-5-mini", "gpt-4.1"]
        return {"data": [{"id": name} for name in ids + ["not-a-chat-model"]]}
    system, message = body["messages"]
    fields = json.loads(message["content"])
    assert set(fields) == {"idea", "source", "nextStep"}
    if system["content"].endswith(local_models.RULES["split"]):
        content = json.dumps({"ideas": [provider + " 整理的草稿"]})
    elif system["content"].endswith(local_models.RULES["outline"]):
        assert len(json.loads(fields["idea"])) == 2
        content = "# 两条灵感的提纲"
    else:
        content = json.dumps(dict(fields, idea="整理后的原文"))
    return {"choices": [{"message": {"content": content}, "finish_reason": "stop"}]}


if __name__ == "__main__":
    with patch.object(api_providers, "request", fake_provider), \
            patch("http.client.HTTPSConnection", side_effect=AssertionError("No external HTTP in these tests")), \
            server.make_server("127.0.0.1", 0, Path(sys.argv[1])) as workspace:
        print(f"Idea Parking Lot: http://127.0.0.1:{workspace.server_port}/", flush=True)
        workspace.serve_forever()
