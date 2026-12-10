"""The NSE P&L rows the dashboard JSON publishes (nse_pipeline.publish_pnl): the
model's forecast replaces nse_pnl's hand-kept predicted rows for the quarters it
covers, never a reported row; other predicted rows stay, marked manual; a year
holding a forecast is the sum of its quarters."""

import contextlib
import copy
import io
import unittest
from datetime import date, timedelta

import helpers  # noqa: F401  (puts scripts/ on sys.path)

import nse_pipeline as nse

EXPENSES = ("employee_cost", "regulatory_fees", "depreciation", "technology_expense", "sebi_settlement",
            "csr_expense", "other_expense", "sgf_contribution")


def reported(label, txn):
    row = {k: 0 for k in nse.PNL_NON_OPERATING_INCOME}
    row.update({"quarter": label, "is_predicted": False, "transaction_rev": txn,
                "total_revenue": txn * 1.4, "total_expense": txn * 0.3, "depreciation": 10,
                "pbt": txn, "pat": txn * 0.75, "income_tax": txn * 0.25, "eps": txn * 0.75 / 247.5})
    return row


def manual(label, pat):
    return {"quarter": label, "is_predicted": True, "transaction_rev": 1, "total_revenue": 2,
            "total_expense": 1, "pbt": 1, "pat": pat, "eps": 1}


def forecast(txn):
    """A pnl_predicted_quarters entry built the way compute_predicted_quarters builds it."""
    m = {"other_operating_revenue_ratio": 0.3, "non_operating_income_ratio": 0.15, "operating_expense_ratio": 0.2,
         "depreciation_ratio": 0.04, "share_profit_associates": 25.0, "tax_rate": 0.25, "eps_per_pat": 1 / 247.5}
    op_rev, non_op = txn * 1.3, txn * 0.15
    total, op_exp, dep = op_rev + non_op, op_rev * 0.2, op_rev * 0.04
    pbt = op_rev - op_exp - dep + non_op + 25
    pat = pbt * 0.75
    return {"transaction_rev": round(txn, 2), "segments_rev": round(txn - 45, 2), "special_rev": 0.0,
            "other_txn_rev": 45.0, "operating_revenue": round(op_rev, 2), "non_operating_income": round(non_op, 2),
            "total_revenue": round(total, 2), "operating_expenses": round(op_exp, 2), "depreciation": round(dep, 2),
            "total_expense": round(op_exp + dep, 2), "share_profit_associates": 25.0, "pbt": round(pbt, 2),
            "income_tax": round(pbt * m["tax_rate"], 2), "pat": round(pat, 2), "eps": round(pat * m["eps_per_pat"], 2),
            "one_offs": {}}


