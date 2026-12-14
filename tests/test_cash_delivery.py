"""Cash delivery (scripts/cash_delivery.py): NSE's sec_bhavdata_full and BSE's SCBSEALL parsed from
tiny fixtures into per-session sums; the sessions asked for (stored dates, then the calendar, special
sessions left out); the store and the run with the network faked; the file rewritten only on a
change; and the workflow wiring."""

import io
import json
import tempfile
import unittest
import zipfile
from datetime import date, datetime, timezone
from pathlib import Path

from helpers import ROOT

import cash_delivery as cd

NSE_CSV = (
    "SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, "
    "AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER\n"
    "AAA, EQ, 11-Dec-2026, 99, 100, 101, 99, 100, 100, 100.00, 1000, 1.00, 10, 400, 40.00\n"
    "BBB, EQ, 11-Dec-2026, 49, 50, 51, 49, 50, 50, 50.00, 2000, 1.00, 20, 1500, 75.00\n"
    "CCC, BE, 11-Dec-2026, 9, 10, 10, 9, 10, 10, 10.00, 500, 0.05, 5, -, -\n"
    "DDD, EQ, 11-Dec-2026, 9, 10, 10, 9, 10, 10, 10.00, 300, 0.03, 5, -, -\n"
)


def bse_text(rows, d="11122026"):
    head = "DATE|SCRIP CODE|DELIVERY QTY|DELIVERY VAL|DAY'S VOLUME|DAY'S TURNOVER|DELV. PER.\n"
    return head + "".join(f"{d}|{code}|{dq:016d}|{dv:016d}|{q:016d}|{t:016d}|{dq / q * 100:06.2f}\n"
                          for code, dq, dv, q, t in rows)


def bse_zip(text, name="SCBSEALL1112.TXT"):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr(name, text)
    return out.getvalue()


BSE_ROWS = [(500002, 300, 3_000_000, 1000, 10_000_000), (500003, 50, 2_000_000, 100, 4_000_000)]


class Parse(unittest.TestCase):
    def test_nse_sums_eq_rows_with_a_delivery_figure(self):
        day, s = cd.parse_nse(NSE_CSV.encode())
        self.assertEqual(day, "2026-12-11")
        self.assertEqual(s["qty"], 3000)                    # AAA + BBB; DDD (EQ, "-") and the BE row left out
        self.assertEqual(s["deliv_qty"], 1900)
        self.assertEqual(s["value_cr"], 0.02)               # 2 lakh = ₹0.02 Cr
        self.assertEqual(s["deliv_value_cr"], round((400 * 100 + 1500 * 50) / 1e7, 2))
        self.assertEqual(s["cov"], round(2.0 / 2.08, 4))    # of all series' value

    def test_nse_not_the_file(self):
        self.assertEqual(cd.parse_nse(b"<html>not found</html>"), (None, None))
        self.assertEqual(cd.parse_nse(b""), (None, None))

    def test_nse_bom_header(self):
        day, s = cd.parse_nse(b"\xef\xbb\xbf" + NSE_CSV.encode())
        self.assertEqual((day, s["qty"]), ("2026-12-11", 3000))

    def test_bse_sums_every_scrip_from_the_zip(self):
        day, s = cd.parse_bse(bse_zip(bse_text(BSE_ROWS)))
        self.assertEqual(day, "2026-12-11")
        self.assertEqual((s["qty"], s["deliv_qty"]), (1100, 350))
        self.assertEqual((s["value_cr"], s["deliv_value_cr"], s["cov"]), (1.4, 0.5, 1.0))

    def test_bse_plain_text_and_junk(self):
        self.assertEqual(cd.parse_bse(bse_text(BSE_ROWS).encode())[0], "2026-12-11")
        self.assertEqual(cd.parse_bse(b"<html></html>"), (None, None))

    def test_bse_header_with_a_backtick(self):
        # 25 Apr 2024's file spells it DAY`S VOLUME / DAY`S TURNOVER
        text = bse_text(BSE_ROWS).replace("DAY'S", "DAY`S")
        day, s = cd.parse_bse(bse_zip(text))
        self.assertEqual(day, "2026-12-11")
        self.assertEqual((s["qty"], s["deliv_qty"]), (1100, 350))

    def test_a_day_without_trades_has_no_sums(self):
        self.assertEqual(cd.parse_bse(bse_text([]).encode()), (None, None))


