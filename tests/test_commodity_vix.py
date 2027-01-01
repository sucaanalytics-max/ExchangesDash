"""Commodity VIX (scripts/commodity_vix.py: FRED's OVXCLS / GVZCLS) and its dashboard
pieces (dashboard/js/25-vix-history.js, run in Node): FRED's CSV read with "." days
dropped, each series' 10-year window and stats as India VIX's, the write rules (a short,
stale or failed fetch never replaces the file), the workflow step, the previous-US-close
pairing for MCX sessions, and the low-VIX + rising-ADR test."""

import json
import math
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from helpers import NODE, ROOT, js_eval

import commodity_vix as cv
import india_vix_history as vh

WORKFLOW = ROOT / ".github" / "workflows" / "exchange-update.yml"
CVIX_JS = ["fmtNum", "vixHistYearsBefore", "vixHistModel", "CVIX_SERIES", "cvixSeriesDoc", "cvixShown", "cvixLagMap"]
LR_JS = ["LT_DEFAULTS", "ltMean", "ltMomentum", "vixLowRising"]


def weekday_closes(start, end, f):
    out, d, i = {}, start, 0
    while d <= end:
        if d.weekday() < 5:
            out[d.isoformat()] = f(i)
            i += 1
        d += timedelta(days=1)
    return out


def ten_years(f, end=date(2026, 12, 8)):
    return weekday_closes(date(2016, 11, 1), end, f)


def doc_rows(v):
    return vh.trim_window(ten_years(lambda i: v))


def nothing(old):
    return []


class FredCsv(unittest.TestCase):
    def test_reads_the_series_column_and_drops_missing_days(self):
        text = "observation_date,OVXCLS\n2026-12-04,41.45\n2026-12-05,.\n2026-12-07,40.92\n2026-12-08,0\n"
        self.assertEqual(cv.parse_fred_csv(text, "OVXCLS"), {"2026-12-04": 41.45, "2026-12-07": 40.92})

    def test_older_date_header_and_a_wrong_series(self):
        self.assertEqual(cv.parse_fred_csv("DATE,GVZCLS\n2026-12-08,29.64\n", "GVZCLS"), {"2026-12-08": 29.64})
        with self.assertRaises(ValueError):
            cv.parse_fred_csv("observation_date,OVXCLS\n2026-12-08,29.64\n", "GVZCLS")


class Document(unittest.TestCase):
    def windows(self):
        ovx = vh.trim_window(ten_years(lambda i: 30 + i % 23))
        gvz = vh.trim_window({d: v for d, v in ten_years(lambda i: 14 + i % 7).items() if d != "2026-12-07"})
        return {"ovx": ovx, "gvz": gvz}

    def test_each_series_has_india_vix_stats_and_rows_join_by_date(self):
        w = self.windows()
        doc = cv.build_doc(w)
        self.assertEqual(doc["series"]["ovx"]["stats"], vh.vix_stats(w["ovx"]))
        self.assertEqual(doc["series"]["gvz"]["fred_id"], "GVZCLS")
        self.assertEqual((doc["from"], doc["to"]), (w["ovx"][0][0], "2026-12-08"))
        by = {r[0]: r for r in doc["daily"]}
        self.assertIsNone(by["2026-12-07"][2])        # GVZ has no close that day
        self.assertEqual(by["2026-12-07"][1], dict(w["ovx"])["2026-12-07"])
        text = vh.dumps_doc(doc)
        self.assertEqual(json.loads(text), doc)
        self.assertIn('\n  ["2026-12-08",', text)    # one row per line

    def test_main_writes_only_good_newer_changed_data(self):
        good = {"OVXCLS": ten_years(lambda i: 30 + i % 23), "GVZCLS": ten_years(lambda i: 14 + i % 7)}
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "cvix.json"
            cv.main(out, fetch=lambda sid: good[sid], silver=nothing, natgas=nothing)
            first = out.read_text()
            self.assertEqual(json.loads(first)["to"], "2026-12-08")
            with mock.patch.object(Path, "write_text") as w:       # unchanged: left alone
                cv.main(out, fetch=lambda sid: good[sid], silver=nothing, natgas=nothing)
                w.assert_not_called()
            short = dict(good, GVZCLS=dict(list(good["GVZCLS"].items())[-100:]))
            cv.main(out, fetch=lambda sid: short[sid], silver=nothing, natgas=nothing)            # a partial history
            self.assertEqual(out.read_text(), first)
            stale = dict(good, OVXCLS={d: v for d, v in good["OVXCLS"].items() if d < "2026-12-01"})
            cv.main(out, fetch=lambda sid: stale[sid], silver=nothing, natgas=nothing)            # OVX older than the file's
            self.assertEqual(out.read_text(), first)

            def down(sid):
                raise RuntimeError("FRED down")
            self.assertEqual(cv.main(out, fetch=down, silver=nothing, natgas=nothing), 0)         # never fails the job
            self.assertEqual(out.read_text(), first)
            newer = {k: dict(v, **{"2026-12-09": 33.0}) for k, v in good.items()}
            cv.main(out, fetch=lambda sid: newer[sid], silver=nothing, natgas=nothing)
            self.assertEqual(json.loads(out.read_text())["to"], "2026-12-09")


