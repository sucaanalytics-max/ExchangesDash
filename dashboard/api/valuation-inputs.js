/**
 * Vercel Serverless Function: /api/valuation-inputs
 *
 * The Valuation Model's inputs as saved for everyone: one row per exchange in
 * Supabase `valuation_inputs` (valuation_sync_schema.sql), holding only what differs
 * from dashboard/data/valuation_inputs.json, e.g. {"pe1": 48, "adr": 25, "adrQ": "Q4 FY 2027"}.
 * The brokers with a PAT model have a row each too (BROKERS, by sb_brokers.broker_id): the inputs
 * of their Valuation Model and PAT Predictor tabs, over the defaults the brokers engine publishes.
 *
 *   GET  → 200 {configured: true, can_save, saved: {bse: {inputs, updated_at, updated_by}, mcx: …, nse: …, ANGELONE: …, GROWW: …}}
 *          (inputs {} and updated_at null for one never saved). can_save: a PIN is set.
 *   POST {exchange, inputs, base_updated_at, pin}
 *        → replaces that exchange's saved inputs, only if the row is still the one the
 *          edit was based on: base_updated_at is the updated_at the page last read (null
 *          when there was no row). The table's trigger logs before, after and who to
 *          `valuation_inputs_log`.
 *        → 200 {saved: {inputs, updated_at, updated_by}}
 *        → 409 {error, current} when someone saved the exchange since: nothing is written
 *        → 400 {error, bad: [keys]}; 401 signed out; 403 wrong PIN or another site;
 *          429 too many wrong PINs; 503 not set up (no database settings, no PIN, sign-in off)
 *
 * Who may save: a person signed in through dashboard/middleware.js (their e-mail is
 * stored with the save) who also knows VALUATION_SAVE_PIN. FAILS_MAX wrong PINs lock
 * that person out for LOCK_MS. The count is kept in memory, so per function instance: it
 * slows guessing by a signed-in colleague, and each wrong PIN is in the Vercel log.
 *
 * Values follow the drawer's rules (valuationInputOk in dashboard/js/14-valuation.js;
 * tests/test_valuation_inputs_api.py checks they agree), and for a save the weights must
 * also add to 100 % and the P/Es run bear ≤ base ≤ bull. A data-from date is checked
 * against today only, since the server does not know the latest data date. A broker's
 * (brkValInputOk in js/34-brokers-valuation.js) come as the page sends them: its defaults are the
 * engine's, which the server does not hold, so the page leaves out what equals them and sends the
 * three weights, and the three P/Es, together or not at all.
 *
 * Env (Production only, so a preview cannot write): SUPABASE_URL with SUPABASE_SERVICE_KEY
 * or SUPABASE_SERVICE_ROLE_KEY, the name Vercel's Supabase integration gives it (service
 * role: the tables are closed to anon), VALUATION_SAVE_PIN (6+ characters), and the
 * sign-in settings of docs/AUTH.md. Every answer is Cache-Control: no-store.
 */

const crypto = require('crypto');
const { signedInEmail } = require('./_session');
const FILE = require('../data/valuation_inputs.json');

const NO_STORE = 'no-store';   // dashboard/vercel.json sets the same
const SUPABASE_TIMEOUT_MS = 5000;   // two calls at most, inside the page's 15 s
const EXCHANGES = ['bse', 'mcx', 'nse'];
const BROKERS = ['ANGELONE', 'GROWW'];
const IDS = [...EXCHANGES, ...BROKERS];
const EDITABLE = ['adr', 'g', 'pe0', 'pe1', 'pe2', 'w0', 'w1', 'w2', 'd2', 'from', 'margin', 'fee'];
const ONLY = { margin: ['bse'], fee: ['bse'] };   // inputs only some exchanges have (VALUATION_ONLY)
const editable = ex => EDITABLE.filter(k => !ONLY[k] || ONLY[k].includes(ex));
// A broker's inputs (BRK_INPUTS on the page): the Valuation Model's, then the PAT Predictor's. Rates in %
const BROKER_EDITABLE = ['adr', 'w0', 'w1', 'w2', 'regBase', 'regBand', 'ratBase', 'ratBand', 'from',
  'g', 'gm', 'g29', 'gm29', 'pe0', 'pe1', 'pe2', 'disc', 'today'];
