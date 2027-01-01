"""The MCX Commodities tab's table of every commodity (dashboard/js/19-mcx-commodity-overview.js), run in
Node: the split adds up to MCX's revenue, a period under way is compared like for like, the steps add up,
and "vs usual" finds its place in the options expiry cycle, past and coming."""

import unittest
from datetime import date, timedelta

from helpers import NODE, js_eval  # also puts scripts/ on sys.path

import expiry_calendar as ec
import trading_calendar as tc
from test_mcx_commodity_ledger import COMMODITY, DAILY

KEYS = ["silver", "gold", "crude", "natgas", "copper", "others"]
BASE = ["MCO_KEYS", "MCX_HOLIDAYS", "mcoMean", "mcoMedian", "mclRates", "mcoRows", "mcoOpenDays", "mcoPeriodEnd"]
PERIODS = BASE + ["MCO_MIN_SESSIONS", "mcoPeriods", "mcoMoves"]
CYCLE = BASE + ["MCO_LAST", "MCO_BASE", "MCO_CYCLES", "MCO_MIN_CYCLES", "MCO_SPAN", "MCO_NEAR", "mcoAnchors", "mcoCycle"]


def sessions(first, last):
    """MCX's open weekdays"""
    d, out = date.fromisoformat(first), []
    while d.isoformat() <= last:
        if d.weekday() < 5 and d.isoformat() not in tc.MCX_HOLIDAYS:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def rows(first, last, value=lambda d: 1.0):
    out = []
    for d in sessions(first, last):
        y, m = int(d[:4]), int(d[5:7])
        fy, q = y + (m > 3), (m - 4) % 12 // 3 + 1
        by = dict.fromkeys(KEYS, 0.0) | {"gold": value(d)}
        out.append({"date": d, "fy": f"FY {fy}", "fy_quarter": f"Q{q} FY {fy}", "by": by, "all": value(d)})
    return out


