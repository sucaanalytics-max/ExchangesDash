/**
 * Vercel Serverless Function: /api/trigger-live-polls
 *
 * Why this exists: GitHub Actions' native `schedule:` trigger for this repo
 * has been observed to fire the NSE/BSE/MCX live-poller workflows 1-4+ hours
 * late, consistently, across many days (GitHub's status page shows no
 * incident — it's this repo's scheduled runs specifically getting
 * deprioritized under GitHub's best-effort cron scheduler, worse for repos
 * with several frequent cron triggers). Adjusting the cron expressions
 * doesn't fix this; GitHub simply doesn't guarantee timely scheduled runs.
 *
 * Vercel Cron calls this endpoint every 5 minutes on weekdays (`crons` in
 * vercel.json; Vercel runs crons on the production deployment only), and an
 * external cron service (e.g. cron-job.org) may call it too. This endpoint's
 * only job is to fire `workflow_dispatch` for each live poller via GitHub's
 * REST API — an on-demand trigger, which GitHub runs immediately (dispatch is
 * not subject to the same scheduling delay as `schedule:`).
 *
 * Auth: requires `Authorization: Bearer <secret>`, where the secret is
 * CRON_SECRET (Vercel sends it on every cron invocation once that env var is
 * set) or CRON_TRIGGER_SECRET (the shared secret given to an external cron
 * service). Both are Vercel env vars. This is deliberately a SEPARATE, narrowly-
 * scoped credential from GITHUB_READ_PAT (used elsewhere for read-only
 * access) — GITHUB_DISPATCH_PAT should be a fine-grained PAT scoped to only
 * "Actions: write" on this one repo.
 *
 * After the equity session MCX trades on to 23:30 or 23:55 IST: until 00:10 IST the
 * MCX poller alone is dispatched, every 15 minutes (at :05, :20, :35 and :50), as often
 * as MCX's own readings arrive.
 *
 * Outside both (Mon–Fri 8:55 AM–4:30 PM IST, matching SESSION_START_MIN/SESSION_END_MIN
 * in scripts/live_common.py, and that evening window) it returns 200
 * with `skipped: true` and dispatches nothing, so a round-the-clock external
 * cron no longer produces night and weekend runs. `?force=1` overrides.
 *
 * Example: POST /api/trigger-live-polls  (Authorization: Bearer <secret>)
 */

const crypto = require('crypto');

const REPO = 'sucaanalytics-max/ExchangesDash';
const GITHUB_API = `https://api.github.com/repos/${REPO}/actions/workflows`;
const WORKFLOWS = ['nse-live.yml', 'bse-live.yml', 'mcx-live.yml'];

const MCX_WORKFLOW = 'mcx-live.yml';

const SESSION_START_MIN = 8 * 60 + 55;
const SESSION_END_MIN   = 16 * 60 + 30;

function inMarketSession(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60000);   // IST = UTC+5:30, no DST
  const day = ist.getUTCDay();                          // 0 = Sun … 6 = Sat
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return day >= 1 && day <= 5 && mins >= SESSION_START_MIN && mins <= SESSION_END_MIN;
}

// The MCX evening slots: Mon–Fri 16:31–00:10 IST, one of the 5-minute calls in three
function inMcxEvening(now = new Date()) {
  const ist = new Date(now.getTime() + 320 * 60000);   // ten minutes back: 00:09 is still the evening before
  const day = ist.getUTCDay();
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes() + 10;
  return day >= 1 && day <= 5 && mins > SESSION_END_MIN && Math.floor(mins / 5) % 3 === 1;
}

function secretMatches(header, secret) {
  const a = Buffer.from(String(header || ''));
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  const authHeader = req.headers.authorization;
  const secrets = [process.env.CRON_SECRET, process.env.CRON_TRIGGER_SECRET].filter(Boolean);
  // Every call is logged, so Vercel's runtime logs show whether the crons arrive
  const caller = /vercel-cron/.test(req.headers['user-agent'] || '') ? 'vercel-cron' : 'external';
  if (!secrets.some((secret) => secretMatches(authHeader, secret))) {
    console.log(`trigger-live-polls: 401 from ${caller}`);
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const all = inMarketSession() || (req.query || {}).force === '1';
  if (!all && !inMcxEvening()) {
    console.log(`trigger-live-polls: ${caller}, outside market session, nothing dispatched`);
    return res.status(200).json({ skipped: true, reason: 'outside market session' });
  }

  const pat = process.env.GITHUB_DISPATCH_PAT;
  if (!pat) {
    return res.status(500).json({ error: 'GITHUB_DISPATCH_PAT env var not set' });
  }

  const results = await Promise.allSettled(
    (all ? WORKFLOWS : [MCX_WORKFLOW]).map(async (wf) => {
      const ghRes = await fetch(`${GITHUB_API}/${wf}/dispatches`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${pat}`,
          'Accept':        'application/vnd.github+json',
          'User-Agent':    'nse-cloud-pipeline-cron-trigger',
        },
        body: JSON.stringify({ ref: 'main' }),
      });
      // GitHub returns 204 No Content on a successful dispatch
      return { workflow: wf, status: ghRes.status, ok: ghRes.ok };
    })
  );

  const summary = results.map((r) =>
    r.status === 'fulfilled' ? r.value : { error: r.reason?.message || String(r.reason) }
  );
  const allOk = summary.every((s) => s.ok);
  console.log(`trigger-live-polls: ${caller}, dispatch ${summary.map((s) => `${s.workflow || '?'}=${s.status || s.error}`).join(' ')}`);

  return res.status(allOk ? 200 : 502).json({
    triggered_at: new Date().toISOString(),
    results: summary,
  });
};

module.exports.inMarketSession = inMarketSession;
module.exports.inMcxEvening = inMcxEvening;
module.exports.secretMatches = secretMatches;   // also used by trigger-scheduled.js
