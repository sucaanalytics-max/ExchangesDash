"""CDSL model tab (dashboard/js/35-cdsl.js) in Node, no DOM: the shell's pure builders on the engine's published run.

The repo has no DOM harness, so the rx* components are stubbed with plain strings; what is checked is the logic: the mirror
reproduces the published lines on load, the KPI values are the published lines, a scenario re-runs the mirror and is counted,
reset returns to base, and the tabs build HTML carrying those numbers. Skipped when the run folder is not on this machine
(env CDSL_RUN_DIR, default the engine worktree)."""

import json
import os
import subprocess
import unittest
from pathlib import Path

from helpers import DASHBOARD, NODE

RUN = Path(os.environ.get("CDSL_RUN_DIR", str(Path(__file__).resolve().parents[2] / "brokersdashboard-cdsl" / "out" / "cdsl" / "run_2026-12-04")))
RUN_PARITY = Path(os.environ.get("CDSL_RUN_DIR_PARITY", str(RUN.parent / "run_2026-12-04_parity")))   # the pure workbook run

HARNESS = """
const fs = require('fs');
const RUN = %s, DASH = %s;
const rd = f => JSON.parse(fs.readFileSync(RUN + '/' + f, 'utf8'));
const g = globalThis;
g.registerBrokerView = () => {}; g.brokerSection = () => null; g.escHtml = x => String(x);
g.fmtNum = (v, d = 1) => Number(v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
g.fmtLongDate = x => x; g.rxDate = x => x;
g.rxPanel = o => `<panel>${o.title}${o.meta || ''}${o.right || ''}${o.body || ''}${o.foot || ''}${o.how || ''}</panel>`;
g.rxKpi = (l, v, s, o = {}) => `<kpi>${l}|${v}|${s}${o.extra || ''}</kpi>`;
g.rxKpis = a => a.join(''); g.rxChip = t => `[${t}]`; g.rxSeg = () => '<seg>'; g.rxAlert = h => `<alert>${h}</alert>`;
g.rxHow = (s, h) => h; g.rxLegend = () => ''; g.rxCanvas = () => ''; g.rxSignedPct = v => (v >= 0 ? '+' : '-') + (Math.abs(v) * 100).toFixed(1);
g.RX = new Proxy({}, { get: () => '#000' });
const src = ['35-cdsl-model.js', '35-cdsl.js'].map(f => fs.readFileSync(DASH + '/js/' + f, 'utf8')).join('\\n');
(0, eval)(src + '\\n;globalThis.T = { cdslVLoad, cdslVM1, cdslVG, cdslVChanges, cdslVSetLever, cdslVNiftyPreset, cdslVScenarioRun, cdslVBuildAic, cdslVBuildTxn, cdslVBuildIpo, cdslVBuildCas, cdslVBuildCosts, cdslVBuildPl, cdslVBuildVal, cdslVBuildDcf, cdslVBuildBeta, cdslDRun, cdslDOnInput, cdslDInputs, cdslMDcf, cdslVValWindow, cdslVPlCsv, cdslVLeverVal, cdslWCagr, cdslWGrowth, cdslWBandValue, cdslWOnInput, cdslWPeRate, cdslWSaveDefault, cdslWDefParse, cdslWWeights, cdslWSdLevels, cdslWWeighted, cdslWSgn, cdslWCr, cdslWCell, cdslWQShift, cdslVBuildCas, cdslWShareHistory, cdslVCasFy, cdslVRegHistory, cdslVRegWindow, cdslVReadInput, cdslVDraftEff, CDSL_V_NOT_V2, cdslVDrawerHtml, cdslVRestore, CDSL_V_DRAWER_COSTS, cdslVAicRegCtl, CDSL_V_REG_WINS, cdslVRegAic, CDSL_V_FIELDS, cdslVSetBlock: cdslVSetLever, CDSL_V_FIELDS, cdslVReset, cdslVSetSwitch, cdslVWbRun, cdslVV2Bridge, cdslVEff, get S() { return CDSL_V; } };');
g.POSTS = [];
global.fetch = async (url, opts = {}) => url.includes('/api/cdsl-defaults') ? (opts.method === 'POST'
  ? (g.POSTS.push(JSON.parse(opts.body)), { ok: !(g.SAVE_ANSWER && !g.SAVE_ANSWER.ok), status: g.SAVE_ANSWER && !g.SAVE_ANSWER.ok ? 400 : 200, json: async () => g.SAVE_ANSWER || { ok: true, saved: Object.assign({}, JSON.parse(opts.body), { saved_at: '2026-12-17T11:30:00+00:00' }) } })
  : { ok: true, json: async () => g.DEFAULTS || {} }) : ({ ok: true, json: async () => { const v = /view=(\\w+)/.exec(url)[1]; return v === 'valuation' && g.VAL_EMPTY ? {} : rd({ lines: 'model_lines.json', evidence: 'evidence.json', inputs: 'inputs.json', run: 'run.json', valuation: 'valuation.json' }[v]); } });
%s
"""


def node(body, run=RUN):
    script = HARNESS % (json.dumps(str(run)), json.dumps(str(DASHBOARD)), body)
    res = subprocess.run([NODE, "-"], input=f"(async () => {{ {script} }})().catch(e => {{ console.error(e); process.exit(1); }});", capture_output=True, text=True)
    if res.returncode:
        raise RuntimeError(res.stderr)
    return json.loads(res.stdout)


FYS = ["FY27", "FY28", "FY29", "FY30"]


def lines_of(run):
    return {(r["period_key"], r["line"]): r["value"] for r in json.loads((run / "model_lines.json").read_text())}


def wb_ref():
    """'Cost mode: Workbook' on the published base = workbook costs + the other published switches (ipo_runrate, AB 9 Dec;
    share_decay and residual_growth, AB 11 Dec 2026): the engine's run of it, from the vectors fixture (wb_costs_published.rows), keyed like
    lines_of."""
    from pathlib import Path as _P
    rows = json.loads((_P(__file__).parent / "fixtures" / "cdsl_model_vectors.json").read_text())["wb_costs_published"]["rows"]
    return {(f"FY 20{f[2:]}", "r" + r): v[f] for r, v in rows.items() for f in FYS if f in v}


