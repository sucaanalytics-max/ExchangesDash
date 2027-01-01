// dashboard/js/29-month-phase.js — early vs late in the month, on Revenue Summary (Exchanges mode).
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// EARLY VS LATE IN THE MONTH — does a month's first ten sessions' revenue run below
// the next ten to fifteen? (Investment team, 9 Dec 2026, for MCX and BSE; NSE too.)
// BSE, MCX and NSE in every exchange view, on the open segment's revenue (NSE / BSE at
// standard rates, MCX as reported) or F&O contracts (revPatternRows,
// 29-revenue-patterns.js, whose "Early vs late" card or fold links here).
// - Sessions are numbered within each calendar month from daily_all (Muhurat and
//   DR-test sessions are already kept out of it; MCX's modelled rows are dropped).
//   Early = sessions 1–10, late = 11–25.
// - Raw: each month's early and late average per session, paired by month: how
//   many months had early below late, the average early ÷ late − 1 (geometric,
//   from the mean log ratio) and a paired t on the log ratios.
// - Controlled: per session, y = ln(revenue ÷ the mean of the 45 sessions before),
//   which takes out the trend, on weekday, expiry, pre-expiry and month-end expiry
//   dummies and an early-month dummy; its coefficient, as a %, is early against
//   late with the expiry calendar held fixed. MCX has no expiry rules here
//   (EXPIRY_RULES), so it gets the weekday dummies only.
// - The running month and a first month the data start partway through are shown,
//   not counted. Windows: all data, and the last 12 complete months.
// ========================

const MONTH_PHASE_EXCHANGES = ['bse', 'mcx', 'nse'];
// Sessions 1–MP_EARLY are "early", MP_EARLY + 1 to MP_LATE_TO "late"
const MP_EARLY = 10;
const MP_LATE_TO = 25;
// A month is paired once it has this many late sessions
const MP_MIN_LATE = 5;
// The data's first month counts only if it starts by this calendar day
const MP_FIRST_DAY_MAX = 5;
// y's base: the mean of the previous MP_MA sessions
const MP_MA = 45;
// Fewest sessions for the controlled fit
const MP_MIN_FIT = 60;

// IST calendar month of `now`, 'YYYY-MM'
function mpMonthOf(now = Date.now()) {
  return new Date(now + 330 * 60000).toISOString().slice(0, 7);
}

// 'YYYY-MM' moved by `k` months
function mpAddMonths(month, k) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + k, 1));
  return d.toISOString().slice(0, 7);
}

// One exchange's months, oldest first: { month, sessions: [{ date, rev, n }], early, late,
// whole (mean revenue per session over sessions 1–10, 11–25 and the whole month; null
// without one), nEarly, nLate, nAll, ratio (early ÷ late − 1),
// provisional (the running month or later), partial (the data's first month, starting
// after MP_FIRST_DAY_MAX, so its numbering is off), counted (paired in the stats) }.
// rows: daily_all; modelled rows and rows without revenue are dropped.
function mpMonths(rows, curMonth = mpMonthOf()) {
  const days = (rows || []).filter(r => r && r.date && !r.modelled && Number(r.total_rev) > 0)
    .slice().sort((a, b) => a.date.localeCompare(b.date));
  const byMonth = new Map();
  days.forEach(r => {
    const k = r.date.slice(0, 7);
    if (!byMonth.has(k)) byMonth.set(k, []);
    const list = byMonth.get(k);
    list.push({ date: r.date, rev: Number(r.total_rev), n: list.length + 1 });
  });
  const avg = xs => (xs.length ? xs.reduce((a, s) => a + s.rev, 0) / xs.length : null);
  const out = [];
  [...byMonth.entries()].forEach(([month, sessions], i) => {
    const e = sessions.filter(s => s.n <= MP_EARLY), l = sessions.filter(s => s.n > MP_EARLY && s.n <= MP_LATE_TO);
    const early = avg(e), late = avg(l), whole = avg(sessions);
    const provisional = month >= curMonth;
    const partial = i === 0 && +sessions[0].date.slice(8, 10) > MP_FIRST_DAY_MAX;
    out.push({ month, sessions, early, late, whole, nEarly: e.length, nLate: l.length, nAll: sessions.length,
      ratio: early != null && late > 0 ? early / late - 1 : null, provisional, partial,
      counted: !provisional && !partial && e.length === MP_EARLY && l.length >= MP_MIN_LATE });
  });
  return out;
}

