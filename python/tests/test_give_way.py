"""Words and short messages go before the long text of another chat, in every stage.

The physical test at the end checks that a paused input gives the same bits. It
needs a pinned llama.cpp build and a model, like the one of test_llama_cpp_stage.
"""

from __future__ import annotations

import argparse
from collections import Counter, deque
from concurrent.futures import CancelledError
import io
from itertools import groupby
import os
from pathlib import Path
import queue
import random
import select
import socket
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np
import torch

from distributed_runtime import engine as engine_module
from distributed_runtime import llama_cpp_executor as protocol
from distributed_runtime.give_way import (
    MESSAGE_TOKENS,
    SHORT_INPUT_TOKENS,
    RootGivesWay,
    StageGivesWay,
)
from distributed_runtime.llama_cpp_runtime import LlamaCppRuntimeError, LlamaCppStage, LlamaCppStageOptions, _Pauses
from distributed_runtime.llama_cpp_stage_runner import (
    EXACT_WINDOW_TOKENS,
    LlamaCppExecutorConfig,
    LlamaCppExecutorError,
    LlamaCppStageRunner,
)
from distributed_runtime.native_gguf import build_native_gguf_stage
from distributed_runtime.native_gguf_runtime import add_native_gguf_arguments, native_gguf_runtime_from_args
from distributed_runtime.protocol import (
    Frame,
    FrameType,
    TensorCodec,
    branch_request_payload,
    encode_tensor_payload,
    recv_frame,
    send_frame,
)
from tests.test_llama_cpp_stage import _executor, _FakeStage, _serve
from tests.test_sampled_words import VOCABULARY, _LlamaCpp, _Route, expected

LONG = SHORT_INPUT_TOKENS + 1


class LimitTests(unittest.TestCase):
    def test_every_part_calls_the_same_inputs_long(self) -> None:
        self.assertEqual(SHORT_INPUT_TOKENS, EXACT_WINDOW_TOKENS)
        self.assertEqual(SHORT_INPUT_TOKENS, LlamaCppStage.LONG_INPUT_TOKENS)


class _Clock:
    """A clock that only moves when the test says so."""

    def __init__(self, case: unittest.TestCase) -> None:
        self.now = 100.0
        clock = patch("distributed_runtime.give_way.time", SimpleNamespace(perf_counter=lambda: self.now))
        clock.start()
        case.addCleanup(clock.stop)


