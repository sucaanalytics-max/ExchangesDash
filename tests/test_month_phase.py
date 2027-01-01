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
                     "mpOutReason", "mpQuarterOf", "mpFYOf", "mpRollup", "mpQuarters", "mpYears", "mpWithChanges", "mpLedgerKeys", "mpLedgerRows", "mpFyMonthLabel", "MP_PERIODS", "MP_MEASURES", "mpCsv"]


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
class QuartersAndChanges(unittest.TestCase):
    def test_indian_fy_quarter_of_a_month(self):
        got = js_eval(MP_JS, "['2026-04', '2026-06', '2026-12', '2027-01', '2027-03'].map(mpQuarterOf)")
        self.assertEqual([(q["key"], q["label"]) for q in got],
                         [("2026-04", "Q1 FY 2027"), ("2026-04", "Q1 FY 2027"), ("2026-10", "Q3 FY 2027"),
                          ("2027-01", "Q4 FY 2027"), ("2027-01", "Q4 FY 2027")])

    def test_quarters_pool_their_months_sessions(self):
        level = {"04": 10.0, "05": 20.0, "06": 30.0}
        rows = [{"date": d, "total_rev": level.get(d[5:7], 5.0)} for d in weekdays("2025-01-13", "2025-07-08")]
        got = js_eval(MP_JS, "mpQuarters(mpMonths(DATA, '2025-07'))", rows)
        self.assertEqual([(q["label"], q["counted"], q["provisional"], q["partial"], q["reason"]) for q in got],
                         [("Q4 FY 2025", False, False, True, "data start partway"), ("Q1 FY 2026", True, False, False, ""),
                          ("Q2 FY 2026", False, True, False, "running quarter")])
        q1 = got[1]
        n = {m: len(weekdays(f"2025-{m}-01", f"2025-{m}-{30 if m != '05' else 31}")) for m in level}   # 22, 22, 21
        self.assertEqual((q1["nEarly"], q1["nAll"]), (30, sum(n.values())))
        self.assertAlmostEqual(q1["early"], 20.0)
        self.assertAlmostEqual(q1["whole"], sum(level[m] * n[m] for m in level) / sum(n.values()))
        self.assertAlmostEqual(q1["late"], sum(level[m] * (n[m] - 10) for m in level) / (sum(n.values()) - 30))

    def test_changes_against_the_period_steps_back(self):
        periods = [{"month": "2025-01", "early": 10, "late": 20, "whole": 15}, {"month": "2025-02", "early": 11, "late": 18, "whole": 15},
                   {"month": "2026-01", "early": 12, "late": None, "whole": 18}, {"month": "2026-02", "early": 9, "late": 9, "whole": 9, "partial": True}]
        got = js_eval(MP_JS, "mpWithChanges(DATA, { mom: 1, yoy: 12 }).map(p => p.chg)", periods)
        self.assertEqual(got[0], {"mom": {"early": None, "late": None, "whole": None}, "yoy": {"early": None, "late": None, "whole": None}})
        self.assertAlmostEqual(got[1]["mom"]["early"], 0.1)
        self.assertAlmostEqual(got[1]["mom"]["late"], -0.1)
        self.assertEqual(got[1]["mom"]["whole"], 0)
        self.assertAlmostEqual(got[2]["yoy"]["early"], 0.2)
        self.assertIsNone(got[2]["yoy"]["late"])                 # no late sessions yet
        self.assertIsNone(got[2]["mom"]["early"])                # no Dec 2025
        self.assertEqual(got[3]["mom"], {"early": None, "late": None, "whole": None})   # partial: numbering off

    def test_quarters_compare_with_the_quarter_before_and_a_year_earlier(self):
        quarters = [{"key": "2025-04", "early": 10, "late": 10, "whole": 10}, {"key": "2025-07", "early": 12, "late": 9, "whole": 11},
                    {"key": "2026-04", "early": 15, "late": 12, "whole": 13}]
        got = js_eval(MP_JS, "mpWithChanges(DATA, { qoq: 3, yoy: 12 }).map(p => p.chg)", quarters)
        self.assertAlmostEqual(got[1]["qoq"]["early"], 0.2)
        self.assertAlmostEqual(got[2]["yoy"]["late"], 0.2)
        self.assertIsNone(got[2]["qoq"]["early"])


