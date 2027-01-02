"""dashboard/js/36-brokers-inputs.js: the brokers' inputs saved for everyone, over the engine's
published defaults: what everyone sees, what a save sends, which edits a newer save drops, and the
PAT Predictor's saved inputs in the Valuation Model's ADR method."""

import unittest

from helpers import NODE, ROOT, js_eval
from test_broker_pat import PAT, ValuationFitMismatch, vectors
from test_dashboard_models import js_eval_async

T1, T2 = "2027-01-02T10:00:00+00:00", "2027-01-03T10:00:00+00:00"
RULES = list(dict.fromkeys(ValuationFitMismatch.NAMES + ["parseFYQuarter", "brkSavedRow", "brkSharedDefaults", "brkInputsToSave", "brkValSetOverride"]))
MODEL = list(dict.fromkeys(RULES + PAT + ["fmtNum", "brkPatShort", "BRK_PAT_STATES", "brkPatState", "brkPatStateOf", "brkPatTargetFy", "brkPatDefaults", "brkPatInp",
                                          "brkPatGrowthText", "brkPatInputsText"]))
PUBLISHED = {"adr": 22.7, "adrQ": "Q3 FY 2027", "w0": 20, "w1": 30, "w2": 50, "regBase": 0, "regBand": 1, "ratBase": 0, "ratBand": 1, "from": None,
             "g": 4, "gm": 12.7, "g29": 4, "gm29": 12.7, "pe0": 44.3, "pe1": 50, "pe2": 55.7, "disc": 20, "today": 5}


def shared(inputs=None, at=T1, by="ravi@tuskinvest.com"):
    return {"can_save": True, "saved": {"GROWW": {"inputs": inputs or {}, "updated_at": at, "updated_by": by}}}


@unittest.skipUnless(NODE, "node not installed")
class SavedOverThePublished(unittest.TestCase):
    def defaults(self, s):
        return js_eval(RULES, "brkSharedDefaults('GROWW', { ex: { GROWW: DATA.p } }, DATA.s)", {"p": PUBLISHED, "s": s})

    def test_saved_values_are_what_everyone_sees(self):
        d = self.defaults(shared({"pe0": 40, "pe1": 48, "pe2": 56, "adr": 25, "adrQ": "Q4 FY 2027"}))
        self.assertEqual(d["ex"]["GROWW"], {**PUBLISHED, "pe0": 40, "pe1": 48, "pe2": 56, "adr": 25, "adrQ": "Q4 FY 2027"})
        self.assertEqual((d["file"]["ex"]["GROWW"], d["can_save"], d["sharedError"]), (PUBLISHED, True, None))

    def test_unusable_and_unread_saves(self):
        d = self.defaults(shared({"pe1": "48", "regBase": 0.7, "adr": 25, "g": 5}))   # the estimate has no quarter
        self.assertEqual(d["ex"]["GROWW"], {**PUBLISHED, "g": 5})
        self.assertEqual(d["saved"]["GROWW"]["bad"], ["adr", "regBase", "pe1"])
        for s, error in (({"error": "HTTP 502"}, "HTTP 502"), (None, "not loaded")):
            d = self.defaults(s)
            self.assertEqual((d["ex"]["GROWW"], d["sharedError"], d["can_save"]), (PUBLISHED, error, False))

    def test_a_blank_estimate_is_saved_as_one(self):
        d = self.defaults(shared({"adr": None}))
        self.assertEqual((d["ex"]["GROWW"]["adr"], d["ex"]["GROWW"]["adrQ"]), (None, None))


