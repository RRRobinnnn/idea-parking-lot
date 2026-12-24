"""Verify the mounted production image and a detached, installed copy with disposable data."""
from pathlib import Path
import hashlib
import json
import os
import plistlib
import sqlite3
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
VERSION = plistlib.loads((ROOT / "mac/Info.plist").read_bytes())["CFBundleShortVersionString"]
IMAGE = ROOT / "dist" / VERSION / "Idea-Parking-Lot-macOS-arm64.dmg"


def run(args, **kwargs):
    return subprocess.run([str(a) for a in args], check=True, **kwargs)


def test_import(python, resources, tmp):
    sample = tmp / "preview.sqlite3"
    user_data = tmp / "imported"
    with sqlite3.connect(sample) as db:
        db.execute("CREATE TABLE ideas(id,idea,source,nextStep,archived,version)")
        db.execute("CREATE TABLE users(id)")
        db.execute("CREATE TABLE sessions(id)")
        db.execute("INSERT INTO ideas VALUES(1,'验收用人工记录','','',0,1)")
        db.execute("INSERT INTO sessions VALUES(4)")
    original = hashlib.sha256(sample.read_bytes()).digest()
    args = [python, "-I", "-B", resources / "run_local.py", user_data, "import", sample]
    run(args)
    with sqlite3.connect(user_data / "ideas.sqlite3") as copy:
        assert copy.execute("SELECT idea FROM ideas").fetchone() == ("验收用人工记录",)
        assert copy.execute("SELECT COUNT(*) FROM sessions").fetchone() == (0,)
    again = subprocess.run(args, capture_output=True)
    assert again.returncode != 0 and "已有账号或灵感" in again.stderr.decode()
    assert hashlib.sha256(sample.read_bytes()).digest() == original


def main():
    image = Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else IMAGE
    run(["hdiutil", "verify", image], stdout=subprocess.DEVNULL)
    with tempfile.TemporaryDirectory(prefix="parking-release-check-") as scratch:
        tmp = Path(scratch)
        mount = tmp / "mounted"
        mount.mkdir()
        app = tmp / "Applications/灵感停车场.app"
        app.parent.mkdir()
        run(["hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, image], stdout=subprocess.DEVNULL)
        try:
            assert os.readlink(mount / "Applications") == "/Applications"
            run(["ditto", mount / app.name, app])
        finally:
            run(["hdiutil", "detach", mount], stdout=subprocess.DEVNULL)
        resources = app / "Contents/Resources"
        for path in ("server.py","local_models.py","api_providers.py","managed_model.py","web_transcribe.py","cloud/schema.sql","cloud/migrations/0001_trash.sql",
                     "public/icon.svg","public/index.html","public/style.css","public/app.js","public/features.js",
                     "public/controls.css","public/controls.js","public/garage.css","public/garage.js",
                     "public/connections.js","public/compact.webp","public/coupe.webp","public/deck.webp","public/fleet.webp"):
            assert (resources / path).read_bytes() == (ROOT / path).read_bytes(), path
        assert (resources / "Parking.icns").read_bytes() == (ROOT / "mac/Parking.icns").read_bytes()
        assert not list(resources.rglob("*.sqlite3"))
        assert not list(resources.rglob("seed.json"))
        assert not list(resources.rglob("*.gguf"))
        assert not list(resources.rglob("llama-completion"))
        assert (resources / "runtime/lib/python3.12/LICENSE.txt").is_file()
        notices = ROOT / "mac/licenses/python-build-standalone-20261003"
        for upstream in notices.glob("LICENSE.*.txt"):
            assert (resources / "licenses" / notices.name / upstream.name).read_bytes() == upstream.read_bytes()
        assert (resources / "licenses" / notices.name / "LICENSE.openssl-3.txt").is_file()
        run(["codesign", "--verify", "--deep", "--strict", app])
        python = resources / "runtime/bin/python3.12"
        exe = app / "Contents/MacOS/IdeaParking"
        run([exe, "--self-check"], cwd=tmp)
        run([python, "-I", "-B", "-c", "import sqlite3, ssl, http.server, sys; from pathlib import Path; "
             "assert Path(sys.prefix).resolve() == Path(sys.executable).resolve().parents[1] == Path(sys.exec_prefix).resolve(); "
             "assert ssl.create_default_context().cert_store_stats()['x509_ca'] > 0; "
             "print('TLS:', ssl.get_default_verify_paths().cafile, ssl.create_default_context().cert_store_stats())"], cwd=tmp)
        if os.environ.get("PARKING_VERIFY_LLAMA"):
            run([python, "-I", "-B", "-c", "import subprocess,sys; "
                 "p=subprocess.run([sys.argv[1],'--version'],capture_output=True,text=True,check=True,timeout=15); "
                 "versions=[line for line in (p.stderr+p.stdout).splitlines() if line.strip().startswith('version:')]; "
                 "assert versions, 'missing llama.cpp version'; print('llama.cpp:', versions[-1])",
                 os.environ["PARKING_VERIFY_LLAMA"]], cwd=tmp)
        model, runtime = (os.environ.get(k) for k in ("PARKING_VERIFY_MODEL_FILE","PARKING_VERIFY_RUNTIME_ARCHIVE"))
        if model and runtime:
            run([python, "-I","-B", ROOT/"mac/check_managed_model.py", resources, model, runtime], cwd=tmp, timeout=250)
        test_import(python, resources, tmp)
        run([exe, "--check-startup"], cwd=tmp, timeout=42, env={**os.environ, "TMPDIR": str(tmp)})
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        expected = plistlib.loads((ROOT / "mac/Info.plist").read_bytes())
        for key in ("CFBundleIdentifier", "CFBundleShortVersionString", "CFBundleVersion"):
            assert info[key] == expected[key], key
        arch = subprocess.check_output(["lipo", "-archs", exe], text=True).strip()
        print(json.dumps({"arch": arch, "minimumMacOS": info["LSMinimumSystemVersion"], "bytes": image.stat().st_size,
                          "sha256":hashlib.sha256(image.read_bytes()).hexdigest(),
                          "checks":["readonly mount","detached app launch","bundled Python","private preview import",
                                    "current assets","no user data","strict signature"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
