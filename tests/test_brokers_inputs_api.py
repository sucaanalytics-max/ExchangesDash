"""/api/brokers-inputs (dashboard/api/brokers-inputs.js): "Save as default" on the Brokers PAT Predictor and Valuation
Model tabs (AB, 8 Dec 2026). GET reads sb_input_defaults in the brokers-dashboard project; POST saves through its
sb_save_input_defaults with the server's token, only as JSON from the dashboard's own origin. Run in Node with fetch
stubbed: the requests the handler makes and the status / body it answers with. Also the page's helpers in
js/33-brokers-pat.js and js/34-brokers-valuation.js that turn saved rows into inputs and inputs into a Save."""

import json
import subprocess
import unittest

from helpers import DASHBOARD, NODE, js_eval

API = DASHBOARD / "api" / "brokers-inputs.js"
ORIGIN = {"content-type": "application/json", "origin": "https://exchangesdash.vercel.app", "host": "exchangesdash.vercel.app"}
ROWS = [{"key": "pat_adr_qoq_growth", "value": 0.05, "value_text": None, "saved_at": "2026-12-08T07:30:00+00:00"},
        {"key": "val_weights", "value": None, "value_text": "0.2,0.3,0.5", "saved_at": "2026-12-08T07:31:00+00:00"}]


def call(method, query=None, body=None, headers=None, answer=None, status=200, token="t" * 40):
    """Run the handler once: answer is the JSON the stubbed Supabase call returns (with HTTP `status`).
    Returns (status, body, [{url, method, body}] of the Supabase calls)."""
    script = f"""
process.env.BROKERS_SUPABASE_KEY = 'pk_test';
{f"process.env.BROKERS_SAVE_TOKEN = {json.dumps(token)};" if token else ""}
const calls = [];
global.fetch = async (url, opts) => {{
  calls.push({{ url, method: (opts && opts.method) || 'GET', body: opts && opts.body ? JSON.parse(opts.body) : null }});
  return {{ ok: {json.dumps(status)} < 400, status: {json.dumps(status)}, json: async () => ({json.dumps(answer)}) }};
}};
const handler = require({json.dumps(str(API))});
const res = {{ code: 0, headers: {{}}, body: null,
  setHeader(k, v) {{ this.headers[k] = v; }}, status(c) {{ this.code = c; return this; }}, json(b) {{ this.body = b; return this; }} }};
handler({{ method: {json.dumps(method)}, query: {json.dumps(query or {})}, body: {json.dumps(body)}, headers: {json.dumps(headers or {})} }}, res).then(() =>
  process.stdout.write(JSON.stringify([res.code, res.body, calls, res.headers['Cache-Control']])));
"""
    out = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True)
    if out.returncode:
        raise RuntimeError(out.stderr)
    code, b, calls, cache = json.loads(out.stdout)
    assert cache == "no-store"
    return code, b, calls


@unittest.skipUnless(NODE, "node not installed")
class BrokersInputsApi(unittest.TestCase):
    def test_get_reads_the_saved_rows(self):
        code, body, calls = call("GET", {"broker": "groww"}, answer=ROWS)
        self.assertEqual(code, 200)
        self.assertEqual(body["saved"]["pat_adr_qoq_growth"]["value"], 0.05)
        self.assertEqual(body["saved"]["val_weights"]["value_text"], "0.2,0.3,0.5")
        self.assertTrue(body["can_save"])
        self.assertIn("/rest/v1/sb_input_defaults?broker_id=eq.GROWW", calls[0]["url"])

    def test_get_before_the_migration_or_the_token(self):
        code, body, _ = call("GET", {"broker": "GROWW"}, answer={"message": "not found"}, status=404)
        self.assertEqual((code, body["saved"], body["can_save"]), (200, None, False))
        code, body, _ = call("GET", {"broker": "GROWW"}, answer=ROWS, token=None)
        self.assertEqual((code, body["can_save"]), (200, False))

    def test_post_saves_with_the_token(self):
        saved = {"pat_adr_qoq_growth": {"value": "0.05", "value_text": None, "saved_at": "2026-12-08T07:30:00+00:00"}}
        inputs = {"pat_adr_qoq_growth": 0.05, "pat_pe": [30, 35, 40]}
        code, body, calls = call("POST", body={"broker": "GROWW", "section": "pat", "inputs": inputs}, headers=ORIGIN,
                                 answer={"ok": True, "saved": saved})
        self.assertEqual(code, 200)
        self.assertEqual(body["saved"]["pat_adr_qoq_growth"]["value"], 0.05)
        self.assertTrue(calls[0]["url"].endswith("/rest/v1/rpc/sb_save_input_defaults"))
        self.assertEqual(calls[0]["body"], {"p_broker": "GROWW", "p_section": "pat", "p_inputs": inputs, "p_token": "t" * 40})

    def test_post_refused_before_any_call(self):
        ok = {"broker": "GROWW", "section": "pat", "inputs": {"pat_adr_qoq_growth": 0.05}}
        cases = [
            ({**ORIGIN, "content-type": "text/plain"}, ok, 403),                      # a cross-site simple request
            ({**ORIGIN, "origin": "https://evil.example"}, ok, 403),
            ({k: v for k, v in ORIGIN.items() if k != "origin"}, ok, 403),
            (ORIGIN, {**ok, "section": "valuation"}, 400),                           # a PAT key from the other tab
            (ORIGIN, {**ok, "inputs": {"pat_tax_rate": 0.25}}, 400),
            (ORIGIN, {**ok, "inputs": {}}, 400),
            (ORIGIN, {**ok, "broker": "x y"}, 400),
        ]
        for headers, body, want in cases:
            code, _, calls = call("POST", body=body, headers=headers, answer={"ok": True})
            self.assertEqual((code, calls), (want, []), (headers, body))
        code, b, calls = call("POST", body=ok, headers=ORIGIN, token=None)
        self.assertEqual((code, b["error"], calls), (503, "Saving is not set up yet", []))

    def test_database_errors_keep_their_status(self):
        ok = {"broker": "GROWW", "section": "valuation", "inputs": {"val_adr_basis": "dma"}}
        for error, want in (("Too many saves for this broker: try again in 10 minutes", 429), ("Not allowed", 403),
                            ("Saving is not set up yet", 503), ("The ADR basis is qtd or dma", 400)):
            code, b, _ = call("POST", body=ok, headers=ORIGIN, answer={"ok": False, "error": error})
            self.assertEqual((code, b["error"]), (want, error))
        code, _, _ = call("POST", body=ok, headers=ORIGIN, answer={"message": "no function"}, status=404)
        self.assertEqual(code, 503)


