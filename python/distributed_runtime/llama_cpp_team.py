"""Several nodes that hold the same model work on one request.

A layer pipeline lets a model run that no node could hold. It does not make
one request faster, because its nodes take turns. When every node can hold the
model there is something better to divide than the model: the tokens.

A token only attends to itself and to earlier tokens. Different nodes can
therefore compute different tokens at the same time: a node needs the key and
value rows of the earlier tokens, and only when it reaches each block. The
known tokens are cut into waves. In a wave every member computes a run of
consecutive tokens and sends the rows of each block as soon as they exist.

* ``read`` takes a prompt. Nobody waits at the end of a wave: a member starts
  its next run at once and picks up the rows it still misses block by block,
  long after they were sent. The network delay is paid once per prompt, not
  per wave, block or token. The rows that arrive also tell the leader how far
  each member has got, and it divides the next wave accordingly.
* ``verify`` takes the guesses of a speculative decoder. On a CPU two tokens
  cost almost twice as much as one, so a node gains little by checking guesses
  alone. A team checks one guess per member in the time of one token. A wrong
  guess costs the leader nothing: it knows the right token when its own run
  ends, goes on, and the helper abandons what it was doing. ``worth`` tells
  how many guesses pay for themselves.

What any member has read before is not computed again. A prompt begins with
the rows that the leader remembers. If a helper remembers more, it sends them,
which takes much less than computing them. See ``llama_cpp_memory``.

One member leads. It ends with the complete cache and generates alone, at its
full speed, whatever cannot be divided. It never depends on the others: when
a helper fails, stalls or is not worth its traffic, the leader keeps its own
rows and goes on alone. It waits for missing rows no longer than it would take
to compute them, and gives a slow helper another chance once that wait is a
small part of the time since.

A prompt gives the same bits as on the leader alone, whatever the shares and
the threads, on machines that run the same kernels: it is divided in whole
tiles of the attention kernel. Guesses give the same tokens except for the
rounding of a tie, as any speculation on this build does: a token computed
alone and one computed in a run take different attention paths once the cache
passes 256 positions.

The llama.cpp graph is not modified. An evaluation callback stops it after
each block has written its rows, which are contiguous in the cache. Cells for
the tokens of other members are allocated by a decode that the same callback
abandons before any arithmetic.

This is a private experiment over a trusted channel. It admits no public
work. The rows of a prompt reveal its content to the helpers.
"""

from __future__ import annotations

import contextlib
import ctypes as C
import math
import os
import re
import struct
import time
from typing import NamedTuple, Sequence

import numpy as np

try:
    from . import llama_cpp_link as links, llama_cpp_memory as memory, llama_cpp_runtime as runtime
except ImportError:  # run by path, in a process without the package
    import llama_cpp_link as links
    import llama_cpp_memory as memory
    import llama_cpp_runtime as runtime

# The attention kernel of the pinned CPU build works on tiles of 64 tokens.
# Runs of whole tiles give the same bits however they are grouped.
UNIT = 64
# From 8 rows on, the matrix kernels of the build change: other rounding and,
# with some weights, more time per token. Less than a unit gives the same bits
# in one run or in several, if none of them is short.
SHORT_RUN = 7
# Tokens computed by the leader alone that the helpers may lack.
LAG = 16
# A helper that lacks more gets the rows of this many tokens at a time.
PORTION = 256
# A helper that made the leader wait in vain rests this many times as long.
REST = 10

_CACHE_NODE = re.compile(rb"^cache_([kv])_l([0-9]+) \(view\)")
_IDLE, _LEARN, _COMPUTE, _RESERVE = range(4)


# --- Dividing the work --------------------------------------------------------


def divide_prompt(
    units: int, speeds: Sequence[float], capacity: int, left: Sequence[float], tail: float = 0.0,
) -> list[int]:
    """Whole units for each member in the next wave.

    ``left`` is what each member has yet to compute of its last run. Nobody
    should run out of work: everyone gets what keeps it busy, at least, while
    the fastest member fills its batch. The end of a prompt is cut into one or
    two waves that go unit by unit to whoever finishes first, knowing that the
    leader still has the ``tail`` to compute. The leader always takes part.
    """

    seconds = capacity / max(speeds)
    sizes = [max(0, min(capacity, math.ceil(seconds * speed - busy - 1e-6))) for speed, busy in zip(speeds, left)]
    sizes[0] = max(1, sizes[0])
    full = sum(sizes)
    if units >= 2 * full:
        return sizes
    if units > full:
        units, tail = (units + 1) // 2, 0.0
    sizes = [1] + [0] * (len(speeds) - 1)
    for _ in range(units - 1):
        free = [rank for rank, size in enumerate(sizes) if size < capacity]
        sizes[min(free, key=lambda rank: (left[rank] + sizes[rank] + 1 + (0 if rank else tail)) / speeds[rank])] += 1
    return sizes


