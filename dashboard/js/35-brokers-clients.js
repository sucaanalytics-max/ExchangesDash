// dashboard/js/35-brokers-clients.js — Brokers mode, "All brokers": NSE active clients by broker,
// month by month (data/active_clients.json, scripts/active_clients.py, from NSE's Report 1C).
// An active client traded at least once in the last twelve months, so a month's net addition is
// clients who traded for the first time in a year less those whose last trade fell out of the window.
// Everything here is worked out from the published counts; a broker NSE did not list in a month is
// null (shown —), never 0, and a change is only taken between two published counts. The exchange
// total is null in the few months NSE printed the sum of its rows instead (total_rows_only), and in
// the months filled from TradingQnA's copies of NSE's list (source "tradingqna", marked ‡): those
// have the larger brokers only. total_about is then the total others reported, rounded: it is shown
// with a ≈ and used for nothing else.

const AC_URL = './data/active_clients.json';
const AC_MAX_AGE_MS = 15 * 60 * 1000;
const AC_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const AC_TABS = {
  clients: { label: 'Active Clients', icon: 'users', title: 'NSE active clients by broker' },
  ledger: { label: 'Period Ledger', icon: 'revenue', title: 'NSE active clients: financial years, quarters and months' },
  months: { label: 'Month by Month', icon: 'calendar', title: 'NSE active clients: additions and reductions by month' },
  analysis: { label: 'Analysis', icon: 'share', title: 'NSE active clients: who is gaining and losing' },
};
// The brokers drawn as lines, in fixed colours (a broker keeps its colour whatever its rank)
const AC_LINES = [
  ['GROWW INVEST TECH', '#2a78d6'], ['ANGEL ONE', '#eb6834'], ['ZERODHA BROKING', '#1baf7a'],
  ['ICICI SECURITIES', '#eda100'], ['UPSTOX SECURITIES', '#e87ba4'], ['RAISE SECURITIES', '#008300'],
];
// Brokers below this many clients are left out of "how many brokers gained"
const AC_MIN_BASE = 1000;

// View state; `month` is the month on show (YYYY-MM)
let AC = { doc: null, at: 0, month: null, sort: { key: 'clients', dir: -1 }, limit: 25, find: '', chartRange: '36',
  measure: 'net', span: '12', rows: 25, over: 'd12', built: {},
  ledger: 6, picks: { fy: [], q: [], m: [] } };

// ═══════════════════════════════════════════════════════════════
// CALCULATIONS (pure; tests/test_active_clients_dashboard.py)
// ═══════════════════════════════════════════════════════════════

// '2026-11' ± n months
function acShift(month, n) {
  const [y, m] = month.split('-').map(Number);
  const k = y * 12 + (m - 1) + n;
  return `${Math.floor(k / 12)}-${String(k % 12 + 1).padStart(2, '0')}`;
}

function acGap(from, to) {
  const k = s => { const [y, m] = s.split('-').map(Number); return y * 12 + m; };
  return k(to) - k(from);
}

// The March the month's financial year is measured from: '2026-11' and '2027-03' → '2026-03'
function acFyBase(month) {
  const [y, m] = month.split('-').map(Number);
  return `${m >= 4 ? y : y - 1}-03`;
}

function acIndex(doc, month) { return doc.months.findIndex(m => m.month === month); }

// The month before doc.months[i] that changes are measured from: { i, gap } (gap = months
// between them, over 1 where NSE's file for the months between was never kept), or null
function acPrev(doc, i) {
  return i > 0 ? { i: i - 1, gap: acGap(doc.months[i - 1].month, doc.months[i].month) } : null;
}

// { net, pct, from } between two published counts, null when either is missing
function acDelta(now, then) {
  if (now == null || then == null) return null;
  return { net: now - then, pct: then > 0 ? now / then - 1 : null, from: then };
}

// A month filled from the public copies of NSE's list: larger brokers only, no exchange total
function acIsList(m) { return m.source === 'tradingqna'; }

// NSE's total at doc.months[i], or "≈" and the rounded one others reported, or a dash
function acTotalText(doc, i, fmt = acNum) {
  const m = doc.months[i];
  return m.total != null ? fmt(m.total) : m.total_about ? `≈ ${fmt(m.total_about.value)}` : '—';
}

// Part of the exchange total, null when either is not published
function acShare(v, total) { return v == null || !total ? null : v / total; }
function acDiff(a, b) { return a == null || b == null ? null : a - b; }

// The last value a series had before index i, at most a year back: { i, gap }, or null
function acBefore(doc, series, i) {
  for (let j = i - 1; j >= 0; j--) {
    const gap = acGap(doc.months[j].month, doc.months[i].month);
    if (gap > 12) return null;
    if (series[j] != null) return { i: j, gap };
  }
  return null;
}

// Horizons of the league: month → the month it is compared with
function acHorizons(month) {
  return { d1: acShift(month, -1), d3: acShift(month, -3), fy: acFyBase(month), d12: acShift(month, -12) };
}

// One row per broker listed in `month`, largest first, with share (of NSE's total), rank, rank a
// month earlier and the change over each horizon
function acLeague(doc, month) {
  const i = acIndex(doc, month);
  if (i < 0) return [];
  const total = doc.months[i].total;
  const at = Object.fromEntries(Object.entries(acHorizons(month)).map(([k, m]) => [k, acIndex(doc, m)]));
  const ranks = j => {
    const out = new Map();
    if (j >= 0) doc.brokers.filter(b => b.clients[j]).sort((a, b) => b.clients[j] - a.clients[j]).forEach((b, n) => out.set(b.key, n + 1));
    return out;
  };
  const now = ranks(i), before = ranks(at.d1);
  return doc.brokers.filter(b => b.clients[i]).map(b => ({
    key: b.key, name: b.name, member: b.member, clients: b.clients[i], share: acShare(b.clients[i], total),
    rank: now.get(b.key), rankBefore: before.get(b.key) ?? null,
    ...Object.fromEntries(Object.entries(at).map(([k, j]) => [k, j < 0 ? null : acDelta(b.clients[i], b.clients[j])])),
  })).sort((a, b) => a.rank - b.rank);
}

// NSE's exchange-wide total over the same horizons
function acTotal(doc, month) {
  const i = acIndex(doc, month);
  const out = { clients: doc.months[i].total };
  Object.entries(acHorizons(month)).forEach(([k, m]) => {
    const j = acIndex(doc, m);
    out[k] = j < 0 ? null : acDelta(doc.months[i].total, doc.months[j].total);
  });
  return out;
}

// How the exchange's change over a horizon splits by broker: the brokers with both counts,
// largest move first, and `rest` (everyone else), so the parts add up to the total. Without an
// exchange total at both ends `total` and `rest` are null; null altogether without a base month
function acBridge(doc, month, horizon) {
  if (acIndex(doc, acHorizons(month)[horizon]) < 0) return null;
  const t = acTotal(doc, month)[horizon], base = doc.months[acIndex(doc, acHorizons(month)[horizon])].total;
  const parts = acLeague(doc, month).filter(r => r[horizon])
    .map(r => ({ key: r.key, name: r.name, net: r[horizon].net, pct: r[horizon].pct, from: r[horizon].from, share: r.share,
      baseShare: acShare(r[horizon].from, base) }))
    .sort((a, b) => b.net - a.net);
  const gains = parts.filter(p => p.net > 0), losses = parts.filter(p => p.net < 0);
  return { total: t, parts, added: gains.reduce((s, p) => s + p.net, 0), lost: losses.reduce((s, p) => s + p.net, 0),
    gainers: gains.length, losers: losses.length, rest: t && t.net - parts.reduce((s, p) => s + p.net, 0) };
}

// Share of the exchange total held by the n largest brokers of each month
function acTopShare(doc, i, n) {
  const v = doc.brokers.map(b => b.clients[i] || 0).sort((a, b) => b - a).slice(0, n).reduce((s, x) => s + x, 0);
  return acShare(v, doc.months[i].total);
}

