"""dashboard/api/valuation-inputs.js (the valuation inputs saved for everyone) in Node, against
an in-memory Supabase: who may save (session, PIN, lockout, origin), what may be saved, the
check that nobody's save is overwritten unseen, and its rules against the dashboard's own and
the sign-in middleware's."""

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from helpers import DASHBOARD, NODE, js_eval

API = DASHBOARD / "api"
PIN = "test-pin-42"
ENV = {"AUTH_REQUIRED": "1", "AUTH_SESSION_SECRET": "s" * 40, "SUPABASE_URL": "https://example.supabase.co/",
       "SUPABASE_SERVICE_KEY": "service-key", "VALUATION_SAVE_PIN": PIN}
HOST = "ed.example.com"
T0 = "2026-12-20T10:00:00.123456+00:00"

# Runs the steps in one process (the wrong-PIN count is in memory). A step: { method, body, who,
# cookie, headers, throwBody, env }; the session cookie is sealed by the middleware itself.
RUNNER = r"""
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const [mw, api, cfgPath] = process.argv.slice(2), cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
const { seal, unseal, isAllowed } = await import(mw);
for (const k of ['AUTH_REQUIRED', 'AUTH_SESSION_SECRET', 'AUTH_ALLOWED_DOMAIN', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'VALUATION_SAVE_PIN']) delete process.env[k];
Object.assign(process.env, cfg.env);
const require = createRequire(import.meta.url);
const handler = require(api + '/valuation-inputs.js'), session = require(api + '/_session.js');
handler.limits.failDelayMs = cfg.failDelay ?? 0;
const warned = []; console.warn = m => warned.push(m); console.error = () => {};
const rows = cfg.rows, log = [], calls = [];
const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), json: async () => body });
const hit = (u, r) => [...u.searchParams].every(([k, v]) => !v.startsWith('eq.') || (k === 'updated_at' ? Date.parse(r.updated_at) === Date.parse(v.slice(3)) : r[k] === v.slice(3)));
const write = (i, next) => { log.push({ exchange: next.exchange, before: i < 0 ? {} : rows[i].inputs, after: next.inputs, changed_by: next.updated_by }); if (i < 0) rows.push(next); else rows[i] = next; return next; };
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url), method = opts.method || 'GET', prefer = (opts.headers || {}).Prefer || '';
  calls.push({ method, path: u.pathname, key: opts.headers.apikey, limited: !!opts.signal });
  if (cfg.fail) return reply(500, { message: 'boom' });
  if (method === 'GET') return reply(200, rows.filter(r => hit(u, r)));
  if (method === 'PATCH') return reply(200, rows.flatMap((r, i) => (hit(u, r) ? [write(i, { ...r, ...JSON.parse(opts.body) })] : [])));
  const done = [];
  for (const r of JSON.parse(opts.body)) {
    if (rows.some(x => x.exchange === r.exchange)) { if (!/ignore-duplicates/.test(prefer)) return reply(409, {}); continue; }
    done.push(write(-1, r));
  }
  return reply(201, done);
};
const nowS = Math.floor(Date.now() / 1000), S = process.env.AUTH_SESSION_SECRET || 'x';
const cookieOf = async st => {
  const email = st.who === undefined ? 'asha@tuskinvest.com' : st.who;
  const kinds = { none: null, garbage: 'a.b', valid: await seal({ p: 's', email, exp: nowS + 3600 }, S) };
  kinds.expired = await seal({ p: 's', email, exp: nowS - 5 }, S);
  kinds.wrongKind = await seal({ p: 'o', email, exp: nowS + 3600 }, S);
  kinds.otherSecret = await seal({ p: 's', email, exp: nowS + 3600 }, 'z'.repeat(40));
  kinds.forged = (await seal({ p: 's', email: 'boss@tuskinvest.com', exp: nowS + 3600 }, 'z'.repeat(40))).split('.')[0] + '.' + kinds.valid.split('.')[1];
  kinds.noExpiry = await seal({ p: 's', email }, S);
  return kinds[st.cookie || 'valid'];
};
const out = [], agree = [];
for (const st of cfg.steps) {
  if (st.env) Object.assign(process.env, st.env);
  const c = await cookieOf(st);
  const headers = { host: st.host || 'HOST', origin: 'https://HOST', 'content-type': 'application/json', ...(st.headers || {}) };
  if (c) headers.cookie = 'theme=dark; ed_session=' + c;
  const req = { method: st.method || 'POST', headers };
  Object.defineProperty(req, 'body', { get() { if (st.throwBody) throw new Error('Invalid JSON'); return st.body; } });
  const res = { code: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(x) { this.code = x; return this; }, json(b) { this.body = b; return this; } };
  const m = c ? await unseal(c, S, 's', nowS) : null;
  agree.push([m && isAllowed(m.email, 'tuskinvest.com') ? m.email : null, session.signedInEmail(req)]);
  const t = Date.now(); await handler(req, res);
  out.push({ status: res.code, body: res.body, headers: res.headers, ms: Date.now() - t });
}
process.stdout.write(JSON.stringify({ out, rows, log, calls, warned, agree }));
""".replace("HOST", HOST)


