import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "hosted_assets_rotation", Path(__file__).with_name("renew-hosted-assets-session.py"),
)
rotation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rotation)


class HostedAssetsRotationTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.data = Path(temporary.name).resolve()
        self.directory = self.data / ".hosted-assets-credentials"
        self.token = self.directory / "session.jwt"
        self.directory.mkdir()
        self.token.write_text("previous.token.signature\n", encoding="utf8")
        self.payload = json.dumps({
            "sessionToken": "next.token.signature",
            "expiration": 1893456000,
        }).encode()
        for name, value in {
            "DATA": self.data, "CREDENTIALS": self.directory, "TOKEN": self.token,
        }.items():
            stop = patch.object(rotation, name, value)
            stop.start()
            self.addCleanup(stop.stop)

    def invoke(self, failure=None):
        with (
            patch.object(rotation.os, "fstat", return_value=SimpleNamespace(st_uid=0)),
            patch.object(rotation.os, "fchown"),
            patch.object(rotation.subprocess, "check_output",
                         side_effect=[str(self.data), "1000", self.payload]),
            patch.object(rotation.subprocess, "run", side_effect=failure) as probe,
            patch("builtins.print"),
        ):
            rotation.rotate()
        return probe

    def test_verified_rotation_replaces_the_token_and_preserves_mode(self):
        probe = self.invoke()
        self.assertEqual(probe.call_args.kwargs["input"], self.payload)
        self.assertEqual(self.token.read_text(), "next.token.signature\n")
        self.assertEqual(self.token.stat().st_mode & 0o777, 0o640)
        self.assertEqual(list(self.directory.iterdir()), [self.token])

    def test_failed_probe_preserves_previously_served_token(self):
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke(subprocess.CalledProcessError(1, ["probe"]))
        self.assertEqual(self.token.read_text(), "previous.token.signature\n")
        self.assertEqual(list(self.directory.iterdir()), [self.token])

    def test_unregistered_data_mount_prevents_rotation(self):
        with (
            patch.object(rotation.subprocess, "check_output", return_value="/other"),
            patch.object(rotation.subprocess, "run") as probe,
        ):
            with self.assertRaisesRegex(RuntimeError, "Unexpected Agent data mount"):
                rotation.rotate()
        probe.assert_not_called()
        self.assertEqual(self.token.read_text(), "previous.token.signature\n")


if __name__ == "__main__":
    unittest.main()
