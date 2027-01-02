// dashboard/js/34-brokers-valuation.js — Brokers → Valuation Model (Angel One, Groww; Motilal Oswal's P/B), laid
// out as the exchanges' Valuation Model tab (js/14-valuation.js, js/18-valuation-inputs.js; AB, 10 Dec 2026):
// a strip of each broker's base-case target (Motilal Oswal: its P/B), a bar with the CMP and an "Edit inputs" button
// that opens the inputs beside the tables, then two triangulations side by side, one at the latest 45-day ADR and one at the reader's ADR estimate
// (by default the current quarter's average so far, the ADR the engine publishes), the inputs in use and the
// Workings under them, and the consolidated P/E bands last. The parts are valuation*HTML in js/14-valuation.js. Three methods, Bear / Base / Bull, weighted:
//   Regression  price = intercept + slope × 45-day ADR (plain least squares) at the table's ADR; Base = that
//               fitted price + k × the fit's standard error of estimate, Bear / Bull = Base ∓ j × it
//   Ratio       price ÷ 45-day ADR: Base = (mean + k × SD) × the table's ADR, Bear / Bull = Base ∓ j × SD × ADR
//   ADR         the PAT model's target price today (PAT Predictor tab): FY 2029's when the run values FY 2029, else
//               FY 2028's; recomputed at the PAT Predictor's inputs where they differ from the published (brkPatState)
// k (Base: −2, −1.5 … +2 SD) and j (Bear / Bull: ± 0.5, 1, 1.5 or 2 SD) are the SD levels, set per method in the
// drawer as on the wealth dashboard's Target price; mean, ± 1 SD is the default. The regression and the ratio are
// fitted on this page from the engine's published daily closes and 45-day ADR (sb_valuation_lines 'series'), from
// the drawer's "Regression data from" date (blank: every published day, the engine's own 'all' fit, which the page
// fit must reproduce: brkValFitCheck, on load). The defaults are the run's: the published weights
// and ADR, no date, mean ± 1 SD; over them the inputs saved for everyone with the PIN (js/36-brokers-inputs.js), then
// this browser's edits, per broker (BRK_VAL_STORAGE_KEY).

const BRK_VAL_METHODS = [['regression', 'Regression'], ['ratio', 'Ratio analysis'], ['adr', 'ADR (PAT model)']];
const BRK_VAL_SCEN = [['bear', 'Bear'], ['base', 'Base'], ['bull', 'Bull']];
// The P/E charts' Timeline (each chart has its own; 'all' = the whole series) and the P/B periods. The engine
// publishes every window the data cover.
const BRK_VAL_WINDOWS = [['all', 'All'], ['3m', '3M'], ['6m', '6M'], ['1y', '1Y'], ['2y', '2Y'], ['3y', '3Y'], ['apr25', 'Since Apr 2025']];
BRK.valView = { chart: {} };
// SD levels (the wealth dashboard's Target price settings): Base, SD from the mean; Bear / Bull, SD either side of Base
const BRK_VAL_SD_BASE = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2];
const BRK_VAL_SD_BAND = [0.5, 1, 1.5, 2];
// The inputs the drawer edits, in the order of the exchanges' (w0 / w1 / w2 = Regression / Ratio / ADR weights, %)
const BRK_VAL_EDITABLE = ['adr', 'w0', 'w1', 'w2', 'regBase', 'regBand', 'ratBase', 'ratBand', 'from'];
// The PAT Predictor's (js/33-brokers-pat.js), saved in one set with them: QoQ growth of broking and MTF ADR, and
// FY29's own, %; P/E; the discounts from the next FY to this one and to today, %
const BRK_PAT_INPUTS = ['g', 'gm', 'g29', 'gm29', 'pe0', 'pe1', 'pe2', 'disc', 'today'];
const BRK_INPUTS = [...BRK_VAL_EDITABLE, ...BRK_PAT_INPUTS];
const BRK_VAL_INPUT_LABELS = {
  adr: 'ADR estimate', w0: 'Regression weight', w1: 'Ratio weight', w2: 'ADR (PAT model) weight',
  regBase: 'Regression Base SD', regBand: 'Regression Bear / Bull SD', ratBase: 'Ratio Base SD', ratBand: 'Ratio Bear / Bull SD',
  from: 'Regression data from',
};
const BRK_VAL_STORAGE_KEY = 'brk_valuation_inputs_v1';
// The inputs that act on the page's own fit: off while it does not reproduce the engine's (brkValContext)
const BRK_VAL_FIT_KEYS = ['regBase', 'regBand', 'ratBase', 'ratBand', 'from'];
// The brokers with a valuation, in the strip's order (Motilal Oswal: price to book only)
const BRK_VAL_BROKERS = BRK_VIEWS.filter(v => v.pat || v.val).map(v => ({ id: v.broker, label: v.label }));

// The latest 45-day ADR in the published series: { date, dma } (null without one)
function brkValLatestDma(days) {
  for (let i = days.length - 1; i >= 0; i--) if (days[i].dma != null) return { date: days[i].date, dma: days[i].dma };
  return null;
}

// The Indian FY quarter of a date as the page labels it, '2026-11-13' → 'Q3 FY27' (Apr–Jun is Q1); '' for no date.
// The quarter of the published ADR (adr_now, the quarter's average so far) is the run's as-of date's.
function brkValQuarter(iso) {
  const m = /^(\d{4})-(\d{2})-\d{2}/.exec(iso || '');
  if (!m) return '';
  const y = +m[1], mo = +m[2];
  return `Q${Math.floor(((mo + 8) % 12) / 3) + 1} FY${String((mo >= 4 ? y + 1 : y) % 100).padStart(2, '0')}`;
}

// The same quarter in full, as an ADR estimate is stored with it: 'Q3 FY 2027'
const brkValQuarterFull = iso => brkValQuarter(iso).replace(/FY(\d\d)$/, 'FY 20$1');

// "+1.5 SD", "Mean", "−0.5 SD" (Base); "± 1 SD" (Bear / Bull)
const brkValSdBase = k => (k === 0 ? 'Mean' : `${k > 0 ? '+' : '−'}${fmtNum(Math.abs(k), Number.isInteger(k) ? 0 : 1)} SD`);
const brkValSdBand = j => `± ${fmtNum(j, Number.isInteger(j) ? 0 : 1)} SD`;
// Bear / Base / Bull as SD from the mean, the wealth dashboard's "−1 SD / Mean / +1 SD": (0, 1) → "−1 / Mean / +1 SD"
function brkValSdTrio(k, j) {
  const f = x => (Math.abs(x) < 1e-9 ? 'Mean' : `${x > 0 ? '+' : '−'}${fmtNum(Math.abs(x), Number.isInteger(x) ? 0 : 1)}`);
  return `${f(k - j)} / ${f(k)} / ${f(k + j)} SD`;
}

// The regression and ratio on the published days from `from` (ISO; null = every day, the engine's 'all' fit):
// every day with a 45-day ADR and a close. Plain least squares of close on 45-day ADR (computeOLS), its standard
// error of estimate √(Σ residual² ÷ (n − 2)), and the mean and population SD of close ÷ 45-day ADR, as the
// engine's valuation.regression / valuation.ratio. null below 3 days.
function brkValFit(days, from) {
  const D = days.filter(d => d.dma > 0 && d.price > 0 && (!from || d.date >= from));
  if (D.length < 3) return null;
  const X = D.map(d => d.dma), Y = D.map(d => d.price);
  const ols = computeOLS(X, Y);
  const se = Math.sqrt(D.reduce((s, d) => s + (d.price - (ols.intercept + ols.slope * d.dma)) ** 2, 0) / (D.length - 2));
  const R = D.map(d => d.price / d.dma);
  const mean = R.reduce((a, x) => a + x, 0) / R.length;
  const sd = Math.sqrt(R.reduce((a, x) => a + (x - mean) ** 2, 0) / R.length);
  return { slope: ols.slope, intercept: ols.intercept, r2: ols.r2, se, n: D.length, mean, sd, first: D[0].date, last: D[D.length - 1].date };
}

// Whether the page's fit over every day reproduces the engine's published 'all' fit (inputs: the window's
// published input rows): the names that differ ([] = it does). Checked on load and said in an alert if not. The
// standard error is checked when the run publishes it (runs from 10 Dec 2026).
function brkValFitCheck(fit, inputs) {
  const pub = { slope: 'slope', intercept: 'intercept', mean: 'ratio_mean', sd: 'ratio_sd', n: 'fit_days' }, off = [];
  if (inputs?.se?.value != null) pub.se = 'se';
  Object.entries(pub).forEach(([k, line]) => {
    const p = inputs?.[line]?.value;
    if (!fit || p == null || !(Math.abs(fit[k] - p) <= 1e-6 * Math.max(1, Math.abs(p)))) off.push(line);
  });
  return off;
}

// The engine's own published 'all' fit, in place of the page's when they differ (brkValFitCheck; JB's review of
// #175, 10 Dec 2026): { engine: true, slope, intercept, mean, sd, n, r2, se, band }, with which brkValRegression and
// brkValRatio give the engine's published lines at any ADR. Its regression Bear / Bull are Base ∓ the published
// standard error (runs from 10 Dec 2026), or on older runs the slope term ∓ the published band. null if the run
// lacks any of them (then no Regression and no Ratio).
function brkValEngineFit(inputs, common) {
  const g = k => inputs?.[k]?.value;
  const se = valuationNum(g('se')) ? g('se') : null;
  const band = se == null ? (common?.band?.value ?? g('band') ?? null) : null;
  const f = { engine: true, slope: g('slope'), intercept: g('intercept'), mean: g('ratio_mean'), sd: g('ratio_sd'), n: g('fit_days'), r2: g('r2') ?? null, se, band };
  return ['slope', 'intercept', 'mean', 'sd'].every(k => valuationNum(f[k])) && (se != null || valuationNum(band)) ? f : null;
}

