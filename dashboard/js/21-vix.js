// dashboard/js/21-vix.js — India VIX panel on the VIX tab (Exchanges mode).
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// VIX → ADR SENSITIVITY and WEEK-ON-WEEK VIX — NSE, BSE, MCX and Total on
// total revenue (NSE/BSE at standard rates, MCX source values), whatever the exchange switcher shows.
// Elasticity β per exchange, by OLS on daily rows since VIX_FIT_FROM:
//   ln(rev_t / MA45_{t-1}) = a + weekday dummies [+ expiry-day + pre-expiry-day
//                            dummies, NSE and BSE] + β · ln(VIX_t / VIXMA45_{t-1})
// MA45 is the mean revenue of the previous 45 sessions, VIXMA45 the mean VIX of
// those of them that have one. The expiry and pre-expiry dummies (expiryDateSet /
// preExpiryDateSet, 10-revenue-summary.js) absorb expiry-day concentration,
// which the weekday dummies cannot across the 1 Sep 2025 expiry-weekday switch;
// MCX has no expiry rule, so weekday dummies only. VIX is NSE's
// daily_all[].vix, joined by date for BSE and MCX (MCX days with no NSE
// session are left out). MCX modelled rows are dropped.
// Projection: ADR(V) = ADR45 × (V / VIX45)^β, ADR45 being each exchange's mean
// revenue over its last 45 sessions and VIX45 NSE's mean VIX over its last 45.
// Fees: every panel on the tab that shows revenue prices all its sessions at the
// fees in force today (vixRowsAtFees), so a fee change is never read as a VIX or volume move.
// ========================

// First date a fit point may have; the sensitivity table's VIX levels; sessions
// in the revenue / VIX moving averages and in the base. (Comments stay above the
// consts: tests/helpers.js_source ends a const at its first ";\n".)
const VIX_FIT_FROM = '2025-02-01';
const VIX_LEVELS = [11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 25];
const VIX_MA = 45;

// Each exchange's daily rows with the sessions before its latest fee change in force today
// (the dashboard file's fee_pricing; IST date of `now`) re-priced from turnover at today's
// fees: { rowsByEx, fees: { ex: { from, changes, paid, adr } } }, paid and adr being the
// 45-session ADR as charged and at today's fees. An exchange without a change keeps its rows
// as they are and has no entry in fees. A product whose turnover is missing keeps its revenue.
function vixRowsAtFees(rowsByEx, now = Date.now(), pricingOf = null) {
  const today = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  const out = { rowsByEx: { ...rowsByEx }, fees: {} };
  Object.keys(rowsByEx).forEach(ex => {
    const rows = rowsByEx[ex], fp = pricingOf ? pricingOf(ex) : rawFor(ex)?.fee_pricing, fields = FEE_FWD_FIELDS[ex];
    const changes = ((fp && fp.before && fp.changes) || []).filter(c => c.effective_from <= today)
      .sort((a, b) => (a.effective_from < b.effective_from ? -1 : a.effective_from > b.effective_from ? 1 : 0));
    if (!rows || !fields || !changes.length) return;
    const from = changes[changes.length - 1].effective_from;
    const rate = { ...fp.before };
    changes.forEach(c => { rate[c.product] = c.to_rate; });
    const priced = rows.map(r => {
      if (!r || r.date >= from) return r;
      const rev = k => {
        const turn = fields.filter(([f, p]) => p === k && Number.isFinite(r[f]));
        return turn.length ? turn.reduce((s, [f]) => s + r[f], 0) * rate[k] * 2e-7 : Number(r[`${k}_rev`]) || 0;
      };
      const fut = rev('fut'), opt = rev('opt'), cash = rev('cash');
      return { ...r, fut_rev: fut, opt_rev: opt, fo_rev: fut + opt, cash_rev: cash, total_rev: fut + opt + cash };
    });
    out.rowsByEx[ex] = priced;
    out.fees[ex] = { from, changes, paid: vixBase(rows), adr: vixBase(priced) };
  });
  return out;
}

// "BSE's sessions before 1 Jan 2027 are re-priced at its fees from that day (…)." for the
// exchanges of exs with a fee change ('' without one); short leaves the rates out
function vixFeeNote(fees, exs, short = false) {
  return exs.filter(ex => fees && fees[ex]).map(ex => {
    const f = fees[ex];
    return ` ${ex.toUpperCase()}'s sessions before ${fmtLongDate(f.from)} are re-priced at its fees from that day${short ? '' : ` (${feeChangeText(f.changes)})`}.`;
  }).join('');
}

// { date: vix } over NSE rows with a VIX (> 0; the pipeline stores 0 until it is fetched).
function vixByDate(nseRows) {
  const out = {};
  (nseRows || []).forEach(r => { if (r && r.vix > 0) out[r.date] = r.vix; });
  return out;
}

// Fit points [{ date, y, x, dow, exp, pre }] from one exchange's daily_all (date
// order). Modelled rows are dropped first. A point needs a date ≥ `from`, a full
// 45-row window before it, VIX on its own date and revenue > 0. y uses the
// window's mean revenue, x the mean VIX of the window rows that have one (MCX
// trades some NSE holidays, which have none). dow is 0–4 for Mon–Fri; a weekend
// session takes Friday's dummy. exp / pre are 1 on the exchange's expiry and
// pre-expiry sessions (always 0 without an `exchange` with expiry rules).
function vixFitSample(rows, vixMap, from = VIX_FIT_FROM, exchange = null) {
  const days = (rows || []).filter(r => r && !r.modelled);
  const hasExpiry = !!exchange && EXPIRY_RULES.some(r => r.exchange === exchange);
  const expSet = hasExpiry ? expiryDateSet(rows, exchange) : null;
  const preSet = hasExpiry ? preExpiryDateSet(rows, exchange) : null;
  const out = [];
  days.forEach((r, i) => {
    const v = vixMap[r.date];
    if (i < VIX_MA || r.date < from || !(v > 0) || !(r.total_rev > 0)) return;
    let revSum = 0, vixSum = 0, vixN = 0;
    for (let j = i - VIX_MA; j < i; j++) {
      revSum += Number(days[j].total_rev) || 0;
      const w = vixMap[days[j].date];
      if (w > 0) { vixSum += w; vixN++; }
    }
    // VIX MA over the window rows that have VIX, not the last 45 VIX-bearing rows (accepted reading)
    const revMA = revSum / VIX_MA, vixMA = vixN ? vixSum / vixN : 0;
    if (!(revMA > 0) || !(vixMA > 0)) return;
    const wd = new Date(r.date + 'T00:00:00Z').getUTCDay();
    out.push({ date: r.date, y: Math.log(r.total_rev / revMA), x: Math.log(v / vixMA),
               dow: wd >= 1 && wd <= 5 ? wd - 1 : 4,
               exp: expSet && expSet.has(r.date) ? 1 : 0, pre: preSet && preSet.has(r.date) ? 1 : 0 });
  });
  return out;
}

