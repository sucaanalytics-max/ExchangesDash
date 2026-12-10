// dashboard/js/10-revenue-summary.js — Revenue Summary tab (incl. EXPIRY_RULES) and the market-share panel.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// REVENUE SUMMARY — SHARED
// ========================

function getRevFieldObj(segKey) {
  // Returns field names for quarterly and monthly data
  if (segKey === 'total') return { qField: 'total_rev', mField: 'total_rev', dField: 'total_rev' };
  if (segKey === 'options') return { qField: 'opt_rev', mField: 'opt_rev', dField: 'opt_rev' };
  if (segKey === 'futures') return { qField: 'fut_rev', mField: 'fut_rev', dField: 'fut_rev' };
  if (segKey === 'cash') return { qField: 'cash_rev', mField: 'cash_rev', dField: 'cash_rev' };
  return { qField: 'total_rev', mField: 'total_rev', dField: 'total_rev' };
}

function getYoYQuarter(qLabel) {
  const m = qLabel.match(/^(Q\d) FY (\d{4})$/);
  if (!m) return null;
  return m[1] + ' FY ' + (parseInt(m[2]) - 1);
}

// ── What the page renders from ───────────────────────────────────────────────
// Revenue (DATA / ENRICHED_DATA), or in Contracts mode the contracts view of
// the same exchange(s) (contractsPageView, 23-contracts-view.js), set by each
// buildRevenueSummary. Only this page reads it: DATA, rawFor and MARKET_RAW
// stay in revenue for every other tab, the live cards and the banner.
let RS_VIEW = null;

function rsView() { return RS_VIEW && RS_VIEW.exchange === currentExchange ? RS_VIEW : null; }
function rsData() { const v = rsView(); return v ? v.data : DATA; }
function rsEnriched() { const v = rsView(); return v ? v.enriched : ENRICHED_DATA; }

// ── Contracts per ₹ 1 Cr of option premium (Contracts mode, Total and Options)
// Σ option contracts ÷ Σ option premium over a period's days (contractsRatio);
// NSE+BSE over the dates both exchanges traded options (contractsViewRows).
// Whole numbers, beside each period row.
const RS_RATIO_TITLE = 'Contracts per ₹ 1 Cr of option premium: Σ option contracts ÷ Σ option premium (₹ Cr) over the period\'s days';

function rsRatioShown(segKey) { return !!rsView() && (segKey === 'total' || segKey === 'options'); }
function rsRatioRows() { const v = rsView(); return v ? contractsViewRows(v) : []; }
function rsRatioHTML(v) { return `<span class="xl-num">${v == null ? '—' : fmtNum(v, 0)}</span>`; }
function rsRatioWhere(filter) { return contractsRatio(rsRatioRows(), filter); }
function rsRatioTail(from, to) { return contractsRatio(rsRatioRows().slice(from, to)); }

// The 125 days ending at a month's last day (as getM6mAvg)
function rsRatioM6(monthLabel) {
  const rows = rsRatioRows();
  const endIdx = rows.reduce((last, r, i) => r.fy_month === monthLabel ? i : last, -1);
  return endIdx < 0 ? null : contractsRatio(rows.slice(Math.max(0, endIdx - 124), endIdx + 1));
}

// The latest day of each weekday (the "Mon–Fri Avg (Latest)" row)
function rsRatioLatestWeekdays() {
  const rows = rsRatioRows();
  return contractsRatio(WEEKDAYS.map(d => rows.filter(r => r.day === d).pop()).filter(Boolean));
}

function rsSetRatio(id, value) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = rsRatioHTML(value);
}

// ── Expiry calendar (NSE & BSE only) ─────────────────────────────────────────
// Copy of EXPIRY_RULES in scripts/expiry_calendar.py, the source of truth (the
// circular behind each rule is noted there); scripts/check_expiry_calendar.py
// fails CI if the two drift. The weekly expiry falls on `weekday`, the monthly
// on the month's last `weekday`. Dates are inclusive, null = open-ended, and
// boundaries sit on Monday/Sunday so each Mon–Sun week has one expiry day.
const EXPIRY_RULES = [
  { exchange: 'nse', effective_from: null,         effective_to: '2025-08-31', weekday: 'Thursday' },
  { exchange: 'nse', effective_from: '2025-09-01', effective_to: null,         weekday: 'Tuesday' },
  { exchange: 'bse', effective_from: null,         effective_to: '2025-01-05', weekday: 'Friday' },
  { exchange: 'bse', effective_from: '2025-01-06', effective_to: '2025-08-31', weekday: 'Tuesday' },
  { exchange: 'bse', effective_from: '2025-09-01', effective_to: null,         weekday: 'Thursday' },
];
const EXPIRY_DOW_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// NSE / BSE full-day weekday holidays: a JS copy of trading_calendar.EQUITY_HOLIDAYS
// (scripts/check_expiry_calendar.py checks the two match). They let a week's or
// month's expiry move off a holiday as soon as the holiday is known, rather than
// once the data has passed it. A date the daily files show trading always wins.
const EQUITY_HOLIDAYS = [
  '2025-02-26', '2025-03-14', '2025-03-31', '2025-04-10', '2025-04-14', '2025-04-18',
  '2025-05-01', '2025-08-15', '2025-08-27', '2025-10-02', '2025-10-21', '2025-10-22',
  '2025-11-05', '2025-12-25', '2026-01-15', '2026-01-26', '2026-03-03', '2026-03-26',
  '2026-03-31', '2026-04-03', '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26',
  '2026-09-14', '2026-10-02', '2026-10-20', '2026-11-10', '2026-11-24', '2026-12-25',
];

function isExchangeHoliday(exchange, dateStr) {
  return (exchange === 'nse' || exchange === 'bse') && EQUITY_HOLIDAYS.includes(dateStr);
}

function expiryRuleFor(exchange, dateStr) {
  return EXPIRY_RULES.find(r => r.exchange === exchange
    && (r.effective_from === null || dateStr >= r.effective_from)
    && (r.effective_to === null || dateStr <= r.effective_to)) || null;
}

// True when dateStr ('YYYY-MM-DD') falls on the expiry weekday of the rule in
// force on that same date — so across a rule change each candidate day is
// judged by its own rule (e.g. NSE Aug 2025 → last Thursday, Sep → last Tuesday).
function isScheduledExpiry(exchange, dateStr) {
  const rule = expiryRuleFor(exchange, dateStr);
  return !!rule && EXPIRY_DOW_NAMES[new Date(dateStr + 'T00:00:00Z').getUTCDay()] === rule.weekday;
}

// Header wording for the month-end tables: "Tuesday" while one rule covers the
// data, otherwise the history, e.g. "expiry weekday (Thu → Tue from Sep 2025)".
function monthEndExpiryWeekdayLabel(exchange, dailyAll) {
  const first = dailyAll.reduce((mn, r) => (!mn || r.date < mn ? r.date : mn), '');
  const last = dailyAll.reduce((mx, r) => (r.date > mx ? r.date : mx), '');
  const rules = EXPIRY_RULES.filter(r => r.exchange === exchange
    && (r.effective_to === null || r.effective_to >= first)
    && (r.effective_from === null || r.effective_from <= last));
  if (rules.length <= 1) return rules.length ? rules[0].weekday : 'expiry weekday';
  const mon = s => new Date(s + 'T00:00:00Z').toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const steps = rules.map((r, i) => i === 0 || !r.effective_from
    ? r.weekday.slice(0, 3)
    : `${r.weekday.slice(0, 3)} from ${mon(r.effective_from)}`);
  return `expiry weekday (${steps.join(' → ')})`;
}

// Whether `dateStr` can hold an expiry: a date the data shows trading; else not a
// weekend or listed holiday, and after the data's last date (a weekday the data has
// passed and lacks was a closure)
function expiryCanTrade(exchange, dateStr, tradingDates, lastDataDate) {
  if (tradingDates.has(dateStr)) return true;
  const wd = new Date(dateStr + 'T00:00:00Z').getUTCDay();
  if (wd === 0 || wd === 6 || isExchangeHoliday(exchange, dateStr)) return false;
  return dateStr > lastDataDate;
}

// ── Month-end expiry comparison (NSE & BSE only) ──────────────────────────────
// Derived from observed trading dates in DATA.daily_all, plus EQUITY_HOLIDAYS for
// days after the data. Expiry = the calendar month's last scheduled expiry
// day per EXPIRY_RULES (last Tuesday for NSE since Sep 2025, last Thursday
// before; see the table for BSE); if that exact date isn't a trading day
// (expiryCanTrade), walk back one calendar day at a time until landing on one that is.
// Rows that leave some sessions out carry every session's date as tradingDates
// (the contracts view, 23-contracts-view.js, drops days without contract counts),
// so a session without figures is never taken for a holiday; likewise below.
function computeMonthExpiryDates(dailyAll, exchange) {
  const tradingDates = dailyAll.tradingDates || new Set(dailyAll.map(r => r.date));
  const monthsSet = new Set(dailyAll.map(r => r.date.slice(0, 7)));
  const lastDataDate = dailyAll.reduce((mx, r) => (r.date > mx ? r.date : mx), '');
  const pad2 = n => String(n).padStart(2, '0');
  const toStr = d => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;

  const results = [];
  monthsSet.forEach(monthKey => {
    const [y, m] = monthKey.split('-').map(Number);
    const lastDayNum = new Date(Date.UTC(y, m, 0)).getUTCDate(); // last calendar day of month m
    const cursor = new Date(Date.UTC(y, m - 1, lastDayNum));
    // Latest day of the month that is a scheduled expiry under the rule in
    // force on that day. A month straddling a rule change therefore ends on
    // the new rule's last weekday if that falls on/after the change, else on
    // the old rule's (BSE Jan 2025: Friday rule to 5 Jan, then Tuesday → 28 Jan).
    while (cursor.getUTCDate() > 1 && !isScheduledExpiry(exchange, toStr(cursor))) cursor.setUTCDate(cursor.getUTCDate() - 1);
    if (!isScheduledExpiry(exchange, toStr(cursor))) return; // no rule covers this month

    // Walk back off non-trading days: a day the data has passed and lacks, a weekend,
    // or a listed holiday (EQUITY_HOLIDAYS); a weekday after the data that is not a
    // listed holiday is taken to trade. An expiry that lands after the data (this
    // month's last Tuesday hasn't happened yet) is skipped, so a missing future
    // date is never misread as a holiday.
    let dateStr = toStr(cursor);
    let guard = 10; // holidays cluster at most a few days; bail out rather than loop unbounded
    while (!expiryCanTrade(exchange, dateStr, tradingDates, lastDataDate) && guard-- > 0) {
      cursor.setUTCDate(cursor.getUTCDate() - 1);
      dateStr = toStr(cursor);
    }
    if (dateStr > lastDataDate) return;
    if (tradingDates.has(dateStr)) results.push({ monthKey, expiryDate: dateStr });
  });
  return results.sort((a, b) => a.monthKey.localeCompare(b.monthKey));
}

// Same idea as computeMonthExpiryDates but scoped to each ISO week instead of
// each calendar month: that week's scheduled expiry day per EXPIRY_RULES
// (Tuesday NSE / Thursday BSE today), or the nearest earlier trading day if
// that's a holiday — bounded to not walk back past that week's own Monday (a
// holiday-shift never borrows from last week).
function computeWeekExpiryDates(dailyAll, exchange) {
  const tradingDates = dailyAll.tradingDates || new Set(dailyAll.map(r => r.date));
  const pad2 = n => String(n).padStart(2, '0');
  const toStr = d => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const parseUTC = s => new Date(s + 'T00:00:00Z');
  const mondayOf = d => {
    const day = d.getUTCDay();
    const diff = day === 0 ? -6 : 1 - day;
    const m = new Date(d);
    m.setUTCDate(m.getUTCDate() + diff);
    return m;
  };

  const lastDataDate = dailyAll.reduce((mx, r) => (r.date > mx ? r.date : mx), '');
  const weeksSet = new Set();
  dailyAll.forEach(r => weeksSet.add(toStr(mondayOf(parseUTC(r.date)))));

  const results = [];
  weeksSet.forEach(weekStartStr => {
    const monday = parseUTC(weekStartStr);
    // The week's scheduled expiry: the day (Mon–Fri) whose weekday matches the
    // rule in force on that day. Rule boundaries are Mondays, so exactly one
    // day qualifies; the latest is taken should a mid-week change ever qualify two.
    let target = null;
    for (let i = 4; i >= 0 && !target; i--) {
      const c = new Date(monday);
      c.setUTCDate(monday.getUTCDate() + i);
      if (isScheduledExpiry(exchange, toStr(c))) target = c;
    }
    if (!target) return;
    // Same walk-back and future-expiry guard as computeMonthExpiryDates: a listed
    // holiday moves the expiry at once (Tue 24 Nov 2026 → Mon 23 Nov with data to
    // the 23rd), but an expiry day still after the data has not happened yet.
    const cursor = new Date(target);
    let dateStr = toStr(cursor);
    while (!expiryCanTrade(exchange, dateStr, tradingDates, lastDataDate) && cursor.getTime() >= monday.getTime()) {
      cursor.setUTCDate(cursor.getUTCDate() - 1);
      dateStr = toStr(cursor);
    }
    if (dateStr > lastDataDate) return;
    if (tradingDates.has(dateStr) && cursor.getTime() >= monday.getTime()) {
      results.push({ weekStart: weekStartStr, expiryDate: dateStr });
    }
  });
  return results.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}