const SD_BASE = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2];
const SD_BAND = [0.5, 1, 1.5, 2];
const TOGETHER = [['w0', 'w1', 'w2'], ['pe0', 'pe1', 'pe2']];
const PIN_MIN = 6;
const FAILS_MAX = 5;
const LOCK_MS = 15 * 60 * 1000;
const limits = { failDelayMs: 1000 };   // a test shortens it

const isNum = x => typeof x === 'number' && isFinite(x);
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const isQuarter = x => typeof x === 'string' && /^Q[1-4] FY \d{4}$/.test(x);

// A real calendar date written YYYY-MM-DD, from 1900 on
function isIsoDate(x) {
  const m = typeof x === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(x);
  return !!m && +m[1] >= 1900 && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) === x;
}

// Today's date in India, YYYY-MM-DD
const istToday = (now = Date.now()) => new Date(now + 330 * 60000).toISOString().slice(0, 10);

// valuationInputOk's rules, with `today` in place of the latest data date
function inputOk(k, x, today) {
  if (k === 'adr') return x === null || (isNum(x) && x > 0);
  if (k === 'from') return x === null || (isIsoDate(x) && !(today && x > today));
  if (!isNum(x)) return false;
  if (k[0] === 'p') return x > 0;
  if (k[0] === 'w' || k === 'd2') return x >= 0;
  if (k === 'margin') return x > 0 && x <= 100;
  return x > -100;
}

// brkValInputOk's rules, with `today` in place of the last published day
function brokerInputOk(k, x, today) {
  if (k === 'regBase' || k === 'ratBase') return SD_BASE.includes(x);
  if (k === 'regBand' || k === 'ratBand') return SD_BAND.includes(x);
  return inputOk(k, x, today);
}

// One exchange's defaults in valuation_inputs.json, by the drawer's keys
function fileInputs(ex, file = FILE) {
  const ed = file.exchanges[ex].editable;
  const own = { margin: ed.pat_margin_pct, fee: ed.fee_step_up_pct ?? null };
  return {
    adr: ed.adr_estimate_cr ?? null, adrQ: ed.adr_estimate_quarter ?? null, g: ed.qoq_growth_pct,
    pe0: ed.pe.bear, pe1: ed.pe.base, pe2: ed.pe.bull,
    w0: ed.weights_pct.regression, w1: ed.weights_pct.ratio, w2: ed.weights_pct.adr_model,
    d2: file.discount_to_today_pct, from: ed.regression_from ?? null,
    ...Object.fromEntries(Object.keys(ONLY).filter(k => ONLY[k].includes(ex)).map(k => [k, own[k]])),
  };
}

// Why `inputs` cannot be saved for `ex`: { bad: [keys], error }, or null when they can.
// An ADR estimate must name the quarter it is for (adrQ): it is priced at that quarter's
// fees, so without it a fee change would silently re-read the number (valuationModel).
function problemWith(ex, inputs, today = istToday()) {
  if (!isObj(inputs)) return { bad: ['inputs'], error: 'No inputs sent' };
  const broker = BROKERS.includes(ex), keys = broker ? BROKER_EDITABLE : editable(ex), ok = broker ? brokerInputOk : inputOk;
  const bad = Object.keys(inputs).filter(k => (k === 'adrQ' ? !isQuarter(inputs.adrQ) : !keys.includes(k) || !ok(k, inputs[k], today)));
  const hasAdr = 'adr' in inputs && inputs.adr !== null;
  if (hasAdr !== ('adrQ' in inputs) && !bad.includes('adrQ')) bad.push('adrQ');
  if (broker) TOGETHER.forEach(set => { const gone = set.filter(k => !(k in inputs)); if (gone.length && gone.length < set.length) bad.push(...gone); });
  if (bad.length) return { bad, error: `Not accepted: ${bad.join(', ')}` };
  // A broker's weights or P/Es left out are the engine's own, which are not checked here
  const v = { ...(broker ? { w0: 0, w1: 0, w2: 100, pe0: 1, pe1: 1, pe2: 1 } : fileInputs(ex)), ...inputs };
  if (Math.abs(v.w0 + v.w1 + v.w2 - 100) > 1e-9) return { bad: ['w0', 'w1', 'w2'], error: 'The weights must add to 100 %' };
  if (!(v.pe0 <= v.pe1 && v.pe1 <= v.pe2)) return { bad: ['pe0', 'pe1', 'pe2'], error: 'The P/Es must run bear ≤ base ≤ bull' };
  return null;
}

