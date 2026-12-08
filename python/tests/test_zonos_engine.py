import base64
import io
import json
import unittest
from unittest.mock import patch

from distributed_runtime.zonos_engine import (
    ARTIFACT, GpuReservationGuard, ZonosReservationGuard, check_shared_host_memory, read_audio,
)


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

    def test_guard_requires_vulkan_on_the_original_zonos_reservation(self):
        guard = ZonosReservationGuard.__new__(ZonosReservationGuard)
        guard.config = {"consumerId": "zonos"}
        row = {"status": "committed", "canary": {
            "consumerId": "zonos", "backend": "cuda", "precision": "float32",
        }}
        with patch.object(GpuReservationGuard, "_fetch", return_value={"data": {"reservations": [row]}}):
            with self.assertRaisesRegex(ValueError, "zonos_gpu_reservation_execution_invalid"):
                guard._fetch()
            row["canary"].update(backend="vulkan", precision="q4_0")
            self.assertEqual(guard._fetch()["data"]["reservations"][0]["canary"]["backend"], "cuda")

    def test_shared_memory_requires_headroom_in_addition_to_the_reserved_model(self):
        config = {"deviceClass": "intel-iris-xe-uma", "memoryMiB": 2560}

        def snapshot(status):
            status._obj.available_physical = 4096 * 1_048_576
            return True

        with patch("distributed_runtime.zonos_engine.ctypes.windll", create=True) as windows:
            windows.kernel32.GlobalMemoryStatusEx.side_effect = snapshot
            with self.assertRaisesRegex(RuntimeError, "zonos_shared_host_memory_unavailable"):
                check_shared_host_memory(config, loading=True)
            check_shared_host_memory(config)