// OLS coefficients for y ~ X (X carries its own intercept column): normal
// equations solved by Gaussian elimination with partial pivoting. null when
// X'X is singular (a pivot vanishes against the matrix's scale).
function vixOLS(X, y) {
  const k = X && X[0] ? X[0].length : 0;
  if (!k || X.length < k || y.length !== X.length) return null;
  const A = Array.from({ length: k }, () => new Array(k + 1).fill(0));
  X.forEach((row, i) => {
    for (let a = 0; a < k; a++) {
      for (let b = 0; b < k; b++) A[a][b] += row[a] * row[b];
      A[a][k] += row[a] * y[i];
    }
  });
  const scale = Math.max(1e-300, ...A.map((row, i) => Math.abs(row[i])));
  for (let c = 0; c < k; c++) {
    let p = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (!(Math.abs(A[p][c]) > 1e-12 * scale)) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = c + 1; r < k; r++) {
      const f = A[r][c] / A[c][c];
      for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j];
    }
  }
  const b = new Array(k).fill(0);
  for (let c = k - 1; c >= 0; c--) {
    let s = A[c][k];
    for (let j = c + 1; j < k; j++) s -= A[c][j] * b[j];
    b[c] = s / A[c][c];
  }
  return b;
}

// { beta, r2, r2Dow, r2Vix, n, dummies, bExpiry, bPre } of
// y ~ 1 + dummies(dow 1..4, exp, pre) + x; r2Dow is the R² of the dummies alone
// (weekday and expiry), so r2Vix is the VIX term's own contribution. A dummy
// that is all zero, or collinear with the ones before it (an expiry dummy that
// coincides with a weekday's over the sample), is left out; `dummies` names
// those kept, bExpiry / bPre are the expiry / pre-expiry coefficients (null when
// left out). null below 60 points or if singular.
function vixFit(sample) {
  const n = (sample || []).length;
  if (n < 60) return null;
  const y = sample.map(p => p.y);
  const cands = [1, 2, 3, 4].map(d => ({ name: `dow${d}`, col: p => (p.dow === d ? 1 : 0) }))
    .concat([{ name: 'exp', col: p => p.exp || 0 }, { name: 'pre', col: p => p.pre || 0 }]);
  let Xd = sample.map(() => [1]);
  const dummies = [];
  cands.forEach(c => {
    const v = sample.map(c.col);
    if (!v.some(Boolean)) return;
    const X = Xd.map((row, i) => [...row, v[i]]);
    if (!vixOLS(X, y)) return;
    Xd = X;
    dummies.push(c.name);
  });
  const Xf = sample.map((p, i) => [...Xd[i], p.x]);
  const bf = vixOLS(Xf, y), bd = vixOLS(Xd, y);
  if (!bf || !bd) return null;
  const coef = name => (dummies.includes(name) ? bf[1 + dummies.indexOf(name)] : null);
  const yMean = y.reduce((s, v) => s + v, 0) / n;
  const sst = y.reduce((s, v) => s + (v - yMean) ** 2, 0);
  const r2 = (X, b) => {
    if (!(sst > 0)) return 0;
    const ssr = X.reduce((s, row, i) => s + (y[i] - row.reduce((t, v, j) => t + v * b[j], 0)) ** 2, 0);
    return 1 - ssr / sst;
  };
  const r2Full = r2(Xf, bf), r2Dow = r2(Xd, bd);
  return { beta: bf[bf.length - 1], r2: r2Full, r2Dow, r2Vix: r2Full - r2Dow, n,
           dummies, bExpiry: coef('exp'), bPre: coef('pre') };
}

// ADR45: mean total_rev of the last n non-modelled rows (null without rows).
function vixBase(rows, n = VIX_MA) {
  const last = (rows || []).filter(r => r && !r.modelled).slice(-n);
  return last.length ? last.reduce((s, r) => s + (Number(r.total_rev) || 0), 0) / last.length : null;
}

// VIX45: mean of the last n positive vix in NSE's rows (null without any).
function vixMean(nseRows, n = VIX_MA) {
  const last = (nseRows || []).map(r => r && r.vix).filter(v => v > 0).slice(-n);
  return last.length ? last.reduce((s, v) => s + v, 0) / last.length : null;
}

// Sensitivity rows, sorted by vix: the VIX_LEVELS plus today's VIX ('today') and
// VIX45 ('base'). A level within 0.05 of today or of the base is folded into that
// row; when today and the base coincide, today wins. Each row is
// { vix, kind, pctVsBase, adr: {nse, bse, mcx}, total, totalPct, outside }, the
// percentages as fractions: pctVsBase vs VIX45, totalPct vs the summed ADR45 of
// the exchanges in Total. An exchange with a null beta (no fit) has adr null and
// stays out of Total. `outside`: the row's VIX ÷ VIX45 is outside range =
// {min, max}, the range of VIX ÷ VIXMA45 (exp x) over the fit sample, as the
// model is fitted on that ratio, not on VIX levels.
function vixSensitivityRows(perEx, vix45, todayVix, range) {
  if (!(vix45 > 0)) return [];
  const today = todayVix > 0 ? todayVix : null;
  const near = (a, b) => b != null && Math.abs(a - b) <= 0.05 + 1e-9;
  const points = VIX_LEVELS.filter(v => !near(v, today) && !near(v, vix45)).map(v => ({ vix: v, kind: 'level' }));
  if (today != null) points.push({ vix: today, kind: 'today' });
  if (!near(vix45, today)) points.push({ vix: vix45, kind: 'base' });
  points.sort((a, b) => a.vix - b.vix);
  const exs = ['nse', 'bse', 'mcx'];
  const inTotal = exs.filter(ex => perEx && perEx[ex] && Number.isFinite(perEx[ex].beta) && Number.isFinite(perEx[ex].adr));
  const baseTotal = inTotal.reduce((s, ex) => s + perEx[ex].adr, 0);
  const lo = range && Number.isFinite(range.min) ? range.min : -Infinity;
  const hi = range && Number.isFinite(range.max) ? range.max : Infinity;
  return points.map(p => {
    const ratio = p.vix / vix45;
    const adr = {};
    exs.forEach(ex => { adr[ex] = inTotal.includes(ex) ? perEx[ex].adr * Math.pow(ratio, perEx[ex].beta) : null; });
    const total = inTotal.length ? inTotal.reduce((s, ex) => s + adr[ex], 0) : null;
    return { vix: p.vix, kind: p.kind, pctVsBase: ratio - 1, adr, total,
             totalPct: total != null && baseTotal > 0 ? total / baseTotal - 1 : null,
             outside: ratio < lo - 1e-12 || ratio > hi + 1e-12 };
  });
}

