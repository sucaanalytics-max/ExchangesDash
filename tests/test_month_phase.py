"""Early vs late in the month (dashboard/js/29-month-phase.js): session numbering, the
months counted, the paired comparison and the expiry-controlled fit, run in Node."""

import datetime as dt
import math
import pathlib
import random
import re
import unittest

from helpers import NODE, js_eval

ROOT = pathlib.Path(__file__).resolve().parent.parent

EXPIRY_JS = ["EXPIRY_RULES", "EXPIRY_DOW_NAMES", "expiryRuleFor", "isScheduledExpiry", "EQUITY_HOLIDAYS", "isExchangeHoliday",
             "expiryCanTrade", "computeMonthExpiryDates", "computeWeekExpiryDates", "EXPIRY_DATES_CACHE", "expiryDateSet",
             "PRE_EXPIRY_DATES_CACHE", "preExpiryDateSet"]
MP_JS = EXPIRY_JS + ["MONTH_PHASE_EXCHANGES", "MP_EARLY", "MP_LATE_TO", "MP_MIN_LATE", "MP_FIRST_DAY_MAX", "MP_MA", "MP_MIN_FIT",
                     "mpMonthOf", "mpAddMonths", "mpMonths", "mpPaired", "mpSample", "mpFit", "mpModel", "vixOLS",
                     "mpOutReason", "mpCsv"]


def section(html, sid):
    """The markup of one tab: from its id to the section's close (tab sections don't nest)."""
    start = html.index(f'id="{sid}"')
    return html[start:html.index("</section>", start)]


def weekdays(start, end):
    d, out = dt.date.fromisoformat(start), []
    while d <= dt.date.fromisoformat(end):
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


def months_of(rows, cur="2025-04"):
    return js_eval(MP_JS, f"mpMonths(DATA, '{cur}')", rows)


@unittest.skipUnless(NODE, "node not installed")
class SessionNumbering(unittest.TestCase):
    def test_sessions_are_numbered_within_each_month(self):
        rows = [{"date": d, "total_rev": 10.0} for d in weekdays("2025-01-01", "2025-02-28")]
        jan, feb = months_of(rows)
        self.assertEqual([s["n"] for s in jan["sessions"]][:3], [1, 2, 3])
        self.assertEqual(len(jan["sessions"]), 23)
        self.assertEqual((jan["nEarly"], jan["nLate"]), (10, 13))
        self.assertEqual(feb["sessions"][0], {"date": "2025-02-03", "rev": 10.0, "n": 1})
        self.assertTrue(jan["counted"] and feb["counted"])

    def test_early_and_late_averages(self):
        days = weekdays("2025-01-01", "2025-01-31")
        rows = [{"date": d, "total_rev": 8.0 if i < 10 else 12.0} for i, d in enumerate(days)]
        jan = months_of(rows)[0]
        self.assertEqual((jan["early"], jan["late"]), (8.0, 12.0))
        self.assertAlmostEqual(jan["ratio"], 8 / 12 - 1)
        self.assertEqual(jan["nAll"], 23)
        self.assertAlmostEqual(jan["whole"], (10 * 8 + 13 * 12) / 23)

    def test_modelled_rows_are_dropped_before_numbering(self):
        days = weekdays("2024-08-01", "2024-09-30")
        rows = [{"date": d, "total_rev": 5.0, "modelled": d < "2024-09-02"} for d in days]
        got = months_of(rows, "2024-12")
        self.assertEqual([m["month"] for m in got], ["2024-09"])
        self.assertEqual(got[0]["sessions"][0]["date"], "2024-09-02")
        self.assertTrue(got[0]["counted"])          # starts on the 2nd: not partial

    def test_running_month_and_partial_first_month_are_not_counted(self):
        rows = [{"date": d, "total_rev": 5.0} for d in weekdays("2025-01-13", "2025-04-08")]
        got = months_of(rows, "2025-04")
        self.assertEqual([(m["month"], m["partial"], m["provisional"], m["counted"]) for m in got],
                         [("2025-01", True, False, False), ("2025-02", False, False, True),
                          ("2025-03", False, False, True), ("2025-04", False, True, False)])

    def test_a_month_short_of_late_sessions_is_not_counted(self):
        days = weekdays("2025-01-01", "2025-01-31")[:14]        # 10 early, 4 late
        self.assertFalse(months_of([{"date": d, "total_rev": 5.0} for d in days])[0]["counted"])


