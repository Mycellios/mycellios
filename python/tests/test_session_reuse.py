"""Session KV retention: exact multi-turn reuse of the live pipeline cache.

Unit tests cover the longest-common-prefix bound and the retained-session
state machine (checkout, retention, TTL, budget, stopped turns) against a
fake runner and a real socket pair, so the frames the root would send
(TRUNCATE / END) are asserted byte-for-byte through the actual protocol.

The integration tests (RUN_DISTRIBUTED_MODEL_TESTS=1) prove token-exact
parity: every turn generated with KV reuse must equal the same turn generated
by a full re-prefill of the complete history, including edited-history
divergence fallbacks and cancellation.
"""

from __future__ import annotations

import itertools
import os
import random
import socket
import threading
import time
import unittest
from concurrent.futures import CancelledError as FutureCancelledError
from unittest.mock import patch

import torch

from distributed_runtime.engine import (
    DistributedPipelineEngine,
    GenerationInput,
    PipelineEngineConfig,
    _GenerationJob,
    _InflightWave,
    _longest_common_prefix,
)
from distributed_runtime.protocol import (
    FrameType,
    StageAbility,
    TensorCodec,
    decode_branch_request_id,
    recv_frame,
    send_frame,
)
from tests.test_sampled_words import VOCABULARY, _Batched, _LlamaCpp, _Route, _Torch, expected


class LongestCommonPrefixTests(unittest.TestCase):
    def test_prefix_lengths(self) -> None:
        self.assertEqual(_longest_common_prefix((), ()), 0)
        self.assertEqual(_longest_common_prefix((1, 2, 3), (1, 2, 3)), 3)
        self.assertEqual(_longest_common_prefix((1, 2, 3), (1, 2, 3, 4, 5)), 3)
        self.assertEqual(_longest_common_prefix((1, 2, 3, 9), (1, 2, 3, 4, 5)), 3)
        self.assertEqual(_longest_common_prefix((9, 2), (1, 2)), 0)


