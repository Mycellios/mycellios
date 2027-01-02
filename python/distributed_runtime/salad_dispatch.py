"""Private operator dispatch to three fixed SaladCloud RTX 3090 nodes.

Opt-in: nothing leaves this machine without an explicit private configuration
file. There is no listener and no HTTP route, the coordinator never imports
this module and the packaged product does not ship it. Customer traffic keeps
using the paid gateway.

Each node has its own GPU and RAM; memory is never pooled between them.

  qwen4  llama.cpp `qwen4-3090`, Salad key           POST /v1/chat/completions
  cyber  llama.cpp `qwen4-cyber-3090`, own bearer    POST /v1/chat/completions
  media  image and video worker, Salad key           POST /jobs, GET /jobs/{uuid}

A generation is sent at most once. If the transport fails after the request
left, its outcome is reported as unknown. Media is recovered only by polling
the same job id.

Usage, from `python/`: `python -m distributed_runtime.salad_dispatch --help`.
"""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import re
import socket
import ssl
import stat
import sys
import threading
import time
import uuid

GIB = 2**30
VRAM = 24 * GIB
NODE_RAM = {"qwen4": 24 * GIB, "cyber": 24 * GIB, "media": 16 * GIB}
NODE_OF = {"qwen4": "qwen4", "cyber": "cyber", "image": "media", "video": "media"}
# Bytes of the pinned weight files. Each node checks their SHA-256 when it boots;
# this client cannot verify them remotely.
WEIGHTS = {"qwen4": 32_939_362_848, "cyber": 31_885_045_600,
           "image": 24_256_592_728, "video": 30_733_997_492}
LLAMA = {
    "qwen4": {"alias": "qwen4-3090", "file": "Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf",
              "slots": 4, "vision": True},
    "cyber": {"alias": "qwen4-cyber-3090", "file": "Qwen4-35B-A3B-Cyber-IQ4_XS.gguf",
              "slots": 2, "vision": False},
}
CONTEXT, MARGIN, IMAGE_TOKENS = 131072, 1024, 1024
MAX_OUTPUT = 4096
MAX_IMAGE_FILE = 3 * 1024 * 1024
MAX_STREAM, MAX_LINE, MAX_CONTENT = 16 * 1024 * 1024, 1024 * 1024, 1024 * 1024
RESULTS = {"image": (8 * 1024 * 1024, "image/png"), "video": (20 * 1024 * 1024, "video/mp4")}
ORIGIN = re.compile(r"https://([a-z0-9-]+\.salad\.cloud)")
SECRET = re.compile(r"[!-~]{16,512}")
IDLE_SECONDS, POLL_SECONDS, POLL_LIMIT = 120, 3, 20
TRANSIENT = {"node_unreachable", "transport_failed", "node_not_ready", "node_busy"}


class DispatchError(Exception):
    """A fixed code, never upstream text, so nothing private reaches a log."""

    def __init__(self, code, submitted="no", job_id=None, status=None):
        super().__init__(code)
        self.code, self.submitted, self.job_id, self.status = code, submitted, job_id, status

    def report(self):
        extra = {"job_id": self.job_id, "http_status": self.status}
        return {"ok": False, "error": self.code, "submitted": self.submitted,
                **{name: value for name, value in extra.items() if value is not None}}


def placement(model):
    """Fit one model's weights in its own node. Stages load one after another.

    `minimum_ram_bytes` is what cannot fit in VRAM; the node runtime decides the
    real split. KV cache, activations and the OS are not counted.
    """
    node = NODE_OF[model]
    stages = []
    for stage in ("image", "video") if model == "video" else (model,):
        size = WEIGHTS[stage]
        spill = max(0, size - VRAM)
        if spill > NODE_RAM[node]:
            raise DispatchError("does_not_fit")
        stages.append({"stage": stage, "weights_bytes": size, "minimum_ram_bytes": spill,
                       "headroom_bytes": VRAM + NODE_RAM[node] - size})
    return {"node": node, "vram_bytes": VRAM, "ram_bytes": NODE_RAM[node], "stages": stages}


# Configuration and transport.

def _connect(host):
    return http.client.HTTPSConnection(host, timeout=10, context=ssl.create_default_context())


class Target:
    def __init__(self, host, headers, connect):
        self.host, self.headers, self.connect = host, headers, connect


