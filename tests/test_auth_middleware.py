"""dashboard/middleware.js (Microsoft sign-in for the whole site) in Node, with a
mocked Microsoft token endpoint: the switch, fail-closed config, public paths,
the signed-out answers, the full login -> callback -> session round trip, every
callback check (state, issuer, audience, tenant, nonce, expiry, e-mail domain),
forged / expired / wrong-kind cookies and the return-path guard."""

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from helpers import NODE, ROOT

MIDDLEWARE = ROOT / "dashboard" / "middleware.js"

# Imports the middleware (copied to .mjs) and runs every scenario; prints one
# JSON object of results keyed by scenario name.
RUNNER = r"""
const mod = await import(process.argv[1]);
const { handle, seal, safeNext, isAllowed, readConfig } = mod;
const TENANT = '11111111-2222-3333-4444-555555555555';
const BASE = 'https://ed.example.com';
const SECRET = 's'.repeat(40);
const ENV = {
  AUTH_REQUIRED: '1', AUTH_URL: BASE + '/', AZURE_TENANT_ID: TENANT.toUpperCase(),
  AUTH_MICROSOFT_ENTRA_ID_ID: 'client-id', AUTH_MICROSOFT_ENTRA_ID_SECRET: 'client-secret',
  AUTH_SESSION_SECRET: SECRET,
};
const NOW = Date.UTC(2026, 11, 4, 6, 0, 0);
const NOW_S = NOW / 1000;
const b64u = (s) => Buffer.from(s).toString('base64url');

function req(path, { method = 'GET', accept = 'text/html', cookie = '', origin = BASE } = {}) {
  const headers = { accept };
  if (cookie) headers.cookie = cookie;
  return new Request(origin + path, { method, headers });
}
async function sum(res) {
  return {
    status: res.status,
    next: res.headers.get('x-middleware-next'),
    location: res.headers.get('location'),
    cache: res.headers.get('cache-control'),
    cookies: res.headers.getSetCookie(),
    body: res.body ? await res.text() : null,
  };
}
const noFetch = async () => { throw new Error('unexpected fetch'); };
const run = (r, env = ENV, f = noFetch, now = NOW) => handle(r, env, now, f).then(sum);
const cookieVal = (cookies, name) => {
  const c = cookies.find((x) => x.startsWith(name + '='));
  return c ? c.slice(name.length + 1).split(';')[0] : null;
};

// One sign-in: login, then the callback with a mocked token endpoint.
async function flow({ claims = {}, idToken, tokenStatus = 200, stateOverride, error, next = '/live.html?x=1' } = {}) {
  const login = await run(req('/auth/login?next=' + encodeURIComponent(next)));
  const loc = new URL(login.location);
  const oauth = cookieVal(login.cookies, 'ed_oauth');
  const state = loc.searchParams.get('state');
  const nonce = loc.searchParams.get('nonce');
  const challenge = loc.searchParams.get('code_challenge');
  const payload = {
    iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, aud: 'client-id', tid: TENANT,
    nonce, exp: NOW_S + 3600, email: 'Analyst@TuskInvest.com', ...claims,
  };
  const token = idToken ?? `${b64u('{"alg":"RS256"}')}.${b64u(JSON.stringify(payload))}.sig`;
  const seen = {};
  const fetchImpl = async (url, opts) => {
    seen.url = url;
    seen.body = Object.fromEntries(new URLSearchParams(opts.body));
    return { ok: tokenStatus === 200, json: async () => ({ id_token: token }) };
  };
  const q = error ? `error=${error}` : `code=abc&state=${stateOverride ?? state}`;
  const cb = await run(req('/auth/callback?' + q, { cookie: `ed_oauth=${oauth}` }), ENV, fetchImpl);
  const verifierOk = seen.body
    ? Buffer.from(require_sha(seen.body.code_verifier)).toString('base64url') === challenge : null;
  return { login, loc: Object.fromEntries(loc.searchParams), host: loc.origin + loc.pathname, oauth, cb, seen, verifierOk };
}
import { createHash } from 'node:crypto';
function require_sha(s) { return createHash('sha256').update(s).digest(); }

const out = {};
out.disabled = await run(req('/'), {});
out.disabledFlag = await run(req('/'), { ...ENV, AUTH_REQUIRED: 'true' });
out.misconfigured = await run(req('/'), { ...ENV, AUTH_SESSION_SECRET: 'short' });
out.misconfiguredTenant = await run(req('/'), { ...ENV, AZURE_TENANT_ID: 'common' });
out.misconfiguredUrl = await run(req('/'), { ...ENV, AUTH_URL: 'http://ed.example.com' });
out.publicCron = await run(req('/api/trigger-live-polls', { accept: '*/*' }));
out.publicPulse = await run(req('/api/pulse', { accept: 'application/json' }));
out.publicTargets = await run(req('/api/house-targets', { accept: 'application/json' }));
out.targetsSubpath = await run(req('/api/house-targets/x', { accept: 'application/json' }));
out.pulseSubpath = await run(req('/api/pulse/x', { accept: 'application/json' }));
out.publicCronMisconfigured = await run(req('/api/trigger-scheduled'), { ...ENV, AUTH_SESSION_SECRET: '' });
out.publicIcon = await run(req('/favicon-32.png'));
const robot = (p, ua, o = {}) => { const r = req(p, { accept: '*/*', ...o }); r.headers.set('user-agent', ua); return run(r, o.env); };
const SLACK = 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)';
out.previews = [];
for (const ua of [SLACK, 'WhatsApp/2.23.20.0', 'Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5 skype-url-preview@microsoft.com',
  'facebookexternalhit/1.1 Facebot Twitterbot/1.0', 'LinkedInBot/1.0', 'TelegramBot (like TwitterBot)'])
  out.previews.push(await robot('/some/page?x=secret', ua));
out.previewPicture = await run(req('/og-image.png', { accept: '*/*' }));
out.otherRobot = await robot('/b', 'WhatsApp/2 someone');
out.robotRefused = [];
for (const p of ['/api/live?ex=nse', '/data/nse_dashboard_data.json', '/js/00-core.js']) out.robotRefused.push(await robot(p, SLACK));
out.robotRefused.push(await robot('/', SLACK, { method: 'POST' }));
out.robotMisconfigured = await robot('/', SLACK, { env: { ...ENV, AUTH_SESSION_SECRET: 'short' } });
out.browser = await robot('/', 'Mozilla/5.0 (Macintosh) Safari/605.1.15', { accept: 'text/html' });
out.pageSignedOut = await run(req('/live.html?ex=nse'));
out.dataSignedOut = await run(req('/data/nse_dashboard_data.json', { accept: '*/*' }));
out.apiSignedOut = await run(req('/api/live?ex=nse', { accept: 'application/json' }));
out.postSignedOut = await run(req('/', { method: 'POST' }));
out.loginOtherHost = await run(req('/auth/login?next=/x', { origin: 'https://ed-git-branch.vercel.app' }));

const ok = await flow();
out.flow = { ...ok, cb: ok.cb, session: cookieVal(ok.cb.cookies, 'ed_session') };
out.withSession = await run(req('/data/x.json', { accept: '*/*', cookie: `ed_session=${out.flow.session}` }));
out.robotWithSession = await robot('/', 'WhatsApp/2', { cookie: `ed_session=${out.flow.session}` });
out.sessionLater = await run(req('/', { cookie: `ed_session=${out.flow.session}` }), ENV, noFetch, NOW + 13 * 3600 * 1000);
out.sessionOtherSecret = await run(req('/', { cookie: `ed_session=${out.flow.session}` }), { ...ENV, AUTH_SESSION_SECRET: 't'.repeat(40) });
out.oauthAsSession = await run(req('/', { cookie: `ed_session=${ok.oauth}` }));
const [body, sig] = out.flow.session.split('.');
const tampered = b64u(JSON.stringify({ p: 's', email: 'x@tuskinvest.com', exp: NOW_S + 999 })) + '.' + sig;
out.tampered = await run(req('/', { cookie: `ed_session=${tampered}` }));
out.forgedOtherDomain = await run(req('/', { cookie: `ed_session=${await seal({ p: 's', email: 'a@gmail.com', exp: NOW_S + 60 }, SECRET)}` }));
out.garbage = await run(req('/', { cookie: 'ed_session=..; other=1' }));

out.cancelled = (await flow({ error: 'access_denied' })).cb;
out.badState = (await flow({ stateOverride: 'nope' })).cb;
out.tokenRefused = (await flow({ tokenStatus: 400 })).cb;
out.badJwt = (await flow({ idToken: 'not-a-jwt' })).cb;
out.wrongIss = (await flow({ claims: { iss: 'https://login.microsoftonline.com/99999999-2222-3333-4444-555555555555/v2.0' } })).cb;
out.wrongAud = (await flow({ claims: { aud: 'other-app' } })).cb;
out.wrongTid = (await flow({ claims: { tid: '99999999-2222-3333-4444-555555555555' } })).cb;
out.wrongNonce = (await flow({ claims: { nonce: 'replayed' } })).cb;
out.expiredToken = (await flow({ claims: { exp: NOW_S - 1 } })).cb;
out.otherDomain = (await flow({ claims: { email: 'someone@gmail.com' } })).cb;
out.lookalikeDomain = (await flow({ claims: { email: 'a@tuskinvest.com.evil.io' } })).cb;
out.upnFallback = (await flow({ claims: { email: undefined, preferred_username: 'jd@tuskinvest.com' } })).cb;
out.evilNext = (await flow({ next: '//evil.example/x' })).cb;
out.noOauthCookie = await run(req('/auth/callback?code=a&state=b'));
const expiredOauth = await seal({ p: 'o', state: 'b', nonce: 'n', verifier: 'v', next: '/', exp: NOW_S - 1 }, SECRET);
out.expiredOauth = await run(req('/auth/callback?code=a&state=b', { cookie: `ed_oauth=${expiredOauth}` }));
out.logout = await run(req('/auth/logout'));

out.safeNext = ['/', '/live.html?a=1#b', '//evil.com', '/\\evil.com', 'https://evil.com', '/auth/login', '/auth',
  '/authors', '/x\n', null, '/' + 'a'.repeat(2001)].map(safeNext);
out.isAllowed = ['a@tuskinvest.com', 'a@b@tuskinvest.com', 'a @tuskinvest.com', '@tuskinvest.com',
  'a@xtuskinvest.com', 'a@tuskinvest.com.io', 42].map((e) => isAllowed(e, 'tuskinvest.com'));
out.domainOverride = readConfig({ ...ENV, AUTH_ALLOWED_DOMAIN: 'Example.org' }).domain;
process.stdout.write(JSON.stringify(out));
"""


