"""A complete model on one computer, behind the same contract as a route."""
from __future__ import annotations

from collections.abc import Generator
from concurrent.futures import Future
from dataclasses import dataclass, field
import threading
import time
from typing import Any

import torch
from transformers import AutoConfig

from .conversations import Conversations, stopped_turn
from .engine import (
    GenerationInput,
    GenerationOutput,
    PipelineEngineConfig,
    QueueFullError,
    TokenCallback,
)
from .model import (
    StageModelSpec,
    StageRunner,
    model_artifact_reference,
    resolve_model_snapshot,
)
from .native_gguf import NativeGgufStagePackage, identify_native_gguf_stage
from .native_gguf_runtime import build_native_gguf_stage_runner
from .paged_stage import HFPagedStageRunner
from .prefill import GenerationCancelledError, consume_prefill
from .ram_backed_moe_runtime import (
    build_ram_backed_moe_stage_runner,
    validate_ram_backed_moe_binding,
)
from .sampled_words import WordDice, can_score, next_scores
from .turns import Turns


@dataclass(eq=False)
class _Turn:
    """What somebody has asked, until its answer ends."""

    request: GenerationInput
    cancel_requested: threading.Event = field(default_factory=threading.Event)
    future: Future[GenerationOutput] = field(default_factory=Future)


