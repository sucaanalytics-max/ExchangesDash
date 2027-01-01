"""The Competition tab's windows and answer (dashboard/js/19-mcx-competition-cycle.js), run in Node:
sessions are grouped from one NSE crude expiry to the next, part periods are compared like for like,
a window with an expiry against one without is flagged, and the change in NSE's overall share splits
into NSE's own gains and the market's mix."""

import unittest
from datetime import date, timedelta

from helpers import NODE, js_eval  # also puts scripts/ on sys.path

import trading_calendar as tc

SUMS = ["ccVal", "ccSum", "ccPremOk", "ccRowsFor", "ccShare"]
WIN = SUMS + ["MCX_HOLIDAYS", "mcoOpenDays", "mcoPeriodEnd", "ccFy", "ccQuarter", "ccQuarterLabel", "ccMonthLabel", "rxDate",
              "CC_MIN_SESSIONS", "ccCycles", "ccSpan", "ccWindow", "ccExpiryWindow", "ccExpirySum", "ccExpiryGap"]
DRV = SUMS + ["ccShareDrivers"]
TEXT = DRV + ["ccPct", "ccPctFine", "ccPpText", "mcoJoin", "escHtml", "fmtNum", "ccAnswerHTML"]
EXPIRIES = ("2026-10-08", "2026-11-10", "2026-12-09", "2027-01-07")


def opt(v):
    return {"o": [1, v * 10, v]}


def rows(first, last, nse=lambda d: 1.0, mcx=99.0):
    d, out = date.fromisoformat(first), []
    while d.isoformat() <= last:
        iso = d.isoformat()
        if d.weekday() < 5 and iso not in tc.MCX_HOLIDAYS:
            out.append({"date": iso, "parser": 2, "nse": {"crude": opt(nse(iso))}, "mcx": {"crude": opt(mcx)},
                        **({"xo": ["crude"]} if iso in EXPIRIES else {})})
        d += timedelta(days=1)
    return out


@unittest.skipUnless(NODE, "node not installed")
class Windows(unittest.TestCase):
    def window(self, rs, win, daily=None):
        return js_eval(WIN, f"""(() => {{ const cyc = ccCycles(DATA.daily, DATA.days), w = ccWindow(DATA.days, '{win}', cyc), ew = ccExpiryWindow(DATA.daily);
            return {{ a: w.rows[0].date, b: w.rows[w.rows.length - 1].date, n: w.rows.length, pa: w.prev[0]?.date, pn: w.prev.length,
                     label: w.label, prevLabel: w.prevLabel, open: w.open, gap: ccExpiryGap(w, ew, 'crude') }}; }})()""",
                       {"days": rs, "daily": daily or rs})

    def test_a_cycle_ends_on_the_expiry_and_the_next_starts_after_it(self):
        got = js_eval(WIN, "ccCycles(DATA, DATA).map(c => [c.expiry, c.done, c.rows[0].date, c.rows[c.rows.length - 1].date])",
                      rows("2026-09-15", "2026-12-31"))
        self.assertEqual(got, [["2026-11-10", True, "2026-10-09", "2026-11-10"], ["2026-12-09", True, "2026-11-11", "2026-12-09"],
                               [None, False, "2026-12-10", "2026-12-31"]])   # before the first expiry on file: left out

    def test_last_full_cycle_against_the_one_before(self):
        w = self.window(rows("2026-09-15", "2026-12-31"), "cyc")
        self.assertEqual((w["a"], w["b"], w["pa"], w["open"], w["gap"]), ("2026-11-11", "2026-12-09", "2026-10-09", False, None))
        self.assertEqual(w["label"], "11 Nov – 9 Dec 2026")

    def test_since_expiry_against_as_many_sessions(self):
        w = self.window(rows("2026-09-15", "2026-12-31"), "run")
        self.assertEqual((w["a"], w["pa"], w["open"]), ("2026-12-10", "2026-11-11", True))
        self.assertEqual(w["n"], w["pn"])

    def test_an_expiry_waits_for_both_exchanges_figures(self):
        days = rows("2026-09-15", "2027-01-06")
        w = self.window(days, "cyc", days + rows("2027-01-07", "2027-01-07"))   # MCX's 7 Jan not in yet
        self.assertEqual(w["b"], "2026-12-09")
        w = self.window(rows("2026-09-15", "2027-01-07"), "cyc")
        self.assertEqual((w["a"], w["b"]), ("2026-12-10", "2027-01-07"))

    def test_on_expiry_day_since_expiry_falls_back_to_the_full_cycle(self):
        self.assertEqual(self.window(rows("2026-09-15", "2027-01-07"), "run")["b"], "2027-01-07")

    def test_finished_and_part_months(self):
        w = self.window(rows("2026-09-15", "2026-12-31"), "mtd")
        self.assertEqual((w["label"], w["prevLabel"], w["open"]), ("Dec 2026", "Nov 2026", False))
        w = self.window(rows("2026-09-15", "2027-01-06"), "mtd")   # 4 sessions (MCX opens on 1 Jan): waits
        self.assertEqual(w["label"], "Dec 2026")
        w = self.window(rows("2026-09-15", "2027-01-07"), "mtd")
        self.assertEqual((w["label"], w["n"], w["pn"], w["open"]), ("Jan 2027 to date", 5, 5, True))
        self.assertEqual(w["prevLabel"], "the first 5 sessions of Dec 2026")

    def test_an_expiry_in_one_window_only_is_flagged(self):
        w = self.window(rows("2026-09-15", "2027-01-07"), "mtd")
        self.assertEqual(w["gap"], {"now": 2, "before": 0})   # 6-7 Jan here, none in 1-7 Dec

    def test_expiry_premium_counts_the_day_and_the_session_before(self):
        rs = rows("2026-12-01", "2026-12-14", nse=lambda d: 10.0 if d in ("2026-12-08", "2026-12-09") else 1.0)
        self.assertAlmostEqual(js_eval(WIN, "ccExpirySum(DATA, ccExpiryWindow(DATA), 'all', 'prem')", rs), 20.0)
        self.assertEqual(js_eval(WIN, "ccExpirySum(DATA, ccExpiryWindow(DATA), 'natgas', 'prem')", rs), 0)