def run(steps, env=None, rows=(), **cfg):
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        shutil.copy(DASHBOARD / "middleware.js", t / "middleware.mjs")
        (t / "run.mjs").write_text(RUNNER)
        (t / "cfg.json").write_text(json.dumps({"steps": steps, "env": ENV if env is None else env, "rows": list(rows), **cfg}))
        p = subprocess.run([NODE, str(t / "run.mjs"), str(t / "middleware.mjs"), str(API), str(t / "cfg.json")], capture_output=True, text=True)
        if p.returncode:
            raise RuntimeError(p.stderr)
        return json.loads(p.stdout)


def row(ex="bse", inputs=None, at=T0, by="ravi@tuskinvest.com"):
    return {"exchange": ex, "inputs": inputs if inputs is not None else {"pe1": 47}, "updated_at": at, "updated_by": by}


def post(inputs, ex="bse", base=None, pin=PIN, **step):
    return {"body": {"exchange": ex, "inputs": inputs, "base_updated_at": base, "pin": pin}, **step}


GET = {"method": "GET"}


@unittest.skipUnless(NODE, "node not installed")
class WhoMaySave(unittest.TestCase):
    def assertNothingWritten(self, got):
        self.assertEqual((got["log"], [c for c in got["calls"] if c["method"] != "GET"]), ([], []))

    def test_signed_in_with_the_pin_saves_under_their_name(self):
        got = run([post({"pe1": 48})])
        self.assertEqual(got["out"][0]["status"], 200)
        saved = got["out"][0]["body"]["saved"]
        self.assertEqual((saved["inputs"], saved["updated_by"]), ({"pe1": 48}, "asha@tuskinvest.com"))
        self.assertEqual(got["log"], [{"exchange": "bse", "before": {}, "after": {"pe1": 48}, "changed_by": "asha@tuskinvest.com"}])
        self.assertTrue(all(c["key"] == "service-key" and c["limited"] for c in got["calls"]))
        self.assertNotIn(PIN, json.dumps([got["out"], got["rows"], got["warned"]]))

    def test_session_is_required_and_read_as_the_middleware_reads_it(self):
        kinds = ["none", "garbage", "expired", "wrongKind", "otherSecret", "forged", "noExpiry"]
        got = run([post({"pe1": 48}, cookie=k) for k in kinds]
                  + [post({"pe1": 48}, who=w) for w in ("x@example.com", "x@tuskinvest.com.evil.com", "a@b@tuskinvest.com", "@tuskinvest.com")])
        self.assertEqual({o["status"] for o in got["out"]}, {401})
        self.assertNothingWritten(got)
        self.assertEqual(run([post({"pe1": 48})])["agree"], [["asha@tuskinvest.com"] * 2])
        for middleware, ours in got["agree"]:
            self.assertEqual(middleware, ours)

    def test_wrong_pin_is_refused_and_five_lock_that_person_out(self):
        got = run([post({"pe1": 48}, pin="nope")] * 5 + [post({"pe1": 48}), post({"pe1": 48}, who="ravi@tuskinvest.com")])
        self.assertEqual([o["status"] for o in got["out"]], [403] * 5 + [429, 200])   # the right PIN too, but not a colleague
        self.assertIn("4 tries left", got["out"][0]["body"]["error"])
        self.assertIn("Locked", got["out"][4]["body"]["error"])
        self.assertGreater(int(got["out"][5]["headers"]["retry-after"]), 0)
        self.assertEqual(len(got["warned"]), 5)

    def test_the_right_pin_clears_the_count(self):
        got = run([post({"pe1": 48}, pin="nope")] * 4 + [post({"pe1": 48})] + [post({"pe1": 49}, pin="nope")] * 4 + [post({"pe1": 48}, base=None)])
        self.assertNotIn(429, [o["status"] for o in got["out"]])

    def test_odd_pins_are_refused(self):
        for pin in (None, "", 123456, ["x"], {"a": 1}, PIN + "x", PIN[:-1], "x" * 101):
            with self.subTest(pin=pin):
                got = run([post({"pe1": 48}, pin=pin)])
                self.assertEqual(got["out"][0]["status"], 403)
                self.assertNothingWritten(got)

    def test_a_wrong_pin_waits(self):
        got = run([post({"pe1": 48}, pin="nope"), post({"pe1": 48})], failDelay=200)
        self.assertGreaterEqual(got["out"][0]["ms"], 190)
        self.assertLess(got["out"][1]["ms"], 150)

    def test_only_from_the_page_and_only_json(self):
        got = run([post({"pe1": 48}, headers={"origin": "https://evil.example"}), post({"pe1": 48}, headers={"origin": ""}),
                   post({"pe1": 48}, headers={"origin": "null"}), post({"pe1": 48}, headers={"content-type": "text/plain"}),
                   post({"pe1": 48}, throwBody=True), {"body": "text"}, {"method": "PUT"}, {"method": "DELETE"}])
        self.assertEqual([o["status"] for o in got["out"]], [403, 403, 403, 415, 400, 400, 405, 405])
        self.assertNothingWritten(got)

    def test_the_supabase_integrations_key_name_works_too(self):
        env = {k: v for k, v in ENV.items() if k != "SUPABASE_SERVICE_KEY"}
        got = run([post({"pe1": 48}), GET], env={**env, "SUPABASE_SERVICE_ROLE_KEY": " role-key\n"}, rows=[])
        self.assertEqual([o["status"] for o in got["out"]], [200, 200])
        self.assertEqual({c["key"] for c in got["calls"]}, {"role-key"})
        both = run([GET], env={**ENV, "SUPABASE_SERVICE_ROLE_KEY": "role-key"}, rows=[])
        self.assertEqual({c["key"] for c in both["calls"]}, {"service-key"})

    def test_missing_settings_refuse_the_save(self):
        for gone in ("AUTH_REQUIRED", "VALUATION_SAVE_PIN", "SUPABASE_URL", "SUPABASE_SERVICE_KEY"):
            with self.subTest(gone=gone):
                got = run([post({"pe1": 48}), GET], env={k: v for k, v in ENV.items() if k != gone}, rows=[row()])
                self.assertEqual(got["out"][0]["status"], 503)
                self.assertNothingWritten(got)
                if gone.startswith("SUPABASE"):
                    self.assertEqual((got["out"][1]["status"], got["out"][1]["body"]["configured"]), (503, False))
                else:   # everyone still reads the saved inputs
                    self.assertEqual((got["out"][1]["status"], got["out"][1]["body"]["can_save"]), (200, False))
        self.assertEqual(run([post({"pe1": 48})], env={**ENV, "VALUATION_SAVE_PIN": "12345"})["out"][0]["status"], 503)   # too short
        self.assertEqual(run([post({"pe1": 48})], env={**ENV, "AUTH_SESSION_SECRET": "short"})["out"][0]["status"], 401)


