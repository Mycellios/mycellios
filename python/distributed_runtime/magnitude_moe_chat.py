"""Private LFM2-8B chat. Keep authenticated weights warm, never conversation state."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import socket
import ssl
from threading import Event, Lock
from time import perf_counter

from aiohttp import web
import torch

from .dense_tiering import available_host_memory_bytes
from .engine import GenerationCancelledError, GenerationOutput
from .magnitude_chat import _validate_key, chat_app, load_chat_tokenizer
from .magnitude_lfm2 import MAX_CONTEXT, _Sequence
from .magnitude_moe import ExpertPlan, LAYOUT, MIB, _LocalMoe, _Pin, inspect_model
from .magnitude_peer import RemoteExperts, certificate_host, tls_context
from .native_gguf_disk_tiering import AuthenticatedGgufReader


MODEL = "mycellios-magnitude-split-lfm2-8b-a1b"
# LiquidAI/LFM2-8B-A1B at 7ed1404fdf502a5446c1b67d4fe1533158d6f2ad.
TOKENIZER = "d7a0ab0fc22e41ec8c6d7450a9ff9ce40e196ec5e5a2fa6a2105e064e0514ed7"
TEMPLATE = "5504d163d879bfb6fd4135b7fa3d56768b2e69dd718338f7b146750289f46ab0"


class PairedExperts:
    """One retry per turn, only for a stateless projection on the same TLS identity."""

    def __init__(self, context, host, port, cancelled):
        self.context, self.host, self.port = context, host, port
        self.cancelled = cancelled
        self.identity = self.remote = None
        self.retried = False

    def connect(self):
        with socket.create_connection((self.host, self.port), timeout=10) as raw:
            stream = self.context.wrap_socket(raw, server_hostname=self.host)
        try:
            identity = stream.getpeercert(binary_form=True)
            if not identity or self.identity is not None and identity != self.identity:
                raise ValueError("expert peer identity changed")
            self.identity = identity
            stream.settimeout(60)
            self.remote = RemoteExperts(stream)
        except BaseException:
            stream.close()
            raise

    def close(self):
        if self.remote is not None:
            self.remote.stream.close()
            self.remote = None

    def retry(self, error):
        self.close()
        if self.retried or (isinstance(error, ssl.SSLError) and not isinstance(error, ssl.SSLEOFError)):
            raise error
        self.retried = True
        if self.cancelled.wait(0.25):
            raise GenerationCancelledError("cancelled")
        self.connect()

    def submit(self, layer, x, indices):
        if self.cancelled.is_set():
            raise GenerationCancelledError("cancelled")
        try:
            if self.remote is None:
                self.connect()
            collect = self.remote.submit(layer, x, indices)
        except OSError as error:
            self.retry(error)
            return self.remote.submit(layer, x, indices)

        def receive():
            try:
                return collect()
            except OSError as error:
                self.retry(error)
                return self.remote.evaluate(layer, x, indices)

        return receive

    def finish(self):
        # A missing completion receipt cannot be replaced by a new connection.
        self.remote.finish()


class ExpertChatEngine:
    maximum_context = MAX_CONTEXT
    greedy_only = True

    def __init__(self, runner, peer_factory):
        self.runner, self.peer_factory = runner, peer_factory
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.lock = Lock()
        self.active = None
        self.healthy = True

    def submit(self, requests, callback):
        request, = requests
        if (request.session_key or request.temperature or request.top_p != 1 or request.max_new_tokens > 256
                or request.input_ids.numel() + request.max_new_tokens > MAX_CONTEXT):
            raise ValueError("expected one stateless greedy chat turn within context")
        with self.lock:
            if self.active or not self.healthy:
                raise RuntimeError("expert chat unavailable")
            cancelled = Event()
            self.active = request.client_id, cancelled
            return [self.pool.submit(self.generate, request, callback, cancelled)]

    @torch.inference_mode()
    def generate(self, request, callback, cancelled):
        started = perf_counter()
        runner = self.runner
        try:
            ids = tuple(request.input_ids[0].tolist())
            if any(not 0 <= token < LAYOUT.vocabulary for token in ids):
                raise ValueError("invalid LFM2 token")
            runner.peer = self.peer_factory(cancelled)
            for offset in range(0, len(ids), 32):
                token = runner.step(ids[offset:offset + 32])
            first = perf_counter()
            tokens = []
            for index in range(request.max_new_tokens):
                if index:
                    token = runner.step((tokens[-1],))
                if cancelled.is_set():
                    raise GenerationCancelledError("cancelled")
                tokens.append(token)
                stop = token in request.eos_token_ids
                if stop or len(tokens) == request.max_new_tokens:
                    runner.peer.finish()
                callback(request.client_id, token, index, perf_counter())
                if stop:
                    break
            end = perf_counter()
            return GenerationOutput(request.client_id, tuple(tokens), "stop" if stop else "length",
                                    (first - started) * 1000, (end - first) * 1000 / max(1, len(tokens) - 1),
                                    (end - started) * 1000)
        finally:
            runner.state = _Sequence()
            try:
                if runner.peer is not None:
                    runner.peer.close()
            finally:
                runner.peer = None
                with self.lock:
                    self.active = None

    def cancel(self, client_id):
        with self.lock:
            if not self.active or self.active[0] != client_id:
                return False
            self.active[1].set()
            return True

    def close(self):
        with self.lock:
            self.healthy = False
            if self.active:
                self.active[1].set()
        self.pool.shutdown()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("gguf", "cert", "key", "trust", "tokenizer-dir"):
        parser.add_argument("--" + field, type=Path, required=True)
    parser.add_argument("--budget-mib", type=int, required=True)
    parser.add_argument("--cache-mib", type=int, default=768)
    parser.add_argument("--port", type=int, default=31859)
    parser.add_argument("--worker-port", type=int, default=31863)
    args = parser.parse_args()
    if not all(1 <= value <= 65535 for value in (args.port, args.worker_port)):
        parser.error("invalid port")
    key = os.environ.pop("MYCELLIOS_MAGNITUDE_CHAT_KEY", "")
    _validate_key(key)
    args.role = "root"
    host = certificate_host(args.trust)
    context = tls_context(args)
    tokenizer = load_chat_tokenizer(args.tokenizer_dir, tokenizer_hash=TOKENIZER, template_hash=TEMPLATE)
    torch.set_num_threads(2)
    plan = ExpertPlan.build(inspect_model(args.gguf), args.budget_mib * MIB, args.cache_mib * MIB, MAX_CONTEXT)
    reader = AuthenticatedGgufReader(_Pin(), plan.document, plan.required_bytes)
    try:
        if plan.required_bytes > (available_host_memory_bytes() or 0):
            raise RuntimeError("insufficient host memory for expert chat")
        runner = _LocalMoe(plan, reader, MAX_CONTEXT)
        engine = ExpertChatEngine(runner, lambda event: PairedExperts(context, host, args.worker_port, event))
        try:
            web.run_app(chat_app(engine, tokenizer, key, model=MODEL), host="127.0.0.1",
                        port=args.port, access_log=None)
        finally:
            engine.close()
    finally:
        reader.close()


if __name__ == "__main__":
    main()