// Week-on-week VIX: the last `weeks` Mon–Sun weeks (cpWeekStart) of NSE trading
// dates, newest first: { week, label, sessions, avgVix, closeVix (last session's
// VIX), chgPts, chgPct, totalAdr, totalPct, totalExcl, inProgress }. `totals` is
// a function week → { avg, excl, inProgress } | null (vixWeeklyAdrTotals: the
// week-on-week ADR panel's Total, the sum of the exchanges' per-session averages,
// with the exchanges that have no such week in excl, and inProgress when any of
// those exchanges' week is not complete), or null for none. Changes (fractions
// for %) are against the next-older week in the data, so the oldest row shown has
// them too unless no older week exists (one extra week is built for that, then
// dropped). inProgress marks the week of the latest NSE date while a weekday
// after that date in the week has not yet passed (the IST date of `now` is on or
// before it), so a week whose Friday is a holiday is complete once the Friday is
// over, not when the next week's data lands; and any week whose Total holds an
// exchange's week in progress (a BSE file a day behind NSE's, say), as the
// week-on-week ADR panel marks it. totalPct needs both weeks' Totals made of the
// same exchanges and neither week in progress (the VIX changes are kept).
function vixWeeklyRows(nseRows, totals, weeks = 8, now = Date.now()) {
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dm = iso => [Number(iso.slice(8, 10)), MON[Number(iso.slice(5, 7)) - 1]];
  const label = (a, b) => {
    const [d1, m1] = dm(a), [d2, m2] = dm(b);
    if (a === b) return `${d1} ${m1}`;
    return m1 === m2 ? `${d1}–${d2} ${m1}` : `${d1} ${m1} – ${d2} ${m2}`;
  };
  const mean = xs => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
  const days = (nseRows || []).filter(r => r && r.date).slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!days.length) return [];
  const byWeek = new Map();
  days.forEach(r => {
    const w = cpWeekStart(r.date);
    if (!byWeek.has(w)) byWeek.set(w, []);
    byWeek.get(w).push(r);
  });
  const latest = days[days.length - 1].date;
  const latestWeek = cpWeekStart(latest);
  const fri = new Date(latestWeek + 'T00:00:00Z');
  fri.setUTCDate(fri.getUTCDate() + 4);
  const latestFriday = fri.toISOString().slice(0, 10);
  const istToday = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  const stats = [...byWeek.keys()].sort().reverse().slice(0, weeks + 1).map(w => {
    const ds = byWeek.get(w);
    const vix = ds.map(r => r.vix).filter(v => v > 0);
    const t = totals ? totals(w) : null;
    const nseWip = w === latestWeek && latest < latestFriday && istToday <= latestFriday;
    return { week: w, label: label(ds[0].date, ds[ds.length - 1].date), sessions: ds.length,
             avgVix: mean(vix), closeVix: ds[ds.length - 1].vix > 0 ? ds[ds.length - 1].vix : null,
             totalAdr: t && Number.isFinite(t.avg) ? t.avg : null, totalExcl: (t && t.excl) || [],
             inProgress: nseWip || !!(t && t.inProgress) };
  });
  return stats.map((s, i) => {
    const o = stats[i + 1];
    const vixChg = o && s.avgVix != null && o.avgVix > 0;
    return { week: s.week, label: s.label, sessions: s.sessions, avgVix: s.avgVix, closeVix: s.closeVix,
             chgPts: vixChg ? s.avgVix - o.avgVix : null, chgPct: vixChg ? s.avgVix / o.avgVix - 1 : null,
             totalAdr: s.totalAdr, totalExcl: s.totalExcl,
             totalPct: o && s.totalAdr != null && o.totalAdr > 0 && s.totalExcl.join() === o.totalExcl.join()
               && !s.inProgress && !o.inProgress ? s.totalAdr / o.totalAdr - 1 : null,
             inProgress: s.inProgress };
  }).slice(0, weeks);
}

// ========================
// LIVE INDIA VIX TICKER — a card after the live NSE / BSE cards (renderLiveCards,
// 10-revenue-summary.js), read from the NSE poll file those cards already hold
// (LIVE_CARD_CACHE.nse.hourly.india_vix), so it adds no fetch.
// ========================