// Paired comparison over the counted months (from `fromMonth` on, if given): { n, k
// (months with early below late), pct (geometric mean early ÷ late − 1), t (paired t of
// the log ratios, n − 1 degrees of freedom; null below 2 months or with no spread),
// from, to }.
function mpPaired(months, fromMonth = null) {
  const m = (months || []).filter(x => x.counted && (!fromMonth || x.month >= fromMonth));
  const n = m.length;
  const res = { n, k: m.filter(x => x.early < x.late).length, pct: null, t: null,
    from: n ? m[0].month : null, to: n ? m[n - 1].month : null };
  if (!n) return res;
  const d = m.map(x => Math.log(x.early / x.late));
  const mean = d.reduce((a, v) => a + v, 0) / n;
  res.pct = Math.exp(mean) - 1;
  if (n < 2) return res;
  const sd = Math.sqrt(d.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1));
  res.t = sd > 0 ? mean / (sd / Math.sqrt(n)) : null;
  return res;
}

// The controlled fit's points: [{ date, y, dow, exp, pre, mexp, early }] for the sessions
// of the months mpMonths counts (so the running month and a partial first month stay
// out), dated ≥ fromDate, with 45 earlier sessions.
// y = ln(revenue ÷ mean revenue of the 45 sessions before). dow 0–4 = Mon–Fri (a weekend
// session takes Friday's); exp / pre / mexp from the exchange's expiry calendar (all 0
// without EXPIRY_RULES for it); early = 1 for sessions 1–10.
function mpSample(rows, exchange, months, fromDate = '') {
  const days = (rows || []).filter(r => r && r.date && !r.modelled && Number(r.total_rev) > 0)
    .slice().sort((a, b) => a.date.localeCompare(b.date));
  const num = new Map(), ok = new Set((months || []).filter(m => m.counted).map(m => m.month));
  (months || []).forEach(m => m.sessions.forEach(s => num.set(s.date, s.n)));
  const hasExpiry = !!exchange && EXPIRY_RULES.some(r => r.exchange === exchange);
  const expSet = hasExpiry ? expiryDateSet(rows, exchange) : new Set();
  const preSet = hasExpiry ? preExpiryDateSet(rows, exchange) : new Set();
  const mexpSet = hasExpiry ? new Set(computeMonthExpiryDates(rows, exchange).map(e => e.expiryDate)) : new Set();
  const out = [];
  let sum = 0;
  days.forEach((r, i) => {
    // sum holds the MP_MA sessions before this one once there are that many
    const base = i >= MP_MA ? sum / MP_MA : null;
    sum += Number(r.total_rev);
    if (i >= MP_MA) sum -= Number(days[i - MP_MA].total_rev);
    const n = num.get(r.date);
    if (base == null || !(base > 0) || r.date < fromDate || !ok.has(r.date.slice(0, 7)) || !n || n > MP_LATE_TO) return;
    const wd = new Date(r.date + 'T00:00:00Z').getUTCDay();
    out.push({ date: r.date, y: Math.log(Number(r.total_rev) / base), dow: wd >= 1 && wd <= 5 ? wd - 1 : 4,
      exp: expSet.has(r.date) ? 1 : 0, pre: preSet.has(r.date) ? 1 : 0, mexp: mexpSet.has(r.date) ? 1 : 0,
      early: n <= MP_EARLY ? 1 : 0 });
  });
  return out;
}

// OLS of y on 1 + weekday (Tue–Fri) + exp + pre + mexp + early: { n, b (early's
// coefficient, log points), pct (e^b − 1: early against late, controls held), se, t (OLS,
// ignores autocorrelation), dummies (those kept: an all-zero or collinear one is left
// out), bExp, bPre, bMexp }. null below MP_MIN_FIT points, or when early cannot be fitted.
function mpFit(sample) {
  const n = (sample || []).length;
  if (n < MP_MIN_FIT) return null;
  const y = sample.map(p => p.y);
  const cands = [1, 2, 3, 4].map(d => ({ name: `dow${d}`, col: p => (p.dow === d ? 1 : 0) }))
    .concat(['exp', 'pre', 'mexp'].map(name => ({ name, col: p => p[name] || 0 })));
  let Xo = sample.map(() => [1]);
  const dummies = [];
  cands.forEach(c => {
    const v = sample.map(c.col);
    if (!v.some(Boolean)) return;
    const X = Xo.map((row, i) => [...row, v[i]]);
    if (!vixOLS(X, y)) return;
    Xo = X;
    dummies.push(c.name);
  });
  const e = sample.map(p => p.early);
  if (!e.some(Boolean) || e.every(Boolean)) return null;
  const X = Xo.map((row, i) => [...row, e[i]]);
  const b = vixOLS(X, y), g = vixOLS(Xo, e);
  if (!b || !g) return null;
  const k = b.length;
  if (n <= k) return null;
  const ssr = X.reduce((s, row, i) => s + (y[i] - row.reduce((t, v, j) => t + v * b[j], 0)) ** 2, 0);
  // Early's standard error by Frisch–Waugh–Lovell: s² ÷ Σ (early net of the other regressors)²
  const ee = Xo.reduce((s, row, i) => s + (e[i] - row.reduce((t, v, j) => t + v * g[j], 0)) ** 2, 0);
  const se = ee > 0 ? Math.sqrt(ssr / (n - k) / ee) : null;
  const bEarly = b[k - 1];
  const coef = name => (dummies.includes(name) ? b[1 + dummies.indexOf(name)] : null);
  return { n, b: bEarly, pct: Math.exp(bEarly) - 1, se, t: se ? bEarly / se : null, dummies,
    bExp: coef('exp'), bPre: coef('pre'), bMexp: coef('mexp') };
}

