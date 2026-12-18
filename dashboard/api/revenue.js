/**
 * Vercel Serverless Function: /api/revenue
 *
 * Fetches today's live revenue directly from NSE and BSE APIs.
 * BSE: calls api.bseindia.com directly (standard headers, no TLS fingerprinting needed).
 * NSE: attempts session-bootstrapped fetch; falls back to GitHub-hosted nse_live.json.
 *
 * Returns: { nse: { total_revenue, trade_date, has_data, source }, bse: {...}, fetched_at }
 */

const GITHUB_RAW = 'https://raw.githubusercontent.com/sucaanalytics-max/ExchangesDash/main/dashboard/data';

// Take rates by trade date, at standard rates (scripts/fee_register.py pricing_rule):
// a fee change applies from its effective trade date, never before. One-side % per
// product; entries in date order, the first from: null. BSE: intimation of 17 Dec
// 2026, options 3,250 → 3,550 and cash 375 → 300 ₹/Cr per side from 1 Jan 2027.
// scripts/check_take_rates.py fails the deploy workflow if a table drifts.
const RATES = {
  nse: [
    { from: null,         fut: 0.00183, opt: 0.03553, cash: 0.00307 },
  ],
  bse: [
    { from: null,         fut: 0,       opt: 0.03250, cash: 0.00375 },
    { from: '2027-01-01', fut: 0,       opt: 0.03550, cash: 0.00300 },
  ],
};

// Two-sided rates { fut, opt, cash } of exchange ex ('nse' | 'bse') for a trade
// date 'YYYY-MM-DD' (today in IST when blank)
function ratesFor(ex, tradeDate) {
  const d = tradeDate || new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const r = RATES[ex].filter(x => x.from == null || x.from <= d).pop();
  return { fut: r.fut / 100 * 2, opt: r.opt / 100 * 2, cash: r.cash / 100 * 2 };
}

// ── NSE ──────────────────────────────────────────────────────────────────────

async function fetchNSEDirect() {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

  // Step 1: bootstrap session to get cookies
  const homeRes = await fetch('https://www.nseindia.com/', {
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cache-Control': 'no-cache',
    },
    signal: AbortSignal.timeout(12000),
  });

  // Collect Set-Cookie values (Node 18+ returns an iterable via getSetCookie())
  let cookies = '';
  if (typeof homeRes.headers.getSetCookie === 'function') {
    cookies = homeRes.headers.getSetCookie().join('; ');
  } else {
    cookies = homeRes.headers.get('set-cookie') || '';
  }

  // Step 2: call live turnover summary
  const apiRes = await fetch(
    'https://www.nseindia.com/api/NextApi/apiClient?functionName=getMarketTurnoverSummary',
    {
      headers: {
        'User-Agent': UA,
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': 'https://www.nseindia.com/',
        'Cookie': cookies,
      },
      signal: AbortSignal.timeout(12000),
    }
  );

  if (!apiRes.ok) return null;
  const body = await apiRes.json();
  const raw = body?.data || {};

  const eq_deriv = raw.equityDerivatives || [];
  const equities = raw.equities || [];

  function find(arr, name) { return arr.find(x => x.instrument === name) || {}; }
  function cr(v) { return Math.round(parseFloat(v || 0) / 1e7 * 100) / 100; }

  const if_val   = cr(find(eq_deriv, 'Index Futures').value);
  const sf_val   = cr(find(eq_deriv, 'Stock Futures').value);
  const io_prem  = cr(find(eq_deriv, 'Index Options').premiumTurnover);
  const so_prem  = cr(find(eq_deriv, 'Stock Options').premiumTurnover);
  const cash_val = cr(find(equities,  'Equity').value);

  const fut_turnover = if_val + sf_val;
  const opt_premium  = io_prem + so_prem;
  const ts = find(eq_deriv, 'Index Futures').mktTimeStamp
          || find(equities,  'Equity').mktTimeStamp
          || '';
  const trade_date = ts ? ts.slice(0, 10) : (raw.asOnDate || '');

  const rates        = ratesFor('nse', /^\d{4}-\d{2}-\d{2}$/.test(trade_date) ? trade_date : '');
  const fut_rev      = fut_turnover * rates.fut;
  const opt_rev      = opt_premium  * rates.opt;
  const cash_rev     = cash_val     * rates.cash;
  const total_rev    = fut_rev + opt_rev + cash_rev;
  const has_data     = !!(fut_turnover || opt_premium || cash_val);

  return {
    total_revenue: Math.round(total_rev * 100) / 100,
    trade_date,
    has_data,
    source: 'direct',
  };
}

