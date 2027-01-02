"""dashboard/js/18-valuation-save.js: the inputs saved for everyone over the file's defaults,
which of this browser's edits a newer save drops, what a save sends, and what the tabs say
when the saved inputs cannot be read."""

import unittest

from helpers import NODE, js_eval
from test_dashboard_models import VALUATION_JS, _valuation_inputs_file, js_eval_async

SAVE_JS = VALUATION_JS + ["VALUATION_INPUT_LABELS", "VALUATION_BASE_KEY", "valuationWithShared", "valuationSavedAt", "readValuationBase", "valuationBaseAfter", "setValuationBase",
                          "writeValuationBase", "writeValuationOverrides", "valuationSplitEdits", "dropSupersededEdits", "valuationSaveInputs", "valuationSaveBlock", "VALUATION_KINDS", "VALUATION_EXCHANGE_KIND", "valuationKind"]
T1, T2 = "2026-12-20T10:00:00+00:00", "2026-12-21T10:00:00+00:00"


def shared(**rows):
    none = {"inputs": {}, "updated_at": None, "updated_by": None}
    return {"can_save": True, "saved": {ex: {**none, **rows.get(ex, {})} for ex in ("bse", "mcx", "nse")}}


def ev(expr, **data):
    return js_eval(SAVE_JS, expr, {"file": _valuation_inputs_file(), **data})


# localStorage and the page's own state, for the functions that use them
PAGE = """
  const store = {}; globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  globalThis.VALUATION_SHARED = null; globalThis.VALUATION_NOTES = {};
"""


@unittest.skipUnless(NODE, "node not installed")
class SavedOverTheFile(unittest.TestCase):
    def test_nothing_saved_leaves_the_defaults_as_they_were(self):
        got = ev("(() => { const d = valuationDefaultsFrom(DATA.file); return [d.ex, valuationWithShared(d, DATA.s).ex, valuationWithShared(d, { error: 'x' }).ex]; })()", s=shared())
        self.assertEqual(got[0], got[1])
        self.assertEqual(got[0], got[2])

    def test_saved_values_are_the_new_defaults(self):
        s = shared(bse={"inputs": {"pe1": 48, "adr": 25, "adrQ": "Q4 FY 2027"}, "updated_at": T1, "updated_by": "a@tuskinvest.com"}, nse={"inputs": {"adr": None}, "updated_at": T1})
        got = ev("(() => { const d = valuationWithShared(valuationDefaultsFrom(DATA.file), DATA.s); return { d, use: valuationInputsFor(d, {}, 'bse') }; })()", s=s)
        d = got["d"]
        self.assertEqual((d["ex"]["bse"]["pe1"], d["ex"]["bse"]["adr"], d["ex"]["bse"]["adrQ"]), (48, 25, "Q4 FY 2027"))
        self.assertEqual((d["ex"]["nse"]["adr"], d["ex"]["nse"]["adrQ"]), (None, None))
        self.assertEqual((d["file"]["ex"]["bse"]["pe1"], d["file"]["ex"]["bse"]["adr"]), (45, 23))   # the file's own, kept
        self.assertEqual(got["use"]["edited"], [])   # saved, so nobody's private edit
        self.assertIsNone(d["sharedError"])

    def test_an_unusable_saved_value_is_named_not_used(self):
        got = ev("valuationWithShared(valuationDefaultsFrom(DATA.file), DATA.s)", s=shared(bse={"inputs": {"pe1": "48", "adr": -1, "adrQ": "Q4 FY 2027"}, "updated_at": T1}))
        self.assertEqual((got["ex"]["bse"]["pe1"], got["ex"]["bse"]["adr"], got["ex"]["bse"]["adrQ"]), (45, 23, "Q3 FY 2027"))
        self.assertEqual(got["saved"]["bse"]["bad"], ["adr", "pe1"])

    def test_a_saved_estimate_keeps_the_fees_of_its_quarter(self):
        # Saved in Q3 at the old fees, read in January: still a Q3 number, restated from Q4 and
        # flagged. The same number typed in January is Q4's and is used as entered.
        rows = [{"date": f"2027-01-{d:02d}", "fy_quarter": "Q4 FY 2027"} for d in range(1, 3)]
        self.assertTrue(rows)
        c = {"start": {"q": 4, "fy": 2027}, "qLabel": "Q4 FY 2027", "adr45": 20, "qAdr": 20, "cmp": 4000, "fit": None, "ratio": None,
             "fwd": {"factor": 1.0, "from": "2027-01-01", "estFactor": 1.08, "changeFrom": "2027-01-01"}}
        expr = """(() => {
          const f = valuationDefaultsFrom(DATA.file), at = q => valuationInputsFor(valuationWithShared(f, { can_save: true, saved: { bse: { inputs: { adr: 25, adrQ: q }, updated_at: 'x' } } }), {}, 'bse').v;
          return ['Q3 FY 2027', 'Q4 FY 2027'].map(q => { const m = valuationModel(DATA.c, at(q), 40); return { stale: m.estStale, fee: m.estFee, adr: m.pathEst.adr }; });
        })()"""
        q3, q4 = ev(expr, c=c)
        self.assertEqual((q3["stale"], q3["fee"], q4["stale"], q4["fee"]), (True, True, False, False))
        self.assertAlmostEqual(q3["adr"] / q4["adr"], 1.08, places=6)


