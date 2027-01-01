"""The VIX tab's what-if slider (dashboard/js/23-vix-whatif.js)."""
import unittest

from helpers import NODE, js_eval
import trading_calendar as tc

JS = ["MONTHS_SHORT", "EQUITY_HOLIDAYS", "isExchangeHoliday", "MCX_HOLIDAYS", "VIX_MA", "vixBase", "FEE_FWD_FIELDS",
      "PREDICTOR_SEGMENTS", "shiftQuarter", "predictorNextIso", "quarterEndIso", "predictorContext", "predictorScenario",
      "vixWiSessions", "vixWiQuarter", "vixWiBase", "vixWiScenario", "vixWiModel"]
NOTE_JS = ["MONTHS_SHORT", "fmtNum", "fmtLongDate", "vixWiFeeNote"]
STUB = "globalThis.ENRICHED_DATA = {}, "
BSE_FEES = {"before": {"fut": 0, "opt": 3250, "cash": 375}, "forward": {"fut": 0, "opt": 3550, "cash": 300},
            "changes": [{"product": "opt", "effective_from": "2027-01-01", "from_rate": 3250, "to_rate": 3550},
                        {"product": "cash", "effective_from": "2027-01-01", "from_rate": 375, "to_rate": 300}]}


def bse_rows(dates, opt=32500, cash=10000, rates=(3250, 375)):
    return [{"date": d, "fy_quarter": "Q3 FY 2027", "futures_turnover": 0, "options_premium_turnover": opt, "cash_traded_value": cash,
             "fut_rev": 0, "opt_rev": opt * rates[0] * 2e-7, "cash_rev": cash * rates[1] * 2e-7,
             "total_rev": (opt * rates[0] + cash * rates[1]) * 2e-7} for d in dates]


def raw(rows, days):
    seg = {k: sum(r[k] for r in rows) for k in ("fut_rev", "opt_rev", "cash_rev", "total_rev")}
    return {"daily_all": rows, "summary": {"current_quarter": "Q3 FY 2027"}, "fee_pricing": BSE_FEES, "special_sessions": [],
            "quarterly": [{"quarter": "Q4 FY 2026", "days": 62, "total_rev": 900},
                          {"quarter": "Q3 FY 2027", "days": days, **seg}]}


DEC = [f"2026-12-{d:02d}" for d in (1, 2, 3, 4, 7, 8, 9, 10, 11, 14)]