@unittest.skipUnless(NODE, "node not installed")
class Drivers(unittest.TestCase):
    # Crude: NSE 7 → 8 of 100. Gold (MCX only) 100 → 300: NSE's overall share falls though it gained
    BEFORE = [{"date": "a", "nse": {"crude": opt(7.0)}, "mcx": {"crude": opt(93.0), "gold": opt(100.0)}}]
    AFTER = [{"date": "b", "nse": {"crude": opt(8.0)}, "mcx": {"crude": opt(92.0), "gold": opt(300.0)}}]

    def test_own_and_mix_add_up(self):
        d = js_eval(DRV, "ccShareDrivers(DATA[0], DATA[1], 'prem')", [self.BEFORE, self.AFTER])
        self.assertAlmostEqual(d["own"] + d["mix"], 8 / 400 - 7 / 200)
        self.assertAlmostEqual(d["own"], (0.5 + 0.25) / 2 * 0.01)
        self.assertLess(d["mix"], 0)
        self.assertEqual([round(x, 6) for x in d["thin"]], [0.5, 0.75])

    def test_a_new_commodity_is_mix_only(self):
        new = [{"date": "b", "nse": {"crude": opt(7.0), "silver": opt(5.0)}, "mcx": {"crude": opt(93.0), "gold": opt(100.0), "silver": opt(5.0)}}]
        self.assertAlmostEqual(js_eval(DRV, "ccShareDrivers(DATA[0], DATA[1], 'prem')", [self.BEFORE, new])["own"], 0)

    def test_an_unknown_premium_gives_no_split(self):
        bad = [{"date": "b", "nse": {"crude": {"o": [1, 9.0, None]}}, "mcx": {"crude": opt(92.0)}}]
        self.assertIsNone(js_eval(DRV, "ccShareDrivers(DATA[0], DATA[1], 'prem')", [self.BEFORE, bad]))

    def test_the_answer_explains_a_fall_that_is_only_mix(self):
        text = js_eval(TEXT, """ccAnswerHTML({ w: { label: '11 Nov – 9 Dec 2026', prevLabel: 'the cycle before' }, all: 0.02, before: 0.035,
            unds: [{ label: 'Crude oil', s: 0.08, p: 0.07 }, { label: 'Natural gas', s: 0.02, p: 0.02 }],
            drv: ccShareDrivers(DATA[0], DATA[1], 'prem'), expPart: 0.69 })""", [self.BEFORE, self.AFTER]).replace("\u00a0", " ")
        self.assertIn("NSE took 2.00 % of commodity options premium, 11 Nov – 9 Dec 2026: down 1.50 pp from the cycle before.", text)
        self.assertIn("Its share rose in crude oil (7.00 % to 8.00 %).", text)
        self.assertIn("from 50.0 % to 75.0 % of all premium", text)
        self.assertIn("69 % of NSE's premium came on its expiry days", text)


if __name__ == "__main__":
    unittest.main()
