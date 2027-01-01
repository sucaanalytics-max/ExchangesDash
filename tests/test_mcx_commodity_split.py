"""The MCX Commodities tab's volume / price split (dashboard/js/19-mcx-commodity-split.js) and the strip of
coming options expiries (19-mcx-expiry-strip.js), run in Node."""

import unittest

from helpers import NODE, js_eval  # also puts scripts/ on sys.path

import expiry_calendar as ec
import nse_commodity_pipeline as com
from test_mcx_commodity_overview import rows, sessions

SPLIT = ["MCV_UNITS", "mclRates", "mcvAverage", "mcvEffects", "mcvSplit"]
GAPS = ["MCL_COMMODITIES", "MCX_OPTIONS_EXPIRIES", "mcvExpiryGaps"]
READ = SPLIT + ["escHtml", "fmtNum", "mcoCr", "mcoSigned", "mcoJoin", "mcvReadHTML"]
STRIP = ["MCX_HOLIDAYS", "MCL_COMMODITIES", "MCX_OPTIONS_EXPIRIES", "MEX_NSE", "MEX_SPAN", "MEX_MIN", "MEX_MAX", "mcoMean", "mcoMedian",
         "mcoOpenDays", "mcoAnchors", "mexNext", "mexAfter"]


def day(date, gold_kg, gold_cr, prem, opt_kg, fut_rev, opt_rev, mq=True):
    row = {"date": date, "mcx": {"gold": {"f": [1, gold_cr], "o": [1, 100.0, prem]}, "zinc": {"f": [1, gold_cr]}}}
    if mq:
        row["mq"] = {"gold": [gold_kg, opt_kg]}
    return row, {"date": date, "fut_rev": fut_rev, "opt_rev": opt_rev}


# Gold is half of futures and all of options. Futures: 10 kg at 0.1 Cr → 20 kg at 0.1. Options: 50 kg at 0.02 → 50 kg at 0.03
BEFORE = day("2026-11-02", 10, 10.0, 1.0, 50, 2.0, 1.0)
AFTER = day("2026-12-01", 20, 20.0, 1.5, 50, 4.0, 1.5)
P = {"before": {"rows": [{"date": "2026-11-02"}]}, "now": {"rows": [{"date": "2026-12-01"}]}}


@unittest.skipUnless(NODE, "node not installed")
class Split(unittest.TestCase):
    def split(self, seg, a=BEFORE, b=AFTER):
        return js_eval(SPLIT, f"mcvSplit(DATA.p, DATA.com, DATA.mcx, '{seg}')", {"p": P, "com": [a[0], b[0]], "mcx": [a[1], b[1]]})

    def test_volume_and_price(self):
        s = self.split("total")
        self.assertAlmostEqual(s["volume"], 1.0)   # futures: twice the gold at the same price
        self.assertAlmostEqual(s["price"], 0.5)    # options: the same gold at a higher premium
        self.assertAlmostEqual(self.split("futures")["price"], 0)
        self.assertAlmostEqual(self.split("options")["volume"], 0)
        self.assertEqual(list(s["by"]), ["silver", "gold", "crude", "natgas", "copper"])

    def test_the_two_add_up_to_the_change(self):
        for a, b in (((3.0, 20.0), (5.0, 14.0)), ((3.0, 20.0), (0.0, 0.0)), ((0.0, 0.0), (5.0, 14.0))):
            e = js_eval(SPLIT, "mcvEffects(DATA[0], DATA[1])", [a, b])
            self.assertAlmostEqual(e["volume"] + e["price"], b[0] - a[0])
        self.assertEqual(e["price"], 0)            # nothing traded before: no price to compare

    def test_no_split_without_quantities(self):
        self.assertIsNone(self.split("total", a=day("2026-11-02", 10, 10.0, 1.0, 50, 2.0, 1.0, mq=False)))

    def test_units_are_the_pipelines(self):
        self.assertEqual(set(js_eval(["MCV_UNITS"], "Object.keys(MCV_UNITS)")), set(com.MCX_UNITS))

    def test_expiry_counts_that_differ_are_flagged(self):
        ask = lambda a, b, seg="total": js_eval(GAPS, f"mcvExpiryGaps({{ before: {{ rows: DATA[0] }}, now: {{ rows: DATA[1] }} }}, '{seg}')", [a, b])
        self.assertEqual(ask(rows("2026-11-01", "2026-11-30"), rows("2026-12-01", "2026-12-31")), [])
        part = (rows("2026-12-01", "2026-12-15"), rows("2027-01-01", "2027-01-15"))
        self.assertEqual(ask(*part), [{"und": "crude", "now": 1, "before": 0}])
        self.assertEqual(ask(*part, seg="futures"), [])
        # Natural gas's list starts in Jan 2026: unknown before it, not none
        self.assertEqual(ask(rows("2025-04-01", "2025-12-31"), rows("2026-04-01", "2026-12-31")), [])

    def test_reading(self):
        text = js_eval(READ, "mcvReadHTML(mcvSplit(DATA.p, DATA.com, DATA.mcx, 'total'), 'total', k => k === 'gold' ? 'Gold' : k)",
                       {"p": P, "com": [BEFORE[0], AFTER[0]], "mcx": [BEFORE[1], AFTER[1]]}).replace("\u00a0", " ")
        self.assertEqual(text, "<b>Higher volumes added ₹1.00 Cr; higher prices and premiums added ₹0.50 Cr.</b> "
                               "Volume: mostly gold (+1.00). Price: mostly gold (+0.50).")