// Indian FY quarter of a 'YYYY-MM' month: { key (its first month, 'YYYY-MM': Apr / Jul /
// Oct / Jan), label ('Q3 FY 2027') }
function mpQuarterOf(month) {
  const y = +month.slice(0, 4), m = +month.slice(5, 7);
  const q0 = [1, 4, 7, 10].filter(x => x <= m).pop();
  return { key: `${y}-${String(q0).padStart(2, '0')}`, label: `Q${[4, 1, 2, 3][(q0 - 1) / 3]} FY ${m >= 4 ? y + 1 : y}` };
}

// Indian FY of a 'YYYY-MM' month: { key (its April, 'YYYY-04'), label ('FY 2027') }
function mpFYOf(month) {
  const y = +month.slice(0, 4), m = +month.slice(5, 7), fy = m >= 4 ? y + 1 : y;
  return { key: `${fy - 1}-04`, label: `FY ${fy}` };
}

// mpMonths' months rolled up by of(month) → { key, label } into periods of `size` months
// (3: quarters, 12: FYs), oldest first: { key, label, months, early, late, whole (mean
// revenue per session over the period's sessions 1–10, 11–25 and all of them, each
// month's numbering), nEarly, nLate, nAll, ratio, provisional (holds the running month),
// partial (the data start partway through it: a partial first month, or fewer than its
// months), counted (all its months counted), reason ('' when counted; `noun` names it) }.
function mpRollup(months, of, size, noun) {
  const by = new Map();
  (months || []).forEach(x => {
    const q = of(x.month);
    if (!by.has(q.key)) by.set(q.key, { ...q, months: [] });
    by.get(q.key).months.push(x);
  });
  return [...by.values()].map(q => {
    const ss = q.months.flatMap(x => x.sessions);
    const e = ss.filter(s => s.n <= MP_EARLY), l = ss.filter(s => s.n > MP_EARLY && s.n <= MP_LATE_TO);
    const avg = xs => (xs.length ? xs.reduce((a, s) => a + s.rev, 0) / xs.length : null);
    const early = avg(e), late = avg(l), whole = avg(ss);
    const provisional = q.months.some(x => x.provisional);
    const partial = !provisional && (q.months.length < size || q.months.some(x => x.partial));
    const counted = q.months.length === size && q.months.every(x => x.counted);
    return { ...q, early, late, whole, nEarly: e.length, nLate: l.length, nAll: ss.length,
      ratio: early != null && late > 0 ? early / late - 1 : null, provisional, partial, counted,
      reason: counted ? '' : provisional ? `running ${noun}` : partial ? 'data start partway' : 'a month not counted' };
  });
}

// Indian FY quarters (mpRollup)
const mpQuarters = months => mpRollup(months, mpQuarterOf, 3, 'quarter');
// Indian FYs (mpRollup)
const mpYears = months => mpRollup(months, mpFYOf, 12, 'year');

// Adds chg[name] = { early, late, whole } to each period: the change against the period
// `steps[name]` months back (keyed 'YYYY-MM' by key, or month for months), e.g. { mom: 1,
// yoy: 12 }. null where either side has no value or is partial (its numbering is off).
function mpWithChanges(periods, steps) {
  const keyOf = p => p.key || p.month;
  const by = new Map((periods || []).map(p => [keyOf(p), p]));
  (periods || []).forEach(p => {
    p.chg = {};
    Object.entries(steps).forEach(([name, k]) => {
      const b = by.get(mpAddMonths(keyOf(p), -k));
      const c = f => (b && !p.partial && !b.partial && p[f] != null && b[f] > 0 ? p[f] / b[f] - 1 : null);
      p.chg[name] = { early: c('early'), late: c('late'), whole: c('whole') };
    });
  });
  return periods;
}

