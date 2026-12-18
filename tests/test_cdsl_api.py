"""/api/cdsl (dashboard/api/cdsl.js) against a mocked Supabase REST layer built from the engine's local run files, shaped as the
tables would return them (sb_runs, sb_cdsl_model_lines, sb_cdsl_evidence with the 'inputs' panel, sb_cdsl_valuation, several
valuation as-of rows). Each view must equal its local file. No network. Skipped when the run folder is not on this machine
(env CDSL_RUN_DIR, default the engine worktree)."""

import json
import os
import subprocess
import unittest
from pathlib import Path

from helpers import DASHBOARD, NODE

RUN = Path(os.environ.get("CDSL_RUN_DIR", str(Path(__file__).resolve().parents[2] / "brokersdashboard-cdsl" / "out" / "cdsl" / "run_2026-12-04")))
API = DASHBOARD / "api" / "cdsl.js"
RUN_ID, OLD_RUN_ID = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"

# A tiny PostgREST: eq. / neq. filters, order (a,b.desc), limit, Range paging, select (column subset).
HARNESS = r"""
const TABLES = %s;
const calls = [];
global.fetch = async (url, opts) => {
  const u = new URL(url);
  const name = u.pathname.split('/rest/v1/')[1];
  calls.push(name + u.search);
  let rows = (TABLES[name] || []).slice();
  const q = u.searchParams;
  for (const [k, v] of q) {
    if (['select', 'order', 'limit'].includes(k)) continue;
    const [op, ...rest] = v.split('.'); const val = rest.join('.');
    if (op === 'eq') rows = rows.filter(r => String(r[k]) === val);
    else if (op === 'neq') rows = rows.filter(r => String(r[k]) !== val);
    else throw new Error('unsupported filter ' + k + '=' + v);
  }
  if (q.get('order')) {
    const keys = q.get('order').split(',').map(s => { const [c, d] = s.split('.'); return [c, d === 'desc' ? -1 : 1]; });
    rows.sort((a, b) => { for (const [c, d] of keys) { if (a[c] < b[c]) return -d; if (a[c] > b[c]) return d; } return 0; });
  }
  if (q.get('limit')) rows = rows.slice(0, +q.get('limit'));
  const [from, to] = (opts.headers.Range || '0-99999').split('-').map(Number);
  rows = rows.slice(from, to + 1);
  const cols = q.get('select').split(',');
  if (opts.headers.apikey !== 'test-publishable-key') return { ok: false, status: 401, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(rows.map(r => cols[0] === '*' ? r : Object.fromEntries(cols.map(c => [c, r[c]])))))};
};
process.env.BROKERS_SUPABASE_KEY = 'test-publishable-key';
const handler = require(%s);
async function call(query) {
  const out = { headers: {} };
  const res = { setHeader: (k, v) => { out.headers[k] = v; }, status: c => { out.status = c; return res; }, json: b => { out.body = b; return res; } };
  await handler({ query }, res);
  return out;
}
(async () => {
  const o = {};
  for (const v of ['run', 'lines', 'evidence', 'inputs', 'valuation']) o[v] = await call({ view: v });
  o.badView = await call({ view: 'nope' });
  o.pinned = {};
  for (const v of ['run', 'lines', 'evidence', 'inputs', 'valuation']) o.pinned[v] = await call({ view: v, run: %s });
  o.oldInputs = await call({ view: 'inputs', run: %s });
  o.unknownRun = await call({ view: 'lines', run: '55555555-5555-4555-8555-555555555555' });
  o.badRun = await call({ view: 'lines', run: 'not-a-uuid' });
  o.calls = calls;
  process.stdout.write(JSON.stringify(o));
})().catch(e => { console.error(e); process.exit(1); });
"""


def rd(name):
    return json.loads((RUN / name).read_text())


