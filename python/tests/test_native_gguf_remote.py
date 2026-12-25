"""Remote native GGUF stage packages built from a tensor manifest and range fetches."""

from __future__ import annotations

from contextlib import closing, redirect_stdout
import copy
import io
import itertools
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from distributed_runtime import native_gguf, native_gguf_cli, native_gguf_remote
from distributed_runtime.llama_cpp_view import ensure_llama_cpp_view
from distributed_runtime.native_gguf_remote import (
    TensorManifestError,
    _read_ahead,
    build_remote_native_gguf_stage,
    build_tensor_manifest,
    fetch_tensor_manifest,
    file_range_fetcher,
    http_range_fetcher,
    load_tensor_manifest,
    prepare_remote_native_gguf_stage,
    remote_stage_result,
)
from tests.test_llama_cpp_stage import _Fixture


class RemoteStageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.fixture = _Fixture(self.root, layers=3)
        self.document = build_tensor_manifest(self.fixture.source, self.fixture.config)
        self.manifest = load_tensor_manifest(self.document, expected_manifest_id=self.document["manifestId"])
        self.calls: list[tuple[int, int]] = []
        fetch = file_range_fetcher(self.fixture.source)

        def recording(offset: int, length: int) -> bytes:
            self.calls.append((offset, length))
            return fetch(offset, length)

        self.fetch = recording

    def tearDown(self) -> None:
        self.directory.cleanup()

    def _remote(self, start: int, end: int, name: str, fetch=None, **options):
        return build_remote_native_gguf_stage(
            fetch or self.fetch, self.manifest, self.root / name,
            layer_start=start, layer_end=end, model_source="hf://fixture/model", model_revision="a" * 40, **options,
        )

    def test_remote_package_is_byte_identical_to_a_local_build(self) -> None:
        for start, end in ((0, 1), (1, 2), (2, 3), (0, 3)):
            with self.subTest(start=start, end=end):
                local = self.fixture.package(start, end)
                remote = self._remote(start, end, f"remote-{start}-{end}")
                self.assertEqual(remote.package_id, local.package_id)
                self.assertEqual(remote.artifact_identity, local.artifact_identity)
                for name in ("native-stage.gguf", "native-stage.json", "config.json"):
                    self.assertEqual((remote.root / name).read_bytes(), (local.root / name).read_bytes(), name)

    @patch("distributed_runtime.native_gguf_remote._FETCH_CHUNK", 24)  # the copy of a tensor needs several steps
    def test_remote_package_for_llama_cpp_is_byte_identical_to_the_view(self) -> None:
        for start, end in ((0, 1), (1, 2), (2, 3), (0, 3)):
            with self.subTest(start=start, end=end):
                self.calls.clear()
                remote = self._remote(start, end, f"remote-{start}-{end}", llama_cpp_view=True)
                fetched = sum(length for _offset, length in self.calls)
                view = ensure_llama_cpp_view(self.fixture.package(start, end), self.root / "views")
                self.assertEqual((remote.root / "native-stage.gguf").read_bytes(), view.path.read_bytes())
                self.assertEqual(remote.package_id, self.fixture.package(start, end, llama_cpp_view=True).package_id)
                # The copy of the last block comes from this disk.
                self._remote(start, end, f"other-{start}-{end}")
                self.assertEqual(fetched, sum(length for _offset, length in self.calls) - fetched)

    def test_both_commands_build_the_kind_of_package_that_is_asked(self) -> None:
        manifest = self.root / "tensors.json"
        manifest.write_text(json.dumps(self.document), encoding="utf-8")
        local = ["build", "--source", str(self.fixture.source), "--config", str(self.fixture.config),
                 "--layers-per-stage", "3"]
        remote = ["fetch-stage", "--url", "https://models.example/model.gguf", "--manifest", str(manifest),
                  "--manifest-id", self.document["manifestId"], "--layer-start", "0", "--layer-end", "3"]
        for option in ((), ("--llama-cpp-view",)):
            expected = self.fixture.package(0, 3, llama_cpp_view=bool(option)).package_id
            for command, arguments in ((native_gguf_cli.main, local), (native_gguf_remote.main, remote)):
                destination = self.root / f"{arguments[0]}-{len(option)}"
                with patch.object(native_gguf_remote, "http_range_fetcher", return_value=self.fetch), \
                        redirect_stdout(io.StringIO()) as printed:
                    command([*arguments, *option, "--destination", str(destination),
                             "--model-source", "hf://fixture/model", "--model-revision", "a" * 40])
                result = json.loads(printed.getvalue())
                self.assertEqual(result.get("stages", [result])[0]["packageId"], expected, destination.name)

    def test_tensors_go_straight_to_the_package(self) -> None:
        """A temporary directory may be in memory, which is no place for many gigabytes."""

        elsewhere = self.root / "tmp"
        elsewhere.mkdir()
        seen: list[int] = []

        def watching(offset: int, length: int) -> bytes:
            if offset:
                seen.append(sum(path.stat().st_size for path in elsewhere.rglob("*") if path.is_file()))
            return self.fetch(offset, length)

        with patch.object(tempfile, "tempdir", str(elsewhere)):
            self._remote(0, 3, "new/first", watching)
        small = self.manifest.header_size + len(self.document["configText"].encode("utf-8"))
        self.assertTrue(seen)
        self.assertLessEqual(max(seen), small)
        self.assertEqual(list(elsewhere.iterdir()), [])

    def test_a_new_package_is_read_back_once(self) -> None:
        read: list[str] = []

        def recording(stream) -> str:
            read.append(Path(stream.name).name)
            return digest(stream)

        digest = native_gguf._sha256_stream
        for name, view in (("any", False), ("own", True)):
            read.clear()
            with patch.object(native_gguf, "_sha256_stream", recording):
                self._remote(0, 2, name, llama_cpp_view=view)
            self.assertEqual(read.count("native-stage.gguf"), 1, name)

    def test_several_ranges_are_on_their_way_at_once(self) -> None:
        together = threading.Barrier(3, timeout=20)
        ranges = itertools.count()

        def waiting(offset: int, length: int) -> bytes:
            if offset and next(ranges) < 3:
                together.wait()  # it breaks if the others only start after this one
            return self.fetch(offset, length)

        with patch("distributed_runtime.native_gguf_remote._RANGE_BYTES", 64):
            stage = self._remote(0, 3, "ahead", waiting, connections=3)
        self.assertGreater(next(ranges), 6)
        self.assertEqual(stage.package_id, self.fixture.package(0, 3).package_id)

    def test_few_ranges_wait_in_memory(self) -> None:
        asked: list[int] = []

        def fetch(offset: int, length: int) -> bytes:
            asked.append(offset)
            return bytes(length)

        with closing(_read_ahead(fetch, iter([(offset, 1) for offset in range(50)]), 3)) as blocks:
            for taken in range(1, 5):
                next(blocks)
                time.sleep(0.05)
                self.assertLessEqual(len(asked), taken + 2)

    def test_a_failed_range_stops_the_ones_that_have_not_started(self) -> None:
        def failing(offset: int, length: int) -> bytes:
            self.calls.append((offset, length))
            if offset:
                raise TensorManifestError("range request failed")
            return file_range_fetcher(self.fixture.source)(offset, length)

        with patch("distributed_runtime.native_gguf_remote._RANGE_BYTES", 16):
            with self.assertRaisesRegex(TensorManifestError, "range request failed"):
                self._remote(0, 3, "failed", failing, connections=2)
        self.assertLessEqual(len(self.calls), 4)
        self.assertFalse((self.root / "failed").exists())
        self.assertEqual([path for path in self.root.iterdir() if path.name.startswith(".")], [])

    def test_fetches_only_the_header_and_the_stage_tensors(self) -> None:
        self._remote(1, 2, "middle")
        fetched = sum(length for _offset, length in self.calls)
        middle = sum(entry["sizeBytes"] for name, entry in self.manifest.tensors.items() if name.startswith("blk.1."))
        self.assertEqual(self.calls[0], (0, self.manifest.header_size))
        self.assertEqual(fetched, self.manifest.header_size + middle)

    def test_a_package_that_was_written_wrong_is_not_published(self) -> None:
        def backwards(destination, metadata, tensors, **options) -> None:
            write(destination, metadata, tensors[::-1], **options)

        write = native_gguf.write_gguf
        with patch.object(native_gguf, "write_gguf", backwards):
            with self.assertRaisesRegex(native_gguf.NativeGgufError, "tensor directory differs"):
                self._remote(0, 2, "backwards")
        self.assertFalse((self.root / "backwards").exists())

    def test_tensors_without_a_gap_between_them_need_one_request(self) -> None:
        places = sorted((each["offset"], each["offset"] + each["sizeBytes"]) for each in self.manifest.tensors.values())
        gaps = sum(end != start for (_, end), (start, _) in zip(places, places[1:]))
        self.assertLess(gaps + 1, len(places))
        for view in (False, True):  # the file that llama.cpp loads has them in another order
            self.calls.clear()
            self._remote(0, 3, f"shared-{view}", llama_cpp_view=view)
            self.assertEqual(len(self.calls), 1 + gaps + 1, view)

    def test_adjacent_tensors_share_bounded_ranges_without_fetching_gaps(self) -> None:
        selected = [v for k, v in self.manifest.tensors.items() if k.startswith(("blk.1.", "blk.2."))]
        with patch("distributed_runtime.native_gguf_remote._RANGE_BYTES", 75, create=True):
            stage = self._remote(1, 3, "joined")
        self.assertEqual(stage.package_id, self.fixture.package(1, 3).package_id)
        ranges = sorted(self.calls[1:])
        self.assertTrue(all(size <= 75 for _, size in ranges))
        self.assertTrue(any(size == 75 for _, size in ranges))
        expected = [i for t in selected for i in range(t["offset"], t["offset"] + t["sizeBytes"])]
        for name in ("output_norm.weight", "output.weight"):
            tensor = self.manifest.tensors[name]
            expected.extend(range(tensor["offset"], tensor["offset"] + tensor["sizeBytes"]))
        self.assertEqual([i for pos, size in ranges for i in range(pos, pos + size)], sorted(expected))

    def test_rejects_a_tampered_tensor(self) -> None:
        target = self.manifest.tensors["blk.1.attn_q.weight"]
        fetch = file_range_fetcher(self.fixture.source)

        def tampering(offset: int, length: int) -> bytes:
            data = bytearray(fetch(offset, length))
            if offset <= target["offset"] < offset + length:
                data[target["offset"] - offset] ^= 0xFF
            return bytes(data)

        with self.assertRaisesRegex(TensorManifestError, "blk.1.attn_q.weight"):
            self._remote(1, 2, "tampered", tampering)
        self.assertFalse((self.root / "tampered").exists())

    def test_rejects_a_tampered_header(self) -> None:
        fetch = file_range_fetcher(self.fixture.source)

        def tampering(offset: int, length: int) -> bytes:
            data = bytearray(fetch(offset, length))
            if offset == 0:
                data[-1] ^= 0x01
            return bytes(data)

        with self.assertRaisesRegex(TensorManifestError, "header"):
            self._remote(0, 1, "header", tampering)

    def test_rejects_a_short_range_response(self) -> None:
        with self.assertRaisesRegex(TensorManifestError, "wrong length"):
            self._remote(0, 1, "short", lambda offset, length: b"\0" * (length - 1))

    def test_manifest_identity_covers_its_content(self) -> None:
        with self.assertRaisesRegex(TensorManifestError, "expected"):
            load_tensor_manifest(self.document, expected_manifest_id="0" * 64)
        changed = copy.deepcopy(self.document)
        changed["tensors"][0]["sha256"] = "0" * 64
        with self.assertRaisesRegex(TensorManifestError, "identity"):
            load_tensor_manifest(changed)
        for key, value in (("configText", "[]"), ("configText", "not json")):
            broken = copy.deepcopy(self.document)
            broken[key] = value
            broken.pop("manifestId")
            from distributed_runtime.native_gguf import _canonical_json
            import hashlib
            broken["manifestId"] = hashlib.sha256(_canonical_json(broken)).hexdigest()
            with self.subTest(value=value), self.assertRaisesRegex(TensorManifestError, "config"):
                load_tensor_manifest(broken)

    def test_manifest_rejects_tensors_outside_the_artifact(self) -> None:
        import hashlib

        from distributed_runtime.native_gguf import _canonical_json

        broken = copy.deepcopy(self.document)
        broken["tensors"][0]["offset"] = broken["source"]["sizeBytes"]
        broken.pop("manifestId")
        broken["manifestId"] = hashlib.sha256(_canonical_json(broken)).hexdigest()
        with self.assertRaisesRegex(TensorManifestError, "outside"):
            load_tensor_manifest(broken)

    def test_http_fetcher_requires_https(self) -> None:
        with self.assertRaisesRegex(ValueError, "HTTPS"):
            http_range_fetcher("http://example.invalid/model.gguf")
        with self.assertRaisesRegex(ValueError, "HTTPS"):
            fetch_tensor_manifest("http://example.invalid/manifest.json", expected_manifest_id="0" * 64)

    def test_range_checks_position_and_final_url_before_consuming_body(self) -> None:
        with patch("urllib.request.urlopen") as open_url:
            response = open_url.return_value.__enter__.return_value
            response.status = 206
            response.geturl.return_value = "https://cdn.example.invalid/signed"
            fetch = http_range_fetcher("https://example.invalid/model.gguf")
            response.headers = {"Content-Range": "bytes 0-3/100"}
            with self.assertRaisesRegex(TensorManifestError, "Content-Range"):
                fetch(4, 4)
            response.headers = {"Content-Range": "bytes 4-7/100"}
            response.geturl.return_value = "http://example.invalid/file"
            with self.assertRaisesRegex(TensorManifestError, "HTTPS"):
                fetch(4, 4)
            response.read.assert_not_called()
            response.geturl.return_value = "https://cdn.example.invalid/signed"
            response.read.return_value = b"data"
            self.assertEqual(fetch(4, 4), b"data")

    def _prepare(self, name: str, **overrides):
        options = dict(layer_start=1, layer_end=2, model_source="hf://fixture/model", model_revision="a" * 40, reuse_verified=True)
        options.update(overrides)
        return prepare_remote_native_gguf_stage(self.fetch, self.manifest, self.root / name, **options)

    def test_prepare_reuses_a_verified_package_without_fetching(self) -> None:
        first = self._prepare("cached")
        self.calls.clear()
        again = self._prepare("cached")
        self.assertEqual(again.package_id, first.package_id)
        self.assertEqual(self.calls, [])

    def test_prepare_rebuilds_a_damaged_or_foreign_cache(self) -> None:
        first = self._prepare("cached")
        weights = first.root / "native-stage.gguf"
        weights.write_bytes(weights.read_bytes()[:-1] + b"\x00")
        self.calls.clear()
        rebuilt = self._prepare("cached")
        self.assertEqual(rebuilt.package_id, first.package_id)
        self.assertNotEqual(self.calls, [])
        self.calls.clear()
        other = self._prepare("cached", model_revision="b" * 40)
        self.assertNotEqual(other.package_id, first.package_id)
        self.assertEqual(other.model_revision, "b" * 40)
        self.assertNotEqual(self.calls, [])

    def test_llama_cpp_keeps_a_package_for_any_executor_but_not_the_other_way_round(self) -> None:
        first = self._prepare("cached")
        self.calls.clear()
        self.assertEqual(self._prepare("cached", llama_cpp_view=True).package_id, first.package_id)
        self.assertEqual(self.calls, [])
        view = self._prepare("view", llama_cpp_view=True)
        self.calls.clear()
        self.assertEqual(self._prepare("view", llama_cpp_view=True).package_id, view.package_id)
        self.assertEqual(self.calls, [])
        self.assertEqual(self._prepare("view").package_id, first.package_id)
        self.assertNotEqual(self.calls, [])

    def test_stage_result_names_the_model_identity(self) -> None:
        package = self._prepare("result")
        result = remote_stage_result(package)
        local = self.fixture.package(1, 2)
        self.assertEqual(result["packageId"], local.package_id)
        self.assertEqual(result["modelIdentity"], local.artifact_identity)
        self.assertEqual((result["layerStart"], result["layerEnd"], result["totalLayers"]), (1, 2, 3))
        self.assertEqual(result["weightsSizeBytes"], (package.root / "native-stage.gguf").stat().st_size)


if __name__ == "__main__":
    unittest.main()
