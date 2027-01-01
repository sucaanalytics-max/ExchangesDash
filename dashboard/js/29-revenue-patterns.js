// dashboard/js/29-revenue-patterns.js — the cards under the Revenue Summary table (Exchanges mode).
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// REVENUE PATTERNS — below the Revenue Summary table: "Week by week" beside "Expiry days"
// (NSE, BSE), "Early vs late in the month" (MCX, and NSE + BSE / All as a small table, as
// a card; NSE and BSE as a one-line fold), and "How the figures are counted". Each opens
// on a sentence and a chart, with a short table behind a Chart | Table switch.
// Everything follows the open segment (Total / Options / Futures / Cash) and the ₹ ADR |
// Contracts toggle: revPatternRows hands the chosen figure to the week, expiry and
// month-phase models as total_rev, without modelled days.
// The full panels stay on the page, closed until their link is pressed: the week-on-week
// panel (22-weekly-adr.js), every month's and quarter's expiries (revExpiryDetailHTML)
// and the month-phase panel with its tests and CSV (29-month-phase.js).
// ========================

const RP_WEEKS = { wide: 13, narrow: 8, table: 6 };
const RP_MONTHS = { wide: 12, narrow: 6, table: 5 };
// Light and dark bar of each chart
const RP_LIGHT = '#7E9FE3';
const RP_DARK = '#2B5CC8';
// view: the exchange view last drawn; table: cards showing their table; open: full panels
// shown; model: what the cards were last drawn from
const REV_PATTERNS = { view: null, table: {}, open: {}, model: null };
let revPatternsSeq = 0;
// Full panels: [container id, its link's text]
const RP_DETAILS = {
  weeks: ['weeklyAdrPanel', 'All weeks, 5-day basis'],
  expiry: ['revExpiryPanel', 'All months, quarters'],
  early: ['monthPhasePanel', 'Quarters, years, test results, CSV'],
};

// The open segment sub-tab: 'total' | 'options' | 'futures' | 'cash'
function revSegment() {
  const on = document.querySelector('#revSubTabs .sub-tab.active');
  return (on && /^rev-(\w+)$/.exec(on.dataset.subtab || '') || [])[1] || 'total';
}

// Words and number formats for `seg` in revenue or contracts: unit ("₹ Cr"), what ("options
// revenue"), word (after an amount: "" / " options" / " options contracts"), fig (a bare
// figure) and amt (with its unit)
function revPatternUnit(seg = revSegment(), contracts = contractsModeActive()) {
  const s = seg === 'total' ? '' : seg;
  const dp = v => (contracts || Math.abs(v) < 1 ? 2 : 1);
  return { contracts, seg, unit: contracts ? 'Cr contracts' : '₹ Cr',
    what: contracts ? `${s ? s + ' ' : 'F&O '}contracts` : `${s || 'total'} revenue`,
    word: contracts ? ` ${s ? s + ' ' : ''}contracts` : s ? ` ${s}` : '',
    fig: (v, d) => (v == null || !isFinite(v) ? '—' : fmtNum(v, d == null ? dp(v) : d)),
    amt: (v, d = 2) => (v == null || !isFinite(v) ? '—' : contracts ? `${fmtNum(v, d)} Cr` : `₹${fmtNum(v, d)} Cr`) };
}

// `rows` with `field` as total_rev, for the models that read total_rev: modelled days and
// days without the figure left out. tradingDates keeps every session's date, so a day
// without a figure is never taken for a holiday. null when nothing is above zero.
function revPatternMap(rows, field) {
  const kept = (rows || []).filter(r => r && r.date && !r.modelled && r[field] != null);
  if (!kept.some(r => Number(r[field]) > 0)) return null;
  const out = kept.map(r => ({ ...r, total_rev: Number(r[field]) || 0 }));
  out.tradingDates = rows.tradingDates || new Set(rows.map(r => r.date));
  return out;
}

// An exchange's daily rows for the open segment and unit (null: none)
function revPatternRows(ex, seg = revSegment()) {
  const contracts = contractsModeActive();
  const rows = contracts ? contractsViewFor(ex)?.data?.daily_all : rawFor(ex)?.daily_all;
  return revPatternMap(rows, getRevFieldObj(seg).dField);
}

// ── Models ──────────────────────────────────────────────────────────────────

// Weeks for the view's exchanges together, newest first: { week, avg (their averages
// added), sessions (the fewest), complete (all are), wow (avg against the week before,
// null while the week is unfinished) }. Only weeks every exchange with data has.
function revWeeks(byEx, exs) {
  const lists = exs.map(ex => byEx[ex] || []).filter(ws => ws.length);
  if (!lists.length) return [];
  const maps = lists.map(ws => new Map(ws.map(w => [w.week, w])));
  const out = lists[0].map(w => w.week).filter(k => maps.every(m => m.has(k))).map(week => {
    const ws = maps.map(m => m.get(week));
    return { week, avg: ws.reduce((s, w) => s + w.avg, 0), sessions: Math.min(...ws.map(w => w.sessions)),
      complete: ws.every(w => w.complete), wow: null };
  });
  out.forEach((w, i) => { const p = out[i + 1]; if (w.complete && p && p.avg > 0) w.wow = w.avg / p.avg - 1; });
  return out;
}

