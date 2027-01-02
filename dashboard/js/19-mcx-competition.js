// dashboard/js/19-mcx-competition.js — Competition tab under the MCX view: NSE's share of
// India's commodity derivatives against MCX, per underlying, from data/nse_commodity_daily.json
// (scripts/nse_commodity_pipeline.py: NSE's commodity bhavcopy and MCX's per-commodity rows).
// Shares are taken per underlying in ₹ (futures notional, options notional, options premium),
// never per contract, since the two exchanges' contract sizes differ. A day counts only once
// both exchanges' figures are in (MCX's per-commodity rows land the next morning), and special
// sessions stay out. The windows, NSE's expiry cycles and the answer at the top of the tab are in
// 19-mcx-competition-cycle.js. NSE's commodity transaction charges are a memo figure: never part of NSE's
// revenue elsewhere on the dashboard.

const CC_URL = './data/nse_commodity_daily.json';
const CC_MAX_AGE_MS = 15 * 60 * 1000;   // re-fetch when the tab is built after this long
const CC_DATA = { doc: null, at: 0, loading: null };   // loading: the fetch under way, shared by its callers
const CC_VIEW = { win: 'cyc', und: 'all', metric: 'prem', range: '1y', grow: 'prem' };
const CC_WINDOWS = [['cyc', 'Last expiry cycle'], ['run', 'Since expiry'], ['day', 'Latest day'], ['mtd', 'Month'], ['qtd', 'Quarter'], ['fytd', 'FY']];
const CC_METRICS = [['prem', 'Options premium'], ['onot', 'Options notional'], ['fut', 'Futures notional']];
const CC_METRIC_TEXT = { prem: 'options premium', onot: 'options notional', fut: 'futures notional' };
const CC_RANGES = [['6m', '6 M', 6], ['1y', '1 Y', 12], ['all', 'All', null]];
const CC_CHART_UNDS = ['all', 'crude', 'natgas', 'gold', 'silver', 'electricity'];
let ccBuildSeq = 0;

async function ccLoad() {
  if (CC_DATA.doc && Date.now() - CC_DATA.at < CC_MAX_AGE_MS) return;
  CC_DATA.loading = CC_DATA.loading || fetchDataFile(CC_URL).then(({ json }) => {
    CC_DATA.doc = json;
    CC_DATA.at = Date.now();
  }).finally(() => { CC_DATA.loading = null; });
  await CC_DATA.loading;
}

// One metric of one underlying ('all' = every underlying) in a compact day or period:
// cells are f = [contracts, notional ₹ Cr], o = [contracts, notional ₹ Cr, premium ₹ Cr | null]
function ccVal(side, und, metric) {
  if (!side) return null;
  const pick = cells => {
    if (!cells) return 0;
    if (metric === 'fut') return cells.f ? cells.f[1] : 0;
    if (!cells.o) return 0;
    return metric === 'onot' ? cells.o[1] : cells.o[2];
  };
  if (und !== 'all') return pick(side[und]);
  let t = 0;
  for (const k of Object.keys(side)) {
    const v = pick(side[k]);
    if (v == null) return null;
    t += v;
  }
  return t;
}

function ccSum(rows, side, und, metric) {
  let t = 0;
  for (const r of rows) {
    const v = ccVal(r[side], und, metric);
    if (v == null) return null;
    t += v;
  }
  return t;
}

// A day whose MCX file gives every option a premium of 0 though options traded (23 Jun 2026):
// its premium can't be compared, so premium shares and averages leave it out. The same rule
// as premium_out in scripts/nse_commodity_pipeline.py, which leaves such days out of the
// monthly and quarterly premium sums (prem_days). An unknown premium (null) is not 0.
function ccPremOk(r) {
  return !(ccVal(r.mcx, 'all', 'onot') > 0 && ccVal(r.mcx, 'all', 'prem') === 0);
}

// Sessions a period's per-session average divides by: for options premium the
// period's prem_days (files written before it existed: every session)
function ccPeriodDays(p, metric) {
  return metric === 'prem' ? (p.prem_days ?? p.days) : p.days;
}

// The rows a metric's share is taken over
function ccRowsFor(rows, metric) {
  return metric === 'prem' ? rows.filter(ccPremOk) : rows;
}

// NSE ÷ (NSE + MCX) over the rows' sums; null when unknown or neither traded
function ccShare(rows, und, metric) {
  rows = ccRowsFor(rows, metric);
  const n = ccSum(rows, 'nse', und, metric), m = ccSum(rows, 'mcx', und, metric);
  if (n == null || m == null || n + m <= 0) return null;
  return n / (n + m);
}

// Days with both exchanges' figures, special sessions left out
function ccDays(doc) {
  return (doc.daily || []).filter(r => !r.session && r.mcx);
}

function ccFy(iso) {
  const y = +iso.slice(0, 4), m = +iso.slice(5, 7);
  return m >= 4 ? y + 1 : y;
}

function ccQuarter(iso) {
  const m = +iso.slice(5, 7);
  return `${ccFy(iso)}-Q${m >= 4 ? Math.ceil((m - 3) / 3) : 4}`;
}

function ccQuarterLabel(key) {
  const [fy, q] = key.split('-');
  return `${q} FY ${fy}`;
}

function ccMonthLabel(ym) {
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
}

// ₹ Cr with as many decimals as small figures need
function ccCr(v) {
  if (v == null || !isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a < 0.0005) return `${v < 0 ? '−' : ''}<0.001`;   // would round to 0.000
  return fmtNum(v, a >= 1000 ? 0 : a >= 10 ? 1 : a >= 0.1 ? 2 : 3);
}

function ccPct(s) {
  if (s == null || !isFinite(s)) return '—';
  const p = s * 100;
  return `${p === 0 ? '0' : p < 0.0005 ? '<0.001' : p < 0.1 ? p.toFixed(3) : p < 1 ? p.toFixed(2) : p.toFixed(1)} %`;
}

// A change in percentage points as text, and whether it shows as a move (not rounded to 0)
function ccPpText(d) {
  const digits = Math.abs(d) < 0.1 ? 3 : 2;
  const t = Math.abs(d).toFixed(digits);
  if (+t === 0) return { text: '0 pp', moved: false };
  return { text: `${d > 0 ? '+' : '−'}${t} pp`, moved: true };
}

// Change in NSE's share in percentage points: on MCX's view a gain for NSE is red, a loss green. `cls` adds a class to the cell
function ccPp(cur, prev, cls = '') {
  if (cur == null || prev == null) return `<td${cls ? ` class="${cls}"` : ''}>—</td>`;
  const d = (cur - prev) * 100, t = ccPpText(d);
  const c = [cls, t.moved ? (d > 0 ? 'rx-dn' : 'rx-up') : ''].filter(Boolean).join(' ');
  return `<td${c ? ` class="${c}"` : ''}>${t.text}</td>`;
}

// Monthly bars: a latest month still under way (open) is drawn lighter with an outline
function ccToDateBars(color, n, open) {
  return {
    backgroundColor: Array.from({ length: n }, (_, i) => (open && i === n - 1 ? rxAlpha(color, 0.4) : color)),
    borderColor: color,
    borderWidth: Array.from({ length: n }, (_, i) => (open && i === n - 1 ? 1.5 : 0)),
  };
}

// A month's tooltip title, naming a latest month still under way as to date
function ccMonthTitle(months, i, open) {
  return `${ccMonthLabel(months[i].month)}${open && i === months.length - 1 ? ' to date' : ''}`;
}

// The next 1, 2, 2.5 or 5 × 10ⁿ at or above v (v > 0), for an axis maximum
function ccNiceCeil(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  const f = [1, 2, 2.5, 5, 10].find(s => s * p >= v - 1e-12);
  return +(f * p).toPrecision(6);
}

function ccLabel(doc, und) {
  if (und === 'all') return 'All commodities';
  const u = (doc.underlyings || []).find(x => x.key === und);
  return u ? u.label : und;
}

function ccMonthTicks(dates, max) {
  const starts = dates.reduce((a, d, i) => (i > 0 && d.slice(0, 7) !== dates[i - 1].slice(0, 7) ? a.concat(i) : a), []);
  const step = Math.max(1, Math.ceil(starts.length / max));
  const keep = new Set(starts.filter((_, k) => k % step === 0));
  return scale => { scale.ticks = scale.ticks.filter(t => keep.has(t.value)); };
}

