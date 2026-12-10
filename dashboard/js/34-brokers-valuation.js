// dashboard/js/34-brokers-valuation.js — Brokers → Valuation Model (Angel One, Groww; Motilal Oswal's P/B), laid
// out as the exchanges' Valuation Model tab (js/14-valuation.js, js/18-valuation-inputs.js; AB, 10 Dec 2026):
// a bar with the CMP and an "Edit inputs" button that opens the inputs drawer, a strip of each broker's base-case
// target, then two triangulations side by side, one at the latest 45-day ADR and one at the reader's ADR estimate
// (by default the current quarter's average so far, the ADR the engine publishes), "How the figures are built"
// folded under them, and the consolidated P/E bands last. Three methods, Bear / Base / Bull, weighted:
//   Regression  price = intercept + slope × 45-day ADR (plain least squares) at the table's ADR; Base = that
//               fitted price + k × the fit's standard error of estimate, Bear / Bull = Base ∓ j × it
//   Ratio       price ÷ 45-day ADR: Base = (mean + k × SD) × the table's ADR, Bear / Bull = Base ∓ j × SD × ADR
//   ADR         the PAT model's target price today (PAT Predictor tab): FY 2029's when the run values FY 2029, else
//               FY 2028's; at the PAT Predictor's inputs while the reader has edited them (BRK_PAT_LIVE)
// k (Base: −2, −1.5 … +2 SD) and j (Bear / Bull: ± 0.5, 1, 1.5 or 2 SD) are the SD levels, set per method in the
// drawer as on the wealth dashboard's Target price; mean, ± 1 SD is the default. The regression and the ratio are
// fitted on this page from the engine's published daily closes and 45-day ADR (sb_valuation_lines 'series'), from
// the drawer's "Regression data from" date (blank: every published day, the engine's own 'all' fit, which the page
// fit must reproduce: brkValFitCheck, on load). The inputs are saved in this browser per broker (BRK_VAL_STORAGE_KEY),
// over defaults taken from the run: the published weights, the published ADR, no date, mean ± 1 SD.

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
const BRK_VAL_INPUT_LABELS = {
  adr: 'ADR estimate', w0: 'Regression weight', w1: 'Ratio weight', w2: 'ADR (PAT model) weight',
  regBase: 'Regression Base SD', regBand: 'Regression Bear / Bull SD', ratBase: 'Ratio Base SD', ratBand: 'Ratio Bear / Bull SD',
  from: 'Regression data from',
};
const BRK_VAL_STORAGE_KEY = 'brk_valuation_inputs_v1';
// The inputs that act on the page's own fit: off while it does not reproduce the engine's (brkValContext)
const BRK_VAL_FIT_KEYS = ['regBase', 'regBand', 'ratBase', 'ratBand', 'from'];
// The brokers with an ADR valuation (a PAT model), in the strip's order
const BRK_VAL_BROKERS = BRK_VIEWS.filter(v => v.pat).map(v => ({ id: v.broker, label: v.label }));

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
  try { localStorage.setItem(BRK_VAL_STORAGE_KEY, JSON.stringify(o)); } catch (e) { /* storage blocked: not remembered */ }
}

// A usable value for an input: a blank (null) or positive ADR estimate, a weight of zero or more, an SD level from
// the lists, a blank (null) data-from date or a real YYYY-MM-DD date within [first, last] of the published days
function brkValInputOk(k, x, bounds = {}) {
  if (k === 'adr') return x === null || (valuationNum(x) && x > 0);
  if (k === 'from') return x === null || (valuationIsoDate(x) && !(bounds.last && x > bounds.last) && !(bounds.first && x < bounds.first));
  if (k === 'regBase' || k === 'ratBase') return BRK_VAL_SD_BASE.includes(x);
  if (k === 'regBand' || k === 'ratBand') return BRK_VAL_SD_BAND.includes(x);
  return valuationNum(x) && x >= 0;
}

// The inputs in use for one broker: { v: the defaults with this browser's edits on top, edited: the keys that differ
// from the defaults }. Unusable saved values are ignored.
function brkValInputsFor(defaults, overrides, broker, bounds) {
  const o = (overrides && overrides[broker]) || {};
  const v = { ...defaults }, edited = [];
  BRK_VAL_EDITABLE.forEach(k => {
    if (!(k in o)) return;
    const x = o[k];
    if (!brkValInputOk(k, x, bounds)) return;
    if (valuationSameInput(x, defaults[k])) return;
    v[k] = x;
    edited.push(k);
  });
  return { v, edited };
}