// Regression at an ADR, [bear, base, bull]: Base = intercept + slope × ADR + k × SE, Bear / Bull = Base ∓ j × SE.
// On the engine's fit (brkValEngineFit), the engine's lines: Base ∓ its standard error, or on runs before 10 Dec
// 2026 slope × ADR × (1 ∓ band) + intercept.
function brkValRegression(fit, adr, k = 0, j = 1) {
  if (!fit || !(adr > 0)) return null;
  if (fit.engine && fit.se == null) return [1 - fit.band, 1, 1 + fit.band].map(x => fit.intercept + fit.slope * adr * x);
  if (fit.engine) { k = 0; j = 1; }   // the engine's: Base ∓ 1 SE
  const base = fit.intercept + fit.slope * adr + k * fit.se;
  return [base - j * fit.se, base, base + j * fit.se];
}

// Ratio at an ADR, [bear, base, bull]: (mean + k × SD ∓ j × SD) × ADR
function brkValRatio(fit, adr, k = 0, j = 1) {
  if (!fit || !(adr > 0)) return null;
  if (fit.engine) { k = 0; j = 1; }   // the engine's: mean ∓ 1 SD
  const m = fit.mean + k * fit.sd;
  return [m - j * fit.sd, m, m + j * fit.sd].map(x => x * adr);
}

// ── Inputs: defaults from the run, this browser's edits over them (as js/14-valuation.js does for the exchanges) ──

// The defaults for one broker's run: the published ADR (the current quarter's average so far) as the estimate, the
// published weights in %, no data-from date, mean ± 1 SD for both methods. null without the published weights.
function brkValDefaults(X) {
  const w = BRK_VAL_METHODS.map(([m]) => X.weight[m]?.value);
  if (w.some(x => x == null)) return null;
  const adr = X.common.adr_now?.value ?? X.inputs.all?.adr_now?.value ?? null;
  return { adr: adr > 0 ? adr : null, w0: +(w[0] * 100).toFixed(6), w1: +(w[1] * 100).toFixed(6), w2: +(w[2] * 100).toFixed(6),
    regBase: 0, regBand: 1, ratBase: 0, ratBand: 1, from: null };
}