class LocalPipelineEngine:
    """Single-device execution using the same selective stage and KV lifecycle.

    A complete local model is not represented as two fake network stages. One
    worker thread owns the full first+last runner, preserving deterministic KV
    mutation and request cancellation while exposing the server engine contract.
    With llama.cpp, up to ``max_active_sequences`` requests share that thread by
    turns, and up to ``max_retained_sessions`` chats wait for their next message.
    """

    def __init__(self, config: PipelineEngineConfig) -> None:
        if len(config.boundaries) != 2:
            raise ValueError("local pipeline engine requires exactly one stage")
        if not config.spawn_local_stages:
            raise ValueError("local pipeline engine cannot use a remote first stage")
        if config.speculative_max_draft_tokens > 0:
            raise ValueError("single-stage speculation is not yet certified")
        self.config = config
        self._state_lock = threading.Lock()
        self._closed = False
        self._active: dict[int, _Turn] = {}
        ram_config = (config.ram_backed_moe_stages or (None,))[0]
        paged_config = (config.paged_kv_stages or (None,))[0]
        native_config = (config.native_gguf_stages or (None,))[0]
        # It reserves the memory of several sequences when it starts.
        together = native_config is not None and native_config.llama_cpp is not None
        if config.max_retained_sessions > 0 and not together:
            raise ValueError(
                "single-stage session retention needs the llama-cpp executor; "
                "set max_retained_sessions to 0"
            )
        native_package: NativeGgufStagePackage | None = None
        if native_config is not None:
            native_package = identify_native_gguf_stage(
                native_config.package,
                expected_package_id=native_config.package_id,
                expected_layer_start=config.boundaries[0],
                expected_layer_end=config.boundaries[1],
                expected_total_layers=config.boundaries[-1],
            )
            self.model_snapshot = config.model_name
            model_config = AutoConfig.from_pretrained(
                native_package.root,
                local_files_only=True,
                trust_remote_code=False,
            )
            self.model_artifact = model_artifact_reference(
                str(native_package.root),
                artifact_identity=native_package.artifact_identity,
                canonical_source=native_package.model_source,
                canonical_revision=native_package.model_revision,
            )
        elif ram_config is not None:
            snapshot = validate_ram_backed_moe_binding(
                ram_config,
                model_name=config.model_name,
                revision=config.revision,
                pipeline_snapshot_identity=config.pipeline_snapshot_identity,
            )
            self.model_snapshot = str(snapshot)
            model_config = AutoConfig.from_pretrained(
                self.model_snapshot,
                local_files_only=True,
                trust_remote_code=False,
            )
            self.model_artifact = model_artifact_reference(
                self.model_snapshot,
                artifact_identity=ram_config.artifact_identity,
                canonical_source=f"content-addressed://{ram_config.artifact_identity}",
                canonical_revision=None,
            )
        else:
            model_config = AutoConfig.from_pretrained(
                config.model_name,
                revision=config.revision,
            )
            self.model_snapshot = resolve_model_snapshot(
                config.model_name,
                config.revision,
            )
            self.model_artifact = model_artifact_reference(
                self.model_snapshot,
                artifact_identity=config.artifact_identity,
                canonical_source=config.canonical_model_source,
                canonical_revision=config.canonical_model_revision,
            )
        self.total_layers = int(model_config.num_hidden_layers)
        if config.boundaries != (0, self.total_layers):
            raise ValueError(
                "single-stage boundaries must cover the complete model"
            )
        self.maximum_context = int(
            getattr(model_config, "max_position_embeddings", 0) or 0
        )
        self.pipeline_id = (
            config.pipeline_snapshot_identity
            if config.pipeline_snapshot_identity is not None
            else self.model_artifact.snapshot_identity
        )
        spec = StageModelSpec(
            self.model_snapshot,
            0,
            self.total_layers,
            self.total_layers,
            config.threads_per_stage,
            artifact_identity=self.model_artifact.identity,
            canonical_model_source=self.model_artifact.canonical_source,
            canonical_model_revision=self.model_artifact.canonical_revision,
            stage_package_identity=(
                native_package.package_identity
                if native_package is not None
                else config.stage_package_identity
            ),
        )
        if native_config is not None:
            self._runner = build_native_gguf_stage_runner(
                spec,
                native_config,
                device=config.device,
                dense_tiering=config.dense_tiering,
            )
            if native_config.magnitude_disk_prefix is not None or native_config.llama_cpp is not None:
                limit = self._runner.executor_manifest.max_context_tokens
                self.maximum_context = min(self.maximum_context or limit, limit)
        elif ram_config is not None:
            self._runner = build_ram_backed_moe_stage_runner(
                spec,
                ram_config,
                pipeline_snapshot_identity=self.pipeline_id,
            )
        elif paged_config is not None:
            self._runner = HFPagedStageRunner.from_runtime_config(spec, paged_config)
        else:
            self._runner = StageRunner(
                spec,
                device=config.device,
                dense_tiering=config.dense_tiering,
            )
        self._conversations = Conversations(
            self._runner, most=config.max_retained_sessions, seconds=config.retained_session_ttl_seconds,
            most_tokens=config.max_retained_session_tokens,
        )
        self._turns = Turns(
            config.max_active_sequences if together else 1, name="mycellios-local-engine",
            tidy=self._conversations.expire,
        )
        if together:
            self._runner.give_way_to(self._turns.meanwhile)

    @property
    def stages(self) -> int:
        return 1

    @property
    def healthy(self) -> bool:
        with self._state_lock:
            return not self._closed and self.fatal_error is None

    @property
    def fatal_error(self) -> str | None:
        # An error ends one request. Without its executor, the node can serve none.
        return None if getattr(self._runner, "alive", True) else "the executor of the model has stopped"

    @property
    def root_parameter_bytes(self) -> int:
        return int(self._runner.parameter_bytes)

    @property
    def execution_topology(self) -> dict[str, Any]:
        snapshot = getattr(self._runner, "execution_snapshot", None)
        execution = snapshot() if callable(snapshot) else {}
        return {
            "requested_device": self.config.device,
            "observed_stage_count": 1,
            "total_stage_count": 1,
            "stages": [{"stage": 0, "layer_end": self.total_layers, "execution": execution}],
        }

    @property
    def speculation_stats(self) -> dict[str, Any]:
        return {"configured": False, "provider": "off"}

    @property
    def session_stats(self) -> dict[str, Any]:
        return self._conversations.stats

    @property
    def prefill_window_stats(self) -> dict[str, Any]:
        return {"configured": False, "current_chunks": 0, "current_bytes": 0}

    @property
    def speculative_window_stats(self) -> dict[str, Any]:
        return {
            "configured": False,
            "configured_waves_per_request": 1,
            "configured_bytes_per_request": 0,
        }

    @property
    def root_batch_stats(self) -> dict[str, Any]:
        return {
            "ready_items": 0,
            "model_forward_calls": int(getattr(self._runner, "model_forward_calls", 0)),
            "physical_batch_calls": 0,
            "physical_batch_items": 0,
            "sequential_items": 0,
            "max_physical_batch_size": 1,
        }

    def submit(
        self,
        requests: list[GenerationInput],
        on_token: TokenCallback | None = None,
    ) -> list[Future[GenerationOutput]]:
        if not requests:
            return []
        if len({request.client_id for request in requests}) != len(requests):
            raise ValueError("client_id values must be unique within a batch")
        with self._state_lock:
            if self._closed:
                raise RuntimeError("local engine is closed")
            duplicates = [request.client_id for request in requests if request.client_id in self._active]
            if duplicates:
                raise ValueError(f"client_id already active: {duplicates[0]}")
            if len(self._active) + len(requests) > self.config.max_pending_requests:
                raise QueueFullError(
                    "local request queue is full",
                    pending=len(self._active),
                    capacity=self.config.max_pending_requests,
                )
            for request in requests:
                if self.maximum_context and request.input_ids.shape[1] + request.max_new_tokens > self.maximum_context:
                    raise ValueError(
                        f"request {request.client_id} exceeds model context {self.maximum_context}"
                    )
            keeps = self.config.max_retained_sessions > 0
            begun = [turn for turn in self._active.values() if keeps and turn.future.running()]
            before = [stopped_turn(request, begun) for request in requests]
            turns = [_Turn(request) for request in requests]
            self._active.update((turn.request.client_id, turn) for turn in turns)
        for turn, stopped in zip(turns, before):
            self._turns.add(self._steps(turn, on_token), turn.future, after=stopped)
            turn.future.add_done_callback(
                lambda _future, client_id=turn.request.client_id: self._forget(client_id)
            )
        return [turn.future for turn in turns]

    def generate(
        self,
        requests: list[GenerationInput],
        on_token: TokenCallback | None = None,
    ) -> list[GenerationOutput]:
        return [future.result() for future in self.submit(requests, on_token)]

    def cancel(self, client_id: int) -> bool:
        with self._state_lock:
            turn = self._active.get(client_id)
            if turn is None:
                return False
            turn.cancel_requested.set()
            return True

    def close(self) -> None:
        with self._state_lock:
            if self._closed:
                return
            self._closed = True
            for turn in self._active.values():
                turn.cancel_requested.set()
        self._turns.close()
        self._runner.close()

    def _forget(self, client_id: int) -> None:
        with self._state_lock:
            self._active.pop(client_id, None)

    def _steps(
        self,
        turn: _Turn,
        callback: TokenCallback | None,
    ) -> Generator[int, None, GenerationOutput]:
        """One request, a chunk of its prompt or a word at a time. See ``Turns``."""

        request, cancelled = turn.request, turn.cancel_requested
        if cancelled.is_set():  # the conversation stays as it is for the next message
            raise GenerationCancelledError(f"generation {request.client_id} was cancelled")
        started = time.perf_counter()
        arrivals: list[float] = []
        tokens: list[int] = []
        words: list[int] | None = None  # as long as nothing has failed, all of them
        sequence, known = self._conversations.begin(request)
        try:
            current = yield from consume_prefill(self._runner, self.config, request, cancelled, sequence, known)
            finish_reason = "length"
            dice = (
                WordDice.of(request)
                if request.sampling and can_score(self._runner)
                else None
            )
            for step in range(request.max_new_tokens):
                if step:
                    yield 0
                if cancelled.is_set():
                    raise GenerationCancelledError(
                        f"generation {request.client_id} was cancelled"
                    )
                project = getattr(self._runner, "forward_ids_with_tokens", None)
                if not callable(project):
                    raise RuntimeError(
                        "single-stage runner does not implement direct token projection"
                    )
                if dice is None:
                    _, token_value = project(sequence, current, token_mode="last")
                else:
                    (token_value,) = dice.words(
                        next_scores(self._runner, sequence, current),
                        dice.prompt_tokens + step,
                    )
                if not isinstance(token_value, int):
                    raise RuntimeError("single-stage runner returned an invalid token")
                token = int(token_value)
                arrived = time.perf_counter()
                tokens.append(token)
                arrivals.append(arrived)
                if callback is not None:
                    callback(request.client_id, token, step, arrived)
                if token in request.eos_token_ids:
                    finish_reason = "stop"
                    break
                current = torch.tensor(
                    [[token]],
                    dtype=request.input_ids.dtype,
                )
            words = tokens
            intervals = [
                (right - left) * 1_000
                for left, right in zip(arrivals, arrivals[1:])
            ]
            return GenerationOutput(
                client_id=request.client_id,
                token_ids=tuple(tokens),
                finish_reason=finish_reason,
                ttft_ms=(arrivals[0] - started) * 1_000,
                tpot_ms=sum(intervals) / len(intervals) if intervals else 0.0,
                total_ms=(arrivals[-1] - started) * 1_000,
                reused_kv_tokens=known,
            )
        except GenerationCancelledError:
            words = tokens  # who stops an answer goes on from there
            raise
        finally:
            self._conversations.end(sequence, request, words, stopped=cancelled.is_set())