class Silver(unittest.TestCase):
    """CBOE's file, Yahoo's closes only inside its span, both over the stored ones."""

    def setUp(self):
        self.full = ten_years(lambda i: 20 + i % 11)
        self.cboe = {d: v for d, v in self.full.items() if not "2022-02-14" <= d < "2025-05-15"}
        self.yahoo = {d: v + 0.1 for d, v in self.full.items() if d >= "2022-02-14"}
        self.yahoo["2026-12-09"] = 99.0                            # a running US session

    def test_cboe_csv_and_the_unfinished_day(self):
        text = "DATE,OPEN,HIGH,LOW,CLOSE\n12/30/2026,48.8,49,48,48.94\n12/31/2026,51.87,52.58,51.18,52.2\n"
        at = lambda h: datetime(2026, 12, 31, h, tzinfo=timezone.utc)
        self.assertEqual(cv.parse_cboe_csv(text, at(20)), {"2026-12-30": 48.94})              # 15:00 New York
        self.assertEqual(cv.parse_cboe_csv(text, at(23)), {"2026-12-30": 48.94, "2026-12-31": 52.2})
        with self.assertRaises(ValueError):
            cv.parse_cboe_csv("<html>", at(23))

    def test_yahoo_fills_only_the_gap(self):
        got = dict(cv.silver_window(None, lambda: self.cboe, lambda: self.yahoo))
        self.assertEqual(got["2023-06-01"], self.yahoo["2023-06-01"])
        self.assertEqual(got["2026-12-08"], self.cboe["2026-12-08"])
        self.assertNotIn("2026-12-09", got)

    def test_a_failed_source_keeps_the_stored_closes(self):
        def down():
            raise RuntimeError("down")
        fred = {k: vh.trim_window(ten_years(lambda i: 30 + i % 23)) for k in cv.SERIES}
        rows = cv.silver_window(None, lambda: self.cboe, lambda: self.yahoo)
        old = json.loads(vh.dumps_doc(cv.build_doc({**fred, "vxslv": rows})))
        self.assertEqual(len(old["daily"][-1]), 4)
        self.assertEqual(cv.silver_window(old, down, down), rows)
        self.assertEqual(cv.silver_window(old, lambda: self.cboe, down), rows)
        self.assertEqual(cv.silver_window(None, lambda: self.cboe, down), [])   # too few, none stored
        without = cv.build_doc({**fred, "vxslv": []})
        self.assertEqual((list(without["series"]), len(without["daily"][-1])), (["ovx", "gvz"], 3))