// This browser's edits, { GROWW: { w0: 30, regBase: 0.5 }, … }: only the keys set over the defaults
function brkValReadOverrides() {
  try {
    const o = JSON.parse(localStorage.getItem(BRK_VAL_STORAGE_KEY) || 'null');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (e) { return {}; }   // storage blocked or unreadable: no edits
}

function brkValWriteOverrides(o) {
  setValuationBase(valuationBaseAfter(readValuationBase(BRK_INPUTS_BASE_KEY), brkValReadOverrides(), o, VALUATION_SHARED), BRK_INPUTS_BASE_KEY);   // which save each broker's edits sit on
  try { localStorage.setItem(BRK_VAL_STORAGE_KEY, JSON.stringify(o)); } catch (e) { /* storage blocked: not remembered */ }
}

// A usable value for an input: a blank (null) or positive ADR estimate, a weight of zero or more, an SD level from
// the lists, a blank (null) data-from date or a real YYYY-MM-DD date within [first, last] of the published days; of
// the PAT Predictor's, a P/E above zero, a growth or discount above −100 %. api/valuation-inputs.js has the same rules
function brkValInputOk(k, x, bounds = {}) {
  if (k === 'adr') return x === null || (valuationNum(x) && x > 0);
  if (k === 'from') return x === null || (valuationIsoDate(x) && !(bounds.last && x > bounds.last) && !(bounds.first && x < bounds.first));
  if (k === 'regBase' || k === 'ratBase') return BRK_VAL_SD_BASE.includes(x);
  if (k === 'regBand' || k === 'ratBand') return BRK_VAL_SD_BAND.includes(x);
  if (/^pe\d$/.test(k)) return valuationNum(x) && x > 0;
  if (BRK_PAT_INPUTS.includes(k)) return valuationNum(x) && x > -100;
  return valuationNum(x) && x >= 0;
}

// The same input in a and b; an ADR estimate with its quarter (adrQ). One missing from either differs
const brkSameAt = (k, a, b) => a[k] !== undefined && b[k] !== undefined && (k === 'adr' ? valuationSameEstimate(a.adr, a.adrQ, b.adr, b.adrQ) : valuationSameInput(a[k], b[k]));

// One run's defaults for every input, by key, from its valuation rows (X, brkValIndex) and its PAT model (pst,
// brkPatState), each or both; the ADR estimate is for the run's quarter
function brkPublished(X, runAsOf, pst) {
  const d = (X && brkValDefaults(X)) || {};
  return { ...d, ...(d.adr != null ? { adrQ: brkValQuarterFull(runAsOf) } : {}), ...((pst && pst.D) || {}) };
}
// The run's defaults with the inputs saved for everyone over them (brkSavedRow's use)
function brkOverPublished(published, use) {
  return { ...published, ...use, ...('adr' in use ? { adrQ: use.adrQ || null } : {}) };
}

// The inputs in use for one broker: { v: the defaults (the run's, with the saved inputs over them) with this
// browser's edits on top, edited: the keys that differ from the defaults }. Unusable edits are ignored, and edits of
// an input the defaults lack (its rows did not load).
function brkValInputsFor(defaults, overrides, broker, bounds) {
  const o = (overrides && overrides[broker]) || {};
  const v = { ...defaults }, edited = [];
  BRK_INPUTS.forEach(k => {
    if (!(k in o) || !(k in defaults)) return;
    const x = o[k];
    if (!brkValInputOk(k, x, bounds)) return;
    if (brkSameAt(k, o, defaults)) return;
    v[k] = x;
    edited.push(k);
  });
  if (edited.includes('adr')) v.adrQ = (v.adr !== null && o.adrQ) || null;
  return { v, edited };
}

// Overrides with one broker's input set to `value`; a value equal to the default removes the edit. q: for an ADR
// estimate, the quarter it is for ("Q3 FY 2027")
function brkValSetOverride(overrides, defaults, broker, key, value, q) {
  const o = { ...(overrides[broker] || {}), [key]: value }, out = { ...overrides, [broker]: o };
  if (key === 'adr') { if (value !== null && q) o.adrQ = q; else delete o.adrQ; }
  if (brkSameAt(key, o, defaults)) { delete o[key]; if (key === 'adr') delete o.adrQ; }
  if (!Object.keys(out[broker]).length) delete out[broker];
  return out;
}

// ── The model ──

// Both triangulations for one broker. ctx: { fit (brkValFit at v.from), adr45 (latest 45-day ADR), adrLeg
// ([bear, base, bull], the PAT model's targets today, or null) }; v: the inputs. Each table: { adr, vals: { reg,
// ratio, adr } as [bear, base, bull] or null, avg, used, dropped, wUsed, wTotal } (valuationTriangulate: Σ weight ×
// value ÷ Σ weight over the methods with a value). Without an ADR estimate both tables are the 45 DMA one.
function brkValModel(ctx, v) {
  const tri = adr => {
    const vals = { reg: brkValRegression(ctx.fit, adr, v.regBase, v.regBand), ratio: brkValRatio(ctx.fit, adr, v.ratBase, v.ratBand), adr: ctx.adrLeg };
    return { adr, vals, ...valuationTriangulate(vals, [v.w0, v.w1, v.w2]) };
  };
  const estIsDma = v.adr == null;
  return { dma: tri(ctx.adr45), est: tri(estIsDma ? ctx.adr45 : v.adr), estIsDma };
}

// Everything one broker's valuation reads from its published rows (X: brkValIndex) and this browser's inputs:
// { defaults, v, edited, held (edits switched off with the page's fit), bounds, fit, fitAll, fitOff, dmaNow, adr0, adrQ, close, closeOn, adrLeg, adrFy, patOn, patWhose, patDesc, m }.
// pst: the broker's PAT model (brkPatState), or null when none of its inputs is changed; saved: the inputs saved for
// everyone (brkSavedRow's use), over the run's. defaults: both, what everyone sees; adr0: the run's own ADR.
function brkValContext(X, runAsOf, overrides, broker, pst, saved = {}) {
  const published = brkValDefaults(X), defaults = published && brkOverPublished(brkPublished(X, runAsOf, pst), saved);
  const days = X.days.filter(d => d.dma > 0 && d.price > 0);
  const bounds = { first: days.length ? days[0].date : null, last: days.length ? days[days.length - 1].date : null };
  const S = X.sum.all || {};
  const leg = BRK_VAL_SCEN.map(([s]) => S.adr?.[s]?.value);
  const inUse = defaults && brkValInputsFor(defaults, overrides, broker, bounds);
  const pat = pst && pst.D && inUse && leg.every(x => x != null) ? pst.live(inUse.v) : null, patOn = !!pat;
  const adrLeg = patOn ? BRK_VAL_SCEN.map(([s]) => pat.targets[s]) : leg.every(x => x != null) ? leg : null;
  // the PAT year the ADR leg values: the published rule names it (FY 2029 from 8 Dec 2026), else FY 2028
  const adrFy = (patOn && pat.fy) || (/(FY \d{4}) target/.exec(S.adr?.base?.rule || '') || [])[1] || 'FY 2028';
  const close = X.common.close?.value ?? null, closeOn = (/close on (\d{4}-\d{2}-\d{2})/.exec(X.common.close?.rule || '') || [])[1] || null;
  const fitAll = brkValFit(X.days, null);
  const out = { defaults, bounds, fitAll, fitOff: brkValFitCheck(fitAll, X.inputs.all), dmaNow: brkValLatestDma(X.days),
    adr0: published ? published.adr : null, adrQ: brkValQuarter(runAsOf), qFull: brkValQuarterFull(runAsOf), close, closeOn, adrLeg, adrFy, patOn,
    // whose PAT inputs they are, and what
    patWhose: patOn && (inUse.edited.some(k => BRK_PAT_INPUTS.includes(k)) ? 'you edited' : 'saved for everyone'), patDesc: patOn ? pat.desc : '', S };
  if (!defaults) return { ...out, v: null, edited: [], held: [], fit: null, m: null };
  let { v, edited } = inUse, held = [], fit;
  // The page's fit does not reproduce the engine's: Regression and Ratio are the engine's own lines, and the
  // inputs that act on the page's fit (SD levels, data-from date) are off, their saved edits kept for later
  const fitLocked = out.fitOff.length > 0;
  if (fitLocked) {
    v = { ...v, regBase: 0, regBand: 1, ratBase: 0, ratBand: 1, from: null };
    held = edited.filter(k => BRK_VAL_FIT_KEYS.includes(k));
    edited = edited.filter(k => !held.includes(k));
    fit = brkValEngineFit(X.inputs.all, X.common);
  } else fit = v.from ? brkValFit(X.days, v.from) : fitAll;
  const m = out.dmaNow ? brkValModel({ fit, adr45: out.dmaNow.dma, adrLeg }, v) : null;
  return { ...out, v, edited, held, fit, fitLocked, m };
}

// An ADR typed as the published one is shown (2 decimals) is the published one: kept to the paisa it would be an
// estimate of its own, and a saved one could never go back to following the runs
const brkValAdrTyped = (x, published) => (x !== null && published != null && Math.abs(x - Math.round(published * 100) / 100) < 1e-9 ? published : x);

function brkValIndex(rows) {
  const sum = {}, inputs = {}, common = {}, weight = {}, series = {}, pe = [], bands = {}, pbDays = {}, pbBands = {}, pbBook = {};
  rows.forEach(r => {
    if (r.section === 'pb') { (pbDays[r.period_key] = pbDays[r.period_key] || { date: r.period_key })[r.line] = r.value; if (r.line === 'pb') pbDays[r.period_key].rule = r.rule; return; }
    if (r.section === 'pb_bands') { (pbBands[r.period_key] = pbBands[r.period_key] || {})[r.line] = r; return; }
    if (r.section === 'pb_book') { (pbBook[r.period_key] = pbBook[r.period_key] || { quarter: r.period_key })[r.line] = r; return; }
    if (r.section === 'weights') weight[r.period_key] = r;
    else if (r.section === 'summary') ((sum[r.period_key] = sum[r.period_key] || {})[r.line] = sum[r.period_key][r.line] || {})[r.scenario] = r;
    else if (r.section === 'inputs') (inputs[r.period_key] = inputs[r.period_key] || {})[r.line] = r;
    else if (r.section === 'common') common[r.line] = r;
    else if (r.section === 'series') (series[r.period_key] = series[r.period_key] || { date: r.period_key })[r.line] = r.value;
    else if (r.section === 'pe') pe.push({ date: r.period_key, pe: r.value, rule: r.rule });
    else if (r.section === 'pe_bands') (bands[r.period_key] = bands[r.period_key] || {})[r.line] = r;
  });
  const days = Object.values(series).sort((a, b) => (a.date < b.date ? -1 : 1));
  pe.sort((a, b) => (a.date < b.date ? -1 : 1));
  const pb = Object.values(pbDays).filter(r => r.pb != null).sort((a, b) => (a.date < b.date ? -1 : 1));
  const book = Object.values(pbBook).sort((a, b) => quarterSortKey(a.quarter) - quarterSortKey(b.quarter));
  return { sum, inputs, common, weight, days, pe, bands, pb, pbBands, book };
}

// a time axis of dates: month ticks, no grid
function brkValXTicks(dates) {
  return { grid: { display: false }, afterBuildTicks: brkMonthTicks(dates, 6), ticks: { maxTicksLimit: 6, maxRotation: 0, autoSkip: true } };
}

// mean ± 1 / 2 SD bands, drawn from a published mean and SD; returns the legend's HTML
function brkValBandChart(key, canvasId, dates, values, m, sd, fmt, tipLabel, { legendDigits = 1, tickDigits = 0 } = {}) {
  const xTicks = brkValXTicks;
  const flat = x => dates.map(() => x);
  const band = (lbl, x, fill, bg) => ({ label: lbl, data: flat(x), borderWidth: 0, pointRadius: 0, fill, backgroundColor: bg, tension: 0 });
  rxChart(key, canvasId, 260, {
    type: 'line',
    data: { labels: dates.map(fmtChartDate), datasets: [
      band('+2 SD', m + 2 * sd, { target: 4 }, 'rgba(43, 92, 200, 0.07)'),
      band('+1 SD', m + sd, { target: 3 }, 'rgba(43, 92, 200, 0.12)'),
      { label: 'Mean', data: flat(m), borderColor: RX.muted, borderWidth: 1, borderDash: [4, 3], pointRadius: 0, fill: false },
      band('−1 SD', m - sd, false, 'transparent'),
      band('−2 SD', m - 2 * sd, false, 'transparent'),
      { label: tipLabel, data: values, borderColor: RX.ink, borderWidth: 1.75, pointRadius: 0, tension: 0, fill: false },
    ] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { filter: i => i.datasetIndex === 5, callbacks: {
        title: items => rxDate(dates[items[0].dataIndex]),
        label: c => { const z = (c.raw - m) / sd; return ` ${tipLabel} ${fmt(c.raw)} (${z >= 0 ? '+' : '−'}${Math.abs(z).toFixed(1)} SD)`; } } } },
      scales: { x: xTicks(dates), y: { ticks: { callback: x => fmtNum(x, tickDigits) } } },
    },
  });
  const d = legendDigits;
  return rxLegend([
    { label: tipLabel, color: RX.ink, kind: 'line' },
    { label: `± 1 SD (${fmtNum(m - sd, d)}–${fmtNum(m + sd, d)})`, color: 'rgba(43, 92, 200, 0.19)' },
    { label: `± 2 SD (${fmtNum(m - 2 * sd, d)}–${fmtNum(m + 2 * sd, d)})`, color: 'rgba(43, 92, 200, 0.07)', style: 'box-shadow:inset 0 0 0 1px #DCE5F7' },
    { label: `Mean ${fmtNum(m, d)}`, color: RX.muted, kind: 'dash' }]);
}

// ── Consolidated P/B (Motilal Oswal; AB, 19 Nov 2026) ──
// close ÷ book value per share, the book value of the quarter in force (consolidated net worth ÷ shares, from the
// day ACE Equity switches to it: AB matched ACE), with mean ± 1 / 2 SD bands (sample SD) over
// the period picked on the chart's toggle. The engine publishes the daily P/B ('pb'), each period's band
// ('pb_bands': pb_mean, pb_sd, pb_current) and each quarter's book ('pb_book'); the page only draws them.
const BRK_PB_WINDOWS = BRK_VAL_WINDOWS.filter(([k]) => k !== 'all');
const BRK_PB_DEFAULT = '3y';

// The period to show: the one picked (if published), else 3Y, else the longest published
function brkValPbWin(pick, bands) {
  if (bands[pick]) return pick;
  if (bands[BRK_PB_DEFAULT]) return BRK_PB_DEFAULT;
  const ok = BRK_PB_WINDOWS.map(([k]) => k).filter(k => bands[k]);
  return ok.length ? ok[ok.length - 1] : null;
}

// A chart's period buttons: the published windows only. win: the one shown
function brkValPeriods(name, keys, win, aria) {
  return rxSeg(name, keys.map(k => [k, k === 'all' ? 'Since listing' : BRK_VAL_WINDOWS.find(w => w[0] === k)[1]]), win, aria);
}

// Figures in words: a z-score, and a period's name
const brkValZ = z => `${z >= 0 ? '+' : '−'}${fmtNum(Math.abs(z), 2)} SD`;
const BRK_PERIOD_NAMES = { '3m': '3 months', '6m': '6 months', '1y': '1 year', '2y': '2 years', '3y': '3 years', apr25: 'Since Apr 2025' };