// Overrides with one broker's input set to `value`; a value equal to the default removes the edit
function brkValSetOverride(overrides, defaults, broker, key, value) {
  const out = { ...overrides, [broker]: { ...(overrides[broker] || {}) } };
  if (valuationSameInput(value, defaults[key])) delete out[broker][key];
  else out[broker][key] = value;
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
// { defaults, v, edited, bounds, fit, fitAll, fitOff, dmaNow, adr0, adrQ, close, closeOn, adrLeg, adrFy, patOn, m }.
// patLive: the PAT Predictor's live inputs for the broker (BRK_PAT_LIVE), or null.
function brkValContext(X, runAsOf, overrides, broker, patLive) {
  const defaults = brkValDefaults(X);
  const days = X.days.filter(d => d.dma > 0 && d.price > 0);
  const bounds = { first: days.length ? days[0].date : null, last: days.length ? days[days.length - 1].date : null };
  const S = X.sum.all || {};
  const leg = BRK_VAL_SCEN.map(([s]) => S.adr?.[s]?.value);
  const patOn = !!(patLive?.edited && leg.every(x => x != null));
  const adrLeg = patOn ? BRK_VAL_SCEN.map(([s]) => patLive.targets[s]) : leg.every(x => x != null) ? leg : null;
  // the PAT year the ADR leg values: the published rule names it (FY 2029 from 8 Dec 2026), else FY 2028
  const adrFy = (patOn && patLive.fy) || (/(FY \d{4}) target/.exec(S.adr?.base?.rule || '') || [])[1] || 'FY 2028';
  const close = X.common.close?.value ?? null, closeOn = (/close on (\d{4}-\d{2}-\d{2})/.exec(X.common.close?.rule || '') || [])[1] || null;
  const fitAll = brkValFit(X.days, null);
  const out = { defaults, bounds, fitAll, fitOff: brkValFitCheck(fitAll, X.inputs.all), dmaNow: brkValLatestDma(X.days),
    adr0: defaults ? defaults.adr : null, adrQ: brkValQuarter(runAsOf), close, closeOn, adrLeg, adrFy, patOn, S };
  if (!defaults) return { ...out, v: null, edited: [], fit: null, m: null };
  const inUse = brkValInputsFor(defaults, overrides, broker, bounds);
  let { v, edited } = inUse, fit;
  // The page's fit does not reproduce the engine's: Regression and Ratio are the engine's own lines, and the
  // inputs that act on the page's fit (SD levels, data-from date) are off, their saved edits kept for later
  const fitLocked = out.fitOff.length > 0;
  if (fitLocked) {
    v = { ...v, regBase: 0, regBand: 1, ratBase: 0, ratBand: 1, from: null };
    edited = edited.filter(k => !BRK_VAL_FIT_KEYS.includes(k));
    fit = brkValEngineFit(X.inputs.all, X.common);
  } else fit = v.from ? brkValFit(X.days, v.from) : fitAll;
  const m = out.dmaNow ? brkValModel({ fit, adr45: out.dmaNow.dma, adrLeg }, v) : null;
  return { ...out, v, edited, fit, fitLocked, m };
}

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

// The P/B panel's HTML: KPIs, a period toggle over the chart, and the quarters' book values under "How"
function brkValPbHtml(X, k, canvasId) {
  const lbl = BRK_PB_WINDOWS.find(w => w[0] === k)[1], last = X.pb[X.pb.length - 1];
  const seg = `<div class="rx-seg" role="group" aria-label="P/B period" data-rx-seg="brkValPb">${BRK_PB_WINDOWS.map(([w, l]) =>
    `<button type="button" data-value="${w}" aria-pressed="${w === k}"${X.pbBands[w] ? '' : ` disabled title="${escHtml(BRK_BROKER.name)}'s book values do not cover ${l}"`}>${l}</button>`).join('')}</div>`;
  const q = last.rule && /\((Q\d FY \d{4}):/.exec(last.rule);
  const close = last.pb * last.bvps;
  const kpis = [
    rxKpi('P/B now', `${fmtNum(last.pb, 2)}×`, `close ${rxRupee(close, 2)} on ${escHtml(fmtLongDate(last.date))}`, { accent: true }),
    rxKpi('Book value per share', rxRupee(last.bvps, 2), q ? `${escHtml(q[1])}, consolidated` : 'consolidated'),
    rxKpi(`<span data-pbk="mean-lbl">Mean · ${escHtml(lbl)}</span>`, '<span data-pbk="mean"></span>', '<span data-pbk="range"></span>'),
    rxKpi('Now vs the mean', '<span data-pbk="z"></span>', '<span data-pbk="z-s"></span>'),
  ].join('');
  const fmtQ = (r, d) => (r ? fmtNum(r.value, d) : '—');
  const book = X.book.map(b => `<tr><td class="rx-l">${escHtml(b.quarter)}</td><td>${escHtml(fmtLongDate((/in force from (\d{4}-\d{2}-\d{2})/.exec(b.net_worth?.rule || '') || [])[1] || ''))}</td>
    <td>${fmtQ(b.net_worth, 1)}</td><td>${fmtQ(b.shares, 4)}</td><td>${fmtQ(b.bvps, 2)}</td></tr>`).join('');
  return `<section class="rx-kpis" aria-label="Price to book">${kpis}</section>
    ${rxPanel({
    title: `Consolidated P/B · <span data-pbk="title">${escHtml(lbl)}</span>`, meta: '<span data-pbk="meta"></span>', attrs: 'data-val-chart="pb"',
    body: `<div class="brk-price-controls"><div><div class="rx-lbl">Period</div>${seg}</div></div>
      <div class="rx-pb">${rxCanvas(canvasId)}<div data-brk-leg="pb"></div></div>`,
    foot: `P/B = close ÷ book value per share; book value per share = consolidated net worth ÷ equity shares, on today's bonus-adjusted basis (as the closes are). Each quarter's book is in force from the day ACE Equity switches to it (the quarter end, or the first trading day after it), so the series matches ACE's Cons P/BV, within about 0.2 % (ACE also moves its share count inside a quarter).
      The mean and the ± 1 / 2 SD bands (sample SD) are over the period picked, so they move with it. Hover a day for its P/B, its distance from the mean and the arithmetic.`,
    how: rxHow('Book value by quarter and its source', `<div class="rx-scroll"><table class="rx-table">
      <thead><tr><th scope="col" class="rx-l">Quarter</th><th scope="col">In force from</th><th scope="col">Net worth, ₹ Cr</th><th scope="col">Shares, Cr</th><th scope="col">BVPS, ₹</th></tr></thead>
      <tbody>${book}</tbody></table></div>
      <p class="rx-foot">Net worth and share counts are reviewed rows of <code>sb_disclosure_facts</code> (metrics <code>net_worth</code>, <code>shares_period_end_cr</code>), each with its filing; the day each comes in is the <code>val_pb_dates</code> row of <code>sb_assumptions</code>, in the brokers-dashboard project.</p>`),
  })}`;
}

// Draw the P/B chart for period k and fill the KPIs that depend on it
function brkValPbDraw(root, X, k, chartKey, canvasId) {
  const b = X.pbBands[k], lbl = BRK_PB_WINDOWS.find(w => w[0] === k)[1];
  const from = brkValSince(b.pb_mean), P = X.pb.filter(r => r.date >= from);
  const m = b.pb_mean.value, sd = b.pb_sd.value, now = b.pb_current.value, z = (now - m) / sd;
  const set = (n, h) => { const e = root.querySelector(`[data-pbk="${n}"]`); if (e) e.innerHTML = h; };
  set('title', escHtml(lbl));
  set('meta', `${escHtml(fmtLongDate(P[0].date))} – ${escHtml(fmtLongDate(P[P.length - 1].date))} · ${fmtNum(P.length, 0)} days · mean ${fmtNum(m, 2)}× ± 1 SD ${fmtNum(sd, 2)}`);
  set('mean-lbl', `Mean · ${escHtml(lbl)}`);
  set('mean', `${fmtNum(m, 2)}×`);
  set('range', `± 1 SD ${fmtNum(m - sd, 2)}–${fmtNum(m + sd, 2)}× · ± 2 SD ${fmtNum(m - 2 * sd, 2)}–${fmtNum(m + 2 * sd, 2)}×`);
  set('z', `${z >= 0 ? '+' : '−'}${fmtNum(Math.abs(z), 2)} SD`);
  set('z-s', `${fmtNum(now, 2)}× vs ${fmtNum(m, 2)}× (${escHtml(lbl)})`);
  const leg = root.querySelector('[data-brk-leg="pb"]');
  leg.innerHTML = brkValBandChart(chartKey, canvasId, P.map(r => r.date), P.map(r => r.pb), m, sd, x => fmtNum(x, 2) + '×', 'Consolidated P/B', { legendDigits: 2, tickDigits: 1 });
}

// The P/B panel, wired: draws the period in BRK.valView.pb (3Y by default) and redraws on the toggle
function brkValPbWire(root, X, st) {
  const view = BRK_BROKER.view, canvasId = `brk-${view}-val-pb`, chartKey = `brk-${view}-val-pb`;
  const k = brkValPbWin(st.pb, X.pbBands);
  brkValPbDraw(root, X, k, chartKey, canvasId);
  rxOnSeg(root, 'brkValPb', w => { st.pb = w; brkValPbDraw(root, X, w, chartKey, canvasId); });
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

// One 3 × 3 table, as the exchanges' valuationTriTable (js/14-valuation.js): Regression / Ratio Analysis / ADR (PAT
// model) × Bear / Base / Bull, each method's weight, the weighted average and its upside vs CMP; the SD levels in
// use under each method's name.
function brkValTriTable(t, v, cmp, aria, adrFy, fit) {
  const n0 = x => valuationNum(x) ? fmtNum(x, 0) : '—';
  const heads = ['Bear', 'Base', 'Bull'].map((s, i) => `<th scope="col" class="rx-xl-h rx-xl-${s.toLowerCase()} rx-xl-t${i === 2 ? ' rx-xl-r' : ''}">${s}</th>`).join('');
  const w = [v.w0, v.w1, v.w2];
  const labels = { reg: 'Regression', ratio: 'Ratio Analysis', adr: 'ADR (PAT model)' };
  const eng = fit && fit.engine;
  const subs = { reg: eng ? (fit.se != null ? 'the engine\'s · −1 / Mean / +1 SD · SD = standard error' : `the engine's · ∓ ${fmtNum(fit.band * 100, 0)} % on the slope term`) : `${brkValSdTrio(v.regBase, v.regBand)} · SD = standard error`,
    ratio: eng ? 'the engine\'s · −1 / Mean / +1 SD' : `${brkValSdTrio(v.ratBase, v.ratBand)} of price ÷ ADR`, adr: `${escHtml(adrFy)} target, today` };
  const body = VALUATION_METHODS.map(([k], i) => {
    const vals = t.vals[k];
    const wNote = t.dropped.includes(k) ? ' title="No value: its weight is shared by the others"' : '';
    return `<tr${k === 'ratio' ? ' class="rx-xl-peach"' : ''}><td class="rx-xl-lab">${labels[k]}<span class="rx-vi-note">${subs[k]}</span></td>${[0, 1, 2].map(j =>
      `<td${j === 2 ? ' class="rx-xl-r"' : ''}>${vals ? n0(vals[j]) : '—'}</td>`).join('')}<td class="rx-xl-w${t.dropped.includes(k) ? ' rx-val-wx' : ''}"${wNote}>${valuationPct(w[i])}</td></tr>`;
  }).join('');
  const avg = t.avg || [null, null, null];
  return `<table class="rx-table rx-xl rx-val-tri" aria-label="${escHtml(aria)}">
    <thead><tr><th scope="col" class="rx-xl-lab rx-xl-h rx-xl-sum rx-xl-t">₹ per share, today</th>${heads}<th scope="col" class="rx-xl-w">Weight</th></tr></thead>
    <tbody>${body}
      <tr class="rx-xl-lilac rx-xl-bold"><td class="rx-xl-lab rx-xl-t">Weighted average</td>${[0, 1, 2].map(j => `<td class="rx-xl-t${j === 2 ? ' rx-xl-r' : ''}">${n0(avg[j])}</td>`).join('')}<td class="rx-xl-w">${valuationPct(t.wTotal)}</td></tr>
      <tr><td class="rx-xl-lab rx-xl-b">Upside vs CMP</td>${[0, 1, 2].map(j => `<td class="rx-xl-b${j === 2 ? ' rx-xl-r' : ''}">${valuationUpHTML(avg[j], cmp)}</td>`).join('')}<td class="rx-xl-w"></td></tr>
    </tbody></table>`;
}

// Why a triangulation's average leaves methods out, or the weights do not add up (as valuationTriNote)
function brkValTriNote(t, c) {
  const names = { reg: 'Regression', ratio: 'Ratio Analysis', adr: 'ADR (PAT model)' };
  const noFit = c.v.from ? `fewer than 3 days with a close and a 45-day ADR from ${rxDate(c.v.from)}` : 'no published days';
  const why = { reg: noFit, ratio: noFit, adr: 'the run publishes no PAT target' };
  const notes = t.dropped.map(k => `${names[k]} has no value (${escHtml(why[k])}), so its weight is shared by the others.`);
  if (Math.abs(t.wTotal - 100) > 1e-9) notes.push(`The weights entered add to ${valuationPct(t.wTotal)}, not 100 %; the average divides by the weights of the methods with a value.`);
  if (!t.used.length) notes.push('No method with a weight has a value.');
  return notes.join(' ');
}

// The strip above the tables: each broker's base-case target from its ADR-estimate table (the 45 DMA one without an
// estimate), at the inputs saved for it. list: [{ id, label, c: brkValContext or null, error }]
function brkValTiles(list, shownId) {
  return list.map(d => {
    const head = `${escHtml(d.label)} · base case target`, accent = d.id === shownId;
    const t = d.c && d.c.m && d.c.m.est, avg = t && t.avg;
    if (!avg) return rxKpi(head, '—', escHtml(d.error || (d.c ? 'no method has a value' : 'loading…')), { accent });
    const cmp = d.c.close;
    return rxKpi(head, rxRupee(avg[1]),
      `${cmp ? `Upside ${valuationUpHTML(avg[1], cmp)} · CMP ${rxRupee(cmp)}` : 'no close yet'}<br>Bear ${rxRupee(avg[0])} · Bull ${rxRupee(avg[2])} · ADR ${fmtNum(t.adr, 2)}${d.c.m.estIsDma ? ' (45 DMA)' : ''}`,
      { accent });
  }).join('');
}

// The other valuation brokers' published rows, for the strip: { [mode|broker]: Promise of { X, run } }
const BRK_VAL_OTHERS = {};
function brkValOther(id, mode) {
  const k = `${mode}|${id}`;
  if (!BRK_VAL_OTHERS[k]) {
    BRK_VAL_OTHERS[k] = brkFetch('valuation', mode, id).then(v => ({ X: brkValIndex(v.rows || []), run: v.run }));
    BRK_VAL_OTHERS[k].catch(() => { delete BRK_VAL_OTHERS[k]; });   // retried on the next build
  }
  return BRK_VAL_OTHERS[k];
}

// "How the figures are built": the fit and SD levels, the two tables' regression and ratio, the ADR (PAT model) leg,
// and the engine's inputs with their sources
function brkValHowHTML(c, X, open, patLive) {
  const { v, fit, m } = c;
  const n2 = x => (valuationNum(x) ? fmtNum(x, 2) : '—');
  const trio = a => (a ? a.map(x => fmtNum(x, 0)).join(' / ') : '—');
  const winTxt = !fit ? 'no fit' : fit.engine ? `the engine's published fit · ${fmtNum(fit.n, 0)} days`
    : `${v.from ? `data from ${rxDate(v.from)}` : 'every published day'} · ${rxDate(fit.first)} – ${rxDate(fit.last)} · ${fmtNum(fit.n, 0)} days`;
  const at = (label, t) => `<tr><td>${label}</td><td>${n2(t.adr)}</td><td>${trio(t.vals.reg)}</td><td>${trio(t.vals.ratio)}</td></tr>`;
  const I = { ...X.common, ...X.inputs.all };
  const leg = c.adrLeg;
  const S = c.S;
  return `<details class="rx-panel rx-val-how"${open ? ' open' : ''}>
    <summary class="rx-ph"><h2>How the figures are built</h2><span class="rx-meta">regression and ratio fit, SD levels, ADR (PAT model), the engine's inputs</span></summary>
    <div class="rx-pb"><div class="rx-row">
      <div class="rx-col-half">
        <h3 class="rx-lbl rx-val-h3">Regression and ratio · close vs 45-day ADR · ${escHtml(winTxt)}</h3>
        <div class="rx-scroll"><table class="rx-table"><tbody>
          <tr><td>Regression</td><td class="rx-wrap">${fit ? `price = ${fmtNum(fit.slope, 3)} × 45-day ADR ${fit.intercept < 0 ? '−' : '+'} ${fmtNum(Math.abs(fit.intercept), 2)} · R² ${fmtNum(fit.r2, 3)}` : '—'}</td></tr>
          <tr><td>${fit && fit.engine ? 'Bear / Bull' : 'Standard error of estimate'}</td><td class="rx-wrap">${fit && fit.engine ? `${fit.se != null ? `the engine's: Base ∓ its standard error, ₹${fmtNum(fit.se, 1)}` : `the engine's: slope term × (1 ∓ ${fmtNum(fit.band * 100, 0)} %) + intercept`}` : fit ? `₹${fmtNum(fit.se, 1)}: Base = fitted price ${v.regBase ? `${v.regBase > 0 ? '+' : '−'} ${fmtNum(Math.abs(v.regBase), 1)} × ₹${fmtNum(fit.se, 1)}` : '(the mean)'}, Bear / Bull = Base ∓ ${fmtNum(v.regBand, 1)} × ₹${fmtNum(fit.se, 1)}` : '—'}</td></tr>
          <tr><td>Price ÷ 45-day ADR</td><td class="rx-wrap">${fit ? `mean ${fmtNum(fit.mean, 2)}×, SD ${fmtNum(fit.sd, 2)}× (population): Base = (${fmtNum(fit.mean, 2)}${v.ratBase ? ` ${v.ratBase > 0 ? '+' : '−'} ${fmtNum(Math.abs(v.ratBase), 1)} × ${fmtNum(fit.sd, 2)}` : ''}) × ADR, Bear / Bull ∓ ${fmtNum(v.ratBand, 1)} × ${fmtNum(fit.sd, 2)} × ADR` : '—'}</td></tr>
          <tr><td>SD levels</td><td class="rx-wrap">${c.fitLocked ? 'off: the engine\'s lines are in use while the page\'s fit differs from the engine\'s' : `Regression ${brkValSdBase(v.regBase)}, ${brkValSdBand(v.regBand)} · Ratio ${brkValSdBase(v.ratBase)}, ${brkValSdBand(v.ratBand)} (set in the inputs; mean, ± 1 SD by default)`}</td></tr>
        </tbody></table></div>
        <h3 class="rx-lbl rx-val-h3">At each table's ADR · ₹ per share, Bear / Base / Bull</h3>
        <div class="rx-scroll"><table class="rx-table">
          <thead><tr><th scope="col" class="rx-l">Table</th><th scope="col">ADR, ₹ Cr / day</th><th scope="col">Regression</th><th scope="col">Ratio</th></tr></thead>
          <tbody>${m ? at(`45 DMA · ${c.dmaNow ? fmtTradeDate(c.dmaNow.date) : ''}`, m.dma) + (m.estIsDma ? '' : at('ADR estimate', m.est)) : ''}</tbody></table></div>
        <p class="rx-foot rx-val-p">${c.fitLocked
          ? `The page's fit from the engine's published daily closes and 45-day ADR does not reproduce the engine's own fit (<b>${escHtml(c.fitOff.join(', '))}</b> differ), so Regression and Ratio are the engine's published fit and band, and the SD levels and data-from date are off until it does.`
          : `Fitted on this page from the engine's published daily closes and 45-day ADR (broking + MTF); over every day it reproduces the engine's own fit${I.se ? ', its standard error included, so at the defaults (mean, ± 1 SD) Regression and Ratio are the engine\'s published lines' : `. This run's engine publishes a regression Bear / Bull that moves the slope term by ∓ ${fmtNum((I.band?.value || 0) * 100, 0)} % (runs before 10 Dec 2026); this tab uses the SD levels instead`}.`}</p>
      </div>
      <div class="rx-col-half">
        <h3 class="rx-lbl rx-val-h3">ADR (PAT model) · ${escHtml(c.adrFy)} target price today</h3>
        <div class="rx-scroll"><table class="rx-table"><tbody>${BRK_VAL_SCEN.map(([s, l], i) =>
          `<tr><td>${l}</td><td>${leg ? fmtNum(leg[i], 0) : '—'}</td><td class="rx-l rx-wrap">${escHtml(c.patOn ? `at the PAT Predictor tab's inputs as you edited them (${patLive.desc})` : S.adr?.[s]?.rule || '')}</td></tr>`).join('')}</tbody></table></div>
        <p class="rx-foot rx-val-p">The PAT Predictor tab's target price today (P/E × EPS, discounted${c.adrFy === 'FY 2029' ? ' two years to FY 2027, then to today' : ''}). It does not depend on the ADR estimate or the SD levels; edit it on that tab.</p>
        <h3 class="rx-lbl rx-val-h3">The engine's inputs and their source</h3>
        <div class="rx-scroll"><table class="rx-table"><tbody>${Object.values(I).sort((a, b) => a.sort_order - b.sort_order).map(r =>
          `<tr><td class="rx-l">${escHtml(r.label)}</td><td>${r.unit === 'fraction' ? fmtNum(r.value, 3) : fmtNum(r.value, r.unit === 'days' ? 0 : 2)}</td><td class="rx-l rx-wrap">${escHtml(r.rule || '')}</td></tr>`).join('')}</tbody></table></div>
        <p class="rx-foot rx-val-p">The weights, band, 45-day window and series start are rows of <code>sb_assumptions</code> (key prefix <code>val_</code>) in the brokers-dashboard project, each naming its workbook cell; the weights are this tab's defaults.</p>
      </div>
    </div></div>
  </details>`;
}

async function buildBrokersValuation() {
  const el = brkSection('val'), summary = BRK.summary;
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
    el.innerHTML = `<div class="brk-wrap">${summary.run ? brkRunBar({ legend: false }) : ''}<div class="rx">
      ${rxAlert(`<strong>Price to book, as the engine published it</strong> for ${name} (run <code title="${escHtml(val.run.run_id)}">${escHtml(val.run.run_id.slice(0, 8))}</code>, as of ${escHtml(fmtLongDate(val.run.as_of_date))}). Every figure is the engine's; the page only draws the bands from the published mean and SD.`, 'info')}
      ${brkValPbHtml(X, pbWin, `brk-${BRK_BROKER.view}-val-pb`)}
    </div></div>`;
    brkValPbWire(el.firstElementChild, X, st);
    return;
  }

  const broker = BRK_BROKER.id, view = BRK_BROKER.view, mode = BRK.mode, id = s => `brk-${view}-val-${s}`;
  const sameRun = summary.run && summary.run.run_id === val.run.run_id;
  const patLive = () => BRK_PAT_LIVE[broker] || null;
  const ctxOf = () => brkValContext(X, val.run.as_of_date, brkValReadOverrides(), broker, patLive());
  const c0 = ctxOf();
  const winLabel = k => BRK_VAL_WINDOWS.find(w => w[0] === k)[1];

  // ── P/E charts (each with its own Timeline), under everything else: the exchanges' tab has none ──
  const chartWin = st.chart || (st.chart = {});
  const peOk = BRK_VAL_WINDOWS.map(([k]) => k).filter(k => X.bands[k]);
  const peKeys = X.pe.length ? brkValPeWindows('all', X.bands) : [];
  const pick = (n, dflt) => (peOk.includes(chartWin[n]) ? chartWin[n] : dflt);
  const peLabel = k => (k === '3y' ? 'last 3 years' : k === 'apr25' ? 'since Apr 2025'
    : k === 'all' ? `all days, from ${fmtLongDate(brkValSince(X.bands.all.pe_mean))}` : winLabel(k));
  const peTitle = k => `Consolidated TTM P/E · ${peLabel(k)}`;
  const winSel = (n, cur) => `<label class="brk-val-cw"><span>Timeline</span><select class="rx-in" data-val-cw="${n}" aria-label="Timeline of this chart" title="Greyed-out periods start before the data do">${BRK_VAL_WINDOWS.map(([k, l]) =>
    `<option value="${k}"${k === cur ? ' selected' : ''}${peOk.includes(k) ? '' : ' disabled'}>${l}</option>`).join('')}</select></label>`;
  const pePanels = peKeys.map((k0, i) => { const n = `pe${i}`, k = pick(n, k0);
    return rxPanel({ cls: 'rx-col-half', title: peTitle(k), meta: '…', attrs: `data-val-chart="${n}"`, right: winSel(n, k),
      body: `<div class="rx-pb">${rxCanvas(id(n))}<div data-brk-leg="${n}"></div></div>` }); });

  el.innerHTML = `<div class="brk-wrap">${summary.run ? brkRunBar({ legend: false }) : ''}<div class="rx">
    <div data-val-alerts></div>
    <div data-val-bar></div>
    <section class="rx-kpis rx-vi-strip" aria-label="Base case targets, ${BRK_VAL_BROKERS.map(b => escHtml(b.label)).join(' and ')}" data-val-strip></section>
    <div data-val-tables></div>
    <div data-val-how></div>
    ${pePanels.length ? `<div class="rx-row">${pePanels.join('')}</div>` : ''}
    ${pbWin ? brkValPbHtml(X, pbWin, id('pb')) : ''}
  </div></div>`;
  const root = el.firstElementChild;
  const q = s => root.querySelector(s);

  // the other brokers' contexts for the strip, at the inputs saved for each (null while loading)
  const others = {};
  const fillStrip = c => {
    const list = BRK_VAL_BROKERS.map(b => b.id === broker ? { ...b, c }
      : others[b.id] && others[b.id].X ? { ...b, c: Object.keys(others[b.id].X.sum).length ? brkValContext(others[b.id].X, others[b.id].run?.as_of_date, brkValReadOverrides(), b.id, BRK_PAT_LIVE[b.id] || null) : null, error: Object.keys(others[b.id].X.sum).length ? '' : 'no valuation published' }
        : { ...b, c: null, error: others[b.id] && others[b.id].error });
    q('[data-val-strip]').innerHTML = brkValTiles(list, broker);
  };

  // Everything the inputs move: alerts, bar, strip, tables, workings (each edit in the drawer re-renders it)
  const render = () => {
    const c = ctxOf(), pl = patLive();
    const alerts = [rxAlert(`<strong>Valuation from the engine's run</strong> <code title="${escHtml(val.run.run_id)}">${escHtml(val.run.run_id.slice(0, 8))}</code>, as of ${escHtml(fmtLongDate(val.run.as_of_date))}${sameRun ? '' : ' (an earlier run than the ADR tabs show: the valuation has not been published for the latest run yet)'}. Regression and Ratio are fitted on this page from its published daily closes and 45-day ADR; ADR (PAT model) is ${c.patOn ? `at the PAT Predictor tab's inputs as you edited them (${escHtml(pl.desc)})` : 'the engine\'s'}.`, 'info')];
    if (c.fitLocked) alerts.push(rxAlert(`<strong>The page's fit does not reproduce the engine's</strong> over every published day (${escHtml(c.fitOff.join(', '))} differ), so Regression and Ratio show ${c.fit ? 'the engine\'s own published fit and band' : 'no value (the run does not publish its fit)'}, and the SD levels and data-from date are off until it does.`));
    if (!c.defaults) alerts.push(rxAlert(`<strong>No method weights published</strong> for this run, so there are no targets.`));
    if (c.defaults && !c.dmaNow) alerts.push(rxAlert(`<strong>No 45-day ADR published</strong> for this run, so there are no targets.`));
    q('[data-val-alerts]').innerHTML = alerts.join('');
    const editedChip = c.edited.length ? rxChip(`Edited: ${c.edited.map(k => BRK_VAL_INPUT_LABELS[k]).join(', ')}`, 'edit') : '';
    q('[data-val-bar]').innerHTML = `<div class="rx-val-bar">
      <span><strong>${name}</strong> · CMP ${c.close == null ? '—' : rxRupee(c.close, 2)} <span class="rx-foot">${c.closeOn ? `close ${fmtTradeDate(c.closeOn)}` : ''}</span></span>
      <span class="rx-foot">Targets ₹ per share for today · ADR ₹ Cr / day, broking + MTF</span>
      ${editedChip}
      ${c.defaults ? `<button type="button" class="rx-btn rx-btn--primary" data-val-edit aria-haspopup="dialog">Edit ${name} inputs</button>` : ''}
    </div>`;
    fillStrip(c);
    const m = c.m;
    if (!m) { q('[data-val-tables]').innerHTML = ''; q('[data-val-how]').innerHTML = ''; return; }
    const adrTxt = x => fmtNum(x, 2);
    const triPanel = (t, title, meta, aria, cls = 'rx-col-half') => rxPanel({
      cls, title, meta,
      body: `<div class="rx-pb rx-scroll">${brkValTriTable(t, c.v, c.close, aria, c.adrFy, c.fit)}</div>`,
      foot: brkValTriNote(t, c) || 'Weighted average = Σ weight × target ÷ Σ weight, over the methods with a value.',
    });
    const dmaMeta = `45-day ADR on ${fmtLongDate(c.dmaNow.date)}`;
    const estMeta = valuationSameInput(c.v.adr, c.adr0) ? `${c.adrQ ? `${c.adrQ}'s` : 'the quarter\'s'} average so far, as published · ${rxSignedPct(c.v.adr / c.dmaNow.dma - 1, 1)} vs 45 DMA`
      : `your estimate · ${rxSignedPct(c.v.adr / c.dmaNow.dma - 1, 1)} vs 45 DMA`;
    q('[data-val-tables]').innerHTML = m.estIsDma
      ? `<div class="rx-row">${triPanel(m.dma, `Triangulated · 45 DMA (ADR ${adrTxt(m.dma.adr)})`,
        `${dmaMeta} · no ADR estimate set, so there is no second table · <button type="button" class="rx-link" data-val-edit>set one in the inputs</button>`, '45 DMA triangulation', 'rx-col-full')}</div>`
      : `<div class="rx-row">
        ${triPanel(m.dma, `Triangulated · 45 DMA (ADR ${adrTxt(m.dma.adr)})`, dmaMeta, '45 DMA triangulation')}
        ${triPanel(m.est, `Triangulated · ADR estimate (ADR ${adrTxt(m.est.adr)})`, estMeta, 'ADR estimate triangulation')}
      </div>`;
    const open = !!q('details.rx-val-how[open]');
    q('[data-val-how]').innerHTML = brkValHowHTML(c, X, open, pl);
  };
  render();

  // The drawer: bound once per section, reads the current build's context
  el._brkValCtx = { broker, name: BRK_BROKER.name, X, run: val.run, onChange: render, ctxOf };
  if (!el._brkValEditBound) {
    el._brkValEditBound = true;
    el.addEventListener('click', e => {
      if (e.target.closest && e.target.closest('[data-val-edit]') && el._brkValCtx) openBrkValDrawer(el._brkValCtx);
    });
  }

  // P/E charts and P/B
  const drawPe = (n, k) => {
    const b = X.bands[k], from = brkValSince(b.pe_mean), P = X.pe.filter(r => r.date >= from);
    const p = root.querySelector(`[data-val-chart="${n}"]`);
    p.querySelector('h2').textContent = peTitle(k);
    p.querySelector('.rx-meta').textContent = `mean ${fmtNum(b.pe_mean.value, 1)}× ± 1 / 2 SD ${fmtNum(b.pe_sd.value, 1)} · ${b.pe_mean.rule}`;
    root.querySelector(`[data-brk-leg="${n}"]`).innerHTML = brkValBandChart(`brk-${view}-val-${n}`, id(n), P.map(r => r.date), P.map(r => r.pe),
      b.pe_mean.value, b.pe_sd.value, x => fmtNum(x, 1) + '×', 'Consolidated TTM P/E');
  };
  peKeys.forEach((k0, i) => drawPe(`pe${i}`, pick(`pe${i}`, k0)));
  root.querySelectorAll('[data-val-cw]').forEach(sel => sel.addEventListener('change', () => {
    chartWin[sel.dataset.valCw] = sel.value;
    drawPe(sel.dataset.valCw, sel.value);
  }));
  if (pbWin) brkValPbWire(root, X, st);

  // the other brokers for the strip, loaded after the tab is up
  await Promise.all(BRK_VAL_BROKERS.filter(b => b.id !== broker).map(b => brkValOther(b.id, mode)
    .then(o => { others[b.id] = o; }, err => { others[b.id] = { error: `couldn't load: ${err.message}` }; })));
  if (BRK.val !== val || !root.isConnected) return;   // rebuilt or switched away meanwhile
  fillStrip(ctxOf());
}

