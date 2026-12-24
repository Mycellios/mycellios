"""Nodes that share the tokens of one request.

The members run the real stage and the real evaluation callback over a small
integer model behind the llama.cpp C API. Every token of that model depends on
every earlier cache row, so one missing, late or misplaced row changes all the
later results.

The physical test runs when ``MYCELLIOS_LLAMA_CPP_DIR`` names a directory with
the pinned Linux build and ``MYCELLIOS_LLAMA_CPP_MODEL`` a complete GGUF. It
never downloads anything.
"""

from __future__ import annotations

import ctypes as C
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest

import numpy as np

from distributed_runtime import llama_cpp_guess as guess
from distributed_runtime import llama_cpp_link as links
from distributed_runtime import llama_cpp_memory as memory
from distributed_runtime import llama_cpp_runtime as runtime
from distributed_runtime import llama_cpp_team as team
from distributed_runtime.llama_cpp_draft import LlamaCppDraftProvider

if os.name == "nt":
    raise unittest.SkipTest("the links between members need POSIX descriptors")

BLOCKS, ROW, VOCABULARY = 3, 2, 17
UNIT_BYTES = team.UNIT * BLOCKS * 2 * ROW * 8
SET_ROWS, OTHER = 42, 7


def _mix(*values) -> int:
    state = 0x9E3779B97F4A7C15
    for value in values:
        state = (state ^ (int(value) & 0xFFFFFFFFFFFFFFFF)) * 0xBF58476D1CE4E5B9 & 0xFFFFFFFFFFFFFFFF
        state ^= state >> 29
    return state


class _Model:
    """The part of the llama.cpp API that a stage uses, for one sequence."""

    def __init__(self, capacity: int, seed: int = 0) -> None:
        self.seed = seed
        self.keys = np.zeros((BLOCKS, capacity, ROW), np.uint64)
        self.values = np.zeros((BLOCKS, capacity, ROW), np.uint64)
        self.used = 0
        self.computed = 0  # tokens that went through every block
        self.pause = 0.0  # seconds before each block
        self.logits: list = []
        self.callback = None

    # What LlamaCppStage calls while it opens and closes.
    def llama_model_default_params(self):
        return SimpleNamespace()

    def llama_model_load_from_file(self, _path, _params):
        return 1

    def llama_context_default_params(self):
        return SimpleNamespace(cb_eval=None)

    def llama_init_from_model(self, _model, params):
        if params.cb_eval is not None:
            self.callback = C.cast(params.cb_eval, runtime.EvalCallback)
        return 1

    def llama_model_n_embd(self, _model):
        return 8

    def llama_model_n_layer(self, _model):
        return BLOCKS

    def llama_model_get_vocab(self, _model):
        return 1

    def llama_vocab_n_tokens(self, _vocabulary):
        return VOCABULARY

    def llama_get_memory(self, _context):
        return 1

    def llama_free(self, _context):
        pass

    def llama_model_free(self, _model):
        pass

    def llama_memory_seq_rm(self, _memory, _sequence, start, _end):
        self.used = min(self.used, start)
        return True

    def llama_get_logits_ith(self, _context, index):
        return self.logits[index].ctypes.data_as(C.POINTER(C.c_float))

    def llama_decode(self, _context, batch) -> int:
        count, first = batch.n_tokens, self.used
        assert [batch.pos[i] for i in range(count)] == list(range(first, first + count))
        self.used += count  # the cells are taken even if the graph is abandoned
        states = [_mix(self.seed, batch.token[i]) for i in range(count)]
        cells = np.arange(first, first + count, dtype=np.int64)
        for block in range(BLOCKS):
            time.sleep(self.pause)

            def write(rows, salt):
                rows[block, first:first + count] = [[_mix(state, block, salt, part) for part in range(ROW)] for state in states]

            for name, rows, run in (
                (f"norm-{block}", None, lambda: None),
                (f"cache_k_l{block} (view)", self.keys, lambda: write(self.keys, 1)),
                (f"cache_v_l{block} (view)", self.values, lambda: write(self.values, 2)),
            ):
                if not self._node(name, None if rows is None else rows[block], cells, run):
                    return 0  # the pinned build does not call an abandoned graph an error
            for index in range(count):
                # Attention: every row up to this position counts, in its place.
                end = first + index + 1
                weights = np.arange(1, 2 * end, 2, dtype=np.uint64)[:, None]
                seen = ((self.keys[block, :end] ^ (self.values[block, :end] >> np.uint64(7))) * weights).sum(dtype=np.uint64)
                states[index] = _mix(states[index], seen, block)
        self.computed += count
        self.logits = [np.array([_mix(state, token) % 997 for token in range(VOCABULARY)], np.float32) for state in states]
        return 0

    def _node(self, name, rows, cells, run) -> bool:
        """Compute one node as the scheduler does around an evaluation callback."""

        node, index = runtime.GgmlTensor(), runtime.GgmlTensor()
        node.name, node.op = name.encode(), OTHER if rows is None else SET_ROWS
        if rows is not None:
            node.data, node.nb[1] = rows.ctypes.data, ROW * 8
            index.data = cells.ctypes.data
            node.src[1] = C.addressof(index)
        watched = self.callback is not None and self.callback(C.addressof(node), True, None)
        run()
        return not watched or bool(self.callback(C.addressof(node), False, None))


