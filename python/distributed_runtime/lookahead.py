"""Guessed words that travel behind the certain ones in a layer pipeline.

A word needs every stage, one after another, so each request keeps one of them
busy while the others wait. The root can guess the next words and send them
before the pending ones return. Each guess goes alone in its wave, like any
other word, so the stages compute what they would have computed later, on any
backend, and need no new frame. A wrong guess is forgotten with TRUNCATE, and
the right word follows at once behind the useless ones.

The engine sends the words. This module makes the guesses, compares them with
the answers of the route and decides which ones are worth their time.
"""

from __future__ import annotations

from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
from itertools import accumulate
import math
from operator import mul
import time
from typing import TYPE_CHECKING, Any, Callable, Collection, NamedTuple, Sequence

from .llama_cpp_guess import Lookup
from .speculation import DraftProvider

if TYPE_CHECKING:
    from .engine import GenerationInput

MAX_LOOKAHEAD_TOKENS = 16


class Guess(NamedTuple):
    token: int
    chance: float  # of being right when the ones before it are
    by_model: bool


def _mean(old: float, new: float) -> float:
    return new if old == 0 else old + 0.2 * (new - old)


class _Followed:
    """A request that the small model follows."""

    def __init__(self, start: int, chance: float) -> None:
        self.start = start  # the first word that the model reads
        self.chance = chance  # how often its guesses are right here
        self.ticket = 0
        self.answer: Future[int | None] | None = None


