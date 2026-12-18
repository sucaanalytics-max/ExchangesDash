"""Standard rates: every day before 1 Jan 2027 at the fee rules of 31 Dec 2026,
every day from then at the rules in force that day (fee_register.pricing_rule).
BSE's options (₹3,250 → ₹3,550) and cash (₹375 → ₹300) rates change on
1 Jan 2027; these tests pin that the new rates apply from that date and
nowhere before it, in the register, the BSE pipeline (the live poller: test_live_pollers.py),
/api/revenue and the published-file check."""
import contextlib
import json
import subprocess
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import mock

from helpers import NODE, ROOT   # also puts scripts/ on sys.path

import bse_pipeline as bse
import check_fee_pricing as cfp
import check_take_rates as ctr
import fee_register as fr
import nse_pipeline as nse

DATES = ("2023-06-01", "2026-12-18", "2026-12-31", "2027-01-01", "2027-06-01")
OLD, NEW = (0, 3250, 375), (0, 3550, 300)


def rates_on(ex, d):
    return tuple(fr.pricing_rule(ex, p, d)["rate_per_cr_per_side"] for p in ("fut", "opt", "cash"))


def bse_row(d, fut=120.0, prem=34000.0, cash=11000.0):
    """A BSE daily row for `d`, built as the pipeline parses and merges one."""
    fo = bse.parse_fo_record({"date": d, "futures_turnover": fut, "options_premium_turnover": prem,
                              "options_notional_turnover": prem * 100, "total_contracts": 1000,
                              "total_turnover": fut + prem * 100})
    fo.pop("_dt")
    cash_row = bse.parse_cash_record({"date": d, "traded_value": cash})
    row = dict(fo, **cash_row)
    row["total_rev"] = bse.total_revenue(row)
    return row


class Register(unittest.TestCase):
    def test_bse_rates_change_on_1_jan_2027_only(self):
        for d in DATES:
            self.assertEqual(rates_on("BSE", d), OLD if d < "2027-01-01" else NEW, d)

    def test_history_is_at_the_rules_of_31_dec_2026(self):
        # Before 1 Jan 2027 every day is at 31 Dec 2026's rules, not the rules then in force:
        # NSE's slab era (2024) prices at today's flat 3,553 / 307 / 183
        self.assertEqual(rates_on("NSE", "2024-06-03"), (183, 3553, 307))
        for d in DATES:
            self.assertEqual(rates_on("NSE", d), (183, 3553, 307), d)

    def test_statutory_rules_carry_the_dates(self):
        self.assertEqual(fr.statutory_rule("BSE", "opt", "2026-12-31")["effective_to"], "2026-12-31")
        new = fr.statutory_rule("BSE", "opt", "2027-01-01")
        self.assertEqual((new["rate_per_cr_per_side"], new["effective_from"], new["effective_to"]),
                         (3550, "2027-01-01", None))
        self.assertIn("17 Dec 2026", new["source"])
        self.assertEqual(fr.validate(), [])

    def test_pricing_rate_is_the_two_sided_fraction(self):
        self.assertAlmostEqual(fr.pricing_rate("BSE", "opt", "2026-12-31"), 0.00065)
        self.assertAlmostEqual(fr.pricing_rate("BSE", "opt", "2027-01-01"), 0.00071)
        self.assertAlmostEqual(fr.pricing_rate("BSE", "cash", "2026-12-31"), 0.000075)
        self.assertAlmostEqual(fr.pricing_rate("BSE", "cash", "2027-01-01"), 0.00006)
        self.assertEqual(fr.pricing_rate("BSE", "fut", "2027-01-01"), 0)

    def test_forward_rule_is_the_open_ended_one(self):
        self.assertEqual(fr.forward_rule("BSE", "opt")["rate_per_cr_per_side"], 3550)
        self.assertEqual(fr.forward_rule("BSE", "cash")["rate_per_cr_per_side"], 300)
        self.assertEqual(fr.forward_rule("NSE", "opt")["rate_per_cr_per_side"], 3553)

    def test_pricing_meta(self):
        m = fr.pricing_meta("BSE")
        self.assertEqual(m["as_charged_from"], "2027-01-01")
        self.assertEqual(m["before"], {"fut": 0, "opt": 3250, "cash": 375})
        self.assertEqual(m["forward"], {"fut": 0, "opt": 3550, "cash": 300})
        self.assertEqual(sorted((c["product"], c["effective_from"], c["from_rate"], c["to_rate"])
                                for c in m["changes"]),
                         [("cash", "2027-01-01", 375, 300), ("opt", "2027-01-01", 3250, 3550)])
        self.assertTrue(all(c["source"] for c in m["changes"]))
        self.assertEqual(fr.pricing_meta("NSE")["changes"], [])

    def test_current_rate_follows_the_ist_date(self):
        self.assertEqual(fr.current_statutory_rate("BSE", "opt", on="2026-12-31"), fr.fraction(3250))
        self.assertEqual(fr.current_statutory_rate("BSE", "opt", on="2027-01-01"), fr.fraction(3550))

    def test_calibrated_cash_falls_by_the_normal_rate_cut(self):
        # Date-effective files only: the provisional calibrated rate drops by 375 − 300 = 75
        before, after = fr.rule("BSE", "cash", "2026-12-31"), fr.rule("BSE", "cash", "2027-01-01")
        self.assertEqual(before["rate_per_cr_per_side"], fr.BSE_CASH_PROVISIONAL_RATE)
        self.assertEqual(after["rate_per_cr_per_side"], fr.BSE_CASH_PROVISIONAL_RATE - 75)
        self.assertEqual(after["basis"], "calibrated_provisional")


