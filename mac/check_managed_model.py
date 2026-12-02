"""Check real desktop inference, using either verified local fixtures or the official download."""
from contextlib import closing
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
from threading import Thread
import time

sys.path.insert(0, sys.argv[1])
import managed_model
from server import make_server


def main():
    if len(sys.argv) not in (2, 4):
        raise SystemExit("usage: check_managed_model.py SERVICE_DIR [MODEL_FILE RUNTIME_ARCHIVE]")
    fixtures = len(sys.argv) == 4
    with tempfile.TemporaryDirectory(prefix="parking-managed-release-") as scratch:
        with make_server("127.0.0.1", 0, Path(scratch)) as service:
            worker = Thread(target=service.serve_forever, daemon=True)
            worker.start()
            headers = {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{service.server_port}"}
            def post(path, body):
                with closing(http.client.HTTPConnection("127.0.0.1", service.server_port, timeout=185)) as conn:
                    conn.request("POST", path, json.dumps(body), headers)
                    resp = conn.getresponse()
                    if resp.getheader("Set-Cookie"):
                        headers["Cookie"] = resp.getheader("Set-Cookie").partition(";")[0]
                    return resp.status, json.loads(resp.read())
            try:
                status, auth = post("/api/register", {"email":"model-check@example.invalid", "password":"Synthetic-Checker-2026"})
                assert status in (200,201), auth
                owner = auth["user"]
                headers.update({"X-Parking-User":str(owner["id"]), "X-Parking-Account":owner["accountKey"]})
                base = "/api/local-ai/"
                before = post(base+"managed-status", {})[1]
                assert before["supported"] and before["state"] == "missing", before
                def no_network(*args, **kwargs):
                    raise AssertionError("Offline inference or fixture installation attempted a download")
                if fixtures:
                    instance = service.managed_model
                    instance.folder.mkdir(mode=0o700)
                    os.link(sys.argv[2], instance.model.with_suffix(".part"))
                    os.link(sys.argv[3], instance.folder / ("runtime-"+managed_model.RELEASE+".part"))
                    managed_model.urlopen = no_network
                status, install = post(base+"managed-install", {})
                assert status == 200 and install["state"] in ("downloading","ready"), install
                expires = time.monotonic() + (60 if fixtures else 360)
                while time.monotonic() < expires:
                    progress = post(base+"managed-status", {})[1]
                    if progress["state"] != "downloading": break
                    time.sleep(0.3)
                assert progress["state"] == "ready", progress
                managed_model.urlopen = no_network
                status, models = post(base+"models", {"provider":"builtin"})
                assert status == 200 and models["models"] == [managed_model.MODEL_NAME], models
                status, result = post(base+"run", {"provider":"builtin", "model":managed_model.MODEL_NAME,
                                      "mode":"clean", "card":{"idea":"呃，周五先问两个人，不要发问卷。"}})
                assert status == 200 and isinstance(result["idea"],str) and result["idea"].strip(), result
                print("PASS 包内 Python + 本机 HTTP：已重验模型/运行时、完成离线安装并真实生成。人工样例：",result["idea"])
                status, split = post(base+"run", {"provider":"builtin", "model":managed_model.MODEL_NAME,
                                     "mode":"split", "card":{"idea":"我想在学校办一个电影节。另一个想法：我想写一本关于火星的小说。"}})
                assert status == 200 and len(split["ideas"]) == 2, split
                assert "电影节" in split["ideas"][0] and "火星" in split["ideas"][1], split
                selected = [{"idea":"电影节要邀请学生导演。"},{"idea":"放映之后安排访谈。"}]
                status, outline = post(base+"run", {"provider":"builtin", "model":managed_model.MODEL_NAME,
                                       "mode":"outline", "card":{"idea":json.dumps(selected,ensure_ascii=False)}})
                assert status == 200 and "电影" in outline["text"] and "访谈" in outline["text"], outline
                assert any(line.lstrip().startswith(("#", "-", "*", "1.")) for line in outline["text"].splitlines()), outline
                print("PASS 离线拆分与 Markdown 提纲：",split["ideas"],outline["text"])
            finally:
                service.shutdown()
                worker.join()


if __name__ == "__main__":
    main()
