"""Transcribe one private local recording using an already downloaded model."""
import os
import sys

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

from faster_whisper import WhisperModel


if __name__ == "__main__":
    model_dir, recording = sys.argv[1:]
    engine = WhisperModel(model_dir, device="cpu", compute_type="int8", local_files_only=True, cpu_threads=4)
    segments, _ = engine.transcribe(recording, beam_size=3, condition_on_previous_text=False)
    print("".join(segment.text for segment in segments).strip())