class NatGas(unittest.TestCase):
    """Realised volatility from UNG's closes: ours, never holding the indices back."""

    def setUp(self):
        self.ung = ten_years(lambda i: 20 * (1.03 if i % 2 else 1))

    def test_realised_vol_by_hand(self):
        closes = {"2026-01-0%d" % (i + 1): v for i, v in enumerate([100, 110, 99, 108.9])}
        up, down = math.log(1.1), math.log(0.9)
        rets = [up, down, up]
        mean = sum(rets) / 3
        want = 100 * math.sqrt(252 * sum((r - mean) ** 2 for r in rets) / 2)
        self.assertEqual(cv.realised_vol(closes, 3), {"2026-01-04": round(want, 2)})
        self.assertEqual(cv.realised_vol({d: v * 4 for d, v in closes.items()}, 3), {"2026-01-04": round(want, 2)})
        self.assertEqual(cv.realised_vol(closes, 4), {})

    def test_a_failed_or_short_fetch_keeps_the_stored_values(self):
        def down():
            raise RuntimeError("down")
        rows = cv.natgas_window(None, lambda: self.ung)
        fred = {k: vh.trim_window(ten_years(lambda i: 30 + i % 23)) for k in cv.SERIES}
        # no silver: natural gas is then column 3, as `series` says
        old = json.loads(vh.dumps_doc(cv.build_doc({**fred, "vxslv": [], "ngrv": rows})))
        self.assertEqual(list(old["series"]), ["ovx", "gvz", "ngrv"])
        self.assertTrue(old["series"]["ngrv"]["realised"])
        self.assertEqual(cv.natgas_window(old, down), rows)
        short = dict(list(self.ung.items())[::5])
        self.assertEqual(cv.natgas_window(old, lambda: short), rows)
        self.assertEqual(cv.natgas_window(None, down), [])


class Workflow(unittest.TestCase):
    def test_nse_job_runs_it_after_india_vix_and_commits_it(self):
        wf = WORKFLOW.read_text()
        job = wf[wf.index("  nse-update:"):wf.index("  bse-update:")]
        self.assertLess(job.index("run: python scripts/india_vix_history.py"), job.index("run: python scripts/commodity_vix.py"))
        step = job[job.index("- name: Commodity VIX history"):job.index("- name: Check if new data was added")]
        self.assertIn("continue-on-error: true", step)
        self.assertIn("git add dashboard/data/commodity_vix_history.json", job)


@unittest.skipUnless(NODE, "node not installed")
class DashboardPieces(unittest.TestCase):
    def test_each_series_reads_as_an_india_vix_file(self):
        doc = cv.build_doc({"ovx": vh.trim_window(ten_years(lambda i: 30 + i % 23)),
                            "gvz": vh.trim_window(ten_years(lambda i: 14 + i % 7))})
        doc["daily"][-2][2] = None
        m = js_eval(CVIX_JS, "['ovx', 'gvz'].map(k => vixHistModel(cvixSeriesDoc(DATA, k)))", doc)
        self.assertEqual(m[0]["mean"], doc["series"]["ovx"]["stats"]["mean"])
        self.assertEqual(len(m[0]["rows"]) - 1, len(m[1]["rows"]))       # the null GVZ day is dropped
        self.assertIsNone(js_eval(CVIX_JS, "cvixSeriesDoc(DATA, 'gvz')", {"daily": []}))
        shown = "cvixShown(DATA).map(x => x[0])"                   # silver only once the file has it
        self.assertEqual(js_eval(CVIX_JS, shown, doc), ["gvz", "ovx"])
        doc = cv.build_doc({k: vh.trim_window(ten_years(lambda i: 14 + i % 7)) for k in ("ovx", "gvz", "vxslv")})
        self.assertEqual(js_eval(CVIX_JS, shown, doc), ["vxslv", "gvz", "ovx"])
        # without silver, natural gas is the third column: read by the order of `series`
        doc = cv.build_doc({"ovx": doc_rows(30), "gvz": doc_rows(15), "ngrv": doc_rows(60)})
        self.assertEqual(js_eval(CVIX_JS, shown, doc), ["gvz", "ovx", "ngrv"])
        self.assertEqual(js_eval(CVIX_JS, "cvixSeriesDoc(DATA, 'ngrv').daily[0][1]", doc), 60)

    def test_takeaway_names_the_closest_commodity(self):
        fits = [{"key": "india", "fit": {"r2Vix": 0.02}}, {"key": "gvz", "name": "Gold", "fit": {"r2Vix": 0.08}},
                {"key": "vxslv", "name": "Silver", "fit": {"r2Vix": 0.14}}, {"key": "ovx", "name": "Crude oil", "fit": None}]
        text = js_eval(["fmtNum", "cvixTakeaway"], "cvixTakeaway(DATA)", fits)
        self.assertEqual(text, "Silver volatility tracks MCX's revenue best: it explains 14 % of the daily swings, India VIX 2 %.")
        self.assertEqual(js_eval(["fmtNum", "cvixTakeaway"], "cvixTakeaway(DATA)", fits[:1]), "")

    def test_each_session_takes_the_previous_us_close(self):
        closes = [["2026-12-04", 41.45], ["2026-12-07", 40.92], ["2026-12-08", 38.65]]
        got = js_eval(CVIX_JS, "cvixLagMap(['2026-12-09', '2026-12-04', '2026-12-08', '2026-12-07'], DATA)", closes)
        # Monday takes Friday's; a session dated on a US close day takes the one before; the first has none
        self.assertEqual(got, {"2026-12-07": 41.45, "2026-12-08": 40.92, "2026-12-09": 38.65})