class BsePipeline(unittest.TestCase):
    def test_rows_across_the_boundary_price_at_their_own_dates(self):
        dec, jan = bse_row("2026-12-31"), bse_row("2027-01-01")
        self.assertAlmostEqual(dec["opt_rev"], round(34000 * 0.00065, 4))
        self.assertAlmostEqual(jan["opt_rev"], round(34000 * 0.00071, 4))
        self.assertAlmostEqual(dec["cash_rev"], round(11000 * 0.000075, 4))
        self.assertAlmostEqual(jan["cash_rev"], round(11000 * 0.00006, 4))
        self.assertEqual(bse.mispriced(dec), [])
        self.assertEqual(bse.mispriced(jan), [])

    def test_enforce_pricing_repairs_rows_at_the_wrong_rate(self):
        dec, jan, ok = bse_row("2026-12-31"), bse_row("2027-01-01"), bse_row("2026-12-30")
        # 31 Dec stored at the new rate, 1 Jan at the old one
        bad_dec = dict(dec, **jan_rates_of(dec, "2027-01-01"))
        bad_jan = dict(jan, **jan_rates_of(jan, "2026-12-31"))
        self.assertTrue(bse.mispriced(bad_dec))
        self.assertTrue(bse.mispriced(bad_jan))
        rows, repaired = bse.enforce_pricing([ok, bad_dec, bad_jan])
        self.assertEqual([r["date"] for r in repaired], ["2026-12-31", "2027-01-01"])
        self.assertIs(rows[0], ok)
        for got, want in zip(rows, (ok, dec, jan)):
            for k in bse.REV_FIELDS:
                self.assertAlmostEqual(got[k], want[k], places=4, msg=(got["date"], k))
        again, none = bse.enforce_pricing(rows)
        self.assertEqual(none, [])
        self.assertEqual(again, rows)

    def test_assert_priced_fails_on_a_wrong_row(self):
        bse.assert_priced([bse_row("2026-12-31"), bse_row("2027-01-01")])
        jan = bse_row("2027-01-01")
        with self.assertRaisesRegex(RuntimeError, "2027-01-01"):
            bse.assert_priced([dict(jan, **jan_rates_of(jan, "2026-12-31"))])

    def test_date_effective_copy_uses_calibrated_cash_both_sides(self):
        dec, jan = bse.reprice_date_effective([bse_row("2026-12-31"), bse_row("2027-01-01")])
        self.assertAlmostEqual(dec["cash_rev"], round(11000 * fr.fraction(fr.BSE_CASH_PROVISIONAL_RATE), 4))
        self.assertAlmostEqual(jan["cash_rev"], round(11000 * fr.fraction(fr.BSE_CASH_PROVISIONAL_RATE - 75), 4))
        self.assertAlmostEqual(jan["opt_rev"], round(34000 * 0.00071, 4))

    def test_dashboard_file_carries_fee_pricing_and_passes_the_assert(self):
        rows = [bse_row(d) for d in ("2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02")]
        out = bse.build_outputs(rows)
        self.assertEqual(out["dashboard"]["fee_pricing"], fr.pricing_meta("BSE"))
        bse.assert_priced(out["dashboard"]["daily_all"], "built")
        self.assertNotIn("fee_pricing", bse.build_date_effective_outputs(rows)["dashboard"])


