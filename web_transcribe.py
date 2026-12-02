"""Transcribe a short browser recording locally, without saving the audio."""
import base64
import binascii
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from threading import BoundedSemaphore

MAX_BYTES = 4 * 1024 * 1024
MAX_SECONDS = 65
SAMPLE_RATE = 16_000
MAX_SAMPLES = MAX_SECONDS * SAMPLE_RATE
ACTIVE = BoundedSemaphore(1)
FORMATS = {"audio/webm": "matroska", "audio/mp4": "mov", "audio/wav": "wav",
           "audio/x-wav": "wav", "audio/ogg": "ogg"}
CODECS = {"matroska": {"opus", "vorbis"}, "mov": {"aac", "alac", "opus"}, "ogg": {"opus", "vorbis"},
          "wav": {"pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_u8", "pcm_f32le"}}
ERRORS = {
    "invalid": (400, "录音文件或格式无效，请重新录制。"),
    "size": (413, "录音文件超过 4 MiB，请缩短录音。"),
    "duration": (413, "录音超过 65 秒，请分段录制。"),
    "empty": (422, "没有识别到清晰的语音，请检查麦克风后再试。"),
    "busy": (429, "另一段录音正在转写，请稍后重试。"),
    "runtime": (503, "本机 Faster Whisper 或离线模型未就绪。"),
    "timeout": (504, "本机转写超时，请用更短的录音重试。"),
}


class WebTranscriptionError(ValueError):
    def __init__(self, code):
        self.code = code
        self.status, message = ERRORS[code]
        super().__init__(message)


def _runtime():
    if sys.platform == "win32":
        model = Path(__file__).resolve().parent / "speech-model"
        if all((model / name).is_file() for name in ("model.bin", "config.json", "tokenizer.json")):
            return Path(sys.executable), model
        raise WebTranscriptionError("runtime")
    home = Path.home()
    try:
        with (home / ".local/bin/ct2-transformers-converter").open("rb") as f:
            shebang = f.readline(4096).decode().strip()
        if not shebang.startswith("#!/") or " " in shebang:
            raise WebTranscriptionError("runtime")
        python = Path(shebang[2:])
        if not python.name.startswith("python") or not os.access(python, os.X_OK):
            raise WebTranscriptionError("runtime")
        hub = home / ".cache/huggingface/hub"
        for size in ("base", "tiny"):
            repo = hub / ("models--Systran--faster-whisper-" + size)
            ref = repo / "refs/main"
            if not ref.is_file():
                continue
            revision = ref.read_text().strip()
            if not re.fullmatch("[0-9a-f]{40}", revision):
                continue
            model = repo / "snapshots" / revision
            if all((model / name).is_file() for name in ("model.bin", "config.json", "tokenizer.json")):
                return python, model
    except (OSError, UnicodeError):
        pass
    raise WebTranscriptionError("runtime")