// ── Inputs drawer, as the exchanges' (js/18-valuation-inputs.js openValuationDrawer) ──

// Rows: sec = section heading (open: every row in view; else its inputs in view and its figures folded under
// `fold`); key = input (a number, a date with type 'date', an SD level with type 'sd'); out = read-only figure
function brkValInputsRows(qLabel) {
  const sd = (key, label, note, opts) => ({ key, type: 'sd', label, note, opts });
  return [
    { sec: 'Inputs · saved in this browser', open: true },
    { key: 'adr', label: 'ADR estimate, ₹ Cr / day', step: 0.1, note: `broking + MTF: the estimate table's ADR for Regression and Ratio. Default: ${qLabel}'s average so far, as published; blank = no estimate (the 45 DMA table only)` },
    { out: 'vs45', label: 'ADR estimate vs 45 DMA' },
    { key: 'w0', label: 'Weight · Regression, %', step: 5 },
    { key: 'w1', label: 'Weight · Ratio Analysis, %', step: 5 },
    { key: 'w2', label: 'Weight · ADR (PAT model), %', step: 5 },
    { out: 'wSum', label: 'Weight check', note: 'should be 100 %' },
    { sec: 'SD levels · by method · saved in this browser', open: true },
    sd('regBase', 'Regression · Base', 'SD from the fitted price; the regression\'s SD is its standard error of estimate', BRK_VAL_SD_BASE),
    sd('regBand', 'Regression · Bear / Bull', 'SD either side of Base', BRK_VAL_SD_BAND),
    sd('ratBase', 'Ratio · Base', 'SD from the mean of price ÷ 45-day ADR', BRK_VAL_SD_BASE),
    sd('ratBand', 'Ratio · Bear / Bull', 'SD either side of Base', BRK_VAL_SD_BAND),
    { sec: 'ADR reference · ₹ Cr / day, broking + MTF' },
    { out: 'adr45', label: 'Current 45 DMA ADR', note: 'the latest published 45-day ADR: the 45 DMA table' },
    { out: 'qAdr', label: `${qLabel} average so far`, note: 'as published (adr_now): the default estimate' },
    { sec: 'Regression data from · saved in this browser', fold: 'Regression and ratio fit' },
    { key: 'from', type: 'date', label: 'Regression data from', note: 'closes and 45-day ADRs from this date (the 45-day ADR as the engine publishes it, over all ADR before); blank = every published day, the engine\'s own fit' },
    { out: 'first', label: 'First point in the fit' },
    { out: 'n', label: 'Days in the fit' },
    { out: 'a', label: 'Intercept a, ₹' },
    { out: 'b', label: 'Slope b, ₹ per ₹ Cr ADR' },
    { out: 'r2', label: 'R²', note: 'in-sample' },
    { out: 'se', label: 'Standard error, ₹', note: 'the regression\'s SD' },
    { out: 'rMean', label: 'Price ÷ 45-day ADR, mean ×' },
    { out: 'rSd', label: 'Price ÷ 45-day ADR, SD ×', note: 'population' },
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
    case 'adrLeg': return c.adrLeg ? `${c.adrLeg.map(x => fmtNum(x, 0)).join(' / ')} <span class="rx-vi-sub">${escHtml(c.adrFy)}${c.patOn ? ', your PAT inputs' : ''}</span>` : dash;
  }
  return dash;
}

