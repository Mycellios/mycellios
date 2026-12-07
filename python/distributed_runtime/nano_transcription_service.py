"""Reservation-gated Nano service. Native inference runs in an owned child over pipes."""

import ctypes
import hashlib
import json
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
import threading

from nano_transcription_engine import (
    LANGUAGE_FILE, LANGUAGE_SHA256, MODEL_FILE, MODEL_SHA256,
    NANO_MODEL, NanoSession, SUPPORTED_LANGUAGES, verify_file,
)

DIGEST = "sha256:" + MODEL_SHA256
PRECISION = "q8_0"
MAX_INPUT = 1_300_000
MAX_OUTPUT = 32_768
CUDA_FILES = {
    "crispasr.dll": "a4008cd699d033573dd9698d1aa860b16eacf7ba75e33277fdc58e14cf0742d8",
    "whisper.dll": "a4008cd699d033573dd9698d1aa860b16eacf7ba75e33277fdc58e14cf0742d8",
    "cublas64_12.dll": "01d8172b25d8e2d2cb6a276e76e719f5908c6124f484c8c8ca310fbe7b6634f3",
    "cublasLt64_12.dll": "0d59d264782cec2782b9ac72483e53c9ba485a9d3a1e19b34071a17b8152102e",
    "cudart64_12.dll": "d954ca542b3b6bcf03cc2b798a7d00051501cf734ca751050e986af505cf9dad",
    "ggml-base.dll": "118c99e6ca9ca42397f68ed27adff9feb84745d90acb47ca6c140cda0be0e5a1",
    "ggml-cpu.dll": "b3d3ccbabb55a32b08f6c7cd7676a7868b14101ac62cb4489604a600175243e0",
    "ggml-cuda.dll": "c3b1d938adda96abfbce3a2d6cd0818b32a71a1d5cdf5b07320bee3926a700a8",
    "ggml.dll": "553379a461802aeb9f61edafb7032e6982511ab26f99a94bf099bc9b1a2b5e86",
}
RUNTIME_FILES = ("nano_transcription_engine.py", "transcription_engine.py", "speech_service.py")


