"""The conversations that a node with the complete model keeps for their next message.

The next message of a chat brings the whole conversation again. The sequence that
has read it only needs the new part. Meanwhile it takes a place that no request
needs, until its time ends or a later conversation takes the place. Only a request
with the same ``session_key`` finds it. A route does the same with the wires of
its requests (``DistributedPipelineEngine``), and shares the two functions below.

``Conversations`` runs in the thread that owns the runner, except ``stats``.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from concurrent.futures import Future
from contextlib import suppress
from dataclasses import dataclass
import itertools
import time
from typing import Any


def longest_common_prefix(left: Sequence[int], right: Sequence[int]) -> int:
    """Length of the shared exact token prefix of two sequences.

    Session reuse depends on this being a LOWER bound of KV equivalence:
    tokenizing a conversation again may merge bytes differently exactly at the
    first position where the sequences stop matching, never before it.
    """

    limit = min(len(left), len(right))
    index = 0
    while index < limit and left[index] == right[index]:
        index += 1
    return index


def stopped_turn(request: Any, turns: Iterable[Any]) -> Future[Any] | None:
    """The turn of the same chat that somebody has stopped and that has not ended yet.

    Who interrupts an answer with a new message stops it and sends the message at
    about the same time. The message waits for the end of the other turn, to go on
    from what it has read. ``turns`` are the ones that have begun. Each one has its
    ``request``, its ``future`` and the event ``cancel_requested``.
    """

    if request.session_key is None:
        return None
    return next((
        each.future for each in turns
        if each.request.session_key == request.session_key and each.cancel_requested.is_set()
    ), None)


@dataclass(frozen=True)
class _Kept:
    sequence: int
    tokens: tuple[int, ...]  # what it has read, in order
    until: float
    stopped: bool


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
        known = min(longest_common_prefix(kept.tokens, prompt), len(prompt) - 1)
        if known < len(kept.tokens):
            self._runner.truncate(kept.sequence, known)
        self._found += known > 0
        self._read_before += known
        return kept.sequence, known

    def end(self, sequence: int, request: Any, words: Sequence[int] | None, *, stopped: bool = False) -> None:
        """The request ends after these words, or by an error when there are none to trust."""

        key = request.session_key
        other = self._kept.get(key)
        # As in a route, the first of several turns of one chat at the same time stays,
        # unless somebody stopped its answer.
        if words is not None and key is not None and (other is None or other.stopped):
            read = (*_prompt(request), *words)[:self._runner.sequence_length(sequence)]
            if read:
                if other is not None:
                    self._runner.end(self._kept.pop(key).sequence)
                self._kept[key] = _Kept(sequence, read, time.monotonic() + self._seconds, stopped)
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
