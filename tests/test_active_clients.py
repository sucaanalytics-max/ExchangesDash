"""scripts/active_clients.py: reading NSE's Report 1C, dating it, joining brokers, the store."""
import contextlib
import io
import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

from helpers import ROOT
import active_clients as ac

OLD = [  # to FY26: active clients in the fourth column
    ["Report 1C:  Report of Redressal of Complaints", "", "", "", ""],
    ["", "Total number of active clients for all the stock brokers of the exchange", 1000.0, "", ""],
    ["", "Percentage of total number of complaints received as against total number of active clients", 0.02, "", ""],
    ["SN", "NAME OF THE TM", "DEFAULTER (YES/NO)", "UCC OF ACTIVE CLIENTS", "NO. OF COMPLAINTS RECEIVED AGAINST TM*",
     "PERCENTAGE OF NUMBER OF COMPLAINTS RECEIVED AS AGAINST NUMBER OF ACTIVE CLIENTS"],
    ["", "", "", "", "NO. OF COMPLAINTS"],
    [1.0, "ANGEL BROKING LIMITED", "No", 600.0, 5.0, 0.1],
    [2.0, "SMALL SHARES PVT. LTD.", "No", "-", 1.0, "-"],
    [3.0, "Zerodha", "No", 390.0, 1.0, 0.1],
    ["", "Total", "", 990.0, 7.0, 0.1],
]
NEW = [  # FY27: registered UCCs took that column, active clients moved
    ["", "Total number of active clients for all the stock brokers of the exchange", 1100.0, "", ""],
    ["SN", "NAME OF THE TM (as per SCORES)", "DEFAULTER", "NO. OF UCCs AT THE BEGINNING OF THE YEAR", "", ""],
    ["", "", "", "", "NO. OF ACTIVE CLIENTS", "PERCENTAGE … AS AGAINST NUMBER OF ACTIVE CLIENTS"],
    [1.0, "Angel One Limited", "No", 9000.0, 650.0, 0.1],
    [2.0, "Twice Securities Private Limited", "No", 50.0, 40.0, 0.1],
    [3.0, "Twice Securities Private Limited", "No", 50.0, 40.0, 0.1],
    [4.0, "Zerodha Broking Limited", "No", 8000.0, 400.0, 0.1],
    ['"Active client" means the client who has traded at least once in the last year (from December 01, 2025 to '
     'November 30, 2026) in any of these "CM", "CD", "FO", "COM" segments.', "", "", "", "", ""],
]


def reading(rows, sheet, saved, fy):
    p = ac.parse_rows(rows, sheet)
    d, basis = ac.resolve_month(p, saved, fy)
    return {"month": d.isoformat()[:7], "as_of": d.isoformat(), "basis": basis, "total": p["total"],
            "members": p["members"], "source": "nse", "url": "u", "modified": saved.isoformat()}


class Parse(unittest.TestCase):
    def test_columns_are_found_by_heading_in_both_layouts(self):
        old, new = ac.parse_rows(OLD), ac.parse_rows(NEW, "isc_report1C_2627_301126")
        self.assertEqual((old["total"], old["members"][0]), (1000, ("ANGEL BROKING LIMITED", 600)))
        self.assertEqual((new["total"], new["members"][0]), (1100, ("Angel One Limited", 650)))
        self.assertEqual(new["note_end"], date(2026, 11, 30))
        self.assertEqual(new["sheet_end"], date(2026, 11, 30))

    def test_a_dash_is_not_published_never_zero(self):
        self.assertIn(("SMALL SHARES PVT. LTD.", None), ac.parse_rows(OLD)["members"])

    def test_a_layout_without_the_heading_is_an_error(self):
        rows = [[("REGISTERED" if c == "UCC OF ACTIVE CLIENTS" else c) for c in r] for r in OLD]
        with self.assertRaises(ac.SourceError):
            ac.parse_rows(rows)

    def test_rows_that_do_not_fit_the_total_are_an_error(self):
        rows = [list(r) for r in OLD]
        rows[1][2] = 700.0      # members add up to 990
        with self.assertRaises(ac.SourceError):
            ac.parse_rows(rows)