class _Library:
    """Each stage opened with it gets a model of its own."""

    compact_cpu = True

    def __init__(self, seed: int = 0) -> None:
        self.api = _Model(4096, seed)
        names = {SET_ROWS: b"SET_ROWS"}

        def op_name(op):
            return names.get(op, b"OTHER")

        self._base = SimpleNamespace(ggml_op_name=op_name)


def _pipes(members: int) -> list[list]:
    """Links between every two members, by rank and peer."""

    table = [[None] * members for _ in range(members)]
    for one in range(members):
        for other in range(one + 1, members):
            (here, there), (back, forth) = os.pipe(), os.pipe()
            table[one][other], table[other][one] = links.Link(back, there), links.Link(here, forth)
    return table


class _Team:
    """A leader in this thread and helpers in others."""

    def __init__(self, members: int, *, batch: int = 128, memory_bytes: int = 0) -> None:
        self.table = _pipes(members)
        self.libraries = [_Library() for _ in range(members)]
        self.members: list = [None] * members
        self.errors: list = [None] * members
        file = tempfile.NamedTemporaryFile(delete=False)
        file.write(b"model")
        file.close()
        self.path = file.name

        def run(rank: int) -> None:
            try:
                member = team.TeamMember(self.libraries[rank], self.path, links.Group(rank, self.table[rank]),
                                         threads=1, context_tokens=2048, batch_tokens=batch,
                                         memory_bytes=memory_bytes)
                self.members[rank] = member
                if rank:
                    member.follow()
            except BaseException as error:
                self.errors[rank] = error

        self.threads = [threading.Thread(target=run, args=(rank,), daemon=True) for rank in range(1, members)]
        for thread in self.threads:
            thread.start()
        run(0)
        if self.errors[0]:
            raise self.errors[0]
        while None in self.members and not any(self.errors):
            time.sleep(0.001)
        self.leader = self.members[0]
        # The threads share one interpreter, so measured speeds mean nothing.
        self.leader._clock = lambda *_: None
        self.leader.speeds, self.leader.extras = [1000.0] * members, [2.0] * members
        self.leader.costs = [[0.010 + 0.008 * count for count in range(team.SHORT_RUN)] for _ in range(members)]
        self.leader.usual = [list(row) for row in self.leader.costs]

    def close(self) -> None:
        self.leader.close()
        for thread in self.threads:
            thread.join(timeout=10)
        for member in self.members:
            for link in member.group.links if member else ():
                if link is not None:
                    link.close()
        os.unlink(self.path)


def _alone(batch: int = 128, **options):
    with tempfile.NamedTemporaryFile() as file:
        return team.TeamMember(_Library(), file.name, threads=1, context_tokens=2048, batch_tokens=batch, **options)


def _prompt(count: int, seed: int = 1) -> list[int]:
    return np.random.default_rng(seed).integers(0, VOCABULARY, count).tolist()


def _continue(member, prompt: list[int], count: int, scope: bytes = b"") -> tuple[np.ndarray, list[int]]:
    """Logits after a prompt and the greedy answer, one token at a time."""

    member.begin(0, scope)
    logits = member.read(0, prompt)
    ids = [int(logits.argmax())]
    while len(ids) < count:
        ids += member.verify(0, ids[-1:]).tolist()
    member.end(0)
    return logits, ids