// Each month's month-end expiry day against its other weekly expiries, oldest first:
// { month 'YYYY-MM', date, v (revenue that day), others (average of the other expiry days,
// null without one), nOthers, gap (v ÷ others − 1), mom, yoy, q (FY quarter), flags, oFlags }
function revExpiryMonths(rows, ex, seg = 'total') {
  if (!rows || !rows.length) return [];
  const by = new Map(rows.map(r => [r.date, r]));
  const weekly = computeWeekExpiryDates(rows, ex).map(w => w.expiryDate);
  const out = computeMonthExpiryDates(rows, ex).filter(m => by.has(m.expiryDate))
    .sort((a, b) => a.monthKey.localeCompare(b.monthKey)).map(m => {
      const r = by.get(m.expiryDate);
      const o = weekly.filter(d => d.slice(0, 7) === m.monthKey && d !== m.expiryDate).map(d => by.get(d)).filter(Boolean);
      const others = o.length ? o.reduce((s, x) => s + x.total_rev, 0) / o.length : null;
      return { month: m.monthKey, date: m.expiryDate, v: r.total_rev, others, nOthers: o.length,
        gap: others > 0 ? r.total_rev / others - 1 : null, q: r.fy_quarter || null,
        flags: periodFlags(r, seg), oFlags: rowsFlags(o, seg) };
    });
  const vs = new Map(out.map(x => [x.month, x.v]));
  out.forEach(x => {
    const c = k => { const b = vs.get(mpAddMonths(x.month, -k)); return b > 0 ? x.v / b - 1 : null; };
    x.mom = c(1); x.yoy = c(12);
  });
  return out;
}

// The latest `n` months that had another weekly expiry: { n, v, others, gap } (averages);
// null without one
function revExpiryAvg(months, n) {
  const m = months.filter(x => x.others != null).slice(-n);
  if (!m.length) return null;
  const avg = f => m.reduce((s, x) => s + x[f], 0) / m.length;
  const v = avg('v'), others = avg('others');
  return { n: m.length, v, others, gap: others > 0 ? v / others - 1 : null };
}

// Month-end expiries averaged by FY quarter, oldest first: { q, n, v, others, gap, qoq, yoy, flags, oFlags }
function revExpiryQuarters(months) {
  const by = new Map();
  months.filter(x => x.q).forEach(x => { if (!by.has(x.q)) by.set(x.q, []); by.get(x.q).push(x); });
  const avg = xs => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  const out = [...by.entries()].sort((a, b) => quarterSortKey(a[0]) - quarterSortKey(b[0])).map(([q, ms]) => {
    const withO = ms.filter(x => x.others != null), others = avg(withO.map(x => x.others));
    return { q, n: ms.length, v: avg(ms.map(x => x.v)), others, gap: others > 0 ? avg(withO.map(x => x.v)) / others - 1 : null,
      flags: mergeFlags(ms.map(x => x.flags)), oFlags: mergeFlags(ms.map(x => x.oFlags)) };
  });
  const vs = new Map(out.map(x => [x.q, x.v]));
  out.forEach(x => {
    const c = k => { const b = vs.get(shiftQuarter(x.q, -k)); return b > 0 ? x.v / b - 1 : null; };
    x.qoq = c(1); x.yoy = c(4);
  });
  return out;
}

// ── Sentences ───────────────────────────────────────────────────────────────

// "+5.8 %", "−5.7 %", "0 %" with a no-break space; '—' without a figure
function revPct(x, dp = 1) {
  if (x == null || !isFinite(x)) return '—';
  const v = Math.abs(x * 100).toFixed(dp);
  return +v === 0 ? '0\u00a0%' : `${x < 0 ? '−' : '+'}${v}\u00a0%`;
}

// Same, unsigned
const revPctAbs = (x, dp = 1) => `${Math.abs(x * 100).toFixed(dp)}\u00a0%`;

// The latest finished week against the one before, then the running one
function revWeekSentence(weeks, u, who = '') {
  const done = weeks.find(w => w.complete), cur = weeks[0] && !weeks[0].complete ? weeks[0] : null;
  const now = cur ? `${done ? ' ' : ''}This week so far: <b>${u.amt(cur.avg)}</b>${done ? '' : u.word + ' a day'}.` : '';
  if (!done) return now;
  return `Week of ${fmtTradeDate(done.week)}${who ? `, ${who}` : ''}: <b>${u.amt(done.avg)}</b>${u.word} a day${done.wow == null ? ''
    : Math.abs(done.wow) < 0.0005 ? ', level with the week before' : `, <b>${revPct(done.wow)}</b> on the week before`}.${now}`;
}

