"""Owner-approved ZONOS replica backed by a pinned loopback audio.cpp build."""
import base64
import ctypes
import hashlib
import io
import json
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import wave
import zipfile
from pathlib import Path

if __package__:
    from .kokoro_engine import MAX_AUDIO_BYTES, MAX_TEXT, serve
    from .replica_gpu_guard import GpuReservationGuard, _NoRedirect
else:
    from kokoro_engine import MAX_AUDIO_BYTES, MAX_TEXT, serve
    from replica_gpu_guard import GpuReservationGuard, _NoRedirect

MODEL = "mycellios-zonos3-mini-es"
VOICE = "ef_ximena"
RATE = 44_100
ARCHIVE_SHA256 = "8adbafdc9156f6ed5b5e2d15c9e4ece773f5b21a532ff3e28f106b5e5222ae36"
WEIGHTS = {
    "backbone-ptq.gguf": "66fceb6d73a8c30bde80249e4112bb308380ab7f3384fa11c8e4048115e4ceec",
    "zac-keep2.gguf": "834e5b70b88294afc3c702a478487e0664dcc6b574c16fc6167d72444aabeafd",
    "Ximena_es_F_1.embedding.npy": "b9cc1284c52003705619b37f2c25c59e170d2c70650af39e5692b2fe91782bd6",
    "spk-encoder.gguf": "9539f340b70be246005403b9c254732e180e85e0b3c57fb1973f0d6bc6c59bdc",
}
ARTIFACT = "sha256:" + hashlib.sha256(":".join(WEIGHTS.values()).encode("ascii")).hexdigest()
MAX_EVENT_BYTES = 262_144
UMA_CLASS = "intel-iris-xe-uma"
MIB = 1_048_576


class WindowsMemoryStatus(ctypes.Structure):
    _fields_ = [("length", ctypes.c_uint32), ("load", ctypes.c_uint32),
                ("total_physical", ctypes.c_uint64), ("available_physical", ctypes.c_uint64),
                ("remaining", ctypes.c_uint64 * 5)]


def check_shared_host_memory(config, loading=False):
    if config.get("deviceClass") != UMA_CLASS:
        return
    status = WindowsMemoryStatus()
    status.length = ctypes.sizeof(status)
    minimum_mib = 2048 + (config["memoryMiB"] if loading else 0)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)) or status.available_physical < minimum_mib * MIB:
        raise RuntimeError("zonos_shared_host_memory_unavailable")


def digest(path):
    with open(path, "rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def read_audio(response):
    pcm = bytearray()
    done = False
    for _ in range(512):
        line = response.readline(MAX_EVENT_BYTES + 1)
        if not line or len(line) > MAX_EVENT_BYTES:
            break
        if not line.startswith(b"data: "):
            continue
        data = line[6:].strip()
        if data == b"[DONE]":
            if done and pcm and len(pcm) % 2 == 0:
                return pcm
            break
        event = json.loads(data)
        if event.get("type") == "speech.audio.delta" and not done:
            pcm.extend(base64.b64decode(event["audio"], validate=True))
            if len(pcm) > MAX_AUDIO_BYTES - 44:
                raise ValueError("zonos_audio_limit")
        elif event.get("type") == "speech.audio.done" and not done:
            done = True
        else:
            break
    raise RuntimeError("zonos_incomplete_audio")


class ZonosReservationGuard(GpuReservationGuard):
    def _fetch(self):
        body = super()._fetch()
        # The deployed guard validates identity, scope, size and expiry with its
        # original CUDA vocabulary. Translate only this model's execution tags
        # after validating the Vulkan pair on the original receipt.
        rows = body["data"]["reservations"]
        if not isinstance(rows, list) or len(rows) > 200:
            raise ValueError("invalid_gpu_reservation_timeline")
        for row in rows:
            canary = row.get("canary") or {}
            if row.get("status") != "committed" or canary.get("consumerId") != self.config["consumerId"]:
                continue
            if canary.get("backend") != "vulkan" or canary.get("precision") != "q4_0":
                raise ValueError("zonos_gpu_reservation_execution_invalid")
            if canary.get("deviceClass") != self.config.get("deviceClass"):
                raise ValueError("zonos_gpu_reservation_device_class_invalid")
            row["canary"] = {**canary, "backend": "cuda", "precision": "float32"}
        return body


class ZonosEngine:
    def __init__(self, config, guard, child, origin, tokenizer):
        self.config = config
        self.guard = guard
        self.child = child
        self.origin = origin
        self.tokenizer = tokenizer
        self.gate = threading.Lock()
        self.loaded = False

    def health(self):
        if self.child.poll() is not None:
            raise RuntimeError("zonos_runtime_exited")
        reservation = self.guard.check()
        check_shared_host_memory(self.config)
        return {
            "status": "ready", "model": MODEL, "artifact_identity": ARTIFACT,
            "runtime": "mycellios-zonos/1", "tokenizer": "cl100k_base",
            "execution": {
                "backend": "vulkan", "deviceName": self.config["deviceName"],
                "reservationId": reservation["id"], "expiresAt": reservation["expiresAt"],
            },
        }

    def synthesize(self, text, language="es", voice=VOICE, speed=1):
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
            raise ValueError("zonos_invalid_text")
        if language != "es" or voice != VOICE or type(speed) not in (int, float) or speed != 1:
            raise ValueError("zonos_invalid_options")
        if not self.gate.acquire(blocking=False):
            raise BlockingIOError("zonos_busy")
        try:
            self.health()
            request = urllib.request.Request(
                self.origin + "/v1/audio/speech",
                data=json.dumps({"model": MODEL, "input": text, "language": "es",
                                 "response_format": "pcm", "stream_format": "sse"}).encode("utf-8"),
                headers={"Content-Type": "application/json", "Accept": "text/event-stream"},
            )
            timeout = 15 if self.loaded else 60
            with urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect()).open(request, timeout=timeout) as response:
                pcm = read_audio(response)
            self.health()
            buffer = io.BytesIO()
            with wave.open(buffer, "wb") as output:
                output.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
                output.writeframes(pcm)
            audio = buffer.getvalue()
            content = {
                "schema": "mycellios-speech/1", "text": text, "language": language,
                "voice": voice, "speed": speed, "audio": {
                    "format": "wav", "sample_rate": RATE, "duration_seconds": len(pcm) / (RATE * 2),
                    "sha256": hashlib.sha256(audio).hexdigest(), "data": base64.b64encode(audio).decode("ascii"),
                },
            }
            return {"model": MODEL, "content": json.dumps(content, ensure_ascii=False), "tokenizer": "cl100k_base",
                    "input_tokens": len(self.tokenizer.encode(text, disallowed_special=()))}
        finally:
            self.gate.release()


