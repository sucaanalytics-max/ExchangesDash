"""Calculation helpers behind the redesigned dashboard tabs (dashboard/js), run in Node.

The Revenue Predictor's NSE path must reproduce scripts/nse_pipeline.py's ratio
model, the valuation tabs must reproduce the Excel workbook's Valuation Inputs
sheet, and the Live tab's archive scoring must read the history file as
live_common writes it."""

import json
import re
import subprocess
import unittest

from helpers import NODE, ROOT, js_eval, js_source

import nse_pipeline as nse

PREDICTOR_JS = ["PREDICTOR_SEGMENTS", "predictorScenario"]
LIVE_JS = ["INTRADAY_CHECKPOINTS", "SESSION_MINUTES", "dayFractionAt", "quantile", "revenueAt",
           "liveModelError", "shareOfDayError"]
LIVE_CARD_JS = LIVE_JS + ["liveDefaultType", "liveDayPool", "typicalPathRange", "shareOfDayTrack", "liveModelTrack", "liveCardModel",
                          "intradayMethodLabel", "sessionClock", "SEG_PRODUCT", "NO_FLAGS", "periodFlags"]


def _nse_pnl():
    return json.loads((ROOT / "dashboard" / "data" / "nse_dashboard_data.json").read_text()).get("pnl") or []


REST_MIX_JS = ["EXPIRY_RULES", "EXPIRY_DOW_NAMES", "expiryRuleFor", "isScheduledExpiry", "EQUITY_HOLIDAYS", "isExchangeHoliday", "expiryCanTrade", "EXPIRY_DATES_CACHE",
               "computeWeekExpiryDates", "expiryDateSet", "PRE_EXPIRY_DATES_CACHE", "preExpiryDateSet",
               "PREDICTOR_MIN_BUCKET", "PREDICTOR_BUCKETS", "quarterEndIso", "predictorNextIso", "predictorRestMix"]


@unittest.skipUnless(NODE, "node not installed")
class PredictorRestMix(unittest.TestCase):
    """Revenue Predictor's expiry-aware Base: the sessions left split by kind, each at its own average."""

    @staticmethod
    def _quarter():
        # Q3 FY 2027 to Fri 20 Nov 2026: NSE expiry Tuesdays earn 100, Mondays (pre-expiry) 60, other days 40
        import datetime as dt
        rows, d = [], dt.date(2026, 10, 1)
        while d <= dt.date(2026, 11, 20):
            if d.weekday() < 5:
                rev = {1: 100.0, 0: 60.0}.get(d.weekday(), 40.0)
                rows.append({"date": d.isoformat(), "opt_rev": rev, "fut_rev": 0.0, "cash_rev": 0.0})
            d += dt.timedelta(days=1)
        n = len(rows)
        adr = sum(r["opt_rev"] for r in rows) / n
        ctx = {"segs": ["opt", "fut", "cash"], "n": n, "daily": rows, "cq": {"quarter": "Q3 FY 2027"},
               "adr": {"opt": adr, "fut": 0, "cash": 0}}
        return ctx, rows

    def test_split_adds_up_and_weights_each_kind(self):
        ctx, rows = self._quarter()
        days = ctx["n"] + 27
        got = js_eval(REST_MIX_JS, "predictorRestMix('nse', DATA.ctx, DATA.days, DATA.rows)", {"ctx": ctx, "days": days, "rows": rows})
        mix = got["mix"]
        self.assertEqual(mix["e"] + mix["p"] + mix["o"], 27)
        # 23 Nov – 31 Dec: 29 weekdays less the 24 Nov and 25 Dec holidays. Tue 24 Nov
        # is a holiday, so Mon 23 Nov is that week's expiry: 6 expiries (23 Nov and
        # the five December Tuesdays) and 5 pre-expiry Mondays (30 Nov – 28 Dec)
        self.assertEqual((mix["e"], mix["p"]), (6, 5))
        self.assertEqual(got["src"]["e"], "quarter to date")
        want = (mix["e"] * 100 + mix["p"] * 60 + mix["o"] * 40) / 27
        self.assertAlmostEqual(got["perSeg"]["opt"], want, places=9)

    def test_mcx_keeps_the_flat_pace(self):
        ctx, rows = self._quarter()
        got = js_eval(REST_MIX_JS, "predictorRestMix('mcx', DATA.ctx, DATA.days, DATA.rows)", {"ctx": ctx, "days": ctx["n"] + 29, "rows": rows})
        self.assertIsNone(got["mix"])
        self.assertAlmostEqual(got["perSeg"]["opt"], ctx["adr"]["opt"], places=9)


@unittest.skipUnless(NODE, "node not installed")
class PredictorMirrorsPipeline(unittest.TestCase):
    """Base scenario = scripts/nse_pipeline.py compute_predicted_quarters, line for line."""

    def test_nse_scenario_matches_ratio_model(self):
        hist = _nse_pnl()
        model = nse.nse_ratio_model(hist)
        if not model:
            self.skipTest("committed nse_pnl has no two actual quarters with a revenue split")
        txn = 3500.0
        py = nse.compute_predicted_quarters({"transaction_rev_extrapolated": txn, "daily_avg_rev": txn / 62,
                                             "expected_trading_days": 62}, hist,
                                            [{"quarter": "Q3 FY 2027", "days": 11, "total_rev": 620.0}])["Q3 FY 2027"]
        # 11 sessions banked (₹620 Cr), 51 left at a daily rate that lands the quarter on `txn`
        rest_adr = (txn - 620.0) / 51
        ctx = {"segs": ["opt", "fut", "cash"], "n": 11, "banked": {"opt": 500.0, "fut": 40.0, "cash": 80.0}}
        v = {"opt": rest_adr * 0.8, "fut": rest_adr * 0.05, "cash": rest_adr * 0.15, "days": 62,
             "oor": model["other_operating_revenue_ratio"] * 100, "oi": model["non_operating_income_ratio"] * 100,
             "opex": model["operating_expense_ratio"] * 100, "dep": model["depreciation_ratio"] * 100,
             "assoc": model["share_profit_associates"], "tax": model["tax_rate"] * 100,
             "shares": 1 / model["eps_per_pat"]}
        js = js_eval(PREDICTOR_JS, "predictorScenario('nse', DATA.ctx, DATA.v)", {"ctx": ctx, "v": v})
        self.assertAlmostEqual(js["txn"], txn, places=6)
        pairs = {"op": "operating_revenue", "oi": "non_operating_income", "total": "total_revenue",
                 "opx": "operating_expenses", "ebitda": "operating_ebitda", "dep": "depreciation",
                 "pbt": "pbt", "tax": "income_tax", "pat": "pat", "eps": "eps"}
        for k, pk in pairs.items():
            with self.subTest(line=k):
                self.assertAlmostEqual(js[k], py[pk], delta=0.011)

    def test_nse_other_txn_charges_mirror(self):
        # MF, currency and NSEIX charges per session (pipeline nse_other_txn_charges)
        hist = _nse_pnl()
        model = nse.nse_ratio_model(hist)
        if not model:
            self.skipTest("committed nse_pnl has no two actual quarters with a revenue split")
        seg_txn, otx = 3500.0, 0.74
        py = nse.compute_predicted_quarters({"transaction_rev_extrapolated": seg_txn + otx * 62, "other_txn_rev": otx * 62,
                                             "daily_avg_rev": seg_txn / 62, "other_txn_per_day": otx,
                                             "expected_trading_days": 62},
                                            hist, [{"quarter": "Q3 FY 2027", "days": 11, "total_rev": 620.0}])["Q3 FY 2027"]
        rest_adr = (seg_txn - 620.0) / 51
        ctx = {"segs": ["opt", "fut", "cash"], "n": 11, "banked": {"opt": 500.0, "fut": 40.0, "cash": 80.0}}
        v = {"opt": rest_adr * 0.8, "fut": rest_adr * 0.05, "cash": rest_adr * 0.15, "days": 62, "otx": otx,
             "oor": model["other_operating_revenue_ratio"] * 100, "oi": model["non_operating_income_ratio"] * 100,
             "opex": model["operating_expense_ratio"] * 100, "dep": model["depreciation_ratio"] * 100,
             "assoc": model["share_profit_associates"], "tax": model["tax_rate"] * 100,
             "shares": 1 / model["eps_per_pat"]}
        js = js_eval(PREDICTOR_JS, "predictorScenario('nse', DATA.ctx, DATA.v)", {"ctx": ctx, "v": v})
        self.assertAlmostEqual(js["txn"], py["segments_rev"], delta=0.011)
        self.assertAlmostEqual(js["otx"], py["other_txn_rev"], delta=0.011)
        self.assertAlmostEqual(js["txnRep"], py["transaction_rev"], delta=0.011)
        for k, pk in {"op": "operating_revenue", "oi": "non_operating_income", "pbt": "pbt", "pat": "pat", "eps": "eps"}.items():
            with self.subTest(line=k):
                self.assertAlmostEqual(js[k], py[pk], delta=0.011)

    def test_nse_special_sessions_mirror(self):
        # A Muhurat in the current quarter: banked in the forecast, not carried into the next
        hist = _nse_pnl()
        model = nse.nse_ratio_model(hist)
        if not model:
            self.skipTest("committed nse_pnl has no two actual quarters with a revenue split")
        seg_txn, otx, spc = 3500.0, 0.74, 19.33
        pred = {"transaction_rev_extrapolated": seg_txn + spc + otx * 62, "other_txn_rev": otx * 62, "special_rev": spc,
                "daily_avg_rev": seg_txn / 62, "other_txn_per_day": otx, "expected_trading_days": 62}
        got = nse.compute_predicted_quarters(pred, hist, [{"quarter": "Q3 FY 2027", "days": 11, "total_rev": 620.0}])
        py = got["Q3 FY 2027"]
        self.assertEqual((py["segments_rev"], py["special_rev"]), (seg_txn, spc))
        # the same pace per session over Q4's own sessions
        self.assertAlmostEqual(got["Q4 FY 2027"]["transaction_rev"],
                               (seg_txn / 62 + otx) * nse._quarter_sessions_ahead("Q4 FY 2027"), delta=0.011)
        self.assertEqual(got["Q4 FY 2027"]["special_rev"], 0)
        rest_adr = (seg_txn - 620.0) / 51
        ctx = {"segs": ["opt", "fut", "cash"], "n": 11, "banked": {"opt": 500.0, "fut": 40.0, "cash": 80.0}, "special": spc}
        v = {"opt": rest_adr * 0.8, "fut": rest_adr * 0.05, "cash": rest_adr * 0.15, "days": 62, "otx": otx,
             "oor": model["other_operating_revenue_ratio"] * 100, "oi": model["non_operating_income_ratio"] * 100,
             "opex": model["operating_expense_ratio"] * 100, "dep": model["depreciation_ratio"] * 100,
             "assoc": model["share_profit_associates"], "tax": model["tax_rate"] * 100,
             "shares": 1 / model["eps_per_pat"]}
        js = js_eval(PREDICTOR_JS, "predictorScenario('nse', DATA.ctx, DATA.v)", {"ctx": ctx, "v": v})
        for k, pk in {"txn": "segments_rev", "spc": "special_rev", "otx": "other_txn_rev", "txnRep": "transaction_rev",
                      "op": "operating_revenue", "pbt": "pbt", "pat": "pat", "eps": "eps"}.items():
            with self.subTest(line=k):
                self.assertAlmostEqual(js[k], py[pk], delta=0.011)

    def test_base_rate_is_the_extrapolation(self):
        # Rest-of-quarter rate = quarter-to-date average → banked + avg × left = avg × all sessions
        ctx = {"segs": ["opt", "fut"], "n": 11, "banked": {"opt": 106.6, "fut": 23.3}}
        v = {"opt": 106.6 / 11, "fut": 23.3 / 11, "days": 62}
        js = js_eval(PREDICTOR_JS, "predictorScenario('mcx', DATA.ctx, DATA.v)", {"ctx": ctx, "v": v})
        self.assertAlmostEqual(js["txn"], (106.6 + 23.3) / 11 * 62, places=6)
        self.assertEqual(js["rest"], 51)
        self.assertNotIn("pat", js)   # MCX stops at revenue

    def test_bse_excel_quarterly_model(self):
        ctx = {"segs": ["opt", "fut", "cash"], "n": 11, "banked": {"opt": 253.3, "fut": 0, "cash": 15.1}}
        v = {"opt": 23.0, "fut": 0, "cash": 1.4, "days": 62, "oiQ": 472.16, "margin": 50, "shares": 40.73}
        js = js_eval(PREDICTOR_JS, "predictorScenario('bse', DATA.ctx, DATA.v)", {"ctx": ctx, "v": v})
        txn = 253.3 + 15.1 + (23.0 + 1.4) * 51
        self.assertAlmostEqual(js["total"], txn + 472.16, places=6)
        self.assertAlmostEqual(js["pat"], (txn + 472.16) * 0.5, places=6)
        self.assertAlmostEqual(js["eps"], (txn + 472.16) * 0.5 / 40.73, places=6)


VALUATION_JS = ["valuationNum", "valuationIsoDate", "VALUATION_EXCHANGES", "VALUATION_METHODS", "VALUATION_EDITABLE", "VALUATION_ONLY", "valuationEditable", "VALUATION_STORAGE_KEY",
                "valuationDefaultsFrom", "valuationSameInput", "valuationSameEstimate", "valuationSameAt", "valuationInputOk", "readValuationOverrides",
                "valuationInputsFor", "setValuationOverride", "valuationQuarterStart", "FEE_FWD_FIELDS", "feeForward", "valuationFeeLift", "valuationAdrPath", "valuationAdrModel",
                "valuationRegBand", "valuationRegression", "valuationRatio", "valuationTriangulate", "valuationModel",
                "VALUATION_REG_BANDS", "parseFYQuarter"]
SHARE_FIT_JS = ["computeRollingMA", "SHARE_GATE", "shareOlsStats", "shareHoldout", "shareGateReasons", "shareFitFrom",
                "shareLiveMa", "computeShareModel", "shareRatioStats", "shareResidualSE", "shareAbSeries", "shareAbStats"]


def js_eval_async(names, body, data=None):
    """Like js_eval, for an async function body (`return` its result)."""
    code = "\n".join(js_source(n) for n in names)
    script = (f"const DATA = {json.dumps(data)};\n{code}\n"
              f"(async () => {{ {body} }})().then(r => process.stdout.write(JSON.stringify(r)));")
    out = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True)
    if out.returncode:
        raise RuntimeError(out.stderr)
    return json.loads(out.stdout)


def _valuation_inputs_file():
    return json.loads((ROOT / "dashboard" / "data" / "valuation_inputs.json").read_text())


def _valuation_inputs_16nov():
    """The defaults file as it was on 16 Nov 2026, the date ValuationGoldenNumbers' figures come from: the
    current file with the inputs the workbook changed by 25 Nov, and BSE's weights changed on 9 Dec and its PAT margin on 29 Dec, put back
    (every other value is unchanged)."""
    f = _valuation_inputs_file()
    f["discount_to_today_pct"] = 9
    ex = f["exchanges"]
    ex["bse"]["editable"]["adr_estimate_cr"] = 24
    ex["bse"]["editable"]["weights_pct"] = {"regression": 45, "ratio": 10, "adr_model": 45}
    ex["bse"]["editable"]["pat_margin_pct"] = 51
    ex["mcx"]["editable"]["adr_estimate_cr"] = 14
    ex["nse"]["editable"].update({"adr_estimate_cr": None, "qoq_growth_pct": 5})
    ex["nse"]["fixed"]["pat_margin_pct"] = 58
    return f