@unittest.skipUnless(NODE, "node not installed")
class SavedInputsOnThePage(unittest.TestCase):
    D = {"g": 0.04, "gm": 0.127, "g29": 0.04, "gm29": 0.127, "pe": [44.3, 50, 55.7], "disc": 0.2, "today": 0.1}

    def run_js(self, expr):
        return js_eval(["BRK_PAT_SAVE_KEYS", "brkPatSavedInputs", "brkPatSaveBody", "brkSavedWhen", "BRK_VAL_METHODS",
                        "brkValSavedWeights"], expr)

    def test_saved_pat_inputs_over_the_published(self):
        saved = {"pat_adr_qoq_growth": {"value": 0.05}, "pat_pe": {"value_text": "30,35,40"},
                 "pat_discount_today": {"value": 0.0, "saved_at": "2026-12-08T07:30:00+00:00"}}
        out = self.run_js(f"brkPatSavedInputs({json.dumps(self.D)}, {json.dumps(saved)})")
        self.assertEqual(out, {**self.D, "g": 0.05, "pe": [30, 35, 40], "today": 0.0})
        self.assertIsNone(self.run_js(f"brkPatSavedInputs({json.dumps(self.D)}, {{}})"))
        self.assertIsNone(self.run_js(f"brkPatSavedInputs({json.dumps(self.D)}, null)"))

    def test_save_body_and_round_trip(self):
        body = self.run_js(f"brkPatSaveBody({json.dumps(self.D)})")
        self.assertEqual(body, {"pat_pe": [44.3, 50, 55.7], "pat_adr_qoq_growth": 0.04, "pat_mtf_qoq_growth": 0.127,
                                "pat_adr_qoq_growth_fy29": 0.04, "pat_mtf_qoq_growth_fy29": 0.127,
                                "pat_discount_fwd": 0.2, "pat_discount_today": 0.1})
        rows = {k: ({"value_text": ",".join(map(str, v))} if k == "pat_pe" else {"value": v}) for k, v in body.items()}
        self.assertEqual(self.run_js(f"brkPatSavedInputs({json.dumps(self.D)}, {json.dumps(rows)})"), self.D)

    def test_saved_when_in_ist(self):
        saved = {"a": {"saved_at": "2026-12-08T07:30:00+00:00"}, "b": {"saved_at": "2026-12-08T09:05:00+00:00"}}
        self.assertEqual(self.run_js(f"brkSavedWhen({json.dumps(saved)}, ['a', 'b'])"), "8 Dec, 14:35 IST")
        self.assertEqual(self.run_js("brkSavedWhen(null, ['a'])"), "")

    def test_saved_weights(self):
        self.assertEqual(self.run_js("brkValSavedWeights({ val_weights: { value_text: '0.2,0.3,0.5' } })"),
                         {"regression": 0.2, "ratio": 0.3, "adr": 0.5})
        for bad in ("'0.5,0.5'", "'0,0,0'", "'a,b,c'", "null"):
            self.assertIsNone(self.run_js(f"brkValSavedWeights({{ val_weights: {{ value_text: {bad} }} }})"), bad)


if __name__ == "__main__":
    unittest.main()
