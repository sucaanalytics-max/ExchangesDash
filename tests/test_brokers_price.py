"""Brokers → Price vs ADR (dashboard/js/31-brokers-price.js): the daily ADR series
each basis builds from the engine's sb_daily_revenue rows, run in Node."""

import datetime as dt
import json
import math
import random
import unittest

from helpers import NODE, js_eval


def row(day, seg, cr, regime="actual"):
    return {"trade_date": day, "segment": seg, "revenue_cr": cr, "regime": regime}


# Commodities start before F&O / cash (Angel One), MTF stops two days early,
# and the last F&O day is projected
DAILY = (
    [row("2024-09-30", "comm", 1.0)]
    + [row(d, s, v) for d in ("2024-10-01", "2024-10-03", "2024-10-04")
       for s, v in (("fo", 10.0), ("cash", 2.0), ("comm", 1.0), ("mtf_gross", 3.0))]
    + [row(d, s, v) for d in ("2024-10-07", "2024-10-08")
       for s, v in (("fo", 11.0), ("cash", 2.0), ("comm", 1.0))]
)
DAILY[-3]["regime"] = "projected"   # F&O on 2024-10-08


def series(daily, basis):
    return js_eval(["brkAdrSeries"], f"brkAdrSeries(DATA, '{basis}')", daily)


@unittest.skipUnless(NODE, "node not installed")
class AdrSeries(unittest.TestCase):
    def test_consolidated_needs_every_segment(self):
        s = series(DAILY, "cons")
        # Starts with F&O / cash / MTF, not with the earlier commodities; stops with MTF
        self.assertEqual([r["date"] for r in s["rows"]], ["2024-10-01", "2024-10-03", "2024-10-04"])
        self.assertEqual(s["rows"][0]["revenue_cr"], 16.0)
        self.assertEqual(s["segs"], ["fo", "cash", "comm", "mtf_gross"])

    def test_broking_runs_past_mtf_and_flags_projected_days(self):
        rows = series(DAILY, "broking")["rows"]
        self.assertEqual([r["date"] for r in rows][-2:], ["2024-10-07", "2024-10-08"])
        self.assertEqual(rows[-1]["revenue_cr"], 14.0)
        self.assertEqual([r["modelled"] for r in rows][-2:], [False, True])

    def test_commodities_count_as_zero_before_they_start(self):
        late_comm = [r for r in DAILY if not (r["segment"] == "comm" and r["trade_date"] < "2024-10-04")]
        rows = series(late_comm, "broking")["rows"]
        self.assertEqual(rows[0], {"date": "2024-10-01", "revenue_cr": 12.0, "modelled": False})
        # From its first day on, a day without commodities is incomplete and left out
        no_comm_day = [r for r in late_comm if not (r["segment"] == "comm" and r["trade_date"] == "2024-10-07")]
        self.assertNotIn("2024-10-07", [r["date"] for r in series(no_comm_day, "broking")["rows"]])

    def test_mtf_uses_net_interest_income_when_published(self):
        nii = [dict(r, segment="mtf_nii") if r["segment"] == "mtf_gross" else r for r in DAILY]
        s = series(nii, "mtf")
        self.assertEqual(s["segs"], ["mtf_nii"])
        self.assertEqual([r["revenue_cr"] for r in s["rows"]], [3.0, 3.0, 3.0])


def period(first_pair, months, frm=None, lag=0):
    """brkPriceModel with a stand-in regression whose paired series starts on `first_pair`
    (prices end 2026-10-20, so a 24-month window starts 2024-10-20)."""
    days = [f"{y}-{m:02d}-{d:02d}" for y in (2024, 2025, 2026) for m in range(1, 13) for d in (5, 20)]
    days = [d for d in days if d <= "2026-10-20"] + ["2026-10-20"]
    data = {"adr": {"rows": [{"date": d, "revenue_cr": 1.0} for d in days[:-1]]},
            "prices": [{"date": d, "price": 10.0} for d in days], "first": first_pair}
    # the stand-in records the regression start and lag it was asked for
    stub = ("globalThis.computeShareModel = (d, w, lag) => ({ asked: [d.regression_start, lag], series: d.series.filter(p => p.date >= DATA.first)"
            ".map(p => ({ date: p.date })) })")
    return js_eval(["BRK_PRICE_SLACK_DAYS", "BRK_PRICE_MIN_COVER", "brkMonthsBack", "brkPriceModel"],
                   f"({stub}, brkPriceModel(DATA.adr, DATA.prices, 45, {months}, {lag}, {json.dumps(frm)}))", data)


