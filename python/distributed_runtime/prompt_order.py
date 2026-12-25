"""The order of the prompts at a root that reads one chunk at a time, and their chunks.

The stages read one long text sooner than they read several by turns, and only
if none of them waits for the next chunk. The root alone decides these things.
"""

from __future__ import annotations

from collections.abc import Iterable
import math
from typing import Protocol

# How many times the configured chunks may travel at once.
MAX_WINDOW_GROWTH = 4
MAX_WINDOW_CHUNKS = 64
# Chunks on the way for each one that the stages could work on at a time. The
# time of a stage varies, and one that waits for the next chunk never recovers it.
WINDOW_MARGIN = 1.5
# What a stage spends on each chunk besides its tokens, as if it had this many
# more: measured with a model with experts on CPU (docs/STATUS_AND_EVIDENCE.md).
CHUNK_COST = 35


def chunk_size(text: int, *, least: float, most: float, stages: int) -> float:
    """The tokens of each chunk of a text: some times ``least``, up to ``most``.

    With larger chunks the stages spend less on each token, but each one waits
    longer for the first. The best size grows with the root of the text, and
    falls with that of the stages that wait. It is always a whole number of
    times ``least`` because llama.cpp computes the attention of 64 tokens at
    once, and that of a few takes as long.
    """

    if most <= least:
        return least
    times = int(most // least)
    if stages > 1:
        times = min(times, max(1, round(math.sqrt(CHUNK_COST * text / (stages - 1)) / least)))
    return times * least


class Reader(Protocol):
    """A request with part of its prompt still to be sent."""

    rest: int  # the tokens of that part
    due: int  # what the root had sent of all the prompts when it came, plus its own


def one_text_at_a_time(readers: Iterable[Reader], *, chunk: float, room: bool) -> list[Reader]:
    """The prompts that may go on, the one to go first at the head.

    Texts that take turns on the route all end late, as if each one were as long
    as all of them. One after another, only the last one ends then. The shortest
    goes first, but nobody lets more tokens pass than its own prompt has. That is
    the order of ``due``. While the route has no ``room`` for more of the texts,
    only what fits in a ``chunk`` goes on.
    """

    return [each for each in sorted(readers, key=lambda each: each.due) if room or each.rest <= chunk]


class PromptWindow:
    """How many chunks of the prompts travel at once.

    One for each stage is enough while the stages are close to each other. The
    farther they are, the more chunks are on the way between them, and with too
    few of them the stages wait. The first chunks of a text that finds the route
    empty show how many it takes: they come back one behind another at the pace
    of the slowest stage, and the first one tells how long the whole trip is.
    """

    def __init__(self, chunks: int) -> None:
        self.chunks = self.least = chunks
        # A single chunk means that each one waits for the answer to the last.
        self.most = chunks if chunks == 1 else min(MAX_WINDOW_CHUNKS, MAX_WINDOW_GROWTH * chunks)
        self._trip = 0.0  # of the first chunk
        self._first = 0.0  # when it came back
        self._behind = 0  # how many of those that left with it are still to come
        self._last = -math.inf  # when the last chunk of any text came back

    def answered(self, sent: float, arrived: float) -> None:
        """A chunk that left at ``sent`` has come back. They do so in order."""

        if self._last < sent:  # there was none before it on the route
            self._trip, self._first, self._behind = arrived - sent, arrived, self.chunks - 1
        elif self._behind:
            self._behind -= 1
            if not self._behind:
                pace = max(1e-9, (arrived - self._first) / (self.chunks - 1))
                fit = math.ceil(min(self.most, WINDOW_MARGIN * self._trip / pace))
                self.chunks = max(self.least, fit)
        self._last = arrived
