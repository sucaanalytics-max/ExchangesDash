"""mcx_live_hourly.json from the MCX relay's readings: booked from projected revenue,
contracts and their projection, the opening artifact, the session window and the file."""

import io
import json
import tempfile
import unittest
import urllib.error
from datetime import date, datetime
from pathlib import Path
from unittest import mock

import helpers  # noqa: F401  (puts scripts/ on sys.path)

import mcx_live_poller as poller


def reading(elapsed, done, d="2027-01-04", at=None, **kw):
    """A relay row with `done` of a ₹ 12.5 Cr day traded (futures 2.5, options 10)."""
    minutes = 540 + elapsed - 330
    return {"trading_date": d, "elapsed_min": elapsed, "session_closed": False, "day_type": "LOW", "uncertainty_pct": 18.0,
            "captured_at": at or f"{d}T{minutes // 60:02d}:{minutes % 60:02d}:05+00:00",
            "fut_notl_cr": 60000 * done, "proj_fut_cr": 60000, "fut_rev_cr": 2.5,
            "opt_prem_cr": 12000 * done, "proj_opt_cr": 12000, "opt_rev_cr": 10.0, **kw}


class Sample(unittest.TestCase):
    def test_booked_is_the_projection_times_the_share_traded(self):
        s = poller.sample(reading(240, 0.4, fut_contracts=400_000, opt_contracts=5_000_000))
        self.assertEqual(s["captured_ist"], "2027-01-04T13:00:05")
        self.assertEqual([s[k] for k in ("total_revenue", "options_revenue", "futures_revenue", "predicted_eod")], [5.0, 4.0, 1.0, 12.5])
        self.assertEqual([s[k] for k in ("fo_contracts", "opt_contracts", "fut_contracts", "predicted_contracts")],
                         [5_400_000, 5_000_000, 400_000, 13_500_000])

    def test_each_side_at_its_own_pace(self):
        s = poller.sample(reading(240, 0.4, opt_prem_cr=6000, fut_contracts=400_000, opt_contracts=5_000_000))
        self.assertEqual(s["total_revenue"], 6.0)                     # 2.5 × 0.4 + 10 × 0.5
        self.assertEqual(s["predicted_contracts"], 11_000_000)        # 1,000,000 + 10,000,000

    def test_no_contract_columns_is_null_never_zero(self):
        for kw in ({}, {"fut_contracts": None, "opt_contracts": None}, {"fut_contracts": 0, "opt_contracts": 0}):
            s = poller.sample(reading(240, 0.4, **kw))
            self.assertEqual([s[k] for k in ("fo_contracts", "opt_contracts", "fut_contracts", "predicted_contracts")], [None] * 4)

    def test_nothing_traded_yet(self):
        self.assertIsNone(poller.sample(reading(0, 0, proj_fut_cr=0, proj_opt_cr=0)))