@unittest.skipUnless(NODE, "node not installed")
class WhatIsSaved(unittest.TestCase):
    def test_get_gives_every_exchange(self):
        got = run([GET], rows=[row()])["out"][0]
        self.assertEqual((got["status"], got["headers"]["cache-control"]), (200, "no-store"))
        none = {"inputs": {}, "updated_at": None, "updated_by": None}
        self.assertEqual(got["body"], {"configured": True, "can_save": True, "saved": {
            "bse": {"inputs": {"pe1": 47}, "updated_at": T0, "updated_by": "ravi@tuskinvest.com"}, "mcx": none, "nse": none, "ANGELONE": none, "GROWW": none}})

    def test_get_names_nobody_when_the_reader_is_not_known(self):
        got = run([GET, {**GET, "cookie": "none"}], rows=[row()], env={k: v for k, v in ENV.items() if k != "AUTH_REQUIRED"})
        self.assertEqual([o["body"]["saved"]["bse"]["updated_by"] for o in got["out"]], [None, None])
        self.assertEqual(got["out"][0]["body"]["saved"]["bse"]["inputs"], {"pe1": 47})

    def test_a_save_on_the_current_row_replaces_it(self):
        got = run([post({"pe1": 48, "g": 6}, base=T0)], rows=[row()])
        self.assertEqual(got["out"][0]["body"]["saved"]["inputs"], {"pe1": 48, "g": 6})
        self.assertGreater(got["rows"][0]["updated_at"], T0[:19])
        self.assertEqual(got["log"][0]["before"], {"pe1": 47})

    def test_a_save_on_an_older_row_writes_nothing(self):
        for base in (None, "2026-12-19T10:00:00+00:00"):
            with self.subTest(base=base):
                got = run([post({"pe1": 48}, base=base)], rows=[row()])
                self.assertEqual(got["out"][0]["status"], 409)
                self.assertEqual(got["out"][0]["body"]["current"], {"inputs": {"pe1": 47}, "updated_at": T0, "updated_by": "ravi@tuskinvest.com"})
                self.assertEqual((got["rows"], got["log"]), ([row()], []))

    def test_two_saves_on_the_same_base_cannot_both_land(self):
        got = run([post({"pe1": 48}, base=T0), post({"pe1": 46}, base=T0, who="ravi@tuskinvest.com")], rows=[row()])
        self.assertEqual([o["status"] for o in got["out"]], [200, 409])
        self.assertEqual(got["rows"][0]["inputs"], {"pe1": 48})

    def test_repeating_our_own_save_is_not_a_conflict(self):
        got = run([post({"pe1": 48}, base=T0), post({"pe1": 48}, base=T0)], rows=[row()])   # the first answer was lost
        self.assertEqual([o["status"] for o in got["out"]], [200, 200])
        self.assertEqual(len(got["log"]), 1)

    def test_only_what_differs_from_the_file_is_kept(self):
        d = js_api("['bse', 'mcx', 'nse'].map(e => m.fileInputs(e))")
        bse = d[0]
        got = run([post({**{k: bse[k] for k in ("g", "pe0", "pe1", "from", "d2")}, "pe2": bse["pe2"] + 1})])
        self.assertEqual(got["out"][0]["body"]["saved"]["inputs"], {"pe2": bse["pe2"] + 1})
        # An estimate equal to the file's is kept when it is for another quarter: the fees differ
        q = bse["adrQ"]
        got = run([post({"adr": bse["adr"], "adrQ": q})])
        self.assertEqual(got["out"][0]["body"]["saved"]["inputs"], {})
        got = run([post({"adr": bse["adr"], "adrQ": "Q4 FY 2031"})])
        self.assertEqual(got["out"][0]["body"]["saved"]["inputs"], {"adr": bse["adr"], "adrQ": "Q4 FY 2031"})

    def test_unusable_inputs_are_refused(self):
        cases = [("bse", {"pe1": 0}, ["pe1"]), ("bse", {"pe1": "48"}, ["pe1"]), ("bse", {"days": 300}, ["days"]), ("bse", {"g": -100}, ["g"]),
                 ("bse", {"d2": -1}, ["d2"]), ("bse", {"margin": 0}, ["margin"]), ("bse", {"margin": 101}, ["margin"]), ("bse", {"fee": -100}, ["fee"]),
                 ("nse", {"margin": 60}, ["margin"]), ("mcx", {"fee": 8}, ["fee"]), ("bse", {"from": "2026-02-30"}, ["from"]), ("bse", {"from": "2999-01-01"}, ["from"]),
                 ("bse", {"adr": 25}, ["adrQ"]), ("bse", {"adr": 25, "adrQ": "Q5 FY 2027"}, ["adrQ"]), ("bse", {"adr": None, "adrQ": "Q3 FY 2027"}, ["adrQ"]),
                 ("bse", {"adrQ": "Q3 FY 2027"}, ["adrQ"]), ("bse", {"adr": 0, "adrQ": "Q3 FY 2027"}, ["adr"]),
                 ("bse", {"w0": 30}, ["w0", "w1", "w2"]), ("bse", {"pe0": 60}, ["pe0", "pe1", "pe2"]),
                 ("bse", [1], ["inputs"]), ("bse", None, ["inputs"]), ("lse", {"pe1": 48}, ["exchange"]), ("__proto__", {"pe1": 48}, ["exchange"])]
        got = run([post(i, ex=ex) for ex, i, _ in cases] + [post({"pe1": 48}, base="yesterday")])
        for (ex, i, bad), o in zip(cases, got["out"]):
            with self.subTest(ex=ex, inputs=i):
                self.assertEqual((o["status"], o["body"]["bad"]), (400, bad))
        self.assertEqual(got["out"][-1]["status"], 400)
        self.assertEqual((got["rows"], got["log"]), ([], []))

    def test_a_brokers_inputs_are_saved_as_sent(self):
        inputs = {"adr": 23.5, "adrQ": "Q4 FY 2027", "w0": 20, "w1": 30, "w2": 50, "regBase": -0.5, "ratBand": 2, "from": "2026-01-14",
                  "g": 4, "gm": -3.5, "g29": 0, "pe0": 44.3, "pe1": 50, "pe2": 55.7, "disc": 20, "today": 5}
        got = run([post(inputs, ex="GROWW"), post({**inputs, "g": 5}, ex="GROWW", base=None), GET], rows=[row()])
        self.assertEqual([o["status"] for o in got["out"]], [200, 409, 200])
        self.assertEqual(got["out"][0]["body"]["saved"]["inputs"], inputs)
        self.assertEqual(got["out"][2]["body"]["saved"]["GROWW"]["inputs"], inputs)
        self.assertEqual(got["out"][2]["body"]["saved"]["bse"]["inputs"], {"pe1": 47})   # its own row only
        self.assertEqual(got["log"][0], {"exchange": "GROWW", "before": {}, "after": inputs, "changed_by": "asha@tuskinvest.com"})

    def test_a_brokers_unusable_inputs_are_refused(self):
        cases = [({"regBase": 0.7}, ["regBase"]), ({"ratBand": 0}, ["ratBand"]), ({"g": -100}, ["g"]), ({"pe0": 1, "pe1": 0, "pe2": 2}, ["pe1"]),
                 ({"margin": 50}, ["margin"]), ({"d2": 5}, ["d2"]), ({"adr": 23}, ["adrQ"]), ({"from": "2999-01-01"}, ["from"]),
                 ({"w0": 40}, ["w1", "w2"]), ({"pe1": 50}, ["pe0", "pe2"]), ({"w0": 40, "w1": 30, "w2": 50}, ["w0", "w1", "w2"]),
                 ({"pe0": 60, "pe1": 50, "pe2": 55}, ["pe0", "pe1", "pe2"])]
        got = run([post(i, ex="ANGELONE") for i, _ in cases] + [post({"g": 4}, ex=x) for x in ("MOSL", "angelone")] + [post({"regBase": 1})])
        for (i, bad), o in zip(cases, got["out"]):
            with self.subTest(inputs=i):
                self.assertEqual((o["status"], o["body"]["bad"]), (400, bad))
        self.assertEqual([o["body"]["bad"] for o in got["out"][-3:]], [["exchange"], ["exchange"], ["regBase"]])
        self.assertEqual(got["rows"], [])

    def test_usable_inputs_are_accepted(self):
        good = [{"adr": None}, {"adr": 25.5, "adrQ": "Q4 FY 2027"}, {"w0": 0, "w1": 0, "w2": 100}, {"from": None}, {"d2": 0}, {"margin": 53.5, "fee": 0}, {"pe0": 45, "pe1": 45, "pe2": 45}, {}]
        for i in good:
            with self.subTest(inputs=i):
                self.assertEqual(run([post(i)])["out"][0]["status"], 200)

    def test_database_failure_is_reported(self):
        got = run([GET, post({"pe1": 48})], fail=True)
        self.assertEqual([o["status"] for o in got["out"]], [502, 502])
        self.assertNotIn("boom", json.dumps(got["out"]))


