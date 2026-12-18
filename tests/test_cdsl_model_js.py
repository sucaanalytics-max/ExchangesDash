"""CDSL -> Model (dashboard/js/35-cdsl-model.js): the in-browser port of the engine's src/engine/cdsl_model/ against the
engine's own vectors, tests/fixtures/cdsl_model_vectors.json (written by seed/build_cdsl_model_vectors.py of
abiyani-tools/brokersdashboard): the workbook inputs, the base run and five seeded-random scenarios (every row x period),
the back-tests of both AIC methods and synthetic valuation unit vectors.

Tolerance: Rs crore / EPS rows 0.01, ratio rows 1e-6."""

import json
import subprocess
import unittest

from helpers import DASHBOARD, NODE, ROOT

FIXTURE = ROOT / "tests" / "fixtures" / "cdsl_model_vectors.json"
JS = DASHBOARD / "js" / "35-cdsl-model.js"
RATIO_ROWS = {10, 12, 14, 21, 37, 53, 54, 55, 56, 57, 58}   # QoQ / growth / k / appetite / margin ratios
TOL_RS, TOL_RATIO = 0.01, 1e-6

RUN_JS = """
const DATA = %s;
%s
const inp = cdslModelInputs(DATA.inputs);
const runs = [{ levers: null, switches: null }].concat(DATA.scenarios.map(s => ({ levers: s.levers, switches: s.switches })));
const out = { runs: runs.map(r => { const m = cdslModelRun(inp, r.levers, r.switches); return { rows: m.rows, tag: m.tag }; }),
  levers: cdslModelDefaultLevers(inp), switches: cdslModelRun(inp).switches };
const m2 = inp.m2_inputs, t = inp.tariff_rs_per_folio;
out.backtests = { m1_walk_forward: cdslMWalkForward(inp), m1_trended_k: cdslMTrendedKBacktest(inp), m1_nowcast_fy28: cdslMNowcastFy28M1(inp),
  m2_backtest_monthly: cdslMBacktestM2(m2, t, 'monthly'), m2_backtest_quarter_end: cdslMBacktestM2(m2, t, 'quarter-end'),
  m2_nowcast_fy28: cdslMNowcastFy28M2(m2, t) };
const V = DATA.valuation, series = cdslMTtmEpsSeries(V.quarters), pe = cdslMPeSeries(V.prices, series);
const win = cdslMWindow(pe, V.window_start, V.window_end), band = cdslMBands(win.map(x => x[1]));
out.valuation = { ttm_series: series, ttm_on: V.ttm_on.map(c => ({ date: c.date, value: cdslMTtmEpsOn(series, c.date) })), pe_series: pe,
  window: win, bands_all: cdslMBands(pe.map(x => x[1])), bands_window: band, implied_prices: cdslMImpliedPrices(band, V.eps_fy28e),
  implied_price: cdslMImpliedPrice(28.5, V.eps_fy28e), pe_skips_nonpositive_eps: cdslMPeSeries([['2026-09-01', 100.0]], [['2026-08-01', -1.0]]) };
out.costs_v2 = DATA.costs_v2.cases.map(c => { const m = cdslModelRun(inp, c.levers, c.switches, DATA.costs_v2.evidence);
  return { rows: m.rows, tag: m.tag, v2_levers: m.v2.levers, components: m.v2.components, lines: m.v2.lines, treasury: m.aux.treasury }; });
process.stdout.write(JSON.stringify(out));
"""


def run_js(doc):
    script = RUN_JS % (json.dumps(doc), JS.read_text())
    res = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True)
    if res.returncode:
        raise RuntimeError(res.stderr)
    return json.loads(res.stdout)


def walk(want, got, path, tol, bad):
    """Compare nested JSON; floats to tol (absolute, or relative for large values); collect mismatches in bad."""
    if isinstance(want, dict):
        if not isinstance(got, dict) or set(want) != set(got):
            bad.append((path, "keys differ", sorted(set(want) ^ set(got or {})) if isinstance(got, dict) else got))
            return
        for k in want:
            walk(want[k], got[k], f"{path}/{k}", tol, bad)
    elif isinstance(want, list):
        if not isinstance(got, list) or len(want) != len(got):
            bad.append((path, "length", None))
            return
        for i, (w, g) in enumerate(zip(want, got)):
            walk(w, g, f"{path}[{i}]", tol, bad)
    elif isinstance(want, (int, float)) and not isinstance(want, bool):
        if not isinstance(got, (int, float)) or abs(got - want) > tol * max(1.0, abs(want)):
            bad.append((path, want, got))
    elif want != got:
        bad.append((path, want, got))


