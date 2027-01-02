"""Brokers → Revenue Summary blocks in the exchanges' format (dashboard/js/30-brokers.js): the periods the rows
open on, each row's own published figure and % chg, the derived Week rows, and the days behind the Exp counts."""

import unittest

from helpers import NODE, js_eval

CONSTS = ["BRK_MIN_OPEN_DAYS", "BRK_TABLES", "BRK_WEEK_COMPS", "BRK_WEEKDAYS", "BRK_FY_MONTHS"]
FUNCS = ["brkDefaultKey", "brkDefaultRows", "brkRows", "brkPeriodRow", "brkRowChange", "brkMeanRow", "brkWeekRows",
         "brkPctInt", "brkPct", "brkChgClass", "brkPanelSegments", "brkPanelDays", "brkPeriodsOf", "brkPeriodOrder",
         "brkExpDates", "brkExpiryCount"]


def page(expr, summary=None):
    return js_eval(CONSTS + FUNCS, f"(() => {{ globalThis.BRK = {{ summary: DATA }}; return {expr}; }})()", summary)


def cell(ptype, key, table, label, value, comparison=None, comp=None, note=None, regime="actual"):
    return dict(panel="F&O", period_type=ptype, period_key=key, table_name=table, row_label=label, value=value,
                comparison=comparison, comp_value=comp, note=note, regime=regime)


@unittest.skipUnless(NODE, "node not installed")
class DefaultRows(unittest.TestCase):
    PERIODS = {"FY": ["FY 2027", "FY 2026", "FY 2025"],
               "Q": ["Q3 FY 2027", "Q2 FY 2027", "Q1 FY 2027", "Q4 FY 2026", "Q3 FY 2026", "Q2 FY 2026"],
               "M": ["FY 2027 December", "FY 2027 November", "FY 2027 October", "FY 2027 September"]}

    def test_as_the_exchanges(self):
        out = page("brkDefaultRows(DATA)", {"periods": self.PERIODS})
        self.assertEqual(out, {"FY": ["FY 2027", "FY 2026"],
                               "Q": ["Q3 FY 2027", "Q2 FY 2027", "Q1 FY 2027", "Q3 FY 2026"],
                               "M": ["FY 2027 December", "FY 2027 November", "FY 2027 October"]})

    def test_a_period_just_opened_is_skipped(self):
        out = page("brkDefaultRows(DATA)", {"periods": self.PERIODS, "open": {
            "Q": {"key": "Q3 FY 2027", "days": 2}, "M": {"key": "FY 2027 December", "days": 2}}})
        self.assertEqual(out["Q"], ["Q2 FY 2027", "Q1 FY 2027", "Q4 FY 2026", "Q2 FY 2026"])
        self.assertEqual(out["M"], ["FY 2027 November", "FY 2027 October", "FY 2027 September"])

    def test_short_history_repeats_the_oldest(self):
        out = page("brkDefaultRows(DATA)", {"periods": {"FY": ["FY 2027"], "Q": ["Q3 FY 2027", "Q2 FY 2027"], "M": []}})
        self.assertEqual(out, {"FY": ["FY 2027", "FY 2027"],
                               "Q": ["Q3 FY 2027", "Q2 FY 2027", "Q2 FY 2027", "Q2 FY 2027"], "M": []})