class SessionConfigurationTests(unittest.TestCase):
    def test_retention_configuration_is_bounded(self) -> None:
        common = dict(model_name="fake", boundaries=(0, 2, 4))
        configured = PipelineEngineConfig(
            **common,
            max_retained_sessions=4,
            max_retained_session_tokens=10_000,
            retained_session_ttl_seconds=30.0,
        )
        self.assertEqual(configured.max_retained_sessions, 4)
        for invalid in (
            {"max_retained_sessions": -1},
            {"max_retained_sessions": True},
            {"max_retained_session_tokens": -5},
            {"retained_session_ttl_seconds": 0.0},
            {"retained_session_ttl_seconds": float("nan")},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(
                (TypeError, ValueError)
            ):
                PipelineEngineConfig(**common, **invalid)

    def test_generation_input_session_key_is_validated(self) -> None:
        ids = torch.tensor([[1, 2, 3]], dtype=torch.long)
        accepted = GenerationInput(1, ids, 4, session_key="chat-a")
        self.assertEqual(accepted.session_key, "chat-a")
        self.assertIsNone(GenerationInput(1, ids, 4).session_key)
        for invalid in ("", "   ", 123, "x" * 257):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                GenerationInput(1, ids, 4, session_key=invalid)

    def test_generation_input_common_tokens_are_part_of_the_prompt(self) -> None:
        ids = torch.tensor([[1, 2, 3]], dtype=torch.long)
        self.assertEqual(GenerationInput(1, ids, 4).common_tokens, 0)
        self.assertEqual(GenerationInput(1, ids, 4, common_tokens=3).common_tokens, 3)
        for invalid in (-1, 4, True, 1.0, None):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                GenerationInput(1, ids, 4, common_tokens=invalid)


class _Often:
    """A small model that is right most of the time."""

    strategy, max_draft_tokens = "test", 4

    def __init__(self) -> None:
        self.random = random.Random(3)

    def draft(self, history, max_tokens: int) -> tuple[int, ...]:
        words = expected(history, max_tokens)
        return tuple(word if self.random.random() < 0.8 else (word + 1) % VOCABULARY for word in words)

    def draft_for_request(self, _request_id, history, max_tokens: int) -> tuple[int, ...]:
        return self.draft(history, max_tokens)

    def release_request(self, _request_id) -> None:
        pass


class _SessionRunner:
    """Root-runner double: tracks per-wire KV length and END calls only."""

    def __init__(self) -> None:
        self.tokens: dict[int, int] = {}
        self.ended: list[int] = []

    def begin(self, request_id: int) -> None:
        self.tokens[request_id] = 0

    def begin_from(self, request_id: int, source_request_id: int, token_count: int) -> None:
        if not 0 < token_count <= self.tokens[source_request_id]:
            raise ValueError("cannot copy beyond the current KV")
        self.tokens[request_id] = token_count

    def end(self, request_id: int) -> None:
        self.ended.append(request_id)
        self.tokens.pop(request_id, None)

    def truncate(self, request_id: int, token_count: int) -> None:
        if token_count > self.tokens[request_id]:
            raise ValueError("cannot truncate beyond the current KV")
        self.tokens[request_id] = token_count

    def sequence_length(self, request_id: int) -> int:
        return self.tokens[request_id]


def _bare_engine(
    *,
    max_retained_sessions: int = 4,
    max_retained_session_tokens: int = 0,
    retained_session_ttl_seconds: float = 60.0,
    share_common_beginnings: bool = False,
    prefill_chunk_tokens: int = 0,
) -> DistributedPipelineEngine:
    engine = DistributedPipelineEngine.__new__(DistributedPipelineEngine)
    engine.config = PipelineEngineConfig(
        model_name="fake",
        boundaries=(0, 2, 4),
        max_retained_sessions=max_retained_sessions,
        max_retained_session_tokens=max_retained_session_tokens,
        retained_session_ttl_seconds=retained_session_ttl_seconds,
        share_common_beginnings=share_common_beginnings,
        prefill_chunk_tokens=prefill_chunk_tokens,
    )
    engine._route_abilities = StageAbility.COPIES_BEGINNINGS
    engine._retained_sessions = {}
    engine._session_retained_tokens = 0
    engine._session_reuse_hits = 0
    engine._session_reuse_misses = 0
    engine._session_shared_beginnings = 0
    engine._session_busy_fallbacks = 0
    engine._session_divergence_fallbacks = 0
    engine._session_ttl_evictions = 0
    engine._session_budget_evictions = 0
    engine._session_cancel_releases = 0
    engine._session_reused_token_total = 0
    return engine


def _finished_job(
    ids: list[int],
    key: str,
    *,
    wire_id: int,
    step: int,
    token_ids: tuple[int, ...],
    kv_valid: int,
    common: int = 0,
) -> _GenerationJob:
    job = _GenerationJob(
        request=GenerationInput(
            client_id=1,
            input_ids=torch.tensor([ids], dtype=torch.long),
            max_new_tokens=8,
            session_key=key,
            common_tokens=common,
        ),
        callback=None,
    )
    job.wire_id = wire_id
    job.step = step
    # Completed dispatches advance the next wire step before retaining their KV.
    job.next_step = step + 1
    job.token_ids = list(token_ids)
    job.kv_valid = kv_valid
    return job


class SessionStateMachineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = _bare_engine()
        self.runner = _SessionRunner()
        self.downstream, self.peer = socket.socketpair()
        self.peer.settimeout(1.0)
        self.addCleanup(self.downstream.close)
        self.addCleanup(self.peer.close)

    def _peer_has_no_frame(self) -> bool:
        self.peer.settimeout(0.05)
        try:
            return self.peer.recv(1) == b""
        except (TimeoutError, socket.timeout):
            return True
        finally:
            self.peer.settimeout(1.0)

    def _retain_first_turn(self, key: str = "chat-a", wire_id: int = 7, common: int = 0) -> None:
        # Turn 1 served prompt [1,2,3,4] and emitted [50,51]; the last emitted
        # token was never forwarded, so the physical/valid KV holds 5 tokens.
        self.runner.begin(wire_id)
        self.runner.tokens[wire_id] = 5
        job = _finished_job(
            [1, 2, 3, 4],
            key,
            wire_id=wire_id,
            step=3,
            token_ids=(50, 51),
            kv_valid=5,
        )
        job.common_cut = common
        self.assertTrue(
            self.engine._try_retain_session(job, self.runner, self.downstream)
        )

    def test_pure_extension_reuses_without_truncate(self) -> None:
        self._retain_first_turn()
        session = self.engine._retained_sessions["chat-a"]
        self.assertEqual(session.served_ids, (1, 2, 3, 4, 50, 51))
        self.assertEqual(session.kv_tokens, 5)
        self.assertEqual(session.kv_valid_tokens, 5)
        self.assertEqual(session.step, 4)
        self.assertEqual(self.engine._session_retained_tokens, 5)

        turn2 = _finished_job(
            [1, 2, 3, 4, 50, 51, 60, 61],
            "chat-a",
            wire_id=0,
            step=0,
            token_ids=(),
            kv_valid=0,
        )
        checked_out = self.engine._checkout_session(
            turn2, self.runner, self.downstream
        )
        self.assertIs(checked_out, session)
        self.assertTrue(session.busy)
        # LCP is 6 but only 5 KV tokens are valid: prefill resumes at 5.
        self.assertEqual(turn2.prefill_offset, 5)
        self.assertEqual(turn2.reused_tokens, 5)
        self.assertEqual(turn2.kv_valid, 5)
        self.assertEqual(self.runner.tokens[7], 5)
        self.assertTrue(self._peer_has_no_frame(), "no TRUNCATE frame expected")
        self.assertEqual(self.engine._session_reuse_hits, 1)

        # A concurrent turn of the same chat must not touch the busy wire.
        rival = _finished_job([1, 2], "chat-a", wire_id=0, step=0, token_ids=(), kv_valid=0)
        self.assertIsNone(
            self.engine._checkout_session(rival, self.runner, self.downstream)
        )
        self.assertEqual(self.engine._session_busy_fallbacks, 1)
        self.assertFalse(
            self.engine._try_retain_session(rival, self.runner, self.downstream),
            "a rival turn that did not check the session out retires normally",
        )

    def test_midway_divergence_truncates_to_common_prefix(self) -> None:
        self._retain_first_turn()
        edited = _finished_job(
            [1, 2, 999, 4, 50, 51],
            "chat-a",
            wire_id=0,
            step=0,
            token_ids=(),
            kv_valid=0,
        )
        session = self.engine._checkout_session(edited, self.runner, self.downstream)
        self.assertIsNotNone(session)
        self.assertEqual(edited.prefill_offset, 2)
        frame = recv_frame(self.peer)
        self.assertEqual(frame.frame_type, FrameType.TRUNCATE)
        self.assertEqual(frame.request_id, 7)
        self.assertEqual(frame.token_count, 2)
        self.assertEqual(self.runner.tokens[7], 2)
        self.assertEqual(self.engine._session_retained_tokens, 2)

    def test_first_token_divergence_releases_and_full_prefills(self) -> None:
        self._retain_first_turn()
        divergent = _finished_job(
            [999, 2, 3], "chat-a", wire_id=0, step=0, token_ids=(), kv_valid=0
        )
        self.assertIsNone(
            self.engine._checkout_session(divergent, self.runner, self.downstream)
        )
        frame = recv_frame(self.peer)
        self.assertEqual(frame.frame_type, FrameType.END)
        self.assertEqual(frame.request_id, 7)
        self.assertEqual(self.runner.ended, [7])
        self.assertEqual(self.engine._retained_sessions, {})
        self.assertEqual(self.engine._session_retained_tokens, 0)
        self.assertEqual(self.engine._session_divergence_fallbacks, 1)

    def _open(self, ids: list[int], common: int, *, known: int = 0) -> _GenerationJob:
        """Open the wire 20 of a new chat, which begins with ``known`` tokens of the wire 7."""

        job = _finished_job(ids, "new-chat", wire_id=20, step=0, token_ids=(), kv_valid=0, common=common)
        with patch("distributed_runtime.engine.MIN_COMMON_TOKENS", 2):
            self.engine._open_wire(job, self.runner, self.downstream)
        frame = recv_frame(self.peer)
        self.assertEqual(frame.request_id, 20)
        if known:
            self.assertEqual((frame.frame_type, frame.token_count), (FrameType.BEGIN_FROM, known))
            self.assertEqual(decode_branch_request_id(frame), 7)
        else:
            self.assertEqual(frame.frame_type, FrameType.BEGIN)
        self.assertEqual(self.runner.tokens[20], known)
        self.assertEqual(
            (job.prefill_offset, job.prefill_acked_offset, job.kv_valid, job.reused_tokens), (known,) * 4
        )
        return job

    def test_new_chat_begins_with_the_common_text_of_a_retained_one(self) -> None:
        self.engine = _bare_engine(share_common_beginnings=True)
        self._retain_first_turn(common=3)
        job = self._open([1, 2, 3, 70, 71], common=3, known=3)
        self.assertEqual(self.engine.session_stats["shared_beginnings"], 1)
        self.assertEqual(self.engine.session_stats["reused_tokens_total"], 3)

        # The other chat keeps its place and everything that it had read.
        session = self.engine._retained_sessions["chat-a"]
        self.assertEqual((session.kv_tokens, session.busy, self.runner.tokens[7]), (5, False, 5))
        # And the new one can be the source of the next.
        self.runner.tokens[20], job.kv_valid = 5, 5
        self.assertTrue(self.engine._try_retain_session(job, self.runner, self.downstream))
        self.assertEqual(self.engine._session_retained_tokens, 10)
        self.assertEqual(self.engine._retained_sessions["new-chat"].common_cut, 3)

    def test_new_chat_gets_common_text_that_both_read_in_the_same_chunks(self) -> None:
        same = [1, 2, 3, 4, 50, 51, 60]  # what the other chat said, word for word
        for chunk, common, known in (
            (0, 4, 4), (0, 3, 0), (0, 7, 0),  # whole, or nothing without chunks
            (2, 4, 4), (2, 3, 2), (2, 7, 4), (3, 7, 3), (2, 1, 0), (2, 0, 0),
        ):
            with self.subTest(chunk=chunk, common=common):
                self.engine = _bare_engine(share_common_beginnings=True, prefill_chunk_tokens=chunk)
                self._retain_first_turn(common=4)
                self.runner.tokens.pop(20, None)
                self._open(same, common=common, known=known)

    def test_a_chat_that_declared_nothing_common_keeps_its_text(self) -> None:
        self.engine = _bare_engine(share_common_beginnings=True, prefill_chunk_tokens=2)
        self._retain_first_turn()
        self._open([1, 2, 3, 4, 70], common=4)

    def test_new_chat_forwards_its_last_token(self) -> None:
        self.engine = _bare_engine(share_common_beginnings=True)
        self._retain_first_turn(common=3)
        self._open([1, 2, 3, 4], common=4, known=3)
        self._open([1, 2], common=2)

    def test_new_chat_begins_with_the_longest_common_text(self) -> None:
        self.engine = _bare_engine(share_common_beginnings=True, prefill_chunk_tokens=1)
        self._retain_first_turn(key="longest", wire_id=7, common=4)
        self.runner.begin(8)
        self.runner.tokens[8] = 3
        other = _finished_job([1, 2, 9], "other", wire_id=8, step=1, token_ids=(5,), kv_valid=3)
        other.common_cut = 2
        self.assertTrue(self.engine._try_retain_session(other, self.runner, self.downstream))
        self._open([1, 2, 3, 4, 70], common=4, known=4)

    def test_a_turn_that_edits_the_common_text_shares_what_is_left(self) -> None:
        for chunk, known in ((0, 0), (1, 3), (2, 2)):
            with self.subTest(chunk=chunk):
                self.engine = _bare_engine(share_common_beginnings=True, prefill_chunk_tokens=chunk)
                self._retain_first_turn(common=4)
                turn = _finished_job([1, 2, 3, 80], "chat-a", wire_id=0, step=0, token_ids=(), kv_valid=0)
                self.assertIsNotNone(self.engine._checkout_session(turn, self.runner, self.downstream))
                self.assertEqual(recv_frame(self.peer).frame_type, FrameType.TRUNCATE)
                self.runner.tokens.pop(20, None)
                self._open([1, 2, 3, 4, 70], common=4, known=known)

    def test_chats_stay_apart_unless_every_stage_can_share(self) -> None:
        for option, abilities in ((False, StageAbility.COPIES_BEGINNINGS), (True, StageAbility.DRAWS_WORDS)):
            with self.subTest(option=option, abilities=abilities):
                self.engine = _bare_engine(share_common_beginnings=option)
                self.engine._route_abilities = abilities
                self._retain_first_turn(common=3)
                self.runner.tokens.pop(20, None)
                self._open([1, 2, 3, 70, 71], common=3)
                self.assertEqual(self.engine.session_stats["shared_beginnings"], 0)
        for invalid in (dict(max_retained_sessions=0), dict(share_common_beginnings=1)):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "share_common_beginnings"):
                PipelineEngineConfig(
                    model_name="fake", boundaries=(0, 2, 4),
                    **{"max_retained_sessions": 1, "share_common_beginnings": True, **invalid},
                )

    def test_ttl_expiry_sends_end(self) -> None:
        self._retain_first_turn()
        self.engine._retained_sessions["chat-a"].last_used -= 3_600
        self.engine._expire_retained_sessions(self.runner, self.downstream)
        frame = recv_frame(self.peer)
        self.assertEqual(frame.frame_type, FrameType.END)
        self.assertEqual(frame.request_id, 7)
        self.assertEqual(self.engine._retained_sessions, {})
        self.assertEqual(self.engine._session_ttl_evictions, 1)

    def test_session_budget_evicts_least_recently_used(self) -> None:
        self.engine = _bare_engine(max_retained_sessions=1)
        self._retain_first_turn(key="chat-a", wire_id=7)
        self._retain_first_turn(key="chat-b", wire_id=8)
        frame = recv_frame(self.peer)
        self.assertEqual(frame.frame_type, FrameType.END)
        self.assertEqual(frame.request_id, 7, "LRU chat-a must be evicted first")
        self.assertEqual(list(self.engine._retained_sessions), ["chat-b"])
        self.assertEqual(self.engine._session_budget_evictions, 1)
        self.assertEqual(self.engine._session_retained_tokens, 5)

    def test_token_budget_evicts_sessions(self) -> None:
        self.engine = _bare_engine(max_retained_sessions=8, max_retained_session_tokens=6)
        self._retain_first_turn(key="chat-a", wire_id=7)
        self._retain_first_turn(key="chat-b", wire_id=8)
        frame = recv_frame(self.peer)
        self.assertEqual(frame.frame_type, FrameType.END)
        self.assertEqual(frame.request_id, 7)
        self.assertEqual(self.engine._session_retained_tokens, 5)

    def _stop(self, job: _GenerationJob, *, on_the_way: int = 0) -> None:
        """Stop a turn, and let the answers to its last waves arrive."""

        self.engine._callback_lock, self.engine._callback_routes = threading.Lock(), {}
        self.engine._state_lock, self.engine._jobs_by_client = threading.Lock(), {}
        active = {job.wire_id: job}
        job.cancel_requested.set()
        job.inflight_waves.extend(_InflightWave(step, FrameType.ACTIVATION, None, 0.0, 0.0, 0, 0) for step in range(on_the_way))
        while job.inflight_waves:
            self.engine._stop_turn(job, active, self.runner, self.downstream)
            self.assertEqual((active, job.future.done()), ({job.wire_id: job}, False))
            job.inflight_waves.popleft()
        self.engine._stop_turn(job, active, self.runner, self.downstream)
        self.assertEqual((active, job.future.cancelled()), ({}, True))

    def _next_turn(self, ids: list[int]) -> _GenerationJob:
        job = _finished_job(ids, "chat-a", wire_id=0, step=0, token_ids=(), kv_valid=0)
        session = self.engine._checkout_session(job, self.runner, self.downstream)
        job.wire_id = 8 if session is None else session.wire_id
        return job

    def test_a_stopped_turn_keeps_what_every_stage_has_read(self) -> None:
        self._retain_first_turn()
        turn2 = self._next_turn([1, 2, 3, 4, 50, 51, 60])
        turn2.kv_valid, turn2.token_ids = 7, [70, 71]
        self.runner.tokens[7] = 10  # two waves are on their way
        self._stop(turn2, on_the_way=2)
        self.assertTrue(self._peer_has_no_frame())
        self.assertEqual(self.engine._session_retained_tokens, 10)
        turn3 = self._next_turn([1, 2, 3, 4, 50, 51, 60, 70, 71, 80])
        self.assertEqual((turn3.wire_id, turn3.reused_tokens), (7, 7))
        frame = recv_frame(self.peer)
        self.assertEqual((frame.frame_type, frame.request_id, frame.token_count), (FrameType.TRUNCATE, 7, 7))
        self.assertEqual(self.engine._session_retained_tokens, 7)

    def test_a_turn_stopped_before_it_reads_keeps_the_one_before(self) -> None:
        self._retain_first_turn()
        self._stop(self._next_turn([1, 2, 3, 4, 50, 51, 60]))
        self.assertTrue(self._peer_has_no_frame())
        self.assertEqual(self._next_turn([1, 2, 3, 4, 50, 51, 60]).reused_tokens, 5)

    def test_a_stopped_turn_without_anything_to_keep_ends_on_every_stage(self) -> None:
        for name, engine, kv_valid in (
            ("nothing read", _bare_engine(), 0), ("no place", _bare_engine(max_retained_sessions=0), 6),
        ):
            with self.subTest(name):
                self.engine, self.runner = engine, _SessionRunner()
                job = self._next_turn([1, 2, 3, 4])
                job.kv_valid = kv_valid
                self.runner.tokens[8] = 6
                self._stop(job, on_the_way=1)
                frame = recv_frame(self.peer)
                self.assertEqual((frame.frame_type, frame.request_id), (FrameType.CANCEL, 8))
                self.assertTrue(self._peer_has_no_frame())
                self.assertEqual((self.runner.tokens, engine._retained_sessions), ({}, {}))