// What the ticker shows: { kind, last, change, pctChange, when, tradeDate, source, age }.
// From the poll's india_vix, as the live cards read their polls (liveStatus),
// keyed on the exchange's trade date (india_vix.trade_date, NSE's Capital Market
// trade date; files written before it existed fall back to the IST date of
// as_of): in market hours (Mon–Fri 09:15–16:00 IST) a read taken today whose
// trade date is today is 'live' when fresh and 'stale' when older than
// LIVE_STALE_MINUTES or flagged failed (stale_since); such a read taken before
// 09:15 IST while it is still before 09:15 (the poller starts at 08:55, in the
// pre-open) is 'preopen'; anything else, stale_since or not, is 'close' (the
// last reading of an earlier or finished session, so a failed Friday poll does
// not say "delayed" all weekend, and on a weekday NSE holiday, whose trade date
// is the previous session's, the poll's value is that session's close). `when`
// is the poll's as_of (UTC). Without a reading, or when NSE's daily rows hold a
// close for the reading's trade date (once it is a close) or a later one, it is
// the latest positive vix in nseRows: kind 'close', `when` its date, change
// against the close before it. pctChange is in percent (4.16 = 4.16 %), as the
// poller writes it. null when there is no VIX at all.
function vixTickerModel(liveVix, nseRows, now = Date.now()) {
  const daily = (nseRows || []).filter(r => r && r.vix > 0);
  const lastRow = daily.length ? daily[daily.length - 1] : null;
  const istDate = ms => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
  const t = liveVix ? Date.parse(liveVix.as_of) : NaN;
  const liveLast = liveVix ? Number(liveVix.last) : NaN;
  const ist = new Date(now + 330 * 60000);
  const wd = ist.getUTCDay(), mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const weekday = wd >= 1 && wd <= 5;
  const open = weekday && mins >= 555 && mins < 960;
  const age = isFinite(t) ? Math.round((now - t) / 60000) : null;
  const td = liveVix && /^\d{4}-\d{2}-\d{2}$/.test(liveVix.trade_date || '') ? liveVix.trade_date : null;
  const readDate = td || (isFinite(t) ? istDate(t) : null);
  const today = isFinite(t) && istDate(t) === istDate(now) && readDate === istDate(now);
  const fresh = liveVix && !liveVix.stale_since && age != null && age <= LIVE_STALE_MINUTES;
  const kind = open && today ? (fresh ? 'live' : 'stale') : weekday && today && mins < 555 ? 'preopen' : 'close';
  // Once the live reading's session is over, NSE's daily close for its trade date
  // (or a later one) is the official figure and wins over the last intraday poll
  const dailyWins = lastRow && isFinite(t) && (readDate < lastRow.date || (readDate === lastRow.date && kind === 'close'));
  if (liveLast > 0 && !dailyWins) {
    const num = v => (v == null || !isFinite(Number(v)) ? null : Number(v));
    return { kind, last: liveLast, change: num(liveVix.change), pctChange: num(liveVix.pct_change),
             when: liveVix.as_of || null, tradeDate: readDate, source: liveVix.source || null, age };
  }
  if (!lastRow) return null;
  const prev = daily.length > 1 ? daily[daily.length - 2].vix : null;
  return { kind: 'close', last: lastRow.vix, change: prev ? lastRow.vix - prev : null,
           pctChange: prev ? (lastRow.vix / prev - 1) * 100 : null, when: lastRow.date, tradeDate: lastRow.date,
           source: 'daily', age: null };
}

// "HH:MM" IST of a UTC timestamp, and its IST date
function vixIstParts(ts) {
  const ms = Date.parse(ts);
  if (!isFinite(ms)) return { date: null, time: '' };
  const s = new Date(ms + 330 * 60000).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16) };
}

function vixTickerHTML(m) {
  if (!m) return '';
  const name = '<span class="lvc-name">INDIA VIX</span>';
  const at = m.source === 'daily' ? { date: m.when, time: '' } : vixIstParts(m.when);
  const src = m.source === 'yfinance' ? ' (Yahoo Finance fallback)' : m.source === 'nse' ? ' (NSE)' : '';
  const pill = m.kind === 'live' ? `<span class="lvc-pill lvc-pill--live"><i></i>Live ${at.time}</span>`
    : m.kind === 'stale' ? `<span class="lvc-pill lvc-pill--stale" title="Last read ${escHtml(fmtTradeDate(at.date, true))} ${at.time} IST"><i></i>Delayed${m.age != null ? ` · ${m.age} min` : ''}</span>`
      : m.kind === 'preopen' ? `<span class="lvc-pill" title="Read in the pre-open, before trading starts at 09:15 IST"><i></i>Pre-open ${at.time}</span>`
      : `<span class="lvc-pill"><i></i>Last close · ${escHtml(fmtTradeDate(m.tradeDate || at.date, true))}</span>`;
  const up = m.change != null && m.change >= 0;
  const chg = m.change == null ? ''
    : `<span class="vix-chg ${up ? 'vix-chg--up' : 'vix-chg--dn'}">${up ? '▲' : '▼'}${fmtNum(Math.abs(m.change), 2)}${m.pctChange != null ? ` (${fmtNum(Math.abs(m.pctChange), 2)} %)` : ''}</span>`;
  const foot = m.source === 'daily' ? `daily close ${escHtml(fmtTradeDate(at.date))} · ${m.change != null ? 'vs the close before' : 'no earlier close'}`
    : `${m.kind === 'close' ? 'last read' : 'as of'} ${at.time} IST${src} · vs previous close`;
  return `<div class="lvc lvc--vix" id="vixTicker" title="India VIX: NSE's index of expected 30-day Nifty volatility. Read with the NSE live poll (about every 5 min); the VIX sensitivity table below uses it as today's VIX">
    <div class="lvc-top">${name}${pill}</div>
    <div class="lvc-nums"><span class="lvc-big">${fmtNum(m.last, 2)}</span>${chg}</div>
    <div class="lvc-foot"><span>${foot}</span></div>
  </div>`;
}

// The ticker's reading from the cached NSE poll file and NSE's daily rows
function vixTickerNow() {
  return vixTickerModel(LIVE_CARD_CACHE.nse?.hourly?.india_vix, rawFor('nse')?.daily_all);
}

// ========================
// VIX PANEL — the sensitivity and week-by-week VIX tables in #vixPanel on the VIX tab,
// side by side on a wide screen (until 10 Dec 2026 below the Revenue Summary sub-tabs).
// An exchange's own view leads with its figures (vixPanelModel's `focus`); NSE, BSE
// and MCX are loaded whatever the switcher shows (loadCrossExchangeRows: the shown
// exchange is DATA, the others come from the shared cache; the panel re-draws
// itself when those change, see CROSS_PANELS in 01-data.js).
// ========================
const VIX_EXCHANGES = ['nse', 'bse', 'mcx'];
// Weeks in the week-by-week table: a quarter, about as tall as the level table beside it
const VIX_WEEKS = 13;
let vixBuildSeq = 0;      // latest build; an older one still loading yields to it
let VIX_PANEL = null;     // { model, today } the panel was last drawn from (today: vixTodayKey)