@unittest.skipUnless((RUN / "model_lines.json").is_file() and (RUN_PARITY / "model_lines.json").is_file(), "published and parity CDSL runs not on this machine")
class CdslCostMode(unittest.TestCase):
    """The published run is the driver model v2 (AB, 4 Dec 2026) + ipo_runrate (AB, 9 Dec 2026); Workbook costs is a scenario
    that keeps the IPO switch, checked against the engine's workbook-costs + ipo_runrate run (vectors fixture)."""

    def test_base_is_v2_and_workbook_is_a_scenario(self):
        out = node("""
await T.cdslVLoad();
const o = { ok: T.S.ok, reason: T.S.reason, pubV2: T.S.pubV2, hasEv: !!T.S.v2ev, sw: T.S.baseSwitches.costs_mode };
const fys = ['FY27', 'FY28', 'FY29', 'FY30'];
o.base = { pat: fys.map(f => T.cdslVG('b', 47, f)), cost: fys.map(f => T.cdslVG('b', 40, f)), eps: fys.map(f => T.cdslVG('b', 50, f)) };
o.mirror = { pat: fys.map(f => T.cdslVEff().rows[47][f]), cost: fys.map(f => T.cdslVEff().rows[40][f]) };   // mirror at the published switches
o.baseHtml = T.cdslVBuildCosts(); o.top = T.cdslVBuildAic();
o.changes0 = T.cdslVChanges().length;
T.cdslVSetSwitch('costs_mode', 'workbook'); T.cdslVScenarioRun();
o.err = T.S.scErr; o.changes1 = T.cdslVChanges().map(c => c.label);
o.wbPat = fys.map(f => T.cdslVG('s', 47, f)); o.wbCost = fys.map(f => T.cdslVG('s', 40, f)); o.wbEps = fys.map(f => T.cdslVG('s', 50, f));
o.wbHtml = T.cdslVBuildCosts(); o.wbTop = T.cdslVBuildAic(); o.pl = T.cdslVBuildPl(); o.val = T.cdslVBuildVal();
T.cdslVSetSwitch('costs_mode', 'v2'); T.cdslVScenarioRun(); o.backChanges = T.cdslVChanges().length; o.backSc = T.S.sc;
T.cdslVSetLever('v2_ipf_ratio', 0.043); T.cdslVScenarioRun(); o.ipfPat28 = T.S.sc.rows[47].FY28; o.ipfHtml = T.cdslVBuildCosts();
T.cdslVSetSwitch('costs_mode', 'workbook'); T.cdslVScenarioRun(); o.afterLevers = Object.keys(T.S.scen.levers).length;
process.stdout.write(JSON.stringify(o));
""")
        self.assertTrue(out["ok"], out["reason"])
        self.assertTrue(out["pubV2"] and out["hasEv"] and out["sw"] == "v2")
        pub = lines_of(RUN)
        for key, row in (("pat", "r47"), ("cost", "r40"), ("eps", "r50")):      # no scenario: the base IS the published run
            for got, f in zip(out["base"][key], FYS):
                self.assertAlmostEqual(got, pub[(f"FY 20{f[2:]}", row)], delta=0.01, msg=f"{key} {f}")
        for key, row in (("pat", "r47"), ("cost", "r40")):                         # and the mirror reproduces it
            for got, f in zip(out["mirror"][key], FYS):
                self.assertAlmostEqual(got, pub[(f"FY 20{f[2:]}", row)], delta=0.01, msg=f"mirror {key} {f}")
        self.assertEqual(out["changes0"], 0)
        self.assertNotIn("Scenario active", out["top"])
        self.assertIn("Costs: driver model v2, approved by AB on 4 Dec 2026. Workbook mode is kept for comparison.", out["baseHtml"])
        for needle in ("Bridge: Workbook", "Mapping to the four deck rows", "Driver model v2: cost components"):
            self.assertIn(needle, out["baseHtml"])
        self.assertNotIn("pending AB", out["baseHtml"])
        # choosing Workbook re-runs as a scenario and equals the engine's workbook-costs run (IPO switch kept)
        self.assertEqual(out["err"], "")
        self.assertEqual(out["changes1"], ["Cost mode: Workbook"])
        wb = wb_ref()
        for key, row in (("wbPat", "r47"), ("wbCost", "r40"), ("wbEps", "r50")):
            for got, f in zip(out[key], FYS):
                self.assertAlmostEqual(got, wb[(f"FY 20{f[2:]}", row)], delta=0.01, msg=f"{key} {f}")
        self.assertIn("Workbook mode (scenario)", out["wbHtml"])
        self.assertNotIn("Bridge: Workbook", out["wbHtml"])
        self.assertIn("Scenario active: 1 input changed", out["wbTop"])
        self.assertNotIn("undefined", out["baseHtml"] + out["wbHtml"] + out["pl"] + out["val"])
        # back to v2 = no change; a v2 lever is a change; leaving v2 drops it
        self.assertEqual(out["backChanges"], 0)
        self.assertIsNone(out["backSc"])
        self.assertGreater(out["ipfPat28"], out["base"]["pat"][1])          # a lower IPF ratio lifts PAT
        self.assertIn("Bridge: Workbook", out["ipfHtml"])
        self.assertEqual(out["afterLevers"], 0)

    def test_bridge_values(self):
        out = node("""
await T.cdslVLoad();
const wb = T.cdslVWbRun().rows, v2 = T.cdslVEff().rows, rows = [36, 37, 38, 39, 40, 28, 45, 47, 50];
process.stdout.write(JSON.stringify({ wb: rows.map(r => ['FY27', 'FY28', 'FY29', 'FY30'].map(f => wb[r][f])),
  v2: rows.map(r => ['FY27', 'FY28', 'FY29', 'FY30'].map(f => v2[r][f])) }));
""")
        pub, wbr = lines_of(RUN), wb_ref()
        for i, row in enumerate(("r36", "r37", "r38", "r39", "r40", "r28", "r45", "r47", "r50")):
            for k, f in enumerate(FYS):
                k_ = (f"FY 20{f[2:]}", row)
                self.assertAlmostEqual(out["wb"][i][k], wbr[k_], delta=0.01, msg=f"wb {row} {f}")
                self.assertAlmostEqual(out["v2"][i][k], pub[k_], delta=0.01, msg=f"v2 {row} {f}")
        r1 = lambda xs: [round(x, 1) for x in xs]
        # with ipo_runrate (AB, 9 Dec) + share_decay and residual_growth (AB, 11 Dec 2026); before both: wb costs 756.5/887.7/1027.9/1171.0,
        # v2 PAT 567.8/612.3/714.0/892.5
        self.assertEqual(r1(out["wb"][4]), [754.8, 884.4, 1022.7, 1162.3])      # total costs, Workbook
        self.assertEqual(r1(out["v2"][4]), [744.8, 885.5, 1041.0, 1215.8])      # published v2, KYC 17.5%
        self.assertEqual(r1(out["wb"][7]), [538.0, 568.9, 654.6, 810.2])        # PAT
        self.assertEqual(r1(out["v2"][7]), [545.6, 568.8, 642.4, 772.1])
        self.assertEqual([round(x, 2) for x in out["wb"][8]], [25.74, 27.22, 31.32, 38.77])   # EPS
        self.assertEqual([round(x, 2) for x in out["v2"][8]], [26.10, 27.22, 30.73, 36.94])


