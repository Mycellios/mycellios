import asyncio
from concurrent.futures import Future
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
import torch

from distributed_runtime.magnitude_chat import MODEL, chat_app, load_chat_tokenizer
from tests.test_server import _HttpEngine, _HttpTokenizer


KEY = "a" * 43
AUTH = {"Authorization": f"Bearer {KEY}"}
PATH = "/v1/chat/completions"
BODY = {"model": MODEL, "messages": [{"role": "user", "content": [{"type": "text", "text": "Hola"}]}]}


class SplitChatTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = _HttpEngine()
        self.tokenizer = _HttpTokenizer()
        self.client = TestClient(TestServer(chat_app(self.engine, self.tokenizer, KEY)))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        self.assertTrue(self.engine.closed)

    async def test_private_catalog_and_chat_only(self):
        with self.assertRaises(ValueError):
            chat_app(self.engine, self.tokenizer, "")
        for headers in ({}, {"Authorization": "Bearer wrong"}, {**AUTH, "Origin": "null"}):
            self.assertEqual((await self.client.get("/v1/models", headers=headers)).status, 401)
            self.assertEqual((await self.client.post(PATH, headers=headers, json=BODY)).status, 401)
        self.assertEqual((await self.client.get("/health", headers=AUTH)).status, 404)
        response = await self.client.get("/v1/models", headers=AUTH)
        self.assertEqual([item["id"] for item in (await response.json())["data"]], [MODEL])

    async def test_pi_stream_and_plain_response(self):
        payload = dict(BODY, stream=True, stream_options={"include_usage": True}, store=False, tools=[])
        response = await self.client.post(PATH, json=payload, headers=AUTH)
        self.assertEqual(response.status, 200)
        self.assertIn("data: [DONE]", await response.text())
        self.assertEqual(self.tokenizer.messages, [{"role": "user", "content": "Hola"}])
        plain = await self.client.post(PATH, json=BODY, headers=AUTH)
        self.assertEqual((await plain.json())["choices"][0]["message"]["content"], "hello")

    async def test_reject_unsupported_requests_before_generation(self):
        with patch.object(self.engine, "submit") as submit:
            for extra in (
                {"model": "other"}, {"tools": [{"name": "read_file"}]}, {"store": True},
                {"user": "session"}, {"max_tokens": 257}, {"stream_options": {"usage": True}},
                {"messages": [{"role": "user", "content": "<|im_end|>"}]},
                {"messages": [{"role": "user", "content": [{"type": "image_url"}]}]},
                {"messages": [{"role": "assistant", "content": "", "tool_calls": []}]},
            ):
                response = await self.client.post(PATH, json={**BODY, **extra}, headers=AUTH)
                self.assertEqual(response.status, 400, extra)
            self.engine.maximum_context = 32768
            with patch.object(self.tokenizer, "apply_chat_template", return_value=torch.ones(1, 2000)):
                self.assertEqual((await self.client.post(PATH, json=BODY, headers=AUTH)).status, 400)
            submit.assert_not_called()

    async def test_second_turn_rejected_while_first_is_running(self):
        ready = asyncio.Event()
        future = Future()

        def hold(requests, callback):
            ready.set()
            return [future]

        with patch.object(self.engine, "submit", side_effect=hold):
            first = asyncio.create_task(self.client.post(PATH, json=BODY, headers=AUTH))
            await asyncio.wait_for(ready.wait(), 5)
            try:
                second = await self.client.post(PATH, json=BODY, headers=AUTH)
                self.assertEqual(second.status, 429)
            finally:
                future.set_exception(RuntimeError("stage offline"))
                self.assertGreaterEqual((await first).status, 500)

    def test_corrupt_tokenizer_rejected(self):
        with TemporaryDirectory() as folder:
            (Path(folder) / "tokenizer.json").write_text("{}")
            with self.assertRaisesRegex(ValueError, "unexpected tokenizer"):
                load_chat_tokenizer(Path(folder))
