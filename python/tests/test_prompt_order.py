"""The order of the prompts at a root that reads one chunk at a time."""

from __future__ import annotations

from collections import deque
import math
import queue
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import torch

from distributed_runtime import engine as engine_module
from distributed_runtime.engine import GenerationInput
from distributed_runtime.prompt_order import (
    CHUNK_COST, MAX_WINDOW_CHUNKS, PromptWindow, chunk_size, one_text_at_a_time,
)
from tests.test_give_way import _Gives
from tests.test_sampled_words import _One, _Route, expected


class TextOrderTests(unittest.TestCase):
    """Which prompt goes on, when the route reads them one by one."""

    @staticmethod
    def _read(texts: dict[str, tuple[int, int]], *, chunk: int = 64) -> dict[str, int]:
        """What the root has sent when each text ends. Each one has its tokens and
        what the root had sent, or more, when it came."""

        sent, waiting, active, ends = 0, dict(texts), {}, {}
        while waiting or active:
            for name, (tokens, arrives) in list(waiting.items()):
                if sent >= arrives or not active:
                    active[name] = SimpleNamespace(name=name, rest=tokens, due=sent + tokens)
                    del waiting[name]
            first = one_text_at_a_time(active.values(), chunk=chunk, room=True)[0]
            step = min(chunk, first.rest)
            sent, first.rest = sent + step, first.rest - step
            if not first.rest:
                ends[first.name] = sent
                del active[first.name]
        return ends

    def test_texts_go_one_after_another_and_the_shortest_first(self) -> None:
        self.assertEqual(self._read({"a": (640, 0), "b": (640, 0), "c": (320, 0)}), {"c": 320, "a": 960, "b": 1600})
        # One that is about to end is shorter than a new one.
        self.assertEqual(self._read({"a": (640, 0), "b": (320, 384)}), {"a": 640, "b": 960})
        self.assertEqual(self._read({"a": (640, 0), "b": (128, 384)}), {"b": 512, "a": 768})

    def test_nobody_lets_more_tokens_pass_than_its_own(self) -> None:
        texts = {f"short {index}": (192, 192 * index) for index in range(40)}
        ends = self._read({"long": (1920, 0), **texts})
        self.assertLessEqual(ends["long"], 2 * 1920)
        self.assertGreater(ends["long"], 1920 + 1536)  # and it lets them pass until then
        self.assertEqual(sorted(ends, key=ends.get)[:9], [f"short {index}" for index in range(9)])

    def test_only_what_fits_in_a_chunk_goes_to_a_full_route(self) -> None:
        texts = [SimpleNamespace(rest=rest, due=due) for rest, due in ((65, 1), (64, 9), (900, 2), (3, 4))]
        orders = {
            room: [(each.rest, each.due) for each in one_text_at_a_time(texts, chunk=64, room=room)]
            for room in (True, False)
        }
        self.assertEqual(orders, {True: [(65, 1), (900, 2), (3, 4), (64, 9)], False: [(3, 4), (64, 9)]})


class ChunkTests(unittest.TestCase):
    def test_a_route_reads_a_text_about_as_soon_as_with_the_best_size(self) -> None:
        def time_of(size: int) -> int:  # a stage takes one for each token
            chunks = math.ceil(text / size)
            return chunks * CHUNK_COST + text + (stages - 1) * (CHUNK_COST + size)

        for stages in (2, 3, 4, 8):
            for text in (65, 100, 321, 612, 1_193, 3_534, 30_000):
                with self.subTest(stages=stages, text=text):
                    size = chunk_size(text, least=64, most=256, stages=stages)
                    self.assertLessEqual(time_of(size), 1.02 * min(map(time_of, (64, 128, 192, 256))))

    def test_the_text_and_the_route_decide_the_size(self) -> None:
        sizes = {
            text: [chunk_size(text, least=64, most=300, stages=stages) for stages in (1, 2, 4)]
            for text in (10, 321, 1_193, 3_534)
        }
        self.assertEqual(sizes, {
            10: [256, 64, 64], 321: [256, 128, 64], 1_193: [256, 192, 128], 3_534: [256, 256, 192],
        })

    def test_the_size_does_not_change_without_room_to_grow(self) -> None:
        for least, most in ((64, 64), (64, 0), (math.inf, 0), (math.inf, 256)):
            self.assertEqual({chunk_size(text, least=least, most=most, stages=2) for text in (10, 3_534)}, {least})
        self.assertEqual(chunk_size(3_534, least=64, most=127, stages=2), 64)


class _Fixed:
    """The chunks of the configuration, whatever the distance."""

    def __init__(self, chunks: int) -> None:
        self.chunks = self.most = chunks

    def answered(self, _sent: float, _arrived: float) -> None:
        pass