@unittest.skipUnless(NODE, "node not installed")
class Strip(unittest.TestCase):
    DOC = {"nse_expiries": {"as_of": "2026-12-31", "dates": {"CRUDEOIL": ["2027-01-08", "2027-02-10"], "NATURALGAS": ["2027-01-19"], "GOLD": ["2027-01-29"]}}}

    def next(self, today, doc=None):
        return [(x["ex"], x["und"], x["date"], x["n"]) for x in js_eval(STRIP, f"mexNext(DATA, '{today}')", doc or self.DOC)]

    def test_soonest_first_with_sessions_to_go(self):
        self.assertEqual(self.next("2027-01-01"), [
            ("NSE", "crude", "2027-01-08", 5), ("MCX", "crude", "2027-01-15", 10), ("NSE", "natgas", "2027-01-19", 12),
            ("MCX", "natgas", "2027-01-21", 14), ("MCX", "silver", "2027-01-25", 16), ("MCX", "gold", "2027-01-29", 19)])

    def test_expiry_day_counts_as_today_then_rolls_on(self):
        self.assertEqual(self.next("2027-01-08")[0], ("NSE", "crude", "2027-01-08", 0))
        self.assertIn(("NSE", "crude", "2027-02-10", len(sessions("2027-01-10", "2027-02-10"))), self.next("2027-01-09"))

    def test_without_nse_dates_or_past_the_list(self):
        self.assertEqual({x[0] for x in self.next("2027-01-01", {"daily": []})}, {"MCX"})
        self.assertEqual(self.next("2028-06-01", {"daily": []})[0][2:], (None, None))   # lists run out

    def test_usual_change_after_an_expiry(self):
        ds = sessions("2026-01-01", "2026-12-31")
        ex = ec.MCX_OPTIONS_EXPIRIES["crude"]
        at = [ds.index(e) for e in ex if e in ds]
        vals = [4.0 if any(0 <= z - i < 5 for z in at) else 1.0 for i in range(len(ds))]
        self.assertAlmostEqual(js_eval(STRIP, "mexAfter(DATA.d, DATA.v, MCX_OPTIONS_EXPIRIES.crude)", {"d": ds, "v": vals}), -0.75)
        self.assertIsNone(js_eval(STRIP, "mexAfter(DATA.d, DATA.v, MCX_OPTIONS_EXPIRIES.crude)", {"d": ds[:60], "v": vals[:60]}))


if __name__ == "__main__":
    unittest.main()