@unittest.skipUnless(NODE, "node not installed")
class Rows(unittest.TestCase):
    def test_a_row_reads_its_own_period(self):
        cells = [cell("FY", "FY 2027", "Financial Year", "FY 2027", 12.0, "YoY", 0.2),
                 cell("FY", "FY 2027", "Financial Year", "FY 2026", 99.0),          # a comparison row: not read
                 cell("FY", "FY 2026", "Financial Year", "FY 2026", 10.0, "YoY", None, "no FY 2025"),
                 cell("FY", "FY 2025", "Financial Year", "FY 2025", None, note="series starts late")]
        out = page("(n => [['FY 2027', 'FY 2026', 'FY 2025', 'FY 2024'].map(k => brkPeriodRow('F&O', 'FY', k, n).value), n])([])",
                   {"cells": cells})
        self.assertEqual(out, [[12.0, 10.0, None, None], ["series starts late"]])   # the missing YoY is not shown, nor noted

    def test_change_is_the_first_row_against_this_one(self):
        self.assertEqual(page("[brkRowChange(12, 10), brkRowChange(9, 12), brkRowChange(null, 1), brkRowChange(1, null), "
                              "brkRowChange(1, 0)]"), [0.2, -0.25, None, None, None])

    def test_changes_are_whole_and_coloured_as_rounded(self):
        self.assertEqual(page("[0.154, -0.004, 0.004, -0.27].map(v => [brkPct(v), brkChgClass(v)])"),
                         [["15%", "pos"], ["0%", "neu"], ["0%", "neu"], ["-27%", "neg"]])

    def week(self, friday=5.0, shown="[w, r.label, r.value, r.regime]"):
        days = [("Monday", 1.0), ("Tuesday", 2.0), ("Wednesday", 3.0), ("Thursday", 4.0), ("Friday", friday)]
        cells = [cell("asof", "x", "Week", "Last 5 trading days", 20.0, "WoW", 0.25, regime="estimate"),
                 cell("asof", "x", "Week", "Previous 5 trading days", 16.0),
                 cell("asof", "x", "Week", "Last 45 trading days", 15.0), cell("asof", "x", "Week", "Last 20 trading days", 17.0)]
        cells += [cell("asof", "x", "Weekday", d, v) for d, v in days]
        return page(f"brkWeekRows('F&O', []).map(([w, r]) => {shown})", {"cells": cells})

    def test_week_rows(self):
        self.assertEqual(self.week(), [
            ["l5", "Last 5 Days", 20, "estimate"], ["p5", "Prev 5 Days", 16, "actual"], ["l10", "Last 10 Days", 18, "estimate"],
            ["l20", "Last 20 Days", 17, "actual"], ["l45", "Last 45 Days", 15, "actual"],
            ["dow", "Mon–Fri Avg (Latest)", 3, "actual"]])

    def test_ten_and_twenty_days_against_the_last_45(self):
        out = dict(self.week(shown="[w, r.comps['vs last 45 days'] ?? null]"))
        self.assertAlmostEqual(out["l10"], 18 / 15 - 1)
        self.assertAlmostEqual(out["l20"], 17 / 15 - 1)
        self.assertEqual([out[k] for k in ("p5", "l45", "dow")], [None] * 3)

    def test_a_missing_weekday_leaves_no_average(self):
        self.assertEqual(self.week(friday=None)[-1], ["dow", "Mon–Fri Avg (Latest)", None, None])


@unittest.skipUnless(NODE, "node not installed")
class Days(unittest.TestCase):
    def test_special_sessions_stay_out_of_all_but_mtf(self):
        rows = [dict(trade_date=d, segment=s, revenue_cr=v) for d in ("2026-11-09", "2026-11-08", "2026-11-06", "2026-02-01", "2025-10-21")
                for s, v in (("fo", 2.0), ("cash", 1.0), ("comm", 0.5), ("mtf_gross", 3.0))]
        rows.append(dict(trade_date="2026-11-10", segment="comm", revenue_cr=9.0))      # MCX only: not a Broking day
        out = js_eval(CONSTS + FUNCS, "['Broking', 'MTF', 'Commodities'].map(p => brkPanelDays(p, DATA, new Set(['2025-10-21', '2026-11-08']))"
                                      ".map(d => [d.date, d.value]))", rows)
        self.assertEqual(out[0], [["2026-11-06", 3.5], ["2026-11-09", 3.5]])
        self.assertEqual([d for d, _ in out[1]], ["2025-10-21", "2026-02-01", "2026-11-06", "2026-11-08", "2026-11-09"])
        self.assertEqual([d for d, _ in out[2]], ["2026-11-06", "2026-11-09", "2026-11-10"])

    def test_period_labels(self):
        self.assertEqual(page("['2026-04-01', '2026-12-31', '2027-03-31'].map(brkPeriodsOf)"), [
            {"FY": "FY 2027", "Q": "Q1 FY 2027", "M": "FY 2027 April"},
            {"FY": "FY 2027", "Q": "Q3 FY 2027", "M": "FY 2027 December"},
            {"FY": "FY 2027", "Q": "Q4 FY 2027", "M": "FY 2027 March"}])

    def test_windows(self):
        dates = [f"2026-{m:02d}-15" for m in range(1, 13)]
        out = js_eval(CONSTS + FUNCS, "['m6:FY 2027 May', 'Q:Q3 FY 2027', 'w:p5'].map(w => brkExpDates(w, DATA))", dates)
        self.assertEqual(out[0], dates[:5])                    # Dec 2025 – May 2026, across the FY boundary
        self.assertEqual(out[1], dates[9:])
        self.assertEqual(out[2], dates[2:7])

    def test_latest_of_each_weekday(self):
        dates = ["2026-12-18", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28", "2026-12-29"]
        self.assertEqual(js_eval(CONSTS + FUNCS, "brkExpDates('w:dow', DATA)", dates),
                         ["2026-12-28", "2026-12-29", "2026-12-23", "2026-12-24", "2026-12-18"])

    def test_a_day_both_expire_counts_once(self):
        self.assertEqual(page("brkExpiryCount(['a', 'b', 'c'], new Set(['a', 'b']), new Set(['b']))"),
                         {"n": 2, "nse": 2, "bse": 1, "days": 3})


if __name__ == "__main__":
    unittest.main()