@unittest.skipUnless(NODE, "node not installed")
class PeriodCoverage(unittest.TestCase):
    def test_a_period_the_paired_data_cover_is_ok(self):
        r = period("2024-10-20", 24)
        self.assertEqual(r["status"], "ok")
        self.assertNotIn("partial", r)
        self.assertEqual(r["start"], "2024-10-20")

    def test_most_of_a_period_shows_from_the_first_paired_day(self):
        # ADR from Oct 2024 with a 45-day DMA: pairs from early December, about 22.5 of 24 months
        r = period("2024-12-05", 24)
        self.assertEqual(r["status"], "ok")
        self.assertEqual(r["start"], "2024-12-05")
        self.assertEqual(r["partial"]["from"], "2024-12-05")
        self.assertGreater(r["partial"]["cover"], 0.85)

    def test_too_little_of_a_period_stays_insufficient(self):
        r = period("2024-12-05", 36)          # 3 Y: about 22.5 of 36 months
        self.assertEqual(r["status"], "short")
        self.assertEqual(r["from"], "2024-12-05")

    def test_a_fit_from_date_replaces_the_period(self):
        # the exchanges' "fit from": fitted and charted from the date, with the extra lag passed on
        r = period("2024-10-20", 3, frm="2025-06-05", lag=45)
        self.assertEqual((r["status"], r["start"], r["clamped"]), ("ok", "2025-06-05", False))
        self.assertEqual(r["model"]["asked"], ["2025-06-05", 45])
        self.assertEqual(r["view"][0]["date"], "2025-06-05")

    def test_a_date_before_the_paired_data_starts_at_the_first_paired_day(self):
        r = period("2024-12-05", 3, frm="2024-10-01")
        self.assertEqual((r["status"], r["start"], r["clamped"]), ("ok", "2024-12-05", True))



def ab_view(rows, start):
    return js_eval(["shareAbSeries", "shareAbStats", "brkAbView"], f"brkAbView(DATA, '{start}')", rows)


def prow(day, price, pred, in_fit=True):
    return {"date": day, "price": price, "price_pred": pred, "in_fit": in_fit}


@unittest.skipUnless(NODE, "node not installed")
class ActualOverRegression(unittest.TestCase):
    def test_bands_come_from_in_fit_days_only(self):
        rows = [prow("2026-10-01", 90.0, 100.0), prow("2026-10-02", 110.0, 100.0),
                prow("2026-10-05", 300.0, 100.0, in_fit=False)]   # a projected-ADR day
        v = ab_view(rows, "2026-10-01")
        self.assertEqual([round(a, 2) for a in v["ab"]], [0.9, 1.1, 3.0])
        self.assertAlmostEqual(v["st"]["mean"], 1.0)
        self.assertAlmostEqual(v["st"]["sd"], 0.1)
        self.assertEqual(v["st"]["n"], 2)
        self.assertEqual(v["last"]["date"], "2026-10-05")

    def test_no_view_when_the_fair_value_is_withheld(self):
        # The gate failed: computeShareModel leaves price_pred null on every row
        rows = [prow(d, 100.0, None) for d in ("2026-10-01", "2026-10-02", "2026-10-05")]
        self.assertIsNone(ab_view(rows, "2026-10-01"))

    def test_days_without_a_positive_fitted_price_are_gaps(self):
        rows = [prow("2026-10-01", 90.0, 100.0), prow("2026-10-02", 95.0, -5.0), prow("2026-10-05", 110.0, 100.0)]
        self.assertEqual([None if a is None else round(a, 2) for a in ab_view(rows, "2026-10-01")["ab"]], [0.9, None, 1.1])