@unittest.skipUnless(NODE, "node not installed")
class VixWhatIf(unittest.TestCase):
    def test_sessions_match_the_pipelines_calendar(self):
        for ex in ("nse", "bse", "mcx"):
            for label, last in (("Q4 FY 2027", "2026-12-31"), ("Q1 FY 2028", "2027-03-31"), ("Q3 FY 2028", "2027-10-12")):
                want, _ = tc.quarter_sessions(ex, label, 0, last)
                got = js_eval(JS, f"{STUB}vixWiSessions('{ex}', '{last}', quarterEndIso('{label}')).n")
                self.assertEqual(got, want, (ex, label))

    def test_quarter_under_way_is_the_predictors(self):
        q = js_eval(JS, STUB + "vixWiQuarter('bse', DATA, {pnl_predictor: {quarter: 'Q3 FY 2027', expected_trading_days: 22}})", raw(bse_rows(DEC), 10))
        self.assertFalse(q["next"])
        self.assertEqual((q["ctx"]["n"], q["ctx"]["days"], q["ctx"]["cq"]["quarter"]), (10, 22, "Q3 FY 2027"))
        self.assertAlmostEqual(q["ctx"]["bankedTotal"], 10 * (21.125 + 0.75))

    def test_finished_quarter_rolls_to_the_next(self):
        q = js_eval(JS, STUB + "vixWiQuarter('bse', DATA, {pnl_predictor: {quarter: 'Q3 FY 2027', expected_trading_days: 10}})", raw(bse_rows(DEC), 10))
        self.assertTrue(q["next"])
        ctx = q["ctx"]
        self.assertEqual((ctx["cq"]["quarter"], ctx["n"], ctx["bankedTotal"], ctx["special"], q["end"]), ("Q4 FY 2027", 0, 0, 0, "2027-03-31"))
        self.assertEqual(ctx["days"], tc.quarter_sessions("bse", "Q4 FY 2027", 0, "2026-12-31")[0])
        self.assertEqual((ctx["prev"]["quarter"], ctx["ly"]["quarter"]), ("Q3 FY 2027", "Q4 FY 2026"))

    def test_base_at_the_fees_ahead(self):
        base = "vixWiBase('bse', DATA.rows, ['opt', 'fut', 'cash'], DATA.fp, {next: %s, last: '%s', end: '%s', ctx: {cq: {quarter: 'Q4 FY 2027'}}})"
        rows = bse_rows(DEC)
        full = js_eval(JS, STUB + base % ("true", "2026-12-31", "2027-03-31"), {"rows": rows, "fp": BSE_FEES})
        self.assertAlmostEqual(full["seg"]["opt"], 32500 * 3550 * 2e-7)
        self.assertAlmostEqual(full["seg"]["cash"], 10000 * 300 * 2e-7)
        self.assertAlmostEqual(full["paid"], 21.875)
        self.assertEqual(full["from"], "2027-01-01")
        # every session ahead comes before the change: as published, and no note
        none = js_eval(JS, STUB + base % ("false", "2026-12-14", "2026-12-31"), {"rows": rows, "fp": BSE_FEES})
        self.assertAlmostEqual(none["adr"], 21.875)
        self.assertIsNone(none["from"])
        # half of them after it: half the step
        half = js_eval(JS, STUB + base % ("false", "2026-12-29", "2027-01-04"), {"rows": rows, "fp": BSE_FEES})
        self.assertAlmostEqual(half["adr"], (full["adr"] + none["adr"]) / 2)
        # sessions already at the new fees are not stepped up again
        new = js_eval(JS, STUB + base % ("false", "2027-01-20", "2027-03-31"), {"rows": bse_rows(DEC, rates=(3550, 300)), "fp": BSE_FEES})
        self.assertAlmostEqual(new["adr"], new["paid"])
        self.assertIsNone(new["from"])

    def test_fee_note_says_whether_the_tab_has_the_change(self):
        row = {"ex": "bse", "base": {"from": "2027-01-01", "paid": 22.43, "adr": 24.27}}
        on, ahead, none = js_eval(NOTE_JS, "DATA.map(r => vixWiFeeNote([r]))", [
            {**row, "tab": 24.27}, {**row, "tab": 22.43}, {**row, "tab": 24.27, "base": {"from": None, "paid": 24, "adr": 24}}])
        self.assertEqual(on, "The whole tab has BSE at its fees from 1 Jan 2027: its last 45 sessions brought in ₹22.4 Cr a day as charged, ₹24.3 Cr at these fees.")
        self.assertIn("the rest of the tab is at today's fees", ahead)
        self.assertEqual(none, "")

    def test_level_to_quarter(self):
        ctx = {"segs": ["opt", "fut"], "n": 40, "banked": {"opt": 400, "fut": 100}, "bankedTotal": 500, "cq": {"quarter": "Q4 FY 2027"}}
        e = {"ex": "mcx", "q": {"ctx": ctx}, "base": {"seg": {"opt": 8, "fut": 2}, "adr": 10}, "beta": 1, "inputs": {"days": 60}, "prev": 600, "ly": None}
        m, avg, mixed = js_eval(JS, STUB + "[vixWiModel([DATA], 30, 15, 15), vixWiModel([DATA], 15, 15, 15),"
                                " vixWiModel([DATA, {...DATA, q: {ctx: {...DATA.q.ctx, cq: {quarter: 'Q3 FY 2027'}}}}], 30, 15, 15)]", e)
        self.assertAlmostEqual(m["adr"], 20)                    # twice the VIX at β 1
        self.assertAlmostEqual(m["txn"], 500 + 20 * 20)
        self.assertAlmostEqual(m["txnNow"], 500 + 20 * 10)
        self.assertAlmostEqual(m["point"], 20 * 10 / 15)
        self.assertEqual((m["rest"], m["prev"], m["ly"]), (20, 600, None))
        self.assertEqual(m["rows"][0]["at"]["v"], {"days": 60, "opt": 16, "fut": 4})   # what the Predictor is sent
        self.assertAlmostEqual(avg["adr"], 10)                 # at the 45-day average VIX, the 45-session ADR
        self.assertEqual((mixed["quarter"], mixed["txn"], mixed["point"]), (None, None, None))   # never one sum over two quarters

    def test_undo_never_overwrites_a_later_edit(self):
        names = ["PREDICTOR_PRESET_PCT", "VIXWI", "vixWiSentHolds", "vixWiUndo"]
        undo = '''(stored => {
          const writes = [], out = {};
          globalThis.readPredictorSaved = () => stored;
          globalThis.writePredictorSaved = (...a) => writes.push(a);
          globalThis.buildRevenuePredictor = () => {};
          VIXWI.sent = { ex: 'nse', quarter: 'Q4 FY 2027', had: { v: { tax: 20 }, spread: 10 }, saved: JSON.stringify(DATA.sent) };
          vixWiUndo({ querySelector: () => ({ focus() {}, set textContent(x) { out.text = x; } }) });
          return { writes, text: out.text, sent: VIXWI.sent };
        })'''
        sent = {"quarter": "Q4 FY 2027", "v": {"tax": 20, "opt": 60}, "spread": 10}
        edited = {**sent, "v": {"tax": 25, "opt": 60}}
        same, later = js_eval(names, f"[{undo}(DATA.sent), {undo}(DATA.edited)]", {"sent": sent, "edited": edited})
        self.assertEqual(same["writes"], [["nse", "Q4 FY 2027", {"tax": 20}, 10]])
        self.assertEqual(later["writes"], [])   # edited in another browser tab: left alone
        self.assertTrue(later["text"].startswith("Not undone"))
        self.assertIsNone(later["sent"])


if __name__ == "__main__":
    unittest.main()
