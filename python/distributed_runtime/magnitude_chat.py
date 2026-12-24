"""Opt-in, authenticated loopback text chat over paired LFM2 stages."""

from __future__ import annotations

import argparse
from dataclasses import replace
import hashlib
import os
from pathlib import Path
import re
import secrets

from aiohttp import web
from tokenizers import Tokenizer
from transformers import PreTrainedTokenizerFast

from .engine import DistributedPipelineEngine
from .device import resolve_torch_execution_device
from .magnitude_lfm2 import MAX_CONTEXT, lfm2_manifest
from .magnitude_route import Peer, _read, select_route
from .recovery import RecoveringPipelineEngine
from .server import DistributedMycelliosServer, error_response


MODEL = "mycellios-magnitude-split-lfm2.5-1.2b"
SOURCE = "hf://LiquidAI/LFM2.5-1.2B-Instruct"
# Same LiquidAI revision as the sealed Instruct stages. Parse only the
# verified bytes, without dynamic tokenizer code or unverified templates.
TOKENIZER = "df1d8d5ec5d091b460562ffd545e4a5e91d17d4a0db7ebe733be34ed374377bd"
TEMPLATE = "ba551d58630afa3190b1be3602e28301f3d2e9bbac978dfc49d6d825171648b6"


def _verified(path: Path, digest: str) -> str:
    with path.open("rb") as stream:
        content = stream.read(6 * 1024 * 1024)
    if hashlib.sha256(content).hexdigest() != digest:
        raise ValueError(f"unexpected {path.name} for the selected LFM2 model")
    return content.decode("utf-8")


def load_chat_tokenizer(directory: Path, *, tokenizer_hash=TOKENIZER, template_hash=TEMPLATE):
    backend = Tokenizer.from_str(_verified(directory / "tokenizer.json", tokenizer_hash))
    template = _verified(directory / "chat_template.jinja", template_hash)
    tokenizer = PreTrainedTokenizerFast(
        tokenizer_object=backend, bos_token="<|startoftext|>", eos_token="<|im_end|>",
        chat_template=template, model_max_length=MAX_CONTEXT,
    )
    if tokenizer.bos_token_id != 1 or tokenizer.eos_token_id != 7:
        raise ValueError("unexpected LFM2 chat tokens")
    return tokenizer


def _text(message):
    if not isinstance(message, dict) or set(message) != {"role", "content"}:
        raise ValueError("expected a text message")
    content = message["content"]
    # Pi sends user text as content parts, even on a text-only connection.
    if isinstance(content, list) and content and all(
        isinstance(part, dict) and set(part) == {"type", "text"}
        and part["type"] == "text" and isinstance(part["text"], str) for part in content
    ):
        content = "".join(part["text"] for part in content)
    if not isinstance(content, str) or "<|" in content:
        raise ValueError("expected plain text without model control markers")
    return {"role": message["role"], "content": content}


class SplitChat(DistributedMycelliosServer):
    def _prepare_request(self, body, header_session_id=None, header_common_messages=None):
        if not isinstance(body, dict) or not isinstance(body.get("messages"), list):
            raise ValueError("expected chat messages")
        payload = dict(body)
        if payload.pop("store", False) is not False or payload.pop("tools", []) != []:
            raise ValueError("only stateless text chat is supported")
        if "stream_options" in payload:
            options = payload.pop("stream_options")
            if (payload.get("stream") is not True or not isinstance(options, dict)
                    or set(options) != {"include_usage"} or options["include_usage"] is not True):
                raise ValueError("unsupported streaming options")
        payload["messages"] = [_text(message) for message in payload["messages"]]
        if "user" in payload or header_session_id is not None:
            raise ValueError("session retention is disabled")
        pending, stream = super()._prepare_request(payload)
        if getattr(self.engine, "greedy_only", False) and (pending.temperature or pending.top_p != 1):
            raise ValueError("this model supports greedy decoding only")
        if pending.prompt_tokens + pending.max_new_tokens > MAX_CONTEXT:
            raise ValueError("prompt plus output exceeds the 2048 token stage limit")
        return pending, stream


def _validate_key(key: str) -> None:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{32,128}", key):
        raise ValueError("set MYCELLIOS_MAGNITUDE_CHAT_KEY to a fresh random URL-safe key")


def chat_app(engine, tokenizer, key: str, *, model=MODEL) -> web.Application:
    _validate_key(key)
    server = SplitChat(
        engine, tokenizer, public_model_name=model, max_batch_size=1, batch_window_ms=0, max_output_tokens=256,
    )
    busy = False

    @web.middleware
    async def authorize(request, handler):
        nonlocal busy
        if "Origin" in request.headers or not secrets.compare_digest(
            request.headers.get("Authorization", "").encode(), f"Bearer {key}".encode()
        ):
            raise web.HTTPUnauthorized()
        if request.method != "POST":
            return await handler(request)
        if busy:
            return error_response("split stage busy", "overloaded", 429)
        busy = True
        try:
            return await handler(request)
        finally:
            busy = False

    app = web.Application(client_max_size=64 * 1024, middlewares=[authorize])
    app.router.add_get("/v1/models", server.models)
    app.router.add_post("/v1/chat/completions", server.chat_completions)
    app.on_startup.append(server._on_startup)
    app.on_cleanup.append(server._on_cleanup)
    return app


