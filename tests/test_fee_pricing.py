"""Standard rates: every day before 1 Jan 2027 at the fee rules of 31 Dec 2026,
every day from then at the rules in force that day (fee_register.pricing_rule).
BSE's options (₹3,250 → ₹3,550) and cash (₹375 → ₹300) rates change on
1 Jan 2027; these tests pin that the new rates apply from that date and
nowhere before it, in the register, the BSE pipeline (the live poller: test_live_pollers.py),
/api/revenue and the published-file check."""
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from helpers import NODE, ROOT   # also puts scripts/ on sys.path

import bse_pipeline as bse
import check_fee_pricing as cfp
import check_take_rates as ctr
import fee_register as fr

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


class TakeRatesCheck(unittest.TestCase):
    JS = (ROOT / "dashboard" / "api" / "revenue.js").read_text()

    def test_revenue_js_table_matches_the_register(self):
        self.assertEqual(ctr.bse_table(self.JS), [(None, 0.0325, 0.00375), ("2027-01-01", 0.0355, 0.003)])
        self.assertEqual(ctr.check_bse_table(self.JS), [])

    def test_fails_without_the_1_jan_entry_or_on_a_wrong_rate(self):
        one = "const BSE_RATES = [\n  { from: null, opt: 0.03250, cash: 0.00375 },\n];"
        self.assertTrue(any("change dates" in b for b in ctr.check_bse_table(one)))
        wrong = self.JS.replace("opt: 0.03550", "opt: 0.03250")
        self.assertTrue(any("opt on 2027-01-01" in b for b in ctr.check_bse_table(wrong)))
        early = self.JS.replace("from: '2027-01-01'", "from: '2026-12-01'")
        self.assertTrue(ctr.check_bse_table(early))


@unittest.skipUnless(NODE, "node not installed")
class RevenueApi(unittest.TestCase):
    def test_bse_rates_by_trade_date(self):
        js = (f"const {{ bseRates }} = require({json.dumps(str(ROOT / 'dashboard/api/revenue.js'))});"
              "process.stdout.write(JSON.stringify([bseRates('2026-12-31'), bseRates('2027-01-01')]));")
        out = subprocess.run([NODE, "-e", js], capture_output=True, text=True, check=True)
        dec, jan = json.loads(out.stdout)
        self.assertAlmostEqual(dec["opt"], fr.pricing_rate("BSE", "opt", "2026-12-31"))
        self.assertAlmostEqual(dec["cash"], fr.pricing_rate("BSE", "cash", "2026-12-31"))
        self.assertAlmostEqual(jan["opt"], fr.pricing_rate("BSE", "opt", "2027-01-01"))
        self.assertAlmostEqual(jan["cash"], fr.pricing_rate("BSE", "cash", "2027-01-01"))


if __name__ == "__main__":
    unittest.main()
