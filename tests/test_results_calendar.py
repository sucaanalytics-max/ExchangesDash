"""scripts/results_calendar.py without the network: quarters and trade dates on the equity
calendar, filing timings, parsing NSE's board-meeting records and BSE's intimations, the
record built for the Results Signals tab, and rewriting the file only on a change."""

import json
import re
import tempfile
import unittest
from datetime import date
from pathlib import Path

from helpers import ROOT  # noqa: F401  (also puts scripts/ on sys.path)

import results_calendar as rc


class Quarters(unittest.TestCase):
    def test_quarter_and_reported_quarter(self):
        self.assertEqual(rc.quarter_of(date(2026, 11, 4)), "Q3 FY 2027")
        self.assertEqual(rc.reported_quarter(date(2026, 11, 4)), "Q2 FY 2027")
        self.assertEqual(rc.reported_quarter(date(2026, 4, 16)), "Q4 FY 2026")
        self.assertEqual(rc.reported_quarter(date(2026, 7, 15)), "Q1 FY 2027")
        self.assertEqual(rc.reported_quarter(date(2027, 1, 14)), "Q3 FY 2027")
        self.assertEqual(rc.next_quarter("Q4 FY 2026"), "Q1 FY 2027")
        self.assertEqual(rc.prev_quarter("Q1 FY 2027"), "Q4 FY 2026")


class TradeDates(unittest.TestCase):
    def test_entry_skips_holidays(self):
        # BSE's Q2 FY27 results: 11 sessions back from 4 Nov skips the 20 Oct holiday
        self.assertEqual(rc.trade_dates(date(2026, 11, 4)),
                         {"results_session": "2026-11-04", "entry_close": "2026-10-19", "exit_close": "2026-11-05"})

    def test_results_on_a_holiday_count_from_the_next_session(self):
        # Angel One met on 15 Jan 2026, an equity holiday
        self.assertEqual(rc.trade_dates(date(2026, 1, 15)),
                         {"results_session": "2026-01-16", "entry_close": "2025-12-31", "exit_close": "2026-01-19"})


class Timing(unittest.TestCase):
    def test_each_kind(self):
        self.assertEqual(rc.filing_timing("2026-11-03 19:41:05"), ("after close", "2026-11-04"))
        self.assertEqual(rc.filing_timing("2026-10-14 12:46:35"), ("during hours", "2026-10-14"))
        self.assertEqual(rc.filing_timing("2026-11-09 08:30:00"), ("before open", "2026-11-09"))
        self.assertEqual(rc.filing_timing("2026-10-31 14:16:33"), ("non-trading day", "2026-11-02"))   # a Saturday
        self.assertEqual(rc.filing_timing("2026-11-06 18:00:00"), ("after close", "2026-11-09"))       # Friday evening
        self.assertEqual(rc.filing_timing("2026-11-23 18:00:00"), ("after close", "2026-11-25"))       # 24 Nov a holiday


class ParseNse(unittest.TestCase):
    ROWS = [
        {"bm_date": "14-Jan-2027", "bm_purpose": "Board Meeting Intimation",
         "bm_desc": "X has informed the Exchange about Board Meeting to be held on 14-Jan-2027 to inter-alia consider and approve the Unaudited Financial Results",
         "bm_timestamp": "05-Jan-2027 16:16:53"},
        {"bm_date": "14-Jan-2027", "bm_purpose": "Financial Results", "bm_desc": "", "bm_timestamp": "06-Jan-2027 10:00:00"},
        {"bm_date": "15-Oct-2026", "bm_purpose": "Board Meeting Intimation",
         "bm_desc": "X has informed the Exchange about Board Meeting to be held on 15-Oct-2026 to consider Dividend.",
         "bm_timestamp": "06-Oct-2026 16:16:53"},
        {"bm_date": "15-Oct-2026", "bm_purpose": "Financial Results/Dividend", "bm_desc": "", "bm_timestamp": "-"},
        {"bm_date": "03-Feb-2026", "bm_purpose": "Fund Raising", "bm_desc": "", "bm_timestamp": "28-Jan-2026 10:00:00"},
    ]

    def test_results_meetings_with_earliest_notice(self):
        self.assertEqual(rc.parse_nse_meetings(self.ROWS), {"2027-01-14": "2027-01-05", "2026-10-15": None})


class ParseBse(unittest.TestCase):
    def test_intimation_dates(self):
        rows = [
            {"NEWSSUB": "Board Meeting Intimation for To Consider And Approve The Un-Audited Financial Results",
             "HEADLINE": "Multi Commodity Exchange Of India Ltdhas informed BSE that the meeting of the Board of Directors of the Company is scheduled on 03/11/2026 ,inter alia, to consider and approve the Un-audited Financial Results",
             "DissemDT": "2026-10-13T15:00:23.73"},
            {"NEWSSUB": "Board Meeting Outcome for Outcome Of The Board Meeting - Tuesday, November 03, 2026",
             "HEADLINE": "The Board ... has approved the Un-audited Financial Results", "DissemDT": "2026-11-03T19:41:05.21"},
            {"NEWSSUB": "Board Meeting Intimation for Fund Raising",
             "HEADLINE": "... is scheduled on 20/12/2026 ,inter alia, to consider raising funds", "DissemDT": "2026-12-10T10:00:00"},
        ]
        self.assertEqual(rc.parse_bse_meetings(rows), {"2026-11-03": "2026-10-13"})


