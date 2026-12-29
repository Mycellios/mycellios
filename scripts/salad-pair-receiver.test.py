"""Run with python3 -I -B scripts/salad-pair-receiver.test.py on Linux."""

import base64
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from contextlib import ExitStack

from cryptography.hazmat.primitives.serialization import load_der_public_key

script = Path(__file__).with_name("salad-pair-receiver.py").resolve()
spec = importlib.util.spec_from_file_location("receiver", script)
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


def request(mode="prepare"):
    row = dict(mode=mode, group="10000000-0000-4000-8000-000000000001",
               instance="20000000-0000-4000-8000-000000000002",
               machine="30000000-0000-4000-8000-000000000003",
               gpu="GPU-40000000-0000-4000-8000-000000000004",
               nonce=receiver.encode(os.urandom(32)))
    if mode != "probe":
        row["wrapKey"] = receiver.encode(os.urandom(32))
    return row


def verify(row, raw):
    result = json.loads(raw)
    signature = base64.urlsafe_b64decode(result.pop("signature") + "==")
    key = load_der_public_key(base64.urlsafe_b64decode(result["publicKey"] + "=="))
    key.verify(signature, json.dumps(result, sort_keys=True, separators=(",", ":")).encode())
    public = result.pop("publicKey")
    if result != {k: v for k, v in row.items() if k != "wrapKey"}:
        raise AssertionError("unexpected response")
    return public


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.stack = stack
        self.path = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.fd = os.open(self.path, os.O_DIRECTORY)
        stack.callback(os.close, self.fd)
        self.key = self.path / receiver.FILE

    def test_input(self):
        for mode in ("probe", "prepare", "prove"):
            row = request(mode)
            self.assertEqual(receiver.parse(json.dumps(row).encode()), row)
        row = request()
        for patch in (dict(mode="run"), dict(unknown="x"), dict(group="../"),
                      dict(machine=None), dict(gpu=row["machine"]), dict(wrapKey=""),
                      dict(nonce="A" * 42 + "B"), dict(mode="probe")):
            with self.assertRaises(ValueError):
                receiver.parse(json.dumps(row | patch).encode())
        raw = json.dumps(row).encode()
        for invalid in (raw + b" " * 2048, raw + raw, b'{"mode":"prepare",' + raw[1:]):
            with self.assertRaises(ValueError):
                receiver.parse(invalid)

    def test_placement(self):
        row = request()
        env = dict(SALAD_CONTAINER_GROUP_ID=row["group"], SALAD_INSTANCE_ID=row["instance"],
                   SALAD_MACHINE_ID=row["machine"])
        membership = "0::/default/" + row["group"] + "\n"
        gpu = row["gpu"] + "\n"
        receiver.check_placement(row, env, membership, gpu)
        for field in env:
            with self.assertRaises(ValueError):
                receiver.check_placement(row, env | {field: ""}, membership, gpu)
        for path, output in (("0::/", gpu), (membership + membership, gpu),
                             (membership, gpu * 2), (membership, ""), (membership, gpu.lower())):
            with self.assertRaises(ValueError):
                receiver.check_placement(row, env, path, output)

    def test_hybrid_placement(self):
        row = request("probe")
        env = dict(SALAD_CONTAINER_GROUP_ID=row["group"], SALAD_INSTANCE_ID=row["instance"],
                   SALAD_MACHINE_ID=row["machine"])
        path = "/default/" + row["group"]
        unified = f"0::{path}\n"
        names = ("name=systemd", "misc", "rdma", "pids", "hugetlb", "net_prio", "perf_event",
                 "net_cls", "freezer", "devices", "memory", "blkio", "cpuacct", "cpu", "cpuset")
        legacy = "".join(f"{105-i}:{name}:{path}\n" for i, name in enumerate(names))
        for valid in (legacy + unified, unified + legacy, unified + f"12:cpu,cpuacct:{path}"):
            receiver.check_placement(row, env, valid, row["gpu"])
        for invalid in (
            legacy, legacy + unified + unified, legacy + "0::/\n", "0:cpu:" + path,
            unified + f"4:cpu:/default/{row['machine']}", unified + "2:cpu:/",
            unified + f"3::{path}", unified + f"00:cpu:{path}", unified + "\n",
            unified + f"4:cpu,:{path}", legacy + unified + f"1:cpu:{path}",
            legacy + unified + f"105:extra:{path}", unified + "garbage",
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                receiver.check_placement(row, env, invalid, row["gpu"])

    def test_probe(self):
        row = request("probe")
        first = verify(row, receiver.respond(row, None))
        self.assertNotEqual(first, verify(row, receiver.respond(row, None)))
        self.assertEqual(list(self.path.iterdir()), [])

    def test_reload_and_binding(self):
        row = request()
        prove = row | dict(mode="prove", nonce=receiver.encode(os.urandom(32)))
        with self.assertRaises(FileNotFoundError):
            receiver.respond(prove, self.fd)
        public = verify(row, receiver.respond(row, self.fd))
        original = self.key.read_bytes()
        with self.assertRaises(FileExistsError):
            receiver.respond(row, self.fd)
        self.assertEqual(original, self.key.read_bytes())
        proof = receiver.respond(prove, self.fd)
        self.assertEqual(public, verify(prove, proof))
        self.assertEqual(proof, receiver.respond(prove, self.fd))
        for patch in (dict(wrapKey=request()["wrapKey"]), dict(machine=row["instance"]),
                      dict(gpu="GPU-" + row["instance"])):
            with self.assertRaises(ValueError):
                receiver.respond(prove | patch, self.fd)

    def test_group_scope(self):
        row = request()
        grant = "50000000-0000-4000-8000-000000000005"
        scoped = row | dict(grant=grant)
        self.assertEqual(receiver.parse(json.dumps(scoped).encode()), scoped)
        for invalid in (scoped | dict(grant="../"), request("probe") | dict(grant=grant)):
            with self.assertRaises(ValueError):
                receiver.parse(json.dumps(invalid).encode())
        self.assertNotEqual(receiver.binding(row), receiver.binding(scoped))
        self.assertNotIn(b"grant", receiver.binding(row))
        # The signed response never carries the storage scope.
        verify({k: v for k, v in scoped.items() if k != "grant"}, receiver.respond(scoped, self.fd))
        with self.assertRaises(ValueError):
            receiver.respond(row | dict(mode="prove"), self.fd)

    def test_unsafe_paths(self):
        row = request()
        receiver.respond(row, self.fd)
        row["mode"] = "prove"
        link = self.path / "alias"
        link.symlink_to(self.path)
        with self.assertRaises(OSError):
            receiver.directory(self.stack, self.fd, link.name, owner=os.getuid())
        link.unlink()
        os.link(self.key, link)
        with self.assertRaises(ValueError):
            receiver.respond(row, self.fd)
        self.key.unlink()
        self.key.symlink_to(link)
        with self.assertRaises(OSError):
            receiver.respond(row, self.fd)
        self.key.unlink()
        link.rename(self.key)
        self.key.chmod(0o644)
        with self.assertRaises(ValueError):
            receiver.respond(row, self.fd)

    def test_fixed_error(self):
        result = subprocess.run([sys.executable, "-I", "-B", script], input=b'{"secret":"invalid"}',
                                capture_output=True, timeout=10, check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((result.stdout, result.stderr), (b"", b"salad_pair_failed\n"))

    @unittest.skipIf(os.geteuid() == 0, "run this confinement check as an ordinary user")
    def test_confined_child(self):
        # Hard limits and seccomp cannot be undone in the test runner.
        child = """
import os, runpy, socket, sys
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives import serialization
r = runpy.run_path(sys.argv[1])
fd = os.open(sys.argv[2], os.O_DIRECTORY)
row = r["parse"](sys.stdin.buffer.read())
r["confine"]()
try:
    socket.socket()
except PermissionError:
    pass
else:
    raise AssertionError("socket allowed")
r["respond"](row, fd)
row["mode"] = "prove"
os.write(1, r["respond"](row, fd))
"""
        row = request()
        raw = subprocess.check_output([sys.executable, "-I", "-B", "-c", child, script, self.path],
                                      input=json.dumps(row).encode(), timeout=12)
        verify(row | dict(mode="prove"), raw)


if __name__ == "__main__":
    unittest.main()
