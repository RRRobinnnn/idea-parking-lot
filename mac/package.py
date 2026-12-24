"""Build a local Mac app. The bundle contains only the runtime and public web shell."""
import base64
import mimetypes
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import struct
import subprocess
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
MAC = ROOT / "mac"
VERSION = plistlib.loads((MAC / "Info.plist").read_bytes())["CFBundleShortVersionString"]
OUT = ROOT / "dist" / VERSION / "Idea-Parking-Lot-macOS-arm64.dmg"


def bundled_python(resources):
    if platform.machine() != "arm64":
        raise SystemExit("本发行配置仅支持 Apple Silicon。")
    configured = os.environ.get("PARKING_PYTHON_RUNTIME")
    choices = [Path(configured)] if configured else sorted(
        (Path.home() / ".local/share/uv/python").glob("cpython-3.12.*-macos-aarch64-none"), reverse=True)
    source = next((p for p in choices if (p / "bin/python3.12").is_file()), None)
    if source is None:
        raise SystemExit("构建机器需要可重定位的 Python 3.12 arm64 发行包，请通过 PARKING_PYTHON_RUNTIME 指定。")
    exe = source / "bin/python3.12"
    libs = subprocess.check_output(["otool", "-L", str(exe)], text=True).splitlines()[1:]
    if any(not row.strip().startswith(("/usr/lib/", "/System/Library/")) for row in libs):
        raise SystemExit("该 Python 依赖构建机器上的动态库，不能作为独立运行时。")
    runtime = resources / "runtime"
    (runtime / "bin").mkdir(parents=True)
    shutil.copyfile(exe, runtime / "bin/python3.12")
    (runtime / "bin/python3.12").chmod(0o755)
    src = source / "lib/python3.12"
    stdlib = runtime / "lib/python3.12"
    shutil.copytree(src, stdlib, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.so", "lib-dynload",
                    "site-packages", "ensurepip", "test", "tests", "idlelib", "tkinter", "turtledemo", "config-3.12-*"))
    (stdlib / "lib-dynload").mkdir()
    notices = MAC / "licenses/python-build-standalone-20261003"
    if not (stdlib / "LICENSE.txt").is_file() or not (notices / "LICENSE.openssl-3.txt").is_file():
        raise SystemExit("构建缺少 Python 或静态依赖的上游许可文件。")
    shutil.copytree(notices, resources / "licenses" / notices.name)
    subprocess.run(["codesign","--force","--sign","-",str(runtime / "bin/python3.12")], check=True)
    subprocess.run([str(runtime / "bin/python3.12"), "-I","-B","-c",
                    "import sqlite3, hashlib, http.server, ssl, zlib, sys; from pathlib import Path; "
                    "assert Path(sys.prefix).resolve() == Path(sys.executable).resolve().parents[1] == Path(sys.exec_prefix).resolve(); "
                    "assert ssl.create_default_context().cert_store_stats()['x509_ca'] > 0; "
                    "assert sqlite3.connect(':memory:').execute('select 1').fetchone() == (1,)"], cwd=resources, check=True)


def refresh_icon(png, scratch):
    # ICNS modern image elements use a PNG payload and a big-endian block length.
    blocks = []
    for tag, size in (("icp4",16),("icp5",32),("icp6",64),("ic07",128),("ic08",256),("ic09",512),("ic10",1024)):
        icon = scratch / (tag + ".png")
        subprocess.run(["sips","-z", str(size), str(size), str(png), "--out", str(icon)], stdout=subprocess.DEVNULL, check=True)
        body = icon.read_bytes()
        if body[:8] != b"\x89PNG\r\n\x1a\n" or struct.unpack(">II", body[16:24]) != (size, size):
            raise SystemExit("PNG 图标无效。")
        blocks.append(tag.encode() + struct.pack(">I", len(body)+8) + body)
    content = b"".join(blocks)
    (MAC / "Parking.icns").write_bytes(b"icns" + struct.pack(">I", 8+len(content)) + content)