class ModelRows(unittest.TestCase):
    PREDICTED = {"Q3 FY 2027": forecast(4135.87), "Q4 FY 2027": forecast(5000.0)}
    PREDICTOR = {"quarter": "Q3 FY 2027", "expected_trading_days": 61}
    MODEL = {"base_quarters": ["Q1 FY 2027", "Q2 FY 2027"]}

    def publish(self, pnl):
        return nse.with_model_forecast(pnl, self.PREDICTED, self.PREDICTOR, self.MODEL, "2026-12-04")

    def test_replaces_hand_kept_rows_for_the_quarters_it_covers(self):
        pnl = [reported("Q1 FY 2027", 3623), manual("Q2 FY 2027", 2340.16),
               manual("Q3 FY 2027", 2915.19), manual("Q4 FY 2027", 3487.32), manual("Q1 FY 2028", 3600.0)]
        before = copy.deepcopy(pnl)
        rows = {r["quarter"]: r for r in self.publish(pnl)}
        self.assertEqual(pnl, before)                                   # input untouched
        self.assertEqual(rows["Q1 FY 2027"], pnl[0])                    # reported, as it was
        self.assertEqual((rows["Q2 FY 2027"]["forecast"], rows["Q2 FY 2027"]["pat"]), ("manual", 2340.16))  # ended, awaiting results
        self.assertEqual((rows["Q1 FY 2028"]["forecast"], rows["Q1 FY 2028"]["pat"]), ("manual", 3600.0))  # further out
        for q in self.PREDICTED:
            self.assertEqual((rows[q]["forecast"], rows[q]["is_predicted"]), ("model", True))
            self.assertEqual(rows[q]["pat"], self.PREDICTED[q]["pat"])
        self.assertEqual(rows["Q3 FY 2027"]["trading_days"], 61)       # the predictor's expected sessions
        self.assertEqual(rows["Q4 FY 2027"]["as_of"], "2026-12-04")
        self.assertIn("Q1 FY 2027, Q2 FY 2027", rows["Q4 FY 2027"]["source"])

    def test_a_missing_quarter_is_added_and_a_reported_one_never_replaced(self):
        rows = self.publish([reported("Q2 FY 2027", 3035), reported("Q3 FY 2027", 4000)])
        self.assertEqual([(r["quarter"], r["is_predicted"]) for r in rows],
                         [("Q2 FY 2027", False), ("Q3 FY 2027", False), ("Q4 FY 2027", True)])
        self.assertEqual(rows[1]["transaction_rev"], 4000)
        # a quarter not yet started: sessions from the holiday calendar
        self.assertEqual(rows[2]["trading_days"], nse._quarter_sessions_ahead("Q4 FY 2027"))
        self.assertGreater(rows[2]["trading_days"], 55)

    def test_rows_add_up_to_the_forecasts_totals(self):
        for r in self.publish([]):
            with self.subTest(quarter=r["quarter"]):
                f = self.PREDICTED[r["quarter"]]
                revenue = sum(r.get(k) or 0 for k in nse.PNL_OPERATING_REVENUE + nse.PNL_NON_OPERATING_INCOME)
                self.assertAlmostEqual(revenue, f["total_revenue"], places=2)
                self.assertAlmostEqual(sum(r.get(k) or 0 for k in EXPENSES), f["total_expense"], places=2)
                self.assertAlmostEqual(r["total_revenue"] - r["total_expense"], r["ebitda"], places=2)
                self.assertAlmostEqual(r["ebitda"] + r["share_profit_associates"], r["pbt"], delta=0.02)
                self.assertAlmostEqual(r["pbt"] - r["income_tax"], r["pat"], delta=0.02)
                view = nse.pnl_operating_view(r)
                self.assertAlmostEqual(view["operating_revenue"], f["operating_revenue"], delta=0.02)
                self.assertAlmostEqual(view["operating_ebitda"], f["operating_revenue"] - f["operating_expenses"], delta=0.02)
                self.assertEqual(view["exceptional_items"], {})


class FinancialYears(unittest.TestCase):
    STORED = [{"fy": "FY 2026", "total_revenue": 18712.77, "pat": 10299.29},
              {"fy": "FY 2027", "total_revenue": 20687.8, "pat": 11862.75}]

    def test_a_year_with_a_forecast_is_the_sum_of_its_quarters(self):
        q = [reported("Q1 FY 2027", 3000), reported("Q2 FY 2027", 3100),
             {**reported("Q3 FY 2027", 3200), "is_predicted": True, "forecast": "model"},
             {**reported("Q4 FY 2027", 3300), "is_predicted": True}]
        fy = {r["fy"]: r for r in nse.fy_from_quarters(q, self.STORED)}
        self.assertEqual(fy["FY 2026"], self.STORED[0])
        got = fy["FY 2027"]
        self.assertAlmostEqual(got["total_revenue"], 12600 * 1.4, places=2)
        self.assertAlmostEqual(got["pat"], 12600 * 0.75, places=2)
        self.assertAlmostEqual(got["ebitda"], got["total_revenue"] - got["total_expense"], places=2)
        self.assertEqual((got["is_predicted"], got["basis"]), (True, "sum of quarters"))
        self.assertEqual(got["predicted_quarters"], ["Q3 FY 2027", "Q4 FY 2027"])
        self.assertEqual(got["forecast"], {"Q3 FY 2027": "model", "Q4 FY 2027": "manual"})

    def test_stored_rows_stay_for_reported_or_incomplete_years(self):
        q = [reported(f"Q{i} FY 2026", 3000) for i in range(1, 5)] + \
            [reported("Q1 FY 2027", 3000), {**reported("Q2 FY 2027", 3100), "is_predicted": True}]
        self.assertEqual(nse.fy_from_quarters(q, self.STORED), self.STORED)


