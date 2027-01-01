/**
 * Vercel Routing Middleware: Microsoft sign-in for the whole site.
 *
 * Every page, data file and /api route needs a session for a
 * @tuskinvest.com account, the same rule as OctoTusk (auth.ts there: Microsoft
 * Entra ID, tenant AZURE_TENANT_ID, e-mail domain tuskinvest.com). Signing in
 * is the OpenID Connect authorization-code flow with PKCE, run here in full:
 *
 *   /auth/login     sets a short-lived signed cookie (state, nonce, PKCE
 *                   verifier, where to return) and redirects to Microsoft
 *   /auth/callback  checks state, swaps the code for an ID token at Microsoft's
 *                   token endpoint (server to server, TLS: OIDC Core 3.1.3.7),
 *                   checks issuer, audience, tenant, nonce, expiry and the
 *                   e-mail domain, then sets the session cookie
 *   /auth/logout    clears the session cookie
 *
 * Cookies are HMAC-SHA256 signed with AUTH_SESSION_SECRET, HttpOnly, Secure,
 * SameSite=Lax. A session lasts SESSION_TTL_S.
 *
 * Switch: nothing is enforced unless AUTH_REQUIRED is "1". Once it is, any
 * missing or malformed setting answers 503 for every gated path (fails closed).
 * Settings (Vercel env, Production): AUTH_REQUIRED, AUTH_URL (the canonical
 * origin, e.g. https://exchangesdash.vercel.app), AZURE_TENANT_ID,
 * AUTH_MICROSOFT_ENTRA_ID_ID, AUTH_MICROSOFT_ENTRA_ID_SECRET,
 * AUTH_SESSION_SECRET (32+ random characters), optional AUTH_ALLOWED_DOMAIN.
 * Setup steps: docs/AUTH.md.
 *
 * Not gated: the two cron endpoints (they check their own bearer secrets and
 * Vercel Cron cannot sign in), /api/pulse and /api/house-targets (OctoTusk's server
 * reads them with PULSE_READ_TOKEN, checked by the endpoints themselves) and the icons a browser or
 * link preview fetches.
 * A signed-out page view is redirected to sign in; anything else (data files,
 * /api, non-GET) gets 401, so the dashboard's fetches never follow a redirect
 * to Microsoft.
 * A link-preview robot asking for a page gets a card with the name and logo only.
 *
 * Tested by tests/test_auth_middleware.py (Node, mocked token endpoint).
 */

export const config = { runtime: 'nodejs' };

const SESSION_COOKIE = 'ed_session';
const OAUTH_COOKIE = 'ed_oauth';
const SESSION_TTL_S = 12 * 3600;
const OAUTH_TTL_S = 600;
const MAX_COOKIE = 4096;

const PUBLIC_PATHS = new Set([
  '/api/trigger-live-polls',
  '/api/trigger-scheduled',
  '/api/pulse',
  '/api/house-targets',
  '/favicon.ico',
  '/favicon-16.png',
  '/favicon-32.png',
  '/apple-touch-icon.png',
  '/og-image.png',
]);

// Slack, Teams, WhatsApp and the like cannot sign in, so a shared link gives them a card with the
// dashboard's name and logo. Anyone can claim to be one of them: never put anything else on it.
const PREVIEW_ROBOT = /Slackbot|SkypeUriPreview|WhatsApp|facebookexternalhit|Twitterbot|LinkedInBot|TelegramBot|Discordbot/i;
const PREVIEW = { title: 'Exchange Analytics', image: '/og-image.png' };

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('b64');
  const p = str.replace(/-/g, '+').replace(/_/g, '/');
  const s = atob(p + '==='.slice((p.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function rand(n = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(n)));
}

function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function seal(obj, secret) {
  const body = b64url(enc.encode(JSON.stringify(obj)));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

/** The sealed object, or null when the token is malformed, forged, of another kind or expired. */
export async function unseal(token, secret, kind, nowS) {
  if (typeof token !== 'string' || token.length > MAX_COOKIE) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  let obj;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(parts[1]), enc.encode(parts[0]));
    if (!ok) return null;
    obj = JSON.parse(dec.decode(fromB64url(parts[0])));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || obj.p !== kind) return null;
  if (typeof obj.exp !== 'number' || !(obj.exp > nowS)) return null;
  return obj;
}