function revExpirySentence(months, u) {
  const a = revExpiryAvg(months, 12), last = months[months.length - 1];
  if (!a || a.gap == null) return 'No month yet has both a month-end expiry and another weekly one.';
  const word = x => (x < 0 ? 'less' : 'more');
  const what = u.contracts ? u.word.trim() : `${u.word.trim()} revenue`.trim();
  const first = `The month-end expiry ${u.contracts ? 'had' : 'earned'} <b>${revPctAbs(a.gap)}</b> ${word(a.gap)} ${what} than the month's other expiries over ${a.n} month${a.n === 1 ? '' : 's'}.`;
  return first + (last && last.gap != null ? ` In ${mpMonthLabel(last.month).slice(0, 3)}: <b>${revPctAbs(last.gap)}</b> ${word(last.gap)}.` : '');
}

// One exchange's early-vs-late result in a line. `p` is mpPaired's: |t| ≥ 2 is called a pattern
function revEarlySentence(name, p) {
  if (!p || p.n < 2 || p.pct == null) return `Not enough full months of ${name} data to compare yet.`;
  const clear = p.t != null && Math.abs(p.t) >= 2;
  if (!clear) return `No clear pattern for ${name}: the first ${MP_EARLY} sessions were lower in ${p.k} of ${p.n} months.`;
  const low = p.pct < 0;
  return `${name}'s first ${MP_EARLY} sessions average ${revPctAbs(p.pct)} ${low ? 'below' : 'above'} sessions ${MP_EARLY + 1} to ${MP_LATE_TO}; ${low ? 'lower' : 'higher'} in ${low ? p.k : p.n - p.k} of ${p.n} months.`;
}

// The same gap with the expiry calendar and weekday held fixed (mpFit)
function revEarlyProof(f, hasExpiry) {
  if (!f) return '';
  return `After allowing for ${hasExpiry ? 'expiry days and the day of the week' : 'the day of the week'}, the gap is ${revPct(f.pct)}. ${f.t != null && Math.abs(f.t) >= 2
    ? 'That is more than chance alone would explain.' : 'That could be chance.'}`;
}

// ── Cards ───────────────────────────────────────────────────────────────────

const revNarrow = () => window.innerWidth < 700;
const revChgTd = x => `<td${x == null || !isFinite(x) || Math.abs(x) < 0.005 ? '' : ` class="${x < 0 ? 'rx-dn' : 'rx-up'}"`}>${revPct(x, 0)}</td>`;
const revSwatch = (color, label) => `<span><i style="background:${color}"></i>${label}</span>`;

// The link that opens a full panel; on a chart it shows only while that panel is open
function revMoreLink(key, always = true) {
  const open = !!REV_PATTERNS.open[key], [id, text] = RP_DETAILS[key];
  return always || open ? `<button type="button" class="rx-link rp-more" data-rp-more="${key}" aria-expanded="${open}" aria-controls="${id}">${open ? 'Hide ' + text[0].toLowerCase() + text.slice(1) : text}</button>` : '';
}

function revCard(key, { title, say, chart, table, chartFoot, tableFoot, switchable = true }) {
  const asTable = !switchable || !!REV_PATTERNS.table[key];
  return `<section class="rx-panel rp-card" data-rp-card="${key}">
    <div class="rp-h"><div class="rp-ht"><h2>${title}</h2>${switchable ? rxSeg(`rp-${key}`, [['chart', 'Chart'], ['table', 'Table']], asTable ? 'table' : 'chart', `${title}: chart or table`) : ''}</div><p>${say}</p></div>
    ${asTable ? `<div class="rp-tw">${table}</div>` : `<div class="rp-c">${chart}</div>`}
    <div class="rp-f">${asTable ? tableFoot : chartFoot}</div></section>`;
}

const revEmptyCard = (key, title, text) => `<section class="rx-panel rp-card" data-rp-card="${key}">
    <div class="rp-h"><div class="rp-ht"><h2>${title}</h2></div><p>${text}</p></div></section>`;

const revNone = m => `${m.exs.map(e => e.toUpperCase()).join(' and ')} ${m.exs.length > 1 ? 'have' : 'has'} no ${m.u.what}.`;

// Six weeks by exchange; the combined views add their total
function revWeekTableHTML(m) {
  const cols = m.combined ? m.exs : ['nse', 'bse', 'mcx'];
  const weeks = m.weeks.slice(0, RP_WEEKS.table);
  const head = cols.map(e => e.toUpperCase()).concat(m.combined ? ['Total'] : []);
  const sup = (n, done) => (done && n < 5 ? `<sup title="${n} session${n === 1 ? '' : 's'}">${n}</sup>` : '');
  return `<table class="rp-t${m.combined ? ' rp-t--wide' : ''}"><thead><tr><th scope="col">Week starting</th>${head.map(h => `<th scope="col">${h}</th><th scope="col"><abbr title="Change on the week before">WoW</abbr></th>`).join('')}</tr></thead><tbody>${weeks.map(w =>
    `<tr><td>${fmtTradeDate(w.week)}${w.complete ? '' : ' <small>so far</small>'}</td>${cols.map(e => {
      const ws = m.byEx[e] || [], i = ws.findIndex(x => x.week === w.week), a = ws[i], b = ws[i + 1];
      if (!a) return '<td>—</td><td></td>';
      return `<td>${m.u.fig(a.avg)}${sup(a.sessions, a.complete)}</td>${a.complete ? revChgTd(b && b.avg > 0 ? a.avg / b.avg - 1 : null) : '<td></td>'}`;
    }).join('')}${m.combined ? `<td>${m.u.fig(w.avg)}</td>${w.complete ? revChgTd(w.wow) : '<td></td>'}` : ''}</tr>`).join('')}</tbody></table>`;
}