def offline_html(public):
    html = (public / "index.html").read_text(encoding="utf-8")
    def embed_image(match):
        data = (public / match.group(1)).read_bytes()
        return 'url("data:image/webp;base64,' + base64.b64encode(data).decode("ascii") + '")'

    def inline(match):
        attribute, name = match.groups()
        if name.endswith(".webmanifest"):
            return attribute + '="data:application/manifest+json;base64,e30="'
        data = (public / name).read_bytes()
        # A CSS data URL has no file directory to resolve the parking deck and cars against.
        if name.endswith(".css"):
            data = re.sub(r'url\("\./([\w.-]+\.webp)"\)', embed_image, data.decode("utf-8")).encode("utf-8")
        mime = {"js": "text/javascript", "css": "text/css", "svg": "image/svg+xml", "webp": "image/webp"}.get(name.rsplit(".", 1)[-1], mimetypes.guess_type(name)[0])
        return f'{attribute}="data:{mime};base64,{base64.b64encode(data).decode()}"'
    html = re.sub(r'(src|href)="(?:\./|/)([\w.-]+)"', inline, html)
    # Word is normally lazy-loaded. Bundle it in the fallback document so exports work offline.
    if (public / "docx.js").exists():
        lib = base64.b64encode((public / "docx.js").read_bytes()).decode()
        html = html.replace("</head>", f'<script defer src="data:text/javascript;base64,{lib}"></script></head>')
    return html


def main():
    with tempfile.TemporaryDirectory(prefix="parking-build-", dir=ROOT) as scratch:
        stage = Path(scratch)
        distribution = stage / "distribution"
        app = distribution / "灵感停车场.app"
        contents = app / "Contents"
        resources = contents / "Resources"
        (contents / "MacOS").mkdir(parents=True)
        resources.mkdir()
        info = plistlib.loads((MAC / "Info.plist").read_bytes())
        url = os.environ.get("PARKING_SITE_URL", "")
        if url:
            value = urlsplit(url)
            if value.scheme != "https" or not value.hostname or value.username or value.password or value.path not in ("/", "") or value.query or value.fragment:
                raise SystemExit("PARKING_SITE_URL 需要填写 HTTPS 站点首页。")
            info["ParkingSiteURL"] = url
        (contents / "Info.plist").write_bytes(plistlib.dumps(info))
        for name in ["server.py", "local_models.py", "api_providers.py", "managed_model.py", "web_transcribe.py", "cloud/schema.sql", "cloud/migrations/0001_trash.sql"]:
            (resources / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, resources / name)
        shutil.copytree(ROOT / "public", resources / "public", ignore=shutil.ignore_patterns(".*", "__pycache__", "*.map"))
        bundled_python(resources)
        if os.environ.get("PARKING_ICON_PNG"):
            refresh_icon(Path(os.environ["PARKING_ICON_PNG"]), stage)
        shutil.copyfile(MAC / "Parking.icns", resources / "Parking.icns")
        shutil.copyfile(MAC / "transcribe.py", resources / "transcribe.py")
        shutil.copyfile(MAC / "run_local.py", resources / "run_local.py")
        (resources / "offline.html").write_text(offline_html(resources / "public"))
        exe = contents / "MacOS" / "IdeaParking"
        subprocess.run(["xcrun","swiftc","-target",platform.machine()+"-apple-macos14.0","-swift-version","5","-O",
                        "-module-cache-path", str(Path(tempfile.gettempdir()) / "parking-mac-swift-cache"),
                        "-o",str(exe), *map(str,sorted(MAC.glob("*.swift")))], check=True)
        subprocess.run(["codesign","--force","--sign","-","--identifier",info["CFBundleIdentifier"],str(app)], check=True)
        subprocess.run(["codesign","--verify","--deep","--strict",str(app)], check=True)
        subprocess.run([str(exe),"--self-check"], check=True)
        (distribution / "Applications").symlink_to("/Applications", target_is_directory=True)
        image = stage / "release.dmg"
        subprocess.run(["hdiutil", "create", "-fs", "HFS+", "-format", "UDZO",
                        "-volname", "灵感停车场", "-srcfolder", str(distribution), str(image)], check=True)
        subprocess.run(["hdiutil","verify",str(image)], check=True,stdout=subprocess.DEVNULL)
        OUT.parent.mkdir(parents=True,exist_ok=True)
        image.replace(OUT)
    print(OUT)


if __name__ == "__main__":
    main()
