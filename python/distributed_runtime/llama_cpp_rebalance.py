"""Choose the next private two-stage GGUF split to benchmark.

Single-sequence decoding visits both stages serially. A change is only
worth trying if the slower side stays slower across recent observations.
The caller supplies memory-admissible cuts for this exact model and pair.
A suggestion is not a placement, a live migration or a throughput claim.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from math import isfinite
from statistics import mean, median


@dataclass(frozen=True)
class SplitTrial:
    cut: int
    head_seconds_per_layer: float
    tail_seconds_per_layer: float
    estimated_saving_seconds_per_step: float


def suggest_decode_split(
    *,
    layers: int,
    current_cut: int,
    allowed_cuts: Sequence[int],
    stage_seconds: Sequence[tuple[float, float]],
    confirmation: Sequence[tuple[float, float]],
    max_move: int,
    min_saving_fraction: float = 0.02,
    fixed_seconds: tuple[float, float] = (0.0, 0.0),
) -> SplitTrial:
    """Compare per-layer costs after subtracting measured fixed work.

    Supply matched decode steps, excluding prompt, draft and network time.
    Two separate runs must agree across all three windows per run. Both
    typical and mean savings must clear the noise floor in each run.
    Zero fixed costs assume all stage work scales with layers. Rebenchmark
    after each bounded move because costs need not scale linearly.
    """
    if type(layers) is not int or layers < 2 or type(max_move) is not int or max_move < 1:
        raise ValueError("invalid layer count or move limit")
    if type(current_cut) is not int or current_cut not in allowed_cuts or any(
        type(cut) is not int or not 0 < cut < layers for cut in allowed_cuts
    ):
        raise ValueError("invalid or unavailable cut")
    if not 0 <= min_saving_fraction < 1:
        raise ValueError("invalid minimum saving")
    left, right = fixed_seconds
    if not all(isfinite(x) and x >= 0 for x in (left, right)):
        raise ValueError("invalid fixed costs")
    head, tail = [], []
    slopes = []
    windows = []
    for run in (stage_seconds, confirmation):
        n = len(run)
        if n < 9:
            raise ValueError("at least nine matched steps per run required")
        differences, totals = [], []
        for a, b in run:
            if not (isfinite(a) and isfinite(b) and a > left and b > right):
                raise ValueError("invalid stage measurement")
            head.append((a - left) / current_cut)
            tail.append((b - right) / (layers - current_cut))
            differences.append(tail[-1] - head[-1])
            totals.append(a + b)
        windows.extend(median(differences[i * n // 3:(i + 1) * n // 3]) for i in range(3))
        slopes.extend([(stat(differences), stat(totals)) for stat in (mean, median)])

    best, saving = current_cut, 0.0
    for cut in allowed_cuts:
        move = cut - current_cut
        if abs(move) > max_move or any(move * slope <= 0 for slope in windows):
            continue
        if all(move * slope > min_saving_fraction * total for slope, total in slopes):
            estimate = min(move * slope for slope, _ in slopes)
            if estimate > saving:
                best, saving = cut, estimate
    return SplitTrial(best, median(head), median(tail), saving)