export function readConfig(env) {
  if (env.AUTH_REQUIRED !== '1') return { enforce: false };
  const cfg = {
    enforce: true,
    tenant: String(env.AZURE_TENANT_ID || '').trim().toLowerCase(),
    clientId: String(env.AUTH_MICROSOFT_ENTRA_ID_ID || '').trim(),
    clientSecret: String(env.AUTH_MICROSOFT_ENTRA_ID_SECRET || ''),
    secret: String(env.AUTH_SESSION_SECRET || ''),
    baseUrl: String(env.AUTH_URL || '').trim().replace(/\/+$/, ''),
    domain: String(env.AUTH_ALLOWED_DOMAIN || 'tuskinvest.com').trim().toLowerCase(),
  };
  cfg.ok = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(cfg.tenant)
    && cfg.clientId.length > 0
    && cfg.clientSecret.length > 0
    && cfg.secret.length >= 32
    && /^https:\/\/[A-Za-z0-9.-]+$/.test(cfg.baseUrl)
    && /^[a-z0-9.-]+\.[a-z]+$/.test(cfg.domain);
  return cfg;
}

export function isAllowed(email, domain) {
  if (typeof email !== 'string') return false;
  const at = email.lastIndexOf('@');
  return at > 0 && email.indexOf('@') === at && !/\s/.test(email) && email.slice(at + 1) === domain;
}

/** A same-site path to return to after sign-in; anything else is "/". */
export function safeNext(v) {
  if (typeof v !== 'string' || v.length > 2000) return '/';
  if (!v.startsWith('/') || v.startsWith('//') || v.includes('\\') || /[\u0000-\u001f\u007f]/.test(v)) return '/';
  if (v === '/auth' || v.startsWith('/auth/')) return '/';
  return v;
}

function getCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function setCookie(name, value, maxAge, path = '/') {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function next() {
  return new Response(null, { headers: { 'x-middleware-next': '1' } });
}

function respond(status, body, type, cookies = [], extra = {}) {
  const headers = new Headers({ 'cache-control': 'private, no-store', ...extra });
  if (type) headers.set('content-type', type);
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(body, { status, headers });
}

function redirect(location, cookies = []) {
  return respond(302, null, null, cookies, { location });
}

function page(title, message) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>`
    + '<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#f6f7f9;color:#1d2433}'
    + 'main{max-width:28rem;padding:2rem}a{color:#1f5fbf}@media(prefers-color-scheme:dark){body{background:#14171c;color:#e6e9ef}a{color:#7fb0ff}}</style>'
    + `</head><body><main><h1>${title}</h1><p>${message}</p></main></body></html>`;
}

function previewCard(baseUrl) {
  const text = 'Tusk Investments dashboard. Sign in to open it.';
  const tags = { 'og:type': 'website', 'og:title': PREVIEW.title, 'og:description': text, 'og:image': baseUrl + PREVIEW.image, 'og:image:width': '1200', 'og:image:height': '630' };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${PREVIEW.title}</title><meta name="robots" content="noindex">`
    + `<meta name="description" content="${text}"><meta name="twitter:card" content="summary_large_image">`
    + Object.entries(tags).map(([k, v]) => `<meta property="${k}" content="${v}">`).join('')
    + `</head><body><p>${text} <a href="/auth/login">Sign in</a></p></body></html>`;
}

function decodeJwtPayload(jwt) {
  if (typeof jwt !== 'string' || jwt.length > 16384) return null;
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const obj = JSON.parse(dec.decode(fromB64url(parts[1])));
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

async function login(url, cfg, nowS) {
  // The state cookie must be set on the host the callback returns to.
  if (url.origin !== cfg.baseUrl) return redirect(`${cfg.baseUrl}/auth/login${url.search}`);
  const state = rand();
  const nonce = rand();
  const verifier = rand(48);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier))));
  const sealed = await seal({ p: 'o', state, nonce, verifier, next: safeNext(url.searchParams.get('next')), exp: nowS + OAUTH_TTL_S }, cfg.secret);
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: 'code',
    redirect_uri: `${cfg.baseUrl}/auth/callback`,
    response_mode: 'query',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return redirect(`https://login.microsoftonline.com/${cfg.tenant}/oauth2/v2.0/authorize?${q}`,
    [setCookie(OAUTH_COOKIE, sealed, OAUTH_TTL_S, '/auth')]);
}

