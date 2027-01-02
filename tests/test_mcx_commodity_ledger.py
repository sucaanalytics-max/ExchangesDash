"""The MCX Commodities tab's period tables (dashboard/js/19-mcx-commodity-ledger.js), run in Node: the
split of MCX's revenue matches the pipeline's (mcx_revenue_by_underlying), a day whose options can't be
split stays out of the options and total averages only, and each % chg is the top row against that row."""

import unittest

from helpers import NODE, js_eval  # also puts scripts/ on sys.path

import nse_commodity_pipeline as com

ROWS_JS = ["mclRates", "mclRows"]
MODEL_JS = ROWS_JS + ["CONTRACTS_PER_CRORE", "contractsRound", "contractsPySum", "contractsWeekLabel", "contractsGroup",
                      "contractsSegSummary", "contractsAggregates", "WEEKDAYS", "getRevFieldObj", "fyAvgOf", "qAvgOf",
                      "mAvgOf", "m6WindowOf", "m6AvgOf", "defaultMonthIdxs", "rsFYList", "rsDefaultRows", "MCO_MIN_SESSIONS", "mclWaiting", "mclModel"]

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
# The same with October at its 5th session, from which the tables open on it
OCT = [dict(DAILY[3], date=f"2026-10-0{d}", day=n) for d, n in ((1, "Thursday"), (5, "Monday"), (6, "Tuesday"), (7, "Wednesday"), (8, "Thursday"))]
FIVE = {"daily": DAILY[:3] + OCT, "com": COMMODITY[:3] + [{"date": r["date"], "mcx": MCX} for r in OCT]}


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
            mclModel(mclRows(DATA.com, DATA.daily, 'gold'), s, { fy: [], q: [], m: [] }))""", FIVE)
        total, fut = got
        # gold: 60 % of futures, 30 % of options
        self.assertEqual([r["label"] for r in total["q"]["rows"]], ["Q3 FY 2027", "Q2 FY 2027", "Q3 FY 2026", "Q3 FY 2026"])
        for r, v in zip(total["q"]["rows"], [4.2, 2.4, 1.2, 1.2]):
            self.assertAlmostEqual(r["value"], v)
        self.assertIsNone(total["q"]["rows"][0]["chg"])
        self.assertAlmostEqual(total["q"]["rows"][1]["chg"], 4.2 / 2.4 - 1)
        self.assertAlmostEqual(total["fy"]["rows"][0]["value"], (4.2 * 5 + 2.4) / 6)   # 30 Sep left out, not counted as 0
        self.assertAlmostEqual(fut["fy"]["rows"][0]["value"], (1.2 + 1.2 + 1.8 * 5) / 7)
        self.assertAlmostEqual(total["m"]["avg6"]["value"], (1.2 + 2.4 + 4.2 * 5) / 7)
        self.assertAlmostEqual(total["w"]["last10"], (1.2 + 2.4 + 4.2 * 5) / 7)

    def test_a_new_period_waits_for_its_fifth_session(self):
        model = lambda n, picks: js_eval(MODEL_JS, f"mclModel(mclRows(DATA.com, DATA.daily, 'gold'), 'total', {picks})",
                                         {"daily": FIVE["daily"][:3 + n], "com": FIVE["com"]})
        top = lambda m: [m[k]["rows"][0]["label"] for k in ("fy", "q", "m")]
        none = "{ fy: [], q: [], m: [] }"
        self.assertEqual(top(model(4, none)), ["FY 2027", "Q2 FY 2027", "FY 2027 September"])
        self.assertEqual(top(model(5, none)), ["FY 2027", "Q3 FY 2027", "FY 2027 October"])
        early = model(1, none)
        self.assertEqual(early["q"]["labels"][0], "Q3 FY 2027")           # still there to pick
        self.assertAlmostEqual(early["fy"]["rows"][0]["value"], (2.4 + 4.2) / 2)   # and counted in the year
        self.assertEqual(top(model(1, "{ fy: [], q: ['Q3 FY 2027'], m: ['FY 2027 October'] }"))[1:], ["Q3 FY 2027", "FY 2027 October"])

    def test_a_new_financial_year_waits_with_its_first_quarter(self):
        daily = [day(f"2027-03-{d}", "Monday", "Q4 FY 2027", "FY 2027 March", 2.0, 4.0) for d in range(10, 20)] + [
            day("2027-04-01", "Thursday", "Q1 FY 2028", "FY 2028 April", 2.0, 4.0)]
        got = js_eval(MODEL_JS, "mclModel(mclRows(DATA.com, DATA.daily, 'gold'), 'total', { fy: [], q: [], m: [] })",
                      {"daily": daily, "com": [{"date": r["date"], "mcx": MCX} for r in daily]})
        self.assertEqual([got[k]["rows"][0]["label"] for k in ("fy", "q", "m")], ["FY 2027", "Q4 FY 2027", "FY 2027 March"])
        self.assertEqual(got["fy"]["labels"], ["FY 2028", "FY 2027"])

    def test_picks_move_a_row_and_unknown_ones_fall_back(self):
        q = js_eval(MODEL_JS, """mclModel(mclRows(DATA.com, DATA.daily, 'gold'), 'total',
            { fy: [], q: ['Q2 FY 2027', 'Q1 FY 2020', 'Q3 FY 2027'], m: [] }).q.rows""", FIVE)
        self.assertEqual([r["label"] for r in q[:3]], ["Q2 FY 2027", "Q2 FY 2027", "Q3 FY 2027"])
        self.assertAlmostEqual(q[2]["chg"], 2.4 / 4.2 - 1)


if __name__ == "__main__":
    unittest.main()
