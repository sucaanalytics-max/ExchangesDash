// dashboard/js/14-valuation.js — Valuation Model tab: shares outstanding, the triangulated valuation model and its inputs.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// SHARES OUTSTANDING — the one place share counts live
// ========================

// Crore shares, the default for every EPS on the Revenue Predictor and
// Valuation Model tabs. Nothing fetches share
// counts — yfinance supplies prices only — so these are static, and each view
// shows the value with its source and as-of note. as_of is null where the repo
// records no date; source says how far the figure can be trusted.
// BSE's 40.79 is the 407.88m shares PL Capital's initiation (18 Jun 2026)
// lists; Motilal Oswal's 1QFY27 update (4 Aug 2026) rounds the same count to
// 408m. It replaced 40.73, which the Excel workbook read from a
// Bloomberg/FactSet plugin with no recorded date (see
// docs/superpowers/specs/2026-07-02-bse-excel-valuation-replication-design.md).
// NSE's 247.5 is its paid-up equity capital (₹247.50 Cr at ₹1 face value) in
// the audited Q1 FY27 results; reported PAT ÷ EPS gives 247.4–247.6 every quarter.
// MCX's 25.4992 is the 25,49,91,845 shares issued in its shareholding pattern for
// 30 Sep 2026 (filed on BSE; face value ₹2; ₹51.00 Cr paid-up), including the 4,77,755
// its employee welfare trust holds. It is MCX's own EPS basis: in the Q2 FY27 results
// (3 Nov 2026) basic and diluted EPS are equal, and reported PAT ÷ EPS gives
// 25.4975–25.4997 Cr in every column (Q2 454.57 ÷ 17.83, H1 868.01 ÷ 34.04,
// FY26 1,331.55 ÷ 52.22). It replaced 25.45, hard-coded with no source.
// chip/kind: the input's provenance tag on the Predictor and Valuation tabs.
const SHARES_OUTSTANDING_CR = {
  bse: { value: 40.79, as_of: '2026-06-18', source: 'PL Capital initiation, 18 Jun 2026 (407.88m); MOSL 1QFY27 update, 4 Aug 2026 (408m)', chip: 'Broker reports · Jun 2026', kind: 'data' },
  mcx: { value: 25.4992, as_of: '2026-09-30', source: 'shareholding pattern, 30 Sep 2026 (BSE): 25,49,91,845 shares issued, incl. 4,77,755 held by the employee welfare trust; the EPS basis of the Q2 FY27 results (basic = diluted; PAT ÷ EPS 25.50 Cr)', chip: 'Shareholding filing · Sep 2026', kind: 'data' },
  nse: { value: 247.5, as_of: '2026-06-30', source: 'paid-up equity capital ₹247.50 Cr at ₹1 face value, audited Q1 FY27 results (30 Jul 2026)', chip: 'Results filing · Jun 2026', kind: 'data' },
};

// How the Regression method's Bear / Bull spread around its base, per stock: `regression_band`
// in each exchange's `fixed` block of valuation_inputs.json (v.band; absent or unusable = 'pct'):
// 'pct' = base × (A/B mean ∓ A/B σ), the Regression tab's actual ÷ model spread (shareAbStats),
// so the band widens with the price; 'rupee' = base ∓ the fit's standard error of estimate (₹,
// the same width at every price). MCX's miss from the line grows with its price: over its 470
// sessions from 1 Nov 2024 (to 1 Dec 2026) ± 1 SE held 98 % of days below ₹2,000 but 36 % at
// ₹3,000 and above, ± 1 A/B σ 80 % and 48 % (68 % overall). BSE's was a near tie (71 % vs 72 %
// overall); the desk moved every exchange to 'pct' on 10 Dec 2026 (one method everywhere, the
// 30 Nov meeting's action). The Regression tab shows each band's coverage.
const VALUATION_REG_BANDS = ['pct', 'rupee'];

function sharesChip(ex) {
  const s = SHARES_OUTSTANDING_CR[ex];
  return `<span class="rx-chip rx-chip--${s.kind}" title="${escHtml(s.source)}">${s.chip}</span>`;
}

// ========================
// ANALYST TARGETS — dashboard/data/analyst_targets.json, hand-edited: sell-side 12-month
// targets per exchange ({ exchanges: { bse: [...], mcx: [...], nse: [...] } }), display only
// ========================

let ANALYST_TARGETS_CACHE = null;

async function loadAnalystTargets(ex) {
  if (!ANALYST_TARGETS_CACHE) {
    try {
      const r = await fetch('./data/analyst_targets.json');
      const j = await r.json();
      ANALYST_TARGETS_CACHE = (j && j.exchanges) || {};
    } catch {
      ANALYST_TARGETS_CACHE = {};
    }
  }
  return ANALYST_TARGETS_CACHE[ex] || [];
}

// Broker targets older than this are flagged as stale wherever they are shown.
const ANALYST_TARGET_STALE_DAYS = 90;

// Whole days from an ISO date ("2026-05-08") to today's IST date.
function daysSinceIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  const t = /^(\d{4})-(\d{2})-(\d{2})/.exec(istDateOf() || '');
  if (!m || !t) return null;
  return Math.round((Date.UTC(+t[1], +t[2] - 1, +t[3]) - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400000);
}

// http(s) URL from a hand-edited file, attribute-escaped; anything else → null.
function safeHttpUrl(u) {
  if (typeof u !== 'string' || !u) return null;
  try {
    const url = new URL(u);
    return /^https?:$/.test(url.protocol) ? url.href.replace(/"/g, '%22') : null;
  } catch { return null; }
}

// ========================
// VALUATION MODEL — the workbook's "Valuation Inputs" sheet and its BSE / MCX / NSE sheets
// ========================
// Per exchange, two triangulated targets for today, Bear / Base / Bull, each the
// weighted average of three methods:
//   Regression: intercept + slope × ADR on a 45-session fit; Bear / Bull ∓ that
//     fit's standard error of estimate.
//   Ratio Analysis: price ÷ 45-session revenue MA over the fit window, mean ∓ 1σ, × ADR.
// Both are fitted on the data from each exchange's "Regression data from" date, as the
// workbook does: revenue and prices start on that date, so the 45 DMA is built only from
// revenue on or after it and the first point is the close after its 45th session (blank:
// the published fit the Regression tab shows, MA over every revenue day). The date moves
// the valuation only, not the Regression tab, the banner or the share files.
//   ADR model: the current quarter's ADR (the 45 DMA, or the ADR estimate) grown QoQ
//     to Q4 of the next FY, that FY's four-quarter average × sessions + other income →
//     × PAT margin ÷ shares → EPS × P/E → next-FY-end target, ÷ (1 + d1) to this FY's
//     end and ÷ (1 + d2, editable) to today.
// The two triangulations differ in their ADR. The 45 DMA table prices Regression and
// Ratio at the current 45-session ADR and starts the ADR model from it, as the quarter's
// ADR; the estimate table takes the ADR estimate typed in the inputs drawer for both,
// as the start quarter's ADR (the workbook's "Tusk Input" block). Blank = no estimate:
// both tables are the 45 DMA one. Every ADR is at standard rates, the basis the fits are
// built on (the whole dashboard is).
// Inputs: the defaults in dashboard/data/valuation_inputs.json (hand-edited; without it the
// tabs say so and show no targets), the inputs saved for everyone over them
// (js/18-valuation-save.js), and this browser's unsaved edits from the inputs drawer
// (js/18-valuation-inputs.js) on top.


// The workbook's column order
const VALUATION_EXCHANGES = ['bse', 'mcx', 'nse'];
// Row keys and labels of the 3 × 3 tables, in the order of the weights w0 / w1 / w2
const VALUATION_METHODS = [['reg', 'Regression'], ['ratio', 'Ratio Analysis'], ['adr', 'ADR model']];
// The inputs the drawer edits; the rest (oi, days, d1, and margin outside BSE) are fixed.
// from: the "Regression data from" date (ISO, null = all the share file's data);
// d2: the discount from the end of the FY before the target year to today, %;
// margin: PAT margin, %; fee: the fee step-up, % (valuationFeeLift).
const VALUATION_EDITABLE = ['adr', 'g', 'pe0', 'pe1', 'pe2', 'w0', 'w1', 'w2', 'd2', 'from', 'margin', 'fee'];
// Inputs only some exchanges have in the drawer: BSE's PAT margin and its 1 Jan 2027 fee change
const VALUATION_ONLY = { margin: ['bse'], fee: ['bse'] };
const valuationEditable = ex => VALUATION_EDITABLE.filter(k => !VALUATION_ONLY[k] || VALUATION_ONLY[k].includes(ex));
const VALUATION_INPUT_LABELS = {
  adr: 'ADR estimate', g: 'QoQ ADR growth', pe0: 'P/E bear', pe1: 'P/E base', pe2: 'P/E bull',
  w0: 'Regression weight', w1: 'Ratio weight', w2: 'ADR model weight', d2: 'Discount to today', from: 'Regression data from',
  margin: 'PAT margin', fee: 'Fee step-up',
};
const VALUATION_STORAGE_KEY = 'valuation_inputs_v1';

const valuationNum = x => typeof x === 'number' && isFinite(x);
// A real calendar date written YYYY-MM-DD, from 1900 on (a year being typed into a date
// input passes through 0002, 0020, 0202 …, which are not saved)
function valuationIsoDate(x) {
  const m = typeof x === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(x);
  return !!m && +m[1] >= 1900 && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) === x;
}