async function callback(request, url, cfg, nowS, fetchImpl) {
  const clearOauth = setCookie(OAUTH_COOKIE, '', 0, '/auth');
  const fail = (code) => respond(400,
    page('Sign-in failed', `Sign-in could not be completed (${code}). <a href="/auth/login">Try again</a>.`),
    'text/html; charset=utf-8', [clearOauth]);

  if (url.searchParams.get('error')) return fail('cancelled');
  const st = await unseal(getCookie(request, OAUTH_COOKIE), cfg.secret, 'o', nowS);
  if (!st) return fail('expired');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state || state !== st.state) return fail('state');

  let tokens;
  try {
    const res = await fetchImpl(`https://login.microsoftonline.com/${cfg.tenant}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${cfg.baseUrl}/auth/callback`,
        code_verifier: st.verifier,
      }).toString(),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return fail('token');
    tokens = await res.json();
  } catch {
    return fail('token');
  }

  const c = decodeJwtPayload(tokens && tokens.id_token);
  if (!c) return fail('token');
  const issuer = `https://login.microsoftonline.com/${cfg.tenant}/v2.0`;
  if (String(c.iss || '').toLowerCase() !== issuer
      || c.aud !== cfg.clientId
      || String(c.tid || '').toLowerCase() !== cfg.tenant
      || c.nonce !== st.nonce
      || typeof c.exp !== 'number' || c.exp <= nowS) return fail('claims');
  const email = String(c.email || c.preferred_username || '').trim().toLowerCase();
  if (!isAllowed(email, cfg.domain)) return fail('account');

  const session = await seal({ p: 's', email, exp: nowS + SESSION_TTL_S }, cfg.secret);
  return redirect(`${cfg.baseUrl}${safeNext(st.next)}`, [setCookie(SESSION_COOKIE, session, SESSION_TTL_S), clearOauth]);
}

function logout() {
  return respond(200, page('Signed out', 'You are signed out of the Exchanges dashboard. <a href="/auth/login">Sign in again</a>.'),
    'text/html; charset=utf-8', [setCookie(SESSION_COOKIE, '', 0)]);
}

export async function handle(request, env, nowMs, fetchImpl) {
  const cfg = readConfig(env);
  if (!cfg.enforce) return next();
  const url = new URL(request.url);
  const path = url.pathname;
  if (PUBLIC_PATHS.has(path)) return next();
  if (!cfg.ok) return respond(503, 'Sign-in is not configured for this site.', 'text/plain; charset=utf-8');

  const nowS = Math.floor(nowMs / 1000);
  if (path === '/auth/login') return login(url, cfg, nowS);
  if (path === '/auth/callback') return callback(request, url, cfg, nowS, fetchImpl);
  if (path === '/auth/logout') return logout();

  const session = await unseal(getCookie(request, SESSION_COOKIE), cfg.secret, 's', nowS);
  if (session && isAllowed(session.email, cfg.domain)) return next();

  const reads = request.method === 'GET' || request.method === 'HEAD';
  const isPreview = reads && !path.startsWith('/api/') && !/\.\w+$/.test(path)
    && PREVIEW_ROBOT.test(request.headers.get('user-agent') || '');
  if (isPreview) return respond(200, previewCard(cfg.baseUrl), 'text/html; charset=utf-8');

  const isPage = reads && (request.headers.get('accept') || '').includes('text/html');
  if (isPage) return redirect(`${cfg.baseUrl}/auth/login?next=${encodeURIComponent(path + url.search)}`);
  return respond(401, JSON.stringify({ error: 'sign_in_required' }), 'application/json');
}

export default function middleware(request) {
  return handle(request, process.env, Date.now(), fetch);
}