@unittest.skipUnless(NODE, "node not installed")
class BrowserEdits(unittest.TestCase):
    def test_a_newer_save_drops_the_edits_made_before_it(self):
        s = shared(bse={"inputs": {"pe1": 48}, "updated_at": T2, "updated_by": "ravi@tuskinvest.com"}, mcx={"inputs": {}, "updated_at": T1})
        body = PAGE + """
          store.valuation_inputs_v1 = JSON.stringify({ bse: { pe1: 50 }, mcx: { pe1: 47 }, nse: { g: 9 } });
          store.valuation_inputs_base_v1 = JSON.stringify({ bse: DATA.t1, mcx: DATA.t1 });
          dropSupersededEdits(valuationWithShared(valuationDefaultsFrom(DATA.file), DATA.s));
          return { left: readValuationOverrides(), base: readValuationBase(), notes: VALUATION_NOTES };"""
        got = js_eval_async(SAVE_JS, body, {"file": _valuation_inputs_file(), "s": s, "t1": T1})
        self.assertEqual(got["left"], {"mcx": {"pe1": 47}, "nse": {"g": 9}})   # on the save in use, and never saved
        self.assertEqual(got["base"], {"mcx": T1, "nse": None})
        self.assertEqual(got["notes"], {"bse": {"kind": "dropped", "by": "ravi@tuskinvest.com", "at": T2, "keys": ["pe1"]}})

    def test_edits_from_before_this_feature_last_until_the_first_save(self):
        split = "valuationSplitEdits({ bse: { pe1: 50 } }, {}, DATA.s)"
        self.assertEqual(ev(split, s=shared()), {"keep": {"bse": {"pe1": 50}}, "dropped": []})
        self.assertEqual(ev(split, s=shared(bse={"updated_at": T1})), {"keep": {}, "dropped": ["bse"]})

    def test_no_note_when_the_save_is_what_they_had(self):
        body = PAGE + """
          store.valuation_inputs_v1 = JSON.stringify({ bse: { pe1: 48 } });
          dropSupersededEdits(valuationWithShared(valuationDefaultsFrom(DATA.file), DATA.s));
          return [readValuationOverrides(), VALUATION_NOTES];"""
        self.assertEqual(js_eval_async(SAVE_JS, body, {"file": _valuation_inputs_file(), "s": shared(bse={"inputs": {"pe1": 48}, "updated_at": T1})}), [{}, {}])

    def test_an_unread_save_drops_nothing(self):
        body = PAGE + """
          store.valuation_inputs_v1 = JSON.stringify({ bse: { pe1: 50 } });
          dropSupersededEdits(valuationWithShared(valuationDefaultsFrom(DATA.file), { error: 'HTTP 502' }));
          return readValuationOverrides();"""
        self.assertEqual(js_eval_async(SAVE_JS, body, {"file": _valuation_inputs_file()}), {"bse": {"pe1": 50}})

    def test_edits_made_while_the_saved_inputs_were_unread_are_kept(self):
        body = PAGE + """
          VALUATION_SHARED = { error: 'HTTP 502' }; writeValuationOverrides({ bse: { pe1: 50 } });
          const at = readValuationBase().bse;
          dropSupersededEdits(valuationWithShared(valuationDefaultsFrom(DATA.file), DATA.s1));
          const first = [readValuationOverrides(), readValuationBase(), { ...VALUATION_NOTES }];
          dropSupersededEdits(valuationWithShared(valuationDefaultsFrom(DATA.file), DATA.s2));
          return [at, first, readValuationOverrides()];"""
        got = js_eval_async(SAVE_JS, body, {"file": _valuation_inputs_file(), "s1": shared(bse={"updated_at": T1}), "s2": shared(bse={"updated_at": T2})})
        self.assertEqual(got, ["unknown", [{"bse": {"pe1": 50}}, {"bse": T1}, {}], {}])   # then they sit on the save first read

    def test_a_page_behind_does_not_drop_edits_made_on_a_later_save(self):
        self.assertEqual(ev("valuationSplitEdits({ bse: { pe1: 50 } }, { bse: DATA.t2 }, DATA.s)", t2=T2, s=shared(bse={"updated_at": T1}))["dropped"], [])

    def test_an_edit_remembers_the_save_it_was_first_made_on(self):
        body = PAGE + """
          VALUATION_SHARED = DATA.s1; writeValuationOverrides({ bse: { pe1: 50 } });
          VALUATION_SHARED = DATA.s2; writeValuationOverrides({ bse: { pe1: 51 }, mcx: { g: 9 } });
          const both = readValuationBase();
          writeValuationOverrides({ mcx: { g: 9 } }); const less = readValuationBase();
          writeValuationOverrides({ bse: { pe1: 52 }, mcx: { g: 9 } });
          return [both, less, readValuationBase()];"""
        got = js_eval_async(SAVE_JS, body, {"s1": shared(bse={"updated_at": T1}), "s2": shared(bse={"updated_at": T2})})
        self.assertEqual(got, [{"bse": T1, "mcx": None}, {"mcx": None}, {"bse": T2, "mcx": None}])