function revExpiryRow(label, x, mark, cls = '') {
  return `<tr${cls ? ` class="${cls}"` : ''}><td>${label}</td><td>${mark.fig(x.v)}${flagTags(x.flags)}</td>${x.mom === undefined ? '<td></td><td></td>' : revChgTd(x.mom) + revChgTd(x.yoy)}<td>${mark.fig(x.others)}${flagTags(x.oFlags)}</td>${revChgTd(x.gap)}</tr>`;
}
const RP_EXP_HEAD = first => `<thead><tr><th scope="col">${first}</th><th scope="col">Month-end</th><th scope="col">${first === 'Quarter' ? 'QoQ' : 'MoM'}</th><th scope="col">YoY</th><th scope="col">Others, avg</th><th scope="col">Gap</th></tr></thead>`;

function revExpiryTableHTML(months, u) {
  const a = revExpiryAvg(months, 12);
  return `<table class="rp-t">${RP_EXP_HEAD('Month')}<tbody>${months.slice(-RP_MONTHS.table).reverse().map(x => revExpiryRow(mpMonthLabel(x.month), x, u)).join('')}${a ? revExpiryRow(`${a.n}-month avg`, a, u, 'rp-sum') : ''}</tbody></table>`;
}

// Every month and quarter, newest first, with the 3 / 6 / 12-month averages
function revExpiryDetailHTML(m) {
  const { months, u, exs: [ex] } = m;
  const avgs = [3, 6, 12].map(n => revExpiryAvg(months, n)).filter((a, i, all) => a && (!i || !all[i - 1] || a.n !== all[i - 1].n));
  const rule = monthEndExpiryWeekdayLabel(ex, m.rows[ex]);
  return rxPanel({
    title: `${ex.toUpperCase()} expiry days`, meta: `${u.what} on the day · ${u.unit}`,
    body: `<div class="rp-2 rp-2--in"><div class="rp-scroll" tabindex="0" role="region" aria-label="Expiry days by month"><table class="rp-t">${RP_EXP_HEAD('Month')}<tbody>${avgs.map(a => revExpiryRow(`${a.n}-month avg`, a, u, 'rp-sum')).join('')}${months.slice().reverse().map(x =>
      revExpiryRow(mpMonthLabel(x.month), x, u)).join('')}</tbody></table></div>
      <div class="rp-scroll" tabindex="0" role="region" aria-label="Month-end expiries by quarter"><table class="rp-t">${RP_EXP_HEAD('Quarter')}<tbody>${revExpiryQuarters(months).reverse().map(x =>
      revExpiryRow(escHtml(x.q), { ...x, mom: x.qoq }, u)).join('')}</tbody></table></div></div>`,
    foot: `Month-end: the last trading day on or before the month's last ${rule}. Others, avg: the average of that month's other weekly expiry days. Gap: month-end against the others. Quarters average their month-end expiries.`,
  });
}

// "Early vs late" by month, or (combined views) one line per exchange
function revEarlyTableHTML(ph, u) {
  const p = ph.all.paired;
  const ms = ph.months.filter(x => x.early != null && x.late != null).slice(-RP_MONTHS.table).reverse();
  return `<table class="rp-t"><thead><tr><th scope="col">Month</th><th scope="col">Sessions 1–${MP_EARLY}</th><th scope="col">${MP_EARLY + 1}–${MP_LATE_TO}</th><th scope="col">Gap</th></tr></thead><tbody>${ms.map(x =>
    `<tr><td>${mpMonthLabel(x.month)}${x.provisional ? ' <small>so far</small>' : ''}</td><td>${u.fig(x.early)}</td><td>${u.fig(x.late)}</td>${revChgTd(x.ratio)}</tr>`).join('')}<tr class="rp-sum"><td>All ${p.n} months</td><td></td><td></td>${revChgTd(p.pct)}</tr></tbody></table>`;
}

function revEarlyAllTableHTML(m) {
  return `<table class="rp-t"><thead><tr><th scope="col">Exchange</th><th scope="col">Sessions 1–${MP_EARLY} vs ${MP_EARLY + 1}–${MP_LATE_TO}</th><th scope="col">Months lower</th><th scope="col"><abbr title="With expiry days (NSE, BSE) and the day of the week held fixed">Adjusted</abbr></th></tr></thead><tbody>${m.exs.map(e => {
    const a = m.phase[e] && m.phase[e].all;
    return a ? `<tr><td>${e.toUpperCase()}</td><td>${revPct(a.paired.pct)}</td><td>${a.paired.k} of ${a.paired.n}</td><td>${a.fit ? revPct(a.fit.pct) : '—'}</td></tr>`
      : `<tr><td>${e.toUpperCase()}</td><td>—</td><td>—</td><td>—</td></tr>`;
  }).join('')}</tbody></table>`;
}