def jan_rates_of(row, d):
    """`row`'s revenue fields priced at `d`'s standard rates instead of its own."""
    return bse.priced_at_standard(dict(row, date=d))


class CheckScript(unittest.TestCase):
    def doc(self, rows):
        q = {}
        for r in rows:
            s = q.setdefault(r["fy_quarter"], {"quarter": r["fy_quarter"]})
            for f in ("opt_rev", "fut_rev", "cash_rev", "total_rev"):
                s[f] = round(s.get(f, 0) + r[f], 4)
        return {"daily_all": rows, "quarterly": list(q.values())}

    def run_dir(self, doc, live=None):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "bse_dashboard_data.json").write_text(json.dumps(doc))
            if live is not None:
                Path(tmp, "bse_live.json").write_text(json.dumps(live))
            return cfp.check_dir(Path(tmp), ("bse",))

    def test_passes_on_rows_priced_at_their_dates(self):
        rows = [bse_row("2026-12-31"), bse_row("2027-01-01")]
        self.assertEqual(self.run_dir(self.doc(rows)), ([], 2))
        self.assertEqual(cfp.check_dates(), [])

    def test_names_the_date_of_a_mispriced_row(self):
        jan = bse_row("2027-01-01")
        rows = [bse_row("2026-12-31"), dict(jan, **jan_rates_of(jan, "2026-12-31"))]
        bad, _ = self.run_dir(self.doc(rows))
        self.assertTrue(any("BSE 2027-01-01" in b for b in bad), bad)
        self.assertFalse(any("BSE 2026-12-31" in b for b in bad), bad)

    def test_flags_a_period_not_summed_from_its_rows(self):
        rows = [bse_row("2027-01-01"), bse_row("2027-01-02")]
        doc = self.doc(rows)
        doc["quarterly"][0]["opt_rev"] += 1
        bad, _ = self.run_dir(doc)
        self.assertTrue(any("quarterly" in b for b in bad), bad)

    def test_flags_a_live_file_at_the_wrong_rate(self):
        good = {"revenue": {"has_data": True, "trade_date": "01/01/27", "equity_turnover": 11000.0,
                            "options_premium": 34000.0, "cash_revenue": round(11000 * 0.00006, 4),
                            "options_revenue": round(34000 * 0.00071, 4)}}
        self.assertEqual(self.run_dir(self.doc([]), good)[0], [])
        bad = json.loads(json.dumps(good))
        bad["revenue"]["options_revenue"] = round(34000 * 0.00065, 4)
        problems, _ = self.run_dir(self.doc([]), bad)
        self.assertTrue(any("live 2027-01-01" in b for b in problems), problems)


