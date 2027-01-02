// dashboard/js/30-brokers.js — Brokers view: stockbroker ADR (Angel One, Groww, Motilal Oswal), read
// through /api/brokers from the brokers-dashboard engine's published runs.
// The engine computes every figure; this file only lays out what it published
// (sb_summary_cells, sb_daily_revenue, sb_calibration). The Summary's blocks are the exchange Revenue
// Summary's (js/10-revenue-summary.js): each period row has its own drop-down, and the page works out only
// what follows from published figures: a row's % chg, Last 10 Days, Mon–Fri Avg, and expiry-day counts.
// Each broker is one view in the Brokers pill (registerBrokerView, BROKERS MODE
// in 00-core.js; docs/BROKERS_INTEGRATION.md), registered at the end of this file.

// The broker views: pill id, sb_brokers.broker_id, label, whether it has a PAT
// Predictor tab (with a Valuation Model tab), and whether it has a Valuation Model tab without one
// (Motilal Oswal: only the consolidated P/B bands, AB 19 Nov 2026)
const BRK_VIEWS = [
  { view: 'angel', broker: 'ANGELONE', label: 'Angel One', pat: true },
  { view: 'groww', broker: 'GROWW', label: 'Groww', pat: true },
  { view: 'mosl', broker: 'MOSL', label: 'Motilal Oswal', pat: false, val: true },
];
// The broker on show: set by its view's load()
let BRK_BROKER = { id: 'ANGELONE', name: 'Angel One', view: 'angel' };

// Panels in the order of the workbook's Summary sheet (two per row), then the
// engine's extra MTF (net) panel
const BRK_PANEL_ORDER = ['Consolidated', 'Broking', 'MTF', 'F&O', 'Cash', 'Commodities', 'MTF (net)'];
const BRK_PANEL_TITLES = { 'Consolidated': 'Consolidated ADR', 'MTF': 'MTF (gross)' };
// Panels that add several segments (their data ends with the earliest-ending one)
const BRK_COMBINED_PANELS = new Set(['Consolidated', 'Broking']);
const BRK_SEGMENT_LABELS = { fo: 'F&O', cash: 'Cash', comm: 'Commodities', mtf_gross: 'MTF', mtf_nii: 'MTF', mtf_net: 'MTF (net)' };

// Brokers whose figures measure something other than Angel One's and Groww's gross
// brokerage: a note on every tab, panel titles that say so, and per-panel notes
const BRK_BROKER_BASIS = {
  MOSL: {
    note: 'Net brokerage: Motilal Oswal\'s retail + PWM net brokerage on cash, F&O and commodities, excluding institutional broking and currency (currency is about 0.3 % of net brokerage from FY 2025, and 3.5–8 % in FY 2024). Angel One\'s and Groww\'s figures are gross, so compare them with care.',
    titles: { 'Broking': 'Broking · net brokerage (retail + PWM)', 'Consolidated': 'Consolidated ADR · net brokerage + MTF NII',
      'MTF': 'MTF · net interest income' },
    panels: { 'MTF': 'Assumption: MTF net interest income uses a typed yield of 12.94 %. Motilal Oswal does not publish its MTF yield.' },
  },
};

// The Summary's period tables: rows = how many periods each shows, every one with its own drop-down
const BRK_TABLES = {
  FY: { table: 'Financial Year', head: 'Financial Year', val: 'Total', rows: 2 },
  Q:  { table: 'Quarter', head: 'Quarter>>', val: 'Val (In Cr)', rows: 4 },
  M:  { table: 'Month', head: 'Month>>', val: 'Val (In Cr)', rows: 3 },
};
// Comparison columns of the as-of tables: [stored comparison name, column header, tooltip]
const BRK_WEEK_COMPS = [['WoW', 'WoW', 'Last 5 trading days vs the 5 before'], ['vs last 45 days', 'vs 45D', 'Last 5, 10 and 20 trading days, each vs the last 45']];
const BRK_WEEKDAY_COMPS = [['vs avg of last 3', 'Do 3D', 'vs the average of the last 3 such weekdays'], ['vs avg of last 10', 'Do 10D', 'vs the average of the last 10 such weekdays']];
const BRK_CHG_TITLE = 'The first row vs this row: (first − this) ÷ this';
const BRK_EXP_TITLE = 'Expiry days in the period: days on which NSE\'s or BSE\'s weekly index expiry fell';
const BRK_WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const BRK_FY_MONTHS = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];

const BRK_TAG_TITLES = {
  actual: () => `Actual: every day behind this figure is in a period ${BRK_BROKER.name} has reported (calibrated to its disclosures)`,
  estimate: () => 'Estimate: includes days after the last reported period, projected from exchange data',
};

// Daily Revenue chart segments (Consolidated = F&O + Cash + Commodities + MTF). A broker
// publishes one of the MTF segments: gross revenue, or net interest income (MOSL).
const BRK_DAILY_SEGMENTS = [
  { key: 'fo', label: 'F&O' }, { key: 'cash', label: 'Cash' },
  { key: 'comm', label: 'Commodities' }, { key: 'mtf_gross', label: 'MTF (gross)' }, { key: 'mtf_nii', label: 'MTF (NII)' },
];
const BRK_CALIB_SEGMENTS = { fo: 'F&O', cash: 'Cash', comm: 'Commodities', mtf: 'MTF' };

// The views show each broker's latest live run (sb_runs mode 'live')
let BRK = { mode: 'live', brokers: null, summary: null, daily: null, calib: null, sel: {}, range: 120 };

// The PAT Predictor's inputs as the reader edited them, per broker id: { run, inp, edited, targets
// { bear, base, bull } (FY 2028 target price today), desc }. Set by js/33-brokers-pat.js while an input
// differs from the published default, read by the Valuation Model tab's ADR method (js/34). Memory only.
const BRK_PAT_LIVE = {};

// Never add query parameters beyond these: /api/* is cached at Vercel's edge
function brkFetch(view, mode, broker = BRK_BROKER.id) {
  return fetchDataFile(`/api/brokers?broker=${broker}&mode=${mode}&view=${view}`).then(r => r.json);
}

