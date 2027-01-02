"""dashboard/js/36-brokers-inputs.js: the brokers' inputs saved for everyone, over the engine's
published defaults: what everyone sees, what a save sends, which edits a newer save drops, and the
PAT Predictor's saved inputs in the Valuation Model's ADR method."""

import unittest

from helpers import NODE, ROOT, js_eval
from test_broker_pat import PAT, ValuationFitMismatch, vectors
from test_dashboard_models import js_eval_async

T1, T2 = "2027-01-02T10:00:00+00:00", "2027-01-03T10:00:00+00:00"
RULES = list(dict.fromkeys(ValuationFitMismatch.NAMES + ["parseFYQuarter", "brkSavedRow", "brkSharedDefaults", "BRK_INPUT_SETS", "brkInputsToSave", "brkValSetOverride"]))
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

    def test_a_saved_value_nobody_edited_stays_though_it_equals_the_published_one(self):
        # the page may be on an older run than the latest, whose weights differ: the save must not drop them
        weights = {"w0": 20, "w1": 30, "w2": 50}
        self.assertEqual(self.send({**weights, "disc": 20}, {"g": 6}), {**weights, "disc": 20, "g": 6})

    def test_the_published_estimate_as_shown_is_the_published_one(self):
        published = {**PUBLISHED, "adr": 22.76297439716334}
        got = js_eval(RULES + ["brkValInputShown", "brkValAdrTyped"], """(() => { const d = brkSharedDefaults('GROWW', { ex: { GROWW: DATA.p } }, DATA.s);
          const typed = brkValAdrTyped(parseFloat(brkValInputShown(DATA.p, 'adr')), DATA.p.adr), o = brkValSetOverride({}, d.ex.GROWW, 'GROWW', 'adr', typed, 'Q3 FY 2027');
          const u = brkValInputsFor(d.ex.GROWW, o, 'GROWW');
          return { send: brkInputsToSave(d.saved.GROWW, u.v, u.edited, DATA.p), other: [brkValAdrTyped(22.77, DATA.p.adr), brkValAdrTyped(null, DATA.p.adr), brkValAdrTyped(22.76, null)] }; })()""",
                      {"p": published, "s": shared({"adr": 25, "adrQ": "Q3 FY 2027", "g": 5})})
        self.assertEqual(got, {"send": {"g": 5}, "other": [22.77, None, 22.76]})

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
class EditsASaveLeavesOut(unittest.TestCase):
    """Edits switched off for now (the page's fit or the PAT model cannot be used) stay in the browser after a save."""

    def test_sd_edits_are_held_while_the_fit_is_locked(self):
        F = ValuationFitMismatch
        X = {"days": F.DAYS, "inputs": {"all": {k: {"value": v} for k, v in F.PUB.items()}}, "common": {"band": {"value": 0.1}, "adr_now": {"value": 22.9}},
             "weight": {m: {"value": w} for m, w in (("regression", 0.2), ("ratio", 0.3), ("adr", 0.5))}, "sum": {}}
        got = js_eval(RULES, """(() => { const c = brkValContext(DATA, '2026-12-09', { GROWW: { regBase: 1, w0: 30, w1: 20 } }, 'GROWW', null, {});
          return [c.fitLocked, c.edited, c.held, c.v.regBase]; })()""", X)
        self.assertEqual(got, [True, ["w0", "w1"], ["regBase"], 0])

    def test_an_unusable_model_holds_the_edit_and_a_failed_load_blocks(self):
        names = RULES + ["valuationPct", "fmtNum", "valuationSaveBlock", "brkInputLabel", "BRK_VAL_INPUT_LABELS", "brkHeldEdits", "brkSaveBlock"]
        v = {k: PUBLISHED[k] for k in ("adr", "adrQ", "w0", "w1", "w2", "regBase", "regBand", "ratBase", "ratBand", "from")}
        got = js_eval(names, """(() => { globalThis.BRK_PAT_Y3 = 'FY29'; globalThis.brkValReadOverrides = () => ({ GROWW: { g: 6, w0: 30, w1: 20 } });
          const { v, edited } = brkValInputsFor(DATA, brkValReadOverrides(), 'GROWW');
          return [true, false].map(loaded => { const held = brkHeldEdits('GROWW', v, true, loaded); return [held, brkSaveBlock('GROWW', v, edited, held)]; }); })()""", v)
        self.assertEqual(got[0], [["g"], None])
        self.assertEqual(got[1][0], [])
        self.assertIn("did not load; reload the page first", got[1][1])

    def test_the_held_edits_sit_on_the_new_save(self):
        got = js_eval_async(BrowserEdits.NAMES + ["VALUATION_KINDS", "VALUATION_EXCHANGE_KIND", "valuationKind", "useSavedRow"], BrowserEdits.PAGE + """
          Object.assign(globalThis, { VALUATION_LATER: null, VALUATION_SAVES: 0, VALUATION_DEFAULTS_CACHE: null });
          VALUATION_KINDS.GROWW = { read: brkValReadOverrides, write: brkValWriteOverrides };
          const out = [];
          for (const held of [['regBase'], []]) {
            brkValWriteOverrides({ GROWW: { regBase: 1, w0: 30, w1: 20 }, ANGELONE: { w0: 30 } });
            useSavedRow('GROWW', DATA.s2.saved.GROWW, held); await brkLoadShared(); out.push(brkValReadOverrides());
          }
          return [out, JSON.parse(store.brk_valuation_inputs_base_v1).GROWW ?? null, VALUATION_NOTES];""", {"s1": shared(at=T1), "s2": shared({"w0": 30}, at=T2)})
        self.assertEqual(got, [[{"GROWW": {"regBase": 1}, "ANGELONE": {"w0": 30}}, {"ANGELONE": {"w0": 30}}], None, {}])


