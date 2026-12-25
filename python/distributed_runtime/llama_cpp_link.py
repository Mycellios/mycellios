"""Framed byte channels between a few processes that compute one request.

The channel is whatever pair of descriptors the caller provides: pipes, a
socket or the standard streams of a remote command. There are no threads and
sending never blocks: what the kernel does not take yet stays queued and
leaves with the next call. A member can therefore keep computing while its
data travels.

Every message belongs to a wave of work. Waves only advance, so work can be
abandoned without telling anybody: what still arrives of it is skipped.

Nothing here authenticates or encrypts. Use it only over a trusted channel.
"""

from __future__ import annotations

from collections import deque
import math
import os
import select
import struct
import time
from typing import Sequence

try:
    import fcntl
except ImportError:  # Windows
    fcntl = None

_FRAME = struct.Struct("<4sIQI")
_MAGIC = b"MCX2"
MAX_FRAME_BYTES = 256 * 1024 * 1024
MAX_MEMBERS = 8


class LinkError(RuntimeError):
    """A member is gone, late or out of step."""


class Obsolete(LinkError):
    """The others have moved on to a later wave."""


class Link:
    """One full-duplex channel to another member. It owns both descriptors."""

    def __init__(self, reader: int, writer: int) -> None:
        self.reader, self.writer = reader, writer
        for descriptor in {reader, writer}:
            os.set_blocking(descriptor, False)
            if fcntl is not None and hasattr(fcntl, "F_SETPIPE_SZ"):
                # Data only moves when this process runs its own code, so the
                # kernel has to hold what one block of a model produces.
                try:
                    fcntl.fcntl(descriptor, fcntl.F_SETPIPE_SZ, 1 << 20)
                except OSError:
                    pass  # a socket, or a system with a lower limit
        self.arrived: deque[tuple[int, bytes]] = deque()  # wave and content of each message
        self._sent = self._received = 0
        self._outgoing: deque[memoryview] = deque()
        self._buffer = bytearray(1 << 20)
        self._start = self._end = 0

    @property
    def pending(self) -> bool:
        """Whether something still waits for the kernel to take it."""

        return bool(self._outgoing)

    def send(self, wave: int, *parts) -> None:
        size = sum(len(part) for part in parts)
        if size > MAX_FRAME_BYTES:
            raise LinkError("message is larger than its bound")
        header = _FRAME.pack(_MAGIC, self._sent & 0xFFFFFFFF, wave, size)
        self._sent += 1
        self._outgoing.append(memoryview(b"".join((header, *parts))))
        self.push()

    def push(self) -> bool:
        progressed = False
        while self._outgoing:
            data = self._outgoing[0]
            try:
                count = os.write(self.writer, data)
            except BlockingIOError:
                break
            except OSError as error:
                raise LinkError("a member is unreachable") from error
            progressed = True
            if count < len(data):
                self._outgoing[0] = data[count:]
                break
            self._outgoing.popleft()
        return progressed

    def pull(self) -> bool:
        if self._start == self._end:
            self._start = self._end = 0
        elif len(self._buffer) - self._end < 1 << 16:
            waiting = self._buffer[self._start:self._end]
            if len(waiting) * 2 > len(self._buffer):
                self._buffer = bytearray(len(self._buffer) * 2)
            self._buffer[:len(waiting)] = waiting
            self._start, self._end = 0, len(waiting)
        try:
            count = os.readv(self.reader, [memoryview(self._buffer)[self._end:]])
        except BlockingIOError:
            return False
        except OSError as error:
            raise LinkError("a member is unreachable") from error
        if not count:
            raise LinkError("a member closed its channel")
        self._end += count
        while self._end - self._start >= _FRAME.size:
            magic, number, wave, size = _FRAME.unpack_from(self._buffer, self._start)
            if magic != _MAGIC or number != self._received & 0xFFFFFFFF or size > MAX_FRAME_BYTES:
                raise LinkError("a member is out of step")
            start = self._start + _FRAME.size
            if self._end - start < size:
                break
            self.arrived.append((wave, bytes(memoryview(self._buffer)[start:start + size])))
            self._received += 1
            self._start = start + size
        return True

    def close(self) -> None:
        self._outgoing.clear()
        descriptors, self.reader, self.writer = {self.reader, self.writer}, -1, -1
        for descriptor in descriptors - {-1}:
            os.close(descriptor)


class Group:
    """The links of one member to all the others, by rank."""

    def __init__(self, rank: int, links: Sequence[Link | None], *, spin_seconds: float = 0.002) -> None:
        members = len(links)
        if not 1 <= members <= MAX_MEMBERS or not 0 <= rank < members:
            raise ValueError("invalid rank or number of members")
        if any((link is None) != (index == rank) for index, link in enumerate(links)):
            raise ValueError("a member needs one link to every other member")
        self.rank, self.members = rank, members
        self.links = list(links)
        self.spin_seconds = spin_seconds
        self.sent_bytes = 0

    @property
    def pending(self) -> bool:
        """Whether something sent before still waits to leave."""

        return any(link is not None and link.pending for link in self.links)

    def send(self, rank: int, wave: int, *parts) -> None:
        if self.links[rank] is None:
            raise LinkError("a member is gone")
        self.links[rank].send(wave, *parts)
        self.sent_bytes += sum(len(part) for part in parts)

    def pump(self) -> bool:
        """Move whatever the kernel accepts or already holds."""

        progressed = False
        for rank, link in enumerate(self.links):
            if link is not None:
                try:
                    progressed = link.push() | link.pull() | progressed
                except LinkError:
                    self.links[rank] = None
                    link.close()
                    raise
        return progressed

    def receive(self, rank: int, wave: int, size: int | None = None, *, timeout: float = math.inf, stop=None) -> bytes:
        """Wait for the next message of one member about ``wave``.

        Messages about earlier waves are skipped. ``size`` is what the message
        has to measure, if given. ``stop`` tells that nobody needs it any more.
        """

        link, started = self.links[rank], None
        if link is None:
            raise LinkError("a member is gone")
        while True:
            while link.arrived and link.arrived[0][0] < wave:
                link.arrived.popleft()
            if link.arrived:
                if link.arrived[0][0] > wave:
                    raise Obsolete("a member is already in a later wave")
                data = link.arrived.popleft()[1]
                if size not in (None, len(data)):
                    raise LinkError("a member is out of step")
                return data
            if stop and stop():
                raise Obsolete("nobody needs this message any more")
            elapsed = 0.0 if started is None else time.perf_counter() - started
            started = time.perf_counter() - elapsed
            if self.pump():
                continue
            if elapsed < self.spin_seconds:
                continue
            if elapsed > timeout:
                raise LinkError("a member did not answer in time")
            self._rest()

    def drain(self, *, stop=None) -> None:
        """Wait until everything sent before has left. ``stop`` tells that nobody needs it any more."""

        while self.pending:
            if stop and stop():
                raise Obsolete("nobody needs these messages any more")
            if not self.pump():
                self._rest()

    def _rest(self) -> None:
        """Sleep until a link can move something."""

        others = [link for link in self.links if link is not None]
        select.select([link.reader for link in others], [link.writer for link in others if link.pending], [], 0.05)
