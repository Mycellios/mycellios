import unittest

from distributed_runtime.llama_cpp_rebalance import suggest_decode_split


class SplitTrialTests(unittest.TestCase):
    def choose(self, steps, **kw):
        return suggest_decode_split(
            layers=64, current_cut=32, allowed_cuts=[24, 28, 32, 36, 40],
            stage_seconds=steps, confirmation=kw.pop("confirmation", steps), max_move=4, **kw,
        )

    def test_only_moves_to_bounded_candidates(self):
        choice = self.choose([(0.32, 0.64)] * 12)
        self.assertEqual(choice.cut, 36)
        self.assertAlmostEqual(choice.estimated_saving_seconds_per_step, 0.04)
        self.assertEqual(self.choose([(0.64, 0.32)] * 12).cut, 28)

    def test_late_load_change_keeps_current_cut(self):
        steps = [(0.32, 0.64)] * 7 + [(0.8, 0.32)] * 3
        self.assertEqual(self.choose(steps).cut, 32)

    def test_fixed_output_cost_and_outlier(self):
        self.assertEqual(self.choose([(1.0, 2.0)] * 9 + [(10.0, 2.0)]).cut, 32)
        steps = [(1.0, 2.0)] * 9 + [(3.0, 2.0)]
        self.assertEqual(self.choose(steps, fixed_seconds=(0, 1)).cut, 32)
        self.assertEqual(self.choose(steps).cut, 36)

    def test_requires_mean_and_median_agreement_across_runs(self):
        self.assertEqual(self.choose([(0.02, 0.03)] * 12, confirmation=[(0.3, 0.03)] * 12).cut, 32)
        self.assertEqual(self.choose([(0.02, 0.03), (0.02, 0.03), (0.3, 0.03)] * 6).cut, 32)
        self.assertEqual(self.choose([(0.32, 0.3200001)] * 12).cut, 32)

    def test_uneven_cut_and_fixed_head(self):
        args = dict(layers=48, current_cut=16, allowed_cuts=[8, 16, 24],
                    stage_seconds=[(0.32, 0.32)] * 9, confirmation=[(0.32, 0.32)] * 12, max_move=8)
        self.assertEqual(suggest_decode_split(**args).cut, 8)
        self.assertEqual(suggest_decode_split(**args, fixed_seconds=(0.16, 0)).cut, 16)
        for invalid in (dict(max_move=0), dict(allowed_cuts=[16, 48]), dict(confirmation=[]),
                        dict(allowed_cuts=[8]), dict(min_saving_fraction=-1)):
            with self.assertRaises(ValueError):
                suggest_decode_split(**(args | invalid))

    def test_rejects_incomplete_or_invalid_timings(self):
        for data in ([(1, 1)] * 8, [(0, 1)] * 9, [(1, float("nan"))] * 9):
            with self.assertRaises(ValueError):
                self.choose(data)