// ── Expiry-day counts per period (NSE & BSE only) ────────────────────────────
// An exchange's expiry days are its weekly expiries from computeWeekExpiryDates
// (the benchmark index — Nifty / Sensex — on the weekday in force, moved to the
// previous trading day of the same week for a holiday; a week's expiry counts
// once it has traded). The month-end expiry is one of them. NSE and BSE expire
// on different weekdays, so a month or quarter can hold one more expiry for one
// exchange than the other, which lifts its daily average; the counts show it.
// Sets are cached per daily_all array (a fee-mode reload brings new arrays).
const EXPIRY_DATES_CACHE = new WeakMap();

function expiryDateSet(dailyAll, exchange) {
  let byEx = EXPIRY_DATES_CACHE.get(dailyAll);
  if (!byEx) { byEx = {}; EXPIRY_DATES_CACHE.set(dailyAll, byEx); }
  if (!byEx[exchange]) byEx[exchange] = new Set(computeWeekExpiryDates(dailyAll, exchange).map(e => e.expiryDate));
  return byEx[exchange];
}

// Pre-expiry sessions: in each Mon–Sun week, the session on the scheduled
// pre-expiry weekday (the expiry rule's weekday − 1, the rule in force that
// week), counted only when it traded before the week's expiry as
// computeWeekExpiryDates finds it (moved earlier for a holiday). When a holiday
// moved the expiry onto that day, the week has no pre-expiry session (the day
// is the expiry). A week whose expiry is still ahead of the data keeps its
// pre-expiry session. Cached per daily_all array, as expiryDateSet.
const PRE_EXPIRY_DATES_CACHE = new WeakMap();

function preExpiryDateSet(dailyAll, exchange) {
  let byEx = PRE_EXPIRY_DATES_CACHE.get(dailyAll);
  if (!byEx) { byEx = {}; PRE_EXPIRY_DATES_CACHE.set(dailyAll, byEx); }
  if (byEx[exchange]) return byEx[exchange];
  const out = new Set();
  byEx[exchange] = out;
  if (!EXPIRY_RULES.some(r => r.exchange === exchange)) return out;
  const trading = dailyAll.tradingDates || new Set(dailyAll.map(r => r.date));
  const lastDataDate = dailyAll.reduce((mx, r) => (r.date > mx ? r.date : mx), '');
  const expiryByWeek = new Map(computeWeekExpiryDates(dailyAll, exchange).map(e => [e.weekStart, e.expiryDate]));
  const day = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const mondays = new Set(dailyAll.map(r => { const wd = new Date(r.date + 'T00:00:00Z').getUTCDay(); return day(r.date, wd === 0 ? -6 : 1 - wd); }));
  mondays.forEach(monday => {
    let target = null;
    for (let i = 4; i >= 0 && !target; i--) if (isScheduledExpiry(exchange, day(monday, i))) target = day(monday, i);
    if (!target || target === monday) return;
    const pre = day(target, -1);
    if (!trading.has(pre)) return;
    const expiry = expiryByWeek.get(monday);
    if (expiry ? pre < expiry : target > lastDataDate) out.add(pre);
  });
  return out;
}

// Expiry days among `rows` (rows of dailyAll); null for an exchange with no expiry rule (MCX)
function countExpiryDays(rows, dailyAll, exchange) {
  if (!EXPIRY_RULES.some(r => r.exchange === exchange)) return null;
  const set = expiryDateSet(dailyAll, exchange);
  return rows.filter(r => set.has(r.date)).length;
}

// Expiry count cell. One exchange: "4"; several: "N4·B5", amber when the
// counts differ (the daily averages then are not like for like). '' for none.
const EXPIRY_LETTER = { nse: 'N', bse: 'B' };

function expiryCountHTML(list) {
  if (!list || !list.length) return '';
  const desc = e => `${e.expiries} expiry day${e.expiries === 1 ? '' : 's'} in ${e.days} trading day${e.days === 1 ? '' : 's'}`;
  if (list.length === 1) return `<span class="exp-count" title="${desc(list[0])}">${list[0].expiries}</span>`;
  const differ = list.some(e => e.expiries !== list[0].expiries);
  const title = list.map(e => `${e.exchange.toUpperCase()}: ${desc(e)}`).join(' · ')
    + (differ ? ' — counts differ, so the daily averages are not like for like' : '');
  const parts = list.map(e => `<span class="${MS_META[e.exchange]?.cls || ''}">${EXPIRY_LETTER[e.exchange] || e.exchange.toUpperCase()}${e.expiries}</span>`);
  return `<span class="exp-count${differ ? ' exp-diff' : ''}" title="${title}">${parts.join('<span class="exp-sep">·</span>')}</span>`;
}

// ── Month-end expiry lookups, by index into DATA.monthly/DATA.quarterly —
// mirrors getMAvg/getQAvg's indexing scheme so the dropdown rows can reuse
// the same mOpts/qOpts option lists and default-selection logic.
function getExpiryDateForMonthLabel(exchange, monthLabel, dailyAll) {
  const rec0 = dailyAll.find(r => r.fy_month === monthLabel);
  if (!rec0) return null;
  const monthKey = rec0.date.slice(0, 7);
  const match = computeMonthExpiryDates(dailyAll, exchange).find(e => e.monthKey === monthKey);
  return match ? match.expiryDate : null;
}

function getExpiryValueForMonthIdx(mIdx, exchange, segKey) {
  const m = rsData().monthly?.[mIdx];
  if (!m) return null;
  const dailyAll = rsData().daily_all || [];
  const expiryDate = getExpiryDateForMonthLabel(exchange, m.month, dailyAll);
  const rec = expiryDate ? dailyAll.find(r => r.date === expiryDate) : null;
  if (!rec) return null;
  const rf = getRevFieldObj(segKey);
  return { label: m.month, value: rec[rf.dField] || 0, flags: periodFlags(rec, segKey) };
}

function getExpiryValueForQuarterLabel(quarterLabel, exchange, segKey) {
  if (!quarterLabel) return null;
  const dailyAll = rsData().daily_all || [];
  const rf = getRevFieldObj(segKey);
  const byDate = new Map(dailyAll.map(r => [r.date, r]));
  const recs = computeMonthExpiryDates(dailyAll, exchange)
    .map(e => byDate.get(e.expiryDate))
    .filter(rec => rec && rec.fy_quarter === quarterLabel);
  const vals = recs.map(rec => rec[rf.dField] || 0);
  if (!vals.length) return null;
  return { label: quarterLabel, value: vals.reduce((s, v) => s + v, 0) / vals.length, flags: rowsFlags(recs, segKey) };
}

function getExpiryValueForQuarterIdx(qIdx, exchange, segKey) {
  const q = rsData().quarterly?.[qIdx];
  return q ? getExpiryValueForQuarterLabel(q.quarter, exchange, segKey) : null;
}

function renderExpiryMonthRow(rowNum, mIdx, exchange, segKey) {
  const cur   = getExpiryValueForMonthIdx(mIdx, exchange, segKey);
  const valEl = document.getElementById(`expiryMVal${rowNum}-${segKey}`);
  const chgEl = document.getElementById(`expiryMChg${rowNum}-${segKey}`);
  if (valEl) valEl.innerHTML = cur ? wireVal(cur.value, 2) + flagTags(cur.flags) : '—';
  if (chgEl) {
    // True calendar-adjacent previous month, independent of whatever the row above shows.
    const prev = getExpiryValueForMonthIdx(mIdx - 1, exchange, segKey);
    chgEl.innerHTML = (prev && prev.value && cur) ? wireChg((cur.value - prev.value) / prev.value) : '';
  }
}

function renderExpiryQuarterRow(rowNum, qIdx, exchange, segKey) {
  const cur   = getExpiryValueForQuarterIdx(qIdx, exchange, segKey);
  const q     = rsData().quarterly?.[qIdx];
  const valEl = document.getElementById(`expiryQVal${rowNum}-${segKey}`);
  const chgEl = document.getElementById(`expiryQChg${rowNum}-${segKey}`);
  const yoyEl = document.getElementById(`expiryQYoy${rowNum}-${segKey}`);
  if (valEl) valEl.innerHTML = cur ? wireVal(cur.value, 2) + flagTags(cur.flags) : '—';
  if (chgEl) {
    const prev = getExpiryValueForQuarterIdx(qIdx - 1, exchange, segKey);
    chgEl.innerHTML = (prev && prev.value && cur) ? wireChg((cur.value - prev.value) / prev.value) : '';
  }
  if (yoyEl) {
    const yoyLabel = q ? getYoYQuarter(q.quarter) : null;
    const yoyRef   = yoyLabel ? getExpiryValueForQuarterLabel(yoyLabel, exchange, segKey) : null;
    yoyEl.innerHTML = (yoyRef && yoyRef.value && cur) ? wireChg((cur.value - yoyRef.value) / yoyRef.value) : '';
  }
}

function syncExpiryM(rowNum, mIdx) {
  XL_SEGS.forEach(sk => {
    const sel = document.getElementById(`expiryM${rowNum}-${sk}`);
    if (sel && parseInt(sel.value) !== mIdx) sel.value = mIdx;
    renderExpiryMonthRow(rowNum, mIdx, currentExchange, sk);
  });
}

function syncExpiryQ(rowNum, qIdx) {
  XL_SEGS.forEach(sk => {
    const sel = document.getElementById(`expiryQ${rowNum}-${sk}`);
    if (sel && parseInt(sel.value) !== qIdx) sel.value = qIdx;
    renderExpiryQuarterRow(rowNum, qIdx, currentExchange, sk);
  });
}

function buildExpiryComparisonHTML(exchange, segKey, mOpts, qOpts) {
  const dailyAll = rsData().daily_all || [];
  const u = revUnit();
  if (!dailyAll.length) return '';

  const mkSel = (id, opts) => `<select class="xl-row-sel" id="${id}">${opts}</select>`;

  // 8 + 6 independently selectable rows — values/deltas populated after
  // render by wireExpiryDropdowns() (called from buildRevenueSummary), same
  // two-pass approach the FY/Quarter/Month table already uses.
  const monthRowsHTML = Array.from({ length: 8 }, (_, r) => `
    <tr>
      <td>${mkSel(`expiryM${r}-${segKey}`, mOpts)}</td>
      <td class="wire-value" id="expiryMVal${r}-${segKey}"></td>
      <td id="expiryMChg${r}-${segKey}"></td>
    </tr>`).join('');

  const quarterRowsHTML = Array.from({ length: 6 }, (_, r) => `
    <tr>
      <td>${mkSel(`expiryQ${r}-${segKey}`, qOpts)}</td>
      <td class="wire-value" id="expiryQVal${r}-${segKey}"></td>
      <td id="expiryQChg${r}-${segKey}"></td>
      <td id="expiryQYoy${r}-${segKey}"></td>
    </tr>`).join('');

  const expiryWeekday = monthEndExpiryWeekdayLabel(exchange, dailyAll);
  return `
  <div style="margin-top:var(--space-4)">
    <div class="xl-seg-header">${exchange.toUpperCase()} Month-End Expiry Comparison <span class="xl-seg-unit">last trading day on/before the month's last ${expiryWeekday} · ${u.unit}</span></div>
    <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:var(--space-3)">
      <div class="wire-table-scroll" style="flex:1;min-width:260px">
        <table class="wire-table expiry-month-table">
          <thead><tr><th>Month</th><th>Val (${u.short})</th><th>MoM</th></tr></thead>
          <tbody>${monthRowsHTML}</tbody>
        </table>
      </div>
      <div class="wire-table-scroll" style="flex:1;min-width:260px">
        <table class="wire-table expiry-quarter-table">
          <thead><tr><th>Quarter</th><th>Val (${u.short})</th><th>QoQ</th><th>YoY</th></tr></thead>
          <tbody>${quarterRowsHTML}</tbody>
        </table>
      </div>
    </div>
  </div>`;
}

