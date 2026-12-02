"""Entry point for the desktop app's bundled private Python interpreter."""
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
from contextlib import closing

sys.path.insert(0, str(Path(__file__).resolve().parent))
from server import Problem, claim_legacy, make_server


def import_preview(source, target):
    if not source.is_file() or source.resolve() == target.resolve():
        raise ValueError("请选择旧版预览中的 ideas.sqlite3。")
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if target.exists():
        with closing(sqlite3.connect(target)) as db:
            if db.execute("SELECT COUNT(*) FROM users").fetchone()[0] or db.execute("SELECT COUNT(*) FROM ideas").fetchone()[0]:
                raise ValueError("桌面库已有账号或灵感，为保护已有记录，请使用空的桌面库导入。")
    with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as src:
        fields = {row[1] for row in src.execute("PRAGMA table_info(ideas)")}
        if not {"id", "idea", "source", "nextStep", "archived", "version"}.issubset(fields):
            raise ValueError("该文件不是灵感停车场数据库。")
        # Populate an independent temporary snapshot; never copy a live WAL file by hand.
        with tempfile.TemporaryDirectory(dir=target.parent) as work:
            snapshot = Path(work) / "import.sqlite3"
            with closing(sqlite3.connect(snapshot)) as copy:
                src.backup(copy)
                if copy.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                    raise ValueError("数据库检查失败。")
                if copy.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").fetchone():
                    with copy:
                        copy.execute("DELETE FROM sessions")
                copy.execute("PRAGMA journal_mode=DELETE")
            os.replace(snapshot, target)


def main():
    os.umask(0o077)
    data = Path(sys.argv[1])
    action = sys.argv[2]
    if action == "serve":
        parent = int(sys.argv[4])
        with make_server("127.0.0.1", int(sys.argv[3]), data) as http:
            def watch():
                while os.getppid() == parent:
                    time.sleep(1)
                http.shutdown()
            threading.Thread(target=watch, daemon=True).start()
            print("ready", flush=True)
            http.serve_forever()
    elif action == "claim":
        count = claim_legacy(data / "ideas.sqlite3", sys.argv[3], sys.stdin.readline(520).rstrip("\r\n"))
        print(json.dumps({"claimed": count}))
    elif action == "import":
        import_preview(Path(sys.argv[3]), data / "ideas.sqlite3")
    else:
        raise ValueError("未知的桌面操作。")


if __name__ == "__main__":
    try:
        main()
    except (Problem, ValueError, OSError, sqlite3.Error) as err:
        sys.exit(str(err))