// Everything the panel draws: per exchange { months (with MoM / YoY), quarters (with QoQ /
// YoY), years (Indian FYs), all: { paired, fit }, last12: { paired, fit }, first, last } (null without rows).
// last12 = the 12 complete months before curMonth.
function mpModel(rowsByEx, curMonth = mpMonthOf()) {
  const from12 = mpAddMonths(curMonth, -12);
  const out = {};
  MONTH_PHASE_EXCHANGES.forEach(ex => {
    const rows = rowsByEx[ex];
    if (!rows || !rows.length) { out[ex] = null; return; }
    const months = mpMonths(rows, curMonth);
    if (!months.length) { out[ex] = null; return; }
    const window = fromMonth => ({ paired: mpPaired(months, fromMonth),
      fit: mpFit(mpSample(rows, ex, months, fromMonth ? fromMonth + '-01' : '')) });
    mpWithChanges(months, { mom: 1, yoy: 12 });
    out[ex] = { months, quarters: mpWithChanges(mpQuarters(months), { qoq: 3, yoy: 12 }), years: mpYears(months), all: window(null), last12: window(from12), from12,
      first: months[0].sessions[0].date, last: months[months.length - 1].sessions.slice(-1)[0].date };
  });
  return out;
}

// ── Panel ───────────────────────────────────────────────────────────────────
// Latest build (an older one still loading yields to it); { model } the panel was last
// drawn from; the exchange shown in the month-by-month detail
let monthPhaseBuildSeq = 0;
let MONTH_PHASE = null;
let monthPhaseEx = null;
let monthPhaseView = null;   // the exchange view that pick was made in
// The month-by-month table and chart: 'month' or 'quarter'
let monthPhasePeriod = 'month';
// Each grain's changes, in table order, and its row label
const MP_PERIODS = {
  month: { label: 'Month', chg: [['mom', 'MoM'], ['yoy', 'YoY']] },
  quarter: { label: 'Quarter', chg: [['qoq', 'QoQ'], ['yoy', 'YoY']] },
};
// [field, its session count, heading (by grain), CSV column prefix]
const MP_MEASURES = [['early', 'nEarly', () => `Sessions 1–${MP_EARLY}`, 'early'], ['late', 'nLate', () => `Sessions ${MP_EARLY + 1}–${MP_LATE_TO}`, 'late'],
  ['whole', 'nAll', per => (per === 'quarter' ? 'Whole quarter' : 'Whole month'), 'whole']];

const mpMonthLabel = month => rxDate(month + '-01').replace(/^1 /, '');
const mpT = t => (t == null ? '—' : `${t >= 0 ? '+' : '−'}${Math.abs(t).toFixed(1)}`);

function mpSummaryRows(model) {
  return MONTH_PHASE_EXCHANGES.map(ex => {
    const m = model[ex], name = SHARE_EXCHANGE_NAMES[ex];
    if (!m) return `<tr><th scope="row" class="rx-l">${name}</th><td colspan="7" class="rx-l rx-foot">no data</td></tr>`;
    return [['all', `All data, from ${escHtml(mpMonthLabel(m.months.find(x => x.counted)?.month || m.months[0].month))}`], ['last12', 'Last 12 months']].map(([k, label], i) => {
      const { paired: p, fit: f } = m[k];
      return `<tr>${i === 0 ? `<th scope="row" class="rx-l" rowspan="2">${name}</th>` : ''}<td class="rx-l">${label}</td>
        <td>${fmtNum(p.n, 0)}</td><td>${p.n ? `${fmtNum(p.k, 0)} of ${fmtNum(p.n, 0)}` : '—'}</td>
        <td>${rxSignedPct(p.pct)}</td><td>${mpT(p.t)}</td>
        <td>${f ? rxSignedPct(f.pct) : '—'}</td><td>${f ? mpT(f.t) : '—'}</td><td>${f ? fmtNum(f.n, 0) : '—'}</td></tr>`;
    }).join('');
  }).join('');
}

// Why a month or quarter is shown but not counted ('' when counted)
function mpOutReason(x) {
  if (x.reason != null) return x.reason;
  if (x.counted) return '';
  if (x.provisional) return 'running month';
  if (x.partial) return 'data start partway';
  return x.nEarly < MP_EARLY ? `${x.nEarly} early sessions` : `${x.nLate} late sessions`;
}

const mpPeriodLabel = x => x.label || mpMonthLabel(x.month);

