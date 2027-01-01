/**
 * Vercel Serverless Function: /api/pulse
 *
 * One feed for OctoTusk's Tusk Pulse page: NSE, BSE and MCX revenue against a
 * usual day, the averages and the levels that turn the trend; the brokers' 5D
 * ADR; the margin funding (MTF) book; GIFT Nifty. Worked out here, by
 * _pulse-core.js, so Pulse and this dashboard cannot disagree.
 *
 * Auth: `Authorization: Bearer <PULSE_READ_TOKEN>` (the same value in the
 * OctoTusk Vercel project, which calls this from its server). The path is
 * outside the Microsoft sign-in (middleware.js PUBLIC_PATHS) because a server
 * cannot sign in, so this check is the only gate: with the variable unset or
 * under 32 characters every call is refused. Read-only; never cached publicly.
 *
 * Each section is read on its own: one that fails, or takes longer than
 * SECTION_MS, comes back as null with its key in `unavailable`, and the rest
 * still answer.
 *
 * Example: GET /api/pulse  (Authorization: Bearer <token>)
 */

const crypto = require('crypto');
const core = require('./_pulse-core.js');
const brokersApi = require('./brokers.js');

// Read from GitHub, as /api/live does: live polls and the day's closes are there
// before they are deployed. GITHUB_READ_PAT is only needed while the repo is private.
const REPO_RAW = 'https://raw.githubusercontent.com/sucaanalytics-max/ExchangesDash/main/dashboard/data';
const TOKEN_MIN = 32;
const LIVE_MS = 30 * 1000;                        // files the pollers rewrite every 5 minutes
const DAILY_MS = 5 * 60 * 1000;                   // files the daily jobs write
const FILE_MS = 5 * 1000;                         // one file read; under SECTION_MS, so a stuck extra costs only itself
const SECTION_MS = 6500;                          // one section; OctoTusk stops waiting for the whole answer at 8 s
const BROKERS = [['GROWW', 'Groww'], ['ANGELONE', 'Angel One'], ['MOSL', 'Motilal Oswal']];
const BROKER_DAYS = 45;                           // calendar days read: two of every weekday, holidays included

function authorised(header, token) {
  if (!token || token.length < TOKEN_MIN) return false;
  const digest = v => crypto.createHash('sha256').update(v).digest();
  return crypto.timingSafeEqual(digest(String(header || '')), digest(`Bearer ${token}`));
}

// A warm function instance reuses a file for its own lifetime above
const CACHE = new Map();
async function file(name, ttl) {
  const hit = CACHE.get(name);
  if (hit && Date.now() - hit.at < ttl) return hit.json;
  const headers = { Accept: 'application/json', 'User-Agent': 'nse-cloud-pipeline-dashboard' };
  if (process.env.GITHUB_READ_PAT) headers.Authorization = `token ${process.env.GITHUB_READ_PAT}`;
  const res = await fetch(`${REPO_RAW}/${name}`, { headers, signal: AbortSignal.timeout(FILE_MS) });
  if (!res.ok) throw new Error(`GitHub returned ${res.status} for ${name}`);
  const json = await res.json();
  CACHE.set(name, { at: Date.now(), json });
  return json;
}

// The live and settings files are extras: without them the last finished session still shows
const optional = promise => promise.catch(err => { console.log(`pulse: ${err.message}`); return null; });

async function exchange(ex, nowMs) {
  const hasLive = ex !== 'mcx';                   // Pulse shows MCX's last full day
  const [data, hourly, history, inputs] = await Promise.all([
    file(`${ex}_dashboard_data.json`, DAILY_MS),
    hasLive ? optional(file(`${ex}_live_hourly.json`, LIVE_MS)) : null,
    hasLive ? optional(file(`${ex}_hourly_history.json`, DAILY_MS)) : null,
    optional(file('valuation_inputs.json', DAILY_MS)),
  ]);
  return core.exchangePulse({ ex, data, hourly, history, inputs, nowMs, hasLive });
}

async function broker(id, label) {
  const run = await brokersApi.findRun(id, 'live', null);
  if (!run) return null;
  const since = new Date(Date.parse(run.as_of_date + 'T00:00:00Z') - BROKER_DAYS * core.DAY_MS).toISOString().slice(0, 10);
  const segments = brokersApi.PANEL_SEGMENTS.Consolidated;
  const rows = await brokersApi.sb('sb_daily_revenue?select=trade_date,segment,revenue_cr,regime'
    + `&run_id=eq.${run.run_id}&segment=in.(${segments.join(',')})&trade_date=gte.${since}&trade_date=lte.${run.as_of_date}&order=trade_date,segment`, { all: true });
  const figures = core.brokerPulse(rows, segments, run.as_of_date);
  return figures && { id, label, ...figures };
}

/** `job`, or a rejection once SECTION_MS has passed: one slow source must not hold back the other sections. */
function within(job) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), SECTION_MS); });
  return Promise.race([job, late]).finally(() => clearTimeout(timer));
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!authorised(req.headers.authorization, process.env.PULSE_READ_TOKEN)) return res.status(401).json({ error: 'Unauthorized' });
  if (req.method && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const nowMs = Date.now();
  const jobs = {
    nse: exchange('nse', nowMs),
    bse: exchange('bse', nowMs),
    mcx: exchange('mcx', nowMs),
    ...Object.fromEntries(BROKERS.map(([id, label]) => [`broker:${id}`, broker(id, label)])),
    mtf: file('mtf_daily.json', DAILY_MS).then(core.mtfPulse),
    gift_nifty: file('nse_live.json', LIVE_MS).then(core.giftPulse),
  };
  const keys = Object.keys(jobs);
  const settled = await Promise.allSettled(keys.map(k => within(jobs[k])));
  const out = {}, unavailable = [];
  settled.forEach((r, i) => {
    out[keys[i]] = r.status === 'fulfilled' ? r.value : null;
    if (r.status === 'rejected') console.log(`pulse: ${keys[i]}: ${r.reason && r.reason.message}`);
    if (out[keys[i]] == null) unavailable.push(keys[i]);
  });
  return res.status(200).json({
    generated_at: new Date(nowMs).toISOString(),
    exchanges: { nse: out.nse, bse: out.bse, mcx: out.mcx },
    brokers: BROKERS.map(([id]) => out[`broker:${id}`]).filter(Boolean),
    mtf: out.mtf,
    gift_nifty: out.gift_nifty,
    unavailable,
  });
};

// The same bearer check guards /api/house-targets
module.exports.authorised = authorised;