def _read(chunks: int, stages, trips, window, *, start: float = 0.0) -> float:
    """The seconds of a text in a route of virtual time.

    Each stage takes always the same for a chunk, and so does each trip.
    """

    free, now, flights = [start] * len(stages), start, deque()
    while chunks or flights:
        root = max(now, free[0])
        if flights and (not chunks or len(flights) >= window.chunks or flights[0][1] <= root):
            sent, now = flights.popleft()
            window.answered(sent, now)
            continue
        now = at = root
        for index, (takes, trip) in enumerate(zip(stages, trips, strict=True)):
            free[index] = max(at, free[index]) + takes
            at = free[index] + trip
        flights.append((now, at))
        chunks -= 1
    return now - start


class WindowTests(unittest.TestCase):
    def setUp(self) -> None:
        self.now = 0.0

    def _texts(self, window, stages, trips, *, chunks: int = 24) -> list[float]:
        """The seconds of two texts, one some time after the other."""

        seconds = []
        for _ in range(2):
            self.now += 1000.0
            seconds.append(_read(chunks, stages, trips, window, start=self.now))
        return seconds

    def test_far_stages_have_enough_chunks_to_stay_at_work(self) -> None:
        for trip, least in ((0.02, 1.1), (0.05, 1.25), (0.1, 1.5)):
            with self.subTest(trip=trip):
                stages, trips, window = [0.13] * 4, [trip] * 4, PromptWindow(4)
                before = self._texts(_Fixed(4), stages, trips)[1]
                first, second = self._texts(window, stages, trips)
                self.assertGreater(before / second, least)
                self.assertGreater(before / first, 0.9 * least)  # it helps the text that is measured, too
                self.assertAlmostEqual(second, 4 * (0.13 + trip) + 23 * 0.13)  # no stage waits for a chunk
                self.assertEqual(window.chunks, math.ceil(1.5 * 4 * (0.13 + trip) / 0.13))

    def test_near_stages_have_few_chunks_waiting(self) -> None:
        for stages, chunks in (([0.13] * 4, 6), ([0.05, 0.05, 0.2, 0.05], 4), ([0.2, 0.05, 0.05, 0.05], 4), ([0.1] * 2, 3)):
            with self.subTest(stages=stages):
                window = PromptWindow(len(stages))
                self._texts(window, stages, [0.0] * len(stages))
                self.assertEqual(window.chunks, chunks)

    def test_the_configuration_sets_the_limits(self) -> None:
        for configured, most in ((1, 1), (2, 8), (4, 16), (40, MAX_WINDOW_CHUNKS), (64, MAX_WINDOW_CHUNKS)):
            with self.subTest(configured=configured):
                window = PromptWindow(configured)
                self._texts(window, [0.01] * 2, [3.0] * 2, chunks=200)
                self.assertEqual((window.chunks, window.most), (most, most))
                self._texts(window, [0.0] * 2, [0.0] * 2, chunks=200)  # answers without any time between them
                self.assertLessEqual(window.chunks, most)
                self._texts(window, [0.01, 1.0], [0.0] * 2, chunks=200)
                self.assertEqual(window.chunks, configured)

    def test_the_window_follows_the_last_text_that_shows_the_distance(self) -> None:
        window, near, far = PromptWindow(4), [0.0] * 4, [0.1] * 4
        self._texts(window, [0.13] * 4, far)
        chunks = window.chunks
        self.assertGreater(chunks, 6)
        self._texts(window, [0.13] * 4, near, chunks=chunks - 1)  # all of it leaves at once
        self.assertEqual(window.chunks, chunks)
        self._texts(window, [0.13] * 4, near, chunks=chunks)
        self.assertEqual(window.chunks, 6)

    def test_the_wait_behind_another_text_is_not_distance(self) -> None:
        window = PromptWindow(4)
        for index in range(20):  # each one leaves when the one before is still on its way
            window.answered(float(index), index + 9.0)
        self.assertEqual(window.chunks, 14)  # 1.5 * 9 seconds of trip / 1 second between two of them
        for index in range(20, 60):
            window.answered(float(index), index + 90.0)
        self.assertEqual(window.chunks, 14)


class _FarAway(queue.Queue):
    """What arrives at a root that is far from the last stage."""

    seconds = 0.1

    def __init__(self) -> None:
        super().__init__()
        self.wire: queue.SimpleQueue = queue.SimpleQueue()
        threading.Thread(target=self._arrive, daemon=True).start()

    def put(self, value) -> None:
        self.wire.put(value) if isinstance(value, tuple) else super().put(value)

    def _arrive(self) -> None:
        while True:
            frame, sent = self.wire.get()
            time.sleep(max(0.0, sent + self.seconds - time.perf_counter()))
            super().put((frame, time.perf_counter()))