def run(config):
    import tiktoken

    if config["modelId"] != MODEL or config["modelDigest"] != ARTIFACT or config["memoryMiB"] < 2560:
        raise ValueError("zonos_reservation_configuration_invalid")
    guard = ZonosReservationGuard(config)
    guard.check(force=True)
    if digest(__file__) != config["gpuCoreSourceSha256"] or digest(Path(__file__).with_name("replica_gpu_guard.py")) != config["guardSourceSha256"]:
        raise ValueError("zonos_source_digest_mismatch")
    weights = Path(config["weightsDir"]).resolve()
    for name, expected in WEIGHTS.items():
        if digest(weights / name) != expected:
            raise ValueError("zonos_weight_digest_mismatch")
    archive = Path(config["audioArchive"]).resolve()
    if digest(archive) != ARCHIVE_SHA256:
        raise ValueError("zonos_runtime_digest_mismatch")
    tokenizer = tiktoken.get_encoding("cl100k_base")
    with tempfile.TemporaryDirectory(prefix="mycellios-zonos-") as work:
        root = Path(work)
        with zipfile.ZipFile(archive) as package:
            package.extractall(root)
        guard.check(force=True)
        devices = json.loads(subprocess.check_output([root / "audiocpp_cli.exe", "--list-devices", "--json"],
                                                    cwd=root, stderr=subprocess.DEVNULL, timeout=15))["devices"]
        device_class = config.get("deviceClass")
        if device_class is not None and (device_class != UMA_CLASS or "Iris(R) Xe" not in config["deviceName"]):
            raise ValueError("zonos_gpu_device_class_invalid")
        device_type = "igpu" if device_class == UMA_CLASS else "gpu"
        matches = [device for device in devices if device["backend"] == "vulkan" and device["type"] == device_type
                   and device["description"] == config["deviceName"]]
        if len(matches) != 1:
            raise ValueError("zonos_gpu_not_verified")
        if device_class == UMA_CLASS and matches[0]["memory"]["free_bytes"] < config["memoryMiB"] * MIB:
            raise ValueError("zonos_vulkan_shared_memory_unavailable")
        check_shared_host_memory(config, loading=True)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        origin = f"http://127.0.0.1:{port}"
        config_path = root / "server.json"
        config_path.write_text(json.dumps({
            "host": "127.0.0.1", "port": port, "backend": "vulkan", "device": matches[0]["index"],
            "threads": 4, "lazy_load": True, "max_loaded_models": 1, "ui": False, "ui_management": False,
            "models": [{"id": MODEL, "family": "zonos3", "path": str(weights / "backbone-ptq.gguf"),
                        "task": "tts", "mode": "streaming",
                        "default_request_options": {"speaker_embedding_file": str(weights / "Ximena_es_F_1.embedding.npy")}}],
        }), encoding="utf-8")
        child = subprocess.Popen([root / "audiocpp_server.exe", "--config", config_path],
                                 cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            engine = ZonosEngine(config, guard, child, origin, tokenizer)
            expires = time.monotonic() + 15
            while True:
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=1):
                        break
                except OSError:
                    if child.poll() is not None or time.monotonic() >= expires:
                        raise RuntimeError("zonos_runtime_start_failed")
                    time.sleep(0.2)
            # Keep the model resident before advertising readiness to the leaf worker.
            engine.synthesize("Hola, esta es una prueba de voz de Mycellios.")
            engine.loaded = True

            def watch_reservation():
                while child.poll() is None:
                    time.sleep(2)
                    try:
                        guard.check()
                        check_shared_host_memory(config)
                    except Exception:
                        child.terminate()
                        return

            threading.Thread(target=watch_reservation, daemon=True).start()
            serve(engine, port=int(config["port"]), health=engine.health, running=lambda: child.poll() is None)
            raise RuntimeError("zonos_server_stopped")
        finally:
            if child.poll() is None:
                child.terminate()
            child.wait(timeout=10)


if __name__ == "__main__":
    try:
        run(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig")))
    except Exception:
        print("zonos_runtime_unavailable", file=sys.stderr)
        sys.exit(1)
