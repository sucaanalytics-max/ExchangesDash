/**
 * Vercel Serverless Function: /api/brokers-inputs
 *
 * "Save as default" on the Brokers PAT Predictor and Valuation Model tabs (AB, 8 Dec 2026: no gate for the reader,
 * saved for everyone, and the brokers engine publishes at the saved values on its next run). The values live in the
 * brokers-dashboard project's sb_input_defaults table (abiyani-tools/brokersdashboard migration
 * 20261208_sb_input_defaults.sql); the engine reads each over the sb_assumptions row of the same key.
 *
 *   GET  /api/brokers-inputs?broker=GROWW
 *        → { broker, saved: { key: { value, value_text, saved_at } } | null, can_save }
 *          (saved: null before the migration; can_save: false until BROKERS_SAVE_TOKEN is set here)
 *   POST /api/brokers-inputs  { broker, section: 'pat' | 'valuation', inputs: { key: value } }
 *        → { ok: true, saved } or { ok: false, error } (400, 403, 429 or 503)
 *
 * The save goes through the database's sb_save_input_defaults with the publishable key (BROKERS_SUPABASE_KEY, as
 * /api/brokers reads) and a token only this server holds (BROKERS_SAVE_TOKEN, set in Vercel by this repo's owner, who
 * gives the brokers project only its SHA-256, for private.sb_set_save_token_hash), so
 * the publishable key alone cannot save. A POST must be JSON from the dashboard's own origin: a form or a text/plain
 * request from another site is refused before anything is called. Keys, ranges, the per-broker limit of 20 Saves in
 * 10 minutes and the log of every Save (with the values it replaced) are in the database.
 *
 * Never cached (dashboard/vercel.json: no-store), so a Save shows on the next load.
 */

const DEFAULT_URL = 'https://everjfpbnlbcpuarnhob.supabase.co';
const BROKER = /^[A-Z0-9_]{2,32}$/;
const SECTIONS = {
  pat: ['pat_adr_qoq_growth', 'pat_mtf_qoq_growth', 'pat_adr_qoq_growth_fy29', 'pat_mtf_qoq_growth_fy29',
    'pat_pe', 'pat_discount_fwd', 'pat_discount_today'],
  valuation: ['val_weights', 'val_adr_basis'],
};

async function supabase(path, init = {}) {
  const base = process.env.BROKERS_SUPABASE_URL || DEFAULT_URL;
  const key = process.env.BROKERS_SUPABASE_KEY;
  if (!key) throw Object.assign(new Error('BROKERS_SUPABASE_KEY is not set'), { status: 500 });
  const res = await fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: key, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Object.assign(new Error(`Supabase returned ${res.status} for ${path.split('?')[0]}`), { status: 502, supabaseStatus: res.status });
  return res.json();
}

// { key: { value, value_text, saved_at } } from the table's rows
function bykey(rows) {
  const out = {};
  (rows || []).forEach(r => { out[r.key] = { value: r.value == null ? null : Number(r.value), value_text: r.value_text ?? null, saved_at: r.saved_at || null }; });
  return out;
}

// Only JSON from this site: a cross-site form or text/plain POST (no CORS preflight) carries another Origin, or the
// wrong content type. Browsers send Origin on every POST.
function sameOrigin(req) {
  const h = req.headers || {};
  if (!/^application\/json\b/i.test(h['content-type'] || '')) return 'Send JSON';
  let origin;
  try { origin = new URL(h.origin).host; } catch { return 'Not allowed from this page'; }
  const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim();
  return origin && origin === host ? null : 'Not allowed from this page';
}

// The inputs of a section, keys checked here as well as in the database
function inputsOf(section, inputs) {
  const keys = SECTIONS[section];
  if (!keys) return { error: 'Unknown section' };
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return { error: 'Nothing to save' };
  const ks = Object.keys(inputs);
  if (!ks.length) return { error: 'Nothing to save' };
  const bad = ks.find(k => !keys.includes(k));
  return bad ? { error: `${bad} cannot be saved from this tab` } : { inputs };
}

// The HTTP status of an error the database answered
function statusOf(error) {
  return /too many/i.test(error) ? 429 : /not set up/i.test(error) ? 503 : /not allowed/i.test(error) ? 403 : 400;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  try {
    if (req.method === 'GET') {
      const broker = String(req.query.broker || '').toUpperCase();
      if (!BROKER.test(broker)) return res.status(400).json({ error: 'Invalid broker' });
      let saved = null;
      try {
        saved = bykey(await supabase(`sb_input_defaults?broker_id=eq.${broker}&select=key,value,value_text,saved_at`));
      } catch (err) {
        if (err.supabaseStatus !== 404) throw err;   // the table is not there yet
      }
      return res.status(200).json({ broker, saved, can_save: !!process.env.BROKERS_SAVE_TOKEN && saved != null });
    }
    if (req.method === 'POST') {
      const refused = sameOrigin(req);
      if (refused) return res.status(403).json({ ok: false, error: refused });
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
      const broker = String(body?.broker || '').toUpperCase();
      if (!BROKER.test(broker)) return res.status(400).json({ ok: false, error: 'Invalid broker' });
      const section = String(body?.section || '');
      const { inputs, error } = inputsOf(section, body?.inputs);
      if (error) return res.status(400).json({ ok: false, error });
      const token = process.env.BROKERS_SAVE_TOKEN;
      if (!token) return res.status(503).json({ ok: false, error: 'Saving is not set up yet' });
      let out;
      try {
        out = await supabase('rpc/sb_save_input_defaults', { method: 'POST',
          body: JSON.stringify({ p_broker: broker, p_section: section, p_inputs: inputs, p_token: token }) });
      } catch (err) {
        if (err.supabaseStatus === 404) return res.status(503).json({ ok: false, error: 'Saving is not set up yet' });
        throw err;
      }
      if (!out?.ok) return res.status(statusOf(out?.error || '')).json({ ok: false, error: out?.error || 'Not saved' });
      return res.status(200).json({ ok: true, saved: Object.fromEntries(Object.entries(out.saved || {}).map(([k, v]) =>
        [k, { value: v.value == null ? null : Number(v.value), value_text: v.value_text ?? null, saved_at: v.saved_at || null }])) });
    }
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Use GET or POST' });
  } catch (err) {
    return res.status(err.status || 502).json({ ok: false, error: err.message });
  }
};

module.exports.sameOrigin = sameOrigin;   // tests/test_brokers_inputs_api.py
module.exports.inputsOf = inputsOf;
module.exports.statusOf = statusOf;
