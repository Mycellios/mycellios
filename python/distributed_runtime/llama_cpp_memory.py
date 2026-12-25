"""What a node has already read, kept by content.

Conversations with an agent begin with the same thousands of tokens: its
instructions and its tools. The key and value rows of a token depend only on
the model and on the tokens up to it. A node that has read a beginning once
can therefore copy its rows instead of computing them, and so can any other
node that asks for them.

The unit is a run of whole tiles of the attention kernel, so a copied unit has
the same bits as a computed one. Its name is a digest of its tokens and of
everything before it. Names begin with a scope, for example an account: a
scope neither finds what another one has read nor learns that it exists.

Rows reveal the text that they come from. They stay in memory, under a limit,
and are never written to disk.
"""

from __future__ import annotations

from collections import OrderedDict
import ctypes as C
from hashlib import blake2b
from itertools import takewhile
from typing import Callable, Sequence

import numpy as np

NAME_BYTES = 32

# Address and size of each piece of a unit in the cache of a model.
Places = Callable[[int], Sequence[tuple[int, int]]]


def names(tokens: np.ndarray, unit: int, scope: bytes = b"") -> list[bytes]:
    """The name of each whole unit of a text."""

    name, result = blake2b(scope, digest_size=NAME_BYTES).digest(), []
    for first in range(0, len(tokens) - unit + 1, unit):
        name = blake2b(name + tokens[first:first + unit].tobytes(), digest_size=NAME_BYTES).digest()
        result.append(name)
    return result


class RowMemory:
    """Units of rows, from the one used longest ago to the last one used."""

    def __init__(self, limit_bytes: int = 0) -> None:
        self.limit = limit_bytes
        self.size = 0
        self._units: OrderedDict[bytes, np.ndarray] = OrderedDict()

    def known(self, names: Sequence[bytes]) -> int:
        """How many units of a text are here, from its beginning."""

        return sum(1 for _ in takewhile(self._units.__contains__, names))

    def load(self, names: Sequence[bytes], places: Places) -> None:
        """Copy these units to the cache."""

        for index, name in enumerate(names):
            at = self._units[name].ctypes.data
            for address, size in places(index):
                C.memmove(address, at, size)
                at += size
        self._use(names)

    def keep(self, names: Sequence[bytes], places: Places) -> None:
        """Copy from the cache the units that are missing here, while they fit."""

        self._use(names)
        ours = set(names)
        for index, name in enumerate(names):
            if name in self._units:
                continue
            pieces = places(index)
            needed = sum(size for _, size in pieces)
            while self.size + needed > self.limit:
                if not self._units or next(iter(self._units)) in ours:
                    self._use(names)
                    return
                self.size -= self._units.popitem(last=False)[1].nbytes
            rows = self._units[name] = np.empty(needed, np.uint8)
            self.size += needed
            at = rows.ctypes.data
            for address, size in pieces:
                C.memmove(at, address, size)
                at += size
        self._use(names)

    def clear(self) -> None:
        self._units.clear()
        self.size = 0

    def _use(self, names: Sequence[bytes]) -> None:
        """A unit is useless without the previous ones, so those stay longer."""

        for name in reversed(names):
            if name in self._units:
                self._units.move_to_end(name)