@unittest.skipUnless(NODE, "node not installed")
class NewerRun(unittest.TestCase):
    """A save goes by the defaults of the run the page has: refused once a later run changes one it depends on."""
    BODY = """
      Object.assign(globalThis, { BRK_STALE_MS: 50, BRK_PAT_Y3: 'FY29', brkValIndex: rows => rows, brkPatState: pat => ({ D: pat.rows }), brkFetch: async view => { if (!DATA[view]) throw new Error('HTTP 502'); return DATA[view]; },
        brkPublished: (X, asOf, pst) => ({ ...(X || {}), ...((pst && pst.D) || {}) }) });
      const mine = { valuation: { run_id: 'a', started_at: '2027-01-01T10:00:00Z' }, pat: { run_id: 'a', started_at: '2027-01-01T10:00:00Z' } };
      return [await brkStaleDefaults('GROWW', 'live', DATA.p, DATA.edited, mine), await brkStaleDefaults('GROWW', 'live', DATA.p, DATA.edited, { valuation: null, pat: null })];"""

    def why(self, edited, **views):
        names = [n for n in RULES if n != "brkPublished"] + ["brkStaleDefaults", "brkInputLabel", "BRK_VAL_INPUT_LABELS"]
        got = js_eval_async(names, self.BODY, {"p": PUBLISHED, "edited": edited, **views})
        self.assertIsNone(got[1])
        return got[0]

    def test_only_a_later_run_that_changes_what_is_saved(self):
        new = lambda rows, run="b", at="2027-01-02T10:00:00Z": {"run": {"run_id": run, "started_at": at, "as_of_date": "2027-01-01"}, "rows": rows}
        val, pat = {"w0": 5, "w1": 25, "w2": 70}, {"g": 4, "pe0": 44.3, "pe1": 52, "pe2": 55.7}
        self.assertIn("different Regression weight, Ratio weight, ADR (PAT model) weight", self.why(["w0"], valuation=new(val), pat=new(pat)))
        self.assertIn("different P/E base", self.why(["pe2"], valuation=new(val), pat=new(pat)))   # saved three together
        self.assertIsNone(self.why(["g"], valuation=new(val), pat=new(pat)))
        self.assertIsNone(self.why(["w0"], valuation=new(val, run="a"), pat=new(pat)))
        self.assertIsNone(self.why(["w0"], valuation=new(val, at="2026-12-31T10:00:00Z"), pat=new(pat)))   # an older copy from a cache
        self.assertIsNone(self.why(["w0"]))   # no answer


