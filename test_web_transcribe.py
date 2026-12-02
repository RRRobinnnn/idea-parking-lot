import base64
import importlib.util
import io
import subprocess
from pathlib import Path
import unittest
from unittest.mock import patch

import web_transcribe as voice


def upload(raw, mime):
    return {"audio": base64.b64encode(raw).decode("ascii"), "mime": mime}


class VoiceInputTest(unittest.TestCase):
    def test_invalid_input_and_size(self):
        for data in (None, {}, {"audio": "!", "mime": "audio/mp4"}, upload(b"plain", "audio/webm"),
                     upload(b"RIFFxxxxWAVE", "text/html")):
            with self.assertRaises(voice.WebTranscriptionError) as error:
                voice.transcribe(data)
            self.assertEqual(error.exception.status, 400)
        with self.assertRaises(voice.WebTranscriptionError) as error:
            voice.transcribe(upload(b"Y" * (voice.MAX_BYTES + 1), "audio/mp4"))
        self.assertEqual(error.exception.status, 413)

    def test_busy_and_timeout_release(self):
        with voice.ACTIVE:
            with self.assertRaises(voice.WebTranscriptionError) as error:
                voice.transcribe({})
            self.assertEqual(error.exception.status, 429)
        with patch.object(voice, "_runtime", return_value=(Path("/python"), Path("/model"))), \
             patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("cmd", 90)):
            with self.assertRaises(voice.WebTranscriptionError) as error:
                voice.transcribe(upload(b"RIFFxxxxWAVE", "audio/wav"))
            self.assertEqual(error.exception.status, 504)
        self.assertTrue(voice.ACTIVE.acquire(blocking=False))
        voice.ACTIVE.release()


@unittest.skipUnless(importlib.util.find_spec("av") and importlib.util.find_spec("numpy"), "requires local speech runtime")
class AudioDecodeTest(unittest.TestCase):
    def encode(self, output_format, codec, seconds):
        import av
        import numpy as np
        from fractions import Fraction

        buf = io.BytesIO()
        rate = 48_000
        samples = (np.sin(np.arange(960) * 2 * np.pi * 440 / rate) * 4000).astype(np.int16)
        with av.open(buf, mode="w", format=output_format) as output:
            track = output.add_stream(codec, rate=rate)
            track.layout = "mono"
            for i in range(seconds * 50):
                frame = av.AudioFrame.from_ndarray(samples[None, :], format="s16", layout="mono")
                frame.sample_rate = rate
                frame.time_base = Fraction(1, rate)
                frame.pts = 960 * i
                for packet in track.encode(frame):
                    output.mux(packet)
            for packet in track.encode(None):
                output.mux(packet)
        return buf.getvalue()

    def test_browser_containers(self):
        for fmt, codec, mime in [("webm", "libopus","audio/webm;codecs=opus"), ("mp4","aac","audio/mp4"),
                                 ("ogg","libopus","audio/ogg")]:
            with self.subTest(fmt=fmt):
                container, raw = voice._unpack(upload(self.encode(fmt, codec, 1), mime))
                samples = voice._decode(raw, container)
                self.assertTrue(15_000 <= len(samples) <= 17_000)

    def test_small_compressed_long_recording(self):
        raw = self.encode("webm", "libopus", 67)
        self.assertLess(len(raw), voice.MAX_BYTES)
        with self.assertRaises(voice.WebTranscriptionError) as error:
            voice._decode(raw, "matroska")
        self.assertEqual(error.exception.code, "duration")