class StoppedAnswerTests(unittest.TestCase):
    """Who stops an answer goes on from what the route has read of the chat."""

    PROMPT = [(7 * place) % VOCABULARY for place in range(70)]

    def _assert_kept(self, route: _Route) -> None:
        """Every stage holds what the root keeps, and nothing else."""

        kept = {each.wire_id: each.kv_tokens for each in route.engine._retained_sessions.values()}
        stages = [route.engine._runner, *route.stages.values()]
        deadline = time.monotonic() + 5
        while (held := [{key: len(words) for key, words in stage.words.items()} for stage in stages]) != [
            kept
        ] * len(stages) and time.monotonic() < deadline:
            time.sleep(0.001)
        self.assertEqual(held, [kept] * len(stages))
        self.assertTrue(route.engine.healthy)

    def _until(self, happens) -> None:
        deadline = time.monotonic() + 10
        while not happens() and time.monotonic() < deadline:
            time.sleep(0.001)
        self.assertTrue(happens())

    def _stopped(self, route: _Route, prompt: list[int], *, words: int, client: int, **request) -> list[int]:
        """Ask for a long answer and leave when it has these words. Gives what it wrote."""

        seen: list[int] = []

        def leaves(_client: int, word: int, _step: int, _when: float) -> None:
            seen.append(word)
            if len(seen) == words:
                route.engine.cancel(client)

        with self.assertRaises(FutureCancelledError):
            route.ask(prompt, 300, client=client, on_token=leaves, session_key="chat", **request).result(20)
        return seen

    def test_the_next_message_reads_only_what_is_new(self) -> None:
        drawn = {"temperature": 0.8, "top_p": 0.9}
        for name, backend, options, request in (
            ("one word after another", _LlamaCpp, {}, {}),
            ("drawn words", _LlamaCpp, {}, drawn),
            ("several requests at once", _Batched, {"max_active_sequences": 3}, {}),
            ("words in advance", _LlamaCpp, {"lookahead_tokens": 3}, {}),
            ("drawn words in advance", _Torch, {"lookahead_tokens": 3}, drawn),
            ("guesses", _Torch, {"speculative_max_draft_tokens": 4, "speculative_inflight_waves": 3,
                                 "speculative_inflight_bytes": 1 << 20, "speculation_minimum_speedup": 1.0}, {}),
        ):
            with self.subTest(name), _Route(
                backend, max_retained_sessions=2, prefill_chunk_tokens=16, **options,
                guesser=_Often() if name == "guesses" or "in advance" in name else None,
            ) as route:
                chat = list(self.PROMPT)
                for client in range(1, 9, 2):
                    words = self._stopped(route, chat, words=client, client=client, **request)
                    self.assertEqual(tuple(words), expected(chat, len(words), **request))
                    self._assert_kept(route)
                    # Nobody has read its last word, unless it was a good guess.
                    known = len(chat) + len(words) - 1
                    chat += [*words, 5, 6]
                    answer = route.ask(chat, 9, client=client + 1, session_key="chat", **request).result(20)
                    self.assertEqual(answer.token_ids, expected(chat, 9, **request))
                    self.assertIn(answer.reused_kv_tokens - known, (0, 1) if name == "guesses" else (0,))
                    chat += [*answer.token_ids, 7]
                self._assert_kept(route)

    def test_a_text_that_somebody_stops_goes_on_from_there(self) -> None:
        with _Route(_LlamaCpp, max_retained_sessions=2, prefill_chunk_tokens=8, prefill_inflight_chunks=2) as route:
            root, text = route.engine._runner, self.PROMPT * 4
            read = root.forward_ids

            def leaves(request_id: int, ids: torch.Tensor) -> torch.Tensor:
                rows = read(request_id, ids)
                if root.sequence_length(request_id) == 80:
                    route.engine.cancel(1)
                return rows

            root.forward_ids = leaves
            with self.assertRaises(FutureCancelledError):
                route.ask(text, 3, session_key="chat").result(20)
            self._assert_kept(route)
            answer = route.ask(text, 3, client=2, session_key="chat").result(20)
            self.assertEqual(answer.token_ids, expected(text, 3))
            self.assertEqual(answer.reused_kv_tokens, 80)

    def test_a_message_that_interrupts_an_answer_waits_for_it(self) -> None:
        for name, options in (("alone", {}), ("with others", {"max_active_sequences": 3, "lookahead_tokens": 2})):
            with self.subTest(name), _Route(
                _LlamaCpp, max_retained_sessions=2, prefill_chunk_tokens=16, **options
            ) as route:
                chat = list(self.PROMPT)
                for client in range(1, 41, 2):  # who stops the answer asks at the same time
                    seen: list[int] = []
                    wrote = threading.Event()

                    def writes(_client: int, word: int, *_when, seen=seen, wrote=wrote) -> None:
                        seen.append(word)
                        if len(seen) == 2:
                            wrote.set()

                    stopped = route.ask(chat, 200, client=client, on_token=writes, session_key="chat")
                    self.assertTrue(wrote.wait(10))
                    known, chat = len(chat) + 1, [*chat, *seen[:2], 5]
                    route.engine.cancel(client)
                    answer = route.ask(chat, 2, client=client + 1, session_key="chat").result(20)
                    self.assertTrue(stopped.cancelled())
                    self.assertEqual(answer.token_ids, expected(chat, 2))
                    self.assertGreaterEqual(answer.reused_kv_tokens, known)
                    chat += answer.token_ids
                self.assertEqual(route.engine.session_stats["reuse_misses"], 1)
                self._assert_kept(route)

    def test_a_message_that_was_stopped_before_its_turn_changes_nothing(self) -> None:
        with _Route(_LlamaCpp, max_retained_sessions=2) as route:  # one request at a time
            answer = route.ask(self.PROMPT, 3, session_key="chat").result(20)
            chat, wrote, order = [*self.PROMPT, *answer.token_ids], threading.Event(), []
            route.ask([7], 300, client=2, on_token=lambda *_word: wrote.set())
            self.assertTrue(wrote.wait(10))
            futures = {"stopped": route.ask(self.PROMPT[:9], 3, client=3, session_key="chat"), "other": route.ask([8], 3, client=4)}
            route.engine.cancel(3)
            futures["after"] = route.ask([*chat, 5], 3, client=5, session_key="chat")
            futures["last"] = route.ask([8], 3, client=6)
            for name, future in futures.items():
                future.add_done_callback(lambda _future, name=name: order.append(name))
            route.engine.cancel(2)
            self.assertEqual(futures["after"].result(20).reused_kv_tokens, len(chat) - 1)
            futures["last"].result(20)
            self.assertEqual(order, ["stopped", "other", "after", "last"])
            self._assert_kept(route)

    def test_a_message_that_arrives_before_the_stop_keeps_its_own(self) -> None:
        for first in ("the stop", "the message"):
            with self.subTest(first), _Route(
                _LlamaCpp, max_retained_sessions=2, max_active_sequences=2, prefill_chunk_tokens=16,
            ) as route:
                wrote = threading.Event()
                route.ask(self.PROMPT, 300, session_key="chat", on_token=lambda *_word: wrote.set())
                self.assertTrue(wrote.wait(10))
                chat = [*self.PROMPT, *range(30)]
                if first == "the stop":
                    route.engine.cancel(1)
                answer = route.ask(chat, 4, client=2, session_key="chat")
                route.engine.cancel(1)
                chat += [*answer.result(20).token_ids, 6]
                last = route.ask(chat, 4, client=3, session_key="chat").result(20)
                self.assertEqual(last.token_ids, expected(chat, 4))
                self.assertEqual(last.reused_kv_tokens, len(chat) - 2)
                self._assert_kept(route)

    def test_a_message_only_waits_for_what_the_route_will_keep(self) -> None:
        for places in (0, 1):
            with self.subTest(places=places), _Route(_LlamaCpp, max_retained_sessions=places, max_active_sequences=2) as route:
                last, go = route.stages[2], threading.Event()
                read = last.forward_hidden
                last.forward_scores = None
                last.forward_hidden = lambda *args, **options: (go.wait(20), read(*args, **options))[1]
                try:
                    jobs = route.engine._jobs_by_client
                    futures = [route.ask(self.PROMPT, 3, session_key="chat")]
                    self._until(lambda: jobs[1].inflight_waves)
                    route.engine.cancel(1)
                    futures.append(route.ask([7, 8], 3, client=2, session_key="chat"))
                    futures.append(route.ask([7, 8], 3, client=3, session_key="another" if places else "chat"))
                    self._until(lambda: jobs[3 if places else 2].wire_id is not None)
                    self.assertEqual(jobs[2].wire_id is None, places == 1)
                finally:
                    go.set()
                for future in futures[1:]:
                    self.assertEqual(future.result(20).token_ids, expected([7, 8], 3))

    def test_a_message_that_arrives_as_the_route_ends_hears_of_it(self) -> None:
        with _Route(_LlamaCpp) as route:
            waiting, came, go, asked = route.engine._submission_queue, threading.Event(), threading.Event(), []
            put = waiting.put

            def slow(batch) -> None:
                if batch is not None:
                    came.set()
                    go.wait(10)
                put(batch)

            waiting.put = slow
            asks = threading.Thread(target=lambda: asked.append(route.ask(self.PROMPT, 3)))
            closes = threading.Thread(target=route.engine.close)
            asks.start()
            self.assertTrue(came.wait(10))
            closes.start()
            closes.join(0.5)
            go.set()
            asks.join(10)
            closes.join(10)
            self.assertTrue(asked[0].done())

    def test_nobody_waits_for_ever_if_a_node_leaves_as_an_answer_ends(self) -> None:
        def breaks(downstream, frame_type, *args, **options) -> int:
            if frame_type in (FrameType.END, FrameType.CANCEL):
                raise BrokenPipeError("the node has left")
            return send_frame(downstream, frame_type, *args, **options)

        for places in (0, 1):  # with one, another chat has to leave it
            for stopped in (False, True):
                with self.subTest(places=places, stopped=stopped), _Route(_LlamaCpp, max_retained_sessions=places) as route:
                    route.ask([7, 8], 2, client=2, session_key="another" if places else None).result(20)
                    with patch("distributed_runtime.engine.send_frame", breaks):
                        asked = route.ask(
                            self.PROMPT, 3 if not stopped else 300, session_key="chat",
                            on_token=lambda *_word: stopped and route.engine.cancel(1),
                        )
                        if stopped:
                            self.assertIsInstance(asked.exception(5), BrokenPipeError)
                        else:
                            self.assertEqual(asked.result(5).token_ids, expected(self.PROMPT, 3))
                    self.assertFalse(route.engine.healthy)

    def test_a_message_that_waits_for_another_turn_ends_with_the_route(self) -> None:
        with _Route(_LlamaCpp, max_retained_sessions=2) as route:
            go = threading.Event()
            read = route.stages[2].forward_hidden
            route.stages[2].forward_hidden = lambda *args, **options: (go.wait(5), read(*args, **options))[1]
            route.stages[2].forward_scores = None
            futures = [route.ask(self.PROMPT, 200, client=1, session_key="chat")]
            time.sleep(0.02)
            route.engine.cancel(1)
            futures.append(route.ask(self.PROMPT, 2, client=2, session_key="chat"))
            closing = threading.Thread(target=route.engine.close)
            closing.start()
            time.sleep(0.02)
            go.set()
            closing.join(20)
        for future in futures:
            self.assertTrue(future.done())


