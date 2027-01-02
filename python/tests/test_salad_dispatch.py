"""Private Salad dispatch against three local fakes (loopback only, no model or GPU)."""
import contextlib
import http.client
import io
import json
from pathlib import Path
import ssl
import tempfile
import threading
import time
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from distributed_runtime import salad_dispatch as sd

SALAD, BEARER = "S" * 32, "C" * 32
HOSTS = {"q.salad.cloud": "qwen4", "c.salad.cloud": "cyber", "m.salad.cloud": "media"}
PNG = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" + (64).to_bytes(4, "big") + (64).to_bytes(4, "big") + b"x" * 40
MP4 = b"\0\0\0\x18ftypisom" + b"v" * 200_000
state, log, jobs, active = {}, [], {}, {"now": 0, "peak": 0}
lock = threading.Lock()

class Fake(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, code, body=b"", kind="application/json", extra=(), length=None):
        self.send_response(code)
        for k, v in extra: self.send_header(k, v)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body) if length is None else length))
        self.send_header("Connection", "close")
        self.end_headers(); self.wfile.write(body); self.close_connection = True
    def chunk(self, data):
        self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data)); self.wfile.flush()
    def authorized(self):
        node = self.server.node
        auth, salad = self.headers.get("Authorization"), self.headers.get("Salad-Api-Key")
        log.append((node, self.command, self.path, auth, salad))
        return (auth == "Bearer " + BEARER and salad is None) if node == "cyber" else (salad == SALAD and auth is None)
    def do_GET(self):
        if not self.authorized(): return self.send(401)
        node = self.server.node
        if self.path == "/jobs/ready":
            return self.send(409 if state.get("phase") == "video" else 200, b'{"ready":true}' )
        if self.path.startswith("/jobs/"):
            key = self.path[6:]
            if key not in jobs: return self.send(404)
            job = jobs[key]
            if job["pending"] > 0: job["pending"] -= 1; return self.send(202)
            if state.get("media") == "failed": return self.send(410, extra=[("X-Job-Id", key)])
            data, mime = (PNG, "image/png") if job["kind"] == "image" else (MP4, "video/mp4")
            if state.get("media") == "truncated" and not job.get("cut"):
                job["cut"] = True
                return self.send(200, data[:20], mime, [("X-Job-Id", key)], length=len(data))
            return self.send(200, data, mime, [("X-Job-Id", key)])
        model = "qwen4-3090" if node == "qwen4" else "qwen4-cyber-3090"
        spec = sd.LLAMA[node]
        if self.path == "/v1/models":
            return self.send(200, json.dumps({"data": [{"id": model, "meta": {"n_ctx": 131072}}]}).encode())
        if self.path == "/props":
            name = state.get("file", spec["file"])
            return self.send(200, json.dumps({"model_path": name, "total_slots": spec["slots"], "modalities": {"vision": spec["vision"]}}).encode())
        if self.path == "/metrics":
            return self.send(200, ("# HELP llamacpp:requests_processing x\nllamacpp:requests_processing %d\nllamacpp:requests_deferred 0\n" % state.get("processing", 0)).encode(), "text/plain")
        self.send(404)
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if not self.authorized(): return self.send(401)
        node = self.server.node
        if self.path == "/jobs":
            value = json.loads(body)
            assert set(value) == {"id", "kind", "prompt"} and str(uuid.UUID(value["id"], version=4)) == value["id"] and len(body) <= 32000
            if state.get("media") == "409": return self.send(409)
            jobs[value["id"]] = {"kind": value["kind"], "pending": 2}
            if state.get("media") == "drop": self.close_connection = True; return  # accepted, reply lost
            return self.send(202)
        value = json.loads(body)
        assert value["cache_prompt"] is False and value["stream"] is True
        state["body"] = value
        mode = state.get("chat", "ok")
        if mode == "drop": self.close_connection = True; return
        if mode in ("429", "500"): return self.send(int(mode))
        with lock: active["now"] += 1; active["peak"] = max(active["peak"], active["now"])
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Transfer-Encoding", "chunked")
            self.send_header("Connection", "close"); self.end_headers()
            self.close_connection = True
            def event(**extra):
                return ("data: " + json.dumps({"model": value["model"], **extra}) + "\n\n").encode()
            self.chunk(b":\n\n")  # SSE ping is not content
            self.chunk(event(choices=[{"delta": {"role": "assistant", "content": None}, "finish_reason": None}]))
            if mode == "hang":
                for _ in range(100): time.sleep(0.1); self.chunk(b":\n\n")
            time.sleep(0.3)
            whole = event(choices=[{"delta": {"content": "Hola "}, "finish_reason": None}])
            self.chunk(whole[:11]); self.chunk(whole[11:])
            if mode == "cut": return
            if mode == "nodone": self.wfile.write(b"0\r\n\r\n"); return
            time.sleep(0.2)
            self.chunk(event(choices=[{"delta": {"content": "mundo"}, "finish_reason": None}]))
            self.chunk(event(choices=[{"delta": {}, "finish_reason": "stop"}]))
            self.chunk(event(choices=[], usage={"prompt_tokens": 7, "completion_tokens": 5}, timings={"predicted_per_second": 42.5}))
            self.chunk(b"data: [DONE]\n\n"); self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionError, ssl.SSLError):
            pass
        finally:
            with lock: active["now"] -= 1


