"""ADR Drivers tab (dashboard/js/29-adr-bridge.js): periods, India VIX beside them and the exact split by driver."""
import math
import unittest
from datetime import date, timedelta

from helpers import NODE, js_eval

JS = ["cpWeekStart", "ADRD_EXCHANGES", "adrdNum", "adrdLogMean", "rxDate",
      "ADRB_GRAINS", "ADRB_COMPARE", "ADRB_MONTHS", "adrbDay", "adrbAddMonths", "adrbAddDays", "adrbKey", "adrbEnd",
      "adrbCompareKey", "adrbLabel", "adrbPeriods", "adrbOptRate", "adrbBridge", "adrbModel", "adrbPicked"]


def weekdays(start, end):
    d = start
    while d <= end:
        if d.weekday() < 5:
            yield d
        d += timedelta(days=1)


def nse_rows(start, end, vix=lambda i: 15.0, oc=lambda i: 1.5e8, ppc=lambda i, v: 3.5e-4, fut=4.0, cash=7.0, rate=3553e-7 * 2):
    """NSE-shaped rows: options revenue = option contracts × premium per contract (₹ Cr) × rate."""
    out = []
    for i, d in enumerate(weekdays(start, end)):
        v, c = vix(i), oc(i)
        prem = c * ppc(i, v)
        opt = prem * rate
        out.append({"date": d.isoformat(), "vix": v, "io_contracts": c * 0.9, "so_contracts": c * 0.1,
                    "io_premium": prem * 0.8, "so_premium": prem * 0.2, "opt_rev": opt, "fut_rev": fut,
                    "cash_rev": cash, "total_rev": opt + fut + cash})
    return out


