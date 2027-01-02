"""/api/house-targets (dashboard/api/house-targets.js, _house-targets-core.js), the targets OctoTusk
shows for BSE, MCX and NSE, in Node: the figures against the Valuation Model tab's own rendered
"ADR estimate" table, the steps to the next two years, what makes an exchange unavailable, the
new quarter with its fee change, the token check and a database that does not answer."""

import json
import re
import subprocess
import unittest

from helpers import DASHBOARD, JS_FILES, NODE

CORE = DASHBOARD / "api" / "_house-targets-core.js"
API = DASHBOARD / "api" / "house-targets.js"
TOKEN = "t" * 40
SAVED_AT = "2026-12-29T09:00:00.123456+00:00"
BSE_SAVE = {"adr": 22, "adrQ": "Q3 FY 2027", "g": 6, "d2": 5}
ENV = {"PULSE_READ_TOKEN": TOKEN, "SUPABASE_URL": "https://example.supabase.co", "SUPABASE_SERVICE_KEY": "service-key"}


def node(script):
    out = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True)
    if out.returncode:
        raise RuntimeError(out.stderr)
    return json.loads(out.stdout)


# A COMPARE edit that puts the data back to 2026, with the fixed inputs' year to match, for the tests about the
# 1 Jan 2027 fee change. All three exchanges, since the file has one year for them all.
TO_31_DEC_2026 = """
for (const e of ['bse', 'mcx', 'nse']) { const d = files[`data/${e}_dashboard_data.json`]; d.daily_all = d.daily_all.filter(r => r.date < '2027-01-01'); }
files['data/valuation_inputs.json'].fy = 2028;
"""


# Runs the core and, in a context holding EVERY dashboard script, the tab that people read.
# `edit` (JS) may change the parsed files first: files['data/bse_dashboard_data.json'] …
COMPARE = r"""
const fs = require('fs'), vm = require('vm');
const { CORE, ROOT, FILES, saved, edit } = CFG;
const core = require(CORE), files = {}, reads = [];
for (const ex of core.EXCHANGES) for (const k of ['dashboard_data', 'share_analysis']) files[`data/${ex}_${k}.json`] = JSON.parse(fs.readFileSync(`${ROOT}/data/${ex}_${k}.json`, 'utf8'));
files['data/valuation_inputs.json'] = JSON.parse(fs.readFileSync(`${ROOT}/data/valuation_inputs.json`, 'utf8'));
// The fixed inputs' year as the data stand, so these tests outlive the April roll (its own test sets it back)
files['data/valuation_inputs.json'].fy = +files['data/bse_dashboard_data.json'].daily_all.at(-1).fy_quarter.slice(-4) + 1;
new Function('files', edit || '')(files);
const read = f => { reads.push(f); return files[f] ? JSON.stringify(files[f]) : fs.readFileSync(`${ROOT}/${f}`, 'utf8'); };
const got = core.makeTargets(read)(saved);

const stub = new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : stub, apply: () => stub, construct: () => stub, set: () => true });
const ctx = { console, setTimeout: () => 0, setInterval: () => 0, clearTimeout() {}, clearInterval() {}, files, saved };
for (const n of ['document', 'Chart', 'localStorage', 'sessionStorage', 'navigator', 'location', 'history', 'matchMedia', 'getComputedStyle', 'fetch', 'addEventListener', 'removeEventListener', 'requestAnimationFrame', 'ResizeObserver', 'IntersectionObserver', 'MutationObserver', 'innerWidth', 'innerHeight', 'performance']) ctx[n] = stub;
ctx.window = ctx.self = ctx;
vm.createContext(ctx);
for (const f of FILES) new vm.Script(fs.readFileSync(`${ROOT}/${f}`, 'utf8').replace(/\nstartDashboard\(\);\s*$/, '\n'), { filename: f }).runInContext(ctx);
const tab = new vm.Script(`(() => {
  const d = valuationWithShared(valuationDefaultsFrom(files['data/valuation_inputs.json']), { saved, can_save: false });
  return Object.fromEntries(VALUATION_EXCHANGES.map(ex => {
    const c = valuationContextFor(files['data/' + ex + '_dashboard_data.json'], files['data/' + ex + '_share_analysis.json'], ex);
    return [ex, valuationTabHTML(ex, { ...d, error: null }, c, [], null)];
  }));
})()`).runInContext(ctx);
process.stdout.write(JSON.stringify({ got, tab, reads }));
"""