// Every month (or quarter), newest first, in numbers: for sessions 1–10, 11–25 and the
// whole month, the ADR with its session count and its change (MoM and YoY, or QoQ and YoY),
// then early ÷ late − 1; periods not counted are greyed with the reason.
function mpPeriodTableHTML(m, per) {
  const P = MP_PERIODS[per] || MP_PERIODS.month, u = revPatternUnit();
  const list = per === 'quarter' ? m.quarters : m.months;
  const v = (x, n) => (x == null ? '—' : `${fmtNum(x, 2)} <span class="rx-foot">(${n})</span>`);
  const rows = list.slice().reverse().map(x => {
    const why = mpOutReason(x);
    const cells = MP_MEASURES.map(([f, nf]) => `<td class="mp-g">${v(x[f], x[nf])}</td>`
      + P.chg.map(([c]) => `<td>${rxChangeHTML(x.chg?.[c]?.[f])}</td>`).join('')).join('');
    return `<tr${x.counted ? '' : ' class="mp-out"'}><td class="rx-l">${escHtml(mpPeriodLabel(x))}</td>${cells}
      <td class="mp-g">${rxSignedPct(x.ratio)}</td><td class="rx-l">${why ? rxChip(why, 'warn') : ''}</td></tr>`;
  }).join('');
  const span = 1 + P.chg.length;
  return `<div class="rx-scroll mp-months"><table class="rx-table mp-month-table">
    <thead><tr><th scope="col" rowspan="2" class="rx-l">${P.label}</th>${MP_MEASURES.map(([, , h]) => `<th scope="colgroup" colspan="${span}" class="mp-g">${h(per)}</th>`).join('')}<th scope="col" rowspan="2" class="mp-g">Early ÷ late − 1</th><th scope="col" rowspan="2" class="rx-l"></th></tr>
    <tr>${MP_MEASURES.map(() => `<th scope="col" class="mp-g">${u.unit}/day</th>${P.chg.map(([, h]) => `<th scope="col">${h}</th>`).join('')}`).join('')}</tr></thead>
    <tbody>${rows}</tbody></table></div>
    <p class="rx-foot">${u.unit} per session (${u.what}), sessions in brackets; ${P.chg.map(([, h]) => h).join(' and ')} compare the same sessions${per === 'quarter' ? ' (1–10 of each month, and so on)' : ''} with the ${per === 'quarter' ? 'previous quarter' : 'previous month'} and the same ${per} a year earlier. The running ${per} is to date. Newest first.</p>`;
}

// The month (or quarter) table as CSV, oldest first. Blank = none.
function mpCsv(m, per = 'month') {
  const P = MP_PERIODS[per] || MP_PERIODS.month;
  const list = (per === 'quarter' ? m?.quarters : m?.months) || [];
  const f = x => (x == null || !isFinite(x) ? '' : String(Math.round(x * 10000) / 10000));
  const head = [per].concat(MP_MEASURES.flatMap(([, , , col]) => [`${col}_adr_cr`, `${col}_sessions`].concat(P.chg.map(([c]) => `${col}_${c}`))),
    ['early_vs_late', 'counted', 'note']);
  const lines = list.map(x => [per === 'quarter' ? x.label : x.month]
    .concat(MP_MEASURES.flatMap(([fld, nf]) => [f(x[fld]), x[nf]].concat(P.chg.map(([c]) => f(x.chg?.[c]?.[fld])))),
      [f(x.ratio), x.counted ? 'yes' : 'no', mpOutReason(x)]).join(','));
  return [head.join(',')].concat(lines).join('\n') + '\n';
}

// ── Period ledger ── Revenue Summary's period table (10-revenue-summary.js) for early vs
// late: Financial Year, Quarter and Month sections of selectable rows, each with the ADR
// over sessions 1–10, 11–25 and the whole period, and as there, % chg = the top row of the
// section against this row (so with the default rows, the previous period gives MoM / QoQ
// and the same period a year back gives YoY).
// [section, model list, its heading, default rows as months back from the latest]
const MP_LEDGER = [['fy', 'years', 'Financial Year', [0, 12]], ['q', 'quarters', 'Quarter&gt;&gt;', [0, 3, 6, 12]],
  ['m', 'months', 'Month&gt;&gt;', [0, 1, 2, 12]]];
// Picked rows: { fy: [key, …], q: […], m: […] }, kept across exchanges where they exist
let monthPhaseLedger = { fy: [], q: [], m: [] };

// A month as Revenue Summary's period table names it: '2026-12' → 'FY 2027 December'
function mpFyMonthLabel(month) {
  const y = +month.slice(0, 4), m = +month.slice(5, 7);
  return `FY ${m >= 4 ? y + 1 : y} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
    'October', 'November', 'December'][m - 1]}`;
}