class DivisionTests(unittest.TestCase):
    def test_everyone_is_busy_while_the_fastest_member_fills_its_batch(self) -> None:
        self.assertEqual(team.divide_prompt(1000, [100.0, 100.0], 4, [0.0, 0.0]), [4, 4])
        self.assertEqual(team.divide_prompt(1000, [100.0, 30.0], 4, [0.0, 0.0]), [4, 2])
        self.assertEqual(team.divide_prompt(1000, [100.0, 30.0], 4, [0.0, 0.8]), [4, 1])
        self.assertEqual(team.divide_prompt(1000, [100.0, 30.0], 4, [0.0, 1.5]), [4, 0])
        self.assertEqual(team.divide_prompt(1000, [10.0, 100.0], 4, [0.0, 0.0]), [1, 4])
        left, given = 0.0, 0
        for _ in range(30):  # what a member did not finish counts in the next wave
            size = team.divide_prompt(1000, [100.0, 30.0], 4, [0.0, left])[1]
            left, given = max(0.0, left + size - 1.2), given + size
        self.assertAlmostEqual(given - left, 30 * 1.2)

    def test_the_end_of_a_prompt_leaves_nobody_waiting(self) -> None:
        self.assertEqual(team.divide_prompt(4, [100.0, 100.0], 4, [0.0, 0.0]), [2, 2])
        self.assertEqual(team.divide_prompt(3, [100.0, 100.0], 4, [0.0, 0.0], tail=0.9), [1, 2])
        self.assertEqual(team.divide_prompt(2, [100.0, 10.0], 4, [0.0, 0.0]), [2, 0])
        self.assertEqual(sum(team.divide_prompt(10, [100.0, 100.0], 4, [0.0, 0.0])), 5)
        self.assertEqual(team.divide_prompt(4, [100.0, 100.0], 4, [0.0, 2.0]), [3, 1])

    def test_the_last_tokens_are_divided_when_it_pays(self) -> None:
        def divide(count, speeds=(100.0, 100.0), extras=5.0, busy=(0.0, 0.0), delay=0.0):
            return team.divide_end(count, speeds, [extras] * len(speeds), busy, delay)

        self.assertEqual(divide(40), [20, 20])
        self.assertEqual(divide(15), [15, 0])  # one of the parts would be short
        self.assertEqual(divide(3), [3, 0])
        self.assertEqual(divide(16), [8, 8])
        self.assertEqual(divide(40, extras=50.0, speeds=(100.0, 60.0)), [40, 0])
        self.assertEqual(divide(40, delay=0.1), [25, 15])
        self.assertEqual(divide(40, busy=(0.0, 0.1)), [25, 15])
        self.assertEqual(divide(40, busy=(0.0, 0.5)), [40, 0])  # its rows are needed anyway
        self.assertEqual(divide(40, speeds=(100.0, 80.0, 100.0), busy=(0.0,) * 3), [15, 11, 14])
        self.assertEqual(divide(40, speeds=(100.0, 50.0, 100.0), busy=(0.0,) * 3), [20, 0, 20])
        self.assertEqual(divide(20, speeds=(100.0, 50.0, 100.0), busy=(0.0,) * 3), [10, 0, 10])
        self.assertEqual(divide(20, speeds=(100.0,), busy=(0.0,)), [20])

    def test_guesses_go_to_whoever_ends_first(self) -> None:
        costs = [[0.040, 0.070, 0.090], [0.040, 0.070, 0.090]]
        self.assertEqual(team.divide_guesses(2, costs, 0.001), [1, 1])
        self.assertEqual(team.divide_guesses(2, costs, 0.050), [2, 0])
        self.assertEqual(team.divide_guesses(6, costs, 0.001), [3, 3])
        self.assertEqual(team.divide_guesses(3, [[0.04, 0.07, 0.09], [0.2, 0.4, 0.6]], 0.001), [3, 0])

    def test_a_wave_is_only_waited_for_while_its_guesses_are_right(self) -> None:
        one, two = [[0.040, 0.075]], [[0.040, 0.075], [0.050, 0.090]]
        self.assertAlmostEqual(team.expected_rate([], one, 0.0), 25.0)
        self.assertAlmostEqual(team.expected_rate([0.5], one, 0.0), 1.5 / 0.075)
        # The helper ends 12 ms after the leader, and only counts half of the time.
        self.assertAlmostEqual(team.expected_rate([0.5], two, 0.002), 1.5 / (0.040 + 0.5 * 0.012))
        self.assertAlmostEqual(team.expected_rate([0.5], two, 0.002, 0.010), 1.5 / (0.040 + 0.5 * 0.012 + 0.010))

    def test_accepted_tokens_end_at_the_first_wrong_guess(self) -> None:
        self.assertEqual(team.accepted([5, 6, 7, 8], [6, 7, 9, 1]), 3)
        self.assertEqual(team.accepted([5, 6, 7, 8], [6, 7, 8, 1]), 4)
        self.assertEqual(team.accepted([5, 6, 7, 8], [4]), 1)
        self.assertEqual(team.accepted([5, 6, 7, 8], [6]), 2)  # the next run starts right
        self.assertEqual(team.accepted([5], [6]), 1)


class LinkTests(unittest.TestCase):
    def setUp(self) -> None:
        table = _pipes(2)
        self.one, self.two = links.Group(0, table[0]), links.Group(1, table[1])

    def test_large_messages_arrive_whole_and_in_order(self) -> None:
        payloads = [os.urandom(size) for size in (0, 5, 3 << 20, 17)]
        thread = threading.Thread(target=lambda: [self.one.send(1, 1, data) for data in payloads])
        thread.start()
        thread.join()
        self.assertTrue(self.one.pending)
        received = []
        while len(received) < len(payloads):
            self.one.pump()
            self.two.pump()
            while self.two.links[0].arrived:
                received.append(self.two.receive(0, 1))
        self.assertEqual(received, payloads)
        self.assertFalse(self.one.pending)

    def test_messages_of_abandoned_waves_are_skipped(self) -> None:
        for wave, data in ((1, b"old"), (1, b"older"), (2, b"now")):
            self.one.send(1, wave, data)
        self.assertEqual(self.two.receive(0, 2), b"now")
        self.one.send(1, 4, b"later")
        with self.assertRaises(links.Obsolete):
            self.two.receive(0, 3)
        self.assertEqual(self.two.receive(0, 4), b"later")

    def test_silence_wrong_sizes_and_closed_channels_are_errors(self) -> None:
        with self.assertRaisesRegex(links.LinkError, "in time"):
            self.two.receive(0, 1, timeout=0.01)
        self.one.send(1, 1, b"four")
        with self.assertRaisesRegex(links.LinkError, "out of step"):
            self.two.receive(0, 1, 5)
        self.one.links[1].close()
        with self.assertRaisesRegex(links.LinkError, "closed its channel"):
            self.two.receive(0, 1)
        with self.assertRaisesRegex(links.LinkError, "gone"):
            self.two.receive(0, 1)

    def test_an_unknown_stream_is_rejected(self) -> None:
        reader, writer = os.pipe()
        link = links.Link(reader, os.dup(writer))
        os.write(writer, b"HTTP/1.1 200 OK\r\n\r\n....")
        with self.assertRaisesRegex(links.LinkError, "out of step"):
            link.pull()