// Fits, bases, the fit samples' range of VIX ÷ VIXMA45 (exp x, over every
// exchange's sample) and the weekly rows from each exchange's daily_all (null
// where an exchange is missing). `now` is for weeks in progress (vixWeeklyRows).
// `fees`: vixRowsAtFees' (rowsByEx is its rows), for the notes.
// `focus`: the exchange whose own view this is (null in a combined view): its
// columns lead the sensitivity table and the weekly rows carry its ADR, not the Total's.
function vixPanelModel(rowsByEx, now = Date.now(), focus = null, fees = null) {
  const nse = rowsByEx.nse || [];
  const vmap = vixByDate(nse);
  const perEx = {};
  let min = Infinity, max = -Infinity;
  VIX_EXCHANGES.forEach(ex => {
    const rows = rowsByEx[ex];
    if (!rows || !rows.length) { perEx[ex] = null; return; }
    const sample = vixFitSample(rows, vmap, VIX_FIT_FROM, ex);
    sample.forEach(p => { const v = Math.exp(p.x); if (v < min) min = v; if (v > max) max = v; });
    const fit = vixFit(sample);
    perEx[ex] = { adr: vixBase(rows), beta: fit ? fit.beta : null, fit, n: sample.length };
  });
  // Total ADR needs all three: with an exchange missing (its file failed to load)
  // it is left blank rather than shown understated under the "NSE + BSE + MCX"
  // label. A week's Total is the week-on-week ADR panel's (vixWeeklyAdrTotals,
  // 22-weekly-adr.js, which loads after this file and is called only at run time),
  // with that panel's per-exchange rule for weeks in progress.
  const missing = VIX_EXCHANGES.filter(ex => !perEx[ex]);
  const totals = (focus ? !perEx[focus] : missing.length) ? null
    : vixWeeklyAdrTotals(rowsByEx, weeklyAdrContext(nse, now), focus ? [focus] : VIX_EXCHANGES);
  return { perEx, vix45: vixMean(nse), range: min <= max ? { min, max } : null,
           weekly: vixWeeklyRows(nse, totals, VIX_WEEKS, now), missing, focus, fees,
           nseLast: nse.length ? nse[nse.length - 1].date : null };
}

// week → { avg, excl, inProgress } from the week-on-week ADR panel's maths
// (weeklyAdrWeeks, 22-weekly-adr.js, with that panel's ctx, weeklyAdrContext): the
// sum of each exchange's actual average per session that week, as that panel's
// Total, excl naming the exchanges with no such week, inProgress when any
// exchange's week in it is not complete; null when none has it.
function vixWeeklyAdrTotals(rowsByEx, ctx = null, exs = VIX_EXCHANGES) {
  const byWeek = {};
  exs.forEach(ex => { byWeek[ex] = new Map(weeklyAdrWeeks(rowsByEx[ex] || [], ex, ctx).map(w => [w.week, w])); });
  return week => {
    const have = exs.filter(ex => byWeek[ex].has(week));
    if (!have.length) return null;
    return { avg: have.reduce((s, ex) => s + byWeek[ex].get(week).avg, 0), excl: exs.filter(ex => !have.includes(ex)),
             inProgress: have.some(ex => !byWeek[ex].get(week).complete) };
  };
}

// What a 10 % higher VIX goes with for a fit: revenue's change as a fraction (1.1^β − 1)
function vixLift10(beta) {
  return Number.isFinite(beta) ? Math.pow(1.1, beta) - 1 : null;
}

// Below this much added R², VIX is called a weak guide to an exchange's revenue
const VIX_WEAK_R2 = 0.05;

function vixFitChip(ex, p) {
  const name = ex.toUpperCase();
  if (!p) return rxChip(`${name}: no data`, 'warn');
  if (!p.fit) return rxChip(`${name}: no fit (${p.n} days, needs 60)`, 'warn');
  const f = p.fit;
  const weak = f.r2Vix < VIX_WEAK_R2;
  return `<span class="vix-fit" title="${escHtml(`${name}: β ${fmtNum(f.beta, 2)} over ${f.n} days since ${rxDate(VIX_FIT_FROM)}; VIX explains ${fmtNum(f.r2Vix * 100, 0)} % of its daily swings`)}">${rxChip(`${name} ${rxSignedPct(vixLift10(f.beta))}${weak ? ' · weak link' : ''}`, weak ? '' : 'data')}</span>`;
}

// The sensitivity table's columns after VIX and "vs average", as [key, heading, class]:
// in an exchange's own view its ADR and % lead and are shaded, and the Total's % (the
// All view's figure) is left out
function vixSensCols(focus) {
  const name = ex => ex.toUpperCase();
  if (!focus) return [...VIX_EXCHANGES.map(ex => [ex, name(ex), '']), ['total', 'Total', 'rx-strong'], ['totalPct', 'Total %', '']];
  return [[focus, name(focus), 'rx-strong vix-foc'], ['pct', `${name(focus)} %`, 'vix-foc'],
    ...VIX_EXCHANGES.filter(ex => ex !== focus).map(ex => [ex, name(ex), '']), ['total', 'Total', '']];
}

// The sensitivity table's <tbody> rows ('' when NSE's rows hold no VIX)
function vixSensitivityBodyHTML(model, ticker) {
  const { perEx, vix45, range, focus } = model;
  const rows = vixSensitivityRows(perEx, vix45, ticker ? ticker.last : null, range);
  if (!rows.length) return '';
  const cr = v => (v == null || !isFinite(v) ? '—' : fmtNum(v, 2));
  const todayTag = !ticker ? '' : ticker.kind === 'close'
    ? `latest close${ticker.source === 'daily' ? ` · ${escHtml(fmtTradeDate(ticker.when))}` : ''}`
    : ticker.kind === 'preopen' ? 'pre-open' : 'today';
  const cell = (r, key) => (key === 'total' ? cr(r.total)
    : key === 'totalPct' ? (r.kind === 'base' ? '—' : rxSignedPct(r.totalPct))
      : key === 'pct' ? (r.kind === 'base' || r.adr[focus] == null ? '—' : rxSignedPct(r.adr[focus] / perEx[focus].adr - 1))
        : cr(r.adr[key]));
  const cols = vixSensCols(focus);
  return rows.map(r => {
    const cls = [r.kind === 'today' ? 'vix-today' : r.kind === 'base' ? 'vix-base' : '', r.outside ? 'vix-outside' : ''].filter(Boolean).join(' ');
    const label = r.kind === 'today' ? `${fmtNum(r.vix, 2)} <span class="vix-tag">${todayTag}</span>`
      : r.kind === 'base' ? `${fmtNum(r.vix, 2)} <span class="vix-tag">45-day average</span>` : fmtNum(r.vix, 0);
    return `<tr${cls ? ` class="${cls}"` : ''}${r.outside ? ' title="VIX ÷ VIX45 is outside the range of VIX ÷ its 45-session mean in the fit sample: the projection extrapolates"' : ''}>
      <td>${label}</td><td class="vix-pv">${r.kind === 'base' ? '—' : rxSignedPct(r.pctVsBase)}</td>
      ${cols.map(([key, , c]) => `<td${c ? ` class="${c}"` : ''}>${cell(r, key)}</td>`).join('')}</tr>`;
  }).join('');
}