// Value shown in an input: the ADR estimate to 2 decimals (blank: no estimate), the date as YYYY-MM-DD (blank:
// every day), an SD level as its option value
function brkValInputShown(v, key) {
  const x = v[key];
  return x == null ? '' : key === 'adr' ? String(Math.round(x * 100) / 100) : String(x);
}

// Opens the drawer on one broker's inputs. ctx: { broker, name, X, run, onChange (re-renders the tab), ctxOf }
function openBrkValDrawer(ctx) {
  const { broker, name, onChange, ctxOf } = ctx;
  const c0 = ctxOf();
  if (!c0.defaults) return;
  const rows = brkValInputsRows(c0.adrQ || 'This quarter');
  let overrides = brkValReadOverrides();
  const b = c0.bounds;
  const input = r => r.type === 'date'
    ? `<input class="rx-in rx-date-in" type="date"${b.first ? ` min="${b.first}"` : ''}${b.last ? ` max="${b.last}"` : ''} data-vd="${r.key}" aria-label="${escHtml(r.label)}">`
    : r.type === 'sd'
      ? `<select class="rx-in" data-vd="${r.key}" aria-label="${escHtml(r.label)}">${r.opts.map(o => `<option value="${o}">${r.key.endsWith('Band') ? brkValSdBand(o) : brkValSdBase(o)}</option>`).join('')}</select>`
      : `<input class="rx-in rx-num-in" type="number" step="${r.step}" inputmode="decimal" data-vd="${r.key}" aria-label="${escHtml(r.label)}">`;
  const row = r => `<div class="rx-drawer-row"><span class="rx-dl">${r.label}${r.note ? `<small>${r.note}</small>` : ''}</span>
      <span class="rx-dv">${r.key ? input(r) : `<span data-vd-out="${r.out}"></span>`}</span></div>`;
  const groups = [];
  rows.forEach(r => { if (r.sec) groups.push({ ...r, rows: [] }); else groups[groups.length - 1].rows.push(r); });
  const body = groups.map(g => {
    const shown = g.rows.filter(r => g.open || r.key);
    const folded = g.rows.filter(r => !g.open && !r.key);
    return (shown.length ? `<div class="rx-drawer-sec">${g.sec}</div>${shown.map(row).join('')}` : '')
      + (folded.length ? `<details class="rx-how"><summary>${g.fold || g.sec}</summary>${folded.map(row).join('')}</details>` : '');
  }).join('');

  const el = openRxDrawer({
    title: `${escHtml(name)} valuation inputs`,
    body: `<p class="rx-drawer-note">Saved in this browser over the defaults from the engine's run (its weights and ADR, every published day, mean ± 1 SD); the tables behind update as you type. Light-blue boxes are inputs; an amber edge marks one edited from the default.</p>
      <p class="rx-drawer-note" data-vd-locked hidden></p>
      ${body}
      <div class="rx-drawer-acts"><span data-vd-edited></span></div>`,
  });
  const q = sel => el.querySelector(sel);

  function update() {
    const c = ctxOf();
    rows.filter(r => r.out).forEach(r => {
      const n = q(`[data-vd-out="${r.out}"]`);
      if (n) n.innerHTML = brkValInputsCell(r.out, c);
    });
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
    q('[data-vd-edited]').innerHTML = c.edited.length
      ? `${rxChip(`Edited: ${c.edited.map(k => BRK_VAL_INPUT_LABELS[k]).join(', ')}`, 'edit')} <button type="button" class="rx-btn" data-vd-reset>Reset ${escHtml(name)} to the defaults</button>`
      : '<span class="rx-foot">All inputs at the defaults.</span>';
  }
  const save = () => { brkValWriteOverrides(overrides); update(); if (onChange) onChange(); };
  const showInUse = i => { i.value = brkValInputShown(ctxOf().v, i.dataset.vd); };
  const set = (key, value) => {
    const c = ctxOf();
    if (!brkValInputOk(key, value, c.bounds)) return;
    overrides = brkValSetOverride(overrides, c.defaults, broker, key, value);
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
  el.addEventListener('click', e => {
    if (!(e.target.closest && e.target.closest('[data-vd-reset]'))) return;
    overrides = { ...overrides };
    delete overrides[broker];
    save();
    el.querySelectorAll('[data-vd]').forEach(showInUse);
  });
  update();
}