class Month(unittest.TestCase):
    def at(self, saved, fy, note=None, sheet=None):
        return ac.resolve_month({"note_end": note, "sheet_end": sheet}, saved, fy)

    def test_the_month_end_before_the_save_confirmed_by_the_text(self):
        nov = date(2026, 11, 30)
        self.assertEqual(self.at(date(2026, 12, 7), 2027, note=nov), (nov, "note"))
        self.assertEqual(self.at(date(2026, 12, 7), 2027, sheet=nov), (nov, "sheet"))
        self.assertEqual(self.at(date(2026, 12, 7), 2027), (nov, "saved"))

    def test_a_stale_sheet_name_does_not_move_march_2026_to_february(self):
        self.assertEqual(self.at(date(2026, 4, 9), 2026, sheet=date(2026, 2, 28)), (date(2026, 3, 31), "saved"))

    def test_a_file_saved_in_the_first_days_keeps_the_older_month_it_names(self):
        nov = date(2026, 11, 30)
        self.assertEqual(self.at(date(2027, 1, 2), 2027, note=nov)[0], nov)
        self.assertEqual(self.at(date(2027, 1, 7), 2027, note=nov)[0], date(2026, 12, 31))

    def test_a_finished_year_saved_later_is_its_march(self):
        self.assertEqual(self.at(date(2024, 9, 10), 2021), (date(2021, 3, 31), "year_end"))

    def test_no_save_date_or_a_date_before_the_year_is_an_error(self):
        for saved in (None, date(2026, 4, 9)):
            with self.assertRaises(ac.SourceError):
                self.at(saved, 2027)


class Brokers(unittest.TestCase):
    def test_names_join_without_case_punctuation_and_suffixes(self):
        self.assertEqual(ac.name_key("Sharekhan Ltd."), ac.name_key("SHAREKHAN LIMITED"))
        self.assertEqual(ac.name_key("Raise Securities Private Limited (formerly Known As Moneylicious) (dhan App)"),
                         "RAISE SECURITIES")
        self.assertNotEqual(ac.broker_key("Zerodha Securities Private Limited"), ac.broker_key("Zerodha Broking Limited"))

    def test_a_member_repeated_with_the_same_count_counts_once(self):
        got = ac.by_broker([("Twice Ltd", 40), ("TWICE LIMITED", 40), ("Two Ltd", 3), ("Two Pvt Ltd", 4), ("Two", None)])
        self.assertEqual({k: n for k, (_, n) in got.items()}, {"TWICE": 40, "TWO": 7})

    def test_flattrade_is_fortune_capital_services_private_limited_only(self):
        got = ac.by_broker([("FORTUNE CAPITAL SERVICES PRIVATE LIMITED", 35123), ("Fortune Capital Services", 1)])
        self.assertEqual({k: n for k, (_, n) in got.items()}, {"FLATTRADE BROKING": 35123, "FORTUNE CAPITAL SERVICES": 1})
        self.assertEqual(ac.broker_key("Flattrade Broking Private Limited"), "FLATTRADE BROKING")

    def test_one_broker_filed_under_both_its_names_counts_once(self):
        got = ac.by_broker([("Dealmoney Securities Private Limited", 1007), ("Dealmoney Commodities Pvt. Ltd.", 1007)])
        self.assertEqual([n for _, n in got.values()], [1007])

    def test_every_rename_ends_at_a_key_that_is_not_itself_renamed(self):
        for old, new in ac.RENAMES.items():
            self.assertEqual(ac.name_key(old), old)
            self.assertEqual(ac.name_key(new), new)
            self.assertNotIn(new, ac.RENAMES)
        for k in ac.SHORT:
            self.assertEqual(ac.broker_key(k), k)