@contextlib.contextmanager
def future_nse_rule(frm="2027-07-01", rate=3600, product="opt"):
    """The register with a hypothetical NSE fee change: today's `product` rate to
    the day before `frm`, `rate` from it (NSE has none after 2026; this stands in
    for the next one)."""
    end = (date.fromisoformat(frm) - timedelta(days=1)).isoformat()

    def patch(rules):
        out = []
        for r in rules:
            if r["exchange"] == "NSE" and r["product"] == product and r["effective_to"] is None:
                out.append(dict(r, effective_to=end))
                out.append(dict(r, effective_from=frm, rate_per_cr_per_side=rate, source="test rule"))
            else:
                out.append(r)
        return out
    with mock.patch.object(fr, "STATUTORY_RULES", patch(fr.STATUTORY_RULES)), \
            mock.patch.object(fr, "RULES", patch(fr.RULES)):
        yield


def nse_row(d, prem=(38000.0, 7300.0), fut=(28000.0, 88000.0), cash=105000.0):
    """An NSE daily row for ISO `d`, built as the pipeline parses and merges one."""
    ts = datetime.strptime(d, "%Y-%m-%d").strftime("%d-%b-%Y")
    fo = nse.parse_fo_record({"date": ts, "Index_Futures_VAL": fut[0], "Stock_Futures_VAL": fut[1],
                              "Index_Options_VAL": 9e6, "Index_Options_PREM_VAL": prem[0],
                              "Stock_Options_VAL": 4e5, "Stock_Options_PREM_VAL": prem[1],
                              "F&O_Total_QTY": 0, "F&O_Total_VAL": 9.5e6})
    fo.pop("_dt")
    cm = nse.parse_cm_record({"F_TIMESTAMP": ts, "CDT_TRADES_VALUES": cash})
    row = dict(fo, cash_traded_value=cm["cash_traded_value"], cash_rev=cm["cash_rev"])
    row["total_rev"] = nse.total_revenue(row)
    return row


def opt_rate(row):
    return round(row["opt_rev"] / (row["io_premium"] + row["so_premium"]) * 1e7 / 2)