def tables(with_valuation=True, with_run=True):
    """Rows as the database holds them. Two model runs (an older failed-over one and the latest) and two valuation days."""
    run = rd("run.json")
    lines, evidence = rd("model_lines.json"), rd("evidence.json")
    t = {
        "sb_runs": [
            {"run_id": OLD_RUN_ID, "broker_id": "CDSL", "mode": "parity", "as_of_date": "2026-11-01", "started_at": "2026-11-01T01:00:00+00:00",
             "finished_at": "2026-11-01T01:01:00+00:00", "status": "success", "parity_pass": True, "code_version": "old", "notes": "older run"},
            {"run_id": RUN_ID, "broker_id": "CDSL", "mode": "parity", "as_of_date": run["as_of"], "started_at": "2026-12-04T01:00:00+00:00",
             "finished_at": "2026-12-04T01:01:00+00:00", "status": "success", "parity_pass": True,
             "code_version": "cdsl_model engine (%s) costs_v2" % run["engine_version"], "notes": run["notes"]},
            {"run_id": "33333333-3333-4333-8333-333333333333", "broker_id": "CDSL", "mode": "parity", "as_of_date": "2026-12-05",
             "started_at": "2026-12-05T01:00:00+00:00", "finished_at": None, "status": "failed", "parity_pass": True, "code_version": "x", "notes": "f"},
            {"run_id": "44444444-4444-4444-8444-444444444444", "broker_id": "ANGELONE", "mode": "live", "as_of_date": "2026-12-05",
             "started_at": "2026-12-05T02:00:00+00:00", "finished_at": None, "status": "success", "parity_pass": True, "code_version": "x", "notes": "other broker"},
        ],
        "sb_cdsl_model_lines": [dict(r, run_id=RUN_ID) for r in reversed(lines)]
        + [dict(r, run_id=OLD_RUN_ID, value=-1.0) for r in lines[:5]],
        "sb_cdsl_evidence": [{"run_id": RUN_ID, "panel": e["panel"], "chart_key": e["chart_key"], "payload": e["payload"]} for e in reversed(evidence)]
        + [{"run_id": RUN_ID, "panel": "inputs", "chart_key": "inputs_doc", "payload": rd("inputs.json")},
           {"run_id": RUN_ID, "panel": "inputs", "chart_key": "run_doc", "payload": run},
           {"run_id": OLD_RUN_ID, "panel": "inputs", "chart_key": "inputs_doc", "payload": {"old": True}},
           {"run_id": OLD_RUN_ID, "panel": "inputs", "chart_key": "run_doc", "payload": {"old": True}}],
        "sb_cdsl_valuation": [],
    }
    if with_valuation:
        val = rd("valuation.json")
        t["sb_cdsl_valuation"] = [
            {"as_of": "2026-12-04", "run_id": RUN_ID, "close": 1434.0, "ttm_pe": val["daily"][-1]["pe"], "doc": val, "published_at": "2026-12-04T02:00:00+00:00"},
            {"as_of": "2026-12-03", "run_id": RUN_ID, "close": 1.0, "ttm_pe": 1.0, "doc": {"older": True}, "published_at": "2026-12-03T02:00:00+00:00"}]
    if not with_run:
        t["sb_runs"], t["sb_cdsl_model_lines"], t["sb_cdsl_evidence"] = [], [], []
    return t


def call_api(t):
    script = HARNESS % (json.dumps(t), json.dumps(str(API)), json.dumps(RUN_ID), json.dumps(OLD_RUN_ID))
    res = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True)
    if res.returncode:
        raise RuntimeError(res.stderr)
    return json.loads(res.stdout)


def by(rows, *keys):
    return sorted(rows, key=lambda r: tuple(str(r[k]) for k in keys))