class Sessions(unittest.TestCase):
    def test_stored_dates_then_the_calendar_without_special_sessions(self):
        known = ["2023-03-31", "2026-11-05", "2026-11-06", "2026-11-09"]
        got = cd.sessions("nse", date(2026, 11, 12), known)
        self.assertNotIn("2023-03-31", got)                 # before the history's first session
        # after the last stored date the calendar takes over: 10 Nov 2026 is a holiday
        self.assertEqual(got, ["2026-11-05", "2026-11-06", "2026-11-09", "2026-11-11", "2026-11-12"])

    def test_a_special_session_is_left_out(self):
        self.assertNotIn("2026-11-08", cd.sessions("bse", date(2026, 11, 9), ["2026-11-06", "2026-11-08"]))

    def test_no_stored_dates_start_at_the_first_day(self):
        got = cd.sessions("nse", date(2023, 4, 5), [])
        self.assertEqual(got, ["2023-04-03", "2023-04-04", "2023-04-05"])


class FakeResp:
    def __init__(self, status, body=b""):
        self.status_code, self.content = status, body


class FakeSession:
    def __init__(self, files):
        self.files, self.calls = files, []

    def get(self, url, **kw):
        self.calls.append((url, kw.get("headers", {}).get("Referer")))
        for key, resp in self.files.items():
            if key in url:
                return resp
        return FakeResp(404, b"<html>not found</html>")


def empty_store():
    return {"nse": [], "bse": [], "unavailable": {"nse": [], "bse": []}}


class Run(unittest.TestCase):
    def test_plan_newest_first_skipping_stored_and_unavailable(self):
        store = empty_store()
        store["nse"] = [["2026-12-02", 1, 1, 1, 1, 1]]
        store["unavailable"]["nse"] = ["2026-12-01"]
        days = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]
        self.assertEqual(cd.plan(days, store, "nse"), ["2026-12-03", "2026-11-30"])
        self.assertEqual(cd.plan(days, store, "nse", retry=True), ["2026-12-03", "2026-12-01", "2026-11-30"])
        self.assertEqual(cd.plan(days, store, "bse", max_days=2), ["2026-12-03", "2026-12-02"])

    def test_interleave(self):
        self.assertEqual(cd.interleave({"nse": ["b", "a"], "bse": ["b"]}), [("nse", "b"), ("bse", "b"), ("nse", "a")])

    def test_run_stores_days_and_marks_old_gaps_unavailable(self):
        s = FakeSession({"sec_bhavdata_full_11122026": FakeResp(200, NSE_CSV.encode()),
                         "SCBSEALL1112": FakeResp(200, bse_zip(bse_text(BSE_ROWS)))})
        store = empty_store()
        todo = [("nse", "2026-12-11"), ("bse", "2026-12-11"), ("nse", "2026-12-10"), ("bse", "2026-11-20")]
        added, refused = cd.run(s, todo, store, date(2026, 12, 12), pause=lambda _: None)
        self.assertEqual(added, {"nse": ["2026-12-11"], "bse": ["2026-12-11"]})
        self.assertEqual(refused, {"nse": False, "bse": False})
        self.assertEqual(store["nse"][0][:3], ["2026-12-11", 3000, 1900])
        self.assertEqual(store["unavailable"], {"nse": [], "bse": ["2026-11-20"]})   # 10 Dec is recent
        self.assertIn(("https://www.bseindia.com/BSEDATA/gross/2026/SCBSEALL1112.zip", cd.BSE_REFERER), s.calls)

    def test_a_refusal_stops_that_exchange_only(self):
        s = FakeSession({"sec_bhavdata_full": FakeResp(403),
                         "SCBSEALL1112": FakeResp(200, bse_zip(bse_text(BSE_ROWS)))})
        todo = [("nse", "2026-12-11"), ("bse", "2026-12-11"), ("nse", "2026-12-10")]
        added, refused = cd.run(s, todo, empty_store(), date(2026, 12, 12), pause=lambda _: None)
        self.assertEqual((added["bse"], refused), (["2026-12-11"], {"nse": True, "bse": False}))
        self.assertEqual(len(s.calls), 2)

    def test_a_file_for_another_day_is_left_out(self):
        s = FakeSession({"sec_bhavdata_full_10122026": FakeResp(200, NSE_CSV.encode())})
        store = empty_store()
        added, _ = cd.run(s, [("nse", "2026-12-10")], store, date(2026, 12, 12), pause=lambda _: None)
        self.assertEqual((added["nse"], store["unavailable"]["nse"]), ([], ["2026-12-10"]))

    def test_html_with_status_200_is_not_posted(self):
        s = FakeSession({"sec_bhavdata_full_11122026": FakeResp(200, b"<html>x</html>")})
        store = empty_store()
        added, _ = cd.run(s, [("nse", "2026-12-11")], store, date(2026, 12, 12), pause=lambda _: None)
        self.assertEqual((added["nse"], store["unavailable"]["nse"]), ([], []))     # recent: not posted yet