@unittest.skipUnless(NODE, "node not installed")
class MonthCsv(unittest.TestCase):
    def test_one_line_a_month_oldest_first_with_the_reason_a_month_is_out(self):
        days = weekdays("2025-01-13", "2025-03-05")
        rows = [{"date": d, "total_rev": 8.0 if int(d[8:]) <= 14 else 12.0} for d in days]
        csv = js_eval(MP_JS, "mpCsv({ months: mpMonths(DATA, '2025-03') })", rows).splitlines()
        self.assertEqual(csv[0], "month,early_adr_cr,early_sessions,late_adr_cr,late_sessions,month_adr_cr,month_sessions,"
                                 "early_vs_late,counted,note")
        self.assertEqual([line.split(",")[0] for line in csv[1:]], ["2025-01", "2025-02", "2025-03"])
        feb = csv[2].split(",")
        # Feb 2025: 20 weekdays, the 1st–14th are 10 of them at 8, the 15th on 10 at 12
        self.assertEqual(feb[1:8], ["8", "10", "12", "10", "10", "20", str(round(8 / 12 - 1, 4))])
        self.assertEqual(feb[8:], ["yes", ""])
        self.assertEqual(csv[1].split(",")[8:], ["no", "data start partway"])
        mar = csv[3].split(",")
        self.assertEqual((mar[3], mar[4], mar[8], mar[9]), ("", "0", "no", "running month"))

    def test_no_months(self):
        self.assertEqual(js_eval(MP_JS, "mpCsv(null)").count("\n"), 1)


@unittest.skipUnless(NODE, "node not installed")
class PairedComparison(unittest.TestCase):
    def months(self, pairs):
        return [{"month": f"2025-{i + 1:02d}", "early": e, "late": l, "counted": True} for i, (e, l) in enumerate(pairs)]

    def test_counts_mean_and_paired_t(self):
        pairs = [(9, 10), (10, 10.5), (12, 11), (8, 10)]
        got = js_eval(MP_JS, "mpPaired(DATA)", self.months(pairs))
        d = [math.log(e / l) for e, l in pairs]
        mean = sum(d) / 4
        sd = math.sqrt(sum((v - mean) ** 2 for v in d) / 3)
        self.assertEqual((got["n"], got["k"]), (4, 3))
        self.assertAlmostEqual(got["pct"], math.exp(mean) - 1)
        self.assertAlmostEqual(got["t"], mean / (sd / 2))
        self.assertEqual((got["from"], got["to"]), ("2025-01", "2025-04"))

    def test_window_and_uncounted_months(self):
        m = self.months([(9, 10), (10, 10.5), (12, 11), (8, 10)])
        m[3]["counted"] = False
        got = js_eval(MP_JS, "mpPaired(DATA, '2025-02')", m)
        self.assertEqual((got["n"], got["from"], got["to"]), (2, "2025-02", "2025-03"))

    def test_one_month_has_no_t(self):
        got = js_eval(MP_JS, "mpPaired(DATA)", self.months([(9, 10)]))
        self.assertEqual((got["n"], got["t"]), (1, None))
        self.assertAlmostEqual(got["pct"], -0.1)


