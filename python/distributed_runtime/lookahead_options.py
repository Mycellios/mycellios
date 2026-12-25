"""Server options of the guessed words, and the small model that makes them."""

from __future__ import annotations

import argparse
from typing import Any, Callable

from .draft_model import same_vocabulary
from .llama_cpp_draft import SealedDraftProvider
from .lookahead import MAX_LOOKAHEAD_TOKENS
from .native_gguf import identify_native_gguf_stage


def add_lookahead_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--lookahead-tokens",
        type=int,
        default=0,
        help=(
            "Guessed words that may travel at once behind a certain one, each alone "
            "in its wave; the certain words of other requests take their places. "
            "The answers do not change. One fewer than the stages is a good start, "
            "or more when they are far apart; zero disables it."
        ),
    )
    parser.add_argument(
        "--lookahead-gguf-package",
        help=(
            "Sealed complete package of a small model with the same tokens, which "
            "guesses in its own llama.cpp process. Without it only text that "
            "repeats is guessed."
        ),
    )
    parser.add_argument("--lookahead-gguf-package-id")
    parser.add_argument("--lookahead-threads", type=int, default=2)


def check_lookahead_arguments(args: argparse.Namespace, llama_cpp: Any) -> None:
    """Reject what cannot work before any model is loaded."""

    if not 0 <= args.lookahead_tokens <= MAX_LOOKAHEAD_TOKENS:
        raise ValueError(f"lookahead-tokens must be between 0 and {MAX_LOOKAHEAD_TOKENS}")
    if args.lookahead_tokens and args.speculation != "off":
        raise ValueError("lookahead-tokens cannot be combined with speculation")
    if (args.lookahead_gguf_package is None) != (args.lookahead_gguf_package_id is None):
        raise ValueError(
            "lookahead package path and package id must be supplied together"
        )
    if args.lookahead_gguf_package is not None and (
        not args.lookahead_tokens or llama_cpp is None
    ):
        raise ValueError(
            "a lookahead package requires lookahead-tokens and the llama-cpp executor"
        )
    if args.lookahead_threads < 1:
        raise ValueError("lookahead-threads must be positive")


def load_lookahead_model(
    args: argparse.Namespace,
    llama_cpp: Any,
    *,
    tokenizer: Any,
    vocabulary_size: int,
    load_tokenizer: Callable[[str, Any], Any],
) -> SealedDraftProvider:
    """Start the small model that guesses, if its tokens mean the same text."""

    from .llama_cpp_stage_runner import MAX_EXECUTOR_SEQUENCES

    package = identify_native_gguf_stage(
        args.lookahead_gguf_package,
        expected_package_id=args.lookahead_gguf_package_id,
    )
    repo = package.model_source.removeprefix("hf://")
    if not same_vocabulary(tokenizer, load_tokenizer(repo, package)):
        raise ValueError("the lookahead package uses other tokens than the model")
    provider = SealedDraftProvider(
        args.lookahead_gguf_package,
        args.lookahead_gguf_package_id,
        threads=args.lookahead_threads,
        llama_cpp=llama_cpp,
        max_requests=min(args.max_active_sequences, MAX_EXECUTOR_SEQUENCES),
    )
    if provider.vocabulary_size > vocabulary_size:
        provider.close()
        raise ValueError("the lookahead package has more tokens than the model")
    return provider
