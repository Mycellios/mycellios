"""Stage runner that executes a sealed native GGUF package through llama.cpp.

The runner keeps the existing stage contract (BEGIN, BEGIN_FROM, forward,
TRUNCATE, END) and delegates execution to ``llama_cpp_executor.py`` in a Torch-free child
process. It verifies the package exactly as the Torch native GGUF runner does,
derives the llama.cpp view (``llama_cpp_view.py``) and converts tensors at the
process boundary.

Not supported, and therefore not advertised: physical speculative trees
(``fork_request``/``promote_request``), activation checkpoints and multi-request
physical batches. The stage and engine already treat those capabilities as
optional and reject configurations that need them.

A stage on the CPU can be interruptible: a long input then gives way to the
words of the other requests between two operations (``give_way.py``).
"""

from __future__ import annotations

from contextlib import nullcontext, suppress
from dataclasses import dataclass
import json
import os
from pathlib import Path
import platform
import queue
import subprocess
import sys
import threading
import time
from typing import Any, Callable

import numpy as np
import torch

from . import llama_cpp_executor as protocol
from .checkpoint_control import CHECKPOINT_TOKEN_ENV, StageCheckpointControl
from .executor_abi import build_stage_executor_manifest
from .llama_cpp_profile import live_profile_args, profile_stage
from .llama_cpp_runtime import PINNED_BUILDS
from .llama_cpp_view import LlamaCppView, _ensure_view_from_inspection
from .model import StageModelSpec
from .native_gguf import NativeGgufError, NativeGgufStagePackage, inspect_native_gguf_stage

DEFAULT_BUILD = "llama.cpp-b12613-win-vulkan-x64"
# Verification waves are at most MAX_DRAFT_TOKENS + 1 = 17 positions. Longer
# inputs are prompt prefill, which speculative and plain decoding run alike.
EXACT_WINDOW_TOKENS = 17
SELF_TEST_POSITIONS = 17
MAX_EXECUTOR_SEQUENCES = 4
# How often a long input lets its caller look for something shorter.
GIVE_WAY_SECONDS = 0.001


@dataclass(frozen=True, slots=True)
class LlamaCppExecutorConfig:
    """Node-local settings for executing native GGUF stages with llama.cpp."""

    build_dir: str
    view_cache: str
    build: str = DEFAULT_BUILD
    gpu_layers: int = 0
    max_sequences: int = 4
    context_tokens: int = 4096
    batch_tokens: int = 512
    compact_cpu: bool = False
    interruptible: bool = False  # long inputs give way to the words of others
    waiting_tokens: int = 0  # of the conversations that wait outside the sequences

    def __post_init__(self) -> None:
        if not isinstance(self.build_dir, str) or not self.build_dir.strip():
            raise ValueError("llama.cpp build directory cannot be empty")
        if not isinstance(self.view_cache, str) or not self.view_cache.strip():
            raise ValueError("llama.cpp view cache cannot be empty")
        if self.build not in PINNED_BUILDS:
            raise ValueError(f"llama.cpp build {self.build!r} is not pinned")
        if type(self.compact_cpu) is not bool:
            raise ValueError("llama.cpp compact_cpu is invalid")
        if type(self.interruptible) is not bool or (self.interruptible and (self.gpu_layers or not self.compact_cpu)):
            raise ValueError("llama.cpp inputs can only be interrupted on a compact CPU stage")
        for name, minimum in (
            ("gpu_layers", 0), ("waiting_tokens", 0), ("max_sequences", 1), ("context_tokens", 1), ("batch_tokens", 1)
        ):
            value = getattr(self, name)
            if not isinstance(value, int) or isinstance(value, bool) or value < minimum:
                raise ValueError(f"llama.cpp {name} is invalid")
        if self.max_sequences > MAX_EXECUTOR_SEQUENCES or not 128 <= self.context_tokens <= 1_048_576:
            raise ValueError("llama.cpp sequence or context budget is invalid")


class LlamaCppExecutorError(RuntimeError):
    """The llama.cpp child process refused or failed an operation."""


class _YieldToInference(Exception):
    """Discard an interrupted timing series and retry after the request ends."""