def divide_end(
    count: int, speeds: Sequence[float], extras: Sequence[float], busy: Sequence[float], delay: float,
) -> list[int]:
    """Tokens for each member of the end of a prompt, which is less than a unit.

    A run costs as much as ``extras`` more tokens. ``busy`` are the seconds
    that a member still needs for its last run, and ``delay`` what the network
    adds to the others. The leader always takes part, alone if that is faster.
    """

    def end(rank: int, size: int) -> float:
        return busy[rank] + (size + extras[rank]) / speeds[rank] + (delay if rank else 0.0)

    def last(sizes: Sequence[int]) -> float:  # the leader needs the rows of everybody
        return max(*busy, *(end(rank, size) for rank, size in enumerate(sizes) if size))

    long, best = SHORT_RUN + 1, [count] + [0] * (len(speeds) - 1)
    helpers = sorted(range(1, len(speeds)), key=lambda rank: end(rank, long))
    for members in range(2, min(len(speeds), count // long) + 1):
        ranks = [0, *helpers[:members - 1]]
        sizes = [long * (rank in ranks) for rank in range(len(speeds))]
        for _ in range(count - sum(sizes)):
            sizes[min(ranks, key=lambda rank: end(rank, sizes[rank]))] += 1
        best = min(best, sizes, key=last)
    return best


def divide_guesses(count: int, costs: Sequence[Sequence[float]], delay: float) -> list[int]:
    """Tokens of a short wave for each member, one by one to whoever ends first.

    ``costs[rank][n]`` are the seconds that a member needs for ``n + 1``
    tokens, and ``delay`` what the network adds to the others.
    """

    sizes = [1] + [0] * (len(costs) - 1)
    for _ in range(count - 1):
        free = [rank for rank, size in enumerate(sizes) if size < len(costs[rank])]
        sizes[min(free, key=lambda rank: costs[rank][sizes[rank]] + (delay if rank else 0.0))] += 1
    return sizes


def expected_rate(
    chances: Sequence[float], costs: Sequence[Sequence[float]], delay: float, seconds: float = 0.0,
) -> float:
    """Tokens per second of a wave that verifies guesses with these chances.

    Each chance supposes that the previous guesses are right. A member is only
    waited for in that case, so a wave with a wrong guess ends early.
    """

    reach = [1.0]
    for chance in chances:
        reach.append(reach[-1] * chance)
    ends = expected = 0.0
    at = 0
    for rank, size in enumerate(divide_guesses(len(reach), costs, delay)):
        if size:
            end = costs[rank][size - 1] + (delay if rank else 0.0)
            expected += reach[at] * max(0.0, end - ends)
            ends, at = max(ends, end), at + size
    return sum(reach) / (expected + len(chances) * seconds)


def accepted(wave: Sequence[int], following: Sequence[int]) -> int:
    """How many tokens of ``wave`` stand, given the greedy token after the first ones."""

    count = 1
    while count < len(wave) and count <= len(following) and wave[count] == following[count - 1]:
        count += 1
    return count


# --- The cache of a running graph ---------------------------------------------


class _Rows(NamedTuple):
    """The cache of one block: base address and bytes per token."""

    address: int
    stride: int


class CacheTap:
    """Call ``visit`` after each block has written its rows to the cache."""

    def __init__(self, library, visit) -> None:
        self.visit = visit
        self.callback = runtime.EvalCallback(self._evaluate)  # must outlive the context
        self.failure: BaseException | None = None
        self.mode = _IDLE
        self.keys: dict[int, _Rows] = {}
        self.values: dict[int, _Rows] = {}
        self.expected = (0, 0)  # first cell and number of cells of this run
        name = library._base.ggml_op_name
        name.argtypes, name.restype = [C.c_int], C.c_char_p
        self._set_rows = next(op for op in range(200) if name(op) == b"SET_ROWS")

    def _evaluate(self, address: int, ask: bool, _data: int) -> bool:
        if self.mode == _IDLE:
            return not ask
        try:
            if self.failure is not None:
                return False
            if self.mode == _RESERVE:
                return ask  # one node runs, then the graph is abandoned
            node = runtime.GgmlTensor.from_address(address)
            if node.op != self._set_rows:
                return not ask
            match = _CACHE_NODE.match(node.name)
            if match is None:
                return not ask
            block = int(match[2])
            if self.mode == _LEARN:
                (self.keys if match[1] == b"k" else self.values)[block] = _Rows(node.data, node.nb[1])
                return not ask
            if ask:
                return match[1] == b"v"  # written after the keys, before attention
            self._check_cells(node)
            self.visit(block)
            return True
        except BaseException as error:  # ctypes cannot raise through ggml
            self.failure = error
            return False

    def _check_cells(self, node) -> None:
        """One sequence fills the cache in order, so a cell is a position."""

        first, count = self.expected
        index = runtime.GgmlTensor.from_address(node.src[1])
        cells = np.ctypeslib.as_array(C.cast(index.data, C.POINTER(C.c_int64)), shape=(count,))
        if cells[0] != first or cells[-1] != first + count - 1:
            raise links.LinkError("the cache is not laid out in token order")

    def decode(self, api, context, batch) -> int:
        self.failure = None
        status = int(api.llama_decode(context, batch))
        if isinstance(self.failure, links.Obsolete):
            raise self.failure
        if self.failure is not None:
            raise links.LinkError(f"wave failed: {self.failure}") from self.failure
        return status


# --- One member -----------------------------------------------------------------

_HELLO = struct.Struct(f"<4s5q2d{SHORT_RUN}d")
# Positions that the helper keeps, start of the wave, what to do, request and tokens of each member.
_PLAN = struct.Struct(f"<4I{links.MAX_MEMBERS}I")
_READ, _END, _VERIFY, _OPEN, _RECALL, _CLOSE = range(6)
_COUNT = struct.Struct("<I")  # units of a prompt that a helper remembers
_SECONDS = struct.Struct("<d")  # what a run has taken so far, before its rows and its result
_SETUP_SECONDS = 300.0  # loading a large model from disk


class _Run:
    """What another member computes in a wave, or remembers. Its rows arrive block by block."""

    def __init__(self, rank: int, wave: int, first: int, count: int, *, recalled: bool = False) -> None:
        self.rank, self.wave, self.first, self.count = rank, wave, first, count
        self.recalled = recalled
        self.blocks = 0  # already stored here


class TeamMember:
    """One of several nodes that hold the same model.

    Rank zero leads: it receives the request, calls the methods below and may
    use ``stage`` directly to generate. The others run ``follow``. Without a
    group it is a leader without helpers. If it has no memory either, nothing
    watches its graph.
    """

    def __init__(
        self, library, model: str | os.PathLike[str], group: links.Group | None = None, *, threads: int,
        context_tokens: int = 4096, batch_tokens: int = 128, memory_bytes: int = 0,
    ) -> None:
        if batch_tokens < UNIT or batch_tokens % UNIT or context_tokens <= 2 * UNIT:
            raise ValueError("a team member computes whole units")
        self.group = group
        self.rank, members = (group.rank, group.members) if group else (0, 1)
        self.batch_tokens = batch_tokens
        self.memory = memory.RowMemory(memory_bytes)
        self.tap = CacheTap(library, self._visit) if group or memory_bytes else None
        self.stage = runtime.LlamaCppStage(library, model, runtime.LlamaCppStageOptions(
            threads=threads, context_tokens=context_tokens, batch_tokens=batch_tokens, compact_cpu=True,
        ), tap=self.tap)
        self.helpers = list(range(1, members))
        self.current = self.request = 0  # the request of the caller, and its number for the helpers
        self.names: list[bytes] = []  # of the whole units of its prompt
        self.scope = b""
        self.held = [0] * members  # positions that each member has
        self.ends = [0] * members  # and will have after this wave
        self.wave = 0
        self.spans: list[tuple[int, int]] = []  # first position and tokens of each member
        self.early: list[_Run] = []  # runs before the one of this member, needed to compute it
        self.late: list[_Run] = []  # runs after the last one of this member, needed for the next
        self.seconds = self.waited = self.delay = self.began = 0.0
        # What the leader is willing to wait, in all and still. A helper waits for the next plan.
        self.allowance = self.patience = math.inf
        self.dismissed: str | None = None  # why the leader last went on alone
        self.alone_until = 0.0  # when the helpers may take part again
        try:
            if self.tap:
                self._find_cache()
            speed, extra, costs = self._measure()
            self.speeds, self.extras, self.costs = [speed], [extra], [costs]
            if group:
                self._meet(os.path.getsize(model))
            self.usual = [list(row) for row in self.costs]
        except BaseException:
            self.stage.close()
            raise

    def _find_cache(self) -> None:
        self.stage.begin(-1)
        self.tap.mode = _LEARN
        self.stage.forward_tokens(-1, [0], logits_rows="last")
        self.tap.mode = _IDLE
        self.stage.end(-1)
        self.blocks = self.stage.layer_count
        if not sorted(self.tap.keys) == sorted(self.tap.values) == list(range(self.blocks)):
            raise links.LinkError("the cache of this model is not known to teams")

    def _measure(self) -> tuple[float, float, list[float]]:
        """Tokens per second of a long run, tokens that a shorter one costs besides, and seconds of each short one."""

        stage = self.stage
        stage.begin(-1)
        stage.forward_tokens(-1, [0], logits_rows="last")

        def fastest(count: int, rows: str) -> float:
            seconds = []
            for _ in range(2):
                stage.truncate(-1, 1)
                started = time.perf_counter()
                stage.forward_tokens(-1, [0] * count, logits_rows=rows)
                seconds.append(max(time.perf_counter() - started, 1e-6))
            return min(seconds)

        costs = [fastest(count, "all") for count in range(1, SHORT_RUN + 1)]
        for index in reversed(range(SHORT_RUN - 1)):
            costs[index] = min(costs[index], costs[index + 1])  # fewer tokens never cost more
        speed = UNIT / fastest(UNIT, "none")
        extra = max(0.0, fastest(SHORT_RUN + 1, "none") * speed - SHORT_RUN - 1)
        stage.end(-1)
        return speed, extra, costs

    def _meet(self, size: int) -> None:
        stage, row = self.stage, self.tap.keys[0].stride + self.tap.values[0].stride
        hello = _HELLO.pack(b"MCT2", size, self.blocks, stage.hidden_size, stage.vocabulary_size, row,
                            self.speeds[0], self.extras[0], *self.costs[0])
        others = [rank for rank in range(self.group.members) if rank != self.rank]
        for rank in others:
            self.group.send(rank, 0, hello)
        members = [_HELLO.unpack(self.group.receive(rank, 0, _HELLO.size, timeout=_SETUP_SECONDS)
                                 if rank in others else hello) for rank in range(self.group.members)]
        if any(member[:6] != members[0][:6] for member in members):
            raise links.LinkError("the members loaded different models")
        self.speeds = [member[6] for member in members]
        self.extras = [member[7] for member in members]
        self.costs = [list(member[8:]) for member in members]

    # Leader --------------------------------------------------------------------

    def begin(self, request_id: int, scope: bytes = b"") -> None:
        """Start a request. It only finds what the same scope has read."""

        if self.stage._sequences:
            raise links.LinkError("a team serves one request at a time")
        self.stage.begin(request_id)
        self.current, self.request = request_id, (self.request + 1) & 0xFFFFFFFF
        self.names, self.scope, self.held = [], scope, [0] * len(self.held)
        self.late, self.dismissed, self.alone_until = [], None, 0.0

    def end(self, request_id: int) -> None:
        if self.names:
            self._keep(request_id)
        self.stage.end(request_id)
        self.held = [0] * len(self.held)
        with contextlib.suppress(links.LinkError):  # the next request will notice
            self._tell(_OPEN)  # nothing: the helpers keep what they have while nobody waits for them

    def _gather(self) -> bool:
        """Count on the helpers again after a rest. A team only works complete."""

        if (not self.group or self.helpers or None in self.group.links[1:]
                or time.perf_counter() < self.alone_until):
            return False
        self.helpers = list(range(1, self.group.members))
        return True

    def _tell(self, kind: int, sizes: Sequence[int] = (), body: bytes = b"") -> None:
        """Ask all the helpers for the same, in a wave of its own."""

        if self.helpers:  # they count the waves too
            self.wave += 1
        for rank in self.helpers:
            self._plan(rank, kind, 0, sizes, body)

    def _plan(self, rank: int, kind: int, start: int, sizes: Sequence[int] = (), body: bytes = b"") -> None:
        padded = (*sizes, *(0,) * (links.MAX_MEMBERS - len(sizes)))
        self.group.send(rank, self.wave, _PLAN.pack(self.held[rank], start, kind, self.request, *padded), body)

    def truncate(self, request_id: int, token_count: int) -> None:
        """Forget later tokens. The others hear about it with the next plan."""

        if token_count < len(self.names) * UNIT:
            # Other tokens may follow, so nobody may use the names of the rest.
            del self.names[token_count // UNIT:]
            self.request = (self.request + 1) & 0xFFFFFFFF
        self._shorten(request_id, token_count)

    def _shorten(self, request_id: int, token_count: int) -> None:
        self.stage.truncate(request_id, token_count)
        self.held = [min(held, token_count) for held in self.held]

    def _behind(self) -> int:
        """Positions of the leader that some helper lacks."""

        return self.stage.sequence_length(self.current) - min(self.held[1:])

    def read(self, request_id: int, tokens: Sequence[int]) -> np.ndarray:
        """Append a prompt and return the logits after its last token."""

        tokens = np.asarray(tokens, np.int32).reshape(-1)
        if not tokens.size:
            raise ValueError("at least one token is required")
        base = self.stage.sequence_length(request_id)
        started, waves = time.perf_counter(), 0  # of the team in this prompt
        first = 0 if base else self._open(request_id, tokens)
        while True:
            at = self.stage.sequence_length(request_id) - base
            left = len(tokens) - at
            if self._gather() or self.helpers and self._behind() > PORTION:
                started, first, waves = time.perf_counter(), at, 0
            try:
                if left <= UNIT:
                    return self._finish(request_id, tokens[at:])
                if waves > 2 and self.helpers and at - first < self.speeds[0] * (time.perf_counter() - started):
                    raise links.LinkError("the helpers cost more than they contribute")
                units, capacity = (left - 1) // UNIT, self.batch_tokens // UNIT
                if self.helpers and self._behind() <= PORTION:
                    rest = left - units * UNIT  # the leader computes it alone, unless it can be divided
                    sizes = divide_prompt(units, self.speeds, capacity, self._left(),
                                          0.0 if 2 * SHORT_RUN + 2 <= rest < UNIT else rest / UNIT)
                else:
                    sizes = [min(units, capacity)]
                    if self.helpers and not self.group.pending:
                        sizes += [0] * len(self.helpers)  # they catch up meanwhile
                count = sum(sizes) * UNIT
                self._lead(request_id, tokens[at:at + count], [size * UNIT for size in sizes], "none")
                self._reserve(request_id, base + at + count)
                waves += 1
            except links.LinkError as error:
                self._go_alone(request_id, error)

    def _finish(self, request_id: int, tokens: np.ndarray) -> np.ndarray:
        """Compute the end of a prompt, a unit at most, and return its last logits."""

        sizes = [len(tokens)]
        if len(tokens) < UNIT and self._together():
            busy = [units * UNIT / speed for units, speed in zip(self._left(), self.speeds)]
            sizes = divide_end(len(tokens), self.speeds, self.extras, busy, self.delay)
        if not any(sizes[1:]):
            return self._lead(request_id, tokens, sizes[:1], "last").logits[0]
        self._lead(request_id, tokens, sizes, "last")
        for run in self.late:
            result = self._collect(request_id, run)[1]
        logits = np.frombuffer(result, np.float32)
        if len(logits) != self.stage.vocabulary_size:
            raise links.LinkError("a member is out of step")
        return logits

    def _open(self, request_id: int, tokens: np.ndarray) -> int:
        """Begin a prompt with what is remembered of it. Returns the part of the leader."""

        if self.tap is None:
            return 0
        self.names = memory.names(tokens[:-1], UNIT, self.scope)
        if not self.names:
            return 0
        known = self.memory.known(self.names)
        self._gather()
        try:
            self._tell(_OPEN, body=b"".join(self.names))
        except links.LinkError as error:
            self._go_alone(request_id, error)
        self._restore(request_id, known)
        try:
            if self.helpers:
                self._recall(request_id, known)
        except links.LinkError as error:
            self._go_alone(request_id, error)
        return known * UNIT

    def _recall(self, request_id: int, known: int) -> None:
        """Get the rows that a helper remembers and the leader does not."""

        self.allowance = self.patience = 0.5 + 0.1 * (len(self.names) - known) * UNIT / self.speeds[0]
        counts = [known] + [
            _COUNT.unpack(self.group.receive(rank, self.wave, _COUNT.size, timeout=self.patience))[0]
            for rank in self.helpers]
        if max(counts) > len(self.names):
            raise links.LinkError("a member is out of step")
        self.held = [count * UNIT for count in counts]
        if max(counts) > known:
            self._tell(_RECALL, self.held)
            self._share(request_id, self.held)
            self.held = [max(self.held)] * len(self.held)

    def _left(self) -> list[float]:
        """Units that each member has yet to compute of its last run, as its rows tell.

        They also tell its present speed, long before the run ends.
        """

        left = [0.0] * self.group.members
        self.group.pump()
        for run in self.late:
            arrived = [data for wave, data in self.group.links[run.rank].arrived if wave == run.wave]
            done = min(run.blocks + len(arrived), self.blocks)
            if arrived and not run.recalled:
                self._clock(run.rank, run.count, _SECONDS.unpack_from(arrived[-1])[0] * self.blocks / done)
            left[run.rank] = run.count / UNIT * (1 - done / self.blocks)
        return left

    def worth(self, chances: Sequence[float], seconds: float = 0.0) -> int:
        """How many guesses to verify so that most tokens per second come out.

        ``chances`` holds, for each guess, how likely it is right when all the
        previous ones are. ``seconds`` is what making one more guess costs.
        """

        costs = self._costs()
        rates = [expected_rate(chances[:count], costs, self.delay, seconds)
                 for count in range(min(len(chances), SHORT_RUN * len(costs) - 1) + 1)]
        return rates.index(max(rates))

    def verify(self, request_id: int, tokens: Sequence[int]) -> np.ndarray:
        """Append a known token and the guesses after it that prove right.

        Returns the greedy token after each one. Only the last one is new.
        """

        tokens = np.asarray(tokens, np.int32).reshape(-1)
        if not tokens.size:
            raise ValueError("at least one token is required")
        start = self.stage.sequence_length(request_id)
        try:
            following = self._verify_wave(request_id, start, tokens)
        except links.LinkError as error:
            self._go_alone(request_id, error)
            self.truncate(request_id, start)
            following = self._greedy(self._compute(request_id, tokens[:SHORT_RUN], "all"))
        count = min(accepted(tokens, following), len(following))
        self.truncate(request_id, start + count)
        return following[:count]

    def _verify_wave(self, request_id: int, start: int, tokens: np.ndarray) -> np.ndarray:
        if self.helpers:
            self.group.pump()
        costs = self._costs()
        for rank in self.helpers:
            # A bad moment must not rule a member out for good.
            self.costs[rank] = [cost + 0.05 * (usual - cost) for cost, usual in zip(self.costs[rank], self.usual[rank])]
        if len(costs) == 1 and self._ready():
            # The helpers get the rows that they lack in a wave that waits for nobody.
            tokens = tokens[:SHORT_RUN]
            sizes = [len(tokens)] + [0] * len(self.helpers)
        else:
            tokens = tokens[:SHORT_RUN * len(costs)]
            sizes = divide_guesses(len(tokens), costs, self.delay)
            if sizes[0] == len(tokens):
                self.delay *= 0.98
                return self._greedy(self._compute(request_id, tokens, "all"))  # not worth a message
        started = time.perf_counter()
        following = self._greedy(self._lead(request_id, tokens, sizes, "all"))
        slowest, runs, self.late = self.seconds, self.late, []
        for run in runs:
            if accepted(tokens, following) <= len(following):
                break  # a wrong guess: nobody waits for what follows it
            seconds, ids = self._collect(request_id, run)
            slowest, following = max(slowest, seconds), np.concatenate((following, np.frombuffer(ids, np.int32)))
            self.delay += 0.5 * (max(0.0, time.perf_counter() - started - slowest) - self.delay)
        return following

    def _collect(self, request_id: int, run: _Run) -> tuple[float, bytes]:
        """Wait for all the rows of a run and what its member says at the end."""

        self.late = [run]
        self._be_patient()
        self._reserve(request_id, run.first + run.count)
        self._fill(run, self.blocks)
        result = self._report(run)
        self.late = []
        return result

    def _ready(self) -> bool:
        """Whether the helpers can receive something now."""

        self._gather()
        return bool(self.helpers) and not self.group.pending

    def _together(self) -> bool:
        """Whether the helpers can compute something short now."""

        return self._ready() and self._behind() < LAG

    def _costs(self) -> list[list[float]]:
        """What each member needs for short runs, of those that can take part now."""

        return self.costs if self._together() else self.costs[:1]

    def close(self) -> None:
        if self.group and self.rank == 0:
            self.wave, self.held = self.wave + 1, [0] * self.group.members
            for rank in range(1, self.group.members):
                with contextlib.suppress(links.LinkError):  # gone already
                    self._plan(rank, _CLOSE, 0)
        self.stage.close()

    def _lead(self, request_id: int, tokens: np.ndarray, sizes: Sequence[int], rows: str):
        """Tell the helpers what to do in this wave and do the leader's part."""

        if self.tap is None:
            return self._compute(request_id, tokens, rows)
        start = self.stage.sequence_length(request_id)
        end = start + len(tokens)
        self.spans = [(start + sum(sizes[:rank]), size) for rank, size in enumerate(sizes)]
        self._be_patient()
        if len(sizes) == 1:
            return self._run(request_id, tokens, rows)
        self.wave += 1
        if any(sizes[1:]):
            self.ends = [end] * len(sizes)
            for rank in self.helpers:
                first, count = self.spans[rank]
                self._plan(rank, dict(none=_READ, last=_END, all=_VERIFY)[rows], start, sizes,
                           tokens[first - start:first - start + count].tobytes())
            rows = "none" if rows == "last" else rows  # the last token is not here
        else:  # they only get rows, and not too many at once
            self.ends = [min(end, held + PORTION) for held in self.held]
            for rank in self.helpers:
                self._plan(rank, _READ, self.ends[rank])
        output = self._run(request_id, tokens[:sizes[0]], rows)
        self.held = self.ends
        return output

    def _be_patient(self) -> None:
        """Wait for the missing rows about as long as computing them would take.

        A helper that is gone is noticed at once. This bounds what a silent
        one costs. The margin is for a moment of load during a short run.
        """

        self.allowance = self.patience = 0.5 + sum(
            self.costs[0][run.count - 1] if run.count <= SHORT_RUN else run.count / self.speeds[0]
            for run in self.late)

    def _go_alone(self, request_id: int, error: BaseException) -> None:
        """Go on without helpers, from the rows that are certainly here."""

        if not self.helpers:
            raise error
        self.dismissed = str(error)
        self._shorten(request_id, self._certain(request_id))
        self.helpers, self.late = [], []
        self.alone_until = time.perf_counter() + REST * self.allowance

    # Helpers -------------------------------------------------------------------

    def follow(self) -> None:
        """Do what the leader plans until it closes."""

        group, stage, rank = self.group, self.stage, self.rank
        stage.begin(0)
        interrupted = False
        while True:
            message = group.receive(0, self.wave + 1)
            self.wave += 1
            held, start, kind, request, *sizes = _PLAN.unpack_from(message)
            sizes = sizes[:group.members]
            if kind == _CLOSE:
                return
            if kind == _OPEN:
                self._keep(0)
                self.early, self.late, interrupted = [], [], False
                stage.truncate(0, 0)
                self.request, names = request, message[_PLAN.size:]
                self.names = [names[at:at + memory.NAME_BYTES] for at in range(0, len(names), memory.NAME_BYTES)]
                known = self.memory.known(self.names)
                group.send(0, self.wave, _COUNT.pack(known))
                self._restore(0, known)
                continue
            if request != self.request:  # its prompt was not announced
                self.request, self.names = request, []
            tokens = np.frombuffer(message, np.int32, offset=_PLAN.size)
            if len(tokens) != (0 if kind == _RECALL else sizes[rank]) or kind != _RECALL and held > start:
                raise links.LinkError("invalid wave plan")
            try:
                if kind == _RECALL:
                    self._share(0, sizes)
                    continue
                if interrupted or held != stage.sequence_length(0):
                    if interrupted and held > stage.sequence_length(0):
                        continue  # it counted on a run that a later plan forgets
                    # Not a continuation: get the rows that still count, forget the rest.
                    for run in (*self.late, *self.early):
                        if run.first < held:
                            self._fill(run, self.blocks)
                    self.early, self.late, interrupted = [], [], False
                    stage.truncate(0, held)
                self.spans = [(start + sum(sizes[:other]), size) for other, size in enumerate(sizes)]
                # The leader also sends what it computed alone since the last wave.
                self.spans[0] = (held, start - held + sizes[0])
                last = kind == _END and not any(sizes[rank + 1:])
                output = self._run(0, tokens, "all" if kind == _VERIFY else "last" if last else "none")
            except links.Obsolete:
                # The run of the leader may stand. Its rows came before its new plan.
                with contextlib.suppress(links.Obsolete):
                    for run in self.early[:1]:
                        self._fill(run, self.blocks)
                interrupted = True
                continue
            if len(tokens):
                result = self._greedy(output) if kind == _VERIFY else output.logits[0] if last else tokens[:0]
                group.send(0, self.wave, _SECONDS.pack(self.seconds), result.tobytes())
            self._reserve(0, sum(self.spans[-1]))

    def _forgotten(self, first: int) -> bool:
        """Whether a later plan of the leader forgets what starts at this position."""

        wave = self.wave
        for later, message in self.group.links[0].arrived:
            if later > wave:  # the plan of a wave comes before its rows
                wave = later
                if _PLAN.unpack_from(message)[0] <= first:
                    return True
        return False

    # Everybody -----------------------------------------------------------------

    def _certain(self, request_id: int) -> int:
        """Positions from the first one whose rows are all here."""

        return min([self.stage.sequence_length(request_id)]
                   + [run.first for run in (*self.early, *self.late) if run.blocks < self.blocks])

    def _places(self, unit: int) -> list[tuple[int, int]]:
        """Address and size of the rows of a unit, for each block."""

        return [(rows.address + unit * UNIT * rows.stride, UNIT * rows.stride)
                for block in range(self.blocks) for rows in (self.tap.keys[block], self.tap.values[block])]

    def _keep(self, request_id: int) -> None:
        """Remember the prompt, as far as it is here."""

        self.memory.keep(self.names[:self._certain(request_id) // UNIT], self._places)
        self.names = []

    def _restore(self, request_id: int, units: int) -> None:
        """Begin the cache with what this member remembers."""

        self._reserve(request_id, units * UNIT)
        self.memory.load(self.names[:units], self._places)

    def _share(self, request_id: int, counts: Sequence[int]) -> None:
        """A wave where nobody computes: who remembers most sends to each one what it lacks."""

        total, have, fewest = max(counts), counts[self.rank], min(counts)
        source = counts.index(total)
        if self.rank != source:
            self.late = [_Run(source, self.wave, have, total - have, recalled=True)] if have < total else []
            self._reserve(request_id, total)
            return
        self.began = time.perf_counter() - self.waited
        for block in range(self.blocks):
            for rank, count in enumerate(counts):
                if count < total:
                    self._send_rows(rank, block, count, total)
            self.group.drain(stop=lambda: self._forgotten(fewest))
        self.group.send(0, self.wave, _SECONDS.pack(self._elapsed()))

    def _send_rows(self, rank: int, block: int, first: int, end: int) -> None:
        self.group.send(rank, self.wave, _SECONDS.pack(self._elapsed()), *(
            C.string_at(rows.address + first * rows.stride, (end - first) * rows.stride)
            for rows in (self.tap.keys[block], self.tap.values[block])))

    @staticmethod
    def _greedy(output) -> np.ndarray:
        return output.logits.argmax(axis=1).astype(np.int32)

    def _compute(self, request_id: int, tokens: np.ndarray, rows: str):
        """Run the graph and see how long this member needs, waiting apart."""

        self.began = time.perf_counter() - self.waited
        output = self.stage.forward_tokens(request_id, tokens, logits_rows=rows)
        self.seconds = self._elapsed()
        if self.rank == 0:
            self._clock(0, len(tokens), self.seconds)
        return output

    def _elapsed(self) -> float:
        """Seconds that the present run has computed."""

        return max(time.perf_counter() - self.waited - self.began, 1e-6)

    def _run(self, request_id: int, tokens: np.ndarray, rows: str):
        """Compute this member's run of the wave, or only take the rows of the others."""

        first, count = self.spans[self.rank]
        runs = [_Run(rank, self.wave, *span) for rank, span in enumerate(self.spans) if rank != self.rank and span[1]]
        self.early = [run for run in runs if run.rank < self.rank]
        self._reserve(request_id, first)
        output = None
        if count:
            self.tap.expected, self.tap.mode = (first, count), _COMPUTE
            try:
                output = self._compute(request_id, tokens, rows)
            finally:
                self.tap.mode = _IDLE
        else:
            for run in (*self.late, *self.early):
                self._fill(run, self.blocks)
        self.late = [run for run in runs if run.rank > self.rank]
        return output

    def _reserve(self, request_id: int, end: int) -> None:
        """Allocate cells up to ``end`` for tokens that others compute."""

        stage = self.stage
        if end <= stage.sequence_length(request_id):
            return
        self.tap.mode = _RESERVE
        try:
            while (missing := end - stage.sequence_length(request_id)) > 0:
                stage.forward_tokens(request_id, [0] * min(missing, self.batch_tokens), logits_rows="none")
        finally:
            self.tap.mode = _IDLE

    def _visit(self, block: int) -> None:
        """This run has just written its rows of ``block``."""

        group, rank = self.group, self.rank
        first, count = self.spans[rank]
        for run in self.late:
            # Who comes before this member also sends it rows of this wave, after all of these.
            self._fill(run, self.blocks if run.rank < rank else block + 1)
            if rank == 0 and run.blocks == self.blocks:
                self._report(run)
        if len(self.spans) > 1:
            for other in range(group.members):
                if rank and other != rank:
                    self._send_rows(other, block, first, first + count)
                elif other != rank:
                    self._send_rows(other, block, self.held[other], min(first + count, self.ends[other]))
            for run in self.early:
                self._fill(run, block + 1)
        if self.helpers:
            group.pump()
        if rank and self._forgotten(first):
            raise links.Obsolete("the leader went on without this run")

    def _fill(self, run: _Run, blocks: int) -> None:
        """Store the rows of another member for the first ``blocks`` blocks."""

        while run.blocks < blocks:
            keys, values = self.tap.keys[run.blocks], self.tap.values[run.blocks]
            at = _SECONDS.size
            data = self._wait(run, at + run.count * (keys.stride + values.stride))
            for rows in (keys, values):
                size = run.count * rows.stride
                C.memmove(rows.address + run.first * rows.stride, data[at:at + size], size)
                at += size
            seconds, sent = _SECONDS.unpack_from(data)[0], run.blocks
            run.blocks += 1
            if (run.recalled and sent and not self.rank
                    and seconds / sent * self.blocks > 0.5 + run.count / self.speeds[0]):
                raise links.LinkError("the rows take longer to arrive than to compute")

    def _report(self, run: _Run) -> tuple[float, bytes]:
        """The seconds that a helper needed, and the tokens that it chose or its last logits."""

        report = self._wait(run)
        seconds = _SECONDS.unpack_from(report)[0]
        if not run.recalled:
            self._clock(run.rank, run.count, seconds)
        return seconds, report[_SECONDS.size:]

    def _wait(self, run: _Run, size: int | None = None) -> bytes:
        started, stop = time.perf_counter(), None
        if self.rank:
            def stop() -> bool:  # its owner may have abandoned it
                return self._forgotten(run.first)
        data = self.group.receive(run.rank, run.wave, size, timeout=self.patience, stop=stop)
        elapsed = time.perf_counter() - started
        self.waited += elapsed
        self.patience -= elapsed
        return data

    def _clock(self, rank: int, count: int, seconds: float) -> None:
        """Follow the speed that each member really has at this moment.

        A single token and a run grow at different rates with the cache, so
        each kind has its own correction. The other kind slowly returns to
        its first measurement.
        """

        if count >= UNIT:
            self.speeds[rank] += 0.7 * (count / seconds - self.speeds[rank])
        elif count <= SHORT_RUN:
            costs, usual = self.costs[rank], self.usual[rank]
            change = 1 + 0.5 * (seconds / costs[count - 1] - 1)
            for index, cost in enumerate(costs):
                same_kind = (index == 0) == (count == 1)
                costs[index] = cost * change if same_kind else cost + 0.05 * (usual[index] - cost)