@unittest.skipUnless(NODE, "node not installed")
class WhatASaveSends(unittest.TestCase):
    def test_edits_go_over_what_is_saved(self):
        send = "valuationSaveInputs({ inputs: DATA.saved, bad: DATA.bad || [] }, DATA.v, DATA.edited)"
        saved = {"pe1": 48, "adr": 25, "adrQ": "Q3 FY 2027"}
        self.assertEqual(ev(send, saved=saved, v={"g": 7, "pe1": 48, "adr": 25}, edited=["g"]), {**saved, "g": 7})   # the estimate keeps its quarter
        self.assertEqual(ev(send, saved=saved, v={"adr": 27, "adrQ": "Q4 FY 2027"}, edited=["adr"]), {"pe1": 48, "adr": 27, "adrQ": "Q4 FY 2027"})
        self.assertEqual(ev(send, saved=saved, v={"adr": None}, edited=["adr"]), {"pe1": 48, "adr": None})
        self.assertEqual(ev(send, saved={**saved, "pe0": "x", "odd": 1}, bad=["pe0"], v={"g": 7}, edited=["g"]), {**saved, "g": 7})   # nothing unusable goes back

    def test_what_blocks_a_save(self):
        v = {"w0": 25, "w1": 25, "w2": 50, "pe0": 40, "pe1": 45, "pe2": 50}
        ok = "valuationSaveBlock(DATA.v, DATA.edited || [])"
        self.assertIsNone(ev(ok, v=v))
        self.assertIsNone(ev(ok, v={**v, "w0": 33.3, "w1": 33.3, "w2": 33.4}))
        self.assertIn("P/E", ev(ok, v={**v, "pe0": 46}))
        self.assertIn("quarter", ev(ok, v={**v, "adr": 24, "adrQ": None}, edited=["adr"]))   # typed before quarters were kept
        self.assertIsNone(ev(ok, v={**v, "adr": 24, "adrQ": "Q3 FY 2027"}, edited=["adr"]))


