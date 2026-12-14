"""Traded Volume tab (dashboard/js/23-traded-volume.js), run in Node.

The tab sums what the pipelines already store (daily_all's cash and F&O fields)
and data/cash_delivery.json (scripts/cash_delivery.py). These tests pin its
rules: delivery % is Σ delivered ÷ Σ traded over a period, never a mean of daily
percentages; a figure not published is null, never 0 (BSE's held-back cash day
and its pre-launch F&O zeros count as missing); NSE + BSE is the dates both
have, summed where both have the figure."""

import json
import re
import subprocess
import unittest

from helpers import DASHBOARD, NODE, js_source

TV_JS = ["contractsNum", "FY_MONTH_ORDER", "monthSortKey", "TV_MA", "TV_SHARE_KEYS", "TV_SUM_FIELDS",
         "tvPos", "tvSum", "tvDeliveryMap", "tvExchangeDays", "tvDays", "tvTotals", "tvRolling",
         "tvShareByMonth", "tvMonthShort", "tvCsv"]

FIELDS = ["date", "qty", "deliv_qty", "value_cr", "deliv_value_cr", "cov"]


def run(expr, data=None):
    """Evaluate `expr` with the tab's pure helpers defined (RX stubbed: only colours)."""
    code = "\n".join(js_source(n) for n in TV_JS)
    script = (f"const RX = new Proxy({{}}, {{ get: () => '#000' }});\nconst DATA = {json.dumps(data)};\n"
              f"{code}\nprocess.stdout.write(JSON.stringify(({expr})));")
    out = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True)
    if out.returncode:
        raise RuntimeError(out.stderr)
    return json.loads(out.stdout)


def nse_row(date, month="FY 2027 December", value=100.0, qty=1_000, trades=50, io=10, so=2, if_=1, sf=1):
    return {"date": date, "fy": "FY 2027", "fy_quarter": "Q3 FY 2027", "fy_month": month,
            "cash_traded_value": value, "cash_quantity": qty, "cash_trades": trades,
            "io_contracts": io, "so_contracts": so, "if_contracts": if_, "sf_contracts": sf,
            "io_notional": 500.0, "so_notional": 50.0, "if_turnover": 20.0, "sf_turnover": 10.0,
            "io_premium": 5.0, "so_premium": 1.0}


def bse_row(date, month="FY 2027 December", value=10.0, qty=100, trades=5, contracts=8, fut=0.0):
    return {"date": date, "fy": "FY 2027", "fy_quarter": "Q3 FY 2027", "fy_month": month,
            "cash_traded_value": value, "cash_quantity": qty, "cash_trades": trades,
            "total_contracts": contracts, "futures_turnover": fut,
            "options_notional_turnover": 300.0, "options_premium_turnover": 3.0}


