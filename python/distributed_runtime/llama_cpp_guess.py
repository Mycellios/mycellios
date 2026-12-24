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
    MEMORY = 0.95  # weight of the past in each new observation

    def __init__(self, prompt: Sequence[int]) -> None:
        self.tokens: list[int] = []
        self._after: dict[tuple[int, ...], int] = {}  # where each short sequence last ended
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
            end, self._match = len(self.tokens), (0, 0)
            for length in range(self.SHORTEST, min(self.LONGEST, end) + 1):
                key = tuple(self.tokens[end - length:])
                if key in self._after:
                    self._match = (length, self._after[key])
                self._after[key] = end

    def propose(self, limit: int) -> Guess:
        length, place = self._match
        tokens = self.tokens[place:place + limit] if length else []
        lengths = [min(length + index, self.LONGEST) for index in range(len(tokens))]
        return Guess(tokens, [self._right[length] / self._tried[length] for length in lengths])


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