class TeamTests(unittest.TestCase):
    def test_a_team_computes_exactly_what_the_leader_would(self) -> None:
        alone = _alone()
        for members in (2, 3):
            group = _Team(members)
            try:
                for count in (1, 64, 65, 200, 577, 1000):
                    prompt = _prompt(count, count)
                    logits, ids = _continue(alone, prompt, 5)
                    together, answer = _continue(group.leader, prompt, 5)
                    np.testing.assert_array_equal(together, logits)
                    self.assertEqual(answer, ids)
                    self.assertIsNone(group.leader.dismissed)
                self.assertTrue(all(library.api.computed > 500 for library in group.libraries[1:]))
            finally:
                group.close()
            self.assertEqual(group.errors, [None] * members)

    def test_a_second_turn_continues_from_what_the_leader_generated(self) -> None:
        alone, group = _alone(), _Team(2)
        try:
            results = []
            for member in (alone, group.leader):
                member.begin(7)
                ids = [int(member.read(7, _prompt(300)).argmax())]
                for _ in range(40):  # more than the helpers may lag behind
                    ids += member.verify(7, ids[-1:]).tolist()
                results.append((member.read(7, [ids[-1], *_prompt(300, 2)]), ids))
                member.end(7)
            np.testing.assert_array_equal(results[0][0], results[1][0])
            self.assertEqual(results[0][1], results[1][1])
        finally:
            group.close()
        self.assertEqual(group.errors, [None, None])

    def test_guesses_are_verified_whoever_computes_them(self) -> None:
        prompt = _prompt(200)
        _, ids = _continue(_alone(), prompt, 90)
        for members in (2, 3):
            group = _Team(members)
            try:
                leader = group.leader
                leader.begin(0)
                answer = [int(leader.read(0, prompt).argmax())]
                for turn in range(18):
                    guesses = ids[len(answer):len(answer) + 1 + turn % 6]
                    right = len(guesses)
                    if turn % 2:  # one of them is wrong, sometimes the first
                        right = turn // 2 % len(guesses)
                        guesses[right] = (guesses[right] + 1) % VOCABULARY
                    new = leader.verify(0, [answer[-1], *guesses]).tolist()
                    self.assertEqual(len(new), right + 1)
                    answer += new
                self.assertEqual(answer, ids[:len(answer)])
                self.assertGreater(group.libraries[1].api.computed, 70)
                self.assertIsNone(leader.dismissed)
                leader.end(0)
            finally:
                group.close()
            self.assertEqual(group.errors, [None] * members)

    def test_no_order_of_events_changes_the_answer(self) -> None:
        # Helpers of changing speed, interrupted at any block of any wave, left behind and taken back.
        prompt = _prompt(150)
        _, ids = _continue(_alone(), prompt, 400)
        for members in (2, 4):
            group, random = _Team(members), np.random.default_rng(members)
            try:
                leader = group.leader
                for _ in range(3):
                    leader.begin(0)
                    answer = [int(leader.read(0, prompt).argmax())]
                    while len(answer) < 250:
                        for library in group.libraries:
                            library.api.pause = float(random.choice([0.0, 0.0, 0.001]))
                        guesses = ids[len(answer):len(answer) + int(random.integers(0, 12))]
                        if guesses and random.random() < 0.6:
                            place = int(random.integers(len(guesses)))
                            guesses[place] = (guesses[place] + 1) % VOCABULARY
                        if leader.helpers and random.random() < 0.1:
                            leader._go_alone(0, links.LinkError("a pause"))
                            leader.alone_until = time.perf_counter() + float(random.choice([0.0, 0.01]))
                        answer += leader.verify(0, [answer[-1], *guesses]).tolist()
                    self.assertEqual(answer, ids[:len(answer)])
                    self.assertIn(leader.dismissed, (None, "a pause"))
                    leader.end(0)
            finally:
                group.close()
            self.assertEqual(group.errors, [None] * members)

    def test_a_prompt_survives_helpers_that_come_and_go(self) -> None:
        prompt = _prompt(900)
        logits, ids = _continue(_alone(), prompt, 3)
        for members in (2, 4):
            group, random = _Team(members), np.random.default_rng(members)
            leader = group.leader
            look, leave = leader._left, leader._go_alone

            def left():
                for library in group.libraries:
                    library.api.pause = float(random.choice([0.0, 0.0, 0.001]))
                if random.random() < 0.3:
                    raise links.LinkError("a pause")
                return look()

            def go_alone(request_id, error):
                leave(request_id, error)
                leader.alone_until = 0.0

            leader._left, leader._go_alone = left, go_alone
            try:
                for _ in range(8):
                    together, answer = _continue(leader, prompt, 3)
                    np.testing.assert_array_equal(together, logits)
                    self.assertEqual(answer, ids)
                    self.assertIn(leader.dismissed, (None, "a pause"))
            finally:
                group.close()
            self.assertEqual(group.errors, [None] * members)

    def test_the_leader_does_not_wait_for_what_follows_a_wrong_guess(self) -> None:
        group, prompt = _Team(2), _prompt(130)
        try:
            leader = group.leader
            leader.begin(0)
            token = int(leader.read(0, prompt).argmax())
            token = int(leader.verify(0, [token])[-1])
            group.libraries[1].api.pause = 0.15
            started = time.perf_counter()
            for _ in range(3):
                # No token is its own successor twice in a row in this prompt.
                following = leader.verify(0, [token, (token + 1) % VOCABULARY])
                token = int(following[-1])
            self.assertLess(time.perf_counter() - started, 0.4)
            self.assertIsNone(leader.dismissed)
        finally:
            group.libraries[1].api.pause = 0.0
            group.close()
        self.assertEqual(group.errors, [None, None])

    def test_a_helper_that_dies_costs_nothing_but_time(self) -> None:
        alone, group, prompt = _alone(), _Team(2), _prompt(700)
        logits, ids = _continue(alone, prompt, 4)
        decode, calls = group.libraries[1].api.llama_decode, []

        def fail(context, batch):
            calls.append(batch.n_tokens)
            if len(calls) == 6:
                for link in group.table[1]:
                    if link is not None:
                        link.close()
            return decode(context, batch)

        group.libraries[1].api.llama_decode = fail
        try:
            for _ in range(2):  # the next request finds it gone
                together, answer = _continue(group.leader, prompt, 4)
                np.testing.assert_array_equal(together, logits)
                self.assertEqual(answer, ids)
        finally:
            group.close()
        self.assertEqual(len([call for call in calls if call]), len(calls))
        self.assertGreaterEqual(len(calls), 6)

    def test_a_slow_helper_returns_during_the_same_answer(self) -> None:
        group, prompt = _Team(2), _prompt(130)
        _, ids = _continue(_alone(), prompt, 90)
        try:
            leader, model = group.leader, group.libraries[1].api
            leader.begin(0)
            answer = [int(leader.read(0, prompt).argmax())]
            model.pause = 0.6
            answer += leader.verify(0, [answer[-1], ids[1]]).tolist()
            self.assertIn("in time", leader.dismissed)
            self.assertEqual(leader.helpers, [])
            self.assertGreater(leader.alone_until, time.perf_counter() + 4)
            model.pause = 0.0
            answer += leader.verify(0, [answer[-1], *ids[len(answer):len(answer) + 3]]).tolist()
            while len(answer) < 40:
                answer += leader.verify(0, answer[-1:]).tolist()
            self.assertEqual(leader.helpers, [])  # still resting
            time.sleep(0.7)
            before, leader.alone_until = model.computed, 0.0
            while len(answer) < 85:
                answer += leader.verify(0, [answer[-1], *ids[len(answer):len(answer) + 3]]).tolist()
            self.assertEqual(answer, ids[:len(answer)])
            self.assertEqual(leader.helpers, [1])
            self.assertGreater(model.computed, before + 15)
        finally:
            group.close()
        self.assertEqual(group.errors, [None, None])

    def test_a_slow_helper_is_left_behind_and_returns_with_the_next_request(self) -> None:
        alone, group, prompt = _alone(), _Team(2), _prompt(700)
        logits, ids = _continue(alone, prompt, 4)
        try:
            model = group.libraries[1].api
            model.pause = 0.6
            together, answer = _continue(group.leader, prompt, 4)
            np.testing.assert_array_equal(together, logits)
            self.assertEqual(answer, ids)
            self.assertIn("in time", group.leader.dismissed)
            model.pause, before = 0.0, model.computed
            time.sleep(0.7)
            for _ in range(2):
                together, answer = _continue(group.leader, prompt, 4)
                np.testing.assert_array_equal(together, logits)
                self.assertEqual(answer, ids)
            self.assertIsNone(group.leader.dismissed)
            self.assertGreater(model.computed, before + 128)
        finally:
            group.close()
        self.assertEqual(group.errors, [None, None])

    def test_members_with_different_models_do_not_meet(self) -> None:
        table = _pipes(2)
        errors = []

        def join(rank: int) -> None:
            with tempfile.NamedTemporaryFile() as file:
                file.write(b"x" * (rank + 1))
                file.flush()
                try:
                    team.TeamMember(_Library(), file.name, links.Group(rank, table[rank]), threads=1)
                except links.LinkError as error:
                    errors.append(str(error))

        threads = [threading.Thread(target=join, args=(rank,)) for rank in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)
        self.assertEqual(errors, ["the members loaded different models"] * 2)

    def test_a_stage_with_a_tap_only_runs_on_the_compact_cpu(self) -> None:
        options = runtime.LlamaCppStageOptions(context_tokens=512, batch_tokens=64)
        with self.assertRaisesRegex(runtime.LlamaCppRuntimeError, "tap_requires_compact_cpu"):
            runtime.LlamaCppStage(_Library(), "model", options, tap=object())