// The total less the brokers shown, at doc.months[i] and [j]: { now, was }. A shown broker without
// both counts stays in the remainder, so the shown changes and this one add up to the total's.
// With j null, only doc.months[i] counts
function acOthers(doc, shown, i, j) {
  const ends = j == null ? [i] : [i, j];
  if (ends.some(k => doc.months[k].total == null)) return { now: null, was: null };
  const out = shown.filter(c => ends.every(k => c[k] != null));
  const left = k => doc.months[k].total - out.reduce((s, c) => s + c[k], 0);
  return { now: left(i), was: j == null ? null : left(j) };
}

// ── Period ledger: Revenue Summary's period table for a count, which has an end and a net change
// rather than an average. [section, heading, default rows as months back from the latest period]
const AC_LEDGER = [['fy', 'Financial Year', [0, 12]], ['q', 'Quarter&gt;&gt;', [0, 3, 6, 12]], ['m', 'Month&gt;&gt;', [0, 1, 2, 12]]];

// The periods on file up to `month`, oldest first: { fy, q, m } lists of { key (the period's last
// month, which a running one has yet to reach), i (its last month on file), base (the month before it
// began, -1 when not on file) }. Quarters and months start where NSE's monthly figures do
function acPeriods(doc, month) {
  const last = acIndex(doc, month), first = doc.months.findIndex((m, i) => i > 0 && acPrev(doc, i).gap <= 6);
  const list = (len, from) => {
    const out = new Map();
    for (let i = from; i <= last; i++) {
      const m = doc.months[i].month, left = len - 1 - (+m.slice(5) + 8) % len;   // months to the period's end
      if (left && i < last) continue;
      const key = acShift(m, left);
      out.set(key, { key, i, base: acIndex(doc, acShift(key, -len)) });
    }
    return [...out.values()];
  };
  return { fy: list(12, 0), q: list(3, first), m: list(1, first) };
}

// One table of the ledger. `at(i, j)` gives { now, was } at doc.months[i] and [j] (now alone with j
// null). Each section's rows: { key, i, value (at the period's end), net (over the period), chg (the
// section's top row against this row, as in Revenue Summary; null for the top row) }
function acLedger(doc, month, at, picks) {
  const periods = acPeriods(doc, month);
  return Object.fromEntries(AC_LEDGER.map(([sec, , steps]) => {
    const by = new Map(periods[sec].map(p => [p.key, p])), keys = mpLedgerKeys(periods[sec], steps, picks[sec]);
    const top = by.get(keys[0]);
    return [sec, keys.map((key, n) => {
      const { i, base } = by.get(key), step = base < 0 ? null : at(i, base), vs = n ? at(top.i, i) : null;
      return { key, i, value: at(i, null).now, net: (step && acDelta(step.now, step.was)?.net) ?? null, chg: (vs && acDelta(vs.now, vs.was)?.pct) ?? null };
    })];
  }));
}

// Months in a row, up to doc.months[i], that a series moved the same way: { dir, n }; a month
// that is missing ends the run
function acStreak(doc, series, i) {
  let dir = 0, n = 0;
  for (let j = i; j > 0; j--) {
    const d = acPrev(doc, j).gap === 1 ? acDelta(series[j], series[j - 1]) : null;
    const s = d ? Math.sign(d.net) : 0;
    if (!s || (dir && s !== dir)) break;
    dir = s; n++;
  }
  return { dir, n };
}

// One row per financial year: the March count, its change and the leader
function acYears(doc) {
  const out = [];
  doc.months.forEach((m, i) => {
    if (!m.month.endsWith('-03')) return;
    const top = doc.brokers.reduce((a, b) => ((b.clients[i] || 0) > (a ? a.clients[i] : 0) ? b : a), null);
    const j = acIndex(doc, acShift(m.month, -12));
    out.push({ fy: +m.month.slice(0, 4), total: m.total, d: j < 0 ? null : acDelta(m.total, doc.months[j].total),
      leader: top.name, leaderShare: acShare(top.clients[i], m.total), top5: acTopShare(doc, i, 5) });
  });
  return out;
}

// ═══════════════════════════════════════════════════════════════
// FORMATTING
// ═══════════════════════════════════════════════════════════════

function acMonthLabel(month) { return `${AC_MON[+month.slice(5) - 1]} ${month.slice(2, 4)}`; }
function acMonthLong(month) { return `${AC_MON[+month.slice(5) - 1]} ${month.slice(0, 4)}`; }
function acNum(v) { return v == null ? '—' : fmtNum(v, 0); }

// A count in lakh / crore for headlines and charts
function acShort(v) {
  const a = Math.abs(v);
  return a >= 1e7 ? `${(a / 1e7).toFixed(2)} Cr` : a >= 1e5 ? `${(a / 1e5).toFixed(2)} lakh` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}k` : String(Math.round(a));
}
function acSigned(v, f = acNum) { return v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${f(Math.abs(v))}`; }
// Signed percent; a change that rounds to nothing is "0.0 %", without a sign
function acSignedPct(v, digits = 1) {
  return v != null && Math.abs(v * 100) < 0.5 / 10 ** digits ? `${(0).toFixed(digits)} %` : rxSignedPct(v, digits);
}
// Axis ticks: lakh / crore without trailing zeros
function acTick(v) { return acShort(v).replace(/\.?0+(?= (?:Cr|lakh)$|k$)/, ''); }
function acCls(v) { return v > 0 ? 'rx-up' : v < 0 ? 'rx-dn' : ''; }
function acPp(v, digits = 2) { return v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(digits)} pp`; }
function acPct(v, digits = 1) { return v == null ? '—' : `${(v * 100).toFixed(digits)} %`; }

// Background tint of an addition / reduction, deeper with size (full at `max`)
function acTint(v, max) {
  return v && max ? `background:${rxAlpha(v > 0 ? RX.pos : RX.neg, 0.05 + Math.min(Math.abs(v) / max, 1) * 0.25)}` : '';
}

function acSpark(values) {
  const v = values.map((y, x) => [x, y]).filter(p => p[1] != null);
  if (v.length < 2) return '';
  const ys = v.map(p => p[1]), lo = Math.min(...ys), hi = Math.max(...ys), w = 84, h = 20;
  const pt = ([x, y]) => `${(x / (values.length - 1) * (w - 4) + 2).toFixed(1)},${(h - 3 - (hi > lo ? (y - lo) / (hi - lo) : 0.5) * (h - 6)).toFixed(1)}`;
  const up = ys[ys.length - 1] >= ys[0];
  return `<svg class="ac-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${v.map(pt).join(' ')}" fill="none" stroke="${up ? RX.pos : RX.neg}" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
}

// ═══════════════════════════════════════════════════════════════
// LOADING
// ═══════════════════════════════════════════════════════════════

const AC_KEY = 'broker:all';
function acSection(tab) { return viewSection(AC_KEY, tab); }

async function acLoad(owns = () => true) {
  if (!AC.doc || Date.now() - AC.at > AC_MAX_AGE_MS) {
    const f = await fetchDataFile(AC_URL);
    if (!owns()) return;
    const last = AC.doc && AC.doc.months[AC.doc.months.length - 1].month;
    AC.doc = f.json;
    AC.at = Date.now();
    if (!AC.month || AC.month === last || acIndex(AC.doc, AC.month) < 0) AC.month = acLatest().month;
  }
}

function acLatest() { return AC.doc.months[AC.doc.months.length - 1]; }

// Months to pick from: those with the month before them on file, newest first
function acPickable() {
  return AC.doc.months.filter((m, i) => i > 0 && acPrev(AC.doc, i).gap <= 6).map(m => m.month).reverse();
}

function acBuild() {
  AC.built = {};
  Object.keys(AC_TABS).forEach(t => { const el = acSection(t); if (el) el.innerHTML = ''; });
}

