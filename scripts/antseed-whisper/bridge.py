import base64
import hashlib
import hmac
import json
import socket
import struct
import threading
import urllib.error
import urllib.request
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4

MODEL = "mycellios-whisper-base-free"
MAX_AUDIO = 30 * 24000 * 2 + 8192  # PCM plus bounded WAV headers and metadata
MAX_BODY = 1_950_000
ENGINE = "http://whisper-engine:8080"
LANGUAGES = {"es": "es", "spanish": "es", "en": "en", "english": "en"}
WORK = threading.BoundedSemaphore(1)
WAV_URI = "data:audio/wav;base64,"


ERRORS = {
    "invalid_request": "Send a JSON object body with a valid Content-Length.",
    "invalid_json": "The request body is not valid JSON.",
    "unsupported_content_type": "Use Content-Type: application/json.",
    "request_too_large": "Request body is too large. Send at most 30 seconds of audio.",
    "unsupported_model": "Use model " + MODEL + ".",
    "streaming_not_supported": "Set stream to false or omit it.",
    "invalid_max_tokens": "max_tokens must be a positive integer, or omit it.",
    "single_user_message_required": "Send exactly one message with role user and content.",
    "missing_audio": "Use one input_audio part with format wav and base64 data. Text alone cannot be transcribed.",
    "unsupported_content": "Send one input_audio part, optionally with one text part. URLs and other parts are not supported.",
    "unsupported_audio_format": "Only format wav is supported.",
    "invalid_base64": "Audio data must be plain base64, optionally prefixed with data:audio/wav;base64,.",
    "audio_too_long": "Audio exceeds 30 seconds.",
    "unsupported_wav_format": "Send PCM 16-bit mono 16 or 24 kHz WAV.",
    "audio_digest_mismatch": "sha256 does not match the decoded audio.",
    "unsupported_language": "Only Spanish (es) and English (en) are supported.",
    "no_transcript": "No usable transcript. Check that the audio contains speech.",
    "whisper_unavailable": "Transcription engine is unavailable. Retry later.",
    "whisper_busy": "Another transcription is running. Retry shortly.",
    "unauthorized": "Missing or invalid bearer token.",
    "not_found": "Unknown path.",
}


class Rejected(Exception):
    def __init__(self, code, status=422):
        self.code, self.status = code, status


def error(code):
    return {"error": {"code": code, "message": ERRORS[code]}}


def parse_json(text):
    try:
        return json.loads(text)
    except (ValueError, RecursionError):
        return None