def compare(saved=None, edit=""):
    rows = {ex: {"inputs": {}, "updated_at": None, "updated_by": None} for ex in ("bse", "mcx", "nse")}
    for ex, inputs in (saved or {}).items():
        rows[ex] = {"inputs": inputs, "updated_at": SAVED_AT, "updated_by": "asha@tuskinvest.com"}
    cfg = {"CORE": str(CORE), "ROOT": str(DASHBOARD), "FILES": JS_FILES, "saved": rows, "edit": edit}
    return node(f"const CFG = {json.dumps(cfg)};\n{COMPARE}")


def table_average(html):
    """The Weighted average row of the tab's 'ADR estimate' table (its 45 DMA one while the estimate is blank): as printed."""
    table = (re.search(r'aria-label="ADR estimate triangulation".*?</table>', html, re.S)
             or re.search(r'aria-label="45 DMA triangulation".*?</table>', html, re.S)).group(0)
    row = next(r for r in re.findall(r"<tr.*?</tr>", table, re.S) if "eighted average" in r)
    cells = [re.sub(r"<[^>]+>", "", c).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
    return [int(c.replace(",", "").replace("₹", "")) for c in cells[:3]]


@unittest.skipUnless(NODE, "node not installed")
class SameAsThePage(unittest.TestCase):
    def assertSameAsTab(self, out):
        for ex, t in out["got"]["exchanges"].items():
            with self.subTest(ex=ex):
                self.assertIsNotNone(t, out["got"]["unavailable"])
                self.assertEqual([round(x) for x in t["today"]], table_average(out["tab"][ex]))

    def test_the_figures_are_the_tabs_adr_estimate_table(self):
        self.assertSameAsTab(compare())

    def test_a_save_moves_both_the_same_way(self):
        before, after = compare(), compare({"bse": BSE_SAVE | {"adr": 26, "pe1": 47}})
        self.assertSameAsTab(after)
        self.assertGreater(after["got"]["exchanges"]["bse"]["today"][1], before["got"]["exchanges"]["bse"]["today"][1])
        self.assertEqual(after["got"]["exchanges"]["bse"]["pe"][1], 47)
        self.assertEqual(after["got"]["exchanges"]["bse"]["saved_at"], SAVED_AT)
        self.assertEqual(after["got"]["exchanges"]["mcx"], before["got"]["exchanges"]["mcx"])

    def test_bses_fee_step_up_and_margin_follow_the_page(self):
        base = compare({"bse": BSE_SAVE | {"fee": 0, "margin": 50}}, TO_31_DEC_2026)
        for change in ({"fee": 8, "margin": 50}, {"fee": 0, "margin": 55}):
            out = compare({"bse": BSE_SAVE | change}, TO_31_DEC_2026)
            self.assertSameAsTab(out)
            self.assertGreater(out["got"]["exchanges"]["bse"]["today"][1], base["got"]["exchanges"]["bse"]["today"][1])
            self.assertEqual(out["got"]["exchanges"]["nse"], base["got"]["exchanges"]["nse"])

    def test_a_new_quarter_and_its_fees_follow_the_page(self):
        # BSE's first session of Q4, at the new fee rates, with the estimate still the one for Q3
        out = compare({"bse": BSE_SAVE}, TO_31_DEC_2026 + """
          const d = files['data/bse_dashboard_data.json'];
          d.daily_all.push({ ...d.daily_all[d.daily_all.length - 1], date: '2027-01-01', fy_quarter: 'Q4 FY 2027' });""")
        self.assertSameAsTab(out)
        bse = out["got"]["exchanges"]["bse"]
        self.assertEqual((bse["quarter"], bse["data_date"]), ("Q4 FY 2027", "2027-01-01"))
        self.assertEqual((bse["estimate"]["quarter"], bse["estimate"]["stale"]), ("Q3 FY 2027", True))

    def test_the_next_two_years_are_the_vf_files_steps(self):
        t = compare({"bse": BSE_SAVE})["got"]["exchanges"]["bse"]
        for i in range(3):
            self.assertAlmostEqual(t["y1"][i], t["today"][i] * 1.05 * 1.18, places=6)
            self.assertAlmostEqual(t["y2"][i], t["today"][i] * 1.05 * 1.18 * 1.18, places=6)
        self.assertEqual((t["discount_to_today_pct"], t["discount_to_fy_end_pct"], t["next_year_growth_pct"]), (5, 18, 18))
        self.assertEqual(t["y2_fy"], t["y1_fy"] + 1)

    def test_an_estimate_without_a_quarter_is_not_called_current(self):
        blank = "for (const e of ['bse', 'mcx', 'nse']) delete files['data/valuation_inputs.json'].exchanges[e].editable.adr_estimate_quarter;"
        ex = compare({"nse": {"adr": 70, "adrQ": "Q3 FY 2027"}}, blank)["got"]["exchanges"]
        self.assertEqual((ex["mcx"]["estimate"]["quarter"], ex["mcx"]["estimate"]["stale"]), (None, None))
        self.assertEqual(ex["nse"]["estimate"]["quarter"], "Q3 FY 2027")
        self.assertIsInstance(ex["nse"]["estimate"]["stale"], bool)

    def test_a_blank_estimate_uses_the_45_day_average_as_the_page_does(self):
        out = compare({"mcx": {"adr": None}})
        self.assertSameAsTab(out)
        self.assertEqual(out["got"]["exchanges"]["mcx"]["estimate"], {"adr": None, "quarter": None, "stale": False, "is_45dma": True})

    def test_no_name_goes_out(self):
        self.assertNotIn("asha", json.dumps(compare({"bse": BSE_SAVE})["got"]))


@unittest.skipUnless(NODE, "node not installed")
class NeverAPartialAnswer(unittest.TestCase):
    def test_a_missing_method_makes_the_exchange_unavailable(self):
        out = compare(edit="files['data/mcx_share_analysis.json'].status = 'collecting';")["got"]
        self.assertIsNone(out["exchanges"]["mcx"])
        self.assertIn("reg", out["unavailable"]["mcx"])
        self.assertIsNotNone(out["exchanges"]["bse"])

    def test_a_saved_value_the_page_ignores_makes_it_unavailable(self):
        out = compare({"bse": {"pe1": -4}})["got"]
        self.assertIsNone(out["exchanges"]["bse"])
        self.assertIn("pe1", out["unavailable"]["bse"])

    def test_fixed_inputs_for_another_year_make_every_exchange_unavailable(self):
        out = compare(edit="files['data/valuation_inputs.json'].fy -= 1;")["got"]
        self.assertEqual(set(out["exchanges"].values()), {None})
        self.assertTrue(all("fixed inputs are for FY" in w for w in out["unavailable"].values()), out["unavailable"])

    def test_no_daily_rows(self):
        cfg = {"CORE": str(CORE), "ROOT": str(DASHBOARD)}
        out = node(f"""const {{ CORE, ROOT }} = {json.dumps(cfg)}, fs = require('fs');
          const read = f => f === 'data/nse_dashboard_data.json' ? '{{"daily_all":[]}}' : fs.readFileSync(ROOT + '/' + f, 'utf8');
          const none = {{ inputs: {{}}, updated_at: null }};
          process.stdout.write(JSON.stringify(require(CORE).makeTargets(read)({{ bse: none, mcx: none, nse: none }})));""")
        self.assertEqual((out["exchanges"]["nse"], out["unavailable"]["nse"]), (None, "no daily rows"))


def call(headers=None, env=None, method="GET", rows=(), fail=False):
    cfg = {"API": str(API), "headers": headers or {}, "env": ENV if env is None else env, "method": method, "rows": list(rows), "fail": fail}
    return node(f"const CFG = {json.dumps(cfg)};" + r"""
      for (const k of ['PULSE_READ_TOKEN', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) delete process.env[k];
      Object.assign(process.env, CFG.env);
      console.error = () => {}; console.log = () => {};
      const calls = [];
      globalThis.fetch = async url => { calls.push(String(url)); return CFG.fail ? { ok: false, status: 500, text: async () => 'boom' } : { ok: true, json: async () => CFG.rows }; };
      const res = { code: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(x) { this.code = x; return this; }, json(b) { this.body = b; return this; } };
      require(CFG.API)({ method: CFG.method, headers: CFG.headers }, res).then(() =>
        process.stdout.write(JSON.stringify({ status: res.code, body: res.body, headers: res.headers, calls })));""")


@unittest.skipUnless(NODE, "node not installed")
class Handler(unittest.TestCase):
    AUTH = {"authorization": f"Bearer {TOKEN}"}

    def test_the_token_is_the_only_way_in(self):
        for headers, env in (({}, None), ({"authorization": "Bearer wrong"}, None), ({"authorization": TOKEN}, None),
                             (self.AUTH, {**ENV, "PULSE_READ_TOKEN": ""}), ({"authorization": "Bearer short"}, {**ENV, "PULSE_READ_TOKEN": "short"})):
            out = call(headers, env)
            self.assertEqual((out["status"], out["body"], out["calls"]), (401, {"error": "Unauthorized"}, []))

    def test_answers_with_the_saved_inputs(self):
        out = call(self.AUTH, rows=[{"exchange": "bse", "inputs": BSE_SAVE, "updated_at": SAVED_AT, "updated_by": "asha@tuskinvest.com"}])
        self.assertEqual((out["status"], out["headers"]["cache-control"]), (200, "private, no-store"))
        self.assertEqual(sorted(out["body"]["exchanges"]), ["bse", "mcx", "nse"])
        bse = out["body"]["exchanges"]["bse"]   # null once the file's year is past, from April until it is updated
        self.assertTrue(bse["saved_at"] == SAVED_AT if bse else "fixed inputs" in out["body"]["unavailable"]["bse"])
        self.assertNotIn("asha", json.dumps(out["body"]))

    def test_unreadable_saved_inputs_never_become_the_files_defaults(self):
        out = call(self.AUTH, fail=True)
        self.assertEqual((out["status"], out["body"]), (502, {"error": "The saved inputs could not be read"}))
        self.assertEqual(call(self.AUTH, {"PULSE_READ_TOKEN": TOKEN})["status"], 503)

    def test_get_only(self):
        self.assertEqual(call(self.AUTH, method="POST")["status"], 405)


def expand(glob):
    """Every path a {a,b} glob (nested, no wildcards) names."""
    m = re.search(r"\{([^{}]*)\}", glob)
    if not m:
        return {glob}
    return set().union(*(expand(glob[:m.start()] + part + glob[m.end():]) for part in m.group(1).split(",")))


@unittest.skipUnless(NODE, "node not installed")
class Deployed(unittest.TestCase):
    CONFIG = json.loads((DASHBOARD / "vercel.json").read_text())

    def test_every_file_it_reads_is_shipped_with_the_function(self):
        shipped = expand(self.CONFIG["functions"]["api/house-targets.js"]["includeFiles"])
        self.assertEqual(shipped, set(compare()["reads"]))
        self.assertEqual([f for f in shipped if not (DASHBOARD / f).exists()], [])

    def test_the_scripts_run_in_the_pages_order(self):
        used = [f for f in compare()["reads"] if f.startswith("js/")]
        self.assertEqual(used, [f for f in JS_FILES if f in used])

    def test_never_cached(self):
        rules = {r["source"]: r["headers"] for r in self.CONFIG["headers"]}
        self.assertEqual(rules["/api/house-targets"], [{"key": "Cache-Control", "value": "private, no-store"}])


if __name__ == "__main__":
    unittest.main()