@unittest.skipUnless((RUN / "model_lines.json").is_file(), "published CDSL run not on this machine")
class CdslView(unittest.TestCase):
    def test_parity_kpis_and_scenario(self):
        out = node("""
await T.cdslVLoad();
const o = { ok: T.S.ok, reason: T.S.reason };
o.aic = ['FY27', 'FY28', 'FY29', 'FY30'].map(fy => [T.cdslVM1('b', fy).aic, T.cdslVG('b', 20, 'Q4' + fy), T.cdslVM1('b', fy).folios, T.cdslVG('b', 17, 'Q4' + fy)]);
o.txn = ['FY27', 'FY28', 'FY29', 'FY30'].map(fy => T.cdslVG('b', 24, fy));
o.html0 = T.cdslVBuildAic() + T.cdslVBuildTxn();
T.cdslVSetLever('nifty_view', T.cdslVNiftyPreset('flat')); T.cdslVScenarioRun();
o.changes = T.cdslVChanges().length; o.scAic28 = T.cdslVM1('s', 'FY28').aic; o.baseAic28 = T.cdslVM1('b', 'FY28').aic;
o.html1 = T.cdslVBuildAic();
T.cdslVReset(); o.after = T.cdslVChanges().length; o.sc = T.S.sc;
process.stdout.write(JSON.stringify(o));
""".replace("T.cdslVReset()", "T.S.scen = { levers: {}, switches: {} }; T.cdslVScenarioRun()"))
        self.assertTrue(out["ok"], out["reason"])
        for fy, (aic, line, folios, line_f) in zip(["FY27", "FY28", "FY29", "FY30"], out["aic"]):
            self.assertEqual(aic, line, fy)
            self.assertEqual(folios, line_f, fy)
        lines = json.loads((RUN / "model_lines.json").read_text())
        pub = {(r["period_key"], r["line"]): r["value"] for r in lines}
        self.assertEqual(out["txn"], [pub[(f"FY 20{fy[2:]}", "r24")] for fy in ["FY27", "FY28", "FY29", "FY30"]])
        self.assertIn("BO-accounts method", out["html0"])
        self.assertNotIn("Scenario active", out["html0"])
        self.assertEqual(out["changes"], 14)
        self.assertLess(out["scAic28"], out["baseAic28"])
        self.assertIn("Scenario active: 14 inputs changed", out["html1"])
        self.assertEqual(out["after"], 0)
        self.assertIsNone(out["sc"])


    def test_new_tabs_render_published_numbers(self):
        out = node("""
g.VAL_EMPTY = true;
await T.cdslVLoad();
const o = {}, fys = ['FY27', 'FY28', 'FY29', 'FY30'];
o.ok = T.S.ok;
o.kpi = { ipo: fys.map(f => T.cdslVG('b', 25, f)), pat: fys.map(f => T.cdslVG('b', 47, f)), cost: fys.map(f => T.cdslVG('b', 40, f)) };
o.html = { ipo: T.cdslVBuildIpo(), cas: T.cdslVBuildCas(), costs: T.cdslVBuildCosts(), pl: T.cdslVBuildPl(), val: T.cdslVBuildVal() };
o.csvQ = T.cdslVPlCsv('q'); o.csvA = T.cdslVPlCsv('a'); T.S.plView = 'q'; o.plQ = T.cdslVBuildPl(); T.S.plView = 'a';
T.cdslVSetBlock('employee_growth.H2FY27', 0.30); T.cdslVSetBlock('ipo_appetite.FY28', 1.5); T.cdslVScenarioRun();
o.changes = T.cdslVChanges().map(c => c.id); o.scErr = T.S.scErr;
o.scCost = [T.cdslVG('b', 40, 'FY28'), T.cdslVG('s', 40, 'FY28')]; o.scIpo = [T.cdslVG('b', 25, 'FY28'), T.cdslVG('s', 25, 'FY28')];
o.csvS = T.cdslVPlCsv('q'); o.htmlS = T.cdslVBuildPl() + T.cdslVBuildCosts() + T.cdslVBuildIpo();
process.stdout.write(JSON.stringify(o));
""")
        self.assertTrue(out["ok"])
        lines = {(r["period_key"], r["line"]): r["value"] for r in json.loads((RUN / "model_lines.json").read_text())}
        fy = lambda r, f: lines[(f"FY 20{f[2:]}", r)]
        fys = ["FY27", "FY28", "FY29", "FY30"]
        for key, row in (("ipo", "r25"), ("pat", "r47"), ("cost", "r40")):
            self.assertEqual(out["kpi"][key], [fy(row, f) for f in fys], key)
        h = out["html"]
        for tab, needle in (("ipo", "IPO / CA income"), ("cas", "e-CAS income"), ("costs", "total costs"), ("pl", "PAT"), ("val", "EPS")):
            self.assertIn(needle, h[tab], tab)
        self.assertIn(f"{fy('r25', 'FY27'):,.1f}", h["ipo"])
        self.assertIn(f"{fy('r40', 'FY30'):,.1f}", h["costs"])
        self.assertIn("Download CSV", h["pl"])
        self.assertIn("cdsl-wt", h["pl"])
        self.assertNotIn("undefined", "".join(h.values()))
        self.assertNotIn("Coming in the next batch", "".join(h.values()))
        # valuation: the empty state, no price, no band numbers
        self.assertIn("[SOURCE NEEDED: CDSL daily share price series]", h["val"])
        self.assertIn("P/E bands appear once the engine publishes valuation.json", h["val"])
        self.assertNotIn("percentile", h["val"].lower())
        # P&L CSV: header, status row, one row per P&L line; 24 quarters or 6 years
        q = out["csvQ"].strip().split("\n")
        self.assertEqual(q[0].split(",")[0], "Rs crore unless stated")
        self.assertEqual(len(q[0].split(",")), 25)
        self.assertEqual(q[0].split(",")[1], "Q1 FY25")
        self.assertEqual(q[1].split(",")[1:3], ["Actual", "Actual"])
        self.assertEqual(q[1].split(",")[-1], "Estimate")
        self.assertEqual(len(q), 2 + 31)
        a = out["csvA"].strip().split("\n")
        self.assertEqual(a[0], "Rs crore unless stated,FY25,FY26,FY27,FY28,FY29,FY30")
        self.assertEqual(len(a), 2 + 25)
        pat = next(r for r in a if r.startswith("Net profit (PAT),"))
        self.assertEqual(pat.split(",")[3:], [f"{fy('r47', f):.1f}" for f in fys[:1] + fys[1:]])
        import csv
        eps = next(r for r in csv.reader(q) if r[0] == "EPS, ₹")
        self.assertEqual(len(eps), 25)
        self.assertEqual(eps[-1], f"{lines[('Q4 FY 2030', 'r50')]:.2f}")
        # P&L in the wealth format: Annual is the default view; the quarterly view is the alternative
        self.assertIn("5-year CAGR", out["html"]["pl"])
        self.assertIn("Consolidated P&L · quarterly", out["plQ"])
        self.assertNotIn("5-year CAGR", out["plQ"])
        self.assertIn("Online data and investment income", h["cas"])          # moved from the P&L tab
        self.assertNotIn("Online data: fitted vs actual", h["pl"])
        # scenario: block levers count one each, costs and IPO rise, the CSV gains Scenario and Delta rows
        self.assertEqual(out["scErr"], "")
        self.assertEqual(sorted(out["changes"]), ["employee_growth.H2FY27", "ipo_appetite.FY28"])
        self.assertGreater(out["scCost"][1], out["scCost"][0])
        self.assertGreater(out["scIpo"][1], out["scIpo"][0])
        self.assertIn("[Scenario]", out["csvS"])
        self.assertIn("[Delta]", out["csvS"])
        self.assertIn("Scenario active: 2 inputs changed", out["htmlS"])
        self.assertIn("the open scenario (2 inputs changed", out["htmlS"])        # the P&L intro carries the SCENARIO tag

    def test_spec_evidence_panels_render_and_placeholders_only_when_absent(self):
        out = node("""
await T.cdslVLoad();
const o = { ok: T.S.ok, keys: Object.keys(T.S.ev) };
const aicAll = () => { const h = ['sum', 'drv', 'evd', 'app'].map(v => { T.S.aicView = v; return T.cdslVBuildAic(); }).join(''); T.S.aicView = 'sum'; return h; };
o.html = { aic: aicAll(), txn: T.cdslVBuildTxn(), ipo: T.cdslVBuildIpo(), cas: T.cdslVBuildCas(), costs: T.cdslVBuildCosts() };
const gone = ['m1_index_choice', 'm1_up_down', 'm1_organic_vs_new', 'm1_implied_folios_monthly', 'm2_bo_monthly', 'm2_active_accounts', 'txn_backtest', 'ipo_counts_monthly', 'ipo_counts_annual',
  'ipo_tariff', 'ipo_appetite_misses', 'cas_ar_history', 'costs_ar_evidence', 'costs_history', 'costs_deck_ar_map', 'costs_commentary'];
gone.forEach(k => { delete T.S.ev[k]; });
o.bare = { aic: aicAll(), txn: T.cdslVBuildTxn(), ipo: T.cdslVBuildIpo(), cas: T.cdslVBuildCas(), costs: T.cdslVBuildCosts() };
process.stdout.write(JSON.stringify(o));
""")
        self.assertTrue(out["ok"])
        ev = {e["chart_key"]: e["payload"] for e in json.loads((RUN / "evidence.json").read_text())}
        h = out["html"]
        for tab, needles in (
            ("aic", ["2 · Why the Nifty 500, and why 12 months lagged", "1 · Holders follow the Nifty 500 with a lag", "AIC by bill year", "Sensitivity: FY29E / FY30E AIC", "3 · Has it worked?", "Holder growth in up quarters vs down quarters", "Organic vs new-listing holder growth", "Monthly cross-check: implied folios per CDSL account",
                     "CDSL BO accounts, monthly", "Why active accounts were rejected", "[SOURCE NEEDED: AB"]),
            ("txn", ["Back-test: cash trades", "Revenue per trade"]),
            ("ipo", ["Misses vs the fit, and retail appetite", "Main-board IPOs by month", "Main-board IPOs a year, FY14 to FY27 to date", "CDSL tariff behind the per-IPO income", "[SOURCE NEEDED: SEBI Handbook"]),
            ("cas", ["Annual-report revenue history: e-CAS and e-voting", "e-CAS income per account"]),
            ("costs", ["Annual-report cost evidence, FY21 to FY26, with PDF pages", "Cost history: annual report FY21 to FY26", "Deck lines", "Management commentary on costs, with transcript pages", "Claim vs data"])):
            for n in needles:
                self.assertIn(n, h[tab], (tab, n))
        # values come from the payloads
        u = ev["m1_up_down"]["rows"]
        self.assertIn(f"{u[0]['avg_organic_qoq'] * 100:.2f} %", h["aic"])
        self.assertIn("-4.7 %", h["aic"])                                              # cumulative organic growth Jun-25 to Sep-26 (-4.66%)
        self.assertIn(f"{ev['cas_ar_history']['rows'][5]['ecas_income_cr']:,.1f}", h["cas"])
        self.assertIn("p.321", h["cas"])                                              # AR FY26 note 19 page
        self.assertIn("26.12", h["costs"])                                            # cost per head FY23
        self.assertIn("p.5", h["costs"]); self.assertIn("p.11", h["costs"])           # transcript pages
        rows = {r["quarter"]: r for r in ev["txn_backtest"]["rows"]}
        self.assertIn(f"{rows['Q2FY27']['revenue_per_trade_rs']:.3f}", h["txn"])
        self.assertNotIn("Not built yet", "".join(h.values())); self.assertNotIn("undefined", "".join(h.values()))
        self.assertNotIn("Not in this run's published evidence", "".join(h.values()))   # nothing missing in the published run
        # a run without the payloads keeps the placeholder / the missing note, and builds
        b = out["bare"]
        self.assertIn("Evidence not published yet", b["cas"]); self.assertIn("Evidence not published yet", b["costs"])
        for tab in ("aic", "txn", "ipo"):
            self.assertIn("Not in this run's published evidence", b[tab], tab)
        self.assertNotIn("undefined", "".join(b.values()))

    def test_valuation_view_served(self):
        import http.client, subprocess, sys, time, socket
        s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
        proc = subprocess.Popen([sys.executable, str(DASHBOARD.parent / "scripts" / "serve_cdsl_local.py"), str(port)], env={**os.environ, "CDSL_RUN_DIR": str(RUN)}, stdout=subprocess.DEVNULL)
        try:
            for _ in range(50):
                try:
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=2); c.request("GET", "/api/cdsl?view=valuation"); r = c.getresponse(); break
                except OSError:
                    time.sleep(0.1)
            self.assertEqual(r.status, 200)
            self.assertEqual(json.loads(r.read()), json.loads((RUN / "valuation.json").read_text()))
        finally:
            proc.terminate()
        api = (DASHBOARD / "api" / "cdsl.js").read_text()
        self.assertIn("'valuation'", api)
        self.assertIn("sb_cdsl_valuation", api)

    def test_client_bands_equal_published(self):
        out = node("""
await T.cdslVLoad();
const V = T.S.val, o = { has: !!V, wins: {} };
for (const [k, w] of [['6M', '6M'], ['1Y', '1Y'], ['2Y', '2Y'], ['3Y', '3Y'], ['since_2025-04-01', 'since_2025-04-01']]) {
  const r = T.cdslVValWindow(V.daily, w); o.wins[k] = { band: r.band, from: r.from, to: r.to };
}
o.custom = T.cdslVValWindow(V.daily, 'custom', '2025-04-01', '2026-12-04').band;
o.html = T.cdslVBuildVal();
o.eps30 = T.cdslWCell(50, 'FY30').v;
o.ps3 = T.cdslVValWindow(V.daily, '3Y', '', '', 'mcap_sales');
o.ps3py = V.daily.filter(r => r.mcap_sales != null && r.date >= o.ps3.from).map(r => r.mcap_sales);
T.S.valWin = '1Y'; o.html1y = T.cdslVBuildVal(); T.S.valWin = '3Y';
T.S.scen = { levers: {}, switches: {} }; T.cdslVSetLever('tax_rate', 0.30); T.cdslVScenarioRun(); o.htmlSc = T.cdslVBuildVal();
process.stdout.write(JSON.stringify(o));
""")
        pub = json.loads((RUN / "valuation.json").read_text())
        self.assertTrue(out["has"])
        for k, b in pub["bands"].items():
            got = out["wins"][k]
            self.assertEqual(got["from"], b["from"], k)
            self.assertEqual(got["to"], b["to"], k)
            self.assertEqual(got["band"]["n"], b["n"], k)
            for f in ("mean", "sd", "plus1", "minus1", "plus2", "minus2"):
                self.assertAlmostEqual(got["band"][f], b[f], delta=1e-9, msg=f"{k} {f}")
        self.assertAlmostEqual(out["custom"]["mean"], pub["bands"]["since_2025-04-01"]["mean"], delta=1e-9)
        f = {"close_latest": pub["daily"][-1]["close"]}
        h = out["html"]
        for needle in ("PAT and EPS growth", "Mcap / TTM total income (x)", "Trailing P/E (x)", "Target price", "Weighted average",
                       "Inputs", "Sources · quarterly PAT, total income and share-count history", "PAT check · Workbook vs driver model v2",
                       "Cross-check against StockScans on 4 Dec 2026: P/E 59.35x (ours 59.4x)", "Q2 FY 2027"):
            self.assertIn(needle, h)
        for gone in ("Latest close", "Implied price", "Forward P/E", "data-cdsl-w=\"pe", "Reset inputs to default"):
            self.assertNotIn(gone, h)
        # Mcap / TTM total income band over the daily mcap_sales of the window (sample SD)
        import statistics
        xs = out["ps3py"]
        self.assertEqual(out["ps3"]["band"]["n"], len(xs))
        self.assertAlmostEqual(out["ps3"]["band"]["mean"], statistics.mean(xs), delta=1e-9)
        self.assertAlmostEqual(out["ps3"]["band"]["sd"], statistics.stdev(xs), delta=1e-9)
        self.assertIn(f"{out['ps3']['band']['mean']:.2f}x", h)
        self.assertNotEqual(out["html1y"], h)
        # target price: P/E band and Mcap / Sales band only, weights 60 / 40, Mean ± 1 SD of the 3Y bands. P/E on FY30E EPS discounted
        # to FY27 at 18% a year (AB, 11 Dec 2026); Mcap / Sales on the latest TTM total income
        last, b3 = pub["daily"][-1], pub["bands"]["3Y"]
        ps = statistics.mean(xs), statistics.stdev(xs)
        self.assertGreater(out["eps30"], 0)
        val = {c: (b3["mean"] + k * b3["sd"]) * out["eps30"] / 1.18 ** 3 for c, k in (("bear", -1), ("base", 0), ("bull", 1))}
        vps = {c: (ps[0] + k * ps[1]) * last["ttm_sales_cr"] / last["shares_cr"] for c, k in (("bear", -1), ("base", 0), ("bull", 1))}
        tp = h[h.index("Target price"):]
        for c in ("bear", "base", "bull"):
            for v in (val[c], vps[c], 0.6 * val[c] + 0.4 * vps[c]):
                self.assertIn(f">{round(v):,}<", tp)
        self.assertIn("P/E 60% · Mcap / Sales 40%", tp)
        self.assertIn("discounted to FY27 at 18% a year for 3 years", tp)
        self.assertEqual(tp.count('data-cdsl-w="w:'), 2)
        self.assertNotIn("[SOURCE NEEDED", h)
        self.assertNotIn("undefined", h)
        self.assertIn(f"{f['close_latest']:,.2f}", h)
        self.assertIn("the open scenario", out["htmlSc"])
        for t in (h, out["html1y"], out["htmlSc"]):
            self.assertNotIn("percentile", t.lower())

    def test_pe_discount_rate_input(self):
        # The P/E discount rate is an input beside the target price (AB, 11 Dec 2026): standard 18%, saved in this browser
        out = node("""
const mem = {}; g.localStorage = { getItem: k => k in mem ? mem[k] : null, setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
await T.cdslVLoad(); T.S.valWin = '3Y';
const o = { def: T.cdslWPeRate(), eps: T.cdslWCell(50, 'FY30').v, h18: T.cdslVBuildVal() };
o.handled = T.cdslWOnInput({ dataset: { cdslW: 'disc:pe' }, value: '12' });
o.r12 = T.cdslWPeRate(); o.h12 = T.cdslVBuildVal();
T.cdslWOnInput({ dataset: { cdslW: 'disc:pe' }, value: '' }); o.blank = T.cdslWPeRate();
T.cdslWOnInput({ dataset: { cdslW: 'disc:pe' }, value: '150' }); o.big = T.cdslWPeRate();
T.cdslWOnInput({ dataset: { cdslW: 'disc:pe' }, value: '18' }); o.std = mem['cdsl-pe-disc-v1'] === undefined;
process.stdout.write(JSON.stringify(o));
""")
        pub = json.loads((RUN / "valuation.json").read_text())
        b3 = pub["bands"]["3Y"]
        self.assertEqual(out["def"], 0.18)
        self.assertTrue(out["handled"])
        self.assertAlmostEqual(out["r12"], 0.12, places=12)
        self.assertEqual((out["blank"], out["big"]), (0.18, 0.18))
        self.assertTrue(out["std"])     # typing the standard rate clears the saved edit
        h18, h12 = out["h18"], out["h12"]
        self.assertIn('data-cdsl-w="disc:pe" value="18"', h18)
        self.assertNotIn('data-cdsl="tp-disc-reset"', h18)
        self.assertIn('data-cdsl-w="disc:pe" value="12"', h12)
        self.assertIn('data-cdsl="tp-disc-reset"', h12)
        self.assertIn("discounted to FY27 at 12% a year for 3 years", h12)
        tp = h12[h12.index("Target price"):]
        self.assertIn(f">{round(b3['mean'] * out['eps'] / 1.12 ** 3):,}<", tp)

    def test_save_as_default(self):
        # Save as default (AB, 17 Dec 2026): the saved settings are everyone's default; edits stay in the browser until saved
        out = node("""
const mem = {}; g.localStorage = { getItem: k => k in mem ? mem[k] : null, setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
const o = {};
await T.cdslVLoad(); o.stdRate = T.cdslWPeRate(); o.stdWin = T.S.valWin; o.hStd = T.cdslVBuildVal();
g.DEFAULTS = { weights: { pe: 100, ps: 0 }, sd_levels: { pe: { base: 0, spread: 1 }, ps: { base: -0.5, spread: 1.5 } }, pe_disc: 0.2, period: '2Y', saved_at: '2026-12-17T11:30:00+00:00' };
await T.cdslVLoad();
o.rate = T.cdslWPeRate(); o.win = T.S.valWin; o.w = T.cdslWWeights(); o.lv = T.cdslWSdLevels(); o.hDef = T.cdslVBuildVal();
T.cdslWOnInput({ dataset: { cdslW: 'disc:pe' }, value: '20' }); o.sameIsNoEdit = mem['cdsl-pe-disc-v1'] === undefined;
T.cdslWOnInput({ dataset: { cdslW: 'disc:pe' }, value: '15' }); o.hEdit = T.cdslVBuildVal();
g.SAVE_ANSWER = { ok: false, error: 'Too many saves: try again in 10 minutes' };
await T.cdslWSaveDefault(); o.hErr = T.cdslVBuildVal(); o.keptEdit = mem['cdsl-pe-disc-v1'];
g.SAVE_ANSWER = null;
await T.cdslWSaveDefault(); o.posted = g.POSTS; o.hSaved = T.cdslVBuildVal(); o.memAfter = Object.keys(mem); o.rateAfter = T.cdslWPeRate(); o.defDisc = T.S.valDef.disc;
o.bad = [T.cdslWDefParse({}), T.cdslWDefParse(Object.assign({}, g.DEFAULTS, { period: '5Y' })), T.cdslWDefParse(Object.assign({}, g.DEFAULTS, { pe_disc: 1 })),
  T.cdslWDefParse(Object.assign({}, g.DEFAULTS, { sd_levels: { pe: { base: 0.3, spread: 1 }, ps: { base: 0, spread: 1 } } }))];
process.stdout.write(JSON.stringify(o));
""")
        # nothing saved: the standard 18 %, 3Y; Save disabled
        self.assertEqual((out["stdRate"], out["stdWin"]), (0.18, "3Y"))
        self.assertIn("No default saved yet", out["hStd"])
        self.assertIn('data-cdsl="tp-save" disabled', out["hStd"])
        # a saved default is what the page opens with
        self.assertEqual((out["rate"], out["win"]), (0.2, "2Y"))
        self.assertEqual(out["w"], {"pe": 100, "ps": 0})
        self.assertEqual(out["lv"]["ps"], {"base": -0.5, "spread": 1.5})
        h = out["hDef"]
        self.assertIn('data-cdsl-w="disc:pe" value="20"', h)
        self.assertIn("Default saved", h)
        self.assertIn('data-cdsl="tp-save" disabled', h)
        self.assertNotIn('data-cdsl="tp-disc-reset"', h)
        self.assertTrue(out["sameIsNoEdit"])     # typing the saved rate is no edit
        # an edit enables Save and offers Reset to the saved default
        self.assertIn('data-cdsl="tp-save">Save as default', out["hEdit"])
        self.assertIn("Reset to 20%", out["hEdit"])
        self.assertIn("Changed: discount rate", out["hEdit"])
        # a refused Save keeps the edit and says why
        self.assertIn("Not saved: Too many saves", out["hErr"])
        self.assertEqual(out["keptEdit"], "0.15")
        # a good Save posts the settings in use, becomes the default and clears this browser's edits
        self.assertEqual(out["posted"][-1], {"weights": {"pe": 100, "ps": 0}, "sd_levels": {"pe": {"base": 0, "spread": 1}, "ps": {"base": -0.5, "spread": 1.5}}, "pe_disc": 0.15, "period": "2Y"})
        self.assertEqual((out["defDisc"], out["rateAfter"]), (0.15, 0.15))
        self.assertNotIn("cdsl-pe-disc-v1", out["memAfter"])
        self.assertIn("Saved: everyone now opens with these settings", out["hSaved"])
        self.assertEqual(out["bad"], [None, None, None, None])

    def test_aic_yoy_row(self):
        # AB, 18 Dec 2026: a YoY row under "= AIC for the bill year": each bill ÷ the bill before − 1
        out = node("""
await T.cdslVLoad();
const o = { ok: T.S.ok, aic: {} };
['FY22', 'FY23', 'FY24', 'FY25', 'FY26', 'FY27', 'FY28', 'FY29', 'FY30'].forEach(f => { o.aic[f] = T.cdslVM1(['FY28', 'FY29', 'FY30'].includes(f) ? 's' : 'b', f).aic ?? cdslVAicHist(f).aic; });   // the bills the table shows
o.html = T.cdslVBuildAic();
process.stdout.write(JSON.stringify(o));
""")
        self.assertTrue(out["ok"])
        import re
        rows = re.findall(r'<tr class="([^"]*)"><td class="td stick">([^<]*)</td>(.*?)</tr>', out["html"])
        labels = [r[1] for r in rows]
        i = labels.index("YoY")
        self.assertEqual(labels[i - 1], "= AIC for the bill year, ₹ Cr")
        self.assertEqual(labels[i + 1], "AIC booked in the P&L, ₹ Cr")
        self.assertIn("yoy", rows[i][0].split())
        cells = re.findall(r'<span class="cdsl-n" tabindex="0" title="([^"]*)">([^<]*)</span>', rows[i][2])
        # FY23–FY27 and FY28E–FY30E; the YoY (FY27) and CAGR columns are plain "—" (no growth of a growth)
        self.assertEqual(len(cells), 8)
        self.assertEqual(rows[i][2].count('<td class="td num mut">—</td>'), 2)
        years = ["FY23", "FY24", "FY25", "FY26", "FY27", "FY28", "FY29", "FY30"]
        sgn = lambda v: ("+" if v > 0 else "−" if v < 0 else "") + f"{abs(v) * 100:.1f}%"
        a = out["aic"]
        for (title, text), fy in zip(cells, years):
            prev = "FY" + str(int(fy[2:]) - 1)
            if a.get(fy) and a.get(prev):
                self.assertEqual(text, sgn(a[fy] / a[prev] - 1), fy)
                self.assertIn(f"AIC YoY {fy}:", title)
            else:
                self.assertEqual(text, "—", fy)   # never "n/d": the row is derived
        self.assertNotIn("n/d", rows[i][2])
        # FY22 and FY23 have no billed folios: their figures are AIC booked, and the cells that use them say so
        self.assertIn("FY22 and FY23: AIC booked in the P&L", cells[0][0])
        self.assertIn("(FY23: AIC booked in the P&L", cells[1][0])
        for title, _ in cells[2:]:
            self.assertNotIn("AIC booked", title)                       # FY25 onward, estimates included: bills
        self.assertIn("AIC YoY: each bill ÷ the bill before − 1.", out["html"])

    def test_dcf_tab(self):
        # DCF tab (AB, 11 Dec 2026): Bear / Base / Bull growth for years 1-5 and 6-10, shared terminal growth and cost of capital, implied P/Es
        out = node("""
const mem = {}; g.localStorage = { getItem: k => k in mem ? mem[k] : null, setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
await T.cdslVLoad();
const o = { eps0: T.cdslWCell(50, 'FY27').v, h: T.cdslVBuildDcf(), R: T.cdslDRun() };
o.handled = T.cdslDOnInput({ dataset: { cdslD: 'base:g1' }, value: '20' }); o.R20 = T.cdslDRun(); o.h20 = T.cdslVBuildDcf();
T.cdslDOnInput({ dataset: { cdslD: 'base:g1' }, value: '15' }); o.cleared = mem['cdsl-dcf-v1'] === undefined;
T.cdslDOnInput({ dataset: { cdslD: 'k' }, value: '5' }); o.Rbad = T.cdslDRun(); o.hbad = T.cdslVBuildDcf();
o.notMine = T.cdslDOnInput({ dataset: { cdslW: 'disc:pe' }, value: '12' });
process.stdout.write(JSON.stringify(o));
""")
        def dcf(e0, g1, g2, tg, k):   # independent restatement of the two-stage earnings DCF
            pv, eps = 0.0, e0
            for t in range(1, 11):
                eps *= 1 + (g1 if t <= 5 else g2)
                pv += eps / (1 + k) ** t
            return pv + eps * (1 + tg) / (k - tg) / (1 + k) ** 10
        e0, R = out["eps0"], out["R"]
        for c, (g1, g2) in {"bear": (0.10, 0.08), "base": (0.15, 0.12), "bull": (0.20, 0.15)}.items():
            v = dcf(e0, g1, g2, 0.06, 0.12)
            self.assertAlmostEqual(R["cases"][c]["r"]["value"], v, places=6)
            self.assertAlmostEqual(R["cases"][c]["r"]["pe0"], v / e0, places=9)
            self.assertAlmostEqual(R["cases"][c]["r"]["pe1"], v / (e0 * (1 + g1)), places=9)
            self.assertIn(f">{R['cases'][c]['r']['pe0']:.1f}x<", out["h"])
        self.assertAlmostEqual(out["R20"]["cases"]["base"]["r"]["value"], dcf(e0, 0.20, 0.12, 0.06, 0.12), places=6)
        self.assertAlmostEqual(out["R20"]["cases"]["bear"]["r"]["value"], R["cases"]["bear"]["r"]["value"], places=9)   # one case only
        self.assertTrue(out["handled"]); self.assertFalse(out["notMine"]); self.assertTrue(out["cleared"])
        self.assertIn('data-cdsl-d="base:g1" value="20"', out["h20"]); self.assertIn('data-cdsl="dcf-reset">', out["h20"])
        self.assertIn('data-cdsl="dcf-reset" disabled', out["h"])
        self.assertTrue(all(out["Rbad"]["cases"][c]["r"] is None for c in ("bear", "base", "bull")))   # k <= terminal growth
        self.assertIn("must exceed terminal growth", out["hbad"])
        for h in (out["h"], out["h20"], out["hbad"]):
            self.assertNotIn("undefined", h); self.assertNotIn("NaN", h)

    def test_high_beta_tab(self):
        # High Beta Market Proxy (AB, 11 Dec 2026): the static study's KPIs, chart canvas and lead / lag table
        hb = (DASHBOARD / "data" / "cdsl_high_beta.json").read_text()
        out = node("""
await T.cdslVLoad();
const o = { none: T.cdslVBuildBeta() };
T.S.hb = %s; o.h = T.cdslVBuildBeta();
process.stdout.write(JSON.stringify(o));
""" % hb)
        doc = json.loads(hb)
        self.assertIn("did not load", out["none"])   # the harness serves no static file
        h = out["h"]
        self.assertIn('Rolling 4-week return', h)   # the harness stubs rxCanvas
        self.assertIn(f"{doc['stats']['corr_week']:.2f}", h); self.assertIn(f"{doc['stats']['beta']:.2f}×", h)
        self.assertEqual(h.count("Nifty 500 leads by"), 8 + 6); self.assertEqual(h.count("CDSL leads by"), 8 + 6 + 1)   # + the KPI's lag
        sig = [r for r in doc["ccf_weekly"] + doc["ccf_monthly"] if abs(r["corr"]) > r["band"]]
        self.assertEqual(h.count("cell-fav"), len(sig))
        self.assertNotIn("undefined", h); self.assertNotIn("NaN", h)

    def test_empty_valuation_keeps_source_needed(self):
        out = node("""
g.VAL_EMPTY = true;
await T.cdslVLoad();
process.stdout.write(JSON.stringify({ val: T.S.val, html: T.cdslVBuildVal() }));
""")
        self.assertIsNone(out["val"])
        self.assertIn("[SOURCE NEEDED: CDSL daily share price series]", out["html"])
        self.assertNotIn("percentile", out["html"].lower())

    def test_wealth_format_logic(self):
        out = node("""
await T.cdslVLoad();
const o = {};
o.cagr = [T.cdslWCagr(100, 121, 2), T.cdslWCagr(0, 10, 1), T.cdslWCagr(-5, 10, 1), T.cdslWCagr(10, null, 1), T.cdslWCagr(100, 50, 1)];
const vals = { FY21: 100, FY23: 125, FY25: 150, FY26: 180, FY30: 360 };
const gr = T.cdslWGrowth(y => vals[y] == null ? null : vals[y], 'FY26', 'FY30');
o.g = { yoy: gr.yoy.v, c3: gr.c3.v, c5: gr.c5.v, cE: gr.cE.v, srcE: gr.cE.src, srcNull: T.cdslWGrowth(() => null, 'FY26', 'FY30').yoy.src };
o.sgn = [T.cdslWSgn(0.1749), T.cdslWSgn(-0.192), T.cdslWSgn(null), T.cdslWCr(-0.2), T.cdslWCr(474159), T.cdslWCr(137.214, 2)];
o.band = [T.cdslWBandValue({ mean: 20, sd: 2, denom: 1000, shares: 20 }, -1), T.cdslWBandValue({ mean: 1, sd: 2, denom: 1000, shares: 20 }, -1)];
o.w = [T.cdslWWeighted([{ w: 40, v: 100 }, { w: 40, v: 200 }, { w: 20, v: 300 }]), T.cdslWWeighted([{ w: 50, v: 100 }, { w: 0, v: null }]), T.cdslWWeighted([{ w: 50, v: 100 }, { w: 10, v: null }])];
o.q = [T.cdslWQShift('Q1FY26', -4), T.cdslWQShift('Q1FY26', -1), T.cdslWQShift('Q4FY30', 1)];
o.cell = { fy23: T.cdslWCell(47, 'FY23'), fy21aic: T.cdslWCell(23, 'FY21'), q1fy24: T.cdslWCell(30, 'Q1FY24'), fy26: T.cdslWCell(47, 'FY26'), fy28: T.cdslWCell(47, 'FY28') };
o.sh = T.cdslWShareHistory(T.S.val.daily);
process.stdout.write(JSON.stringify(o));
""")
        self.assertAlmostEqual(out["cagr"][0], 0.1, places=12)
        self.assertEqual(out["cagr"][1:4], [None, None, None])
        self.assertAlmostEqual(out["cagr"][4], -0.5, places=12)
        g = out["g"]
        self.assertAlmostEqual(g["yoy"], 0.2, places=12)
        self.assertAlmostEqual(g["c3"], (180 / 125) ** (1 / 3) - 1, places=12)    # FY23 -> FY26
        self.assertAlmostEqual(g["c5"], (180 / 100) ** (1 / 5) - 1, places=12)    # FY21 -> FY26
        self.assertAlmostEqual(g["cE"], 2 ** (1 / 4) - 1, places=12)              # FY26 -> FY30E
        self.assertIn("(FY30 ÷ FY26)^(1/4) − 1", g["srcE"])
        self.assertIn("blank", g["srcNull"])
        self.assertEqual(out["sgn"], ["+17.5%", "\u221219.2%", "—", "0", "4,74,159", "137.21"])
        self.assertAlmostEqual(out["band"][0], 18 * 1000 / 20, places=9)
        self.assertIsNone(out["band"][1])                                         # a non-positive multiple has no value
        self.assertAlmostEqual(out["w"][0], 180, places=9)
        self.assertEqual(out["w"][1], 100)                                        # a 0-weight method without a value is ignored
        self.assertIsNone(out["w"][2])                                            # a weighted method without a value blanks the average
        self.assertEqual(out["q"], ["Q1FY25", "Q4FY25", "Q1FY31"])
        ev = {e["chart_key"]: e["payload"] for e in json.loads((RUN / "evidence.json").read_text())}["pl_history"]
        c = out["cell"]
        self.assertEqual(c["fy23"]["v"], ev["annual"]["r47"]["FY23"]["v"])
        self.assertIn(ev["annual"]["r47"]["FY23"]["src"], c["fy23"]["src"])
        self.assertEqual(c["fy21aic"]["v"], 86.12); self.assertIn("p.194", c["fy21aic"]["src"])   # FY20-FY22 AIC: annual reports
        self.assertEqual(c["q1fy24"]["v"], ev["quarterly"]["r30"]["Q1 FY24"]["v"])
        pub = lines_of(RUN)
        self.assertEqual(c["fy26"]["v"], pub[("FY 2026", "r47")]); self.assertFalse(c["fy26"]["est"])
        self.assertAlmostEqual(c["fy28"]["v"], pub[("FY 2028", "r47")], delta=1e-9); self.assertTrue(c["fy28"]["est"])
        self.assertIn("9_PL_Model!", c["fy28"]["src"])
        self.assertEqual([x["shares"] for x in out["sh"]], [10.45, 20.9])
        self.assertEqual(out["sh"][1]["from"], "2024-08-23")

    def test_holder_chart_periods(self):
        out = node("""
await T.cdslVLoad();
const h = T.cdslVRegHistory(), W = (w, f, t) => T.cdslVRegWindow(h, w, f, t).map(p => p.date);
process.stdout.write(JSON.stringify({ n: h.length, first: h[0].date, last: h[h.length - 1].date, inReg: h.filter(p => p.in_regression).length,
  w: { ALL: W('ALL'), '5Y': W('5Y'), '2Y': W('2Y'), c: W('custom', '2020-03-31', '2021-03-31'), open: W('custom', '', '2017-06-30') },
  html: T.cdslVAicRegCtl(), wins: T.CDSL_V_REG_WINS.map(w => w[1]),
  aic: Object.fromEntries(h.map((p, i) => [p.date, T.cdslVRegAic(h)[i]]).filter(x => x[1]).map(([d, a]) => [d, a.v])) }));
""")
        ev = {e["chart_key"]: e["payload"] for e in json.loads((RUN / "evidence.json").read_text())}["m1_regression"]
        self.assertEqual(out["n"], len(ev["history"]))
        self.assertEqual(out["first"], "2016-12-31")                             # 8a row 11: the 10-year view starts Dec-2016
        self.assertEqual(out["inReg"], ev["n"])                                   # the fit's quarters are flagged, the rest is context
        self.assertEqual(out["w"]["ALL"][0], out["first"])
        self.assertEqual(len(out["w"]["5Y"]), 20); self.assertEqual(len(out["w"]["2Y"]), 8)
        self.assertEqual(out["w"]["5Y"][-1], out["last"])
        self.assertEqual(out["w"]["c"], ["2020-03-31", "2020-06-30", "2020-09-30", "2020-12-31", "2021-03-31"])
        self.assertEqual(out["w"]["open"], ["2016-12-31", "2017-03-31", "2017-06-30"])
        self.assertEqual(out["wins"], ["5Y", "4Y", "3Y", "2Y", "Custom", "ALL"])
        lv = {20: 77.48, 21: 86.12, 22: 115.4, 23: 183.22, 24: 254.6, 25: 326, 26: 456}    # FY17-FY19: no report on file
        self.assertEqual(sorted(out["aic"]), [f"20{y}-03-31" for y in range(21, 27)])     # growth from FY21
        for y in range(21, 27):
            self.assertAlmostEqual(out["aic"][f"20{y}-03-31"], lv[y] / lv[y - 1] - 1, places=12)
        self.assertIn('data-cdsl-regline="aic"', out["html"])
        self.assertIn("40 quarters on file, Dec-16 to Sep-26", out["html"])

    def test_apply_reads_only_changed_inputs(self):
        out = node("""
await T.cdslVLoad();
const S = T.S, F = T.CDSL_V_FIELDS, eff = T.cdslVDraftEff();
const el = (attr, key, value) => ({ dataset: { [attr]: key }, value: String(value) });
// every field as the drawer shows it (rounded): no change
F.forEach(f => T.cdslVReadInput(el('cdslLever', f.key, (T.cdslVLeverVal(eff, f.key) * f.scale).toFixed(f.dp))));
Object.keys(S.defLevers.nifty_view).forEach(q => T.cdslVReadInput(el('cdslNifty', q, (S.defLevers.nifty_view[q] * 100).toFixed(2))));
const none = T.cdslVChanges().length;
const before = T.cdslVG('b', 47, 'FY28');
T.cdslVReadInput(el('cdslLever', 'v2_g_employee', (eff.v2_g_employee * 100 + 5).toFixed(2)));
const ids = T.cdslVChanges().map(c => c.id);
T.cdslVScenarioRun();
process.stdout.write(JSON.stringify({ none, ids, before, after: T.cdslVG('s', 47, 'FY28'), mode: T.S.baseSwitches.costs_mode, notv2: T.CDSL_V_NOT_V2,
  blank: T.cdslVReadInput(el('cdslLever', 'tax_rate', '')) }));
""")
        self.assertEqual(out["none"], 0)                                   # the rounded display of an untouched field is not a change
        self.assertEqual(out["ids"], ["v2_g_employee"])
        self.assertLess(out["after"], out["before"])                       # higher employee growth: lower FY28 PAT
        self.assertFalse(out["blank"])
        self.assertEqual(out["mode"], "v2")
        self.assertEqual(out["notv2"], ["employee_growth.H2FY27", "taper_employee_pp", "sebi_ipf_ratio"])

    def test_drawer_holds_only_nifty_and_cost_growth(self):
        out = node("""
await T.cdslVLoad();
const html = T.cdslVDrawerHtml(), levers = [...html.matchAll(/data-cdsl-lever="([^"]+)"/g)].map(m => m[1]);
globalThis.localStorage = { s: { cdslScenario: JSON.stringify({ levers: { tax_rate: 0.3, v2_g_employee: 0, nifty_view: T.S.defLevers.nifty_view }, switches: { aic_source: 'm2', costs_mode: 'workbook' } }) },
  getItem(k) { return this.s[k] ?? null; }, setItem(k, v) { this.s[k] = v; }, removeItem(k) { delete this.s[k]; } };
T.cdslVRestore();
process.stdout.write(JSON.stringify({ levers, nifty: (html.match(/data-cdsl-nifty=/g) || []).length, segs: /data-rx-seg/.test(html), apply: html.includes('data-cdsl="apply"'),
  kept: Object.keys(T.S.scen.levers).sort(), sw: T.S.scen.switches }));
""")
        self.assertEqual(out["levers"], ["v2_g_employee", "employee_growth.H2FY27", "taper_employee_pp", "it_growth.H2FY27", "taper_it_pp", "admin_growth.H2FY27"])
        self.assertGreater(out["nifty"], 0)
        self.assertFalse(out["segs"])                                       # the AIC source and k choice are gone from the drawer
        self.assertTrue(out["apply"])
        self.assertEqual(out["kept"], ["nifty_view", "v2_g_employee"])      # a saved input the drawer no longer shows is dropped
        self.assertEqual(out["sw"], {"costs_mode": "workbook"})

    def test_no_percentile_in_the_view(self):
        src = (DASHBOARD / "js" / "35-cdsl.js").read_text()
        self.assertNotIn("percentile", src.lower())
        self.assertNotIn("percentile", (DASHBOARD.parent / "scripts" / "serve_cdsl_local.py").read_text().lower())
        import re
        self.assertNotIn("pct_", re.sub(r"\b(?:v2_)?(?:sebi|dp|kyc|evoting_cost|ecas_cost|impairment)_pct_\w+", "", src))     # the engine's costs_v2 lever names are the one exception


if __name__ == "__main__":
    unittest.main()