@unittest.skipUnless(
    os.environ.get("RUN_DISTRIBUTED_MODEL_TESTS") == "1",
    "set RUN_DISTRIBUTED_MODEL_TESTS=1 to run the physical session-reuse parity",
)
class SessionReuseIntegrationTests(unittest.TestCase):
    """Exact parity of KV reuse against full re-prefill on the real pipeline."""

    MODEL_NAME = os.environ.get(
        "DISTRIBUTED_TEST_MODEL", "HuggingFaceTB/SmolLM2-135M-Instruct"
    )
    engine: DistributedPipelineEngine

    @classmethod
    def setUpClass(cls) -> None:
        cls.engine = DistributedPipelineEngine(
            PipelineEngineConfig(
                model_name=cls.MODEL_NAME,
                boundaries=(0, 15, 30),
                codec=TensorCodec.FP32,
                threads_per_stage=2,
                max_active_sequences=2,
                max_pending_requests=16,
                prefill_chunk_tokens=3,
                speculative_max_draft_tokens=2,
                max_retained_sessions=4,
                retained_session_ttl_seconds=300.0,
                share_common_beginnings=True,
            )
        )
        cls.client_ids = itertools.count(1)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.engine.close()

    def _generate(self, ids: list[int], key: str | None = None, max_new: int = 5, common: int = 0):
        request = GenerationInput(
            client_id=next(self.client_ids),
            input_ids=torch.tensor([ids], dtype=torch.long),
            max_new_tokens=max_new,
            session_key=key,
            common_tokens=common,
        )
        return self.engine.generate([request])[0]

    def test_a_ten_multiturn_conversations_are_token_exact(self) -> None:
        rng = random.Random(7)
        hits_before = self.engine.session_stats["reuse_hits"]
        for conversation in range(10):
            key = f"parity-chat-{conversation}"
            history = [rng.randrange(200, 2000) for _ in range(rng.randrange(4, 9))]
            for turn in range(3):
                if turn > 0:
                    history = history + [
                        rng.randrange(200, 2000)
                        for _ in range(rng.randrange(2, 5))
                    ]
                expected = self._generate(list(history))
                actual = self._generate(list(history), key=key)
                self.assertEqual(
                    actual.token_ids,
                    expected.token_ids,
                    f"conversation {conversation} turn {turn} diverged from "
                    "the full re-prefill reference",
                )
                if turn > 0:
                    self.assertGreater(
                        actual.reused_kv_tokens,
                        0,
                        f"conversation {conversation} turn {turn} did not reuse KV",
                    )
                history = history + list(actual.token_ids)
        stats = self.engine.session_stats
        self.assertGreaterEqual(stats["reuse_hits"] - hits_before, 20)
        self.assertTrue(self.engine.healthy)

    def test_b_edited_history_truncates_to_common_prefix(self) -> None:
        key = "edited-chat"
        history = [300 + index for index in range(8)]
        first = self._generate(list(history), key=key)
        follow_up = history + list(first.token_ids) + [500, 501]
        edited = list(follow_up)
        edited[3] = 999  # user edited a message in the middle of the history
        expected = self._generate(list(edited))
        actual = self._generate(list(edited), key=key)
        self.assertEqual(actual.token_ids, expected.token_ids)
        self.assertEqual(
            actual.reused_kv_tokens,
            3,
            "reuse must stop exactly at the longest common prefix",
        )

    def test_c_fully_divergent_history_falls_back_to_full_prefill(self) -> None:
        key = "restart-chat"
        history = [400 + index for index in range(6)]
        self._generate(list(history), key=key)
        fallbacks_before = self.engine.session_stats["divergence_fallbacks"]
        divergent = [999] + [700 + index for index in range(5)]
        expected = self._generate(list(divergent))
        actual = self._generate(list(divergent), key=key)
        self.assertEqual(actual.token_ids, expected.token_ids)
        self.assertEqual(actual.reused_kv_tokens, 0)
        self.assertEqual(
            self.engine.session_stats["divergence_fallbacks"],
            fallbacks_before + 1,
        )

    def test_d_a_stopped_turn_keeps_the_chat_and_the_next_one_stays_exact(self) -> None:
        key = "cancelled-chat"
        history = [600 + index for index in range(6)]
        first = self._generate(list(history), key=key)
        follow_up = history + list(first.token_ids) + [610, 611]

        cancelled_id = next(self.client_ids)

        def cancel_on_first_token(
            client_id: int, _token: int, _index: int, _arrived: float
        ) -> None:
            self.engine.cancel(client_id)

        future = self.engine.submit(
            [
                GenerationInput(
                    client_id=cancelled_id,
                    input_ids=torch.tensor([follow_up], dtype=torch.long),
                    max_new_tokens=6,
                    session_key=key,
                )
            ],
            cancel_on_first_token,
        )[0]
        with self.assertRaises(FutureCancelledError):
            future.result(timeout=60)
        # The route has read the whole message: the same one again only needs its
        # last token, and still matches the reference exactly.
        expected = self._generate(list(follow_up))
        actual = self._generate(list(follow_up), key=key)
        self.assertEqual(actual.token_ids, expected.token_ids)
        self.assertEqual(actual.reused_kv_tokens, len(follow_up) - 1)
        self.assertTrue(self.engine.healthy)

    def test_e_new_chats_begin_with_the_common_text(self) -> None:
        rng = random.Random(11)
        common = [rng.randrange(200, 2000) for _ in range(40)]
        chats = {f"common-chat-{chat}": common + [rng.randrange(200, 2000) for _ in range(4)] for chat in range(6)}
        shared_before = self.engine.session_stats["shared_beginnings"]
        # More chats than places: the first ones have lost theirs when they return.
        for turn in range(2):
            for index, (key, history) in enumerate(chats.items()):
                expected = self._generate(list(history))
                actual = self._generate(list(history), key=key, common=len(common))
                self.assertEqual(actual.token_ids, expected.token_ids, f"{key} turn {turn} diverged")
                self.assertEqual(actual.reused_kv_tokens, len(common) if turn or index else 0)
                history += [*actual.token_ids, rng.randrange(200, 2000)]
        self.assertEqual(self.engine.session_stats["shared_beginnings"] - shared_before, 11)
        # Whoever kept its place continues from its whole history.
        key, history = list(chats.items())[-1]
        actual = self._generate(list(history), key=key, common=len(common))
        self.assertGreater(actual.reused_kv_tokens, len(common))
        self.assertTrue(self.engine.healthy)


if __name__ == "__main__":
    unittest.main()
