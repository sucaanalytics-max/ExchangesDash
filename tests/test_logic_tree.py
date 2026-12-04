"""The Logic Tree tab (dashboard/js/26-logic-tree.js): the desk's ADR momentum x valuation
tree of 3 Dec 2026, run in Node on small fixtures."""

import json
import unittest

from helpers import NODE, ROOT, js_eval

TREE_JS = ["VALUATION_METHODS", "LT_DEFAULTS", "LT_MOM", "LT_VAL", "LT_OVERRIDE_LEAF", "LT_MATRIX",
           "ltSettingsFrom", "ltWithWeights", "ltMean", "ltMomentum", "ltZ", "ltScoreAt", "ltValuation", "ltLeaf",
           "ltEvaluate", "ltPriceAt", "ltProjection"]
S = "ltWithWeights(ltSettingsFrom(null), {w0: 45, w1: 45, w2: 10})"   # the brief's 45 / 45 / 10
S_MCX = "ltWithWeights(ltSettingsFrom(null), {w0: 20, w1: 40, w2: 40})"  # MCX's Valuation Model weights

# MCX on 4 Dec 2026: the Valuation Model's 45 DMA table (rounded), Bear / Base / Bull
MCX_VALS = {"reg": [3133, 3483, 3833], "ratio": [3283, 3860, 4438], "adr": [3763, 4222, 4681]}