// ── MCX revenue at risk ──────────────────────────────────────────────────────────────────
// Each session, NSE's commodity futures notional and options premium priced at MCX's own rates
// that session (its reported fut_rev ÷ its futures notional, opt_rev ÷ its options premium, from
// MCX's dashboard rows) is the ceiling: what MCX would earn had every NSE trade been on MCX. NSE's
// options premium is split by when it traded: an underlying's NSE options expiry day and the NSE
// session before it (the expiry window, xo in the file; NSE's crude options expire about a week
// before MCX's and most of NSE's volume comes then) against every other session (ordinary days;
// futures always count there). The estimated loss applies an assumed share that would otherwise
// have traded on MCX to each part (CC_SUB_DEFAULTS, overridable per browser).
const CC_SUB_DEFAULTS = { ord: 100, exp: 30 };   // valuation_inputs.json exchanges.mcx.competition overrides these
// A year's figures need a window this long, with an NSE crude expiry in it
const CC_YEAR_SESSIONS = 15;
const CC_SUB_KEY = 'mcx_competition_subs_v1';

// {date: Set of underlyings in their NSE options expiry window}, and whether each date's
// window is known: a day read before parser 2 has no xo, and a day's "day before" status
// needs the next session's file (so the latest day's is provisional until then)
function ccExpiryWindow(daily) {
  const win = new Map(), known = new Map();
  const ok = r => (r.parser || 1) >= 2;
  daily.forEach((r, i) => {
    const next = daily[i + 1];
    known.set(r.date, ok(r) && (!next || ok(next)));
    for (const u of r.xo || []) {
      for (const d of [r.date, i > 0 ? daily[i - 1].date : null]) {
        if (!d) continue;
        if (!win.has(d)) win.set(d, new Set());
        win.get(d).add(u);
      }
    }
  });
  return { win, known };
}

// One session: { fut, optOrd, optExp, known, mcx, mcxOpt, mcxPrem, nse } in ₹ Cr, or null when
// MCX's row, its futures notional or options premium (0 on 23 Jun 2026), or NSE's premium is missing
function ccRiskDay(r, m, ew) {
  const mFut = ccVal(r.mcx, 'all', 'fut'), mPrem = ccVal(r.mcx, 'all', 'prem');
  const nFut = ccVal(r.nse, 'all', 'fut'), nPrem = ccVal(r.nse, 'all', 'prem');
  if (!m || !(mFut > 0) || !(mPrem > 0) || nFut == null || nPrem == null) return null;
  const futRate = (m.fut_rev || 0) / mFut, optRate = (m.opt_rev || 0) / mPrem;
  const unds = (ew && ew.win.get(r.date)) || new Set();
  let expPrem = 0;
  for (const u of unds) expPrem += ccVal(r.nse, u, 'prem') || 0;
  return {
    fut: nFut * futRate, optOrd: (nPrem - expPrem) * optRate, optExp: expPrem * optRate,
    known: !!(ew && ew.known.get(r.date)), mcx: (m.fut_rev || 0) + (m.opt_rev || 0),
    mcxOpt: m.opt_rev || 0, mcxPrem: mPrem, nse: r.rev[0], nsePrem: nPrem,
  };
}

// Sums over `rows`: { days, ceil, ord, exp (null unless every day's split is known), unknown,
// mcx, mcxOpt, mcxPrem, nse, nsePrem }, ₹ Cr over the sessions counted
function ccRiskSum(rows, byDate, ew) {
  const t = { days: 0, ceil: 0, ord: 0, exp: 0, unknown: 0, mcx: 0, mcxOpt: 0, mcxPrem: 0, nse: 0, nsePrem: 0 };
  for (const r of rows) {
    const x = ccRiskDay(r, byDate.get(r.date), ew);
    if (!x) continue;
    t.days += 1;
    t.ceil += x.fut + x.optOrd + x.optExp;
    t.ord += x.fut + x.optOrd;
    t.exp += x.optExp;
    if (!x.known) t.unknown += 1;
    for (const k of ['mcx', 'mcxOpt', 'mcxPrem', 'nse', 'nsePrem']) t[k] += x[k];
  }
  if (t.unknown) { t.ord = null; t.exp = null; }
  return t;
}

// Estimated loss (₹ Cr over the sessions) at substitution shares sub = { ord, exp } in %; null
// when the split is unknown
function ccRiskLoss(t, sub) {
  return t.ord == null ? null : t.ord * sub.ord / 100 + t.exp * sub.exp / 100;
}

// A year of a per-session loss: { rev, pat, eps, value } from MCX's sessions, PAT margin (%),
// shares (Cr) and P/E; eps and value null without shares
function ccRiskYear(perDay, days, marginPct, shares, pe) {
  const rev = perDay * days, pat = rev * marginPct / 100;
  const eps = shares > 0 ? pat / shares : null;
  return { rev, pat, eps, value: eps == null ? null : eps * pe };
}

function ccRiskByMonth(days, mcxDaily, ew) {
  const byDate = new Map((mcxDaily || []).map(r => [r.date, r]));
  const groups = new Map();
  for (const r of days) {
    const k = r.date.slice(0, 7);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([month, rows]) => ({ month, ...ccRiskSum(rows, byDate, ew) })).filter(p => p.days > 0);
}

// This browser's substitution shares over the defaults ({ ord, exp } in %, 0–100)
function ccSubs(defaults) {
  const out = { ...defaults };
  try {
    const o = JSON.parse(localStorage.getItem(CC_SUB_KEY) || 'null') || {};
    for (const k of ['ord', 'exp']) if (typeof o[k] === 'number' && o[k] >= 0 && o[k] <= 100) out[k] = o[k];
  } catch (e) { /* storage blocked or unreadable: the defaults */ }
  return out;
}

function ccSubsSave(sub, defaults) {
  try {
    const o = {};
    for (const k of ['ord', 'exp']) if (sub[k] !== defaults[k]) o[k] = sub[k];
    if (Object.keys(o).length) localStorage.setItem(CC_SUB_KEY, JSON.stringify(o));
    else localStorage.removeItem(CC_SUB_KEY);
  } catch (e) { /* storage blocked: not remembered */ }
}

// ── Market growth or share shift ─────────────────────────────────────────────────────────
// Measures: [key, label, underlying, metric]; per-session averages in ₹ Cr
const CC_GROW_MEASURES = [['prem', 'Options premium', 'all', 'prem'], ['crude', 'Crude options', 'crude', 'prem'],
  ['fut', 'Futures', 'all', 'fut']];

// Shift-share of MCX's change between two sets of sessions (per-session averages):
// MCX = market × (1 − NSE share), so MCX's change = market effect (the market's change at
// the old share) + share effect (the share NSE gained, at the new market size). The share
// effect is the most NSE could have taken from MCX: it treats all of NSE's gain as MCX's loss.
// null when either side has no sessions or no market.
function ccShiftShare(rows0, rows1, und, metric) {
  rows0 = ccRowsFor(rows0, metric); rows1 = ccRowsFor(rows1, metric);
  if (!rows0.length || !rows1.length) return null;
  const avg = (rows, side) => { const v = ccSum(rows, side, und, metric); return v == null ? null : v / rows.length; };
  const n0 = avg(rows0, 'nse'), m0 = avg(rows0, 'mcx'), n1 = avg(rows1, 'nse'), m1 = avg(rows1, 'mcx');
  if ([n0, m0, n1, m1].some(v => v == null) || !(n0 + m0 > 0) || !(n1 + m1 > 0)) return null;
  return ccShiftFrom(n0, m0, n1, m1);
}

function ccShiftFrom(n0, m0, n1, m1) {
  const M0 = n0 + m0, M1 = n1 + m1, s0 = n0 / M0, s1 = n1 / M1;
  return { n0, m0, n1, m1, M0, M1, s0, s1, mkt: (M1 - M0) * (1 - s0), shr: -M1 * (s1 - s0) };
}

// Each month against the same month a year earlier (per-session averages over the period's
// sessions; options premium over prem_days): [{ month, base, ss }], months with a year-earlier month only
function ccShiftYoY(months, und, metric) {
  const by = new Map(months.map(p => [p.month, p]));
  const per = (p, side) => { const v = ccVal(p[side], und, metric), n = ccPeriodDays(p, metric); return v == null || !n ? null : v / n; };
  const out = [];
  for (const p of months) {
    const base = by.get(`${+p.month.slice(0, 4) - 1}${p.month.slice(4)}`);
    if (!base || !p.mcx || !base.mcx) continue;
    const v = [per(base, 'nse'), per(base, 'mcx'), per(p, 'nse'), per(p, 'mcx')];
    if (v.some(x => x == null) || !(v[1] > 0) || !(v[0] + v[1] > 0)) continue;
    out.push({ month: p.month, base: base.month, ss: ccShiftFrom(...v) });
  }
  return out;
}