@unittest.skipUnless(NODE, "node not installed")
class PeriodLedger(unittest.TestCase):
    def test_indian_fy_of_a_month(self):
        got = js_eval(MP_JS, "['2026-03', '2026-04', '2026-12', '2027-03'].map(mpFYOf)")
        self.assertEqual([(y["key"], y["label"]) for y in got],
                         [("2025-04", "FY 2026"), ("2026-04", "FY 2027"), ("2026-04", "FY 2027"), ("2026-04", "FY 2027")])

    def test_years_pool_their_months_and_a_short_first_year_is_partial(self):
        rows = [{"date": d, "total_rev": 5.0} for d in weekdays("2024-09-02", "2026-02-10")]
        got = js_eval(MP_JS, "mpYears(mpMonths(DATA, '2026-02'))", rows)
        self.assertEqual([(y["label"], len(y["months"]), y["partial"], y["provisional"], y["counted"], y["reason"]) for y in got],
                         [("FY 2025", 7, True, False, False, "data start partway"), ("FY 2026", 11, False, True, False, "running year")])
        self.assertEqual(got[0]["nEarly"], 70)

    def test_months_are_named_as_in_revenue_summary(self):
        self.assertEqual(js_eval(MP_JS, "['2026-12', '2027-01', '2026-04'].map(mpFyMonthLabel)"),
                         ["FY 2027 December", "FY 2027 January", "FY 2027 April"])

    def test_default_rows_are_the_latest_and_the_steps_back(self):
        months = [{"month": f"{y}-{m:02d}"} for y in (2025, 2026) for m in range(1, 13)][:23]   # to 2026-11
        got = js_eval(MP_JS, "mpLedgerKeys(DATA, [0, 1, 2, 12])", months)
        self.assertEqual(got, ["2026-11", "2026-10", "2026-09", "2025-11"])

    def test_picked_rows_stay_where_the_data_have_them_and_short_data_fall_back_to_the_oldest(self):
        months = [{"month": m} for m in ("2026-06", "2026-07", "2026-08", "2026-09")]
        got = js_eval(MP_JS, "mpLedgerKeys(DATA, [0, 1, 2, 12], [null, '2026-06', '2019-01'])", months)
        self.assertEqual(got, ["2026-09", "2026-06", "2026-07", "2026-06"])
        self.assertEqual(js_eval(MP_JS, "mpLedgerKeys([], [0, 1])"), [])

    def test_pct_chg_is_the_top_row_against_each_row(self):
        quarters = [{"key": "2025-10", "early": 50, "late": 40, "whole": 45}, {"key": "2026-07", "early": 40, "late": 50, "whole": 45},
                    {"key": "2026-10", "early": 60, "late": None, "whole": 60}]
        got = js_eval(MP_JS, "mpLedgerRows(DATA, ['2026-10', '2026-07', '2025-10'])", quarters)
        self.assertEqual(got[0]["chg"], {"early": None, "late": None, "whole": None})
        self.assertAlmostEqual(got[1]["chg"]["early"], 0.5)                  # 60 against 40: QoQ +50 %
        self.assertAlmostEqual(got[2]["chg"]["whole"], 60 / 45 - 1)          # YoY
        self.assertIsNone(got[1]["chg"]["late"])                              # the running quarter has no late sessions yet


@unittest.skipUnless(NODE, "node not installed")
class MonthCsv(unittest.TestCase):
    def rows(self):
        return [{"date": d, "total_rev": 8.0 if int(d[8:]) <= 14 else 12.0} for d in weekdays("2025-01-13", "2025-03-05")]

    def test_one_line_a_month_oldest_first_with_changes_and_the_reason_a_month_is_out(self):
        csv = js_eval(MP_JS, "mpCsv({ months: mpWithChanges(mpMonths(DATA, '2025-03'), { mom: 1, yoy: 12 }) })", self.rows()).splitlines()
        self.assertEqual(csv[0], "month,early_adr_cr,early_sessions,early_mom,early_yoy,late_adr_cr,late_sessions,late_mom,late_yoy,"
                                 "whole_adr_cr,whole_sessions,whole_mom,whole_yoy,early_vs_late,counted,note")
        self.assertEqual([line.split(",")[0] for line in csv[1:]], ["2025-01", "2025-02", "2025-03"])
        feb = csv[2].split(",")
        # Feb 2025: 20 weekdays, the 1st–14th are 10 of them at 8, the 15th on 10 at 12; Jan is partial, so no MoM
        self.assertEqual(feb[1:13], ["8", "10", "", "", "12", "10", "", "", "10", "20", "", ""])
        self.assertEqual(feb[13:], [str(round(8 / 12 - 1, 4)), "yes", ""])
        self.assertEqual(csv[1].split(",")[14:], ["no", "data start partway"])
        mar = csv[3].split(",")
        self.assertEqual((mar[1], mar[3], mar[5], mar[6], mar[14], mar[15]), ("8", "0", "", "0", "no", "running month"))

    def test_by_quarter(self):
        csv = js_eval(MP_JS, "mpCsv({ quarters: mpWithChanges(mpQuarters(mpMonths(DATA, '2025-03')), { qoq: 3, yoy: 12 }) }, 'quarter')",
                      self.rows()).splitlines()
        self.assertTrue(csv[0].startswith("quarter,early_adr_cr,early_sessions,early_qoq,early_yoy,late_adr_cr"))
        self.assertEqual(csv[1].split(",")[0], "Q4 FY 2025")
        self.assertEqual(csv[1].split(",")[-2:], ["no", "running quarter"])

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
        # Both are full panels behind the cards' links (29-revenue-patterns.js): closed in the page
        for panel in ("weeklyAdrPanel", "revExpiryPanel", "monthPhasePanel"):
            self.assertRegex(revenue, re.compile(rf'id="{panel}"[^>]* hidden>'))
        self.assertLess(revenue.index('id="subtab-rev-cash"'), revenue.index('id="revCards"'))


if __name__ == "__main__":
    unittest.main()