// Which exchanges show a pattern, in a sentence (combined views)
function revEarlyAllSentence(exs, phase) {
  const clear = exs.filter(e => { const t = phase[e] && phase[e].all.paired.t; return t != null && Math.abs(t) >= 2; }).map(e => e.toUpperCase());
  if (!clear.length) return `No clear pattern: on no exchange do the first ${MP_EARLY} sessions of a month differ from sessions ${MP_EARLY + 1} to ${MP_LATE_TO} by more than chance would explain.`;
  return `The first ${MP_EARLY} sessions of a month differ from sessions ${MP_EARLY + 1} to ${MP_LATE_TO} by more than chance would explain on ${clear.join(' and ')}${clear.length < exs.length ? ' only' : ''}.`;
}

const revEarlyLegend = () => revSwatch(RP_LIGHT, `sessions 1 to ${MP_EARLY}`) + revSwatch(RP_DARK, `sessions ${MP_EARLY + 1} to ${MP_LATE_TO}`);

// The short notes, one column a topic: [heading, text]. `special` is the latest special
// session ({ date, session, total_rev }) in a one-exchange view, else null.
function revNotesList({ exs, contracts, feeFrom, special, hasDr }) {
  const eq = exs.filter(e => e !== 'mcx'), mcx = exs.includes('mcx'), out = [];
  if (contracts) out.push(['Contracts', `Crore of ${eq.length ? 'F&amp;O contracts' : 'contracts (lots)'} traded, a daily average. ${eq.length ? 'Cash has none.' : 'Options and futures on every commodity and index.'}`]);
  else if (eq.length) {
    out.push(['Fees', `${mcx ? 'NSE and BSE days' : 'Days'} to 31 Dec 2026 use the fees in force on that date, so earlier periods differ by volume alone. Later days use each day's own fees.${feeFrom.length
      ? ` ${feeFrom.map(f => `${f.ex.toUpperCase()}'s changed on ${rxDate(f.from)}`).join('; ')}.` : ''}`]);
  }
  if (mcx && contracts) out.push(['History', "MCX's own counts on every day from January 2022, including the days before 2 Sep 2024 whose revenue is modelled. A day's count arrives the next morning."]);
  else if (mcx) {
    out.push([eq.length ? 'MCX revenue' : 'Revenue', "Futures plus options, as MCX's own data gives it. It is not re-priced."]);
    out.push([eq.length ? 'MCX history' : 'History', 'Days before 2 Sep 2024 are modelled, marked as such, and left out of YoY and mix.']);
  }
  if (eq.length) {
    const what = { nse: 'Nifty', bse: 'Sensex' };
    out.push(['Expiries', `Counts ${eq.map(e => what[e]).join(' and ')} weekly expiry days, moved to the previous trading day when there is a holiday.`]);
  }
  const kind = special && (special.session === 'muhurat' ? 'Muhurat' : special.session === 'dr_test' ? 'a disaster-recovery test' : 'a special session');
  out.push(['Special sessions', `Muhurat${hasDr ? ' and disaster-recovery test' : ''} sessions are left out of every average and count${special
    ? `; the latest was ${kind} on ${rxDate(special.date)}${contracts ? '' : ` (₹${fmtNum(special.total_rev, 2)} Cr)`}` : ''}.`]);
  if (exs.length === 1 && eq[0] === 'nse' && !contracts) out.push(['Commodities', "NSE's commodity charges are not in these totals<span id=\"nseCommodityMemoShort\"></span>."]);
  return out;
}

function renderRevNotes() {
  const box = document.getElementById('revNotes'), body = document.getElementById('revNotesShort');
  if (!box || !body) return;
  const exs = viewExchanges(), contracts = contractsModeActive();
  const specials = exs.flatMap(e => rawFor(e)?.special_sessions || []).sort((a, b) => a.date.localeCompare(b.date));
  const list = revNotesList({ exs, contracts, feeFrom: feeChangesFor(exs.filter(e => e !== 'mcx')),
    special: exs.length === 1 ? specials[specials.length - 1] || null : null, hasDr: specials.some(r => r.session === 'dr_test') });
  box.querySelector('summary span').textContent = `${list.map(([h], i) => (i && !/^(MCX|NSE)/.test(h) ? h.toLowerCase() : h)).join(', ').replace('commodities', "NSE's commodity charges")}.`;
  body.innerHTML = list.map(([h, t]) => `<div><dt>${h}</dt><dd>${t}</dd></div>`).join('');
  const memo = document.getElementById('nseCommodityMemo'), short = document.getElementById('nseCommodityMemoShort');
  if (memo && short && memo.dataset.short) short.textContent = memo.dataset.short;
}

// ── Drawing ─────────────────────────────────────────────────────────────────

// Blue diagonal stripes: a week of fewer than five sessions
function revStripes() {
  const c = document.createElement('canvas');
  c.width = c.height = 6;
  const g = c.getContext('2d');
  g.fillStyle = '#DCE5F7';
  g.fillRect(0, 0, 6, 6);
  g.strokeStyle = RP_DARK;
  g.lineWidth = 2;
  [[-1, 7, 7, -1], [-1, 1, 1, -1], [5, 7, 7, 5]].forEach(([a, b, x, y]) => { g.beginPath(); g.moveTo(a, b); g.lineTo(x, y); g.stroke(); });
  return g.createPattern(c, 'repeat');
}