function acShow(tab) {
  if (AC.built[tab]) return;
  const el = acSection(tab);
  if (!el) return;
  try {
    ({ clients: acBuildClients, ledger: acBuildLedger, months: acBuildMonths, analysis: acBuildAnalysis })[tab](el);
    AC.built[tab] = true;
  } catch (err) {
    console.error(`Active clients ${tab} failed:`, err);
    el.innerHTML = `<div class="rx">${rxPanel({ title: AC_TABS[tab].label,
      body: '<div class="rx-empty"><b>This section could not be drawn</b>The data file may be updating; reload in a moment.</div>' })}</div>`;
  }
}

function acMeta() {
  const m = acLatest();
  return { quarter: `FY ${+acFyBase(m.month).slice(0, 4) + 1}`, updated: `NSE active clients at ${rxDate(m.as_of)}`,
    updatedTitle: `NSE Report 1C; active_clients.json written ${AC.doc.updated_at}` };
}

function acMonthPicker(id) {
  return `<label class="rx-lbl" for="${id}">Month</label><select id="${id}" class="ac-select">${acPickable().map(m =>
    `<option value="${m}"${m === AC.month ? ' selected' : ''}>${acMonthLong(m)}</option>`).join('')}</select>`;
}

// Changing the month redraws this tab now and the others when they are next shown
function acOnMonth(el, id, tab) {
  el.querySelector('#' + id)?.addEventListener('change', e => {
    AC.month = e.target.value;
    AC.built = {};
    acShow(tab);
    document.getElementById(id)?.focus();
  });
}

const AC_SOURCE = 'Source: NSE Report 1C, by trading member. Active = traded at least once in the last 12 months (cash, F&amp;O, currency or commodity).';

// ═══════════════════════════════════════════════════════════════
// TAB 1: ACTIVE CLIENTS
// ═══════════════════════════════════════════════════════════════

function acKpisHTML() {
  const doc = AC.doc, i = acIndex(doc, AC.month), t = acTotal(doc, AC.month), b = acBridge(doc, AC.month, 'd1');
  const streak = acStreak(doc, doc.months.map(m => m.total), i);
  const kpi = (label, d, sub) => rxKpi(label, d ? `<span class="${acCls(d.net)}">${acSigned(d.net, acShort)}</span>` : '—',
    d ? `${acSignedPct(d.pct, 2)} ${sub}` : 'no exchange total to compare with');
  const fy = acHorizons(AC.month).fy;
  const j5 = acIndex(doc, acHorizons(AC.month).d12), top5 = acTopShare(doc, i, 5);
  let breadth = ['—', 'the month before is not on file'];
  if (b) {
    const big = b.parts.filter(p => p.from >= AC_MIN_BASE);
    breadth = [`<span class="rx-up">▲ ${big.filter(p => p.net > 0).length}</span> <span class="rx-dn">▼ ${big.filter(p => p.net < 0).length}</span>`, `gained / lost clients, of brokers with ${fmtNum(AC_MIN_BASE, 0)}+`];
  }
  return rxKpis([
    rxKpi('NSE active clients', acTotalText(doc, i, acShort), t.clients == null ? (doc.months[i].total_about ? `from ${escHtml(doc.months[i].total_about.from)}; NSE’s exact total is not on file` : acIsList(doc.months[i]) ? 'from a public copy of NSE’s list: larger brokers only, no total' : 'NSE’s file gave no exchange-wide total') : `${acNum(t.clients)} at ${rxDate(doc.months[i].as_of)}`, { accent: true }),
    kpi('Net change, month', t.d1, streak.n > 1 ? `· ${streak.n} months ${streak.dir > 0 ? 'up' : 'down'} in a row` : 'on the month'),
    kpi('Since March', t.fy, `vs ${acMonthLong(fy)}`),
    kpi('Over a year', t.d12, `vs ${acMonthLong(acHorizons(AC.month).d12)}`),
    rxKpi('Five largest brokers', acPct(top5), j5 < 0 || acTopShare(doc, j5, 5) == null || top5 == null ? 'of all active clients' : `of the total · ${acPp(top5 - acTopShare(doc, j5, 5), 1)} over a year`),
    rxKpi('Brokers, on the month', breadth[0], breadth[1]),
  ], 'NSE active clients');
}

// The largest gainer's part of a year's additions. Dividing its gain by NSE's net change instead
// overstates it, because the net change is after other brokers' losses.
function acGrossHTML(doc, month) {
  const b = acBridge(doc, month, 'd12'), top = b?.parts[0];
  if (!top || top.net <= 0) return '';
  const lost = b.losers ? ` and ${b.losers} lost ${acShort(-b.lost)}` : '';
  return `<p class="ac-gross">Over a year, of the brokers listed in both months, ${b.gainers} added ${acShort(b.added)} clients${lost}. <b>${escHtml(top.name)}</b> added the most, ${acShort(top.net)}: <b>${acPct(top.net / b.added, 0)} of all additions</b>.${b.total && b.total.net > 0 && b.total.net < b.added ? ` NSE’s net change (${acSigned(b.total.net, acShort)}) is after the losses, so dividing a broker’s gain by it overstates its share.` : ''}</p>`;
}

const AC_COLS = {
  clients: r => r.clients, share: r => r.share, d1: r => r.d1?.net, d1p: r => r.d1?.pct, d3: r => r.d3?.net,
  fy: r => r.fy?.net, d12: r => r.d12?.net, d12p: r => r.d12?.pct, name: r => r.name.toLowerCase(),
};

// Rows sorted by a league column; a broker without the figure goes last either way
function acSort(rows, key, dir) {
  const get = AC_COLS[key];
  return [...rows].sort((a, b) => {
    const x = get(a), y = get(b);
    if (x == null || y == null) return (x == null) - (y == null) || a.rank - b.rank;
    return (x < y ? -1 : x > y ? 1 : 0) * dir || a.rank - b.rank;
  });
}

