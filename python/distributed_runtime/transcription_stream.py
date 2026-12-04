"""Loopback-only probe for overlapping audio upload with Whisper inference."""

import base64
import hashlib
import io
import time
import wave

SAMPLE_RATE = 16_000
PREFIX_BYTES = 2 * SAMPLE_RATE * 2
MAX_PCM_BYTES = 30 * SAMPLE_RATE * 2


def http_pcm_frames(source, connection):
    """Read only bounded HTTP chunks on the explicitly enabled loopback probe."""
    expires = time.monotonic() + 40

    def read(count, *, line=False):
        data = bytearray()
        while len(data) < count:
            remaining = expires - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("expired_pcm_stream")
            connection.settimeout(min(5, remaining))
            part = source.read1(1 if line else count - len(data))
            if not part:
                break
            data.extend(part)
            if line and part == b"\n":
                break
        return bytes(data)

    total = 0
    while True:
        size_line = read(10, line=True)
        digits = size_line[:-2]
        if not size_line.endswith(b"\r\n") or not digits or any(
            byte not in b"0123456789abcdefABCDEF" for byte in digits
        ):
            raise ValueError("invalid_pcm_chunk")
        size = int(digits, 16)
        if size == 0:
            if read(2) != b"\r\n":
                raise ValueError("invalid_pcm_chunk_end")
            return
        total += size
        if total > MAX_PCM_BYTES:
            raise ValueError("invalid_pcm_stream")
        chunk = read(size)
        if len(chunk) != size or read(2) != b"\r\n":
            raise ValueError("incomplete_pcm_stream")
        yield chunk


def wav_request(pcm, language):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, SAMPLE_RATE, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    raw = buffer.getvalue()
    return {
        "schema": "mycellios-transcription-input/1",
        "language": language,
        "audio": {
            "format": "wav",
            "data": base64.b64encode(raw).decode("ascii"),
            "sha256": hashlib.sha256(raw).hexdigest(),
        },
    }


def transcribe_stream(source, size, language, transcribe):
    if language not in ("es", "en", "auto") or not 2 <= size <= MAX_PCM_BYTES or size % 2:
        raise ValueError("invalid_pcm_stream")

    prefix_size = min(size, PREFIX_BYTES)
    prefix = source.read(prefix_size)
    if len(prefix) != prefix_size:
        raise ValueError("incomplete_pcm_stream")

    if size == prefix_size:
        return transcribe(wav_request(prefix, language))

    try:
        transcribe(wav_request(prefix, language))
    except ValueError:
        # A prefix can end mid-word or contain only silence. The full turn
        # still goes through the authoritative batch decoder.
        pass

    tail = source.read(size - prefix_size)
    if len(tail) != size - prefix_size:
        raise ValueError("incomplete_pcm_stream")
    return transcribe(wav_request(prefix + tail, language))


def transcribe_live_frames(frames, language, transcribe):
    if language not in ("es", "en", "auto"):
        raise ValueError("invalid_pcm_stream")
    samples = bytearray()
    decoded_prefix = False
    for frame in frames:
        if not frame or len(samples) + len(frame) > MAX_PCM_BYTES:
            raise ValueError("invalid_pcm_stream")
        samples.extend(frame)
        if not decoded_prefix and len(samples) >= PREFIX_BYTES:
            decoded_prefix = True
            try:
                transcribe(wav_request(samples[:PREFIX_BYTES], language))
            except ValueError:
                # Silence or a partial utterance is allowed before the final frame.
                pass
    if not samples or len(samples) % 2:
        raise ValueError("invalid_pcm_stream")
    return transcribe(wav_request(samples, language))