// ── BSE ──────────────────────────────────────────────────────────────────────

async function fetchBSEDirect() {
  const res = await fetch('https://api.bseindia.com/BseIndiaAPI/api/MTurnover/w', {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Referer': 'https://www.bseindia.com/',
      'Accept': 'application/json, text/plain, */*',
      'Origin': 'https://www.bseindia.com',
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) return null;
  const body = await res.json();
  const rows = body?.Data || [];

  function find(name) { return rows.find(r => r.HeaderName?.toLowerCase() === name.toLowerCase()) || {}; }
  // BSE returns the literal string "-" when a field hasn't posted for the session yet
  // (distinct from a genuine 0, which comes through as "0"/"0.00") — track that
  // separately so we don't silently understate revenue as a "complete" total.
  function isPending(raw) { return raw == null || String(raw).trim() === '' || String(raw).trim() === '-'; }
  function parse(val) {
    if (!val || String(val).trim() === '-') return 0;
    return parseFloat(String(val).replace(/,/g, '')) || 0;
  }

  const eq    = find('Equity');
  const deriv = find('Derivatives');

  const eq_turnover   = parse(eq.Turnover);
  const deriv_premium = parse(deriv.PermiumTurnover);
  // Options premium not yet posted while cash equity already has live data —
  // total_rev below would otherwise look like a complete (cash-only) total.
  const options_pending = isPending(deriv.PermiumTurnover) && !isPending(eq.Turnover);

  // BSE Ason format: "DD/MM/YY" e.g. "13/04/26"
  const ason = eq.Ason || deriv.Ason || '';
  let trade_date = '';
  if (ason && ason.match(/^\d{2}\/\d{2}\/\d{2}/)) {
    const [dd, mm, yy] = ason.slice(0, 8).split('/');
    trade_date = `20${yy}-${mm}-${dd}`;
  }

  const rates     = ratesFor('bse', trade_date);
  const cash_rev  = eq_turnover   * rates.cash;
  const opt_rev   = deriv_premium * rates.opt;
  const total_rev = cash_rev + opt_rev;
  const has_data  = !!(eq_turnover || deriv_premium);

  return {
    total_revenue: Math.round(total_rev * 100) / 100,
    trade_date,
    has_data,
    options_pending,
    source: 'direct',
  };
}

// ── GitHub fallback ───────────────────────────────────────────────────────────

async function fetchGitHubFallback(exchange) {
  const pat = process.env.GITHUB_READ_PAT;
  if (!pat) return null;
  try {
    const res = await fetch(`${GITHUB_RAW}/${exchange}_live.json`, {
      headers: {
        'Authorization': `token ${pat}`,
        'Accept': 'application/json',
        'User-Agent': 'nse-cloud-pipeline-dashboard',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const rev = data?.revenue;
    if (!rev) return null;
    return { ...rev, source: 'github' };
  } catch {
    return null;
  }
}

// ── Handler ───────────────────────────────────────────────────────────────────

module.exports = async function handler(req, res) {
  const [nseSettled, bseSettled] = await Promise.allSettled([
    fetchNSEDirect().catch(() => null),
    fetchBSEDirect().catch(() => null),
  ]);

  let nse = nseSettled.status === 'fulfilled' ? nseSettled.value : null;
  let bse = bseSettled.status === 'fulfilled' ? bseSettled.value : null;

  // Fall back to GitHub-hosted live JSON if direct fetch failed or has no data
  const [nseFallback, bseFallback] = await Promise.all([
    (!nse?.has_data) ? fetchGitHubFallback('nse').catch(() => null) : Promise.resolve(null),
    (!bse?.has_data) ? fetchGitHubFallback('bse').catch(() => null) : Promise.resolve(null),
  ]);

  if (!nse?.has_data && nseFallback) nse = nseFallback;
  if (!bse?.has_data && bseFallback) bse = bseFallback;

  res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=60, stale-while-revalidate=120');
  res.setHeader('Content-Type', 'application/json');
  return res.status(200).json({ nse, bse, fetched_at: new Date().toISOString() });
};
module.exports.ratesFor = ratesFor;  // for tests