@unittest.skipUnless(NODE, "node not installed")
class NewerSaveWhileTyping(unittest.TestCase):
    """The PAT Predictor's inputs are on the tab: a newer save waits while there are edits on show."""
    BODY = """
      const calls = [];
      Object.assign(globalThis, { document: { hidden: false }, VALUATION_SHARED: DATA.s1, VALUATION_SHARED_AT: 0, VALUATION_RECHECK_MS: 1000, VALUATION_SAVES: 0, VALUATION_LATER: null, VALUATION_DRAWER: null,
        fetchValuationShared: async () => DATA.s2, showValuationChecks: () => {}, rxDrawerOpen: () => false, applyValuationShared: async () => { calls.push('applied'); },
        RX_ICONS: {}, currentExchange: 'broker:groww', modeOf: () => 'brokers', BRK_BROKER: { id: 'GROWW' }, brkActiveTab: () => DATA.tab,
        BRK_PAT_TAB: { id: 'GROWW', root: { isConnected: true }, edits: () => DATA.edits, onNewer: () => calls.push('note') } });
      await refreshValuationShared();
      return [calls, !!VALUATION_LATER, brkPatHeldNote('GROWW')];"""

    def look(self, edits=True, tab="pat", s2=None):
        names = ["refreshValuationShared", "valuationSavedAt", "brkPatHolds", "brkPatHeldNote", "rxAlert", "escHtml", "valuationWho", "valuationWhen",
                 "VALUATION_KINDS", "VALUATION_EXCHANGE_KIND", "valuationKind", "SHARE_EXCHANGE_NAMES"]
        return js_eval_async(names, self.BODY, {"s1": shared(at=T1), "s2": s2 or shared({"g": 7}, at=T2), "edits": edits, "tab": tab})

    def test_it_waits_and_offers_both_ways_out(self):
        calls, later, note = self.look()
        self.assertEqual((calls, later), (["note"], True))
        for want in ("ravi saved new", "data-held-theirs", "data-held-mine"):
            self.assertIn(want, note)

    def test_it_applies_when_nothing_is_being_edited(self):
        for kw in ({"edits": False}, {"tab": "val"}, {"s2": shared(at=T1)}, {"s2": {"error": "HTTP 502"}}):
            with self.subTest(**kw):
                self.assertEqual(self.look(**kw), [["applied"], False, ""])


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


@unittest.skipUnless(NODE, "node not installed")
class StripTile(unittest.TestCase):
    def test_a_target_without_its_pat_inputs_says_so(self):
        got = js_eval(["escHtml", "brkValTiles"], """(() => { Object.assign(globalThis, { valuationStripHTML: t => t.map(x => x.sub), rxRupee: String, fmtNum: String, valuationUpHTML: () => '' });
          const c = { close: 195, m: { est: { avg: [1, 2, 3] } } };
          return brkValTiles([{ id: 'A', label: 'A', c, pst: null }, { id: 'B', label: 'B', c, pst: { D: {} } }, { id: 'C', label: 'C', c, pst: { D: null, why: 'it did not load' } }], 'A'); })()""", None)
        self.assertEqual(got[:2], ["CMP 195", "CMP 195"])
        self.assertIn("PAT inputs not applied", got[2])


class Wiring(unittest.TestCase):
    def test_both_tabs_save_through_the_one_panel(self):
        src = {n: (ROOT / "dashboard" / "js" / n).read_text() for n in ("33-brokers-pat.js", "34-brokers-valuation.js", "36-brokers-inputs.js")}
        self.assertIn("openBrkPatSave(", src["33-brokers-pat.js"])
        self.assertIn("valuationSavePanel(", src["34-brokers-valuation.js"])
        self.assertIn("valuationSavePanel(", src["36-brokers-inputs.js"])


if __name__ == "__main__":
    unittest.main()
