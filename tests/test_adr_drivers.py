"""ADR drivers panel (dashboard/js/28-adr-drivers.js): weekly averages, the VIX fit and the exact split."""
import math
import unittest
from datetime import date, timedelta

from helpers import NODE, js_eval

JS = ["cpWeekStart", "ADRD_EXCHANGES", "ADRD_FIT_FROM", "ADRD_RANGES", "ADRD_COMPARE", "adrdNum", "adrdContracts",
      "adrdPremium", "adrdRefRate", "adrdFoAtRef", "adrdWeeks", "adrdPeriod", "adrdFit", "adrdLogMean", "adrdBridge", "adrdModel", "adrdFollowView"]


def rows(n_weeks, start=date(2025, 2, 3), vix=lambda i: 15.0, con=lambda i: 1e8, rpc=lambda i, v: 5e-7, cash=1.0, drop_last_friday=False):
    """NSE-shaped daily rows, Mon–Fri, with VIX on each; F&O revenue = contracts × rpc."""
    out = []
    for w in range(n_weeks):
        for d in range(5):
            day = start + timedelta(weeks=w, days=d)
            if drop_last_friday and w == n_weeks - 1 and d == 4:
                continue
            i = w * 5 + d
            v, c = vix(i), con(i)
            out.append({"date": day.isoformat(), "vix": v, "io_contracts": c * 0.9, "so_contracts": c * 0.05,
                        "if_contracts": c * 0.03, "sf_contracts": c * 0.02, "cash_rev": cash,
                        "total_rev": c * rpc(i, v) + cash})
    return out


@unittest.skipUnless(NODE, "node not installed")
class AdrDrivers(unittest.TestCase):
    def test_panel_follows_the_view_and_keeps_a_pick(self):
        got = js_eval(JS, """(() => { const s = { ex: null, view: null }, out = [];
          for (const [view, pick] of [['nse'], ['bse'], ['bse', 'nse'], ['bse'], ['mcx'], ['nse'], ['all']]) {
            adrdFollowView(s, view); out.push(s.ex); if (pick) s.ex = pick; }
          return out; })()""")
        # NSE → BSE follows the switch (the bug: it stayed on NSE); a pick made on BSE survives a refresh;
        # MCX and the combined view leave the panel as it was
        self.assertEqual(got, ["nse", "bse", "bse", "nse", "nse", "nse", "nse"])
        self.assertEqual(js_eval(JS, "adrdFollowView({ ex: null, view: null }, 'mcx').ex"), "nse")

    def test_weeks_average_and_skip_the_unfinished_week(self):
        r = rows(3, drop_last_friday=True)
        w = js_eval(JS, "adrdWeeks(DATA, 'nse', Object.fromEntries(DATA.map(r => [r.date, r.vix])))", r)
        self.assertEqual([x["week"] for x in w], ["2025-02-03", "2025-02-10"])   # the third has no Friday yet
        self.assertAlmostEqual(w[0]["c"], 1e8)
        self.assertAlmostEqual(w[0]["adr"], 1e8 * 5e-7 + 1)
        self.assertAlmostEqual(w[0]["rpc"], 5e-7)

    def test_week_with_a_missing_contract_count_is_left_out(self):
        r = rows(2)
        r[2]["so_contracts"] = None
        r[2]["total_contracts"] = None
        w = js_eval(JS, "adrdWeeks(DATA, 'nse', Object.fromEntries(DATA.map(r => [r.date, r.vix])))", r)
        self.assertEqual([x["week"] for x in w], ["2025-02-10"])

    def test_fit_recovers_the_elasticity(self):
        vix = lambda i: 12 + (i // 5) % 7          # weekly VIX between 12 and 18
        r = rows(20, vix=vix, rpc=lambda i, v: 1e-7 * v ** 0.45)
        f = js_eval(JS, "adrdFit(adrdWeeks(DATA, 'nse', Object.fromEntries(DATA.map(r => [r.date, r.vix]))))", r)
        self.assertAlmostEqual(f["beta"], 0.45, places=9)
        self.assertAlmostEqual(f["r"], 1, places=9)
        self.assertEqual(f["n"], 20)

    def test_bridge_adds_up_and_splits_vix(self):
        p0 = {"adr": 60.0, "fo": 55.0, "cash": 5.0, "c": 1.8e8, "vix": 15.0, "rpc": 55.0 / 1.8e8}
        p1 = {"adr": 67.0, "fo": 61.5, "cash": 5.5, "c": 1.9e8, "vix": 17.0, "rpc": 61.5 / 1.9e8}
        b = js_eval(JS, "adrdBridge(DATA.p0, DATA.p1, 0.45)", {"p0": p0, "p1": p1})
        self.assertAlmostEqual(b["contracts"] + b["vix"] + b["other"] + b["cash"], b["total"], places=9)
        self.assertAlmostEqual(b["total"], 7.0, places=9)
        L = (61.5 - 55) / math.log(61.5 / 55)
        self.assertAlmostEqual(b["contracts"], L * math.log(1.9 / 1.8), places=9)
        self.assertAlmostEqual(b["vix"], L * 0.45 * math.log(17 / 15), places=9)
        self.assertAlmostEqual(b["cash"], 0.5, places=9)
        # Equal F&O revenue: the log mean is the value itself, and the split still adds up
        same = js_eval(JS, "adrdBridge(DATA.p0, {...DATA.p0, c: DATA.p0.c * 2, rpc: DATA.p0.rpc / 2}, 0.45)", {"p0": p0})
        self.assertAlmostEqual(same["total"], 0, places=9)
        self.assertAlmostEqual(same["contracts"] + same["vix"] + same["other"], 0, places=9)

    def test_model_compares_the_latest_weeks_and_bse_takes_nse_vix(self):
        vix = lambda i: 12 + (i // 5) % 7
        nse = rows(30, vix=vix, rpc=lambda i, v: 1e-7 * v ** 0.45)
        bse = [{"date": r["date"], "total_contracts": 5e7 * (1 + (i // 5) * 0.01), "cash_rev": 0.5,
                "total_rev": 5e7 * (1 + (i // 5) * 0.01) * 2e-7 + 0.5} for i, r in enumerate(nse)]
        m = js_eval(JS, "adrdModel({ nse: DATA.nse, bse: DATA.bse }, 'bse', '3m', 'w4')", {"nse": nse, "bse": bse})
        self.assertEqual(len(m["weeks"]), 30)
        self.assertEqual(len(m["view"]), 13)
        b = m["bridge"]
        self.assertEqual((b["p0"]["weeks"], b["p1"]["weeks"]), (4, 4))
        self.assertEqual(b["p1"]["to"], m["weeks"][-1]["week"])
        self.assertAlmostEqual(b["contracts"] + b["vix"] + b["other"] + b["cash"], b["total"], places=9)
        # Each week against the view's average: the relative splits add up too
        for r in m["rel"]:
            self.assertAlmostEqual(r["contracts"] + r["vix"] + r["other"] + r["cash"], r["total"], places=9)


if __name__ == "__main__":
    unittest.main()