@unittest.skipUnless(NODE, "needs node")
class Days(unittest.TestCase):
    def test_delivery_joins_on_date_and_skips_rows_without_traded_figures(self):
        file = {"fields": FIELDS,
                "nse": [["2026-12-10", 900, 360, 95.0, 42.0, 0.99], ["2026-12-11", 0, 0, 0, 0, 0]]}
        days = run("tvDays(DATA.n, [], DATA.f, 'nse')",
                   {"n": [nse_row("2026-12-11"), nse_row("2026-12-10")], "f": file})
        self.assertEqual([d["date"] for d in days], ["2026-12-10", "2026-12-11"])   # sorted
        self.assertEqual((days[0]["dQty"], days[0]["dQtyBase"], days[0]["dVal"], days[0]["dValBase"]),
                         (360, 900, 42.0, 95.0))
        self.assertIsNone(days[1]["dQty"])        # a zero-volume delivery row is no figure
        self.assertEqual(days[0]["shares"], 1_000)   # traded volume stays daily_all's (all series)

    def test_unpublished_is_null_never_zero(self):
        n = nse_row("2026-12-10", value=None, trades=None)
        b = bse_row("2026-12-10", value=0, qty=0, trades=0, contracts=0)   # BSE holds a day back as 0
        b["options_notional_turnover"] = b["options_premium_turnover"] = 0
        days = run("[tvDays(DATA.n, [], null, 'nse')[0], tvDays([], DATA.b, null, 'bse')[0]]",
                   {"n": [n], "b": [b]})
        nse, bse = days
        self.assertIsNone(nse["value"])
        self.assertIsNone(nse["trades"])
        self.assertEqual(nse["shares"], 1_000)
        self.assertIsNone(nse["dQty"])            # no delivery file: no figure, not 0
        for k in ("value", "shares", "trades", "contracts", "optNotional", "futTurnover", "premium"):
            self.assertIsNone(bse[k], k)

    def test_nse_contracts_need_all_four_counts(self):
        n = nse_row("2026-12-10")
        n["sf_contracts"] = None
        z = nse_row("2026-12-11", io=0, so=0, if_=0, sf=0)
        days = run("tvDays(DATA.n, [], null, 'nse')", {"n": [n, z, nse_row("2026-12-12")]})
        self.assertEqual([(d["opt"], d["fut"], d["contracts"]) for d in days],
                         [(None, None, None), (None, None, None), (12, 2, 14)])

    def test_bse_futures_turnover_is_zero_only_on_a_day_with_contracts(self):
        b = bse_row("2026-12-10", fut=None)
        days = run("tvDays([], DATA.b, null, 'bse')", {"b": [b, bse_row("2026-12-11", contracts=0)]})
        self.assertEqual(days[0]["futTurnover"], 0)
        self.assertIsNone(days[1]["futTurnover"])
        self.assertIsNone(days[0]["opt"])          # BSE publishes one F&O count

    def test_both_is_common_dates_summed_where_both_have_the_figure(self):
        file = {"fields": FIELDS,
                "nse": [["2026-12-10", 900, 360, 95.0, 42.0, 0.99], ["2026-12-11", 900, 300, 95.0, 40.0, 0.99]],
                "bse": [["2026-12-10", 100, 60, 10.0, 6.5, 1]]}
        n = [nse_row("2026-12-09"), nse_row("2026-12-10"), nse_row("2026-12-11")]
        b = [bse_row("2026-12-10"), bse_row("2026-12-11", value=0), bse_row("2026-12-12")]
        days = run("tvDays(DATA.n, DATA.b, DATA.f, 'both')", {"n": n, "b": b, "f": file})
        self.assertEqual([d["date"] for d in days], ["2026-12-10", "2026-12-11"])
        d10, d11 = days
        self.assertEqual((d10["value"], d10["shares"], d10["trades"]), (110.0, 1_100, 55))
        self.assertEqual((d10["dQty"], d10["dQtyBase"], d10["dVal"]), (420, 1_000, 48.5))
        self.assertEqual((d10["opt"], d10["fut"], d10["contracts"]), (20, 2, 22))   # NSE opt + BSE's count
        self.assertEqual((d10["nse"]["value"], d10["bse"]["value"]), (100.0, 10.0))
        self.assertIsNone(d11["value"])            # BSE's held-back 0 → no NSE + BSE figure
        self.assertIsNone(d11["dQty"])             # BSE has no delivery that day
        self.assertEqual(d11["shares"], 1_100)


@unittest.skipUnless(NODE, "needs node")
class Totals(unittest.TestCase):
    def test_delivery_pct_is_sum_over_sum_not_a_mean_of_days(self):
        rows = [{"date": "2026-12-10", "value": 100, "shares": 1000, "trades": 10,
                 "dQty": 900, "dQtyBase": 1000, "dVal": 90, "dValBase": 100},
                {"date": "2026-12-11", "value": 300, "shares": 9000, "trades": 30,
                 "dQty": 900, "dQtyBase": 9000, "dVal": 30, "dValBase": 300},
                {"date": "2026-12-12", "value": 200, "shares": 2000, "trades": None,
                 "dQty": None, "dQtyBase": None, "dVal": None, "dValBase": None}]
        t = run("tvTotals(DATA)", rows)
        self.assertAlmostEqual(t["dPctQty"], 1800 / 10000)   # mean of daily % would be 0.5
        self.assertAlmostEqual(t["dPctVal"], 120 / 400)
        self.assertEqual(t["dDays"], 2)
        self.assertEqual((t["days"], t["from"], t["to"]), (3, "2026-12-10", "2026-12-12"))
        self.assertAlmostEqual(t["shares"], 4000)            # per session, over the days with it
        self.assertAlmostEqual(t["trades"], 20)
        self.assertAlmostEqual(t["dQty"], 900)
        self.assertAlmostEqual(t["tradeSize"], 400 / 40 * 1e7)   # Σ value ÷ Σ trades on days with both, in ₹
        self.assertEqual(t["ratio"], t["shares"])

    def test_headline_and_empty(self):
        t = run("[tvTotals(DATA, 'contracts'), tvTotals([])]", [{"date": "2026-12-10", "contracts": 7}])
        self.assertEqual(t[0]["ratio"], 7)
        self.assertEqual(t[1]["days"], 0)
        self.assertIsNone(t[1]["dPctQty"])
        self.assertIsNone(t[1]["shares"])