def normalize_wav(raw):
    """Strip metadata and return mono PCM16 at the engine's 16 kHz rate."""
    invalid = Rejected("unsupported_wav_format")
    if len(raw) < 46 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
        raise invalid
    if struct.unpack_from("<I", raw, 4)[0] != len(raw) - 8:
        raise invalid
    offset, rate, pcm = 12, None, None
    for _ in range(64):
        if offset == len(raw):
            break
        if offset + 8 > len(raw):
            raise invalid
        kind, size = struct.unpack_from("<4sI", raw, offset)
        start = offset + 8
        offset = start + size + (size & 1)
        if offset > len(raw):
            raise invalid
        if kind == b"fmt ":
            if rate is not None or size not in (16, 18) or (size == 18 and raw[start+16:start+18] != bytes(2)):
                raise invalid
            fmt, channels, rate, speed, align, bits = struct.unpack_from("<HHIIHH", raw, start)
            if rate not in (16000, 24000) or (fmt, channels, speed, align, bits) != (1, 1, rate*2, 2, 16):
                raise invalid
        elif kind == b"data":
            if not rate or pcm is not None or not size or size % 2 or len(raw) - size > 8192:
                raise invalid
            if size > 60 * rate:
                raise Rejected("audio_too_long")
            pcm = raw[start:start+size]
    if offset != len(raw) or pcm is None:
        raise invalid
    if rate == 24000:
        # Integrate three 24 kHz samples over two equal 16 kHz intervals.
        out = bytearray()
        for a, b, c in struct.iter_unpack("<hhh", pcm[:len(pcm)//6*6]):
            out.extend(struct.pack("<hh", (2*a+b)//3, (b+2*c)//3))
        if len(pcm) % 6:
            out.extend(pcm[-2:])
        pcm = out
    return struct.pack("<4sI8sIHHIIHH4sI", b"RIFF", 36+len(pcm), b"WAVEfmt ", 16,
                       1, 1, 16000, 32000, 2, 16, b"data", len(pcm)) + pcm


def decode_audio(audio, language):
    if not isinstance(audio, dict) or not isinstance(audio.get("data"), str) or not audio["data"]:
        raise Rejected("missing_audio")
    if audio.get("format") != "wav":
        raise Rejected("unsupported_audio_format")
    if language not in ("es", "en", "auto"):
        raise Rejected("unsupported_language")
    try:
        raw = base64.b64decode(audio["data"].removeprefix(WAV_URI), validate=True)
    except ValueError:
        raise Rejected("invalid_base64") from None
    if len(raw) > MAX_AUDIO:
        raise Rejected("audio_too_long")
    digest = hashlib.sha256(raw).hexdigest()
    if "sha256" in audio and audio["sha256"] != digest:
        raise Rejected("audio_digest_mismatch")
    return normalize_wav(raw), language, digest


def audio_request(content):
    """Returns (wav, language, sha256, legacy)."""
    if isinstance(content, str) and content.startswith(WAV_URI):
        return (*decode_audio({"format": "wav", "data": content}, "auto"), False)
    value = parse_json(content) if isinstance(content, str) else content
    if isinstance(value, dict) and "schema" in value:
        if set(value) not in ({"schema", "language", "audio"}, {"schema", "audio"}) or value["schema"] != "mycellios-transcription-input/1":
            raise Rejected("unsupported_content")
        audio = value["audio"]
        if isinstance(audio, dict) and set(audio) != {"format", "sha256", "data"}:
            raise Rejected("unsupported_content" if "data" in audio else "missing_audio")
        return (*decode_audio(audio, value.get("language", "auto")), True)
    if isinstance(value, dict) and value.get("type") == "input_audio":
        value = [value]
    if isinstance(value, list):
        parts = [part for part in value if not (isinstance(part, dict) and set(part) == {"type", "text"}
                                                and part["type"] == "text" and isinstance(part["text"], str))]
        if not parts:
            raise Rejected("missing_audio")
        part = parts[0]
        if len(parts) != 1 or len(value) > 2 or not isinstance(part, dict) or part.get("type") != "input_audio":
            raise Rejected("unsupported_content")
        audio = part.get("input_audio")
        if not set(part) <= {"type", "input_audio"} or (isinstance(audio, dict) and "data" in audio and set(audio) != {"data", "format"}):
            raise Rejected("unsupported_content")
        return (*decode_audio(audio, "auto"), False)
    if isinstance(value, dict) and "data" in value and set(value) <= {"data", "format", "sha256", "language"}:
        return (*decode_audio(value, value.get("language", "auto")), False)
    raise Rejected("missing_audio")


def transcribe(raw, language):
    boundary = uuid4().hex
    parts = []
    for field, value in (("language", language), ("response_format", "verbose_json"), ("temperature", "0")):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\n{value}\r\n'.encode())
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode())
    parts.extend((raw, f'\r\n--{boundary}--\r\n'.encode()))
    request = urllib.request.Request(ENGINE + "/inference", data=b"".join(parts), headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(request, timeout=19) as upstream:
        result = json.loads(upstream.read(32769))
    if not isinstance(result, dict) or not isinstance(result.get("text"), str):
        raise OSError("invalid engine response")
    text = result["text"].strip()
    actual = LANGUAGES.get(str(result.get("language", "")).lower())
    if actual is None and not result.get("language") and language != "auto":
        actual = language
    if not text or len(text) > 8192:
        raise Rejected("no_transcript")
    if actual is None or (language != "auto" and language != actual):
        raise Rejected("unsupported_language")
    return actual, text


def engine_ready():
    with urllib.request.urlopen(ENGINE + "/health", timeout=2) as response:
        if response.status != 200:
            raise ValueError()


def completion(content):
    return {"id": "chatcmpl-" + uuid4().hex, "object": "chat.completion", "model": MODEL,
            "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, body):
        if status >= 400:
            print("whisper_rejection", status, body["error"]["code"], flush=True)
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path not in ("/health", "/v1/models"):
            return self.reply(404, error("not_found"))
        try:
            engine_ready()
        except (OSError, ValueError):
            return self.reply(503, error("whisper_unavailable"))
        return self.reply(200, {"object": "list", "data": [{"id": MODEL, "object": "model"}]})

    def do_POST(self):
        if self.path.partition("?")[0] not in ("/v1/chat/completions", "/v1/chat/completions/"):
            return self.reply(404, error("not_found"))
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), self.server.authorization.encode()):
            return self.reply(401, error("unauthorized"))
        if not WORK.acquire(blocking=False):
            return self.reply(429, error("whisper_busy"))
        # Release before replying so an immediate next request is not reported as busy.
        try:
            status, body = 200, completion(self.answer())
        except Rejected as rejected:
            status, body = rejected.status, error(rejected.code)
        except (OSError, urllib.error.URLError, socket.timeout, ValueError):
            status, body = 503, error("whisper_unavailable")
        finally:
            WORK.release()
        self.reply(status, body)

    def answer(self):
        self.connection.settimeout(5)
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise Rejected("invalid_request") from None
        if length > MAX_BODY:
            raise Rejected("request_too_large", 413)
        if self.headers.get_content_type() != "application/json":
            raise Rejected("unsupported_content_type", 415)
        if length < 1:
            raise Rejected("invalid_request")
        data = self.rfile.read(length)
        body = parse_json(data)
        if body is None:
            raise Rejected("invalid_json")
        if not isinstance(body, dict):
            raise Rejected("invalid_request")
        if body.get("model") != MODEL:
            raise Rejected("unsupported_model")
        if body.get("stream", False) is not False:
            raise Rejected("streaming_not_supported")
        max_tokens = body.get("max_tokens")
        if max_tokens is not None and (type(max_tokens) is not int or max_tokens < 1):
            raise Rejected("invalid_max_tokens")
        messages = body.get("messages")
        if not isinstance(messages, list) or len(messages) != 1 or not isinstance(messages[0], dict) \
                or set(messages[0]) != {"role", "content"} or messages[0]["role"] != "user":
            raise Rejected("single_user_message_required")
        content = messages[0]["content"]
        if content == "ping" and set(body) <= {"model", "messages", "max_tokens", "stream"}:
            engine_ready()
            return "pong"
        raw, requested, audio_sha256, legacy = audio_request(content)
        language, text = transcribe(raw, requested)
        if not legacy:
            return text
        return json.dumps({"schema": "mycellios-antseed-transcription/1", "model": MODEL,
                           "language": language, "requested_language": requested, "audio_sha256": audio_sha256, "text": text},
                          ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    token = Path("/voice/token").read_text().strip()
    if not token:
        raise SystemExit("Missing adapter token")
    server = ThreadingHTTPServer(("0.0.0.0", 8090), Handler)
    server.authorization = "Bearer " + token
    server.serve_forever()