// Figures over chosen bars: options.plugins.revBarLabels = { at: [[dataset, index], …], text }
const REV_BAR_LABELS = {
  id: 'revBarLabels',
  afterDatasetsDraw(chart, args, opts) {
    const ctx = chart.ctx;
    ctx.save();
    ctx.font = `600 11px ${RX_FONT}`;
    ctx.fillStyle = RX.ink;
    ctx.textBaseline = 'bottom';
    (opts.at || []).forEach(([d, i, align]) => {
      const bar = chart.getDatasetMeta(d).data[i], v = chart.data.datasets[d]?.data[i];
      if (!bar || v == null) return;
      ctx.textAlign = align || 'center';
      const x = align === 'right' ? bar.x + bar.width / 2 : align === 'left' ? bar.x - bar.width / 2 : bar.x;
      ctx.fillText(opts.text(v), x, bar.y - 4);
    });
    ctx.restore();
  },
};

function revBars(key, id, { labels, sets, at, text, tip, title, footer }) {
  const chart = rxChart(key, id, 210, {
    type: 'bar',
    data: { labels, datasets: sets.map(s => ({ label: s.label, data: s.data, backgroundColor: s.color, maxBarThickness: 24,
      borderRadius: 3, categoryPercentage: sets.length > 1 ? 0.78 : 0.7, barPercentage: sets.length > 1 ? 0.92 : 1 })) },
    options: {
      layout: { padding: { top: 18 } },
      interaction: { mode: 'index', intersect: false },
      plugins: { revBarLabels: { at, text }, tooltip: { callbacks: { title: it => title(it[0].dataIndex), label: c => ` ${tip(c.raw, c.dataset.label, c.dataIndex)}`, footer: it => footer(it[0].dataIndex) } } },
      scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, autoSkipPadding: 6 } }, y: { display: false, beginAtZero: true } },
    },
    plugins: [REV_BAR_LABELS],
  });
  if (chart) { chart.canvas.setAttribute('role', 'img'); chart.canvas.setAttribute('aria-label', `${title(labels.length - 1)}: ${sets.map(s => `${s.label} ${text(s.data[s.data.length - 1])}`).join(', ')}. The Table button shows the figures.`); }
  rxFixHeight(chart);
}

// Two figures side by side: rounded from 20 up, so the pair of labels fits
const revPairText = u => v => u.fig(v, !u.contracts && v >= 20 ? 0 : null);

function drawRevWeekChart(m) {
  const ws = m.weeks.slice(0, revNarrow() ? RP_WEEKS.narrow : RP_WEEKS.wide).reverse();
  if (!ws.length || !document.getElementById('rpWeekChart')) return;
  const peak = ws.reduce((b, w, i) => (w.avg > ws[b].avg ? i : b), 0), stripes = revStripes();
  revBars('rpWeek', 'rpWeekChart', {
    labels: ws.map(w => fmtTradeDate(w.week)),
    sets: [{ label: m.u.what, data: ws.map(w => w.avg), color: ws.map(w => (w.sessions < 5 ? stripes : RP_DARK)) }],
    at: [...new Set([peak, ws.length - 1])].map(i => [0, i]), text: v => m.u.fig(v),
    title: i => `Week of ${rxDate(ws[i].week)}`, tip: v => `${m.u.amt(v)}${m.u.word} a day`,
    footer: i => `${ws[i].sessions} session${ws[i].sessions === 1 ? '' : 's'}${ws[i].complete ? '' : ' so far'}${ws[i].wow == null ? '' : ` · ${revPct(ws[i].wow)} on the week before`}`,
  });
}

function drawRevExpiryChart(m) {
  const ms = m.months.slice(-(revNarrow() ? RP_MONTHS.narrow : RP_MONTHS.wide));
  if (!ms.length || !document.getElementById('rpExpiryChart')) return;
  const n = ms.length - 1;
  revBars('rpExpiry', 'rpExpiryChart', {
    labels: ms.map(x => mpMonthLabel(x.month).slice(0, 3)),
    sets: [{ label: 'other weekly expiries, average', data: ms.map(x => x.others), color: RP_LIGHT }, { label: 'month-end expiry', data: ms.map(x => x.v), color: RP_DARK }],
    at: [[0, n, 'right'], [1, n, 'left']], text: revPairText(m.u),
    title: i => mpMonthLabel(ms[i].month), tip: (v, l) => `${l}: ${m.u.amt(v)}`,
    footer: i => `Month-end expiry on ${rxDate(ms[i].date)}${ms[i].gap == null ? '' : ` · gap ${revPct(ms[i].gap)}`}`,
  });
}