@unittest.skipUnless(NODE, "node not installed")
class WhatASaveSends(unittest.TestCase):
    def send(self, saved, mine, published=PUBLISHED):
        return js_eval(RULES, """(() => { const d = brkSharedDefaults('GROWW', { ex: { GROWW: DATA.p } }, DATA.s), u = brkValInputsFor(d.ex.GROWW, { GROWW: DATA.o }, 'GROWW');
          return brkInputsToSave(d.saved.GROWW, u.v, u.edited, DATA.p); })()""", {"p": published, "s": shared(saved), "o": mine})

    def test_edits_go_over_what_is_saved(self):
        self.assertEqual(self.send({"g": 5, "disc": 18}, {"g": 6}), {"g": 6, "disc": 18})
        self.assertEqual(self.send({}, {"adr": 24, "adrQ": "Q4 FY 2027"}), {"adr": 24, "adrQ": "Q4 FY 2027"})
        self.assertEqual(self.send({"adr": 25, "adrQ": "Q3 FY 2027"}, {"adr": None}), {"adr": None})

    def test_weights_and_pes_go_three_together(self):
        self.assertEqual(self.send({}, {"w0": 30, "w1": 20}), {"w0": 30, "w1": 20, "w2": 50})
        self.assertEqual(self.send({}, {"pe1": 48}), {"pe0": 44.3, "pe1": 48, "pe2": 55.7})

    def test_back_to_the_published_value_follows_the_engine_again(self):
        self.assertEqual(self.send({"g": 5, "pe0": 44.3, "pe1": 48, "pe2": 55.7}, {"g": 4, "pe1": 50}), {})

    def test_inputs_whose_defaults_did_not_load_are_kept(self):
        val_only = {k: v for k, v in PUBLISHED.items() if k not in ("g", "gm", "g29", "gm29", "pe0", "pe1", "pe2", "disc", "today")}
        saved = {"g": 5, "pe0": 40, "pe1": 48, "pe2": 56}
        self.assertEqual(self.send(saved, {"regBase": 1}, val_only), {**saved, "regBase": 1})

    def test_nothing_unusable_goes_back(self):
        self.assertEqual(self.send({"regBase": 0.7, "odd": 1, "g": 5}, {"today": 6}), {"g": 5, "today": 6})


@unittest.skipUnless(NODE, "node not installed")
class BrowserEdits(unittest.TestCase):
    NAMES = RULES + ["BRK_VAL_STORAGE_KEY", "BRK_INPUTS_BASE_KEY", "VALUATION_BASE_KEY", "brkValReadOverrides", "brkValWriteOverrides", "readValuationBase", "setValuationBase",
                     "valuationBaseAfter", "valuationSavedAt", "valuationSplitEdits", "brkLoadShared"]
    PAGE = """
      const store = {}; globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
      globalThis.VALUATION_NOTES = {}; globalThis.VALUATION_SHARED = DATA.s1; globalThis.loadValuationShared = async () => VALUATION_SHARED;
    """

    def test_a_newer_save_drops_the_edits_made_before_it(self):
        got = js_eval_async(self.NAMES, self.PAGE + """
          brkValWriteOverrides({ GROWW: { g: 7, pe1: 48 }, ANGELONE: { w0: 30 } });
          await brkLoadShared(); const kept = brkValReadOverrides();
          VALUATION_SHARED = DATA.s2; await brkLoadShared();
          return { kept, left: brkValReadOverrides(), base: JSON.parse(store.brk_valuation_inputs_base_v1), notes: VALUATION_NOTES, exchanges: store.valuation_inputs_base_v1 ?? null };""",
                            {"s1": shared(at=T1), "s2": shared({"g": 7}, at=T2)})
        self.assertEqual(got["kept"], {"GROWW": {"g": 7, "pe1": 48}, "ANGELONE": {"w0": 30}})   # on the save in use
        self.assertEqual((got["left"], got["base"]), ({"ANGELONE": {"w0": 30}}, {"ANGELONE": None}))
        self.assertEqual(got["notes"], {"GROWW": {"kind": "dropped", "by": "ravi@tuskinvest.com", "at": T2, "keys": ["pe1"]}})   # g is what was saved
        self.assertIsNone(got["exchanges"])   # the exchanges' edits are apart

    def test_an_unread_save_drops_nothing(self):
        got = js_eval_async(self.NAMES, self.PAGE + """
          VALUATION_SHARED = { error: 'HTTP 502' }; brkValWriteOverrides({ GROWW: { g: 7 } }); await brkLoadShared(); const a = brkValReadOverrides();
          VALUATION_SHARED = DATA.s1; await brkLoadShared(); return [a, brkValReadOverrides()];""", {"s1": shared(at=T1)})
        self.assertEqual(got, [{"GROWW": {"g": 7}}, {"GROWW": {"g": 7}}])