// The keys a section shows: the picked ones that exist in `list`, else the defaults (the
// latest period less each step; the oldest period when the data do not reach back)
function mpLedgerKeys(list, steps, picked = []) {
  const keyOf = p => p.key || p.month;
  const keys = (list || []).map(keyOf);
  if (!keys.length) return [];
  const last = keys[keys.length - 1];
  return steps.map((k, i) => {
    if (picked[i] && keys.includes(picked[i])) return picked[i];
    const d = mpAddMonths(last, -k);
    return keys.includes(d) ? d : keys[0];
  });
}

// One section's rows: [{ key, p (the period), chg: { early, late, whole } }]: the top
// row's chg is null; the others are the top row against this row − 1, null where either
// side has no value or is partial
function mpLedgerRows(list, keys) {
  const by = new Map((list || []).map(p => [p.key || p.month, p]));
  const top = by.get(keys[0]);
  return keys.map((key, i) => {
    const p = by.get(key);
    const c = f => (i && top && p && !top.partial && !p.partial && top[f] != null && p[f] > 0 ? top[f] / p[f] - 1 : null);
    return { key, p, chg: { early: c('early'), late: c('late'), whole: c('whole') } };
  });
}

function mpLedgerHTML(m) {
  const sections = MP_LEDGER.map(([sec, field, head, steps]) => {
    const list = m[field] || [];
    const keys = mpLedgerKeys(list, steps, monthPhaseLedger[sec]);
    const opts = list.slice().reverse().map(p => [p.key || p.month, p.label || mpFyMonthLabel(p.month)]);
    const rows = mpLedgerRows(list, keys).map(({ key, p, chg }, i) => {
      const sel = `<select class="xl-row-sel" data-mp-sel="${sec}" data-mp-row="${i}" aria-label="${head.replace('&gt;&gt;', '')} row ${i + 1}">${opts.map(([k, l]) => `<option value="${k}"${k === key ? ' selected' : ''}>${escHtml(l)}</option>`).join('')}</select>`;
      const val = (f, nf) => `<td title="${p ? `${p[nf]} session${p[nf] === 1 ? '' : 's'}` : ''}">${xlValPlain(p?.[f], 2)}</td>`;
      const ch = f => `<td>${i ? wireChg(chg[f]) : ''}</td>`;
      return `<tr${i === 0 ? ' class="xl-r-cur"' : ''}><td>${sel}</td>${val('early', 'nEarly')}${ch('early')}${val('late', 'nLate')}${ch('late')}${val('whole', 'nAll')}${ch('whole')}<td><span class="xl-num">${p ? rxSignedPct(p.ratio) : '—'}</span></td></tr>`;
    }).join('');
    return `<tbody class="xl-sec"><tr class="xl-col-hdr"><td>${head}</td><td>1–${MP_EARLY}</td><td>% chg</td><td>${MP_EARLY + 1}–${MP_LATE_TO}</td><td>% chg</td><td>Whole</td><td>% chg</td><td>E ÷ L − 1</td></tr>${rows}</tbody>`;
  }).join('');
  return `<div class="rx-scroll mp-ledger-wrap"><table class="xl-period-table mp-ledger">
    <colgroup><col class="mp-l-per"><col span="7"></colgroup>${sections}</table></div>
    <p class="rx-foot">${revPatternUnit().unit} per session over sessions 1–${MP_EARLY}, ${MP_EARLY + 1}–${MP_LATE_TO} and the whole period (hover a figure for its sessions). As in Revenue Summary's table, % chg is the top row of each section against that row: by default the period before (MoM, QoQ) and the same period a year back (YoY, and the previous FY). Pick any period in a row's list. The running month, quarter and year are to date.</p>`;
}

function mpDetailHTML(m, ex) {
  if (!m) return rxAlert(`No ${SHARE_EXCHANGE_NAMES[ex]} data loaded.`, 'info');
  return `<div data-mp-ledger>${mpLedgerHTML(m)}</div>
    <div class="rx-ph mp-sub-h"><h3>${monthPhasePeriod === 'quarter' ? 'Quarter by quarter' : 'Month by month'}</h3><div class="rx-ph-right">${rxSeg('mpPer', [['month', 'Month'], ['quarter', 'Quarter']], monthPhasePeriod, 'Months or quarters')} <button type="button" class="rx-btn" data-mp-csv>Download CSV</button></div></div>
    ${mpPeriodTableHTML(m, monthPhasePeriod)}
    <div class="rx-pb">${rxCanvas('monthPhaseChart')}<div data-mp-leg></div></div>`;
}

