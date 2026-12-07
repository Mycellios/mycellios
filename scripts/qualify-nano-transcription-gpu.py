"""Run Nano's private qualification with an exact production prepared GPU reservation."""

import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import sys
import time
import unicodedata


def canonical(text):
    without_accents = "".join(ch for ch in unicodedata.normalize("NFD", text.lower())
                              if not unicodedata.combining(ch))
    return " ".join(re.findall(r"[a-z0-9]+", without_accents)).replace("nueve", "9").replace("nine", "9")


def main():
    parser = argparse.ArgumentParser()
    for field in ("config", "runtime", "assets", "binaries", "fixtures", "output"):
        parser.add_argument("--" + field, type=Path, required=True)
    args = parser.parse_args()
    cfg = json.loads(args.config.read_text(encoding="utf-8-sig"))
    sys.path.insert(0, str(args.runtime.resolve()))
    from nano_transcription_service import NANO_MODEL, NanoCudaEngine, PRECISION
    from replica_gpu_guard import GpuReservationGuard

    class PreparedGuard(GpuReservationGuard):
        def check(self, force=False):
            now = self.clock()
            self.owner_check(now)
            rows = self.fetch()["data"]["reservations"]
            matches = [row for row in rows if row["id"] == cfg["qualificationReservationId"]]
            if len(matches) != 1:
                raise ValueError("nano_qualification_reservation_missing")
            row = matches[0]
            if (row["status"] != "prepared" or row["modelId"] != NANO_MODEL
                    or not now + 20000 < row["expiresAt"] <= now + 185000
                    or len(row["stages"]) != 1 or row["stages"][0]["nodeId"] != cfg["nodeId"]
                    or row["stages"][0]["memoryMiB"] != 2048):
                raise ValueError("nano_qualification_reservation_invalid")
            return row

    guard = PreparedGuard(cfg)
    engine = NanoCudaEngine(args.assets, args.binaries, guard)
    rows = []
    try:
        for language, phrase in [
            ("es", "buenos dias la reunion empieza manana a las 9"),
            ("en", "the meeting starts at 9 tomorrow morning"),
        ]:
            raw = (args.fixtures / f"canary-{language}.wav").read_bytes()
            digest = hashlib.sha256(raw).hexdigest()
            if digest != cfg["qualificationAudioSha256"][language]:
                raise ValueError("nano_canary_audio_changed")
            for requested in (language, language, "auto"):
                start = time.monotonic()
                result = engine.transcribe({
                    "schema": "mycellios-transcription-input/1", "language": requested,
                    "audio": {"format": "wav", "sha256": digest, "data": base64.b64encode(raw).decode("ascii")},
                })
                envelope = json.loads(result["content"])
                if envelope["language"] != language or canonical(envelope["text"]) != phrase:
                    raise ValueError("nano_canary_phrase_or_language_mismatch")
                rows.append({"language": language, "requestedLanguage": requested,
                             "audioSha256": digest, "textSha256": hashlib.sha256(envelope["text"].encode()).hexdigest(),
                             "elapsedMs": round(1000 * (time.monotonic() - start)),
                             "inputTokens": result["input_tokens"], "expectedPhraseMatched": True})
        guard.check(force=True)
    finally:
        engine.close()
    proof = {"backend": "cuda", "precision": PRECISION, "tf32": False,
             "device": engine.device, "nodeId": cfg["nodeId"], "modelDigest": engine.digest,
             "sourceSha256": cfg["gpuCoreSourceSha256"], "artifactsSha256": engine.artifacts,
             "reservationId": cfg["qualificationReservationId"], "rows": rows}
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(proof, output, indent=2)
    print(json.dumps({"passed": True, "samples": len(rows)}))


if __name__ == "__main__":
    main()