def _private_json(path):
    try:
        info = os.stat(path)
        if (not stat.S_ISREG(info.st_mode) or info.st_size > 4096
                or (os.name == "posix" and info.st_mode & 0o077)):
            raise DispatchError("config_not_private")
        value = json.loads(Path(path).read_text("utf-8"))
    except (OSError, ValueError):
        raise DispatchError("config_unreadable") from None
    if not isinstance(value, dict):
        raise DispatchError("config_invalid")
    return value


def load_targets(models, config=None, cyber_config=None, connect=_connect):
    """Build only the targets `models` need. Public models never read Cyber auth.

    `config` is {"qwen", "media", "key"}, as in the coordinator's private shared
    GPU settings. `cyber_config` is {"cyber", "key"} and stays a separate file.
    """
    nodes = {NODE_OF[model] for model in models}
    if (nodes - {"cyber"} and not config) or ("cyber" in nodes and not cyber_config):
        raise DispatchError("config_missing")
    hosts, keys, targets = [], [], {}
    for path, names, wanted in ((config, {"qwen": "qwen4", "media": "media"}, True),
                                (cyber_config, {"cyber": "cyber"}, "cyber" in nodes)):
        if not path or not wanted:
            continue
        value = _private_json(path)
        key = value.pop("key", None)
        if not isinstance(key, str) or not SECRET.fullmatch(key) or set(value) - set(names):
            raise DispatchError("config_invalid")
        keys.append(key)
        for name, url in value.items():
            match = ORIGIN.fullmatch(url) if isinstance(url, str) else None
            if not match:
                raise DispatchError("config_invalid")
            node = names[name]
            hosts.append(match[1])
            # The account key never reaches the Cyber node, which has no Salad auth.
            headers = ({"Authorization": "Bearer " + key} if node == "cyber"
                       else {"Salad-Api-Key": key})
            targets[node] = Target(match[1], headers, connect)
    if nodes - set(targets) or len(set(hosts)) != len(hosts) or len(set(keys)) != len(keys):
        raise DispatchError("config_invalid")
    return targets


def _abort(sock):
    try:
        socket.socket.shutdown(sock, socket.SHUT_RDWR)
    except OSError:
        pass


@contextmanager
def _exchange(target, method, path, body, deadline, idle):
    """One request: no redirect, proxy or retry. The socket dies at `deadline`."""
    connection = target.connect(target.host)
    timer = None
    try:
        try:
            connection.connect()
        except (OSError, http.client.HTTPException):
            raise DispatchError("node_unreachable") from None  # Nothing was sent.
        sock = connection.sock
        sock.settimeout(idle)
        timer = threading.Timer(max(0.0, deadline - time.monotonic()), _abort, (sock,))
        timer.daemon = True
        timer.start()
        try:
            connection.request(method, path, body=body, headers={
                **target.headers, "Content-Type": "application/json", "User-Agent": "mycellios-operator"})
            yield connection.getresponse()
        except (OSError, http.client.HTTPException):
            raise DispatchError("transport_failed", "unknown") from None
    finally:
        if timer:
            timer.cancel()
        connection.close()


def _bounded(response, limit):
    data = response.read(limit + 1)
    if len(data) > limit:
        raise DispatchError("response_too_large", "unknown")
    return data


def _get(target, path, limit):
    try:
        with _exchange(target, "GET", path, None, time.monotonic() + 10, 10) as response:
            if response.status in (401, 403):
                raise DispatchError("auth_rejected", status=response.status)
            if response.status != 200:
                raise DispatchError("node_not_ready", status=response.status)
            return _bounded(response, limit)
    except DispatchError as error:
        raise DispatchError(error.code, status=error.status) from None  # Reads submit nothing.


# Readiness and capacity.