class Pipeline(unittest.TestCase):
    """build_outputs publishes the model's rows; the date-effective variant
    publishes the at-today's-rates forecast it is handed (forecast_from)."""

    @staticmethod
    def rows():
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
        return ([full(d, 40) for d in weekdays("2026-07-01", 60)] + [full(d, 60) for d in weekdays("2026-10-01", 60)]
                + [full(d, 70) for d in weekdays("2027-01-01", 5)])

    def test_dashboard_pnl_carries_the_forecast(self):
        pnl = [reported("Q1 FY 2027", 3000), reported("Q2 FY 2027", 60 * 40 + 45),
               reported("Q3 FY 2027", 60 * 60 + 48), manual("Q4 FY 2027", 3487.32)]
        stored_fy = [{"fy": "FY 2027", "pat": 11862.75}]
        with contextlib.redirect_stdout(io.StringIO()):
            out = nse.build_outputs(self.rows(), pnl, stored_fy, {})
        pred = out["enriched"]["pnl_predicted_quarters"]
        self.assertEqual(sorted(pred), ["Q1 FY 2028", "Q4 FY 2027"])
        rows = {r["quarter"]: r for r in out["dashboard"]["pnl"]}
        for q in pred:
            self.assertEqual((rows[q]["forecast"], rows[q]["pat"], rows[q]["eps"]), ("model", pred[q]["pat"], pred[q]["eps"]))
        self.assertEqual(rows["Q4 FY 2027"]["as_of"], out["dashboard"]["daily_all"][-1]["date"])
        self.assertEqual(pnl[-1]["pat"], 3487.32)                      # the caller's rows are untouched
        fy = {r["fy"]: r for r in out["dashboard"]["pnl_fy"]}["FY 2027"]
        self.assertAlmostEqual(fy["pat"], sum(rows[f"Q{i} FY 2027"]["pat"] for i in range(1, 5)), places=2)
        self.assertEqual(fy["predicted_quarters"], ["Q4 FY 2027"])
        self.assertEqual([v["quarter"] for v in out["enriched"]["pnl_operating"]], [r["quarter"] for r in out["dashboard"]["pnl"]])

        today = copy.deepcopy(out["enriched"])
        today["pnl_predicted_quarters"]["Q4 FY 2027"]["pat"] = 1234.5
        with contextlib.redirect_stdout(io.StringIO()):
            eff = nse.build_date_effective_outputs(self.rows(), pnl, stored_fy, {}, forecast_from=today)
        eff_rows = {r["quarter"]: r for r in eff["dashboard"]["pnl"]}
        self.assertEqual(eff_rows["Q4 FY 2027"]["pat"], 1234.5)
        eff_fy = {r["fy"]: r for r in eff["dashboard"]["pnl_fy"]}["FY 2027"]
        self.assertAlmostEqual(eff_fy["pat"], fy["pat"] - pred["Q4 FY 2027"]["pat"] + 1234.5, places=2)

    def test_an_ended_quarter_keeps_a_row_until_its_results_are_in(self):
        """Q3 has ended (5 sessions of Q4 traded) and is not reported: the published
        pnl carries the model's Q3 from all its sessions, so FY 2027 still adds up."""
        pnl = [reported("Q1 FY 2027", 3000), reported("Q2 FY 2027", 60 * 40 + 45)]
        with contextlib.redirect_stdout(io.StringIO()):
            out = nse.build_outputs(self.rows(), pnl, [], {})
        pred = out["enriched"]["pnl_predicted_quarters"]
        self.assertEqual(pred["Q3 FY 2027"]["horizon"], "ended")
        self.assertEqual(pred["Q3 FY 2027"]["trading_days"], 60)
        rows = {r["quarter"]: r for r in out["dashboard"]["pnl"]}
        q3 = rows["Q3 FY 2027"]
        self.assertEqual((q3["forecast"], q3["pat"], q3["trading_days"]), ("model", pred["Q3 FY 2027"]["pat"], 60))
        self.assertIn("all 60 sessions", q3["source"])
        self.assertIn("Default forecast", rows["Q4 FY 2027"]["source"])
        fy = {r["fy"]: r for r in out["dashboard"]["pnl_fy"]}["FY 2027"]
        self.assertEqual(fy["predicted_quarters"], ["Q3 FY 2027", "Q4 FY 2027"])


if __name__ == "__main__":
    unittest.main()