class Store(unittest.TestCase):
    def test_round_trip_revision_and_missing_brokers(self):
        store = {}
        self.assertTrue(ac.add_reading(store, reading(OLD, "", date(2020, 10, 9), 2021)))
        self.assertTrue(ac.add_reading(store, reading(NEW, "", date(2026, 12, 7), 2027)))
        self.assertFalse(ac.add_reading(store, reading(NEW, "", date(2026, 12, 8), 2027)))
        doc = ac.document(store, "2027-01-01T00:00:00Z")
        self.assertEqual([m["month"] for m in doc["months"]], ["2020-09", "2026-11"])
        self.assertEqual([m["listed"] for m in doc["months"]], [990, 1090])
        twice = next(b for b in doc["brokers"] if b["key"] == "TWICE SECURITIES")
        self.assertEqual(twice["clients"], [None, 40])
        self.assertNotIn("SMALL SHARES", [b["key"] for b in doc["brokers"]])
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "a.json"
            self.assertTrue(ac.write_if_changed(p, doc))
            self.assertFalse(ac.write_if_changed(p, {**doc, "updated_at": "later"}))
            again = ac.document(ac.load_store(p), doc["updated_at"])
            self.assertEqual(again, json.loads(p.read_text()))

    def test_a_republished_month_replaces_the_stored_one(self):
        store = {}
        ac.add_reading(store, reading(NEW, "", date(2026, 12, 7), 2027))
        rows = [list(r) for r in NEW]
        rows[3][4] = 655.0
        r = reading(rows, "", date(2026, 12, 9), 2027)
        self.assertFalse(ac.add_reading(store, r, replace=False))
        self.assertTrue(ac.add_reading(store, r))
        self.assertEqual(store["2026-11"]["clients"]["ANGEL ONE"][1], 655)


    def test_a_count_nse_filed_on_the_wrong_row_is_not_published(self):
        r = {"month": "2026-03", "as_of": "2026-03-31", "basis": "saved", "total": 9000, "source": "nse", "url": "",
             "modified": "2026-04-09", "members": [("Share India Securities Limited", 8139), ("Bank Of India", 8139)]}
        store = {}
        ac.add_reading(store, r)
        self.assertEqual((store["2026-03"]["listed"], list(store["2026-03"]["clients"])), (8139, ["SHARE SECURITIES"]))
        ac.add_reading(store, {**r, "month": "2026-04"})
        self.assertIn("BANK OF", store["2026-04"]["clients"])

    def test_nses_own_march_file_adds_only_the_members_the_first_copy_lacked(self):
        r = {"month": "2022-03", "as_of": "2022-03-31", "basis": "saved", "total": 900, "source": "archive", "url": "",
             "modified": "2022-04-08", "members": [("Icici Securities Limited", 800)]}
        store = {}
        ac.add_reading(store, r)
        later = {**r, "members": [("Icici Securities Limited", 815), ("Bajaj Financial Securities Ltd", 85), ("None Ltd", 0)]}
        self.assertEqual(ac.add_missing(store, later), ["BAJAJ FINANCIAL SECURITIES"])
        m = store["2022-03"]
        self.assertEqual((m["clients"]["ICICI SECURITIES"][1], m["listed"], m["members"]), (800, 885, 2))


class CopiedLists(unittest.TestCase):
    def test_a_list_fills_only_a_missing_month_and_nses_file_replaces_it(self):
        store = {}
        ac.add_reading(store, reading(NEW, "", date(2026, 12, 7), 2027))
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "l.csv"
            p.write_text("month,posted,url,member,clients\n2026-10,2026-11-09,u,ANGEL BROKING LIMITED,500\n"
                         "2026-10,2026-11-09,u,Two Ltd,7\n2026-11,2026-12-09,u,Two Ltd,9\n")
            self.assertEqual(ac.add_lists(store, p), ["2026-10"])
            self.assertEqual(ac.add_lists(store, p), [])
        m = store["2026-10"]
        self.assertEqual((m["total"], m["listed"], m["source"], m["as_of"], m["clients"]["ANGEL ONE"][1]),
                         (None, 507, "tradingqna", "2026-10-31", 500))
        self.assertTrue(ac.add_reading(store, {**reading(NEW, "", date(2026, 12, 7), 2027), "month": "2026-10"}))
        self.assertNotEqual(store["2026-10"]["source"], "tradingqna")

    def test_the_lists_on_file_are_whole_and_largest_first(self):
        import csv
        months = {}
        with open(ac.LISTS_PATH, newline="") as fh:
            for r in csv.DictReader(fh):
                months.setdefault(r["month"], []).append(r)
        for month, rows in months.items():
            counts = [int(r["clients"]) for r in rows]
            self.assertEqual(counts, sorted(counts, reverse=True), month)
            self.assertEqual(len({ac.broker_key(r["member"]) for r in rows}), len(rows), month)
            self.assertGreaterEqual(len(rows), 80, month)


def page(total, rows, updated="31-Oct-2020"):
    cells = "".join(f"<tr><td>{i}</td><td >{n}</td><td >No</td><td >{c}</td></tr>" for i, (n, c) in enumerate(rows, 1))
    return (f"<p>Last updated on {updated}</p><table><tr><td> Total number of active clients for all the stock brokers"
            f" of the exchange</td><td>{total}</td></tr></table><table><tr><th>SN</th><th>NAME OF THE TM</th>"
            f"<th>DEFAULTER (YES/NO)</th><th>UCC OF ACTIVE CLIENTS</th></tr>{cells}</table>").encode()