class NsePricing(unittest.TestCase):
    def test_today_every_nse_day_is_at_3553_and_nothing_is_repaired(self):
        rows = [nse_row(d) for d in ("2024-06-03", "2026-12-31", "2027-01-01", "2027-07-01")]
        self.assertEqual([opt_rate(r) for r in rows], [3553] * 4)
        self.assertEqual(fr.pricing_meta("NSE")["changes"], [])
        pub = json.loads((ROOT / "dashboard" / "data" / "nse_dashboard_data.json").read_text())
        stored = pub["daily_all"] + pub.get("special_sessions", [])
        self.assertEqual(nse.enforce_pricing(stored)[1], [])

    def test_a_future_rule_prices_only_rows_from_its_date(self):
        with future_nse_rule():
            rows = [nse_row(d) for d in ("2024-06-03", "2026-12-31", "2027-06-30", "2027-07-01", "2027-08-02")]
            self.assertEqual([opt_rate(r) for r in rows], [3553, 3553, 3553, 3600, 3600])
            self.assertEqual([(c["product"], c["effective_from"], c["from_rate"], c["to_rate"])
                              for c in fr.pricing_meta("NSE")["changes"]], [("opt", "2027-07-01", 3553, 3600)])
            for r in rows:
                self.assertEqual(nse.mispriced(r), [], r["date"])

    def test_enforce_pricing_repairs_and_assert_fires(self):
        with future_nse_rule():
            jun, jul = nse_row("2027-06-30"), nse_row("2027-07-01")
            bad_jun = dict(jun, **nse.priced_at_standard(dict(jun, date="2027-07-01")))   # at the new rate
            bad_jul = dict(jul, **nse.priced_at_standard(dict(jul, date="2027-06-30")))   # at the old rate
            rows, repaired = nse.enforce_pricing([bad_jun, bad_jul])
            self.assertEqual([r["date"] for r in repaired], ["2027-06-30", "2027-07-01"])
            for got, want in zip(rows, (jun, jul)):
                for k in nse.REV_FIELDS:
                    self.assertAlmostEqual(got[k], want[k], places=4, msg=(got["date"], k))
            self.assertEqual(nse.enforce_pricing(rows)[1], [])
            with self.assertRaisesRegex(RuntimeError, "2027-07-01"):
                nse.assert_priced([jun, bad_jul])

    def test_cash_correction_uses_the_row_dates_rate(self):
        # A corrected day re-prices its cash at its own date's rate, not today's (307)
        with future_nse_rule(frm="2027-07-01", rate=250, product="cash"):
            reg = {d: {"stored": 1000.0, "cash_traded_value": 2000.0, "source": "test"}
                   for d in ("2027-06-30", "2027-07-01")}
            rows = [dict(nse_row(d), cash_traded_value=1000.0) for d in reg]
            jun, jul = nse.apply_cash_corrections(rows, reg)
            self.assertAlmostEqual(jun["cash_rev"], round(2000.0 * fr.fraction(307), 4))
            self.assertAlmostEqual(jul["cash_rev"], round(2000.0 * fr.fraction(250), 4))

    def test_outputs_carry_fee_pricing_and_date_effective_keeps_standard_rows(self):
        with future_nse_rule():
            rows = [nse_row(d) for d in ("2027-06-29", "2027-06-30", "2027-07-01", "2027-07-02")]
            out = nse.build_outputs(rows, [], [], {})
            self.assertEqual(out["dashboard"]["fee_pricing"]["changes"][0]["to_rate"], 3600)
            nse.assert_priced(out["dashboard"]["daily_all"], "built")
            eff = nse.reprice_date_effective(rows)
            self.assertEqual([e["opt_rev"] for e in eff], [r["opt_rev"] for r in rows])
            with tempfile.TemporaryDirectory() as tmp:
                Path(tmp, "nse_dashboard_data.json").write_text(json.dumps(out["dashboard"]))
                self.assertEqual(cfp.check_dir(Path(tmp), ("nse",)), ([], 4))
            self.assertNotIn("fee_pricing", nse.build_date_effective_outputs(rows, [], [], {})["dashboard"])

    def test_check_script_names_a_mispriced_nse_row(self):
        with future_nse_rule():
            jul = nse_row("2027-07-01")
            bad = dict(jul, **nse.priced_at_standard(dict(jul, date="2027-06-30")))
            problems = cfp.check_rows("NSE", [nse_row("2027-06-30"), bad])
            self.assertEqual(len(problems), 1)
            self.assertIn("NSE 2027-07-01", problems[0])