function vixSensitivityHTML(model, ticker) {
  const body = vixSensitivityBodyHTML(model, ticker);
  if (!body) return '<div class="rx-empty"><b>No India VIX in NSE\'s daily data</b></div>';
  return `<div class="rx-scroll"><table class="rx-table vix-sens">
    <thead><tr><th scope="col">India VIX</th><th scope="col" class="vix-pv">vs 45-day avg</th>${vixSensCols(model.focus)
    .map(([, label, c]) => `<th scope="col"${c.includes('vix-foc') ? ' class="vix-foc"' : ''}>${label}</th>`).join('')}</tr></thead>
    <tbody>${body}</tbody></table></div>`;
}

// VIX's own changes stay in ink: a rising VIX is neither good nor bad by itself, so
// green and red are kept for revenue
function vixWeeklyHTML(weekly, focus = null) {
  if (!weekly.length) return '<div class="rx-empty"><b>No NSE sessions</b></div>';
  const v = x => (x == null ? '—' : fmtNum(x, 2));
  const pts = x => (x == null ? '—' : `${x >= 0 ? '+' : '−'}${fmtNum(Math.abs(x), 2)}`);
  const cls = x => (x == null ? '' : x >= 0 ? ' class="rx-up"' : ' class="rx-dn"');
  const body = weekly.map(w => `<tr${w.inProgress ? ' class="vix-wip"' : ''}>
      <td>${escHtml(w.label)}${w.inProgress ? ` ${rxChip('in progress')}` : ''}</td><td class="vix-nar">${w.sessions}</td>
      <td>${v(w.avgVix)}</td><td>${v(w.closeVix)}</td>
      <td class="vix-nar">${pts(w.chgPts)}</td><td>${rxSignedPct(w.chgPct)}</td>
      <td class="rx-strong">${v(w.totalAdr)}${w.totalAdr != null && w.totalExcl && w.totalExcl.length ? ` <span class="wadr-excl" title="No such week in ${w.totalExcl.map(e => e.toUpperCase()).join(' or ')}'s data: Total leaves it out, and its ADR WoW % is shown only against a Total of the same exchanges">excl. ${w.totalExcl.map(e => e.toUpperCase()).join(', ')}</span>` : ''}</td><td${cls(w.totalPct)}>${rxSignedPct(w.totalPct)}</td></tr>`).join('');
  return `<div class="rx-scroll"><table class="rx-table vix-weekly">
    <thead><tr><th scope="col">Week</th><th scope="col" class="vix-nar">Sessions</th><th scope="col">Avg VIX</th><th scope="col">Week-end VIX</th><th scope="col" class="vix-nar">Change, pts</th><th scope="col">Change, %</th><th scope="col">${focus ? focus.toUpperCase() : 'Total'} ADR</th><th scope="col">ADR change</th></tr></thead>
    <tbody>${body}</tbody></table></div>`;
}

function vixHowHTML(model) {
  const r = model.range;
  return rxHow('How this is worked out', `<ul>
    <li><b>Short term:</b> each row is the average daily revenue to expect over the next few weeks if India VIX holds at that level, scaled from the last 45 sessions: ADR(V) = ADR45 × (V ÷ VIX45)<sup>β</sup>. ADR45 is each exchange's mean daily revenue over its last 45 sessions; VIX45 is NSE's mean VIX over its last 45.</li>
    <li><b>Why VIX moves revenue:</b> options are billed on premium, and premiums rise with volatility, so a higher VIX lifts options revenue (and trading activity with it).</li>
    <li><b>MCX:</b> trades commodities, so India VIX (Nifty volatility) explains little of it: its β is small and its R² (VIX) near zero. Its own volatility indices are on the MCX view.</li>
    <li><b>The fits today:</b> ${VIX_EXCHANGES.map(ex => { const f = model.perEx[ex] && model.perEx[ex].fit; return f ? `${ex.toUpperCase()} β ${fmtNum(f.beta, 2)}, R² (VIX) ${fmtNum(f.r2Vix, 2)}, ${f.n} days` : `${ex.toUpperCase()} no fit`; }).join('; ')}. The chips say the same as the change in revenue that goes with a 10 % higher VIX (1.1<sup>β</sup> − 1); "weak link" marks an R² (VIX) under ${fmtNum(VIX_WEAK_R2, 2)}, where VIX says little about any one day.</li>
    <li><b>Fit:</b> per exchange by least squares on daily rows from ${rxDate(VIX_FIT_FROM)} (after SEBI's F&amp;O curbs): ln(revenue ÷ previous 45-session mean) on weekday dummies, for NSE and BSE also an expiry-day and a pre-expiry-day dummy (each exchange's weekly expiry, moved earlier for a holiday, and the session on the scheduled weekday before it; the expiry weekday changed on 1 Sep 2025, so weekday dummies alone cannot hold the expiry spike), and ln(VIX ÷ previous 45-session mean VIX). β is the elasticity; R² (VIX) is what the VIX term adds over those dummies alone. VIX is NSE's daily close, joined by date; BSE and MCX days with no NSE session are left out, and MCX's modelled rows (before 2 Sep 2024) are never used.</li>
    <li><b>Basis:</b> total revenue at standard rates for NSE and BSE; MCX as reported (fut + opt, source values, not re-priced), whatever the exchange switcher shows.${vixFeeNote(model.fees, VIX_EXCHANGES)}${Object.keys(model.fees || {}).length ? ' That covers the fit, the 45-session average and the weeks, so a fee change is not read as a VIX or volume move.' : ''}${r ? ` Grey rows extrapolate: the model is fitted on VIX ÷ its previous 45-session mean, which ran from ${fmtNum(r.min, 2)} to ${fmtNum(r.max, 2)} in the fit sample${model.vix45 > 0 ? ` (VIX ${fmtNum(r.min * model.vix45, 2)}–${fmtNum(r.max * model.vix45, 2)} against today's VIX45 of ${fmtNum(model.vix45, 2)})` : ''}, and a grey row's VIX ÷ VIX45 lies outside that range.` : ''}</li>
    <li><b>Week-on-week:</b> Mon–Sun weeks of NSE sessions, daily closes only (the live VIX is not mixed in). Week-end VIX is the VIX of the week's last session (blank while that day's VIX is not in yet); changes are against the week before. Total ADR is NSE + BSE + MCX on the same basis: the sum of each exchange's average revenue per session that week, ${Object.keys(model.fees || {}).length ? 'worked out as in the Revenue Summary\'s week-on-week average daily revenue panel, which shows revenue as charged' : 'the same Total as the week-on-week average daily revenue panel on the Revenue Summary'}. A week is in progress, as in that panel, until every exchange's week in its Total is complete; its ADR change is then left blank. In an exchange's own view the ADR is that exchange's alone.</li>
  </ul>`);
}

// The sensitivity panel's footnote (the only other part that depends on the ticker)
function vixSensitivityFoot(model, ticker) {
  const { perEx, focus } = model;
  const missing = VIX_EXCHANGES.filter(ex => !perEx[ex] || !perEx[ex].fit);
  const tickerNote = !ticker ? 'no India VIX reading, so no today row'
    : ticker.kind === 'close' ? `the latest close, ${fmtNum(ticker.last, 2)}`
      : `the ${ticker.kind === 'live' ? 'live' : ticker.kind === 'preopen' ? 'pre-open' : 'last (delayed)'} reading, ${fmtNum(ticker.last, 2)}`;
  return `Highlighted: ${tickerNote}. ${focus ? focus.toUpperCase() : 'Total'} % is against ${focus ? 'its' : 'the summed'} 45-session ADR. Grey: beyond the range the model was fitted on${missing.length ? `. ${missing.map(e => e.toUpperCase()).join(', ')} without a fit ${missing.length === 1 ? 'is' : 'are'} left out of Total` : ''}.${vixFeeNote(model.fees, VIX_EXCHANGES, true)}`;
}

// The week-on-week panel's footnote: what Total ADR is, or which exchange's
// data is missing when it is blank
function vixWeeklyFoot(model) {
  const focus = model.focus;
  const missing = (model.missing || []).filter(ex => !focus || ex === focus);
  if (focus && !missing.length) return `${focus.toUpperCase()} ADR: its average revenue per session that week, ₹ Cr/day (${feeUnitLabelFor([focus])}). The All view has the three exchanges' Total.${vixFeeNote(model.fees, [focus], true)}`;
  if (missing.length) {
    const names = missing.map(e => e.toUpperCase());
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
    return focus ? `ADR is blank: ${list} data couldn't be loaded. Try again in a moment.`
      : `Total ADR and its change are blank: ${list} data couldn't be loaded, and Total ADR needs NSE + BSE + MCX. Try again in a moment.`;
  }
  const repriced = Object.keys(model.fees || {}).length > 0;
  return `Total ADR: NSE + BSE + MCX ₹ Cr/day (${feeUnitLabelFor(VIX_EXCHANGES)}), the sum of each exchange's average per session that week${repriced ? '' : ', as in the Revenue Summary\'s week-on-week average daily revenue panel'}; "excl." marks a week an exchange's data does not have, and the ADR change then compares only Totals of the same exchanges.${vixFeeNote(model.fees, VIX_EXCHANGES, true)}`;
}