// Only what differs from the file is kept, so a later edit of the file still reaches the
// inputs nobody changed here. The estimate stays when its value or its quarter differs.
function sparse(ex, inputs) {
  if (BROKERS.includes(ex)) return inputs;   // the page has left out what equals the engine's defaults
  const d = fileInputs(ex), out = {};
  editable(ex).forEach(k => {
    if (!(k in inputs)) return;
    const x = inputs[k];
    const same = isNum(x) && isNum(d[k]) ? Math.abs(x - d[k]) < 1e-9 : x === d[k];
    if (k === 'adr' && x !== null ? same && inputs.adrQ === d.adrQ : same) return;
    out[k] = x;
    if (k === 'adr' && x !== null) out.adrQ = inputs.adrQ;
  });
  return out;
}

const sameInputs = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

// Equal-length digests, so neither the length nor the content of the PIN leaks through timing
function pinMatches(given, pin) {
  if (typeof given !== 'string' || !given || given.length > 100) return false;
  const h = s => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(given.trim()), h(pin));
}

const savePin = env => { const p = String(env.VALUATION_SAVE_PIN || '').trim(); return p.length >= PIN_MIN ? p : null; };

const fails = new Map();   // e-mail → { n, until }: wrong PINs so far, and when they are forgotten
function lockedFor(who, now = Date.now()) {
  const f = fails.get(who);
  if (f && f.until <= now) { fails.delete(who); return 0; }
  return f && f.n >= FAILS_MAX ? f.until - now : 0;
}
function countFail(who, now = Date.now()) {
  const n = ((fails.get(who) || {}).n || 0) + 1;
  fails.set(who, { n, until: now + LOCK_MS });
  return FAILS_MAX - n;
}

