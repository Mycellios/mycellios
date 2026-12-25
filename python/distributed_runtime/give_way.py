"""A long text gives way to the short work of the other requests in a stage.

A prompt crosses the stages in chunks, and a stage takes far longer for a chunk
than for a word. In the order of arrival, each word of a chat waits behind a
chunk of somebody else's text in every stage, and so does a new short message.
A runner that can interrupt a long input (``give_way_to``) calls one of these
again and again while it runs, and they serve what the other requests need
meanwhile. A message that goes first gives way to the words, too.

Every request still sees its own frames in order, and what it computes does not
depend on when. A stage decides this alone: the others do not notice.

Between two words of a chat a route usually has time for the inputs. With as many
chats writing as stages it has none, so an input also has its share.
"""

from __future__ import annotations

from collections import deque
import queue
import select
import socket
import time
from typing import Any, Callable

from .protocol import Frame, FrameType, decode_branch_request_id, recv_frame

# A word, or the words of a verification wave.
SHORT_INPUT_TOKENS = 17
# A short message, or the end of a longer one.
MESSAGE_TOKENS = 64

INPUTS = frozenset((
    FrameType.ACTIVATION, FrameType.PREFILL, FrameType.VERIFY, FrameType.SAMPLING_VERIFY,
))
REQUEST_FRAMES = INPUTS | {
    FrameType.BEGIN, FrameType.BEGIN_FROM, FrameType.TRUNCATE, FrameType.SAMPLING,
    FrameType.END, FrameType.CANCEL,
}
_RETURNS = frozenset((
    FrameType.TOKEN, FrameType.PREFILL_ACK, FrameType.VERIFY_RESULT, FrameType.SAMPLING_VERIFY_RESULT,
))


def urgency(frame: Frame) -> int:
    """2 for words and orders, 1 for the end of a prompt, 0 for the rest of it."""

    if frame.frame_type not in INPUTS or frame.token_count <= SHORT_INPUT_TOKENS:
        return 2
    return int(frame.frame_type is not FrameType.PREFILL and frame.token_count <= MESSAGE_TOKENS)


class Share:
    """The time of a long input that gives way to the words of the others.

    A message goes on after each word for as long as that word took: it is soon
    read, and somebody waits for its answer. A long text does it after a word of
    each of the others, so everybody advances at the same pace.
    """

    def __init__(self) -> None:
        self._had: set[int] = set()  # who has had a word since the input had its share
        self._took = self._resumed = 0.0  # the last word, and when the input went on after it

    def turn(self, message: bool) -> Callable[[int], bool]:
        """Which requests may have a word now."""

        if time.perf_counter() - self._resumed >= self._took:
            self._had.clear()
        elif message:
            return lambda _request_id: False
        return lambda request_id: request_id not in self._had

    def word(self, request_id: int, serve: Callable[[Any], None], value: Any) -> None:
        started = time.perf_counter()
        serve(value)
        self._resumed = time.perf_counter()
        self._took = self._resumed - started
        self._had.add(request_id)


def _is_word(frame: Frame) -> bool:
    return frame.frame_type in INPUTS and urgency(frame) == 2


class StageGivesWay:
    """Serves the frames of a stage, the urgent ones during the others."""

    def __init__(
        self, upstream: socket.socket, pending: deque[Frame], serve: Callable[[Frame], None]
    ) -> None:
        self.upstream = upstream
        self.pending = pending  # the frames that wait their turn, in order
        self._serve = serve
        self._running: list[tuple[Frame, Share]] = []  # each one in a pause of the one before

    def serve(self, frame: Frame) -> None:
        self._running.append((frame, Share()))
        try:
            self._serve(frame)
        finally:
            self._running.pop()

    def __call__(self, _reading: int) -> None:
        """Serve the frame that should go before the rest of the long input."""

        frame = self._next()
        while frame is None and self._arrives():
            self.pending.append(recv_frame(self.upstream))
            frame = self._next()
        if frame is None:
            return
        if _is_word(frame):
            self._running[-1][1].word(frame.request_id, self.serve, frame)
        else:
            self.serve(frame)

    def _arrives(self) -> bool:
        if self.pending and self.pending[-1].frame_type not in REQUEST_FRAMES:
            return False  # it may be the last frame of all
        return bool(select.select([self.upstream], [], [], 0)[0])

    def _next(self) -> Frame | None:
        reading, share = self._running[-1]
        behind = {frame.request_id for frame, _share in self._running}  # requests with something that goes before
        chosen, most = None, urgency(reading)
        may_write = share.turn(message=most > 0)
        for index, frame in enumerate(self.pending):
            if frame.frame_type not in REQUEST_FRAMES:
                break
            uses = {frame.request_id}
            if frame.frame_type is FrameType.BEGIN_FROM:
                uses.add(decode_branch_request_id(frame))
            if uses.isdisjoint(behind) and urgency(frame) > most and (not _is_word(frame) or may_write(frame.request_id)):
                chosen, most = index, urgency(frame)
            behind |= uses
        if chosen is None:
            return None
        frame = self.pending[chosen]
        del self.pending[chosen]
        return frame


class RootGivesWay:
    """Continues the other requests while the root reads a long text.

    What the route says of a request that has not read its whole prompt waits
    for its turn (``rest``): it may be the text that a message has interrupted,
    and a cancelled request would leave the stage in the middle of its chunk.
    """

    def __init__(
        self, returned: queue.Queue, rest: Callable[[int], int | None], serve: Callable[[Any], None],
        admit: Callable[[int], None],
    ) -> None:
        self.returned = returned  # what the last stage answers, in order
        self.rest = rest  # the tokens of the prompt of a request that the root has still to send
        self.serve = serve
        self.admit = admit  # begins a new request, if there is one
        self._reading: int | None = None
        self._share = Share()  # of the input of that request

    def __call__(self, reading: int) -> None:
        if reading != self._reading:
            self._reading, self._share = reading, Share()
        may_write = self._share.turn(message=(self.rest(reading) or 0) <= MESSAGE_TOKENS)
        with self.returned.mutex:
            values, answer = self.returned.queue, None
            for index, value in enumerate(values):
                if isinstance(value, BaseException) or value[0].frame_type not in _RETURNS:
                    return  # the scheduler decides what to do about it
                request_id = value[0].request_id
                if request_id != reading and self.rest(request_id) == 0 and may_write(request_id):
                    answer = value
                    del values[index]
                    break
        if answer is None:
            self.admit(reading)
        else:
            self._share.word(answer[0].request_id, self.serve, answer)