class ForecastAtFutureFees(unittest.TestCase):
    """The P&L forecasts run the sessions ahead at the fees in force on their own
    dates (fee_register.projection_delta / projection_fields), so a fee change
    mid-quarter restates only the sessions from its date."""

    JAN = [d for d in __import__("trading_calendar").open_weekdays("nse", "2027-01-01", "2027-01-15")]

    @staticmethod
    def _build(rows):
        pnl = json.loads((ROOT / "dashboard" / "data" / "nse_dashboard_data.json").read_text()).get("pnl") or []
        with contextlib.redirect_stdout(__import__("io").StringIO()):
            return nse.build_outputs(rows, pnl, [], {})["enriched"]

    def test_no_change_is_exactly_zero(self):
        rows = [nse_row(d) for d in self.JAN]
        got = fr.projection_delta("NSE", rows, nse.standard_turnover, "2027-01-16", "2027-03-31")
        self.assertEqual(got["per_product"], {"fut": 0.0, "opt": 0.0, "cash": 0.0})
        self.assertEqual((got["per_day"], got["changes"]), (0.0, []))
        p = self._build(rows)["pnl_predictor"]
        self.assertEqual(p["rest_fee_ratio"], {"fut": 1.0, "opt": 1.0, "cash": 1.0})
        self.assertEqual((p["rest_fee_delta_per_day"], p["next_fee_delta_per_day"], p["fee_changes"]), (0.0, 0.0, []))
        self.assertEqual(p["segments_rev_extrapolated"], round(p["daily_avg_rev"] * p["expected_trading_days"], 2))

    def test_bse_quarter_projected_past_1_jan_2027(self):
        # Q3 FY 2027's pace run over Q4's sessions: options × 3,550 / 3,250, cash × 300 / 375
        rows = [{"date": d, "futures_turnover": 1000.0, "options_premium_turnover": 60000.0,
                 "cash_traded_value": 7000.0} for d in ("2026-12-28", "2026-12-29", "2026-12-30")]
        got = fr.projection_delta("BSE", rows, bse.standard_turnover, "2027-01-01", "2027-03-31")["per_product"]
        self.assertAlmostEqual(got["opt"], 60000 * (fr.fraction(3550) - fr.fraction(3250)), places=9)
        self.assertAlmostEqual(got["cash"], 7000 * (fr.fraction(300) - fr.fraction(375)), places=9)
        self.assertEqual(got["fut"], 0.0)
        # inside Q3 nothing changes, so the BSE predictor is untouched before 1 Jan
        self.assertEqual(fr.projection_delta("BSE", rows, bse.standard_turnover, "2026-12-31", "2026-12-31")["per_day"], 0.0)

    def test_rows_already_at_the_new_fee_are_not_restated_again(self):
        # half the sessions so far before a change, half after: only the old half moves
        with future_nse_rule("2027-01-08"):
            rows = [nse_row(d) for d in self.JAN]
            got = fr.projection_delta("NSE", rows, nse.standard_turnover, "2027-01-18", "2027-01-29")
            old = sum(d < "2027-01-08" for d in self.JAN)
            prem = rows[0]["io_premium"] + rows[0]["so_premium"]
            want = old / len(rows) * prem * (fr.fraction(3600) - fr.fraction(3553))
            self.assertAlmostEqual(got["per_product"]["opt"], want, places=9)
            self.assertEqual([c["effective_from"] for c in got["changes"]], ["2027-01-08"])

    def test_nse_change_mid_quarter_restates_only_the_sessions_from_its_date(self):
        with future_nse_rule("2027-02-01"):
            rows = [nse_row(d) for d in self.JAN]            # all charged at 3,553
            enr = self._build(rows)
        p = enr["pnl_predictor"]
        n, days = p["trading_days_so_far"], p["expected_trading_days"]
        prem = rows[0]["io_premium"] + rows[0]["so_premium"]
        step = prem * (fr.fraction(3600) - fr.fraction(3553))         # ₹ Cr a session at 3,600
        left = __import__("trading_calendar").open_weekdays("nse", "2027-01-16", "2027-03-31")
        share = sum(d >= "2027-02-01" for d in left) / len(left)
        self.assertAlmostEqual(p["segments_rev_extrapolated"],
                               p["daily_avg_rev"] * days + (days - n) * share * step, delta=0.006)
        opt_adr = rows[0]["opt_rev"]
        self.assertAlmostEqual(p["rest_fee_ratio"]["opt"], 1 + share * step / opt_adr, places=5)
        self.assertEqual((p["rest_fee_ratio"]["fut"], p["rest_fee_ratio"]["cash"]), (1.0, 1.0))
        self.assertEqual([(c["product"], c["effective_from"], c["to_rate"]) for c in p["fee_changes"]],
                         [("opt", "2027-02-01", 3600)])
        # Q1 FY 2028 lies wholly after the change: every session at 3,600
        self.assertAlmostEqual(p["next_fee_delta_per_day"], step, places=4)
        nq = enr["pnl_predicted_quarters"]["Q1 FY 2028"]
        self.assertAlmostEqual(nq["segments_rev"], (p["daily_avg_rev"] + p["next_fee_delta_per_day"]) * nq["trading_days"],
                               delta=0.006)
        # the current quarter's forecast row carries the restated revenue
        cur = enr["pnl_predicted_quarters"]["Q4 FY 2027"]
        self.assertAlmostEqual(cur["segments_rev"], p["segments_rev_extrapolated"], delta=0.006)

    def test_bse_predictor_restates_a_change_inside_its_quarter(self):
        def bse_row(d):
            dt = datetime.strptime(d, "%Y-%m-%d")
            return {"date": d, "day": dt.strftime("%A"), "fy_quarter": nse.date_to_fy_quarter(dt),
                    "fy_month": nse.date_to_fy_month(dt), "fy": nse.date_to_fy(dt),
                    "futures_turnover": 0.0, "options_premium_turnover": 60000.0, "cash_traded_value": 7000.0,
                    "opt_rev": round(60000 * fr.pricing_rate("BSE", "opt", d), 4),
                    "cash_rev": round(7000 * fr.pricing_rate("BSE", "cash", d), 4), "fut_rev": 0.0}

        def patch(rules):   # BSE options 3,550 → 3,700 from 1 Mar 2027
            out = []
            for r in rules:
                if r["exchange"] == "BSE" and r["product"] == "opt" and r["effective_to"] is None:
                    out += [dict(r, effective_to="2027-02-28"), dict(r, effective_from="2027-03-01", rate_per_cr_per_side=3700)]
                else:
                    out.append(r)
            return out
        with mock.patch.object(fr, "STATUTORY_RULES", patch(fr.STATUTORY_RULES)), mock.patch.object(fr, "RULES", patch(fr.RULES)):
            rows = [bse_row(d) for d in self.JAN]
            for r in rows:
                r["total_rev"] = r["opt_rev"] + r["cash_rev"]
            q = [{"quarter": "Q4 FY 2027", "days": len(rows), "total_rev": sum(r["total_rev"] for r in rows),
                  "opt_rev": sum(r["opt_rev"] for r in rows), "fut_rev": 0.0, "cash_rev": sum(r["cash_rev"] for r in rows)}]
            p = bse.compute_enriched(rows, q)["pnl_predictor"]
        left = __import__("trading_calendar").open_weekdays("bse", "2027-01-16", "2027-03-31")
        share = sum(d >= "2027-03-01" for d in left) / len(left)
        step = 60000 * (fr.fraction(3700) - fr.fraction(3550))
        n, days = p["trading_days_so_far"], p["expected_trading_days"]
        self.assertAlmostEqual(p["transaction_rev_extrapolated"],
                               q[0]["total_rev"] / n * days + (days - n) * share * step, delta=0.006)
        self.assertIsNone(p["next_fee_delta_per_day"])
        self.assertEqual(p["rest_fee_ratio"]["cash"], 1.0)


