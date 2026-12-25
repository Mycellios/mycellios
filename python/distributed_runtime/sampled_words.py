"""Words drawn at random by the stage that scores them.

The root used to draw every word of a sampled answer. The last stage sent it the
score of each word of the vocabulary, 608 kB for Qwen3, and a backend that could
not export them broke the route. Now the last stage draws the word and returns
it in four bytes, like the likeliest one.

The number that draws a word depends only on the seed of its answer and on the
position of the word. So a word that is computed again, after a wrong guess or on
another route, is the same word.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import math
import secrets
import socket
from typing import Any, Container, Mapping, Sequence

import numpy as np
import torch

from .lossless_sampling import CounterSamplingRng
from .protocol import SAMPLING_PAYLOAD, Frame, FrameType, StageAbility, send_frame

# A word e^40 times less likely than the best one never gets its turn.
REACH = 40.0


def draw_word(scores: Any, *, temperature: float, top_p: float, number: float) -> int:
    """The word on which a number from 0 to 1 falls.

    Every word takes a part of that range as long as its probability, in the
    order of the vocabulary. ``top_p`` keeps the likeliest words that reach it.
    """

    scores = np.asarray(scores)
    if scores.ndim != 1 or not scores.size:
        raise ValueError("the scores must cover one vocabulary")
    best = float(scores.max())
    if not math.isfinite(best):
        raise ValueError("the scores of the words must be finite")
    words = np.flatnonzero(scores >= best - REACH * temperature)
    depths = (best - scores[words].astype(np.float64)) / temperature
    weights = np.exp(-depths)
    if top_p < 1:
        kept = _likeliest(depths, weights, top_p * weights.sum())
        words, weights = words[kept], weights[kept]
    reached = np.cumsum(weights)
    place = int(np.searchsorted(reached, number * reached[-1], side="right"))
    return int(words[min(place, len(words) - 1)])


def _likeliest(depths: np.ndarray, weights: np.ndarray, enough: float) -> np.ndarray:
    """Mark the fewest words that weigh enough together.

    Words of similar weight share a shelf, so only those of one shelf are sorted.
    """

    shelves = (depths * 64).astype(np.int64)
    filled = np.cumsum(np.bincount(shelves, weights))
    last = int(np.searchsorted(filled, enough))
    kept = shelves < last
    here = np.flatnonzero(shelves == last)
    here = here[np.argsort(depths[here], kind="stable")]
    missing = enough - (filled[last - 1] if last else 0.0)
    kept[here[: int(np.searchsorted(np.cumsum(weights[here]), missing)) + 1]] = True
    return kept


@dataclass(frozen=True, slots=True)
class WordDice:
    """How one answer draws its words."""

    seed: bytes
    counter: int  # of the number that draws the first word
    temperature: float
    top_p: float
    prompt_tokens: int  # positions read when the first word is drawn

    def __post_init__(self) -> None:
        CounterSamplingRng(self.seed, self.counter)
        if not math.isfinite(self.temperature) or self.temperature <= 0:
            raise ValueError("the temperature of a drawn word must be positive")
        if not 0 < self.top_p <= 1:
            raise ValueError("top_p must be in (0, 1]")
        if self.prompt_tokens < 1:
            raise ValueError("an answer needs a prompt")

    def words(self, scores: Sequence[Any], read: int) -> tuple[int, ...]:
        """Draw the word after each scored position. The last of them is ``read``."""

        first = self.counter + read - len(scores) + 1 - self.prompt_tokens
        return tuple(
            draw_word(
                row,
                temperature=self.temperature,
                top_p=self.top_p,
                number=CounterSamplingRng(self.seed, first + index).uniform(),
            )
            for index, row in enumerate(scores)
        )

    @classmethod
    def of(cls, request: Any) -> WordDice:
        """Those of a generation input."""

        return cls(
            request.sampling_seed,
            request.sampling_counter,
            float(request.temperature),
            float(request.top_p),
            int(request.input_ids.shape[1]),
        )

    @classmethod
    def from_frame(cls, frame: Frame) -> WordDice | None:
        """None means the likeliest words again."""

        if not frame.payload:
            return None
        return cls(*SAMPLING_PAYLOAD.unpack(frame.payload), frame.token_count)


def answer_seed(chosen: int | None, input_ids: torch.Tensor) -> bytes:
    """The seed of one answer, which repeats for the same choice and prompt.

    The last stage learns it. It must not recognize a client that always chooses
    the same number, so the prompt changes it too.
    """

    if chosen is None:
        return secrets.token_bytes(32)
    text = b"mycellios-sampling-seed-v2\0" + str(chosen).encode("ascii") + b"\0"
    return hashlib.sha256(text + input_ids.numpy().astype("<i8").tobytes()).digest()


def can_score(runner: Any) -> bool:
    return any(
        callable(getattr(runner, name, None))
        for name in ("forward_scores", "project_sampling_logits")
    )


def route_abilities(runner: Any, *, last: bool, later: int = 0) -> StageAbility:
    """What this stage and every later one can do."""

    own = StageAbility.DECLARED
    if not last or can_score(runner):
        own |= StageAbility.DRAWS_WORDS
    if callable(getattr(runner, "begin_from", None)):
        own |= StageAbility.COPIES_BEGINNINGS
    if getattr(runner, "max_active_requests", None) != 1:
        own |= StageAbility.HOLDS_SEVERAL
    return own if last else StageAbility(own & later)


def announce_sampling(
    downstream: socket.socket, wire_id: int, request: Any, *, retained: bool
) -> bool:
    """Tell the last stage how to draw the words of a turn. False when it is greedy."""

    if request.sampling:
        dice = WordDice.of(request)
        send_frame(
            downstream, FrameType.SAMPLING, wire_id, token_count=dice.prompt_tokens,
            payload=SAMPLING_PAYLOAD.pack(
                dice.seed, dice.counter, dice.temperature, dice.top_p
            ),
        )
    elif retained:  # an earlier turn of the chat may have drawn its words
        send_frame(downstream, FrameType.SAMPLING, wire_id)
    return request.sampling


def follow_sampling(
    frame: Frame,
    dice: dict[int, WordDice],
    active: Container[int],
    downstream: socket.socket | None,
) -> None:
    """Apply SAMPLING in one stage. Only the last one keeps it."""

    if frame.request_id not in active:
        raise ValueError(f"SAMPLING request {frame.request_id} is not active")
    if downstream is not None:
        send_frame(
            downstream, frame.frame_type, frame.request_id,
            token_count=frame.token_count, payload=frame.payload,
        )
        return
    drawn = WordDice.from_frame(frame)
    if drawn is None:
        dice.pop(frame.request_id, None)
    else:
        dice[frame.request_id] = drawn


def _project(runner: Any, output: torch.Tensor, all_rows: bool) -> np.ndarray:
    project = getattr(runner, "project_sampling_logits", None)
    if not callable(project):
        raise RuntimeError("last-stage backend does not expose certified sampling logits")
    rows = output if all_rows else output[:, -1:]
    scores = project(rows)
    if (
        not isinstance(scores, torch.Tensor)
        or scores.ndim != 3
        or scores.shape[:2] != (1, rows.shape[1])
    ):
        raise RuntimeError("last stage returned an invalid sampling distribution")
    return scores[0].numpy()


def next_scores(runner: Any, request_id: int, input_ids: torch.Tensor) -> np.ndarray:
    """Run token IDs in a complete model and score the word that follows them."""

    forward = getattr(runner, "forward_scores", None)
    if callable(forward):
        return forward(request_id, input_ids)
    return _project(runner, runner.forward_ids(request_id, input_ids), False)


def forward_frames(
    runner: Any,
    frames: tuple[Frame, ...],
    hidden_states: tuple[torch.Tensor, ...],
    *,
    token_mode: str,
    last: bool,
    dice: Mapping[int, WordDice],
) -> tuple[Any, ...]:
    """Run one frame or a physical batch. Each result has its output and its words.

    The last stage gives the likeliest words, those drawn with ``dice`` or, for a
    root that draws them itself, their scores.
    """

    ids = tuple(frame.request_id for frame in frames)
    if len({request_id in dice for request_id in ids}) > 1:
        raise ValueError("a physical batch cannot mix drawn and likeliest words")
    for_root = frames[0].frame_type == FrameType.SAMPLING_VERIFY
    scored = last and token_mode != "none" and (for_root or ids[0] in dice)
    forward_scores = getattr(runner, "forward_scores", None)
    if len(frames) > 1:
        batch_forward = getattr(runner, "forward_hidden_batch", None)
        if not callable(batch_forward):
            raise TypeError("runner advertised a physical batch key without a batch forward")
        results = tuple(
            batch_forward(ids, hidden_states, token_mode="none" if scored else token_mode)
        )
        if len(results) != len(frames):
            raise RuntimeError("physical batch returned the wrong number of results")
    elif scored and callable(forward_scores):
        scores = forward_scores(ids[0], hidden_states[0], all_rows=token_mode == "all")
        results = ((hidden_states[0], scores),)
    else:
        results = (
            runner.forward_hidden(
                ids[0], hidden_states[0], token_mode="none" if scored else token_mode
            ),
        )
    if not scored:
        return results
    chosen = []
    for request_id, (output, scores) in zip(ids, results, strict=True):
        if scores is None:
            scores = _project(runner, output, token_mode == "all")
        if not for_root:
            scores = dice[request_id].words(scores, runner.sequence_length(request_id))
            scores = scores if token_mode == "all" else scores[-1]
        chosen.append((output, scores))
    return tuple(chosen)