@unittest.skipUnless(NODE, "node not installed")
class CdslModelVectors(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = json.loads(FIXTURE.read_text())
        cls.out = run_js(cls.doc)

    def _runs(self):
        yield "base", self.doc["base"], self.out["runs"][0]
        for s, got in zip(self.doc["scenarios"], self.out["runs"][1:]):
            yield s["name"], s, got

    def test_vectors_have_the_expected_shape(self):
        self.assertEqual(len(self.doc["scenarios"]), 5)
        self.assertEqual({s["switches"]["aic_source"] for s in self.doc["scenarios"]}, {"m1", "m2", "avg"})
        self.assertEqual({s["switches"]["m2_k_choice"] for s in self.doc["scenarios"]}, {"last", "mean4", "trend"})
        self.assertGreaterEqual(len(self.doc["base"]["rows"]), 40)

    def test_every_row_and_period_matches_python(self):
        bad, n = [], 0
        for name, want, got in self._runs():
            self.assertEqual(set(want["rows"]), set(got["rows"]), name)
            self.assertEqual(want["tag"], got["tag"], name)
            for row, cells in want["rows"].items():
                tol = TOL_RATIO if int(row) in RATIO_ROWS else TOL_RS
                self.assertEqual(set(cells), set(got["rows"][row]), f"{name} row {row}")
                for p, w in cells.items():
                    n += 1
                    g = got["rows"][row][p]
                    # tolerance is absolute (Rs crore / EPS / ratios); a mismatch row is [run, row, period, python, js]
                    if not isinstance(g, (int, float)) or abs(g - w) > tol:
                        bad.append((name, row, p, w, g))
        self.assertGreater(n, 6 * 40 * 20)
        if bad:
            table = "\n".join("%-11s row %-3s %-7s python %-22r js %r" % b for b in bad[:60])
            self.fail(f"{len(bad)} of {n} cells differ\n{table}")

    def test_costs_v2_cases_match_python(self):
        cases = self.doc["costs_v2"]["cases"]
        self.assertEqual([c["name"] for c in cases], ["costs_v2_base", "costs_v2_overrides", "costs_v2_ipo_runrate",
                                                      "costs_v2_ipo_runrate_overrides", "costs_v2_share_decay",
                                                      "costs_v2_share_decay_overrides", "costs_v2_published",
                                                      "costs_v2_residual_growth_overrides"])
        bad, n = [], 0
        for want, got in zip(cases, self.out["costs_v2"]):
            for row, cells in want["rows"].items():
                for p, w in cells.items():       # bit-identical: no tolerance
                    n += 1
                    if got["rows"][row][p] != w:
                        bad.append((want["name"], row, p, w, got["rows"][row][p]))
            self.assertEqual(want["tag"], got["tag"])
            for key in ("v2_levers", "components", "lines", "treasury"):
                walk(want[key], got[key], f"{want['name']}/{key}", 0.0, bad)
        self.assertGreater(n, 8 * 40 * 20)
        self.assertEqual(bad[:20], [])

    def test_costs_v2_needs_evidence_and_rejects_orphan_levers(self):
        res = subprocess.run([NODE, "-"], input=(RUN_JS.split("const out")[0] % (json.dumps(self.doc), JS.read_text())) + """
const bad = [];
for (const f of [() => cdslModelRun(inp, null, { costs_mode: 'v2' }), () => cdslModelRun(inp, { v2_ipf_ratio: 0.05 }, null),
  () => cdslModelRun(inp, { v2_nope: 1 }, { costs_mode: 'v2' }, DATA.costs_v2.evidence)]) { try { f(); bad.push('ran'); } catch (e) { bad.push(e.message); } }
process.stdout.write(JSON.stringify(bad));""", capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        msgs = json.loads(res.stdout)
        self.assertEqual(len(msgs), 3)
        self.assertNotIn("ran", msgs)

    def test_default_levers_match(self):
        bad = []
        walk(self.doc["levers"], self.out["levers"], "levers", 1e-9, bad)
        self.assertEqual(bad, [])
        self.assertEqual(self.doc["switches"], self.out["switches"])

    def test_backtests_of_both_aic_methods(self):
        bad = []
        walk(self.doc["backtests"], self.out["backtests"], "backtests", 1e-9, bad)
        self.assertEqual(bad, [])

    def test_valuation_vectors(self):
        v, bad = self.doc["valuation"], []
        want = {k: v[k] for k in ("ttm_series", "pe_series", "window", "bands_all", "bands_window", "implied_prices",
                                  "implied_price", "pe_skips_nonpositive_eps")}
        want["ttm_on"] = v["ttm_on"]
        walk(want, self.out["valuation"], "valuation", 1e-9, bad)
        self.assertEqual(bad, [])
        self.assertIsNone(v["ttm_on"][0]["value"])          # before the 4th quarter there is no TTM EPS

    def test_scenarios_actually_move_the_model(self):
        base = self.doc["base"]["rows"]["47"]["FY30"]
        self.assertTrue(all(abs(s["rows"]["47"]["FY30"] - base) > 1 for s in self.doc["scenarios"]))


if __name__ == "__main__":
    unittest.main()