SHARE_JS = ["computeRollingMA", "SHARE_GATE", "shareOlsStats", "shareHoldout", "shareGateReasons", "shareFitFrom",
            "shareLiveMa", "computeShareModel", "shareAbSeries", "shareAbStats"]
AB_JS = SHARE_JS + ["BRK_PRICE_SLACK_DAYS", "BRK_PRICE_MIN_COVER", "brkMonthsBack", "brkPriceModel", "brkAbView", "brkAbSummary"]


def ab_fixture(related=True, n=420, projected=3, seed=7):
    """Weekday ADR rising from ~10 to ~20 Cr with noise; closes ≈ 50 × the 45-day ADR average
    (or unrelated to it), one close past the last ADR day; the last `projected` ADR days are projected."""
    rnd = random.Random(seed)
    days, d = [], dt.date(2025, 1, 1)
    while len(days) < n + 1:
        if d.weekday() < 5:
            days.append(d.isoformat())
        d += dt.timedelta(days=1)
    adr = [{"date": day, "revenue_cr": 10 + 10 * i / n + rnd.gauss(0, 1.5), "modelled": i >= n - projected}
           for i, day in enumerate(days[:n])]
    prices, ma = [], None
    for i, day in enumerate(days):
        window = [r["revenue_cr"] for r in adr[max(0, i - 45):i]]
        ma = sum(window) / len(window) if len(window) == 45 else None
        level = 50 * ma if (related and ma) else 750 + 40 * math.sin(i / 9)
        prices.append({"date": day, "price": level * (1 + rnd.gauss(0, 0.04))})
    return {"adr": {"rows": adr}, "prices": prices}


def ab_summary(data, months=12):
    return js_eval(AB_JS, f"brkAbSummary(brkPriceModel(DATA.adr, DATA.prices, 45, {months}))", data)


@unittest.skipUnless(NODE, "node not installed")
class AbByPeriod(unittest.TestCase):
    """The Relationship by period table's A/B: close ÷ the period's regression price, as on the exchanges."""

    def test_stats_cover_the_in_fit_days_of_the_period(self):
        data = ab_fixture()
        got = ab_summary(data)
        self.assertIn("st", got, got.get("why"))
        rows = got["rows"]
        last = dt.date.fromisoformat(data["prices"][-1]["date"])
        start = last.replace(year=last.year - 1).isoformat()
        fit = [r["ab"] for r in rows if r["in_fit"]]
        mean = sum(fit) / len(fit)
        self.assertEqual(got["st"]["n"], len(fit))
        self.assertAlmostEqual(got["st"]["mean"], mean)
        self.assertAlmostEqual(got["st"]["sd"], math.sqrt(sum((v - mean) ** 2 for v in fit) / len(fit)))
        self.assertAlmostEqual(got["st"]["mean"], 1, delta=0.01)
        # One year of the period only, every A/B the close over that day's regression price
        self.assertGreaterEqual(rows[0]["date"], start)
        self.assertLessEqual(rows[0]["date"], (dt.date.fromisoformat(start) + dt.timedelta(days=4)).isoformat())
        for r in rows:
            self.assertAlmostEqual(r["ab"], r["price"] / r["price_pred"])

    def test_projected_days_are_shown_but_kept_out_of_the_stats(self):
        got = ab_summary(ab_fixture())
        rows = got["rows"]
        # The DMAs of the last few closes include projected ADR: drawn, not in the fit
        self.assertFalse(rows[-1]["in_fit"])
        self.assertTrue(rows[0]["in_fit"])
        self.assertEqual(got["st"]["n"], sum(1 for r in rows if r["in_fit"]))
        self.assertEqual(got["last"]["date"], rows[-1]["date"])
        self.assertAlmostEqual(got["z"], (got["last"]["ab"] - got["st"]["mean"]) / got["st"]["sd"])

    def test_no_fair_value_no_ab(self):
        got = ab_summary(ab_fixture(related=False))
        self.assertNotIn("st", got)
        self.assertTrue(got["why"])

    def test_a_period_without_history_has_no_ab(self):
        got = ab_summary(ab_fixture(), months=60)
        self.assertEqual(got, {"why": "insufficient history"})


if __name__ == "__main__":
    unittest.main()