def _check_llama(target, model):
    spec = LLAMA[model]
    try:
        catalog = json.loads(_get(target, "/v1/models", 64 * 1024))
        entry = next((item for item in catalog["data"] if item["id"] == spec["alias"]), None)
        props = json.loads(_get(target, "/props", 512 * 1024))
        gauges = dict(re.findall(r"^llamacpp:(requests_processing|requests_deferred) (\d+)\s*$",
                                 _get(target, "/metrics", 64 * 1024).decode(), re.MULTILINE))
        pinned = (entry is not None and entry["meta"]["n_ctx"] == CONTEXT
                  and Path(props["model_path"]).name == spec["file"]
                  and props["total_slots"] == spec["slots"]
                  and (not spec["vision"] or props["modalities"]["vision"] is True))
        busy = (int(gauges["requests_processing"]) >= spec["slots"]
                or int(gauges["requests_deferred"]) > 0)
    except (KeyError, TypeError, ValueError):
        raise DispatchError("node_contract_mismatch") from None
    if not pinned:
        raise DispatchError("model_mismatch")
    if busy:
        raise DispatchError("node_busy")


def _check_media(target):
    try:
        ready = json.loads(_get(target, "/jobs/ready", 1024))["ready"]
    except DispatchError as error:
        if error.status == 409:
            raise DispatchError("node_busy") from None
        raise
    except (KeyError, TypeError, ValueError):
        raise DispatchError("node_contract_mismatch") from None
    if ready is not True:
        raise DispatchError("node_not_ready")


def check_ready(target, model, wait=0):
    """Read-only. Optionally wait up to `wait` seconds for a cold or busy node."""
    end = time.monotonic() + wait
    while True:
        try:
            return _check_llama(target, model) if model in LLAMA else _check_media(target)
        except DispatchError as error:
            if error.code not in TRANSIENT or time.monotonic() >= end:
                raise
        time.sleep(POLL_SECONDS)


# Inputs.

def _fits(width, height):
    return 0 < width <= 4096 and 0 < height <= 4096 and width * height <= 9_000_000


