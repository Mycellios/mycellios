import base64
import hashlib
import io
import json
import threading
import unittest
import wave
from http.client import HTTPConnection
from types import ModuleType
from unittest.mock import Mock, patch

fake_engine = ModuleType("engine")
fake_engine.InvalidText = type("InvalidText", (ValueError,), {})
fake_engine.synthesize = Mock(side_effect=AssertionError("unexpected synthesis"))
with patch.dict("sys.modules", {"engine": fake_engine}):
    import bridge


def request(text="Hello", **options):
    return {
        "model": bridge.MODEL,
        "messages": [{"role": "user", "content": text}],
        **options,
    }


class BridgeTests(unittest.TestCase):
    def test_request_languages_and_limits(self):
        self.assertEqual(bridge.speech_request(request()), ("Hello", "en"))
        self.assertEqual(bridge.speech_request(request("[es] Hola", max_tokens=1)), ("Hola", "es"))
        self.assertEqual(bridge.speech_request(request("こんにちは", language="ja")), ("こんにちは", "ja"))
        self.assertEqual(bridge.speech_request(request("é" * 300)), ("é" * 300, "en"))
        for body, code in [
            (request(model="other"), "unsupported_model"),
            (request(stream=True), "streaming_not_supported"),
            (request(max_tokens=2), "invalid_max_tokens"),
            (request(max_tokens=True), "invalid_max_tokens"),
            (request(max_tokens=None), "invalid_max_tokens"),
            (request(messages=[]), "single_user_message_required"),
            (request([{"type": "text", "text": "Hello"}]), "single_user_message_required"),
            (request("[es]  "), "invalid_text"),
            (request("x" * 301), "invalid_text"),
            (request(language=[]), "unsupported_language"),
            (request("[xx] Hello"), "unsupported_language"),
            (request("[es] Hola", language="en"), "conflicting_language"),
        ]:
            with self.subTest(code=code), self.assertRaises(bridge.Rejected) as raised:
                bridge.speech_request(body)
            self.assertEqual(raised.exception.code, code)

    def test_wav_limit(self):
        for waveform, code in [
            ([], "invalid_audio"),
            ([float("nan")], "invalid_audio"),
            (range((bridge.MAX_AUDIO - 44) // 2 + 1), "audio_too_large"),
        ]:
            with self.subTest(code=code), self.assertRaises(bridge.Rejected) as raised:
                bridge.encode_wav(waveform)
            self.assertEqual(raised.exception.code, code)

    def test_http_routes_auth_concurrency_and_completion(self):
        server = bridge.ThreadingHTTPServer(("127.0.0.1", 0), bridge.Handler)
        server.authorization = "Bearer fixture"
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def call(method, path, body=None, auth="Bearer fixture"):
            conn = HTTPConnection(*server.server_address, timeout=3)
            try:
                headers = {"Content-Type": "application/json", "Authorization": auth}
                conn.request(method, path, json.dumps(body) if body is not None else None, headers)
                response = conn.getresponse()
                return response.status, json.loads(response.read())
            finally:
                conn.close()

        route = "/v1/chat/completions"
        self.assertEqual(call("GET", "/health")[0], 200)
        self.assertEqual(call("GET", "/v1/models")[1]["data"], [{"id": bridge.MODEL, "object": "model"}])
        with patch.object(bridge, "synthesize", return_value=([-2.0, 0.0, 0.5, 2.0], "fixture-voice", 3)) as engine:
            self.assertEqual(call("POST", route, request(), auth="Bearer wrong")[0], 401)
            self.assertEqual(call("POST", "/unknown", request())[0], 404)
            self.assertEqual(call("POST", route, request(stream=True))[0], 422)
            with bridge.WORK:
                self.assertEqual(call("POST", route, request())[0], 429)
            engine.assert_not_called()
            status, response = call("POST", route + "/?v=1", request("[es] Hola"))
            engine.assert_called_once_with("Hola", "es")
            engine.side_effect = RuntimeError("sensitive input")
            self.assertEqual(call("POST", route, request()), (503, bridge.error("kitten_unavailable")))

        self.assertEqual(status, 200)
        self.assertEqual(response["model"], bridge.MODEL)
        self.assertEqual(response["object"], "chat.completion")
        self.assertEqual(response["usage"], {"prompt_tokens": 3, "completion_tokens": 0, "total_tokens": 3})
        speech = json.loads(response["choices"][0]["message"]["content"])
        self.assertEqual(
            {key: speech[key] for key in ("schema", "text", "voice", "language", "speed")},
            {"schema": "mycellios-speech/1", "text": "Hola", "voice": "fixture-voice", "language": "es", "speed": 1},
        )
        audio = speech["audio"]
        raw = base64.b64decode(audio["data"], validate=True)
        self.assertEqual(audio["sha256"], hashlib.sha256(raw).hexdigest())
        self.assertEqual(audio["format"], "wav")
        self.assertEqual(audio["sample_rate"], 24000)
        self.assertEqual(audio["duration_seconds"], 4 / 24000)
        with wave.open(io.BytesIO(raw)) as wav:
            self.assertEqual((wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getnframes()), (1, 2, 24000, 4))
            self.assertEqual(wav.readframes(4), bytes.fromhex("01800000ff3fff7f"))