// NSE's options expiries on `und` (xo) and MCX's volume around them: for each expiry in `days`
// (sessions with both exchanges' figures), MCX's premium on the expiry day and the session before
// as a multiple of its median over up to `span` sessions either side (the two left out), NSE's
// premium those days as a share of that median, and the same multiple for `placebo` (an MCX
// commodity NSE barely trades), to tell a busy day for everything from one for `und` alone.
function ccExpiryEvents(days, und = 'crude', placebo = 'gold', span = 7) {
  const prem = (r, side, u) => ccVal(r[side], u, 'prem');
  const median = a => { const b = a.filter(x => x != null && x > 0).sort((x, y) => x - y); return b.length ? (b.length % 2 ? b[(b.length - 1) / 2] : (b[b.length / 2 - 1] + b[b.length / 2]) / 2) : null; };
  const out = [];
  days.forEach((r, i) => {
    if (!(r.xo || []).includes(und) || i < 1 || !ccPremOk(r) || !ccPremOk(days[i - 1])) return;
    const ctrl = days.slice(Math.max(0, i - 1 - span), i - 1).concat(days.slice(i + 1, i + 1 + span)).filter(ccPremOk);
    const base = median(ctrl.map(x => prem(x, 'mcx', und))), pb = median(ctrl.map(x => prem(x, 'mcx', placebo)));
    if (!base) return;
    const at = x => ({ mcx: prem(x, 'mcx', und) / base, nse: prem(x, 'nse', und) / base,
      placebo: pb ? prem(x, 'mcx', placebo) / pb : null });
    out.push({ date: r.date, before: at(days[i - 1]), expiry: at(r), ctrl: ctrl.length });
  });
  return out;
}

function ccPanelEmpty(msg) {
  return rxPanel({ title: 'Competition', body: `<div class="rx-empty"><b>${msg}</b></div>` });
}

function ccTableHTML(doc, w) {
  const n = w.rows.length || 1;
  const premRows = ccRowsFor(w.rows, 'prem'), nPrem = premRows.length;   // premium averages skip days MCX's premium is 0
  const cell = (m, side, k) => {
    const rows = m === 'prem' ? premRows : w.rows, cnt = m === 'prem' ? nPrem : n;
    const s = cnt ? ccSum(rows, side, k, m) : null;
    return s == null ? null : s / cnt;
  };
  const traded = (side, k) => (ccSum(w.rows, side, k, 'fut') || 0) + (ccSum(w.rows, side, k, 'onot') || 0) > 0;
  const head = escHtml(w.prevLabel || 'the window before');
  const unds = (doc.underlyings || []).filter(u => traded('nse', u.key) || traded('mcx', u.key));
  const row = k => {
    // An underlying MCX has no contract on (Brent) has no share to show
    const u = unds.find(x => x.key === k), nseOnly = !!u && !u.mcx.length && !!u.nse.length;
    const sh = m => (nseOnly ? null : ccShare(w.rows, k, m));
    const fs = sh('fut'), ps = sh('prem'), os = sh('onot');
    return `<tr${k === 'all' ? ' class="rx-sub"' : ''}>
      <td class="rx-l">${escHtml(ccLabel(doc, k))}${nseOnly ? ` ${rxChip('NSE only')}` : ''}</td>
      <td>${ccCr(cell('prem', 'nse', k))}</td><td>${ccCr(cell('prem', 'mcx', k))}</td>
      <td class="rx-hl">${ccPct(ps)}</td>${ccPp(ps, w.prev.length && ps != null ? ccShare(w.prev, k, 'prem') : null)}
      <td>${ccPct(os)}</td>
      <td class="cc-div">${ccCr(cell('fut', 'nse', k))}</td><td>${ccCr(cell('fut', 'mcx', k))}</td>
      <td class="rx-hl">${ccPct(fs)}</td>${ccPp(fs, w.prev.length && fs != null ? ccShare(w.prev, k, 'fut') : null)}
    </tr>`;
  };
  // Commodities NSE did not trade in the window share one row: MCX's figures added up, no share to read
  const mcxOnly = unds.filter(u => !traded('nse', u.key)).map(u => u.key);
  const add = m => mcxOnly.reduce((a, k) => { const v = cell(m, 'mcx', k); return a == null || v == null ? null : a + v; }, 0);
  const names = mcxOnly.map(k => ccLabel(doc, k)).join(', ');
  const rest = mcxOnly.length ? `<tr class="cc-rest">
      <td class="rx-l"><span class="cc-rest-n">${escHtml(names)}</span>${rxChip('MCX only')}</td>
      <td>—</td><td>${ccCr(add('prem'))}</td><td class="rx-hl">—</td><td>—</td><td>—</td>
      <td class="cc-div">—</td><td>${ccCr(add('fut'))}</td><td class="rx-hl">—</td><td>—</td></tr>` : '';
  const th = `<th scope="col">NSE</th><th scope="col">MCX</th><th scope="col" class="rx-hl">NSE share</th><th scope="col" title="Change in NSE's share against ${head}, in percentage points">Change</th>`;
  return `<div class="rx-scroll"><table class="rx-table cc-t">
    <thead>
      <tr><th scope="col" class="rx-l" rowspan="2">Commodity</th>
        <th scope="colgroup" colspan="5" class="rx-c">Options, premium ₹ Cr a day</th>
        <th scope="colgroup" colspan="4" class="rx-c cc-div">Futures, notional ₹ Cr a day</th></tr>
      <tr>${th}<th scope="col" title="NSE's share of options notional, (strike + premium) × quantity">Share of notional</th>${th.replace('<th scope="col">', '<th scope="col" class="cc-div">')}</tr>
    </thead>
    <tbody>${['all'].concat(unds.map(u => u.key).filter(k => !mcxOnly.includes(k))).map(row).join('')}${rest}</tbody>
  </table></div>`;
}