@unittest.skipUnless(NODE, "node not installed")
class AdrBridge(unittest.TestCase):
    def test_period_keys_labels_and_comparisons(self):
        got = js_eval(JS, """[
          adrbKey('2026-12-10', 'week'), adrbKey('2026-12-10', 'month'), adrbKey('2026-12-10', 'quarter'),
          adrbKey('2027-02-15', 'quarter'), adrbKey('2026-05-31', 'quarter'),
          adrbLabel('2026-10-01', 'quarter'), adrbLabel('2027-01-01', 'quarter'), adrbLabel('2026-04-01', 'quarter'),
          adrbLabel('2026-11-01', 'month'), adrbLabel('2026-12-07', 'week'),
          adrbCompareKey('2026-12-07', 'week', 'prev'), adrbCompareKey('2026-12-07', 'week', 'yoy'),
          adrbCompareKey('2026-01-01', 'month', 'prev'), adrbCompareKey('2026-10-01', 'quarter', 'prev'),
          adrbCompareKey('2026-10-01', 'quarter', 'yoy'), adrbEnd('2026-10-01', 'quarter'), adrbEnd('2026-02-01', 'month')]""")
        self.assertEqual(got, ["2026-12-07", "2026-12-01", "2026-10-01", "2027-01-01", "2026-04-01",
                               "Q3 FY 2027", "Q4 FY 2027", "Q1 FY 2027", "Nov 2026", "w/c 7 Dec 2026",
                               "2026-11-30", "2025-12-08", "2025-12-01", "2026-07-01", "2025-10-01",
                               "2026-12-31", "2026-02-28"])

    def test_periods_average_and_mark_the_one_still_trading(self):
        r = nse_rows(date(2026, 10, 1), date(2026, 11, 18))
        ps = js_eval(JS, "adrbPeriods(DATA, 'nse', Object.fromEntries(DATA.map(r => [r.date, r.vix])), 'month')", r)
        self.assertEqual([(p["key"], p["partial"]) for p in ps], [("2026-10-01", False), ("2026-11-01", True)])
        p = ps[0]
        self.assertEqual(p["sessions"], 22)
        self.assertAlmostEqual(p["oc"], 1.5e8)
        self.assertAlmostEqual(p["ppc"], 3.5e-4)
        self.assertAlmostEqual(p["fut"], 4.0)
        self.assertAlmostEqual(p["cash"], 7.0)
        self.assertAlmostEqual(p["adr"], p["opt"] + p["fut"] + p["cash"])

    def test_a_day_missing_a_figure_is_left_out_and_counted(self):
        r = nse_rows(date(2026, 10, 1), date(2026, 10, 31))
        r[3]["so_premium"] = None
        p = js_eval(JS, "adrbPeriods(DATA, 'nse', {}, 'month')[0]", r)
        self.assertEqual((p["sessions"], p["skipped"]), (21, 1))
        self.assertIsNone(p["vix"])

    def test_bse_reads_its_one_contract_count_and_premium(self):
        r = [{"date": "2026-12-01", "total_contracts": 1e8, "options_premium_turnover": 40000.0, "opt_rev": 26.0,
              "fut_rev": 0.0, "cash_rev": 0.8, "total_rev": 26.8}]
        d = js_eval(JS, "adrbDay(DATA[0], 'bse')", r)
        self.assertEqual((d["oc"], d["prem"], d["fut"]), (1e8, 40000.0, 0.0))
        self.assertAlmostEqual(d["cash"], 0.8)

    def test_vix_closes_of_a_period(self):
        vix = lambda i: [14.0, 18.0, 12.0, 15.0][i % 4]
        r = nse_rows(date(2026, 10, 5), date(2026, 10, 8), vix=vix)
        p = js_eval(JS, "adrbPeriods(DATA, 'nse', Object.fromEntries(DATA.map(r => [r.date, r.vix])), 'week')[0]", r)
        self.assertEqual((p["vixEnd"], p["vixHi"], p["vixLo"]), (15.0, 18.0, 12.0))
        self.assertAlmostEqual(p["vix"], 14.75)

    def test_contracts_and_premium_add_up_exactly(self):
        # Sep → Oct: 20 % more option contracts, 30 % more premium per contract, futures +1, cash −0.5
        r = nse_rows(date(2026, 9, 1), date(2026, 9, 30)) + nse_rows(
            date(2026, 10, 1), date(2026, 10, 30), oc=lambda i: 1.8e8, ppc=lambda i, v: 3.5e-4 * 1.3, fut=5.0, cash=6.5)
        b = js_eval(JS, """(() => { const m = adrbModel({ nse: DATA }, 'nse', 'month', 'prev');
          return m.rows[0].b; })()""", r)
        self.assertAlmostEqual(b["contracts"] + b["premium"] + b["fut"] + b["cash"], b["total"], places=9)
        L = (b["p1"]["opt"] - b["p0"]["opt"]) / math.log(b["p1"]["opt"] / b["p0"]["opt"])
        self.assertAlmostEqual(b["contracts"], L * math.log(1.2), places=9)
        self.assertAlmostEqual(b["premium"], L * math.log(1.3), places=9)
        self.assertAlmostEqual(b["fut"], 1.0)
        self.assertAlmostEqual(b["cash"], -0.5)
        self.assertNotIn("vix", b)

    def test_bse_without_vix_still_splits(self):
        rows = [{"date": d, "total_contracts": c, "options_premium_turnover": pr, "opt_rev": pr * 3250e-7 * 2,
                 "fut_rev": 0.0, "cash_rev": 0.8, "total_rev": pr * 3250e-7 * 2 + 0.8}
                for d, c, pr in [("2026-11-02", 1e8, 30000.0), ("2026-12-01", 1.2e8, 45000.0)]]
        b = js_eval(JS, "adrbModel({ bse: DATA }, 'bse', 'month', 'prev').rows[0].b", rows)
        self.assertIsNone(b["p1"]["vix"])
        self.assertAlmostEqual(b["contracts"] + b["premium"] + b["fut"] + b["cash"], b["total"], places=9)

    def test_fee_change_is_its_own_driver(self):
        # BSE options rate 3,250 → 3,550 on 1 Jan 2027: Dec → Jan with the same contracts and
        # premium puts the whole options change in the fee driver, none in premium per contract
        def rows(d, rate, c=1e8, pr=40000.0):
            return {"date": d, "total_contracts": c, "options_premium_turnover": pr, "opt_rev": pr * rate * 2e-7,
                    "fut_rev": 0.0, "cash_rev": 0.8, "total_rev": pr * rate * 2e-7 + 0.8}
        r = [rows("2026-11-02", 3250, 0.9e8, 36000.0), rows("2026-12-01", 3250), rows("2027-01-01", 3550)]
        got = js_eval(JS, "adrbModel({ bse: DATA }, 'bse', 'month', 'prev').rows.map(x => x.b)", r)
        jan, dec = got
        self.assertAlmostEqual(jan["fees"], jan["opt"], places=9)
        self.assertAlmostEqual(jan["fees"] / jan["p0"]["opt"], 3550 / 3250 - 1, places=9)   # +9.2 %
        self.assertAlmostEqual(jan["contracts"], 0, places=9)
        self.assertAlmostEqual(jan["premium"], 0, places=9)
        self.assertAlmostEqual(jan["rate0"] / 2e-7, 3250, places=6)
        self.assertAlmostEqual(jan["rate1"] / 2e-7, 3550, places=6)
        self.assertAlmostEqual(jan["contracts"] + jan["premium"] + jan["fees"] + jan["fut"] + jan["cash"],
                               jan["total"], places=9)
        self.assertEqual(dec["fees"], 0)            # Nov → Dec: no fee change
        self.assertAlmostEqual(dec["contracts"] + dec["premium"] + dec["fut"] + dec["cash"], dec["total"], places=9)

    def test_rows_newest_first_need_a_compared_period_and_pick_falls_back(self):
        r = nse_rows(date(2026, 7, 1), date(2026, 11, 30))
        got = js_eval(JS, """(() => { const m = adrbModel({ nse: DATA }, 'nse', 'month', 'prev');
          return [m.rows.map(x => x.p.key), adrbPicked(m, '2026-09-01').p.key, adrbPicked(m, '2026-07-01').p.key,
                  adrbModel({ nse: DATA }, 'nse', 'month', 'yoy').rows.length]; })()""", r)
        self.assertEqual(got[0], ["2026-11-01", "2026-10-01", "2026-09-01", "2026-08-01"])
        self.assertEqual(got[1:], ["2026-09-01", "2026-11-01", 0])


if __name__ == "__main__":
    unittest.main()