function drawRevEarlyChart(m) {
  const ph = m.phase[m.exs[0]];
  if (m.combined || !ph || !document.getElementById('rpEarlyChart')) return;
  const ms = ph.months.filter(x => x.early != null && x.late != null).slice(-(revNarrow() ? RP_MONTHS.narrow : RP_MONTHS.wide));
  if (!ms.length) return;
  const n = ms.length - 1;
  revBars('rpEarly', 'rpEarlyChart', {
    labels: ms.map(x => mpMonthLabel(x.month).slice(0, 3)),
    sets: [{ label: `sessions 1 to ${MP_EARLY}`, data: ms.map(x => x.early), color: RP_LIGHT }, { label: `sessions ${MP_EARLY + 1} to ${MP_LATE_TO}`, data: ms.map(x => x.late), color: RP_DARK }],
    at: [[0, n, 'right'], [1, n, 'left']], text: revPairText(m.u),
    title: i => mpMonthLabel(ms[i].month), tip: (v, l) => `${l}: ${m.u.amt(v)} a day`,
    footer: i => `Gap ${revPct(ms[i].ratio)}${ms[i].counted ? '' : ' · month not counted'}`,
  });
}

function drawRevCharts() {
  const m = REV_PATTERNS.model;
  if (!m) return;
  drawRevWeekChart(m);
  drawRevExpiryChart(m);
  const fold = document.getElementById('revEarlyFold');
  if (!fold || fold.open) drawRevEarlyChart(m);
}

// The cards' data for the open view, segment and unit
function revPatternModel(exs, rows, nseRows, seg, u) {
  const ctx = weeklyAdrContext(nseRows), byEx = {};
  Object.keys(rows).forEach(e => { byEx[e] = rows[e] ? weeklyAdrWeeks(rows[e], e, ctx) : []; });
  const combined = exs.length > 1, one = exs[0];
  return { exs, rows, u, combined, byEx, weeks: revWeeks(byEx, exs),
    months: !combined && one !== 'mcx' ? revExpiryMonths(rows[one], one, seg) : [],
    phase: mpModel(Object.fromEntries(exs.map(e => [e, rows[e]]))) };
}

function revWeekCardHTML(m) {
  if (!m.weeks.length) return revEmptyCard('weeks', 'Week by week', revNone(m));
  return revCard('weeks', {
    title: 'Week by week',
    say: revWeekSentence(m.weeks, m.u, m.combined ? m.exs.filter(e => m.byEx[e].length).map(e => e.toUpperCase()).join(' + ') : ''),
    chart: rxCanvas('rpWeekChart'), table: revWeekTableHTML(m),
    chartFoot: '<span><i class="rp-stripes"></i>under 5 sessions</span><span>week starting</span>' + revMoreLink('weeks', false),
    tableFoot: `<span>${m.u.unit} a day</span><span><sup>4</sup> sessions in a holiday week</span>` + revMoreLink('weeks'),
  });
}

function revExpiryCardHTML(m) {
  if (!m.months.length) return revEmptyCard('expiry', 'Expiry days', revNone(m));
  return revCard('expiry', { title: 'Expiry days', say: revExpirySentence(m.months, m.u), chart: rxCanvas('rpExpiryChart'), table: revExpiryTableHTML(m.months, m.u),
    chartFoot: revSwatch(RP_LIGHT, 'other weekly expiries, average') + revSwatch(RP_DARK, 'month-end expiry') + revMoreLink('expiry', false),
    tableFoot: `<span>${m.u.unit} on the day</span>` + revMoreLink('expiry') });
}

// The combined views' and MCX's card; '' for NSE and BSE, which get the fold
function revEarlyCardHTML(m) {
  const title = 'Early vs late in the month';
  if (m.combined) {
    return revCard('early', { title, say: revEarlyAllSentence(m.exs, m.phase), table: revEarlyAllTableHTML(m), tableFoot: revMoreLink('early'), switchable: false });
  }
  if (m.exs[0] !== 'mcx') return '';
  const ph = m.phase.mcx;
  if (!ph) return revEmptyCard('early', title, revNone(m));
  return revCard('early', { title, say: revEarlySentence('MCX', ph.all.paired), chart: rxCanvas('rpEarlyChart'),
    table: revEarlyTableHTML(ph, m.u) + `<p class="rp-p">${revEarlyProof(ph.all.fit, false)}</p>`,
    chartFoot: revEarlyLegend() + revMoreLink('early', false), tableFoot: `<span>${m.u.unit} a day</span>` + revMoreLink('early') });
}

function revEarlyFoldHTML(m) {
  const ex = m.exs[0];
  if (m.combined || ex === 'mcx' || !m.phase[ex]) return '';
  const ph = m.phase[ex];
  return `<details class="rx-panel rp-d" id="revEarlyFold"${REV_PATTERNS.open.earlyFold ? ' open' : ''}><summary><b>Early vs late in the month</b><span>${revEarlySentence(ex.toUpperCase(), ph.all.paired)}</span></summary>
    <div class="rp-2 rp-2--in"><div class="rp-c">${rxCanvas('rpEarlyChart')}</div><div class="rp-tw">${revEarlyTableHTML(ph, m.u)}</div></div>
    <p class="rp-p">${revEarlyProof(ph.all.fit, true)}</p><div class="rp-f">${revEarlyLegend()}<span>${m.u.unit} a day</span>${revMoreLink('early')}</div></details>`;
}