async function buildMcxCompetition() {
  const el = document.getElementById('competitionContent');
  if (!el) return;
  const seq = ++ccBuildSeq;
  if (!CC_DATA.doc) el.innerHTML = `<div class="rx">${ccPanelEmpty('Loading NSE and MCX commodity data…')}</div>`;
  try {
    await ccLoad();
  } catch (err) {
    console.error('Commodity competition data failed to load:', err);
    if (seq === ccBuildSeq) el.innerHTML = `<div class="rx">${ccPanelEmpty('Couldn\'t load the commodity data. Try again in a moment.')}</div>`;
    return;
  }
  if (seq !== ccBuildSeq || currentExchange !== 'mcx') return;   // rebuilt or switched away while loading
  drawMexStrips();
  const doc = CC_DATA.doc;
  const days = ccDays(doc);
  if (!days.length) {
    el.innerHTML = `<div class="rx">${ccPanelEmpty('No days with both NSE\'s and MCX\'s commodity figures yet')}</div>`;
    return;
  }
  const latestAll = doc.daily[doc.daily.length - 1];
  const pending = latestAll && !latestAll.mcx ? latestAll.date : null;
  const unavailable = Object.keys(doc.unavailable || {});
  const checked = (doc.daily || []).filter(r => r.checks && r.checks.length);
  const fyRows = days.filter(r => ccFy(r.date) === ccFy(days[days.length - 1].date));
  const revFy = fyRows.reduce((a, r) => a + r.rev[0], 0), revFyEff = fyRows.reduce((a, r) => a + r.rev[1], 0);
  const premOut = days.filter(r => !ccPremOk(r)).map(r => rxDate(r.date));
  const premNote = premOut.length ? ` Options premium shares and averages leave out ${premOut.join(', ')}, when MCX's file gives every option a premium of 0.` : '';
  const cycles = ccCycles(doc.daily || [], days);
  const last = days[days.length - 1].date, monthOpen = mcoOpenDays(last, mcoPeriodEnd(last, 'm')) > 0;
  const windows = CC_WINDOWS.filter(([v]) => (v !== 'cyc' || cycles.some(c => c.done)) && (v !== 'run' || cycles.some(c => !c.done)));
  if (!windows.some(([v]) => v === CC_VIEW.win)) CC_VIEW.win = windows[0][0];
  const win = () => ccWindow(days, CC_VIEW.win, cycles);

  el.innerHTML = `<div class="rx">
    <div class="cc-win">${rxSeg('ccWin', windows, CC_VIEW.win, 'Window')}<span class="rx-meta" data-cc="winmeta"></span></div>
    ${rxPanel({ title: 'How much is NSE taking?', meta: '<span data-cc="ansmeta"></span>',
      body: `<div class="rx-pb"><p class="mco-read" data-cc="answer"></p><p class="cc-gap" data-cc="gap" hidden></p></div><div data-cc="kpis"></div>`,
      how: rxHow('How this is worked out', `<p>NSE share = NSE ÷ (NSE + MCX), in ₹, per underlying (contract sizes differ), over the window's sessions.</p>
        <p>An expiry cycle is every session after one NSE crude options expiry up to and including the next. NSE's options trade mostly on its expiry day and the session before, so a window with an expiry reads far higher than one without; each full cycle has one. A cycle, month, quarter or FY under way is compared with the same number of first sessions of the one before, and a month, quarter or FY with fewer than ${CC_MIN_SESSIONS} sessions waits.</p>
        <p>The overall share moves for two reasons: NSE gains or loses inside commodities, or the market's mix moves towards or away from the ones NSE trades. "At an unchanged mix" is the first part alone: each commodity's change in share, weighted by its average part of the market over the two windows.${premNote}</p>`) })}
    ${rxPanel({ title: 'NSE share over time', meta: '<span data-cc="daymeta"></span>',
      right: rxSeg('ccRange', CC_RANGES.map(([v, l]) => [v, l]), CC_VIEW.range, 'Range'),
      body: `<div class="rx-pb" style="padding-bottom:4px">
          <div class="cc-ctl">${rxSeg('ccUnd', CC_CHART_UNDS.map(k => [k, escHtml(ccLabel(doc, k))]), CC_VIEW.und, 'Commodity')}
          ${rxSeg('ccMetric', CC_METRICS, CC_VIEW.metric, 'Measure')}</div>
          <div class="cc-top-grid">
            <div><h3 class="cc-top-h">By expiry cycle</h3><div data-cc="cycleg"></div>${rxCanvas('chartCcCycles')}</div>
            <div><h3 class="cc-top-h">By session</h3>
              ${rxLegend([{ label: 'Each session', color: RX.grey, kind: 'dot' }, { label: 'Its expiry cycle', color: RX.model, kind: 'line' }])}
              ${rxCanvas('chartCcDaily')}</div>
          </div></div>`,
      how: rxHow('Reading these charts', `<p>A cycle is named by the NSE crude expiry that ends it; the one under way (lighter, dashed in the session chart) has not had its expiry yet, so it usually reads low. The darker part is NSE's trading on its own expiry day for a commodity and the session before.</p>
        <p>Since the December 2025 contract NSE's crude options expire around the 7th–10th of the month, about a week before MCX's (to November 2025 they expired on the 14th–17th, close to MCX's). The session chart's scale follows the cycle line: sessions above it are triangles on the top edge, with their share in the tooltip.
        ${(doc.notes || []).map(n => `${rxDate(n.date)}: ${escHtml(n.label)}.`).join(' ')}${premNote}</p>`) })}
    ${rxPanel({ title: 'By commodity', meta: '<span data-cc="tabmeta"></span>', body: '<div data-cc="table"></div>',
      foot: 'Averages a session. A gain in NSE\'s share is red, a loss green.',
      how: rxHow('How the table is worked out', `<p>"Change" is in percentage points against the window before. Commodities NSE did not trade in the window share the last row. `
        + 'MCX\'s indices and agri contracts count in "All commodities"; NSE lists neither. NSE\'s Brent crude has no MCX contract, so no share.' + premNote + '</p>') })}
    ${rxPanel({ title: 'What it could cost MCX', meta: '<span data-cc="riskmeta"></span>',
      body: `<div class="rx-pb">
          <p class="cc-risk-read" data-cc="riskread"></p>
          <div data-cc="riskinputs"></div>
          <div data-cc="riskkpis"></div>
          <div class="cc-risk-in" data-cc="riskin">
            <span class="cc-risk-in-h">Assumed share of NSE's volume that would otherwise trade on MCX</span>
            <label>Ordinary days <input class="rx-in" type="number" min="0" max="100" step="5" inputmode="decimal" data-sub="ord" aria-label="Ordinary days, % that would trade on MCX"> %</label>
            <label>NSE expiry window <input class="rx-in" type="number" min="0" max="100" step="5" inputmode="decimal" data-sub="exp" aria-label="NSE expiry window, % that would trade on MCX"> %</label>
            <button type="button" class="cc-risk-reset" data-cc="riskreset">Reset</button>
          </div>
          <h3 class="cc-top-h cc-grow-h">By month <span class="rx-meta">% of MCX's revenue</span></h3>
          ${rxLegend([{ label: 'Ordinary days', color: RX.rev }, { label: 'NSE expiry day and the day before', color: rxAlpha(RX.rev, 0.35) },
            { label: 'Split not yet known', color: RX.light }, { label: 'Estimated loss', color: RX.ink, kind: 'line' }])}
          ${rxCanvas('chartCcRisk')}</div>`,
      foot: 'The bars are a ceiling: they assume every NSE trade would otherwise have been on MCX, at MCX\'s fees. The assumed shares are judgements, not data. MCX\'s revenue has kept growing, so a loss here is growth it did not get, not a fall.',
      how: rxHow('How the cost is worked out', `<p>Ceiling: NSE's commodity futures notional and options premium, priced each session at MCX's own rates (its reported futures revenue ÷ its futures notional, options revenue ÷ its options premium: about ₹210 and ₹4,180 per crore a side), against MCX's reported transaction revenue over the same sessions.</p>
        <p>The split: a commodity's NSE options premium on its NSE expiry day and the session before against every other session; futures count as ordinary days. The latest day counts as ordinary until the next session's file shows whether it was the day before an expiry. Estimated loss: the two parts at the assumed shares.</p>
        <p>A year: the loss a session × MCX's sessions, PAT margin, shares and base P/E from the Valuation Inputs; value is EPS × P/E, undiscounted. It is shown only for windows of ${CC_YEAR_SESSIONS} sessions or more with an NSE crude expiry. A month under way (outlined) is to date: with an expiry but only part of its sessions it overstates the share.</p>`) })}
    ${rxPanel({ title: 'Is the market moving, or is MCX losing share?', meta: '<span data-cc="growmeta"></span>',
      right: rxSeg('ccGrow', CC_GROW_MEASURES.map(([v, l]) => [v, l]), CC_VIEW.grow, 'Measure'),
      body: `<div class="rx-pb">
          <div data-cc="growkpis"></div>
          <h3 class="cc-top-h cc-grow-h">MCX against the same month a year earlier</h3>
          ${rxLegend([{ label: 'From the market\'s change', color: RX.model }, { label: 'From NSE\'s change in share (at most)', color: RX.neg },
            { label: 'MCX\'s change', color: RX.ink, kind: 'dot' }])}
          ${rxCanvas('chartCcGrow')}
        </div>`,
      how: rxHow('How the split is worked out', `<p>MCX = market × (1 − NSE share), so MCX's change splits into the market's change at the old share and the change in NSE's share at the new market size. The second part is the most NSE could have taken from MCX: it counts all of NSE's gain as MCX's loss, though some of NSE's volume is new trading. Per-session averages; a month under way is compared with the same number of first sessions a year earlier and waits until its ${CC_MIN_SESSIONS}th.</p>
        <p>Crude volatility moves both exchanges, and there is no way to see the market without NSE, so this shows the size of each effect, not the cause.</p>`) })}
    ${rxPanel({ title: 'Does NSE\'s expiry take trading from MCX?', meta: 'crude options, NSE\'s last 8 crude expiries',
      body: '<div data-cc="growexp"></div>',
      how: rxHow('How to read it', `<p>MCX's crude options premium on NSE's crude expiry day and the session before, as a multiple of its median over the 7 sessions either side; NSE's premium those days as a share of the same median; and MCX's gold options, which NSE barely trades, the same way, so a day quiet or busy for every commodity can be told from one for crude alone. MCX's crude low while gold is normal and NSE is high would mean trading moving to NSE; at or above 1× it is new trading.</p>`) })}
    ${rxPanel({ title: 'NSE commodity transaction charges (memo)',
      meta: `FY ${ccFy(last)} to date: ₹${fmtNum(revFy * 100, 1)} lakh at standard rates`,
      body: `<div class="rx-pb" style="padding-bottom:4px">${rxCanvas('chartCcRev')}</div>`,
      foot: 'Monthly totals. Not part of NSE\'s revenue anywhere else on the dashboard.',
      how: rxHow('Rates', `<p>Futures ₹10 per crore of traded value and options ₹100 per crore of premium, each side (NSE/FA/61380); electricity futures were free from 14 Jul to 31 Dec 2025 (NSE/FA/69100), so FY to date at the rules then in force is ₹${fmtNum(revFyEff * 100, 1)} lakh.</p>`) })}
    ${rxHow('Sources and method', `<p>NSE: the daily commodity bhavcopy (UDiFF), one row per contract; ${escHtml(doc.source?.premium || '')}. MCX: its bhavcopy per commodity (Supabase <code>mcx_commodity_daily</code>), notional and premium as published.</p>
      <p>Underlyings: ${(doc.underlyings || []).filter(u => u.nse.length || u.mcx.length).map(u => `<b>${escHtml(u.label)}</b> NSE ${escHtml(u.nse.join(', ') || '—')} · MCX ${escHtml(u.mcx.join(', ') || '—')}`).join('; ')}.</p>
      <p>${days.length} sessions with both exchanges' figures, from ${rxDate(days[0].date)}${pending ? `; ${rxDate(pending)} waits for MCX's per-commodity rows` : ''}.
      ${unavailable.length ? `${unavailable.length} MCX trading day(s) NSE has not posted a file for: ${unavailable.slice(-5).map(rxDate).join(', ')}${unavailable.length > 5 ? ' …' : ''}.` : ''}
      ${checked.length ? `${checked.length} day(s) with a data note, e.g. ${rxDate(checked[checked.length - 1].date)}: ${escHtml(checked[checked.length - 1].checks[0])}.` : ''}</p>`)}
  </div>`;
  const root = el.firstElementChild;
  const q = s => root.querySelector(`[data-cc="${s}"]`);

  const against = w => `${w.label} · ${w.rows.length} session${w.rows.length === 1 ? '' : 's'}${w.prevLabel ? ` · against ${w.prevLabel}` : ''}`;
  const drawTable = () => {
    const w = win();
    q('winmeta').textContent = against(w);
    q('tabmeta').textContent = w.label;
    q('table').innerHTML = ccTableHTML(doc, w);
  };

  const drawAnswer = () => {
    const w = win();
    q('ansmeta').textContent = `options premium, to ${rxDate(w.rows[w.rows.length - 1].date)}`;
    const sh = (rows, k) => (rows.length ? ccShare(rows, k, 'prem') : null);
    const all = sh(w.rows, 'all'), before = sh(w.prev, 'all');
    const unds = ['crude', 'natgas'].map(k => ({ label: ccLabel(doc, k), s: sh(w.rows, k), p: sh(w.prev, k), gap: ccExpiryGap(w, ew, k) }));
    const drv = w.prev.length ? ccShareDrivers(w.prev, w.rows, 'prem') : null;
    const premRows = ccRowsFor(w.rows, 'prem');
    const nse = premRows.length ? ccSum(premRows, 'nse', 'all', 'prem') : null;
    q('answer').innerHTML = ccAnswerHTML({ w, all, before, unds, drv, expPart: nse > 0 && w.rows.length > 1 ? ccExpirySum(w.rows, ew, 'all', 'prem') / nse : null });
    const gaps = unds.filter(u => u.gap);
    q('gap').hidden = !gaps.length;
    q('gap').textContent = gaps.length ? `Not like for like: ${mcoJoin(gaps.map(u => `${u.label.toLowerCase()} has ${u.gap.now || 'no'} NSE expiry-day session${u.gap.now === 1 ? '' : 's'} here against ${u.gap.before || 'none'} before`))}.` : '';
    const kpi = (label, s, p) => rxKpi(label, ccPctFine(s), s == null || p == null ? '' : `${ccMoveHTML(s - p)} from ${ccPctFine(p)}`);
    const t = ccRiskSum(w.rows, mcxByDate(), ew), loss = t.days ? ccRiskLoss(t, sub) : null;
    q('kpis').innerHTML = rxKpis([
      kpi('NSE share, all commodities', all, before),
      ...unds.map(u => kpi(u.label, u.s, u.p)),
      rxKpi('At an unchanged mix', drv ? ccMoveHTML(drv.own) : '—', drv ? `NSE's own change; the market's mix ${drv.mix < 0 ? 'took off' : 'added'} ${ccPpText(Math.abs(drv.mix) * 100).text.replace('+', '')}` : ''),
      rxKpi('Estimated loss to MCX', loss == null ? '—' : `₹${ccCr(loss / t.days)} Cr <small>a day</small>`,
        loss == null ? '' : `${ccPct(t.mcx > 0 ? loss / t.mcx : null)} of its revenue, at the assumed shares below`, { accent: true }),
    ], 'NSE share of commodity options premium');
  };

  // The range the two share charts cover: its first date, or null for everything
  const rangeStart = () => {
    const months = CC_RANGES.find(r => r[0] === CC_VIEW.range)[2];
    if (!months) return null;
    const d = new Date(last + 'T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
  };
  const shortDate = iso => rxDate(iso).replace(/ 20(\d\d)$/, ' $1');

  const drawCycles = () => {
    const und = CC_VIEW.und, metric = CC_VIEW.metric, start = rangeStart();
    const shown = cycles.filter(c => !start || c.rows[c.rows.length - 1].date >= start);
    const tot = c => { const r = ccRowsFor(c.rows, metric); return (ccSum(r, 'nse', und, metric) || 0) + (ccSum(r, 'mcx', und, metric) || 0); };
    const whole = shown.map(c => { const s = ccShare(c.rows, und, metric); return s == null ? null : s * 100; });
    const split = metric !== 'fut';   // futures have no options expiry day
    const exp = shown.map((c, i) => (whole[i] == null ? null : split ? ccExpirySum(c.rows, ew, und, metric) / tot(c) * 100 : 0));
    const open = shown.map(c => !c.done);
    const bars = (label, data, color) => ({ label, data, stack: 's', borderColor: color,
      backgroundColor: open.map(o => (o ? rxAlpha(color, 0.4) : color)), borderWidth: open.map(o => (o ? 1.5 : 0)) });
    q('cycleg').innerHTML = rxLegend(split ? [{ label: 'NSE expiry day and the session before', color: RX.model }, { label: 'Other sessions', color: RX.below }]
      : [{ label: 'NSE share', color: RX.model }]);
    rxChart('ccCycles', 'chartCcCycles', 260, {
      type: 'bar',
      data: { labels: shown.map(c => (c.done ? shortDate(c.expiry) : 'Now')), datasets: split
        ? [bars('On expiry days', exp, RX.model), bars('Other sessions', whole.map((v, i) => (v == null ? null : v - exp[i])), RX.below)]
        : [bars('NSE share', whole, RX.model)] },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: { callbacks: {
          title: items => { const c = shown[items[0].dataIndex]; return `${ccSpan(c.rows)}${c.done ? '' : ', under way'}`; },
          label: ctx => (split ? ` ${ctx.dataset.label}: ${ccPct(ctx.raw / 100)}` : ` NSE share: ${ccPct(ctx.raw / 100)}`),
          footer: items => {
            const i = items[0].dataIndex, rows = ccRowsFor(shown[i].rows, metric), n = rows.length;
            return [`NSE share ${ccPct(whole[i] == null ? null : whole[i] / 100)} · ${n} sessions`,
              `NSE ₹${ccCr(ccSum(rows, 'nse', und, metric) / n)} Cr a day · MCX ₹${ccCr(ccSum(rows, 'mcx', und, metric) / n)} Cr a day`];
          } } } },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 9, maxRotation: 0, autoSkip: true } },
          y: { stacked: true, min: 0, title: { display: true, text: 'NSE share, %' }, ticks: { callback: v => `${+v.toFixed(3)} %` } },
        },
      },
    });
  };

  const drawDaily = () => {
    const und = CC_VIEW.und, metric = CC_VIEW.metric, start = rangeStart();
    const shown = days.slice(start ? Math.max(0, days.findIndex(r => r.date >= start)) : 0);
    const dates = shown.map(r => r.date);
    const daily = shown.map(r => { const s = ccShare([r], und, metric); return s == null ? null : s * 100; });
    // Each session's cycle share: a step per cycle, dashed while the cycle is under way
    const cyc = new Map();
    cycles.forEach(c => { const s = ccShare(c.rows, und, metric); c.rows.forEach(r => cyc.set(r.date, { v: s == null ? null : s * 100, done: c.done })); });
    const line = dates.map(d => cyc.get(d)?.v ?? null);
    const running = i => cyc.has(dates[i]) && !cyc.get(dates[i]).done;
    // Scale to the cycle line (the figure to read), not to the expiry-day spikes: 3× its
    // peak, rounded up; sessions above that are drawn on the top edge
    const lineMax = Math.max(0, ...line.filter(v => v != null));
    const dayMax = Math.max(0, ...daily.filter(v => v != null));
    const cap = lineMax > 0 ? Math.min(100, ccNiceCeil(lineMax * 3)) : null;
    const over = cap == null ? [] : daily.map(v => v != null && v > cap);
    const nOver = over.filter(Boolean).length;
    const plotted = cap == null ? daily : daily.map(v => (v != null && v > cap ? cap : v));
    q('daymeta').textContent = `${ccLabel(doc, und)} · ${CC_METRIC_TEXT[metric]} · to ${rxDate(last)}`
      + (nOver ? ` · ${nOver} session${nOver === 1 ? '' : 's'} above ${ccPct(cap / 100)}, up to ${ccPct(dayMax / 100)}` : '');
    rxChart('ccDaily', 'chartCcDaily', 260, {
      type: 'line',
      data: { labels: dates.map(fmtChartDate), datasets: [
        { label: 'Session', data: plotted, showLine: false, clip: 6,
          pointStyle: ctx => (over[ctx.dataIndex] ? 'triangle' : 'circle'),
          pointRadius: ctx => (over[ctx.dataIndex] ? 4 : 2), pointHoverRadius: 5,
          pointBackgroundColor: RX.grey, pointBorderWidth: 0 },
        { label: 'Its expiry cycle', data: line, borderColor: RX.model, borderWidth: 2, pointRadius: 0, stepped: 'before',
          segment: { borderDash: ctx => (running(ctx.p1DataIndex) ? [4, 3] : undefined) } },
      ] },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: { callbacks: {
          title: items => rxDate(dates[items[0].dataIndex]),
          // the session's own share, not the capped height it is drawn at
          label: ctx => {
            const v = ctx.datasetIndex === 0 ? daily[ctx.dataIndex] : ctx.raw;
            return ` ${ctx.dataset.label}: ${v == null ? '—' : ccPct(v / 100)}${ctx.datasetIndex === 0 && over[ctx.dataIndex] ? ' (above the scale)' : ''}`;
          },
          footer: items => {
            const r = shown[items[0].dataIndex];
            if (metric === 'prem' && !ccPremOk(r)) return 'Left out: MCX\'s file gives every option a premium of 0';
            return `NSE ₹${ccCr(ccVal(r.nse, und, metric))} Cr · MCX ₹${ccCr(ccVal(r.mcx, und, metric))} Cr`;
          } } } },
        scales: {
          x: { grid: { display: false }, afterBuildTicks: ccMonthTicks(dates, 6), ticks: { maxTicksLimit: 6, maxRotation: 0, autoSkip: true } },
          y: { min: 0, ...(cap == null ? {} : { max: cap }), title: { display: true, text: 'NSE share, %' },
            ticks: { callback: v => `${+v.toFixed(3)} %` } },
        },
      },
    });
  };

  const ew = ccExpiryWindow(doc.daily || []);
  const mcxByDate = () => new Map((rawFor('mcx')?.daily || []).map(r => [r.date, r]));
  const subDefaults = { ...CC_SUB_DEFAULTS };
  let sub = ccSubs(subDefaults), val = null;   // val: MCX's valuation inputs, once loaded
  // MCX's options rate a side (₹ per crore of premium) against NSE's, over the window's sessions
  const nseOptRate = (doc.fee_rules || []).find(r => r.product === 'com_opt' && !r.effective_to)?.rate_per_cr_per_side;

  const drawRiskKpis = () => {
    const w = win();
    const byDate = mcxByDate();
    const t = ccRiskSum(w.rows, byDate, ew), tp = w.prev.length ? ccRiskSum(w.prev, byDate, ew) : null;
    if (!t.days) {
      q('riskkpis').innerHTML = '';
      q('riskread').textContent = byDate.size ? 'No session in this window with both exchanges\' figures and MCX\'s revenue' : 'Needs MCX\'s daily revenue, which has not loaded';
      return;
    }
    const n = t.days, frac = x => (t.mcx > 0 && x != null ? x / t.mcx : null);
    const loss = ccRiskLoss(t, sub);
    const vsPrev = (cur, prev) => {
      if (cur == null || prev == null || !w.prevLabel) return '';
      const d = (cur - prev) * 100;
      return ` · ${ccPpText(d).text} on the window before`;
    };
    const pPrev = tp && tp.days && tp.mcx > 0 ? tp.ceil / tp.mcx : null;
    const lossPrev = tp && tp.days && tp.mcx > 0 ? ccRiskLoss(tp, sub) : null;
    const splitNote = t.unknown ? `Split known once ${t.unknown} session${t.unknown === 1 ? '' : 's'} are re-read with NSE's options expiries` : '';
    const row1 = [
      rxKpi('NSE volume at MCX\'s fees (ceiling)', `₹${ccCr(t.ceil / n)} Cr <small>a day</small>`,
        `${ccPct(frac(t.ceil))} of MCX's ₹${ccCr(t.mcx / n)} Cr${vsPrev(frac(t.ceil), pPrev)}`),
      rxKpi('Ordinary days', t.ord == null ? '—' : `₹${ccCr(t.ord / n)} Cr <small>a day</small>`,
        t.ord == null ? splitNote : `${ccPct(frac(t.ord))} of MCX's revenue · futures and options`),
      rxKpi('NSE expiry window', t.exp == null ? '—' : `₹${ccCr(t.exp / n)} Cr <small>a day</small>`,
        t.exp == null ? splitNote : `${ccPct(frac(t.exp))} of MCX's revenue · expiry day and the day before`),
      rxKpi('Estimated loss', loss == null ? '—' : `₹${ccCr(loss / n)} Cr <small>a day</small>`,
        loss == null ? splitNote : `${ccPct(frac(loss))} of MCX's revenue at ${sub.ord} % / ${sub.exp} %${vsPrev(frac(loss), lossPrev != null ? lossPrev / tp.mcx : null)}`,
        { accent: true }),
    ];
    let row2 = '';
    const whole = t.days >= CC_YEAR_SESSIONS && w.rows.some(r => (r.xo || []).includes('crude'));
    if (loss != null && val && !whole) row2 = '<p class="cc-gap">What a year of this would cost MCX is shown for windows that hold a full expiry cycle or more.</p>';
    if (loss != null && val && whole) {
      const shares = SHARES_OUTSTANDING_CR.mcx?.value;
      const y = ccRiskYear(loss / n, val.days, val.margin, shares, val.pe1);
      const totalRev = (t.mcx / n) * val.days;
      row2 = rxKpis([
        rxKpi('Estimated loss a year', `₹${fmtNum(y.rev, 0)} Cr`, `${val.days} sessions · ${ccPct(totalRev > 0 ? y.rev / totalRev : null)} of MCX's transaction revenue at this pace`),
        rxKpi('PAT a year', `₹${fmtNum(y.pat, 0)} Cr`, `at MCX's ${fmtNum(val.margin, 0)} % PAT margin`),
        rxKpi('EPS', y.eps == null ? '—' : `₹${fmtNum(y.eps, 2)}`, `${fmtNum(shares, 2)} Cr shares <span class="cc-chip">${sharesChip('mcx')}</span>`),
        rxKpi('Value a share', y.value == null ? '—' : `₹${fmtNum(y.value, 0)}`, `EPS × base P/E ${fmtNum(val.pe1, 0)}, undiscounted`),
      ], 'MCX\'s estimated loss a year');
    }
    q('riskkpis').innerHTML = rxKpis(row1, 'MCX revenue at risk from NSE') + row2;
    // The reading: what NSE earns, and what the same volume is worth at MCX's fees
    const mcxSide = t.mcxPrem > 0 ? t.mcxOpt / t.mcxPrem * 1e7 / 2 : null;   // ₹ per crore of premium, a side
    const nseRows = (rawFor('nse')?.daily_all || []).filter(r => w.rows.some(x => x.date === r.date));
    const nseRev = nseRows.length ? nseRows.reduce((a, r) => a + (r.total_rev || 0), 0) / nseRows.length : null;
    q('riskread').innerHTML = 'NSE earned '
      + `<b>₹${fmtNum(t.nse / n * 100, 2)} lakh</b> a day${nseRev ? ` (${ccPct(t.nse / n / nseRev)} of NSE's own revenue)` : ''}. `
      + `${mcxSide && nseOptRate ? `MCX charges about ₹${fmtNum(mcxSide, 0)} per crore of premium a side against NSE's ₹${fmtNum(nseOptRate, 0)} (${fmtNum(mcxSide / nseOptRate, 0)}×), so ` : ''}`
      + `at MCX's fees the same volume is <b>₹${ccCr(t.ceil / n)} Cr</b> a day, ${ccPct(frac(t.ceil))} of MCX's revenue.`;
  };

  const drawRisk = () => {
    drawRiskKpis();
    const months = ccRiskByMonth(days, rawFor('mcx')?.daily, ew);
    if (!months.length) {
      q('riskmeta').textContent = 'Needs MCX\'s daily revenue, which has not loaded';
      if (charts.ccRisk) { charts.ccRisk.destroy(); delete charts.ccRisk; }
      return;
    }
    q('riskmeta').textContent = win().label;
    const nM = months.length, lastI = nM - 1;
    const pct = (p, x) => (p.mcx > 0 && x != null ? (x / p.mcx) * 100 : null);
    const outline = color => ({ borderColor: color, borderWidth: months.map((_, i) => (monthOpen && i === lastI ? 1.5 : 0)) });
    rxFixHeight(rxChart('ccRisk', 'chartCcRisk', 240, {
      type: 'bar',
      data: { labels: months.map(p => ccMonthLabel(p.month)), datasets: [
        { label: 'Ordinary days', data: months.map(p => pct(p, p.ord)), stack: 'r',
          backgroundColor: months.map((_, i) => (monthOpen && i === lastI ? rxAlpha(RX.rev, 0.55) : RX.rev)), ...outline(RX.rev) },
        { label: 'NSE expiry window', data: months.map(p => pct(p, p.exp)), stack: 'r',
          backgroundColor: rxAlpha(RX.rev, 0.35), ...outline(RX.rev) },
        { label: 'Split not yet known', data: months.map(p => (p.ord == null ? pct(p, p.ceil) : null)), stack: 'r',
          backgroundColor: RX.light, ...outline(RX.grey) },
        { type: 'line', label: 'Estimated loss', data: months.map(p => pct(p, ccRiskLoss(p, sub))), stack: 'loss',
          borderColor: RX.ink, backgroundColor: RX.ink, borderWidth: 2, pointRadius: 2, tension: 0, spanGaps: false, order: -1 },
      ] },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: { filter: item => item.raw != null, callbacks: {
          title: items => ccMonthTitle(months, items[0].dataIndex, monthOpen),
          label: ctx => {
            const p = months[ctx.dataIndex];
            const amt = [p.ord, p.exp, p.ceil, ccRiskLoss(p, sub)][ctx.datasetIndex];
            return ` ${ctx.dataset.label}: ${ccPct(ctx.raw / 100)} of MCX's revenue (₹${ccCr(amt / p.days)} Cr a day)`;
          },
          footer: items => {
            const p = months[items[0].dataIndex];
            return [`Ceiling: ₹${ccCr(p.ceil / p.days)} Cr a day, ${ccPct(p.mcx > 0 ? p.ceil / p.mcx : null)}`,
              `MCX's revenue ₹${ccCr(p.mcx / p.days)} Cr a day · NSE's own charges ₹${ccCr(p.nse / p.days)} Cr · ${p.days} sessions`];
          } } } },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 12, maxRotation: 0, autoSkip: true } },
          y: { stacked: true, min: 0, title: { display: true, text: '% of MCX\'s revenue' }, ticks: { callback: v => `${v} %` } },
        },
      },
    }));
  };

  // Assumption inputs: shown values, edited state, and redraw on change
  const showSubs = () => root.querySelectorAll('[data-sub]').forEach(inp => {
    const k = inp.dataset.sub;
    if (document.activeElement !== inp) inp.value = sub[k];
    inp.classList.toggle('is-edited', sub[k] !== subDefaults[k]);
  });
  root.querySelectorAll('[data-sub]').forEach(inp => inp.addEventListener('input', () => {
    const x = parseFloat(inp.value);
    if (!(x >= 0 && x <= 100)) return;
    sub = { ...sub, [inp.dataset.sub]: x };
    ccSubsSave(sub, subDefaults);
    showSubs();
    drawRisk();
    drawAnswer();
  }));
  q('riskreset').addEventListener('click', () => { sub = { ...subDefaults }; ccSubsSave(sub, subDefaults); showSubs(); drawRisk(); drawAnswer(); });
  showSubs();
  // MCX's valuation inputs (sessions, PAT margin, base P/E: as saved for everyone, with this
  // browser's edits) and the file's substitution defaults; the year's figures appear once they load
  loadValuationDefaults().then(defaults => {
    if (!defaults || defaults.error || seq !== ccBuildSeq) return;
    for (const k of ['ord', 'exp']) if (defaults.comp && defaults.comp[k] != null) subDefaults[k] = defaults.comp[k];
    sub = ccSubs(subDefaults);
    val = valuationInputsFor(defaults, readValuationOverrides(), 'mcx').v;
    q('riskinputs').innerHTML = valuationSharedNotes(defaults, 'mcx');
    showSubs();
    drawRisk();
    drawAnswer();
  }).catch(() => { /* no year figures */ });

  const drawRev = () => {
    const months = (doc.monthly || []).filter(p => p.days > 0);
    rxFixHeight(rxChart('ccRev', 'chartCcRev', 160, {
      type: 'bar',
      data: { labels: months.map(p => ccMonthLabel(p.month)), datasets: [
        { label: 'At standard rates', data: months.map(p => p.rev[0] * 100), ...ccToDateBars(RX.rev, months.length, monthOpen) },
      ] },
      options: {
        plugins: { tooltip: { callbacks: {
          title: items => ccMonthTitle(months, items[0].dataIndex, monthOpen),
          label: ctx => ` ₹${fmtNum(ctx.raw, 2)} lakh at standard rates`,
          footer: items => {
            const p = months[items[0].dataIndex];
            return `₹${fmtNum(p.rev[1] * 100, 2)} lakh at the rules then in force · ${p.days} sessions`;
          } } } },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 12, maxRotation: 0, autoSkip: true } },
          y: { min: 0, title: { display: true, text: '₹ lakh' }, ticks: { callback: v => fmtNum(v, 0) } },
        },
      },
    }));
  };

  const growPct = (x, base) => (x == null || !(base > 0) ? null : x / base);
  const growSign = f => (f == null || !isFinite(f) ? '—' : `${f >= 0 ? '+' : '−'}${fmtNum(Math.abs(f) * 100, 1)} %`);
  const drawGrowKpis = () => {
    const [, label, und, metric] = CC_GROW_MEASURES.find(m => m[0] === CC_VIEW.grow);
    const w = win();
    q('growmeta').textContent = `${label} · ${w.label}${w.prevLabel ? ` against ${w.prevLabel}` : ''}`;
    const ss = w.prev.length ? ccShiftShare(w.prev, w.rows, und, metric) : null;
    if (!ss) { q('growkpis').innerHTML = rxKpis([rxKpi('Market (NSE + MCX)', '—', 'Needs a window before this one')]); return; }
    const nseGain = ss.n1 - ss.n0, mktGain = ss.M1 - ss.M0;
    q('growkpis').innerHTML = rxKpis([
      rxKpi('Market (NSE + MCX)', `₹${ccCr(ss.M1)} Cr <small>a day</small>`, `${growSign(growPct(mktGain, ss.M0))} on the window before`),
      rxKpi('MCX', `₹${ccCr(ss.m1)} Cr <small>a day</small>`, `${growSign(growPct(ss.m1 - ss.m0, ss.m0))} · NSE share ${ccPct(ss.s0)} → ${ccPct(ss.s1)}`),
      rxKpi(ss.mkt < 0 ? 'From the market\'s fall' : 'From the market\'s growth', `${ss.mkt >= 0 ? '+' : '−'}₹${ccCr(Math.abs(ss.mkt))} Cr`, `${growSign(growPct(ss.mkt, ss.m0))} of MCX's level before`, { accent: true }),
      rxKpi(ss.shr <= 0 ? 'From share NSE gained (at most)' : 'From share NSE lost', `${ss.shr >= 0 ? '+' : '−'}₹${ccCr(Math.abs(ss.shr))} Cr`, `${growSign(growPct(ss.shr, ss.m0))} of MCX's level before`),
      rxKpi('NSE', `₹${ccCr(ss.n1)} Cr <small>a day</small>`, `${growSign(growPct(nseGain, ss.n0))}${mktGain > 0 && nseGain > 0 ? ` · ${ccPct(nseGain / mktGain)} of the market's growth` : ''}`),
    ], 'Market growth against share shift');
  };

  const drawGrow = () => {
    drawGrowKpis();
    const [, label, und, metric] = CC_GROW_MEASURES.find(m => m[0] === CC_VIEW.grow);
    const months = (doc.monthly || []).filter(p => p.days > 0);
    const yoy = ccShiftYoY(months, und, metric), ym = last.slice(0, 7);
    let baseN = 0;   // sessions of the year-earlier month a month under way is compared with
    if (monthOpen && yoy.length && yoy[yoy.length - 1].month === ym) {
      const y = yoy.pop(), rows = days.filter(r => r.date.startsWith(ym));
      const base = days.filter(r => r.date.startsWith(y.base)).slice(0, rows.length);
      const ss = rows.length >= CC_MIN_SESSIONS ? ccShiftShare(base, rows, und, metric) : null;
      if (ss) { yoy.push({ ...y, ss }); baseN = base.length; }
    }
    const n = yoy.length, lastI = n - 1, isToDate = baseN > 0;
    const fade = c => yoy.map((_, i) => (isToDate && i === lastI ? rxAlpha(c, 0.45) : c));
    rxFixHeight(rxChart('ccGrow', 'chartCcGrow', 240, {
      type: 'bar',
      data: { labels: yoy.map(y => ccMonthLabel(y.month)), datasets: [
        { label: 'From the market\'s change', data: yoy.map(y => y.ss.mkt / y.ss.m0 * 100), backgroundColor: fade(RX.model), stack: 's' },
        { label: 'From NSE\'s change in share', data: yoy.map(y => y.ss.shr / y.ss.m0 * 100), backgroundColor: fade(RX.neg), stack: 's' },
        { type: 'line', label: 'MCX\'s change', data: yoy.map(y => (y.ss.m1 / y.ss.m0 - 1) * 100), stack: 'net', showLine: false,
          pointRadius: 4, pointHoverRadius: 5, pointBackgroundColor: RX.ink, borderColor: RX.ink, order: -1 },
      ] },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: { callbacks: {
          title: items => `${ccMonthLabel(yoy[items[0].dataIndex].month)}${isToDate && items[0].dataIndex === lastI ? ' to date' : ''} against ${isToDate && items[0].dataIndex === lastI ? `the first ${baseN} sessions of ` : ''}${ccMonthLabel(yoy[items[0].dataIndex].base)}`,
          label: ctx => ` ${ctx.dataset.label}: ${growSign(ctx.raw / 100)}`,
          footer: items => {
            const y = yoy[items[0].dataIndex].ss;
            return [`Market ₹${ccCr(y.M0)} → ₹${ccCr(y.M1)} Cr a day (${growSign(y.M1 / y.M0 - 1)})`,
              `NSE share ${ccPct(y.s0)} → ${ccPct(y.s1)}`];
          } } } },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 12, maxRotation: 0, autoSkip: true } },
          y: { stacked: true, title: { display: true, text: `% of MCX's ${label.toLowerCase()} a year earlier` }, ticks: { callback: v => `${v} %` } },
        },
      },
    }));
  };

  // The expiry-day check (crude); needs xo, from parser 2
  const drawExpiry = () => {
    const ev = ccExpiryEvents(days).slice(-8);
    if (!ev.length) {
      q('growexp').innerHTML = '<p class="rx-foot">Shown once NSE\'s options expiry dates are in the data (the pipeline\'s re-read of past days).</p>';
      return;
    }
    const x = v => (v == null || !isFinite(v) ? '—' : `${fmtNum(v, 2)}×`);
    const cls = v => (v == null ? '' : v < 0.9 ? ' class="rx-dn"' : v > 1.1 ? ' class="rx-up"' : '');
    const med = k => { const a = ev.flatMap(e => [e.before[k], e.expiry[k]]).filter(v => v != null).sort((a2, b) => a2 - b); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null; };
    const row = e => `<tr><td class="rx-l">${rxDate(e.date)}</td>
      <td${cls(e.before.mcx)}>${x(e.before.mcx)}</td><td${cls(e.expiry.mcx)}>${x(e.expiry.mcx)}</td>
      <td>${ccPct(e.before.nse)}</td><td>${ccPct(e.expiry.nse)}</td>
      <td>${x(e.before.placebo)}</td><td>${x(e.expiry.placebo)}</td></tr>`;
    const e0 = ev[ev.length - 1], ran = k => `${x(e0.before[k])} the session before and ${x(e0.expiry[k])} on the day`;
    q('growexp').innerHTML = `<div class="rx-pb"><p class="mco-read"><b>Over NSE's last ${ev.length} crude expiries, MCX's crude options ran at a median ${x(med('mcx'))} of their nearby level.</b>
      At the latest, ${rxDate(e0.date)}, they ran at ${ran('mcx')}; MCX's gold ran at ${ran('placebo')}.</p></div>
    <div class="rx-scroll"><table class="rx-table cc-t">
      <thead><tr><th scope="col" class="rx-l" rowspan="2">NSE crude expiry</th>
        <th scope="colgroup" colspan="2" class="rx-c">MCX crude, × nearby</th><th scope="colgroup" colspan="2" class="rx-c">NSE crude, % of MCX's nearby</th><th scope="colgroup" colspan="2" class="rx-c">MCX gold, × nearby</th></tr>
        <tr><th scope="col">Day before</th><th scope="col">Expiry day</th><th scope="col">Day before</th><th scope="col">Expiry day</th><th scope="col">Day before</th><th scope="col">Expiry day</th></tr></thead>
      <tbody>${ev.map(row).join('')}
        <tr class="rx-sub"><td class="rx-l">Median, both days</td><td colspan="2">${x(med('mcx'))}</td><td colspan="2">${ccPct(med('nse'))}</td><td colspan="2">${x(med('placebo'))}</td></tr></tbody>
    </table></div>`;
  };

  const drawCharts = () => { drawCycles(); drawDaily(); drawRisk(); drawGrow(); drawExpiry(); drawRev(); };
  const drawShares = () => { drawCycles(); drawDaily(); };
  drawTable();
  drawAnswer();
  drawCharts();
  rxOnSeg(root, 'ccWin', v => { CC_VIEW.win = v; drawTable(); drawAnswer(); drawRiskKpis(); drawGrowKpis(); q('riskmeta').textContent = win().label; });
  rxOnSeg(root, 'ccUnd', v => { CC_VIEW.und = v; drawShares(); });
  rxOnSeg(root, 'ccMetric', v => { CC_VIEW.metric = v; drawShares(); });
  rxOnSeg(root, 'ccRange', v => { CC_VIEW.range = v; drawShares(); });
  rxOnSeg(root, 'ccGrow', v => { CC_VIEW.grow = v; drawGrow(); });
  RX_TAB_REFRESH.competition = drawCharts;
}