function acLeagueHTML() {
  const doc = AC.doc, i = acIndex(doc, AC.month), all = acLeague(doc, AC.month), t = acTotal(doc, AC.month);
  const find = AC.find.trim().toLowerCase();
  const hits = acSort(find ? all.filter(r => `${r.name} ${r.member}`.toLowerCase().includes(find)) : all, AC.sort.key, AC.sort.dir);
  const shown = hits.slice(0, AC.limit || hits.length);
  const h = acHorizons(AC.month);
  const th = (key, label, cls = '', title = '') => {
    const on = AC.sort.key === key;
    return `<th scope="col" class="${cls}"${on ? ` aria-sort="${AC.sort.dir < 0 ? 'descending' : 'ascending'}"` : ''}${title ? ` title="${escHtml(title)}"` : ''}><button type="button" class="ac-sort" data-sort="${key}">${label}</button></th>`;
  };
  const net = (d, cls = '') => `<td class="${d ? acCls(d.net) : 'ac-none'} ${cls}">${d ? acSigned(d.net) : '—'}</td>`;
  const pct = (d, cls = '') => `<td class="${d ? acCls(d.net) : 'ac-none'} ${cls}">${d ? acSignedPct(d.pct) : '—'}</td>`;
  const move = r => {
    if (r.rankBefore == null || r.rankBefore === r.rank) return '';
    const up = r.rank < r.rankBefore;
    return ` <span class="ac-rk ${up ? 'rx-up' : 'rx-dn'}" title="Rank ${r.rankBefore} a month earlier">${up ? '▲' : '▼'}${Math.abs(r.rank - r.rankBefore)}</span>`;
  };
  const from = Math.max(0, acIndex(doc, h.d12) >= 0 ? acIndex(doc, h.d12) : i - 12);
  const series = new Map(doc.brokers.map(b => [b.key, b.clients]));
  const body = shown.map(r => `<tr class="ac-row" data-ac="${escHtml(r.key)}">
    <td class="ac-rank">${r.rank}${move(r)}</td>
    <td class="rx-l ac-name"><button type="button" class="ac-open" title="${escHtml(r.member)}">${escHtml(r.name)}</button></td>
    <td class="rx-strong">${acNum(r.clients)}</td><td>${acPct(r.share, 2)}</td>
    ${net(r.d1)}${pct(r.d1)}${net(r.d3, 'ac-ph')}${net(r.fy, 'ac-ph')}${net(r.d12)}${pct(r.d12, 'ac-ph')}
    <td class="ac-ph">${acSpark(series.get(r.key).slice(from, i + 1))}</td></tr>`).join('');
  const foot = `<tr class="rx-sub"><td></td><td class="rx-l">NSE total</td><td>${acTotalText(doc, i)}</td><td>${t.clients == null ? '—' : '100 %'}</td>
    ${net(t.d1)}${pct(t.d1)}${net(t.d3, 'ac-ph')}${net(t.fy, 'ac-ph')}${net(t.d12)}${pct(t.d12, 'ac-ph')}
    <td class="ac-ph">${acSpark(doc.months.slice(from, i + 1).map(m => m.total))}</td></tr>`;
  return {
    html: shown.length ? `<table class="rx-table ac-table"><thead>
      <tr><th scope="col" rowspan="2">#</th>${th('name', 'Broker', 'rx-l').replace('<th', '<th rowspan="2"')}<th colspan="2" scope="colgroup" class="ac-grp">${acMonthLong(AC.month)}</th>
        <th colspan="2" scope="colgroup" class="ac-grp">On the month</th><th scope="colgroup" class="ac-grp ac-ph">3 months</th><th scope="colgroup" class="ac-grp ac-ph">Since March</th>
        <th colspan="2" scope="colgroup" class="ac-grp">Over a year</th><th scope="col" rowspan="2" class="ac-ph">12 months</th></tr>
      <tr>${th('clients', 'Clients')}${th('share', 'Share')}${th('d1', 'Net')}${th('d1p', '%')}${th('d3', 'Net', 'ac-ph', `vs ${acMonthLong(h.d3)}`)}${
        th('fy', 'Net', 'ac-ph', `vs ${acMonthLong(h.fy)}`)}${th('d12', 'Net', '', `vs ${acMonthLong(h.d12)}`)}${th('d12p', '%', 'ac-ph')}</tr>
      </thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>`
      : '<div class="rx-empty"><b>No broker by that name</b>NSE lists a member only in years it had a complaint or an entry in the report.</div>',
    count: `${shown.length} of ${find ? `${hits.length} found` : `${all.length} brokers listed`}`,
  };
}

// Months on a chart: the last n of the data (0 = every monthly point)
function acChartMonths(n) {
  const doc = AC.doc, first = doc.months.findIndex((m, i) => i > 0 && acPrev(doc, i).gap <= 6);
  const end = acIndex(doc, AC.month);
  const from = n ? doc.months.findIndex(m => m.month >= acShift(AC.month, -n)) : first;
  return doc.months.slice(Math.max(from, first), end + 1).map((m, k) => ({ ...m, i: Math.max(from, first) + k }));
}

// Calendar axis: one slot per month, so a month that was never kept shows as a gap
function acSlots(ms) {
  const out = [];
  for (let m = ms[0].month; m <= ms[ms.length - 1].month; m = acShift(m, 1)) out.push(m);
  return out;
}

function acDrawTotals(keyPrefix, ids, seriesOf) {
  const ms = acChartMonths(+AC.chartRange), slots = acSlots(ms), by = new Map(ms.map(m => [m.month, m]));
  const level = slots.map(s => (by.has(s) ? seriesOf(by.get(s).i) : null));
  const steps = slots.map(s => {
    const m = by.get(s);
    const p = m && seriesOf(m.i) != null && acBefore(AC.doc, AC.doc.months.map((_, i) => seriesOf(i)), m.i);
    return p ? { ...(acDelta(seriesOf(m.i), seriesOf(p.i)) || {}), gap: p.gap } : null;
  });
  const labels = slots.map(acMonthLabel);
  const x = { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 9 } };
  rxChart(`${keyPrefix}-level`, ids[0], 230, {
    type: 'line',
    data: { labels, datasets: [{ data: level, borderColor: RX.ink, backgroundColor: RX.ink, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, spanGaps: true, tension: 0 }] },
    options: { maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { callbacks: { label: c => `${acNum(c.parsed.y)} active clients` } } },
      scales: { x, y: { ticks: { callback: acTick } } } },
  });
  rxChart(`${keyPrefix}-net`, ids[1], 230, {
    type: 'bar',
    data: { labels, datasets: [{ data: steps.map(s => (s?.net == null ? null : s.net / s.gap)), backgroundColor: steps.map(s => rxAlpha(s?.net >= 0 ? RX.add : RX.deduct, s?.gap > 1 ? 0.45 : 1)), borderRadius: 2, maxBarThickness: 18 }] },
    options: { maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { callbacks: { label: c => { const s = steps[c.dataIndex]; return `${acSigned(s.net)} (${acSignedPct(s.pct, 2)})`; },
        footer: c => { const g = steps[c[0]?.dataIndex]?.gap; return g > 1 ? `over ${g} months (bar: a month’s average); no figure for the months between` : ''; } } } },
      scales: { x, y: { ticks: { callback: v => acSigned(v, acTick) } } } },
  });
}

function acChartPair(title, ids, metas = ['', '']) {
  return `<div class="rx-row">
    ${rxPanel({ title, meta: metas[0], cls: 'rx-col-half', body: `<div class="rx-pb">${rxCanvas(ids[0])}</div>` })}
    ${rxPanel({ title: 'Net additions by month', meta: metas[1] || 'pale = a month’s average over a gap', cls: 'rx-col-half', body: `<div class="rx-pb">${rxCanvas(ids[1])}</div>` })}
  </div>`;
}

function acBuildClients(el) {
  el.innerHTML = `<div class="rx">
    <div class="rx-bar" role="toolbar" aria-label="Active clients controls">
      <div class="rx-grp">${acMonthPicker('acMonth1')}</div>
      <div class="rx-grp"><span class="rx-lbl">Charts</span>${rxSeg('acRange', [['12', '1Y'], ['36', '3Y'], ['0', 'All']], AC.chartRange, 'Chart range')}</div>
      <p class="rx-foot">${AC_SOURCE}</p>
    </div>
    ${acKpisHTML()}
    ${acGrossHTML(AC.doc, AC.month)}
    ${acChartPair('NSE active clients', ['acTotalChart', 'acNetChart'])}
    ${rxPanel({ title: 'Brokers', meta: '<span data-ac-el="count"></span>',
      right: `<input type="search" class="ac-find" placeholder="Find a broker" aria-label="Find a broker" value="${escHtml(AC.find)}">${rxSeg('acLimit', [['25', 'Top 25'], ['50', '50'], ['0', 'All']], AC.limit, 'Brokers shown')}`,
      body: '<div class="rx-scroll" data-ac-el="league"></div>',
      foot: '— the broker is not in the list of the month compared with. Sort by any column; select a broker for its month-by-month history.' })}
  </div>`;
  const draw = () => {
    const t = acLeagueHTML();
    el.querySelector('[data-ac-el="league"]').innerHTML = t.html;
    el.querySelector('[data-ac-el="count"]').textContent = t.count;
  };
  const charts1 = () => acDrawTotals('brk-all-total', ['acTotalChart', 'acNetChart'], i => AC.doc.months[i].total);
  draw(); charts1();
  acOnMonth(el, 'acMonth1', 'clients');
  rxOnSeg(el, 'acRange', v => { AC.chartRange = v; charts1(); });
  rxOnSeg(el, 'acLimit', v => { AC.limit = +v; draw(); });
  el.querySelector('.ac-find').addEventListener('input', e => { AC.find = e.target.value; draw(); });
  el.onclick = e => {
    const s = e.target.closest('.ac-sort');
    if (s) {
      const key = s.dataset.sort;
      AC.sort = { key, dir: AC.sort.key === key ? -AC.sort.dir : key === 'name' ? 1 : -1 };
      draw();
      el.querySelector(`.ac-sort[data-sort="${key}"]`)?.focus();
      return;
    }
    acOpenFrom(e);
  };
}

