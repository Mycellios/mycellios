"""Guesses of the next tokens, for a team or a single node to verify.

A source proposes tokens and says how likely each one is to be right. The
target then decides how many are worth its time (``TeamMember.worth``), so a
source that is usually wrong costs nothing but its own work. A wrong guess
never changes the answer: every token is the greedy choice of the target.
"""

from __future__ import annotations

import time
from typing import Iterator, NamedTuple, Sequence


class Guess(NamedTuple):
    tokens: list[int]
    chances: list[float]  # of each token, when all the previous ones are right


class Lookup:
    """Repeat what followed the last time the same tokens appeared.

    Looking up is nearly free, so every token that arrives is evidence of how
    often it is right, by the length of the match, even while nobody uses it.
    """

    SHORTEST, LONGEST = 2, 8
    PLACES = 64  # how many earlier places it compares, from the latest one
    MEMORY = 0.95  # weight of the past in each new observation

    def __init__(self, prompt: Sequence[int]) -> None:
        self.tokens: list[int] = []
        self._last: dict[tuple[int, int], int] = {}  # where each pair of tokens last ended
        self._before: list[int] = []  # where the pair that ends in each token had ended before
        self._match = (0, 0)  # length and continuation of the current match
        # Two imaginary trials per length: longer matches are right more often.
        self._right = [2.0 - 2.0 / max(1, length) for length in range(self.LONGEST + 1)]
        self._tried = [2.0] * (self.LONGEST + 1)
        self.extend(prompt)

    def extend(self, tokens: Sequence[int]) -> None:
        for token in tokens:
            length, place = self._match
            if length:
                self._right[length] = self.MEMORY * self._right[length] + (self.tokens[place] == token)
                self._tried[length] = self.MEMORY * self._tried[length] + 1
            self.tokens.append(token)
            pair = tuple(self.tokens[-2:])
            before = self._last.get(pair, 0)
            self._before.append(before)
            self._last[pair] = len(self.tokens)
            self._match = self._longest(self.tokens, before)

    def _longest(self, text: Sequence[int], place: int) -> tuple[int, int]:
        """The longest end of ``text`` that also ends at ``place`` or before."""

        best = (0, 0)
        for _ in range(self.PLACES):
            if not place or best[0] == self.LONGEST:
                break
            length, most = self.SHORTEST, min(self.LONGEST, place, len(text))
            while length < most and self.tokens[place - length - 1] == text[-length - 1]:
                length += 1
            if length > best[0]:
                best = (length, place)
            place = self._before[place - 1]
        return best

    def _chance(self, length: int) -> float:
        return self._right[length] / self._tried[length]

    def propose(self, limit: int) -> Guess:
        length, place = self._match
        tokens = self.tokens[place:place + limit] if length else []
        return Guess(tokens, [self._chance(min(length + index, self.LONGEST)) for index in range(len(tokens))])

    def after(self, ahead: Sequence[int]) -> tuple[int, float] | None:
        """The token that should follow if ``ahead`` came next, and its chance."""

        if not ahead:
            length, place = self._match
        else:
            text = [*self.tokens[-self.LONGEST:], *ahead]
            length, place = self._longest(text, self._last.get(tuple(text[-2:]), 0))
        if not length:
            return None
        known = len(self.tokens)
        return (self.tokens[place] if place < known else ahead[place - known]), self._chance(length)


class SmallModel:
    """The guesses of a small model with the same vocabulary.

    It reads only the last ``window`` tokens of a prompt. Its guesses need the
    recent text, and reading everything would delay the first token.
    """

    USUAL_RATE = 0.6

    def __init__(self, drafter, *, window: int = 256) -> None:
        self.drafter, self.window = drafter, window  # a ``LlamaCppDraftProvider``
        self.rate = self.USUAL_RATE  # how often its first guess is right
        self.seconds = 0.0  # what one guess takes
        self.begin([0])
        for _ in range(3):  # the first one loads the weights, the others tell the time
            self.propose(1)

    def begin(self, prompt: Sequence[int]) -> None:
        self.drafter.reset()
        self.tokens = list(prompt[-self.window:])
        self._first: int | None = None
        self._ready = False  # whether it has read the prompt

    def extend(self, tokens: Sequence[int]) -> None:
        if self._first is None:
            self.rate += 0.02 * (self.USUAL_RATE - self.rate)  # hard passages end
        else:
            self.rate += 0.05 * ((self._first == tokens[0]) - self.rate)
            self._first = None
        self.tokens += tokens

    def propose(self, limit: int) -> Guess:
        limit = self.drafter.available_draft_tokens(self.tokens, limit)
        if not limit:
            return Guess([], [])
        started = time.perf_counter()
        tokens = list(self.drafter.draft(self.tokens, limit))
        if self._ready:
            elapsed = (time.perf_counter() - started) / limit
            self.seconds += (elapsed - self.seconds) * (0.2 if self.seconds else 1.0)
        self._first, self._ready = tokens[0], True
        return Guess(tokens, [self.rate] * len(tokens))


def generate(
    target, request_id: int, prompt: Sequence[int], first: int, limit: int, *, stops: Sequence[int] = (),
    most: int = 0, small: SmallModel | None = None,
) -> Iterator[tuple[list[int], int]]:
    """Greedy decoding after ``read``. ``first`` is the token that follows the prompt.

    Yields the new tokens of each wave and how many guesses it verified. At
    most ``most`` guesses go in a wave, and none when they do not pay.
    """

    lookup, token, made = Lookup([*prompt, first]), first, 1
    if small:
        small.begin([*prompt, first])
    try:
        while made < limit and token not in stops:
            room = min(most, limit - made - 1)
            guess = lookup.propose(room)
            if small and room and (not guess.tokens or guess.chances[0] < small.rate):
                wanted = target.worth([small.rate] * room, small.seconds)
                guess = small.propose(wanted) if wanted else Guess([], [])
            wave = [token, *guess.tokens[:target.worth(guess.chances)]]
            new = target.verify(request_id, wave).tolist()
            for index, token in enumerate(new):
                if token in stops:
                    del new[index + 1:]
                    break
            made += len(new)
            lookup.extend(new)
            if small:
                small.extend(new)
            yield new, len(wave) - 1
    finally:
        if small:
            small.drafter.reset()
