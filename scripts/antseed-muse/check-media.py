"""Run inside the offline sidecar with the bundled speech fixture."""
import base64
import json
from pathlib import Path
import socket
import subprocess
from http.client import HTTPConnection
import tempfile

from media import SOCKET


def check(kind, data, expected=200):
    client = HTTPConnection("localhost", timeout=55)
    client.sock = socket.socket(socket.AF_UNIX)
    client.sock.settimeout(55)
    client.sock.connect(str(SOCKET))
    client.request("POST", "/" + kind, data)
    response = client.getresponse()
    assert response.status == expected, (kind, response.status)
    if expected == 200:
        result = json.load(response)
        if kind in ("wav", "mp3", "mp4"):
            assert "country" in result["text"].lower(), kind
        if kind in ("pdf", "mp4"):
            assert 1 <= len(result["images"]) <= 4
            assert all(base64.b64decode(i).startswith(b"\xff\xd8") for i in result["images"])
    client.close()
    print(kind, expected, flush=True)


check("pdf", b"bad", 422)
check("wav", b"bad", 422)
check("mp4", b"bad", 422)
check("pdf", b"""%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R >> endobj
4 0 obj << /Length 28 >> stream
1 0 0 rg 0 0 300 200 re f
endstream
endobj
trailer << /Root 1 0 R /Size 5 >>
%%EOF""")
for extension in ("wav", "mp3"):
    check(extension, Path("/app/samples/jfk." + extension).read_bytes())
with tempfile.TemporaryDirectory() as tmp:
    video = Path(tmp) / "sample.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "color=red:s=160x120:r=4",
                    "-i", "/app/samples/jfk.wav", "-shortest", "-c:v", "mpeg4", str(video)], check=True)
    check("mp4", video.read_bytes())
