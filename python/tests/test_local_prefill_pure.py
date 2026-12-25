"""Exercise the actual local generation method without importing GPU dependencies."""
import ast
from collections.abc import Generator
from pathlib import Path
import threading
import time
from types import SimpleNamespace
import unittest


class Tensor:
    dtype = "fixture-int"

    def __init__(self, rows, **_kwargs):
        self.values = list(rows[0])
        self.shape = (1, len(self.values))

    def __getitem__(self, indexes):
        return Tensor([self.values[indexes[1]]])


class Cancelled(RuntimeError):
    pass


def generation_method():
    source = Path(__file__).resolve().parents[1] / "distributed_runtime/local_engine.py"
    module = ast.parse(source.read_text(encoding="utf-8"))
    engine = next(node for node in module.body if isinstance(node, ast.ClassDef) and node.name == "LocalPipelineEngine")
    method = next(node for node in engine.body if isinstance(node, ast.FunctionDef) and node.name == "_steps")
    namespace = {
        "_Turn": object,
        "GenerationOutput": SimpleNamespace,
        "TokenCallback": object,
        "Generator": Generator,
        "GenerationCancelledError": Cancelled,
        "time": time,
        "torch": SimpleNamespace(tensor=Tensor),
    }
    exec((source.parent / "prefill.py").read_text(encoding="utf-8"), namespace)
    namespace["GenerationCancelledError"] = Cancelled
    exec(compile(ast.Module(body=[method], type_ignores=[]), str(source), "exec"), namespace)
    return namespace["_steps"]


def finish(steps):
    """The result of a request that nobody shares the node with, and what was left to read after each step."""
    rest = []
    while True:
        try:
            rest.append(next(steps))
        except StopIteration as end:
            return end.value, rest


class Runner:
    """Also the conversations of the engine, which keep none here."""

    def __init__(self, signal, *, cancel=False, fail=False):
        self.signal = signal
        self.cancel = cancel
        self.fail = fail
        self.prefixes = []
        self.projections = []
        self.begun = []
        self.ended = []

    def begin(self, request):
        self.begun.append(request.client_id)
        return 5, 0

    def end(self, sequence, request, words, *, stopped):
        assert sequence == 5
        self.ended.append((request.client_id, words))
        assert stopped == self.signal.is_set()

    def forward_ids(self, sequence, tensor):
        assert sequence == 5
        self.prefixes.append(tensor.values)
        if self.cancel:
            self.signal.set()
        if self.fail:
            raise RuntimeError("prefill failed")

    def forward_ids_with_tokens(self, sequence, tensor, *, token_mode):
        assert (sequence, token_mode) == (5, "last")
        self.projections.append(tensor.values)
        return None, (7 if len(self.projections) == 1 else 9)


class LocalPrefillTests(unittest.TestCase):
    def exercise(self, chunk, *, largest=None, cancel=False, fail=False, limit=3):
        signal = threading.Event()
        runner = Runner(signal, cancel=cancel, fail=fail)
        engine = SimpleNamespace(
            _runner=runner, _conversations=runner,
            config=SimpleNamespace(prefill_chunk_tokens=chunk, max_prefill_chunk_tokens=largest),
        )
        request = SimpleNamespace(
            client_id=41, input_ids=Tensor([list(range(1, 8))]), max_new_tokens=limit, eos_token_ids={9}, sampling=False,
        )
        callbacks = []
        def run():
            turn = SimpleNamespace(request=request, cancel_requested=signal)
            return finish(generation_method()(engine, turn, lambda *args: callbacks.append(args[:3])))
        return run, runner, callbacks

    def test_chunks_cover_prompt_once_without_emitting_prefix_tokens(self):
        for chunk in [0, 1, 2, 3, 7, 10]:
            with self.subTest(chunk=chunk):
                run, runner, callbacks = self.exercise(chunk)
                result, rest = run()
                self.assertEqual(rest, [7 - chunk * index for index in range(len(runner.prefixes) + 1)] + [0])
                prompt = [value for part in runner.prefixes for value in part] + runner.projections[0]
                self.assertEqual(prompt, list(range(1, 8)))
                if chunk:
                    self.assertTrue(all(len(part) <= chunk for part in runner.prefixes + runner.projections))
                self.assertEqual(runner.projections[1], [7])
                self.assertEqual(result.token_ids, (7, 9))
                self.assertEqual(result.finish_reason, "stop")
                self.assertEqual(callbacks, [(41, 7, 0), (41, 9, 1)])
                self.assertEqual(runner.begun, [41])
                self.assertEqual(runner.ended, [(41, [7, 9])])

    def test_one_node_reads_the_largest_chunks(self):
        for chunk, largest, parts in ((2, 3, [[1, 2, 3], [4, 5, 6]]), (2, 7, []), (2, 2, [[1, 2], [3, 4], [5, 6]]), (0, 3, [])):
            with self.subTest(chunk=chunk, largest=largest):
                run, runner, _callbacks = self.exercise(chunk, largest=largest)
                self.assertEqual(run()[0].token_ids, (7, 9))
                self.assertEqual(runner.prefixes, parts)
                self.assertEqual(runner.projections[0], list(range(1, 8))[sum(map(len, parts)):])

    def test_cancellation_between_prefix_chunks_releases_kv_once(self):
        run, runner, callbacks = self.exercise(2, cancel=True)
        with self.assertRaises(Cancelled):
            run()
        self.assertEqual(runner.prefixes, [[1, 2]])
        self.assertEqual(runner.projections, [])
        self.assertEqual(callbacks, [])
        self.assertEqual(runner.ended, [(41, [])])  # what it has read is still good

    def test_prefix_failure_releases_kv_without_emitting_output(self):
        run, runner, callbacks = self.exercise(2, fail=True)
        with self.assertRaisesRegex(RuntimeError, "prefill failed"):
            run()
        self.assertEqual(runner.projections, [])
        self.assertEqual(callbacks, [])
        self.assertEqual(runner.ended, [(41, None)])

    def test_output_limit_does_not_count_prompt_chunks(self):
        run, runner, callbacks = self.exercise(2, limit=1)
        result, rest = run()
        self.assertEqual(rest, [7, 5, 3, 1])  # nothing after the last word
        self.assertEqual(result.token_ids, (7,))
        self.assertEqual(result.finish_reason, "length")
        self.assertEqual(len(runner.projections), 1)
        self.assertEqual(callbacks, [(41, 7, 0)])
        self.assertEqual(runner.ended, [(41, [7])])


if __name__ == "__main__":
    unittest.main()
