"""ADR Drivers tab (dashboard/js/29-adr-bridge.js): periods, the VIX fit and the exact split by driver."""
import math
import unittest
from datetime import date, timedelta

from helpers import NODE, js_eval

JS = ["cpWeekStart", "ADRD_EXCHANGES", "ADRD_FIT_FROM", "adrdNum", "adrdLogMean", "rxDate",
      "ADRB_GRAINS", "ADRB_COMPARE", "ADRB_MONTHS", "adrbDay", "adrbAddMonths", "adrbAddDays", "adrbKey", "adrbEnd",
      "adrbCompareKey", "adrbLabel", "adrbPeriods", "adrbFit", "adrbBridge", "adrbModel", "adrbPicked"]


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

    def test_fit_recovers_the_premium_elasticity(self):
        vix = lambda i: 12 + (i // 5) % 7
        r = nse_rows(date(2025, 2, 3), date(2025, 7, 4), vix=vix, ppc=lambda i, v: 1e-5 * v ** 0.8)
        f = js_eval(JS, "adrbFit(adrbPeriods(DATA, 'nse', Object.fromEntries(DATA.map(r => [r.date, r.vix])), 'week'))", r)
        self.assertAlmostEqual(f["beta"], 0.8, places=9)
        self.assertAlmostEqual(f["r"], 1, places=9)

    def test_drivers_add_up_exactly_and_vix_explains_a_pure_vix_move(self):
        # Oct: VIX 12; Nov: VIX 18, 20 % more contracts, premium per contract exactly VIX^0.8
        def vix(i):
            return 12.0 if i < 22 else 18.0
        r = nse_rows(date(2025, 2, 3), date(2026, 11, 30), vix=lambda i: 12 + (i // 5) % 7, ppc=lambda i, v: 1e-5 * v ** 0.8)
        oct_ = nse_rows(date(2026, 10, 1), date(2026, 11, 30), vix=vix, oc=lambda i: 1.5e8 if i < 22 else 1.8e8,
                        ppc=lambda i, v: 1e-5 * v ** 0.8, fut=4.0, cash=7.0)
        r = [x for x in r if x["date"] < "2026-10-01"] + oct_
        b = js_eval(JS, """(() => { const m = adrbModel({ nse: DATA }, 'nse', 'month', 'prev');
          return m.rows.find(x => x.p.key === '2026-11-01').b; })()""", r)
        parts = b["contracts"] + b["vix"] + b["other"] + b["fut"] + b["cash"]
        self.assertAlmostEqual(parts, b["total"], places=9)
        L = (b["p1"]["opt"] - b["p0"]["opt"]) / math.log(b["p1"]["opt"] / b["p0"]["opt"])
        self.assertAlmostEqual(b["contracts"], L * math.log(1.2), places=9)
        # β is fitted on weekly ratios of sums, so it lands within a hair of 0.8
        self.assertAlmostEqual(b["vix"], L * 0.8 * math.log(18 / 12), delta=1e-3)
        self.assertAlmostEqual(b["other"], 0, delta=1e-3)
        self.assertAlmostEqual(b["fut"], 0)
        self.assertAlmostEqual(b["cash"], 0)

    def test_without_vix_the_per_contract_change_is_all_other(self):
        r = nse_rows(date(2026, 9, 1), date(2026, 10, 30), ppc=lambda i, v: 3e-4 if i < 22 else 3.6e-4)
        b = js_eval(JS, "(() => { const ps = adrbPeriods(DATA, 'nse', {}, 'month'); return adrbBridge(ps[0], ps[1], 0.8); })()", r)
        self.assertIsNone(b["vix"])
        self.assertAlmostEqual(b["other"], b["premium"])
        self.assertAlmostEqual(b["contracts"] + b["other"] + b["fut"] + b["cash"], b["total"], places=9)

    def test_rows_newest_first_need_a_compared_period_and_pick_falls_back(self):
        r = nse_rows(date(2026, 7, 1), date(2026, 11, 30))
        got = js_eval(JS, """(() => { const m = adrbModel({ nse: DATA }, 'nse', 'month', 'prev');
          return [m.rows.map(x => x.p.key), adrbPicked(m, '2026-09-01').p.key, adrbPicked(m, '2026-07-01').p.key,
                  adrbModel({ nse: DATA }, 'nse', 'month', 'yoy').rows.length]; })()""", r)
        self.assertEqual(got[0], ["2026-11-01", "2026-10-01", "2026-09-01", "2026-08-01"])
        self.assertEqual(got[1:], ["2026-09-01", "2026-11-01", 0])


if __name__ == "__main__":
    unittest.main()