def _image_part(path):
    try:
        with open(os.fspath(path), "rb") as stream:  # Never a file descriptor number.
            data = stream.read(MAX_IMAGE_FILE + 1)
    except (OSError, TypeError, ValueError):
        raise DispatchError("input_invalid") from None
    kind = None
    if len(data) <= MAX_IMAGE_FILE:
        if data[:16] == b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" and len(data) >= 24:
            if _fits(int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")):
                kind = "png"
        elif data[:2] == b"\xff\xd8":
            at = 2
            while at + 9 < len(data) and data[at] == 0xFF and data[at + 1] not in (0xD9, 0xDA):
                size = int.from_bytes(data[at + 2:at + 4], "big")
                if data[at + 1] in (0xC0, 0xC1, 0xC2):
                    if _fits(int.from_bytes(data[at + 7:at + 9], "big"),
                             int.from_bytes(data[at + 5:at + 7], "big")):
                        kind = "jpeg"
                    break
                if size < 2:
                    break
                at += size + 2
    if not kind:
        raise DispatchError("input_invalid")
    url = f"data:image/{kind};base64," + base64.b64encode(data).decode()
    return {"type": "image_url", "image_url": {"url": url}}


def _check_output(path):
    if not isinstance(path, str) or not path or os.path.lexists(path) or not Path(path).parent.is_dir():
        raise DispatchError("output_unusable")


def prepare(task):
    """Validate one task completely before anything leaves this machine."""
    if not isinstance(task, dict) or not isinstance(task.get("model"), str) or task["model"] not in NODE_OF:
        raise DispatchError("input_invalid")
    model, prompt = task["model"], task.get("prompt")
    allowed = {"model", "prompt"} | ({"system", "images", "max_tokens"} if model in LLAMA else {"out"})
    if set(task) - allowed or not isinstance(prompt, str) or not prompt.strip():
        raise DispatchError("input_invalid")
    placement(model)
    try:
        prompt.encode()
    except UnicodeError:
        raise DispatchError("input_invalid") from None
    if model not in LLAMA:
        if len(prompt) > 4000:
            raise DispatchError("input_too_large")
        _check_output(task.get("out"))
        return {"model": model, "prompt": prompt, "out": task["out"]}
    system, images = task.get("system", ""), task.get("images", [])
    max_tokens = task.get("max_tokens", 1024)
    if (type(max_tokens) is not int or not 1 <= max_tokens <= MAX_OUTPUT or not isinstance(system, str)
            or not isinstance(images, list) or len(images) > (4 if LLAMA[model]["vision"] else 0)):
        raise DispatchError("input_invalid")
    # A token covers at least one byte, so this byte bound cannot overflow the window.
    if len((prompt + system).encode("utf-8", "replace")) > (
            CONTEXT - max_tokens - MARGIN - IMAGE_TOKENS * len(images)):
        raise DispatchError("input_too_large")
    content = [{"type": "text", "text": prompt}, *map(_image_part, images)] if images else prompt
    messages = [{"role": "system", "content": system}] if system else []
    try:
        body = json.dumps({
            "model": LLAMA[model]["alias"], "messages": [*messages, {"role": "user", "content": content}],
            "max_tokens": max_tokens, "stream": True, "stream_options": {"include_usage": True},
            "cache_prompt": False}, ensure_ascii=False).encode()
    except UnicodeError:
        raise DispatchError("input_invalid") from None
    return {"model": model, "body": body, "max_tokens": max_tokens}


# Chat.

def _lines(response):
    buffer, total = b"", 0
    while chunk := response.read1(65536):
        total += len(chunk)
        *lines, buffer = (buffer + chunk).split(b"\n")
        if total > MAX_STREAM or len(buffer) > MAX_LINE:
            raise DispatchError("response_too_large")
        yield from lines


def _chat(target, job, timeout):
    alias = LLAMA[job["model"]]["alias"]
    content, size, done, accepted = [], 0, False, False
    first = last = finish = usage = timings = None
    sent = time.monotonic()
    try:
        with _exchange(target, "POST", "/v1/chat/completions", job["body"],
                       sent + timeout, IDLE_SECONDS) as response:
            if response.status != 200:
                refused = response.status in (400, 401, 403, 429)
                raise DispatchError("node_refused" if refused else "node_failed",
                                    "no" if refused else "unknown", status=response.status)
            accepted = True
            if response.headers.get_content_type() != "text/event-stream":
                raise DispatchError("response_invalid")
            for line in _lines(response):
                if not line.startswith(b"data:"):
                    continue
                data = line[5:].strip()
                if data == b"[DONE]":
                    done = True
                    break
                event = json.loads(data)
                if "error" in event:
                    raise DispatchError("node_failed")
                if event["model"] != alias:
                    raise DispatchError("model_mismatch")
                for choice in event["choices"]:
                    text = choice["delta"].get("content")
                    if text:
                        last = time.monotonic()
                        first = first or last
                        size += len(text.encode("utf-8", "replace"))
                        if size > MAX_CONTENT:
                            raise DispatchError("response_too_large")
                        content.append(text)
                    finish = choice.get("finish_reason") or finish
                usage = event.get("usage") or usage
                timings = event.get("timings") or timings
        total = time.monotonic() - sent
        if not done or finish is None or usage is None:
            raise DispatchError("response_incomplete")
        tokens, prompt_tokens = usage["completion_tokens"], usage["prompt_tokens"]
        if type(tokens) is not int or not 0 <= tokens <= job["max_tokens"]:
            raise DispatchError("response_invalid")
        rate = (timings or {}).get("predicted_per_second")
    except (KeyError, TypeError, ValueError, AttributeError):
        raise DispatchError("response_invalid", "yes" if accepted else "unknown") from None
    except DispatchError as error:
        if accepted:
            error.submitted = "yes"
        raise
    return {
        "content": "".join(content), "finish_reason": finish,
        "prompt_tokens": prompt_tokens, "completion_tokens": tokens,
        "first_content_seconds": round(first - sent, 3) if first else None,
        "total_seconds": round(total, 3),
        "client_tokens_per_second": (round((tokens - 1) / (last - first), 2)
                                     if first and tokens > 1 and last > first else None),
        "node_tokens_per_second": rate if isinstance(rate, (int, float)) else None,
    }


# Media.

def poll(target, kind, job_id, out, timeout=2400, submitted="unknown"):
    """Collect one already sent job. Only GETs, so it is safe to run again."""
    limit, mime = RESULTS[kind]
    started = time.monotonic()
    missing = failures = 0
    try:
        if str(uuid.UUID(job_id, version=4)) != job_id:
            raise ValueError
    except (ValueError, TypeError, AttributeError):
        raise DispatchError("input_invalid", submitted) from None
    try:
        _check_output(out)
        while True:
            status = data = None
            try:
                with _exchange(target, "GET", "/jobs/" + job_id, None,
                               min(time.monotonic() + 300, started + timeout), 60) as response:
                    status, headers = response.status, response.headers
                    if status == 200:
                        size = int(headers.get("content-length", "0"))
                        if (headers.get("x-job-id") != job_id or headers.get("content-type") != mime
                                or headers.get("content-encoding") or not 12 <= size <= limit):
                            raise DispatchError("result_invalid", "yes")
                        body = _bounded(response, limit)
                        if len(body) == size:  # A short body is a dropped download: read again.
                            if not (body[4:8] == b"ftyp" if kind == "video"
                                    else body[:8] == b"\x89PNG\r\n\x1a\n"):
                                raise DispatchError("result_invalid", "yes")
                            data = body
                    elif status == 410 and headers.get("x-job-id") == job_id:
                        raise DispatchError("job_failed", "yes")
                    else:
                        _bounded(response, 64 * 1024)
            except DispatchError as error:
                if error.code not in TRANSIENT:
                    raise
                status = None
            except ValueError:
                raise DispatchError("result_invalid", "yes") from None
            if data is not None:
                break
            if status in (401, 403):
                raise DispatchError("auth_rejected", submitted, status=status)
            missing = missing + 1 if status == 404 else 0
            failures = 0 if status in (202, 404) else failures + 1
            if status == 202:
                submitted = "yes"
            if missing >= POLL_LIMIT:
                raise DispatchError("job_not_found", submitted)
            if failures >= POLL_LIMIT:
                raise DispatchError("poll_failed", submitted)
            if time.monotonic() - started + POLL_SECONDS >= timeout:
                raise DispatchError("job_pending", submitted)
            time.sleep(POLL_SECONDS)
        try:
            with os.fdopen(os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stream:
                stream.write(data)
        except OSError:
            raise DispatchError("output_failed", "yes") from None
    except DispatchError as error:
        error.job_id = job_id
        if error.submitted != "yes":
            error.submitted = submitted
        raise
    return {"job_id": job_id, "output": out, "bytes": len(data),
            "collect_seconds": round(time.monotonic() - started, 3)}


def _media(target, job, timeout, emit):
    job_id = str(uuid.uuid4())
    body = json.dumps({"id": job_id, "kind": job["model"], "prompt": job["prompt"]},
                      ensure_ascii=False).encode("utf-8", "replace")
    # Announce the id first: it is the only way to recover the result.
    emit({"event": "submitting", "model": job["model"], "job_id": job_id})
    sent, status = time.monotonic(), None
    try:
        with _exchange(target, "POST", "/jobs", body, sent + 15, 15) as response:
            status = response.status
            _bounded(response, 64 * 1024)
    except DispatchError as error:
        if error.submitted == "no":
            error.job_id = job_id
            raise
    if status in (400, 401, 403, 409, 429):
        raise DispatchError("node_refused", job_id=job_id, status=status)
    result = poll(target, job["model"], job_id, job["out"], timeout,
                  "yes" if status == 202 else "unknown")
    return {**result, "total_seconds": round(time.monotonic() - sent, 3)}


# Dispatch.

def _emit(event):
    print(json.dumps(event), file=sys.stderr, flush=True)


def dispatch(target, job, wait=0, timeout=None, emit=_emit):
    """Run one prepared job once on its node."""
    model = job["model"]
    plan = placement(model)
    started = time.monotonic()
    check_ready(target, model, wait)
    ready_seconds = round(time.monotonic() - started, 3)
    if model in LLAMA:
        result = _chat(target, job, timeout or 600)
    else:
        result = _media(target, job, timeout or 2400, emit)
    return {"ok": True, "model": model, "placement": plan, "ready_seconds": ready_seconds, **result}


def dispatch_all(targets, jobs, wait=0, timeout=None, emit=_emit):
    """Nodes work in parallel; each runs its jobs one by one, images before videos."""
    queues = {}
    for index, job in sorted(enumerate(jobs), key=lambda item: item[1]["model"] == "video"):
        queues.setdefault(NODE_OF[job["model"]], []).append((index, job))
    results = [None] * len(jobs)

    def drain(node):
        previous = False
        for index, job in queues[node]:
            try:
                # The media worker may need a moment to free itself after a job.
                results[index] = dispatch(targets[node], job, max(wait, 60) if previous else wait,
                                          timeout, emit)
                previous = node == "media"
            except DispatchError as error:
                results[index] = {"model": job["model"], **error.report()}

    with ThreadPoolExecutor(len(queues)) as pool:
        list(pool.map(drain, queues))
    return results


def _read_text(path, limit):
    try:
        with open(path, "rb") as stream:
            data = stream.read(limit + 1)
        if len(data) > limit:
            raise DispatchError("input_too_large")
        return data.decode("utf-8")
    except (OSError, ValueError):
        raise DispatchError("input_invalid") from None


def _batch(path):
    try:
        value = json.loads(_read_text(path, 1024 * 1024))
        tasks = value["tasks"]
        if set(value) != {"tasks"} or not isinstance(tasks, list) or not 1 <= len(tasks) <= 16:
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise DispatchError("input_invalid") from None
    jobs = [prepare(task) for task in tasks]
    outputs = [os.path.abspath(job["out"]) for job in jobs if "out" in job]
    if len(set(outputs)) != len(outputs):
        raise DispatchError("output_unusable")
    return jobs


def _parser():
    parser = argparse.ArgumentParser(prog="salad_dispatch", description="Private three-node dispatch.")
    parser.add_argument("--config", help='private JSON {"qwen","media","key"}, mode 0600')
    parser.add_argument("--cyber-config", help='private JSON {"cyber","key"}, mode 0600')
    parser.add_argument("--wait-ready", type=int, default=0, help="seconds to wait for a node (0-1800)")
    parser.add_argument("--timeout", type=int, help="seconds per generation (1-3600)")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("plan", help="offline memory placement")
    ready = commands.add_parser("ready", help="read-only readiness and capacity")
    ready.add_argument("models", nargs="+", choices=list(NODE_OF))
    run = commands.add_parser("run", help="one generation")
    run.add_argument("--model", required=True, choices=list(NODE_OF))
    run.add_argument("--prompt-file", required=True)
    run.add_argument("--system-file")
    run.add_argument("--image", action="append", help="PNG or JPEG input, qwen4 only")
    run.add_argument("--max-tokens", type=int)
    run.add_argument("--out", help="new file for an image or video")
    recover = commands.add_parser("poll", help="collect a sent media job without resending it")
    recover.add_argument("--kind", required=True, choices=list(RESULTS))
    recover.add_argument("--job-id", required=True)
    recover.add_argument("--out", required=True)
    batch = commands.add_parser("batch", help='JSON file {"tasks":[{"model","prompt",...}]}')
    batch.add_argument("file")
    return parser


def main(argv=None, connect=_connect):
    args = _parser().parse_args(argv)
    try:
        if not 0 <= args.wait_ready <= 1800 or (args.timeout is not None and not 1 <= args.timeout <= 3600):
            raise DispatchError("input_invalid")

        def targets(models):
            return load_targets(models, args.config, args.cyber_config, connect)

        if args.command == "plan":
            output = {"ok": True, "placement": {model: placement(model) for model in NODE_OF}}
        elif args.command == "ready":
            nodes, results = targets(args.models), {}
            for model in args.models:
                try:
                    check_ready(nodes[NODE_OF[model]], model, args.wait_ready)
                    results[model] = {"ok": True}
                except DispatchError as error:
                    results[model] = error.report()
            output = {"ok": all(item["ok"] for item in results.values()), "models": results}
        elif args.command == "run":
            task = {"model": args.model, "prompt": _read_text(args.prompt_file, CONTEXT)}
            if args.system_file:
                task["system"] = _read_text(args.system_file, CONTEXT)
            for name, value in (("images", args.image), ("max_tokens", args.max_tokens), ("out", args.out)):
                if value is not None:
                    task[name] = value
            job = prepare(task)
            node = NODE_OF[args.model]
            output = dispatch(targets([args.model])[node], job, args.wait_ready, args.timeout)
        elif args.command == "poll":
            target = targets([args.kind])["media"]
            output = {"ok": True, **poll(target, args.kind, args.job_id, args.out, args.timeout or 2400)}
        else:
            jobs = _batch(args.file)
            results = dispatch_all(targets([job["model"] for job in jobs]), jobs,
                                   args.wait_ready, args.timeout)
            output = {"ok": all(item["ok"] for item in results), "results": results}
    except DispatchError as error:
        output = error.report()
    print(json.dumps(output))
    return 0 if output["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
