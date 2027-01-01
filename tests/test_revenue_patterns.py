"""The cards under the Revenue Summary table (dashboard/js/29-revenue-patterns.js):
week, expiry and early-vs-late models, their sentences and the short notes."""
import datetime as dt
import unittest

from helpers import NODE, js_eval

UNIT = ["revPatternUnit", "fmtNum"]
TEXT = ["revPct", "revPctAbs", "fmtTradeDate", "MP_EARLY", "MP_LATE_TO", "rxDate", "mpMonthLabel"]
EXPIRY = ["revExpiryMonths", "revExpiryAvg", "revExpiryQuarters", "mpAddMonths", "shiftQuarter", "quarterSortKey", "mergeFlags"]
# One weekly expiry each Tuesday, the month-end one the last of them
STUBS = """(globalThis.periodFlags = () => null, globalThis.rowsFlags = () => null,
  globalThis.computeWeekExpiryDates = rows => rows.filter(r => r.tue).map(r => ({ expiryDate: r.date })),
  globalThis.computeMonthExpiryDates = rows => Object.entries(Object.fromEntries(rows.filter(r => r.tue).map(r => [r.date.slice(0, 7), r.date])))
    .map(([monthKey, expiryDate]) => ({ monthKey, expiryDate })), %s)"""


def week(monday, avg, sessions=5, complete=True):
    return {"week": monday, "avg": avg, "sessions": sessions, "complete": complete}


def tuesdays(first, last, rev):
    """Rows for every Tuesday; rev(date, is_month_end)"""
    d, out = dt.date.fromisoformat(first), []
    while d <= dt.date.fromisoformat(last):
        if d.weekday() == 1:
            end = (d + dt.timedelta(7)).month != d.month
            q = (d.month - 4) % 12 // 3 + 1
            out.append({"date": d.isoformat(), "tue": True, "total_rev": rev(d, end),
                        "fy_quarter": f"Q{q} FY {d.year + (d.month >= 4)}"})
        d += dt.timedelta(1)
    return out


@unittest.skipUnless(NODE, "node not installed")
class Rows(unittest.TestCase):
    def test_maps_the_field_and_keeps_every_session_date(self):
        rows = [{"date": "2026-12-01", "opt_rev": 4, "total_rev": 9}, {"date": "2026-12-02", "opt_rev": None, "total_rev": 9},
                {"date": "2024-08-01", "opt_rev": 3, "total_rev": 9, "modelled": True}]
        got = js_eval(["revPatternMap"], "(r => ({ r, d: [...r.tradingDates].sort() }))(revPatternMap(DATA, 'opt_rev'))", rows)
        self.assertEqual([(r["date"], r["total_rev"]) for r in got["r"]], [("2026-12-01", 4)])
        self.assertEqual(got["d"], ["2024-08-01", "2026-12-01", "2026-12-02"])

    def test_nothing_above_zero_is_no_data(self):
        self.assertIsNone(js_eval(["revPatternMap"], "revPatternMap(DATA, 'fut_rev')", [{"date": "2026-12-01", "fut_rev": 0}]))
        self.assertIsNone(js_eval(["revPatternMap"], "revPatternMap(undefined, 'fut_rev')"))


@unittest.skipUnless(NODE, "node not installed")
class Weeks(unittest.TestCase):
    NSE = [week("2026-12-28", 59, 4, False), week("2026-12-21", 58, 4), week("2026-12-14", 55)]
    BSE = [week("2026-12-28", 23, 4, False), week("2026-12-21", 21), week("2026-12-14", 18), week("2026-12-07", 19)]

    def weeks(self, exs):
        return js_eval(["revWeeks"], "revWeeks(DATA.by, DATA.exs)", {"by": {"nse": self.NSE, "bse": self.BSE, "mcx": []}, "exs": exs})

    def test_unfinished_week_has_no_change(self):
        w = self.weeks(["nse"])
        self.assertIsNone(w[0]["wow"])
        self.assertAlmostEqual(w[1]["wow"], 58 / 55 - 1)
        self.assertIsNone(w[2]["wow"])                       # nothing before it

    def test_combined_adds_the_weeks_every_exchange_has(self):
        w = self.weeks(["nse", "bse", "mcx"])                # MCX has no data here: left out, not a blank page
        self.assertEqual([(x["week"], x["avg"], x["sessions"], x["complete"]) for x in w],
                         [("2026-12-28", 82, 4, False), ("2026-12-21", 79, 4, True), ("2026-12-14", 73, 5, True)])
        self.assertEqual(self.weeks(["mcx"]), [])

    def say(self, weeks, seg="total", contracts=False):
        return js_eval(["revWeekSentence"] + UNIT + TEXT, "revWeekSentence(DATA.w, revPatternUnit(DATA.s, DATA.c))",
                       {"w": weeks, "s": seg, "c": contracts})

    def test_sentence(self):
        w = self.weeks(["nse"])
        self.assertEqual(self.say(w), "Week of 21 Dec: <b>₹58.00 Cr</b> a day, <b>+5.5\u00a0%</b> on the week before. "
                                      "This week so far: <b>₹59.00 Cr</b>.")
        self.assertIn("<b>58.00 Cr</b> options contracts a day", self.say(w, "options", True))
        self.assertIn("level with the week before", self.say([{**w[1], "wow": 0}]))
        self.assertEqual(self.say(w[:1]), "This week so far: <b>₹59.00 Cr</b> a day.")


