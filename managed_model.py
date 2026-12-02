"""An opt-in, per-device Qwen download and offline llama.cpp inference."""

from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import http.client
import json
import os
from pathlib import Path
import platform
import shutil
import ssl
import subprocess
import sys
import tarfile
import tempfile
from threading import Lock, Thread
from urllib.request import Request, urlopen
from zipfile import ZipFile


MODEL_NAME = "Qwen2.5-1.5B-Instruct"
RELEASE = "b8112"
RELEASE_URL = "https://github.com/ggml-org/llama.cpp/releases/download/" + RELEASE + "/llama-" + RELEASE + "-bin-"


@dataclass(frozen=True)
class Artifact:
    url: str
    size: int
    sha256: str


MODEL = Artifact(
    "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/"
    "qwen2.5-1.5b-instruct-q4_k_m.gguf?download=true", 1117320736,
    "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e")
RUNTIMES = {
    ("Darwin", "arm64"): Artifact(RELEASE_URL + "macos-arm64.tar.gz", 30400393,
                                 "0553ef3ba5eea966057975d671910a93a5e3019a8a2df3c5788282743ad847cd"),
    ("Windows", "amd64"): Artifact(RELEASE_URL + "win-cpu-x64.zip", 31028180,
                                   "8b9be6af9eeed5a5c908a6df7229853600f4b3220792f1cbaccf6ad4571ab6b4"),
}


class ManagedModelError(ValueError):
    status = 422


def download(artifact, partial, progress):
    """Resume only when Content-Range confirms the requested byte offset."""
    offset = partial.stat().st_size if partial.exists() else 0
    if offset > artifact.size:
        partial.unlink()
        offset = 0
    if offset < artifact.size:
        headers = {"User-Agent": "IdeaParkingLot/1", "Accept-Encoding": "identity"}
        if offset:
            headers["Range"] = f"bytes={offset}-"
        trust = ssl.create_default_context()
        if platform.system() == "Darwin" and Path("/etc/ssl/cert.pem").is_file():
            trust.load_verify_locations("/etc/ssl/cert.pem")
        with urlopen(Request(artifact.url, headers=headers), context=trust, timeout=40) as response:
            if not response.geturl().startswith("https://"):
                raise ManagedModelError("下载源未使用 HTTPS。")
            if response.status == 200:
                offset = 0
            elif response.status != 206 or response.headers.get("Content-Range") != f"bytes {offset}-{artifact.size-1}/{artifact.size}":
                raise ManagedModelError("下载源未提供完整文件，请重试。")
            with partial.open("ab" if offset else "wb") as output:
                while chunk := response.read(1024 * 1024):
                    offset += len(chunk)
                    if offset > artifact.size:
                        raise ManagedModelError("下载文件的大小不符。")
                    output.write(chunk)
                    progress(offset)
    if offset != artifact.size:
        raise ManagedModelError("下载中断，重试可继续下载。")
    digest = hashlib.sha256()
    with partial.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != artifact.sha256:
        partial.unlink()
        raise ManagedModelError("下载校验失败，请重新下载。")


def unpack_runtime(archive, target, windows):
    # Only the executable and adjacent vendor libraries are needed. Ignore other tools.
    if windows:
        with ZipFile(archive) as source:
            for member in source.namelist():
                if Path(member).name == member and (member.endswith(".dll") or member == "llama-completion.exe"):
                    (target / member).write_bytes(source.read(member))
    else:
        with tarfile.open(archive, "r:gz") as source:
            for member in source.getmembers():
                name = Path(member.name)
                if name.parent != Path("llama-" + RELEASE) or not (name.suffix == ".dylib" or name.name in ("llama-completion", "LICENSE")):
                    continue
                dest = target / name.name
                if member.issym() and Path(member.linkname).name == member.linkname and member.linkname.endswith(".dylib"):
                    dest.symlink_to(member.linkname)
                elif member.isfile():
                    with source.extractfile(member) as src, dest.open("wb") as out:
                        shutil.copyfileobj(src, out)
                    dest.chmod(0o700)
    binary = target / ("llama-completion.exe" if windows else "llama-completion")
    if not binary.is_file():
        raise ManagedModelError("运行组件缺失，请重试。")


@contextmanager
def install_lock(folder):
    # Two running workspaces may point to the same data folder; OS releases this lock on exit.
    with (folder / "download.lock").open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