// valuation_inputs.json → { fy, ex: { bse: { adr, adrQ, g, pe0, pe1, pe2, w0, w1, w2, from, oi, margin, days, d1, d2, fee, band }, … },
// comp, bandBad } (adr null = use the 45-session ADR; adrQ: the quarter the estimate was set for,
// adr_estimate_quarter, null = the start quarter's; from null = all data; band: the Regression band,
// 'pct' when absent or unusable, bandBad naming the exchanges whose value was unusable); null when
// any other value is missing or not a number. margin is editable.pat_margin_pct where the drawer
// edits it (BSE), else fixed.pat_margin_pct; fee is editable.fee_step_up_pct, null = none entered
function valuationDefaultsFrom(json) {
  if (!json || !json.exchanges || !valuationNum(json.fy) || !valuationNum(json.discount_to_fy_end_pct) || !valuationNum(json.discount_to_today_pct)) return null;
  const out = {}, bandBad = [];
  for (const ex of VALUATION_EXCHANGES) {
    const e = json.exchanges[ex] || {}, ed = e.editable || {}, fx = e.fixed || {}, pe = ed.pe || {}, w = ed.weights_pct || {};
    const v = {
      adr: ed.adr_estimate_cr ?? null, g: ed.qoq_growth_pct, pe0: pe.bear, pe1: pe.base, pe2: pe.bull,
      w0: w.regression, w1: w.ratio, w2: w.adr_model, from: ed.regression_from ?? null,
      oi: fx.other_income_cr, margin: ed.pat_margin_pct ?? fx.pat_margin_pct, days: fx.sessions,
      fee: ed.fee_step_up_pct ?? null,
      d1: json.discount_to_fy_end_pct, d2: json.discount_to_today_pct,
    };
    if (!Object.entries(v).every(([k, x]) => (k === 'from' ? valuationInputOk(k, x) : valuationNum(x) || ((k === 'adr' || k === 'fee') && x === null)))) return null;
    // The Regression band (VALUATION_REG_BANDS), optional: absent or unusable = 'pct'
    const band = fx.regression_band;
    if (band !== undefined && !VALUATION_REG_BANDS.includes(band)) bandBad.push(ex);
    // The quarter the ADR estimate was set for (adr_estimate_quarter, optional): it is priced
    // at that quarter's fees (valuationModel). Absent or unusable = null, the start quarter's.
    const adrQ = parseFYQuarter(ed.adr_estimate_quarter) ? ed.adr_estimate_quarter : null;
    out[ex] = { ...v, adrQ, band: VALUATION_REG_BANDS.includes(band) ? band : 'pct' };
  }
  // The Competition tab's assumed shares of NSE's volume that would otherwise trade on MCX
  // (19-mcx-competition.js), optional: absent or out of range = its own defaults
  const c = json.exchanges.mcx?.competition || {};
  const pct = x => (valuationNum(x) && x >= 0 && x <= 100 ? x : undefined);
  const comp = { ord: pct(c.sub_ordinary_pct), exp: pct(c.sub_expiry_pct) };
  return { fy: json.fy, ex: out, comp, bandBad };
}

let VALUATION_FILE = null;                // valuation_inputs.json, parsed once: a save is applied over it without a new download
let VALUATION_DEFAULTS_CACHE = null;
let VALUATION_DEFAULTS_LOADING = null;   // tabs built together share one load, so they cannot differ

// The inputs everyone sees: valuation_inputs.json with the saved inputs over it
// (valuationWithShared), { fy, ex, saved, sharedError, error: null }; or { error } saying why
// the file did not load. A failed load of either is retried on the next call; a sharedError
// is shown on every tab that uses the inputs (valuationSharedNotes).
async function loadValuationDefaults() {
  if (VALUATION_DEFAULTS_CACHE) return VALUATION_DEFAULTS_CACHE;
  if (!VALUATION_DEFAULTS_LOADING) VALUATION_DEFAULTS_LOADING = loadValuationDefaultsNow().finally(() => { VALUATION_DEFAULTS_LOADING = null; });
  return VALUATION_DEFAULTS_LOADING;
}

async function loadValuationDefaultsNow() {
  try {
    const known = VALUATION_SHARED && !VALUATION_SHARED.error ? VALUATION_SHARED : null;   // a refresh or a save just read it
    const [file, shared] = await Promise.all([
      VALUATION_FILE || fetchDataFile('./data/valuation_inputs.json').then(r => valuationDefaultsFrom(r.json)), known || fetchValuationShared()]);
    if (!file) return { error: 'a value is missing or not a number' };
    VALUATION_FILE = file;
    if (!known) { VALUATION_SHARED = shared; VALUATION_SHARED_AT = Date.now(); }
    const all = { ...valuationWithShared(file, VALUATION_SHARED), error: null };
    dropSupersededEdits(all);
    if (!all.sharedError || all.sharedOff) VALUATION_DEFAULTS_CACHE = all;
    return all;
  } catch (e) {
    return { error: (e && e.message) || 'not loaded' };
  }
}

// The alert the tabs show without the file's defaults
function valuationDefaultsMissing(defaults) {
  return `<div class="rx">${rxAlert(`<strong>Valuation inputs not loaded</strong> (dashboard/data/valuation_inputs.json: ${escHtml(defaults.error)}), so there are no targets. Reload the page to try again.`)}</div>`;
}