@unittest.skipUnless(NODE, "node not installed")
class ControlledFit(unittest.TestCase):
    DAYS = weekdays("2025-01-01", "2025-12-31")

    def fit(self, exchange, early_effect, expiry_effect):
        """Weekday rows over 2025: revenue 100 × e^(early_effect) in sessions 1–10, × e^(expiry_effect)
        on NSE's expiry days (none for MCX), with 5 % noise."""
        rnd = random.Random(5)
        data = {"days": self.DAYS, "noise": [rnd.gauss(0, 0.05) for _ in self.DAYS],
                "ex": exchange, "e": early_effect, "x": expiry_effect}
        expr = """(() => {
          const base = DATA.days.map(date => ({ date, total_rev: 1 }));
          const exp = DATA.ex === 'nse' ? expiryDateSet(base, 'nse') : new Set();
          const num = new Map();
          DATA.days.forEach(d => { const k = d.slice(0, 7); num.set(k, (num.get(k) || 0) + 1); base.find(r => r.date === d).n = num.get(k); });
          const rows = base.map((r, i) => ({ date: r.date,
            total_rev: 100 * Math.exp((r.n <= 10 ? DATA.e : 0) + (exp.has(r.date) ? DATA.x : 0) + DATA.noise[i]) }));
          const months = mpMonths(rows, '2026-01');
          return mpFit(mpSample(rows, DATA.ex, months));
        })()"""
        return js_eval(MP_JS, expr, data)

    def test_recovers_the_early_effect(self):
        got = self.fit("mcx", 0.10, 0.0)
        self.assertAlmostEqual(got["b"], 0.10, delta=0.02)
        self.assertAlmostEqual(got["pct"], math.exp(got["b"]) - 1)
        self.assertGreater(got["t"], 5)
        self.assertEqual(got["dummies"], ["dow1", "dow2", "dow3", "dow4"])    # MCX: weekdays only

    def test_holds_the_expiry_calendar_fixed(self):
        got = self.fit("nse", -0.05, 0.8)
        self.assertIn("exp", got["dummies"])
        self.assertAlmostEqual(got["bExp"], 0.8, delta=0.05)
        self.assertAlmostEqual(got["b"], -0.05, delta=0.02)

    def test_too_few_sessions(self):
        self.assertIsNone(js_eval(MP_JS, "mpFit(DATA)", [{"y": 0, "dow": 0, "early": 1}] * 10))

    def test_first_45_sessions_and_uncounted_months_are_left_out(self):
        rows = [{"date": d, "total_rev": 10.0} for d in self.DAYS]
        got = js_eval(MP_JS, "mpSample(DATA, 'mcx', mpMonths(DATA, '2025-12'))", rows)
        self.assertEqual(got[0]["date"], self.DAYS[45])
        self.assertTrue(all(p["date"] < "2025-12-01" for p in got))    # December is the running month
        self.assertAlmostEqual(got[0]["y"], 0)


@unittest.skipUnless(NODE, "node not installed")
class ModelWindows(unittest.TestCase):
    def test_last_12_months_are_the_complete_months_before_the_running_one(self):
        rows = [{"date": d, "total_rev": 10.0 + (i % 7)} for i, d in enumerate(weekdays("2024-01-01", "2025-06-10"))]
        got = js_eval(MP_JS, "mpModel({ bse: DATA, mcx: null, nse: [] }, '2025-06')", rows)
        self.assertIsNone(got["mcx"])
        self.assertIsNone(got["nse"])
        b = got["bse"]
        self.assertEqual(b["from12"], "2024-06")
        self.assertEqual((b["last12"]["paired"]["n"], b["last12"]["paired"]["from"], b["last12"]["paired"]["to"]),
                         (12, "2024-06", "2025-05"))
        self.assertEqual(b["all"]["paired"]["n"], 17)
        self.assertEqual(b["last"], "2025-06-10")


class Wiring(unittest.TestCase):
    def test_panel_sits_below_the_weekly_adr_panel_and_the_vix_panels_have_their_own_tab(self):
        html = (ROOT / "dashboard" / "index.html").read_text()
        self.assertLess(html.index('id="weeklyAdrPanel"'), html.index('id="monthPhasePanel"'))
        revenue = section(html, "tab-revenue")
        self.assertIn('id="monthPhasePanel"', revenue)
        self.assertNotIn('id="vixPanel"', revenue)
        vix = section(html, "tab-vix")
        for panel in ("vixPanel", "adrDriversPanel", "vixHistoryPanel", "vixLowRisingPanel", "commodityVixPanel"):
            self.assertIn(f'id="{panel}"', vix)
            self.assertNotIn(f'id="{panel}"', revenue)
        self.assertIn('<script src="./js/29-month-phase.js"></script>', html)
        summary = (ROOT / "dashboard" / "js" / "10-revenue-summary.js").read_text()
        self.assertRegex(summary, re.compile(r"buildWeeklyAdrPanel\(\)[^\n]*\n\s*buildMonthPhasePanel\(\)"))


if __name__ == "__main__":
    unittest.main()
