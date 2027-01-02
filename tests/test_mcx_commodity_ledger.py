"""The MCX Commodities tab's period tables (dashboard/js/19-mcx-commodity-ledger.js), run in Node: the
split of MCX's revenue matches the pipeline's (mcx_revenue_by_underlying), a day whose options can't be
split stays out of the options and total averages only, and each % chg is the top row against that row."""

import unittest

from helpers import NODE, js_eval  # also puts scripts/ on sys.path

import nse_commodity_pipeline as com

ROWS_JS = ["mclRates", "mclRows"]
MODEL_JS = ROWS_JS + ["CONTRACTS_PER_CRORE", "contractsRound", "contractsPySum", "contractsWeekLabel", "contractsGroup",
                      "contractsSegSummary", "contractsAggregates", "WEEKDAYS", "getRevFieldObj", "fyAvgOf", "qAvgOf",
                      "mAvgOf", "m6WindowOf", "m6AvgOf", "defaultMonthIdxs", "rsFYList", "rsDefaultRows", "mclModel"]

MCX = {"gold": {"f": [5, 600.0], "o": [5, 9000.0, 30.0]}, "silver": {"f": [5, 300.0], "o": [5, 900.0, 10.0]},
       "crude": {"o": [5, 900.0, 60.0]}, "copper": {"f": [5, 100.0]}}
ZERO_PREM = {u: {k: (v[:2] + [0.0] if k == "o" else v) for k, v in c.items()} for u, c in MCX.items()}


def day(date, name, quarter, month, fut, opt):
    return {"date": date, "day": name, "fy": quarter[3:], "fy_quarter": quarter, "fy_month": month,
            "fut_rev": fut, "opt_rev": opt, "total_rev": fut + opt}


DAILY = [
    day("2025-12-30", "Tuesday", "Q3 FY 2026", "FY 2026 December", 1.0, 2.0),
    day("2026-09-29", "Tuesday", "Q2 FY 2027", "FY 2027 September", 2.0, 4.0),
    day("2026-09-30", "Wednesday", "Q2 FY 2027", "FY 2027 September", 2.0, 4.0),   # options not splittable
    day("2026-10-01", "Thursday", "Q3 FY 2027", "FY 2027 October", 3.0, 8.0),
    day("2026-10-05", "Monday", "Q3 FY 2027", "FY 2027 October", 3.0, 8.0),        # MCX's file not in yet
]
COMMODITY = [{"date": r["date"], "mcx": MCX} for r in DAILY[:2]] + [
    {"date": "2026-09-30", "mcx": ZERO_PREM}, {"date": "2026-10-01", "mcx": MCX}, {"date": "2026-10-05", "mcx": None}]
DATA = {"daily": DAILY, "com": COMMODITY}


@unittest.skipUnless(NODE, "node not installed")
class CommodityLedger(unittest.TestCase):
    def test_split_matches_the_pipeline(self):
        for und in MCX:
            rows = js_eval(ROWS_JS, f"mclRows(DATA.com, DATA.daily, '{und}')", DATA)
            self.assertEqual([r["date"] for r in rows], [r["date"] for r in DAILY[:4]])
            for got, src, c in zip(rows, DAILY, COMMODITY):
                want = com.mcx_revenue_by_underlying(c["mcx"], src["fut_rev"], src["opt_rev"])
                if want is None:
                    self.assertIsNone(got["total_rev"])
                    self.assertIsNone(got["opt_rev"])
                    self.assertIsNotNone(got["fut_rev"])   # futures still split
                else:
                    self.assertAlmostEqual(got["total_rev"], want[und], places=6)

    def test_month_labels_fit_four_tables_in_a_row(self):
        self.assertEqual(js_eval(["mclShortLabel"], "DATA.map(mclShortLabel)", ["FY 2027 December", "FY 2027 May", "Q3 FY 2027", "FY 2027"]),
                         ["FY 2027 Dec", "FY 2027 May", "Q3 FY 2027", "FY 2027"])

    def test_periods_and_changes(self):
        got = js_eval(MODEL_JS, """['total', 'futures'].map(s =>
            mclModel(mclRows(DATA.com, DATA.daily, 'gold'), s, { fy: [], q: [], m: [] }))""", DATA)
        total, fut = got
        # gold: 60 % of futures, 30 % of options
        self.assertEqual([r["label"] for r in total["q"]["rows"]], ["Q3 FY 2027", "Q2 FY 2027", "Q3 FY 2026", "Q3 FY 2026"])
        for r, v in zip(total["q"]["rows"], [4.2, 2.4, 1.2, 1.2]):
            self.assertAlmostEqual(r["value"], v)
        self.assertIsNone(total["q"]["rows"][0]["chg"])
        self.assertAlmostEqual(total["q"]["rows"][1]["chg"], 4.2 / 2.4 - 1)
        self.assertAlmostEqual(total["fy"]["rows"][0]["value"], (4.2 + 2.4) / 2)   # 30 Sep left out, not counted as 0
        self.assertAlmostEqual(fut["fy"]["rows"][0]["value"], (1.2 + 1.2 + 1.8) / 3)
        self.assertAlmostEqual(total["m"]["avg6"]["value"], (1.2 + 2.4 + 4.2) / 3)
        self.assertAlmostEqual(total["w"]["last10"], (1.2 + 2.4 + 4.2) / 3)

    def test_picks_move_a_row_and_unknown_ones_fall_back(self):
        q = js_eval(MODEL_JS, """mclModel(mclRows(DATA.com, DATA.daily, 'gold'), 'total',
            { fy: [], q: ['Q2 FY 2027', 'Q1 FY 2020', 'Q3 FY 2027'], m: [] }).q.rows""", DATA)
        self.assertEqual([r["label"] for r in q[:3]], ["Q2 FY 2027", "Q2 FY 2027", "Q3 FY 2027"])
        self.assertAlmostEqual(q[2]["chg"], 2.4 / 4.2 - 1)


if __name__ == "__main__":
    unittest.main()