@unittest.skipUnless(NODE, "node not installed")
class CommodityOverview(unittest.TestCase):
    def periods(self, rs, cmp):
        return js_eval(PERIODS, f"""(p => ({{ now: p.now.key, n: p.now.rows.length, before: p.before.key, b: p.before.rows.length,
            bLast: p.before.rows[p.before.rows.length - 1].date, part: p.part, waiting: p.waiting && p.waiting.rows.length }}))(mcoPeriods(DATA, '{cmp}'))""", rs)

    def test_commodities_add_up_to_mcx(self):
        for seg, want in (("total", [3.0, 6.0, 11.0]), ("options", [2.0, 4.0, 8.0]), ("futures", [1.0, 2.0, 2.0, 3.0])):
            got = js_eval(BASE, f"mcoRows(DATA.com, DATA.daily, '{seg}')", {"com": COMMODITY, "daily": DAILY})
            self.assertEqual([r["all"] for r in got], want)   # 30 Sep's options can't be split: futures only
            for r in got:
                self.assertEqual(list(r["by"]), KEYS)
                self.assertAlmostEqual(sum(r["by"].values()), r["all"])
        self.assertAlmostEqual(got[0]["by"]["gold"], 0.6)

    def test_finished_month_against_the_whole_month_before(self):
        p = self.periods(rows("2026-10-01", "2026-12-31"), "m")
        self.assertEqual((p["now"], p["before"], p["part"], p["waiting"]), ("2026-12", "2026-11", False, None))
        self.assertEqual(p["b"], len(sessions("2026-11-01", "2026-11-30")))

    def test_new_month_waits_then_is_compared_like_for_like(self):
        p = self.periods(rows("2026-10-01", "2027-01-06"), "m")   # 4 sessions of January
        self.assertEqual((p["now"], p["before"], p["part"], p["waiting"]), ("2026-12", "2026-11", False, 4))
        p = self.periods(rows("2026-10-01", "2027-01-07"), "m")
        self.assertEqual((p["now"], p["n"], p["before"], p["b"], p["part"], p["waiting"]), ("2027-01", 5, "2026-12", 5, True, None))
        self.assertEqual(p["bLast"], "2026-12-07")
        p = self.periods(rows("2026-04-01", "2027-02-10"), "q")
        self.assertEqual((p["now"], p["before"], p["part"]), ("Q4 FY 2027", "Q3 FY 2027", True))
        self.assertEqual(p["n"], p["b"])

    def test_a_year_under_way_against_the_same_sessions(self):
        p = self.periods(rows("2025-04-01", "2026-12-31"), "fy")
        self.assertEqual((p["now"], p["before"], p["part"]), ("FY 2027", "FY 2026", True))
        self.assertEqual(p["n"], p["b"])

    def test_month_end_holiday_finishes_the_month(self):
        # 29 Oct 2027 is a holiday and 30-31 a weekend: October is done on the 28th
        self.assertEqual(js_eval(BASE, "mcoOpenDays('2027-10-28', mcoPeriodEnd('2027-10-28', 'm'))"), 0)
        self.assertEqual(js_eval(BASE, "['m', 'q', 'fy'].map(c => mcoPeriodEnd('2026-12-05', c)).concat(mcoPeriodEnd('2027-02-05', 'fy'))"),
                         ["2026-12-31", "2026-12-31", "2027-03-31", "2027-03-31"])

    def test_steps_run_from_one_average_to_the_other(self):
        rs = [dict(r, by=dict(r["by"], crude=c, gold=g), all=c + g) for r, c, g in
              zip(rows("2026-10-30", "2026-11-02"), (5.0, 3.0), (1.0, 2.0))]
        steps = js_eval(PERIODS + ["mcoSigned", "mcoSteps", "fmtNum"],
                        "mcoSteps(mcoMoves({ now: { rows: [DATA[1]] }, before: { rows: [DATA[0]] } }), 'Oct', 'Nov', k => k)", rs)
        self.assertEqual([s["label"] for s in steps[:3]], ["Oct", "crude", "gold"])   # the largest move first
        self.assertEqual([s["text"] for s in steps[1:3]], ["−2.00", "+1.00"])
        for a, b in zip(steps, steps[1:-1]):
            self.assertAlmostEqual(a["to"], b["from"])
        self.assertAlmostEqual(steps[-2]["to"], steps[-1]["to"])

    def cycle(self, last, scale=lambda i: 1.0):
        """Crude revenue of 2 on the 5 sessions up to an expiry, 1 otherwise, × scale"""
        ds = sessions("2025-09-01", last)
        exp = ec.MCX_OPTIONS_EXPIRIES["crude"]
        full = sessions("2025-09-01", "2027-06-30")
        hot = {full[i - k] for i, d in enumerate(full) if d in exp for k in range(5) if i >= k}
        return js_eval(CYCLE, "mcoCycle(DATA.d, DATA.v, DATA.e)",
                       {"d": ds, "v": [(2.0 if d in hot else 1.0) * scale(i) for i, d in enumerate(ds)], "e": list(exp)})

    def test_a_usual_cycle_reads_as_usual(self):
        after = self.cycle("2026-12-31")
        self.assertEqual((after["off"], after["expiry"], after["n"]), (10, "2026-12-16", 8))
        self.assertAlmostEqual(after["now"], 1.0)
        self.assertLess(after["now"] / after["base"] - 1, -0.15)   # "vs 45D" says low
        self.assertLess(abs(after["vs"]), 0.03)                   # only where the expiry fell
        on = self.cycle("2026-12-16")
        self.assertEqual(on["off"], 0)
        self.assertLess(abs(on["vs"]), 0.03)

    def test_a_coming_expiry_is_counted_in_open_days(self):
        got = self.cycle("2027-01-13")
        self.assertEqual((got["off"], got["expiry"]), (-2, "2027-01-15"))
        self.assertLess(abs(got["vs"]), 0.03)
        self.assertEqual([c["off"] for c in got["curve"] if c["now"] is not None][-1], -2)   # nothing drawn ahead

    def test_growth_is_not_read_as_unusual_but_a_drop_is(self):
        self.assertLess(abs(self.cycle("2026-12-31", lambda i: 1.004 ** i)["vs"]), 0.05)
        n = len(sessions("2025-09-01", "2026-12-31"))
        self.assertLess(self.cycle("2026-12-31", lambda i: 0.5 if i >= n - 5 else 1.0)["vs"], -0.4)

    def test_no_reading_past_the_listed_dates_or_without_enough_cycles(self):
        flat = {"d": sessions("2026-01-01", "2026-12-31")}
        flat["v"] = [1.0] * len(flat["d"])
        self.assertIsNone(js_eval(CYCLE, "mcoCycle(DATA.d, DATA.v, ['2026-07-16', '2026-08-17', '2026-09-17', '2026-10-15', '2026-11-17'])", flat))
        self.assertIsNone(js_eval(CYCLE, "mcoCycle(DATA.d, DATA.v, ['2026-10-15', '2026-11-17', '2026-12-16'])", flat))
        self.assertIsNone(js_eval(CYCLE, "mcoCycle(DATA.d, DATA.v, undefined)", flat))


if __name__ == "__main__":
    unittest.main()
