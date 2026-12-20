"""Distributed 8B chat without a model download or a GPU."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import socket
import ssl
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from aiohttp.test_utils import TestClient, TestServer
import torch

from distributed_runtime import magnitude_peer as peer
from distributed_runtime.engine import GenerationCancelledError, GenerationInput
from distributed_runtime.magnitude_chat import chat_app
from distributed_runtime.magnitude_moe_chat import ExpertChatEngine, MODEL, PairedExperts
from tests.test_magnitude_chat import AUTH, BODY, KEY, PATH
from tests.test_magnitude_peer import Worker
from tests.test_server import _HttpTokenizer


class PairingTests(unittest.TestCase):
    def test_discovery_requires_unambiguous_private_ip(self):
        with patch.object(peer.subprocess, "run") as openssl:
            for invalid in ("DNS:worker", "IP Address:1.2.3.4", "IP Address:10.0.0.1, IP Address:10.0.0.2"):
                openssl.return_value.stdout = "X509v3 Subject Alternative Name:\n    " + invalid
                with self.assertRaises(ValueError):
                    peer.certificate_host(Path("worker.crt"))
            openssl.return_value.stdout = "X509v3 Subject Alternative Name:\n    DNS:worker, IP Address:10.1.2.3\n"
            self.assertEqual(peer.certificate_host(Path("worker.crt")), "10.1.2.3")

    def test_disconnect_mid_projection_replays_only_that_batch(self):
        first, lost = socket.socketpair()
        second, restored = socket.socketpair()
        worker = Worker()
        sessions = iter((first, second))
        client = PairedExperts(None, "127.0.0.1", 1, Event())

        def connect():
            client.remote = peer.RemoteExperts(next(sessions))

        with first, lost, second, restored, patch.object(peer, "WIDTH", 2), ThreadPoolExecutor(1) as pool:
            for sock in (first, lost, second, restored):
                sock.settimeout(3)
            job = pool.submit(peer.serve, restored, worker)
            lost.sendall(peer.HELLO)
            with patch.object(client, "connect", connect):
                collect = client.submit(2, torch.ones(1, 2), torch.tensor([[1]]))
                self.assertEqual(peer.receive(lost, 3), bytes((2, 1, 1)))
                lost.shutdown(socket.SHUT_RDWR)
                self.assertEqual(list(collect()), [1])
                client.finish()
                self.assertEqual(job.result(timeout=3), 1)
                self.assertTrue(client.retried)
                with self.assertRaises(ConnectionError):
                    client.retry(ConnectionError("second failure"))

    def test_invalid_identity_or_missing_receipt_does_not_retry(self):
        context = Mock()
        stream = context.wrap_socket.return_value
        stream.getpeercert.return_value = b"another peer"
        client = PairedExperts(context, "127.0.0.1", 1, Event())
        client.identity = b"paired"
        with patch("socket.create_connection"):
            with self.assertRaisesRegex(ValueError, "identity changed"):
                client.connect()
        stream.close.assert_called_once()
        with self.assertRaises(ssl.SSLCertVerificationError):
            client.retry(ssl.SSLCertVerificationError())
        client.remote = Mock()
        client.remote.finish.side_effect = ConnectionError()
        with self.assertRaises(ConnectionError):
            client.finish()
        self.assertFalse(client.retried)


class EngineTests(unittest.TestCase):
    def setUp(self):
        self.runner = Mock()
        self.runner.peer = None
        self.peer = Mock()
        self.engine = ExpertChatEngine(self.runner, lambda _: self.peer)
        self.addCleanup(self.engine.close)

    def test_repeated_turns_drop_history_and_stream_each_token_once(self):
        self.runner.step.side_effect = [3, 10, 7] * 128
        for i in range(128):
            request = GenerationInput(i, torch.ones((1, 33), dtype=torch.long), 4, frozenset([7]))
            events = []
            result = self.engine.submit([request], lambda *event: events.append(event[:3]))[0].result(3)
            self.assertEqual(result.token_ids, (10, 7))
            self.assertEqual(result.finish_reason, "stop")
            self.assertEqual(events, [(i, 10, 0), (i, 7, 1)])
            self.assertEqual(self.runner.state.history, {})
            self.assertIsNone(self.runner.peer)
        self.assertEqual(self.peer.finish.call_count, 128)
        self.assertEqual(self.peer.close.call_count, 128)

    def test_no_last_token_on_unconfirmed_turn(self):
        self.runner.step.return_value = 10
        self.peer.finish.side_effect = RuntimeError("receipt")
        callback = Mock()
        with self.assertRaisesRegex(RuntimeError, "receipt"):
            self.engine.submit([GenerationInput(1, torch.tensor([[1]]), 1)], callback)[0].result(3)
        callback.assert_not_called()
        self.peer.close.assert_called_once()
        self.assertIsNone(self.engine.active)

    def test_cancel_and_reuse(self):
        def cancel(ids):
            self.assertFalse(self.engine.cancel(2))
            self.assertTrue(self.engine.cancel(1))
            return 10

        self.runner.step.side_effect = cancel
        callback = Mock()
        request = GenerationInput(1, torch.tensor([[1]]), 1)
        with self.assertRaises(GenerationCancelledError):
            self.engine.submit([request], callback)[0].result(3)
        callback.assert_not_called()
        self.runner.step.side_effect = None
        self.runner.step.return_value = 11
        self.assertEqual(self.engine.submit([request], callback)[0].result(3).token_ids, (11,))


class ChatTests(unittest.IsolatedAsyncioTestCase):
    async def test_model_binding_and_text_only(self):
        runner = SimpleNamespace(step=lambda ids: 10, peer=None)
        engine = ExpertChatEngine(runner, lambda _: Mock())
        async with TestClient(TestServer(chat_app(engine, _HttpTokenizer(), KEY, model=MODEL))) as client:
            self.assertEqual((await client.get("/v1/models")).status, 401)
            catalog = await (await client.get("/v1/models", headers=AUTH)).json()
            self.assertEqual([item["id"] for item in catalog["data"]], [MODEL])
            for body in (BODY, dict(BODY, model=MODEL, tools=[{}]), dict(BODY, model=MODEL, store=True),
                         dict(BODY, model=MODEL, temperature=1), dict(BODY, model=MODEL, top_p=0.8)):
                self.assertEqual((await client.post(PATH, json=body, headers=AUTH)).status, 400)
            response = await client.post(PATH, json=dict(BODY, model=MODEL, max_tokens=1, stream=True), headers=AUTH)
            self.assertIn("data: [DONE]", await response.text())