// ── One broker, in the side drawer
function acOpenFrom(e) {
  const row = e.target.closest('tr[data-ac]');
  if (row) acOpenBroker(row.dataset.ac);
}

function acOpenBroker(key) {
  const doc = AC.doc, b = doc.brokers.find(x => x.key === key);
  if (!b) return;
  const rows = [];
  for (let i = doc.months.length - 1; i > 0; i--) {
    const p = acPrev(doc, i);
    if (b.clients[i] == null || p.gap > 12) continue;
    const d = acDelta(b.clients[i], b.clients[p.i]);
    rows.push(`<tr><td class="rx-l">${acMonthLabel(doc.months[i].month)}${acListMark(doc.months[i])}</td><td class="rx-strong">${acNum(b.clients[i])}</td><td>${acPct(acShare(b.clients[i], doc.months[i].total), 2)}</td>
      <td class="${d ? acCls(d.net) : 'ac-none'}">${d ? acSigned(d.net) : '—'}${d && p.gap > 1 ? acGapMark(p.gap) : ''}</td><td class="${d ? acCls(d.net) : 'ac-none'}">${d ? acSignedPct(d.pct) : '—'}</td></tr>`);
  }
  openRxDrawer({ title: escHtml(b.name), body: `<div class="rx ac-drawer">
    <p class="rx-foot">${escHtml(b.member)}</p>
    <div class="rx-lbl">Active clients</div>${rxCanvas('acOneChart')}
    <div class="rx-lbl">Net additions by month</div>${rxCanvas('acOneNet')}
    <div class="rx-scroll"><table class="rx-table"><thead><tr><th scope="col" class="rx-l">Month</th><th scope="col">Clients</th><th scope="col">Share</th><th scope="col">Net</th><th scope="col">%</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
    <p class="rx-foot">† change over more than one month: NSE’s files for the months between were not kept. ${AC_LIST_NOTE}</p></div>`,
    onClose: () => ['brk-all-one-level', 'brk-all-one-net'].forEach(k => { if (charts[k]) { charts[k].destroy(); delete charts[k]; } }) });
  acDrawTotals('brk-all-one', ['acOneChart', 'acOneNet'], i => b.clients[i]);
}

function acGapMark(gap, why = 'NSE’s files for the months between were not kept') { return `<span class="ac-dag" title="Over ${gap} months: ${why}">†</span>`; }
const AC_LIST_NOTE = '‡ from TradingQnA members’ copy of NSE’s list: larger brokers only. ';
function acListMark(m) { return acIsList(m) ? '<span class="ac-dag" title="From a public copy of NSE’s list: larger brokers only">‡</span>' : ''; }

// ═══════════════════════════════════════════════════════════════
// TAB 2: PERIOD LEDGER
// ═══════════════════════════════════════════════════════════════

function acPeriodLabel(sec, key) {
  const [y, m] = key.split('-').map(Number), fy = m >= 4 ? y + 1 : y;
  return sec === 'fy' ? `FY ${fy}` : sec === 'q' ? `Q${Math.floor((m + 8) % 12 / 3) + 1} FY ${fy}` : acMonthLong(key);
}

function acLakh(v) { return (v / 1e5).toFixed(2); }

function acLedgerTable(name, rows, periods, { total = false } = {}) {
  const doc = AC.doc, num = (v, cls = '') => `<span class="xl-num${cls && ` ${cls}`}">${v}</span>`;
  const chip = v => (v == null ? '<span class="xl-chg xl-neu">—</span>'
    : `<span class="xl-chg ${Math.abs(v) < 0.0005 ? 'xl-neu' : v > 0 ? 'xl-pos' : 'xl-neg'}">${acSignedPct(v).replace(' %', '%')}</span>`);
  return `<table class="xl-period-table ac-ledger"><colgroup><col class="ac-l-per"><col class="ac-l-val"><col class="ac-l-net"><col class="ac-l-chg"></colgroup>${
    AC_LEDGER.map(([sec, head]) => `<tbody class="xl-sec"><tr class="xl-col-hdr"><td>${head}</td><td>Lakh</td><td>Net</td><td>% chg</td></tr>${
      rows[sec].map((r, n) => `<tr${n ? '' : ' class="xl-r-cur"'}><td><select class="xl-row-sel" data-ac-pick="${sec}" data-ac-row="${n}" aria-label="${escHtml(name)}, ${head.replace('&gt;&gt;', '').toLowerCase()} row ${n + 1}">${
        periods[sec].slice().reverse().map(p => `<option value="${p.key}"${p.key === r.key ? ' selected' : ''}>${acPeriodLabel(sec, p.key)}</option>`).join('')}</select></td><td${
        r.value == null ? '' : ` title="${acNum(r.value)} at ${rxDate(doc.months[r.i].as_of)}"`}>${num(total ? acTotalText(doc, r.i, acLakh) : r.value == null ? '—' : acLakh(r.value))}</td><td${
        r.net == null ? '' : ` title="${acSigned(r.net)}"`}>${Math.abs(r.net) < 500 && r.net != null ? num('0.00') : num(acSigned(r.net, acLakh), acCls(r.net))}</td><td>${n ? chip(r.chg) : ''}</td></tr>`).join('')}</tbody>`).join('')}</table>`;
}

function acLedgerHTML() {
  const doc = AC.doc, end = acIndex(doc, AC.month), periods = acPeriods(doc, AC.month), totals = doc.months.map(m => m.total);
  const league = acLeague(doc, AC.month).slice(0, AC.ledger), of = new Map(doc.brokers.map(b => [b.key, b.clients]));
  const series = league.map(r => of.get(r.key));
  const counts = c => (i, j) => ({ now: c[i], was: j == null ? null : c[j] });
  const tables = [{ name: 'NSE total', at: counts(totals), total: true }]
    .concat(league.map((r, n) => ({ name: r.name, key: r.key, share: r.share, at: counts(series[n]) })),
      { name: 'All other brokers', share: acShare(acOthers(doc, series, end, null).now, totals[end]), at: (i, j) => acOthers(doc, series, i, j) })
    .map(t => ({ ...t, rows: acLedger(doc, AC.month, t.at, AC.picks) }));
  const shown = Object.values(tables[0].rows).flat();
  const running = ['fy', 'q'].filter(s => periods[s][periods[s].length - 1].key !== AC.month).map(s => acPeriodLabel(s, periods[s][periods[s].length - 1].key));
  return {
    html: `<div class="mcl"><div class="mcl-grid">${tables.map(t => `<div class="xl-segment"><div class="xl-seg-header">${
      t.key ? `<button type="button" class="ac-open" data-ac-broker="${escHtml(t.key)}">${escHtml(t.name)}</button>` : t.name}${
      t.share == null ? '' : `<span class="xl-seg-unit" title="Share of NSE’s total at ${acMonthLong(AC.month)}">${acPct(t.share, 2)} of NSE</span>`}</div><div class="mcl-scroll">${acLedgerTable(t.name, t.rows, periods, t)}</div></div>`).join('')}</div></div>`,
    foot: `${running.length ? `${running.join(' and ')} ${running.length > 1 ? 'run' : 'runs'} to ${acMonthLong(AC.month)}. ` : ''}Net = clients added less lost from the end of the period before. % chg = the top row of each section against that row: by default the periods before, and the same quarter and month a year earlier. Choosing a period changes that row in every table. — not published: the broker is not in that month’s list, or there is no exchange total. A broker missing from a period counts in “All other brokers” there, and at both ends of a change.${
      shown.some(r => doc.months[r.i].total == null && doc.months[r.i].total_about) ? ' ≈ a rounded total others reported.' : ''}`,
  };
}