@__import__("unittest").skipUnless(NODE, "node not installed")
class PredictorFeeRestateJs(unittest.TestCase):
    """The Revenue Predictor applies the pipeline's rest_fee_ratio to its pace for the sessions left."""

    NAMES = ["FEE_PRODUCT_NAMES", "fmtNum", "MONTHS_SHORT", "fmtLongDate", "feeChangeText", "predictorFeeRestate", "predictorFeeNote"]

    def test_ratio_scales_each_segment_and_absent_ratio_changes_nothing(self):
        from helpers import js_eval
        got = js_eval(self.NAMES, "[predictorFeeRestate({opt: 50, fut: 4, cash: 6}, {opt: 1.1, fut: 1, cash: 0.8}),"
                                  " predictorFeeRestate({opt: 50, fut: 4}, undefined), predictorFeeRestate({opt: 50}, {opt: null})]")
        self.assertAlmostEqual(got[0]["opt"], 55, places=9)
        self.assertAlmostEqual(got[0]["cash"], 4.8, places=9)
        self.assertEqual(got[0]["fut"], 4)
        self.assertEqual(got[1], {"opt": 50, "fut": 4})
        self.assertEqual(got[2], {"opt": 50})

    def test_note_names_the_change(self):
        from helpers import js_eval
        ch = [{"product": "opt", "effective_from": "2027-02-01", "from_rate": 3553, "to_rate": 3600}]
        note, none = js_eval(self.NAMES, "[predictorFeeNote({fee_changes: DATA.ch}), predictorFeeNote({})]", {"ch": ch})
        self.assertIn("Sessions from 1 Feb 2027", note)
        self.assertIn("₹3,553 → ₹3,600", note)
        self.assertEqual(none, "")