class Payload(unittest.TestCase):
    def booked(self, *rows):
        p = poller.session_payload(list(rows))
        return p and [s["total_revenue"] for s in p["samples"]]

    def test_session(self):
        p = poller.session_payload([reading(255, 0.44), reading(240, 0.4)])     # newest first, as fetched
        self.assertEqual((p["date"], p["weekday_name"], p["close_ist"], p["session_closed"]), ("2027-01-04", "Monday", "23:55", False))
        self.assertEqual([s["elapsed_minutes"] for s in p["samples"]], [240, 255])
        self.assertTrue(poller.session_payload([reading(895, 1.0, session_closed=True)])["session_closed"])
        self.assertIsNone(poller.session_payload([]))

    def test_one_high_reading_does_not_block_the_rest(self):
        rows = [reading(165, 0.3), reading(180, 0.72), reading(195, 0.34), reading(210, 0.36)]
        self.assertEqual(self.booked(*rows), [3.75, 4.25, 4.5])            # the 9.0 goes once two later ones are lower
        self.assertEqual(self.booked(*rows[:3]), [3.75, 9.0])              # one lower reading: not yet known which is wrong
        # a partial answer after the high one does not take the good readings before it
        self.assertEqual(self.booked(rows[0], rows[1], reading(195, 0.02), rows[3]), [3.75, 4.5])

    def test_opening_artifact_left_out(self):
        # the previous session's totals just after the open: a huge projection, or more than the next reading
        huge = reading(10, 1.0, fut_rev_cr=10.0, opt_rev_cr=45.0)
        self.assertEqual(self.booked(huge, reading(25, 0.02)), [0.25])
        self.assertIsNone(self.booked(huge))
        self.assertEqual(self.booked(reading(25, 0.9), reading(40, 0.04), reading(55, 0.06)), [0.5, 0.75])
        # an equity holiday with an evening session only, which opens at 17:00 (elapsed 480)
        self.assertIsNone(self.booked(reading(490, 1.0, d="2027-03-22", fut_rev_cr=10.0, opt_rev_cr=45.0)))

    def test_a_partial_later_reading_left_out(self):
        self.assertEqual(self.booked(reading(240, 0.4), reading(255, 0.1), reading(270, 0.5)), [5.0, 6.25])

    def test_close_follows_us_clocks(self):
        self.assertEqual([poller.close_minutes(date.fromisoformat(d)) for d in ("2026-10-30", "2026-11-02", "2027-03-12", "2027-03-15")],
                         [1410, 1435, 1435, 1410])


class Session(unittest.TestCase):
    def test_window_runs_past_midnight(self):
        at = lambda s: poller.in_mcx_session(datetime.fromisoformat(s))
        self.assertEqual([at("2027-01-04T08:54"), at("2027-01-04T08:55"), at("2027-01-04T20:00"), at("2027-01-05T00:09"), at("2027-01-05T00:11")],
                         [False, True, True, True, False])
        self.assertTrue(at("2027-01-09T00:05"))      # Friday's closing reading, on Saturday
        self.assertFalse(at("2027-01-09T12:00"))
        self.assertFalse(at("2027-01-04T00:05"))     # Monday just after midnight is still Sunday


class Fetch(unittest.TestCase):
    def test_latest_session_and_missing_columns(self):
        asked = []

        def get(path, **kw):
            asked.append(path)
            if "fut_contracts" in path:
                raise urllib.error.HTTPError("u", 400, "no column", {}, io.BytesIO(b""))
            return [reading(240, 0.4), reading(225, 0.3), reading(870, 1.0, d="2026-12-31")]
        with mock.patch.object(poller.mcx_pipeline, "_sb_get", get):
            rows = poller.fetch_snapshots()
        self.assertEqual([r["elapsed_min"] for r in rows], [240, 225])
        self.assertEqual(len(asked), 2)
        self.assertIn("order=trading_date.desc,elapsed_min.desc", asked[1])

    def test_other_errors_are_not_hidden(self):
        def get(path, **kw):
            raise urllib.error.HTTPError("u", 401, "key", {}, io.BytesIO(b""))
        with mock.patch.object(poller.mcx_pipeline, "_sb_get", get), self.assertRaises(urllib.error.HTTPError):
            poller.fetch_snapshots()

    def test_file_written_only_when_changed(self):
        path = Path(tempfile.mkdtemp()) / "mcx_live_hourly.json"
        rows = [reading(240, 0.4)]
        with mock.patch.object(poller, "fetch_snapshots", lambda: rows), mock.patch("builtins.print"):
            self.assertTrue(poller.update_session(path))
            self.assertFalse(poller.update_session(path))
            rows.append(reading(255, 0.44))
            self.assertTrue(poller.update_session(path))
            rows.clear()
            self.assertFalse(poller.update_session(path))
        self.assertEqual(len(json.loads(path.read_text())["samples"]), 2)


if __name__ == "__main__":
    unittest.main()