def _unpack(data):
    if not isinstance(data, dict) or set(data) != {"audio", "mime"}:
        raise WebTranscriptionError("invalid")
    mime, encoded = data["mime"], data["audio"]
    if not isinstance(mime, str) or len(mime) > 140 or not isinstance(encoded, str) or not encoded:
        raise WebTranscriptionError("invalid")
    container = FORMATS.get(mime.partition(";")[0].strip().lower())
    if container is None:
        raise WebTranscriptionError("invalid")
    if len(encoded) > 4 * ((MAX_BYTES + 2) // 3):
        raise WebTranscriptionError("size")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        raise WebTranscriptionError("invalid") from None
    if len(raw) > MAX_BYTES:
        raise WebTranscriptionError("size")
    signatures = {"wav": raw[:4] == b"RIFF" and raw[8:12] == b"WAVE", "mov": raw[4:8] == b"ftyp",
                  "matroska": raw.startswith(bytes.fromhex("1a45dfa3")), "ogg": raw.startswith(b"OggS")}
    if not signatures[container]:
        raise WebTranscriptionError("invalid")
    return container, raw


def transcribe(data):
    if not ACTIVE.acquire(blocking=False):
        raise WebTranscriptionError("busy")
    try:
        container, raw = _unpack(data)
        python, model = _runtime()
        try:
            reply = subprocess.run([str(python), "-B", str(Path(__file__).resolve()), "--worker", container, str(model)],
                                   input=raw, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=90,
                                   env={**os.environ, "HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1",
                                        "TOKENIZERS_PARALLELISM": "false", "PYTHONDONTWRITEBYTECODE": "1"})
        except subprocess.TimeoutExpired:
            raise WebTranscriptionError("timeout") from None
        except OSError:
            raise WebTranscriptionError("runtime") from None
        if reply.returncode or not 0 < len(reply.stdout) <= 100_000:
            raise WebTranscriptionError("runtime")
        try:
            result = json.loads(reply.stdout)
        except (ValueError, UnicodeError):
            raise WebTranscriptionError("runtime") from None
        if isinstance(result, dict) and result.get("error") in ERRORS:
            raise WebTranscriptionError(result["error"])
        if not isinstance(result, dict) or not isinstance(result.get("text"), str) or not result["text"].strip():
            raise WebTranscriptionError("empty")
        return {"text": result["text"]}
    finally:
        ACTIVE.release()


def _decode(raw, container):
    import av
    import numpy as np

    pcm = io.BytesIO()
    resampler = av.audio.resampler.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)

    def collect(frame):
        for part in resampler.resample(frame):
            if pcm.tell() // 2 + part.samples > MAX_SAMPLES:
                raise WebTranscriptionError("duration")
            pcm.write(part.to_ndarray().tobytes())

    try:
        # The fixed input format and empty external protocol set keep demuxing inside this byte buffer.
        with av.open(io.BytesIO(raw), format=container, mode="r", options={
            "protocol_whitelist": "parking_no_external_protocol", "enable_drefs": "0", "use_absolute_path": "0",
            "max_streams": "2", "probesize": "262144",
        }) as stream:
            if len(stream.streams) != 1 or len(stream.streams.audio) != 1:
                raise WebTranscriptionError("invalid")
            track = stream.streams.audio[0]
            if track.codec_context.name not in CODECS[container]:
                raise WebTranscriptionError("invalid")
            if track.duration and track.time_base and track.duration * track.time_base > MAX_SECONDS + 1:
                raise WebTranscriptionError("duration")
            for frame in stream.decode(track):
                if not (8000 <= frame.sample_rate <= 96000 and 1 <= len(frame.layout.channels) <= 2):
                    raise WebTranscriptionError("invalid")
                if frame.samples > MAX_SECONDS * frame.sample_rate:
                    raise WebTranscriptionError("duration")
                frame.pts = None
                collect(frame)
            collect(None)
    except WebTranscriptionError:
        raise
    except (ValueError, OSError, RuntimeError):
        raise WebTranscriptionError("invalid") from None
    samples = np.frombuffer(pcm.getbuffer(), np.int16)
    if samples.size < SAMPLE_RATE // 8 or not np.any(samples):
        raise WebTranscriptionError("empty")
    return samples.astype(np.float32) / 32768.0


def _worker(container, model):
    raw = sys.stdin.buffer.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES or container not in CODECS:
        raise WebTranscriptionError("invalid")
    samples = _decode(raw, container)
    from faster_whisper import WhisperModel
    engine = WhisperModel(model, device="cpu", compute_type="int8", local_files_only=True, cpu_threads=4)
    segments, _ = engine.transcribe(samples, beam_size=3, condition_on_previous_text=False, vad_filter=True)
    text = "".join(segment.text for segment in segments).strip()
    if not text or len(text) > 20_000:
        raise WebTranscriptionError("empty")
    return {"text": text}


if __name__ == "__main__" and len(sys.argv) == 4 and sys.argv[1] == "--worker":
    try:
        print(json.dumps(_worker(sys.argv[2], sys.argv[3])))
    except WebTranscriptionError as exc:
        print(json.dumps({"error": exc.code}))