@unittest.skipUnless(NODE, "node not installed")
class ValuationGoldenNumbers(unittest.TestCase):
    """The workbook's Valuation Inputs sheet on 16 Nov 2026 (20261027_Exchanges_Dashboard.xlsx), through the
    functions both valuation tabs use. Only the regression's Bear / Bull differ from the workbook (its ±10 % /
    ±15 % of ADR became ∓ the fit's standard error), so those are checked against the SE, not the sheet."""

    # Per exchange: the data context (current quarter Q3 FY27) and the workbook's share count
    CTX = {
        "bse": {"start": {"q": 3, "fy": 2027}, "qAdr": 24.04403842241379, "adr45": 21.209128133333333,
                "fit": {"intercept": 1021.435, "slope": 129.8708, "se": 300.0},
                "ratio": {"mean": 207.7025, "sd": 32.5025}, "shares": 40.7884},
        "mcx": {"start": {"q": 3, "fy": 2027}, "qAdr": 12.990660073806458, "adr45": 13.250145474008885,
                "fit": {"intercept": 409.2378, "slope": 211.1479, "se": 250.0},
                "ratio": {"mean": 269.5959, "sd": 40.8922}, "shares": 25.4514},
        "nse": {"start": {"q": 3, "fy": 2027}, "qAdr": 65.17492719186208, "adr45": 59.4777,
                "fit": None, "ratio": None, "shares": 247.5},
    }

    def model(self, ex, overrides=None):
        expr = """(() => {
          const d = valuationDefaultsFrom(DATA.file);
          const { v } = valuationInputsFor(d, DATA.o, DATA.ex);
          return { v, m: valuationModel(DATA.c, v, DATA.c.shares) };
        })()"""
        return js_eval(VALUATION_JS, expr, {"ex": ex, "c": self.CTX[ex], "o": overrides or {}, "file": _valuation_inputs_16nov()})

    def to_date(self, ex):
        """The sheet's ADR model, which grew Q3's ADR to date, as the dashboard's 45 DMA table did until 11 Dec
        2026 (it now starts from the 45 DMA): the model's own arithmetic, still checked against the sheet."""
        expr = """(() => {
          const { v } = valuationInputsFor(valuationDefaultsFrom(DATA.file), {}, DATA.ex);
          const path = valuationAdrPath(DATA.c.start, DATA.c.qAdr, v.g);
          return { path, ...valuationAdrModel(v, path.adr, DATA.c.shares) };
        })()"""
        return js_eval(VALUATION_JS, expr, {"ex": ex, "c": self.CTX[ex], "file": _valuation_inputs_16nov()})

    def close(self, got, want, delta=0.01):
        for i, (g, w) in enumerate(zip(got, want)):
            with self.subTest(i=i):
                self.assertAlmostEqual(g, w, delta=delta)

    def test_bse(self):
        r = self.model("bse")
        m = r["m"]
        a = self.to_date("bse")
        self.close([p["adr"] for p in a["path"]["path"]], [24.04403842, 25.2462, 26.5086, 27.8340, 29.2257, 30.6870], 0.0001)
        self.assertEqual([p["label"] for p in m["path"]["path"]], ["Q3 FY27", "Q4 FY27", "Q1 FY28", "Q2 FY28", "Q3 FY28", "Q4 FY28"])
        # The 45 DMA table: the 45 DMA 21.2091 as Q3's ADR, × 1.05 a quarter, FY28 = mean of its four quarters
        self.close([p["adr"] for p in m["path"]["path"]], [21.209128133333333 * 1.05 ** k for k in range(6)], 1e-9)
        self.assertAlmostEqual(m["adrModel"]["adrFY"], sum(21.209128133333333 * 1.05 ** k for k in range(2, 6)) / 4, places=9)
        self.assertAlmostEqual(a["adrFY"], 28.5637935609276, places=9)
        self.assertAlmostEqual(a["total"], 9418.9552, delta=0.0001)
        self.assertAlmostEqual(a["eps"], 117.7704, delta=0.0001)
        self.close(a["fwd"], [4710.82, 5299.67, 5888.52])
        self.close(a["now"], [3662.584193770785, 4120.407217992134, 4578.230242213482])
        # Estimate 24: the sheet's rows C29:F31 (regression base only). The ADR model grows the
        # estimate as Q3's ADR (the workbook's "Tusk Input" block, added after 16 Nov):
        # 24 × 1.05² … 1.05⁵ averaged = 28.5115
        est = m["est"]
        self.assertEqual(est["adr"], 24)
        self.assertAlmostEqual(est["vals"]["reg"][1], 4138.333464120598, delta=0.01)
        self.close(est["vals"]["ratio"], [4204.800373273975, 4984.860064430118, 5764.91975558626])
        self.close([p["adr"] for p in m["pathEst"]["path"]], [24, 25.2, 26.46, 27.783, 29.17215, 30.6307575], 1e-9)
        self.assertAlmostEqual(m["adrModelEst"]["adrFY"], 28.511476875, places=9)
        self.close(est["vals"]["adr"], [3657.5602600498405, 4114.75529255607, 4571.950325062301])
        self.close(est["vals"]["adr"], m["adrModelEst"]["now"], 1e-9)
        self.assertAlmostEqual(est["avg"][1], 4212.375946947513, delta=0.01)
        self.close(m["dma"]["vals"]["adr"], m["adrModel"]["now"], 1e-9)
        # 45 DMA 21.2091
        dma = m["dma"]
        self.assertAlmostEqual(dma["vals"]["reg"][1], 3775.88, delta=0.01)
        self.close(dma["vals"]["ratio"], [3715.84, 4405.19, 5094.54])
        # The sheet's E33, 3,993.85, had the ADR model from Q3's ADR to date
        self.assertAlmostEqual(dma["avg"][1], 3830.0941698559413, delta=0.01)
        self.assertEqual(dma["used"], ["reg", "ratio", "adr"])
        self.assertEqual((dma["dropped"], dma["wTotal"]), ([], 100))

    def test_mcx(self):
        m = self.model("mcx")["m"]
        a = self.to_date("mcx")
        self.assertAlmostEqual(m["adrModel"]["adrFY"], 16.83858545023935, places=9)   # from the 45 DMA 13.2501
        self.assertAlmostEqual(a["adrFY"], 16.508825517190388, places=9)
        self.assertAlmostEqual(a["oi"], 291.2605 + 175.329, places=9)
        self.close(a["now"], [3373.803705375013, 3785.2431816402586, 4196.682657905504])
        self.assertAlmostEqual(m["est"]["vals"]["reg"][1], 3365.3088401338523, delta=0.01)
        self.close(m["est"]["vals"]["ratio"], [3201.8517549597004, 3774.343242046283, 4346.8347291328655])
        self.close(m["est"]["vals"]["adr"], [3610.059810228956, 4050.3110065983406, 4490.562202967725])   # from the estimate 14
        self.assertAlmostEqual(m["est"]["avg"][1], 3802.9234674846202, delta=0.01)
        self.assertAlmostEqual(m["dma"]["vals"]["reg"][1], 3206.98, delta=0.01)
        self.close(m["dma"]["vals"]["ratio"], [3030.36, 3572.19, 4114.01])
        self.assertAlmostEqual(m["dma"]["avg"][1], 3611.625207782964, delta=0.01)   # E40 (3,584.37) from Q3's ADR to date

    def test_nse_is_the_adr_model_alone(self):
        r = self.model("nse")
        m, v = r["m"], r["v"]
        a = self.to_date("nse")
        self.assertIsNone(v["adr"])   # the sheet's "n/a": the estimate model takes the 45 DMA
        self.assertTrue(m["estIsDma"])
        self.assertEqual(m["est"]["adr"], self.CTX["nse"]["adr45"])
        self.assertEqual((m["pathEst"], m["adrModelEst"]), (m["path"], m["adrModel"]))   # no estimate: one ADR model
        self.assertAlmostEqual(m["adrModel"]["adrFY"], 70.65821117200782, places=9)   # from the 45 DMA 59.4777
        self.assertAlmostEqual(a["adrFY"], 77.42639289419103, places=9)
        self.assertAlmostEqual(a["total"], 25656.999044865184, delta=0.001)
        self.assertAlmostEqual(a["eps"], 60.125492711199215, delta=1e-6)
        self.close(a["now"], [1963.3577156510391, 2197.0907770380677, 2430.8238384250967])
        for t in (m["dma"], m["est"]):
            self.assertEqual((t["used"], t["dropped"]), (["adr"], []))   # weights 0 / 0 / 100: nothing rescaled
            self.close(t["avg"], m["adrModel"]["now"], 1e-9)

    def test_regression_bear_bull_are_the_standard_error(self):
        """The file puts BSE on the % band, but these 16 Nov fits carry no A/B stats, so the row falls back to the
        ₹ standard error (rather than going blank) and the 16 Nov figures still hold."""
        r = self.model("bse")
        self.assertEqual(r["v"]["band"], "pct")
        m = r["m"]
        fit = self.CTX["bse"]["fit"]
        for t in (m["dma"], m["est"]):
            reg = t["vals"]["reg"]
            base = fit["intercept"] + fit["slope"] * t["adr"]
            self.close(reg, [base - 300, base, base + 300], 1e-9)
            # the same as moving the ADR by ∓ SE ÷ slope
            self.assertAlmostEqual(reg[2], fit["intercept"] + fit["slope"] * (t["adr"] + 300 / fit["slope"]), places=6)

    def test_edits_move_only_their_methods(self):
        """The ADR estimate moves the estimate table only (Regression, Ratio and its ADR model); QoQ growth and P/E the ADR models."""
        base = self.model("bse")["m"]
        est = self.model("bse", {"bse": {"adr": 26}})["m"]
        self.assertEqual(est["dma"], base["dma"])
        self.assertEqual(est["adrModel"], base["adrModel"])
        self.assertAlmostEqual(est["est"]["vals"]["reg"][1], 1021.435 + 129.8708 * 26, places=6)
        self.assertGreater(est["adrModelEst"]["adrFY"], base["adrModelEst"]["adrFY"])
        self.assertGreater(est["est"]["vals"]["adr"][1], base["est"]["vals"]["adr"][1])
        self.assertAlmostEqual(est["adrModelEst"]["adrFY"] / base["adrModelEst"]["adrFY"], 26 / 24, places=12)
        grown = self.model("bse", {"bse": {"g": 6, "pe1": 50}})["m"]
        self.assertGreater(grown["adrModel"]["adrFY"], base["adrModel"]["adrFY"])
        self.assertAlmostEqual(grown["adrModel"]["fwd"][1], grown["adrModel"]["eps"] * 50, places=6)
        self.assertEqual(grown["dma"]["vals"]["reg"], base["dma"]["vals"]["reg"])


@unittest.skipUnless(NODE, "node not installed")
class ValuationFeeForward(unittest.TestCase):
    """FY28 lies wholly after BSE's 1 Jan 2027 fee change: the ADR model restates the
    start ADR at the forward rates for quarters from Q4 FY27; earlier ones stay as charged."""
    FP = {"forward": {"fut": 0, "opt": 3550, "cash": 300},
          "changes": [{"product": "opt", "effective_from": "2027-01-01", "from_rate": 3250, "to_rate": 3550},
                      {"product": "cash", "effective_from": "2027-01-01", "from_rate": 375, "to_rate": 300}]}

    def rows(self, rate_opt, rate_cash, n=45, prem=40000.0, cash=11000.0):
        o, c = prem * rate_opt * 2e-7, cash * rate_cash * 2e-7
        return [{"options_premium_turnover": prem, "cash_traded_value": cash, "futures_turnover": 100.0,
                 "opt_rev": o, "cash_rev": c, "fut_rev": 0, "total_rev": o + c} for _ in range(n)]

    def test_factor_restates_old_rate_sessions_and_is_one_after(self):
        names = ["valuationQuarterStart", "FEE_FWD_FIELDS", "feeForward"]
        data = {"fp": self.FP, "old": self.rows(3250, 375), "new": self.rows(3550, 300)}
        old, new, none = js_eval(names, "[feeForward(DATA.fp, DATA.old, 'bse'), feeForward(DATA.fp, DATA.new, 'bse'),"
                                        " feeForward({ forward: DATA.fp.forward, changes: [] }, DATA.old, 'bse')]", data)
        want = (40000 * 3550 + 11000 * 300) / (40000 * 3250 + 11000 * 375)
        self.assertAlmostEqual(old["factor"], want, places=9)
        self.assertEqual(old["from"], "2027-01-01")
        self.assertEqual((new["factor"], new["from"]), (1, None))
        self.assertEqual((none["factor"], none["from"]), (1, None))
        # an old-fee ADR estimate's ratio: forward ÷ the rates before the change, at the same mix, which stays
        # put once every session in the 45 is at the new rates (factor 1)
        for r in (old, new):
            self.assertAlmostEqual(r["estFactor"], want, places=9)
            self.assertEqual(r["changeFrom"], "2027-01-01")
        self.assertEqual((none["estFactor"], none["changeFrom"]), (1, None))

    def test_adr_path_applies_the_factor_from_q4_fy27(self):
        names = ["valuationQuarterStart", "valuationAdrPath"]
        p = js_eval(names, "valuationAdrPath({ q: 3, fy: 2027 }, 20, 0, { factor: 1.08, from: '2027-01-01' })")
        got = [(x["label"], round(x["adr"], 6), x["fee"]) for x in p["path"]]
        self.assertEqual(got[0], ("Q3 FY27", 20, False))
        self.assertEqual(got[1], ("Q4 FY27", 21.6, True))
        self.assertTrue(all(fee and adr == 21.6 for _, adr, fee in got[1:]))
        self.assertAlmostEqual(p["adr"], 21.6)        # FY28 average, wholly at the new rates
        self.assertEqual(js_eval(names, "valuationQuarterStart(4, 2027)"), "2027-01-01")
        self.assertEqual(js_eval(names, "valuationQuarterStart(1, 2028)"), "2027-04-01")


