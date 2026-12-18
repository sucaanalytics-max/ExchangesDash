/**
 * Vercel Serverless Function: /api/cdsl-defaults
 *
 * "Save as default" for the CDSL model's target price settings (Valuation tab; AB, 17 Dec 2026): the method weights, the
 * SD levels (Base and Bear / Bull per method), the P/E discount rate and the band period. The saved values are the default
 * everyone opens the page with; edits stay in the reader's browser until someone saves. Anyone on the page may save (AB's
 * choice, no password): the database function range-checks every value, allows 20 Saves in 10 minutes and logs each Save
 * with the row it replaced (brokersdashboard migrations/20261217_sb_cdsl_val_defaults.sql).
 *
 *   GET  -> the saved row { weights: { pe, ps } (%), sd_levels: { pe: { base, spread }, ps: {...} }, pe_disc, period,
 *           saved_at }, or {} when nothing has been saved. Never cached, so a Save shows on the next load.
 *   POST -> JSON body { weights, sd_levels, pe_disc, period } (all four; other keys are dropped): calls
 *           sb_save_cdsl_val_defaults with the publishable key and answers { ok: true, saved } or { ok: false, error } (400).
 *           Only from the page's own origin (the Origin header must match the Host) and only as application/json, so
 *           another site cannot post a Save from a reader's browser.
 */

const DEFAULT_URL = 'https://everjfpbnlbcpuarnhob.supabase.co';
const FIELDS = ['weights', 'sd_levels', 'pe_disc', 'period'];

function cfg() {
  const key = process.env.BROKERS_SUPABASE_KEY;
  if (!key) throw Object.assign(new Error('BROKERS_SUPABASE_KEY is not set'), { status: 500 });
  return { base: process.env.BROKERS_SUPABASE_URL || DEFAULT_URL, key };
}

async function readSaved() {
  const { base, key } = cfg();
  const res = await fetch(`${base}/rest/v1/sb_cdsl_val_defaults?select=weights,sd_levels,pe_disc,period,saved_at&id=eq.1`, {
    headers: { apikey: key, Accept: 'application/json' }, signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Object.assign(new Error(`Supabase returned ${res.status} for sb_cdsl_val_defaults`), { status: 502 });
  const rows = await res.json();
  return rows[0] || {};
}

async function save(inputs) {
  const { base, key } = cfg();
  const res = await fetch(`${base}/rest/v1/rpc/sb_save_cdsl_val_defaults`, {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ p_inputs: inputs }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Object.assign(new Error(`Supabase returned ${res.status} for the save`), { status: 502 });
  return res.json();
}

function sameOrigin(req) {
  const origin = req.headers.origin, host = req.headers['x-forwarded-host'] || req.headers.host;
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch (err) { return false; }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') return res.status(200).json(await readSaved());
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ ok: false, error: 'GET or POST only' });
    }
    if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'Save from the dashboard page' });
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      return res.status(415).json({ ok: false, error: 'Send JSON' });
    }
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ ok: false, error: 'Nothing to save' });
    const inputs = {};
    FIELDS.forEach(k => { if (k in body) inputs[k] = body[k]; });
    const out = await save(inputs);
    return res.status(out && out.ok ? 200 : 400).json(out && typeof out === 'object' ? out : { ok: false, error: 'No answer from the database' });
  } catch (err) {
    return res.status(err.status || 502).json({ ok: false, error: err.message });
  }
};