class WebPage(unittest.TestCase):
    SAVED = date(2020, 11, 11)

    def test_a_page_reads_like_the_file(self):
        p = ac.parse_page(page(1000, [("A Ltd", 900), ("B &amp; C Ltd", "-")]), 2021, self.SAVED)
        self.assertEqual((p["month"], p["total"], p["members"]), ("2020-10", 1000, [("A Ltd", 900), ("B & C Ltd", None)]))

    def test_a_page_of_another_month_end_than_its_save_date_is_an_error(self):
        with self.assertRaises(ac.SourceError):
            ac.parse_page(page(1000, [("A Ltd", 900)], "30-Sep-2020"), 2021, self.SAVED)

    def test_an_old_table_under_the_total_gives_the_total_only(self):
        p = ac.parse_page(page(1000, [("A Ltd", 300)]), 2021, self.SAVED)
        self.assertIsNone(p["members"])
        r = {**p, "url": "u"}
        store = {"2020-10": {"total": None, "listed": 900, "clients": {}}}
        self.assertTrue(ac.add_page(store, r))
        self.assertEqual(store["2020-10"], {"total": 1000, "total_url": "u", "listed": 900, "clients": {}})
        self.assertFalse(ac.add_page({}, r))                                    # no brokers, no month
        self.assertFalse(ac.add_page({"2020-10": {"total": 999, "listed": 900}}, r))  # NSE's file stands


class ReportedTotals(unittest.TestCase):
    def test_a_reported_total_is_only_for_a_month_without_nses(self):
        month = {"as_of": "2024-04-30", "clients": {"A": ("A Ltd", 5)}, "total_about": {"value": 1}}
        doc = ac.document({"2024-04": {**month, "month": "2024-04", "total": None},
                           "2024-05": {**month, "month": "2024-05", "total": None},
                           "2024-07": {**month, "month": "2024-07", "total": 9}}, "now")
        self.assertEqual([m.get("total_about", {}).get("value") for m in doc["months"]], [41_800_000, None, None])


class RowsOnlyTotal(unittest.TestCase):
    def test_a_total_that_is_just_the_sum_of_the_rows_is_not_an_exchange_total(self):
        rows = [list(r) for r in NEW]
        rows[0][2] = 1090.0
        store = {}
        self.assertTrue(ac.add_reading(store, reading(rows, "", date(2026, 12, 7), 2027)))
        month = ac.document(store, "x")["months"][0]
        self.assertEqual((month["total"], month["total_rows_only"], month["listed"]), (None, 1090, 1090))
        self.assertFalse(ac.add_reading(store, reading(rows, "", date(2026, 12, 8), 2027)))
        self.assertTrue(ac.add_reading(store, reading(NEW, "", date(2026, 12, 9), 2027)))
        self.assertEqual(store["2026-11"]["total"], 1100)
        self.assertNotIn("total_rows_only", store["2026-11"])


class Fake:
    """A session that answers every address with one status and body."""
    def __init__(self, status, content=b"", headers=None):
        self.status_code, self.content, self.headers, self.asked = status, content, headers or {}, []

    def get(self, url, **_):
        self.asked.append(url)
        return self


class Run(unittest.TestCase):
    def run_main(self, as_of, today, status=403):
        import sys
        import types
        store = {}
        ac.add_reading(store, reading(NEW, "", as_of, 2027))
        fake = Fake(status)
        mod = types.ModuleType("curl_cffi")
        mod.requests = types.SimpleNamespace(Session=lambda: fake)

        class Now(ac.datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(today.year, today.month, today.day, 12, tzinfo=tz)
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(sys.modules, {"curl_cffi": mod}), \
                mock.patch.object(ac, "datetime", Now), mock.patch.object(ac.time, "sleep"), \
                mock.patch.dict("os.environ", clear=True), contextlib.redirect_stdout(io.StringIO()):
            p = Path(tmp) / "a.json"
            ac.write_if_changed(p, ac.document(store, "x"))
            return ac.main(["--out", str(p)]), fake.asked

    def test_a_refusal_fails_the_run_only_when_a_month_is_overdue(self):
        self.assertEqual(self.run_main(date(2026, 12, 7), date(2027, 1, 5))[0], 0)
        self.assertEqual(self.run_main(date(2026, 12, 7), date(2027, 1, 20))[0], 1)

    def test_april_to_june_also_reads_the_year_just_ended(self):
        asked = self.run_main(date(2027, 3, 8), date(2027, 4, 9), status=404)[1]
        self.assertEqual([u[-8:-4] for u in asked], ["2627", "2728"])


class Wiring(unittest.TestCase):
    def test_the_daily_update_runs_it_commits_it_and_deploys_after_it(self):
        yml = (ROOT / ".github/workflows/exchange-update.yml").read_text()
        self.assertIn("python scripts/active_clients.py", yml)
        self.assertIn("git add dashboard/data/active_clients.json", yml)
        self.assertEqual(yml.count("delivery-update, clients-update,"), 2)


if __name__ == "__main__":
    unittest.main()
