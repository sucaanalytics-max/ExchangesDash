import contextlib
import io
import unittest

import helpers  # noqa: F401  (puts scripts/ on sys.path)

import nse_pipeline as nse


class _Table:
    def __init__(self, rows):
        self.rows = rows

    def select(self, *_):
        return self

    def execute(self):
        return type("R", (), {"data": self.rows})()


class _Supabase:
    def __init__(self, rows):
        self.rows = rows

    def table(self, _name):
        return _Table(self.rows)


class PnlOrder(unittest.TestCase):
    """C1: the forecast's 'latest actual' quarters must be the chronologically
    latest, not the last in label-text order (Q4 FY25 used to beat Q3 FY26)."""

    def test_fetch_pnl_sorts_chronologically(self):
        rows = [{"quarter": q} for q in ("Q4 FY 2025", "Q3 FY 2026", "Q1 FY 2026", "Q2 FY 2026")]
        got = [r["quarter"] for r in nse.fetch_pnl(_Supabase(rows))]
        self.assertEqual(got, ["Q4 FY 2025", "Q1 FY 2026", "Q2 FY 2026", "Q3 FY 2026"])

    def test_ratio_model_uses_last_two_actuals(self):
        def q(label, txn, predicted=False):
            row = {k: 0 for k in nse.PNL_NON_OPERATING_INCOME}
            row.update({"quarter": label, "is_predicted": predicted, "transaction_rev": txn,
                        "total_revenue": txn, "total_expense": txn * 0.3, "depreciation": 0,
                        "pbt": txn * 0.7, "pat": txn * 0.5, "income_tax": txn * 0.2, "eps": 1})
            return row
        hist = [q("Q1 FY 2026", 100), q("Q2 FY 2026", 200), q("Q3 FY 2026", 300),
                q("Q4 FY 2026", 999, predicted=True)]
        m = nse.nse_ratio_model(hist)
        self.assertEqual(m["base_quarters"], ["Q2 FY 2026", "Q3 FY 2026"])


