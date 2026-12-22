import base64
import hashlib
import hmac
import io
import json
import math
import re
import struct
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4

from engine import InvalidText, synthesize


MODEL = "kitten-tts-2-mini"
LANGUAGES = frozenset("en de es it pt ru hi fr da fi ja ko nl sv sw tr".split())
LANGUAGE_PREFIX = re.compile(r"^\[([a-z]{2})\]")
RATE = 24000
MAX_AUDIO = 1024 * 1024
MAX_BODY = 8192
WORK = threading.BoundedSemaphore(1)

ERRORS = {
    "invalid_request": "Send a JSON object body with a valid Content-Length.",
    "invalid_json": "The request body is not valid JSON.",
    "unsupported_content_type": "Use Content-Type: application/json.",
    "request_too_large": "Request body is too large.",
    "unsupported_model": "Use model " + MODEL + ".",
    "streaming_not_supported": "Set stream to false or omit it.",
    "invalid_max_tokens": "Set max_tokens to 1 or omit it.",
    "single_user_message_required": "Send exactly one user message with text content.",
    "invalid_text": "Send 1 to 300 characters of text.",
    "unsupported_language": "Use a supported two-letter language code.",
    "conflicting_language": "The language field and message prefix must agree.",
    "invalid_audio": "The synthesis engine returned invalid or empty audio.",
    "audio_too_large": "The synthesized WAV exceeds 1 MiB.",
    "kitten_unavailable": "The synthesis engine is unavailable.",
    "kitten_busy": "Another synthesis is running. Retry shortly.",
    "unauthorized": "Missing or invalid bearer token.",
    "not_found": "Unknown path.",
}


class Rejected(Exception):
    def __init__(self, code, status=422):
        self.code, self.status = code, status


def error(code):
    return {"error": {"code": code, "message": ERRORS[code]}}


def speech_request(body):
    if not isinstance(body, dict):
        raise Rejected("invalid_request")
    if body.get("model") != MODEL:
        raise Rejected("unsupported_model")
    if body.get("stream", False) is not False:
        raise Rejected("streaming_not_supported")
    max_tokens = body.get("max_tokens", 1)
    if type(max_tokens) is not int or max_tokens != 1:
        raise Rejected("invalid_max_tokens")
    messages = body.get("messages")
    if not isinstance(messages, list) or len(messages) != 1:
        raise Rejected("single_user_message_required")
    message = messages[0]
    if (not isinstance(message, dict) or set(message) != {"role", "content"}
            or message["role"] != "user" or not isinstance(message["content"], str)):
        raise Rejected("single_user_message_required")

    text = message["content"]
    prefix = LANGUAGE_PREFIX.match(text)
    prefixed_language = prefix[1] if prefix else "en"
    language = body.get("language", prefixed_language)
    if not isinstance(language, str) or language not in LANGUAGES or prefixed_language not in LANGUAGES:
        raise Rejected("unsupported_language")
    if prefix:
        if language != prefixed_language:
            raise Rejected("conflicting_language")
        text = text[prefix.end():].lstrip()
    if not text.strip() or len(text) > 300:
        raise Rejected("invalid_text")
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        raise Rejected("invalid_text") from None
    return text, language


def encode_wav(waveform):
    samples = len(waveform)
    if not samples:
        raise Rejected("invalid_audio", 503)
    # The PCM WAV header written by wave is 44 bytes.
    if samples * 2 + 44 > MAX_AUDIO:
        raise Rejected("audio_too_large")

    pcm = bytearray(samples * 2)
    for index, sample in enumerate(waveform):
        value = float(sample)
        if not math.isfinite(value):
            raise Rejected("invalid_audio", 503)
        struct.pack_into("<h", pcm, index * 2, int(max(-1.0, min(1.0, value)) * 32767))

    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(pcm)
    return output.getvalue()


def completion(text, language):
    try:
        waveform, voice, input_tokens = synthesize(text, language)
        if not isinstance(voice, str) or not voice or type(input_tokens) is not int or input_tokens < 0:
            raise ValueError("Invalid engine metadata")
        raw = encode_wav(waveform)
    except InvalidText:
        raise Rejected("invalid_text") from None
    except Rejected:
        raise
    except Exception:
        # Engine exceptions can include input text. Return only a fixed error.
        raise Rejected("kitten_unavailable", 503) from None

    speech = {
        "schema": "mycellios-speech/1",
        "text": text,
        "voice": voice,
        "language": language,
        "speed": 1,
        "audio": {
            "format": "wav",
            "sample_rate": RATE,
            "duration_seconds": len(waveform) / RATE,
            "sha256": hashlib.sha256(raw).hexdigest(),
            "data": base64.b64encode(raw).decode("ascii"),
        },
    }
    return {
        "id": "chatcmpl-" + uuid4().hex,
        "object": "chat.completion",
        "model": MODEL,
        "choices": [{
            "index": 0,
            "message": {"role": "assistant", "content": json.dumps(speech, ensure_ascii=False)},
            "finish_reason": "stop",
        }],
        "usage": {"prompt_tokens": input_tokens, "completion_tokens": 0, "total_tokens": input_tokens},
    }


class Handler(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *_):
        pass

    def reply(self, status, body):
        if status >= 400:
            print("kitten_rejection", status, body["error"]["code"], flush=True)
        data = json.dumps(body).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        except OSError:
            pass

    def do_GET(self):
        if self.path not in ("/health", "/v1/models"):
            return self.reply(404, error("not_found"))
        return self.reply(200, {"object": "list", "data": [{"id": MODEL, "object": "model"}]})

    def do_POST(self):
        if self.path.partition("?")[0] not in ("/v1/chat/completions", "/v1/chat/completions/"):
            return self.reply(404, error("not_found"))
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), self.server.authorization.encode()):
            return self.reply(401, error("unauthorized"))
        if not WORK.acquire(blocking=False):
            return self.reply(429, error("kitten_busy"))
        try:
            status, body = 200, completion(*self.read_request())
        except Rejected as rejected:
            status, body = rejected.status, error(rejected.code)
        finally:
            WORK.release()
        self.reply(status, body)

    def read_request(self):
        lengths = self.headers.get_all("Content-Length", [])
        if (len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdecimal()
                or self.headers.get("Transfer-Encoding") is not None):
            raise Rejected("invalid_request", 400)
        try:
            length = int(lengths[0])
        except ValueError:
            raise Rejected("invalid_request", 400) from None
        if length < 1:
            raise Rejected("invalid_request", 400)
        if length > MAX_BODY:
            raise Rejected("request_too_large", 413)
        if self.headers.get_content_type() != "application/json":
            raise Rejected("unsupported_content_type", 415)
        try:
            data = self.rfile.read(length)
        except OSError:
            raise Rejected("invalid_request", 400) from None
        if len(data) != length:
            raise Rejected("invalid_request", 400)
        try:
            body = json.loads(data)
        except (ValueError, RecursionError):
            raise Rejected("invalid_json", 400) from None
        return speech_request(body)


if __name__ == "__main__":
    token = Path("/voice/token").read_text().strip()
    if not token:
        raise SystemExit("Missing adapter token")
    server = ThreadingHTTPServer(("0.0.0.0", 8091), Handler)
    server.authorization = "Bearer " + token
    server.serve_forever()
