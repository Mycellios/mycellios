"""The conversations that a node with the complete model keeps for their next message.

The next message of a chat brings the whole conversation again. The sequence that
has read it only needs the new part. Meanwhile it takes a place that no request
needs, until its time ends or a later conversation takes the place. Only a request
with the same ``session_key`` finds it.

Everything here runs in the thread that owns the runner, except ``stats``.
"""

from __future__ import annotations

from collections.abc import Sequence
from contextlib import suppress
from dataclasses import dataclass
import itertools
import time
from typing import Any

from .engine import _longest_common_prefix


@dataclass(frozen=True)
class _Kept:
    sequence: int
    tokens: tuple[int, ...]  # what it has read, in order
    until: float


class Conversations:
    def __init__(self, runner: Any, *, most: int, seconds: float, most_tokens: int = 0) -> None:
        self._runner = runner
        self._most = most
        self._most_tokens = most_tokens  # of all of them, or 0 for no limit
        self._seconds = seconds
        self._kept: dict[str, _Kept] = {}  # the one that has waited the longest goes first
        self._sequences = itertools.count(1)  # a kept one outlives the ``client_id`` of its request
        self._found = self._read_before = 0

    def begin(self, request: Any) -> tuple[int, int]:
        """A sequence for this request, and how many tokens of its prompt it has already."""

        kept = self._kept.pop(request.session_key, None)
        if kept is None:
            sequence = next(self._sequences)
            self._runner.begin(sequence)
            return sequence, 0
        prompt = _prompt(request)
        # The last one has to be read again: the first word comes from it.
        known = min(_longest_common_prefix(kept.tokens, prompt), len(prompt) - 1)
        if known < len(kept.tokens):
            self._runner.truncate(kept.sequence, known)
        self._found += known > 0
        self._read_before += known
        return kept.sequence, known

    def end(self, sequence: int, request: Any, words: Sequence[int] | None) -> None:
        """The request ends after these words, or by an error when there are none to trust."""

        key = request.session_key
        # As in a route, the first of several turns of one chat at the same time stays.
        if words is not None and key is not None and key not in self._kept:
            read = (*_prompt(request), *words)[:self._runner.sequence_length(sequence)]
            if read:
                self._kept[key] = _Kept(sequence, read, time.monotonic() + self._seconds)
                while len(self._kept) > self._most or 0 < self._most_tokens < self._tokens():
                    self._forget_first()
                return
        self._runner.end(sequence)

    def expire(self) -> float | None:
        """Forget those whose time has ended. Gives the seconds until the next one, if there is any."""

        while self._kept:
            left = next(iter(self._kept.values())).until - time.monotonic()
            if left > 0:
                return left
            with suppress(Exception):  # without its executor the node has none, and says that it is not healthy
                self._forget_first()
        return None

    def _forget_first(self) -> None:
        self._runner.end(self._kept.pop(next(iter(self._kept))).sequence)

    def _tokens(self) -> int:
        return sum(len(each.tokens) for each in tuple(self._kept.values()))

    @property
    def stats(self) -> dict[str, Any]:
        """With the names of ``DistributedPipelineEngine.session_stats``."""

        return {
            "configured": self._most > 0,
            "max_retained_sessions": self._most,
            "max_retained_session_tokens": self._most_tokens,
            "ttl_seconds": self._seconds,
            "retained_sessions": len(self._kept),
            "retained_tokens": self._tokens(),
            "reuse_hits": self._found,
            "reused_tokens_total": self._read_before,
        }


def _prompt(request: Any) -> list[int]:
    return request.input_ids.reshape(-1).tolist()