@unittest.skipUnless(NODE, "needs node")
class AuthMiddleware(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as tmp:
            mjs = Path(tmp) / "middleware.mjs"
            shutil.copy(MIDDLEWARE, mjs)
            proc = subprocess.run([NODE, "--input-type=module", "-e", RUNNER, mjs.as_uri()],
                                  capture_output=True, text=True)
        if proc.returncode:
            raise AssertionError(proc.stderr)
        cls.r = json.loads(proc.stdout)

    def assertNext(self, res):
        self.assertEqual(res["next"], "1", res)

    def assertFailed(self, res, code):
        self.assertEqual(res["status"], 400, res)
        self.assertIn(f"({code})", res["body"])
        self.assertFalse(any(c.startswith("ed_session=") for c in res["cookies"]), res)
        self.assertTrue(any(c.startswith("ed_oauth=;") and "Max-Age=0" in c for c in res["cookies"]), res)

    def assertSignedOut(self, res):
        self.assertIsNone(res["next"], res)
        self.assertEqual(res["status"], 302, res)
        self.assertTrue(res["location"].startswith("https://ed.example.com/auth/login?next="), res)

    # -- switch and config -------------------------------------------------
    def test_nothing_enforced_unless_switched_on(self):
        self.assertNext(self.r["disabled"])
        self.assertNext(self.r["disabledFlag"])

    def test_a_preview_robot_sees_the_name_and_the_logo_only(self):
        for res in self.r["previews"]:
            self.assertEqual(res["status"], 200, res)
            self.assertIsNone(res["next"], res)
            self.assertIn('property="og:image" content="https://ed.example.com/og-image.png"', res["body"])
            self.assertIn('property="og:title"', res["body"])
            self.assertNotIn("secret", res["body"])
            self.assertNotIn("some/page", res["body"])
            self.assertEqual(res["cache"], "private, no-store")
            self.assertEqual(res["cookies"], [])
            self.assertEqual(res["body"], self.r["otherRobot"]["body"])
        self.assertNext(self.r["previewPicture"])
        self.assertNext(self.r["robotWithSession"])      # someone signed in never gets the card
        self.assertTrue((ROOT / "dashboard" / "og-image.png").exists())

    def test_a_preview_robot_gets_no_data(self):
        for res in self.r["robotRefused"]:
            self.assertEqual(res["status"], 401, res)
        self.assertEqual(self.r["robotMisconfigured"]["status"], 503)
        self.assertSignedOut(self.r["browser"])

    def test_bad_config_fails_closed(self):
        for k in ("misconfigured", "misconfiguredTenant", "misconfiguredUrl"):
            self.assertEqual(self.r[k]["status"], 503, k)
            self.assertIsNone(self.r[k]["next"], k)

    def test_cron_endpoints_and_icons_stay_public(self):
        self.assertNext(self.r["publicCron"])
        self.assertNext(self.r["publicCronMisconfigured"])
        self.assertNext(self.r["publicIcon"])

    def test_pulse_feed_is_outside_the_sign_in_and_nothing_under_it_is(self):
        # OctoTusk's server calls it with a token the endpoint checks (tests/test_pulse_api.py)
        self.assertNext(self.r["publicPulse"])
        self.assertNext(self.r["publicTargets"])
        self.assertEqual(self.r["pulseSubpath"]["status"], 401)
        self.assertEqual(self.r["targetsSubpath"]["status"], 401)

    def test_signed_out_page_redirects_to_login_with_return_path(self):
        res = self.r["pageSignedOut"]
        self.assertEqual(res["location"], "https://ed.example.com/auth/login?next=%2Flive.html%3Fex%3Dnse")
        self.assertEqual(res["cache"], "private, no-store")

    def test_signed_out_data_api_and_post_get_401(self):
        for k in ("dataSignedOut", "apiSignedOut", "postSignedOut"):
            self.assertEqual(self.r[k]["status"], 401, k)
            self.assertEqual(json.loads(self.r[k]["body"]), {"error": "sign_in_required"})
            self.assertEqual(self.r[k]["cache"], "private, no-store")

    def test_login_on_another_host_moves_to_the_canonical_one(self):
        res = self.r["loginOtherHost"]
        self.assertEqual(res["location"], "https://ed.example.com/auth/login?next=/x")
        self.assertEqual(res["cookies"], [])

    # -- the happy path ----------------------------------------------------
    def test_login_redirect_carries_pkce_state_and_nonce(self):
        f = self.r["flow"]
        self.assertEqual(f["host"], "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/oauth2/v2.0/authorize")
        q = f["loc"]
        self.assertEqual(q["client_id"], "client-id")
        self.assertEqual(q["redirect_uri"], "https://ed.example.com/auth/callback")
        self.assertEqual(q["code_challenge_method"], "S256")
        self.assertEqual(q["scope"], "openid email profile")
        self.assertGreaterEqual(len(q["state"]), 40)
        self.assertGreaterEqual(len(q["nonce"]), 40)
        oauth = [c for c in f["login"]["cookies"] if c.startswith("ed_oauth=")]
        self.assertEqual(len(oauth), 1)
        for attr in ("Path=/auth", "Max-Age=600", "HttpOnly", "Secure", "SameSite=Lax"):
            self.assertIn(attr, oauth[0])

    def test_callback_swaps_code_with_verifier_and_sets_session(self):
        f = self.r["flow"]
        self.assertEqual(f["seen"]["url"], "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/oauth2/v2.0/token")
        body = f["seen"]["body"]
        self.assertEqual(body["grant_type"], "authorization_code")
        self.assertEqual(body["code"], "abc")
        self.assertEqual(body["client_secret"], "client-secret")
        self.assertTrue(f["verifierOk"])
        cb = f["cb"]
        self.assertEqual(cb["status"], 302)
        self.assertEqual(cb["location"], "https://ed.example.com/live.html?x=1")
        session = [c for c in cb["cookies"] if c.startswith("ed_session=")][0]
        for attr in ("Path=/;", "Max-Age=43200", "HttpOnly", "Secure", "SameSite=Lax"):
            self.assertIn(attr, session)
        self.assertNotIn("analyst", session.lower())  # sealed, not readable at a glance
        self.assertNext(self.r["withSession"])

    def test_upn_used_when_no_email_claim(self):
        self.assertEqual(self.r["upnFallback"]["status"], 302)

    def test_return_path_cannot_leave_the_site(self):
        self.assertEqual(self.r["evilNext"]["location"], "https://ed.example.com/")

    # -- refusals ----------------------------------------------------------
    def test_callback_checks(self):
        cases = {
            "cancelled": "cancelled", "badState": "state", "tokenRefused": "token", "badJwt": "token",
            "wrongIss": "claims", "wrongAud": "claims", "wrongTid": "claims", "wrongNonce": "claims",
            "expiredToken": "claims", "otherDomain": "account", "lookalikeDomain": "account",
            "noOauthCookie": "expired", "expiredOauth": "expired",
        }
        for k, code in cases.items():
            with self.subTest(k):
                self.assertFailed(self.r[k], code)

    def test_bad_sessions_are_signed_out(self):
        for k in ("sessionLater", "sessionOtherSecret", "oauthAsSession", "tampered", "forgedOtherDomain", "garbage"):
            with self.subTest(k):
                self.assertSignedOut(self.r[k])

    def test_logout_clears_the_session(self):
        res = self.r["logout"]
        self.assertEqual(res["status"], 200)
        self.assertTrue(any(c.startswith("ed_session=;") and "Max-Age=0" in c for c in res["cookies"]))

    def test_safe_next(self):
        self.assertEqual(self.r["safeNext"],
                         ["/", "/live.html?a=1#b", "/", "/", "/", "/", "/", "/authors", "/", "/", "/"])

    def test_is_allowed(self):
        self.assertEqual(self.r["isAllowed"], [True, False, False, False, False, False, False])

    def test_domain_override_is_lower_cased(self):
        self.assertEqual(self.r["domainOverride"], "example.org")


if __name__ == "__main__":
    unittest.main()