def paired_tails(directory: Path, root_host: str, tail_id: str):
    """The private operator directory grants trust. Never consume arbitrary network announcements."""
    peers = []
    for path in directory.glob("*.ready.json"):
        if path.is_symlink() or not path.is_file():
            continue
        try:
            fields = _read(path)["peer"]
            peer = Peer(root_host, fields["host"], fields["port"], tail_id)
            if fields != peer.fields():
                continue
        except (OSError, KeyError, TypeError, ValueError):
            continue
        peers.append((peer, path))
        if len(peers) > 8:
            raise ValueError("too many paired tails")
    return peers


class ReadyTails:
    """Only operator-paired endpoints are candidates. Re-read receipts on every fault."""

    def __init__(self, head, limit, peers):
        if not callable(peers) and not 1 <= len(peers) <= 8:
            raise ValueError("expected one to eight private tails")
        self.head, self.limit, self.peers = head, limit, peers
        self.used = set()
        self.executor_ids = None

    def __call__(self):
        candidates = []
        for peer, receipt in (self.peers() if callable(self.peers) else self.peers):
            try:
                choice = select_route(limit=self.limit, head=self.head, peer=peer, ready_file=receipt)
            except (OSError, KeyError, ValueError, TypeError):
                continue
            if not choice.config or choice.package.model_source != SOURCE:
                continue
            generation = choice.config.deployment_generation
            remote = choice.report["tailExecutorId"]
            if generation in self.used or not isinstance(remote, str) or not re.fullmatch("[a-f0-9]{32}", remote):
                continue
            root = lfm2_manifest(choice.package, resolve_torch_execution_device("cpu"),
                                  choice.report["hiddenSize"], MAX_CONTEXT)
            ids = (root.executor_id, remote)
            if self.executor_ids is not None and self.executor_ids != ids:
                continue
            candidates.append((choice.report["tailAvailableBytesAtAdmission"], choice.config, ids))

        for _, config, ids in sorted(candidates, key=lambda item: item[0], reverse=True):
            if config.deployment_generation in self.used:
                continue
            self.used.add(config.deployment_generation)
            try:
                engine = DistributedPipelineEngine(replace(config, stage_executor_ids=ids, startup_timeout_seconds=15))
            except (OSError, RuntimeError, ValueError):
                continue
            self.executor_ids = ids
            return engine
        raise RuntimeError("no compatible private Magnitude tail is ready")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--head", nargs=2, required=True, metavar=("PATH", "ID"))
    parser.add_argument("--memory-mib", type=int, required=True)
    parser.add_argument("--root-host", required=True)
    parser.add_argument("--tail-host")
    parser.add_argument("--tail-port", type=int)
    parser.add_argument("--tail-id", required=True)
    receipts = parser.add_mutually_exclusive_group(required=True)
    receipts.add_argument("--ready-file", type=Path)
    receipts.add_argument("--paired-dir", type=Path)
    parser.add_argument("--standby", nargs=3, action="append", default=[], metavar=("HOST", "PORT", "RECEIPT"))
    parser.add_argument("--tokenizer-dir", type=Path, required=True)
    parser.add_argument("--port", type=int, default=31859)
    args = parser.parse_args()
    key = os.environ.pop("MYCELLIOS_MAGNITUDE_CHAT_KEY", "")
    _validate_key(key)
    tokenizer = load_chat_tokenizer(args.tokenizer_dir)
    if args.paired_dir:
        if args.tail_host is not None or args.tail_port is not None or args.standby:
            parser.error("use either an operator-paired directory or explicit endpoints")

        def peers():
            return paired_tails(args.paired_dir, args.root_host, args.tail_id)
    else:
        if args.tail_host is None or args.tail_port is None:
            parser.error("--ready-file requires --tail-host and --tail-port")
        primary = Peer(args.root_host, args.tail_host, args.tail_port, args.tail_id)
        peers = [(primary, args.ready_file)] + [
            (Peer(args.root_host, host, int(port), args.tail_id), Path(path)) for host, port, path in args.standby
        ]
    if args.standby or args.paired_dir:
        engine = RecoveringPipelineEngine(ReadyTails(tuple(args.head), args.memory_mib << 20, peers))
    else:
        selection = select_route(limit=args.memory_mib << 20, head=tuple(args.head),
                                 ready_file=args.ready_file, peer=primary)
        if not selection.config or not selection.package or selection.package.model_source != SOURCE:
            parser.error("a ready split LFM2.5-1.2B-Instruct route is required")
        engine = DistributedPipelineEngine(selection.config)
    try:
        web.run_app(chat_app(engine, tokenizer, key), host="127.0.0.1", port=args.port, access_log=None)
    finally:
        engine.close()


if __name__ == "__main__":
    main()
