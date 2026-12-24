"""Guessed words that travel behind the pending one in a layer pipeline.

A word needs every stage, one after another, so a single request keeps one of
them busy while the others wait. The root can guess the next word and send it
before the pending one returns. Each guess goes alone in its wave, like any
other word, so the stages compute what they would have computed later, on any
backend, and need no new frame. A wrong guess is forgotten with TRUNCATE, and
the right word follows at once behind the useless ones.

The engine sends the words. This module makes the guesses, compares them with
the answers of the route and decides which ones are worth their time.
"""

from __future__ import annotations

from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
import math
import time
from typing import Any, Callable, NamedTuple, Sequence

from .llama_cpp_guess import Lookup
from .speculation import DraftProvider

MAX_LOOKAHEAD_TOKENS = 16


class Guess(NamedTuple):
    token: int
    chance: float  # of being right when the ones before it are
    by_model: bool


def _mean(old: float, new: float) -> float:
    return new if old == 0 else old + 0.2 * (new - old)


class ModelAhead:
    """A small model that guesses beside the scheduler, one word at a time.

    It works while the root computes its own stage or waits for the route. It
    reads only the end of a prompt: its guesses need the recent text, and the
    request already advances without them. Whoever made the provider closes it,
    since the route that replaces a failed one uses it too.
    """

    WINDOW = 256
    USUAL_CHANCE = 0.6

    def __init__(self, provider: DraftProvider) -> None:
        self.provider = provider
        self.chance = self.USUAL_CHANCE  # how often its guesses are right
        self.failed = False
        self._owner: int | None = None
        self._start = 0
        self._ticket = 0
        self._question: int | None = None  # how many words it was told
        self._answer: Future[int | None] | None = None
        self._pool = ThreadPoolExecutor(1, thread_name_prefix="lookahead-model")

    def ask(self, owner: int, words: Sequence[int], prompt_tokens: int) -> None:
        """Guess the word that follows. An earlier question is forgotten."""

        if owner != self._owner:
            self._owner, self._start = owner, max(0, prompt_tokens - self.WINDOW)
            self._question = None
        if self.failed or self._question == len(words):
            return
        room = int(getattr(self.provider, "context_tokens", 0) or 0)
        if room and len(words) - self._start >= room:
            self._start = len(words) - min(self.WINDOW, room // 2)
        self._ticket += 1
        self._question = len(words)
        self._answer = self._pool.submit(
            self._guess, self._ticket, owner, tuple(words[self._start:])
        )

    def _guess(self, ticket: int, owner: int, words: tuple[int, ...]) -> int | None:
        if ticket != self._ticket:
            return None  # the root already knows more
        for_request = getattr(self.provider, "draft_for_request", None)
        drafted = (
            for_request(owner, words, max_tokens=1)
            if callable(for_request)
            else self.provider.draft(words, max_tokens=1)
        )
        return int(drafted[0]) if drafted else None

    @property
    def busy(self) -> bool:
        return self._answer is not None and not self._answer.done()

    def answer(self) -> int | None:
        if self._answer is None or self.failed:
            return None
        try:
            return self._answer.result()
        except Exception:
            self.failed = True  # guesses are optional, the request goes on
            return None

    def learn(self, right: bool) -> None:
        self.chance += 0.05 * (right - self.chance)

    def refuted(self) -> None:
        self._ticket += 1
        self._question = self._answer = None

    def forget(self, owner: int) -> None:
        if owner != self._owner:
            return
        self.refuted()
        self._owner = None
        release = getattr(self.provider, "release_request", None)
        if callable(release):
            self._pool.submit(release, owner)

    def close(self) -> None:
        self.refuted()
        self._pool.shutdown(wait=True)


class WordsAhead:
    """The guesses of one request. Only the scheduler thread uses it."""

    def __init__(self, owner: int, prompt: Sequence[int]) -> None:
        self.owner = owner
        self.prompt_tokens = len(prompt)
        self.lookup = Lookup(prompt)  # it also holds every word known so far
        self.sent: deque[Guess] = deque()
        self.ready: Guess | None = None  # made but not sent
        self.pending_step = 0  # of the word that every guess on the route follows
        self.pending_alone = False  # whether nothing else was on the route
        self.answered_at = 0.0


class Lookahead:
    """Makes the guesses of an engine and decides when to send them.

    A guess costs nothing while the route works on the pending word. It only
    does harm if the root is still busy with it when an answer refutes it,
    because the right word then has to wait.
    """

    def __init__(self, most: int, model: DraftProvider | None = None) -> None:
        self.configured = most
        self.model = None if model is None else ModelAhead(model)
        self.route_seconds = 0.0  # from the start of a pending word to its answer
        self.alone_seconds = 0.0  # the same with nothing else on the route
        self.step_seconds = 0.0  # between the answers of two words that travel together
        self.root_seconds = 0.0  # the root's own work for a word
        self.sent = 0
        self.right = 0

    def begin(self, owner: int, prompt: Sequence[int]) -> WordsAhead:
        """The prompt has left the root, which is idle: the model can read it."""

        if self.model is not None:
            self.model.ask(owner, prompt, len(prompt))
        return WordsAhead(owner, prompt)

    # What the route answers -------------------------------------------------

    def pending(self, ahead: WordsAhead, step: int, *, alone: bool) -> None:
        """A certain word is about to be sent."""

        ahead.pending_step, ahead.pending_alone = step, alone
        self._consult(ahead)

    def answered(
        self, ahead: WordsAhead, word: int, *, step: int, started_at: float, arrived: float
    ) -> bool:
        """Learn the next word. True when it is already on the route."""

        if step == ahead.pending_step:
            self.route_seconds = _mean(self.route_seconds, arrived - started_at)
            if ahead.pending_alone:
                self.alone_seconds = _mean(self.alone_seconds, arrived - started_at)
        elif started_at < ahead.answered_at:
            self.step_seconds = _mean(self.step_seconds, arrived - ahead.answered_at)
        ahead.answered_at = arrived
        ahead.lookup.extend([word])
        travels = bool(ahead.sent)
        guess = ahead.sent.popleft() if travels else ahead.ready
        if guess is None:
            return False
        right = guess.token == word
        if guess.by_model and self.model is not None:
            self.model.learn(right)
        if not travels:
            ahead.ready = None
        elif right:
            self.right += 1
            return True
        if not right:
            ahead.sent.clear()
            ahead.ready = None
            if self.model is not None:
                self.model.refuted()
        return False

    # What to send -----------------------------------------------------------

    def _consult(self, ahead: WordsAhead) -> tuple[int, float] | None:
        """What followed the same words before, or a question to the model."""

        guessed = [guess.token for guess in ahead.sent]
        seen = ahead.lookup.after(guessed)
        model = self.model
        if model is not None and not model.failed and (seen is None or seen[1] < model.chance):
            model.ask(ahead.owner, [*ahead.lookup.tokens, *guessed], ahead.prompt_tokens)
            return None
        return seen

    def next(self, ahead: WordsAhead, answered: Callable[[], bool]) -> Guess | None:
        """The guess that follows those on the route.

        It waits for the model until the route answers, since that answer comes
        first and may refute the question.
        """

        if ahead.ready is None:
            seen = self._consult(ahead)
            if seen is not None:
                ahead.ready = Guess(*seen, by_model=False)
            elif self.model is not None:
                while self.model.busy:
                    if answered():
                        return None
                    time.sleep(0.0005)
                token = self.model.answer()
                if token is not None:
                    ahead.ready = Guess(token, self.model.chance, by_model=True)
        return ahead.ready

    def room(self, ahead: WordsAhead) -> bool:
        """Whether one more guess would keep a stage busy instead of queueing
        in front of the slowest one, with the right word behind it."""

        most = self.configured
        if self.alone_seconds and self.step_seconds:
            most = min(most, max(1, int(self.alone_seconds / self.step_seconds)))
        return len(ahead.sent) < most

    def pays(self, ahead: WordsAhead, guess: Guess, *, started_at: float, now: float) -> bool:
        """Whether to send it now or to wait for the next answer.

        ``started_at`` is when the oldest word that has not been answered left.
        """

        due = started_at + self.route_seconds
        if ahead.sent and ahead.answered_at:
            due = max(due, ahead.answered_at + self.step_seconds)
        wait = due - now
        late = self.root_seconds - wait
        if late <= 0:
            return True
        chances = [*(sent.chance for sent in ahead.sent), guess.chance]
        return math.prod(chances) * wait > (1 - chances[0]) * late

    def send(self, ahead: WordsAhead) -> int:
        """Take the ready guess, and think of the next one meanwhile."""

        guess = ahead.ready
        assert guess is not None
        ahead.ready = None
        ahead.sent.append(guess)
        self.sent += 1
        self._consult(ahead)
        return guess.token

    def worked(self, seconds: float) -> None:
        self.root_seconds = _mean(self.root_seconds, seconds)

    def forget(self, ahead: WordsAhead) -> None:
        if self.model is not None:
            self.model.forget(ahead.owner)

    def close(self) -> None:
        if self.model is not None:
            self.model.close()

    def stats(self) -> dict[str, Any]:
        return {
            "configured": True,
            "sent_guesses": self.sent,
            "right_guesses": self.right,
            "route_ms": round(self.route_seconds * 1e3, 3),
            "step_ms": round(self.step_seconds * 1e3, 3),
            "root_ms": round(self.root_seconds * 1e3, 3),
            "model_chance": None if self.model is None else round(self.model.chance, 3),
        }