// Isolates "is month-end special" from "is this just a normal weekly expiry":
// for each month, averages that month's OTHER weekly-expiry days (excluding
// the month-end one itself) and compares against the month-end figure.
function buildWeeklyVsMonthEndHTML(exchange, segKey) {
  const rf = getRevFieldObj(segKey);
  const dailyAll = rsData().daily_all || [];
  if (!dailyAll.length) return '';
  const byDate = new Map(dailyAll.map(r => [r.date, r]));

  const monthEndByKey = new Map(computeMonthExpiryDates(dailyAll, exchange).map(e => [e.monthKey, e.expiryDate]));

  const weeksByMonth = new Map();
  computeWeekExpiryDates(dailyAll, exchange).forEach(w => {
    const mk = w.expiryDate.slice(0, 7);
    if (!weeksByMonth.has(mk)) weeksByMonth.set(mk, []);
    weeksByMonth.get(mk).push(w.expiryDate);
  });

  const rows = [];
  weeksByMonth.forEach((weekDates, monthKey) => {
    const meDate = monthEndByKey.get(monthKey);
    const meRec  = meDate ? byDate.get(meDate) : null;
    if (!meRec) return;
    const otherRecs = weekDates
      .filter(d => d !== meDate)
      .map(d => byDate.get(d))
      .filter(Boolean);
    const otherVals = otherRecs.map(r => r[rf.dField] || 0);
    if (!otherVals.length) return; // month had no other weekly expiry to compare against
    const avgWeekly = otherVals.reduce((s, v) => s + v, 0) / otherVals.length;
    const monthEndVal = meRec[rf.dField] || 0;
    const diff = avgWeekly ? (monthEndVal - avgWeekly) / avgWeekly : null;
    rows.push({ monthKey, fy_month: meRec.fy_month, avgWeekly, monthEndVal, diff,
      weeklyFlags: rowsFlags(otherRecs, segKey), monthEndFlags: periodFlags(meRec, segKey) });
  });
  rows.sort((a, b) => a.monthKey.localeCompare(b.monthKey));
  if (!rows.length) return '';

  const recent = rows.slice(-12);
  const rowsHTML = recent.map(r => `
    <tr>
      <td>${r.fy_month}</td>
      <td class="wire-value">${wireVal(r.avgWeekly, 2)}${flagTags(r.weeklyFlags)}</td>
      <td class="wire-value">${wireVal(r.monthEndVal, 2)}${flagTags(r.monthEndFlags)}</td>
      ${wireDeltaTd(r.diff)}
    </tr>`).join('');

  // Summary rows: avg of each column over the trailing N months, drawn from the
  // full `rows` history (not just the 12 displayed above) so "Last 3/6 Months"
  // stay correct even if the table's own window were ever narrowed.
  const avg = arr => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null;
  const summaryHTML = [3, 6, 12].map(n => {
    const window = rows.slice(-n);
    const avgWeekly = avg(window.map(r => r.avgWeekly));
    const avgMonthEnd = avg(window.map(r => r.monthEndVal));
    const diff = avgWeekly ? (avgMonthEnd - avgWeekly) / avgWeekly : null;
    return `
    <tr class="xl-r-cur">
      <td>Last ${n} Months Avg</td>
      <td class="wire-value">${wireVal(avgWeekly, 2)}${flagTags(mergeFlags(window.map(r => r.weeklyFlags)))}</td>
      <td class="wire-value">${wireVal(avgMonthEnd, 2)}${flagTags(mergeFlags(window.map(r => r.monthEndFlags)))}</td>
      ${wireDeltaTd(diff)}
    </tr>`;
  }).join('');

  return `
  <div style="margin-top:var(--space-4)">
    <div class="xl-seg-header">${exchange.toUpperCase()} Weekly vs Month-End Expiry <span class="xl-seg-unit">avg of that month's other weekly expiries vs the month-end one · ${revUnit().unit}</span></div>
    <div class="wire-table-scroll" style="margin-top:var(--space-3)">
      <table class="wire-table wvm-table">
        <thead><tr><th>Month</th><th>Avg Weekly Expiry</th><th>Month-End Expiry</th><th>Difference</th></tr></thead>
        <tbody>${rowsHTML}${summaryHTML}</tbody>
      </table>
    </div>
  </div>`;
}

// ── Excel-style Revenue Summary ──────────────────────────────────────────────

// ── Wire-table formatters — exact match to the reference's bare-number style
// (no ₹/Cr, whole-number % deltas, no leading + sign) ─────────────────────────
function wireVal(v, decimals) {
  if (v == null || isNaN(v)) return '—';
  return v.toFixed(decimals);
}

function xlValPlain(v, decimals) {
  if (v == null || isNaN(v)) return '<span class="xl-num">—</span>';
  return `<span class="xl-num">${wireVal(v, decimals)}</span>`;
}

function wireChg(val) {
  if (val == null || isNaN(val)) return '<span class="xl-chg xl-neu">—</span>';
  const pct = Math.round(val * 100);
  const cls = pct > 0 ? 'xl-pos' : pct < 0 ? 'xl-neg' : 'xl-neu';
  return `<span class="xl-chg ${cls}">${pct}%</span>`;
}

function wireDeltaTd(val) {
  if (val == null || isNaN(val)) return '<td></td>';
  const pct = Math.round(val * 100);
  const cls = pct > 0 ? 'positive' : pct < 0 ? 'negative' : 'neutral';
  return `<td class="wire-delta ${cls}">${pct}%</td>`;
}

// ── Per-exchange sources ──────────────────────────────────────────────────────
// A combined view's daily average for any period is the sum of each
// exchange's own daily average for it (that exchange's revenue ÷ its own
// trading days). Single-exchange views have one source, DATA itself, so the
// sum is just that exchange's figure. An exchange with no rows for the
// period adds nothing (e.g. MCX alone before NSE/BSE data starts in FY 2024).
function revenueSources() {
  const data = rsData();
  return data.components || [{ exchange: currentExchange, quarterly: data.quarterly || [], monthly: data.monthly || [], daily_all: data.daily_all || [] }];
}

// The exchanges behind segment segKey's figures. In the NSE+BSE contracts view
// Futures are NSE's alone (fut_note: BSE's one F&O contract count is all under Options), so its
// expiry counts and "Last 5 Days" breakdown leave BSE out; otherwise every source.
function segSources(segKey) {
  const srcs = revenueSources();
  return segKey === 'futures' && rsView()?.fut_note ? srcs.filter(src => src.exchange === 'nse') : srcs;
}

function sumOverSources(perSource) {
  const vals = revenueSources().map(perSource).filter(v => v != null);
  return vals.length ? vals.reduce((a, v) => a + v, 0) : null;
}

// Over every exchange behind the view (one for single-exchange views)
function sourcesFlags(perSource) { return mergeFlags(revenueSources().map(perSource)); }

function quarterFlags(label, segKey) {
  return sourcesFlags(src => periodFlags(src.quarterly.find(q => q.quarter === label), segKey));
}

function monthFlags(label, segKey) {
  return sourcesFlags(src => {
    const m = (src.monthly || []).find(x => x.month === label);
    return m ? periodFlags(m, segKey) : rowsFlags(src.daily_all.filter(r => r.fy_month === label), segKey);
  });
}

function fyFlags(fyStr, segKey) {
  return sourcesFlags(src => mergeFlags(src.quarterly.filter(q => q.quarter.endsWith(fyStr)).map(q => periodFlags(q, segKey))));
}

// Rows of each exchange's daily series from `from` to `to` (slice indices)
function tailFlags(from, to, segKey) {
  return sourcesFlags(src => rowsFlags(src.daily_all.slice(from, to), segKey));
}

// The 125 trading days ending at a month's last trading day (as getM6mAvg)
function m6Flags(monthLabel, segKey) {
  return sourcesFlags(src => {
    const window = m6WindowOf(src.daily_all, monthLabel);
    return window ? rowsFlags(window, segKey) : NO_FLAGS;
  });
}

// A weekday's last n occurrences, or all of them within one quarter
function weekdayFlags(weekday, n, segKey) {
  return sourcesFlags(src => rowsFlags(src.daily_all.filter(r => r.day === weekday).slice(-n), segKey));
}

function weekdayQuarterFlags(weekday, qLabel, segKey) {
  return sourcesFlags(src => rowsFlags(src.daily_all.filter(r => r.day === weekday && r.fy_quarter === qLabel), segKey));
}

// Expiry days and trading days behind a period, per exchange with an expiry
// rule that has rows in it: [{ exchange, expiries, days }] (see expiryCountHTML),
// over segment segKey's exchanges (segSources)
function sourcesExpiryCounts(rowsOf, segKey) {
  return segSources(segKey).map(src => {
    const rows = rowsOf(src);
    const n = rows.length ? countExpiryDays(rows, src.daily_all, src.exchange) : null;
    return n == null ? null : { exchange: src.exchange, expiries: n, days: rows.length };
  }).filter(Boolean);
}

// Exchanges behind the view's segKey figures that have expiry counts (NSE, BSE; not MCX)
function viewExpiryExchanges(segKey) {
  return segSources(segKey).map(src => src.exchange).filter(ex => EXPIRY_RULES.some(r => r.exchange === ex));
}

function quarterExpiryCounts(label, segKey) { return sourcesExpiryCounts(src => src.daily_all.filter(r => r.fy_quarter === label), segKey); }
function monthExpiryCounts(label, segKey)   { return sourcesExpiryCounts(src => src.daily_all.filter(r => r.fy_month === label), segKey); }
function fyExpiryCounts(fyStr, segKey)      { return sourcesExpiryCounts(src => src.daily_all.filter(r => r.fy === fyStr), segKey); }
function tailExpiryCounts(from, to, segKey) { return sourcesExpiryCounts(src => src.daily_all.slice(from, to), segKey); }

// Average daily value of segment segKey over each exchange's trailing rows
// `from`..`to` (slice indices), summed over the view's exchanges (as the
// enriched files' weekly windows are combined); null when no exchange has rows.
// Used for windows the enriched files don't carry ("Last 10 Days").
function tailAvg(from, to, segKey) {
  const f = getRevFieldObj(segKey).dField;
  const avgs = segSources(segKey).map(src => {
    const rows = src.daily_all.slice(from, to);
    return rows.length ? rows.reduce((a, r) => a + (+r[f] || 0), 0) / rows.length : null;
  }).filter(v => v != null);
  return avgs.length ? avgs.reduce((a, v) => a + v, 0) : null;
}

// The 125 trading days ending at a month's last trading day (as getM6mAvg)
function m6ExpiryCounts(monthLabel, segKey) {
  return sourcesExpiryCounts(src => {
    const daily = src.daily_all;
    const endIdx = daily.reduce((last, r, i) => r.fy_month === monthLabel ? i : last, -1);
    return endIdx < 0 ? [] : daily.slice(Math.max(0, endIdx - 124), endIdx + 1);
  }, segKey);
}

// The latest row of each weekday (the "Mon–Fri Avg (Latest)" week)
function latestWeekdaysExpiryCounts(segKey) {
  return sourcesExpiryCounts(src => WEEKDAYS.map(d => src.daily_all.filter(r => r.day === d).pop()).filter(Boolean), segKey);
}

// ── "Last 5 Days" breakdown (hover on the row, chip when a weekday repeats) ───
// The last 5 trading rows are a plain trailing slice, so a holiday in the
// window drops one weekday and repeats another (BSE, 4–11 Nov 2026: two
// Wednesdays, which are pre-expiry days, and no Tuesday). Per source:
// the 5 sessions tagged expiry / pre-expiry, the weekdays repeated or missing,
// the holidays inside the window, and the latest row of each weekday with its
// average (the "Mon–Fri Avg (Latest)" row's figure). `sources` defaults to the
// exchanges behind the view's segKey figures (segSources: NSE alone for Futures
// in the NSE+BSE contracts view); callers outside the view pass [{ exchange, daily_all }].
const L5_DAY_MS = 86400000;
const l5DayAfter = iso => new Date(Date.parse(iso + 'T00:00:00Z') + L5_DAY_MS).toISOString().slice(0, 10);

function lastFiveBreakdown(segKey, sources) {
  const field = getRevFieldObj(segKey).dField;
  return (sources || segSources(segKey)).map(src => {
    const daily = src.daily_all || [];
    const hasExpiry = EXPIRY_RULES.some(r => r.exchange === src.exchange);
    const exp = hasExpiry ? expiryDateSet(daily, src.exchange) : new Set();
    const tagAt = i => {
      const r = daily[i];
      if (!hasExpiry) return '';
      if (exp.has(r.date)) return 'expiry';
      const next = daily[i + 1];
      if (next ? exp.has(next.date) : isScheduledExpiry(src.exchange, l5DayAfter(r.date))) return 'pre-expiry';
      return '';
    };
    const item = i => ({ date: daily[i].date, day: daily[i].day, value: daily[i][field] || 0, tag: tagAt(i) });
    const start = Math.max(0, daily.length - 5);
    const last5 = daily.slice(start).map((_, k) => item(start + k));
    const counts = {};
    last5.forEach(s => { counts[s.day] = (counts[s.day] || 0) + 1; });
    const repeats = WEEKDAYS.filter(d => counts[d] > 1).map(d => ({ day: d, n: counts[d] }));
    const missing = WEEKDAYS.filter(d => !counts[d]);
    const holidays = [];
    if (last5.length > 1) {
      const have = new Set(last5.map(s => s.date));
      for (let d = l5DayAfter(last5[0].date); d < last5[last5.length - 1].date; d = l5DayAfter(d)) {
        const dow = new Date(d + 'T00:00:00Z').getUTCDay();
        if (dow >= 1 && dow <= 5 && !have.has(d)) holidays.push(d);
      }
    }
    const latest = WEEKDAYS.map(d => {
      for (let i = daily.length - 1; i >= 0; i--) if (daily[i].day === d) return item(i);
      return null;
    }).filter(Boolean);
    const avg = list => list.length ? list.reduce((a, s) => a + s.value, 0) / list.length : null;
    return { exchange: src.exchange, last5, avgLast5: avg(last5), repeats, missing, holidays, latest, avgLatest: avg(latest) };
  });
}

// "Wed 11 Nov"
function l5Date(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  return `${EXPIRY_DOW_NAMES[d.getUTCDay()].slice(0, 3)} ${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]}`;
}

// "Wednesday twice, no Tuesday (10 Nov holiday)", or '' when one of each
function l5MixNote(b) {
  if (!b.repeats.length) return '';
  const times = n => (n === 2 ? 'twice' : `${n} times`);
  const hol = b.holidays.map(d => l5Date(d).slice(4)).join(', ');
  return `${b.repeats.map(r => `${r.day} ${times(r.n)}`).join(', ')}`
    + `${b.missing.length ? `, no ${b.missing.join(' or ')}` : ''}`
    + `${hol ? ` (${hol} holiday${b.holidays.length > 1 ? 's' : ''})` : ''}`;
}