function acBuildLedger(el) {
  el.innerHTML = `<div class="rx">
    <div class="rx-bar" role="toolbar" aria-label="Period ledger controls">
      <div class="rx-grp">${acMonthPicker('acMonth4')}</div>
      <div class="rx-grp"><span class="rx-lbl">Brokers</span>${rxSeg('acLedgerN', [['6', '6'], ['10', '10'], ['22', '22']], AC.ledger, 'Largest brokers shown')}</div>
      <p class="rx-foot">${AC_SOURCE}</p>
    </div>
    ${rxPanel({ title: 'Period ledger', meta: 'active clients at the period’s end · lakh', body: '<div class="rx-pb" data-ac-el="ledger"></div>', foot: '<span data-ac-el="ledgernote"></span>' })}
  </div>`;
  const box = el.querySelector('[data-ac-el="ledger"]');
  const draw = () => {
    const t = acLedgerHTML();
    box.innerHTML = t.html;
    el.querySelector('[data-ac-el="ledgernote"]').textContent = t.foot;
  };
  draw();
  acOnMonth(el, 'acMonth4', 'ledger');
  rxOnSeg(el, 'acLedgerN', v => { AC.ledger = +v; draw(); });
  box.onchange = e => {
    const s = e.target.closest('select[data-ac-pick]');
    if (!s) return;
    const { acPick: sec, acRow: row } = s.dataset, all = () => [...box.querySelectorAll(`select[data-ac-pick="${sec}"][data-ac-row="${row}"]`)];
    const at = all().indexOf(s), picks = AC.picks[sec].slice();
    picks[+row] = s.value;
    AC.picks = { ...AC.picks, [sec]: picks };
    draw();
    all()[at]?.focus();
  };
  box.onclick = e => {
    const b = e.target.closest('[data-ac-broker]');
    if (b) acOpenBroker(b.dataset.acBroker);
  };
}

// ═══════════════════════════════════════════════════════════════
// TAB 3: MONTH BY MONTH
// ═══════════════════════════════════════════════════════════════

const AC_MEASURES = [['net', 'Net additions'], ['pct', '% change'], ['clients', 'Clients'], ['share', 'Share']];

// Brokers × months, newest month first; the rows below the brokers add up to NSE's total
function acMatrixHTML() {
  const doc = AC.doc, end = acIndex(doc, AC.month), n = +AC.span, measure = AC.measure;
  const first = doc.months.findIndex(m => m.month > acShift(AC.month, -n));
  const cols = [];
  for (let i = end; i >= Math.max(first, 1); i--) cols.push({ at: i, j: acPrev(doc, i).i, gap: acPrev(doc, i).gap });
  const league = acLeague(doc, AC.month).slice(0, AC.rows);
  const series = new Map(doc.brokers.map(b => [b.key, b.clients]));
  const totals = doc.months.map(m => m.total);
  // A row is a function (month index, earlier index or null) → its counts { now, was }
  const counts = c => (i, j) => ({ now: c[i], was: j == null ? null : c[j] });
  const shown = league.map(r => series.get(r.key));
  const others = (i, j) => acOthers(doc, shown, i, j);
  const moved = (f, i, j) => {
    const { now, was } = f(i, j);
    if (measure === 'share') return acDiff(acShare(now, totals[i]), acShare(was, totals[j]));
    const d = acDelta(now, was);
    return d && (measure === 'pct' ? d.pct : d.net);
  };
  const val = (f, c) => (measure === 'clients' ? f(c.at, null).now : measure === 'share' ? acShare(f(c.at, null).now, totals[c.at]) : moved(f, c.at, c.j));
  const fmt = v => (measure === 'net' ? acSigned(v) : measure === 'pct' ? acSignedPct(v) : measure === 'clients' ? acNum(v) : acPct(v, 2));
  // full tint at the 95th percentile of the moves shown in the same row group
  const moves = league.flatMap(r => cols.map(c => Math.abs(moved(counts(series.get(r.key)), c.at, c.j) || 0))).sort((a, b) => a - b);
  const max = moves[Math.floor(moves.length * 0.95)] || 1;
  const base = cols.length ? cols[cols.length - 1].j : 0;
  const sum = f => {
    const v = moved(f, end, base);
    return v == null ? '<td class="ac-none ac-sum">—</td>'
      : `<td class="ac-sum ${acCls(v)}">${measure === 'share' ? acPp(v) : measure === 'pct' ? acSignedPct(v) : acSigned(v)}</td>`;
  };
  // `back`: the months changes are measured from, where that is not the month before
  const row = (name, f, { cls = '', key = '', tint = true, back = () => null, none = () => '—' } = {}) => `<tr class="${cls}"${key ? ` data-ac="${escHtml(key)}"` : ''}>
    <td class="rx-l ac-name">${key ? `<button type="button" class="ac-open">${escHtml(name)}</button>` : name}</td>${sum(f)}${cols.map(col => {
      const p = back(col), c = p ? { ...col, j: p.i } : col;
      const v = val(f, c), mv = moved(f, c.at, c.j), { now, was } = f(c.at, c.j);
      if (v == null) return `<td class="ac-none">${none(c)}</td>`;
      const title = mv == null ? '' : ` title="${escHtml(`${name}, ${acMonthLong(doc.months[c.at].month)}: ${acNum(now)}, ${acSigned(now - was)} on ${acMonthLong(doc.months[c.j].month)}`)}"`;
      return `<td${tint && mv ? ` style="${acTint(mv, max)}"` : ''}${title}>${fmt(v)}${p && (measure === 'net' || measure === 'pct') ? acGapMark(p.gap, 'no exchange total for the months between') : ''}</td>`;
    }).join('')}</tr>`;
  // NSE's total skips the months without one
  const lastTotal = c => (totals[c.at] != null && totals[c.j] == null ? acBefore(doc, totals, c.at) : null);
  const html = `<table class="rx-table ac-matrix"><thead><tr><th scope="col" class="rx-l">Broker</th><th scope="col" class="ac-sum">${cols.length ? `Since ${acMonthLabel(doc.months[base].month)}` : ''}</th>${cols.map(c =>
    `<th scope="col">${acMonthLabel(doc.months[c.at].month)}${acListMark(doc.months[c.at])}${c.gap > 1 ? acGapMark(c.gap) : ''}</th>`).join('')}</tr></thead>
    <tbody>${league.map(r => row(r.name, counts(series.get(r.key)), { cls: 'ac-row', key: r.key })).join('')}</tbody>
    <tfoot>${row('All other brokers', others, { tint: false })}${row('NSE total', counts(totals), { cls: 'rx-sub', tint: false, back: lastTotal, none: c => (measure === 'clients' ? acTotalText(doc, c.at) : '—') })}</tfoot></table>`;
  return { html, gaps: cols.some(c => c.gap > 1 || (measure !== 'clients' && measure !== 'share' && lastTotal(c))), lists: cols.some(c => acIsList(doc.months[c.at])) };
}

function acMoversHTML(b) {
  if (!b) return '<div class="rx-empty"><b>No comparison</b>The month before is not on file.</div>';
  const gains = b.parts.slice(0, 10).filter(p => p.net > 0), losses = b.parts.slice(-10).reverse().filter(p => p.net < 0);
  const max = Math.max(1, ...gains.map(p => p.net), ...losses.map(p => -p.net));
  const list = (title, rows, sum, n) => `<div><div class="ac-mv-h"><b>${title}</b><span>${acSigned(sum)} across ${n} brokers</span></div><table class="rx-table ac-mv"><tbody>${rows.map(p =>
    `<tr class="ac-row" data-ac="${escHtml(p.key)}"><td class="rx-l ac-name"><button type="button" class="ac-open">${escHtml(p.name)}</button></td>
      <td class="ac-mv-bar"><span style="width:${(Math.abs(p.net) / max * 100).toFixed(1)}%;background:${p.net > 0 ? RX.add : RX.deduct}"></span></td>
      <td class="${acCls(p.net)}">${acSigned(p.net)}</td><td class="ac-ph">${acSignedPct(p.pct)}</td></tr>`).join('')}</tbody></table></div>`;
  return `<div class="ac-mv-grid">${list('Largest additions', gains, b.added, b.gainers)}${list('Largest reductions', losses, b.lost, b.losers)}</div>`;
}