class TakeRatesCheck(unittest.TestCase):
    JS = (ROOT / "dashboard" / "api" / "revenue.js").read_text()

    def test_revenue_js_tables_match_the_register(self):
        self.assertEqual(ctr.rate_table(self.JS, "nse"),
                         [(None, {"fut": 0.00183, "opt": 0.03553, "cash": 0.00307})])
        self.assertEqual(ctr.rate_table(self.JS, "bse"),
                         [(None, {"fut": 0.0, "opt": 0.0325, "cash": 0.00375}),
                          ("2027-01-01", {"fut": 0.0, "opt": 0.0355, "cash": 0.003})])
        self.assertEqual(ctr.check_rate_table(self.JS, "nse"), [])
        self.assertEqual(ctr.check_rate_table(self.JS, "bse"), [])

    def test_fails_without_the_1_jan_entry_or_on_a_wrong_rate(self):
        one = self.JS.replace("    { from: '2027-01-01', fut: 0,       opt: 0.03550, cash: 0.00300 },\n", "")
        self.assertNotEqual(one, self.JS)
        self.assertTrue(any("change dates" in b for b in ctr.check_rate_table(one, "bse")))
        wrong = self.JS.replace("opt: 0.03550", "opt: 0.03250")
        self.assertTrue(any("opt on 2027-01-01" in b for b in ctr.check_rate_table(wrong, "bse")))
        early = self.JS.replace("from: '2027-01-01'", "from: '2026-12-01'")
        self.assertTrue(ctr.check_rate_table(early, "bse"))
        nse_wrong = self.JS.replace("opt: 0.03553", "opt: 0.03503")
        self.assertTrue(any("RATES.nse opt" in b for b in ctr.check_rate_table(nse_wrong, "nse")))

    def test_a_new_nse_rule_needs_its_entry_in_revenue_js(self):
        with future_nse_rule():
            self.assertTrue(any("change dates" in b for b in ctr.check_rate_table(self.JS, "nse")))


@unittest.skipUnless(NODE, "node not installed")
class RevenueApi(unittest.TestCase):
    def test_rates_by_trade_date(self):
        js = (f"const {{ ratesFor }} = require({json.dumps(str(ROOT / 'dashboard/api/revenue.js'))});"
              "process.stdout.write(JSON.stringify([ratesFor('bse', '2026-12-31'), ratesFor('bse', '2027-01-01'),"
              " ratesFor('nse', '2024-06-03'), ratesFor('nse', '2027-01-01')]));")
        out = subprocess.run([NODE, "-e", js], capture_output=True, text=True, check=True)
        for (ex, d), got in zip((("BSE", "2026-12-31"), ("BSE", "2027-01-01"), ("NSE", "2024-06-03"),
                                 ("NSE", "2027-01-01")), json.loads(out.stdout)):
            for p in fr.PRODUCTS:
                self.assertAlmostEqual(got[p], fr.pricing_rate(ex, p, d), msg=(ex, d, p))


if __name__ == "__main__":
    unittest.main()
