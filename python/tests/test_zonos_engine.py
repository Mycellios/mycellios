import base64
import io
import json
import unittest

from distributed_runtime.zonos_engine import ARTIFACT, read_audio


def delta(pcm):
    return b"data: " + json.dumps({
        "type": "speech.audio.delta", "audio": base64.b64encode(pcm).decode("ascii"),
    }).encode("ascii") + b"\n\n"


DONE = b'data: {"type":"speech.audio.done"}\n\ndata: [DONE]\n\n'


class ZonosAudioTests(unittest.TestCase):
    def test_requires_complete_audio_stream(self):
        self.assertEqual(read_audio(io.BytesIO(delta(b"\x01\x00") + delta(b"\x02\x00") + DONE)), b"\x01\x00\x02\x00")
        for stream in (delta(b"\x01\x00"), DONE, delta(b"\x01") + DONE,
                       delta(b"\x01\x00") + b'data: {"type":"error"}\n\n' + DONE):
            with self.subTest(stream=stream), self.assertRaisesRegex(RuntimeError, "zonos_incomplete_audio"):
                read_audio(io.BytesIO(stream))

    def test_bounds_valid_pcm(self):
        with self.assertRaisesRegex(ValueError, "zonos_audio_limit"):
            read_audio(io.BytesIO(delta(b"\x01\x00" * 60_000) * 9 + DONE))

    def test_digest_matches_the_native_catalog(self):
        self.assertEqual(ARTIFACT, "sha256:d1a9fc596751e54029a660a84c6028bbb5291d29045ce2a93bdbbef8f01fa75c")
