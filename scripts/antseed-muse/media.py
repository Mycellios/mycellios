"""Offline, single-request media converter. Only the bridge mounts its socket."""
import base64
import hashlib
import json
import os
from pathlib import Path
from socketserver import UnixStreamServer
from http.server import BaseHTTPRequestHandler
import subprocess
import tempfile
import time

import pypdfium2 as pdfium

SOCKET = Path("/run/muse/convert.sock")
FORMATS = {"wav": "wav", "mp3": "mp3", "mp4": "mov", "webm": "matroska"}
FF = ["ffmpeg", "-nostdin", "-v", "error", "-threads", "2", "-filter_threads", "1"]


def convert(kind, data, root):
    deadline = time.monotonic() + 45

    def run(args, stdin=None):
        return subprocess.run(args, cwd=root, input=stdin, check=True,
                              timeout=max(0.1, deadline - time.monotonic()),
                              stderr=subprocess.DEVNULL, stdout=subprocess.PIPE).stdout

    images = []
    text = ""
    if kind == "pdf":
        with pdfium.PdfDocument(data) as doc:
            if not 1 <= len(doc) <= 4:
                raise ValueError()
            for page in doc:
                scale = 1280 / max(page.get_size())
                bitmap = page.render(scale=scale, force_bitmap_format=pdfium.raw.FPDFBitmap_BGR)
                size = f"{bitmap.width}x{bitmap.height}"
                pixels = bytes(bitmap.buffer)
                if bitmap.stride != bitmap.width * 3:
                    pixels = b"".join(pixels[i:i + bitmap.width * 3]
                                      for i in range(0, len(pixels), bitmap.stride))
                images.append(run(FF + ["-f", "rawvideo", "-pix_fmt", "bgr24", "-s", size,
                                        "-i", "pipe:0", "-frames:v", "1", "-f", "mjpeg", "-"], pixels))
                bitmap.close()
                page.close()
    else:
        (root / "input").write_bytes(data)
        source = ["-protocol_whitelist", "file", "-f", FORMATS[kind], "-i", "input"]
        info = json.loads(run(["ffprobe", "-v", "error", "-show_entries",
                               "format=duration:stream=codec_type,width,height", "-of", "json"] + source))
        duration = float(info["format"]["duration"])
        if not 0 < duration <= 60 or len(info["streams"]) > 8:
            raise ValueError()
        if kind in ("mp4", "webm"):
            video = next(s for s in info["streams"] if s["codec_type"] == "video")
            if video["width"] * video["height"] > 9_000_000:
                raise ValueError()
            for index in range(4):
                jpg = run(FF + ["-ss", str(duration * index / 4)] + source +
                          ["-map", "0:v:0", "-frames:v", "1", "-vf",
                           "scale=896:896:force_original_aspect_ratio=decrease", "-f", "mjpeg", "-"])
                if jpg:
                    images.append(jpg)
            if not images:
                raise ValueError()
        if any(s["codec_type"] == "audio" for s in info["streams"]):
            run(FF + source + ["-map", "0:a:0", "-t", "60", "-ar", "16000", "-ac", "1", "voice.wav"])
            text = run(["/app/build/bin/whisper-cli", "-m", "/model.bin", "-l", "auto",
                        "-t", "2", "-nt", "-np", "-f", "voice.wav"]).decode().strip()
        if not images and not text:
            raise ValueError()
    if len(text.encode()) > 32000 or sum(map(len, images)) > 2900000:
        raise ValueError()
    return {"images": [base64.b64encode(i).decode() for i in images], "text": text}


class Handler(BaseHTTPRequestHandler):
    timeout = 8

    def log_message(self, *_):
        pass

    def do_POST(self):
        try:
            length = int(self.headers["Content-Length"])
            if self.path[1:] not in (*FORMATS, "pdf") or not 0 < length <= 3145728:
                raise ValueError()
            data = self.rfile.read(length)
            if len(data) != length:
                raise ValueError()
            with tempfile.TemporaryDirectory() as directory:
                body = json.dumps(convert(self.path[1:], data, Path(directory))).encode()
        except Exception:
            self.send_response(422)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    if hashlib.sha256(Path("/model.bin").read_bytes()).hexdigest() != "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe":
        raise SystemExit("Invalid model")
    os.umask(0o077)
    SOCKET.unlink(missing_ok=True)
    with UnixStreamServer(str(SOCKET), Handler) as server:
        server.serve_forever()