@unittest.skipUnless(NODE, "node not installed")
class EstimateKeepsItsQuarter(unittest.TestCase):
    """BSE's file estimate is 23 for Q3 FY 2027; its fees change on 1 Jan 2027 (Q4)."""
    SET = """(() => { const d = valuationDefaultsFrom(DATA.file), o = setValuationOverride(DATA.had || {}, d, 'bse', 'adr', DATA.x, DATA.q);
      const u = valuationInputsFor(d, o, 'bse'); return { o, edited: u.edited, adrQ: u.v.adrQ, send: valuationSaveInputs({ inputs: {}, bad: [] }, u.v, u.edited) }; })()"""

    def test_typed_in_december_saved_in_january_is_still_q3(self):
        got = ev(self.SET, x=24, q="Q3 FY 2027")
        self.assertEqual((got["o"], got["send"]), ({"bse": {"adr": 24, "adrQ": "Q3 FY 2027"}}, {"adr": 24, "adrQ": "Q3 FY 2027"}))

    def test_the_same_number_for_a_new_quarter_is_an_edit(self):
        got = ev(self.SET, x=23, q="Q4 FY 2027")
        self.assertEqual((got["edited"], got["send"]), (["adr"], {"adr": 23, "adrQ": "Q4 FY 2027"}))

    def test_back_to_the_default_leaves_nothing(self):
        self.assertEqual(ev(self.SET, x=23, q="Q3 FY 2027", had={"bse": {"adr": 24, "adrQ": "Q3 FY 2027"}})["o"], {})

    def test_blank_carries_no_quarter(self):
        self.assertEqual(ev(self.SET, x=None, q="Q4 FY 2027")["send"], {"adr": None})

    def test_a_saved_number_without_a_quarter_is_unusable(self):
        got = ev("valuationWithShared(valuationDefaultsFrom(DATA.file), DATA.s)", s=shared(bse={"inputs": {"adr": 30}, "updated_at": T1}))
        self.assertEqual((got["ex"]["bse"]["adr"], got["ex"]["bse"]["adrQ"], got["saved"]["bse"]["bad"]), (23, "Q3 FY 2027", ["adr"]))


NOTES_JS = SAVE_JS + ["RX_ICONS", "escHtml", "valuationPct", "fmtNum", "rxAlert", "valuationWho", "valuationWhen", "valuationCheckNote", "valuationCheckHTML", "valuationSharedNotes"]


@unittest.skipUnless(NODE, "node not installed")
class WhatTheTabsSay(unittest.TestCase):
    QUIET = '<div data-val-check="bse"></div>'   # filled in place when a look or a save fails

    def notes(self, s, notes=None, check=None):
        return js_eval_async(NOTES_JS, """
          globalThis.SHARE_EXCHANGE_NAMES = { bse: 'BSE' }; globalThis.VALUATION_NOTES = DATA.notes;
          globalThis.VALUATION_SHARED = DATA.s; globalThis.VALUATION_CHECK = DATA.check;
          return valuationSharedNotes(valuationWithShared(valuationDefaultsFrom(DATA.file), DATA.s), 'bse');""",
                             {"file": _valuation_inputs_file(), "s": s, "notes": notes or {}, "check": check or {"fails": 0, "error": None, "okAt": 0}})

    def test_quiet_when_all_is_well(self):
        self.assertEqual(self.notes(shared()), self.QUIET)

    def test_a_failed_read_is_never_silent(self):
        self.assertIn("did not load", self.notes({"error": "HTTP 502"}))
        self.assertIn("file’s defaults", self.notes({"error": "HTTP 502"}))
        self.assertIn("not set up", self.notes({"error": "x", "off": True}))

    def test_failing_looks_for_newer_inputs_are_said(self):
        self.assertIn("signed out", self.notes(shared(), check={"fails": 1, "error": "you are signed out", "okAt": 1798000000000}))
        self.assertEqual(self.notes(shared(), check={"fails": 1, "error": "no connection", "okAt": 1798000000000}), self.QUIET)   # one miss, a laptop waking
        self.assertIn("Cannot check", self.notes(shared(), check={"fails": 2, "error": "no connection", "okAt": 1798000000000}))

    def test_a_saved_note_gives_way_to_a_later_save(self):
        s, note = shared(bse={"inputs": {}, "updated_at": T2, "updated_by": "ravi@tuskinvest.com"}), {"bse": {"kind": "saved", "at": T1}}
        self.assertIn("ravi saved new BSE inputs", self.notes(s, note))
        self.assertIn("saved for everyone", self.notes(shared(bse={"updated_at": T1}), note))

    def test_names_are_escaped_and_times_are_indian(self):
        got = self.notes(shared(), {"bse": {"kind": "dropped", "by": "<b>x</b>@tuskinvest.com", "at": "2026-12-20T20:00:00Z", "keys": ["pe1"]}})
        self.assertIn("&lt;b&gt;x", got)
        self.assertIn("21 Dec 2026, 01:30 IST", got)
        self.assertIn("P/E base", got)


