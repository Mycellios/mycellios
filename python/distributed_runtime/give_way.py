"""A long text gives way to the short work of the other requests in a stage.

A prompt crosses the stages in chunks, and a stage takes far longer for a chunk
than for a word. In the order of arrival, each word of a chat waits behind a
chunk of somebody else's text in every stage, and so does a new short message.
A runner that can interrupt a long input (``give_way_to``) calls one of these
again and again while it runs, and they serve what the other requests need
meanwhile. A message that goes first gives way to the words, too.

Every request still sees its own frames in order, and what it computes does not
depend on when. A stage decides this alone: the others do not notice.
"""

from __future__ import annotations

from collections import deque
import queue
import select
import socket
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


class StageGivesWay:
    """Serves the frames of a stage, the urgent ones during the others."""

    def __init__(
        self, upstream: socket.socket, pending: deque[Frame], serve: Callable[[Frame], None]
    ) -> None:
        self.upstream = upstream
        self.pending = pending  # the frames that wait their turn, in order
        self._serve = serve
        self._running: list[Frame] = []  # each one in a pause of the one before

    def serve(self, frame: Frame) -> None:
        self._running.append(frame)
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
        if frame is not None:
            self.serve(frame)

    def _arrives(self) -> bool:
        if self.pending and self.pending[-1].frame_type not in REQUEST_FRAMES:
            return False  # it may be the last frame of all
        return bool(select.select([self.upstream], [], [], 0)[0])

    def _next(self) -> Frame | None:
        behind = {frame.request_id for frame in self._running}  # requests with something that goes before
        chosen, most = None, urgency(self._running[-1])
        for index, frame in enumerate(self.pending):
            if frame.frame_type not in REQUEST_FRAMES:
                break
            uses = {frame.request_id}
            if frame.frame_type is FrameType.BEGIN_FROM:
                uses.add(decode_branch_request_id(frame))
            if uses.isdisjoint(behind) and urgency(frame) > most:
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
    for its turn (``writes``): it may be the text that a message has interrupted,
    and a cancelled request would leave the stage in the middle of its chunk.
    """

    def __init__(
        self, returned: queue.Queue, writes: Callable[[int], bool], serve: Callable[[Any], None],
        admit: Callable[[int], None],
    ) -> None:
        self.returned = returned  # what the last stage answers, in order
        self.writes = writes
        self.serve = serve
        self.admit = admit  # begins a new request, if there is one

    def __call__(self, reading: int) -> None:
        with self.returned.mutex:
            values, answer = self.returned.queue, None
            for index, value in enumerate(values):
                if isinstance(value, BaseException) or value[0].frame_type not in _RETURNS:
                    return  # the scheduler decides what to do about it
                if value[0].request_id != reading and self.writes(value[0].request_id):
                    answer = value
                    del values[index]
                    break
        if answer is None:
            self.admit(reading)
        else:
            self.serve(answer)
