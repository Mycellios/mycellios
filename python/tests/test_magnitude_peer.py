"""Paired expert protocol, bounded payloads and deterministic reduction order."""

from concurrent.futures import ThreadPoolExecutor
import socket
import unittest
from unittest.mock import patch

import torch

from distributed_runtime import magnitude_moe as moe, magnitude_peer as peer


class Pager:
    def __init__(self):
        self.calls = []

    def load(self, layer, index):
        self.calls.append((layer, index))
        return torch.eye(2), torch.eye(2), torch.eye(2) * (index + 1)


class Worker:
    def __init__(self):
        self.pager = Pager()

    def project(self, layer, expert, rows):
        return moe.expert_projection(rows, self.pager.load(layer, expert))


class PeerTests(unittest.TestCase):
    def test_split_matches_single_host_and_reads_only_its_share(self):
        weights = {"blk.2.ffn_gate_inp.weight": torch.zeros(6, 2),
                   "blk.2.exp_probs_b.bias": torch.arange(6).float()}
        rows = torch.tensor([[[1., 2.], [3., 4.]]])
        expected = moe.sparse_ffn(rows, 2, weights, Pager())
        local, worker = Pager(), Worker()
        root, tail = socket.socketpair()
        with root, tail, patch.object(peer, "WIDTH", 2), ThreadPoolExecutor(1) as pool:
            root.settimeout(5)
            tail.settimeout(5)
            job = pool.submit(peer.serve, tail, worker)
            remote = peer.RemoteExperts(root)
            actual = moe.sparse_ffn(rows, 2, weights, local, remote)
            remote.finish()
            self.assertEqual(job.result(timeout=5), 4)
            self.assertEqual(remote.rows, 4)
        self.assertTrue(torch.equal(actual, expected))
        self.assertEqual(local.calls, [(2, 2), (2, 4)])
        self.assertEqual(worker.pager.calls, [(2, 3), (2, 5)])

    def test_reject_wrong_experts_and_oversized_or_truncated_frames(self):
        for frame in (bytes([1, 1]), bytes([2, 129]), bytes([2, 1, 2]), bytes([2, 1, 33]),
                      bytes([2, 2, 3, 1]), bytes([2, 1, 3]), bytes([24, 0])):
            root, tail = socket.socketpair()
            worker = Worker()
            with self.subTest(frame=frame), root, tail:
                root.sendall(frame)
                root.shutdown(socket.SHUT_WR)
                with self.assertRaises((ValueError, ConnectionError)):
                    peer.serve(tail, worker)
                self.assertEqual(worker.pager.calls, [])

    def test_invalid_response_never_becomes_local_work(self):
        for payload in (b"", torch.tensor([float("nan")]).numpy().tobytes()):
            root, tail = socket.socketpair()
            with root, tail, patch.object(peer, "WIDTH", 1):
                tail.sendall(peer.HELLO + payload)
                tail.shutdown(socket.SHUT_WR)
                client = peer.RemoteExperts(root)
                with self.assertRaises((ValueError, ConnectionError)):
                    client.evaluate(2, torch.ones(1, 1), torch.tensor([[1]]))
                self.assertEqual(client.rows, 0)

    def test_partial_or_mismatched_receipt_rejects_the_generation(self):
        for receipt in (b"", peer.RECEIPT.pack(2)):
            root, tail = socket.socketpair()
            with self.subTest(receipt=receipt), root, tail:
                tail.sendall(peer.HELLO + receipt)
                tail.shutdown(socket.SHUT_WR)
                client = peer.RemoteExperts(root)
                client.rows = 1
                with self.assertRaises((ConnectionError, RuntimeError)):
                    client.finish()

    def test_bounded_cache_reuses_storage_and_refreshes_all_weights(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        pager = Pager()
        pager.plan = SimpleNamespace(experts=range(704))
        pager.reader = Mock()
        # Exercise the allocation policy with host tensors, without claiming GPU execution.
        device = SimpleNamespace(accelerated=True, name="fixture", device=torch.device("cpu"))
        with patch.object(peer, "video_memory_budget", return_value=(16 << 30, 0)), \
                patch.object(peer, "probe_directml"):
            large = peer.DeviceExperts(pager, device, 6 << 30)
            self.assertEqual(large.slots, 64)
            worker = peer.DeviceExperts(pager, device, large.size)
        rows = torch.tensor([[1., 2.]])
        worker.project(2, 1, rows)
        worker.project(2, 1, rows)
        pager.reader.check_cached_source.assert_called_once()
        buffers = worker.cache[2, 1]
        result = worker.project(2, 3, rows)
        self.assertIs(buffers, worker.cache[2, 3])
        self.assertNotIn((2, 1), worker.cache)
        self.assertEqual((worker.uploads, worker.hits), (2, 1))
        torch.testing.assert_close(result, moe.expert_projection(rows, Pager().load(2, 3)))

    def test_gpu_budget_never_silently_selects_cpu(self):
        from types import SimpleNamespace
        pager = SimpleNamespace(plan=SimpleNamespace(experts={}))
        with self.assertRaisesRegex(ValueError, "requires DirectML"):
            peer.DeviceExperts(pager, SimpleNamespace(accelerated=False), 256 * moe.MIB)
        with patch.object(peer, "video_memory_budget", return_value=(0, 0)):
            with self.assertRaisesRegex(RuntimeError, "GPU memory"):
                peer.DeviceExperts(pager, SimpleNamespace(accelerated=True, name="fixture"), 256 * moe.MIB)