@unittest.skipUnless(NODE, "node not installed")
class ValuationEstimateFeeBasis(unittest.TestCase):
    """The ADR estimate is priced at the fees of the quarter it was set for (adr_estimate_quarter, else the
    start quarter): restated from 1 Jan 2027 when it is an old-fee figure, taken as entered when it is a
    quarter from then on, so the fee change is never counted twice."""

    FWD = {"factor": 1.08, "from": "2027-01-01", "changes": [], "estFactor": 1.08, "changeFrom": "2027-01-01", "oldShare": 1, "oldN": 45}

    def run_model(self, start, q_label, quarter=None, overrides=None, fwd=None):
        f = _valuation_inputs_file()
        ed = f["exchanges"]["bse"]["editable"]
        ed["adr_estimate_cr"] = 23
        if quarter is None:
            ed.pop("adr_estimate_quarter", None)
        else:
            ed["adr_estimate_quarter"] = quarter
        c = {"start": start, "qLabel": q_label, "adr45": 22.0, "fit": None, "ratio": None, "fwd": fwd or self.FWD}
        expr = """(() => {
          const d = valuationDefaultsFrom(DATA.file);
          const { v, edited } = valuationInputsFor(d, DATA.o, 'bse');
          const m = valuationModel(DATA.c, v, 40.7884);
          return { adrQ: v.adrQ, edited, est: m.pathEst.path.map(p => [p.label, p.adr, p.fee]),
                   dma: m.path.path.map(p => [p.label, p.adr, p.fee]), estQ: m.estQ, estFee: m.estFee, estStale: m.estStale };
        })()"""
        return js_eval(VALUATION_JS, expr, {"file": f, "c": c, "o": overrides or {}})

    def test_q3_estimate_is_restated_from_q4(self):
        # today: the file's 23 is Q3 FY27's ADR at the old fees
        for quarter in (None, "Q3 FY 2027"):
            with self.subTest(quarter=quarter):
                r = self.run_model({"q": 3, "fy": 2027}, "Q3 FY 2027", quarter)
                self.assertEqual(r["est"][0], ["Q3 FY27", 23, False])
                self.assertAlmostEqual(r["est"][1][1], 23 * 1.05 * 1.08, places=9)
                self.assertTrue(r["estFee"])
                self.assertFalse(r["estStale"])

    def test_an_estimate_for_q4_is_taken_at_the_new_fees(self):
        # January: a browser's own estimate for Q4 FY27 is already at the new fees: no factor
        r = self.run_model({"q": 4, "fy": 2027}, "Q4 FY 2027", "Q3 FY 2027", {"bse": {"adr": 25}})
        self.assertEqual(r["edited"], ["adr"])
        self.assertIsNone(r["adrQ"])
        self.assertEqual(r["est"][0], ["Q4 FY27", 25, False])
        self.assertAlmostEqual(r["est"][1][1], 25 * 1.05, places=9)
        self.assertEqual((r["estQ"], r["estFee"], r["estStale"]), ("Q4 FY 2027", False, False))
        # the 45 DMA mixes Dec and Jan sessions: still re-priced at the new fees
        self.assertEqual(r["dma"][0][2], True)
        self.assertAlmostEqual(r["dma"][0][1], 22.0 * 1.08, places=9)

    def test_a_file_estimate_left_from_q3_is_restated_and_flagged(self):
        r = self.run_model({"q": 4, "fy": 2027}, "Q4 FY 2027", "Q3 FY 2027")
        self.assertEqual(r["adrQ"], "Q3 FY 2027")
        self.assertAlmostEqual(r["est"][0][1], 23 * 1.08, places=9)
        self.assertEqual((r["estFee"], r["estStale"]), (True, True))
        # the same file updated for Q4: as entered, not flagged
        r = self.run_model({"q": 4, "fy": 2027}, "Q4 FY 2027", "Q4 FY 2027")
        self.assertEqual(r["est"][0], ["Q4 FY27", 23, False])
        self.assertEqual((r["estFee"], r["estStale"]), (False, False))

    def test_a_q3_estimate_keeps_its_ratio_once_the_45_are_all_at_new_fees(self):
        # February: the 45 sessions are all at the new fees (factor 1), but a Q3 figure still needs × old-to-new
        fwd = {"factor": 1, "from": None, "changes": [], "estFactor": 1.08, "changeFrom": "2027-01-01", "oldShare": 0, "oldN": 0}
        r = self.run_model({"q": 4, "fy": 2027}, "Q4 FY 2027", "Q3 FY 2027", fwd=fwd)
        self.assertAlmostEqual(r["est"][0][1], 23 * 1.08, places=9)
        self.assertEqual((r["estFee"], r["estStale"]), (True, True))
        self.assertEqual(r["dma"][0][1:], [22.0, False])
        # no change on record: nothing to restate
        r = self.run_model({"q": 3, "fy": 2027}, "Q3 FY 2027", "Q3 FY 2027",
                           fwd={"factor": 1, "from": None, "changes": [], "estFactor": 1, "changeFrom": None})
        self.assertEqual(r["est"][1][1:], [23 * 1.05, False])
        self.assertFalse(r["estFee"])

    def test_a_bad_quarter_is_ignored_not_fatal(self):
        r = self.run_model({"q": 3, "fy": 2027}, "Q3 FY 2027", "Q3 2027")
        self.assertIsNone(r["adrQ"])
        self.assertTrue(r["estFee"])

    def test_committed_file_tags_bse_with_q3(self):
        self.assertEqual(_valuation_inputs_file()["exchanges"]["bse"]["editable"]["adr_estimate_quarter"], "Q3 FY 2027")
        self.assertEqual(_valuation_inputs_file()["exchanges"]["bse"]["editable"]["adr_estimate_cr"], 23)


@unittest.skipUnless(NODE, "node not installed")
class ValuationFeeStepUp(unittest.TestCase):
    """BSE's fee step-up (fee_step_up_pct): in all three methods at once, only on ADR still at the old fees, so
    it fades out of the 45 DMA as sessions at the new fees join it and the change is never counted twice."""

    FP = ValuationFeeForward.FP
    FIT, RATIO = {"intercept": 1000.0, "slope": 130.0, "se": 300.0}, {"mean": 200.0, "sd": 30.0}

    def rows(self, n_new):
        # 45 sessions of the same turnover, all options, so old revenue × 1.08 = new at an 8 % change
        old = [{"date": "2026-12-15", "fy_quarter": "Q3 FY 2027", "total_rev": 20.0, "options_premium_turnover": 1.0}] * (45 - n_new)
        return old + [{"date": "2027-01-15", "fy_quarter": "Q4 FY 2027", "total_rev": 21.6, "options_premium_turnover": 1.0}] * n_new

    def run_model(self, n_new=0, fee=8, **v):
        start = {"q": 4, "fy": 2027} if n_new else {"q": 3, "fy": 2027}
        expr = """(() => {
          const d = valuationDefaultsFrom(DATA.file).ex.bse, r = DATA.rows;
          const c = { start: DATA.start, qLabel: '', adr45: r.reduce((s, x) => s + x.total_rev, 0) / 45, fit: DATA.fit, ratio: DATA.ratio,
            fwd: feeForward(DATA.fp, r, 'bse') };
          return { adr45: c.adr45, fwd: c.fwd, m: valuationModel(c, { ...d, ...DATA.v }, 40.79) };
        })()"""
        return js_eval(VALUATION_JS, expr, {"file": _valuation_inputs_file(), "rows": self.rows(n_new), "start": start,
                                            "fit": self.FIT, "ratio": self.RATIO, "fp": self.FP, "v": {"fee": fee, **v}})

    def test_in_full_before_the_change(self):
        r = self.run_model()
        dma, est = r["m"]["dma"], r["m"]["est"]
        self.assertAlmostEqual(dma["adr"], 21.6, places=9)
        self.assertAlmostEqual(dma["adr0"], 20.0, places=9)
        self.assertAlmostEqual(dma["vals"]["ratio"][1], 200 * 21.6, places=6)
        self.assertAlmostEqual(dma["vals"]["reg"][1], 1000 + 130 * 21.6, places=6)   # the intercept is not stepped up
        self.assertAlmostEqual(est["adr"], 23 * 1.08, places=9)                       # the file's 23 is Q3's, at the old fees
        q4 = r["m"]["path"]["path"][1]
        self.assertAlmostEqual(q4["adr"], 20 * 1.05 * 1.08, places=9)                 # the ADR model takes the same step-up
        self.assertAlmostEqual(r["m"]["path"]["path"][0]["adr"], 20.0, places=9)

    def test_fades_as_new_fee_sessions_join_and_never_doubles(self):
        # On flat volumes the stepped-up 45 DMA is the same every day, while the 45 DMA itself climbs to it
        for n in (0, 1, 15, 30, 44, 45):
            with self.subTest(new_sessions=n):
                r = self.run_model(n)
                self.assertAlmostEqual(r["adr45"], (20 * (45 - n) + 21.6 * n) / 45, places=9)
                self.assertEqual(r["fwd"]["oldN"], 45 - n)
                self.assertAlmostEqual(r["m"]["dma"]["adr"], 21.6, places=9)
        self.assertAlmostEqual(r["m"]["dma"]["lift"], 1, places=12)
        self.assertIsNone(r["m"]["fee"]["from"])
        self.assertAlmostEqual(r["m"]["est"]["adr"], 23 * 1.08, places=9)   # a Q3 estimate still needs all of it

    def test_an_estimate_at_the_new_fees_is_left_alone(self):
        r = self.run_model(15, adr=25, adrQ="Q4 FY 2027")
        self.assertEqual((r["m"]["est"]["adr"], r["m"]["est"]["lift"]), (25, 1))
        self.assertAlmostEqual(r["m"]["pathEst"]["path"][0]["adr"], 25, places=9)

    def test_zero_removes_it_and_blank_estimate_repeats_the_45_dma(self):
        r = self.run_model(fee=0)["m"]
        self.assertEqual((r["dma"]["adr"], r["est"]["adr"], r["estFee"]), (20, 23, False))
        self.assertFalse(any(p["fee"] for p in r["path"]["path"]))
        r = self.run_model(adr=None)["m"]
        self.assertTrue(r["estIsDma"])
        self.assertEqual(r["est"], r["dma"])

    def test_absent_is_measured_from_turnover(self):
        r = self.run_model(fee=None)
        self.assertAlmostEqual(r["m"]["dma"]["lift"], r["fwd"]["factor"], places=12)

    def test_only_bse_has_the_two_inputs(self):
        expr = """(() => {
          const d = valuationDefaultsFrom(DATA), o = {}; ['bse', 'mcx', 'nse'].forEach(e => { o[e] = { margin: 55, fee: 5 }; });
          return ['bse', 'mcx', 'nse'].map(e => { const x = valuationInputsFor(d, o, e); return [x.edited, x.v.margin, x.v.fee]; });
        })()"""
        self.assertEqual(js_eval(VALUATION_JS, expr, _valuation_inputs_file()),
                         [[["margin", "fee"], 55, 5], [[], 57, None], [[], 58.5, None]])
        bad = js_eval(VALUATION_JS, "[0, -1, 101, '52', null].map(x => valuationInputOk('margin', x)).concat([-100, '8', null].map(x => valuationInputOk('fee', x)))")
        self.assertEqual(bad, [False] * 8)


@unittest.skipUnless(NODE, "node not installed")
class ValuationRegressionPercentBand(unittest.TestCase):
    """MCX's Regression row on the A/B (percent) band: base × (A/B mean ∓ σ) instead of base ∓ the ₹ standard
    error. Inputs as the dashboard had them on 1 Dec 2026 (fit from 1 Nov 2024, 470 sessions; the defaults
    file's MCX inputs), passed in directly so the figures stay pinned."""

    FIT = {"intercept": 376.5750716092489, "slope": 216.25382282144693, "se": 348.9476579350167,
           "n": 470, "r2": 0.8088080039223724,
           "abMean": 0.9960772158287114, "abSd": 0.14098774688723392, "abN": 470}
    C = {"start": {"q": 3, "fy": 2027}, "qAdr": 14.352823255813952, "adr45": 14.184091111111108, "fit": FIT,
         "ratio": {"mean": 269.5085353194389, "sd": 40.4074486244826}}
    V = {"adr": 13.8, "g": 7, "pe0": 41, "pe1": 46, "pe2": 51, "w0": 20, "w1": 40, "w2": 40, "from": "2024-11-01",
         "oi": 466.5895, "margin": 57, "days": 258, "d1": 18, "d2": 6.75}
    SHARES = 25.45

    def model(self, band):
        v = dict(self.V, band=band) if band else self.V
        return js_eval(VALUATION_JS, "valuationModel(DATA.c, DATA.v, DATA.shares)", {"c": self.C, "v": v, "shares": self.SHARES})

    def rounded(self, t):
        return {k: [round(x) for x in t["vals"][k]] for k in ("reg", "ratio", "adr")} | {"avg": [round(x) for x in t["avg"]]}

    def test_mcx_before_and_after(self):
        before, after = self.model(None), self.model("pct")
        # 45 DMA table (ADR 14.18, also the ADR model's start from 11 Dec 2026): only Regression's Bear / Bull
        # and the weighted Bear / Bull move
        self.assertEqual(self.rounded(before["dma"]), {"reg": [3095, 3444, 3793], "ratio": [3250, 3823, 4396],
                                                       "adr": [3730, 4185, 4640], "avg": [3411, 3892, 4373]})
        self.assertEqual(self.rounded(after["dma"]), {"reg": [2945, 3444, 3916], "ratio": [3250, 3823, 4396],
                                                      "adr": [3730, 4185, 4640], "avg": [3381, 3892, 4398]})
        # Estimate table (ADR 13.8)
        self.assertEqual(self.rounded(before["est"])["reg"], [3012, 3361, 3710])
        self.assertEqual(self.rounded(before["est"])["avg"], [3322, 3793, 4263])
        self.assertEqual(self.rounded(after["est"])["reg"], [2874, 3361, 3822])
        self.assertEqual(self.rounded(after["est"])["avg"], [3295, 3793, 4285])

    def test_band_is_a_percent_of_base(self):
        after = self.model("pct")
        for t in (after["dma"], after["est"]):
            reg = t["vals"]["reg"]
            base = self.FIT["intercept"] + self.FIT["slope"] * t["adr"]
            self.assertAlmostEqual(reg[1], base, places=9)   # centred on base, not base × mean
            self.assertAlmostEqual(reg[0] / base, self.FIT["abMean"] - self.FIT["abSd"], places=12)
            self.assertAlmostEqual(reg[2] / base, self.FIT["abMean"] + self.FIT["abSd"], places=12)

    def test_rupee_band_and_fallback(self):
        rupee = self.model("rupee")
        self.assertEqual(rupee["dma"], self.model(None)["dma"])
        reg = rupee["dma"]["vals"]["reg"]
        self.assertAlmostEqual(reg[2] - reg[1], self.FIT["se"], places=9)
        # 'pct' without A/B stats falls back to rupees rather than dropping the row
        no_ab = js_eval(VALUATION_JS, "[valuationRegression(DATA.f, 14, 'pct'), valuationRegBand(DATA.f, 'pct')]",
                        {"f": {k: v for k, v in self.FIT.items() if not k.startswith("ab")}})
        self.assertAlmostEqual(no_ab[0][2] - no_ab[0][1], self.FIT["se"], places=9)
        self.assertEqual(no_ab[1], "rupee")

    def test_band_comes_from_the_defaults_file(self):
        """regression_band in each exchange's fixed block: every exchange on 'pct' (10 Dec 2026); absent = 'pct';
        an unusable value = 'pct' and named in bandBad; 'rupee' is kept."""
        expr = """(() => {
          const bands = f => { const d = valuationDefaultsFrom(f); return d && { b: Object.fromEntries(VALUATION_EXCHANGES.map(e => [e, d.ex[e].band])), bad: d.bandBad }; };
          const edit = (ex, val) => { const f = JSON.parse(JSON.stringify(DATA)); if (val === undefined) delete f.exchanges[ex].fixed.regression_band; else f.exchanges[ex].fixed.regression_band = val; return f; };
          return { file: bands(DATA), absent: bands(edit('bse', undefined)), bad: bands(edit('nse', 'percent')), rupee: bands(edit('bse', 'rupee')),
                   inputs: valuationInputsFor(valuationDefaultsFrom(DATA), { mcx: { band: 'rupee' } }, 'mcx').v.band };
        })()"""
        got = js_eval(VALUATION_JS, expr, _valuation_inputs_file())
        self.assertEqual(got["file"], {"b": {"bse": "pct", "mcx": "pct", "nse": "pct"}, "bad": []})
        self.assertEqual(got["absent"], {"b": {"bse": "pct", "mcx": "pct", "nse": "pct"}, "bad": []})
        self.assertEqual(got["bad"], {"b": {"bse": "pct", "mcx": "pct", "nse": "pct"}, "bad": ["nse"]})
        self.assertEqual(got["rupee"]["b"]["bse"], "rupee")
        self.assertEqual(got["inputs"], "pct")   # not an editable input: a browser's saved value is ignored


