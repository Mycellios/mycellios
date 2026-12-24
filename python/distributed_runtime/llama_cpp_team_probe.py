"""Private probe of a team: two nodes, one request. Run by path, without Torch.

Rank zero leads. It runs every prompt of the job alone and with the helper,
before and after, and compares all the results. With ``--memory`` it repeats
the prompt instead, when only the helper remembers it and when both do. The
process that has a ``--peer`` command starts the other one with it and speaks
to it over its standard streams, so either side can open the connection.

    python llama_cpp_team_probe.py MODEL BUILD --rank 0 --job job.json \\
        --peer ssh -T helper "python llama_cpp_team_probe.py MODEL BUILD --rank 1"

The job file holds ``prompts``, each with its ``name``, token ``ids`` and the
number of ``tokens`` to generate, and the ``stops`` that end an answer. The
probe carries no public request, opens no port and grants no admission.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import numpy as np

import llama_cpp_guess as guess
import llama_cpp_link as links
import llama_cpp_runtime as runtime
import llama_cpp_team as team
from llama_cpp_draft import LlamaCppDraftProvider

BUILD = "llama.cpp-b12613-ubuntu-x64"


def answer(target, prompt: list[int], tokens: int, stops: list[int], most: int, small) -> dict:
    """Read a prompt and generate greedily, with up to ``most`` guesses per wave."""

    target.begin(0)
    try:
        started = time.perf_counter()
        logits = target.read(0, prompt)
        read, ids, waves, guesses = time.perf_counter(), [int(logits.argmax())], 0, 0
        for new, verified in guess.generate(target, 0, prompt, ids[0], tokens, stops=stops, most=most, small=small):
            ids += new
            waves, guesses = waves + 1, guesses + verified
        ended = time.perf_counter()
        return dict(read_s=read - started, read_tokens_per_s=len(prompt) / (read - started),
                    generate_tokens_per_s=(len(ids) - 1) / (ended - read) if len(ids) > 1 else None,
                    total_s=ended - started, waves=waves, guesses=guesses, ids=ids, logits=logits)
    finally:
        target.end(0)


def lead(member: team.TeamMember, alone: team.TeamMember, small, args, report) -> None:
    job = json.loads(args.job.read_text())
    report(event="ready", threads=args.threads, speeds=member.speeds,
           costs_ms=[[cost * 1e3 for cost in row] for row in member.costs])
    runs = [("alone", alone, 0), ("alone+guesses", alone, args.guesses), ("team", member, args.guesses)]
    if args.memory:
        runs[1:] = [("team", member, args.guesses), ("helper remembers", member, args.guesses),
                    ("both remember", member, args.guesses)]
    for prompt in job["prompts"]:
        reference = None
        for name, target, most in (*runs, *(run for run in reversed(runs) if not args.memory or run[0] != "team")):
            if name == "helper remembers":
                member.memory.clear()
            waited, sent = member.waited, member.group.sent_bytes
            result = answer(target, prompt["ids"], prompt["tokens"], job.get("stops", []), most, small if most else None)
            ids, logits = result.pop("ids"), result.pop("logits")
            reference = reference or (ids, logits)
            if target is member:
                result.update(waited_s=member.waited - waited, sent_mb=(member.group.sent_bytes - sent) / 1e6,
                              speeds=member.speeds, delay_ms=member.delay * 1e3, dismissed=member.dismissed)
            report(event="run", prompt=prompt["name"], prompt_tokens=len(prompt["ids"]), mode=name, tokens=len(ids),
                   same_logits=bool(np.array_equal(logits, reference[1])), same_ids=ids == reference[0], **result)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("model", type=Path)
    parser.add_argument("build_dir", type=Path)
    parser.add_argument("--rank", type=int, choices=(0, 1), required=True)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--context", type=int, default=2048)
    parser.add_argument("--batch", type=int, default=128, help="most prompt tokens per run")
    parser.add_argument("--guesses", type=int, default=13, help="most guesses per wave")
    parser.add_argument("--memory", type=int, default=0, help="megabytes to remember prompts, on this node")
    parser.add_argument("--small", type=Path, help="small model with the same vocabulary that guesses for the leader")
    parser.add_argument("--job", type=Path, help="what the leader runs")
    parser.add_argument("--report", type=Path, help="write the results here instead of standard output")
    parser.add_argument("--peer", nargs=argparse.REMAINDER, default=[], help="command that starts the other member")
    args = parser.parse_args()
    if args.rank == 0 and (args.job is None or not (args.peer or args.report)):
        parser.error("the leader needs a job, and a report file when standard output is the link")
    peer = None
    if args.peer:
        peer = subprocess.Popen(args.peer, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
        link = links.Link(os.dup(peer.stdout.fileno()), os.dup(peer.stdin.fileno()))
        peer.stdin.close()
        peer.stdout.close()
    else:
        link = links.Link(os.dup(0), os.dup(1))
        os.dup2(2, 1)  # nothing else may write to the link
    group = links.Group(args.rank, [None, link] if args.rank == 0 else [link, None])
    library = runtime.LlamaCppLibrary.load(args.build_dir, runtime.PINNED_BUILDS[BUILD], compact_cpu=True)
    sizes = dict(threads=args.threads, context_tokens=args.context, batch_tokens=args.batch)
    member = team.TeamMember(library, args.model, group, **sizes, memory_bytes=args.memory << 20)
    try:
        if args.rank:
            member.follow()
            return
        alone, small = team.TeamMember(library, args.model, **sizes), None
        if args.small:
            stage = runtime.LlamaCppStage(library, args.small, runtime.LlamaCppStageOptions(**sizes, compact_cpu=True))
            small = guess.SmallModel(LlamaCppDraftProvider(
                stage, max_draft_tokens=args.guesses, context_tokens=args.context))
        output = args.report.open("w") if args.report else sys.stdout
        lead(member, alone, small, args, lambda **line: print(json.dumps(line), file=output, flush=True))
    finally:
        member.close()
        if peer:
            try:
                peer.wait(timeout=20)
            except subprocess.TimeoutExpired:
                peer.kill()


if __name__ == "__main__":
    main()
