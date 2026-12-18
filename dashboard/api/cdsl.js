/**
 * Vercel Serverless Function: /api/cdsl
 *
 * Read-only proxy for the CDSL model the brokers-dashboard engine publishes (sb_cdsl_* tables of its Supabase
 * project; publishable key BROKERS_SUPABASE_KEY, anon SELECT under RLS). It never writes, and the page shows the
 * published figures: only scenarios are re-computed in the browser (js/35-cdsl-model.js).
 *
 * Query params:
 *   view = run | lines | evidence | inputs | valuation     (400 otherwise)
 *   run  = <uuid>                              a specific run instead of the latest successful CDSL run
 *
 * run      -> the latest successful CDSL model run (sb_runs mode 'parity') shaped like the engine's run.json: its
 *             sb_cdsl_evidence row panel 'inputs', chart_key 'run_doc', plus run_id. The page reads this first and asks
 *             for lines / evidence / inputs with ?run=<run_id>, so all three come from one run even when a new run lands
 *             while caches still hold the old one.
 * lines    -> sb_cdsl_model_lines: [{ freq, period_key, line, label, value, unit, tag, method_key, row_ref, sort_order }]
 * evidence -> sb_cdsl_evidence:    [{ panel, chart_key, payload }], without the 'inputs' panel
 * inputs   -> the run's panel 'inputs', chart_key 'inputs_doc' payload: the engine's { inputs, levers, switches, costs_v2 }
 *             document, exactly inputs.json (the page's scenario engine runs on it)
 * valuation -> the latest sb_cdsl_valuation row's `doc`: exactly valuation.json as the engine built it that day (one row per
 *             as-of date, the latest 30 kept); {} when there is none. Not tied to ?run=: it is published daily, the model
 *             run only when its content changes.
 * Same shapes as the local server, so the page does not care which one answers.
 *
 * Example: GET /api/cdsl?view=lines
 */

const DEFAULT_URL = 'https://everjfpbnlbcpuarnhob.supabase.co';
const PAGE = 1000;
// Edge cache. The latest-run answers (no ?run=) are short, so a new daily run shows within minutes; an answer pinned to a
// run never changes, so it is cached for a day. Errors and unknown runs are not cached.
const CACHE_LATEST = 'public, max-age=60, s-maxage=120, stale-while-revalidate=600';
const CACHE_PINNED = 'public, max-age=3600, s-maxage=86400, immutable';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VIEWS = ['run', 'lines', 'evidence', 'inputs', 'valuation'];

async function sb(path, all = false) {
  const base = process.env.BROKERS_SUPABASE_URL || DEFAULT_URL;
  const key = process.env.BROKERS_SUPABASE_KEY;
  if (!key) throw Object.assign(new Error('BROKERS_SUPABASE_KEY is not set'), { status: 500 });
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const res = await fetch(`${base}/rest/v1/${path}`, {
      headers: { apikey: key, Accept: 'application/json', Range: `${from}-${from + PAGE - 1}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Object.assign(new Error(`Supabase returned ${res.status} for ${path.split('?')[0]}`), { status: 502 });
    const rows = await res.json();
    out.push(...rows);
    if (!all || rows.length < PAGE) return out;
  }
}

async function latestRun(runId) {
  const cols = 'run_id,broker_id,mode,as_of_date,started_at,finished_at,status,parity_pass,code_version,notes';
  const filter = runId ? `run_id=eq.${runId}` : 'status=eq.success&order=started_at.desc&limit=1';
  const rows = await sb(`sb_runs?select=${cols}&broker_id=eq.CDSL&mode=eq.parity&${filter}`);
  return rows[0] || null;
}

// One payload of the run's 'inputs' panel (chart_key inputs_doc = inputs.json, run_doc = run.json); null if absent.
async function inputsPayload(runId, chartKey) {
  const rows = await sb(`sb_cdsl_evidence?select=payload&run_id=eq.${runId}&panel=eq.inputs&chart_key=eq.${chartKey}`);
  return rows[0] ? rows[0].payload : null;
}

async function viewData(view, runId) {
  if (view === 'valuation') {
    const rows = await sb('sb_cdsl_valuation?select=doc&order=as_of.desc&limit=1');
    return rows[0] ? rows[0].doc : {};
  }
  const run = await latestRun(runId);
  if (!run && runId) throw Object.assign(new Error(`No CDSL model run ${runId}`), { status: 404 });
  if (view === 'run') return run && Object.assign({}, (await inputsPayload(run.run_id, 'run_doc')) || run, { run_id: run.run_id });
  if (!run) return view === 'inputs' ? {} : [];
  if (view === 'inputs') return (await inputsPayload(run.run_id, 'inputs_doc')) || {};
  const t = view === 'lines' ? 'sb_cdsl_model_lines?select=freq,period_key,line,label,value,unit,tag,method_key,row_ref,sort_order&order=sort_order'
    : 'sb_cdsl_evidence?select=panel,chart_key,payload&panel=neq.inputs&order=panel,chart_key';
  return sb(`${t}&run_id=eq.${run.run_id}`, true);
}

module.exports = async function handler(req, res) {
  const view = String(req.query.view || 'lines').toLowerCase();
  const runId = req.query.run ? String(req.query.run).toLowerCase() : null;
  if (!VIEWS.includes(view) || (runId && !UUID.test(runId))) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Invalid view or run param' });
  }
  try {
    const body = await viewData(view, runId);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', runId && view !== 'valuation' ? CACHE_PINNED : CACHE_LATEST);
    return res.status(200).json(body);
  } catch (err) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(err.status || 502).json({ error: err.message });
  }
};
