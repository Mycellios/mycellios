"""Several requests by turns on a node that holds the complete model.

The node computes one thing at a time. A request is a series of steps: it begins,
and then each one is a chunk of its prompt or a word. One thread runs the next
step of one of them. The rules are those of a route (``give_way`` and
``prompt_order``): the words go before the texts, a short message goes before a
long text, and the texts go one after another.

Between two words of a chat a route usually has time for the prompts. One node
never has, so a prompt always takes its share of the time here, as it does in a
full route (``give_way.Share``).
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable, Generator
from concurrent.futures import Future
from dataclasses import dataclass, field
import threading
import time
from typing import Any

from .give_way import MESSAGE_TOKENS
from .prompt_order import one_text_at_a_time

# Each step gives the tokens of the prompt that are still to be read, also the
# first one, which only begins. The last one returns the result.
Steps = Generator[int, None, Any]


@dataclass(eq=False)
class _Request:
    steps: Steps
    rest: int = 0  # the tokens of its prompt still to be read
    due: int = 0  # see ``one_text_at_a_time``
    future: Future[Any] = field(default_factory=Future)


class Turns:
    """Runs up to ``places`` requests at once in one thread. The rest wait in order.

    The thread calls ``tidy`` before each round. With nothing else to do, it
    calls it again after the seconds that it gives, if any.
    """

    def __init__(self, places: int, *, name: str, tidy: Callable[[], float | None] = lambda: None) -> None:
        self._places = places
        self._tidy = tidy
        self._arrived = threading.Condition()
        self._waiting: deque[_Request] = deque()
        self._closed = False
        # From here on, only of the thread.
        self._under_way: list[_Request] = []
        self._running: list[_Request] = []  # each one in a pause of the one before
        self._read = 0  # tokens of all the prompts, also those of who gave up
        self._resumed = 0.0  # when the text that is being read went on
        self._word_seconds = 0.0
        self._thread = threading.Thread(target=self._run, name=name, daemon=True)
        self._thread.start()

    def add(
        self, steps: Steps, future: Future[Any] | None = None, *, after: Future[Any] | None = None
    ) -> Future[Any]:
        """Its turn comes after the end of the other request, if there is one."""

        request = _Request(steps, future=future or Future())
        with self._arrived:  # until the end, or the thread could leave without it
            if self._closed:
                raise RuntimeError("no more requests are accepted")
            if after is None:
                self._arrives(request)
            else:
                after.add_done_callback(lambda _ended: self._arrives(request))
        return request.future

    def _arrives(self, request: _Request) -> None:
        with self._arrived:
            self._waiting.append(request)
            self._arrived.notify()

    def close(self) -> None:
        """Accept no more requests and wait for the end of the others."""

        with self._arrived:
            self._closed = True
            self._arrived.notify()
        self._thread.join()

    def meanwhile(self, _reading: int) -> None:
        """Called again and again while a long input runs: serve what goes before the rest of it."""

        if time.perf_counter() - self._resumed < self._word_seconds:
            return
        self._begin()
        reads_a_message = self._running[-1].rest <= MESSAGE_TOKENS
        self._words(1 if reads_a_message else None)
        if not reads_a_message:
            for message in self._texts():
                if message.rest <= MESSAGE_TOKENS:
                    self._step(message)
        self._resumed = time.perf_counter()

    def _run(self) -> None:
        while self._wait():
            self._words()
            for text in self._texts()[:1]:
                self._step(text)

    def _wait(self) -> bool:
        """True when there is something to do, and False after the last request."""

        while True:
            seconds = self._tidy()
            self._begin()
            if self._under_way:
                return True
            with self._arrived:
                if not self._waiting:
                    if self._closed:
                        return False
                    self._arrived.wait(seconds)

    def _begin(self) -> None:
        while len(self._under_way) + len(self._running) < self._places:
            with self._arrived:
                if not self._waiting:
                    return
                request = self._waiting.popleft()
            if request.future.set_running_or_notify_cancel():
                self._under_way.append(request)
                self._step(request)
                request.due = self._read + request.rest

    def _texts(self) -> list[_Request]:
        return one_text_at_a_time([each for each in self._under_way if each.rest], chunk=0, room=True)

    def _words(self, most: int | None = None) -> None:
        """A word of each request that has read its prompt, or of those that have waited most."""

        writers = [each for each in self._under_way if not each.rest][:most]
        started = time.perf_counter()
        for request in writers:
            self._step(request)
        self._word_seconds = (time.perf_counter() - started) / max(1, len(writers))

    def _step(self, request: _Request) -> None:
        self._under_way.remove(request)
        self._running.append(request)
        self._resumed = time.perf_counter()
        rest = 0
        try:
            rest = next(request.steps)
            self._under_way.append(request)
        except StopIteration as end:
            request.future.set_result(end.value)
        except BaseException as error:
            request.future.set_exception(error)
        finally:
            self._running.pop()
        self._read += max(0, request.rest - rest)  # the first step only tells how many they are
        request.rest = rest
