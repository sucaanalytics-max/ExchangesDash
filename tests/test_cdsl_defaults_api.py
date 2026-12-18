"""/api/cdsl-defaults (dashboard/api/cdsl-defaults.js): the CDSL target price "Save as default" (AB, 17 Dec 2026), against a
mocked Supabase REST layer. GET reads sb_cdsl_val_defaults, POST calls the rpc sb_save_cdsl_val_defaults with only the four
fields; cross-site and non-JSON posts are refused before the database is called. No network."""

import json
import subprocess
import unittest

from helpers import DASHBOARD, NODE

API = DASHBOARD / "api" / "cdsl-defaults.js"
GOOD = {"weights": {"pe": 100, "ps": 0}, "sd_levels": {"pe": {"base": 0, "spread": 1}, "ps": {"base": -0.5, "spread": 1.5}},
        "pe_disc": 0.2, "period": "3Y"}
ROW = dict(GOOD, saved_at="2026-12-17T11:30:00+00:00")

HARNESS = r"""
const ROWS = %s, RPC = %s;
const calls = [];
global.fetch = async (url, opts = {}) => {
  calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null, key: opts.headers.apikey });
  if (url.includes('/rpc/')) return { ok: true, status: 200, json: async () => RPC };
  return { ok: true, status: 200, json: async () => ROWS };
};
process.env.BROKERS_SUPABASE_KEY = 'test-publishable-key';
const handler = require(%s);
async function call(req) {
  const out = { headers: {} };
  const res = { setHeader: (k, v) => { out.headers[k] = v; }, status: c => { out.status = c; return res; }, json: b => { out.body = b; return res; } };
  const n = calls.length;
  await handler(Object.assign({ headers: {}, query: {} }, req), res);
  out.calls = calls.slice(n);
  return out;
}
const host = 'depository-tracking.vercel.app', same = { host, origin: 'https://' + host, 'content-type': 'application/json' };
(async () => {
  const o = {};
  o.get = await call({ method: 'GET' });
  o.post = await call({ method: 'POST', headers: same, body: Object.assign({ extra: 'dropped' }, %s) });
  o.cross = await call({ method: 'POST', headers: Object.assign({}, same, { origin: 'https://evil.example' }), body: {} });
  o.noOrigin = await call({ method: 'POST', headers: { host, 'content-type': 'application/json' }, body: {} });
  o.text = await call({ method: 'POST', headers: Object.assign({}, same, { 'content-type': 'text/plain' }), body: '{}' });
  o.put = await call({ method: 'PUT', headers: same });
  o.empty = await call({ method: 'POST', headers: same, body: null });
  process.stdout.write(JSON.stringify(o));
})().catch(e => { console.error(e); process.exit(1); });
"""


def run(rows, rpc):
    script = HARNESS % (json.dumps(rows), json.dumps(rpc), json.dumps(str(API)), json.dumps(GOOD))
    res = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True)
    if res.returncode:
        raise RuntimeError(res.stderr)
    return json.loads(res.stdout)


@unittest.skipUnless(NODE, "node not installed")
class CdslDefaultsApi(unittest.TestCase):
    def test_get_returns_the_saved_row_uncached(self):
        o = run([ROW], {"ok": True, "saved": ROW})
        self.assertEqual(o["get"]["status"], 200)
        self.assertEqual(o["get"]["body"], ROW)
        self.assertEqual(o["get"]["headers"]["Cache-Control"], "no-store")
        self.assertIn("/rest/v1/sb_cdsl_val_defaults?", o["get"]["calls"][0]["url"])
        self.assertEqual(o["get"]["calls"][0]["key"], "test-publishable-key")

    def test_get_before_any_save_is_empty(self):
        self.assertEqual(run([], {"ok": True})["get"]["body"], {})

    def test_post_calls_the_rpc_with_the_four_fields_only(self):
        o = run([ROW], {"ok": True, "saved": ROW})
        self.assertEqual(o["post"]["status"], 200)
        self.assertEqual(o["post"]["body"], {"ok": True, "saved": ROW})
        (c,) = o["post"]["calls"]
        self.assertTrue(c["url"].endswith("/rest/v1/rpc/sb_save_cdsl_val_defaults"))
        self.assertEqual((c["method"], c["body"]), ("POST", {"p_inputs": GOOD}))   # 'extra' dropped

    def test_a_refused_save_is_400_with_the_reason(self):
        o = run([], {"ok": False, "error": "Too many saves: try again in 10 minutes"})
        self.assertEqual(o["post"]["status"], 400)
        self.assertEqual(o["post"]["body"]["error"], "Too many saves: try again in 10 minutes")

    def test_cross_site_and_non_json_posts_never_reach_the_database(self):
        o = run([], {"ok": True})
        for k, status in (("cross", 403), ("noOrigin", 403), ("text", 415), ("put", 405), ("empty", 400)):
            self.assertEqual(o[k]["status"], status, k)
            self.assertEqual(o[k]["calls"], [], k)
            self.assertFalse(o[k]["body"]["ok"], k)

    def test_vercel_region_and_no_header_override(self):
        vercel = json.loads((DASHBOARD / "vercel.json").read_text())
        self.assertEqual(vercel["functions"]["api/cdsl-defaults.js"]["regions"], ["bom1"])
        self.assertNotIn("/api/cdsl-defaults", [h["source"] for h in vercel.get("headers", [])])


if __name__ == "__main__":
    unittest.main()