function acBuildMonths(el) {
  el.innerHTML = `<div class="rx">
    <div class="rx-bar" role="toolbar" aria-label="Month by month controls">
      <div class="rx-grp">${acMonthPicker('acMonth2')}</div>
      <div class="rx-grp"><span class="rx-lbl">Show</span>${rxSeg('acMeasure', AC_MEASURES, AC.measure, 'Measure')}</div>
      <div class="rx-grp"><span class="rx-lbl">Months</span>${rxSeg('acSpan', [['6', '6M'], ['12', '12M'], ['24', '24M'], ['84', 'All']], AC.span, 'Months shown')}</div>
      <div class="rx-grp"><span class="rx-lbl">Brokers</span>${rxSeg('acRows', [['10', '10'], ['25', '25'], ['50', '50']], AC.rows, 'Brokers shown')}</div>
    </div>
    ${rxPanel({ title: `Additions and reductions in ${acMonthLong(AC.month)}`, meta: 'net change in each broker’s active clients on the month', body: acMoversHTML(acBridge(AC.doc, AC.month, 'd1')) })}
    ${rxPanel({ title: 'Month by month', meta: 'largest brokers first · green = clients added on the month, red = reduced, deeper = larger', body: '<div class="rx-scroll" data-ac-el="matrix"></div>',
      foot: '<span data-ac-el="gapnote"></span>— no figure: the broker is not in that month’s list (its clients are then in “All other brokers”), or there is no exchange total. Hover a cell for both counts; select a broker for its full history.' })}
    <p class="rx-foot">${AC_SOURCE}</p>
  </div>`;
  const draw = () => {
    const t = acMatrixHTML();
    el.querySelector('[data-ac-el="matrix"]').innerHTML = t.html;
    el.querySelector('[data-ac-el="gapnote"]').textContent = `${t.gaps ? '† change over more than one month: no figure for the months between. ' : ''}${t.lists ? AC_LIST_NOTE : ''}`;
  };
  draw();
  acOnMonth(el, 'acMonth2', 'months');
  rxOnSeg(el, 'acMeasure', v => { AC.measure = v; draw(); });
  rxOnSeg(el, 'acSpan', v => { AC.span = v; draw(); });
  rxOnSeg(el, 'acRows', v => { AC.rows = +v; draw(); });
  el.onclick = acOpenFrom;
}

// ═══════════════════════════════════════════════════════════════
// TAB 4: ANALYSIS
// ═══════════════════════════════════════════════════════════════

const AC_OVER = [['d1', 'Month'], ['d3', '3 months'], ['fy', 'Since March'], ['d12', 'A year']];

// Sentences read off the figures for the month and horizon on show
function acReadHTML() {
  const doc = AC.doc, i = acIndex(doc, AC.month), b = acBridge(doc, AC.month, AC.over), h = acHorizons(AC.month);
  const t = acTotal(doc, AC.month), out = [];
  if (!b || !b.total) return '<p>There is no exchange total for both ends of this period; pick another.</p>';
  const since = acMonthLong(h[AC.over]), top = b.parts[0], low = b.parts[b.parts.length - 1];
  const nm = p => `<b>${escHtml(p.name)}</b>`;
  out.push(`NSE’s active clients ${b.total.net >= 0 ? 'rose' : 'fell'} by <b>${acNum(Math.abs(b.total.net))}</b> (${acSignedPct(b.total.pct, 2)}) since ${since}: ${b.gainers} brokers added ${acNum(b.added)} and ${b.losers} lost ${acNum(-b.lost)}.`);
  if (top && top.net > 0) out.push(`${nm(top)} added the most, ${acNum(top.net)}: ${acPct(top.net / b.added, 0)} of all additions, against ${acPct(top.baseShare, 1)} of the clients at the start.`);
  if (low && low.net < 0) out.push(`${nm(low)} lost the most, ${acNum(-low.net)} (${acSignedPct(low.pct)}).`);
  const quick = b.parts.filter(p => p.from >= 100000 && p.pct != null).sort((a, c) => c.pct - a.pct)[0];
  if (quick && quick.pct > 0) out.push(`Among brokers with over 1 lakh clients at the start, ${nm(quick)} grew fastest, ${acSignedPct(quick.pct)}.`);
  const j = acIndex(doc, h[AC.over]), s3 = acTopShare(doc, i, 3) - acTopShare(doc, j, 3);
  out.push(`The three largest hold ${acPct(acTopShare(doc, i, 3))} of active clients, ${acPp(s3, 1)} since ${since}.`);
  const peak = doc.months.slice(0, i + 1).reduce((a, m) => (m.total > a.total ? m : a));
  out.push(peak.month === AC.month ? 'The total is at its highest month on file.' : `The total is ${acPct(1 - t.clients / peak.total)} below its highest month on file, ${acMonthLong(peak.month)} (${acShort(peak.total)}).`);
  return `<ul class="ac-read">${out.map(x => `<li>${x}</li>`).join('')}</ul>`;
}

// Share of the clients at the start against share of the change, the largest brokers by either
function acContribHTML() {
  const b = acBridge(AC.doc, AC.month, AC.over);
  if (!b || !b.total) return '<div class="rx-empty"><b>No comparison</b>There is no exchange total for both ends of this period.</div>';
  const pick = [...b.parts].sort((x, y) => Math.abs(y.net) - Math.abs(x.net)).slice(0, 12).sort((x, y) => y.net - x.net);
  const left = b.total.net - pick.reduce((s, p) => s + p.net, 0);
  const now = acTotal(AC.doc, AC.month).clients;
  const tr = (name, net, pct, was, is, key = '') => `<tr${key ? ` class="ac-row" data-ac="${escHtml(key)}"` : ''}><td class="rx-l ac-name">${key ? `<button type="button" class="ac-open">${escHtml(name)}</button>` : name}</td>
    <td class="${acCls(net)}">${acSigned(net)}</td><td class="${acCls(net)}">${acSignedPct(pct)}</td><td class="ac-ph">${acPct(was, 2)}</td><td>${acPct(is, 2)}</td><td class="${acCls(is - was)}">${acPp(is - was)}</td></tr>`;
  const wasLeft = 1 - pick.reduce((s, p) => s + p.baseShare, 0), isLeft = 1 - pick.reduce((s, p) => s + p.share, 0);
  return `<div class="rx-scroll"><table class="rx-table"><thead><tr><th scope="col" class="rx-l">Broker</th><th scope="col">Net change</th><th scope="col">%</th><th scope="col" class="ac-ph">Share then</th><th scope="col">Share now</th><th scope="col">Share change</th></tr></thead>
    <tbody>${pick.map(p => tr(p.name, p.net, p.pct, p.baseShare, p.share, p.key)).join('')}</tbody>
    <tfoot>${tr('All other brokers', left, left / (wasLeft * b.total.from), wasLeft, isLeft)}<tr class="rx-sub"><td class="rx-l">NSE total</td><td class="${acCls(b.total.net)}">${acSigned(now - b.total.from)}</td><td class="${acCls(b.total.net)}">${acSignedPct(b.total.pct)}</td><td class="ac-ph">100 %</td><td>100 %</td><td></td></tr></tfoot></table></div>`;
}