// brkFetch that one stuck response can't hold up: if nothing has come back after
// BRK_SLOW_MS, onSlow() runs and the same URL is asked again (no cache-busting
// parameter, see above). The retry is its own fetch() with cache: 'no-store':
// fetchDataFile would hand back the request already in flight, and the browser's
// HTTP cache holds a second request for a URL until the first finishes (Chrome lets
// it go after about 20 s). The first answer wins; it rejects only once every
// request has failed, and each gives up at FETCH_TIMEOUT_MS. On 10 Nov 2026 the PAT
// tab's first request after a deploy had no answer after 15 s, while a fresh one
// took 2 s.
const BRK_SLOW_MS = 8000;
function brkFetchPatient(view, mode, onSlow, broker = BRK_BROKER.id) {
  const url = `/api/brokers?broker=${broker}&mode=${mode}&view=${view}`;
  return new Promise((resolve, reject) => {
    let settled = false, open = 1, timer = null;
    const win = json => { if (!settled) { settled = true; clearTimeout(timer); resolve(json); } };
    const lose = err => { if (!settled && --open === 0) { settled = true; clearTimeout(timer); reject(err); } };
    timer = setTimeout(() => {
      if (settled) return;
      open++;
      if (onSlow) onSlow();
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const giveUp = ctrl && setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
      fetch(url, { cache: 'no-store', ...(ctrl ? { signal: ctrl.signal } : {}) })
        .then(res => { if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`); return res.json(); })
        .finally(() => clearTimeout(giveUp))
        .then(win, lose);
    }, BRK_SLOW_MS);
    brkFetch(view, mode, broker).then(win, lose);
  });
}

// The section of a tab of the broker on show (created by the shell)
function brkSection(tab) { return brokerSection(BRK_BROKER.view, tab); }

// A view's load(): the broker list once (to check the broker is active in
// sb_brokers) and the Summary of its latest live run, asked for together;
// daily and calibration load when their tab is shown. A broker without a
// published run comes back with summary.run === null. Nothing changes once
// owns() is false.
async function brkLoad(def, mode, owns = () => true) {
  const summaryReq = brkFetch('summary', mode, def.broker);
  summaryReq.catch(() => {});                       // awaited below, once the broker is known
  const brokers = BRK.brokers || (await brkFetch('brokers', mode, def.broker)).brokers;
  const b = brokers.find(x => x.broker_id === def.broker);
  if (!b) throw new Error(`${def.label} is not an active broker in sb_brokers`);
  const summary = await summaryReq;
  if (!owns()) return;
  BRK_BROKER = { id: def.broker, name: b.label, view: def.view };
  BRK = { ...BRK, brokers, mode, summary, daily: null, calib: null, prices: null, sel: summary.run ? brkDefaultRows(summary) : {} };
}

// A period still open at the run's as-of date with fewer trading days than this is not
// shown first: the Summary opens on the period before it (the selector still offers it)
const BRK_MIN_OPEN_DAYS = 5;

// The period a Summary table opens on: the latest, unless that one is still open with
// fewer than BRK_MIN_OPEN_DAYS trading days (e.g. a month one day old)
function brkDefaultKey(summary, type) {
  const keys = summary.periods[type] || [], open = summary.open?.[type];
  if (open && keys[0] === open.key && open.days < BRK_MIN_OPEN_DAYS && keys.length > 1) return keys[1];
  return keys[0];
}

// The periods the rows open on, as the exchanges' (rsDefaultRows): this FY and the last; the latest three quarters
// and the first one's quarter a year earlier; the latest three months. Each list starts at brkDefaultKey.
function brkDefaultRows(summary) {
  const from = (type, n) => {
    const keys = summary.periods[type] || [], i = Math.max(0, keys.indexOf(brkDefaultKey(summary, type)));
    return keys.length ? Array.from({ length: n }, (_, k) => keys[Math.min(i + k, keys.length - 1)]) : [];
  };
  const Q = from('Q', 4);
  const yearAgo = (Q[0] || '').replace(/\d{4}$/, y => +y - 1);
  if (summary.periods.Q?.includes(yearAgo)) Q[3] = yearAgo;
  return { FY: from('FY', 2), Q, M: from('M', 3) };
}

// " (1 day)" after a period still open at the as-of date; '' otherwise
function brkOpenSuffix(type, key) {
  const open = BRK.summary.open?.[type];
  return open && open.key === key ? ` (${open.days} day${open.days === 1 ? '' : 's'})` : '';
}

// The note on a period still open at the as-of date: how many trading days its figures cover
function brkOpenNote(type, key) {
  const open = BRK.summary.open?.[type];
  if (!open || open.key !== key || !open.through) return null;
  return `${key} is still open: this run is as of ${fmtLongDate(open.through)}, ${open.days} trading day${open.days === 1 ? '' : 's'} `
    + 'into it. Its figures are averages over the days published so far.';
}

// The tab of the broker view on show ('summary', 'daily', …), from the sidebar
function brkActiveTab() {
  const id = document.querySelector('.nav-item.active')?.dataset.tab || '';
  const prefix = brokerTabId(BRK_BROKER.view, '');
  return id.startsWith(prefix) ? id.slice(prefix.length) : 'summary';
}

// A view's build(): the Summary now; the other tabs build when shown (brkShow)
function brkBuild() {
  buildBrokersSummary();
  ['daily', 'calib', 'price', 'fo', 'pat', 'val'].forEach(t => { const el = brkSection(t); if (el) el.innerHTML = ''; });
}

// A view's onShow(tab)
function brkShow(tab) {
  if (tab === 'daily') buildBrokersDaily();
  else if (tab === 'calib') buildBrokersCalibration();
  else if (tab === 'price') buildBrokersPrice();   // js/31-brokers-price.js
  else if (tab === 'fo') buildBrokersFo();         // js/32-brokers-fo-drivers.js
  else if (tab === 'pat') buildBrokersPat();       // js/33-brokers-pat.js
  else if (tab === 'val') buildBrokersValuation(); // js/34-brokers-valuation.js
}

// A view's meta(): header quarter and "Last Updated"
function brkMeta() {
  const run = BRK.summary?.run;
  const mtf = BRK.summary.through?.MTF;
  return run ? { quarter: BRK.summary.periods.Q[0] || '—', updated: fmtLongDate(run.as_of_date),
    updatedTitle: `As of the published ${run.mode} run ${run.run_id.slice(0, 8)}, ${run.started_at}${mtf ? `; MTF through ${fmtLongDate(mtf.through)}` : ''}` }
    : { quarter: '—', updated: `no ${BRK.mode} run yet`, updatedTitle: BRK.summary?.reason || '' };
}

// Shown on every tab of a broker with no published run yet
function brkNoRunHTML() {
  const name = escHtml(BRK_BROKER.name);
  return `<div class="chart-panel brk-norun" role="status">
    <b>No ${BRK.mode} run published for ${name} yet.</b>
    <p>${name}'s ADR appears here once the brokers-dashboard engine publishes a ${BRK.mode} run for it
    (<code>sb_runs</code>, broker <code>${escHtml(BRK_BROKER.id)}</code>). Nothing is estimated on this page in the meantime.</p>
  </div>`;
}

// ── Period labels ────────────────────────────────────────────────────────────
// Chronological order of the engine's labels ("FY 2027", "Q2 FY 2027", "FY 2027 September"); null otherwise
function brkPeriodOrder(label) {
  let m;
  if ((m = /^Q([1-4]) FY (\d{4})$/.exec(label))) return +m[2] * 100 + (+m[1] - 1) * 3;
  if ((m = /^FY (\d{4}) ([A-Z][a-z]+)$/.exec(label)) && BRK_FY_MONTHS.includes(m[2])) return +m[1] * 100 + BRK_FY_MONTHS.indexOf(m[2]);
  if ((m = /^FY (\d{4})$/.exec(label))) return +m[1] * 100;
  return null;
}

// ── Cell formatting (values #,##0.00, changes 0%) ─────────
function brkVal(v) {
  return v == null || isNaN(v) ? '<span class="xl-num">—</span>'
    : `<span class="xl-num">${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>`;
}

// Changes as on the exchanges' tables: whole per cent, coloured by the rounded figure
function brkPctInt(v) { return Math.round(v * 100) || 0; }
function brkChgClass(v) { const p = brkPctInt(v); return p > 0 ? 'pos' : p < 0 ? 'neg' : 'neu'; }
function brkPct(v) { return `${brkPctInt(v)}%`; }

// The A / E (and the PAT tab's F / P) marks are hidden until the viewer turns them on with the
// toggle in the run bar: one switch for the whole mode (body.brk-tags-on), remembered in this browser
const BRK_TAGS_KEY = 'brk_tags_shown_v1';
const BRK_TAG_LETTERS = { ae: 'A / E', fp: 'F / P' };
function brkTagsShown() { return document.body.classList.contains('brk-tags-on'); }
function brkTagToggle(kind = 'ae') {
  const on = brkTagsShown();
  const what = kind === 'fp' ? 'which figures are filed and which are projected' : 'which figures are actual and which are estimates';
  return `<button type="button" class="brk-tag-toggle" data-brk-tags="${kind}" aria-pressed="${on}" title="${on ? 'Hide' : 'Show'} ${what}">${on ? 'Hide' : 'Show'} ${BRK_TAG_LETTERS[kind] || BRK_TAG_LETTERS.ae}</button>`;
}
function brkSetTags(on) {
  document.body.classList.toggle('brk-tags-on', on);
  document.querySelectorAll('[data-brk-tags]').forEach(b => {
    b.setAttribute('aria-pressed', String(on));
    b.textContent = `${on ? 'Hide' : 'Show'} ${BRK_TAG_LETTERS[b.dataset.brkTags] || BRK_TAG_LETTERS.ae}`;
    b.title = b.title.replace(/^(Show|Hide)/, on ? 'Hide' : 'Show');
  });
}
document.addEventListener('click', e => {
  const btn = e.target && e.target.closest ? e.target.closest('[data-brk-tags]') : null;
  if (!btn) return;
  const on = !brkTagsShown();
  brkSetTags(on);
  try { localStorage.setItem(BRK_TAGS_KEY, on ? '1' : '0'); } catch (err) { /* storage blocked: not remembered */ }
});
(() => {
  let on = false;
  try { on = localStorage.getItem(BRK_TAGS_KEY) === '1'; } catch (err) { /* storage blocked: hidden */ }
  if (on && document.body) brkSetTags(true);
})();

function brkTag(regime) {
  if (!regime) return '';
  return regime === 'estimate'
    ? `<span class="brk-tag brk-tag--est" title="${escHtml(BRK_TAG_TITLES.estimate())}">E</span>`
    : `<span class="brk-tag brk-tag--act" title="${escHtml(BRK_TAG_TITLES.actual())}">A</span>`;
}

// Groups a table's cells into rows: "Q2 FY 2027" and "Q2 FY 2027 | YoY" are one
// row with two comparison columns. Notes are numbered per panel.
function brkRows(cells, notes) {
  const rows = new Map();
  cells.forEach(c => {
    const label = c.row_label.split(' | ')[0];
    const row = rows.get(label) || { label, value: null, regime: null, comps: {}, notes: [] };
    if (c.value != null) { row.value = c.value; row.regime = row.regime === 'estimate' ? 'estimate' : c.regime; }
    if (c.comparison) row.comps[c.comparison] = c.comp_value;
    if (c.note) {
      let n = notes.indexOf(c.note);
      if (n < 0) n = notes.push(c.note) - 1;
      if (!row.notes.includes(n)) row.notes.push(n);
    }
    rows.set(label, row);
  });
  return [...rows.values()];
}

function brkNoteRefs(row, notes) {
  return row.notes.map(n => `<span class="brk-note-ref" title="${escHtml(notes[n])}">${n + 1}</span>`).join('');
}

function brkValueCell(row, notes) {
  return `${brkVal(row.value)}${brkTag(row.regime)}${brkNoteRefs(row, notes)}`;
}

function brkChgXL(v) {
  if (v == null || !isFinite(v)) return '<td><span class="xl-chg xl-neu">—</span></td>';
  return `<td><span class="xl-chg xl-${brkChgClass(v)}">${brkPct(v)}</span></td>`;
}

function brkCompXL(row, comp) { return comp in row.comps ? brkChgXL(row.comps[comp]) : '<td></td>'; }

function brkCompWire(row, comp) {
  if (!(comp in row.comps)) return '<td></td>';
  const v = row.comps[comp];
  if (v == null) return '<td class="wire-delta neutral">—</td>';
  const cls = { pos: 'positive', neg: 'negative', neu: 'neutral' }[brkChgClass(v)];
  return `<td class="wire-delta ${cls}">${brkPct(v)}</td>`;
}

// ── Summary ──────────────────────────────────────────────────────────────────
// One period's published figure in a panel: a brkRows row; its value is null, with the engine's note, when missing
function brkPeriodRow(panel, type, key, notes) {
  const cells = BRK.summary.cells.filter(c => c.panel === panel && c.period_type === type && c.period_key === key
    && c.table_name === BRK_TABLES[type].table && c.row_label.split(' | ')[0] === key)
    .map(c => (c.value != null && c.note ? { ...c, note: null } : c));   // that note is on a comparison not shown here
  return brkRows(cells, notes)[0] || { label: key, value: null, regime: null, comps: {}, notes: [] };
}

// % chg of a comparison row, as on the exchanges' tables: the first row vs this one
function brkRowChange(first, value) { return first == null || !value ? null : (first - value) / value; }

function brkHeaderRow(head, val, c1, t1, c2 = '', t2 = '') {
  return `<tr class="xl-col-hdr"><td>${head}</td><td>${val}</td><td title="${t1}">${c1}</td><td${t2 ? ` title="${t2}"` : ''}>${c2}</td><td title="${BRK_EXP_TITLE}">Exp</td></tr>`;
}

// An expiry-count cell, filled by brkFillExtras once the daily rows and the expiry days are in. what: 'Q:Q3 FY 2027',
// 'm6:FY 2027 December' or 'w:l5' (brkExpDates)
function brkExpTd(what) { return `<td class="xl-exp"${what ? ` data-brk-exp="${escHtml(what)}"` : ''}></td>`; }

function brkPeriodSection(panel, type, notes) {
  const spec = BRK_TABLES[type], keys = BRK.sel[type] || [];
  const header = brkHeaderRow(spec.head, spec.val, '% chg', BRK_CHG_TITLE);
  if (!keys.length) return `<tbody class="xl-sec">${header}<tr><td colspan="5" class="brk-empty">Not published for this run</td></tr></tbody>`;
  const rows = keys.map(k => brkPeriodRow(panel, type, k, notes));
  const body = rows.map((r, i) => {
    const key = keys[i], openNote = brkOpenNote(type, key);
    if (openNote) {
      let n = notes.indexOf(openNote);
      if (n < 0) n = notes.push(openNote) - 1;
      if (!r.notes.includes(n)) r.notes.push(n);
    }
    // The day count goes on an open period in the list only: once selected, its note says it (the select is too narrow)
    const opts = BRK.summary.periods[type].map(k => `<option value="${escHtml(k)}"${k === key ? ' selected' : ''}>${escHtml(k === key ? k : k + brkOpenSuffix(type, k))}</option>`).join('');
    return `<tr${i === 0 ? ' class="xl-r-cur"' : ''}><td><select class="xl-row-sel brk-sel" data-type="${type}" data-row="${i}" aria-label="${spec.table}, row ${i + 1}">${opts}</select></td>
      <td>${brkValueCell(r, notes)}</td>${i === 0 ? '<td></td>' : brkChgXL(brkRowChange(rows[0].value, r.value))}<td></td>${brkExpTd(r.value == null ? '' : `${type}:${key}`)}</tr>`;
  }).join('');
  return `<tbody class="xl-sec">${header}${body}${type === 'M' ? brkSixMonthRow(panel, keys[0], rows[0].value, notes) : ''}</tbody>`;
}

// The engine's average of the last 6 months to the first row's month; its % chg is that month against it
function brkSixMonthRow(panel, key, value, notes) {
  const cells = BRK.summary.cells.filter(c => c.panel === panel && c.period_type === 'M' && c.period_key === key && /^Avg of last 6 months/.test(c.row_label));
  if (!cells.length) return '';
  const r = brkRows(cells, notes)[0];
  return `<tr><td class="brk-avg6" title="The engine's daily average over the 6 months ending ${escHtml(key)}">Avg 6M</td>
    <td>${brkValueCell(r, notes)}</td>${brkChgXL(brkRowChange(value, r.value))}<td></td>${brkExpTd(r.value == null ? '' : `m6:${key}`)}</tr>`;
}

// The mean of published rows with the same number of days behind each; null value when one is missing
function brkMeanRow(label, rows) {
  const ok = rows.length && rows.every(r => r && r.value != null);
  return { label, comps: {}, notes: [], value: ok ? rows.reduce((a, r) => a + r.value, 0) / rows.length : null,
    regime: !ok ? null : rows.some(r => r.regime === 'estimate') ? 'estimate' : rows.every(r => r.regime === 'actual') ? 'actual' : null };
}

// The exchanges' six Week rows, [window, row]. Last 10 Days is the mean of the published last 5 and previous 5;
// Mon–Fri Avg (Latest) that of the five published weekday figures. The engine publishes "vs last 45 days" for
// Last 5 Days only: Last 10 and 20 Days' are worked out here, from the values shown.
function brkWeekRows(panel, notes) {
  const asof = t => brkRows(BRK.summary.cells.filter(c => c.panel === panel && c.period_type === 'asof' && c.table_name === t), notes);
  const week = asof('Week'), days = asof('Weekday');
  const find = re => week.find(r => re.test(r.label));
  const l5 = find(/^Last 5 /i), p5 = find(/^Previous 5 /i);
  const as = (label, r) => ({ ...(r || brkMeanRow(label, [])), label });
  const l45 = as('Last 45 Days', find(/^Last 45 /i));
  const vs45 = r => ({ ...r, comps: { ...r.comps, [BRK_WEEK_COMPS[1][0]]: brkRowChange(r.value, l45.value) } });
  return [['l5', as('Last 5 Days', l5)], ['p5', as('Prev 5 Days', p5)], ['l10', vs45(brkMeanRow('Last 10 Days', [l5, p5]))],
    ['l20', vs45(as('Last 20 Days', find(/^Last 20 /i)))], ['l45', l45],
    ['dow', brkMeanRow('Mon–Fri Avg (Latest)', BRK_WEEKDAYS.map(d => days.find(r => r.label === d)))]];
}

function brkWeekSection(panel, notes) {
  const [c1, c2] = BRK_WEEK_COMPS;
  const body = brkWeekRows(panel, notes).map(([w, r], i) => `<tr${i === 0 ? ' class="xl-r-cur"' : ''}><td${w === 'l5' ? ' data-brk-l5' : ''}>${r.label}</td>
    <td>${brkValueCell(r, notes)}</td>${BRK_WEEK_COMPS.map(c => brkCompXL(r, c[0])).join('')}${brkExpTd(r.value == null ? '' : `w:${w}`)}</tr>`).join('');
  return `<tbody class="xl-sec">${brkHeaderRow('Week>>', 'Val (In Cr)', c1[1], c1[2], c2[1], c2[2])}${body}</tbody>`;
}

function brkWeekdayTable(panel, notes) {
  const rows = brkRows(BRK.summary.cells.filter(c => c.panel === panel && c.period_type === 'asof' && c.table_name === 'Weekday'), notes);
  const find = label => rows.find(r => r.label.toLowerCase() === label.toLowerCase());
  const body = BRK_WEEKDAYS.map(d => {
    const day = find(d);
    if (!day) return '';
    const detail = n => {
      const r = find(`Average of last ${n} ${d}s`);
      return r ? `<tr class="wire-detail"><td>${escHtml(r.label)}</td><td class="wire-value">${brkValueCell(r, notes)}</td><td></td><td></td></tr>` : '';
    };
    return `<tr class="wire-day-main"><td>${d}</td><td class="wire-value">${brkValueCell(day, notes)}</td>${BRK_WEEKDAY_COMPS.map(c => brkCompWire(day, c[0])).join('')}</tr>${detail(3)}${detail(10)}`;
  }).filter(Boolean).join('<tr class="wire-day-spacer"><td colspan="4"></td></tr>');
  return `<div class="wire-table-scroll"><table class="wire-table weekday-wire-table">
    <colgroup><col><col><col><col></colgroup>
    <thead><tr><th>Week&gt;&gt;</th><th>Val (In Cr)</th>${BRK_WEEKDAY_COMPS.map(c => `<th title="${c[2]}">${c[1]}</th>`).join('')}</tr></thead>
    <tbody>${body}</tbody></table></div>`;
}

function brkPanelHTML(panel) {
  const notes = [];
  const period = `<table class="xl-period-table xl-has-exp">
      <colgroup><col class="xl-col-period"><col class="xl-col-val"><col class="xl-col-chg1"><col class="xl-col-chg2"><col class="xl-col-exp"></colgroup>
      ${brkPeriodSection(panel, 'FY', notes)}${brkPeriodSection(panel, 'Q', notes)}${brkPeriodSection(panel, 'M', notes)}${brkWeekSection(panel, notes)}
    </table>`;
  const weekday = brkWeekdayTable(panel, notes);
  const noteList = notes.length ? `<ol class="brk-notes">${notes.map(n => `<li>${escHtml(n)}</li>`).join('')}</ol>` : '';
  const basis = BRK_BROKER_BASIS[BRK_BROKER.id];
  const title = basis?.titles[panel] || BRK_PANEL_TITLES[panel] || panel;
  const lag = brkLag(panel);
  const lagWhen = lag && `${fmtLongDate(lag.through)}, ${brkBehind(lag)} before the run's as-of date, ${fmtLongDate(BRK.summary.run.as_of_date)}`;
  const combined = lag && BRK_COMBINED_PANELS.has(panel);
  const lagSeg = combined ? BRK_SEGMENT_LABELS[lag.segment] || lag.segment || 'Data' : 'Data';
  const lagTip = lag && (combined
    ? `Its ${lagSeg} data ends on ${lagWhen}. Its figures add those days to later days of its other segments.`
    : `This panel's data ends on ${lagWhen}.`);
  return `<div class="xl-segment brk-panel" data-panel="${escHtml(panel)}">
    <div class="xl-seg-header">${escHtml(title)} <span class="xl-seg-unit">₹ Cr · daily avg · ${BRK_BROKER.name}</span>${lag
      ? `<span class="brk-lag-badge" title="${escHtml(lagTip)}">${escHtml(lagSeg)} through ${escHtml(fmtLongDate(lag.through))}</span>` : ''}</div>
    ${basis?.panels[panel] ? `<p class="brk-basis brk-basis--panel">${escHtml(basis.panels[panel])}</p>` : ''}
    <div class="xl-main-row">${period}${weekday}</div>
    ${noteList}
  </div>`;
}

// ── Data through ─────────────────────────────────────────────────────────────
// A panel's last data day in the run (summary `through` from /api/brokers) when
// it trails the run's as-of date by a trading day or more; null when current.
// The engine published runs whose MTF stopped days before the other segments.
function brkLag(panel) {
  const t = BRK.summary?.through?.[panel], asOf = BRK.summary?.run?.as_of_date;
  return t && asOf && t.through < asOf && t.days_behind !== 0 ? t : null;
}

function brkBehind(t) {
  return t.days_behind == null ? 'over 120 days' : `${t.days_behind} trading day${t.days_behind === 1 ? '' : 's'}`;
}

// "MTF through …" for the run bar, and a note when MTF trails the as-of date
function brkMtfThrough() {
  const t = BRK.summary?.through?.MTF, run = BRK.summary?.run;
  if (!t || !run) return { item: '', note: '' };
  const day = escHtml(fmtLongDate(t.through)), lag = brkLag('MTF');
  if (!lag) return { item: ` · MTF through <b>${day}</b>`, note: '' };
  const asOf = escHtml(fmtLongDate(run.as_of_date));
  return {
    item: ` · <span class="brk-lag">MTF through <b>${day}</b> (${brkBehind(lag)} behind)</span>`,
    note: `<p class="brk-lag-note" role="note">This run's MTF data ends on ${day}, ${brkBehind(lag)} before its as-of date, ${asOf}. MTF figures, including the last 5 trading days, end on ${day}; Consolidated adds them to Broking figures that run to ${asOf}.</p>`,
  };
}

// afterBuildTicks for a daily category axis labelled by month (fmtChartDate): ticks only on
// each month's first trading day in `dates` (ISO, ascending), every n-th month so at most
// `max` remain. Chart.js labels ticks before it skips them, so with plain autoSkip two
// surviving ticks can fall in one month and show the same "Jun-26". The first date only
// starts a month here if it is not the tail of an earlier one, so it never crowds the next.
function brkMonthTicks(dates, max) {
  const starts = dates.reduce((a, d, i) => (i > 0 && d.slice(0, 7) !== dates[i - 1].slice(0, 7) ? a.concat(i) : a), []);
  const step = Math.max(1, Math.ceil(starts.length / max));
  const keep = new Set(starts.filter((_, k) => k % step === 0));
  return scale => { scale.ticks = scale.ticks.filter(t => keep.has(t.value)); };
}

// The A / E legend describes the tags on the Revenue Summary, Daily Revenue and Calibration
// tabs; tabs without those tags (Regression, F&O vs Exchanges, PAT) pass legend: false.
// `tags` puts the show / hide toggle for the marks in the bar: 'ae' with the legend, 'fp' on the PAT tab.
function brkRunBar({ legend = true, tags = legend ? 'ae' : null } = {}) {
  const run = BRK.summary.run;
  const published = run?.started_at ? fmtLongDate(run.started_at.slice(0, 10)) + ' ' + run.started_at.slice(11, 16) + ' UTC' : '—';
  const mtf = brkMtfThrough();
  return `<div class="brk-runbar">
    ${run ? `<span><b>${escHtml(BRK_BROKER.name)}</b> · as of <b>${escHtml(fmtLongDate(run.as_of_date))}</b>${mtf.item}</span>
    <span>run <code title="${escHtml(run.run_id)}">${escHtml(run.run_id.slice(0, 8))}</code> · published ${escHtml(published)}</span>
    ${legend || tags ? `<span class="brk-legend">${tags ? brkTagToggle(tags) : ''}${legend ? `<span class="brk-tag-key"><span class="brk-tag brk-tag--act">A</span> Actual: every day in a period ${escHtml(BRK_BROKER.name)} has reported · <span class="brk-tag brk-tag--est">E</span> Estimate: includes projected days after the last reported period · </span>numbered notes say why a figure is missing · all values come from the engine's published run` : ''}</span>` : ''}`
    : `<span><b>${escHtml(BRK_BROKER.name)}</b> · no ${BRK.mode} run published yet</span>`}
    ${mtf.note}
    ${BRK_BROKER_BASIS[BRK_BROKER.id] ? `<p class="brk-basis" role="note">${escHtml(BRK_BROKER_BASIS[BRK_BROKER.id].note)}</p>` : ''}
  </div>`;
}

function buildBrokersSummary() {
  const el = brkSection('summary');
  if (!BRK.summary.run) { el.innerHTML = `<div class="brk-wrap">${brkRunBar()}${brkNoRunHTML()}</div>`; return; }
  const panels = BRK_PANEL_ORDER.filter(p => BRK.summary.panels.includes(p));
  el.innerHTML = `<div class="brk-wrap">${brkRunBar()}<div class="brk-grid">${panels.map(brkPanelHTML).join('')}</div></div>`;
  brkSummaryExtras(el);
}

// ── Expiry days and the "Last 5 Days" sessions ───────────────────────────────
// Neither is in the Summary's own data: they need the run's daily rows and the exchanges' expiry days, so they
// are filled in after the tables are up. The figures never wait for them.
async function brkSummaryExtras(el) {
  const summary = BRK.summary;
  try {
    const [daily, ex] = await Promise.all([BRK.daily || brkFetch('daily', BRK.mode), brkFoLoadExchanges()]);
    if (BRK.summary !== summary) return;   // the broker or run changed meanwhile
    BRK.daily = daily;
    brkFillExtras(el, daily.rows, ex);
  } catch (err) { console.warn('Brokers summary: no expiry days or sessions', err); }
}

// The daily segments a panel adds up; its days are the first one's (F&O's for Consolidated and Broking)
function brkPanelSegments(panel, daily) {
  const mtf = daily.some(r => r.segment === 'mtf_nii') ? 'mtf_nii' : 'mtf_gross';
  return { 'Consolidated': ['fo', 'cash', 'comm', mtf], 'Broking': ['fo', 'cash', 'comm'], 'MTF': [mtf], 'MTF (net)': ['mtf_net'],
    'F&O': ['fo'], 'Cash': ['cash'], 'Commodities': ['comm'] }[panel] || [];
}

// A panel's published days, oldest first: [{ date, value }], value = its segments' revenue that day. Special
// sessions are left out as the engine's averages leave them out, of every segment but MTF: Muhurat and DR tests
// (`special`, the exchanges' list) and every weekend session (the Budget days, 20 Jan 2024).
function brkPanelDays(panel, daily, special = new Set()) {
  const segs = brkPanelSegments(panel, daily), by = new Map();
  const out = d => !segs[0].startsWith('mtf') && (special.has(d) || [0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay()));
  daily.forEach(r => { if (r.segment === segs[0] && r.revenue_cr != null && !out(r.trade_date)) by.set(r.trade_date, r.revenue_cr); });
  daily.forEach(r => { if (r.segment !== segs[0] && segs.includes(r.segment) && r.revenue_cr != null && by.has(r.trade_date)) by.set(r.trade_date, by.get(r.trade_date) + r.revenue_cr); });
  return [...by].map(([date, value]) => ({ date, value })).sort((a, b) => (a.date < b.date ? -1 : 1));
}

// { FY, Q, M } labels of a trade date, as the engine writes them
function brkPeriodsOf(iso) {
  const y = +iso.slice(0, 4), m = +iso.slice(5, 7), fy = m >= 4 ? y + 1 : y, i = (m + 8) % 12;
  return { FY: `FY ${fy}`, Q: `Q${Math.floor(i / 3) + 1} FY ${fy}`, M: `FY ${fy} ${BRK_FY_MONTHS[i]}` };
}

// The dates behind a row (brkExpTd's `what`), out of a panel's dates (ascending)
function brkExpDates(what, dates) {
  const cut = what.indexOf(':'), kind = what.slice(0, cut), key = what.slice(cut + 1);
  if (kind === 'w') {
    if (key === 'dow') return [1, 2, 3, 4, 5].map(d => dates.filter(x => new Date(x + 'T00:00:00Z').getUTCDay() === d).pop()).filter(Boolean);
    return { l5: dates.slice(-5), p5: dates.slice(-10, -5), l10: dates.slice(-10), l20: dates.slice(-20), l45: dates.slice(-45) }[key] || [];
  }
  if (kind !== 'm6') return dates.filter(d => brkPeriodsOf(d)[kind] === key);
  const at = d => { const p = brkPeriodOrder(brkPeriodsOf(d).M); return Math.floor(p / 100) * 12 + p % 100; };
  const p = brkPeriodOrder(key), end = Math.floor(p / 100) * 12 + p % 100;
  return dates.filter(d => at(d) <= end && at(d) > end - 6);
}

// Expiry days among dates: { n, nse, bse, days }; a day both exchanges expire on counts once in n
function brkExpiryCount(dates, nse, bse) {
  const inN = dates.filter(d => nse.has(d)).length, inB = dates.filter(d => bse.has(d)).length;
  return { n: dates.filter(d => nse.has(d) || bse.has(d)).length, nse: inN, bse: inB, days: dates.length };
}

function brkFillExtras(el, daily, ex) {
  el.querySelectorAll('.brk-panel').forEach(box => {
    const panel = box.dataset.panel, days = brkPanelDays(panel, daily, ex.special), dates = days.map(d => d.date);
    if (!dates.length) return;
    box.querySelectorAll('[data-brk-exp]').forEach(td => {
      const c = brkExpiryCount(brkExpDates(td.dataset.brkExp, dates), ex.nseExp, ex.bseExp);
      if (c.days) td.innerHTML = `<span class="exp-count" title="${c.n} expiry day${c.n === 1 ? '' : 's'} in ${c.days} trading day${c.days === 1 ? '' : 's'}: NSE ${c.nse}, BSE ${c.bse}">${c.n}</span>`;
    });
    const td = box.querySelector('[data-brk-l5]');
    if (!td) return;
    const field = getRevFieldObj('total').dField;
    // the exchanges' own breakdown (js/10-revenue-summary.js), over the broker's days
    const list = lastFiveBreakdown('total', [{ exchange: '', daily_all: days.map(d => ({ date: d.date, day: EXPIRY_DOW_NAMES[new Date(d.date + 'T00:00:00Z').getUTCDay()], [field]: d.value })) }]);
    const b = list[0], pub = brkWeekRows(panel, []);
    b.last5.concat(b.latest).forEach(x => { x.tag = [ex.nseExp.has(x.date) && 'NSE expiry', ex.bseExp.has(x.date) && 'BSE expiry'].filter(Boolean).join(', '); });
    b.avgLast5 = pub[0][1].value; b.avgLatest = pub[5][1].value;   // the published figures in the table
    const lag = BRK_COMBINED_PANELS.has(panel) && brkLag(panel);
    const title = lastFiveTitle(list) + (lag ? `\n\n${BRK_SEGMENT_LABELS[lag.segment] || lag.segment} is in only to ${fmtLongDate(lag.through)}: later days are without it, and the averages take its own last days.` : '');
    td.innerHTML = lastFiveLabel(title) + lastFiveChip(list, title);
  });
}

// Each row's select stays in step across the panels, like the exchange Revenue Summary's rows
document.addEventListener('change', e => {
  const sel = e.target.closest('.brk-sel');
  if (!sel) return;
  const { type, row } = sel.dataset, panel = sel.closest('.brk-panel').dataset.panel;
  BRK.sel[type][+row] = sel.value;
  buildBrokersSummary();
  // the tables are rebuilt: keep the keyboard on the drop-down just used
  const box = [...brkSection('summary').querySelectorAll('.brk-panel')].find(p => p.dataset.panel === panel);
  box?.querySelector(`.brk-sel[data-type="${type}"][data-row="${row}"]`)?.focus({ preventScroll: true });
});

async function buildBrokersDaily() {
  const el = brkSection('daily'), summary = BRK.summary;
  if (!summary.run) { el.innerHTML = `<div class="brk-wrap">${brkRunBar()}${brkNoRunHTML()}</div>`; return; }
  if (!BRK.daily) {
    el.innerHTML = '<div class="brk-wrap"><div class="brk-empty">Loading daily revenue…</div></div>';
    let daily;
    try { daily = await brkFetch('daily', BRK.mode); }
    catch (err) { el.innerHTML = `<div class="brk-wrap"><div class="brk-empty">Couldn't load daily revenue: ${escHtml(err.message)}</div></div>`; return; }
    if (BRK.summary !== summary) return;   // the broker or run changed meanwhile
    BRK.daily = daily;
  }
  const chartKey = `brk-${BRK_BROKER.view}-daily`;
  const rows = BRK.daily.rows;
  const dates = [...new Set(rows.map(r => r.trade_date))].sort();
  const shown = BRK.range ? dates.slice(-BRK.range) : dates;
  const byKey = new Map(rows.map(r => [r.segment + '|' + r.trade_date, r]));
  const rangeBtn = (n, label) => `<button type="button" data-brk-range="${n}" class="${BRK.range === n ? 'active' : ''}">${label}</button>`;
  const last = dates.slice(-10).reverse();
  const cell = (seg, d) => { const r = byKey.get(seg + '|' + d); return r ? `${brkVal(r.revenue_cr)}${brkTag(r.regime === 'actual' ? 'actual' : 'estimate')}` : '—'; };
  const hasNet = rows.some(r => r.segment === 'mtf_net');   // MTF (net) is Angel One only
  const segs = BRK_DAILY_SEGMENTS.filter(s => !s.key.startsWith('mtf_') || rows.some(r => r.segment === s.key));
  el.innerHTML = `<div class="brk-wrap">${brkRunBar()}
    <div class="chart-panel">
      <div class="brk-controls">Daily revenue by segment, ₹ Cr (lighter bars: projected days) <span class="brk-mode">${rangeBtn(60, '60D')}${rangeBtn(120, '120D')}${rangeBtn(250, '1Y')}${rangeBtn(0, 'All')}</span></div>
      <div class="brk-chart"><canvas id="${chartKey}"></canvas></div>
    </div>
    <div class="chart-panel brk-table-scroll" style="margin-top:var(--space-4)">
      <table class="brk-table"><thead><tr><th>Trade date</th>${segs.map(s => `<th>${s.label}</th>`).join('')}${hasNet ? '<th>MTF (net)</th>' : ''}</tr></thead>
      <tbody>${last.map(d => `<tr><td>${escHtml(fmtLongDate(d))}</td>${segs.map(s => `<td>${cell(s.key, d)}</td>`).join('')}${hasNet ? `<td>${cell('mtf_net', d)}</td>` : ''}</tr>`).join('')}</tbody></table>
    </div></div>`;
  charts[chartKey]?.destroy();
  charts[chartKey] = new Chart(document.getElementById(chartKey), {
    type: 'bar',
    data: {
      labels: shown.map(fmtChartDate),
      datasets: segs.map((s, i) => ({
        label: s.label,
        data: shown.map(d => byKey.get(s.key + '|' + d)?.revenue_cr ?? null),
        backgroundColor: shown.map(d => CHART_COLORS[i] + (byKey.get(s.key + '|' + d)?.regime === 'actual' ? 'dd' : '55')),
        stack: 'adr',
      })),
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      plugins: { legend: { labels: { font: { family: FONT_FAMILY, size: 11 }, color: getTickColor() } },
        tooltip: { mode: 'index', intersect: false, backgroundColor: getTooltipBg(), titleColor: '#111', bodyColor: '#333', borderColor: getGridColor(), borderWidth: 1 } },
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { color: getTickColor(), maxTicksLimit: 12, font: { family: FONT_FAMILY, size: 10 } } },
        y: { stacked: true, grid: { color: getGridColor() }, ticks: { color: getTickColor(), font: { family: FONT_FAMILY, size: 10 } }, title: { display: true, text: '₹ Cr', color: getTickColor() } },
      },
    },
  });
}

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-brk-range]');
  if (!btn) return;
  BRK.range = +btn.dataset.brkRange;
  buildBrokersDaily();
});

// ── Calibration ──────────────────────────────────────────────────────────────
function brkCalibValue(param, v) {
  if (v == null) return '—';
  if (/^(share|fo_pct|comm_pct)$/.test(param)) return `${(v * 100).toFixed(2)}%`;
  return Math.abs(v) >= 100 ? v.toLocaleString('en-IN', { maximumFractionDigits: 1 }) : v.toLocaleString('en-IN', { maximumFractionDigits: 4 });
}

async function buildBrokersCalibration() {
  const el = brkSection('calib'), summary = BRK.summary;
  if (!summary.run) { el.innerHTML = `<div class="brk-wrap">${brkRunBar()}${brkNoRunHTML()}</div>`; return; }
  if (!BRK.calib) {
    el.innerHTML = '<div class="brk-wrap"><div class="brk-empty">Loading calibration…</div></div>';
    let calib;
    try { calib = await brkFetch('calibration', BRK.mode); }
    catch (err) { el.innerHTML = `<div class="brk-wrap"><div class="brk-empty">Couldn't load calibration: ${escHtml(err.message)}</div></div>`; return; }
    if (BRK.summary !== summary) return;
    BRK.calib = calib;
  }
  const rows = BRK.calib.rows;
  const blocks = Object.keys(BRK_CALIB_SEGMENTS).map(seg => {
    const segRows = rows.filter(r => r.segment === seg);
    if (!segRows.length) return '';
    return ['Q', 'M'].map(type => {
      const tRows = segRows.filter(r => r.period_type === type);
      if (!tRows.length) return '';
      const periods = [...new Set(tRows.map(r => r.period_key))].sort((a, b) => brkPeriodOrder(b) - brkPeriodOrder(a)).slice(0, 8);
      const params = [...new Set(tRows.map(r => r.param))];
      const at = (p, k) => tRows.find(r => r.param === p && r.period_key === k);
      return `<div class="chart-panel brk-calib-seg brk-table-scroll">
        <div class="xl-seg-header" style="margin:-1px -1px 8px">${BRK_CALIB_SEGMENTS[seg]} <span class="xl-seg-unit">${type === 'Q' ? 'by quarter' : 'by month'} · latest 8 periods</span></div>
        <table class="brk-table"><thead><tr><th>Parameter</th>${periods.map(k => `<th>${escHtml(k)}</th>`).join('')}</tr></thead>
        <tbody>${params.map(p => `<tr><td>${escHtml(p)}</td>${periods.map(k => {
          const r = at(p, k);
          if (!r) return '<td></td>';
          const title = [r.rule, r.source_periods && 'from ' + r.source_periods].filter(Boolean).join(' · ');
          return `<td title="${escHtml(title)}">${brkCalibValue(p, r.value)}${brkTag(r.regime === 'actual' ? 'actual' : 'estimate')}</td>`;
        }).join('')}</tr>`).join('')}</tbody></table></div>`;
    }).join('');
  }).join('');
  el.innerHTML = `<div class="brk-wrap">${brkRunBar()}${blocks || '<div class="brk-empty">No calibration published for this run</div>'}</div>`;
}

// ── Registration: one view per broker in the Brokers pill ─────────────────────
// Tab names, order and icons follow the Exchanges sidebar (EXCHANGE_TABS in
// 00-core.js) where a tab does the same job: Revenue Summary, a predictor,
// Regression (price on the revenue DMA, computeShareModel), Valuation Model; the
// broker-only tabs follow. Tab ids are unchanged (section ids, brkBuild dispatch).
BRK_VIEWS.forEach(def => registerBrokerView({
  id: def.view,
  label: def.label,
  tabs: [
    { id: 'summary', label: 'Revenue Summary', icon: 'revenue' },
    { id: 'daily', label: 'Daily Revenue', icon: 'calendar' },
    ...(def.pat ? [{ id: 'pat', label: 'PAT Predictor', icon: 'prediction' }] : []),
    { id: 'price', label: 'Regression', icon: 'share' },
    ...(def.pat || def.val ? [{ id: 'val', label: 'Valuation Model', icon: 'advanced' }] : []),
    { id: 'fo', label: 'F&O vs Exchanges', icon: 'versus' },
    { id: 'calib', label: 'Calibration', icon: 'inputs' },
  ],
  titles: { summary: `${def.label}: Revenue Summary (ADR)`, daily: `${def.label}: Daily Revenue`, calib: `${def.label}: Calibration`, price: `${def.label}: Regression — share price vs ADR`, fo: `${def.label}: F&O vs exchange revenue`, pat: `${def.label}: PAT Predictor`, val: `${def.label}: Valuation Model` },
  load: owns => brkLoad(def, BRK.mode, owns),
  build: brkBuild,
  onShow: brkShow,
  meta: brkMeta,
}));