class StageOrderTests(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = _Clock(self)
        self.word = 0.0  # how long one takes
        self.upstream, self.sender = socket.socketpair()
        self.addCleanup(self.upstream.close)
        self.addCleanup(self.sender.close)
        self.pending: deque[Frame] = deque()
        self.served: list[Frame] = []
        self.depths: list[int] = []  # how many inputs run with each one
        self.during: dict[int, int] = {}  # the pauses of what each request sends
        self.give_way = StageGivesWay(self.upstream, self.pending, self._serve)

    def _serve(self, frame: Frame) -> None:
        self.served.append(frame)
        depth = len(self.give_way._running)
        self.depths.append(depth)
        if frame.token_count == 1:
            self.clock.now += self.word
        for _ in range(self.during.pop(frame.request_id, 0)):
            self.clock.now += 1
            before = len(self.depths)
            self.give_way(frame.request_id)
            self.assertLessEqual(self.depths[before:].count(depth + 1), 1)  # the long input also advances

    def _send(self, kind: FrameType, request_id: int, count: int = 0, *, source: int | None = None) -> None:
        if kind in (FrameType.ACTIVATION, FrameType.PREFILL, FrameType.VERIFY):
            rows = encode_tensor_payload(torch.zeros((1, count, 4)), TensorCodec.FP32)
            send_frame(
                self.sender, kind, request_id, token_count=count, hidden_size=4, flags=int(TensorCodec.FP32),
                payload=rows.view,
            )
        else:
            payload = b"" if source is None else branch_request_payload(source)
            send_frame(self.sender, kind, request_id, token_count=count, payload=payload)

    @staticmethod
    def _names(frames) -> list[tuple[str, int]]:
        return [(frame.frame_type.name, frame.request_id) for frame in frames]

    def _pauses(
        self, count: int, reading: int = 1, *, kind: FrameType = FrameType.PREFILL, size: int = 64
    ) -> list[tuple[str, int]]:
        """What is served in some pauses of the input of a request."""

        before = len(self.served)
        self.during[reading] = count
        self.give_way.serve(Frame(kind, 0, reading, 0, size, 4, b""))
        return self._names(self.served[before + 1:])

    def test_the_short_work_of_others_goes_first_and_each_request_keeps_its_order(self) -> None:
        self._send(FrameType.PREFILL, 1, 64)
        self._send(FrameType.TRUNCATE, 3, 5)
        self._send(FrameType.ACTIVATION, 2, 1)
        self._send(FrameType.ACTIVATION, 3, 1)
        self._send(FrameType.PREFILL, 4, LONG)
        self._send(FrameType.VERIFY, 2, SHORT_INPUT_TOKENS)
        self._send(FrameType.ACTIVATION, 4, 1)
        self._send(FrameType.END, 2)
        self._send(FrameType.TRUNCATE, 1, 9)
        self._send(FrameType.CANCEL, 1)
        self.assertEqual(self._pauses(3), [("TRUNCATE", 3), ("ACTIVATION", 2), ("ACTIVATION", 3)])
        self.assertEqual(self._pauses(9), [("VERIFY", 2), ("END", 2)])
        held = [("PREFILL", 1), ("PREFILL", 4), ("ACTIVATION", 4), ("TRUNCATE", 1), ("CANCEL", 1)]
        self.assertEqual(self._names(self.pending), held)
        # While the other long text runs, what waits is what follows it.
        self.pending.popleft()
        self.assertEqual(self._pauses(3, reading=4), [("TRUNCATE", 1), ("CANCEL", 1)])
        self.assertEqual(self._names(self.pending), held[1:3])

    def test_a_message_goes_before_a_text_and_after_the_words(self) -> None:
        self._send(FrameType.PREFILL, 2, 64)
        self._send(FrameType.ACTIVATION, 3, MESSAGE_TOKENS)
        self._send(FrameType.ACTIVATION, 4, 1)
        self._send(FrameType.ACTIVATION, 5, MESSAGE_TOKENS + 1)
        self._send(FrameType.VERIFY, 6, LONG)
        self._send(FrameType.VERIFY, 9, SHORT_INPUT_TOKENS)
        self.pending.extend(recv_frame(self.upstream) for _ in range(3))
        self.during[3] = 5  # in the pauses of a message, a word goes first but the next message does not
        self.assertEqual(self._pauses(5), [("ACTIVATION", 4), ("ACTIVATION", 3), ("VERIFY", 9), ("VERIFY", 6)])
        self.assertEqual(self._names(self.pending), [("PREFILL", 2), ("ACTIVATION", 5)])
        # The end of any prompt is as urgent as a message.
        self._send(FrameType.ACTIVATION, 7, LONG)
        self.assertEqual(self._pauses(5, kind=FrameType.ACTIVATION, size=LONG), [])
        self.assertEqual(self._pauses(5), [("ACTIVATION", 7)])

    def test_no_input_goes_in_a_pause_of_its_own_request(self) -> None:
        self._send(FrameType.ACTIVATION, 3, LONG)
        self._send(FrameType.ACTIVATION, 1, 1)
        self._send(FrameType.ACTIVATION, 3, 1)
        self.during[3] = 5
        self.assertEqual(self._pauses(1), [("ACTIVATION", 3)])
        self.assertEqual(self._names(self.pending), [("ACTIVATION", 1), ("ACTIVATION", 3)])
        self.assertEqual(self._pauses(2), [("ACTIVATION", 3)])

    def test_a_chat_that_copies_the_text_being_read_waits_for_it(self) -> None:
        self._send(FrameType.BEGIN_FROM, 5, 3, source=1)
        self._send(FrameType.ACTIVATION, 5, 1)
        self._send(FrameType.BEGIN_FROM, 6, 3, source=2)
        self._send(FrameType.ACTIVATION, 6, 1)
        self._send(FrameType.END, 2)
        self.assertEqual(self._pauses(9), [("BEGIN_FROM", 6), ("ACTIVATION", 6), ("END", 2)])
        self.assertEqual(self._names(self.pending), [("BEGIN_FROM", 5), ("ACTIVATION", 5)])

    def test_the_source_of_a_copy_that_waits_does_not_go_on_without_it(self) -> None:
        self._send(FrameType.PREFILL, 5, LONG)
        self._send(FrameType.BEGIN_FROM, 6, 3, source=5)
        self._send(FrameType.END, 5)
        self._send(FrameType.BEGIN, 7)
        self.assertEqual(self._pauses(9), [("BEGIN", 7)])
        self.assertEqual(self._names(self.pending), [("PREFILL", 5), ("BEGIN_FROM", 6), ("END", 5)])

    def test_nothing_goes_before_what_is_not_of_a_request(self) -> None:
        for kind in (FrameType.PING, FrameType.SHUTDOWN):
            with self.subTest(kind=kind):
                self.setUp()
                self._send(FrameType.ACTIVATION, 2, 1)
                send_frame(self.sender, kind, 0)
                self._send(FrameType.ACTIVATION, 3, 1)
                self.assertEqual(self._pauses(5), [("ACTIVATION", 2)])
                self.assertEqual(self._names(self.pending), [(kind.name, 0)])
                # It may be the last one, so the loop of the stage reads on.
                self.assertTrue(select.select([self.upstream], [], [], 0)[0])
                self.pending.append(self.served[1])
                self.assertEqual(self._pauses(3), [])

    def test_a_quiet_route_costs_nothing(self) -> None:
        started = time.perf_counter()
        self.assertEqual(self._pauses(100), [])
        self.assertLess(time.perf_counter() - started, 1)

    def _writers(self, pauses: int, **reading) -> list[int]:
        """Whose words go in some pauses, a third of a word apart, when two chats write a lot."""

        self.setUp()
        self.word = 3
        for request_id in (2, 3) * 3:
            self._send(FrameType.ACTIVATION, request_id, 1)
        return [request_id for _kind, request_id in self._pauses(pauses, **reading)]

    def test_a_text_goes_on_after_a_word_of_each_chat(self) -> None:
        turns = [2, 3, None, None] * 2
        for pauses in range(1, len(turns) + 1):
            self.assertEqual(self._writers(pauses), [each for each in turns[:pauses] if each])

    def test_a_message_goes_on_after_every_word(self) -> None:
        turns = [2, None, None, 3, None, None, 2]
        for pauses in range(1, len(turns) + 1):
            served = self._writers(pauses, kind=FrameType.ACTIVATION, size=MESSAGE_TOKENS)
            self.assertEqual(served, [each for each in turns[:pauses] if each])

    def test_only_words_wait_for_the_share_of_an_input(self) -> None:
        self.word = 3
        self._send(FrameType.ACTIVATION, 2, 1)
        self._send(FrameType.TRUNCATE, 2, 5)
        self._send(FrameType.ACTIVATION, 2, 1)
        self._send(FrameType.END, 2)
        self._send(FrameType.BEGIN, 4)
        served = self._pauses(4)
        self.assertEqual(served, [("ACTIVATION", 2), ("TRUNCATE", 2), ("BEGIN", 4), ("ACTIVATION", 2)])
        self.assertEqual(self._names(self.pending), [("END", 2)])

    def test_a_message_in_a_pause_of_a_text_does_not_stop_the_words(self) -> None:
        self.word = 3
        for request_id, size in ((2, 1), (3, MESSAGE_TOKENS), (2, 1), (2, 1)):
            self._send(FrameType.ACTIVATION, request_id, size)
        self.during[3] = 1
        self.assertEqual([request_id for _kind, request_id in self._pauses(3)], [2, 3, 2, 2])
        self.assertEqual(self.depths, [1, 2, 2, 3, 2])  # the last word goes right after the message


class RootOrderTests(unittest.TestCase):
    def test_only_the_answers_of_chats_that_write_go_first(self) -> None:
        returned: queue.Queue = queue.Queue()

        def answers(kind: FrameType, request_id: int, step: int = 0):
            return SimpleNamespace(frame_type=kind, request_id=request_id, step=step), 0.0

        stop = answers(FrameType.ERROR, 0)
        values = [
            answers(FrameType.PREFILL_ACK, 1), answers(FrameType.TOKEN, 2, 1), answers(FrameType.PREFILL_ACK, 3),
            answers(FrameType.VERIFY_RESULT, 4), answers(FrameType.TOKEN, 2, 2), answers(FrameType.TOKEN, 3),
            stop, answers(FrameType.TOKEN, 2, 3),
        ]
        for value in values:
            returned.put(value)
        served, admits = [], []
        # The third one still has a part of its prompt to send.
        _Clock(self)
        give_way = RootGivesWay(returned, {1: 0, 2: 0, 3: 1, 4: 0}.get, served.append, admits.append)
        for turn in range(1, 9):
            give_way(1)
            self.assertEqual(len(served), min(turn, 3))
        self.assertEqual(served, [values[1], values[3], values[4]])
        left = [returned.get_nowait() for _ in range(returned.qsize())]
        self.assertEqual(left, [values[0], values[2], values[5], stop, values[7]])
        self.assertEqual(admits, [])
        # A new request comes in when no word waits.
        for value in (values[2], values[1]):
            returned.put(value)
        for _ in range(3):
            give_way(1)
        self.assertEqual((served[3:], admits), ([values[1]], [1, 1]))

    def test_a_broken_connection_is_for_the_scheduler(self) -> None:
        returned: queue.Queue = queue.Queue()
        returned.put(ConnectionError("gone"))
        give_way = RootGivesWay(returned, lambda _request: 0, self.fail, self.fail)
        give_way(1)
        self.assertEqual(returned.qsize(), 1)

    def test_the_text_or_the_message_that_it_reads_has_its_share(self) -> None:
        clock, returned, served, admits = _Clock(self), queue.Queue(), [], []

        def serve(value) -> None:
            served.append(value[0].request_id)
            clock.now += 3  # as long as three pauses

        def pauses(count: int, reading: int) -> list[int]:
            served.clear()
            for _ in range(count):
                clock.now += 1
                give_way(reading)
            return list(served)

        rest = {1: MESSAGE_TOKENS + 1, 2: 0, 3: 0, 5: MESSAGE_TOKENS}
        give_way = RootGivesWay(returned, rest.get, serve, admits.append)
        for request_id in (2, 3) * 5:
            returned.put((SimpleNamespace(frame_type=FrameType.TOKEN, request_id=request_id), 0.0))
        self.assertEqual(pauses(4, reading=1), [2, 3])
        self.assertEqual(admits, [1, 1])  # who arrives does not wait
        self.assertEqual(pauses(3, reading=1), [2, 3])
        self.assertEqual(pauses(3, reading=5), [2])  # another input has its own share
        self.assertEqual(pauses(3, reading=5), [3])
        self.assertEqual(pauses(2, reading=1), [2, 3])


class PauseTests(unittest.TestCase):
    """What ggml asks before and after each operation of an input."""

    def setUp(self) -> None:
        self.names = {1: b"MUL_MAT", 2: b"ADD", 3: b"FLASH_ATTN_EXT"}
        self.pauses = _Pauses(SimpleNamespace(ggml_op_desc=Mock(side_effect=self.names.get)))
        self.api = SimpleNamespace(llama_decode=self._decode)

    def _decode(self, _context, _batch) -> int:
        for tensor in (1, 2, 3, 2):
            if self.pauses._eval(tensor, True, None) and not self.pauses._eval(tensor, False, None):
                return 2
        return 0

    def test_only_a_long_input_stops_and_only_after_its_slow_operations(self) -> None:
        inside = []
        status = self.pauses.decode(self.api, None, None, lambda: inside.append(self._decode(None, None)))
        self.assertEqual((status, inside), (0, [0, 0]))
        self.assertFalse(any(self.pauses._eval(tensor, True, None) for tensor in self.names))

    def test_what_runs_in_a_pause_can_have_its_own_ones(self) -> None:
        log = []

        def message() -> None:
            log.append("message")
            status = self.pauses.decode(self.api, None, None, lambda: log.append(self._decode(None, None)))
            self.assertEqual(status, 0)

        self.assertEqual(self.pauses.decode(self.api, None, None, message), 0)
        self.assertEqual(log, ["message", 0, 0] * 2)

    def test_the_failure_of_an_inner_input_is_only_its_own(self) -> None:
        failures = []

        def message() -> None:
            try:
                self.pauses.decode(self.api, None, None, lambda: 1 / 0)
            except LlamaCppRuntimeError as error:
                failures.append(type(error.__cause__))

        self.assertEqual(self.pauses.decode(self.api, None, None, message), 0)
        self.assertEqual(failures, [ZeroDivisionError] * 2)

    def test_a_pause_that_fails_ends_the_input(self) -> None:
        def fails() -> None:
            raise BrokenPipeError("the parent has gone")

        with self.assertRaisesRegex(LlamaCppRuntimeError, "pause_failed") as failure:
            self.pauses.decode(self.api, None, None, fails)
        self.assertIsInstance(failure.exception.__cause__, BrokenPipeError)
        self.assertEqual(self.pauses.decode(self.api, None, None, lambda: None), 0)


class _PausedStage(_FakeStage):
    """Reads each long input until some requests of others run in its pauses."""

    def __init__(self, short: dict[int, int], *, seconds: float = 0.0) -> None:
        super().__init__(tail=True)
        self.options.interruptible = True
        self.meanwhile, self.short = None, short
        self.seconds = seconds  # what any input takes when nothing is paused
        self.running: list[int] = []
        self.log: list[tuple[int, ...]] = []  # the requests of each input and of those paused for it

    def forward_tokens(self, request_id, tokens, *, logits_rows="all"):
        if not self.running:
            time.sleep(self.seconds)
        self.running.append(request_id)
        self.log.append(tuple(self.running))
        if len(tokens) > SHORT_INPUT_TOKENS:
            inside, deadline = 0, time.monotonic() + 5
            while inside < self.short.get(request_id, 0) and time.monotonic() < deadline:
                before = len(self.log)
                self.meanwhile()
                served = sum(len(each) == len(self.running) + 1 for each in self.log[before:])
                assert served <= 1  # one at each pause
                inside += served
        self.running.pop()
        return super().forward_tokens(request_id, tokens, logits_rows=logits_rows)


class ExecutorTests(unittest.TestCase):
    long = (np.arange(30, dtype=np.int32) % 16).tobytes()
    word = np.array([4], dtype=np.int32).tobytes()

    def test_marked_requests_are_answered_during_a_long_one(self) -> None:
        stage, paused = _PausedStage({1: 2}), protocol.PAUSED
        responses = _serve(_executor(stage, head=True, max_exact=1), [
            (protocol.OP_BEGIN, 1, {}),
            (protocol.OP_BEGIN, 2, {}),
            (protocol.OP_TOKENS, 1, {"mode": protocol.MODE_LAST, "payload": self.long}),
            (protocol.OP_TOKENS + paused, 2, {"mode": protocol.MODE_LAST, "payload": self.word}),
            (42 + paused, 2, {}),
            (protocol.OP_TOKENS + paused, 2, {"mode": protocol.MODE_LAST, "payload": self.word}),
            (protocol.OP_TRUNCATE, 2, {"arg": 1}),
            (protocol.OP_CLOSE, 0, {}),
        ])
        self.assertEqual(stage.log, [(1,), (1, 2), (1, 2)])
        self.assertEqual([status for status, *_ in responses], [
            protocol.STATUS_OK, protocol.STATUS_OK,
            protocol.STATUS_OK + paused, protocol.STATUS_ERROR + paused, protocol.STATUS_OK + paused,
            protocol.STATUS_OK, protocol.STATUS_OK, protocol.STATUS_OK,
        ])
        words = [np.frombuffer(data, dtype=np.int32).tolist() for _, kind, _, data in responses if kind == protocol.KIND_TOKENS]
        self.assertEqual(words, [[5], [5], [(29 % 16 + 1) % 16]])
        self.assertEqual(stage.positions, {1: 30, 2: 1})

    def test_a_long_request_in_a_pause_has_its_own_pauses(self) -> None:
        stage, paused = _PausedStage({1: 2, 2: 1}), protocol.PAUSED
        ask = {"mode": protocol.MODE_LAST, "payload": self.word}
        responses = _serve(_executor(stage, head=True, max_exact=1), [
            *((protocol.OP_BEGIN, request_id, {}) for request_id in (1, 2, 3)),
            (protocol.OP_TOKENS, 1, {"mode": protocol.MODE_LAST, "payload": self.long}),
            (protocol.OP_TOKENS + paused, 2, {"mode": protocol.MODE_LAST, "payload": self.long}),
            (protocol.OP_TOKENS + 2 * paused, 3, ask),
            (protocol.OP_TOKENS + paused, 3, ask),
            (protocol.OP_CLOSE, 0, {}),
        ])
        self.assertEqual(stage.log, [(1,), (1, 2), (1, 2, 3), (1, 3)])
        self.assertEqual([status // paused for status, *_ in responses], [0, 0, 0, 2, 1, 1, 0, 0])
        self.assertEqual(stage.positions, {1: 30, 2: 30, 3: 2})

    def test_the_rest_waits_for_the_long_one(self) -> None:
        stage = _PausedStage({})
        executor = _executor(stage, head=True, max_exact=1)
        source, sink = io.BytesIO(), io.BytesIO()
        protocol.write_request(source, protocol.OP_BEGIN, 1)
        protocol.write_request(source, protocol.OP_BEGIN + protocol.PAUSED, 2)
        source.seek(0)
        inbox = protocol._Inbox(source)
        deadline = time.monotonic() + 5
        while inbox._arrived.qsize() < 3 and time.monotonic() < deadline:  # and the end of the input
            time.sleep(0.001)
        self.assertIsNone(inbox.urgent(0))
        self.assertTrue(executor._answer(inbox.get(), sink))
        self.assertIsNone(inbox.urgent(1))
        self.assertEqual(inbox.urgent(0)[2], 2)
        self.assertIsNone(inbox.urgent(0))
        for _ in range(2):  # the parent has gone
            with self.assertRaises(EOFError):
                inbox.get()
            inbox._next = EOFError()


class _Pipes:
    """A runner and the loop of its executor, which runs in a thread."""

    def __init__(self, serve) -> None:
        (child_in, stdin), (stdout, child_out) = os.pipe(), os.pipe()
        self.child_in, self.child_out = os.fdopen(child_in, "rb"), os.fdopen(child_out, "wb")
        self.runner = runner = LlamaCppStageRunner.__new__(LlamaCppStageRunner)
        runner._lock, runner._admission, runner._positions = threading.RLock(), threading.Lock(), {}
        runner._profile_control = runner._profile_thread = None
        runner.config = SimpleNamespace(interruptible=True)
        runner.spec, runner.tail, runner.hidden_size = SimpleNamespace(first=True), True, 3
        self.exit: int | None = None
        runner._process = SimpleNamespace(
            stdin=os.fdopen(stdin, "wb"), stdout=os.fdopen(stdout, "rb"), returncode=None,
            poll=lambda: self.exit, wait=lambda timeout: self.child.join(timeout), kill=self._fail,
        )

        def run() -> None:
            try:
                serve(self.child_in, self.child_out)
            finally:
                self.exit = 0
                self.child_out.close()

        self.child = threading.Thread(target=run, daemon=True)
        self.child.start()
        runner._start_receiver()

    @staticmethod
    def _fail() -> None:
        raise AssertionError("the executor had to end alone")

    def __enter__(self) -> LlamaCppStageRunner:
        return self.runner

    def __exit__(self, *_error) -> None:
        self.runner.close()
        self.child_in.close()
        self.child.join(5)


class RunnerTests(unittest.TestCase):
    long = torch.arange(30)[None] % 16

    def _word(self, runner, request_id: int, word: int) -> int:
        return runner.forward_ids_with_tokens(request_id, torch.tensor([[word]]))[1]

    def test_a_long_input_gives_way_and_both_get_their_answers(self) -> None:
        stage = _PausedStage({1: 3})
        with _Pipes(_executor(stage, head=True, max_exact=1).serve) as runner:
            for request_id in (1, 2, 3):
                runner.begin(request_id)
            seen: list[tuple[int, int]] = []

            def meanwhile(reading: int) -> None:
                self.assertEqual(reading, 1)
                if len(seen) < 3:
                    seen.append((len(seen), self._word(runner, 2 + len(seen) % 2, len(seen))))
                    if len(seen) == 3:
                        runner.end(3)

            self.assertTrue(runner.give_way_to(meanwhile))
            self.assertEqual(runner.forward_ids_with_tokens(1, self.long)[1], (29 % 16 + 1) % 16)
            self.assertEqual(seen, [(0, 1), (1, 2), (2, 3)])
            self.assertEqual(stage.log, [(1,), (1, 2), (1, 3), (1, 2)])
            self.assertEqual(self._word(runner, 1, 7), 8)  # and it goes on as always
            self.assertEqual(runner._positions, {1: 31, 2: 2})
            self.assertEqual(stage.positions, runner._positions)
            # A short input never waits for the work of others.
            stage.seconds, runner._meanwhile = 0.02, self.fail
            runner.forward_ids_with_tokens(1, self.long[:, :SHORT_INPUT_TOKENS])
        self.assertTrue(runner._process.stdin.closed and runner._process.stdout.closed)

    def test_a_message_in_a_pause_gives_way_too(self) -> None:
        stage, seen = _PausedStage({1: 2, 2: 2}), []
        with _Pipes(_executor(stage, head=True, max_exact=1).serve) as runner:
            for request_id in (1, 2, 3):
                runner.begin(request_id)

            def meanwhile(reading: int) -> None:
                if reading == 1 and not seen:
                    seen.append("message")
                    seen.append(runner.forward_ids_with_tokens(2, self.long[:, :20])[1])
                elif stage.log.count((1, 2, 3) if reading == 2 else (1, 3)) < reading:
                    seen.append(self._word(runner, 3, len(seen)))

            runner.give_way_to(meanwhile)
            self.assertEqual(runner.forward_ids_with_tokens(1, self.long)[1], (29 % 16 + 1) % 16)
            self.assertEqual(stage.log, [(1,), (1, 2), (1, 2, 3), (1, 2, 3), (1, 3)])
            self.assertEqual(seen, ["message", 2, 3, (19 % 16 + 1) % 16, 5])
            self.assertEqual(runner._positions, {1: 30, 2: 20, 3: 3})
            self.assertEqual((runner._paused, runner._answers), (0, {}))

    def test_the_long_answers_may_come_before_the_short_ones(self) -> None:
        def serve(source, sink) -> None:
            for _ in range(3):  # the text, a message in its pause and a word in the pause of that one
                protocol.read_request(source)
            for paused, word in ((0, 11), (1, 12), (2, 13)):
                protocol.write_response(
                    sink, protocol.STATUS_OK + paused * protocol.PAUSED, protocol.KIND_TOKENS, 1,
                    np.array([word], dtype=np.int32).tobytes(),
                )
            sink.flush()
            protocol.read_request(source)

        with _Pipes(serve) as runner:
            runner._positions = {1: 0, 2: 0, 3: 0}
            words: list[int] = []

            def meanwhile(reading: int) -> None:
                if reading == 1:
                    words.append(runner.forward_ids_with_tokens(2, self.long)[1])
                else:
                    words.append(self._word(runner, 3, 3))

            runner.give_way_to(meanwhile)
            self.assertEqual(runner.forward_ids_with_tokens(1, self.long)[1], 11)
            self.assertEqual(words, [13, 12])

    def test_the_failures_of_a_pause_keep_their_name(self) -> None:
        stage = _PausedStage({1: 1})  # until the test says so
        with _Pipes(_executor(stage, head=True, max_exact=1).serve) as runner:
            runner.begin(1)

            def disconnected(_reading: int) -> None:
                raise ConnectionResetError("the stage before has gone")

            runner.give_way_to(disconnected)
            with self.assertRaisesRegex(ConnectionResetError, "before has gone"):
                runner.forward_ids_with_tokens(1, self.long)
            stage.short.clear()
            self.assertEqual(runner._paused, 0)

    def test_an_executor_that_ends_is_noticed_at_once(self) -> None:
        def serve(source, sink) -> None:
            protocol.read_request(source)
            sink.close()
            protocol.read_request(source)

        with _Pipes(serve) as runner:
            runner._positions = {1: 0}
            runner.give_way_to(lambda _reading: None)
            for words in (self.long, self.long[:, :1]):  # and so does whoever asks later
                with self.assertRaisesRegex(LlamaCppExecutorError, "stopped responding") as failure:
                    runner.forward_ids_with_tokens(1, words)
                self.assertIsInstance(failure.exception.__cause__, EOFError)
            self.assertEqual(runner._positions, {1: 0})

    def test_the_end_waits_for_the_last_answers(self) -> None:
        with _Pipes(_executor(_PausedStage({}), head=True, max_exact=1).serve) as runner:
            runner._arrived = SimpleNamespace(put=lambda _answer: time.sleep(0.02))
        self.assertTrue(runner._process.stdout.closed)

    def test_a_calibration_serves_nobody(self) -> None:
        stage = _PausedStage({}, seconds=0.02)
        with _Pipes(_executor(stage, head=True, max_exact=1).serve) as runner:
            runner.begin(1)
            runner.give_way_to(self.fail)
            runner._profile_thread = threading.get_ident()
            self.assertEqual(runner.forward_ids_with_tokens(1, self.long)[1], (29 % 16 + 1) % 16)


class _Gives(_LlamaCpp):
    """A stage that pauses each long input for a while."""

    def __init__(self, spec) -> None:
        super().__init__(spec)
        self.running: list[int] = []
        self.word_seconds = 0.0
        self.gave = 0  # words in a pause
        self.went = 0.0  # seconds of the long inputs without them
        self.passed: Counter[int] = Counter()  # the inputs in a pause of one or two others
        self.log: list[tuple[int, int]] = []  # the request and the size of each input that ends
        self.at_pause = self.at_end = lambda _request_id: None

    def give_way_to(self, meanwhile) -> bool:
        self.meanwhile = meanwhile
        return True

    def end(self, request_id: int) -> None:
        assert request_id not in self.running
        super().end(request_id)

    def _read(self, request_id: int, words, places) -> torch.Tensor:
        paused = len(self.running)
        assert request_id not in self.running
        assert not paused or len(words) <= (MESSAGE_TOKENS if paused == 1 else SHORT_INPUT_TOKENS)
        self.passed[paused] += 1
        started = time.perf_counter()
        if len(words) > SHORT_INPUT_TOKENS:
            self.running.append(request_id)
            try:
                self.at_pause(request_id)
                for _ in range(15):
                    self.meanwhile(request_id)
                    time.sleep(0.0005)
                self.at_end(request_id)
            finally:
                self.running.pop()
                self.went += time.perf_counter() - started
        elif self.word_seconds:
            time.sleep(self.word_seconds)
            if paused:
                self.gave += 1
                self.went -= time.perf_counter() - started
        self.log.append((request_id, len(words)))
        return super()._read(request_id, words, places)


class RouteTests(unittest.TestCase):
    """The real engine and the real loops of the stages, over TCP."""

    @staticmethod
    def _route(**config) -> _Route:
        return _Route(
            _Gives, others=_Gives, prefill_chunk_tokens=32, prefill_inflight_chunks=3, max_active_sequences=4, **config
        )

    def _assert_clean(self, route: _Route) -> None:
        """The route works, and once the last frames arrive no stage keeps a word."""

        deadline = time.monotonic() + 5
        while any(stage.words for stage in self._stages(route)) and time.monotonic() < deadline:
            time.sleep(0.001)
        self.assertEqual([stage.words for stage in self._stages(route)], [{}] * 3)
        self.assertTrue(route.engine.healthy)

    @staticmethod
    def _stages(route: _Route) -> list[_Gives]:
        return [route.engine._runner, *route.stages.values()]

    def test_the_answers_are_the_same_while_other_chats_send_long_texts(self) -> None:
        chance = random.Random(4)
        with self._route(max_retained_sessions=2, share_common_beginnings=True) as route:
            waiting, client = [], 0
            for _ in range(5):
                for size, count in ((4, 40), (150, 3), (90, 12), (30, 40)):
                    client += 1
                    prompt = [chance.randrange(VOCABULARY) for _ in range(size)]
                    options = {"temperature": 0.8, "top_p": 0.9} if client % 3 == 0 else {}
                    waiting.append((prompt, count, options, route.ask(prompt, count, client=client, **options)))
                    time.sleep(0.004)
            for prompt, count, options, future in waiting:
                self.assertEqual(future.result(30).token_ids, expected(prompt, count, **options))
            self._assert_clean(route)
            for stage in self._stages(route):
                self.assertGreater(stage.passed[1], 5)
            self.assertGreater(sum(stage.passed[2] for stage in route.stages.values()), 0)

    def test_the_shortest_text_goes_whole_before_the_rest(self) -> None:
        texts = {1: list(range(40)) * 8, 2: list(range(40)) * 6, 3: [5] * 30, 4: list(range(40)) * 4}
        with self._route() as route:
            asked, order = {}, []

            def ask(client: int) -> None:
                asked[client] = route.ask(texts[client], 2, client=client)
                asked[client].add_done_callback(lambda _future: order.append(client))

            def at_pause(request_id: int) -> None:
                if request_id == len(asked) < 3:  # each one comes during the first chunk of the one before
                    ask(request_id + 1)
                elif request_id == 2 and len(root.words[2]) == 192:
                    ask(4)  # the first one has let enough tokens pass

            root = route.engine._runner
            root.at_pause = at_pause
            ask(1)
            deadline = time.monotonic() + 20
            while len(order) < 4 and time.monotonic() < deadline:
                time.sleep(0.001)
            for client, text in texts.items():
                self.assertEqual(asked[client].result(0).token_ids, expected(text, 2))
            self.assertEqual(order, [3, 2, 1, 4])
            self._assert_clean(route)
            for stage in self._stages(route):
                turns = [(request, len(list(chunks))) for request, chunks in groupby(
                    request for request, size in stage.log if size > SHORT_INPUT_TOKENS and request != 3
                )]
                self.assertEqual(turns, [(1, 1), (2, 7), (1, 9), (4, 5)])

    def _ends(self, first: list[int], *others: list[int], count: int = 2, **config) -> list[tuple[int, int]]:
        """What the root ends first when the others come during the first chunk of one."""

        with self._route(**config) as route:
            root, asked = route.engine._runner, {}

            def at_pause(_request_id: int) -> None:
                if not asked:
                    asked.update({index: route.ask(text, count, client=index) for index, text in enumerate(others, 2)})

            root.at_pause = at_pause
            self.assertEqual(route.answer(first, 2), expected(first, 2))
            for index, text in enumerate(others, 2):
                self.assertEqual(asked[index].result(20).token_ids, expected(text, count))
            self._assert_clean(route)
            return root.log

    def test_a_new_message_does_not_wait_for_the_root(self) -> None:
        text, other, message = list(range(40)) * 8, list(range(40)) * 2, [5] * 30
        self.assertEqual(self._ends(text, other, message)[:2], [(3, 30), (1, 32)])
        ends = self._ends(text, [6], message, [7])
        self.assertLessEqual({(2, 1), (3, 30), (4, 1)}, set(ends[:ends.index((1, 32))]))
        # The end of a prompt goes on, and so does a text that others could copy.
        self.assertEqual(self._ends(text[:60], message)[0], (1, 32))
        self.assertEqual(self._ends(text, message, share_common_beginnings=True, max_retained_sessions=2)[0], (1, 32))
        # There is no place for a fifth request.
        ends = self._ends(text, [6], [7], [8], [9], count=40)
        self.assertLess(ends.index((1, 32)), ends.index((5, 1)))

    def test_every_prompt_has_its_share_of_a_route_without_idle_moments(self) -> None:
        # A message goes on after each word, and a text after one of each chat.
        for size, chunks, words in ((30, 1, 1), (96, 3, 3)):
            with self.subTest(size=size), self._route() as route:
                root, begun = route.engine._runner, []

                def an_answer_waits(_request_id: int) -> None:
                    while not route.engine._received_frames.qsize():
                        time.sleep(0.0005)

                root.word_seconds = 0.004  # the others are faster, so an answer always waits for it
                root.at_pause = lambda _request_id: begun.append(root.passed[0])
                root.at_end = an_answer_waits
                chats = [route.ask([index], 480, client=index) for index in (1, 2, 3)]
                while len(root.log) < 30:
                    time.sleep(0.001)
                prompt = [index % VOCABULARY for index in range(size)]
                self.assertEqual(route.answer(prompt, 1, client=4), expected(prompt, 1))
                self.assertFalse(any(chat.done() for chat in chats))
                # Each share is as long as a word. The one of the last words of a chunk may be outside it.
                self.assertLessEqual(root.gave, words * (root.went / root.word_seconds + chunks))
                # The next chunk goes after a word of each chat too. The root serves up to four answers together.
                between = [after - before - 1 for before, after in zip(begun, begun[1:])]
                self.assertEqual([1 <= served <= 2 + 4 for served in between], [True] * (chunks - 1), between)
                for index, chat in enumerate(chats, 1):
                    route.engine.cancel(index)
                    with self.assertRaises(CancelledError):
                        chat.result(20)
                self._assert_clean(route)

    def test_a_chat_goes_on_with_what_it_had_read(self) -> None:
        with self._route(max_retained_sessions=4) as route:
            texts = {"a": [3, 4, 5], "b": list(range(40)) * 3}
            for turn in range(3):
                futures = {
                    name: route.ask(text, 20, client=turn * 2 + index, session_key=name)
                    for index, (name, text) in enumerate(texts.items())
                }
                for name, future in futures.items():
                    words = future.result(20).token_ids
                    self.assertEqual(words, expected(texts[name], 20))
                    texts[name] += [*words, *([1, 2] * (30 if name == "b" else 1))]
            self.assertEqual(route.engine.session_stats["reuse_hits"], 4)

    CHAT = [*range(35), 1, 2, 3]  # it begins with 35 tokens that others may have in common

    def _chats(self, share: bool) -> _Route:
        """A route that keeps two chats."""

        common = patch.object(engine_module, "MIN_COMMON_TOKENS", 2)
        common.start()
        self.addCleanup(common.stop)
        return self._route(max_retained_sessions=2, share_common_beginnings=share)

    def _next(self, route: _Route, text: list[int], *, client: int, **options) -> int:
        """The next message of the chat. Returns how much of it the route had already read."""

        asked = route.ask(text, 4, client=client, session_key="chat", common_tokens=35, **options).result(20)
        self.assertEqual(asked.token_ids, expected(text, 4))
        text += [*asked.token_ids, 9]
        return asked.reused_kv_tokens

    def test_a_chat_cancelled_while_its_text_waits_leaves_its_place(self) -> None:
        for share in (False, True):
            with self.subTest(share=share), self._chats(share) as route:
                root, chat, asked = route.engine._runner, list(self.CHAT), []
                self._next(route, chat, client=1)

                def at_pause(_request_id: int) -> None:
                    if not asked:
                        asked.append(route.ask([*chat, *([9, 8] * 150)], 4, client=3, session_key="chat", common_tokens=35))
                    elif (waits := route.engine._jobs_by_client.get(3)) and waits.wire_id is not None:
                        self.assertFalse(waits.inflight_waves)
                        route.engine.cancel(3)

                root.at_pause = at_pause
                self.assertEqual(route.answer([7] * 200, 4, client=2), expected([7] * 200, 4))
                with self.assertRaises(CancelledError):
                    asked[0].result(20)
                self.assertEqual(route.engine._retained_sessions, {})
                self.assertEqual(self._next(route, chat, client=4), 0)  # everything again, once
                self.assertGreater(self._next(route, chat, client=5), 40)

    def test_a_chat_that_leaves_with_its_last_word_leaves_its_place(self) -> None:
        with self._chats(False) as route:
            chat, words = list(self.CHAT), []

            def leaves(client: int, *_word) -> None:
                words.append(client)
                if len(words) == 4:
                    route.engine.cancel(client)

            self._next(route, chat, client=1)
            self.assertGreater(self._next(route, chat, client=2, on_token=leaves), 35)
            self.assertEqual(route.engine._retained_sessions, {})
            self.assertEqual(self._next(route, chat, client=3), 0)
            self.assertGreater(self._next(route, chat, client=4), 40)

    def test_nobody_begins_with_the_text_of_a_chat_that_was_cancelled(self) -> None:
        with self._chats(True) as route:
            chat, last, go = list(self.CHAT), route.stages[2], threading.Event()
            self._next(route, chat, client=1)
            last.at_pause = lambda _request_id: go.wait(10)  # so the answers to the chunks do not come yet
            asked = route.ask([*chat, *([9, 8] * 150)], 4, client=2, session_key="chat", common_tokens=35)
            try:
                deadline = time.monotonic() + 5
                while not (job := route.engine._jobs_by_client[2]).inflight_waves and time.monotonic() < deadline:
                    time.sleep(0.001)
                route.engine.cancel(2)
                while not job.cancel_sent and time.monotonic() < deadline:
                    time.sleep(0.001)
                self.assertTrue(job.cancel_sent and job.inflight_waves)
                other = route.ask([*self.CHAT[:35], 5, 5, 5], 4, client=3, common_tokens=35)
                time.sleep(0.05)
            finally:
                go.set()
            with self.assertRaises(CancelledError):
                asked.result(20)
            self.assertEqual(other.result(20).token_ids, expected([*self.CHAT[:35], 5, 5, 5], 4))
            self._assert_clean(route)

    def test_a_text_cancelled_in_a_pause_does_not_stop_the_route(self) -> None:
        text, message, writing = list(range(40)) * 8, [5] * 30, [7, 8]
        with self._route() as route:
            root, asked, waited = route.engine._runner, [], []

            def at_pause(request_id: int) -> None:
                if len(root.words[request_id]) == 32:  # a message comes, and the text loses its owner
                    asked.append(route.ask(message, 4, client=3))
                    route.engine.cancel(2)
                elif asked and not waited:  # the message goes first, and all the answers to the text come
                    waited.append((request_id, *root.running))
                    time.sleep(0.05)

            root.at_pause = at_pause
            chat = route.ask(writing, 60, client=1)
            with self.assertRaises(CancelledError):
                route.ask(text, 4, client=2).result(20)
            self.assertEqual(asked[0].result(20).token_ids, expected(message, 4))
            self.assertEqual(chat.result(20).token_ids, expected(writing, 60))
            self.assertEqual(waited, [(3, 2, 3)])
            self._assert_clean(route)

    def test_any_cancellation_leaves_the_route_clean(self) -> None:
        chance = random.Random(9)
        with self._route() as route:
            for client in range(0, 60, 3):
                long, other = ([chance.randrange(VOCABULARY) for _ in range(130)] for _ in range(2))
                futures = [route.ask(prompt, 30, client=client + index) for index, prompt in enumerate((long, other, [client % 40]))]
                time.sleep(chance.uniform(0, 0.06))
                route.engine.cancel(client + chance.randrange(3))
                for prompt, future in zip((long, other, [client % 40]), futures):
                    try:
                        self.assertEqual(future.result(20).token_ids, expected(prompt, 30))
                    except CancelledError:
                        pass
            self._assert_clean(route)


class OptionTests(unittest.TestCase):
    def _executor(self, *extra: str) -> LlamaCppExecutorConfig:
        parser = argparse.ArgumentParser()
        add_native_gguf_arguments(parser)
        return native_gguf_runtime_from_args(parser.parse_args([
            "--native-gguf-package", "pkg", "--native-gguf-package-id", "a" * 64, "--native-gguf-executor", "llama-cpp",
            "--llama-cpp-build-dir", "build", "--llama-cpp-view-cache", "views", *extra,
        ])).llama_cpp

    def test_only_a_compact_cpu_stage_with_several_requests_gives_way(self) -> None:
        compact = ("--llama-cpp-compact-cpu", "--llama-cpp-max-sequences")
        self.assertTrue(self._executor(*compact, "2").interruptible)
        for extra in (
            (), (*compact, "1"), (*compact, "2", "--llama-cpp-gpu-layers", "9"),
            (*compact, "2", "--llama-cpp-uninterrupted"),
        ):
            with self.subTest(extra=extra):
                self.assertFalse(self._executor(*extra).interruptible)

    def test_the_rest_of_the_stages_refuse_it(self) -> None:
        for options in ({}, {"compact_cpu": True, "gpu_layers": 1}, {"compact_cpu": True, "interruptible": 1}):
            with self.subTest(options=options):
                with self.assertRaisesRegex(ValueError, "interrupt"):
                    LlamaCppExecutorConfig(build_dir="build", view_cache="views", **{"interruptible": True, **options})
                with self.assertRaisesRegex(ValueError, "interruptible"):
                    LlamaCppStageOptions(threads=1, **{"interruptible": True, **options})
        with self.assertRaisesRegex(ValueError, "Muse"):
            LlamaCppStageOptions(threads=1, compact_cpu=True, muse_residual=True, interruptible=True)


_BUILD_DIR = os.environ.get("MYCELLIOS_LLAMA_CPP_DIR")
_MODEL = os.environ.get("MYCELLIOS_LLAMA_CPP_MODEL")
_CONFIG = os.environ.get("MYCELLIOS_LLAMA_CPP_CONFIG")


@unittest.skipUnless(_BUILD_DIR and _MODEL and _CONFIG, "pinned llama.cpp build, GGUF model and config are not configured")
class PhysicalTests(unittest.TestCase):
    def test_a_paused_input_gives_the_same_bits_as_a_whole_one(self) -> None:
        import json

        from distributed_runtime.llama_cpp_install import select_build
        from distributed_runtime.model import StageModelSpec

        total = int(json.loads(Path(_CONFIG).read_text(encoding="utf-8"))["num_hidden_layers"])
        cut = total // 2
        numbers = np.random.default_rng(3)
        text, words, messages = (
            torch.from_numpy(numbers.integers(3, 1000, size=(1, count))) for count in (200, 60, 4 * LONG)
        )
        results = {}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            packages = [
                build_native_gguf_stage(
                    _MODEL, root / f"stage-{start}", config_source=_CONFIG, layer_start=start, layer_end=end,
                    total_layers=total, model_source="hf://physical/model", model_revision=None,
                )
                for start, end in ((0, cut), (cut, total))
            ]
            for interruptible in (False, True):
                config = LlamaCppExecutorConfig(
                    build_dir=_BUILD_DIR, view_cache=str(root / "views"), build=select_build(), compact_cpu=True,
                    batch_tokens=64, max_sequences=4, context_tokens=512, interruptible=interruptible,
                )
                runners = [
                    LlamaCppStageRunner(StageModelSpec(
                        model_name="physical", layer_start=package.layer_start, layer_end=package.layer_end,
                        total_layers=total, threads=2, artifact_identity=package.artifact_identity,
                        stage_package_identity=package.package_identity, canonical_model_source=package.model_source,
                        canonical_model_revision=package.model_revision,
                    ), str(package.root), package.package_id, config)
                    for package in packages
                ]
                try:
                    results[interruptible] = self._read(runners, text, words, messages, interruptible)
                finally:
                    for runner in runners:
                        runner.close()
        for name, whole in results[False].items():
            np.testing.assert_array_equal(whole, results[True][name], err_msg=name)

    def _read(self, runners, text, words, messages, interruptible: bool) -> dict[str, np.ndarray]:
        head, tail = runners
        for runner in runners:
            for request_id in (1, 2, 4):
                runner.begin(request_id)
        rows: dict[str, list[np.ndarray]] = {"text": [], "words": [], "messages": [], "copy": []}
        waiting = {2: deque(words.split(1, dim=1)), 4: deque(messages.split(LONG, dim=1))}
        pauses, depths = Counter(), {head: 0, tail: 0}

        def run(name: str, request_id: int, tokens: torch.Tensor, **options) -> None:
            hidden = head.forward_ids(request_id, tokens)
            rows[name] += [hidden.numpy(), np.asarray(tail.forward_scores(request_id, hidden, **options))]

        def meanwhile(reading: int) -> None:
            """Words in the pauses of a message in those of a text."""

            pauses[reading] += 1
            for runner in runners:
                depths[runner] = max(depths[runner], runner._paused)
            if reading == 1 and pauses[1] % 3 == 1 and waiting[4]:
                run("messages", 4, waiting[4].popleft())
            elif waiting[2]:
                run("words", 2, waiting[2].popleft())

        for runner in runners:
            self.assertEqual(runner.give_way_to(meanwhile), interruptible)
        for part in text.split(100, dim=1):
            run("text", 1, part)
        self.assertEqual(list(depths.values()), [2, 2] if interruptible else [0, 0])
        for request_id, name in ((4, "messages"), (2, "words")):
            while waiting[request_id]:
                run(name, request_id, waiting[request_id].popleft())
        # A copy goes from one context to another one.
        for runner in runners:
            runner.begin_from(3, 1, 150)
        run("copy", 3, words[:, :5], all_rows=True)
        return {name: np.concatenate([part.reshape(-1) for part in parts]) for name, parts in rows.items()}


if __name__ == "__main__":
    unittest.main()