function mpHowHTML() {
  return rxHow('How this is worked out', `<ul>
    <li><b>Sessions:</b> numbered within each calendar month from the exchange's daily rows; Muhurat and DR-test sessions are not in them, and MCX's modelled days (before 2 Sep 2024) are dropped. Early = sessions 1–${MP_EARLY}, late = ${MP_EARLY + 1}–${MP_LATE_TO}. Revenue is the open segment's per session, NSE and BSE at standard rates, MCX as reported (fut + opt).${feeStepCaveat(['nse', 'bse'])}</li>
    <li><b>Months counted:</b> complete months with all ${MP_EARLY} early sessions and at least ${MP_MIN_LATE} late ones. The running month is shown, not counted, and so is a first month the data start partway through (its numbering would be off).</li>
    <li><b>Raw:</b> each month's early and late averages, paired by month. "Early below late" counts the months where early was lower; the average is the geometric mean of early ÷ late, and t the paired t-test of the log ratios (|t| ≥ 2 is about the 5 % level at these month counts). A rising trend alone puts late a little above early (half a month of growth), so read small gaps with that in mind.</li>
    <li><b>After expiry and weekday:</b> each session's revenue ÷ the mean of its ${MP_MA} sessions before (which takes the trend out), in logs, regressed on weekday, expiry-day, pre-expiry and month-end-expiry dummies and an early-month dummy; the early coefficient, as a %, is early against late with the expiry calendar held fixed. Its t is plain OLS and ignores day-to-day correlation, so it overstates significance. The expiry calendar is NSE's and BSE's (EXPIRY_RULES, holiday-shifted); MCX has none there, so its fit holds weekdays only, and MCX's monthly options expire in the second half of the month, inside the late window.</li>
    <li><b>Last 12 months:</b> the 12 complete months before the running one.</li>
  </ul>`);
}

function renderMonthPhasePanel(el) {
  const { model } = MONTH_PHASE;
  const ex = monthPhaseEx, u = revPatternUnit();
  el.innerHTML = rxPanel({
    title: 'Early vs late in the month',
    meta: `sessions 1–${MP_EARLY} against ${MP_EARLY + 1}–${MP_LATE_TO} · ${u.what} · ${u.unit} per session${u.contracts ? '' : ` · ${feeUnitLabelFor(MONTH_PHASE_EXCHANGES)}`}`,
    body: `<div class="rx-scroll"><table class="rx-table mp-table">
      <thead><tr><th scope="col" class="rx-l">Exchange</th><th scope="col" class="rx-l">Window</th><th scope="col">Months</th><th scope="col">Early below late</th><th scope="col">Early ÷ late − 1</th><th scope="col">Paired t</th><th scope="col">After expiry and weekday</th><th scope="col">t</th><th scope="col">Sessions</th></tr></thead>
      <tbody>${mpSummaryRows(model)}</tbody></table></div>
      <div class="rx-ph mp-detail-h"><h3>${SHARE_EXCHANGE_NAMES[ex] || ''} by period</h3><div class="rx-ph-right">${rxSeg('mpEx', MONTH_PHASE_EXCHANGES.map(x => [x, SHARE_EXCHANGE_NAMES[x]]), ex, 'Exchange for the period ledger and table')}</div></div>
      ${mpDetailHTML(model[ex], ex)}`,
    foot: 'Negative = the first ten sessions ran below the rest of the month. The running month is shown, not counted.',
    how: mpHowHTML(),
    attrs: 'id="monthPhaseBox"',
  });
  mpDrawChart(el, model[ex], ex);
}

function mpDrawChart(el, m, ex) {
  if (!m) return;
  const u = revPatternUnit();
  const months = monthPhasePeriod === 'quarter' ? m.quarters : m.months;
  const labels = months.map(mpPeriodLabel);
  const col = (x, c) => (x.counted ? c : RX.light);
  rxChart('monthPhase', 'monthPhaseChart', 220, {
    type: 'bar',
    data: { labels, datasets: [
      { label: `Sessions 1–${MP_EARLY}`, data: months.map(x => x.early), backgroundColor: months.map(x => col(x, RX.seq[1])), borderWidth: 0 },
      { label: `Sessions ${MP_EARLY + 1}–${MP_LATE_TO}`, data: months.map(x => x.late), backgroundColor: months.map(x => col(x, RX.seq[4])), borderWidth: 0 },
    ] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { callbacks: {
        label: ctx => ` ${ctx.dataset.label}: ${u.amt(ctx.raw)} a day`,
        footer: items => { const x = months[items[0].dataIndex]; return `Early ÷ late − 1: ${rxSignedPct(x.ratio)}${x.counted ? '' : ' · not counted'}`; },
      } } },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 12, maxRotation: 0, autoSkip: true } },
        y: { beginAtZero: true, ticks: { callback: v => (u.contracts ? '' : '₹') + fmtNum(v, 0) } },
      },
    },
  });
  el.querySelector('[data-mp-leg]').innerHTML = rxLegend([
    { label: `Early, sessions 1–${MP_EARLY}`, color: RX.seq[1] },
    { label: `Late, sessions ${MP_EARLY + 1}–${MP_LATE_TO}`, color: RX.seq[4] },
    { label: `Not counted (running ${monthPhasePeriod}, partial)`, color: RX.light },
  ]) + `<p class="rx-foot">${SHARE_EXCHANGE_NAMES[ex]}, ${u.unit} per session, by ${monthPhasePeriod}.</p>`;
}