const serviceKey = env => String(env.SUPABASE_SERVICE_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

async function sb(path, opts = {}) {
  const base = process.env.SUPABASE_URL.trim().replace(/\/+$/, ''), key = serviceKey(process.env);
  const r = await fetch(`${base}/rest/v1/${path}`, {
    ...opts,
    signal: AbortSignal.timeout(SUPABASE_TIMEOUT_MS),
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${String(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.json();
}

const configured = () => !!process.env.SUPABASE_URL && !!serviceKey(process.env);

const COLS = 'exchange,inputs,updated_at,updated_by';
const rowOut = r => ({ inputs: isObj(r && r.inputs) ? r.inputs : {}, updated_at: (r && r.updated_at) || null, updated_by: (r && r.updated_by) || null });

async function readAll() {
  const rows = await sb(`valuation_inputs?select=${COLS}`);
  return Object.fromEntries(IDS.map(ex => [ex, rowOut(rows.find(r => r.exchange === ex))]));
}

// The updated_at a write stores: now, but always later than the base it replaces, so no
// earlier edit can match it (instances' clocks may differ by a few ms)
function nextStamp(base, now = Date.now()) {
  const b = Date.parse(base);
  return new Date(isFinite(b) ? Math.max(now, b + 1) : now).toISOString();
}

const baseOk = b => b == null || (typeof b === 'string' && b.length <= 40 && isFinite(Date.parse(b)));

// Replaces one exchange's row if it is still at `base` (no row, when base is null): a
// conditional PATCH, or an insert that does nothing when a row exists. Resolves to
// { saved } or, when someone else saved since, { current }.
async function writeOne(exchange, inputs, base, by) {
  const row = { inputs, updated_at: nextStamp(base), updated_by: by };
  const rows = base
    ? await sb(`valuation_inputs?exchange=eq.${exchange}&updated_at=eq.${encodeURIComponent(base)}&select=${COLS}`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) })
    : await sb(`valuation_inputs?on_conflict=exchange&select=${COLS}`, {
      method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify([{ exchange, ...row }]) });
  if (rows.length) return { saved: rowOut(rows[0]) };
  const current = rowOut((await sb(`valuation_inputs?select=${COLS}&exchange=eq.${exchange}`))[0]);
  // Our own save, sent again after its answer was lost: already done, not a conflict
  if (current.updated_at && current.updated_by === by && sameInputs(current.inputs, inputs)) return { saved: current };
  return { current };
}

function sameOrigin(req) {
  const origin = req.headers.origin, host = req.headers['x-forwarded-host'] || req.headers.host;
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch (e) { return false; }
}

async function save(req, res) {
  if (!sameOrigin(req)) return res.status(403).json({ error: 'Save from the dashboard page' });
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return res.status(415).json({ error: 'Send JSON' });
  const pin = savePin(process.env);
  if (!pin || process.env.AUTH_REQUIRED !== '1') return res.status(503).json({ error: 'Saving for everyone is not set up yet' });
  const who = signedInEmail(req);
  if (!who) return res.status(401).json({ error: 'You are signed out: reload the page and sign in again' });

  const wait = lockedFor(who);
  if (wait) {
    res.setHeader('Retry-After', String(Math.ceil(wait / 1000)));
    return res.status(429).json({ error: `Too many wrong PINs. Try again in ${Math.ceil(wait / 60000)} min` });
  }
  let body = null;
  try { body = req.body; } catch (e) { /* Vercel throws on a body that is not JSON */ }
  if (!isObj(body)) return res.status(400).json({ error: 'Send JSON' });
  if (!pinMatches(body.pin, pin)) {
    const left = countFail(who);   // before the wait, so guesses sent together all count
    console.warn(`valuation-inputs: wrong PIN from ${who}, ${Math.max(left, 0)} tries left`);
    await new Promise(r => setTimeout(r, limits.failDelayMs));
    return res.status(403).json({ error: left > 0 ? `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left` : 'Wrong PIN. Locked for 15 min', wrong_pin: true });
  }
  fails.delete(who);

  if (!IDS.includes(body.exchange)) return res.status(400).json({ error: 'Unknown exchange', bad: ['exchange'] });
  if (!baseOk(body.base_updated_at)) return res.status(400).json({ error: 'Reload the page and try again', bad: ['base_updated_at'] });
  const problem = problemWith(body.exchange, body.inputs);
  if (problem) return res.status(400).json(problem);

  const out = await writeOne(body.exchange, sparse(body.exchange, body.inputs), body.base_updated_at || null, who);
  if (out.current) return res.status(409).json({ error: 'Someone saved these inputs while you were editing', current: out.current });
  return res.status(200).json({ saved: out.saved });
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', NO_STORE);
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'GET or POST only' });
  }
  if (!configured()) {
    return res.status(503).json({ error: 'Shared valuation inputs are not set up', configured: false });
  }
  try {
    if (req.method === 'POST') return await save(req, res);
    const saved = await readAll();
    // Behind sign-in the middleware has checked the reader; with sign-in switched off, no names go out
    if (!signedInEmail(req)) IDS.forEach(ex => { saved[ex].updated_by = null; });
    return res.status(200).json({ configured: true, can_save: !!savePin(process.env) && process.env.AUTH_REQUIRED === '1', saved });
  } catch (e) {
    console.error('valuation-inputs:', e.message);
    return res.status(502).json({ error: 'The database did not answer', configured: true });
  }
};

// readAll and configured: for house-targets.js. The rest: for tests/test_valuation_inputs_api.py
Object.assign(module.exports, { readAll, configured, EDITABLE, ONLY, BROKERS, BROKER_EDITABLE, inputOk, brokerInputOk, fileInputs, problemWith, sparse, nextStamp, limits, SUPABASE_TIMEOUT_MS, NO_STORE });
