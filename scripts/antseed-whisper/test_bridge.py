import base64
import hashlib
import io
import json
import struct
import threading
import unittest
import wave
from http.client import HTTPConnection
from unittest.mock import patch

import bridge


def sample(rate=16000, pcm=struct.pack("<hhh", -300, 0, 300)):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as output:
        output.setparams((1, 2, rate, 0, "NONE", ""))
        output.writeframes(pcm)
    return buf.getvalue()


def audio(raw):
    return {"format": "wav", "data": base64.b64encode(raw).decode()}


class SpeechTests(unittest.TestCase):
    def test_kokoro(self):
        raw = sample(24000)
        expected = sample(pcm=struct.pack("<hh", -200, 200))
        part = {"type": "input_audio", "input_audio": audio(raw)}
        for prefix in ("", "data:audio/wav;base64,"):
            part["input_audio"]["data"] = prefix + audio(raw)["data"]
            self.assertEqual(bridge.audio_request([part]), (expected, "auto", hashlib.sha256(raw).hexdigest(), False))

    def test_metadata_and_legacy(self):
        wav = sample()
        raw = wav[:36] + b"LIST\x03\0\0\0abc\0" + wav[36:]
        raw = raw[:4] + struct.pack("<I", len(raw)-8) + raw[8:]
        digest = hashlib.sha256(raw).hexdigest()
        obj = {"schema": "mycellios-transcription-input/1", "audio": dict(audio(raw), sha256=digest)}
        self.assertEqual(bridge.audio_request(obj), (wav, "auto", digest, True))
        obj["language"] = "es"
        self.assertEqual(bridge.audio_request(json.dumps(obj)), (wav, "es", digest, True))
        obj["audio"]["sha256"] = "wrong"
        with self.assertRaises(bridge.Rejected):
            bridge.audio_request(obj)

    def test_rejections(self):
        wav = sample()
        part = {"type": "input_audio", "input_audio": audio(wav)}
        for value in ["Hello", [part, part], "https://example.org/voice.wav",
                      audio(wav[:-2]), audio(sample(8000)), audio(wav[:40]+b"\xff"*4+wav[44:]),
                      audio(sample(pcm=bytes(960002))), {"data": "bad!", "format": "wav"}]:
            with self.subTest(type=type(value)), self.assertRaises(bridge.Rejected):
                bridge.audio_request(value)
        self.assertEqual(bridge.audio_request(audio(sample(pcm=bytes(960000))))[0][44:], bytes(960000))

    def test_duration_and_body_at_24khz(self):
        raw = sample(24000, bytes(30 * 24000 * 2))
        part = {"type": "input_audio", "input_audio": audio(raw)}
        body = {"model": bridge.MODEL, "messages": [{"role": "user", "content": [part]}]}
        self.assertLess(len(json.dumps(body)), bridge.MAX_BODY)
        self.assertEqual(len(bridge.audio_request([part])[0]), 960044)
        with self.assertRaises(bridge.Rejected) as error:
            bridge.audio_request(audio(sample(24000, bytes(30 * 24000 * 2 + 2))))
        self.assertEqual(error.exception.code, "audio_too_long")

    def test_pcm_waveformatex(self):
        wav = sample()
        raw = wav[:16] + struct.pack("<I", 18) + wav[20:36] + bytes(2) + wav[36:]
        raw = raw[:4] + struct.pack("<I", len(raw)-8) + raw[8:]
        self.assertEqual(bridge.audio_request(audio(raw))[0], wav)
        with self.assertRaises(bridge.Rejected):
            bridge.audio_request(audio(raw[:36] + b"xx" + raw[38:]))

    def test_route(self):
        server = bridge.ThreadingHTTPServer(("127.0.0.1", 0), bridge.Handler)
        server.authorization = "Bearer fixture"
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def post(content, path="/v1/chat/completions", auth="Bearer fixture"):
            conn = HTTPConnection(*server.server_address, timeout=3)
            try:
                conn.request("POST", path, json.dumps({"model": bridge.MODEL, "messages": [
                    {"role": "user", "content": content}]}), {"Content-Type": "application/json", "Authorization": auth})
                r = conn.getresponse()
                return r.status, json.loads(r.read())
            finally:
                conn.close()

        with patch.object(bridge, "transcribe", return_value=("es", "hola")) as engine:
            self.assertEqual(post("bad", auth="Bearer other")[0], 401)
            self.assertEqual(post("bad", "/unknown")[0], 404)
            self.assertEqual(post("no audio")[1]["error"]["code"], "missing_audio")
            engine.assert_not_called()
            status, response = post("data:audio/wav;base64," + audio(sample())["data"], "/v1/chat/completions/?v=1")
            self.assertEqual(status, 200)
            self.assertEqual(response["choices"][0]["message"]["content"], "hola")
            engine.assert_called_once_with(sample(), "auto")
