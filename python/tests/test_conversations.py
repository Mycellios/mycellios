"""The conversations that a node with the complete model keeps for their next message."""

from __future__ import annotations

from types import SimpleNamespace
import unittest
from unittest import mock

import torch

from distributed_runtime.conversations import Conversations


class _Runner:
    """What each sequence has read."""

    def __init__(self) -> None:
        self.seen: dict[int, list[int]] = {}
        self.stopped = False

    def begin(self, sequence: int) -> None:
        self.seen[sequence] = []

    def end(self, sequence: int) -> None:
        if self.stopped:
            raise RuntimeError("the executor has stopped")
        del self.seen[sequence]

    def truncate(self, sequence: int, tokens: int) -> None:
        assert tokens < len(self.seen[sequence]), "nothing to forget"
        del self.seen[sequence][tokens:]

    def sequence_length(self, sequence: int) -> int:
        return len(self.seen[sequence])


class ConversationsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.now = 0.0
        clock = mock.patch("distributed_runtime.conversations.time", SimpleNamespace(monotonic=lambda: self.now))
        clock.start()
        self.addCleanup(clock.stop)

    def _keeps(self, most: int = 2, *, seconds: float = 60.0, most_tokens: int = 0) -> None:
        self.runner = _Runner()
        self.chats = Conversations(self.runner, most=most, seconds=seconds, most_tokens=most_tokens)

    def _begin(self, key: str | None, prompt):
        request = SimpleNamespace(session_key=key, input_ids=torch.tensor([list(prompt)]))
        sequence, known = self.chats.begin(request)
        self.assertEqual(self.runner.seen[sequence], list(prompt)[:known])
        return request, sequence, known

    def _end(self, begun, words=(7, 8), *, failed: bool = False, stopped: bool = False) -> None:
        """Read the rest of the prompt and all the words but the last one, as the engine does."""

        request, sequence, known = begun
        self.runner.seen[sequence] += [*request.input_ids[0].tolist()[known:], *words[:-1]]
        self.chats.end(sequence, request, None if failed else list(words), stopped=stopped)

    def _turn(self, key: str | None, prompt, words=(7, 8)) -> int:
        begun = self._begin(key, prompt)
        self._end(begun, words)
        return begun[2]

    def _kept(self) -> list[list[int]]:
        return list(self.runner.seen.values())

    def test_the_next_message_reads_only_what_is_new(self) -> None:
        self._keeps()
        self.assertEqual(self._turn("a", [1, 2, 3]), 0)
        self.assertEqual(self._kept(), [[1, 2, 3, 7]])  # nobody has read its last word
        self.assertEqual(self._turn("a", [1, 2, 3, 7, 8, 9]), 4)
        self.assertEqual(self._turn("a", [1, 2, 3, 7, 8, 9, 7, 8, 5]), 7)
        self.assertEqual(self._kept(), [[1, 2, 3, 7, 8, 9, 7, 8, 5, 7]])

    def test_a_changed_message_reads_from_the_change(self) -> None:
        self._keeps()
        self._turn("a", [1, 2, 3, 4])
        self.assertEqual(self._turn("a", [1, 2, 9, 4]), 2)
        self.assertEqual(self._kept(), [[1, 2, 9, 4, 7]])

    def test_the_same_message_again_reads_its_last_token(self) -> None:
        self._keeps()
        for _ in range(2):
            self._turn("a", [1, 2, 3, 4])
        self.assertEqual(self._turn("a", [1, 2, 3, 4]), 3)
        self.assertEqual(self._turn("a", [1, 2]), 1)  # and one that ends before

    def test_another_beginning_or_another_chat_starts_from_zero(self) -> None:
        self._keeps()
        self._turn("a", [1, 2, 3])
        for key, prompt in (("a", [2, 1, 3]), ("b", [2, 1, 4]), (None, [2, 1, 5]), (None, [2, 1, 5])):
            with self.subTest(key=key):
                self.assertEqual(self._turn(key, prompt), 0)
        self.assertEqual(self._kept(), [[2, 1, 3, 7], [2, 1, 4, 7]])  # and nothing without a name
        self.assertEqual(self.chats.stats["reuse_hits"], 0)

    def test_a_node_that_keeps_none_forgets_each_one(self) -> None:
        self._keeps(0)
        for _ in range(2):
            self.assertEqual(self._turn("a", [1, 2, 3]), 0)
            self.assertEqual(self._kept(), [])
        self.assertFalse(self.chats.stats["configured"])

    def test_a_later_one_takes_the_place_of_who_has_waited_the_longest(self) -> None:
        self._keeps(2)
        for key in "abac":
            self._turn(key, [ord(key), 1, 2])
        self.assertEqual(sorted(seen[0] for seen in self._kept()), [ord("a"), ord("c")])

    def test_all_of_them_fit_in_a_number_of_tokens(self) -> None:
        self._keeps(9, most_tokens=10)
        for key, size in (("a", 3), ("b", 4), ("c", 1)):  # and one word more each
            self._turn(key, [ord(key)] * size)
        self.assertEqual([len(seen) for seen in self._kept()], [5, 2])
        self._turn("d", [ord("d")] * 10)
        self.assertEqual(self._kept(), [])

    def test_their_time_counts_from_the_last_message(self) -> None:
        self._keeps(seconds=60)
        self.assertIsNone(self.chats.expire())
        for self.now, key in ((0, "a"), (10, "b"), (50, "a")):
            self._turn(key, [ord(key), 1])
        self.assertEqual(self.chats.expire(), 20)
        self.now = 70
        self.assertEqual(self.chats.expire(), 40)
        self.assertEqual([seen[0] for seen in self._kept()], [ord("a")])
        self.now = 200
        self.assertIsNone(self.chats.expire())
        self.assertEqual(self._kept(), [])

    def test_after_an_error_nothing_is_trusted(self) -> None:
        self._keeps()
        self._turn("a", [1, 2, 3])
        self._end(self._begin("a", [1, 2, 3, 7, 5]), failed=True)
        self.assertEqual(self._kept(), [])
        self.assertEqual(self._turn("a", [1, 2, 3]), 0)

    def test_who_stops_goes_on_from_there(self) -> None:
        self._keeps()
        request, sequence, _known = self._begin("a", [1, 2, 3, 4, 5])
        self.runner.seen[sequence] += [1, 2]  # of its prompt
        self.chats.end(sequence, request, [])
        self.assertEqual(self._begin("a", [1, 2, 3, 4, 5])[2], 2)
        self.chats.end(*self._begin("b", [1, 2])[1::-1], [])  # it had read nothing
        self.assertEqual(self.chats.stats["retained_sessions"], 0)

    def test_two_messages_of_one_chat_at_the_same_time(self) -> None:
        self._keeps()
        self._turn("a", [1, 2, 3])
        first, second = self._begin("a", [1, 2, 3, 7, 4]), self._begin("a", [1, 2, 3, 7, 5])
        self.assertEqual((first[2], second[2]), (4, 0))
        self._end(first)
        self._end(second)
        self.assertEqual(self._kept(), [[1, 2, 3, 7, 4, 7]])

    def test_a_stopped_answer_leaves_its_place_to_a_later_message(self) -> None:
        self._keeps()
        for stopped in (False, True):
            first, second = self._begin("a", [1, 2, 3, 4]), self._begin("a", [1, 2])
            self._end(first, stopped=stopped)
            self._end(second)
            self.assertEqual(self._kept(), [[1, 2, 7] if stopped else [1, 2, 3, 4, 7]])

    def test_the_end_of_the_executor_does_not_stop_the_node_from_tidying(self) -> None:
        self._keeps()
        for key in "ab":
            self._turn(key, [1, 2])
        self.runner.stopped, self.now = True, 1000
        self.assertIsNone(self.chats.expire())
        self.assertEqual(self.chats.stats["retained_sessions"], 0)

    def test_it_counts_what_it_did_not_have_to_read(self) -> None:
        self._keeps(3, most_tokens=100)
        for prompt in ([1, 2, 3], [1, 2, 3, 7, 5], [1, 2, 3, 7, 5, 7, 6]):
            self._turn("a", prompt)
        self.assertEqual(self.chats.stats, {
            "configured": True, "max_retained_sessions": 3, "max_retained_session_tokens": 100, "ttl_seconds": 60,
            "retained_sessions": 1, "retained_tokens": 8, "reuse_hits": 2, "reused_tokens_total": 10,
        })


if __name__ == "__main__":
    unittest.main()