class Filings(unittest.TestCase):
    def test_earliest_results_filing_in_the_window(self):
        items = [
            {"desc": "Copy of Newspaper Publication", "attchmntText": "extract of unaudited financial results", "exchdisstime": "16-Oct-2026 15:00:00"},
            {"desc": "Financial Result Updates", "attchmntText": "the financial results", "exchdisstime": "15-Oct-2026 17:30:00"},
            {"desc": "Outcome of Board Meeting", "attchmntText": "financial results for the period", "exchdisstime": "15-Oct-2026 17:18:59"},
            {"desc": "Outcome of Board Meeting", "attchmntText": "financial results", "exchdisstime": "-", "an_dt": "11-Oct-2026 10:00:00"},
        ]
        self.assertEqual(rc.filing_from_nse(items, date(2026, 10, 15)), "2026-10-15 17:18:59")

    def test_submission_time_when_no_dissemination_time(self):
        items = [{"desc": "Financial Result Updates", "attchmntText": "financial results", "exchdisstime": "-", "an_dt": "03-Nov-2017 16:16:00"}]
        self.assertEqual(rc.filing_from_nse(items, date(2017, 11, 3)), "2017-11-03 16:16:00")

    def test_bse(self):
        items = [{"NEWSSUB": "Board Meeting Intimation for results", "HEADLINE": "scheduled on 03/11/2026", "DissemDT": "2026-10-13T15:00:23"},
                 {"NEWSSUB": "Board Meeting Outcome for Outcome Of The Board Meeting", "HEADLINE": "approved the Un-audited Financial Results",
                  "DissemDT": "2026-11-03T19:41:05.21"}]
        self.assertEqual(rc.filing_from_bse(items, date(2026, 11, 3)), "2026-11-03 19:41:05")


class Record(unittest.TestCase):
    SPEC = {"id": "angelone", "name": "Angel One", "feed": "nse", "symbol": "ANGELONE"}
    TODAY = date(2026, 11, 29)

    def hist(self, fresh=None, previous=None, ok=True):
        return rc.merge_history(previous, ["2026-01-15", "2026-04-16", "2026-07-15", "2026-10-15"], fresh or {}, self.TODAY, ok)

    def test_provisional_from_last_years_quarter(self):
        h = self.hist()
        h["2026-10-15"]["filed_at"] = "2026-10-15 17:18:59"
        r = rc.build_record(self.SPEC, h, self.TODAY)
        self.assertEqual(r["next"], {"quarter": "Q3 FY 2027", "date": "2027-01-14", "status": "provisional", "announced_on": None,
                                     "basis": "2026-01-15 + 52 weeks", "results_session": "2027-01-14",
                                     "entry_close": "2026-12-30", "exit_close": "2027-01-15"})
        self.assertEqual((r["last"]["quarter"], r["last"]["timing"], r["last"]["reaction_session"]),
                         ("Q2 FY 2027", "after close", "2026-10-16"))
        self.assertEqual(r["listing"], "NSE:ANGELONE")

    def test_announced_date_wins_and_a_rescheduled_meeting_keeps_the_latest_notice(self):
        h = self.hist({"2027-01-12": "2026-12-20", "2027-01-19": "2027-01-05"})
        r = rc.build_record(self.SPEC, h, self.TODAY)
        self.assertEqual((r["next"]["date"], r["next"]["status"], r["next"]["announced_on"]), ("2027-01-19", "announced", "2027-01-05"))

    def test_a_meeting_no_longer_listed_is_dropped_only_when_the_exchange_was_read(self):
        prev = [{"date": "2027-01-12", "announced_on": "2026-12-20", "source": "exchange", "filed_at": None}]
        self.assertNotIn("2027-01-12", self.hist({}, prev, ok=True))
        self.assertIn("2027-01-12", self.hist({}, prev, ok=False))

    def test_results_day_itself_is_the_last_results_until_filed(self):
        h = self.hist({"2027-01-14": "2027-01-05"})
        r = rc.build_record(self.SPEC, h, date(2027, 1, 14))
        self.assertEqual((r["last"]["date"], r["last"]["filed_at"]), ("2027-01-14", None))
        self.assertNotIn("timing", r["last"])
        self.assertEqual((r["next"]["quarter"], r["next"]["status"]), ("Q4 FY 2027", "provisional"))


class WriteIfChanged(unittest.TestCase):
    def test_generated_at_alone_does_not_rewrite(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "cal.json"
            body = rc.payload({"x": {"next": None}}, [], date(2026, 11, 29))
            self.assertTrue(rc.write_if_changed(p, body))
            self.assertIn("generated_at", json.loads(p.read_text()))
            self.assertFalse(rc.write_if_changed(p, body))
            self.assertTrue(rc.write_if_changed(p, {**body, "errors": ["MCX: board meetings: HTTP 400"]}))


class MatchesTheTab(unittest.TestCase):
    def test_every_name_in_the_tab_has_a_calendar_id(self):
        js = (ROOT / "dashboard" / "js" / "24-signals.js").read_text()
        self.assertEqual(set(re.findall(r"\{ id: '([a-z]+)', name:", js)), {n["id"] for n in rc.NAMES})
        self.assertEqual(set(rc.SEED_RESULTS), {n["id"] for n in rc.NAMES})


if __name__ == "__main__":
    unittest.main()
