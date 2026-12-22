"""Offline CPU inference with the pinned KittenML 0.9.9 ONNX backend."""
from types import SimpleNamespace

import numpy as np
from kittenml.kittentts2_tiny.frontend.espeak import EspeakFallback
from kittenml.kittentts2_tiny.frontend.phonemize_v2 import fold_extra
from kittenml.kittentts2_tiny.model import GAP_S, KittenTTS2Tiny

model = KittenTTS2Tiny("/models", weights="int4", threads=2)
model._session("en")
english = EspeakFallback(british=False)


class InvalidText(ValueError):
    pass


def phonemes(text, language):
    # Use the packaged lightweight fallback to avoid a second neural model.
    if language == "en":
        return [fold_extra(english(SimpleNamespace(text=text))[0] or "")]
    return model.phonemize(text, language)


def synthesize(text, language):
    lang, voice = model.resolve_voice(None, language)
    parts = phonemes(text, lang)
    counts = [len(model._tokens(part)) for part in parts]
    if not counts or min(counts) <= 3 or sum(counts) > 512:
        raise InvalidText("Invalid phoneme length")
    audio = []
    for index, part in enumerate(parts):
        if index:
            audio.append(np.zeros(int(GAP_S * model.sample_rate), dtype=np.float32))
        audio.append(model._chunk(lang, voice, part, 1.0, keep_start=index == 0))
    return np.concatenate(audio), voice, sum(counts)