// This browser's edits, { bse: { pe1: 48, adr: 24, adrQ: 'Q3 FY 2027' }, … }: only the keys typed
// over, an ADR estimate with the quarter it was typed in (adrQ)
function readValuationOverrides() {
  try {
    const o = JSON.parse(localStorage.getItem(VALUATION_STORAGE_KEY) || 'null');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (e) { return {}; }   // storage blocked or unreadable: no edits
}

function writeValuationOverrides(o) {
  writeValuationBase(readValuationOverrides(), o);   // which save each exchange's edits sit on
  try { localStorage.setItem(VALUATION_STORAGE_KEY, JSON.stringify(o)); } catch (e) { /* storage blocked: not remembered */ }
}

const valuationSameInput = (a, b) => (a === null || b === null || typeof a === 'string' || typeof b === 'string') ? a === b : Math.abs(a - b) < 1e-9;

// The same ADR estimate: the same number for the same quarter, since 23 for Q3 and 23 for Q4 can be
// at different fees. An estimate with no quarter matches on the number alone.
const valuationSameEstimate = (x, xq, y, yq) => valuationSameInput(x, y) && (x === null || !xq || !yq || xq === yq);
const valuationSameAt = (k, a, b) => (k === 'adr' ? valuationSameEstimate(a.adr, a.adrQ, b.adr, b.adrQ) : valuationSameInput(a[k], b[k]));

// A usable value for an editable input: a blank (null) or positive ADR estimate, a P/E above
// zero, a weight or discount of zero or more, a PAT margin above 0 and up to 100 %, QoQ growth
// or a fee step-up above −100 % (a fee cut is negative), a blank (null) data-from date or
// a real YYYY-MM-DD date not after `latest` (the latest data date, when known)
function valuationInputOk(k, x, latest) {
  if (k === 'adr') return x === null || (valuationNum(x) && x > 0);
  if (k === 'from') return x === null || (valuationIsoDate(x) && !(latest && x > latest));
  if (!valuationNum(x)) return false;
  if (k[0] === 'p') return x > 0;
  if (k[0] === 'w' || k === 'd2') return x >= 0;
  if (k === 'margin') return x > 0 && x <= 100;
  return x > -100;
}

// The inputs in use for one exchange: { v: the inputs everyone sees with this browser's edits
// on top, edited: the keys that differ from them }. Unusable saved values are ignored
// (latest: the latest data date, which a data-from date may not pass).
function valuationInputsFor(defaults, overrides, ex, latest) {
  const d = defaults.ex[ex], o = (overrides && overrides[ex]) || {};
  const v = { ...d }, edited = [];
  valuationEditable(ex).forEach(k => {
    if (!(k in o)) return;
    const x = o[k];
    if (!valuationInputOk(k, x, latest)) return;
    if (valuationSameAt(k, o, d)) return;
    v[k] = x;
    edited.push(k);
  });
  // A typed ADR estimate is for the quarter it was typed in, at that quarter's fees; one kept from
  // before the quarter was recorded (null) is read as the on-screen (start) quarter's
  if (edited.includes('adr')) v.adrQ = v.adr !== null && parseFYQuarter(o.adrQ) ? o.adrQ : null;
  return { v, edited };
}

// Overrides with one exchange's input set to `value` (null = a blank ADR estimate or
// data-from date); a value equal to the default removes the edit. q: for an ADR estimate, the
// quarter now trading ("Q3 FY 2027"), which it is for
function setValuationOverride(overrides, defaults, ex, key, value, q) {
  const o = { ...(overrides[ex] || {}), [key]: value }, out = { ...overrides, [ex]: o };
  if (key === 'adr') { if (value !== null && q) o.adrQ = q; else delete o.adrQ; }
  if (valuationSameAt(key, o, defaults.ex[ex])) { delete o[key]; if (key === 'adr') delete o.adrQ; }
  if (!Object.keys(out[ex]).length) delete out[ex];
  return out;
}

// "Q3 FY 2027" → { q: 3, fy: 2027 }
function parseFYQuarter(label) {
  const m = /^Q([1-4]) FY (\d{4})$/.exec(label || '');
  return m ? { q: +m[1], fy: +m[2] } : null;
}

// First day of a fiscal quarter, 'YYYY-MM-DD' (Indian FY: Q1 = Apr, Q4 = Jan of the FY's year)
function valuationQuarterStart(q, fy) {
  return `${q === 4 ? fy : fy - 1}-${['04', '07', '10', '01'][q - 1]}-01`;
}

// Forward fee basis for projections, from the dashboard file's fee_pricing
// (scripts/fee_register.py pricing_meta). Revenue is published as charged: every day
// before a fee change at the old rates, every day from it at the new ones, so the last
// sessions can still be at a rate that no longer applies. Quarters that start on or
// after the latest change (BSE: 1 Jan 2027) are projected at the forward rates:
// factor = the rows' revenue re-priced from turnover at fee_pricing.forward ÷ their
// revenue as published. { factor, from } — factor 1, from null without a change or
// with every row already at the forward rates. estFactor / changeFrom are for an ADR
// estimate set for a quarter before the change (valuationModel): the same turnover at the
// forward rates ÷ at the rates before the changes (fee_pricing.before), the old-to-new
// ratio at today's mix, which does not fade as sessions at the new rates join the 45.
// oldShare / oldN: the part of the rows' revenue, and how many of them, from before the
// change, for a fee step-up that is typed in (valuationFeeLift).
const FEE_FWD_FIELDS = {   // turnover field → product, per exchange's row schema
  bse: [['futures_turnover', 'fut'], ['options_premium_turnover', 'opt'], ['cash_traded_value', 'cash']],
  nse: [['if_turnover', 'fut'], ['sf_turnover', 'fut'], ['io_premium', 'opt'], ['so_premium', 'opt'], ['cash_traded_value', 'cash']],
};
function feeForward(fp, rows, ex) {
  const none = { factor: 1, from: null, changes: [], estFactor: 1, changeFrom: null, oldShare: 0, oldN: 0 };
  const fields = FEE_FWD_FIELDS[ex];
  if (!fp || !fp.forward || !(fp.changes || []).length || !fields || !(rows || []).length) return none;
  const from = fp.changes.reduce((m, c) => (c.effective_from > m ? c.effective_from : m), '');
  // the rates before the changes: fee_pricing.before, else each change's from_rate (earliest per product)
  const before = fp.before || fp.changes.slice().sort((x, y) => (x.effective_from < y.effective_from ? 1 : -1))
    .reduce((m, c) => ({ ...m, [c.product]: c.from_rate }), { ...fp.forward });
  let pub = 0, fwd = 0, old = 0, oldPub = 0, oldN = 0;
  rows.forEach(r => {
    pub += +r.total_rev || 0;
    if (r.date < from) { oldPub += +r.total_rev || 0; oldN++; }
    fields.forEach(([f, p]) => {
      fwd += (+r[f] || 0) * (+fp.forward[p] || 0) * 2e-7;
      old += (+r[f] || 0) * (+before[p] || 0) * 2e-7;
    });
  });
  const factor = pub > 0 && fwd > 0 ? fwd / pub : 1;
  const est = { estFactor: old > 0 && fwd > 0 ? fwd / old : 1, changeFrom: from, oldShare: pub > 0 ? oldPub / pub : 0, oldN };
  return Math.abs(factor - 1) < 1e-6 ? { ...none, ...est } : { factor, from, changes: fp.changes, ...est };
}

// What a fee change adds to an ADR still partly or wholly at the old fees. fwd: feeForward's
// result; fee: the step-up entered, % (v.fee), null = measured from turnover (fwd.factor /
// fwd.estFactor). { lift, est, from, changeFrom }:
//   lift: for the 45 DMA. Only its sessions from before the change are stepped up, so it is
//     1 + fee on the last day before the change, fades as sessions at the new fees join the 45
//     and is 1 once all of them are: the change is in full from the first day and never twice.
//   est: for an ADR estimate set for a quarter before the change, all of it at the old fees.
//   from: the first day the ADR model's quarters take lift, null when there is nothing to add.
function valuationFeeLift(fwd, fee) {
  const none = { lift: 1, est: 1, from: null, changeFrom: null };
  if (!fwd || !fwd.changeFrom) return none;
  if (fee == null) return { lift: fwd.factor, est: fwd.estFactor, from: fwd.from, changeFrom: fwd.changeFrom };
  const lift = 1 + fee / 100 * (fwd.oldShare || 0);
  return { lift, est: 1 + fee / 100, from: Math.abs(lift - 1) < 1e-9 ? null : fwd.changeFrom, changeFrom: fwd.changeFrom };
}

// Quarter-by-quarter ADR from the start quarter (startAdr, its ADR) to Q4 of the next FY,
// compounding qoqPct a quarter, and that FY's average of its four quarters. fwd
// (feeForward): quarters starting on or after fwd.from are at the forward fee rates
// (× fwd.factor, each such entry flagged fee: true); earlier ones stay as charged.
function valuationAdrPath(start, startAdr, qoqPct, fwd) {
  const path = [];
  let { q, fy } = start, adr = startAdr;
  while (fy <= start.fy + 1) {
    const fee = !!(fwd && fwd.from && valuationQuarterStart(q, fy) >= fwd.from);
    path.push({ q, fy, label: `Q${q} FY${String(fy).slice(-2)}`, adr: fee ? adr * fwd.factor : adr, fee });
    adr *= 1 + qoqPct / 100;
    if (++q > 4) { q = 1; fy++; }
  }
  const next = path.filter(p => p.fy === start.fy + 1);
  return { path, fy: start.fy + 1, adr: next.reduce((s, p) => s + p.adr, 0) / next.length };
}

// The ADR model, the workbook's valuation block: next-FY ADR × sessions + other income →
// × PAT margin ÷ shares (Cr) → EPS × P/E → next-FY-end target (fwd), ÷ (1 + d1) to this
// FY's end (mid), ÷ (1 + d2) to today (now); per scenario [bear, base, bull]. EPS and the
// targets are null without a share count.
function valuationAdrModel(v, adrFY, shares) {
  const txn = adrFY * v.days;
  const total = txn + v.oi;
  const pat = total * v.margin / 100;
  const eps = shares > 0 ? pat / shares : null;
  const pe = [v.pe0, v.pe1, v.pe2];
  const fwd = pe.map(p => eps != null ? eps * p : null);
  const mid = fwd.map(f => f != null ? f / (1 + v.d1 / 100) : null);
  const now = mid.map(f => f != null ? f / (1 + v.d2 / 100) : null);
  return { adrFY, txn, oi: v.oi, total, margin: v.margin, pat, eps, pe, fwd, mid, now };
}

// The band valuationRegression applies: 'pct' when asked for and the fit carries A/B stats,
// otherwise 'rupee'
function valuationRegBand(fit, band) {
  return band === 'pct' && fit && valuationNum(fit.abMean) && valuationNum(fit.abSd) ? 'pct' : 'rupee';
}

// Regression at an ADR, [bear, base, bull]: base = intercept + slope × ADR. Band 'rupee'
// (the default): base ∓ the fit's standard error of estimate (the same as moving ADR by
// ∓ se ÷ slope). Band 'pct' (v.band, VALUATION_REG_BANDS): base × (A/B mean ∓ A/B σ), centred on
// base, so Base is the same either way. null without a fit.
function valuationRegression(fit, adr, band) {
  if (!fit || !valuationNum(fit.se) || !valuationNum(adr)) return null;
  const base = fit.intercept + fit.slope * adr;
  if (valuationRegBand(fit, band) === 'pct') return [base * (fit.abMean - fit.abSd), base, base * (fit.abMean + fit.abSd)];
  return [base - fit.se, base, base + fit.se];
}

// Ratio Analysis at an ADR, [bear, base, bull]: (mean ∓ σ of price ÷ MA) × ADR; null without history
function valuationRatio(ratio, adr) {
  if (!ratio || !valuationNum(adr)) return null;
  return [ratio.mean - ratio.sd, ratio.mean, ratio.mean + ratio.sd].map(k => k * adr);
}

// Weighted average per scenario. vals: { reg, ratio, adr }, each [bear, base, bull] or null;
// w: weights in %, [regression, ratio, ADR model]. One rule throughout: Σ weight × value ÷
// Σ weight over the methods that have a value. With weights adding to 100 % and every method
// present that is the workbook's SUMPRODUCT; a method without a value drops out, and weights
// that do not add to 100 % are flagged, without either moving the average's scale.
function valuationTriangulate(vals, w) {
  const methods = VALUATION_METHODS.map(([k], i) => ({ k, w: w[i], vals: vals[k] }));
  const used = methods.filter(m => m.vals && m.w > 0);
  const wUsed = used.reduce((s, m) => s + m.w, 0);
  return {
    avg: wUsed > 0 ? [0, 1, 2].map(i => used.reduce((s, m) => s + m.w * m.vals[i], 0) / wUsed) : null,
    used: used.map(m => m.k),
    dropped: methods.filter(m => !m.vals && m.w > 0).map(m => m.k),
    wUsed, wTotal: w.reduce((s, x) => s + x, 0),
  };
}

// Both triangulations for one exchange. c: the data (valuationContextFor) — start quarter,
// its ADR to date (qAdr), the 45-session ADR (adr45), the fit { intercept, slope, se } and
// ratio { mean, sd } (either null); v: the inputs (valuationInputsFor; v.band the Regression
// band, absent = 'rupee'); shares in Cr.
// As in the workbook (its "Tusk Input" block), the ADR estimate is the start quarter's ADR
// in the estimate table: Regression and Ratio are priced at it, and the ADR model grows it
// to the next FY (pathEst / adrModelEst). The 45 DMA table's ADR model takes the 45 DMA as
// the quarter's ADR and grows it the same way (path / adrModel; from 11 Dec 2026, before
// which it grew the quarter's ADR to date). Without an estimate both tables are the same.
// A fee change is in all three methods from the day it is known (valuationFeeLift, m.fee):
// Regression and Ratio are priced at the ADR stepped up to the new fees (dma.adr / est.adr;
// adr0 = before the step-up), the ADR model's quarters from the change on too. Their fits stay
// on revenue as charged: stepping the history up as well would rescale the fit and cancel the
// change out. The 45 DMA mixes sessions before and after a change, so only the ones before
// are stepped up. The ADR estimate is priced at the fees of the quarter it was set for
// (estQ: v.adrQ, the file's adr_estimate_quarter, else the start quarter): an estimate
// for a quarter before the change is an old-fee figure and is restated from the change
// on (estFee); one for a quarter from the change on is at the new fees as entered.
// estStale: the file's estimate is for another quarter than the one now trading.
function valuationModel(c, v, shares) {
  const fee = valuationFeeLift(c.fwd, v.fee);
  const path = valuationAdrPath(c.start, c.adr45, v.g, { factor: fee.lift, from: fee.from });
  const adrModel = valuationAdrModel(v, path.adr, shares);
  const estIsDma = v.adr == null;
  const estQ = parseFYQuarter(v.adrQ) || c.start;
  // An old-fee estimate: restated at the old-to-new ratio from the change on
  const estFee = !!(fee.changeFrom && valuationQuarterStart(estQ.q, estQ.fy) < fee.changeFrom
    && Math.abs(fee.est - 1) > 1e-6);
  const estStale = !estIsDma && !!v.adrQ && v.adrQ !== c.qLabel;
  const pathEst = estIsDma ? path : valuationAdrPath(c.start, v.adr, v.g, estFee ? { factor: fee.est, from: fee.changeFrom } : null);
  const adrModelEst = estIsDma ? adrModel : valuationAdrModel(v, pathEst.adr, shares);
  const tri = (adr0, lift, a) => {
    const adr = adr0 * lift;
    const vals = { reg: valuationRegression(c.fit, adr, v.band), ratio: valuationRatio(c.ratio, adr), adr: a.eps != null ? a.now : null };
    return { adr, adr0, lift, vals, ...valuationTriangulate(vals, [v.w0, v.w1, v.w2]) };
  };
  return { path, adrModel, pathEst, adrModelEst, dma: tri(c.adr45, fee.lift, adrModel),
    est: estIsDma ? tri(c.adr45, fee.lift, adrModel) : tri(v.adr, estFee ? fee.est : 1, adrModelEst), estIsDma, fee,
    estQ: `Q${estQ.q} FY ${estQ.fy}`, estFee, estStale };
}

// The regression and ratio the valuation uses, fitted on the share file's data from `from`
// (ISO date; null = the published fit, as the Regression tab shows it). With a date, the
// data set starts there as in the workbook: revenue and prices before it are dropped, so
// the 45-session MA is built only from revenue on or after `from` (none for its first 44
// sessions) and the fit starts at `from`; computeShareModel still leaves out sessions whose
// MA includes modelled revenue (MCX before 2 Sep 2024). The fit is used only when the
// Regression tab's gate passes for that window; the ratio once there is a fit window.
// Returns { fit, fitWhy, ratio, ratioWhy, win }: win describes the window (data-from date,
// fit start, first point, sessions in the fit, sessions left out as modelled) and the
// published fit's start and size for comparison.
function valuationFitFields(share, from) {
  const noModel = !share ? 'no share-price file'
    : share.status === 'collecting' ? `${share.n_days} of ${share.min_days_required} sessions collected since listing` : 'no share-price fit';
  const canFit = !!share && !!share.regression && share.status !== 'collecting';
  const w = (share && share.ma_window) || 45;
  const published = canFit ? computeShareModel(share, w) : null;
  // A data-from date needs the daily revenue (files from before Phase 5 have none)
  const useFrom = !!from && canFit && !!share.revenue_daily;
  const model = !useFrom ? published : computeShareModel({
    ...share, regression_start: from,
    revenue_daily: share.revenue_daily.filter(r => r.date >= from),
    series: (share.series || []).filter(r => r.date >= from),
  }, w);
  const regStart = useFrom ? from : (share && share.regression_start) || null;
  const supported = !!model && (model.meth ? model.meth.fair_value_supported : !useFrom && share.latest?.price_pred != null);
  const se = supported ? shareResidualSE(model.series, model.reg, regStart) : null;
  // Actual ÷ model over the same fitted sessions (the Regression tab's A/B band)
  const ab = se ? shareAbStats(shareAbSeries(model.series), regStart) : null;
  const ratio = model ? shareRatioStats(model.series, regStart) : null;
  const inFit = r => (r.in_fit === undefined ? r.date >= regStart : r.in_fit);
  const fitRows = model ? model.series.filter(inFit) : [];
  const modelledOut = model ? model.series.filter(r => r.date >= regStart && !inFit(r)).length : 0;
  const modelled = ((share && share.revenue_daily) || []).filter(r => r.modelled).map(r => r.date);
  const pubRows = published ? published.series.filter(r => (r.in_fit === undefined ? r.date >= share.regression_start : r.in_fit)) : [];
  return {
    fit: se ? { intercept: model.reg.intercept, slope: model.reg.slope, se: se.se, n: se.n, r2: model.reg.r_squared,
      abMean: ab ? ab.mean : null, abSd: ab ? ab.sd : null, abN: ab ? ab.n : null } : null,
    fitWhy: !model ? (canFit && useFrom ? `fewer than 10 sessions with a full ${w}-session MA from ${rxDate(from)}` : noModel)
      : !supported ? `fit withheld: ${(model.meth?.gate_reasons || ['not significant']).join('; ')}`
      : !se ? 'too few sessions in the fit' : '',
    ratio, ratioWhy: !model ? (canFit && useFrom ? `fewer than 10 sessions with a full ${w}-session MA from ${rxDate(from)}` : noModel) : !ratio ? 'no price ÷ MA history' : '',
    win: {
      from: useFrom ? from : null, maWindow: w,
      // Why a data-from date is not applied ('' when it is, or none is set)
      fromIgnored: !from || useFrom ? '' : canFit ? 'no daily revenue' : share && share.status === 'collecting' ? 'collecting' : 'no fit',
      fitStart: regStart, firstPoint: fitRows.length ? fitRows[0].date : null, n: fitRows.length,
      modelledOut, modelledTo: modelledOut && modelled.length ? modelled[modelled.length - 1] : null,
      pubStart: (share && share.regression_start) || null, pubN: pubRows.length,
    },
  };
}

// What the model reads from an exchange's daily rows (at standard rates) and its share file:
// the latest quarter's ADR to date, the last 45 sessions' ADR, the published 45-session fit
// with its standard error (only when the Regression tab publishes a fair value) and the
// price ÷ MA ratio (once the fit is past collecting); CMP. null without daily rows.
// valuationFitted re-fits it from a data-from date.
function valuationContextFor(raw, share, ex) {
  const rows = ((raw && raw.daily_all) || []).filter(r => valuationNum(r.total_rev)).slice().sort((a, b) => a.date.localeCompare(b.date));
  const last = rows[rows.length - 1];
  const start = last && parseFYQuarter(last.fy_quarter);
  if (!start) return null;
  const qRows = rows.filter(r => r.fy_quarter === last.fy_quarter), r45 = rows.slice(-45);
  const mean = rs => rs.reduce((s, r) => s + r.total_rev, 0) / rs.length;
  const lat = (share && share.latest) || {};
  const rev = (share && share.revenue_daily) || [];
  return {
    start, qLabel: last.fy_quarter, qAdr: mean(qRows), qN: qRows.length, adr45: mean(r45), n45: r45.length, lastDate: last.date,
    fwd: feeForward(raw && raw.fee_pricing, r45, ex),
    flags: mergeFlags([rowsFlags(qRows, 'total'), rowsFlags(r45, 'total')]),
    ...valuationFitFields(share, null),
    fitStart: (share && share.regression_start) || null, ticker: (share && share.ticker) || '',
    dataFirst: rev.length ? rev[0].date : null,
    cmp: lat.price_actual ?? null, cmpLive: !!lat.is_live, cmpDate: lat.date || null,
    share: share || null,
  };
}

// The context with its regression and ratio fitted on the data from `from` (the exchange's
// "Regression data from" input; null = the published fit). Kept per date on the context.
function valuationFitted(c, from) {
  if (!c || !from || !c.share) return c;
  const memo = c._fitted || (c._fitted = {});
  return memo[from] || (memo[from] = { ...c, ...valuationFitFields(c.share, from), _fitted: null });
}

// ── Data for any exchange, whichever is on show ─────────────────────────────
function valuationOnShow(ex) {
  return !!VIEW_LOADED && VIEW_LOADED.exchange === ex && !!DATA && !DATA.components;
}

// The exchange's share file with the live quote applied to its CMP (the glance view's
// loader and cache for an exchange not on show); null if it fails to load
function valuationShareData(ex) {
  return valuationOnShow(ex) ? Promise.resolve(SHARE_DATA) : glanceShare(ex);
}

// { ex, c: valuationContextFor's result or null, error } for one exchange
async function valuationExchange(ex) {
  const [raw, share] = await Promise.all([valuationOnShow(ex) ? DATA : todayRatesData(ex), valuationShareData(ex)]);
  const c = raw ? valuationContextFor(raw, share, ex) : null;
  return { ex, c, error: !raw ? 'daily data did not load' : !c ? 'no daily rows' : null };
}

// ── Shared pieces of the two tabs ───────────────────────────────────────────
const valuationFYShort = fy => `FY${String(fy).slice(-2)}`;
// "Q3 FY 2027" → "Q3 FY27"
const valuationFYQuarterShort = label => { const p = parseFYQuarter(label); return p ? `Q${p.q} ${valuationFYShort(p.fy)}` : (label || ''); };
// A weight or other whole-number percentage, with a decimal only when it has one
const valuationPct = x => `${fmtNum(x, Number.isInteger(x) ? 0 : Number.isInteger(x * 10) ? 1 : 2)} %`;
// 1 + a discount in %, to as many decimals as it needs (18 → 1.18, 6.75 → 1.0675)
const valuationFactor = pct => { const f = 1 + pct / 100; return fmtNum(f, Math.min(4, Math.max(2, (String(+f.toFixed(4)).split('.')[1] || '').length))); };

// Warning about the defaults: fixed inputs for another year
function valuationDefaultsNotes(defaults, c) {
  const notes = [];
  if (defaults.bandBad && defaults.bandBad.length) notes.push(rxAlert(`<strong>Regression band not recognised</strong> for ${defaults.bandBad.map(e => SHARE_EXCHANGE_NAMES[e] || e).join(', ')} in dashboard/data/valuation_inputs.json (regression_band: 'pct' or 'rupee'), so the % (A/B) band is used.`, 'info'));
  if (c && c.start.fy + 1 !== defaults.fy) notes.push(rxAlert(`<strong>Fixed inputs are for ${valuationFYShort(defaults.fy)}</strong>, but the ADR path now runs to ${valuationFYShort(c.start.fy + 1)}: update other income, PAT margin and sessions in dashboard/data/valuation_inputs.json.`));
  return notes.join('');
}

// "close 13 Nov" / "live quote" / "no price yet"
function valuationCmpWhen(c) {
  return c.cmp == null ? 'no price yet' : c.cmpLive ? 'live quote' : `close ${fmtTradeDate(c.cmpDate)}`;
}

function valuationUpHTML(x, cmp, digits = 1) {
  return x == null || !cmp ? '—' : `<span class="${x / cmp - 1 >= 0 ? 'rx-up' : 'rx-dn'}">${rxSignedPct(x / cmp - 1, digits)}</span>`;
}

// The fit window in words: "data from 1 Jan 2025 · first point 5 Mar 2025 · 419 sessions",
// or for the published fit "all data · fit from 1 Mar 2025 · first point … · … sessions"
function valuationWindowText(win) {
  const head = win.from ? `data from ${rxDate(win.from)}` : `all data · fit from ${rxDate(win.fitStart)}`;
  return win.n ? `${head} · first point ${rxDate(win.firstPoint)} · ${fmtNum(win.n, 0)} sessions` : head;
}

// What the window leaves out: sessions whose MA includes modelled revenue, or a data-from
// date the share file cannot apply; '' when nothing
function valuationWindowNote(win) {
  const notes = [];
  if (win.modelledOut) notes.push(`${fmtNum(win.modelledOut, 0)} sessions left out: their ${win.maWindow}-session MA includes modelled revenue (to ${rxDate(win.modelledTo)}).`);
  if (win.fromIgnored === 'no daily revenue') notes.push('The share file has no daily revenue, so the data-from date is not applied: the published fit is used.');
  else if (win.fromIgnored === 'collecting') notes.push('Still collecting sessions since listing: the data-from date applies once the fit is published.');
  else if (win.fromIgnored) notes.push('The share file has no fit, so the data-from date is not applied.');
  return notes.join(' ');
}

// Why a triangulation's average leaves methods out, or rescales the weights
function valuationTriNote(t, c) {
  const names = { reg: 'Regression', ratio: 'Ratio', adr: 'ADR model' };
  const why = { reg: c.fitWhy || 'no fit', ratio: c.ratioWhy || 'no price ÷ MA history', adr: 'needs a share count' };
  const notes = t.dropped.map(k => `${names[k]} has no value (${escHtml(why[k])}), so its weight is shared by the others.`);
  const unweighted = VALUATION_METHODS.map(([k]) => k).filter(k => !t.vals[k] && !t.dropped.includes(k));
  if (unweighted.length) notes.push(`${unweighted.map(k => `${names[k]}: ${escHtml(why[k])}`).join('; ')} (weight 0).`);
  if (Math.abs(t.wTotal - 100) > 1e-9) notes.push(`The weights entered add to ${valuationPct(t.wTotal)}, not 100 %; the average divides by the weights of the methods with a value.`);
  if (!t.used.length) notes.push('No method with a weight has a value.');
  return notes.join(' ');
}

// ========================
// VALUATION MODEL TAB — the selected exchange's two triangulations, then the workings
// ========================

// Whether a triangulation's Regression and Ratio are priced above (or below) its own ADR, and
// the step-up in words: "8 % fee step-up", with "(5.3 % now)" once part of the 45 is at the new fees
const valuationStepped = t => Math.abs(t.lift - 1) > 1e-6;
function valuationStepText(t, v) {
  const now = Math.round((t.lift - 1) * 1000) / 10;
  if (v.fee == null) return `new fee rates (${fmtNum(now, 1)} %)`;
  return `${valuationPct(v.fee)} fee step-up${Math.abs(now - v.fee) >= 0.05 ? ` (${fmtNum(now, 1)} % now: part of the 45 is at the new fees)` : ''}`;
}

// ── The tab's parts, shared with the brokers' Valuation Model (js/34-brokers-valuation.js) ──

// The strip on top: one line per exchange or broker. tiles: [{ name, value, up (HTML), sub, on }]
function valuationStripHTML(tiles) {
  return tiles.map(t => `<div${t.on ? ' class="is-on" aria-current="true"' : ''}><strong>${t.name}</strong><span class="rx-vs-v">${t.value}</span>${t.up ? `<span class="rx-vs-u">${t.up}</span>` : ''}${t.sub ? `<span class="rx-vs-s">${t.sub}</span>` : ''}</div>`).join('');
}

// One 3 × 3 table in the workbook's look: coloured Bear / Base / Bull heads, Ratio on peach, the weighted
// average on lilac, a 2px box, and each method's weight outside it on the right. The CIO reads this
// structure: keep it. t: a triangulation (valuationModel's or brkValModel's); rows: [[key in t.vals,
// label, weight in %], …]; adr and sub: the head's right and second line; note: the line under it
function valuationTriPanel({ title, adr, sub, rows, t, cmp, aria, note = '', cls = '' }) {
  const n0 = x => valuationNum(x) ? fmtNum(x, 0) : '—';
  const avg = t.avg || [null, null, null], ok = Math.abs(t.wTotal - 100) < 1e-9;
  const body = rows.map(([k, label, w]) => {
    const vals = t.vals[k], out = t.dropped.includes(k);
    return `<tr${k === 'ratio' ? ' class="rx-tri-peach"' : ''}><th scope="row">${label}</th>${[0, 1, 2].map(i => `<td>${vals ? n0(vals[i]) : '—'}</td>`).join('')}<td class="rx-tri-w${out ? ' rx-val-wx' : ''}"${out ? ' title="No value: its weight is shared by the others"' : ''}>${valuationPct(w)}</td></tr>`;
  }).join('');
  return `<section class="rx-panel rx-tri ${cls}">
    <div class="rx-tri-h"><div><h2>${title}</h2><span class="rx-tri-adr">ADR <strong>₹${fmtNum(adr, 2)} Cr</strong></span></div><p class="rx-foot">${sub}</p></div>
    <table class="rx-val-tri" aria-label="${escHtml(aria)}">
      <thead><tr><th scope="col">₹ per share, today</th><th scope="col" class="rx-tri-bear">Bear</th><th scope="col" class="rx-tri-base">Base</th><th scope="col" class="rx-tri-bull">Bull</th><th scope="col" class="rx-tri-w">Weight</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr class="rx-tri-avg"><th scope="row">Weighted average</th>${avg.map(x => `<td>${n0(x)}</td>`).join('')}<td class="rx-tri-w${ok ? '' : ' rx-dn'}">${valuationPct(t.wTotal)}</td></tr>
        <tr class="rx-tri-up"><th scope="row">Upside vs CMP</th>${avg.map(x => `<td>${valuationUpHTML(x, cmp)}</td>`).join('')}<td class="rx-tri-w"></td></tr></tfoot>
    </table>
    ${note ? `<p class="rx-foot rx-tri-n">${note}</p>` : '<span></span>'}
  </section>`;
}

// The inputs in use, in one row (a list on phones): [{ label, value, sub, on (edited), warn }]
function valuationInputCells(cells) {
  return `<section class="rx-vin" aria-label="Inputs in use">${cells.map(c => `<div${c.on ? ' class="is-edited"' : ''}><span class="rx-lbl">${c.label}</span><strong>${c.value}</strong><small>${c.sub || ''}</small></div>`).join('')}</section>`;
}

// The bar under the strip: the price, what is edited, and the button that opens and closes the inputs
function valuationBarHTML({ name, cmp, when, edited, button = true }) {
  return `<div class="rx-val-bar"><strong class="rx-val-cmp">${name} ${cmp}</strong><span class="rx-foot">${when}</span>
    ${edited ? `<span class="rx-val-edited"><strong>${edited} ${edited === 1 ? 'input' : 'inputs'} changed.</strong> Only you see this.</span>` : ''}
    ${button ? `<button type="button" class="rx-btn rx-btn--primary" data-val-edit aria-expanded="${rxDrawerOpen()}">${rxDrawerOpen() ? 'Close inputs' : 'Edit inputs'}</button>` : ''}</div>`;
}
// The button's words after the inputs open or close without a redraw
function valuationEditSync(el) {
  const b = el.querySelector('.rx-val-bar [data-val-edit]');
  if (!b) return;
  b.textContent = rxDrawerOpen() ? 'Close inputs' : 'Edit inputs';
  b.setAttribute('aria-expanded', String(rxDrawerOpen()));
}

// Workings: which table's ADR they use and which rows are open, kept while the tab redraws
const VALUATION_HOW = { basis: 'est', open: {} };

// [label, how, value, bold] rows
function valuationSteps(rows) {
  return `<table class="rx-vsteps"><tbody>${rows.map(([a, how, x, bold]) => `<tr${bold ? ' class="is-sum"' : ''}><th scope="row">${a}</th><td>${how}</td><td>${x}</td></tr>`).join('')}</tbody></table>`;
}

// items: [{ key, title, line, result, body, open (until someone closes it) }]; bases: [[value, label, sub], …], none = no switch
function valuationHowHTML(items, bases, basis) {
  return `<section class="rx-panel rx-val-how"><div class="rx-ph"><h2>Workings</h2>${bases.length > 1 ? `<div class="rx-ph-right"><div class="rx-seg rx-val-basis" role="group" aria-label="ADR the workings use">${bases.map(([b, l, sub]) =>
    `<button type="button" data-how-basis="${b}" aria-pressed="${b === basis}">${l}<small>${sub}</small></button>`).join('')}</div></div>` : ''}</div>
    ${items.map(i => `<details data-how="${i.key}"${(VALUATION_HOW.open[i.key] ?? i.open) ? ' open' : ''}><summary><svg class="rx-chev" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg><strong>${i.title}</strong><span>${i.line}</span><b>${i.result || ''}</b></summary><div class="rx-val-in">${i.body}</div></details>`).join('')}
  </section>`;
}

// Workings and sell-side clicks inside a valuation tab. redraw(): draws the tab again. Bound once per element
function valuationBindParts(el, redraw) {
  el._valRedraw = redraw;
  if (el._valPartsBound) return;
  el._valPartsBound = true;
  el.addEventListener('click', e => {
    const hit = sel => e.target.closest && e.target.closest(sel);
    const b = hit('[data-how-basis]');
    if (b) {
      VALUATION_HOW.basis = b.dataset.howBasis;
      el._valRedraw();
      const again = el.querySelector(`[data-how-basis="${VALUATION_HOW.basis}"]`);
      if (again) again.focus({ preventScroll: true });
      return;
    }
    const old = hit('[data-sell-old]');
    if (old) {
      VALUATION_HOW.sellOld = !VALUATION_HOW.sellOld;
      old.setAttribute('aria-expanded', String(VALUATION_HOW.sellOld));
      old.closest('.rx-sell').classList.toggle('show-old', VALUATION_HOW.sellOld);
    }
  });
  // `toggle` does not bubble: taken on the way down
  el.addEventListener('toggle', e => {
    const k = e.target.dataset && e.target.dataset.how;
    if (k) VALUATION_HOW.open[k] = e.target.open;
  }, true);
}

// Draws a valuation tab. The inputs panel may be docked in the tab ([data-val-dock]) with the cursor
// in it, so once the tab is up only the parts beside the panel are replaced
function valuationPaint(el, html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  const parts = ['[data-val-head]', '[data-val-main]'].map(sel => [el.querySelector(sel), t.content.querySelector(sel)]);
  if (el.querySelector('[data-val-dock]') && parts.every(([a, b]) => a && b)) parts.forEach(([a, b]) => { a.innerHTML = b.innerHTML; });
  else el.innerHTML = html;
}

// ── The exchanges' workings ──

const valuationTrio = a => (a ? a.map(x => fmtNum(x, 0)).join(' / ') : '—');

// The workbook's ADR model block: its rows, with how each is worked out (shown beside the box).
// a: valuationAdrModel's result for the target FY `fy` (2028)
function valuationExcelRows(a, v, fy, shares, sharesNote = '') {
  const y1 = `FY ${String(fy).slice(-2)}`, y0 = `FY ${String(fy - 1).slice(-2)}`;
  return [
    { key: 'adrFY', label: `ADR ${y1}`, block: 0, bold: true, how: 'mean of its four quarters' },
    { key: 'oi', label: 'Other Income', block: 0, how: '₹ Cr, fixed input' },
    { key: 'total', label: 'Total Income', block: 0, how: `ADR × ${fmtNum(v.days, 0)} sessions + other income` },
    { key: 'margin', label: 'PAT Margin', block: 0, how: `PAT ₹${fmtNum(a.pat, 0)} Cr` },
    { key: 'eps', label: 'EPS', block: 0, how: `PAT ÷ ${fmtNum(shares, 2)} Cr shares${sharesNote ? ` ${sharesNote}` : ''}` },
    { key: 'pe', label: 'PE', block: 0, tint: 'green', how: '' },
    { key: 'fwd', label: `Price Target ${y1}`, block: 0, bold: true, boxed: true, how: 'EPS × PE' },
    { key: 'up', label: 'Upside', block: 0, tint: 'peach', how: 'vs CMP, not discounted' },
    { key: 'd1', label: `Discount ${valuationPct(v.d1)}`, block: 1, how: `back to ${y0} end` },
    { key: 'mid', label: `Target Price ${y0}`, block: 1, bold: true, how: '' },
    { key: 'd2', label: `Discount ${valuationPct(v.d2)}`, block: 2, how: 'back to today' },
    { key: 'now', label: 'Target Price Current', block: 2, bold: true, how: 'the ADR model row above' },
  ];
}

// Cell text, [bear, base, bull] per row key: ADR and EPS to 2 decimals, ₹ whole, upside (the
// target FY's end against CMP) whole %
function valuationExcelCells(a, v, cmp) {
  const n0 = x => valuationNum(x) ? fmtNum(x, 0) : '—';
  const each = f => [0, 1, 2].map(f);
  return {
    adrFY: each(() => fmtNum(a.adrFY, 2)),
    oi: each(() => n0(a.oi)),
    total: each(() => n0(a.total)),
    margin: each(() => valuationPct(a.margin)),
    eps: each(() => valuationNum(a.eps) ? fmtNum(a.eps, 2) : '—'),
    pe: each(i => `${fmtNum(a.pe[i], Number.isInteger(a.pe[i]) ? 0 : 1)}×`),
    fwd: each(i => n0(a.fwd[i])),
    up: each(i => a.fwd[i] != null && cmp ? rxSignedPct(a.fwd[i] / cmp - 1, 0) : '—'),
    d1: each(() => `÷ ${valuationFactor(v.d1)}`),
    mid: each(i => n0(a.mid[i])),
    d2: each(() => `÷ ${valuationFactor(v.d2)}`),
    now: each(i => n0(a.now[i])),
  };
}

function valuationExcelTable(rows, cells, cmp, aria) {
  // the box edges a row's cells carry: top of a later block, bottom of a block or of a boxed row
  const edge = i => {
    const r = rows[i], prev = rows[i - 1], next = rows[i + 1];
    return (prev && prev.block !== r.block ? ' rx-xl-t' : '') + (!next || next.block !== r.block || next.boxed || r.boxed ? ' rx-xl-b' : '');
  };
  const heads = ['Bear', 'Base', 'Bull'].map((s, i) => `<th scope="col" class="rx-xl-h rx-xl-${s.toLowerCase()} rx-xl-t${i === 2 ? ' rx-xl-r' : ''}">${s}</th>`).join('');
  const body = rows.map((r, i) => {
    const e = edge(i);
    const cls = [r.tint ? `rx-xl-${r.tint}` : '', r.bold ? 'rx-xl-bold' : ''].filter(Boolean).join(' ');
    const tds = cells[r.key].map((txt, j) => {
      const c = `${e}${j === 2 ? ' rx-xl-r' : ''}`.trim();
      const html = r.key === 'up' && txt !== '—' ? `<span class="${txt[0] === '+' ? 'rx-up' : 'rx-dn'}">${txt}</span>` : txt;
      return `<td${c ? ` class="${c}"` : ''}>${html}</td>`;
    }).join('');
    const gap = e.includes('rx-xl-t') ? '<tr class="rx-xl-gap" aria-hidden="true"><td colspan="5"></td></tr>' : '';
    return `${gap}<tr${cls ? ` class="${cls}"` : ''}><th scope="row" class="rx-xl-lab${e}">${r.label}</th>${tds}<td class="rx-xl-w">${r.how}</td></tr>`;
  }).join('');
  return `<div class="rx-scroll"><table class="rx-table rx-xl rx-xl-adr" aria-label="${escHtml(aria)}">
    <thead><tr><th scope="col" class="rx-xl-lab rx-xl-h rx-xl-sum rx-xl-t">CMP ${rxRupee(cmp)}</th>${heads}<th scope="col" class="rx-xl-w">How</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

// The workings at one table's ADR (basis 'dma' or 'est')
function valuationWorkings(ex, c, v, m, basis) {
  const est = basis === 'est' && !m.estIsDma;
  const t = est ? m.est : m.dma, path = est ? m.pathEst : m.path, a = est ? m.adrModelEst : m.adrModel;
  const name = est ? 'ADR estimate' : '45 DMA', fy1 = valuationFYShort(path.fy), shares = SHARES_OUTSTANDING_CR[ex].value;
  const fit = c.fit, ratio = c.ratio, win = c.win, winNote = valuationWindowNote(win);
  const feeAt = path.path.find(p => p.fee);
  let fee = '';
  if (feeAt) {
    const f = est ? m.fee.est : m.fee.lift, oldN = (c.fwd && c.fwd.oldN) || 0;
    const how = v.fee == null ? 'measured by re-pricing the last sessions from their turnover'
      : est ? `the ${valuationPct(v.fee)} fee step-up, as the estimate was set for ${valuationFYQuarterShort(m.estQ)}, at the old fees`
        : `the ${valuationPct(v.fee)} fee step-up on ${oldN === c.n45 ? 'all' : `${oldN} of`} the last ${c.n45} sessions, the ones at the old fees`;
    fee = ` From ${feeAt.label} the new fees add × ${fmtNum(f, 3)}: ${how}.`;
  }
  const quarters = `<div class="rx-vpath">${path.path.map(p => `<div${p.fy === path.fy ? ' class="is-fy"' : ''}><span>${p.label}</span><strong>${fmtNum(p.adr, 2)}</strong></div>`).join('')}</div>`;
  const adrUsed = ['ADR used', valuationStepped(t) ? `${name} ${fmtNum(t.adr0, 2)}${est ? '' : flagTags(c.flags)} with the ${valuationStepText(t, v)}` : `the ${name}${est ? '' : flagTags(c.flags)}`, fmtNum(t.adr, 2)];
  const today = vals => ['Target today', 'Bear / Base / Bull, not discounted', valuationTrio(vals), true];
  const regBand = () => {
    if (valuationRegBand(fit, v.band) === 'pct') {
      return [['Bear / Bull', `base × ${fmtNum(fit.abMean - fit.abSd, 3)} / × ${fmtNum(fit.abMean + fit.abSd, 3)}: mean ∓ 1 SD of actual ÷ model (A/B) over ${fmtNum(fit.abN, 0)} sessions`, `± ${fmtNum(fit.abSd * 100, 1)} %`],
        ['Standard error', 'for reference; the band above is used', `₹${fmtNum(fit.se, 0)}`]];
    }
    return [['Bear / Bull', 'base ∓ the fit’s standard error', `± ₹${fmtNum(fit.se, 0)}`]];
  };
  const data = ['Data', `${valuationWindowText(win)}${winNote ? `. ${escHtml(winNote)}` : ''}`, ''];
  const reg = fit ? valuationSteps([
    ['Fit', `${escHtml(c.ticker)} = ₹${fmtNum(fit.intercept, 1)} + ${fmtNum(fit.slope, 2)} × ADR`, `R² ${fmtNum(fit.r2, 2)}`], data,
    ...(win.from ? [['Published fit', `the Regression tab’s: from ${rxDate(win.pubStart)}, MA over all revenue; not used here`, `${fmtNum(win.pubN, 0)} sessions`]] : []),
    adrUsed, ...regBand(), today(t.vals.reg)]) : `<p class="rx-foot">No regression: ${escHtml(c.fitWhy)}.</p>`;
  const rat = ratio ? valuationSteps([
    ['Price ÷ 45-session ADR', 'mean and 1 SD, same sessions as the fit', `${fmtNum(ratio.mean, 1)}× ± ${fmtNum(ratio.sd, 1)}`],
    adrUsed, today(t.vals.ratio)]) : `<p class="rx-foot">No ratio: ${escHtml(c.ratioWhy)}.</p>`;
  const base = k => (t.vals[k] ? rxRupee(t.vals[k][1]) : '—');
  return [
    // its own key: open from the start here, the brokers' PAT row ('adr') is not
    { key: 'adr-xl', open: true, title: 'ADR model', result: base('adr'),
      line: valuationNum(a.eps) ? `${fy1} EPS ₹${fmtNum(a.eps, 1)} × P/E ${fmtNum(v.pe1, Number.isInteger(v.pe1) ? 0 : 1)}, discounted to today` : 'needs a share count',
      body: `<p class="rx-foot">ADR path, ₹ Cr a session. Starts at the ${name} as ${path.path[0].label}’s ADR, grows ${valuationPct(v.g)} a quarter (${fmtPct(Math.pow(1 + v.g / 100, 4) - 1)} a year).${fee} Shaded quarters make ${fy1}.</p>${quarters}${valuationExcelTable(valuationExcelRows(a, v, path.fy, shares, sharesChip(ex)), valuationExcelCells(a, v, c.cmp), c.cmp, `ADR model ${fy1} from the ${name}, Bear / Base / Bull`)}` },
    { key: 'reg', title: 'Regression', result: base('reg'), line: fit ? `₹${fmtNum(fit.intercept, 0)} + ${fmtNum(fit.slope, 1)} × ADR ${fmtNum(t.adr, 2)}` : 'no fit', body: reg },
    { key: 'ratio', title: 'Ratio', result: base('ratio'), line: ratio ? `${fmtNum(ratio.mean, 1)} × ADR ${fmtNum(t.adr, 2)}` : 'no price history', body: rat },
  ];
}

// Sell-side targets, newest first; the means of the recent notes and of all
function valuationSellSideHTML(ex, analysts, cmp) {
  const rows = analysts.map(t => ({ ...t, age: daysSinceIso(t.date) })).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const recent = rows.filter(t => t.age != null && t.age <= ANALYST_TARGET_STALE_DAYS), old = rows.filter(t => !recent.includes(t));
  const mean = l => rxRupee(l.reduce((s, t) => s + t.target_price, 0) / l.length);
  const notes = n => `${n} ${n === 1 ? 'note' : 'notes'}`;
  const meta = !rows.length ? '' : `12-month, not discounted. ${recent.length ? `Mean <strong>${mean(recent)}</strong> over the last ${ANALYST_TARGET_STALE_DAYS} days (${notes(recent.length)})${old.length ? `, ${mean(rows)} over all ${rows.length}. Older notes in grey` : ''}.` : `Mean ${mean(rows)}; every note is over ${ANALYST_TARGET_STALE_DAYS} days old.`}`;
  const row = t => {
    const url = safeHttpUrl(t.source_url), who = escHtml(t.broker);
    return `<tr><th scope="row">${url ? `<a class="rx-link" href="${url}" target="_blank" rel="noopener noreferrer">${who}</a>` : who}<small>${escHtml(t.rating || '')}${t.rating ? ', ' : ''}${rxDate(t.date)}</small></th><td><strong>${fmtNum(t.target_price, 0)}</strong></td><td>${valuationUpHTML(t.target_price, cmp)}</td><td>${escHtml(t.rating || '')}</td><td>${rxDate(t.date)}</td><td>${escHtml(t.methodology || '')}</td></tr>`;
  };
  return `<section class="rx-panel rx-sell${VALUATION_HOW.sellOld ? ' show-old' : ''}"><div class="rx-ph"><h2>Sell-side targets</h2><span class="rx-meta">${meta}</span></div>
    ${rows.length ? `<table><thead><tr><th scope="col">Broker</th><th scope="col">Target, ₹</th><th scope="col">vs CMP</th><th scope="col">Rating</th><th scope="col">Date</th><th scope="col">Basis</th></tr></thead><tbody>${recent.map(row).join('')}</tbody>${old.length ? `<tbody class="is-old">${old.map(row).join('')}</tbody>` : ''}</table>
    ${old.length && recent.length ? `<button type="button" class="rx-sell-more" data-sell-old aria-expanded="${!!VALUATION_HOW.sellOld}">${notes(old.length)} over ${ANALYST_TARGET_STALE_DAYS} days old</button>` : ''}`
    : `<p class="rx-foot">No targets on file for ${escHtml(SHARE_EXCHANGE_NAMES[ex])}: add them under exchanges.${ex} in dashboard/data/analyst_targets.json.</p>`}</section>`;
}

function valuationTabHTML(ex, defaults, c0, analysts) {
  const { v, edited } = valuationInputsFor(defaults, readValuationOverrides(), ex, c0.lastDate);
  const c = valuationFitted(c0, v.from);   // regression and ratio on the data from the chosen date
  const m = valuationModel(c, v, SHARES_OUTSTANDING_CR[ex].value);
  const cmp = c.cmp, name = SHARE_EXCHANGE_NAMES[ex];
  const y1 = valuationFYShort(m.path.fy), y0 = valuationFYShort(m.path.fy - 1), qShort = `Q${c.start.q} ${valuationFYShort(c.start.fy)}`;
  const estShort = valuationFYQuarterShort(m.estQ);
  const step = t => (valuationStepped(t) ? ` ${fmtNum(t.adr, 2)} with the ${valuationStepText(t, v)}.` : '');
  const rows = [['reg', 'Regression', v.w0], ['ratio', 'Ratio Analysis', v.w1], ['adr', 'ADR model', v.w2]];
  const panel = (t, title, adr, sub, aria, cls = '') => valuationTriPanel({ title, adr, sub, rows, t, cmp, aria, cls, note: valuationTriNote(t, c) });
  const dmaSub = `Last ${c.n45} sessions.${flagTags(c.flags)}${step(m.dma)}`;
  // An estimate whose quarter is not recorded is taken as the quarter now trading
  const estSub = `${m.estStale ? rxChip(`Set for ${estShort}: update it for ${qShort}`, 'warn') : v.adrQ ? `For ${estShort}.` : `Taken as ${qShort}’s.`}${step(m.est)}`;
  const tris = m.estIsDma
    ? panel(m.dma, '45 DMA', c.adr45, `${dmaSub} No ADR estimate is set, so there is no second table. <button type="button" class="rx-link" data-val-edit>Set one</button>`, '45 DMA triangulation', 'rx-tri--one')
    : panel(m.dma, '45 DMA', c.adr45, dmaSub, '45 DMA triangulation') + panel(m.est, 'ADR estimate', v.adr, estSub, 'ADR estimate triangulation');
  const gap = !m.estIsDma && m.est.avg && m.dma.avg ? Math.round(m.est.avg[1]) - Math.round(m.dma.avg[1]) : null;
  const on = (...k) => k.some(x => edited.includes(x));
  const cells = [
    { label: 'ADR estimate', value: v.adr == null ? 'None' : `₹${fmtNum(v.adr, 2)} Cr`, on: on('adr'),
      sub: v.adr == null ? 'the 45 DMA table only' : `${v.adrQ ? `for ${estShort}, ` : ''}${rxSignedPct(v.adr / c.adr45 - 1, 1)} vs 45 DMA` },
    { label: 'Growth a quarter', value: valuationPct(v.g), sub: `${fmtPct(Math.pow(1 + v.g / 100, 4) - 1)} a year, to Q4 ${y1}`, on: on('g') },
    { label: 'P/E', value: [v.pe0, v.pe1, v.pe2].map(x => fmtNum(x, Number.isInteger(x) ? 0 : 1)).join(' / '), sub: `on ${y1}E EPS`, on: on('pe0', 'pe1', 'pe2') },
    { label: 'PAT margin', value: valuationPct(v.margin), sub: 'on total income', on: on('margin') },
    ...(v.fee != null ? [{ label: 'Fee step-up', value: valuationPct(v.fee), sub: m.fee.changeFrom ? `from ${rxDate(m.fee.changeFrom)}` : 'no fee change on file', on: on('fee') }] : []),
    { label: 'Discount', value: `${valuationPct(v.d1)}, ${valuationPct(v.d2)}`, sub: `to ${y0} end, to today`, on: on('d2') },
    { label: 'Fit from', value: c.win.from ? rxDate(c.win.from) : 'Published fit', sub: c.win.n ? `${fmtNum(c.win.n, 0)} sessions` : escHtml(c.fitWhy || ''), on: on('from') },
  ];
  const basis = m.estIsDma ? 'dma' : VALUATION_HOW.basis;
  const bases = m.estIsDma ? [] : [['dma', '45 DMA', `₹${fmtNum(c.adr45, 2)} Cr`], ['est', 'ADR estimate', `₹${fmtNum(v.adr, 2)} Cr`]];
  return `<div class="rx rx-val">
    <div data-val-head>
      ${valuationSharedNotes(defaults, ex)}
      ${valuationDefaultsNotes(defaults, c)}
      <section class="rx-vstrip" aria-label="Base case at the ADR estimate: BSE, MCX and NSE" data-val-strip></section>
      ${valuationBarHTML({ name, cmp: rxRupee(cmp, 2), when: valuationCmpWhen(c), edited: edited.length })}
    </div>
    <div class="rx-val-layout">
      <div data-val-main>
        <div class="rx-tri-pair">${tris}</div>
        <p class="rx-foot">${gap == null ? '' : `Base case at the ADR estimate vs the 45 DMA: ${gap < 0 ? '−' : '+'}₹${fmtNum(Math.abs(gap), 0)}. `}If a method has no value, its weight is shared by the others.</p>
        ${valuationInputCells(cells)}
        ${valuationHowHTML(valuationWorkings(ex, c, v, m, basis), bases, basis)}
        ${valuationSellSideHTML(ex, analysts, cmp)}
      </div>
      <div data-val-dock></div>
    </div>
  </div>`;
}

let VALUATION_BUILD_SEQ = 0;   // latest Valuation tab build; an older one still loading yields to it

async function buildValuation(ex) {
  const el = document.getElementById(`${ex}ValuationContent`);
  if (!el) return;
  const seq = ++VALUATION_BUILD_SEQ;
  const [loaded, data, analysts] = await Promise.all([
    loadValuationDefaults(), valuationExchange(ex), loadAnalystTargets(ex),
  ]);
  if (seq !== VALUATION_BUILD_SEQ || currentExchange !== ex) return;  // rebuilt or switched away while loading
  let defaults = VALUATION_DEFAULTS_CACHE || loaded;   // a save may have been read meanwhile
  if ((defaults.error || !data.c) && el.querySelector('.rx-drawer')) closeRxDrawer();   // the docked inputs, before the tab is replaced
  if (defaults.error) {
    el.innerHTML = valuationDefaultsMissing(defaults);
    return;
  }
  if (!data.c) {
    el.innerHTML = `<div class="rx">${rxAlert(`<strong>No valuation:</strong> ${escHtml(data.error || 'no data')}.`)}</div>`;
    return;
  }
  // The strip of all three exchanges' targets: the others load from the shared cache
  let others = null;
  const fillStrip = () => {
    const strip = el.querySelector('[data-val-strip]');
    if (!strip) return;
    const list = VALUATION_EXCHANGES.map(e => e === ex ? data : (others && others.find(o => o.ex === e)) || { ex: e, c: null, error: 'loading…' });
    strip.innerHTML = valuationTargetTiles(list, defaults, readValuationOverrides(), ex);
  };
  // Inputs are edited in the drawer (js/18-valuation-inputs.js): each edit re-renders this
  const render = () => {
    const onEdit = el.contains(document.activeElement) && document.activeElement.matches('[data-val-edit]');
    valuationPaint(el, valuationTabHTML(ex, defaults, data.c, analysts));
    if (onEdit) el.querySelector('[data-val-edit]').focus({ preventScroll: true });   // a redraw keeps the keyboard's place
    fillStrip();
  };
  render();
  valuationBindParts(el, render);
  RX_TAB_REFRESH.valuation = render;
  // onChange(d): the drawer moved to newer saved inputs (a colleague's, on a conflict)
  el._valCtx = { ex, defaults, data, dock: el.querySelector('[data-val-dock]'), onOpenClose: () => valuationEditSync(el), onChange: d => { if (d) defaults = d; render(); } };
  if (!el._valEditBound) {
    el._valEditBound = true;
    el.addEventListener('click', e => {
      if (!(e.target.closest && e.target.closest('[data-val-edit]') && el._valCtx)) return;
      if (rxDrawerOpen()) closeRxDrawer(); else openValuationDrawer(el._valCtx);
    });
  }
  const rest = VALUATION_EXCHANGES.filter(e => e !== ex);
  await ensureFreshMarketData(rest.filter(e => !valuationOnShow(e)));
  const got = await Promise.all(rest.map(valuationExchange));
  if (seq !== VALUATION_BUILD_SEQ || currentExchange !== ex) return;
  others = got;
  fillStrip();
}