class FarRouteTests(unittest.TestCase):
    """The real engine and the real loops of the stages, over TCP."""

    def test_more_chunks_travel_and_the_answers_are_the_same(self) -> None:
        texts = [[(place * turn) % 40 for place in range(480)] for turn in (1, 3, 7)]
        far = patch.object(engine_module, "queue", SimpleNamespace(Queue=_FarAway, Empty=queue.Empty))
        with far, _Route(
            _Gives, others=_Gives, prefill_chunk_tokens=32, prefill_inflight_chunks=3, max_active_sequences=4
        ) as route:
            before = route.engine.prefill_window_stats
            self.assertEqual((before["window_chunks"], before["global_chunk_ceiling"]), (3, 12))
            self.assertEqual(route.answer(texts[0], 3), expected(texts[0], 3))
            after = route.engine.prefill_window_stats
            self.assertGreater(after["window_chunks"], 3)
            self.assertEqual((after["configured_chunks_per_request"], after["global_chunk_ceiling"]), (3, 48))
            asked = [route.ask(text, 3, client=client) for client, text in enumerate(texts)]
            for text, future in zip(texts, asked, strict=True):
                self.assertEqual(future.result(20).token_ids, expected(text, 3))
            stats = route.engine.prefill_window_stats
            self.assertGreater(stats["high_water_chunks"], 3)
            self.assertLessEqual(stats["high_water_chunks"], 12)
            self.assertEqual((stats["current_chunks"], stats["completed_chunks"]), (0, 60))

    def test_a_stage_with_room_for_one_request_does_not_wait_for_ever(self) -> None:
        # It keeps the chunks of the other text until the first one has ended.
        texts = [[(place * turn) % 40 for place in range(size)] for turn, size in ((1, 400), (3, 150))]
        with _Route(
            _One, others=_Gives, prefill_chunk_tokens=32, prefill_inflight_chunks=2, max_active_sequences=2
        ) as route:
            shorter: list = []

            def at_pause(_request_id: int) -> None:
                if not shorter:  # it comes during the first chunk of the other
                    shorter.append(route.ask(texts[1], 3, client=2))

            route.engine._runner.at_pause = at_pause
            self.assertEqual(route.answer(texts[0], 3), expected(texts[0], 3))
            self.assertEqual(shorter[0].result(20).token_ids, expected(texts[1], 3))

    @staticmethod
    def _grows() -> _Route:
        return _Route(
            _Gives, others=_Gives, prefill_chunk_tokens=32, max_prefill_chunk_tokens=128, sealed_wave_tokens=1,
            prefill_inflight_chunks=3, max_active_sequences=4,
        )

    def test_every_stage_gets_the_chunks_of_each_text(self) -> None:
        with self._grows() as route:
            for size, chunks in ((480, [96] * 5), (230, [64, 64, 64, 38]), (100, [32, 32, 32, 4]), (20, [20])):
                text = [(place * 3) % 40 for place in range(size)]
                self.assertEqual(route.answer(text, 3), expected(text, 3))
                for stage in route.stages.values():
                    self.assertEqual([size for _request, size in stage.log if size > 1], chunks)
                    stage.log.clear()

    def test_the_window_has_the_chunks_of_the_text_that_goes_first(self) -> None:
        texts = [[(place * turn) % 40 for place in range(size)] for turn, size in ((1, 480), (3, 230))]
        requests = [GenerationInput(client, torch.tensor([text]), 3) for client, text in enumerate(texts)]
        go = threading.Event()
        with patch.object(engine_module, "PromptWindow", _Fixed), self._grows() as route:

            def travelling() -> int:
                return route.engine.prefill_window_stats["current_chunks"]

            route.stages[2].at_pause = lambda _request_id: go.wait(10)
            asked = route.engine.submit(requests)
            try:
                deadline = time.monotonic() + 5
                while travelling() < 3 and time.monotonic() < deadline:
                    time.sleep(0.01)
                time.sleep(0.1)  # enough to send more
                self.assertEqual(travelling(), 3)
            finally:
                go.set()
            for text, future in zip(texts, asked, strict=True):
                self.assertEqual(future.result(20).token_ids, expected(text, 3))
            sizes = [size for _request, size in route.stages[1].log if size > 1]
            self.assertEqual(sizes, [64, 64, 64, 38] + [96] * 5)


if __name__ == "__main__":
    unittest.main()