@unittest.skipUnless(NODE, "node not installed")
class ValuationTuskInputGolden(unittest.TestCase):
    """The workbook's ADR models on 25 Nov 2026 (20261027_Exchanges_Dashboard.xlsx): the "Tusk Input" block
    (BSE!H30:K54, MCX!H28:K76, NSE!H15:K67), which grows the Valuation Inputs sheet's ADR estimate from Q3 and
    feeds "Triangulated – Input", and, for MCX and NSE, the block that grows Q3's ADR to date (MCX!D28:F76,
    NSE!D15:F67). Inputs as the workbook had them that day, passed in directly (not the defaults file)."""

    START = {"q": 3, "fy": 2027}
    CASES = {
        # v: the sheet's inputs; qAdr: Q3 ADR to date; shares: the sheet's count (PAT ÷ EPS)
        "bse": {"v": {"adr": 23, "g": 5, "pe0": 40, "pe1": 45, "pe2": 50, "w0": 45, "w1": 10, "w2": 45,
                      "oi": 2363.6981805555542, "margin": 51, "days": 247, "d1": 18, "d2": 6.75},
                "qAdr": 23.016149264285712, "shares": 9112.602352508678 * 0.51 / 113.9398961562715,
                "estFY": 27.323498671875, "est": [3618.1446006834126, 4070.412675768839, 4522.680750854266]},
        "mcx": {"v": {"adr": 13.8, "g": 7, "pe0": 41, "pe1": 46, "pe2": 51, "w0": 20, "w1": 40, "w2": 40,
                      "oi": 291.2605346516155 + 175.32899999999995, "margin": 57, "days": 258, "d1": 18, "d2": 6.75},
                "qAdr": 13.841979903794599, "shares": 2852.84468108895 / 112.08984811014203,
                "estFY": 17.537353055415004, "est": [3638.348229370521, 4082.0492329522913, 4525.750236534062],
                "dmaFY": 17.590702069478645, "dma": [3648.3815127343496, 4093.306087458051, 4538.230662181752]},
        "nse": {"v": {"adr": 70, "g": 6, "pe0": 42, "pe1": 47, "pe2": 52, "w0": 0, "w1": 0, "w2": 100,
                      "oi": 6532.68, "margin": 58.5, "days": 247, "d1": 18, "d2": 6.75},
                "qAdr": 67.36969553182858, "shares": 247.5,
                "estFY": 86.01807440800002, "est": [2189.2679901432502, 2449.895131826971, 2710.522273510691],
                "dmaFY": 82.78587833001625, "dma": [2126.3500183445835, 2379.4869252903673, 2632.623832236151]},
    }

    def model(self, ex):
        k = self.CASES[ex]
        c = {"start": self.START, "qAdr": k["qAdr"], "adr45": k["qAdr"], "fit": None, "ratio": None}
        return js_eval(VALUATION_JS, "valuationModel(DATA.c, DATA.v, DATA.shares)", {"c": c, "v": k["v"], "shares": k["shares"]})

    def close(self, got, want, delta=1e-6):
        for i, (g, w) in enumerate(zip(got, want)):
            with self.subTest(i=i):
                self.assertAlmostEqual(g, w, delta=delta)

    def test_estimate_table_grows_the_estimate(self):
        for ex, k in self.CASES.items():
            with self.subTest(ex=ex):
                m = self.model(ex)
                self.assertFalse(m["estIsDma"])
                self.assertAlmostEqual(m["pathEst"]["path"][0]["adr"], k["v"]["adr"], places=12)
                self.assertAlmostEqual(m["adrModelEst"]["adrFY"], k["estFY"], places=9)
                self.close(m["adrModelEst"]["now"], k["est"])
                self.close(m["est"]["vals"]["adr"], k["est"])

    # Inputs the defaults file has changed since this workbook: BSE's method weights (9 Dec 2026) and every
    # exchange's discount to today, 6 % (11 Dec 2026), and BSE's PAT margin (29 Dec 2026)
    SET_AFTER = {"bse": {"w0": 25, "w1": 25, "w2": 50, "d2": 6, "margin": 52}, "mcx": {"d2": 6}, "nse": {"d2": 6}}

    def test_defaults_file_is_this_workbook(self):
        """dashboard/data/valuation_inputs.json holds the same inputs (other income rounded to ₹0.0001 Cr)."""
        d = js_eval(VALUATION_JS, "valuationDefaultsFrom(DATA)", _valuation_inputs_file())["ex"]
        for ex, k in self.CASES.items():
            for key, want in k["v"].items():
                want = self.SET_AFTER.get(ex, {}).get(key, want)
                with self.subTest(ex=ex, key=key):
                    self.assertAlmostEqual(d[ex][key], want, delta=0.0001)

    def test_45_dma_table_grows_its_start(self):
        # On 25 Nov MCX's and NSE's sheets started this block from Q3's ADR to date, BSE's from its 45 DMA
        # (D31 = D29 × …); from 11 Dec 2026 the workbook and the dashboard start all three from the 45 DMA; the context passes Q3's ADR to date as the 45 DMA, so the
        # growth and averaging are checked against MCX's and NSE's sheets
        for ex in ("mcx", "nse"):
            k = self.CASES[ex]
            with self.subTest(ex=ex):
                m = self.model(ex)
                self.assertAlmostEqual(m["adrModel"]["adrFY"], k["dmaFY"], places=9)
                self.close(m["dma"]["vals"]["adr"], k["dma"])


@unittest.skipUnless(NODE, "node not installed")
class ValuationWeights(unittest.TestCase):
    VALS = {"reg": [3000, 3500, 4000], "ratio": [3800, 4400, 5000], "adr": [3600, 4100, 4600]}

    def tri(self, vals, w):
        return js_eval(VALUATION_JS, "valuationTriangulate(DATA.vals, DATA.w)", {"vals": vals, "w": w})

    def test_weighted_average(self):
        t = self.tri(self.VALS, [45, 10, 45])
        self.assertAlmostEqual(t["avg"][1], 0.45 * 3500 + 0.10 * 4400 + 0.45 * 4100, places=9)
        self.assertEqual((t["wUsed"], t["wTotal"], t["dropped"]), (100, 100, []))

    def test_missing_method_is_dropped_and_weights_rescaled(self):
        t = self.tri({**self.VALS, "reg": None}, [45, 10, 45])
        self.assertEqual((t["used"], t["dropped"], t["wUsed"]), (["ratio", "adr"], ["reg"], 55))
        for i in range(3):
            self.assertAlmostEqual(t["avg"][i], (10 * self.VALS["ratio"][i] + 45 * self.VALS["adr"][i]) / 55, places=9)
        # A zero-weighted method without a value is not "dropped": nothing to rescale
        nse = self.tri({"reg": None, "ratio": None, "adr": self.VALS["adr"]}, [0, 0, 100])
        self.assertEqual((nse["dropped"], nse["avg"]), ([], self.VALS["adr"]))
        self.assertIsNone(self.tri({"reg": None, "ratio": None, "adr": None}, [45, 10, 45])["avg"])

    def test_weights_not_adding_to_100_are_rescaled(self):
        # One rule: Σ weight × value ÷ Σ weight over the methods with a value, so weights of
        # 40/10/40 give the same scale as 44.4/11.1/44.4, and a method dropping out later
        # does not move the scale either
        t = self.tri(self.VALS, [40, 10, 40])
        self.assertEqual((t["wTotal"], t["wUsed"]), (90, 90))
        self.assertAlmostEqual(t["avg"][1], (40 * 3500 + 10 * 4400 + 40 * 4100) / 90, places=9)
        dropped = self.tri({**self.VALS, "reg": None}, [40, 10, 40])
        self.assertAlmostEqual(dropped["avg"][1], (10 * 4400 + 40 * 4100) / 50, places=9)
        self.assertNotIn("share", t)

    def test_unusable_inputs_are_ignored(self):
        defaults = {"ex": {"bse": {"adr": 24, "g": 5, "pe0": 40, "pe1": 45, "pe2": 50, "w0": 45, "w1": 10, "w2": 45}}}
        bad = {"bse": {"adr": -3, "g": -100, "pe0": 0, "pe1": -45, "w0": -5, "w1": "x", "w2": 60}}
        got = js_eval(VALUATION_JS, "valuationInputsFor(DATA.d, DATA.o, 'bse')", {"d": defaults, "o": bad})
        self.assertEqual(got["edited"], ["w2"])
        self.assertEqual(got["v"]["w2"], 60)
        self.assertEqual((got["v"]["adr"], got["v"]["g"], got["v"]["pe0"], got["v"]["w0"]), (24, 5, 40, 45))

    def test_discount_to_today_is_editable(self):
        # The discount to today (d2) is an input per exchange: zero or more, a negative or
        # non-number entry ignored; the ADR model's target today moves with it, its FY-end target not
        expr = """(() => {
          const d = valuationDefaultsFrom(DATA);
          const o = setValuationOverride({}, d, 'bse', 'd2', 12);
          const bse = valuationInputsFor(d, o, 'bse'), mcx = valuationInputsFor(d, o, 'mcx');
          const zero = valuationInputsFor(d, { bse: { d2: 0 } }, 'bse');
          const bad = [valuationInputsFor(d, { bse: { d2: -1 } }, 'bse'), valuationInputsFor(d, { bse: { d2: '9' } }, 'bse')];
          const back = setValuationOverride(o, d, 'bse', 'd2', d.ex.bse.d2);
          const a = valuationAdrModel(d.ex.bse, 30, 41), b = valuationAdrModel(bse.v, 30, 41);
          return { def: d.ex.bse.d2, bse, mcx, zero, bad, back, aNow: a.now[1], bNow: b.now[1], aMid: a.mid[1], bMid: b.mid[1] };
        })()"""
        got = js_eval(VALUATION_JS, expr, _valuation_inputs_file())
        self.assertIn("d2", got["bse"]["edited"])
        self.assertEqual(got["bse"]["v"]["d2"], 12)
        self.assertEqual((got["mcx"]["edited"], got["mcx"]["v"]["d2"]), ([], got["def"]))
        self.assertEqual(got["zero"]["v"]["d2"], 0)
        self.assertEqual([b["v"]["d2"] for b in got["bad"]], [got["def"]] * 2)
        self.assertEqual(got["back"], {})
        self.assertAlmostEqual(got["aMid"], got["bMid"], places=9)
        self.assertAlmostEqual(got["bNow"], got["aNow"] * (1 + got["def"] / 100) / 1.12, places=6)


@unittest.skipUnless(NODE, "node not installed")
class ValuationInputs(unittest.TestCase):
    """Shared defaults (dashboard/data/valuation_inputs.json, the only copy) under this browser's edits."""

    def test_file_parses(self):
        parsed = js_eval(VALUATION_JS, "valuationDefaultsFrom(DATA)", _valuation_inputs_file())
        self.assertEqual(parsed["fy"], 2028)
        self.assertEqual(parsed["ex"]["bse"], {"adr": 23, "g": 5, "pe0": 40, "pe1": 45, "pe2": 50, "w0": 25, "w1": 25,
                                               "w2": 50, "from": "2025-01-01", "oi": 2363.6982, "margin": 52, "days": 247,
                                               "d1": 18, "d2": 6, "fee": 8, "adrQ": "Q3 FY 2027", "band": "pct"})
        # BSE's estimate is tagged with the quarter it was set for (its fee basis); MCX and NSE are not
        self.assertEqual([parsed["ex"][ex]["adrQ"] for ex in ("mcx", "nse")], [None, None])
        # Every exchange's Regression Bear / Bull is the % (A/B) band (regression_band, 10 Dec 2026)
        self.assertEqual([parsed["ex"][ex]["band"] for ex in ("bse", "mcx", "nse")], ["pct"] * 3)
        self.assertEqual(parsed["bandBad"], [])
        # Regression data from: BSE 1 Jan 2025, MCX 1 Nov 2024, NSE all data
        self.assertEqual([parsed["ex"][ex]["from"] for ex in ("bse", "mcx", "nse")], ["2025-01-01", "2024-11-01", None])
        self.assertEqual((parsed["ex"]["mcx"]["oi"], parsed["ex"]["nse"]["oi"]), (466.5895, 6532.68))   # ₹467 / 6,533 Cr
        self.assertEqual([parsed["ex"][ex]["adr"] for ex in ("bse", "mcx", "nse")], [23, 13.8, 70])
        for ex, w in parsed["ex"].items():
            with self.subTest(ex=ex):
                self.assertEqual(w["w0"] + w["w1"] + w["w2"], 100)

    def test_unusable_file_is_rejected(self):
        f = _valuation_inputs_file()
        broken = json.loads(json.dumps(f))
        broken["exchanges"]["mcx"]["fixed"]["sessions"] = "258"
        no_ex = {k: v for k, v in f.items() if k != "exchanges"}
        bad_date = json.loads(json.dumps(f))
        bad_date["exchanges"]["bse"]["editable"]["regression_from"] = "2025-02-30"
        num_date = json.loads(json.dumps(f))
        num_date["exchanges"]["mcx"]["editable"]["regression_from"] = 20250101   # a number, not a date
        got = js_eval(VALUATION_JS, "[valuationDefaultsFrom(DATA[0]), valuationDefaultsFrom(DATA[1]), valuationDefaultsFrom(DATA[2]),"
                                    " valuationDefaultsFrom(DATA[3]), valuationDefaultsFrom(null)]", [broken, no_ex, bad_date, num_date])
        self.assertEqual(got, [None, None, None, None, None])

    def test_saved_edits_override_the_defaults(self):
        expr = """(() => {
          const store = { valuation_inputs_v1: JSON.stringify({
            bse: { pe1: 48, adr: null, w0: 'x', days: 300 },    // a bad value and a fixed key are ignored
            mcx: { g: 7, adr: -3 },                              // equal to the default; a non-positive ADR
          }) };
          globalThis.localStorage = { getItem: k => (k in store ? store[k] : null) };
          const d = valuationDefaultsFrom(DATA.file);
          const o = readValuationOverrides();
          const out = { bse: valuationInputsFor(d, o, 'bse'), mcx: valuationInputsFor(d, o, 'mcx'), nse: valuationInputsFor(d, o, 'nse') };
          // Typing the default back removes the edit; a new value adds one
          const o2 = setValuationOverride(setValuationOverride(o, d, 'bse', 'pe1', 45), d, 'nse', 'adr', 72);
          store.valuation_inputs_v1 = '{not json';
          const unreadable = readValuationOverrides();
          globalThis.localStorage = { getItem() { throw new Error('blocked'); } };
          return { ...out, o2, unreadable, blocked: readValuationOverrides() };
        })()"""
        got = js_eval(VALUATION_JS, expr, {"file": _valuation_inputs_file()})
        bse, mcx, nse = got["bse"], got["mcx"], got["nse"]
        self.assertEqual((bse["v"]["pe1"], bse["v"]["adr"], bse["v"]["w0"], bse["v"]["days"]), (48, None, 25, 247))
        self.assertEqual(bse["edited"], ["adr", "pe1"])
        self.assertEqual((mcx["v"]["g"], mcx["v"]["adr"], mcx["edited"]), (7, 13.8, []))
        self.assertEqual(nse["edited"], [])
        self.assertEqual(got["o2"]["bse"], {"adr": None, "w0": "x", "days": 300})
        self.assertEqual(got["o2"]["nse"], {"adr": 72})
        self.assertEqual((got["unreadable"], got["blocked"]), ({}, {}))

    def test_defaults_report_a_failed_file(self):
        names = VALUATION_JS + ["valuationWithShared", "loadValuationShared", "loadValuationDefaults", "loadValuationDefaultsNow"]
        body = """
          // `let`s in the dashboard; nothing is saved for everyone here (tests/test_valuation_save.py)
          Object.assign(globalThis, { VALUATION_DEFAULTS_CACHE: null, VALUATION_DEFAULTS_LOADING: null, VALUATION_FILE: null, VALUATION_SHARED: null, VALUATION_SHARED_AT: 0, VALUATION_SHARED_LOADING: null });
          Object.assign(globalThis, { fetchValuationShared: async () => ({ saved: {}, can_save: true }), dropSupersededEdits: () => {} });
          const out = {};
          globalThis.fetchDataFile = async () => { throw new Error('./data/valuation_inputs.json: HTTP 404'); };
          out.failed = await loadValuationDefaults();
          globalThis.fetchDataFile = async () => ({ json: { fy: 2028 } });
          out.bad = await loadValuationDefaults();
          globalThis.fetchDataFile = async () => ({ json: DATA });
          out.ok = await loadValuationDefaults();
          globalThis.fetchDataFile = async () => { throw new Error('not fetched again'); };
          out.cached = await loadValuationDefaults();
          return out;"""
        got = js_eval_async(names, body, _valuation_inputs_file())
        self.assertEqual(got["failed"], {"error": "./data/valuation_inputs.json: HTTP 404"})   # no built-in copy
        self.assertEqual(got["bad"], {"error": "a value is missing or not a number"})
        self.assertIsNone(got["ok"]["error"])
        self.assertEqual(got["ok"]["ex"]["bse"]["pe1"], 45)
        self.assertEqual(got["cached"], got["ok"])   # a loaded file is kept; a failure is retried