class MemoryTests(unittest.TestCase):
    def test_a_name_tells_everything_before_it_and_its_scope(self) -> None:
        text = np.asarray(_prompt(300), np.int32)
        names = memory.names(text, 64)
        self.assertEqual(len(names), 4)
        self.assertEqual(memory.names(text[:200], 64), names[:3])
        self.assertFalse(set(names) & set(memory.names(text, 64, b"another account")))
        text[70] += 1
        changed = memory.names(text, 64)
        self.assertEqual([one == other for one, other in zip(names, changed)], [True, False, False, False])

    def test_room_comes_from_the_ends_of_what_was_used_longest_ago(self) -> None:
        cache = np.arange(40, dtype=np.uint8).reshape(10, 4)

        def places(unit):
            return [(cache[unit].ctypes.data, 3), (cache[unit].ctypes.data + 3, 1)]

        store = memory.RowMemory(4 * 4)
        one, two = [b"a", b"b", b"c"], [b"a", b"d", b"e"]
        store.keep(one, places)
        self.assertEqual((store.known(one), store.known(two), store.size), (3, 1, 12))
        store.keep(two, places)
        self.assertEqual((store.known(one), store.known(two), store.size), (2, 3, 16))
        store.keep([b"f"] + [bytes([unit]) for unit in range(9)], places)  # more than fits
        self.assertEqual((store.known(one), store.known(two), store.known([b"f", b"\0", b"\1", b"\2"])), (0, 0, 4))
        cache[:4] = 0
        store.load([b"f", b"\0"], places)
        np.testing.assert_array_equal(cache[:3], [[0, 1, 2, 3], [4, 5, 6, 7], [0, 0, 0, 0]])
        store.clear()
        self.assertEqual((store.known([b"f"]), store.size), (0, 0))

    def test_nobody_computes_again_what_somebody_remembers(self) -> None:
        alone, start = _alone(), _prompt(700)
        for members in (2, 3):
            group = _Team(members, memory_bytes=1 << 20)
            leader, models = group.leader, [library.api for library in group.libraries]
            try:
                logits, ids = _continue(leader, start + _prompt(50, 8), 4)
                np.testing.assert_array_equal(logits, _continue(alone, start + _prompt(50, 8), 4)[0])
                self.assertGreater(leader.memory.size, 10 * UNIT_BYTES)
                for forget in (True, False):
                    prompt = start + _prompt(90, 9 + forget)
                    if forget:
                        leader.memory.clear()
                    before = [model.computed for model in models]
                    together, answer = _continue(leader, prompt, 4)
                    logits, ids = _continue(alone, prompt, 4)
                    np.testing.assert_array_equal(together, logits)
                    self.assertEqual(answer, ids)
                    self.assertLess(sum(model.computed for model in models) - sum(before), 170)
                    self.assertIsNone(leader.dismissed)
            finally:
                group.close()
            self.assertEqual(group.errors, [None] * members)

    def test_a_node_without_helpers_remembers_within_each_scope(self) -> None:
        alone, member, prompt = _alone(), _alone(memory_bytes=1 << 20), _prompt(400)
        logits, ids = _continue(alone, prompt, 4)
        computed = []
        for scope in (b"one", b"one", b"two", b"two"):
            before = member.stage.library.api.computed
            again, answer = _continue(member, prompt, 4, scope)
            np.testing.assert_array_equal(again, logits)
            self.assertEqual(answer, ids)
            computed.append(member.stage.library.api.computed - before)
        self.assertEqual(computed, [403, 19, 403, 19])

    def test_other_tokens_after_a_truncation_are_not_confused_with_the_first_ones(self) -> None:
        alone, prompt, other = _alone(), _prompt(400), _prompt(150) + _prompt(300, 4)
        logits, ids = _continue(alone, prompt, 40)
        for group in (_Team(2, memory_bytes=1 << 20), None):
            member = group.leader if group else _alone(memory_bytes=1 << 20)
            member.begin(0)
            member.read(0, prompt)
            member.truncate(0, 150)
            answer = [int(member.read(0, other[150:]).argmax())]
            for _ in range(40):  # the helper gets everything
                answer += member.verify(0, answer[-1:]).tolist()
            member.end(0)
            for _ in range(2):
                again, answer = _continue(member, prompt, 40)
                np.testing.assert_array_equal(again, logits)
                self.assertEqual(answer, ids)
                member.memory.clear()  # now only the helper may know
            if group:
                group.close()
                self.assertEqual(group.errors, [None, None])

    def test_no_mix_of_memories_changes_the_answer(self) -> None:
        # Members that remember different parts, or drop them, and helpers that come and go.
        alone, start = _alone(), _prompt(1100, 5)
        for members in (2, 3, 4):
            group, random = _Team(members, memory_bytes=30 * UNIT_BYTES), np.random.default_rng(members)
            leader = group.leader
            look, leave = leader._left, leader._go_alone
            for rank, member in enumerate(group.members):
                def known(names, real=member.memory.known, own=np.random.default_rng((members, rank))):
                    count = real(names)
                    return count if own.random() < 0.4 else int(own.integers(count + 1))

                member.memory.known = known

            def left():
                for library in group.libraries:
                    library.api.pause = float(random.choice([0.0, 0.0, 0.001]))
                if random.random() < 0.15:
                    raise links.LinkError("a pause")
                return look()

            def go_alone(request_id, error):
                leave(request_id, error)
                leader.alone_until = 0.0

            leader._left, leader._go_alone = left, go_alone
            try:
                for _ in range(14):
                    prompt = start[:int(random.integers(0, 1000))] + _prompt(int(random.integers(1, 200)), int(random.integers(3)))
                    count = int(random.choice([1, 4, 60]))
                    together, answer = _continue(leader, prompt, count)
                    logits, ids = _continue(alone, prompt, count)
                    np.testing.assert_array_equal(together, logits)
                    self.assertEqual(answer, ids)
                    self.assertIn(leader.dismissed, (None, "a pause"))
            finally:
                group.close()
            self.assertEqual(group.errors, [None] * members)

    def test_rows_that_take_longer_to_arrive_than_to_compute_are_not_waited_for(self) -> None:
        group, prompt = _Team(2, memory_bytes=1 << 20), _prompt(700)
        logits, ids = _continue(_alone(), prompt, 4)
        try:
            leader, helper = group.leader, group.members[1]
            _continue(leader, prompt, 4)
            leader.memory.clear()
            drain = helper.group.drain

            def slowly(**options):
                time.sleep(0.6)
                drain(**options)

            helper.group.drain, started = slowly, time.perf_counter()
            together, answer = _continue(leader, prompt, 4)
            self.assertLess(time.perf_counter() - started, 1.7)
            np.testing.assert_array_equal(together, logits)
            self.assertEqual(answer, ids)
            self.assertIn("longer to arrive", leader.dismissed)
        finally:
            group.close()
        self.assertEqual(group.errors, [None, None])

    def test_a_helper_that_dies_while_it_sends_costs_nothing_but_time(self) -> None:
        group, prompt = _Team(2, memory_bytes=1 << 20), _prompt(700)
        logits, ids = _continue(_alone(), prompt, 4)
        try:
            leader, helper = group.leader, group.members[1]
            _continue(leader, prompt, 4)
            leader.memory.clear()
            send = helper._send_rows

            def die(rank, block, first, end):
                if block == 1:
                    for link in group.table[1]:
                        if link is not None:
                            link.close()
                send(rank, block, first, end)

            helper._send_rows = die
            for _ in range(2):
                together, answer = _continue(leader, prompt, 4)
                np.testing.assert_array_equal(together, logits)
                self.assertEqual(answer, ids)
        finally:
            group.close()

    def test_a_helper_that_lacks_a_long_beginning_gets_it_in_portions(self) -> None:
        group, prompt = _Team(2, memory_bytes=1 << 20), _prompt(1200)
        _, ids = _continue(_alone(), prompt, 300)
        try:
            leader, model = group.leader, group.libraries[1].api
            _continue(leader, prompt, 2)
            group.members[1].memory.known = lambda names: 0
            plan, portions = leader._plan, []

            def watch(rank, kind, start, sizes=(), body=b""):
                if kind in (team._READ, team._VERIFY):
                    portions.append(start - leader.held[rank])
                plan(rank, kind, start, sizes, body)

            leader._plan, before = watch, model.computed
            leader.begin(0)
            answer = [int(leader.read(0, prompt).argmax())]
            while len(answer) < 300:
                answer += leader.verify(0, [answer[-1], *ids[len(answer):len(answer) + 3]]).tolist()
            leader.end(0)
            self.assertEqual(answer[:300], ids)
            self.assertLessEqual(max(portions), team.PORTION)
            self.assertGreater(model.computed, before + 50)
            self.assertIsNone(leader.dismissed)
        finally:
            group.close()
        self.assertEqual(group.errors, [None, None])