@unittest.skipUnless(NODE, "needs node")
class Rolling(unittest.TestCase):
    def test_sum_over_sum_needs_three_quarters_of_the_window(self):
        days = [{"n": i + 1, "d": 10} for i in range(8)]
        days[5]["n"] = None
        out = run("tvRolling(DATA, 'n', 'd', 4)", days)
        # need 3 of 4 days: day 0, 1 have fewer; day 5 has no figure itself
        self.assertEqual(out[:2], [None, None])
        self.assertAlmostEqual(out[2], (1 + 2 + 3) / 30)
        self.assertAlmostEqual(out[3], (1 + 2 + 3 + 4) / 40)
        self.assertIsNone(out[5])
        self.assertAlmostEqual(out[6], (4 + 5 + 7) / 30)

    def test_mean_without_a_denominator(self):
        out = run("tvRolling(DATA, 'n', null, 2)", [{"n": 2}, {"n": 4}, {"n": 8}])
        self.assertEqual(out, [None, 3, 6])


@unittest.skipUnless(NODE, "needs node")
class Share(unittest.TestCase):
    def test_bse_share_by_month_over_dates_both_have(self):
        n = [nse_row("2026-11-30", "FY 2027 November", value=300.0),
             nse_row("2026-12-10", value=100.0), nse_row("2026-12-11", value=100.0)]
        b = [bse_row("2026-11-30", "FY 2027 November", value=100.0),
             bse_row("2026-12-10", value=25.0), bse_row("2026-12-11", value=0)]
        out = run("tvShareByMonth(tvDays(DATA.n, DATA.b, null, 'both'))", {"n": n, "b": b})
        self.assertEqual([m["month"] for m in out], ["FY 2027 November", "FY 2027 December"])
        self.assertAlmostEqual(out[0]["value"], 0.25)
        self.assertAlmostEqual(out[1]["value"], 25 / 125)    # 11 Dec: BSE has no figure, left out
        self.assertEqual(out[1]["days"], 2)
        self.assertAlmostEqual(out[1]["contracts"], 8 / (14 + 8))
        self.assertIsNone(out[1]["dVal"])                   # no delivery file

    def test_month_short(self):
        self.assertEqual(run("['FY 2027 December', 'FY 2027 January', 'FY 2027 March', 'x', null].map(tvMonthShort)"),
                         ["Dec 2026", "Jan 2027", "Mar 2027", "x", "—"])


@unittest.skipUnless(NODE, "needs node")
class Csv(unittest.TestCase):
    def test_every_date_either_has_with_own_columns(self):
        file = {"fields": FIELDS, "nse": [["2026-12-10", 900, 360, 95.0, 42.0, 0.99]]}
        csv = run("tvCsv(DATA.n, DATA.b, DATA.f)",
                  {"n": [nse_row("2026-12-10")], "b": [bse_row("2026-12-11")], "f": file})
        lines = csv.strip().split("\n")
        head = lines[0].split(",")
        self.assertEqual(head[0], "date")
        self.assertEqual(len(head), 1 + 2 * 15)
        self.assertEqual([ln.split(",")[0] for ln in lines[1:]], ["2026-12-10", "2026-12-11"])
        row = dict(zip(head, lines[1].split(",")))
        self.assertEqual(row["nse_cash_shares"], "1000")
        self.assertEqual(row["nse_delivery_pct_volume"], "40")
        self.assertEqual(row["nse_delivery_pct_value"], "44.21")
        self.assertEqual(row["bse_cash_shares"], "")        # BSE has no row that day
        row = dict(zip(head, lines[2].split(",")))
        self.assertEqual(row["bse_fo_contracts"], "8")
        self.assertEqual(row["bse_option_contracts"], "")   # BSE publishes one count
        self.assertEqual(row["nse_cash_value_cr"], "")


class Registration(unittest.TestCase):
    def test_tab_is_registered(self):
        html = (DASHBOARD / "index.html").read_text()
        self.assertIn('<script src="./js/23-traded-volume.js"></script>', html)
        self.assertIn('id="tab-volume"', html)
        self.assertIn('id="tradedVolumeContent"', html)
        glance = (DASHBOARD / "js" / "02-banner-glance.js").read_text()
        self.assertEqual(glance.count("buildTradedVolume"), 3)   # NSE + BSE, NSE and BSE views
        core = (DASHBOARD / "js" / "00-core.js").read_text()
        self.assertEqual(len(re.findall(r"\{ id: 'volume',\s+label: 'Traded Volume',\s+icon: 'volume' \}", core)), 3)
        self.assertIn("volume:", core[core.index("const NAV_ICONS"):])


if __name__ == "__main__":
    unittest.main()