@unittest.skipUnless(NODE, "node not installed")
class ValuationData(unittest.TestCase):
    """What the model reads from the daily rows and the share file."""

    def test_residual_standard_error(self):
        rows = [{"date": f"2026-01-{d:02d}", "rev_ma": x, "price": p, "in_fit": f}
                for d, x, p, f in ((5, 10, 1100, False), (6, 10, 1010, True), (7, 20, 1190, True),
                                   (8, 30, 1420, True), (9, 40, 1580, True), (12, 50, 1500, False))]
        fit = {"intercept": 1000.0, "slope": 15.0}
        got = js_eval(SHARE_FIT_JS, "[shareResidualSE(DATA.r, DATA.f, '2026-01-01'), shareResidualSE(DATA.r.slice(0, 3), DATA.f),"
                                    " shareResidualSE(DATA.r, null)]", {"r": rows, "f": fit})
        resid = [1010 - 1150, 1190 - 1300, 1420 - 1450, 1580 - 1600]   # in-fit rows only
        self.assertAlmostEqual(got[0]["se"], (sum(e * e for e in resid) / (4 - 2)) ** 0.5, places=9)
        self.assertEqual(got[0]["n"], 4)
        self.assertIsNone(got[1])   # two fit rows: no standard error
        self.assertIsNone(got[2])

    def test_context_from_the_daily_rows(self):
        rows = [{"date": f"2026-09-{d:02d}", "fy_quarter": "Q2 FY 2027", "total_rev": 10.0} for d in range(1, 21)]
        rows += [{"date": f"2026-10-{d:02d}", "fy_quarter": "Q3 FY 2027", "total_rev": 20.0 + d} for d in range(1, 31)]
        share = {"regression": {"slope": 1, "intercept": 1}, "status": "collecting", "n_days": 35,
                 "min_days_required": 60, "regression_start": "2026-09-24", "ticker": "NSE.BO",
                 "latest": {"date": "2026-10-30", "price_actual": 2000.0}}
        names = SHARE_FIT_JS + VALUATION_JS + ["parseFYQuarter", "SEG_PRODUCT", "NO_FLAGS", "periodFlags", "mergeFlags",
                                               "rowsFlags", "valuationFitFields", "valuationContextFor"]
        got = js_eval(names, "[valuationContextFor({ daily_all: DATA.rows.slice().reverse() }, DATA.share),"
                             " valuationContextFor({ daily_all: DATA.rows }, null), valuationContextFor({ daily_all: [] }, null),"
                             " valuationFitFields(DATA.share, '2026-10-01').win.fromIgnored]",
                      {"rows": rows, "share": share})
        c, no_share, empty, ignored = got
        # A data-from date set while the share file is collecting is reported, not dropped silently
        self.assertEqual((c["win"]["fromIgnored"], ignored), ("", "collecting"))
        self.assertEqual((c["start"], c["qN"], c["lastDate"]), ({"q": 3, "fy": 2027}, 30, "2026-10-30"))
        self.assertAlmostEqual(c["qAdr"], sum(20 + d for d in range(1, 31)) / 30, places=9)
        self.assertAlmostEqual(c["adr45"], (15 * 10 + sum(20 + d for d in range(1, 31))) / 45, places=9)
        self.assertEqual((c["fit"], c["ratio"], c["cmp"]), (None, None, 2000.0))
        self.assertEqual((c["fitWhy"], c["ratioWhy"]), ("35 of 60 sessions collected since listing",) * 2)
        self.assertEqual((no_share["fitWhy"], no_share["ratioWhy"]), ("no share-price file",) * 2)
        self.assertIsNone(empty)

    def test_excel_block_cells(self):
        # The workbook's ADR model block, for an FY28 ADR of 28.56
        expr = """(() => {
          const d = valuationDefaultsFrom(DATA.file).ex.bse;
          const a = valuationAdrModel(d, 28.5637935609276, 40.7884);
          return { rows: valuationExcelRows(a, d, 2028, 40.7884).map(r => [r.label, r.how]), cells: valuationExcelCells(a, d, 3920) };
        })()"""
        got = js_eval(VALUATION_JS + ["fmtNum", "rxSignedPct", "valuationPct", "valuationFactor", "valuationExcelRows", "valuationExcelCells"], expr, {"file": _valuation_inputs_16nov()})
        self.assertEqual([r[0] for r in got["rows"]], ["ADR FY 28", "Other Income", "Total Income", "PAT Margin", "EPS", "PE",
                                                       "Price Target FY 28", "Upside", "Discount 18 %", "Target Price FY 27",
                                                       "Discount 9 %", "Target Price Current"])
        self.assertEqual([got["rows"][i][1] for i in (2, 3, 4)], ["ADR × 247 sessions + other income", "PAT ₹4,804 Cr", "PAT ÷ 40.79 Cr shares"])
        c = got["cells"]
        self.assertEqual((c["adrFY"][0], c["oi"][0], c["total"][0], c["margin"][0], c["eps"][0]),
                         ("28.56", "2,364", "9,419", "51 %", "117.77"))
        self.assertEqual(c["fwd"], ["4,711", "5,300", "5,889"])
        self.assertEqual(c["up"], ["+20 %", "+35 %", "+50 %"])   # FY28 targets vs CMP 3,920
        self.assertEqual((c["d1"][1], c["d2"][1]), ("÷ 1.18", "÷ 1.09"))
        self.assertEqual(c["mid"], ["3,992", "4,491", "4,990"])
        self.assertEqual(c["now"], ["3,663", "4,120", "4,578"])
        # Discounts and margins with decimals keep them (the workbook's 6.75 % since Nov 2026)
        got = js_eval(["fmtNum", "valuationPct", "valuationFactor"], "[valuationPct(6.75), valuationFactor(6.75), valuationPct(58.5), valuationFactor(18), valuationPct(51)]")
        self.assertEqual(got, ["6.75 %", "1.0675", "58.5 %", "1.18", "51 %"])

    def test_table_keeps_the_cios_columns(self):
        t = {"vals": {"reg": [1000, 1200, 1400], "ratio": None, "adr": [900, 1100, 1300]}, "dropped": ["ratio"], "wTotal": 100, "avg": [950, 1150, 1350]}
        html = js_eval(["escHtml", "fmtNum", "rxSignedPct", "valuationNum", "valuationPct", "valuationUpHTML", "valuationTriPanel"],
                       "valuationTriPanel({ title: '45 DMA', adr: 20, sub: '', rows: [['reg','Regression',25],['ratio','Ratio',25],['adr','ADR model',50]], t: DATA, cmp: 1000, aria: 'x' })", t)
        text = lambda row: [re.sub(r"<[^>]+>", "", c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", row, re.S)]
        self.assertEqual([text(r) for r in re.findall(r"<tr.*?</tr>", html, re.S)], [
            ["₹ per share, today", "Bear", "Base", "Bull", "Weight"],
            ["Regression", "1,000", "1,200", "1,400", "25 %"], ["Ratio", "—", "—", "—", "25 %"], ["ADR model", "900", "1,100", "1,300", "50 %"],
            ["Weighted average", "950", "1,150", "1,350", "100 %"], ["Upside vs CMP", "−5.0 %", "+15.0 %", "+35.0 %", ""]])
        self.assertIn("rx-val-wx", html)   # a method without a value: its weight is struck through

    def test_sell_side_means(self):
        names = ["ANALYST_TARGET_STALE_DAYS", "SHARE_EXCHANGE_NAMES", "escHtml", "safeHttpUrl", "fmtNum", "rxRupee", "rxDate", "rxSignedPct", "valuationUpHTML", "valuationSellSideHTML"]
        expr = """(() => { globalThis.VALUATION_HOW = {}; globalThis.daysSinceIso = d => DATA.age[d];
          return [DATA.list, DATA.list.slice(2), []].map(l => valuationSellSideHTML('bse', l, 1000)); })()"""
        note = lambda who, date, tp: {"broker": who, "date": date, "rating": "Buy", "target_price": tp, "methodology": "", "source_url": None}
        both, old, none = js_eval(names, expr, {"age": {"2026-12-01": 31, "2026-11-01": 61, "2026-05-01": 245},
                                                "list": [note("B", "2026-11-01", 1100), note("A", "2026-12-01", 1300), note("C", "2026-05-01", 600)]})
        self.assertIn("Mean <strong>₹1,200</strong> over the last 90 days (2 notes), ₹1,000 over all 3.", both)
        self.assertLess(both.index(">A<"), both.index(">B<"))     # newest first
        self.assertLess(both.index('class="is-old"'), both.index(">C<"))
        self.assertIn("Mean ₹600; every note is over 90 days old.", old)
        self.assertNotIn("data-sell-old", old)                    # nothing to fold when nothing is recent
        self.assertIn("No targets on file", none)



def _share_file(ex):
    return json.loads((ROOT / "dashboard" / "data" / f"{ex}_share_analysis.json").read_text())


def _ols(xs, ys):
    n = len(xs)
    xm, ym = sum(xs) / n, sum(ys) / n
    sxy = sum((x - xm) * (y - ym) for x, y in zip(xs, ys))
    sxx = sum((x - xm) ** 2 for x in xs)
    slope = sxy / sxx
    return slope, ym - slope * xm


def _excel_window(share, frm, w=45):
    """The workbook's data set from `frm`, worked out independently: revenue and prices from
    `frm`, the w-session MA over that revenue only, each close paired with the MA up to the
    previous revenue session, sessions whose MA includes modelled revenue left out."""
    rev = [r for r in share["revenue_daily"] if r["date"] >= frm]
    pts = []
    for p in share["series"]:
        if p["date"] < frm:
            continue
        idx = sum(1 for r in rev if r["date"] < p["date"]) - 1
        if idx < w - 1:
            continue
        window = rev[idx - w + 1:idx + 1]
        if any(r.get("modelled") for r in window):
            continue
        pts.append((p["date"], sum(r["revenue_cr"] for r in window) / w, p["price"]))
    return pts


VALUATION_FIT_JS = SHARE_FIT_JS + VALUATION_JS + ["valuationFitFields", "valuationFitted", "rxDate", "fmtNum",
                                                  "valuationWindowText", "valuationWindowNote"]


@unittest.skipUnless(NODE, "node not installed")
class ValuationDataFrom(unittest.TestCase):
    """The valuation's regression re-fitted from each exchange's "Regression data from" date, as the
    workbook does: the data set starts on that date and the 45 DMA is built only from it."""

    @staticmethod
    def synthetic():
        # 200 calendar days of revenue: the first 60 at a level far from the rest, so an MA that
        # reached back before `from` would differ; prices follow the MA with a deterministic wobble
        import datetime
        d0 = datetime.date(2025, 1, 1)
        dates = [(d0 + datetime.timedelta(days=i)).isoformat() for i in range(200)]
        rev = [{"date": d, "revenue_cr": (50.0 if i < 60 else 10 + 0.08 * i + (i % 7) * 0.3)} for i, d in enumerate(dates)]
        series = []
        for i, d in enumerate(dates):
            if i < 45:
                continue
            ma = sum(r["revenue_cr"] for r in rev[i - 45:i]) / 45
            series.append({"date": d, "price": round(300 + 120 * ma + ((i * 37) % 11 - 5) * 8, 2)})
        return {"ticker": "TEST.NS", "ma_window": 45, "regression_start": "2025-01-01", "regression": {"slope": 1},
                "revenue_daily": rev, "series": series, "latest": {"date": dates[-1], "price_actual": series[-1]["price"]}}

    def test_from_restricts_the_ma_to_the_data_set(self):
        share = self.synthetic()
        frm = "2025-03-02"   # day 60: the level change
        got = js_eval(VALUATION_FIT_JS, "[valuationFitFields(DATA, '2025-03-02'), valuationFitFields(DATA, null)]", share)
        f, pub = got
        pts = _excel_window(share, frm)
        rev = [r["date"] for r in share["revenue_daily"] if r["date"] >= frm]
        # First point: the close after the 45th session from `from` (previous-session pairing)
        self.assertEqual(f["win"]["firstPoint"], pts[0][0])
        self.assertEqual(pts[0][0], rev[45])
        self.assertEqual((f["win"]["from"], f["win"]["fitStart"], f["win"]["n"]), (frm, frm, len(pts)))
        slope, intercept = _ols([x for _, x, _ in pts], [y for _, _, y in pts])
        self.assertIsNotNone(f["fit"], f["fitWhy"])
        self.assertEqual(f["fit"]["n"], len(pts))
        self.assertAlmostEqual(f["fit"]["slope"], slope, places=6)
        self.assertAlmostEqual(f["fit"]["intercept"], intercept, places=6)
        se = (sum((y - intercept - slope * x) ** 2 for _, x, y in pts) / (len(pts) - 2)) ** 0.5
        self.assertAlmostEqual(f["fit"]["se"], se, places=6)
        ratios = [y / x for _, x, y in pts]
        mean = sum(ratios) / len(ratios)
        self.assertAlmostEqual(f["ratio"]["mean"], mean, places=9)
        self.assertAlmostEqual(f["ratio"]["sd"], (sum((r - mean) ** 2 for r in ratios) / len(ratios)) ** 0.5, places=9)
        # The published path (MA over every revenue day) is a different fit with more sessions
        self.assertGreater(pub["win"]["n"], f["win"]["n"])
        self.assertNotAlmostEqual(pub["fit"]["slope"], f["fit"]["slope"], places=3)
        self.assertEqual((f["win"]["pubStart"], f["win"]["pubN"]), ("2025-01-01", pub["win"]["n"]))

    def test_null_is_the_published_fit(self):
        share = self.synthetic()
        expr = """(() => {
          const m = computeShareModel(DATA, 45);
          const se = shareResidualSE(m.series, m.reg, DATA.regression_start);
          const ab = shareAbStats(shareAbSeries(m.series), DATA.regression_start);   // the Regression tab's A/B
          const c = { share: DATA };
          return { f: valuationFitFields(DATA, null), same: valuationFitted(c, null) === c,
                   want: { intercept: m.reg.intercept, slope: m.reg.slope, se: se.se, n: se.n, r2: m.reg.r_squared,
                           abMean: ab.mean, abSd: ab.sd, abN: ab.n },
                   ratio: shareRatioStats(m.series, DATA.regression_start) };
        })()"""
        got = js_eval(VALUATION_FIT_JS, expr, share)
        self.assertEqual(got["f"]["fit"], got["want"])
        self.assertEqual(got["f"]["ratio"], got["ratio"])
        self.assertEqual((got["f"]["win"]["from"], got["f"]["win"]["fitStart"]), (None, "2025-01-01"))
        self.assertTrue(got["same"])

    def test_gate_still_decides(self):
        # From late in the file: too few sessions for a fair value, so Regression has none and says why
        share = self.synthetic()
        got = js_eval(VALUATION_FIT_JS, "[valuationFitFields(DATA, '2025-05-01'), valuationFitFields(DATA, '2025-07-10')]", share)
        short, none = got
        self.assertIsNone(short["fit"])
        self.assertIn("observations (needs 60)", short["fitWhy"])
        self.assertIsNotNone(short["ratio"])
        self.assertIsNone(none["fit"])
        self.assertIsNone(none["ratio"])
        self.assertIn("fewer than 10 sessions", none["fitWhy"])

    def test_real_files(self):
        """BSE from 1 Jan 2025: first point 5 Mar 2025 (419 sessions on the file of 13 Nov 2026);
        MCX from 1 Nov 2024: early Jan 2025, none modelled; MCX from Jun 2024 leaves modelled MAs out."""
        bse, mcx = _share_file("bse"), _share_file("mcx")
        expr = """(() => {
          const pick = f => ({ fit: f.fit, why: f.fitWhy, win: f.win, ratio: f.ratio, text: valuationWindowText(f.win), note: valuationWindowNote(f.win) });
          return [pick(valuationFitFields(DATA.bse, '2025-01-01')), pick(valuationFitFields(DATA.mcx, '2024-11-01')),
                  pick(valuationFitFields(DATA.mcx, '2024-06-01'))];
        })()"""
        b, m, early = js_eval(VALUATION_FIT_JS, expr, {"bse": bse, "mcx": mcx})
        pts = _excel_window(bse, "2025-01-01")
        self.assertEqual(b["win"]["firstPoint"], "2025-03-05")
        self.assertEqual(b["win"]["n"], len(pts))
        if bse["latest"]["date"] == "2026-11-13":
            self.assertEqual(b["win"]["n"], 419)
        self.assertEqual(b["text"], f"data from 1 Jan 2025 · first point 5 Mar 2025 · {len(pts)} sessions")
        if b["fit"]:
            slope, intercept = _ols([x for _, x, _ in pts], [y for _, _, y in pts])
            self.assertAlmostEqual(b["fit"]["slope"], slope, places=6)
            self.assertAlmostEqual(b["fit"]["intercept"], intercept, places=4)
        self.assertTrue("2025-01-01" <= m["win"]["firstPoint"] <= "2025-01-10", m["win"]["firstPoint"])
        self.assertEqual((m["win"]["n"], m["win"]["modelledOut"], m["note"]), (len(_excel_window(mcx, "2024-11-01")), 0, ""))
        # Modelled MCX revenue (before 2 Sep 2024) stays out of the fit, and the note says so
        pts_e = _excel_window(mcx, "2024-06-01")
        self.assertEqual(early["win"]["n"], len(pts_e))
        self.assertGreater(early["win"]["modelledOut"], 0)
        self.assertEqual(early["win"]["modelledTo"], "2024-08-30")
        self.assertIn("modelled revenue", early["note"])
        self.assertGreater(early["win"]["firstPoint"], "2024-09-01")

    def test_date_input_validation(self):
        expr = """[
          ['2025-01-01', null, '2026-11-13', '2027-01-01', '2025-02-30', '2025-1-1', 'garbage', 20250101, '', undefined,
           '0002-01-01', '0202-01-01', '1899-12-31']   // years part typed into a date input
            .map(x => valuationInputOk('from', x, '2026-11-13')),
          valuationInputOk('from', '2027-01-01'),
          valuationInputsFor(DATA.d, DATA.o, 'bse', '2026-11-13'), valuationInputsFor(DATA.d, DATA.o, 'mcx', '2026-11-13'),
          valuationInputsFor(DATA.d, DATA.o, 'nse', '2026-11-13'),
        ]"""
        defaults = {"ex": {ex: {"adr": None, "g": 5, "pe0": 40, "pe1": 45, "pe2": 50, "w0": 45, "w1": 10, "w2": 45, "from": f}
                           for ex, f in (("bse", "2025-01-01"), ("mcx", "2024-11-01"), ("nse", None))}}
        saved = {"bse": {"from": "2025-02-30"}, "mcx": {"from": "2024-06-03"}, "nse": {"from": "2027-01-01"}}
        ok, no_latest, bse, mcx, nse = js_eval(VALUATION_JS, expr, {"d": defaults, "o": saved})
        self.assertEqual(ok, [True, True, True, False, False, False, False, False, False, False, False, False, False])
        self.assertTrue(no_latest)
        self.assertEqual((bse["v"]["from"], bse["edited"]), ("2025-01-01", []))   # not a date: ignored
        self.assertEqual((mcx["v"]["from"], mcx["edited"]), ("2024-06-03", ["from"]))
        self.assertEqual((nse["v"]["from"], nse["edited"]), (None, []))            # after the latest data: ignored
        # Clearing a date is an edit (all data); typing the default back removes it
        got = js_eval(VALUATION_JS, """(() => {
          const o = setValuationOverride({}, DATA, 'bse', 'from', null);
          return [o, setValuationOverride(o, DATA, 'bse', 'from', '2025-01-01'), valuationInputsFor(DATA, o, 'bse')];
        })()""", defaults)
        self.assertEqual(got[0], {"bse": {"from": None}})
        self.assertEqual(got[1], {})
        self.assertEqual((got[2]["v"]["from"], got[2]["edited"]), (None, ["from"]))

def _day(eod, revs, preds=None):
    cps = {}
    for i, label in enumerate(["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00"]):
        cps[label] = {"revenue": revs[i], "fraction": revs[i] / eod}
        if preds and label in preds:
            cps[label]["predicted_eod"] = preds[label]
    return {"date": "2026-10-15", "day_type": "normal", "eod_revenue": eod, "checkpoints": cps}


@unittest.skipUnless(NODE, "node not installed")
class LiveArchiveScoring(unittest.TestCase):
    DAY = _day(50.0, [10, 18, 25, 31, 38, 45, 50], {"12:00": 55.0})

    def test_fraction_interpolates_between_checkpoints(self):
        js = js_eval(LIVE_JS, "[dayFractionAt(DATA, 0), dayFractionAt(DATA, 75), dayFractionAt(DATA, 405)]", self.DAY)
        self.assertEqual(js[0], 0)
        self.assertAlmostEqual(js[1], (10 + 8 * 30 / 60) / 50, places=9)   # halfway 10:00 → 11:00
        self.assertEqual(js[2], 1)

    def test_missing_checkpoint_gives_no_fraction(self):
        d = json.loads(json.dumps(self.DAY))
        d["checkpoints"]["13:00"]["fraction"] = None
        self.assertIsNone(js_eval(LIVE_JS, "dayFractionAt(DATA, 300)", d))

    def test_model_and_share_of_day_errors(self):
        others = [_day(40.0, [8, 15, 20, 25, 30, 36, 40]), _day(60.0, [12, 21, 30, 37, 45, 54, 60])]
        js = js_eval(LIVE_JS, "[liveModelError(DATA.d, '12:00'), liveModelError(DATA.d, '14:00'), shareOfDayError(DATA.d, '12:00', DATA.o)]",
                     {"d": self.DAY, "o": others})
        self.assertAlmostEqual(js[0], 55 / 50 - 1, places=9)
        self.assertIsNone(js[1])                                      # no prediction recorded at 14:00
        self.assertAlmostEqual(js[2], (25 / 0.5) / 50 - 1, places=9)  # both others at 50 % by 12:00

    def test_session_progress_stops_at_the_close(self):
        got = js_eval(LIVE_JS + ["fmtElapsed", "fmtSessionProgress"],
                      "[fmtSessionProgress(305), fmtSessionProgress(405), fmtSessionProgress(435)]")
        self.assertEqual(got, ["5h 5m of 6h 45m", "full session (6h 45m)", "full session (6h 45m)"])

    def test_revenue_between_polls(self):
        polls = [{"elapsed_minutes": 30, "total_revenue": 6}, {"elapsed_minutes": 90, "total_revenue": 18}]
        js = js_eval(LIVE_JS, "[revenueAt(DATA, 15), revenueAt(DATA, 60), revenueAt(DATA, 120)]", polls)
        self.assertEqual(js, [3, 12, None])


def _path_day(frac_14, day_type="normal", date="2026-10-15"):
    """Archived day closing at 100 that had reached `frac_14` of it by 14:00 (285 min)."""
    d = _day(100.0, [5, 10, 15, 20, frac_14 * 100, 95, 100])
    d.update(day_type=day_type, date=date)
    return d


@unittest.skipUnless(NODE, "node not installed")
class LiveCards(unittest.TestCase):
    """Revenue Summary live cards: the Live Predictor's range and day pool, and the card model."""

    NORMAL = [_path_day(0.5), _path_day(0.6), _path_day(0.7)]
    EXPIRY = [_path_day(0.8, "expiry"), _path_day(0.9, "expiry")]
    POLL = {"captured_ist": "2026-10-26T14:00:00", "elapsed_minutes": 285, "total_revenue": 43.0,
            "options_revenue": 40.0, "futures_revenue": 1.0, "cash_revenue": 2.0,
            "predicted_eod": 70.0, "pred_method": "historical/normal/wd0"}
    LIVE = {"kind": "live", "isToday": True, "age": 3}
    CLOSED = {"kind": "closed", "isToday": True, "age": 200}

    def card(self, poll=None, status=None, daily=None, samples=None):
        hourly = {"date": "2026-10-26", "day_type": "normal",
                  "samples": samples if samples is not None else [{"elapsed_minutes": 0, "total_revenue": 5.0}, poll or self.POLL]}
        data = {"h": hourly, "hist": {"days": self.NORMAL + self.EXPIRY}, "daily": daily or [], "st": status or self.LIVE}
        return js_eval(LIVE_CARD_JS, "liveCardModel(DATA.h, DATA.hist, DATA.daily, DATA.st)", data)

    def test_range_is_revenue_over_share_quantiles(self):
        got = js_eval(LIVE_CARD_JS, "typicalPathRange(43, 285, DATA)", self.NORMAL + self.EXPIRY)
        # shares at 14:00: .5 .6 .7 .8 .9 → 90th pct .86, 10th pct .54
        self.assertAlmostEqual(got["lo"], 43 / 0.86, places=9)
        self.assertAlmostEqual(got["hi"], 43 / 0.54, places=9)
        # the headline estimate: revenue ÷ the median share (.7)
        self.assertAlmostEqual(got["mid"], 43 / 0.7, places=9)
        self.assertTrue(got["lo"] <= got["mid"] <= got["hi"])
        self.assertEqual(got["n"], 5)
        self.assertIsNone(js_eval(LIVE_CARD_JS, "typicalPathRange(43, 285, [])"))

    def test_day_pool_and_default_type(self):
        days = self.NORMAL + self.EXPIRY
        expr = ("[liveDayPool(DATA, 'normal').length, liveDayPool(DATA, 'expiry').length, liveDayPool(DATA, 'all').length,"
                " liveDayPool(DATA, 'normal', DATA[0]).length, liveDefaultType(DATA, 'normal'), liveDefaultType(DATA, 'expiry')]")
        # 3 normal days; 2 expiry days fall back to all 5; leaving one normal day out leaves 2, so all 4 others
        self.assertEqual(js_eval(LIVE_CARD_JS, expr, days), [3, 5, 5, 4, "normal", "all"])

    def test_live_card(self):
        c = self.card()
        lo, hi = 43 / (0.6 + 0.8 * 0.1), 43 / (0.5 + 0.2 * 0.1)   # normal days only: shares .5 .6 .7
        mid = 43 / 0.6                                              # the share-of-day estimate (median share)
        self.assertEqual((c["kind"], c["time"], c["booked"]), ("live", "14:00", 43.0))
        self.assertAlmostEqual(c["pred"], mid, places=9)
        self.assertEqual((c["predSource"], c["predModel"], c["poolType"]), ("share", 70.0, "normal"))
        self.assertEqual(c["modelMethod"], "Normal days, same weekday")
        self.assertAlmostEqual(c["range"]["lo"], lo, places=9)
        self.assertAlmostEqual(c["range"]["hi"], hi, places=9)
        self.assertEqual(c["range"]["n"], 3)
        self.assertIsNone(c["outsideRange"])
        self.assertAlmostEqual(c["pctOfClose"], 43 / mid, places=9)
        scale = max(43, mid, hi) * 1.06
        self.assertAlmostEqual(c["bar"]["fill"], 43 / scale * 100, places=9)
        self.assertAlmostEqual(c["bar"]["mark"], mid / scale * 100, places=9)
        self.assertAlmostEqual(c["bar"]["lo"], lo / scale * 100, places=9)
        self.assertEqual([s[0] for s in c["segs"]], ["Options", "Futures", "Cash"])

    def test_prediction_outside_range(self):
        self.assertEqual(self.card(dict(self.POLL, predicted_eod=90.0))["outsideRange"], "above")
        self.assertEqual(self.card(dict(self.POLL, predicted_eod=55.0))["outsideRange"], "below")

    def test_closed_session_before_and_after_the_official_close(self):
        before = self.card(status=self.CLOSED)
        self.assertEqual(before["kind"], "closed")
        self.assertIsNone(before["actual"])
        self.assertIsNotNone(before["range"])
        after = self.card(status=self.CLOSED, daily=[{"date": "2026-10-26", "total_rev": 75.0}])
        self.assertEqual(after["actual"], 75.0)
        self.assertAlmostEqual(after["predError"], (43 / 0.6) / 75 - 1, places=9)
        self.assertIsNone(after["range"])
        self.assertIsNone(after["pctOfClose"])
        self.assertIsNone(after["bar"]["lo"])
        self.assertAlmostEqual(after["bar"]["fill"], 75 / (75 * 1.06) * 100, places=9)
        # While the session is live, a same-day row does not count as its close
        self.assertIsNone(self.card(daily=[{"date": "2026-10-26", "total_rev": 75.0}])["actual"])

    def test_no_range_once_the_session_is_complete(self):
        # The pollers run to 16:30: from the 16:00 close every share is 1, so the range would collapse
        done = self.card(dict(self.POLL, captured_ist="2026-10-26T16:30:00", elapsed_minutes=435), status=self.CLOSED)
        self.assertTrue(done["sessionDone"])
        self.assertIsNone(done["range"])
        self.assertIsNone(done["outsideRange"])
        self.assertIsNone(done["bar"]["lo"])
        # past 16:00 every session has reached its close: the estimate is the booked figure
        self.assertEqual((done["booked"], done["pred"], done["predModel"]), (43.0, 43.0, 70.0))
        self.assertAlmostEqual(done["pctOfClose"], 1.0, places=9)
        self.assertFalse(self.card(status=self.CLOSED)["sessionDone"])   # polls stopped at 14:00: range kept

    def test_live_model_headline_without_history(self):
        hourly = {"date": "2026-10-26", "day_type": "normal", "samples": [self.POLL]}
        c = js_eval(LIVE_CARD_JS, "liveCardModel(DATA.h, {days: []}, [], DATA.st)", {"h": hourly, "st": self.LIVE})
        self.assertEqual((c["predSource"], c["pred"]), ("model", 70.0))

    def test_share_of_day_track(self):
        # each normal day has only 2 others of its type, so its pool is every other day:
        # .5 vs median(.6 .7 .8 .9) = .75, .6 vs median(.5 .7 .8 .9) = .75, .7 vs median(.5 .6 .8 .9) = .7
        got = js_eval(LIVE_CARD_JS, "shareOfDayTrack(DATA, 285, 'normal')", self.NORMAL + self.EXPIRY)
        self.assertEqual(got["n"], 3)
        self.assertAlmostEqual(got["mae"], (abs(.5 / .75 - 1) + abs(.6 / .75 - 1) + 0) / 3, places=9)
        self.assertIsNone(js_eval(LIVE_CARD_JS, "shareOfDayTrack([], 285, 'normal')"))

    def test_no_polls_and_no_feed(self):
        self.assertEqual(self.card(samples=[{"elapsed_minutes": 0, "total_revenue": 5.0}])["kind"], "none")
        self.assertEqual(js_eval(LIVE_CARD_JS, "liveCardModel(null, null, [])")["kind"], "unavailable")

    def test_close_known_from_the_views_rows(self):
        rows = [{"date": "2026-10-22"}, {"date": "2026-10-23"}]
        got = js_eval(LIVE_CARD_JS + ["liveCloseKnown"],
                      "[liveCloseKnown(DATA, '2026-10-23'), liveCloseKnown(DATA, '2026-10-26'), liveCloseKnown(DATA, null), liveCloseKnown(undefined, '2026-10-23')]", rows)
        self.assertEqual(got, [True, False, False, False])

    def test_actual_close_is_at_todays_rates(self):
        # BSE 23 Oct: ₹10.30 Cr at today's rates (the polls' basis) vs ₹10.81 Cr as charged
        data = {"h": {"date": "2026-10-23", "day_type": "normal", "samples": [self.POLL]},
                "hist": {"days": self.NORMAL}, "today": [{"date": "2026-10-23", "total_rev": 10.30}]}
        expr = ("(LIVE_CARD_CACHE.bse = { hourly: DATA.h, history: DATA.hist, closeRows: DATA.today },"
                " liveCardFor('bse'))")
        c = js_eval(LIVE_CARD_JS + ["liveStatus", "LIVE_STALE_MINUTES", "istDateOf", "parseUtcTs",
                                    "LIVE_CARD_CACHE", "liveCardFor"], expr, data)
        self.assertEqual(c["actual"], 10.30)
        self.assertAlmostEqual(c["predError"], (43 / 0.6) / 10.30 - 1, places=9)   # the share-of-day estimate vs the close

    def bar(self, ex, card, ctr=None, delayed=False):
        return js_eval(["liveBarReading"], f"(globalThis.liveCardTip = () => 'tip', liveBarReading('{ex}', DATA.c, DATA.k, {json.dumps(delayed)}))",
                       {"c": card, "k": ctr})

    def test_bar_shows_the_cards_reading(self):
        ctr = {"sessDate": "2026-10-26", "booked": 6.65, "pred": 10.54, "actual": None}
        live = self.bar("nse", self.card(), ctr)
        self.assertEqual((live["state"], live["time"], live["date"], live["partial"]), ("live", "14:00", "2026-10-26", False))
        self.assertEqual(live["rev"]["booked"], 43.0)
        self.assertAlmostEqual(live["rev"]["pred"], 43 / 0.6, places=9)
        self.assertEqual((live["ctr"]["booked"], live["ctr"]["pred"]), (6.65, 10.54))
        # the session over: no projection beside what was booked
        closed = self.bar("nse", self.card(status=self.CLOSED), ctr)
        self.assertEqual((closed["state"], closed["rev"]["booked"], closed["rev"]["pred"], closed["ctr"]["pred"]), ("over", 43.0, None, None))
        actual = self.bar("nse", self.card(status=self.CLOSED, daily=[{"date": "2026-10-26", "total_rev": 75.0}]), {**ctr, "actual": 11.4})
        self.assertEqual((actual["state"], actual["rev"]["booked"], actual["ctr"]["booked"]), ("final", 75.0, 11.4))
        # BSE with cash only: no projection from it, in the cell or its hover text
        cash = js_eval(["liveBarReading"], "(globalThis.liveCardTip = (ex, m) => String(m.pred), liveBarReading('bse', DATA, null))",
                       self.card(dict(self.POLL, options_revenue=0.0, cash_revenue=0.4)))
        self.assertEqual((cash["partial"], cash["rev"]["pred"], cash["rev"]["tip"]), (True, None, "null"))
        # a count from an earlier poll than the revenue is not shown beside it, unless it is the actual close
        old = {**ctr, "elapsed": 220, "time": "12:40"}
        late = self.bar("bse", self.card(), old)
        self.assertEqual((late["ctr"], late["noCtr"]), (None, "No contract count in the latest poll; the last one was at 12:40 IST"))
        self.assertEqual(self.bar("bse", self.card(), {**old, "actual": 11.4})["ctr"]["booked"], 11.4)
        self.assertIsNotNone(self.bar("nse", self.card(), {**ctr, "elapsed": 285})["ctr"])
        # MCX readings that stopped well before the close
        cut = self.bar("mcx", self.card(status={**self.CLOSED, "cut": True}))
        self.assertEqual((cut["state"], cut["time"], cut["rev"]["pred"]), ("cut", "14:00", None))
        # contracts of another session, or none in the polls: a dash, not a figure
        self.assertIsNone(self.bar("nse", self.card(), {**ctr, "sessDate": "2026-10-23"})["ctr"])
        self.assertIsNone(self.bar("nse", self.card(), {"kind": "nocontracts", "sessDate": "2026-10-26"})["ctr"])

    def test_bar_reads_directly_without_a_current_poll(self):
        stale = self.card(status={"kind": "stale", "isToday": True, "age": 40})
        for card in (stale, self.card(samples=[]), {"kind": "unavailable"}):
            with self.subTest(kind=card["kind"]):
                self.assertIsNone(self.bar("nse", card))
        # …and falls back to the delayed poll when the direct read fails
        delayed = self.bar("nse", stale, delayed=True)
        self.assertEqual((delayed["rev"]["booked"], delayed["state"], delayed["time"]), (43.0, "stale", "14:00"))

    def test_bar_cell(self):
        names = ["fmtNum", "fmtTradeDate", "LIVE_BAR_STATE", "LIVE_BAR_STATE_TIP", "liveBarCellHTML"]
        cell = lambda ex, r: js_eval(names, f"liveBarCellHTML('{ex}', DATA)", r)
        x = lambda b, p: {"booked": b, "pred": p, "tip": "how"}
        live = cell("nse", {"state": "live", "time": "13:00", "date": "2027-01-01", "rev": x(29.64, 45.8), "ctr": x(6.65, 10.54)})
        for want in ("Live 13:00", ">Projected<", ">29.6<", ">45.8<", ">6.65<", ">10.54<"):
            self.assertIn(want, live)
        over = cell("mcx", {"state": "over", "time": "23:57", "date": "2027-01-04", "rev": x(12.5, None), "ctr": None})
        self.assertIn("Session over, 4 Jan", over)
        self.assertIn(">—</span>", over)          # contracts not published: a dash
        self.assertNotIn("Projected", over)
        self.assertIn("Cash only so far", cell("bse", {"state": "live", "time": "15:40", "partial": True, "date": "2027-01-01", "rev": x(0.4, 0.5), "ctr": None}))
        # late and cash only: both are said
        both = cell("bse", {"state": "stale", "time": "13:10", "age": 50, "partial": True, "date": "2027-01-01", "rev": x(0.4, None), "ctr": None,
                            "noCtr": "No contract count in the latest poll"})
        for want in (">Delayed, 13:10, cash only<", "lb-state--warn", "Cash revenue only", 'title="No contract count in the latest poll"'):
            self.assertIn(want, both)
        cut = cell("mcx", {"state": "cut", "time": "15:00", "date": "2027-01-04", "rev": x(5.0, None), "ctr": None})
        self.assertIn(">Last read 15:00, 4 Jan<", cut)
        self.assertIn("lb-state--warn", cut)
        self.assertNotIn("Session over", cut)
        self.assertIn("No live feed", cell("mcx", None))

    def bar_run(self, nse, revenue, rows, ctr_rows=()):
        """updateLatestRevBanner's reading of NSE: `nse` its card, `revenue` /api/revenue's
        answer, `rows` the daily file, `ctr_rows` its contracts."""
        names = ["liveBarReading", "liveBarDayContracts", "liveBarLastDay", "updateLatestRevBanner", "normalizeTradeDateJS"]
        script = "\n".join(js_source(n) for n in names) + f"""
            const DATA = {json.dumps({"nse": nse, "revenue": revenue, "rows": rows, "ctr": list(ctr_rows)})};
            let BANNER_AT = 0, BANNER_SEQ = 0; const LIVE_BAR = {{}}, LIVE_CARD_EXCHANGES = ['nse'];
            globalThis.document = {{ getElementById: () => ({{}}) }};
            globalThis.fetch = async () => ({{ ok: true, json: async () => DATA.revenue }});
            const fetchLiveCardFiles = async () => {{}}, liveCardFor = () => DATA.nse, liveContractsCardFor = () => null;
            const liveCardTip = () => 'tip', istDateOf = () => '2026-10-26', renderLiveBar = () => {{}};
            const rawFor = () => ({{ daily_all: DATA.rows }}), todayRatesData = async () => rawFor();
            const contractsDailyRows = rs => DATA.ctr.filter(c => rs.some(r => r.date === c.date));
            updateLatestRevBanner().then(() => process.stdout.write(JSON.stringify(LIVE_BAR.nse)));"""
        out = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def test_carried_forward_reading_of_today_is_not_the_session_over(self):
        late = self.card(status={"kind": "stale", "isToday": True, "age": 40})
        rows = [{"date": "2026-10-23", "total_rev": 70.0}]
        direct = lambda **kw: {"nse": {"has_data": True, "total_revenue": 41.0, "trade_date": "26-Oct-2026", **kw}}
        got = self.bar_run(late, direct(stale_since="2026-10-26T05:30:00Z"), rows)
        self.assertEqual((got["state"], got["time"], got["rev"]["booked"]), ("stale", "14:00", 43.0))
        self.assertIsNotNone(got["rev"]["pred"])
        got = self.bar_run(late, direct(), rows)                                  # a fresh direct read still wins
        self.assertEqual((got["state"], got["rev"]["booked"]), ("live", 41.0))

    def test_finished_day_takes_its_contracts_from_the_daily_file(self):
        rows = [{"date": "2026-10-26", "total_rev": 75.0}]
        done = self.card(status=self.CLOSED, daily=rows)
        self.assertIsNone(self.bar_run(done, {}, rows)["ctr"])
        got = self.bar_run(done, {}, rows, [{"date": "2026-10-26", "total_rev": 11.4}])
        self.assertEqual((got["state"], got["rev"]["booked"], got["ctr"]["booked"]), ("final", 75.0, 11.4))

    def test_mcx_status(self):
        def st(now, closed=False, close="23:55", at="2027-01-04T20:15:00"):
            h = {"date": "2027-01-04", "close_ist": close, "session_closed": closed, "samples": [{"captured_ist": at}]}
            return js_eval(["MCX_STALE_MINUTES", "mcxLiveStatus"], f"mcxLiveStatus(DATA, Date.parse('{now}'))", h)["kind"]
        self.assertEqual(st("2027-01-04T14:50:00Z"), "live")                   # 20:20 IST
        self.assertEqual(st("2027-01-04T15:45:00Z"), "stale")                  # 21:15, last reading 20:15
        self.assertEqual(st("2027-01-04T14:50:00Z", closed=True), "closed")    # a part-day session
        late = "2027-01-04T23:30:00"
        self.assertEqual(st("2027-01-04T18:10:00Z", at=late), "live")          # 23:40, US on standard time
        self.assertEqual(st("2027-01-04T18:10:00Z", at=late, close="23:30"), "closed")
        self.assertEqual(st("2027-01-04T18:40:00Z", at=late), "closed")        # after midnight
        def cut(at, closed=False, now="2027-01-04T18:40:00Z"):
            h = {"date": "2027-01-04", "close_ist": "23:55", "session_closed": closed, "samples": [{"captured_ist": at}]}
            return js_eval(["MCX_STALE_MINUTES", "mcxLiveStatus"], f"mcxLiveStatus(DATA, Date.parse('{now}'))", h)["cut"]
        self.assertTrue(cut("2027-01-04T15:00:00"))                            # the readings stopped at 15:00
        self.assertFalse(cut(late))
        self.assertFalse(cut("2027-01-04T15:00:00", closed=True))              # the relay said that it had closed
        self.assertFalse(cut("2027-01-04T15:00:00", now="2027-01-04T10:00:00Z"))   # still open: delayed, not cut
        self.assertEqual(js_eval(["MCX_STALE_MINUTES", "mcxLiveStatus"], "mcxLiveStatus(null)")["kind"], "closed")

    def test_trade_date_forms(self):
        forms = ["2026-10-16T15:30:00", "16/10/26", "16/10/2026", "16-10-26", "16-10-2026", "16-Oct-2026"]
        got = js_eval(["normalizeTradeDateJS"], "DATA.map(normalizeTradeDateJS)", forms)
        self.assertEqual(got, ["2026-10-16"] * len(forms))


LIVE_CONTRACTS_JS = LIVE_CARD_JS + ["LIVE_CONTRACTS_MIN_DAYS", "LIVE_CONTRACTS_PER_CRORE", "liveContractsHourly",
                                   "liveContractsHistory", "liveContractsCardModel"]
CHECKPOINT_LABELS = ["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00"]


def _with_contracts(day, frac_14, eod=200_000_000):
    """`day` with a contracts curve (as live_common archives it) that had reached `frac_14` of its close by 14:00."""
    fr = [0.05, 0.1, 0.15, 0.2, frac_14, 0.95, 1.0]
    return dict(day, contracts={"eod": eod, "n_samples": 80, "checkpoints": {
        label: {"value": round(f * eod), "fraction": f} for label, f in zip(CHECKPOINT_LABELS, fr)}})


@unittest.skipUnless(NODE, "node not installed")
class LiveContractsCards(unittest.TestCase):
    """The live cards in F&O contracts (Revenue Summary's Contracts toggle): the polls' counts and the
    archive's contracts curves read through liveCardModel, on the revenue's curve until enough are archived."""

    NORMAL = LiveCards.NORMAL                      # revenue shares at 14:00: .5 .6 .7
    EXPIRY = LiveCards.EXPIRY
    POLL = dict(LiveCards.POLL, fo_contracts=120_000_000, opt_contracts=119_000_000, fut_contracts=1_000_000)

    def card(self, days, samples=None, status=None, close=None, day_type="normal"):
        hourly = {"date": "2026-10-26", "day_type": day_type,
                  "samples": samples if samples is not None else [{"elapsed_minutes": 0, "total_revenue": 5.0}, self.POLL]}
        data = {"h": hourly, "hist": {"days": days}, "close": close or [], "st": status or LiveCards.LIVE}
        return js_eval(LIVE_CONTRACTS_JS, "liveContractsCardModel(DATA.h, DATA.hist, DATA.close, DATA.st)", data)

    def test_polls_in_crore_of_contracts(self):
        got = js_eval(LIVE_CONTRACTS_JS, "liveContractsHourly(DATA).samples", {"samples": [
            self.POLL, dict(LiveCards.POLL, elapsed_minutes=290),                      # no count: left out
            dict(self.POLL, elapsed_minutes=295, fo_contracts=25_000_000, opt_contracts=25_000_000, fut_contracts=None)]})
        self.assertEqual([s["elapsed_minutes"] for s in got], [285, 295])
        self.assertEqual((got[0]["total_revenue"], got[0]["options_revenue"], got[0]["futures_revenue"]), (12.0, 11.9, 0.1))
        self.assertIsNone(got[1]["futures_revenue"])                                   # BSE: one count, all options
        self.assertEqual([got[0][k] for k in ("cash_revenue", "predicted_eod")], [None, None])

    def test_revenue_curve_until_three_sessions_of_the_type(self):
        c = self.card(self.NORMAL + self.EXPIRY)                                       # no contracts archived yet
        self.assertEqual((c["unit"], c["kind"], c["booked"]), ("contracts", "live", 12.0))
        self.assertAlmostEqual(c["pred"], 12.0 / 0.6, places=9)                        # revenue's median share
        self.assertEqual(c["curve"], {"from": "revenue", "have": 0, "type": "normal"})
        self.assertIsNone(c["predModel"])
        self.assertEqual([s[0] for s in c["segs"]], ["Options", "Futures"])
        # two normal sessions with contracts are not yet enough
        two = [_with_contracts(self.NORMAL[0], 0.4), _with_contracts(self.NORMAL[1], 0.45), self.NORMAL[2]]
        self.assertEqual(self.card(two + self.EXPIRY)["curve"]["have"], 2)

    def test_own_curve_from_three_sessions(self):
        days = [_with_contracts(d, f) for d, f in zip(self.NORMAL, (0.4, 0.45, 0.5))] + self.EXPIRY
        c = self.card(days)
        self.assertIsNone(c["curve"])
        self.assertAlmostEqual(c["pred"], 12.0 / 0.45, places=9)                       # contracts' median share
        self.assertAlmostEqual(c["range"]["lo"], 12.0 / (0.45 + 0.8 * 0.05), places=9)
        self.assertEqual(c["poolType"], "normal")
        # an expiry day has no contracts sessions of its type: back on revenue's expiry curve (all days, 2 < 3)
        self.assertEqual(self.card(days, day_type="expiry")["curve"]["type"], "expiry")

    def test_archive_in_crore_of_contracts(self):
        got = js_eval(LIVE_CONTRACTS_JS, "liveContractsHistory(DATA).days",
                      {"days": [_with_contracts(self.NORMAL[0], 0.4), self.NORMAL[1]]})
        self.assertEqual(len(got), 1)                                                  # a day without a curve is left out
        self.assertEqual(got[0]["eod_revenue"], 20.0)
        self.assertEqual(got[0]["checkpoints"]["14:00"], {"revenue": 8.0, "fraction": 0.4})

    def test_actual_close_from_the_contracts_rows(self):
        c = self.card(self.NORMAL, status=LiveCards.CLOSED, close=[{"date": "2026-10-26", "total_rev": 15.0}])
        self.assertEqual(c["actual"], 15.0)
        self.assertAlmostEqual(c["predError"], (12.0 / 0.6) / 15.0 - 1, places=9)

    def test_hover_text_in_each_unit(self):
        names = LIVE_CONTRACTS_JS + ["LIVE_CARD_UNITS", "liveCardTip", "fmtNum", "flagTags", "rxSignedPct"]
        data = {"h": {"date": "2026-10-26", "day_type": "normal", "samples": [self.POLL]},
                "hist": {"days": self.NORMAL + self.EXPIRY}, "st": LiveCards.LIVE}
        ctr = js_eval(names, "liveCardTip('nse', liveContractsCardModel(DATA.h, DATA.hist, [], DATA.st))", data)
        rev = js_eval(names, "liveCardTip('nse', liveCardModel(DATA.h, DATA.hist, [], DATA.st))", data)
        self.assertIn("Projected full day 20.00 Cr contracts", ctr)
        self.assertIn("Options 11.90 · Futures 0.10 Cr contracts", ctr)
        self.assertIn("The shares are revenue's", ctr)
        self.assertNotIn("₹", ctr)
        self.assertIn("Options ₹40.00 · Futures ₹1.00 · Cash ₹2.00 Cr", rev)
        self.assertIn("Typical range ₹63.2 Cr to ₹82.7 Cr (n 3)", rev)   # 43 ÷ .68 and 43 ÷ .52 (LiveCards.test_live_card)

    def test_mcx_uses_its_own_projection(self):
        poll = {"elapsed_minutes": 240, "captured_ist": "2027-01-04T13:00:20", "total_revenue": 4.0, "options_revenue": 3.2,
                "futures_revenue": 0.8, "cash_revenue": None, "predicted_eod": 12.5, "pred_method": "mcx_relay", "uncertainty_pct": 18.0,
                "fo_contracts": 5_600_000, "opt_contracts": 5_300_000, "fut_contracts": 300_000, "predicted_contracts": 16_000_000}
        data = {"h": {"date": "2027-01-04", "samples": [poll]}, "st": {"kind": "live", "isToday": True, "age": 3}}
        names = LIVE_CONTRACTS_JS + ["LIVE_CARD_UNITS", "liveCardTip", "fmtNum", "flagTags", "rxSignedPct"]
        got = js_eval(names, "(() => { const r = liveCardModel(DATA.h, undefined, [], DATA.st), c = liveContractsCardModel(DATA.h, undefined, [], DATA.st);"
                             " return { r: [r.booked, r.pred, r.range], c: [c.booked, c.pred, c.curve], rt: liveCardTip('mcx', r), ct: liveCardTip('mcx', c) }; })()", data)
        self.assertEqual(got["r"], [4.0, 12.5, None])
        self.assertEqual(got["c"], [0.56, 1.6, None])
        self.assertIn("give or take about 18 %", got["rt"])
        self.assertIn("each scaled up as the relay's turnover projection", got["ct"])

    def test_no_counts_in_the_polls(self):
        bare = [{"elapsed_minutes": 0, "total_revenue": 5.0}, LiveCards.POLL]
        self.assertEqual(self.card(self.NORMAL, samples=bare)["kind"], "nocontracts")
        self.assertEqual(self.card(self.NORMAL, samples=bare[:1])["kind"], "none")
        self.assertEqual(js_eval(LIVE_CONTRACTS_JS, "liveContractsCardModel(null, null, [])")["kind"], "unavailable")


@unittest.skipUnless(NODE, "node not installed")
class QuarterLabels(unittest.TestCase):
    def test_shift_and_short_range(self):
        js = js_eval(["shiftQuarter", "shortQuarterRange"],
                     "[shiftQuarter('Q3 FY 2027', -1), shiftQuarter('Q1 FY 2027', -1), shiftQuarter('Q3 FY 2027', -4), shiftQuarter('Q4 FY 2027', 1),"
                     " shortQuarterRange(['Q2 FY 2026', 'Q3 FY 2026']), shortQuarterRange(['Q4 FY 2026', 'Q1 FY 2027']), shortQuarterRange(['Q3 FY 2026'])]")
        self.assertEqual(js, ["Q2 FY 2027", "Q4 FY 2026", "Q3 FY 2026", "Q1 FY 2028",
                              "Q2–Q3 FY26", "Q4 FY26–Q1 FY27", "Q3 FY26"])


@unittest.skipUnless(NODE, "node not installed")
class RevenueSummaryMonths(unittest.TestCase):
    """Revenue Summary shows three months (current, previous, the month before) ahead
    of Avg 6M; the market-share panel's are the latest three every exchange has."""

    def test_default_months_are_latest_three_across_year_boundaries(self):
        # Ends in January (calendar wrap: Jan, Dec, Nov) and, one month later, in April (FY wrap)
        months = ["FY 2026 October", "FY 2026 November", "FY 2026 December", "FY 2026 January",
                  "FY 2026 February", "FY 2026 March", "FY 2027 April"]
        expr = "[4, 7, 2, 1].map(n => defaultMonthIdxs(n).map(i => DATA[i]))"
        got = js_eval(["defaultMonthIdxs"], expr, months)
        self.assertEqual(got[0], ["FY 2026 January", "FY 2026 December", "FY 2026 November"])
        self.assertEqual(got[1], ["FY 2027 April", "FY 2026 March", "FY 2026 February"])
        # Too few months: the missing rows repeat the oldest, as the second row always did
        self.assertEqual(got[2], ["FY 2026 November", "FY 2026 October", "FY 2026 October"])
        self.assertEqual(got[3], ["FY 2026 October"] * 3)

    def _raw(self, daily_by_month, modelled=()):
        """Raw dashboard file: daily rows and the pipelines' monthly sums of them."""
        daily, monthly = [], []
        for month, revs in daily_by_month.items():
            rows = [{"fy_month": month, "total_rev": t, "opt_rev": t * 0.8, "fut_rev": t * 0.2}
                    for t in revs]
            daily += rows
            row = {"month": month, "days": len(rows),
                   **{f: sum(r[f] for r in rows) for f in ("total_rev", "opt_rev", "fut_rev")}}
            if month in modelled:
                row["modelled_days"] = len(rows)
            monthly.append(row)
        return {"daily_all": daily, "monthly": monthly}

    def test_market_share_periods_are_those_every_exchange_has(self):
        # MCX has 1 Jan before NSE and BSE: no January row, and December stays December
        m = lambda *names: {"monthly": [{"month": n} for n in names]}
        nse = m("FY 2027 October", "FY 2027 November", "FY 2027 December")
        mcx = m("FY 2027 November", "FY 2027 December", "FY 2027 January")
        names = lambda raws: [x["month"] for x in js_eval(["msSharedPeriods"], "msSharedPeriods(DATA, 'monthly', 'month')", raws)]
        self.assertEqual(names([nse, mcx]), ["FY 2027 November", "FY 2027 December"])
        self.assertEqual(names([mcx, nse]), ["FY 2027 November", "FY 2027 December"])     # whichever is ahead
        self.assertEqual(names([nse]), ["FY 2027 October", "FY 2027 November", "FY 2027 December"])
        self.assertEqual(names([nse, {}]), [])


LAST_FIVE_JS = ["EXPIRY_RULES", "EXPIRY_DOW_NAMES", "expiryRuleFor", "isScheduledExpiry", "EQUITY_HOLIDAYS", "isExchangeHoliday", "expiryCanTrade", "computeWeekExpiryDates",
                "EXPIRY_DATES_CACHE", "expiryDateSet", "getRevFieldObj", "WEEKDAYS", "MONTHS_SHORT", "fmtNum",
                "L5_DAY_MS", "l5DayAfter", "lastFiveBreakdown", "l5Date", "l5MixNote", "lastFiveTitle"]


class LastFiveDays(unittest.TestCase):
    """The "Last 5 Days" hover: BSE, 2–11 Nov 2026, Tue 10 Nov a holiday, so the window
    holds two Wednesdays (pre-expiry before the Thursday expiry) and no Tuesday."""
    ROWS = [("2026-11-02", "Monday", 9.14), ("2026-11-03", "Tuesday", 9.25), ("2026-11-04", "Wednesday", 36.37),
            ("2026-11-05", "Thursday", 53.79), ("2026-11-06", "Friday", 12.80), ("2026-11-09", "Monday", 11.06),
            ("2026-11-11", "Wednesday", 36.63)]

    def run_js(self, exchange="bse"):
        daily = [{"date": d, "day": w, "total_rev": v, "opt_rev": v / 2} for d, w, v in self.ROWS]
        expr = f"""(() => {{
          const b = lastFiveBreakdown('total', [{{ exchange: '{exchange}', daily_all: DATA.daily }}]);
          return {{ b: b[0], opt: lastFiveBreakdown('options', [{{ exchange: '{exchange}', daily_all: DATA.daily }}])[0],
                   title: lastFiveTitle(b) }};
        }})()"""
        return js_eval(LAST_FIVE_JS, expr, {"daily": daily})

    def test_sessions_tags_and_weekday_mix(self):
        js = self.run_js()
        b = js["b"]
        self.assertEqual([s["date"] for s in b["last5"]],
                         ["2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09", "2026-11-11"])
        # Wed 11 is the latest row: pre-expiry because Thu 12 is BSE's scheduled expiry
        self.assertEqual([s["tag"] for s in b["last5"]], ["pre-expiry", "expiry", "", "", "pre-expiry"])
        self.assertEqual(b["repeats"], [{"day": "Wednesday", "n": 2}])
        self.assertEqual(b["missing"], ["Tuesday"])
        self.assertEqual(b["holidays"], ["2026-11-10"])
        self.assertAlmostEqual(b["avgLast5"], (36.37 + 53.79 + 12.80 + 11.06 + 36.63) / 5, places=9)

    def test_latest_weekdays_average(self):
        """One of each weekday: the latest Monday … Friday, as the "Mon–Fri Avg (Latest)" row."""
        js = self.run_js()
        b = js["b"]
        self.assertEqual([s["date"] for s in b["latest"]],
                         ["2026-11-09", "2026-11-03", "2026-11-11", "2026-11-05", "2026-11-06"])
        self.assertAlmostEqual(b["avgLatest"], (11.06 + 9.25 + 36.63 + 53.79 + 12.80) / 5, places=9)
        self.assertAlmostEqual(js["opt"]["avgLatest"], b["avgLatest"] / 2, places=9)   # segment field

    def test_title_text(self):
        title = self.run_js()["title"]
        self.assertIn("Wed 11 Nov · 36.63 (pre-expiry)", title)
        self.assertIn("Wednesday twice, no Tuesday (10 Nov holiday)", title)
        self.assertIn("avg ₹24.71 Cr", title)

    def test_no_tags_without_an_expiry_rule(self):
        b = self.run_js("mcx")["b"]
        self.assertEqual({s["tag"] for s in b["last5"]}, {""})


if __name__ == "__main__":
    unittest.main()