class LlamaCppStageRunner:
    """One native GGUF stage executed by a pinned llama.cpp child process."""

    loader = "native-gdlp-gguf-stage-llama-cpp"
    # Interruptible stages only: what to run while a long input does, and how
    # many of them run, each one in the pauses of the one before.
    _meanwhile: Callable[[int], None] | None = None
    _paused = 0
    _receiver: threading.Thread | None = None

    def __init__(
        self, spec: StageModelSpec, package_root: str, package_id: str, config: LlamaCppExecutorConfig,
        *, calibrated: bool = True,
    ) -> None:
        package, source = inspect_native_gguf_stage(
            package_root,
            expected_package_id=package_id,
            expected_layer_start=spec.layer_start,
            expected_layer_end=spec.layer_end,
            expected_total_layers=spec.total_layers,
        )
        if package.architecture == "lfm2":
            raise NativeGgufError("LFM2 requires the magnitude-lfm2 executor")
        for field, expected, actual in (
            ("artifact identity", spec.artifact_identity, package.artifact_identity),
            ("package identity", spec.stage_package_identity, package.package_identity),
            ("canonical model source", spec.canonical_model_source, package.model_source),
            ("canonical model revision", spec.canonical_model_revision, package.model_revision),
        ):
            if expected != actual:
                raise NativeGgufError(f"stage {field} differs from the native GGUF package")
        self.spec = spec
        self.config = config
        view = _ensure_view_from_inspection(package, source, config.view_cache)
        self.package_id = package.package_id
        self.source_gguf_sha256 = package.source_gguf_sha256
        self.kv_bytes_per_token = view.kv_bytes_per_token
        self._lock = threading.RLock()
        self._admission = threading.Lock()
        self._profile_thread: int | None = None
        self._profile_control: StageCheckpointControl | None = None
        # The workspace holds one endpoint, which belongs to the stage of the route.
        self._calibrated = calibrated
        self._positions: dict[int, int] = {}
        child_config = {
            "build": config.build,
            "build_dir": config.build_dir,
            "view": str(view.path),
            "head": spec.layer_start == 0,
            "output_layer": view.output_block,
            "gpu_layers": config.gpu_layers,
            "threads": spec.threads,
            "context_tokens": config.context_tokens,
            "batch_tokens": config.batch_tokens,
            "max_sequences": config.max_sequences,
            "compact_cpu": config.compact_cpu,
            "interruptible": config.interruptible,
            "waiting_tokens": config.waiting_tokens,
            "exact_window": EXACT_WINDOW_TOKENS,
            "self_test_positions": SELF_TEST_POSITIONS,
        }
        executor = Path(protocol.__file__).resolve()
        self._process = subprocess.Popen(
            [sys.executable, "-I", "-B", str(executor), json.dumps(child_config)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL if os.environ.get("MYCELLIOS_LLAMA_CPP_LOG") != "1" else None,
        )
        try:
            self._accept_executor(package, view)
        except BaseException:
            self._shutdown_executor(graceful=False)
            raise

    def _accept_executor(self, package: NativeGgufStagePackage, view: LlamaCppView) -> None:
        spec, config = self.spec, self.config
        status, kind, _rows, payload = self._receive()
        info = json.loads(payload) if kind == protocol.KIND_JSON else {}
        if status != protocol.STATUS_OK:
            raise LlamaCppExecutorError(str(info.get("error", "llama.cpp executor failed to start")))
        self.info = info
        self.hidden_size = int(info["hidden_size"])
        self.parameter_bytes = int(view.path.stat().st_size)
        self.tail = bool(info["tail"])
        if self.tail != spec.last:
            raise NativeGgufError("llama.cpp view role differs from the stage range")
        self.executor_manifest = build_stage_executor_manifest(
            engine="llama.cpp",
            engine_version=str(info["runtime_abi"]),
            adapter=f"llama-cpp-{package.architecture}",
            model_identity=package.artifact_identity,
            model_source=package.model_source,
            model_revision=package.model_revision,
            artifact_format="gdlp-layer-gguf",
            layer_start=spec.layer_start,
            layer_end=spec.layer_end,
            total_layers=spec.total_layers,
            hidden_size=self.hidden_size,
            activation_dtype="float32",
            activation_codecs=("fp32", "fp16", "int8", "int8-grouped", "int8-hadamard"),
            max_context_tokens=config.context_tokens,
            device_kinds=("gpu",) if info["backend"] != "cpu" else ("cpu",),
            compute_apis=("llama.cpp",),
            weight_dtypes=("gguf-quantized",),
            features=("layer-range", "rank-local-kv", "rollback"),
        )
        if config.interruptible:
            self._start_receiver()
        workspace = os.environ.get("MYCELLIOS_EXECUTOR_WORKSPACE")
        if self._calibrated and workspace and os.environ.get(CHECKPOINT_TOKEN_ENV):
            self._profile_control = StageCheckpointControl(workspace, self, profile_only=self._profile_idle)

    def _profile_idle(self, header: dict[str, Any], check_caller: Callable[[], None]) -> dict[str, object]:
        args = live_profile_args(self, header)

        def check() -> None:
            check_caller()
            if self._admission.locked():
                raise _YieldToInference

        while True:
            check_caller()
            with self._lock:
                # Both live requests and retained KV own positions. Never evict
                # or borrow one to measure, even if another slot looks free.
                if not self._positions and not self._admission.locked():
                    self._profile_thread = threading.get_ident()
                    try:
                        return profile_stage(self, self.kv_bytes_per_token, args, check=check)
                    except _YieldToInference:
                        pass  # profile_stage ends its synthetic request in finally
                    finally:
                        self._profile_thread = None
            time.sleep(0.05)

    # Lifecycle ------------------------------------------------------------

    @property
    def alive(self) -> bool:
        """False once the executor has stopped. No request will work after that."""

        return self._process.poll() is None

    def begin(self, request_id: int) -> None:
        # Advertise a waiting user before blocking on the per-runner lock.
        # A calibration yields at its next sample boundary.
        synthetic = self._profile_thread == threading.get_ident()
        with nullcontext() if synthetic else self._admission, self._lock:
            self._call(protocol.OP_BEGIN, request_id)
            self._positions[request_id] = 0

    def begin_from(self, request_id: int, source_request_id: int, token_count: int) -> None:
        """Begin with a copy of the first positions of another request."""

        with self._admission, self._lock:
            self._position(source_request_id)
            self._call(
                protocol.OP_BEGIN_FROM, request_id, arg=int(token_count),
                payload=protocol.SOURCE_REQUEST_ID.pack(source_request_id),
            )
            self._positions[request_id] = int(token_count)

    def end(self, request_id: int) -> None:
        with self._lock:
            if request_id in self._positions:
                self._call(protocol.OP_END, request_id)
                del self._positions[request_id]

    def sequence_length(self, request_id: int) -> int:
        with self._lock:
            return self._position(request_id)

    def truncate(self, request_id: int, token_count: int) -> None:
        with self._lock:
            self._position(request_id)
            self._call(protocol.OP_TRUNCATE, request_id, arg=int(token_count))
            self._positions[request_id] = int(token_count)

    def close(self) -> None:
        try:
            if self._profile_control is not None:
                self._profile_control.close()
                self._profile_control = None
        finally:
            with self._lock:
                self._shutdown_executor(graceful=True)

    # Execution ------------------------------------------------------------

    def give_way_to(self, meanwhile: Callable[[int], None]) -> bool:
        """Call this again and again while a long input runs, with its request.

        What it runs on the other requests goes before the rest of that input,
        and a long one among them gives way in turn. False when this stage
        cannot interrupt an input.
        """

        if self.config.interruptible:
            self._meanwhile = meanwhile
        return self.config.interruptible

    def forward_ids(self, request_id: int, input_ids: torch.Tensor) -> torch.Tensor:
        """The rows for the next stage. A complete model has none: it only reads."""

        if self.tail and not self.spec.first:
            raise RuntimeError("the last stage of a route needs hidden states")
        values = self._token_values(input_ids)
        mode = protocol.MODE_NONE if self.tail else protocol.MODE_ALL
        with self._lock:
            output = self._run(protocol.OP_TOKENS, request_id, values.tobytes(), mode, len(values))
        if output is None:
            return torch.empty((1, len(values), 0), dtype=torch.float32)
        return torch.from_numpy(output).unsqueeze(0)

    def forward_ids_with_tokens(
        self,
        request_id: int,
        input_ids: torch.Tensor,
        *,
        token_mode: str = "last",
    ) -> tuple[torch.Tensor, int | tuple[int, ...]]:
        if not (self.spec.first and self.tail):
            raise RuntimeError("token projection requires one complete local stage")
        mode = self._mode(token_mode, allow_none=False)
        values = self._token_values(input_ids)
        with self._lock:
            tokens = self._run(protocol.OP_TOKENS, request_id, values.tobytes(), mode, len(values))
        placeholder = torch.empty((1, len(values), 0), dtype=torch.float32)
        return placeholder, self._token_result(tokens, mode)

    def forward_hidden(
        self,
        request_id: int,
        hidden: torch.Tensor,
        *,
        token_mode: str = "last",
    ) -> tuple[torch.Tensor, int | tuple[int, ...] | None]:
        rows = self._hidden_values(hidden)
        count = len(rows)
        if not self.tail:
            with self._lock:
                output = self._run(protocol.OP_HIDDEN, request_id, rows.tobytes(), protocol.MODE_ALL, count)
            return torch.from_numpy(output).unsqueeze(0), None
        mode = self._mode(token_mode, allow_none=True)
        with self._lock:
            tokens = self._run(protocol.OP_HIDDEN, request_id, rows.tobytes(), mode, count)
        return hidden, None if mode == protocol.MODE_NONE else self._token_result(tokens, mode)

    def forward_scores(
        self, request_id: int, values: torch.Tensor, *, all_rows: bool = False
    ) -> np.ndarray:
        """Run token IDs or hidden states in the last stage and score every word
        after the last position, or after each one."""

        if not self.tail:
            raise RuntimeError("only the last stage scores words")
        op, rows = (
            (protocol.OP_TOKENS, self._token_values(values)) if self.spec.first
            else (protocol.OP_HIDDEN, self._hidden_values(values))
        )
        mode = protocol.MODE_ALL_SCORES if all_rows else protocol.MODE_LAST_SCORES
        with self._lock:
            scores = self._run(op, request_id, rows.tobytes(), mode, len(rows))
        if scores is None or len(scores) != (len(rows) if all_rows else 1):
            raise LlamaCppExecutorError("llama.cpp executor returned no scores")
        return scores

    def execution_snapshot(self) -> dict[str, Any]:
        backend = self.info["backend"]
        cpu = backend == "cpu"
        devices = self.info.get("gpu_devices", [])
        return {
            "engine": "llama.cpp",
            "backend": backend,
            "requested_device": "cpu" if self.config.gpu_layers == 0 else "gpu",
            "device": "cpu" if cpu else f"{backend}:0",
            "device_kind": "cpu" if cpu else "gpu",
            "device_name": (platform.processor() or platform.machine() or "CPU") if cpu else (
                devices[0][1] if devices else None
            ),
            "accelerated": not cpu,
            "precision": "gguf-quantized",
            "weight_bytes": self.parameter_bytes,
            "cpuVariant": self.info.get("cpu_variant"),
            "contextTokens": self.config.context_tokens,
            "maxSequences": self.config.max_sequences,
            "waitingTokens": self.config.waiting_tokens,
            "compactCpu": self.config.compact_cpu and self.config.gpu_layers == 0,
            "interruptible": self.config.interruptible,
            "runtimeAbi": self.info.get("runtime_abi"),
            "gpuLayers": self.config.gpu_layers,
            "exactMicroBatchSizes": list(self.info.get("exact_sizes", [])),
            "batchClasses": list(self.info.get("batch_classes", [])),
        }

    # Internals ------------------------------------------------------------

    @staticmethod
    def _mode(token_mode: str, *, allow_none: bool) -> int:
        modes = {"last": protocol.MODE_LAST, "all": protocol.MODE_ALL}
        if allow_none:
            modes["none"] = protocol.MODE_NONE
        if token_mode not in modes:
            raise ValueError(f"unsupported token_mode {token_mode!r}")
        return modes[token_mode]

    @staticmethod
    def _token_values(input_ids: torch.Tensor) -> np.ndarray:
        if input_ids.ndim != 2 or input_ids.shape[0] != 1 or input_ids.shape[1] < 1:
            raise ValueError("input_ids must have shape [1, tokens] with at least one token")
        if input_ids.dtype not in (torch.int32, torch.int64):
            raise TypeError("input_ids must contain integer token IDs")
        return np.ascontiguousarray(input_ids[0].to(device="cpu").numpy().astype(np.int32))

    def _hidden_values(self, hidden: torch.Tensor) -> np.ndarray:
        if hidden.ndim != 3 or hidden.shape[0] != 1 or hidden.shape[2] != self.hidden_size:
            raise ValueError(f"hidden state must have shape [1, tokens, {self.hidden_size}]")
        if not hidden.is_floating_point():
            raise TypeError("hidden state must be floating point")
        return np.ascontiguousarray(hidden[0].detach().to(device="cpu", dtype=torch.float32).numpy())

    @staticmethod
    def _token_result(tokens: np.ndarray | None, mode: int) -> int | tuple[int, ...]:
        if tokens is None or tokens.size < 1:
            raise LlamaCppExecutorError("llama.cpp executor returned no tokens")
        if mode == protocol.MODE_LAST:
            return int(tokens[-1])
        return tuple(int(token) for token in tokens)

    def _position(self, request_id: int) -> int:
        position = self._positions.get(request_id)
        if position is None:
            raise ValueError(f"request {request_id} has not received BEGIN")
        return position

    def _run(self, op: int, request_id: int, payload: bytes, mode: int, count: int) -> np.ndarray | None:
        position = self._position(request_id)
        kind, rows, data = self._call(op, request_id, payload=payload, mode=mode, long=count > EXACT_WINDOW_TOKENS)
        self._positions[request_id] = position + count
        if kind == protocol.KIND_EMPTY:
            return None
        if kind == protocol.KIND_TOKENS:
            return np.frombuffer(data, dtype=np.int32).copy()
        if kind == protocol.KIND_HIDDEN:
            return np.frombuffer(data, dtype=np.float32).reshape(rows, -1).copy()  # states or scores
        raise LlamaCppExecutorError("llama.cpp executor returned an unexpected payload")

    def _call(
        self, op: int, request_id: int, *, payload: bytes = b"", mode: int = 0, arg: int = 0, long: bool = False,
    ) -> tuple[int, int, bytes]:
        process = self._process
        if process.poll() is not None:
            raise LlamaCppExecutorError(f"llama.cpp executor exited with code {process.returncode}")
        # A calibration has its own thread, and nobody else is served from there.
        gives_way = long and self._meanwhile is not None and self._profile_thread is None
        mark = self._paused * protocol.PAUSED
        try:
            protocol.write_request(process.stdin, op | mark, request_id, mode=mode, arg=arg, payload=payload)
            answer = None if gives_way else self._receive()
        except (EOFError, OSError) as error:
            raise LlamaCppExecutorError("llama.cpp executor stopped responding") from error
        status, kind, rows, data = answer or self._receive_giving_way(request_id, self._meanwhile)
        if status != protocol.STATUS_OK:
            message = json.loads(data).get("error", "unknown error") if kind == protocol.KIND_JSON else "unknown error"
            raise LlamaCppExecutorError(f"llama.cpp executor failed: {message}")
        return kind, rows, data

    def _receive(self) -> tuple[int, int, int, bytes]:
        if self._receiver is None:
            return protocol.read_response(self._process.stdout)
        while self._paused not in self._answers:
            self._sort(self._arrived.get())
        return self._answers.pop(self._paused)

    def _start_receiver(self) -> None:
        # The answers to a long input and to what runs meanwhile may come in
        # any order. Each one says how many inputs were paused for it.
        self._arrived: queue.SimpleQueue[tuple[int, int, int, bytes] | Exception] = queue.SimpleQueue()
        self._answers: dict[int, tuple[int, int, int, bytes]] = {}
        self._receiver = threading.Thread(target=self._receive_all, name="llama-cpp-answers", daemon=True)
        self._receiver.start()

    def _receive_giving_way(self, request_id: int, meanwhile: Callable[[int], None]) -> tuple[int, int, int, bytes]:
        mine = self._paused
        self._paused += 1
        try:
            while mine not in self._answers:
                try:
                    self._sort(self._arrived.get(timeout=GIVE_WAY_SECONDS))
                except queue.Empty:
                    meanwhile(request_id)
        finally:
            self._paused = mine
        return self._answers.pop(mine)

    def _sort(self, answer: tuple[int, int, int, bytes] | Exception) -> None:
        if isinstance(answer, Exception):
            self._arrived.put(answer)  # there is nothing behind it
            raise answer
        paused, status = divmod(answer[0], protocol.PAUSED)
        self._answers[paused] = (status, *answer[1:])

    def _receive_all(self) -> None:
        try:
            while True:
                self._arrived.put(protocol.read_response(self._process.stdout))
        except Exception as error:
            stopped = LlamaCppExecutorError("llama.cpp executor stopped responding")
            stopped.__cause__ = error
            self._arrived.put(stopped)

    def _shutdown_executor(self, *, graceful: bool) -> None:
        process = getattr(self, "_process", None)
        if process is None:
            return
        try:
            if process.poll() is not None:
                return
            if graceful:
                try:
                    protocol.write_request(process.stdin, protocol.OP_CLOSE, 0)
                    # Drain the last reply and wait for exit under one deadline.
                    if self._receiver is None:
                        process.communicate(timeout=10)
                    else:
                        process.wait(timeout=10)
                    return
                except (OSError, ValueError, subprocess.TimeoutExpired):
                    pass
            if process.poll() is None:
                process.kill()
            process.wait(timeout=10)
        finally:
            pipes = [process.stdin, process.stdout]
            if self._receiver is not None:
                self._receiver.join(timeout=10)  # the pipe has ended
                if self._receiver.is_alive():
                    pipes.pop()  # closing it would wait for the thread
            # A crash can leave both parent-side handles open even after wait().
            for pipe in pipes:
                if pipe is not None:
                    with suppress(OSError):
                        pipe.close()