class GuessTests(unittest.TestCase):
    def test_lookup_repeats_the_longest_match_and_learns_how_often_it_is_right(self) -> None:
        lookup = guess.Lookup([1, 2, 3, 4, 5, 9, 9, 2, 3])
        self.assertEqual(lookup.propose(3).tokens, [4, 5, 9])
        before = lookup.propose(1).chances[0]
        lookup.extend([4])
        self.assertEqual(lookup.propose(2).tokens, [5, 9])
        lookup.extend([7, 2, 3])
        self.assertGreater(lookup.propose(1).chances[0], before)
        self.assertEqual(lookup.propose(0), guess.Guess([], []))
        self.assertEqual(guess.Lookup([1, 2, 3]).propose(4), guess.Guess([], []))

    def test_lookup_guesses_after_words_that_are_not_certain_yet(self) -> None:
        lookup = guess.Lookup([1, 2, 3, 4, 5, 9, 9, 2, 3])
        self.assertEqual(lookup.after([])[0], 4)
        self.assertEqual(lookup.after([4])[0], 5)
        # What followed the words that were seen, not the ones it would guess.
        self.assertEqual(lookup.after([4, 5])[0], 9)
        self.assertIsNone(lookup.after([8]))
        # Nothing was learned: they are guesses.
        self.assertEqual(lookup.propose(3).tokens, [4, 5, 9])
        self.assertEqual(lookup.tokens, [1, 2, 3, 4, 5, 9, 9, 2, 3])

    def test_guesses_that_do_not_pay_are_not_verified(self) -> None:
        member = _alone()
        member.costs = [[0.040, 0.075, 0.100, 0.120, 0.140, 0.160, 0.180]]
        self.assertEqual(member.worth([0.5] * 6), 0)
        self.assertEqual(member.worth([0.99] * 6), 6)
        self.assertEqual(member.worth([]), 0)
        member.begin(0)
        member.helpers, member.group, member.held = [1], SimpleNamespace(pending=False), [0, 0]
        member.costs, member.delay = member.costs * 2, 0.002
        self.assertEqual(member.worth([0.3] * 6), 1)
        self.assertEqual(member.worth([0.3] * 6, 0.050), 0)
        member.group.pending = True  # older rows are still leaving: alone for now
        self.assertEqual(member.worth([0.3] * 6), 0)
        member.group = None

    def test_every_way_of_guessing_gives_the_same_answer(self) -> None:
        prompt = _prompt(60) * 4
        _, ids = _continue(_alone(), prompt, 50)
        stops = [ids[40]]
        expected = ids[:ids.index(ids[40]) + 1]
        library = _Library()  # the same small model as the target: always right
        stage = runtime.LlamaCppStage(library, "model", runtime.LlamaCppStageOptions(
            context_tokens=512, batch_tokens=64, compact_cpu=True))
        drafter = LlamaCppDraftProvider(stage, max_draft_tokens=8, context_tokens=512)
        group = _Team(2)
        try:
            for target, most, small in (
                (_alone(), 0, None), (_alone(), 6, None), (group.leader, 6, None),
                (group.leader, 6, guess.SmallModel(drafter)), (group.leader, 6, guess.SmallModel(drafter, window=64)),
            ):
                target.begin(0)
                first = int(target.read(0, prompt).argmax())
                answer, guesses = [first], 0
                for new, count in guess.generate(target, 0, prompt, first, 50, stops=stops, most=most, small=small):
                    answer, guesses = answer + new, guesses + count
                target.end(0)
                self.assertEqual(answer, expected)
                if small:
                    self.assertGreater(guesses, 0)
                    self.assertGreater(small.rate, 0.0)
        finally:
            group.close()
        self.assertEqual(group.errors, [None, None])


