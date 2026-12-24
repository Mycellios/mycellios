"""Private, single-conversation GGUF draft adapter for native stage experiments.

The caller owns an isolated full-model stage, its memory reservation and
tokenizer compatibility. Only the target may commit a proposed token.
"""

from __future__ import annotations

from collections.abc import Sequence
from numbers import Integral
from threading import RLock

try:
    from .speculation import MAX_DRAFT_TOKENS
except ImportError:  # run by path, in a process without the package
    from speculation import MAX_DRAFT_TOKENS


class LlamaCppDraftProvider:
    """Keep one draft KV cursor aligned with the target after a rejection."""

    defer_until_selected = True
    strategy = "gguf-greedy"

    def __init__(self, stage, *, max_draft_tokens: int, context_tokens: int):
        if type(max_draft_tokens) is not int or not 1 <= max_draft_tokens <= MAX_DRAFT_TOKENS:
            raise ValueError("invalid draft window")
        if type(context_tokens) is not int or context_tokens < 2:
            raise ValueError("invalid draft context")
        if stage.options.output_layer is not None or context_tokens > stage.options.context_tokens:
            raise ValueError("draft requires a full model with enough context")
        self._lock = RLock()
        self._owner = None
        self.stage = stage
        self.max_draft_tokens = max_draft_tokens
        self.context_tokens = context_tokens
        self._history: list[int] = []
        self._active = False

    def reset(self) -> None:
        with self._lock:
            if self._active:
                self.stage.end(0)
                self._active = False
            self._history.clear()
            self._owner = None

    def release_request(self, request_id: str | int) -> None:
        with self._lock:
            if self._owner == request_id:
                self.reset()

    def draft_for_request(
        self, request_id: str | int, token_history: Sequence[int], max_tokens: int | None = None
    ) -> tuple[int, ...]:
        if not ((type(request_id) is int and request_id >= 0) or
                (isinstance(request_id, str) and request_id)):
            raise ValueError("invalid request id")
        return self._draft(request_id, token_history, max_tokens)

    def available_draft_tokens(self, history: Sequence[int], limit: int | None) -> int:
        bound = self.max_draft_tokens if limit is None else min(limit, self.max_draft_tokens)
        return max(0, min(bound, self.context_tokens - len(history)))

    def draft(self, token_history: Sequence[int], max_tokens: int | None = None) -> tuple[int, ...]:
        return self._draft(None, token_history, max_tokens)

    def _draft(self, owner, token_history, max_tokens):
        with self._lock:
            if self._owner != owner:
                self.reset()
                self._owner = owner
            return self._propose(token_history, max_tokens)

    def _propose(self, token_history, max_tokens):
        limit = self.max_draft_tokens if max_tokens is None else max_tokens
        if type(limit) is not int or not 0 <= limit <= self.max_draft_tokens:
            raise ValueError("invalid draft length")
        if not 0 < len(token_history) <= self.context_tokens:
            raise ValueError("invalid history length")
        if any(isinstance(t, bool) or not isinstance(t, Integral)
               or not 0 <= t < self.stage.vocabulary_size for t in token_history):
            raise ValueError("invalid history token")
        limit = min(limit, self.context_tokens - len(token_history))
        if not limit:
            return ()
        # Replay the last shared token if the entire prompt was cached.
        keep = 0
        for old, new in zip(self._history, token_history):
            if old != new or keep == len(token_history) - 1:
                break
            keep += 1
        try:
            if not self._active:
                self.stage.begin(0)
                self._active = True
            elif keep < len(self._history):
                self.stage.truncate(0, keep)
                del self._history[keep:]
            pending = list(token_history[keep:])
            result = []
            for _ in range(limit):
                size = self.stage.options.batch_tokens
                for start in range(0, len(pending), size):
                    part = pending[start:start + size]
                    last = start + size >= len(pending)
                    output = self.stage.forward_tokens(0, part, logits_rows="last" if last else "none")
                    self._history.extend(part)
                token = int(output.logits[-1].argmax())
                result.append(token)
                pending = [token]
            return tuple(result)
        except Exception:
            self.reset()
            raise