// The P/B page: now against its mean, every period on one scale (a period's button charts it below), the chart, then
// the quarters' book values and the method, folded
function brkValPbHtml(X, k, canvasId) {
  const last = X.pb[X.pb.length - 1], now = last.pb, close = now * last.bvps;
  const keys = BRK_PB_WINDOWS.map(([w]) => w).filter(w => X.pbBands[w]);
  const B = w => ({ m: X.pbBands[w].pb_mean.value, sd: X.pbBands[w].pb_sd.value });
  const head = B(k), quarter = last.rule && /\((Q\d FY \d{4}):/.exec(last.rule);
  // one scale for every period: the widest ± 2 SD and now, rounded out
  const lo = Math.floor(Math.min(now, ...keys.map(w => B(w).m - 2 * B(w).sd)) * 5) / 5, hi = Math.ceil(Math.max(now, ...keys.map(w => B(w).m + 2 * B(w).sd)) * 5) / 5;
  const x = v => ((v - lo) / (hi - lo) * 100).toFixed(2), wd = v => (v / (hi - lo) * 100).toFixed(2);
  const ticks = [1, 2, 3, 4].map(n => lo + (hi - lo) * n / 5);
  const rows = keys.map(w => {
    const { m, sd } = B(w);
    return `<tr><th scope="row"><button type="button" class="rx-link" data-pb-pick="${w}">${BRK_PERIOD_NAMES[w]}</button></th>
      <td class="brk-pbr"><div><i class="now" style="left:${x(now)}%"></i><i class="sd2" style="left:${x(m - 2 * sd)}%;width:${wd(4 * sd)}%"></i><i class="sd1" style="left:${x(m - sd)}%;width:${wd(2 * sd)}%"></i><i class="mean" style="left:${x(m)}%"></i></div></td>
      <td>${fmtNum(m, 2)}×</td><td>${fmtNum(m - sd, 2)} to ${fmtNum(m + sd, 2)}×</td><td><strong>${brkValZ((now - m) / sd)}</strong></td></tr>`;
  }).join('');
  const fmtQ = (r, d) => (r ? fmtNum(r.value, d) : '—');
  const book = X.book.map(b => `<tr><td class="rx-l">${escHtml(b.quarter)}</td><td>${escHtml(fmtLongDate((/in force from (\d{4}-\d{2}-\d{2})/.exec(b.net_worth?.rule || '') || [])[1] || ''))}</td>
    <td>${fmtQ(b.net_worth, 1)}</td><td>${fmtQ(b.shares, 4)}</td><td>${fmtQ(b.bvps, 2)}</td></tr>`).join('');
  const big = (l, v, sub, cls = '') => `<div${cls ? ` class="${cls}"` : ''}><span class="rx-lbl">${l}</span><strong>${v}</strong><small>${sub}</small></div>`;
  return `<section class="rx-panel brk-pb">
      <div class="brk-pb-now">${big('Price to book, consolidated', `${fmtNum(now, 2)}×`, `close ${rxRupee(close, 2)} on ${escHtml(fmtLongDate(last.date))} ÷ book ${rxRupee(last.bvps, 2)}`, 'is-main')}
        ${big(`vs the mean, ${escHtml(BRK_PERIOD_NAMES[k])}`, brkValZ((now - head.m) / head.sd), `mean ${fmtNum(head.m, 2)}×`)}
        ${big('Book value a share', rxRupee(last.bvps, 2), quarter ? `${escHtml(quarter[1])}, consolidated` : 'consolidated')}</div>
      <div class="rx-scroll"><table class="brk-pb-t" aria-label="P/B against each period">
        <thead><tr><th scope="col">Period</th><th scope="col" class="brk-pbr"><div><b style="left:${x(now)}%">Now ${fmtNum(now, 2)}×</b>${ticks.map(v => `<span style="left:${x(v)}%">${fmtNum(v, 1)}</span>`).join('')}</div></th><th scope="col">Mean</th><th scope="col">± 1 SD</th><th scope="col">Now vs mean</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <p class="rx-foot">Dark bar: ± 1 SD. Light bar: ± 2 SD. Pick a period to chart it below.</p>
    </section>
    <section class="rx-panel" data-val-chart="pb"><div class="rx-ph"><h2>P/B over time</h2><span class="rx-vread" data-read></span><div class="rx-ph-right">${brkValPeriods('brkValPb', keys, k, 'P/B period')}</div></div>
      <div class="rx-pb">${rxCanvas(canvasId)}<div data-brk-leg="pb"></div></div></section>
    ${valuationHowHTML([
    { key: 'pbBook', title: 'Book value', line: 'net worth, shares and where each quarter comes from', result: 'by quarter',
      body: `<div class="rx-scroll"><table class="rx-table">
      <thead><tr><th scope="col" class="rx-l">Quarter</th><th scope="col">In force from</th><th scope="col">Net worth, ₹ Cr</th><th scope="col">Shares, Cr</th><th scope="col">BVPS, ₹</th></tr></thead>
      <tbody>${book}</tbody></table></div>
      <p class="rx-foot">Net worth and share counts are reviewed rows of <code>sb_disclosure_facts</code> (metrics <code>net_worth</code>, <code>shares_period_end_cr</code>), each with its filing; the day each comes in is the <code>val_pb_dates</code> row of <code>sb_assumptions</code>, in the brokers-dashboard project.</p>` },
    { key: 'pbHow', title: 'Method', line: 'how P/B is built, and how it compares with ACE', result: 'vs ACE Equity',
      body: `<p class="rx-foot">P/B is the close divided by consolidated net worth a share, on today's bonus-adjusted basis, as the closes are. Each quarter's book is in force from the day ACE Equity switches to it (the quarter end, or the first trading day after it), so the two agree within about 0.2 % (ACE also moves its share count inside a quarter). The mean and the ± 1 and 2 SD bands (sample SD) are over the period picked.</p>` },
  ], [], '')}`;
}

// The line beside a band chart's title
const brkValRead = (now, m, sd, d) => `${now == null ? '' : `<strong>${fmtNum(now, d)}×</strong> now `}<span>mean ${fmtNum(m, d)}×</span> <span>± 1 SD ${fmtNum(m - sd, d)} to ${fmtNum(m + sd, d)}×</span>${now == null ? '' : ` <b>${brkValZ((now - m) / sd)}</b>`}`;

// Draw the P/B chart for period k and its readout
function brkValPbDraw(root, X, k, chartKey, canvasId) {
  const b = X.pbBands[k], from = brkValSince(b.pb_mean), P = X.pb.filter(r => r.date >= from);
  const m = b.pb_mean.value, sd = b.pb_sd.value;
  root.querySelector('[data-val-chart="pb"] [data-read]').innerHTML = brkValRead(b.pb_current.value, m, sd, 2);
  root.querySelector('[data-brk-leg="pb"]').innerHTML = brkValBandChart(chartKey, canvasId, P.map(r => r.date), P.map(r => r.pb), m, sd, v => fmtNum(v, 2) + '×', 'Consolidated P/B', { legendDigits: 2, tickDigits: 1 });
}

// The P/B page, wired: draws the period in BRK.valView.pb (3Y by default) and redraws on a period's button
function brkValPbWire(root, X, st) {
  const view = BRK_BROKER.view, canvasId = `brk-${view}-val-pb`, chartKey = `brk-${view}-val-pb`;
  const draw = w => { st.pb = w; brkValPbDraw(root, X, w, chartKey, canvasId); };
  brkValPbDraw(root, X, brkValPbWin(st.pb, X.pbBands), chartKey, canvasId);
  rxOnSeg(root, 'brkValPb', draw);
  root.querySelectorAll('[data-pb-pick]').forEach(b => b.addEventListener('click', () => {
    root.querySelector(`[data-rx-seg="brkValPb"] [data-value="${b.dataset.pbPick}"]`).click();
    root.querySelector('[data-val-chart="pb"]').scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }));
}

// The window's first date, from its fit or P/E-band rule ("2026-08-06 to …")
function brkValSince(r) { return (/^(\d{4}-\d{2}-\d{2})/.exec(r?.rule || '') || [])[1] || ''; }

// The P/E bands to draw for a Timeline window, as band keys of `bands` (the published pe_bands by window).
// A window: its own band. All: the workbook's two Angel One windows (last 3 years, since Apr 2025) where the
// series covers them, else the whole series (band 'all': Groww, from its listing in Nov 2025).
function brkValPeWindows(win, bands) {
  if (win !== 'all') return bands[win] ? [win] : [];
  const wb = ['3y', 'apr25'].filter(k => bands[k]);
  return wb.length ? wb : bands.all ? ['all'] : [];
}

// ── The tab: tables, strip, workings ──

// Why a triangulation's average leaves methods out, or the weights do not add up (as valuationTriNote)
function brkValTriNote(t, c) {
  const names = { reg: 'Regression', ratio: 'Ratio', adr: 'ADR (PAT model)' };
  const noFit = c.v.from ? `fewer than 3 days with a close and a 45-day ADR from ${rxDate(c.v.from)}` : 'no published days';
  const why = { reg: noFit, ratio: noFit, adr: 'the run publishes no PAT target' };
  const notes = t.dropped.map(k => `${names[k]} has no value (${escHtml(why[k])}), so its weight is shared by the others.`);
  if (Math.abs(t.wTotal - 100) > 1e-9) notes.push(`The weights entered add to ${valuationPct(t.wTotal)}, not 100 %; the average divides by the weights of the methods with a value.`);
  if (!t.used.length) notes.push('No method with a weight has a value.');
  return notes.join(' ');
}

// The strip above the tables: each broker's base-case target from its ADR-estimate table (the 45 DMA one without an
// estimate), at the inputs saved for it; a broker with only the P/B lines, its P/B against the 3-year mean.
// list: [{ id, label, c: brkValContext or null, X, error }]
function brkValTiles(list, shownId) {
  return valuationStripHTML(list.map(d => {
    const tile = { name: escHtml(d.label), on: d.id === shownId, value: '—' };
    const avg = d.c && d.c.m && d.c.m.est.avg, k = !d.c && d.X && d.X.pb.length ? brkValPbWin(BRK_PB_DEFAULT, d.X.pbBands) : null;
    if (k) {
      const b = d.X.pbBands[k], now = d.X.pb[d.X.pb.length - 1].pb;
      return { ...tile, value: `${fmtNum(now, 2)}× P/B`, up: brkValZ((now - b.pb_mean.value) / b.pb_sd.value), sub: 'no target price' };
    }
    if (!avg) return { ...tile, sub: escHtml(d.error || (d.c ? 'no method has a value' : 'loading…')) };
    return { ...tile, value: rxRupee(avg[1]), up: d.c.close ? valuationUpHTML(avg[1], d.c.close) : '',
      sub: `${d.c.close ? `CMP ${fmtNum(d.c.close, 0)}` : 'no close yet'}${d.c.m.estIsDma ? ', at the 45 DMA' : ''}${d.pst && !d.pst.D ? `, <span title="The PAT model: ${escHtml(d.pst.why)}. The ADR method is the run’s published target.">PAT inputs not applied</span>` : ''}` };
  }));
}

// A broker's published valuation rows, for the strip and the PAT Predictor's save: { [mode|broker]: Promise of { X, run } }
const BRK_VAL_OTHERS = {};
function brkValOther(id, mode) {
  const k = `${mode}|${id}`;
  if (!BRK_VAL_OTHERS[k]) {
    BRK_VAL_OTHERS[k] = brkFetch('valuation', mode, id).then(v => ({ X: brkValIndex(v.rows || []), run: v.run }));
    BRK_VAL_OTHERS[k].catch(() => { delete BRK_VAL_OTHERS[k]; });   // retried on the next build
  }
  return BRK_VAL_OTHERS[k];
}

// Another broker's PAT model for the strip (brkPatState): only when one of its inputs is changed, else null
const BRK_PAT_OTHERS = {};
async function brkPatOther(id, mode) {
  if (!brkNeedsPat(id, VALUATION_SHARED)) return null;
  const k = `${mode}|${id}`;
  if (!BRK_PAT_OTHERS[k]) {
    BRK_PAT_OTHERS[k] = brkFetch('pat', mode, id);
    BRK_PAT_OTHERS[k].catch(() => { delete BRK_PAT_OTHERS[k]; });
  }
  return brkPatState(await BRK_PAT_OTHERS[k]);
}

// The workings at one table's ADR (basis 'dma' or 'est'): the PAT model leg, the fit, the ratio, the engine's inputs
function brkValWorkings(c, X, basis) {
  const { v, fit, m } = c, est = basis === 'est' && !m.estIsDma, t = est ? m.est : m.dma;
  const I = { ...X.common, ...X.inputs.all }, leg = c.adrLeg;
  const base = k => (t.vals[k] ? rxRupee(t.vals[k][1]) : '—');
  const sgn = x => (x < 0 ? '−' : '+');
  const used = ['ADR used', est ? 'ADR estimate' : `45-day ADR on ${fmtLongDate(c.dmaNow.date)}`, fmtNum(t.adr, 2)];
  const today = vals => ['Target today', 'Bear / Base / Bull', valuationTrio(vals), true];
  const off = (x, unit) => (x ? ` ${sgn(x)} ${fmtNum(Math.abs(x), 1)} × ${unit}` : '');
  const noFit = '<p class="rx-foot">No fit: too few published days.</p>';
  const from = !fit ? '' : fit.engine ? "the engine's published fit" : `${v.from ? `data from ${rxDate(v.from)}` : 'every published day'}, ${rxDate(fit.first)} to ${rxDate(fit.last)}`;
  const band = !fit ? null : fit.engine
    ? ['Bear / Bull', fit.se != null ? "the engine's: Base ∓ its standard error" : "the engine's: slope term × (1 ∓ its band)", fit.se != null ? `± ₹${fmtNum(fit.se, 1)}` : `± ${fmtNum(fit.band * 100, 0)} %`]
    : ['Base and Bear / Bull', `fitted price${off(v.regBase, 'SD') || ', the mean'}; Bear / Bull ${brkValSdBand(v.regBand)}. 1 SD = the standard error`, `₹${fmtNum(fit.se, 1)}`];
  const lock = c.fitLocked ? `The page's fit does not reproduce the engine's (${escHtml(c.fitOff.join(', '))} differ), so these are the engine's own lines; the SD levels and data-from date are off until it does.`
    : "Fitted on this page from the engine's published daily closes and 45-day ADR; over every day it reproduces the engine's own fit.";
  return [
    { key: 'adr', title: 'PAT model', result: base('adr'), line: `${escHtml(c.adrFy)} target: P/E × EPS, discounted${c.adrFy === 'FY 2029' ? ' two years to FY 2027, then' : ''} to today`,
      body: leg ? `${valuationSteps(BRK_VAL_SCEN.map(([s, l], i) => [l, escHtml(c.patOn ? `at the PAT Predictor inputs ${c.patWhose} (${c.patDesc})` : c.S.adr?.[s]?.rule || ''), fmtNum(leg[i], 0), i === 1]))}
        <p class="rx-foot">From the PAT Predictor tab; edit it there. It does not depend on the ADR estimate or the SD levels.</p>` : '<p class="rx-foot">The run publishes no PAT target.</p>' },
    { key: 'reg', title: 'Regression', result: base('reg'), line: fit ? `${fmtNum(fit.slope, 2)} × ADR ${fmtNum(t.adr, 2)} ${sgn(fit.intercept)} ₹${fmtNum(Math.abs(fit.intercept), 1)}` : 'no fit',
      body: fit ? `${valuationSteps([['Fit', `price = ${fmtNum(fit.slope, 3)} × ADR ${sgn(fit.intercept)} ${fmtNum(Math.abs(fit.intercept), 2)}`, valuationNum(fit.r2) ? `R² ${fmtNum(fit.r2, 3)}` : ''],
        ['Data', from, `${fmtNum(fit.n, 0)} days`], used, band, today(t.vals.reg)])}<p class="rx-foot">${lock}</p>` : noFit },
    { key: 'ratio', title: 'Ratio', result: base('ratio'), line: fit ? `${fmtNum(t.vals.ratio ? t.vals.ratio[1] / t.adr : fit.mean, 2)} × ADR ${fmtNum(t.adr, 2)}` : 'no fit',
      body: fit ? valuationSteps([['Price ÷ 45-day ADR', 'mean and 1 SD (population), same days as the fit', `${fmtNum(fit.mean, 2)}× ± ${fmtNum(fit.sd, 2)}`],
        ['Base and Bear / Bull', fit.engine ? "the engine's: mean ∓ 1 SD" : `mean${off(v.ratBase, 'SD')}; Bear / Bull ${brkValSdBand(v.ratBand)}`, fit.engine ? '' : brkValSdTrio(v.ratBase, v.ratBand)], used, today(t.vals.ratio)]) : noFit },
    { key: 'engine', title: 'Engine inputs', line: "the run's own fit, weights and source rows", result: '',
      body: `<div class="rx-scroll"><table class="rx-table"><tbody>${Object.values(I).sort((a, b) => a.sort_order - b.sort_order).map(r =>
        `<tr><td class="rx-l">${escHtml(r.label)}</td><td>${r.unit === 'fraction' ? fmtNum(r.value, 3) : fmtNum(r.value, r.unit === 'days' ? 0 : 2)}</td><td class="rx-l rx-wrap">${escHtml(r.rule || '')}</td></tr>`).join('')}</tbody></table></div>
        <p class="rx-foot">The weights, band, 45-day window and series start are rows of <code>sb_assumptions</code> (key prefix <code>val_</code>) in the brokers-dashboard project, each naming its workbook cell; the weights are this tab's defaults.</p>` },
  ];
}

// The run the figures come from, last on the page
function brkValProvenance(run, sameRun) {
  const sum = BRK.summary.run, at = sameRun && sum && sum.started_at ? `, published ${escHtml(fmtLongDate(sum.started_at.slice(0, 10)))} ${sum.started_at.slice(11, 16)} UTC` : '';
  const basis = BRK_BROKER_BASIS[BRK_BROKER.id];
  return `<p class="rx-foot">Engine run as of ${escHtml(fmtLongDate(run.as_of_date))}${at} (<code title="${escHtml(run.run_id)}">${escHtml(run.run_id.slice(0, 8))}</code>).${basis ? ` ${escHtml(basis.note)}` : ''}</p>`;
}

async function buildBrokersValuation() {
  const el = brkSection('val'), summary = BRK.summary;
  const sharedReq = brkLoadShared();   // the inputs saved for everyone, asked for together with the rows
  if (el.querySelector('.rx-drawer')) closeRxDrawer();   // the docked inputs, before the tab is redrawn whole
  if (!BRK.val || BRK.valFor !== summary) {
    el.innerHTML = '<div class="brk-wrap"><div class="brk-empty">Loading the valuation…</div></div>';
    let val;
    const slow = () => { if (BRK.summary === summary) el.innerHTML = '<div class="brk-wrap"><div class="brk-empty">Still loading the valuation… asked the server again.</div></div>'; };
    try { val = await brkFetchPatient('valuation', BRK.mode, slow); } catch (err) {
      el.innerHTML = `<div class="brk-wrap"><div class="brk-empty">Couldn't load the valuation: ${escHtml(err.message)}</div></div>`;
      return;
    }
    if (BRK.summary !== summary) return;   // the broker or run changed meanwhile
    BRK.val = val; BRK.valFor = summary;
  }
  let shared = await sharedReq, pst = null;
  if (BRK.summary !== summary) return;
  // With a PAT input changed, the ADR method is recomputed at it, from the PAT model's rows
  const loadPst = async () => {
    if (!BRK.pat || BRK.patFor !== summary) {
      const pat = await brkFetchPatient('pat', BRK.mode).catch(() => null);
      if (BRK.summary === summary && pat) { BRK.pat = pat; BRK.patFor = summary; }
    }
    return brkPatState(BRK.patFor === summary ? BRK.pat : null);
  };
  if (brkNeedsPat(BRK_BROKER.id, shared)) {
    pst = await loadPst();
    if (BRK.summary !== summary) return;
  }
  BRK_DRAWN.val = brkDrawnSig('val');
  if (el.querySelector('.rx-drawer')) closeRxDrawer();   // opened meanwhile
  const val = BRK.val, name = escHtml(BRK_BROKER.name);
  if (!val.run || !val.rows.length) {
    el.innerHTML = `<div class="brk-wrap">${summary.run ? brkRunBar({ legend: false }) : ''}<div class="chart-panel brk-norun" role="status">
      <b>No valuation published for ${name} yet.</b>
      <p>${escHtml(val.reason || '')}. The brokers-dashboard engine publishes it to <code>sb_valuation_lines</code> after each ${escHtml(BRK.mode)} ADR run, with the PAT model; nothing is estimated on this page in the meantime.</p></div></div>`;
    return;
  }

  const X = brkValIndex(val.rows), st = BRK.valView;
  // a broker with only the P/B lines (no ADR valuation or PAT model: Motilal Oswal)
  const pbWin = X.pb.length ? brkValPbWin(st.pb, X.pbBands) : null;
  if (!Object.keys(X.sum).length) {
    if (!pbWin) {
      el.innerHTML = `<div class="brk-wrap">${summary.run ? brkRunBar({ legend: false }) : ''}<div class="chart-panel brk-norun" role="status"><b>No valuation published for ${name} yet.</b></div></div>`;
      return;
    }
    el.innerHTML = `<div class="brk-wrap"><div class="rx rx-val">
      <section class="rx-vstrip" aria-label="Broker valuations" data-val-strip></section>
      ${shared.error && !shared.off ? rxAlert(`<strong>The saved valuation inputs did not load</strong> (${escHtml(shared.error)}), so the other brokers’ targets above are at the engine’s published defaults. Reload the page to try again.`) : ''}
      <div class="rx-val-layout"><div data-val-main>
        ${brkValPbHtml(X, pbWin, `brk-${BRK_BROKER.view}-val-pb`)}
        ${brkValProvenance(val.run, summary.run && summary.run.run_id === val.run.run_id)}
      </div></div>
    </div></div>`;
    valuationBindParts(el, () => {});   // remembers which workings are open
    const own = el.firstElementChild;
    brkValPbWire(own, X, st);
    await brkValStrip(own.querySelector('[data-val-strip]'), BRK_BROKER.id, () => ({ X }), () => BRK.val === val && own.isConnected);
    return;
  }

  const broker = BRK_BROKER.id, view = BRK_BROKER.view, mode = BRK.mode, id = s => `brk-${view}-val-${s}`;
  const sameRun = summary.run && summary.run.run_id === val.run.run_id;
  // At this browser's edits, or at o's ({}: what everyone sees); use: the saved inputs, those on show unless given
  const ctxOf = (o = brkValReadOverrides(), use = brkSavedRow(broker, shared).use) => brkValContext(X, val.run.as_of_date, o, broker, pst, use);
  const sharedDefaults = () => brkSharedDefaults(broker, { ex: { [broker]: brkPublished(X, val.run.as_of_date, pst) } }, shared);

  // ── P/E charts (each with its own Timeline), under everything else: the exchanges' tab has none ──
  const chartWin = st.chart || (st.chart = {});
  const peOk = BRK_VAL_WINDOWS.map(([k]) => k).filter(k => X.bands[k]);
  const peKeys = X.pe.length ? brkValPeWindows('all', X.bands) : [];
  const pick = (n, dflt) => (peOk.includes(chartWin[n]) ? chartWin[n] : dflt);
  const pePanels = peKeys.map((k0, i) => { const n = `pe${i}`;
    return `<section class="rx-panel rx-col-half" data-val-chart="${n}"><div class="rx-ph"><h2>Trailing P/E, consolidated</h2><span class="rx-vread" data-read></span><div class="rx-ph-right">${brkValPeriods(`brkVal-${n}`, [...peOk.filter(k => k !== 'all'), ...peOk.filter(k => k === 'all')], pick(n, k0), 'P/E period')}</div></div>
      <div class="rx-pb">${rxCanvas(id(n))}<div data-brk-leg="${n}"></div></div><p class="rx-foot">Not part of the target.</p></section>`; });

  el.innerHTML = `<div class="brk-wrap"><div class="rx rx-val">
    <section class="rx-vstrip" aria-label="Broker valuations" data-val-strip></section>
    <div data-val-alerts></div>
    <div data-val-bar></div>
    <div class="rx-val-layout"><div data-val-main>
      <div data-val-tables></div>
      <div data-val-how></div>
      ${pePanels.length ? `<div class="rx-row">${pePanels.join('')}</div>` : ''}
      ${pbWin ? brkValPbHtml(X, pbWin, id('pb')) : ''}
      ${brkValProvenance(val.run, sameRun)}
    </div><div data-val-dock></div></div>
  </div></div>`;
  const root = el.firstElementChild;
  const q = s => root.querySelector(s);

  // Everything the inputs move: alerts, bar, strip, tables, workings (each edit in the drawer re-renders it)
  let drawStrip = () => {};
  const render = () => {
    const c = ctxOf();
    const alerts = [valuationSharedNotes(sharedDefaults(), broker), brkMtfThrough().note];
    if (pst && !pst.D) alerts.push(rxAlert(`<strong>The PAT Predictor inputs ${BRK_PAT_INPUTS.some(k => k in brkSavedRow(broker, shared).use) ? 'saved for everyone' : 'you edited'} are not applied</strong> (the PAT model: ${escHtml(pst.why)}), so the ADR method is the run’s published target.`));
    if (!sameRun) alerts.push(rxAlert(`<strong>From an earlier run</strong> than the ADR tabs show (as of ${escHtml(fmtLongDate(val.run.as_of_date))}): the valuation has not been published for the latest run yet.`));
    if (c.fitLocked) alerts.push(rxAlert(`<strong>The page's fit does not reproduce the engine's</strong> over every published day (${escHtml(c.fitOff.join(', '))} differ), so Regression and Ratio show ${c.fit ? 'the engine\'s own published fit and band' : 'no value (the run does not publish its fit)'}, and the SD levels and data-from date are off until it does.`));
    if (!c.defaults) alerts.push(rxAlert(`<strong>No method weights published</strong> for this run, so there are no targets.`));
    if (c.defaults && !c.dmaNow) alerts.push(rxAlert(`<strong>No 45-day ADR published</strong> for this run, so there are no targets.`));
    q('[data-val-alerts]').innerHTML = alerts.join('');
    q('[data-val-bar]').innerHTML = valuationBarHTML({ name, cmp: c.close == null ? '—' : rxRupee(c.close, 2), when: c.closeOn ? `close ${fmtTradeDate(c.closeOn)}` : '', edited: c.edited.length, button: !!c.defaults });
    drawStrip();
    const m = c.m, v = c.v;
    if (!m) { q('[data-val-tables]').innerHTML = ''; q('[data-val-how]').innerHTML = ''; return; }
    const rows = [['reg', 'Regression', v.w0], ['ratio', 'Ratio Analysis', v.w1], ['adr', 'ADR (PAT model)', v.w2]];
    const panel = (t, title, sub, aria, cls = '') => valuationTriPanel({ title, adr: t.adr, sub, rows, t, cmp: c.close, aria, cls, note: brkValTriNote(t, c) });
    const vs45 = v.adr == null ? '' : `${rxSignedPct(v.adr / c.dmaNow.dma - 1, 1)} vs the 45 DMA`;
    const asPublished = v.adr != null && valuationSameInput(v.adr, c.adr0), stale = v.adrQ && v.adrQ !== c.qFull;
    const estSub = asPublished && !stale ? `${escHtml(c.adrQ || 'The quarter')} average so far` : c.edited.includes('adr') ? 'Your estimate' : 'The estimate saved for everyone';
    const estStale = stale ? ` ${rxChip(`Set for ${valuationFYQuarterShort(v.adrQ)}: update it for ${c.adrQ}`, 'warn')}` : '';
    const dmaSub = `Broking + MTF, 45 days to ${fmtLongDate(c.dmaNow.date)}.`;
    const tris = m.estIsDma
      ? panel(m.dma, '45 DMA', `${dmaSub} No ADR estimate is set, so there is no second table. <button type="button" class="rx-link" data-val-edit>Set one</button>`, '45 DMA triangulation', 'rx-tri--one')
      : panel(m.dma, '45 DMA', dmaSub, '45 DMA triangulation')
        + panel(m.est, 'ADR estimate', `${estSub}, ${vs45}.${estStale}`, 'ADR estimate triangulation');
    const on = (...k) => k.some(x => c.edited.includes(x)), f = c.fit;
    const level = (b, j) => (b === 0 ? `Mean, ${brkValSdBand(j)}` : `${brkValSdBase(b)}, ${brkValSdBand(j)}`);
    const cells = [
      { label: 'ADR estimate', value: v.adr == null ? 'None' : `₹${fmtNum(v.adr, 2)} Cr`, sub: vs45 || 'the 45 DMA table only', on: on('adr') },
      { label: 'Weights', value: [v.w0, v.w1, v.w2].map(x => fmtNum(x, Number.isInteger(x) ? 0 : 1)).join(' / '), sub: 'Regression, Ratio, PAT model', on: on('w0', 'w1', 'w2') },
      ...(c.fitLocked ? [] : [
        { label: 'Regression level', value: level(v.regBase, v.regBand), sub: f ? `1 SD = ₹${fmtNum(f.se, 1)}` : '', on: on('regBase', 'regBand') },
        { label: 'Ratio level', value: level(v.ratBase, v.ratBand), sub: f ? `1 SD = ${fmtNum(f.sd, 2)}×` : '', on: on('ratBase', 'ratBand') }]),
      { label: 'Fit from', value: f && f.first ? rxDate(f.first) : 'Engine’s fit', sub: f ? `${fmtNum(f.n, 0)} days${valuationNum(f.r2) ? `, R² ${fmtNum(f.r2, 2)}` : ''}` : 'no fit', on: on('from') },
    ];
    q('[data-val-tables]').innerHTML = `<div class="rx-tri-pair">${tris}</div>
      <p class="rx-foot">The PAT model is ${c.patOn ? `at the PAT Predictor inputs ${c.patWhose} (${escHtml(c.patDesc)})` : 'the PAT Predictor tab’s target'}, so it is the same in ${m.estIsDma ? 'any table' : 'both tables'}. If a method has no value, its weight is shared by the others.</p>
      ${valuationInputCells(cells)}`;
    const basis = m.estIsDma ? 'dma' : VALUATION_HOW.basis;
    const bases = m.estIsDma ? [] : [['dma', '45 DMA', `₹${fmtNum(m.dma.adr, 2)} Cr`], ['est', 'ADR estimate', `₹${fmtNum(m.est.adr, 2)} Cr`]];
    q('[data-val-how]').innerHTML = valuationHowHTML(brkValWorkings(c, X, basis), bases, basis);
  };
  render();
  valuationBindParts(el, render);

  // The drawer: bound once per section, reads the current build's context
  el._brkValCtx = { broker, name: BRK_BROKER.name, onChange: render, ctxOf, sharedDefaults, patLoaded: () => !!pst && pst.loaded,
    stale: edited => brkStaleDefaults(broker, mode, sharedDefaults().file.ex[broker], edited, { valuation: val.run, pat: pst && BRK.pat && BRK.pat.run }),
    // onto a colleague's save, on a conflict (the save panel)
    rebase: async (d, redraw) => {
      shared = { ...d, saved: { ...shared.saved, ...d.saved } };
      redraw(); render();
      if (pst || !brkNeedsPat(broker, shared)) return;
      pst = await loadPst();   // theirs has the first PAT input
      if (root.isConnected) { redraw(); render(); }
    }, dock: q('[data-val-dock]'), onOpenClose: () => valuationEditSync(el) };
  if (!el._brkValEditBound) {
    el._brkValEditBound = true;
    el.addEventListener('click', e => {
      if (!(e.target.closest && e.target.closest('[data-val-edit]') && el._brkValCtx)) return;
      if (rxDrawerOpen()) closeRxDrawer(); else openBrkValDrawer(el._brkValCtx);
    });
  }

  // P/E charts and P/B
  const drawPe = (n, k) => {
    const b = X.bands[k], from = brkValSince(b.pe_mean), P = X.pe.filter(r => r.date >= from);
    const p = root.querySelector(`[data-val-chart="${n}"]`);
    p.querySelector('[data-read]').innerHTML = brkValRead(P.length ? P[P.length - 1].pe : null, b.pe_mean.value, b.pe_sd.value, 1);
    root.querySelector(`[data-brk-leg="${n}"]`).innerHTML = brkValBandChart(`brk-${view}-val-${n}`, id(n), P.map(r => r.date), P.map(r => r.pe),
      b.pe_mean.value, b.pe_sd.value, x => fmtNum(x, 1) + '×', 'Consolidated TTM P/E');
  };
  peKeys.forEach((k0, i) => drawPe(`pe${i}`, pick(`pe${i}`, k0)));
  peKeys.forEach((k0, i) => rxOnSeg(root, `brkVal-pe${i}`, k => { chartWin[`pe${i}`] = k; drawPe(`pe${i}`, k); }));
  if (pbWin) brkValPbWire(root, X, st);

  await brkValStrip(q('[data-val-strip]'), broker, () => ({ X, c: ctxOf(), pst }), () => BRK.val === val && root.isConnected, f => { drawStrip = f; });
}

// Fills the strip: this broker now (own() → { X, c }), the others once loaded, at the inputs saved for each.
// onDraw(f): f draws it again, for an edit
async function brkValStrip(strip, broker, own, live, onDraw = () => {}) {
  const others = {};
  const of = b => {
    if (b.id === broker) return { ...b, ...own() };
    const o = others[b.id];
    if (!o || !o.X) return { ...b, c: null, error: o && o.error };
    const has = Object.keys(o.X.sum).length;
    return { ...b, X: o.X, pst: o.pst, c: has ? brkValContext(o.X, o.run?.as_of_date, brkValReadOverrides(), b.id, o.pst, brkSavedRow(b.id, VALUATION_SHARED).use) : null, error: has ? '' : 'no valuation published' };
  };
  const draw = () => { strip.innerHTML = brkValTiles(BRK_VAL_BROKERS.map(of), broker); };
  onDraw(draw);
  draw();
  await Promise.all(BRK_VAL_BROKERS.filter(b => b.id !== broker).map(b => Promise.all([brkValOther(b.id, BRK.mode), brkPatOther(b.id, BRK.mode)])
    .then(([o, pst]) => { others[b.id] = { ...o, pst }; }, err => { others[b.id] = { error: `couldn't load: ${err.message}` }; })));
  if (live()) draw();   // else rebuilt or switched away meanwhile
}

// ── Inputs drawer, as the exchanges' (js/18-valuation-inputs.js openValuationDrawer) ──

// The panel's inputs by group (valuationGroupsHTML); type 'sd' = an SD level from opts
function brkValInputGroups(qLabel) {
  const sd = (key, label, opts) => ({ key, type: 'sd', label, opts });
  return [
    { title: 'ADR, broking + MTF', cols: 2, note: `<span data-vd-out="vs45"></span> vs the 45 DMA. Default: ${escHtml(qLabel)}'s average so far, as published; blank = the 45 DMA table only.`, inputs: [
      { key: 'adr', label: 'Estimate, ₹ Cr', step: 0.1 }] },
    { title: 'Weights, total <span data-vd-out="wSum"></span>', cols: 3, inputs: [
      { key: 'w0', label: 'Regression', unit: '%', step: 5 }, { key: 'w1', label: 'Ratio', unit: '%', step: 5 }, { key: 'w2', label: 'PAT model', unit: '%', step: 5 }] },
    { title: 'Regression level', cols: 2, note: 'SD from the fitted price; 1 SD is the standard error.', inputs: [sd('regBase', 'Base', BRK_VAL_SD_BASE), sd('regBand', 'Bear / Bull', BRK_VAL_SD_BAND)] },
    { title: 'Ratio level', cols: 2, note: 'SD from the mean of price ÷ 45-day ADR.', inputs: [sd('ratBase', 'Base', BRK_VAL_SD_BASE), sd('ratBand', 'Bear / Bull', BRK_VAL_SD_BAND)] },
    { title: 'Regression data from', cols: 1, note: "Blank = every published day, the engine's own fit.", inputs: [{ key: 'from', type: 'date', label: 'Regression data from' }] },
  ];
}

// The figures folded under them ({ sec } headings, { out } figures)
function brkValReferenceRows(qLabel) {
  return [
    { sec: 'ADR, ₹ Cr a day' },
    { out: 'adr45', label: 'Current 45 DMA' },
    { out: 'qAdr', label: `${escHtml(qLabel)} average so far`, note: 'as published (adr_now): the default estimate' },
    { sec: 'Regression and ratio fit' },
    { out: 'first', label: 'First point' },
    { out: 'n', label: 'Days' },
    { out: 'a', label: 'Intercept a, ₹' },
    { out: 'b', label: 'Slope b, ₹ per ₹ Cr ADR' },
    { out: 'r2', label: 'R², in-sample' },
    { out: 'se', label: 'Standard error, ₹', note: 'the regression\'s SD' },
    { out: 'rMean', label: 'Price ÷ 45-day ADR, mean ×' },
    { out: 'rSd', label: 'Price ÷ 45-day ADR, SD ×' },
    { out: 'pub', label: 'The engine\'s fit', note: 'every published day; the page\'s fit must match it' },
    { out: 'cmp', label: 'CMP, ₹' },
    { sec: 'ADR (PAT model)' },
    { out: 'adrLeg', label: 'Target today, Bear / Base / Bull', note: 'the PAT Predictor tab\'s; edit it there' },
  ];
}

// Text of a read-only cell (c: brkValContext)
function brkValInputsCell(key, c) {
  const dash = '—', v = c.v, f = c.fit;
  switch (key) {
    case 'vs45': return v.adr == null ? '<span class="rx-vi-sub">no estimate</span>' : c.dmaNow ? rxSignedPct(v.adr / c.dmaNow.dma - 1, 1) : dash;
    case 'wSum': {
      const s = v.w0 + v.w1 + v.w2;
      return Math.abs(s - 100) < 1e-9 ? valuationPct(s) : `<span class="rx-dn" title="The weights do not add to 100 %: the average divides by the weights of the methods with a value">${valuationPct(s)} ✕</span>`;
    }
    case 'adr45': return c.dmaNow ? `${fmtNum(c.dmaNow.dma, 2)} <span class="rx-vi-sub">${fmtTradeDate(c.dmaNow.date)}</span>` : dash;
    case 'qAdr': return c.adr0 ? fmtNum(c.adr0, 2) : dash;
    case 'first': return f && f.engine ? '<span class="rx-vi-sub">the engine\'s fit</span>' : f ? rxDate(f.first) : dash;
    case 'n': return f ? fmtNum(f.n, 0) : `<span class="rx-vi-sub">no fit</span>`;
    case 'a': return f ? fmtNum(f.intercept, 1) : dash;
    case 'b': return f ? fmtNum(f.slope, 2) : dash;
    case 'r2': return f && valuationNum(f.r2) ? fmtNum(f.r2, 2) : dash;
    case 'se': return f && f.engine && f.se == null ? `<span class="rx-vi-sub">not used: the engine's ∓ ${fmtNum(f.band * 100, 0)} % band</span>` : f ? fmtNum(f.se, 1) : dash;
    case 'rMean': return f ? fmtNum(f.mean, 2) : dash;
    case 'rSd': return f ? fmtNum(f.sd, 2) : dash;
    case 'pub': return c.fitAll ? `from ${rxDate(c.fitAll.first)} <span class="rx-vi-sub">${fmtNum(c.fitAll.n, 0)} days · ${c.fitOff.length ? `<span class="rx-dn">differs: ${escHtml(c.fitOff.join(', '))}</span>` : 'matches'}</span>` : dash;
    case 'cmp': return c.close != null ? `${fmtNum(c.close, 2)} <span class="rx-vi-sub">${c.closeOn ? `close ${fmtTradeDate(c.closeOn)}` : ''}</span>` : dash;
    case 'adrLeg': return c.adrLeg ? `${c.adrLeg.map(x => fmtNum(x, 0)).join(' / ')} <span class="rx-vi-sub">${escHtml(c.adrFy)}${c.patOn ? `, PAT inputs ${c.patWhose}` : ''}</span>` : dash;
  }
  return dash;
}

// Value shown in an input: the ADR estimate to 2 decimals (blank: no estimate), the date as YYYY-MM-DD (blank:
// every day), an SD level as its option value
function brkValInputShown(v, key) {
  const x = v[key];
  return x == null ? '' : key === 'adr' ? String(Math.round(x * 100) / 100) : String(x);
}

// Opens the drawer on one broker's inputs. ctx: { broker, name, onChange (re-renders the tab), ctxOf, sharedDefaults and rebase (for
// the save panel), stale (whether a newer run changes the defaults: brkStaleDefaults), patLoaded, dock (where the panel sits on a wide screen), onOpenClose }
function openBrkValDrawer(ctx) {
  const { broker, name, onChange, ctxOf, sharedDefaults, rebase, stale, patLoaded, dock, onOpenClose } = ctx;
  const c0 = ctxOf();
  if (!c0.defaults) return;
  const qLabel = c0.adrQ || 'This quarter';
  const outs = ['vs45', 'wSum', ...brkValReferenceRows(qLabel).filter(r => r.out).map(r => r.out)];
  let overrides = brkValReadOverrides();
  const b = c0.bounds;
  const control = r => r.type === 'date'
    ? `<input class="rx-in rx-date-in" type="date"${b.first ? ` min="${b.first}"` : ''}${b.last ? ` max="${b.last}"` : ''} data-vd="${r.key}" aria-label="${escHtml(BRK_VAL_INPUT_LABELS[r.key])}">`
    : r.type === 'sd'
      ? `<select class="rx-in" data-vd="${r.key}" aria-label="${escHtml(BRK_VAL_INPUT_LABELS[r.key])}">${r.opts.map(o => `<option value="${o}">${r.key.endsWith('Band') ? brkValSdBand(o) : brkValSdBase(o)}</option>`).join('')}</select>`
      : `<input class="rx-in rx-num-in" type="number" step="${r.step}" inputmode="decimal" data-vd="${r.key}" aria-label="${escHtml(BRK_VAL_INPUT_LABELS[r.key])}">`;

  const el = openRxDrawer({
    title: `${escHtml(name)} inputs`, dock,
    body: `<p class="rx-drawer-note" data-vd-locked hidden></p>
      ${valuationGroupsHTML(brkValInputGroups(qLabel), control)}
      ${valuationReferenceHTML(brkValReferenceRows(qLabel))}
      <div class="rx-vmove" data-vd-move aria-live="polite"></div>
      <div class="rx-save" data-vd-save></div>
      <p class="rx-drawer-note">Only you see edits until you save them for everyone. Your PAT Predictor edits are saved with them.</p>`,
    onClose: () => { VALUATION_DRAWER = null; if (onOpenClose) onOpenClose(); applyValuationLater(); },
  });
  if (onOpenClose) onOpenClose();
  const q = sel => el.querySelector(sel);
  const fields = () => el.querySelectorAll('[data-vd]');
  const panel = valuationSavePanel(q('[data-vd-save]'), {
    ex: broker, defaults: sharedDefaults(),
    inputs: d => { const c = ctxOf(undefined, d.saved[broker].use); return { v: c.v, edited: c.edited, held: [...c.held, ...brkHeldEdits(broker, c.v, true, patLoaded())] }; },
    stale,
    lock: on => { const c = ctxOf(); fields().forEach(i => { i.disabled = on || (c.fitLocked && BRK_VAL_FIT_KEYS.includes(i.dataset.vd)); }); },
    rebase: d => rebase(d, () => { if (!el.isConnected) return; fields().forEach(showInUse); update(); }),
    discard: () => {
      overrides = { ...overrides };
      delete overrides[broker];
      save();
      fields().forEach(showInUse);
    },
  });
  VALUATION_DRAWER = { ex: broker, onNewer: panel.onNewer };
  delete VALUATION_NOTES[broker];   // read, or about to be out of date

  function update() {
    const c = ctxOf();
    outs.forEach(k => {
      const n = q(`[data-vd-out="${k}"]`);
      if (n) n.innerHTML = brkValInputsCell(k, c);
    });
    // The base target now, and at the inputs saved for everyone
    const base = m => (m && m.est.avg ? m.est.avg[1] : null);
    q('[data-vd-move]').innerHTML = valuationTargetMoveHTML(base(ctxOf({}).m), base(c.m), 'at the inputs everyone sees');
    BRK_VAL_EDITABLE.forEach(k => {
      const i = q(`[data-vd="${k}"]`);
      if (!i) return;
      i.classList.toggle('is-edited', c.edited.includes(k));
      i.disabled = c.fitLocked && BRK_VAL_FIT_KEYS.includes(k);
      if (document.activeElement !== i || i.tagName === 'SELECT') i.value = brkValInputShown(c.v, k);
      if (k === 'adr') i.placeholder = c.dmaNow ? fmtNum(c.dmaNow.dma, 2) : '45 DMA';
    });
    const lock = q('[data-vd-locked]');
    lock.hidden = !c.fitLocked;
    lock.innerHTML = c.fitLocked ? `<b>SD levels and the data-from date are off:</b> the page's fit does not reproduce the engine's (${escHtml(c.fitOff.join(', '))} differ), so Regression and Ratio are the engine's own lines.` : '';
    panel.draw();
  }
  const save = () => { brkValWriteOverrides(overrides); update(); if (onChange) onChange(); };
  const showInUse = i => { i.value = brkValInputShown(ctxOf().v, i.dataset.vd); };
  const set = (key, value) => {
    const c = ctxOf();
    if (!brkValInputOk(key, value, c.bounds)) return;
    overrides = brkValSetOverride(overrides, c.defaults, broker, key, key === 'adr' ? brkValAdrTyped(value, c.adr0) : value, c.qFull);
    save();
  };

  el.addEventListener('input', e => {
    const i = e.target.closest && e.target.closest('input[data-vd]');
    if (!i) return;
    const key = i.dataset.vd, text = i.value.trim();
    if (key === 'from') {
      if (i.validity && i.validity.badInput) return;   // a date half typed: wait for the rest
      return set(key, text === '' ? null : text);        // blank: every day
    }
    if (text === '') return;   // cleared to retype, or not a number yet: decided when the field is left
    set(key, parseFloat(text));
  });
  // An SD level: its option; leaving a field shows the value in use (an unusable entry reverts); an ADR box left
  // empty means no estimate. A date input fires change after each keystroke while it is edited (Chromium), so a
  // half-typed date is left alone until focus leaves.
  el.addEventListener('change', e => {
    const s = e.target.closest && e.target.closest('select[data-vd]');
    if (s) return set(s.dataset.vd, parseFloat(s.value));
    const i = e.target.closest && e.target.closest('input[data-vd]');
    if (!i || i.type === 'date') return;
    if (i.dataset.vd === 'adr' && i.value.trim() === '' && !(i.validity && i.validity.badInput)) {
      overrides = brkValSetOverride(overrides, ctxOf().defaults, broker, 'adr', null);
      save();
    }
    showInUse(i);
  });
  el.addEventListener('focusout', e => {
    const i = e.target.closest && e.target.closest('input[data-vd]');
    if (i && i.type === 'date') showInUse(i);
  });
  update();
}