class ModelAhead:
    """A small model that guesses beside the scheduler, one word at a time.

    It works while the root computes its own stage or waits for the route. It
    reads only the end of a prompt: its guesses need the recent text, and the
    request already advances without them. It answers in the order of the
    questions and follows as many requests as its provider can keep apart; the
    others have the guesses of text that repeats. Whoever made the provider
    closes it, since the route that replaces a failed one uses it too.
    """

    WINDOW = 256
    USUAL_CHANCE = 0.6

    def __init__(self, provider: DraftProvider) -> None:
        self.provider = provider
        self.chance = self.USUAL_CHANCE  # what to expect of a new request
        self.failed = False
        self.most = max(1, int(getattr(provider, "max_requests", 1)))
        self._followed: dict[int, _Followed] = {}
        self._pool = ThreadPoolExecutor(1, thread_name_prefix="lookahead-model")

    def can_follow(self, owner: int) -> bool:
        return not self.failed and (
            owner in self._followed or len(self._followed) < self.most
        )

    def ask(self, owner: int, words: Sequence[int]) -> None:
        """Guess the word that follows. An earlier question is forgotten."""

        if not self.can_follow(owner):
            return
        each = self._followed.get(owner)
        if each is None:
            each = _Followed(max(0, len(words) - self.WINDOW), self.chance)
            self._followed[owner] = each
        room = int(getattr(self.provider, "context_tokens", 0) or 0)
        if room and len(words) - each.start >= room:
            each.start = len(words) - min(self.WINDOW, room // 2)
        each.ticket += 1
        each.answer = self._pool.submit(
            self._guess, each, each.ticket, owner, tuple(words[each.start:])
        )

    def _guess(
        self, each: _Followed, ticket: int, owner: int, words: tuple[int, ...]
    ) -> int | None:
        if ticket != each.ticket:
            return None  # the root already knows more
        for_request = getattr(self.provider, "draft_for_request", None)
        drafted = (
            for_request(owner, words, max_tokens=1)
            if callable(for_request)
            else self.provider.draft(words, max_tokens=1)
        )
        return int(drafted[0]) if drafted else None

    def chance_in(self, owner: int) -> float:
        each = self._followed.get(owner)
        return self.chance if each is None else each.chance

    def busy(self, owner: int) -> bool:
        each = self._followed.get(owner)
        return each is not None and each.answer is not None and not each.answer.done()

    def take(self, owner: int) -> Guess | None:
        """The answer to the last question, once."""

        each = self._followed.get(owner)
        if each is None or each.answer is None or not each.answer.done():
            return None
        answer, each.answer = each.answer, None
        try:
            word = answer.result()
        except Exception:
            self.failed = True  # guesses are optional, the request goes on
            return None
        return None if word is None else Guess(word, each.chance, by_model=True)

    def learn(self, owner: int, right: bool) -> None:
        self.chance += 0.05 * (right - self.chance)
        each = self._followed.get(owner)
        if each is not None:
            each.chance += 0.05 * (right - each.chance)

    def refuted(self, owner: int) -> None:
        each = self._followed.get(owner)
        if each is not None:
            each.ticket += 1
            each.answer = None

    def forget(self, owner: int) -> None:
        if owner not in self._followed:
            return
        self.refuted(owner)
        del self._followed[owner]
        release = getattr(self.provider, "release_request", None)
        if callable(release):
            self._pool.submit(release, owner)

    def close(self) -> None:
        for owner in self._followed:
            self.refuted(owner)
        self._pool.shutdown(wait=True)


class WordsAhead:
    """The guesses of one request. Only the scheduler thread uses it."""

    def __init__(
        self, owner: int, prompt: Sequence[int], most_words: int, ends: Collection[int] = ()
    ) -> None:
        self.owner = owner
        self.prompt_tokens = len(prompt)
        self.most_words = most_words  # of the answer
        self.ends = frozenset(ends)  # words that end it, which nobody guesses
        self.lookup = Lookup(prompt)  # it also holds every word known so far
        self.sent: deque[Guess] = deque()
        self.ready: Guess | None = None  # made but not sent
        self.pending_step = 0  # of the word that every guess on the route follows
        self.pending_alone = False  # whether nothing else was on the route
        self.answered_at = 0.0

    @property
    def open(self) -> bool:
        """Whether the answer still has a place behind the words on the route."""

        known = len(self.lookup.tokens) - self.prompt_tokens
        return known + len(self.sent) + 1 < self.most_words

    @property
    def sendable(self) -> bool:
        return self.ready is not None and self.ready.token not in self.ends

    @property
    def reach(self) -> float:
        """How likely it is that every guess on the route is right."""

        return math.prod(guess.chance for guess in self.sent)

    @property
    def useful(self) -> float:
        """How many of its words on the route count on average."""

        return sum(accumulate((guess.chance for guess in self.sent), mul, initial=1.0))


class Waiting(NamedTuple):
    """A request with a word on the route."""

    ahead: WordsAhead
    first_left: float  # when its oldest word without an answer left the root
    last_left: float  # the same for its newest one


class Lookahead:
    """Makes the guesses of an engine and decides when to send them.

    A guess costs nothing while a stage would be idle. It does harm when a
    certain word has to wait for it, in the root or in the slowest stage. So
    the guesses of all the requests share what their certain words leave free,
    and the one that may save more time goes first.
    """

    def __init__(self, most: int, model: DraftProvider | None = None) -> None:
        self.configured = most
        self.model = None if model is None else ModelAhead(model)
        self.route_seconds = 0.0  # from the start of a pending word to its answer
        self.alone_seconds = 0.0  # the same with nothing else on the route
        self.step_seconds = 0.0  # what the slowest stage takes for a word
        self.root_seconds = 0.0  # the root's own work for a word
        self.sent = 0
        self.right = 0
        self._latest = (0.0, 0.0)  # when the last answered word left and came back
        self._route: deque[WordsAhead] = deque()  # whose is each word on it, in order

    def begin(self, owner: int, request: GenerationInput) -> WordsAhead:
        """The prompt has left the root, which is idle: the model can read it."""

        prompt = request.input_ids.reshape(-1).tolist()
        if self.model is not None and self._fits(self.model.chance):
            self.model.ask(owner, prompt)
        return WordsAhead(owner, prompt, request.max_new_tokens, request.eos_token_ids)

    # What the route answers -------------------------------------------------

    def pending(self, ahead: WordsAhead, step: int, *, alone: bool) -> None:
        """A certain word is about to be sent."""

        ahead.pending_step, ahead.pending_alone = step, alone
        self._leaves(ahead)

    def answered(
        self, ahead: WordsAhead, word: int, *, step: int, started_at: float, arrived: float
    ) -> bool:
        """Learn the next word. True when it is already on the route."""

        if step == ahead.pending_step:
            self.route_seconds = _mean(self.route_seconds, arrived - started_at)
            if ahead.pending_alone:
                self.alone_seconds = _mean(self.alone_seconds, arrived - started_at)
        # Two words that left the root one right after the other come back as
        # far apart as the slowest stage keeps them.
        left, came = self._latest
        if 0.5 * self.root_seconds < started_at - left < 1.5 * self.root_seconds:
            self.step_seconds = _mean(self.step_seconds, arrived - came)
        self._latest = started_at, arrived
        ahead.answered_at = arrived
        ahead.lookup.extend([word])
        travels = bool(ahead.sent)
        guess = ahead.sent.popleft() if travels else ahead.ready
        right = guess is not None and guess.token == word
        if guess is not None and guess.by_model and self.model is not None:
            self.model.learn(ahead.owner, right)
        if travels and right:
            self._route.remove(ahead)
            self.right += 1
            return True
        self._start_over(ahead)
        return False

    def _start_over(self, ahead: WordsAhead) -> None:
        """No word of a request that is on the route is worth anything now."""

        self._route = deque(each for each in self._route if each is not ahead)
        ahead.sent.clear()
        ahead.ready = None
        if self.model is not None:
            self.model.refuted(ahead.owner)

    # What to send -----------------------------------------------------------

    def _fits(self, chance: float) -> bool:
        """Whether the route finishes more words that count with one more that
        counts with this chance.

        No word waits while they are fewer than the turns of the slowest stage
        that a trip lasts. Beyond them, each one delays all the others.
        """

        words = len(self._route)
        if words < 2:
            return True  # or nothing would measure the stages again
        if words > self.configured or not self.alone_seconds or not self.step_seconds:
            return words <= self.configured
        turns = self.alone_seconds / self.step_seconds
        useful = sum(ahead.useful for ahead in set(self._route))
        return (useful + chance) * min(1, turns / (words + 1)) > useful * min(1, turns / words)

    def _leaves(self, ahead: WordsAhead) -> None:
        """A word leaves the root. Its next one is thought meanwhile if there is
        a place for it, or if the next answer may leave one."""

        self._route.append(ahead)
        if self.model is not None:
            self.model.refuted(ahead.owner)  # it thought of an earlier word
        if self._route[0].sent or self._fits(self._chance(ahead)):
            if not self._find(ahead):
                self._ask(ahead)

    def _find(self, ahead: WordsAhead) -> bool:
        """Whether the next guess of a request is ready."""

        if ahead.ready is None:
            seen = ahead.lookup.after([guess.token for guess in ahead.sent])
            if seen is not None and seen[1] >= self._model_chance(ahead):
                ahead.ready = Guess(*seen, by_model=False)
            elif self.model is not None:
                ahead.ready = self.model.take(ahead.owner)
        return ahead.ready is not None

    def _model_chance(self, ahead: WordsAhead) -> float:
        model = self.model
        if model is None or not model.can_follow(ahead.owner):
            return 0.0
        return model.chance_in(ahead.owner)

    def _chance(self, ahead: WordsAhead) -> float:
        """How likely it is that the next guess of a request counts."""

        ready = ahead.ready
        return ahead.reach * (self._model_chance(ahead) if ready is None else ready.chance)

    def _ask(self, ahead: WordsAhead) -> None:
        if self.model is not None:
            guessed = (guess.token for guess in ahead.sent)
            self.model.ask(ahead.owner, [*ahead.lookup.tokens, *guessed])

    def _thinks(self, ahead: WordsAhead) -> bool:
        return self.model is not None and self.model.busy(ahead.owner)

    def choose(
        self, waiting: Sequence[Waiting], answered: Callable[[], bool]
    ) -> WordsAhead | None:
        """The request whose next guess is worth sending now, if there is one.

        Without any guess it waits for the small model until the route answers,
        since that answer comes first and may refute the question.
        """

        waiting = [each for each in waiting if each.ahead.open]
        for each in waiting:
            self._find(each.ahead)
        fit = [each for each in waiting if self._fits(self._chance(each.ahead))]
        asked = False
        while not (ready := [
            each for each in fit if self._find(each.ahead) and each.ahead.sendable
        ]):
            thought = [each.ahead for each in fit if self._thinks(each.ahead)]
            if not thought:
                silent = [each for each in fit if each.ahead.ready is None]
                if asked or not silent:
                    return None
                self._ask(max(silent, key=self._saves).ahead)
                asked = True
            while thought and all(map(self._thinks, thought)):
                if answered():
                    return None
                time.sleep(0.0005)
        best = max(ready, key=self._saves).ahead
        return best if self.pays(best, waiting, time.perf_counter()) else None

    def _saves(self, each: Waiting) -> float:
        """The time that the next guess of a request may save.

        It is a complete trip right behind the word that it follows, and
        nothing when the answer to that word arrives.
        """

        due = each.last_left + self.route_seconds
        return self._chance(each.ahead) * (due - time.perf_counter())

    def pays(self, ahead: WordsAhead, waiting: Sequence[Waiting], now: float) -> bool:
        """Whether to send the ready guess of a request now or after the next
        answer of the route.

        The root is busy with the guess for a while. An answer that arrives
        then has to wait, unless the word that follows it already travels.
        """

        loss, next_turn = 0.0, math.inf
        for each, first_left, _ in waiting:
            due = first_left + self.route_seconds
            if each.sent and each.answered_at:
                due = max(due, each.answered_at + self.step_seconds)
            first = each.sent[0] if each.sent else each.ready if each is ahead else None
            stops = 1.0 if first is None else 1 - first.chance  # it needs the root
            loss += stops * max(0.0, now + self.root_seconds - due)
            next_turn = min(next_turn, due if each is ahead else due + stops * self.root_seconds)
        return loss == 0 or self._chance(ahead) * (next_turn - now) > loss

    def send(self, ahead: WordsAhead) -> int:
        """Take the ready guess, and think of the next one meanwhile."""

        guess = ahead.ready
        assert guess is not None
        ahead.ready = None
        ahead.sent.append(guess)
        self.sent += 1
        self._leaves(ahead)
        return guess.token

    def worked(self, seconds: float) -> None:
        self.root_seconds = _mean(self.root_seconds, seconds)

    def forget(self, ahead: WordsAhead) -> None:
        self._start_over(ahead)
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