// The exchange toggle re-renders only this panel; wired once on the container
function monthPhaseWire(el) {
  if (el.dataset.mpWired) return;
  el.dataset.mpWired = '1';
  // A ledger row's period: redraws the ledger alone
  el.addEventListener('change', e => {
    const s = e.target.closest('select[data-mp-sel]');
    const m = MONTH_PHASE?.model[monthPhaseEx];
    if (!s || !m) return;
    const sec = s.dataset.mpSel, row = +s.dataset.mpRow;
    const [, field, , steps] = MP_LEDGER.find(x => x[0] === sec);
    const keys = mpLedgerKeys(m[field], steps, monthPhaseLedger[sec]);
    keys[row] = s.value;
    monthPhaseLedger = { ...monthPhaseLedger, [sec]: keys };
    const box = el.querySelector('[data-mp-ledger]');
    if (!box) return;
    box.innerHTML = mpLedgerHTML(m);
    box.querySelector(`select[data-mp-sel="${sec}"][data-mp-row="${row}"]`)?.focus();
  });
  el.addEventListener('click', e => {
    if (e.target.closest('[data-mp-csv]')) {
      const m = MONTH_PHASE?.model[monthPhaseEx];
      if (!m) return;
      const url = URL.createObjectURL(new Blob([mpCsv(m, monthPhasePeriod)], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `early-vs-late-${monthPhaseEx}-${revPatternUnit().what.replace(/&/g, 'n').replace(/ /g, '-').toLowerCase()}-by-${monthPhasePeriod}-${m.last}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    const b = e.target.closest('[data-rx-seg="mpEx"] button[data-value], [data-rx-seg="mpPer"] button[data-value]');
    if (!b || !MONTH_PHASE || b.getAttribute('aria-pressed') === 'true') return;
    const group = b.closest('[data-rx-seg]').dataset.rxSeg;
    if (group === 'mpPer') monthPhasePeriod = b.dataset.value;
    else monthPhaseEx = b.dataset.value;
    renderMonthPhasePanel(el);
    el.querySelector(`[data-rx-seg="${group}"] button[data-value="${b.dataset.value}"]`)?.focus();
  });
}

async function buildMonthPhasePanel() {
  const el = document.getElementById('monthPhasePanel');
  if (!el || isViewKey(currentExchange)) return;
  const seq = ++monthPhaseBuildSeq;
  const title = 'Early vs late in the month';
  const { rowsByEx, sigs } = await loadCrossExchangeRows(MONTH_PHASE_EXCHANGES, () => {
    if (!el.firstChild) el.innerHTML = rxPanel({ title, body: '<div class="rx-empty"><b>Loading BSE, MCX and NSE data…</b></div>' });
  });
  if (seq !== monthPhaseBuildSeq) return;   // a later build took over while loading
  registerCrossPanel('monthPhase', sigs, buildMonthPhasePanel, 'monthPhasePanel');
  const model = mpModel(Object.fromEntries(MONTH_PHASE_EXCHANGES.map(ex => [ex, rowsByEx[ex] && revPatternRows(ex)])));   // the open segment and unit
  if (!MONTH_PHASE_EXCHANGES.some(ex => model[ex])) {
    el.innerHTML = rxPanel({ title, body: '<div class="rx-empty"><b>Couldn\'t load BSE, MCX or NSE data</b>Try again in a moment.</div>' });
    MONTH_PHASE = null;
    return;
  }
  // Opens on the view's own exchange; a pick in the panel holds until the view changes
  if (!monthPhaseEx || monthPhaseView !== currentExchange) monthPhaseEx = MONTH_PHASE_EXCHANGES.includes(currentExchange) ? currentExchange : viewExchanges()[0];
  monthPhaseView = currentExchange;
  if (!model[monthPhaseEx]) monthPhaseEx = MONTH_PHASE_EXCHANGES.find(ex => model[ex]);
  MONTH_PHASE = { model };
  monthPhaseWire(el);
  renderMonthPhasePanel(el);
}