def scenario(work, connect):
    def private(name, value, mode=0o600):
        path = work / name; path.write_text(value if isinstance(value, str) else json.dumps(value)); path.chmod(mode); return str(path)
    cfg = private("public.json", {"qwen": "https://q.salad.cloud", "media": "https://m.salad.cloud", "key": SALAD})
    cyb = private("cyber.json", {"cyber": "https://c.salad.cloud", "key": BEARER})
    prompt = private("prompt.txt", "Saluda")

    def cli(*argv, reset=True, **behaviour):
        if reset: state.clear(); log.clear(); jobs.clear()
        state.update(behaviour)
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = sd.main(list(argv), connect=connect)
        text = out.getvalue() + err.getvalue()
        assert SALAD not in text and BEARER not in text, "secret printed"
        return code, json.loads(out.getvalue())

    def posts(): return [entry for entry in log if entry[1] == "POST"]
    PUB, ALL = ("--config", cfg), ("--config", cfg, "--cyber-config", cyb)
    def ok(name, condition, detail=None):
        assert condition, f"{name}: {detail}"

    code, r = cli("plan")
    v = r["placement"]["video"]["stages"]
    ok("plan", code == 0 and [s["stage"] for s in v] == ["image", "video"]
       and v[1]["minimum_ram_bytes"] == 30_733_997_492 - 24 * 2**30 and v[0]["minimum_ram_bytes"] == 0
       and r["placement"]["qwen4"]["stages"][0]["minimum_ram_bytes"] == 32_939_362_848 - 24 * 2**30, r)

    code, r = cli(*ALL, "ready", "qwen4", "cyber", "image")
    ok("ready-three-nodes", code == 0 and r["ok"], r)

    # Public models never read the Cyber file, even when a broken one is passed.
    code, r = cli("--config", cfg, "--cyber-config", "/nonexistent", "run", "--model", "qwen4", "--prompt-file", prompt)
    ok("chat-qwen4", code == 0 and r["content"] == "Hola mundo" and r["completion_tokens"] == 5 and r["node_tokens_per_second"] == 42.5
       and 0.28 <= r["first_content_seconds"] < r["total_seconds"] and r["client_tokens_per_second"] and len(posts()) == 1, r)
    ok("public-auth-only-salad", all(entry[3] is None and entry[4] == SALAD and entry[0] != "cyber" for entry in log), log)

    code, r = cli(*ALL, "run", "--model", "cyber", "--prompt-file", prompt)
    ok("chat-cyber-bearer-only", code == 0 and r["content"] == "Hola mundo" and len(posts()) == 1 and all(e[0] == "cyber" and e[3] == "Bearer " + BEARER and e[4] is None for e in log), (r, log))

    image = private("in.png", "x"); Path(image).write_bytes(PNG)
    code, r = cli(*PUB, "run", "--model", "qwen4", "--prompt-file", prompt, "--image", image)
    ok("chat-image-input", code == 0 and state["body"]["messages"][-1]["content"][1]["image_url"]["url"].startswith("data:image/png;base64,"), r)

    for name, behaviour, error in (("model-mismatch", {"file": "other.gguf"}, "model_mismatch"),
                                   ("node-busy", {"processing": 4}, "node_busy")):
        code, r = cli(*PUB, "run", "--model", "qwen4", "--prompt-file", prompt, **behaviour)
        ok(name, code == 1 and r["error"] == error and r["submitted"] == "no" and not posts(), r)

    for mode, error, submitted in (("429", "node_refused", "no"), ("500", "node_failed", "unknown"),
                                   ("drop", "transport_failed", "unknown"), ("cut", "transport_failed", "yes"), ("nodone", "response_incomplete", "yes")):
        code, r = cli(*PUB, "run", "--model", "qwen4", "--prompt-file", prompt, chat=mode)
        ok("chat-" + mode + "-no-replay", code == 1 and r["error"] == error and r["submitted"] == submitted and len(posts()) == 1, r)

    started = time.monotonic()
    code, r = cli("--timeout", "1", *PUB, "run", "--model", "qwen4", "--prompt-file", prompt, chat="hang")
    ok("hard-deadline-despite-pings", code == 1 and r["submitted"] == "yes" and time.monotonic() - started < 3 and len(posts()) == 1, (r, time.monotonic() - started))

    code, r = cli(*PUB, "run", "--model", "image", "--prompt-file", prompt, "--out", str(work / "a.png"))
    ok("media-image", code == 0 and (work / "a.png").read_bytes() == PNG and (work / "a.png").stat().st_mode & 0o777 == 0o600 and len(posts()) == 1, r)
    code, r = cli(*PUB, "run", "--model", "image", "--prompt-file", prompt, "--out", str(work / "a.png"))
    ok("media-never-overwrites", code == 1 and r["error"] == "output_unusable" and not log, r)

    code, r = cli(*PUB, "run", "--model", "video", "--prompt-file", prompt, "--out", str(work / "drop.mp4"), media="drop")
    ok("media-lost-reply-polled", code == 0 and (work / "drop.mp4").read_bytes() == MP4 and len(posts()) == 1, r)
    code, r = cli(*PUB, "run", "--model", "video", "--prompt-file", prompt, "--out", str(work / "cut.mp4"), media="truncated")
    ok("media-truncated-download-reread", code == 0 and (work / "cut.mp4").read_bytes() == MP4 and len(posts()) == 1, r)
    for mode, error, submitted in (("409", "node_refused", "no"), ("failed", "job_failed", "yes")):
        code, r = cli(*PUB, "run", "--model", "image", "--prompt-file", prompt, "--out", str(work / (mode + ".png")), media=mode)
        ok("media-" + mode, code == 1 and r["error"] == error and r["submitted"] == submitted and r["job_id"] and len(posts()) == 1, r)
    code, r = cli(*PUB, "run", "--model", "image", "--prompt-file", prompt, "--out", str(work / "busy.png"), phase="video")
    ok("media-busy", code == 1 and r["error"] == "node_busy" and not posts(), r)

    code, r = cli("--timeout", "1", *PUB, "run", "--model", "image", "--prompt-file", prompt, "--out", str(work / "later.png"))
    state.clear(); log.clear()
    for job in jobs.values(): job["pending"] = 10_000
    state.clear(); jobs.clear()
    key = str(uuid.uuid4()); jobs[key] = {"kind": "image", "pending": 10_000}
    code, r = cli("--timeout", "1", *PUB, "poll", "--kind", "image", "--job-id", key, "--out", str(work / "p.png"), reset=False)
    ok("poll-pending-keeps-id", code == 1 and r["error"] == "job_pending" and r["job_id"] == key and r["submitted"] == "yes" and not posts(), r)
    jobs[key]["pending"] = 0
    code, r = cli(*PUB, "poll", "--kind", "image", "--job-id", key, "--out", str(work / "p.png"), reset=False)
    ok("poll-resumes-without-resend", code == 0 and (work / "p.png").read_bytes() == PNG and not posts(), r)
    code, r = cli(*PUB, "poll", "--kind", "image", "--job-id", str(uuid.uuid4()), "--out", str(work / "n.png"))
    ok("poll-unknown-job", code == 1 and r["error"] == "job_not_found" and r["submitted"] == "unknown", r)

    tasks = private("batch.json", {"tasks": [
        {"model": "video", "prompt": "v", "out": str(work / "b.mp4")},
        {"model": "qwen4", "prompt": "uno"}, {"model": "cyber", "prompt": "dos"},
        {"model": "image", "prompt": "i", "out": str(work / "b.png")}]})
    active["peak"] = 0
    code, r = cli(*ALL, "batch", tasks)
    media = [json.dumps(e) for e in log if e[0] == "media" and e[1] == "POST"]
    ok("batch-three-nodes", code == 0 and [x["model"] for x in r["results"]] == ["video", "qwen4", "cyber", "image"] and len(posts()) == 4, r)
    ok("batch-llm-nodes-in-parallel", active["peak"] == 2, active)
    ok("batch-image-before-video", [j["kind"] for j in jobs.values()] == ["image", "video"], jobs)

    bad = private("bad.json", {"tasks": [{"model": "qwen4", "prompt": "ok"}, {"model": "cyber", "prompt": "x", "images": [image]}]})
    code, r = cli(*ALL, "batch", bad)
    ok("batch-validated-before-sending", code == 1 and r["error"] == "input_invalid" and not log, r)
    for name, task in (("fd-as-image", {"model": "qwen4", "prompt": "x", "images": [0]}), ("unhashable-model", {"model": [], "prompt": "x"}),
                       ("surrogate", {"model": "qwen4", "prompt": "\ud800"}), ("huge", {"model": "qwen4", "prompt": "x" * 129_025}),
                       ("max-output", {"model": "qwen4", "prompt": "x", "max_tokens": 4097}), ("media-long", {"model": "image", "prompt": "x" * 4001, "out": str(work / "z")})):
        try:
            sd.prepare(task); ok(name, False)
        except sd.DispatchError:
            ok(name, True)

    for name, value, mode, error in (
            ("group-readable", {"qwen": "https://q.salad.cloud", "key": SALAD}, 0o644, "config_not_private"),
            ("foreign-host", {"qwen": "https://evil.example", "key": SALAD}, 0o600, "config_invalid"),
            ("same-host", {"qwen": "https://q.salad.cloud", "media": "https://q.salad.cloud", "key": SALAD}, 0o600, "config_invalid"),
            ("cyber-in-public", {"qwen": "https://q.salad.cloud", "cyber": "https://c.salad.cloud", "key": SALAD}, 0o600, "config_invalid")):
        code, r = cli("--config", private(name + ".json", value, mode), "run", "--model", "qwen4", "--prompt-file", prompt)
        ok("config-" + name, code == 1 and r["error"] == error and not log, r)
    reused = private("reused.json", {"cyber": "https://c.salad.cloud", "key": SALAD})
    code, r = cli("--config", cfg, "--cyber-config", reused, "run", "--model", "cyber", "--prompt-file", prompt)
    ok("config-shared-key-refused", code == 1 and r["error"] == "config_invalid" and not log, r)
    code, r = cli(*PUB, "run", "--model", "cyber", "--prompt-file", prompt)
    ok("cyber-needs-own-config", code == 1 and r["error"] == "config_missing" and not log, r)
    default = sd._connect("q.salad.cloud")
    ok("production-transport-is-verified-https", isinstance(default, http.client.HTTPSConnection) and default.port == 443
       and default._context.verify_mode == ssl.CERT_REQUIRED and default._context.check_hostname)


class SaladDispatchTest(unittest.TestCase):
    def test_dispatch_against_three_nodes(self):
        ports, servers = {}, []
        for host, node in HOSTS.items():
            server = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
            server.node = node
            server.handle_error = lambda *a: None
            ports[host] = server.server_address[1]
            servers.append(server)
            threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as directory, \
                    mock.patch.object(sd, "POLL_SECONDS", 0.05), mock.patch.object(sd, "POLL_LIMIT", 5):
                scenario(Path(directory), lambda host: http.client.HTTPConnection("127.0.0.1", ports[host], timeout=5))
        finally:
            for server in servers:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
