"""scripts/cdsl_high_beta.py: lead / lag correlation of CDSL against the Nifty 500 for the CDSL model's High Beta Market Proxy tab."""
import json
import unittest

import numpy as np

import cdsl_high_beta as hb
from helpers import ROOT


class CdslHighBeta(unittest.TestCase):
    def test_lag_sign(self):
        # CDSL copies the Nifty 500's return one week later: the peak must be at lag +1 (Nifty leads), not -1
        rng = np.random.default_rng(7)
        rn = rng.normal(0, 0.02, 120)
        rc = np.r_[0.0, 2 * rn[:-1]]
        out = {r["lag"]: r for r in hb.ccf(rc, rn, 3)}
        self.assertAlmostEqual(out[1]["corr"], 1.0, places=6)
        self.assertLess(abs(out[-1]["corr"]), 0.3)
        self.assertEqual(out[1]["n"], 119); self.assertAlmostEqual(out[1]["band"], 1.96 / np.sqrt(119), places=4)

    def test_month_closes_take_last_week(self):
        weeks = ["2026-01-05", "2026-01-26", "2026-02-02", "2026-02-23"]
        (m,) = hb.month_closes(weeks, np.array([1.0, 2.0, 3.0, 4.0]))
        self.assertEqual(list(m), [2.0, 4.0])

    def test_published_file_matches_the_csv(self):
        doc = hb.build(*hb.load())
        pub = json.loads((ROOT / "dashboard" / "data" / "cdsl_high_beta.json").read_text())
        for k in ("stats", "ccf_weekly", "ccf_monthly", "ret4w", "weeks", "last_week"):
            self.assertEqual(doc[k], pub[k], k)
        self.assertEqual(len(doc["ret4w"]), doc["weeks"] - hb.WINDOW)
        self.assertEqual([r["lag"] for r in doc["ccf_weekly"]], list(range(-8, 9)))


if __name__ == "__main__":
    unittest.main()