@unittest.skipUnless(NODE, "node not installed")
class PatInputsInTheValuation(unittest.TestCase):
    """The PAT inputs, saved or edited, move the Valuation Model's ADR method as the PAT Predictor's own target."""

    def leg(self, doc, saved=None, mine=None, rows=None):
        X = {"days": ValuationFitMismatch.DAYS, "inputs": {"all": {k: {"value": v} for k, v in ValuationFitMismatch.PUB.items()}},
             "common": {"band": {"value": 0.1}, "adr_now": {"value": 22.9}}, "weight": {m: {"value": w} for m, w in (("regression", 0.2), ("ratio", 0.3), ("adr", 0.5))},
             "sum": {"all": {"adr": {s: {"value": x, "rule": ""} for s, x in (("bear", 1), ("base", 2), ("bull", 3))}}}}
        return js_eval(MODEL, """(() => { globalThis.BRK_PAT_Y3 = 'FY29'; const pst = brkPatState({ run: {}, rows: DATA.rows });
          const c = brkValContext(DATA.X, '2026-12-09', { GROWW: DATA.mine }, 'GROWW', pst, DATA.saved);
          return { D: pst.D, why: pst.why, leg: c.adrLeg, whose: c.patWhose, edited: c.edited, fy: c.adrFy }; })()""",
                       {"rows": doc["rows"] if rows is None else rows, "X": X, "saved": saved or {}, "mine": mine or {}})

    def test_every_engine_case_gives_the_engines_target(self):
        for broker in ("ANGELONE", "GROWW"):
            doc = vectors(broker)
            for case in doc["cases"]:
                want = {k: v for k, v in case["expect"].items() if "|target_today|" in k}
                v = {"g": case["g"] * 100, "gm": case["gm"] * 100, "g29": case.get("g29", case["g"]) * 100, "gm29": case.get("gm29", case["gm"]) * 100,
                     "pe0": case["pe"][0], "pe1": case["pe"][1], "pe2": case["pe"][2], "disc": case["disc"] * 100, "today": case["today"] * 100}
                saved, mine = self.leg(doc, saved=v), self.leg(doc, mine=v)
                self.assertEqual(saved["leg"], mine["leg"])
                if saved["whose"]:   # else the published inputs: the run's own target stands
                    self.assertEqual((saved["whose"], mine["whose"]), ("saved for everyone", "you edited"))
                    for s, x in zip(("bear", "base", "bull"), saved["leg"]):
                        self.assertAlmostEqual(x, want[f"{saved['fy']}|target_today|{s}"], delta=1e-6 * abs(x))
                else:
                    self.assertEqual(saved["leg"], [1, 2, 3])

    def test_the_published_target_when_nothing_differs_or_the_model_is_unusable(self):
        doc = vectors("GROWW")
        got = self.leg(doc)
        self.assertEqual((got["leg"], got["whose"], got["edited"]), ([1, 2, 3], False, []))
        self.assertEqual(self.leg(doc, saved=got["D"])["leg"], [1, 2, 3])
        bad = self.leg(doc, saved={"g": 9}, rows=[r for r in doc["rows"] if r["line"] != "k_tax"])
        self.assertEqual((bad["leg"], bad["D"]), ([1, 2, 3], None))
        self.assertTrue(bad["why"])   # the tab says the saved inputs are not applied


class Wiring(unittest.TestCase):
    def test_both_tabs_save_through_the_one_panel(self):
        src = {n: (ROOT / "dashboard" / "js" / n).read_text() for n in ("33-brokers-pat.js", "34-brokers-valuation.js", "36-brokers-inputs.js")}
        self.assertIn("openBrkPatSave(", src["33-brokers-pat.js"])
        self.assertIn("valuationSavePanel(", src["34-brokers-valuation.js"])
        self.assertIn("valuationSavePanel(", src["36-brokers-inputs.js"])


if __name__ == "__main__":
    unittest.main()