function acDrawShares() {
  const doc = AC.doc, ms = acChartMonths(+AC.chartRange), slots = acSlots(ms), by = new Map(ms.map(m => [m.month, m.i]));
  const labels = slots.map(acMonthLabel);
  const opts = digits => ({ maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
    plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.parsed.y.toFixed(digits)} %` } } },
    scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 9 } }, y: { ticks: { callback: v => `${v} %` } } } });
  const line = (label, color, f) => ({ label, data: slots.map(s => (by.has(s) ? f(by.get(s)) : null)), borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, spanGaps: true, tension: 0 });
  const pct = v => (v == null ? null : v * 100);
  rxChart('brk-all-share', 'acShareChart', 280, { type: 'line', options: opts(2), data: { labels, datasets: AC_LINES.map(([key, color]) => {
    const b = doc.brokers.find(x => x.key === key);
    return b && line(b.name, color, i => pct(acShare(b.clients[i], doc.months[i].total)));
  }).filter(Boolean) } });
  rxChart('brk-all-conc', 'acConcChart', 280, { type: 'line', options: opts(1), data: { labels, datasets: [
    line('Ten largest', RX.seq[1], i => pct(acTopShare(doc, i, 10))), line('Five largest', RX.seq[3], i => pct(acTopShare(doc, i, 5))), line('Three largest', RX.seq[4], i => pct(acTopShare(doc, i, 3)))] } });
}

function acYearsHTML() {
  return `<div class="rx-scroll"><table class="rx-table"><thead><tr><th scope="col" class="rx-l">At 31 March</th><th scope="col">Active clients</th><th scope="col">Net in the year</th><th scope="col">%</th><th scope="col" class="rx-l">Largest broker</th><th scope="col">Its share</th><th scope="col">Five largest</th></tr></thead>
    <tbody>${acYears(AC.doc).reverse().map(y => `<tr><td class="rx-l">${y.fy} <span class="ac-none">(FY ${y.fy})</span></td><td class="rx-strong">${acNum(y.total)}</td><td class="${y.d ? acCls(y.d.net) : 'ac-none'}">${y.d ? acSigned(y.d.net) : '—'}</td>
      <td class="${y.d ? acCls(y.d.net) : 'ac-none'}">${y.d ? acSignedPct(y.d.pct) : '—'}</td><td class="rx-l">${escHtml(y.leader)}</td><td>${acPct(y.leaderShare)}</td><td>${acPct(y.top5)}</td></tr>`).join('')}</tbody></table></div>`;
}

function acAboutHTML() {
  const doc = AC.doc, monthly = doc.months.filter((m, i) => i > 0 && acPrev(doc, i).gap <= 6);
  const have = new Set(monthly.map(m => m.month));
  const missing = acSlots(monthly).filter(m => !have.has(m));
  const noTotal = doc.months.filter(m => m.total_rows_only != null), lists = doc.months.filter(acIsList), about = doc.months.filter(m => m.total_about);
  return `<div class="rx-pb ac-about"><ul>
    <li><b>Active client:</b> one who traded at least once in the last twelve months in cash, F&amp;O, currency or commodity. A client with two brokers counts at both.</li>
    <li><b>Net additions are not account openings.</b> They are clients whose first trade in a year came this month, less clients whose last trade is now over a year old. A fall can therefore reflect a busy month a year ago dropping out as much as weak trading now.</li>
    <li><b>Small brokers come and go.</b> NSE’s file lists members in its complaints report, not every member, so a small broker can be missing (—) for months, mostly early in a financial year. The NSE total is NSE’s own and includes members not listed.</li>
    <li><b>Renamed companies are joined</b> (RKSV and Upstox, NextBillion and Groww, Moneylicious and Raise / Dhan, Angel Broking and Angel One, and others), from a hand-kept list.</li>
    <li><b>History:</b> NSE overwrites one file each month. Past months come from the Internet Archive’s copies of NSE’s file, or of the web page with the same table; years before FY 2021 have March only.${missing.length ? ` No file could be had for ${missing.map(acMonthLabel).join(', ')}.` : ''}</li>${lists.length ? `
    <li><b>${lists.map(m => acMonthLabel(m.month)).join(', ')} (‡)</b> come from the lists TradingQnA members copied from NSE’s file each month, because no copy of the file itself could be had. Every count that can be checked against the month before or after agrees; the smallest brokers are not in them, nor the exchange total${lists.filter(m => m.total != null).map(m => ` (${acMonthLabel(m.month)}’s is from NSE’s archived web page)`).join('')}.</li>` : ''}${noTotal.length ? `
    <li><b>No exchange total for ${noTotal.map(m => acMonthLabel(m.month)).join(', ')}.</b> NSE printed the sum of the listed brokers there instead, so the total, shares and the change in the total are left out; brokers’ own counts stand.</li>` : ''}${about.length ? `
    <li><b>≈ marks a total NSE’s file did not give us,</b> as others reported it or worked out from brokers’ published shares. It is rounded, so no share or change is worked out from it: ${about.map(m => `<a href="${escHtml(m.total_about.url)}" target="_blank" rel="noopener">${acMonthLabel(m.month)}</a>`).join(', ')}.</li>` : ''}
  </ul></div>`;
}

function acBuildAnalysis(el) {
  const legend = rxLegend(AC_LINES.map(([key, color]) => ({ label: escHtml((AC.doc.brokers.find(b => b.key === key) || {}).name || ''), color, kind: 'line' })).filter(x => x.label));
  const conc = rxLegend([{ label: 'Ten largest', color: RX.seq[1], kind: 'line' }, { label: 'Five', color: RX.seq[3], kind: 'line' }, { label: 'Three', color: RX.seq[4], kind: 'line' }]);
  el.innerHTML = `<div class="rx">
    <div class="rx-bar" role="toolbar" aria-label="Analysis controls">
      <div class="rx-grp">${acMonthPicker('acMonth3')}</div>
      <div class="rx-grp"><span class="rx-lbl">Change over</span>${rxSeg('acOver', AC_OVER, AC.over, 'Change over')}</div>
      <div class="rx-grp"><span class="rx-lbl">Charts</span>${rxSeg('acRange3', [['12', '1Y'], ['36', '3Y'], ['0', 'All']], AC.chartRange, 'Chart range')}</div>
    </div>
    <div class="rx-row">
      ${rxPanel({ title: 'What the figures say', cls: 'rx-col-narrow', body: '<div class="rx-pb" data-ac-el="read"></div>' })}
      ${rxPanel({ title: 'Who moved the total', meta: 'the 12 largest moves; parts add up to NSE’s total', cls: 'rx-col-wide', body: '<div data-ac-el="contrib"></div>' })}
    </div>
    <div class="rx-row">
      ${rxPanel({ title: 'Share of active clients', cls: 'rx-col-half', body: `<div class="rx-pb">${legend}${rxCanvas('acShareChart')}</div>` })}
      ${rxPanel({ title: 'Concentration', meta: 'share held by the largest brokers', cls: 'rx-col-half', body: `<div class="rx-pb">${conc}${rxCanvas('acConcChart')}</div>` })}
    </div>
    ${rxPanel({ title: 'By financial year', body: acYearsHTML() })}
    ${rxPanel({ title: 'Reading these figures', body: acAboutHTML() })}
    <p class="rx-foot">${AC_SOURCE}</p>
  </div>`;
  const draw = () => {
    el.querySelector('[data-ac-el="read"]').innerHTML = acReadHTML();
    el.querySelector('[data-ac-el="contrib"]').innerHTML = acContribHTML();
  };
  draw(); acDrawShares();
  acOnMonth(el, 'acMonth3', 'analysis');
  rxOnSeg(el, 'acOver', v => { AC.over = v; draw(); });
  rxOnSeg(el, 'acRange3', v => { AC.chartRange = v; acDrawShares(); });
  el.onclick = acOpenFrom;
}

registerBrokerView({
  id: 'all',
  label: 'All brokers',
  tabs: Object.entries(AC_TABS).map(([id, t]) => ({ id, label: t.label, icon: t.icon })),
  titles: Object.fromEntries(Object.entries(AC_TABS).map(([id, t]) => [id, t.title])),
  load: acLoad,
  build: acBuild,
  onShow: acShow,
  meta: acMeta,
});