_BUILD_DIR = os.environ.get("MYCELLIOS_LLAMA_CPP_DIR")
_MODEL = os.environ.get("MYCELLIOS_LLAMA_CPP_MODEL")


@unittest.skipUnless(_BUILD_DIR and _MODEL and sys.platform == "linux", "set MYCELLIOS_LLAMA_CPP_DIR and _MODEL")
class PhysicalTeamTests(unittest.TestCase):
    def test_two_processes_read_a_prompt_with_the_same_bits(self) -> None:
        probe = str(Path(team.__file__).with_name("llama_cpp_team_probe.py"))
        command = [sys.executable, probe, _MODEL, _BUILD_DIR, "--threads", "2"]
        ids = np.random.default_rng(3).integers(0, 1000, 400).tolist()
        with tempfile.TemporaryDirectory() as folder:
            job, report = Path(folder, "job.json"), Path(folder, "report.jsonl")
            job.write_text(json.dumps(dict(prompts=[dict(name="random", ids=ids, tokens=12)])))
            for options, together in ([], 2), (["--memory", "512"], 5):
                subprocess.run([*command, *options, "--rank", "0", "--job", str(job), "--report", str(report),
                                "--peer", *command, *options, "--rank", "1"],
                               check=True, timeout=600, stderr=subprocess.DEVNULL)
                runs = [json.loads(line) for line in report.read_text().splitlines()][1:]
                self.assertTrue(all(run["same_logits"] for run in runs))
                self.assertEqual([run["dismissed"] for run in runs if "dismissed" in run], [None] * together)


if __name__ == "__main__":
    unittest.main()
