"""In-memory Nano transcription and acoustic language detection using pinned native assets."""

import ctypes as c
import hashlib
import os
from pathlib import Path
import threading
import struct

from transcription_engine import decode_request

NANO_MODEL = "mycellios-cohere-transcribe-2-nano"
MODEL_FILE = "cohere-transcribe-2-nano-q8_0.gguf"
MODEL_SHA256 = "190d17c4cc5eb57cea55d4b8dae41ec1c033c6f7e8a7bd1efcd526d0cc4e9037"
LANGUAGE_FILE = "ecapa-lid-107-f16.gguf"
LANGUAGE_SHA256 = "59db30ba67cec2f36304f794420779c181124332246f75fc66c349f184110340"
MAX_MODEL_TOKENS = 256
SUPPORTED_LANGUAGES = {"en", "es"}


class OpenParams(c.Structure):
    # CrispASR 0.8.57 crispasr_open_params_v1, ABI version 2.
    _fields_ = [
        ("abi_version", c.c_int), ("n_threads", c.c_int),
        ("use_gpu", c.c_int), ("verbosity", c.c_int),
        ("flash_attn", c.c_int), ("gpu_layers", c.c_int), ("reserved", c.c_int * 6),
    ]


def verify_file(path, expected):
    with path.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != expected:
            raise ValueError("nano_artifact_identity_changed")


def bind(library, name, arguments, result):
    function = getattr(library, name)
    function.argtypes = arguments
    function.restype = result
    return function


class NanoSession:
    """Owns the C session, serializes calls and never sends PCM to a file or socket."""

    def __init__(self, library, assets, *, cuda):
        root = Path(assets)
        model = root / MODEL_FILE
        detector = root / LANGUAGE_FILE
        verify_file(model, MODEL_SHA256)
        verify_file(detector, LANGUAGE_SHA256)
        self.detector = os.fsencode(detector)
        self.lock = threading.Lock()
        self.handle = None
        pointer, text, integer = c.c_void_p, c.c_char_p, c.c_int
        samples = c.POINTER(c.c_float)
        self.close_session = bind(library, "crispasr_session_close", (pointer,), None)
        self.detect = bind(library, "crispasr_detect_language_pcm",
                           (samples, integer, integer, text, integer, integer,
                            integer, integer, text, integer, c.POINTER(c.c_float)), integer)
        self.run = bind(library, "crispasr_session_transcribe_lang",
                        (pointer, samples, integer, text), pointer)
        self.segments = bind(library, "crispasr_session_result_n_segments", (pointer,), integer)
        self.segment_text = bind(library, "crispasr_session_result_segment_text", (pointer, integer), text)
        self.segment_tokens = bind(library, "crispasr_session_result_n_tokens", (pointer, integer), integer)
        self.free_result = bind(library, "crispasr_session_result_free", (pointer,), None)
        select_backend = bind(library, "crispasr_set_gpu_backend", (text,), None)
        open_session = bind(library, "crispasr_session_open_with_params",
                            (text, text, c.POINTER(OpenParams)), pointer)
        set_token_limit = bind(library, "crispasr_session_set_max_new_tokens", (pointer, integer), integer)
        select_backend(b"cuda" if cuda else b"cpu")
        params = OpenParams(2, 2, int(cuda), 1 if cuda else 0, 0, -1 if cuda else 0)
        self.handle = open_session(os.fsencode(model), b"cohere_v2", c.byref(params))
        if not self.handle:
            raise RuntimeError("nano_session_unavailable")
        if set_token_limit(self.handle, MAX_MODEL_TOKENS) != 0:
            self.close()
            raise RuntimeError("nano_token_limit_unavailable")

    def close(self):
        with self.lock:
            if self.handle:
                self.close_session(self.handle)
                self.handle = None

    def language(self, pcm):
        output = c.create_string_buffer(16)
        probability = c.c_float()
        # Method 3 is the local ECAPA language classifier, run on CPU.
        status = self.detect(pcm, len(pcm), 3, self.detector, 2, 0, 0, 0,
                             output, len(output), c.byref(probability))
        if status != 0:
            raise ValueError("audio_language_unavailable")
        language = output.value.decode("ascii")
        if language not in SUPPORTED_LANGUAGES:
            raise ValueError("unsupported_audio_language")
        return language

    def transcribe(self, body):
        raw = decode_request(body)
        count = (len(raw) - 44) // 2
        pcm = (c.c_float * count)()
        try:
            peak = 0
            for index, (value,) in enumerate(struct.iter_unpack("<h", memoryview(raw)[44:])):
                peak = max(peak, abs(value))
                pcm[index] = value / 32768
            if peak < 4:
                raise ValueError("no_speech_detected")
            with self.lock:
                if not self.handle:
                    raise RuntimeError("nano_session_closed")
                requested = body["language"]
                language = self.language(pcm) if requested == "auto" else requested
                result = self.run(self.handle, pcm, count, language.encode("ascii"))
                if not result:
                    raise ValueError("no_valid_transcript")
                try:
                    segments = self.segments(result)
                    if not 1 <= segments <= MAX_MODEL_TOKENS:
                        raise ValueError("invalid_transcript_segments")
                    token_count = sum(self.segment_tokens(result, index) for index in range(segments))
                    if token_count >= MAX_MODEL_TOKENS:
                        raise ValueError("incomplete_transcription")
                    transcript = " ".join(
                        (self.segment_text(result, index) or b"").decode("utf-8").strip()
                        for index in range(segments)
                    ).strip()
                    if not transcript or len(transcript) > 8192:
                        raise ValueError("no_valid_transcript")
                    return language, transcript
                finally:
                    self.free_result(result)
        finally:
            c.memset(pcm, 0, c.sizeof(pcm))