def sha(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def artifact_identity():
    manifest = {"models": {MODEL_FILE: MODEL_SHA256, LANGUAGE_FILE: LANGUAGE_SHA256},
                "dlls": CUDA_FILES,
                "python": {name: sha(Path(__file__).with_name(name)) for name in RUNTIME_FILES}}
    return hashlib.sha256(json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def run_child(assets, binaries):
    directory = Path(binaries)
    if {file.name for file in directory.glob("*.dll")} != set(CUDA_FILES):
        raise ValueError("nano_unexpected_dll_inventory")
    for name, digest in CUDA_FILES.items():
        verify_file(directory / name, digest)
    with os.add_dll_directory(str(directory)):
        lib = ctypes.CDLL(str(directory / "crispasr.dll"))
        session = NanoSession(lib, assets, cuda=True)
        try:
            print('{"ready":true}', flush=True)
            while request := sys.stdin.buffer.readline(MAX_INPUT + 1):
                if len(request) > MAX_INPUT:
                    break
                try:
                    language, text = session.transcribe(json.loads(request))
                    print(json.dumps({"language": language, "text": text}), flush=True)
                except ValueError:
                    print('{"invalid":true}', flush=True)
        finally:
            session.close()


class NanoCudaEngine:
    def __init__(self, assets, binaries, keeper):
        import tiktoken

        self.keeper = keeper
        self.config = keeper.config
        self.device = self.config["deviceName"]
        self.digest = DIGEST
        self.artifacts = artifact_identity()
        if (self.config["modelId"] != NANO_MODEL or self.config["modelDigest"] != DIGEST
                or self.config["memoryMiB"] != 2048 or self.config["artifactsSha256"] != self.artifacts
                or self.config["gpuCoreSourceSha256"] != sha(Path(__file__))
                or self.config["guardSourceSha256"] != sha(Path(__file__).with_name("replica_gpu_guard.py"))):
            raise RuntimeError("nano_configuration_identity_mismatch")
        keeper.check(force=True)
        self.tokenizer = tiktoken.get_encoding("cl100k_base")
        self.lock = threading.Lock()
        self.messages = queue.Queue()
        self.backend = threading.Event()
        self.physical_device = threading.Event()
        env = {k: v for k, v in os.environ.items()
               if not k.upper().startswith(("CRISPASR_", "GGML_", "CUDA_", "NVIDIA_"))}
        env.update(NVIDIA_TF32_OVERRIDE="0", CUDA_VISIBLE_DEVICES="0", PYTHONNOUSERSITE="1")
        self.process = subprocess.Popen(
            [sys.executable, "-u", str(Path(__file__).resolve()), "--child",
             str(Path(assets).resolve()), str(Path(binaries).resolve())],
            cwd=Path(binaries).resolve(), env=env, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW,
        )
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=self._observe_device, daemon=True).start()
        try:
            if self._next(45) != {"ready": True} or not self.backend.wait(2) or not self.physical_device.is_set():
                raise RuntimeError("nano_cuda_device_unverified")
            keeper.check(force=True)
        except BaseException:
            self.close()
            raise

    def _read(self):
        while line := self.process.stdout.readline(MAX_OUTPUT + 1):
            if len(line) > MAX_OUTPUT or self.messages.qsize() > 1:
                break
            self.messages.put(line)
        self.messages.put(None)

    def _observe_device(self):
        # Read success markers only. Native stderr, including any payload data, is discarded.
        device = re.compile(rb"^  Device 0: " + re.escape(self.device.encode()) + rb",")
        backend = re.compile(rb"^cohere_v2: encoder .* backend CUDA0\r?$")
        for line in self.process.stderr:
            if device.match(line):
                self.physical_device.set()
            if backend.match(line.rstrip(b"\n")):
                self.backend.set()

    def _next(self, timeout):
        try:
            data = self.messages.get(timeout=timeout)
            if data is not None:
                return json.loads(data)
        except (queue.Empty, ValueError):
            pass
        raise RuntimeError("nano_response_unavailable")

    def close(self):
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait(timeout=5)

    def execution(self):
        if self.process.poll() is not None:
            raise RuntimeError("nano_process_exited")
        lease = self.keeper.check(force=True)
        return {"deviceType": "gpu", "backend": "cuda", "deviceName": self.device,
                "precision": PRECISION, "fallback": False, "tf32": False,
                "gpuCoreSourceSha256": self.config["gpuCoreSourceSha256"],
                "guardSourceSha256": self.config["guardSourceSha256"], "artifactsSha256": self.artifacts,
                "reservation": {"id": lease["id"], "nodeId": self.config["nodeId"],
                                "consumerId": self.config["consumerId"], "memoryMiB": self.config["memoryMiB"],
                                "expiresAt": lease["expiresAt"]}}

    def transcribe(self, body):
        if not self.lock.acquire(False):
            raise BlockingIOError("transcription_capacity_exhausted")
        try:
            self.execution()
            try:
                self.process.stdin.write(json.dumps(body, separators=(",", ":")).encode() + b"\n")
                self.process.stdin.flush()
                result = self._next(20)
            except Exception:
                self.close()
                raise RuntimeError("nano_response_unavailable") from None
            self.execution()
            if not isinstance(result, dict) or set(result) != {"language", "text"}:
                raise ValueError("invalid_audio_or_transcript")
            language, text = result["language"], result["text"]
            if language not in SUPPORTED_LANGUAGES or body["language"] not in ("auto", language):
                raise ValueError("audio_language_mismatch")
            count = len(self.tokenizer.encode_ordinary(text))
            if not 1 <= count <= 1024:
                raise ValueError("no_valid_transcript")
            envelope = {"schema": "mycellios-transcription/1", "model": NANO_MODEL,
                        "audio_sha256": body["audio"]["sha256"], "language": language,
                        "requested_language": body["language"], "text": text,
                        "usage": {"input_tokens": count, "output_tokens": 0, "tokenizer": "cl100k_base"}}
            return {"model": NANO_MODEL, "content": json.dumps(envelope, ensure_ascii=False, separators=(",", ":")),
                    "input_tokens": count, "tokenizer": "cl100k_base"}
        finally:
            self.lock.release()


def serve_main():
    from speech_service import WhisperSlot, legacy_handler, reservation_keeper, start_server, supervise

    class NanoSlot(WhisperSlot):
        model = NANO_MODEL

        def confirm(self):
            super().confirm()
            if self.engine is not None and self.engine.process.poll() is not None:
                raise RuntimeError("nano_process_exited")

        def unload(self):
            with self.lock:
                engine = self.engine
                self.engine = None
            if engine is not None:
                engine.close()

    keeper = reservation_keeper(os.environ["MYCELLIOS_TRANSCRIPTION_GPU_CONFIG"])
    slot = NanoSlot(loader=lambda: NanoCudaEngine(os.environ["MYCELLIOS_NANO_ASSETS"],
                                                  os.environ["MYCELLIOS_NANO_BINARIES"], keeper), keeper=keeper)
    server = start_server(legacy_handler(slot), 8896)
    try:
        supervise(slot)
    finally:
        server.shutdown()
        slot.unload()


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--child":
        try:
            run_child(*sys.argv[2:])
        except Exception:
            sys.exit(1)
    else:
        serve_main()