@unittest.skipUnless(NODE, "node not installed")
class LowVixRisingAdr(unittest.TestCase):
    """Flag: VIX below its 10-year mean (z < 0) and ADR20 ≥ 5 % above ADR45 (the Logic Tree's Check 1)."""

    def run_test(self, revs, vix):
        days = list(weekday_closes(date(2026, 1, 1), date(2026, 12, 31), lambda i: i).keys())[:len(revs)]
        rows = [{"date": d, "total_rev": r} for d, r in zip(days, revs)]
        vmap = {d: v for d, v in zip(days, vix)}
        return js_eval(LR_JS, "(() => { const t = vixLowRising(DATA.rows, DATA.vmap, 15, 5); return t; })()",
                       {"rows": rows, "vmap": vmap}), days

    def test_flags_low_vix_with_rising_adr_and_measures_the_next_45(self):
        revs = [10.0] * 60 + [20.0] * 60 + [10.0] * 60
        vix = [12.0] * 180                                         # z = −0.6 every day
        t, days = self.run_test(revs, vix)
        by = {d["date"]: d for d in t["days"]}
        self.assertEqual(t["days"][0]["date"], days[44])           # 45 sessions in
        on = by[days[70]]                                          # 11 of the last 20 at 20: ADR20 above ADR45
        self.assertTrue(on["flag"])
        self.assertAlmostEqual(on["gap"], (9 * 10 + 11 * 20) / 20 / ((34 * 10 + 11 * 20) / 45) - 1)
        self.assertAlmostEqual(on["fwd"], 20 / ((34 * 10 + 11 * 20) / 45) - 1)
        self.assertFalse(by[days[50]]["flag"])                     # still flat
        self.assertIsNone(t["days"][-1]["fwd"])                    # no 45 sessions after it
        self.assertEqual(t["flagged"], sum(1 for d in t["days"] if d["flag"]))
        self.assertEqual(t["nFwdFlag"] + t["nFwdOther"], sum(1 for d in t["days"] if d["fwd"] is not None))

    def test_high_vix_is_never_flagged_and_days_without_vix_are_skipped(self):
        revs = [10.0] * 60 + [20.0] * 60
        vix = [18.0] * 100 + [None] * 20                           # z = +0.6, then no VIX
        t, days = self.run_test(revs, vix)
        self.assertEqual(t["flagged"], 0)
        self.assertEqual(t["days"][-1]["date"], days[99])

    def test_modelled_rows_are_dropped(self):
        rows = [{"date": f"2024-08-{d:02d}", "total_rev": 5.0, "modelled": True} for d in range(1, 29)]
        self.assertEqual(js_eval(LR_JS, "vixLowRising(DATA, {}, 15, 5).n", rows), 0)


if __name__ == "__main__":
    unittest.main()