// Plain-text tooltip for the "Last 5 Days" row: the 5 sessions and the latest
// Mon–Fri. `amount` formats an average (revUnit().amount; ₹ Cr by default).
function lastFiveTitle(list, amount = v => `₹${fmtNum(v, 2)} Cr`) {
  const multi = list.length > 1;
  const sess = s => `${l5Date(s.date)} · ${fmtNum(s.value, 2)}${s.tag ? ` (${s.tag})` : ''}`;
  const blocks = list.map(b => {
    const pre = multi ? `${b.exchange.toUpperCase()} — ` : '';
    const note = l5MixNote(b);
    return [
      `${pre}Last 5 sessions (avg ${amount(b.avgLast5)}):`,
      ...b.last5.map(s => '  ' + sess(s)),
      ...(note ? [`  → ${note}`] : []),
      `${pre}One of each weekday (latest Mon–Fri):`,
      ...b.latest.map(s => '  ' + sess(s)),
      `  → avg ${amount(b.avgLatest)}`,
    ].join('\n');
  });
  if (multi) {
    const sum = list.reduce((a, b) => a + (b.avgLatest || 0), 0);
    blocks.push(`Mon–Fri latest avg, ${list.map(b => b.exchange.toUpperCase()).join(' + ')}: ${amount(sum)}`);
  }
  return blocks.join('\n\n');
}

// Amber chip beside the label when a weekday repeats: "2× Wed". Combined views
// show it once when every exchange repeats the same, else per exchange ("B 2× Wed").
function lastFiveChip(list, title) {
  const rep = b => b.repeats.map(r => `${r.n}× ${r.day.slice(0, 3)}`).join(', ');
  const hit = list.filter(b => b.repeats.length);
  if (!hit.length) return '';
  const same = hit.length === list.length && hit.every(b => rep(b) === rep(hit[0]));
  const text = same ? rep(hit[0])
    : hit.map(b => `${list.length > 1 ? (EXPIRY_LETTER[b.exchange] || b.exchange.toUpperCase()) + ' ' : ''}${rep(b)}`).join(' · ');
  return `<span class="l5-mix" title="${escHtml(title)}">${text}</span>`;
}

// The "Last 5 Days" label with its tooltip
function lastFiveLabel(title, text = 'Last 5 Days') {
  return `<span class="l5-hover" title="${escHtml(title)}">${text}<span class="l5-i" aria-hidden="true">ⓘ</span></span>`;
}

// A % change between periods, one of which contains modelled MCX days, is not shown
const CMP_MODELLED_SPAN = `<span class="xl-chg xl-neu cmp-na" title="${MCX_MODELLED_TITLE}">—</span>`;
const CMP_MODELLED_TD = `<td class="wire-delta neutral cmp-na" title="${MCX_MODELLED_TITLE}">—</td>`;

// ── Simple avg getters (no derived comparisons) ───────────────────────────────
// Pure cores over one exchange's rows (rf = getRevFieldObj(segKey)), shared by
// the getters below and the phone glance's summary (rsPhoneSummary)
function fyAvgOf(quarterly, fyStr, rf) {
  const quarters = quarterly.filter(q => q.quarter.endsWith(fyStr));
  if (!quarters.length) return null;
  const rev  = quarters.reduce((s, q) => s + (q[rf.qField] || 0), 0);
  const days = quarters.reduce((s, q) => s + (q.days || q.trading_days || 1), 0);
  return rev / days;
}

function qAvgOf(q, rf) {
  return q ? q[rf.qField] / (q.days || q.trading_days || 1) : null;
}

function mAvgOf(m, rf) {
  return m ? m[rf.mField] / (m.trading_days || m.days || 1) : null;
}

// The 125 trading days ending at the month's last trading day (null without one)
function m6WindowOf(daily, monthLabel) {
  const endIdx = daily.reduce((last, r, i) => r.fy_month === monthLabel ? i : last, -1);
  return endIdx < 0 ? null : daily.slice(Math.max(0, endIdx - 124), endIdx + 1);
}

function m6AvgOf(daily, monthLabel, rf) {
  const window = m6WindowOf(daily, monthLabel);
  return window ? window.reduce((s, r) => s + (r[rf.dField] || 0), 0) / window.length : null;
}

function getFYAvg(fyStr, segKey) {
  const rf = getRevFieldObj(segKey);
  const value = sumOverSources(src => fyAvgOf(src.quarterly, fyStr, rf));
  return value == null ? null : { label: fyStr, value };
}

function getQAvg(qIdx, segKey) {
  const q = rsData().quarterly[qIdx];
  return q ? { label: q.quarter, value: qAvgOf(q, getRevFieldObj(segKey)) } : null;
}

function getMAvg(mIdx, segKey) {
  const m = rsData().monthly[mIdx];
  return m ? { label: m.month, value: mAvgOf(m, getRevFieldObj(segKey)) } : null;
}

// "Avg 6M (125 days)": average of the last 125 trading days ending at the
// month's last trading day — the pipelines' avg_6m (seg_summary in
// scripts/*_pipeline.py), so for the latest month it equals the enriched
// value. Not an average of six calendar-month averages, which would weight a
// partial month like a full one.
const AVG_6M_LABEL = 'Avg 6M (125 days)';

function getM6mAvg(mIdx, segKey) {
  const rf = getRevFieldObj(segKey);
  const m  = rsData().monthly[mIdx];
  if (!m) return null;
  return sumOverSources(src => m6AvgOf(src.daily_all, m.month, rf));
}

// ── Per-row render functions ──────────────────────────────────────────────────
// % change shown on each comparison row = (row0 - rowN) / rowN
// i.e. "current period is X% vs this row"

function renderFYRow(rowNum, fyStr, segKey) {
  const cur   = getFYAvg(fyStr, segKey);
  const flags = fyFlags(fyStr, segKey);
  const valEl = document.getElementById('xlFYVal' + rowNum + '-' + segKey);
  const chgEl = document.getElementById('xlFYChg' + rowNum + '-' + segKey);
  const expEl = document.getElementById('xlFYExp' + rowNum + '-' + segKey);
  if (valEl) valEl.innerHTML = xlValPlain(cur?.value, 2) + flagTags(flags);
  if (expEl) expEl.innerHTML = cur ? expiryCountHTML(fyExpiryCounts(fyStr, segKey)) : '';
  if (rsRatioShown(segKey)) rsSetRatio('xlFYRat' + rowNum + '-' + segKey, rsRatioWhere(r => r.fy === fyStr));
  if (chgEl) {
    if (rowNum === 0) { chgEl.innerHTML = ''; return; }
    const refFY = document.getElementById('xlFY0-' + segKey)?.value;
    const ref = getFYAvg(refFY, segKey);
    chgEl.innerHTML = anyModelled(flags, fyFlags(refFY, segKey)) ? CMP_MODELLED_SPAN
      : wireChg(ref && cur ? (ref.value - cur.value) / cur.value : null);
  }
}

function renderQRow(rowNum, qIdx, segKey) {
  const cur   = getQAvg(qIdx, segKey);
  const flags = cur ? quarterFlags(cur.label, segKey) : NO_FLAGS;
  const valEl = document.getElementById('xlQVal' + rowNum + '-' + segKey);
  const chgEl = document.getElementById('xlQChg' + rowNum + '-' + segKey);
  const expEl = document.getElementById('xlQExp' + rowNum + '-' + segKey);
  if (valEl) valEl.innerHTML = xlValPlain(cur?.value, 2) + flagTags(flags);
  if (expEl) expEl.innerHTML = cur ? expiryCountHTML(quarterExpiryCounts(cur.label, segKey)) : '';
  if (rsRatioShown(segKey)) rsSetRatio('xlQRat' + rowNum + '-' + segKey, cur ? rsRatioWhere(r => r.fy_quarter === cur.label) : null);
  if (chgEl) {
    if (rowNum === 0) { chgEl.innerHTML = ''; return; }
    const ref = getQAvg(parseInt(document.getElementById('xlQ0-' + segKey)?.value), segKey);
    chgEl.innerHTML = anyModelled(flags, ref && quarterFlags(ref.label, segKey)) ? CMP_MODELLED_SPAN
      : wireChg(ref && cur ? (ref.value - cur.value) / cur.value : null);
  }
}

function renderMRow(rowNum, mIdx, segKey) {
  const cur   = getMAvg(mIdx, segKey);
  const flags = cur ? monthFlags(cur.label, segKey) : NO_FLAGS;
  const valEl = document.getElementById('xlMVal' + rowNum + '-' + segKey);
  const chgEl = document.getElementById('xlMChg' + rowNum + '-' + segKey);
  const expEl = document.getElementById('xlMExp' + rowNum + '-' + segKey);
  if (valEl) valEl.innerHTML = xlValPlain(cur?.value, 2) + flagTags(flags);
  if (expEl) expEl.innerHTML = cur ? expiryCountHTML(monthExpiryCounts(cur.label, segKey)) : '';
  if (rsRatioShown(segKey)) rsSetRatio('xlMRat' + rowNum + '-' + segKey, cur ? rsRatioWhere(r => r.fy_month === cur.label) : null);
  if (chgEl) {
    if (rowNum === 0) {
      chgEl.innerHTML = '';
      // Recompute Avg 6M (125 days ending at row 0's month); its % chg is
      // row 0's month vs that average, like the pipelines' mo6m
      const avg = getM6mAvg(mIdx, segKey);
      const avgFlags = cur ? m6Flags(cur.label, segKey) : NO_FLAGS;
      const avgValEl = document.getElementById('xlMAvgVal-' + segKey);
      const avgChgEl = document.getElementById('xlMAvgChg-' + segKey);
      const avgExpEl = document.getElementById('xlMAvgExp-' + segKey);
      if (avgValEl) avgValEl.innerHTML = xlValPlain(avg, 2) + flagTags(avgFlags);
      if (avgExpEl) avgExpEl.innerHTML = cur ? expiryCountHTML(m6ExpiryCounts(cur.label, segKey)) : '';
      if (rsRatioShown(segKey)) rsSetRatio('xlMAvgRat-' + segKey, cur ? rsRatioM6(cur.label) : null);
      if (avgChgEl) avgChgEl.innerHTML = anyModelled(flags, avgFlags) ? CMP_MODELLED_SPAN
        : wireChg(avg && cur ? (cur.value - avg) / avg : null);
      return;
    }
    const ref = getMAvg(parseInt(document.getElementById('xlM0-' + segKey)?.value), segKey);
    chgEl.innerHTML = anyModelled(flags, ref && monthFlags(ref.label, segKey)) ? CMP_MODELLED_SPAN
      : wireChg(ref && cur ? (ref.value - cur.value) / cur.value : null);
  }
}

// ── Cross-segment sync functions ──────────────────────────────────────────────
const XL_SEGS = ['total', 'options', 'futures', 'cash'];

function syncXLFY(rowNum, fyStr) {
  XL_SEGS.forEach(sk => {
    const sel = document.getElementById('xlFY' + rowNum + '-' + sk);
    if (sel && sel.value !== fyStr) sel.value = fyStr;
    renderFYRow(rowNum, fyStr, sk);
    if (rowNum === 0) renderFYRow(1, document.getElementById('xlFY1-' + sk)?.value, sk);
  });
}

function syncXLQ(rowNum, qIdx) {
  XL_SEGS.forEach(sk => {
    const sel = document.getElementById('xlQ' + rowNum + '-' + sk);
    if (sel && parseInt(sel.value) !== qIdx) sel.value = qIdx;
    renderQRow(rowNum, qIdx, sk);
    if (rowNum === 0) {
      [1, 2, 3].forEach(r => {
        const ri = parseInt(document.getElementById('xlQ' + r + '-' + sk)?.value);
        if (!isNaN(ri)) renderQRow(r, ri, sk);
      });
    }
  });
}

// ── Quarter wire-table (Day-of-Week × Quarter) — independently selectable
// per-weekday quarter rows. Unlike getQAvg (whole-quarter daily average from
// the pre-aggregated DATA.quarterly), this filters DATA.daily_all down to a
// single weekday within the chosen quarter, since no pre-aggregated
// per-weekday-per-quarter figure exists for arbitrary quarters (the pipeline
// only ever computed it for the fixed current/prev/YoY trio).
function getWeekdayQAvg(weekday, qIdx, segKey) {
  const rf = getRevFieldObj(segKey);
  const q  = rsData().quarterly[qIdx];
  if (!q) return null;
  return sumOverSources(src => {
    const rows = src.daily_all.filter(r => r.day === weekday && r.fy_quarter === q.quarter);
    if (!rows.length) return null;
    return rows.reduce((s, r) => s + (r[rf.dField] || 0), 0) / rows.length;
  });
}

function renderWireQRow(weekday, rowNum, qIdx, segKey) {
  const valEl = document.getElementById(`wireQVal-${weekday}-${rowNum}-${segKey}`);
  const q = rsData().quarterly[qIdx];
  if (valEl) valEl.innerHTML = wireVal(getWeekdayQAvg(weekday, qIdx, segKey), revUnit().wireDp)
    + (q ? flagTags(weekdayQuarterFlags(weekday, q.quarter, segKey)) : '');
}

function syncWireQ(weekday, rowNum, qIdx) {
  XL_SEGS.forEach(sk => {
    const sel = document.getElementById(`wireQ-${weekday}-${rowNum}-${sk}`);
    if (sel && parseInt(sel.value) !== qIdx) sel.value = qIdx;
    renderWireQRow(weekday, rowNum, qIdx, sk);
  });
}