def rows(*runs):
    """Daily rows from (sessions, revenue) runs, oldest first."""
    out, i = [], 0
    for n, rev in runs:
        for _ in range(n):
            out.append({"date": f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}", "total_rev": rev})
            i += 1
    return out


@unittest.skipUnless(NODE, "node not installed")
class Score(unittest.TestCase):
    def test_anchors_from_the_call(self):
        got = js_eval(TREE_JS, f"[-3, -1, 0, 1, 1.71, 2, 2.5, 4].map(z => ltScoreAt(z, {S}.anchors))")
        want = [10, 7.5, 5, 4.5, 4.5 - 2.5 * 0.71, 2, 1, 0]
        for g, w in zip(got, want):
            self.assertAlmostEqual(g, w, places=9)

    def test_distance_is_in_each_sides_own_sd(self):
        got = js_eval(TREE_JS, "[ltZ(120, [80, 100, 110]), ltZ(90, [80, 100, 110]), ltZ(100, [100, 100, 110]), ltZ(0, [80, 100, 110])]")
        self.assertEqual(got, [2, -0.5, None, None])

    def test_mcx_on_4_dec_is_rich(self):
        v = js_eval(TREE_JS, f"ltValuation(DATA, 4082.7, {S})", MCX_VALS)
        self.assertAlmostEqual(v["score"], 3.96, delta=0.03)
        self.assertEqual(v["band"], "rich")
        self.assertFalse(v["override"])
        self.assertEqual(v["wUsed"], 100)

    def test_mcx_at_its_own_model_weights(self):
        # the tree uses each exchange's Valuation Model weights (decided 4 Dec 2026)
        got = js_eval(TREE_JS, f"[ltValuation(DATA, 4082.7, {S_MCX}), ltPriceAt(DATA, {S_MCX}, 5), ltPriceAt(DATA, {S_MCX}, 3)]", MCX_VALS)
        self.assertAlmostEqual(got[0]["score"], 4.77, delta=0.01)
        self.assertEqual(got[0]["band"], "rich")
        self.assertAlmostEqual(got[1], 4024, delta=5)
        self.assertAlmostEqual(got[2], 4727, delta=5)

    def test_a_zero_weight_method_is_left_out(self):
        v = js_eval(TREE_JS, "ltValuation(DATA, 2359.5, ltWithWeights(ltSettingsFrom(null), {w0: 0, w1: 0, w2: 100}))",
                    {"reg": [2000, 2100, 2200], "ratio": [2000, 2100, 2200], "adr": [2108.5, 2359.5, 2610.6]})
        self.assertEqual(v["used"], ["adr"])
        self.assertAlmostEqual(v["score"], 5, places=6)

    def test_a_missing_method_rescales_the_weights(self):
        # NSE: listed too recently for a regression or ratio, so the ADR model alone
        v = js_eval(TREE_JS, f"ltValuation(DATA, 2359.5, {S})", {"reg": None, "ratio": None, "adr": [2108.5, 2359.5, 2610.6]})
        self.assertEqual(v["used"], ["adr"])
        self.assertAlmostEqual(v["score"], 5, places=6)
        self.assertEqual(v["band"], "fair")

    def test_price_at_a_score(self):
        got = js_eval(TREE_JS, f"[7, 5, 3].map(t => {{ const p = ltPriceAt(DATA, {S}, t); return [p, ltValuation(DATA, p, {S}).score]; }})", MCX_VALS)
        for (p, score), t in zip(got, [7, 5, 3]):
            self.assertAlmostEqual(score, t, places=4)
        self.assertLess(got[0][0], got[1][0])
        self.assertLess(got[1][0], got[2][0])
        self.assertAlmostEqual(got[2][0], 4356, delta=15)   # the override line the 4 Dec run found


@unittest.skipUnless(NODE, "node not installed")
class Momentum(unittest.TestCase):
    def test_moderate_with_10d_above_20d(self):
        m = js_eval(TREE_JS, f"ltMomentum(DATA, {S})", rows((25, 10), (10, 12), (10, 14)))
        self.assertAlmostEqual(m["a45"], 510 / 45)
        self.assertAlmostEqual(m["a20"], 13)
        self.assertAlmostEqual(m["a10"], 14)
        self.assertEqual(m["band"], "moderate")
        self.assertFalse(m["below"])

    def test_band_edges(self):
        # exactly +5 % is Moderate, exactly −5 % Flat, exactly +30 % Strong (the brief: Strong ≥ +30 %)
        for mid, band in ((10.5, "moderate"), (9.5, "flat"), (12.99, "moderate"), (13, "strong"), (9.49, "negative")):
            # 25 sessions at x, 20 at mid: a45 = (25x + 20 mid) / 45 = 10 → x = (450 − 20 mid) / 25
            x = (450 - 20 * mid) / 25
            m = js_eval(TREE_JS, f"ltMomentum(DATA, {S})", rows((25, x), (20, mid)))
            self.assertAlmostEqual(m["a45"], 10, places=9)
            self.assertEqual(m["band"], band, mid)

    def test_too_few_sessions(self):
        self.assertIsNone(js_eval(TREE_JS, f"ltMomentum(DATA, {S})", rows((44, 10))))


@unittest.skipUnless(NODE, "node not installed")
class Leaf(unittest.TestCase):
    def leaf(self, band, below, score):
        val = {"band": "attractive" if score >= 7 else "fair" if score >= 5 else "rich", "override": score < 3, "score": score}
        return js_eval(TREE_JS, "ltLeaf(DATA.m, DATA.v)", {"m": {"band": band, "below": below}, "v": val})

    def test_matrix(self):
        self.assertEqual(self.leaf("moderate", False, 4), {"t": "Hold", "p": True})
        self.assertEqual(self.leaf("moderate", True, 4), {"t": "Hold / sell"})
        self.assertEqual(self.leaf("strong", False, 8), {"t": "Aggressive buy (futures / calls)"})
        self.assertEqual(self.leaf("negative", True, 6), {"t": "Don't buy"})

    def test_override_beats_momentum(self):
        self.assertEqual(self.leaf("strong", False, 2.9), {"t": "Hold / sell (override)", "override": True})

    def test_every_cell_is_filled(self):
        n = js_eval(TREE_JS, "LT_MOM.flatMap(([m]) => LT_VAL.flatMap(([v]) => LT_MATRIX[m][v])).filter(c => c && c.t).length")
        self.assertEqual(n, 24)


@unittest.skipUnless(NODE, "node not installed")
class Projection(unittest.TestCase):
    def test_10d_falls_below_20d_when_big_days_roll_out(self):
        # 35 sessions at 10, then 5 at 30, then 5 at 10: 10d 20 vs 20d 15. At the 5-session
        # pace (10 a day), after 3 more sessions the 10d holds two of the big days (14) and
        # the 20d all five (15), so the 10d is below
        r = rows((35, 10), (5, 30), (5, 10))
        got = js_eval(TREE_JS, f"ltProjection(DATA.r, DATA.v, 4082.7, {S})", {"r": r, "v": MCX_VALS})
        self.assertEqual(got["pace"], 10)
        self.assertEqual(got["k"], 3)
        self.assertTrue(got["after"]["mom"]["below"])

    def test_nothing_changes(self):
        got = js_eval(TREE_JS, f"ltProjection(DATA.r, DATA.v, 4082.7, {S})", {"r": rows((45, 10)), "v": MCX_VALS})
        self.assertIsNone(got["k"])


@unittest.skipUnless(NODE, "node not installed")
class Settings(unittest.TestCase):
    def test_file_block_parses(self):
        f = json.loads((ROOT / "dashboard" / "data" / "valuation_inputs.json").read_text())
        s = js_eval(TREE_JS, "ltSettingsFrom(DATA)", f)
        self.assertTrue(s["fromFile"])
        self.assertEqual(s["bad"], [])
        self.assertNotIn("weights", s)   # the weights come from the Valuation Model, not this block
        self.assertEqual(s["windows"], {"short": 10, "mid": 20, "long": 45})

    def test_unusable_values_keep_their_defaults(self):
        bad = {"logic_tree": {"momentum_gap_pct": {"strong": 5, "moderate": 30, "flat": -5},
                              "score_anchors": [[0, 5], [1, 6]]}}
        s = js_eval(TREE_JS, "ltSettingsFrom(DATA)", bad)
        self.assertEqual(sorted(s["bad"]), ["momentum_gap_pct", "score_anchors"])
        self.assertEqual(s["momentum"], {"strong": 30, "moderate": 5, "flat": -5})

    def test_no_block(self):
        s = js_eval(TREE_JS, "ltSettingsFrom({})")
        self.assertFalse(s["fromFile"])


@unittest.skipUnless(NODE, "node not installed")
class LiveQuote(unittest.TestCase):
    JS = ["parseUtcTs", "istDateOf", "ltLiveQuote"]

    def q(self, ts, close="2026-12-03"):
        return js_eval(self.JS, "ltLiveQuote(DATA.live, DATA.close)", {"live": {"updated_at": ts, "stock_price": {"last_price": 4088.4}}, "close": close})

    def test_rules(self):
        self.assertEqual(self.q("2026-12-04T04:09:40Z")["price"], 4088.4)   # 09:39 IST, a day after the close
        self.assertIsNone(self.q("2026-12-04T03:30:00Z"))                   # 09:00 IST: still the previous close
        self.assertIsNone(self.q("2026-12-03T09:00:00Z"))                   # the close's own day


if __name__ == "__main__":
    unittest.main()