// Under NSE's Revenue Summary: NSE's commodity charges this quarter, as a memo line kept out
// of every NSE total (NSE's revenue files hold equity F&O and cash only)
async function buildNseCommodityMemo() {
  const el = document.getElementById('nseCommodityMemo');
  if (!el) return;
  el.hidden = true;
  el.dataset.short = '';
  if (currentExchange !== 'nse') return;
  try {
    await ccLoad();
  } catch (err) {
    console.error('NSE commodity memo failed to load:', err);
    return;
  }
  if (currentExchange !== 'nse') return;
  const doc = CC_DATA.doc;
  const rows = (doc.daily || []).filter(r => !r.session);
  if (!rows.length) return;
  const last = rows[rows.length - 1].date, qk = ccQuarter(last);
  const q = rows.filter(r => ccQuarter(r.date) === qk);
  const rev = q.reduce((a, r) => a + r.rev[0], 0);
  el.textContent = `Memo, not in these totals: NSE's commodity derivatives transaction charges, ${ccQuarterLabel(qk)} to ${rxDate(last)}: `
    + `₹${fmtNum(rev * 100, 1)} lakh over ${q.length} session${q.length === 1 ? '' : 's'} (₹${fmtNum(rev * 100 / q.length, 2)} lakh a session), at standard rates. `
    + 'NSE\'s share of commodity volume against MCX is on the MCX view\'s Competition tab.';
  el.hidden = false;
  // The same figure in the short notes (renderRevNotes)
  el.dataset.short = `: ₹${fmtNum(rev * 100, 1)} lakh in ${ccQuarterLabel(qk)}`;
  const short = document.getElementById('nseCommodityMemoShort');
  if (short) short.textContent = el.dataset.short;
}