class OtherTransactionCharges(unittest.TestCase):
    """NSE's MF, currency and NSEIX charges are in reported transaction_rev but
    not in the daily equity files; the forecast carries them per session."""

    @staticmethod
    def _pnl(label, txn):
        row = {k: 0 for k in nse.PNL_NON_OPERATING_INCOME}
        row.update({"quarter": label, "is_predicted": False, "transaction_rev": txn,
                    "total_revenue": txn * 1.4, "total_expense": txn * 0.3, "depreciation": 10,
                    "pbt": txn, "pat": txn * 0.75, "income_tax": txn * 0.25, "eps": txn * 0.75 / 247.5})
        return row

    @staticmethod
    def _days(label, month, n, rev):
        # 2026 dates: today's fee rules, so reprice_date_effective keeps total_rev
        return [{"date": f"2026-{month:02d}-{i + 1:02d}", "fy_quarter": label, "total_rev": rev} for i in range(n)]

    def test_per_session_average_of_the_base_quarters(self):
        pnl = [self._pnl("Q1 FY 2027", 60 * 50 + 42), self._pnl("Q2 FY 2027", 65 * 40 + 50)]
        daily = self._days("Q1 FY 2027", 4, 20, 50) + self._days("Q1 FY 2027", 5, 20, 50) + self._days("Q1 FY 2027", 6, 20, 50) \
            + self._days("Q2 FY 2027", 7, 22, 40) + self._days("Q2 FY 2027", 8, 21, 40) + self._days("Q2 FY 2027", 9, 22, 40)
        got = nse.nse_other_txn_charges(pnl, daily)
        self.assertEqual([q["quarter"] for q in got["quarters"]], ["Q1 FY 2027", "Q2 FY 2027"])
        self.assertAlmostEqual(got["per_day"], round((42 / 60 + 50 / 65) / 2, 4), places=4)

    def test_negative_gap_or_missing_days_gives_none(self):
        pnl = [self._pnl("Q1 FY 2027", 900), self._pnl("Q2 FY 2027", 2650)]
        daily = self._days("Q1 FY 2027", 4, 20, 50) + self._days("Q2 FY 2027", 7, 22, 40)
        with contextlib.redirect_stdout(io.StringIO()):                # their WARNINGs: test_none_is_announced_in_the_run_log
            self.assertIsNone(nse.nse_other_txn_charges(pnl, daily))     # Q1 reported below the daily sum
            self.assertIsNone(nse.nse_other_txn_charges(pnl[1:] + [self._pnl("Q3 FY 2027", 1)], daily[:5]))

    def test_none_is_announced_in_the_run_log(self):
        """A None drops ~₹45 Cr a quarter from the forecast: the run log must say which quarter and why."""
        def log(*args):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                got = nse.nse_other_txn_charges(*args)
            return got, out.getvalue()

        pnl = [self._pnl("Q1 FY 2027", 900), self._pnl("Q2 FY 2027", 2650)]
        daily = self._days("Q1 FY 2027", 4, 20, 50) + self._days("Q2 FY 2027", 7, 22, 40)
        got, text = log(pnl, daily)
        self.assertIsNone(got)
        self.assertIn("WARNING: NSE other transaction charges not measured", text)
        self.assertIn("Q1 FY 2027's reported transaction_rev ₹900.00 Cr is below the daily files' ₹1,000.00 Cr", text)
        got, text = log(pnl, daily[20:])                               # Q1 has no daily rows
        self.assertIsNone(got)
        self.assertIn("Q1 FY 2027, a base quarter, has no daily rows", text)
        got, text = log([], daily)
        self.assertIsNone(got)
        self.assertIn("no ratio model", text)
        # A measured run stays quiet
        ok = [self._pnl("Q1 FY 2027", 20 * 50 + 42), self._pnl("Q2 FY 2027", 22 * 40 + 50)]
        got, text = log(ok, daily)
        self.assertIsNotNone(got)
        self.assertNotIn("WARNING", text)

    def test_special_sessions_count_as_revenue_not_sessions(self):
        # NSE's reported charges include a Muhurat; it must not read as other charges
        pnl = [self._pnl("Q1 FY 2027", 60 * 50 + 42 + 8), self._pnl("Q2 FY 2027", 65 * 40 + 50)]
        daily = self._days("Q1 FY 2027", 4, 30, 50) + self._days("Q1 FY 2027", 5, 30, 50) + self._days("Q2 FY 2027", 7, 65 // 2, 40) \
            + self._days("Q2 FY 2027", 8, 65 - 65 // 2, 40)
        special = [{"date": "2026-05-31", "fy_quarter": "Q1 FY 2027", "total_rev": 8, "session": "muhurat"}]
        got = nse.nse_other_txn_charges(pnl, daily, special)
        self.assertAlmostEqual(got["per_day"], round((42 / 60 + 50 / 65) / 2, 4), places=4)
        self.assertEqual((got["quarters"][0]["special_rev"], got["quarters"][0]["days"]), (8, 60))
        without = nse.nse_other_txn_charges(pnl, daily)
        self.assertAlmostEqual(without["per_day"] - got["per_day"], 8 / 60 / 2, places=3)

    def test_pipeline_passes_special_sessions_through(self):
        from datetime import date, timedelta

        def full(d, rev):
            dt = date.fromisoformat(d)
            return {"date": d, "day": dt.strftime("%A"), "fy_quarter": nse.date_to_fy_quarter(dt),
                    "fy_month": nse.date_to_fy_month(dt), "fy": "FY 2027",
                    "opt_rev": rev, "fut_rev": 0, "cash_rev": 0, "total_rev": rev}

        def weekdays(start, n):
            d, out = date.fromisoformat(start), []
            while len(out) < n:
                if d.weekday() < 5:
                    out.append(d.isoformat())
                d += timedelta(days=1)
            return out

        q2 = [full(d, 40) for d in weekdays("2026-07-01", 60)]
        q3 = [full(d, 60) for d in weekdays("2026-10-01", 60)] + [full("2026-11-08", 19.33)]   # Sunday Muhurat
        q4 = [full(d, 70) for d in weekdays("2027-01-01", 5)]
        pnl = [self._pnl("Q2 FY 2027", 60 * 40 + 45), self._pnl("Q3 FY 2027", 60 * 60 + 19.33 + 48)]
        out = nse.build_outputs(q2 + q3 + q4, pnl, [], {})
        p = out["enriched"]["pnl_predictor"]
        self.assertEqual(p["quarter"], "Q4 FY 2027")
        self.assertEqual([(b["quarter"], b["days"], b["special_rev"]) for b in p["other_txn_basis"]],
                         [("Q2 FY 2027", 60, 0), ("Q3 FY 2027", 60, 19.33)])
        self.assertAlmostEqual(p["other_txn_per_day"], round((45 / 60 + 48 / 60) / 2, 4), places=4)
        self.assertEqual(p["special_rev"], 0)      # Q4 FY 2027, the current quarter, has none

    def test_current_quarter_special_sessions_are_banked(self):
        from datetime import date, timedelta
        days, d = [], date(2026, 10, 1)
        while len(days) < 30:
            if d.weekday() < 5:
                days.append(d.isoformat())
            d += timedelta(days=1)
        rows = [{"date": x, "day": "", "fy_quarter": "Q3 FY 2027", "fy_month": "Oct", "fy": "FY 2027",
                 "opt_rev": 60, "fut_rev": 0, "cash_rev": 0, "total_rev": 60} for x in days]
        rows.append({"date": "2026-11-08", "day": "Sunday", "fy_quarter": "Q3 FY 2027", "fy_month": "Nov", "fy": "FY 2027",
                     "opt_rev": 19.33, "fut_rev": 0, "cash_rev": 0, "total_rev": 19.33})
        pnl = [self._pnl("Q1 FY 2027", 3000), self._pnl("Q2 FY 2027", 3100)]
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            p = nse.build_outputs(rows, pnl, [], {})["enriched"]["pnl_predictor"]
        # no Q1 / Q2 daily rows here, so the other charges are not measured, and the log says so
        self.assertIn("Q1 FY 2027, a base quarter, has no daily rows", out.getvalue())
        self.assertEqual(p["other_txn_rev"], 0)
        self.assertEqual((p["trading_days_so_far"], p["daily_avg_rev"], p["special_rev"]), (30, 60, 19.33))
        # 30 sessions to Wed 11 Nov, then the weekdays to 31 Dec less 24 Nov and 25 Dec
        self.assertEqual(p["expected_trading_days"], 64)
        self.assertAlmostEqual(p["transaction_rev_extrapolated"], 60 * 64 + 19.33 + p["other_txn_rev"], places=2)

    def test_next_quarter_runs_the_current_pace_over_its_own_sessions(self):
        """Not grown at the current quarter's year-on-year rate: that put a year's
        growth into one quarter (business-rules.md has the backtest)."""
        pnl = [self._pnl("Q1 FY 2026", 3000), self._pnl("Q2 FY 2026", 3100)]
        quarterly = [{"quarter": q, "days": 60, "total_rev": r} for q, r in
                     (("Q4 FY 2025", 2900), ("Q1 FY 2026", 3000), ("Q2 FY 2026", 3100), ("Q3 FY 2026", 3200), ("Q4 FY 2026", 3300))]
        # 62 sessions at 55 a session, 0.75 a session of other charges, and a Muhurat
        pred = {"transaction_rev_extrapolated": 3475.83, "daily_avg_rev": 55.0, "expected_trading_days": 62,
                "other_txn_per_day": 0.75, "other_txn_rev": 46.5, "special_rev": 19.33}
        got = nse.compute_predicted_quarters(pred, pnl, quarterly)
        cur, nxt = got["Q4 FY 2026"], got["Q1 FY 2027"]
        self.assertEqual((cur["transaction_rev"], cur["segments_rev"], cur["other_txn_rev"], cur["special_rev"],
                          cur["trading_days"]), (3475.83, 3410.0, 46.5, 19.33, 62))
        days = nse._quarter_sessions_ahead("Q1 FY 2027")
        self.assertEqual(nxt["trading_days"], days)
        self.assertEqual(days, 60)          # Apr–Jun 2026 on NSE's holiday list, not the current 62
        self.assertAlmostEqual(nxt["segments_rev"], 55.0 * days, places=2)
        self.assertAlmostEqual(nxt["other_txn_rev"], 0.75 * days, places=2)
        self.assertEqual(nxt["special_rev"], 0)
        self.assertAlmostEqual(nxt["transaction_rev"], 55.75 * days, places=2)

    def test_an_ended_quarter_awaiting_results_is_estimated_from_all_its_sessions(self):
        """From a quarter's end to its results day: its own revenue, not an
        extrapolation, so it is not left without a row (nse_pnl's hand-kept
        forecasts were deleted on 7 Dec 2026)."""
        pnl = [self._pnl("Q1 FY 2026", 3000), self._pnl("Q2 FY 2026", 3100)]
        quarterly = [{"quarter": q, "days": n, "total_rev": r} for q, n, r in
                     (("Q1 FY 2026", 60, 2950), ("Q2 FY 2026", 65, 3050), ("Q3 FY 2026", 61, 3200), ("Q4 FY 2026", 2, 110))]
        special = [{"date": "2025-10-21", "fy_quarter": "Q3 FY 2026", "total_rev": 19.33}]
        pred = {"transaction_rev_extrapolated": 3300.0, "daily_avg_rev": 55.0, "expected_trading_days": 60,
                "other_txn_per_day": 0.75, "other_txn_rev": 45.0, "special_rev": 0}
        got = nse.compute_predicted_quarters(pred, pnl, quarterly, special)
        self.assertEqual(sorted(got, key=nse.quarter_sort_key), ["Q3 FY 2026", "Q4 FY 2026", "Q1 FY 2027"])
        self.assertEqual([got[q]["horizon"] for q in ("Q3 FY 2026", "Q4 FY 2026", "Q1 FY 2027")],
                         ["ended", "current", "next"])
        ended = got["Q3 FY 2026"]
        self.assertEqual((ended["trading_days"], ended["segments_rev"], ended["special_rev"], ended["other_txn_rev"]),
                         (61, 3200.0, 19.33, 45.75))
        self.assertAlmostEqual(ended["transaction_rev"], 3200 + 19.33 + 0.75 * 61, places=2)
        # once reported, it is the reported row's, not the estimate's
        got = nse.compute_predicted_quarters(pred, pnl + [self._pnl("Q3 FY 2026", 3260)], quarterly, special)
        self.assertNotIn("Q3 FY 2026", got)
