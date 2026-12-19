"""Offline fixed-workload timing for one full stage or one head and an external tail."""

from __future__ import annotations

import argparse
import json

from distributed_runtime.native_gguf import verify_native_gguf_stage
from distributed_runtime.magnitude_trial import REFERENCES, run_trial, trial_config


def benchmark(args: argparse.Namespace) -> dict:
    remote = bool(args.tail_host)
    if remote != bool(args.tail_port) or remote != bool(args.root_host):
        raise ValueError("provide tail host, tail port and root host together")
    package = verify_native_gguf_stage(
        args.package, expected_package_id=args.package_id,
        expected_layer_start=0, expected_layer_end=8 if remote else 16, expected_total_layers=16,
    )
    if package.architecture != "lfm2" or package.model_source not in REFERENCES:
        raise ValueError("expected an authenticated LFM2 benchmark package")
    config = trial_config(
        package, args.device, tail_host=args.tail_host, tail_port=args.tail_port, root_host=args.root_host,
    )
    return run_trial(package, config, args.runs)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", required=True)
    parser.add_argument("--package-id", required=True)
    parser.add_argument("--device", choices=("cpu", "directml"), default="cpu")
    parser.add_argument("--runs", type=int, choices=range(3, 21), default=3)
    parser.add_argument("--tail-host")
    parser.add_argument("--tail-port", type=int)
    parser.add_argument("--root-host")
    print(json.dumps(benchmark(parser.parse_args()), allow_nan=False))


if __name__ == "__main__":
    main()