function syncXLM(rowNum, mIdx) {
  XL_SEGS.forEach(sk => {
    const sel = document.getElementById('xlM' + rowNum + '-' + sk);
    if (sel && parseInt(sel.value) !== mIdx) sel.value = mIdx;
    renderMRow(rowNum, mIdx, sk);
    if (rowNum === 0) {
      [1, 2].forEach(r => {
        const ri = parseInt(document.getElementById('xlM' + r + '-' + sk)?.value);
        if (!isNaN(ri)) renderMRow(r, ri, sk);
      });
    }
  });
}

// Month rows' defaults: the latest three months (current, previous, the month
// before), newest first. DATA.monthly runs oldest first, so a calendar- or
// FY-year boundary needs no special case.
function defaultMonthIdxs(nM) {
  return [0, 1, 2].map(k => Math.max(0, nM - 1 - k));
}

// ── Segment block template ────────────────────────────────────────────────────
function xlSegmentBlock(segData, label, segKey, fyOpts, qOpts, mOpts) {
  const s   = segData;
  const wl5 = s.weekly.last5;
  const wp5 = s.weekly.prev5;
  const w20 = s.weekly.last20 || {};
  const w50 = s.weekly.last45;
  const dow = s.day_of_week;
  const dayFull = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

  // "Last 5 Days" above is a naive trailing slice of the last 5 trading rows
  // (see seg_summary in scripts/nse_pipeline.py / bse_pipeline.py) — when a
  // holiday shifts that window back far enough, it can catch the same weekday
  // (e.g. BSE's Thursday expiry) twice, skewing the average. The center
  // "Week>>" wire-table already shows one "latest" value per weekday, so
  // averaging those 5 gives a like-for-like week (one of each weekday,
  // expiry day included exactly once) with no holiday distortion possible.
  const dowLatestAvg = dayFull.reduce((sum, d) => sum + ((dow[d] || {}).latest || 0), 0) / dayFull.length;

  // Fee-basis / modelled flags of the trailing windows behind each figure
  const fl5 = tailFlags(-5, undefined, segKey), flp5 = tailFlags(-10, -5, segKey);
  const fl10 = tailFlags(-10, undefined, segKey);
  const fl20 = tailFlags(-20, undefined, segKey), fl45 = tailFlags(-45, undefined, segKey);
  const flDow = mergeFlags(dayFull.map(d => weekdayFlags(d, 1, segKey)));
  const chgOrNA = (val, ...flags) => anyModelled(...flags) ? CMP_MODELLED_SPAN : wireChg(val);
  const tdOrNA = (val, ...flags) => anyModelled(...flags) ? CMP_MODELLED_TD : wireDeltaTd(val);

  // Expiry-day counts column (views with NSE or BSE; MCX has no expiry rule)
  const expExchanges = viewExpiryExchanges(segKey);
  const showExp = expExchanges.length > 0;
  const expTd = (id, html) => showExp ? `<td class="xl-exp"${id ? ` id="${id}"` : ''}>${html || ''}</td>` : '';
  const expHdr = showExp ? '<td title="Expiry days in the period: each exchange\'s weekly index expiry (N = NSE, B = BSE)"><span class="exp-hdr-long">Expiries</span><span class="exp-hdr-short">Exp</span></td>' : '';

  // Unit labels (₹ Cr, or crore contracts in Contracts mode) and, in Contracts
  // mode on Total and Options, the contracts-per-premium column (RS_RATIO_TITLE)
  const u = revUnit();
  const showRatio = rsRatioShown(segKey);
  const ratioTd = (id, html) => showRatio ? `<td class="xl-ratio"${id ? ` id="${id}"` : ''}>${html || ''}</td>` : '';
  const ratioHdr = showRatio ? `<td title="${RS_RATIO_TITLE}">Ctr/₹Cr</td>` : '';

  // Hover on "Last 5 Days": its 5 sessions and the latest Mon–Fri; a chip when a weekday repeats
  const l5List = lastFiveBreakdown(segKey);
  const l5Title = lastFiveTitle(l5List, u.amount);

  const wRows = [
    `<tr class="xl-r-cur"><td>${lastFiveLabel(l5Title)}${lastFiveChip(l5List, l5Title)}</td><td>${xlValPlain(wl5.value, 2)}${flagTags(fl5)}</td><td>${chgOrNA(wl5.wow, fl5, flp5)}</td><td>${chgOrNA(wl5.wo10w, fl45)}</td>${ratioTd('', showRatio && rsRatioHTML(rsRatioTail(-5)))}${expTd('', showExp && expiryCountHTML(tailExpiryCounts(-5, undefined, segKey)))}</tr>`,
    `<tr><td>Prev 5 Days</td><td>${xlValPlain(wp5.value, 2)}${flagTags(flp5)}</td><td></td><td></td>${ratioTd('', showRatio && rsRatioHTML(rsRatioTail(-10, -5)))}${expTd('', showExp && expiryCountHTML(tailExpiryCounts(-10, -5, segKey)))}</tr>`,
    `<tr><td>Last 10 Days</td><td>${xlValPlain(tailAvg(-10, undefined, segKey), 2)}${flagTags(fl10)}</td><td></td><td></td>${ratioTd('', showRatio && rsRatioHTML(rsRatioTail(-10)))}${expTd('', showExp && expiryCountHTML(tailExpiryCounts(-10, undefined, segKey)))}</tr>`,
    `<tr><td>Last 20 Days</td><td>${xlValPlain(w20.value, 2)}${flagTags(fl20)}</td><td></td><td></td>${ratioTd('', showRatio && rsRatioHTML(rsRatioTail(-20)))}${expTd('', showExp && expiryCountHTML(tailExpiryCounts(-20, undefined, segKey)))}</tr>`,
    `<tr><td>Last 45 Days</td><td>${xlValPlain(w50.value, 2)}${flagTags(fl45)}</td><td></td><td></td>${ratioTd('', showRatio && rsRatioHTML(rsRatioTail(-45)))}${expTd('', showExp && expiryCountHTML(tailExpiryCounts(-45, undefined, segKey)))}</tr>`,
    `<tr><td>Mon–Fri Avg (Latest)</td><td>${xlValPlain(dowLatestAvg, 2)}${flagTags(flDow)}</td><td></td><td></td>${ratioTd('', showRatio && rsRatioHTML(rsRatioLatestWeekdays()))}${expTd('', showExp && expiryCountHTML(latestWeekdaysExpiryCounts(segKey)))}</tr>`,
  ].join('');

  const wireDetailRow = (label, val, flags) => label
    ? `<tr class="wire-detail"><td>${label}</td><td class="wire-value">${wireVal(val, u.wireDp)}${flagTags(flags)}</td><td></td><td></td></tr>` : '';
  const wireSpacerRow = '<tr class="wire-day-spacer"><td colspan="4"></td></tr>';

  const mkSel = (id, opts) => `<select class="xl-row-sel" id="${id}">${opts}</select>`;

  const dowRows = dayFull.map((d) => {
    const dd = dow[d] || {};
    const f1 = weekdayFlags(d, 1, segKey), f3 = weekdayFlags(d, 3, segKey), f10 = weekdayFlags(d, 10, segKey);
    return `<tr class="wire-day-main">
      <td>${d}</td>
      <td class="wire-value">${wireVal(dd.latest, u.wireDp)}${flagTags(f1)}</td>
      ${tdOrNA(dd.do3d, f3)}
      ${tdOrNA(dd.do10d, f10)}
    </tr>
    ${wireDetailRow('Average of last 3 ' + d + 's', dd.avg_3d, f3)}
    ${wireDetailRow('Average of last 10 ' + d + 's', dd.avg_10d, f10)}`;
  }).join(wireSpacerRow);

  // Quarter wire-table: 3 independently selectable quarters per weekday
  // (was a fixed current/prev/YoY trio computed server-side — see
  // getWeekdayQAvg/renderWireQRow/syncWireQ for the client-side recompute).
  const wireQSelRow = (weekday, rowNum) => `
    <tr class="wire-detail">
      <td>${mkSel(`wireQ-${weekday}-${rowNum}-${segKey}`, qOpts)}</td>
      <td class="wire-value" id="wireQVal-${weekday}-${rowNum}-${segKey}"></td>
      <td></td><td></td>
    </tr>`;

  const qdowRows = dayFull.map((d) => {
    const dd = dow[d] || {};
    const fq = label => label ? weekdayQuarterFlags(d, label, segKey) : NO_FLAGS;
    const fCur = fq(dd.cur_q_label);
    return `<tr class="wire-day-main">
      <td>${d}</td>
      <td class="wire-value">${wireVal(dd.latest, u.wireDp)}${flagTags(weekdayFlags(d, 1, segKey))}</td>
      ${tdOrNA(dd.qoq, fCur, fq(dd.prev_q_label))}
      ${tdOrNA(dd.yoy, fCur, fq(dd.yoy_q_label))}
    </tr>
    ${wireQSelRow(d, 0)}
    ${wireQSelRow(d, 1)}
    ${wireQSelRow(d, 2)}`;
  }).join(wireSpacerRow);

  // FY: 2 independently selectable rows
  const fyRows = [0, 1].map(r => `
    <tr${r === 0 ? ' class="xl-r-cur"' : ''}>
      <td>${mkSel('xlFY' + r + '-' + segKey, fyOpts)}</td>
      <td id="xlFYVal${r}-${segKey}"></td>
      <td id="xlFYChg${r}-${segKey}"></td>
      <td></td>
      ${ratioTd(`xlFYRat${r}-${segKey}`)}${expTd(`xlFYExp${r}-${segKey}`)}
    </tr>`).join('');

  // Quarter: 4 independently selectable rows (current, prev1, prev2, same-Q last year)
  const qRows = [0, 1, 2, 3].map(r => `
    <tr${r === 0 ? ' class="xl-r-cur"' : ''}>
      <td>${mkSel('xlQ' + r + '-' + segKey, qOpts)}</td>
      <td id="xlQVal${r}-${segKey}"></td>
      <td id="xlQChg${r}-${segKey}"></td>
      <td></td>
      ${ratioTd(`xlQRat${r}-${segKey}`)}${expTd(`xlQExp${r}-${segKey}`)}
    </tr>`).join('');

  // Month: 3 selectable rows (current, previous, the month before) + 1 Avg 6M (125 days) row
  const mRows = [0, 1, 2].map(r => `
    <tr${r === 0 ? ' class="xl-r-cur"' : ''}>
      <td>${mkSel('xlM' + r + '-' + segKey, mOpts)}</td>
      <td id="xlMVal${r}-${segKey}"></td>
      <td id="xlMChg${r}-${segKey}"></td>
      <td></td>
      ${ratioTd(`xlMRat${r}-${segKey}`)}${expTd(`xlMExp${r}-${segKey}`)}
    </tr>`).join('') + `
    <tr>
      <td style="color:var(--color-text-secondary);font-size:11.5px">${AVG_6M_LABEL}</td>
      <td id="xlMAvgVal-${segKey}"></td>
      <td id="xlMAvgChg-${segKey}"></td>
      <td></td>
      ${ratioTd(`xlMAvgRat-${segKey}`)}${expTd(`xlMAvgExp-${segKey}`)}
    </tr>`;

  // Segment header: ADR as before; Contracts carry no fee basis, explain the
  // ratio column, and in NSE+BSE say Futures are NSE's alone
  const unitText = u.key === 'adr' ? `${u.unit} · daily avg · ${feeUnitLabel()}`
    : `${u.unit} · daily avg${showRatio ? ' · Ctr/₹Cr = contracts per ₹ 1 Cr of option premium' : ''}`;
  const futNote = u.key !== 'adr' && segKey === 'futures' && rsView()?.fut_note
    ? ' <span class="rs-unit-note">NSE only: BSE publishes one F&amp;O contract count, all under Options</span>' : '';

  return `
    <div class="xl-segment">
      <div class="xl-seg-header">${label} <span class="xl-seg-unit">${unitText}</span>${futNote}</div>
      <div class="xl-main-row">

        <table class="xl-period-table${showExp ? ' xl-has-exp' : ''}${expExchanges.length > 1 ? ' xl-exp-multi' : ''}${showRatio ? ' xl-has-ratio' : ''}">
          <colgroup>
            <col class="xl-col-period">
            <col class="xl-col-val">
            <col class="xl-col-chg1">
            <col class="xl-col-chg2">
            ${showRatio ? '<col class="xl-col-ratio">' : ''}${showExp ? '<col class="xl-col-exp">' : ''}
          </colgroup>

          <tbody class="xl-sec">
            <tr class="xl-col-hdr"><td>Financial Year</td><td>Total</td><td>% chg</td><td></td>${ratioHdr}${expHdr}</tr>
            ${fyRows}
          </tbody>

          <tbody class="xl-sec">
            <tr class="xl-col-hdr"><td>Quarter&gt;&gt;</td><td>Val (${u.short})</td><td>% chg</td><td></td>${ratioHdr}${expHdr}</tr>
            ${qRows}
          </tbody>

          <tbody class="xl-sec">
            <tr class="xl-col-hdr"><td>Month&gt;&gt;</td><td>Val (${u.short})</td><td>% chg</td><td></td>${ratioHdr}${expHdr}</tr>
            ${mRows}
          </tbody>

          <tbody class="xl-sec">
            <tr class="xl-col-hdr"><td>Week&gt;&gt;</td><td>Val (${u.short})</td><td>WoW</td><td title="Last 5 days vs the last 45 days">vs 45D</td>${ratioHdr}${expHdr}</tr>
            ${wRows}
          </tbody>
        </table>

        <div class="wire-table-scroll">
        <table class="wire-table weekday-wire-table">
          <thead>
            <tr><th>Week&gt;&gt;</th><th>Val (${u.short})</th><th>Do 3D</th><th>Do 10D</th></tr>
          </thead>
          <tbody>${dowRows}</tbody>
        </table>
        </div>

        <div class="wire-table-scroll">
        <table class="wire-table quarter-wire-table">
          <thead>
            <tr><th>Quarter</th><th>Val (${u.short})</th><th>QoQ</th><th>YoY</th></tr>
          </thead>
          <tbody>${qdowRows}</tbody>
        </table>
        </div>

      </div>

      ${(currentExchange === 'nse' || currentExchange === 'bse')
        ? buildExpiryComparisonHTML(currentExchange, segKey, mOpts, qOpts) + buildWeeklyVsMonthEndHTML(currentExchange, segKey)
        : ''}

    </div>`;
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

// FY labels in the quarterly rows, newest first
function rsFYList(quarterly) {
  const fys = [];
  quarterly.forEach(q => {
    const m = q.quarter.match(/FY \d{4}/);
    if (m && !fys.includes(m[0])) fys.push(m[0]);
  });
  return fys.reverse();
}

// The rows the summary opens on (the phone glance shows only these): this FY
// and the last; the latest three quarters and the same quarter a year earlier;
// the latest three months. Quarter and month entries are indices into the
// (oldest-first) quarterly / monthly rows.
function rsDefaultRows(quarterly, monthly) {
  const fys = rsFYList(quarterly);
  const nQ = quarterly.length;
  const q0 = nQ - 1;
  const curQNum = (quarterly[q0]?.quarter || '').match(/^Q(\d)/)?.[1];
  let qYoY = Math.max(0, nQ - 5);
  if (curQNum) {
    for (let i = q0 - 1; i >= 0; i--) {
      if (quarterly[i].quarter.startsWith('Q' + curQNum + ' ')) { qYoY = i; break; }
    }
  }
  return {
    fy: [fys[0] || 'FY 2027', fys[1] || 'FY 2026'],
    q: [q0, Math.max(0, nQ - 2), Math.max(0, nQ - 3), qYoY],
    m: defaultMonthIdxs(monthly.length),
  };
}

// ── The phone glance's summary (renderGlance, 02-banner-glance.js) ───────────
// The desktop block's figures at its default rows, for one exchange's own
// dashboard and enriched files (MARKET_RAW / MARKET_DATA), so it never depends
// on the page's DATA or currentExchange. Same cores, comparisons and modelled
// rules as renderFYRow / renderQRow / renderMRow and xlSegmentBlock: a row's
// % chg is (row 0 − row) ÷ row; Avg 6M's is row 0's month against it; a
// comparison touching modelled MCX days is null with `na` set. Null when the
// segment has no data.
const RS_PHONE_SEGS = { total: 'summary_total', options: 'seg_options', futures: 'seg_futures', cash: 'seg_cash' };

function rsPhoneSummary(ex, raw, enr, segKey) {
  const seg = enr && enr[RS_PHONE_SEGS[segKey]];
  const quarterly = raw?.quarterly || [], monthly = raw?.monthly || [], daily = raw?.daily_all || [];
  if (!seg || !seg.weekly || !quarterly.length || !monthly.length) return null;
  const rf = getRevFieldObj(segKey);
  const defs = rsDefaultRows(quarterly, monthly);
  const cmp = (cur, ref, flags, refFlags) => anyModelled(flags, refFlags)
    ? { chg: null, na: true }
    : { chg: ref != null && cur != null ? (ref - cur) / cur : null, na: false };

  // FY, Quarter, Month: row 0 is the reference for the rows under it
  const periodRows = list => list.map((p, i) => {
    const row = { label: p.label, value: p.value, flags: p.flags, cur: i === 0 };
    if (i > 0) Object.assign(row, cmp(p.value, list[0].value, p.flags, list[0].flags));
    return row;
  });
  const fyRows = periodRows(defs.fy.map(fy => ({
    label: fy, value: fyAvgOf(quarterly, fy, rf),
    flags: mergeFlags(quarterly.filter(q => q.quarter.endsWith(fy)).map(q => periodFlags(q, segKey))),
  })));
  const qRows = periodRows(defs.q.map(i => quarterly[i]).filter(Boolean).map(q => ({
    label: q.quarter, value: qAvgOf(q, rf), flags: periodFlags(q, segKey),
  })));
  const mRows = periodRows(defs.m.map(i => monthly[i]).filter(Boolean).map(m => ({
    label: m.month, value: mAvgOf(m, rf), flags: periodFlags(m, segKey),
  })));
  const m0 = mRows[0];
  if (m0) {
    const win = m6WindowOf(daily, m0.label);
    const avg = m6AvgOf(daily, m0.label, rf);
    const avgFlags = win ? rowsFlags(win, segKey) : NO_FLAGS;
    const na = anyModelled(m0.flags, avgFlags);
    mRows.push({ label: AVG_6M_LABEL, value: avg, flags: avgFlags, muted: true, na,
      chg: na || avg == null || m0.value == null ? null : (m0.value - avg) / avg });
  }

  // Week: the enriched file's trailing windows; Last 20 from the daily rows
  // when the file lacks it (as buildRevenueSummary fills it)
  const w = seg.weekly;
  const l5 = w.last5 || {}, p5 = w.prev5 || {}, w45 = w.last45 || {};
  let w20 = w.last20 && w.last20.value;
  if (w20 == null) {
    const d20 = (raw.daily || []).slice(-20);
    w20 = d20.length ? Math.round(d20.reduce((a, r) => a + (r[rf.dField] || 0), 0) / d20.length * 10000) / 10000 : 0;
  }
  const tail = (from, to) => rowsFlags(daily.slice(from, to), segKey);
  const f5 = tail(-5), fp5 = tail(-10, -5), f10 = tail(-10), f20 = tail(-20), f45 = tail(-45);
  const d10 = daily.slice(-10);
  const w10 = d10.length ? d10.reduce((a, r) => a + (+r[rf.dField] || 0), 0) / d10.length : null;
  const dow = seg.day_of_week || {};
  const wdFlags = (d, n) => rowsFlags(daily.filter(r => r.day === d).slice(-n), segKey);
  const monFriAvg = WEEKDAYS.reduce((a, d) => a + ((dow[d] || {}).latest || 0), 0) / WEEKDAYS.length;
  const naWow = anyModelled(f5, fp5), na45 = anyModelled(f45);
  const b = lastFiveBreakdown(segKey, [{ exchange: ex, daily_all: daily }])[0];
  const weekRows = [
    { label: 'Last 5 Days', value: l5.value, flags: f5, cur: true, l5: true,
      chg: naWow ? null : l5.wow, na: naWow, chg2: na45 ? null : l5.wo10w, na2: na45 },
    { label: 'Prev 5 Days', value: p5.value, flags: fp5 },
    { label: 'Last 10 Days', value: w10, flags: f10 },
    { label: 'Last 20 Days', value: w20, flags: f20 },
    { label: 'Last 45 Days', value: w45.value, flags: f45 },
    { label: 'Mon–Fri Avg (Latest)', value: monFriAvg, flags: mergeFlags(WEEKDAYS.map(d => wdFlags(d, 1))) },
  ];

  const days = WEEKDAYS.map(d => {
    const dd = dow[d] || {};
    const f3 = wdFlags(d, 3), f10 = wdFlags(d, 10);
    return { day: d, latest: dd.latest, avg3: dd.avg_3d, avg10: dd.avg_10d, flags: wdFlags(d, 1),
      flags3: f3, flags10: f10,
      do3d: anyModelled(f3) ? null : dd.do3d, na3: anyModelled(f3),
      do10d: anyModelled(f10) ? null : dd.do10d, na10: anyModelled(f10) };
  });

  return {
    fy: fyRows, q: qRows, m: mRows, week: weekRows, days,
    l5Repeats: b ? b.repeats : [], l5Missing: b ? b.missing : [], l5List: b ? [b] : [],
  };
}

function buildRevenueSummary() {
  // The week-on-week ADR and VIX panels below the sub-tabs are cross-exchange and
  // load their own data (22-weekly-adr.js, 21-vix.js, 25-vix-history.js, 28-adr-drivers.js); not awaited
  buildWeeklyAdrPanel().catch(err => console.warn('Weekly ADR panel failed:', err));
  buildMonthPhasePanel().catch(err => console.warn('Month phase panel failed:', err));
  buildVixPanel().catch(err => console.warn('VIX panel failed:', err));
  buildVixHistoryPanel().catch(err => console.warn('VIX history panel failed:', err));
  buildCommodityVixPanel().catch(err => console.warn('Commodity VIX panel failed:', err));
  buildAdrDriversPanel().catch(err => console.warn('ADR drivers panel failed:', err));
  // Revenue, or the contracts view in Contracts mode (cached per exchange and data)
  RS_VIEW = contractsPageView();
  syncRevUnitControls();
  // Contracts mode with no usable contract rows (a file without contract fields):
  // say so in the sub-tabs rather than leave the last revenue tables under Contracts labels
  if (contractsModeActive() && !rsView()?.data?.quarterly?.length) {
    ['total', 'options', 'futures', 'cash'].forEach(key => {
      const el = document.getElementById('subtab-rev-' + key);
      if (el) el.innerHTML = '<div class="xl-segment"><p class="rs-unit-empty">No F&amp;O contract data in this file.</p></div>';
    });
    return;
  }
  const pageData = rsData();   // this page's data (DATA itself in ADR mode)
  const ed = rsEnriched();
  if (!ed || !ed.summary_total) return;
  if (!pageData.quarterly?.length || !pageData.monthly?.length) return;

  // Build option lists (no pre-selected — set via JS after render)
  const fySet = rsFYList(pageData.quarterly);
  const fyOpts = fySet.map(fy => `<option value="${fy}">${fy}</option>`).join('');

  const allQ  = pageData.quarterly;
  const nQ    = allQ.length;
  const qOpts = [...allQ].reverse().map((q, ri) => {
    const idx = nQ - 1 - ri;
    return `<option value="${idx}">${q.quarter}</option>`;
  }).join('');

  const allM  = pageData.monthly;
  const nM    = allM.length;
  const mOpts = [...allM].reverse().map((m, ri) => {
    const idx = nM - 1 - ri;
    return `<option value="${idx}">${m.month}</option>`;
  }).join('');

  // Inject last20 from daily data if pipeline hasn't computed it yet (e.g. NSE)
  const REV_KEYS = { total: 'total_rev', options: 'opt_rev', futures: 'fut_rev', cash: 'cash_rev' };
  const d20 = (pageData.daily || []).slice(-20);
  [
    { key: 'total',   data: ed.summary_total },
    { key: 'options', data: ed.seg_options   },
    { key: 'futures', data: ed.seg_futures   },
    { key: 'cash',    data: ed.seg_cash      },
  ].forEach(({ key, data }) => {
    if (data && data.weekly && !data.weekly.last20) {
      const rk = REV_KEYS[key];
      const avg = d20.length ? d20.reduce((s, r) => s + (r[rk] || 0), 0) / d20.length : 0;
      data.weekly.last20 = { label: 'Last 20 Trading Days', value: Math.round(avg * 10000) / 10000 };
    }
  });

  // Render each segment into its own sub-tab container
  const u = revUnit();
  [
    { key: 'total',   data: ed.summary_total, label: 'Total ' + u.noun },
    { key: 'options', data: ed.seg_options,   label: 'Options ' + u.noun },
    { key: 'futures', data: ed.seg_futures,   label: 'Futures ' + u.noun },
    { key: 'cash',    data: ed.seg_cash,      label: 'Cash ' + u.noun },
  ].forEach(({ key, data, label }) => {
    const el = document.getElementById('subtab-rev-' + key);
    if (!el) return;
    // BSE's one F&O contract count is all under Options: "—" rather than an empty tab (Cash is hidden in Contracts)
    if (!data && u.key !== 'adr' && key === 'futures') {
      el.innerHTML = `<div class="xl-segment"><div class="xl-seg-header">${label} <span class="xl-seg-unit">${u.unit} · daily avg</span></div>
        <p class="rs-unit-empty">— ${currentExchange.toUpperCase()} publishes one F&amp;O contract count, futures and options together, so all of it is under Options.</p></div>`;
      return;
    }
    if (!data) { el.innerHTML = ''; return; }
    el.innerHTML = xlSegmentBlock(data, label, key, fyOpts, qOpts, mOpts);
  });

  // Default row values
  const defs = rsDefaultRows(allQ, allM);
  const [defFY0, defFY1] = defs.fy;
  const [defQ0, defQ1, defQ2, defQ3] = defs.q;
  const [defM0, defM1, defM2] = defs.m;

  // Set select values then render data
  XL_SEGS.forEach(sk => {
    if (!document.getElementById('xlFY0-' + sk)) return;  // segment was skipped (null data)
    document.getElementById('xlFY0-' + sk).value = defFY0;
    document.getElementById('xlFY1-' + sk).value = defFY1;
    document.getElementById('xlQ0-'  + sk).value = defQ0;
    document.getElementById('xlQ1-'  + sk).value = defQ1;
    document.getElementById('xlQ2-'  + sk).value = defQ2;
    document.getElementById('xlQ3-'  + sk).value = defQ3;
    document.getElementById('xlM0-'  + sk).value = defM0;
    document.getElementById('xlM1-'  + sk).value = defM1;
    document.getElementById('xlM2-'  + sk).value = defM2;

    renderFYRow(0, defFY0, sk); renderFYRow(1, defFY1, sk);
    [defQ0, defQ1, defQ2, defQ3].forEach((qi, r) => renderQRow(r, qi, sk));
    [defM0, defM1, defM2].forEach((mi, r) => renderMRow(r, mi, sk));

    // Quarter wire-table's 3 per-weekday selectable rows — same current/prev/
    // same-Q-last-year defaults the fixed trio used to show.
    const wireQDefaults = [defQ0, defQ1, defQ3];
    WEEKDAYS.forEach(d => {
      wireQDefaults.forEach((qi, r) => {
        const sel = document.getElementById(`wireQ-${d}-${r}-${sk}`);
        if (sel) sel.value = qi;
        renderWireQRow(d, r, qi, sk);
      });
    });

    // Wire event listeners
    [0, 1].forEach(r => {
      document.getElementById('xlFY' + r + '-' + sk).addEventListener('change', function() {
        syncXLFY(r, this.value);
      });
    });
    [0, 1, 2, 3].forEach(r => {
      document.getElementById('xlQ' + r + '-' + sk).addEventListener('change', function() {
        syncXLQ(r, parseInt(this.value));
      });
    });
    [0, 1, 2].forEach(r => {
      document.getElementById('xlM' + r + '-' + sk).addEventListener('change', function() {
        syncXLM(r, parseInt(this.value));
      });
    });
    WEEKDAYS.forEach(d => {
      [0, 1, 2].forEach(r => {
        document.getElementById(`wireQ-${d}-${r}-${sk}`)?.addEventListener('change', function() {
          syncWireQ(d, r, parseInt(this.value));
        });
      });
    });

    // Month-End Expiry Comparison's 8 month rows + 6 quarter rows (NSE/BSE
    // only — buildExpiryComparisonHTML returns '' for MCX, so these ids
    // won't exist there and the optional-chained lookups below just no-op).
    if (currentExchange === 'nse' || currentExchange === 'bse') {
      const defaultExpiryMonthIdxs = Array.from({ length: 8 }, (_, i) => nM - 8 + i).filter(i => i >= 0);
      const defaultExpiryQuarterIdxs = Array.from({ length: 6 }, (_, i) => nQ - 6 + i).filter(i => i >= 0);
      defaultExpiryMonthIdxs.forEach((mi, r) => {
        const sel = document.getElementById(`expiryM${r}-${sk}`);
        if (!sel) return;
        sel.value = mi;
        renderExpiryMonthRow(r, mi, currentExchange, sk);
        sel.addEventListener('change', function() { syncExpiryM(r, parseInt(this.value)); });
      });
      defaultExpiryQuarterIdxs.forEach((qi, r) => {
        const sel = document.getElementById(`expiryQ${r}-${sk}`);
        if (!sel) return;
        sel.value = qi;
        renderExpiryQuarterRow(r, qi, currentExchange, sk);
        sel.addEventListener('change', function() { syncExpiryQ(r, parseInt(this.value)); });
      });
    }
  });
}

// ========================
// LIVE CARDS — NSE and BSE today, beside the segment sub-tabs, in every view:
// revenue booked so far, the predicted close and the typical-path range, the
// Live Predictor tab's figures (liveCardModel, 15-live-predictor.js). The top
// banner shows the same reading (bannerReadingFromCard, 02-banner-glance.js),
// so both draw on one copy of these files, refreshed together: polls are read
// again after 5 min, archives after 30 (they change daily). The India VIX
// ticker (vixTickerHTML, 21-vix.js) follows the cards, read from the same NSE
// poll file. Under the Revenue Summary's ₹ ADR | Contracts toggle on Contracts
// (contractsModeActive, 23-contracts-view.js) the cards show F&O contracts
// instead, from the same files (liveContractsCardModel); the banner and the
// phone glance card read liveCardFor, which stays in revenue.
// ========================
const LIVE_CARD_EXCHANGES = ['nse', 'bse'];
const LIVE_CARD_CACHE = {};

// /api/live (current with the poller's commits), else the copy in the deploy
async function fetchLiveCardJSON(ex, file, local) {
  const viaApi = await fetchIntradayJSON(ex, file);
  if (viaApi) return viaApi;
  try {
    const res = await fetch(`./data/${ex}_${local}.json`);
    return res.ok ? await res.json() : null;
  } catch (e) {
    return null;
  }
}

// Concurrent callers (start-up, a view switch, the banner tick) share one download
function fetchLiveCardFiles(ex) {
  const c = LIVE_CARD_CACHE[ex] = LIVE_CARD_CACHE[ex] || {};
  if (!c.inflight) {
    c.inflight = (async () => {
      const now = Date.now();
      const due = (at, min) => !at || now - at >= min * 60000;
      const [hourly, history] = await Promise.all([
        due(c.hourlyAt, 5) ? fetchLiveCardJSON(ex, 'hourly', 'live_hourly') : c.hourly,
        due(c.historyAt, 30) ? fetchLiveCardJSON(ex, 'history', 'hourly_history') : c.history,
      ]);
      // A failed read keeps the last good copy
      if (hourly && hourly !== c.hourly) { c.hourly = hourly; c.hourlyAt = now; }
      if (history && history !== c.history) { c.history = history; c.historyAt = now; }
      // The session's close at today's rates (the polls' basis), once it is out
      if (c.hourly && liveCloseKnown(rawFor(ex)?.daily_all, c.hourly.date)) {
        const today = await todayRatesData(ex);
        if (today) c.closeRows = today.daily_all;
      }
      c.tried = true;
    })().finally(() => { c.inflight = null; });
  }
  return c.inflight;
}

function liveCardFor(ex) {
  const c = LIVE_CARD_CACHE[ex] || {};
  return liveCardModel(c.hourly, c.history, c.closeRows);
}

// The card in F&O contracts: the exchange's contracts rows (contractsViewFor,
// 23-contracts-view.js) hold the official close in crore of contracts
function liveContractsCardFor(ex) {
  const c = LIVE_CARD_CACHE[ex] || {};
  let closeRows = null;
  try { closeRows = contractsViewFor(ex)?.data?.daily_all || null; } catch (e) { /* no close yet */ }
  return liveContractsCardModel(c.hourly, c.history, closeRows);
}

// What a card's figures are in: revenue (₹ Cr) or F&O contracts (crore of
// contracts, as the Revenue Summary's Contracts view)
const LIVE_CARD_UNITS = {
  adr: {
    fig: v => `₹${fmtNum(v, 1)}`, seg: v => `₹${fmtNum(v, 2)}`, segUnit: 'Cr', words: 'crore', soFar: 'Revenue so far',
    title: ex => `${ex.toUpperCase()} total revenue at today's statutory fees, from the live polls (about every 5 min); predicted close and typical range as on the Live Predictor tab; the actual close is at today's fees too, so it is compared like for like`,
    closeFoot: 'actual close at today\'s rates',
  },
  contracts: {
    fig: v => fmtNum(v, 2), seg: v => fmtNum(v, 2), segUnit: 'Cr contracts', words: 'crore contracts', soFar: 'Contracts so far',
    title: ex => `${ex.toUpperCase()} F&amp;O contracts traded today (${ex === 'nse' ? 'index and stock options and futures' : 'BSE\'s one F&O count, its few futures included'}), in crore of contracts, from the live polls (about every 5 min); the predicted close is the contracts so far ÷ the median share of the day's contracts past sessions of the same type had reached by then, as the revenue card does; the actual close is from the evening data`,
    closeFoot: 'official close from the evening data',
  },
};

function liveCardHTML(ex, m) {
  const u = LIVE_CARD_UNITS[m.unit === 'contracts' ? 'contracts' : 'adr'];
  const unitTag = m.unit === 'contracts' ? '<span class="lvc-unit">F&amp;O contracts</span>' : '';
  const name = `<span class="lvc-name">${ex.toUpperCase()}</span>${unitTag}`;
  if (m.kind === 'unavailable' || m.kind === 'none' || m.kind === 'nocontracts') {
    const msg = m.kind === 'none'
      ? `No poll since the 09:15 open${m.sessDate ? ` on ${fmtTradeDate(m.sessDate, true)}` : ''}`
      : m.kind === 'nocontracts'
        ? `No contract count in the polls${m.sessDate ? ` of ${fmtTradeDate(m.sessDate, true)}` : ''}`
        : 'Live feed unavailable';
    return `<div class="lvc lvc--${ex}"><div class="lvc-top">${name}</div><div class="lvc-empty">${msg}</div></div>`;
  }
  const open = m.kind === 'live' || m.kind === 'stale';
  const pill = m.kind === 'live' ? `<span class="lvc-pill lvc-pill--live"><i></i>Live ${m.time}</span>`
    : m.kind === 'stale' ? `<span class="lvc-pill lvc-pill--stale" title="Last poll ${m.time} IST"><i></i>Delayed${m.age != null ? ` · ${m.age} min` : ''}</span>`
      : `<span class="lvc-pill"><i></i>Closed · ${fmtTradeDate(m.sessDate, true)}</span>`;
  const cr = u.fig;
  const segTitle = m.segs.map(([k, v]) => `${k} ${u.seg(v)}`).join(' · ') + ` ${u.segUnit}`;
  // Contracts read on the revenue's share-of-day curve until enough sessions of their own are archived
  const curveNote = m.curve
    ? `; the shares are revenue's: the archive has ${m.curve.have} of ${LIVE_CONTRACTS_MIN_DAYS} ${m.curve.type.replace('_', '-')} sessions with contracts so far`
    : '';
  const predTitle = `Predicted close: ${m.method}${curveNote}`;
  const curveChip = m.curve
    ? ` <span class="lvc-warn" title="Until ${LIVE_CONTRACTS_MIN_DAYS} ${m.curve.type.replace('_', '-')} sessions with contract counts are archived (${m.curve.have} so far), the predicted close and range use the share of the day's revenue past sessions had reached by now">revenue curve</span>`
    : '';

  let head, side, footL;
  if (m.actual != null) {
    head = `<span class="lvc-big">${cr(m.actual)}</span><span class="lvc-lbl">Cr actual close</span>
      ${m.pred != null ? `<span class="lvc-lbl" title="${predTitle}">· predicted ${cr(m.pred)}</span>` : ''}`;
    side = m.predError != null ? `prediction ${rxSignedPct(m.predError)} off` : '';
    footL = `${u.closeFoot}${flagTags(m.actualFlags)}`;
  } else {
    head = `<span class="lvc-big" title="${segTitle}">${cr(m.booked)}</span><span class="lvc-lbl">Cr ${open ? 'booked' : 'at last poll'}</span>
      <span class="lvc-arrow" aria-hidden="true">→</span>
      <span class="lvc-big" title="${predTitle}">${m.pred != null ? cr(m.pred) : '—'}</span><span class="lvc-lbl">${open ? 'close' : 'predicted'}</span>`;
    side = m.pctOfClose != null ? `${Math.round(m.pctOfClose * 100)}% of close` : '';
    footL = m.range
      ? `<span title="${u.soFar} ÷ the 10th–90th percentile share of the close past sessions had reached by ${m.rangeAt} · n = ${m.range.n}${curveNote}">typical range ${cr(m.range.lo)}–${u.fig(m.range.hi).replace(/^₹/, '')} · n ${m.range.n}</span>`
        + curveChip
        + (m.outsideRange ? ` <span class="lvc-warn" title="The live model's close (₹${fmtNum(m.predModel, 1)} Cr) is ${m.outsideRange} the range; the close shown is the share-of-day estimate, the middle of the range">live model ${m.outsideRange} range</span>` : '')
      : m.sessionDone ? 'session complete · official close with the evening data' : 'typical range needs complete past sessions';
  }
  const footR = open ? fmtSessionProgress(m.elapsed) : `last poll ${m.time} IST`;
  const b = m.bar;
  const w = u.words;
  const barLabel = m.actual != null
    ? `Actual close ${cr(m.actual)} ${w}${m.pred != null ? `, predicted ${cr(m.pred)} ${w}` : ''}`
    : `${cr(m.booked)} ${w} booked of a predicted ${m.pred != null ? cr(m.pred) : 'unknown'} ${w} close${m.range ? `, typical range ${cr(m.range.lo)} to ${cr(m.range.hi)} ${w}` : ''}`;
  const bar = `<div class="lvc-bar" role="img" aria-label="${barLabel}">
      <div class="lvc-fill" style="width:${(b.fill || 0).toFixed(1)}%"></div>
      ${b.lo != null ? `<div class="lvc-band" style="left:${b.lo.toFixed(1)}%;width:${(b.hi - b.lo).toFixed(1)}%"></div>` : ''}
      ${b.mark != null ? `<div class="lvc-mark" style="left:${b.mark.toFixed(1)}%"></div>` : ''}
    </div>`;
  return `<div class="lvc lvc--${ex}" title="${u.title(ex)}">
    <div class="lvc-top">${name}${pill}<span class="lvc-side">${side}</span></div>
    <div class="lvc-nums">${head}</div>
    ${bar}
    <div class="lvc-foot"><span>${footL}</span><span>${footR}</span></div>
  </div>`;
}

// Draws the cards from the shared reading (nothing before the first fetch)
function renderLiveCards() {
  const el = document.getElementById('liveCards');
  if (!el || !LIVE_CARD_EXCHANGES.some(ex => LIVE_CARD_CACHE[ex]?.tried)) return;
  // India VIX after the exchange cards, from the NSE poll file just read (21-vix.js).
  // The VIX ticker and panel sync are each fenced off, so a VIX failure never
  // takes down the NSE/BSE cards or the banner that buildLiveCards refreshes next.
  let vix = '';
  try { vix = vixTickerHTML(vixTickerNow()); } catch (e) { console.warn('VIX ticker failed', e); }
  // In F&O contracts under the Revenue Summary's Contracts toggle (NSE, BSE and NSE+BSE views)
  const contracts = contractsModeActive();
  el.innerHTML = LIVE_CARD_EXCHANGES.map(ex => liveCardHTML(ex, contracts ? liveContractsCardFor(ex) : liveCardFor(ex))).join('') + vix;
  try { vixPanelSyncToday(); } catch (e) { console.warn('VIX panel sync failed', e); }
}

// Each view shows the last reading straight away, then refreshes the cards
// and the banner together (updateLatestRevBanner fetches only what is due)
function buildLiveCards() {
  renderLiveCards();
  updateLatestRevBanner();
}

// ========================
// MARKET SHARE PANEL  (generalised — works for any set of exchanges)
// ========================

const MS_META = {
  nse: { label: 'NSE', color: '#2563eb', cls: 'ms-nse' },
  bse: { label: 'BSE', color: '#c0392b', cls: 'ms-bse' },
  mcx: { label: 'MCX', color: '#16a34a', cls: 'ms-mcx' },
};

// Map enriched segment key → raw quarterly/monthly revenue field
const MS_SEG_FIELD = {
  summary_total: 'total_rev',
  seg_options:   'opt_rev',
  seg_futures:   'fut_rev',
  seg_cash:      'cash_rev',
};

// The month before an exchange's previous month, for the market-share panel's
// third month row: the raw monthly row ahead of the enriched `previous` label,
// and its daily average (the pipelines' enriched data stops at current and
// previous). Per exchange, like the quarter rows; null when the raw rows do not
// reach back that far.
function msMonthBefore(rawEx, enrSeg, msKey) {
  const monthly = rawEx?.monthly || [];
  const i = monthly.findIndex(x => x.month === enrSeg?.monthly?.previous?.label);
  if (i < 1) return null;
  const row = monthly[i - 1];
  return { label: row.month, row, value: (row[MS_SEG_FIELD[msKey]] || 0) / (row.days || row.trading_days || 1) };
}

function buildMarketSharePanel(exList) {
  const el = document.getElementById('marketSharePanel');
  if (!el) return;

  // Each exchange's files (MARKET_RAW / MARKET_DATA), or in Contracts mode
  // their contracts views (shares of contracts; contractsViewFor builds or reuses
  // them in CONTRACTS_STATE.cache), leaving MARKET_RAW / MARKET_DATA as they are
  let views = contractsModeActive() ? exList.map(contractsViewFor) : null;
  if (views && views.some(v => !v)) views = null;
  const u = views ? REV_UNITS.contracts : REV_UNITS.adr;
  const raw = ex => views ? views[exList.indexOf(ex)].data : MARKET_RAW[ex];
  const ed  = ex => views ? views[exList.indexOf(ex)].enriched : MARKET_DATA[ex];

  for (const ex of exList) {
    if (!ed(ex) || !raw(ex)) { el.innerHTML = ''; return; }
  }

  // Use NSE as label reference (same quarters as the main revenue table dropdowns)
  const refEx  = exList.includes('nse') ? 'nse' : exList[0];
  const allQ   = raw(refEx).quarterly || [];
  const nQ     = allQ.length;

  const curQLabel   = allQ[nQ - 1]?.quarter || '';
  const prevQLabel  = allQ[nQ - 2]?.quarter || '';
  const prev2QLabel = allQ[nQ - 3]?.quarter || '';   // e.g. Q3 FY 2026
  const curQNum     = curQLabel.match(/^Q(\d)/)?.[1] || '';
  let   yoyQLabel   = '';
  for (let i = nQ - 2; i >= 0; i--) {
    if (allQ[i].quarter.startsWith('Q' + curQNum + ' ')) { yoyQLabel = allQ[i].quarter; break; }
  }
  const curFYLabel = curQLabel.match(/FY \d{4}/)?.[0] || '';

  // Daily avg for a specific quarter from raw data
  const qAvg = (ex, qLabel, segKey) => {
    if (!qLabel) return 0;
    const q = (raw(ex).quarterly || []).find(x => x.quarter === qLabel);
    if (!q) return 0;
    return (q[MS_SEG_FIELD[segKey]] || 0) / (q.days || q.trading_days || 1);
  };

  const pct  = (n, d) => d > 0 ? Math.round(n / d * 100) + ' %' : '—';

  // Fee-basis / modelled flags of each exchange's rows behind a period. A share
  // row with modelled MCX days on any side is not shown (not like for like).
  const SEG_OF_MS_KEY = { summary_total: 'total', seg_options: 'options', seg_futures: 'futures', seg_cash: 'cash' };
  const qFlags = (label, sk) => mergeFlags(exList.map(ex => periodFlags((raw(ex).quarterly || []).find(x => x.quarter === label), sk)));
  const fyFlagsMS = (label, sk) => mergeFlags(exList.map(ex => mergeFlags((raw(ex).quarterly || []).filter(x => x.quarter.endsWith(label)).map(x => periodFlags(x, sk)))));
  const mFlags = (which, key, sk) => mergeFlags(exList.map(ex => {
    const lbl = ed(ex)[key]?.monthly?.[which]?.label;
    return periodFlags((raw(ex).monthly || []).find(x => x.month === lbl), sk);
  }));
  // One month for every exchange, named by the reference exchange (as the
  // quarter rows do), so a lagging exchange never fills the row with its own month
  const m3 = (ex, key) => {
    const lbl = msMonthBefore(raw(refEx), ed(refEx)[key], key)?.label;
    const row = lbl && (raw(ex).monthly || []).find(x => x.month === lbl);
    return row ? { label: lbl, row, value: (row[MS_SEG_FIELD[key]] || 0) / (row.days || row.trading_days || 1) } : null;
  };
  const m3Flags = (key, sk) => mergeFlags(exList.map(ex => periodFlags(m3(ex, key)?.row, sk)));
  const tFlags = (from, to, sk) => mergeFlags(exList.map(ex => rowsFlags((raw(ex).daily_all || []).slice(from, to), sk)));

  // Expiry days behind each period, per exchange with an expiry rule (not MCX):
  // "N4·B5", amber when they differ. Same rows as the flags above. The counts
  // do not depend on the segment, so only the first (Total) table shows them.
  const expEx = exList.filter(ex => EXPIRY_RULES.some(r => r.exchange === ex));
  const expCell = rowsOf => expiryCountHTML(expEx.map(ex => {
    const daily = raw(ex).daily_all || [];
    const rows = rowsOf(daily, ex);
    return rows.length ? { exchange: ex, expiries: countExpiryDays(rows, daily, ex), days: rows.length } : null;
  }).filter(Boolean));
  const fyExp = label => expCell(d => d.filter(r => r.fy === label));
  const qExp = label => expCell(d => d.filter(r => r.fy_quarter === label));
  const mExp = (which, key) => expCell((d, ex) => {
    const lbl = ed(ex)[key]?.monthly?.[which]?.label;
    return lbl ? d.filter(r => r.fy_month === lbl) : [];
  });
  const m3Exp = key => expCell((d, ex) => {
    const lbl = m3(ex, key)?.label;
    return lbl ? d.filter(r => r.fy_month === lbl) : [];
  });
  const tExp = (from, to) => expCell(d => d.slice(from, to));

  const SEGS = [
    { label: 'Total',   key: 'summary_total' },
    { label: 'Options', key: 'seg_options'   },
    { label: 'Futures', key: 'seg_futures'   },
    { label: 'Cash',    key: 'seg_cash'      },
  ];

  const hdrCells = exList.map(ex =>
    `<th style="color:${MS_META[ex].color}">${MS_META[ex].label} %</th>`
  ).join('');
  const expHdr = '<th title="Expiry days in the period: each exchange\'s weekly index expiry (N = NSE, B = BSE)">Expiries</th>';
  const expSegKey = expEx.length ? SEGS.find(({ key }) => exList.every(ex => ed(ex)[key]))?.key : null;

  const segHTML = SEGS.map(({ label: segLabel, key }) => {
    if (exList.some(ex => !ed(ex)[key])) return '';
    const showExp = key === expSegKey;
    const refED = ed(refEx)[key];
    const sk = SEG_OF_MS_KEY[key];
    const m3Label = m3(refEx, key)?.label;

    // Build period rows — quarterly and the third month from raw (correct per-exchange days), rest from enriched
    const periods = [
      ...(curFYLabel  ? [{ lbl: curFYLabel,   vals: exList.map(ex => ed(ex)[key]?.fy?.current         || 0), flags: fyFlagsMS(curFYLabel, sk), exp: fyExp(curFYLabel) }] : []),
      ...(curQLabel   ? [{ lbl: curQLabel,    vals: exList.map(ex => qAvg(ex, curQLabel,   key)), cur: true, flags: qFlags(curQLabel, sk), exp: qExp(curQLabel) }] : []),
      ...(prevQLabel  ? [{ lbl: prevQLabel,   vals: exList.map(ex => qAvg(ex, prevQLabel,  key)), flags: qFlags(prevQLabel, sk), exp: qExp(prevQLabel) }] : []),
      ...(prev2QLabel && prev2QLabel !== prevQLabel ? [{ lbl: prev2QLabel, vals: exList.map(ex => qAvg(ex, prev2QLabel, key)), flags: qFlags(prev2QLabel, sk), exp: qExp(prev2QLabel) }] : []),
      ...(yoyQLabel && yoyQLabel !== prevQLabel && yoyQLabel !== prev2QLabel ? [{ lbl: yoyQLabel, vals: exList.map(ex => qAvg(ex, yoyQLabel, key)), flags: qFlags(yoyQLabel, sk), exp: qExp(yoyQLabel) }] : []),
      { lbl: refED.monthly?.current?.label  || 'Cur Month',  vals: exList.map(ex => ed(ex)[key]?.monthly?.current?.value  || 0), flags: mFlags('current', key, sk), exp: mExp('current', key) },
      { lbl: refED.monthly?.previous?.label || 'Prev Month', vals: exList.map(ex => ed(ex)[key]?.monthly?.previous?.value || 0), flags: mFlags('previous', key, sk), exp: mExp('previous', key) },
      ...(m3Label ? [{ lbl: m3Label, vals: exList.map(ex => m3(ex, key)?.value || 0), flags: m3Flags(key, sk), exp: m3Exp(key) }] : []),
      { lbl: AVG_6M_LABEL,    vals: exList.map(ex => ed(ex)[key]?.monthly?.avg_6m?.value  || 0), flags: tFlags(-125, undefined, sk), exp: tExp(-125) },
      { lbl: 'Last 5 Days',   vals: exList.map(ex => ed(ex)[key]?.weekly?.last5?.value    || 0), flags: tFlags(-5, undefined, sk), exp: tExp(-5), l5: true },
      { lbl: 'Prev 5 Days',   vals: exList.map(ex => ed(ex)[key]?.weekly?.prev5?.value    || 0), flags: tFlags(-10, -5, sk), exp: tExp(-10, -5) },
      { lbl: 'Last 45 Days',  vals: exList.map(ex => ed(ex)[key]?.weekly?.last45?.value   || 0), flags: tFlags(-45, undefined, sk), exp: tExp(-45) },
    ];

    // "Last 5 Days": per-exchange sessions and latest Mon–Fri on hover (as the Week table)
    const l5List = lastFiveBreakdown(sk, exList.map(ex => ({ exchange: ex, daily_all: raw(ex).daily_all || [] })));
    const l5Title = lastFiveTitle(l5List, u.amount);
    const rows = periods.map(({ lbl, vals, cur, flags, exp, l5 }) => {
      const total = vals.reduce((a, b) => a + b, 0);
      const na = anyModelled(flags);
      const cells = exList.map((ex, i) => na
        ? `<td><span class="ms-pct cmp-na" title="${MCX_MODELLED_TITLE}">—</span></td>`
        : `<td><span class="ms-pct ${MS_META[ex].cls}">${pct(vals[i], total)}</span></td>`
      ).join('');
      const lblHTML = l5 ? lastFiveLabel(l5Title, lbl) + lastFiveChip(l5List, l5Title) : lbl;
      return `<tr${cur ? ' class="xl-r-cur"' : ''}><td>${lblHTML}${flagTags(flags)}</td>${cells}${showExp ? `<td>${exp}</td>` : ''}</tr>`;
    }).join('');

    return `<div class="ms-seg${showExp ? ' ms-seg--exp' : ''}">
      <div class="ms-seg-label">${segLabel}</div>
      <table class="ms-table">
        <thead><tr class="xl-col-hdr"><th>Period</th>${hdrCells}${showExp ? expHdr : ''}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  }).join('');

  const title = exList.map(ex => MS_META[ex].label).join(' + ') + ' Market Share';
  el.innerHTML = `<div class="ms-panel">
    <div class="ms-header">${title} <span class="xl-seg-unit">${views ? '% of combined daily avg F&amp;O contracts' : `% of combined daily avg rev · ${feeUnitLabel()}`}</span></div>
    <div class="ms-segs-row">${segHTML}</div>
  </div>`;
}