@unittest.skipUnless(NODE, "node not installed")
@unittest.skipUnless((RUN / "model_lines.json").is_file(), "CDSL run folder not on this machine")
class CdslApiViews(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out = call_api(tables())

    def test_every_view_is_200_with_a_short_edge_cache(self):
        # the API sets its own Cache-Control; vercel.json must not override it for /api/cdsl
        vercel = json.loads((DASHBOARD / "vercel.json").read_text())
        self.assertNotIn("/api/cdsl", [r["source"] for r in vercel.get("headers", [])])
        for v in ("run", "lines", "evidence", "inputs", "valuation"):
            self.assertEqual(self.out[v]["status"], 200, v)
            self.assertIn("s-maxage=120", self.out[v]["headers"]["Cache-Control"], v)
        self.assertEqual(self.out["badView"]["status"], 400)
        self.assertEqual(self.out["badView"]["headers"]["Cache-Control"], "no-store")

    def test_run_equals_run_json_plus_its_run_id(self):
        self.assertEqual(self.out["run"]["body"], dict(rd("run.json"), run_id=RUN_ID))

    def test_views_pinned_to_a_run_are_cached_long_except_valuation(self):
        p = self.out["pinned"]
        for v in ("run", "lines", "evidence", "inputs"):
            self.assertEqual(p[v]["status"], 200, v)
            self.assertIn("immutable", p[v]["headers"]["Cache-Control"], v)
            self.assertEqual(p[v]["body"], self.out[v]["body"], v)   # pinned to the latest run = the latest answer
        self.assertIn("s-maxage=120", p["valuation"]["headers"]["Cache-Control"])   # valuation moves daily

    def test_a_pinned_older_run_serves_that_run(self):
        self.assertEqual(self.out["oldInputs"]["body"], {"old": True})

    def test_unknown_or_malformed_run_is_an_uncached_error(self):
        self.assertEqual(self.out["unknownRun"]["status"], 404)
        self.assertEqual(self.out["badRun"]["status"], 400)
        for k in ("unknownRun", "badRun"):
            self.assertEqual(self.out[k]["headers"]["Cache-Control"], "no-store", k)

    def test_lines_equal_model_lines_json(self):
        got = self.out["lines"]["body"]
        self.assertEqual(len(got), len(rd("model_lines.json")))      # 1379 rows: paged over the 1000-row PostgREST page, no other run's rows
        self.assertEqual(by(got, "line", "freq", "period_key", "method_key"), by(rd("model_lines.json"), "line", "freq", "period_key", "method_key"))
        so = [r["sort_order"] for r in got]
        self.assertEqual(so, sorted(so))                              # ordered for the page

    def test_evidence_equals_evidence_json_without_the_inputs_panel(self):
        got = self.out["evidence"]["body"]
        self.assertNotIn("inputs", {e["panel"] for e in got})
        self.assertEqual(by(got, "panel", "chart_key"), by(rd("evidence.json"), "panel", "chart_key"))
        self.assertEqual([(e["panel"], e["chart_key"]) for e in got], sorted((e["panel"], e["chart_key"]) for e in got))

    def test_the_spec_listed_evidence_panels_are_served(self):
        got = {(e["panel"], e["chart_key"]) for e in self.out["evidence"]["body"]}
        for pk in (("aic", "m1_up_down"), ("aic", "m1_organic_vs_new"), ("aic", "m1_implied_folios_monthly"), ("aic", "m2_bo_monthly"), ("aic", "m2_active_accounts"),
                   ("txn", "txn_backtest"), ("ipo", "ipo_counts_monthly"), ("ipo", "ipo_counts_annual"), ("ipo", "ipo_tariff"), ("ipo", "ipo_appetite_misses"),
                   ("cas", "cas_ar_history"), ("costs", "costs_ar_evidence"), ("costs", "costs_history"), ("costs", "costs_deck_ar_map"), ("costs", "costs_commentary")):
            self.assertIn(pk, got)
        for e in self.out["evidence"]["body"]:
            self.assertTrue(e["payload"]["source_refs"], e["chart_key"])

    def test_inputs_equals_inputs_json(self):
        self.assertEqual(self.out["inputs"]["body"], rd("inputs.json"))

    def test_valuation_is_the_latest_doc_equal_to_valuation_json(self):
        self.assertEqual(self.out["valuation"]["body"], rd("valuation.json"))

    def test_reads_use_only_the_publishable_key_and_never_write(self):
        self.assertTrue(all(c.split("?")[0] in ("sb_runs", "sb_cdsl_model_lines", "sb_cdsl_evidence", "sb_cdsl_valuation") for c in self.out["calls"]))

    def test_no_valuation_row_gives_empty_object_and_no_run_gives_empty_views(self):
        out = call_api(tables(with_valuation=False))
        self.assertEqual(out["valuation"]["body"], {})
        out = call_api(tables(with_valuation=False, with_run=False))
        self.assertEqual((out["lines"]["body"], out["evidence"]["body"], out["inputs"]["body"], out["valuation"]["body"]), ([], [], {}, {}))
        self.assertIsNone(out["run"]["body"])


if __name__ == "__main__":
    unittest.main()