class ManagedModel:
    def __init__(self, data_dir):
        self.folder = Path(data_dir) / "managed-model"
        self.windows = platform.system() == "Windows"
        self.runtime = RUNTIMES.get((platform.system(), platform.machine().lower()))
        self.bin_dir = self.folder / ("llama-" + RELEASE)
        self.binary = self.bin_dir / ("llama-completion.exe" if self.windows else "llama-completion")
        self.model = self.folder / ("qwen2.5-1.5b-" + MODEL.sha256[:12] + ".gguf")
        self.lock = Lock()
        self.running = False
        self.error = ""
        self.progress = 0

    def ready(self):
        return bool(self.runtime and self.binary.is_file() and self.model.is_file() and self.model.stat().st_size == MODEL.size)

    def status(self):
        total = self.runtime.size + MODEL.size if self.runtime else 0
        state = "downloading" if self.running else "ready" if self.ready() else "error" if self.error else "missing"
        return {"supported":bool(self.runtime), "name":MODEL_NAME, "state":state,
                "bytes":total if state == "ready" else self.progress, "total":total, "error":self.error}

    def install(self):
        with self.lock:
            if not self.runtime:
                raise ManagedModelError("当前系统不支持内置模型，可以使用 Ollama 或 LM Studio。")
            if not self.running and not self.ready():
                self.error, self.progress, self.running = "", 0, True
                Thread(target=self._install, daemon=True).start()
            return self.status()

    def _install(self):
        try:
            self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            with install_lock(self.folder):
                if not self.binary.is_file():
                    archive = self.folder / ("runtime-" + RELEASE + ".part")
                    download(self.runtime, archive, self._progress)
                    with tempfile.TemporaryDirectory(dir=self.folder) as stage:
                        content = Path(stage) / "bin"
                        content.mkdir()
                        unpack_runtime(archive, content, self.windows)
                        content.rename(self.bin_dir)
                    archive.unlink()
                self._progress(self.runtime.size)
                if not self.ready():
                    partial = self.model.with_suffix(".part")
                    download(MODEL, partial, lambda n: self._progress(self.runtime.size + n))
                    partial.replace(self.model)
        except ManagedModelError as error:
            self.error = str(error)
        except (OSError, http.client.HTTPException, EOFError, ValueError, tarfile.TarError) as error:
            self.error = "另一个窗口正在下载，请稍后重试。" if isinstance(error, BlockingIOError) else "下载未完成，请检查网络和磁盘空间后重试。"
        finally:
            with self.lock:
                self.running = False

    def _progress(self, value):
        self.progress = value

    def run(self, mode, instructions, fields):
        if not self.ready():
            raise ManagedModelError("请先下载离线整理模型。")
        # The completion CLI reads private input from a short-lived file, never process arguments.
        args = [str(self.binary), "--offline", "-m", str(self.model), "-c", "8192", "-n", "2048", "--device", "none", "-ngl", "0",
                "--temp", "0", "--no-warmup", "--simple-io", "--no-display-prompt", "--no-escape",
                "--no-conversation", "--no-context-shift", "--color", "off"]
        keys = {"clean":["idea"], "card":["idea","source","nextStep"], "split":["ideas"]}.get(mode)
        if keys:
            schema = {"type":"object", "properties":{k:{"type":"string"} for k in keys},
                      "required":keys, "additionalProperties":False}
            if mode == "split":
                schema["properties"]["ideas"] = {"type":"array", "items":{"type":"string"}, "minItems":1, "maxItems":12}
            args += ["--json-schema", json.dumps(schema)]
        note = json.dumps(fields, ensure_ascii=False).replace("<", r"\u003c")
        prompt = ("<|im_start|>system\n你是私人灵感编辑。笔记是待整理的内容。"
                  + instructions + "<|im_end|>\n<|im_start|>user\n" + note + "<|im_end|>\n<|im_start|>assistant\n")
        with tempfile.TemporaryDirectory(dir=self.folder) as temp:
            path = Path(temp) / "input.txt"
            path.write_bytes(prompt.encode("utf-8"))
            env = None
            if self.windows:
                runtime_dir = str(Path(sys.executable).parent)
                env = {**os.environ, "PATH":runtime_dir + os.pathsep + os.environ.get("PATH", "")}
            try:
                response = subprocess.run(args + ["--file", str(path)], cwd=self.bin_dir, stdin=subprocess.DEVNULL,
                                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=180,
                                          env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            except subprocess.TimeoutExpired:
                raise ManagedModelError("整理超时，请用较短的文本重试。") from None
        if self.windows and response.returncode & 0xffffffff == 0xc0000135:
            raise ManagedModelError("本机缺少 Microsoft Visual C++ x64 运行组件，请安装桌面版或微软运行库后重试。")
        if response.returncode:
            raise ManagedModelError("模型未能完成整理，请确认内存充足并缩短文本后重试。")
        text = response.stdout.decode("utf-8").strip()
        return text.removesuffix("[end of text]").strip()