@unittest.skipUnless(NODE, "node not installed")
class Loading(unittest.TestCase):
    BODY = """
      globalThis.VALUATION_DEFAULTS_CACHE = null; globalThis.VALUATION_DEFAULTS_LOADING = null; globalThis.VALUATION_FILE = null; globalThis.VALUATION_SHARED = null; globalThis.VALUATION_SHARED_AT = 0; globalThis.VALUATION_SHARED_LOADING = null;
      globalThis.dropSupersededEdits = () => {};
      let files = 0, reads = 0, answer = { error: 'HTTP 502' };
      globalThis.fetchDataFile = async () => { files++; return { json: DATA.file }; };
      globalThis.fetchValuationShared = async () => { reads++; return answer; };
      const [a, b] = await Promise.all([loadValuationDefaults(), loadValuationDefaults()]);
      const first = { same: a === b, reads, error: a.sharedError };
      answer = DATA.s;
      const c = await loadValuationDefaults(), d = await loadValuationDefaults();
      return { first, reads, files, pe1: c.ex.bse.pe1, cached: c === d };"""

    def test_tabs_share_one_read_and_a_failed_one_is_retried(self):
        got = js_eval_async(VALUATION_JS + ["valuationWithShared", "loadValuationShared", "loadValuationDefaults", "loadValuationDefaultsNow"], self.BODY,
                            {"file": _valuation_inputs_file(), "s": shared(bse={"inputs": {"pe1": 48}, "updated_at": T1})})
        self.assertEqual(got, {"first": {"same": True, "reads": 1, "error": "HTTP 502"}, "reads": 2, "files": 1, "pe1": 48, "cached": True})


@unittest.skipUnless(NODE, "node not installed")
class SavingOverAColleague(unittest.TestCase):
    PANEL_JS = ["escHtml", "valuationPct", "fmtNum", "valuationInputText", "SHARE_EXCHANGE_NAMES", "valuationWho", "valuationWhen", "valuationSavePanel"]
    BODY = """
      const on = {}, pin = { value: 'a-test-pin', focus() {} };
      const box = { isConnected: true, innerHTML: '', contains: () => false, querySelector: q => (q === '[data-save-pin]' ? pin : null), addEventListener: (k, f) => { on[k] = f; } };
      Object.assign(globalThis, { document: { activeElement: null }, VALUATION_LATER: null, VALUATION_SHARED: DATA.s,
        postValuationSave: async () => ({ status: 409, body: { current: DATA.theirs } }) });
      const defaults = valuationWithShared(valuationDefaultsFrom(DATA.file), DATA.s);
      // the tab's rebase draws nothing in the drawer, as the brokers' PAT Predictor's
      const panel = valuationSavePanel(box, { ex: 'bse', defaults, inputs: d => valuationInputsFor(d, { bse: { pe1: 50 } }, 'bse'), lock: () => {}, rebase: () => {}, discard: () => {} });
      panel.draw('confirm');
      const before = box.innerHTML;
      on.click({ target: { closest: q => q === '[data-save-go]' } });
      await new Promise(r => setTimeout(r, 20));
      return { before, after: box.innerHTML };"""

    def test_the_panel_offers_both_ways_out(self):
        got = js_eval_async(SAVE_JS + self.PANEL_JS, self.BODY,
                            {"file": _valuation_inputs_file(), "s": shared(), "theirs": {"inputs": {"g": 9}, "updated_at": T2, "updated_by": "asha@tuskinvest.com"}})
        self.assertIn("Save for everyone?", got["before"])
        self.assertNotIn("Saving…", got["after"])
        for want in ("asha saved", "data-save-theirs>", "data-save-go>Save mine over theirs"):
            self.assertIn(want, got["after"])


if __name__ == "__main__":
    unittest.main()