function renderVixPanel(el, model, ticker) {
  const { perEx, nseLast, focus } = model;
  const chips = (focus ? [focus, ...VIX_EXCHANGES.filter(ex => ex !== focus)] : VIX_EXCHANGES).map(ex => vixFitChip(ex, perEx[ex])).join(' ');
  const sens = rxPanel({
    title: 'Revenue at each India VIX level',
    meta: '₹ Cr/day, scaled from the last 45 sessions',
    body: `<div class="vix-lift"><span class="rx-lbl">VIX 10 % higher goes with</span>${chips}</div>${vixSensitivityHTML(model, ticker)}`,
    foot: vixSensitivityFoot(model, ticker),
    how: vixHowHTML(model),
    attrs: 'id="vixSensPanel"',
  });
  const weekly = rxPanel({
    title: 'India VIX week by week',
    meta: `last ${VIX_WEEKS} weeks${nseLast ? ` · daily closes to ${escHtml(rxDate(nseLast))}` : ''}`,
    body: vixWeeklyHTML(model.weekly, focus),
    foot: vixWeeklyFoot(model),
    attrs: 'id="vixWeeklyPanel"',
  });
  el.innerHTML = sens + weekly;
  VIX_PANEL = { model, today: vixTodayKey(ticker) };
}

// ========================
// VIX NOW — the strip of figures the India VIX panels open with (#vixNowPanel): where
// VIX is, where that stands in 10 years, and what it means for the view's revenue.
// Drawn once the sensitivity model (above) is in, again when the 10-year file
// (25-vix-history.js) is, and on each live tick.
// ========================

// { last, pctBelow (share of 10-year closes below it), mean, z, adr (the view's ADR at this
// VIX), base (its 45-session ADR), pct, lift10 (its change for a 10 % higher VIX, from the
// 45-session average), r2 (single exchange only), n, vix45, feeFrom (the fee change's date
// while sessions from before it are in that base, else null) }. ticker: vixTickerModel's;
// exs: the view's exchanges; hist: vixHistModel's 10-year model or null. null without a VIX.
function vixNowModel(ticker, model, exs, hist = null) {
  if (!ticker || !(ticker.last > 0) || !model) return null;
  const has = exs.filter(ex => model.perEx[ex] && Number.isFinite(model.perEx[ex].beta) && Number.isFinite(model.perEx[ex].adr));
  const sum = ratio => has.reduce((s, ex) => s + model.perEx[ex].adr * Math.pow(ratio, model.perEx[ex].beta), 0);
  const all = has.length === exs.length && model.vix45 > 0;   // never an understated sum
  const base = all ? sum(1) : null, adr = all ? sum(ticker.last / model.vix45) : null;
  const one = exs.length === 1 && all ? model.perEx[exs[0]].fit : null;
  const stepped = exs.map(ex => (model.fees || {})[ex]).filter(f => f && Math.abs(f.adr / f.paid - 1) > 5e-4);
  return { feeFrom: stepped.length ? stepped[0].from : null, last: ticker.last, base, adr, pct: base > 0 ? adr / base - 1 : null, lift10: base > 0 ? sum(1.1) / base - 1 : null,
    r2: one ? one.r2Vix : null, n: one ? one.n : null, vix45: model.vix45,
    mean: hist ? hist.mean : null, z: hist ? (ticker.last - hist.mean) / hist.sd : null,
    pctBelow: hist ? hist.rows.filter(r => r.vix < ticker.last).length / hist.rows.length : null };
}

// A share of days as a thin meter (the figure is beside it, so it is hidden from readers)
function vixMeter(share) {
  return share == null ? '' : `<span class="vix-meter" aria-hidden="true"><i style="width:${fmtNum(Math.max(1, share * 100), 1)}%"></i></span>`;
}

