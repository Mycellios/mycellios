"""Private CPU qualification for Muse Glimmer. No public model admission."""
import argparse
from dataclasses import dataclass, replace
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from .llama_cpp_view import plan_view
from .native_gguf import (
    GgufArray, GgufDocument, NativeGgufError, _select_stage_tensors, copy_from, parse_gguf, write_gguf,
)

MUSE_SHA256 = "ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91"
_PATTERN = "muse-glimmer.attention.sliding_window_pattern"


@dataclass(frozen=True)
class MuseRange:
    layer_start: int
    layer_end: int
    total_layers = 52

    def __post_init__(self):
        if (type(self.layer_start) is not int or type(self.layer_end) is not int
                or (self.layer_start, self.layer_end) not in ((0, 24), (24, 52))):
            raise NativeGgufError("invalid Muse layer range")


def plan_muse_view(source: GgufDocument, stage: MuseRange, destination: Path):
    if source.architecture != "muse-glimmer" or source.file_sha256 != MUSE_SHA256:
        raise NativeGgufError("unqualified Muse artifact")
    pattern = source.metadata_map().get(_PATTERN)
    if not isinstance(pattern, GgufArray) or pattern.element_type != 7 or len(pattern.values) != stage.total_layers:
        raise NativeGgufError("invalid Muse attention pattern")
    selected = _select_stage_tensors(source.tensors, architecture=source.architecture,
                                     layer_start=stage.layer_start, layer_end=stage.layer_end,
                                     total_layers=stage.total_layers)
    plan, metadata, view = plan_view(replace(source, tensors=selected), destination, layer_start=stage.layer_start,
                                     layer_end=stage.layer_end, total_layers=stage.total_layers)
    # The pinned loader requires independent input and output matrices. Only
    # the tail reads logits. Its real output matrix also fills the unused input.
    if not any(t.name == "output.weight" for t in plan):
        embedding = next(t for t in plan if t.name == "token_embd.weight")
        plan.append(replace(embedding, name="output.weight"))
    window = pattern.values[stage.layer_start:stage.layer_end]
    if not view.tail:
        window += window[-1:]  # extra block exposes the input residual
    metadata = [replace(e, value=GgufArray(7, window)) if e.key == _PATTERN else e for e in metadata]
    return plan, metadata, view


def build_muse_views(model: Path, destination: Path) -> None:
    """Publish the pair together only after both writes succeed."""
    source = parse_gguf(model)
    if destination.exists():
        raise FileExistsError(destination)
    with TemporaryDirectory(dir=destination.parent) as directory:
        pair = Path(directory) / "views"
        pair.mkdir()
        for stage, name in ((MuseRange(0, 24), "head.gguf"), (MuseRange(24, 52), "tail.gguf")):
            path = pair / name
            plan, metadata, _ = plan_muse_view(source, stage, path)
            write_gguf(path, metadata, plan, version=source.version, alignment=source.alignment,
                       copy=copy_from(source.path))
        os.rename(pair, destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    build_muse_views(args.model, args.destination)