class Store(unittest.TestCase):
    def test_round_trip_and_rewrite_only_on_change(self):
        store = empty_store()
        cd.add_day(store, "nse", ["2026-12-11", 3000, 1900, 0.02, 0.01, 0.9615])
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "cash_delivery.json"
            out = cd.build(store, datetime(2026, 12, 11, 15, 40, tzinfo=timezone.utc))
            self.assertEqual(out["generated_at"], "2026-12-11T15:40:00Z")
            self.assertTrue(cd.write_if_changed(out, None, path))
            loaded, previous = cd.load(path)
            self.assertEqual(loaded["nse"], store["nse"])
            later = cd.build(loaded, datetime(2026, 12, 12, 15, 40, tzinfo=timezone.utc))
            self.assertFalse(cd.write_if_changed(later, previous, path))
            self.assertEqual(json.loads(path.read_text())["generated_at"], "2026-12-11T15:40:00Z")

    def test_a_file_with_other_fields_starts_afresh(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.json"
            path.write_text(json.dumps({"fields": ["date", "qty"], "nse": [["2026-12-11", 1]]}))
            store, _ = cd.load(path)
            self.assertEqual(store["nse"], [])


class Wiring(unittest.TestCase):
    def setUp(self):
        self.wf = (ROOT / ".github" / "workflows" / "exchange-update.yml").read_text()

    def test_job_runs_on_the_main_slots_and_deploy_waits(self):
        job = self.wf[self.wf.index("\n  delivery-update:"):self.wf.index("\n  deploy:")]
        self.assertIn("python scripts/cash_delivery.py", job)
        self.assertIn("git add dashboard/data/cash_delivery.json", job)
        self.assertIn("📊 Cash delivery update:", job)
        for slot in ("45 1 * * 2-6", "30 0 * * 0,6", "15 19 * * 1-5"):
            self.assertIn(f"github.event.schedule != '{slot}'", job)
        self.assertIn("github.event.inputs.exchange == 'delivery'", job)
        self.assertIn("- delivery", self.wf)
        for j in ("deploy", "summary"):
            block = self.wf[self.wf.index(f"\n  {j}:"):]
            needs = block[block.index("needs:"):block.index("\n", block.index("needs:"))]
            self.assertIn("delivery-update", needs)
        self.assertIn('"📊 Cash delivery update: "*', (ROOT / "dashboard" / "vercel-ignore-build.sh").read_text())


if __name__ == "__main__":
    unittest.main()