// Shows or hides the full panels, building those that are open
function syncRevDetails() {
  const m = REV_PATTERNS.model, has = { weeks: !!m, expiry: !!(m && m.months.length), early: !!m };
  Object.entries(RP_DETAILS).forEach(([key, [id]]) => {
    const el = document.getElementById(id);
    if (!el) return;
    const on = !!REV_PATTERNS.open[key] && has[key];
    el.hidden = !on;
    if (!on) { el.innerHTML = ''; return; }
    if (key === 'expiry') el.innerHTML = revExpiryDetailHTML(m);
    if (key === 'weeks') buildWeeklyAdrPanel().catch(err => console.warn('Weekly ADR panel failed:', err));
    if (key === 'early') buildMonthPhasePanel().catch(err => console.warn('Month phase panel failed:', err));
  });
}

function renderRevPatterns() {
  const el = document.getElementById('revCards'), fold = document.getElementById('revEarly');
  if (!el || !fold) return;
  const exs = viewExchanges(), seg = revSegment(), rows = {};
  ['nse', 'bse', 'mcx'].forEach(e => { rows[e] = revPatternRows(e, seg); });
  const m = REV_PATTERNS.model = revPatternModel(exs, rows, rawFor('nse')?.daily_all, seg, revPatternUnit(seg));
  el.innerHTML = `<div class="rp-2">${revWeekCardHTML(m)}${m.combined || exs[0] === 'mcx' ? revEarlyCardHTML(m) : revExpiryCardHTML(m)}</div>`;
  fold.innerHTML = revEarlyFoldHTML(m);
  drawRevCharts();
  syncRevDetails();
}

// Redraws one card (its switch or link changed), keeping the keyboard focus on `sel`
function renderRevCard(key, sel) {
  const m = REV_PATTERNS.model, card = document.querySelector(`[data-rp-card="${key}"]`);
  if (!m || !card) return;
  card.outerHTML = { weeks: revWeekCardHTML, expiry: revExpiryCardHTML, early: revEarlyCardHTML }[key](m);
  ({ weeks: drawRevWeekChart, expiry: drawRevExpiryChart, early: drawRevEarlyChart })[key](m);
  document.querySelector(sel)?.focus();
}

// NSE, BSE and MCX are loaded whatever the view shows (the weekly table has all three)
async function buildRevPatterns() {
  const el = document.getElementById('revCards');
  if (!el || isViewKey(currentExchange)) return;
  renderRevNotes();
  const seq = ++revPatternsSeq, view = currentExchange;
  // Another exchange's cards must not stand under this one's table
  if (REV_PATTERNS.view !== view) {
    REV_PATTERNS.model = null;
    el.innerHTML = '';
    document.getElementById('revEarly').innerHTML = '';
    syncRevDetails();
  }
  const { sigs } = await loadCrossExchangeRows(['nse', 'bse', 'mcx'], () => {
    if (!el.firstChild) el.innerHTML = '<div class="rx-panel rx-empty"><b>Loading NSE, BSE and MCX data…</b></div>';
  });
  if (seq !== revPatternsSeq || view !== currentExchange) return;   // a later build took over while loading
  registerCrossPanel('revPatterns', sigs, buildRevPatterns, 'revCards');
  REV_PATTERNS.view = view;
  renderRevPatterns();
  RX_TAB_REFRESH.revenue = drawRevCharts;
}

// One listener for the page: the sub-tabs (this runs after 00-core.js's, which marks the
// open one), the cards' switches and the links to the full panels
document.addEventListener('click', e => {
  if (e.target.closest('#revSubTabs .sub-tab')) {
    if (REV_PATTERNS.model && REV_PATTERNS.view === currentExchange) renderRevPatterns();
    renderLiveCards();
    return;
  }
  const b = e.target.closest('[data-rx-seg^="rp-"] button[data-value]');
  if (b) {
    if (b.getAttribute('aria-pressed') === 'true') return;
    const group = b.closest('[data-rx-seg]').dataset.rxSeg, key = group.slice(3);
    REV_PATTERNS.table[key] = b.dataset.value === 'table';
    renderRevCard(key, `[data-rx-seg="${group}"] button[data-value="${b.dataset.value}"]`);
    return;
  }
  const more = e.target.closest('[data-rp-more]');
  if (!more) return;
  const key = more.dataset.rpMore, on = REV_PATTERNS.open[key] = !REV_PATTERNS.open[key];
  more.outerHTML = revMoreLink(key);
  syncRevDetails();
  document.querySelector(`[data-rp-more="${key}"]`)?.focus();
  if (on) document.getElementById(RP_DETAILS[key][0]).scrollIntoView({ block: 'nearest' });
});
// `toggle` does not bubble: caught on the way down
document.addEventListener('toggle', e => {
  if (!e.target || e.target.id !== 'revEarlyFold') return;
  REV_PATTERNS.open.earlyFold = e.target.open;
  if (e.target.open && REV_PATTERNS.model) drawRevEarlyChart(REV_PATTERNS.model);
}, true);