function vixNowHTML(m, ticker, name) {
  if (!m) return '';
  const at = ticker.source === 'daily' ? { date: ticker.when, time: '' } : vixIstParts(ticker.when);
  const when = ticker.kind === 'close' ? `close ${escHtml(fmtTradeDate(ticker.tradeDate || at.date))}`
    : ticker.kind === 'live' ? `live ${at.time} IST` : ticker.kind === 'preopen' ? `pre-open ${at.time} IST` : `delayed, ${at.time} IST`;
  const chg = ticker.change == null ? '' : `${ticker.change >= 0 ? '▲' : '▼'} ${fmtNum(Math.abs(ticker.change), 2)}${ticker.pctChange != null ? ` (${fmtNum(Math.abs(ticker.pctChange), 1)} %)` : ''} on the day · `;
  const weak = m.r2 != null && m.r2 < VIX_WEAK_R2;
  return rxKpis([
    rxKpi('India VIX', fmtNum(m.last, 2), `${chg}${when}`, { accent: true }),
    rxKpi('Against 10 years', m.pctBelow == null ? '—' : `${fmtNum(m.pctBelow * 100, 0)} % <small>of days were lower</small>`,
      m.mean == null ? '10-year history not loaded' : `10-year mean ${fmtNum(m.mean, 2)} · z&nbsp;${vixHistZ(m.z)}`, { extra: vixMeter(m.pctBelow) }),
    rxKpi(`${name} ADR at this VIX`, m.adr == null ? '—' : `₹${fmtNum(m.adr, 1)} Cr`,
      m.adr == null ? 'needs every exchange\'s data' : `${rxSignedPct(m.pct)} against the 45-session ₹${fmtNum(m.base, 1)} Cr (VIX ${fmtNum(m.vix45, 2)})${m.feeFrom ? `, at the fees from ${fmtLongDate(m.feeFrom)}` : ''}`),
    rxKpi('If VIX rises 10 %', m.lift10 == null ? '—' : `${rxSignedPct(m.lift10)} <small>${name} revenue</small>`,
      m.r2 != null ? `${weak ? 'Weak link: VIX' : 'VIX'} explains ${fmtNum(m.r2 * 100, 0)} % of its daily swings` : m.lift10 == null ? '' : 'from the 45-session average'),
  ], 'India VIX now');
}

// Draws the strip from whatever is loaded (VIX_HIST is 25-vix-history.js's)
function renderVixNow() {
  const el = document.getElementById('vixNowPanel');
  if (!el) return;
  const ticker = vixTickerNow(), exs = viewExchanges();
  const m = VIX_PANEL ? vixNowModel(ticker, VIX_PANEL.model, exs, VIX_HIST.doc ? vixHistModel(VIX_HIST.doc, 10) : null) : null;
  el.innerHTML = vixNowHTML(m, ticker, exs.length === 3 ? 'Group' : exs.map(e => e.toUpperCase()).join(' + '));
  renderVixWhatIf();   // the what-if slider starts from the same reading (23-vix-whatif.js)
}

// What the today row depends on: the ticker's VIX and how it is labelled
function vixTodayKey(t) {
  return t ? `${t.last}|${t.kind}|${t.source === 'daily' ? t.when : ''}` : '';
}

// Updates the today row when the ticker's reading has changed (the live cards'
// cycle calls this, every poll in market hours), without reloading anything.
// Only the sensitivity table's rows and footnote are rewritten, in place, so an
// open "How this is worked out" and the tables' horizontal scroll survive the
// tick; the week-on-week table uses daily closes only and is left alone.
function vixPanelSyncToday() {
  const el = document.getElementById('vixPanel');
  if (!el || !VIX_PANEL || !el.firstChild) return;
  const ticker = vixTickerNow();
  const key = vixTodayKey(ticker);
  if (key === VIX_PANEL.today) return;
  const panel = el.querySelector('#vixSensPanel');
  const tbody = panel && panel.querySelector('tbody');
  const foot = panel && panel.querySelector(':scope > .rx-foot');
  const body = tbody && foot ? vixSensitivityBodyHTML(VIX_PANEL.model, ticker) : '';
  if (!body) { renderVixPanel(el, VIX_PANEL.model, ticker); renderVixNow(); return; }
  tbody.innerHTML = body;
  foot.innerHTML = vixSensitivityFoot(VIX_PANEL.model, ticker);
  VIX_PANEL.today = key;
  renderVixNow();
}

async function buildVixPanel() {
  const el = document.getElementById('vixPanel');
  if (!el || isViewKey(currentExchange)) return;
  const seq = ++vixBuildSeq;
  const { rowsByEx, sigs } = await loadCrossExchangeRows(VIX_EXCHANGES, () => {
    if (!el.firstChild) el.innerHTML = rxPanel({ title: 'Revenue at each India VIX level', body: '<div class="rx-empty"><b>Loading NSE, BSE and MCX data…</b></div>' });
  });
  if (seq !== vixBuildSeq) return;   // a later build took over while loading
  // Re-drawn on its own (not the whole view) when a cached file it used changes
  registerCrossPanel('vix', sigs, buildVixPanel, 'vixPanel');
  if (!rowsByEx.nse) {
    el.innerHTML = rxPanel({ title: 'Revenue at each India VIX level', body: '<div class="rx-empty"><b>Couldn\'t load NSE data</b>Try again in a moment.</div>' });
    VIX_PANEL = null;
    renderVixNow();
    return;
  }
  const now = Date.now(), at = vixRowsAtFees(rowsByEx, now);
  renderVixPanel(el, vixPanelModel(at.rowsByEx, now, VIX_EXCHANGES.includes(currentExchange) ? currentExchange : null, at.fees), vixTickerNow());
  renderVixNow();
  renderLiveCards();   // the ticker's daily fallback may only now have NSE's rows
}

// Redraws one of the tab's panels after a pick in it, keeping the keyboard focus on the
// control used and any open "How this is worked out" open (the redraw replaces both)
function vixRedraw(el, draw) {
  const a = document.activeElement;
  const seg = a && el.contains(a) ? a.closest('[data-rx-seg]') : null;
  const open = [...el.querySelectorAll('details')].map(d => d.open);
  draw();
  el.querySelectorAll('details').forEach((d, i) => { if (open[i]) d.open = true; });
  const btn = seg && el.querySelector(`[data-rx-seg="${seg.dataset.rxSeg}"] button[aria-pressed="true"]`);
  if (btn) btn.focus({ preventScroll: true });
}