@unittest.skipUnless(NODE, "node not installed")
class Expiries(unittest.TestCase):
    # Month-end days earn 120 against 100; December 2026 90 against 100
    ROWS = tuesdays("2025-10-01", "2026-12-31", lambda d, end: (90 if (d.year, d.month) == (2026, 12) else 120) if end else 100)

    def run_js(self, expr):
        return js_eval(EXPIRY + UNIT + TEXT + ["revExpirySentence"], STUBS % f"(ms => {expr})(revExpiryMonths(DATA, 'nse'))", self.ROWS)

    def test_months(self):
        ms = self.run_js("ms")
        last = ms[-1]
        self.assertEqual((last["month"], last["date"], last["v"], last["others"], last["nOthers"]), ("2026-12", "2026-12-29", 90, 100, 4))
        self.assertAlmostEqual(last["gap"], -0.1)
        self.assertAlmostEqual(last["mom"], -0.25)
        self.assertAlmostEqual(last["yoy"], -0.25)
        self.assertIsNone(ms[0]["mom"])
        self.assertIsNone(ms[0]["yoy"])

    def test_average_is_a_ratio_of_averages(self):
        a = self.run_js("revExpiryAvg(ms, 12)")
        self.assertEqual((a["n"], a["v"], a["others"]), (12, 117.5, 100))
        self.assertAlmostEqual(a["gap"], 0.175)
        self.assertIsNone(js_eval(EXPIRY, "revExpiryAvg([{ v: 1, others: null }], 12)"))

    def test_quarters(self):
        q = self.run_js("revExpiryQuarters(ms)")
        self.assertEqual([x["q"] for x in q], ["Q3 FY 2026", "Q4 FY 2026", "Q1 FY 2027", "Q2 FY 2027", "Q3 FY 2027"])
        self.assertAlmostEqual(q[-1]["v"], 110)
        self.assertAlmostEqual(q[-1]["qoq"], 110 / 120 - 1)
        self.assertAlmostEqual(q[-1]["yoy"], 110 / 120 - 1)
        self.assertIsNone(q[0]["qoq"])

    def test_sentence(self):
        self.assertEqual(self.run_js("revExpirySentence(ms, revPatternUnit('total', false))"),
                         "The month-end expiry earned <b>17.5\u00a0%</b> more revenue than the month's other expiries over 12 months. "
                         "In Dec: <b>10.0\u00a0%</b> less.")
        self.assertIn("had <b>17.5\u00a0%</b> more options contracts than", self.run_js("revExpirySentence(ms, revPatternUnit('options', true))"))


@unittest.skipUnless(NODE, "node not installed")
class EarlyVsLate(unittest.TestCase):
    def say(self, p):
        return js_eval(["revEarlySentence"] + TEXT, "revEarlySentence('NSE', DATA)", p)

    def test_sentences(self):
        self.assertEqual(self.say({"n": 45, "k": 28, "pct": -0.057, "t": -3.4}),
                         "NSE's first 10 sessions average 5.7\u00a0% below sessions 11 to 25; lower in 28 of 45 months.")
        self.assertIn("4.0\u00a0% above sessions 11 to 25; higher in 30 of 45", self.say({"n": 45, "k": 15, "pct": 0.04, "t": 2.5}))
        self.assertIn("No clear pattern for NSE", self.say({"n": 45, "k": 23, "pct": 0.001, "t": 0.0}))
        self.assertIn("Not enough full months", self.say({"n": 1, "k": 1, "pct": -0.1, "t": None}))

    def test_proof(self):
        proof = lambda t, e: js_eval(["revEarlyProof"] + TEXT, "revEarlyProof({ pct: -0.032, t: DATA.t }, DATA.e)", {"t": t, "e": e})
        self.assertEqual(proof(-2.2, True), "After allowing for expiry days and the day of the week, the gap is −3.2\u00a0%. "
                                            "That is more than chance alone would explain.")
        self.assertIn("After allowing for the day of the week,", proof(1.2, False))
        self.assertIn("could be chance", proof(1.2, False))


@unittest.skipUnless(NODE, "node not installed")
class Notes(unittest.TestCase):
    def notes(self, **kw):
        data = {"exs": ["nse"], "contracts": False, "feeFrom": [], "special": None, "hasDr": True, **kw}
        return dict(js_eval(["revNotesList", "rxDate", "fmtNum"], "revNotesList(DATA)", data))

    def test_topics_by_view(self):
        self.assertEqual(list(self.notes()), ["Fees", "Expiries", "Special sessions", "Commodities"])
        self.assertEqual(list(self.notes(exs=["bse"])), ["Fees", "Expiries", "Special sessions"])
        self.assertEqual(list(self.notes(exs=["mcx"], hasDr=False)), ["Revenue", "History", "Special sessions"])
        self.assertEqual(list(self.notes(contracts=True)), ["Contracts", "Expiries", "Special sessions"])
        mcx = self.notes(exs=["mcx"], contracts=True, hasDr=False)
        self.assertEqual(list(mcx), ["Contracts", "History", "Special sessions"])
        self.assertNotIn("Cash", mcx["Contracts"])

    def test_fee_change_and_latest_special_session(self):
        n = self.notes(exs=["bse"], feeFrom=[{"ex": "bse", "from": "2027-01-01"}],
                       special={"date": "2026-11-08", "session": "muhurat", "total_rev": 1.234})
        self.assertIn("BSE's changed on 1 Jan 2027.", n["Fees"])
        self.assertIn("the latest was Muhurat on 8 Nov 2026 (₹1.23 Cr).", n["Special sessions"])

    def test_percent_text(self):
        self.assertEqual(js_eval(["revPct"], "[0.058, -0.057, 0.0004, null].map(x => revPct(x))"),
                         ["+5.8\u00a0%", "−5.7\u00a0%", "0\u00a0%", "—"])


if __name__ == "__main__":
    unittest.main()