def js_api(expr, data=None):
    p = subprocess.run([NODE, "-e", f"const m = require({json.dumps(str(API / 'valuation-inputs.js'))}), DATA = {json.dumps(data)};"
                                    f"process.stdout.write(JSON.stringify({expr}))"], capture_output=True, text=True, check=True)
    return json.loads(p.stdout)


@unittest.skipUnless(NODE, "node not installed")
class SameRulesAsTheDashboard(unittest.TestCase):
    VALUES = [None, 0, -1, -99.9, -100, 1, 45, 99, 150, "45", "", True, [], {}, "2025-01-01", "2026-02-30", "0202-01-01", "1899-12-31", "2025-1-1"]
    PAGE = ["valuationNum", "valuationIsoDate", "valuationInputOk", "VALUATION_EDITABLE"]

    def test_the_same_inputs_and_values(self):
        self.assertEqual(js_api("m.EDITABLE"), js_eval(self.PAGE, "VALUATION_EDITABLE"))
        self.assertEqual(js_api("m.ONLY"), js_eval(["VALUATION_ONLY"], "VALUATION_ONLY"))
        expr = "%s.flatMap(k => DATA.map(x => %s(k, x)))"
        self.assertEqual(js_api(expr % ("m.EDITABLE", "m.inputOk"), self.VALUES), js_eval(self.PAGE, expr % ("VALUATION_EDITABLE", "valuationInputOk"), self.VALUES))

    def test_the_same_brokers_inputs_and_values(self):
        page = ["valuationNum", "valuationIsoDate", "BRK_VAL_EDITABLE", "BRK_PAT_INPUTS", "BRK_INPUTS", "BRK_VAL_SD_BASE", "BRK_VAL_SD_BAND", "brkValInputOk"]
        self.assertEqual(js_api("m.BROKER_EDITABLE"), js_eval(page, "BRK_INPUTS"))
        self.assertEqual(js_api("m.BROKERS"), js_eval(["BRK_VIEWS"], "BRK_VIEWS.filter(v => v.pat).map(v => v.broker)"))
        expr, values = "%s.flatMap(k => DATA.map(x => %s(k, x)))", self.VALUES + [0.5, -0.5, 2, -2, 2.5]
        self.assertEqual(js_api(expr % ("m.BROKER_EDITABLE", "m.brokerInputOk"), values), js_eval(page, expr % ("BRK_INPUTS", "brkValInputOk"), values))

    def test_the_database_takes_every_row(self):
        for name in ("valuation_sync_schema.sql", "valuation_inputs_brokers.sql"):
            sql = (DASHBOARD.parent / name).read_text()
            self.assertEqual(sql.count("check (exchange in (%s))" % ", ".join(f"'{x}'" for x in ["bse", "mcx", "nse", *js_api("m.BROKERS")])), 2, name)

    def test_the_same_file_defaults(self):
        names = self.PAGE + ["VALUATION_EXCHANGES", "VALUATION_REG_BANDS", "parseFYQuarter", "valuationDefaultsFrom"]
        page = js_eval(names, "valuationDefaultsFrom(DATA).ex", json.loads((DASHBOARD / "data" / "valuation_inputs.json").read_text()))
        for ex, d in zip(("bse", "mcx", "nse"), js_api("['bse', 'mcx', 'nse'].map(e => m.fileInputs(e))")):
            self.assertEqual(d, {k: page[ex][k] for k in d})

    def test_the_file_itself_can_be_saved(self):
        self.assertEqual(js_api("['bse', 'mcx', 'nse'].map(e => m.problemWith(e, {}))"), [None] * 3)

    def test_vercel_config(self):
        v = json.loads((DASHBOARD / "vercel.json").read_text())
        header = {h["source"]: h["headers"] for h in v["headers"]}["/api/valuation-inputs"]
        self.assertEqual(header, [{"key": "Cache-Control", "value": js_api("m.NO_STORE")}])
        self.assertIn("api/valuation-inputs.js", v["functions"])


if __name__ == "__main__":
    unittest.main()
