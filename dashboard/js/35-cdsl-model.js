// dashboard/js/35-cdsl-model.js — CDSL P&L model: a line-by-line port of the engine's src/engine/cdsl_model/ (brokersdashboard
// repo; the Python is the source of truth, tests/test_cdsl_model_js.py checks this file against its vectors). Pure
// calculation, no DOM. Entry point: cdslModelRun(inputs, levers, switches) -> { rows, tag, levers, switches, aux }, rows =
// { row: { period: value } } for the 9_PL_Model rows 10..62, periods 'Q1FY25'..'Q4FY30' and 'FY25'..'FY30'.
// inputs = inputs.json -> .inputs (cdslModelInputs restores the integer row keys of pl_actual); levers = overrides by lever
// name (names as in levers.py), or null for the workbook defaults; switches = { aic_source: 'm1'|'m2'|'avg',
// m2_k_choice: 'last'|'mean4'|'trend', m2_basis, costs_mode, txn_nowcast_source, ipo_mode: 'workbook'|'runrate',
// share_mode: 'flat'|'decay', residual_mode: 'flat'|'grow' }.
// Names follow the Python (snake_case kept after the cdslM prefix is camelCased); every parity quirk is kept.

const CDSLM_QUARTERS = [];
for (let fy = 25; fy <= 30; fy++) for (let q = 1; q <= 4; q++) CDSLM_QUARTERS.push('Q' + q + 'FY' + fy);
const CDSLM_FYS = ['FY25', 'FY26', 'FY27', 'FY28', 'FY29', 'FY30'];
const CDSLM_N_ACTUAL = 10; // Q1FY25..Q2FY27 are reported; Q3FY27 is the first estimate
const CDSLM_DEFAULT_SWITCHES = { aic_source: 'm1', m2_k_choice: 'last', m2_basis: 'monthly', costs_mode: 'workbook',
  txn_nowcast_source: 'typed', ipo_mode: 'workbook', share_mode: 'flat', residual_mode: 'flat' };
const CDSLM_RESIDUAL_GROWTH = 0.10; // aic_m1.RESIDUAL_GROWTH (AB, 11 Dec 2026)
const CDSLM_SHARE_STEP = 0.0215, CDSLM_SHARE_STEP_DECAY = 0.95; // aic_m1.SHARE_STEP / SHARE_STEP_DECAY (AB, 11 Dec 2026)
const CDSLM_IPO_RUNRATE_GROWTH_AFTER = 0.10; // ipo_ca.RUNRATE_GROWTH_AFTER (AB, 9 Dec 2026)
const CDSLM_SUM_ROWS = [23, 24, 25, 26, 27, 30, 31, 36, 37, 38, 39, 40, 45, 46, 47, 50];
const CDSLM_SUM_ROWS_EST_ONLY = [28, 29]; // FY27..FY30 only
const CDSLM_POINT_ROWS = [11, 13, 17, 20];
const CDSLM_BILL_YEARS = ['FY24', 'FY25', 'FY26', 'FY27']; // 1_Inputs rows 6-9 / 21-24
const CDSLM_AVG_YEARS = ['FY23', 'FY24', 'FY25', 'FY26']; // 6_Method2 columns C..F
const CDSLM_BLOCK_OF_FY = { FY27: 'H2FY27', FY28: 'FY28', FY29: 'FY29', FY30: 'FY30' };
const CDSLM_CAL_TXN = CDSLM_QUARTERS.slice(2, 10); // Q3FY25..Q2FY27 = 12_Txn rows 26..33
const CDSLM_CAL_ONLINE = CDSLM_QUARTERS.slice(1, 10); // Q2FY25..Q2FY27 = 11_Online rows 34..42
const CDSLM_CAL_IPO = [24, 25, 26].flatMap(fy => [1, 2, 3, 4].map(q => 'Q' + q + 'FY' + fy)).concat(['Q1FY27', 'Q2FY27']);
const CDSLM_CAS_HIST = ['Q3FY26', 'Q4FY26', 'Q1FY27', 'Q2FY27']; // 13_Other_Income rows 50..53

// ------------------------------------------------------------------ small helpers
// (Python dict.get / `in` / dict(...) / sum / mean helpers)
function cdslMHas(o, k) { return o != null && Object.prototype.hasOwnProperty.call(o, k); }
function cdslMGet(o, k, d) { return cdslMHas(o, k) ? o[k] : d; }
function cdslMCopy(o) { return Object.assign({}, o); }
function cdslMSum(xs) { let s = 0; for (const x of xs) s += x; return s; }
function cdslMMean(xs) { return cdslMSum(xs) / xs.length; }
function cdslMMax(keys) { let m = null; for (const k of keys) if (m === null || k > m) m = k; return m; }

// periods.fy_of: 'Q3FY27' -> 'FY27'
function cdslMFyOf(q) { return q.slice(2); }
// periods.quarters_of_fy
function cdslMQuartersOfFy(fy) { return CDSLM_QUARTERS.filter(k => k.endsWith(fy)); }
// periods.quarter_end_date: Q1FY25 -> '2024-06-30'
function cdslMQuarterEndDate(q) {
  const qn = Number(q[1]), fy = 2000 + Number(q.slice(4));
  const month = { 1: 6, 2: 9, 3: 12, 4: 3 }[qn];
  const year = qn === 4 ? fy : fy - 1;
  const day = { 3: 31, 6: 30, 9: 30, 12: 31 }[month];
  return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}
// inputs.inputs_from_json: JSON turns the integer P&L row keys of pl_actual into text; objects coerce them back anyway,
// so this only returns a shallow copy (kept so callers have the same call as the Python)
function cdslModelInputs(doc) { return Object.assign({}, doc); }

// ------------------------------------------------------------------ stats.py
// stats.ols: INTERCEPT, SLOPE, RSQ, STEYX (STEYX divides by n-2)
function cdslMOls(xs, ys) {
  const n = xs.length;
  if (n !== ys.length || n < 3) throw new Error('need at least 3 paired points');
  const mx = cdslMSum(xs) / n, my = cdslMSum(ys) / n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sxx += Math.pow(xs[i] - mx, 2); syy += Math.pow(ys[i] - my, 2); sxy += (xs[i] - mx) * (ys[i] - my); }
  const slope = sxy / sxx;
  return { intercept: my - slope * mx, slope, rsq: (sxy * sxy) / (sxx * syy),
    steyx: Math.sqrt((syy - sxy * sxy / sxx) / (n - 2)), n };
}

// ------------------------------------------------------------------ aic_m1.py (dashboard method 1, holders)
// aic_m1._fy_num
function cdslMFyNum(fy) { return parseInt(fy.slice(2), 10); }

// aic_m1.mkt_series: 8a rows 6..50
function cdslMMktSeries(inputs) {
  return inputs.mkt_dates.map((d, i) => {
    let h = inputs.holders_qe_cr[d];
    if (h == null) h = inputs.holders_typed_cr[d];
    return { row: 6 + i, date: d, close: inputs.nifty500_close[d], holders_cr: h == null ? null : h };
  });
}
// aic_m1._derived: 8a L (holder growth QoQ), O (Nifty QoQ), R (trailing 4Q), S (R of the prior row)
function cdslMDerived(series) {
  const n = series.length, L = Array(n).fill(null), O = Array(n).fill(null), R = Array(n).fill(null), S = Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (i >= 1) {
      O[i] = series[i].close / series[i - 1].close - 1;
      if (series[i].holders_cr !== null && series[i - 1].holders_cr !== null) L[i] = series[i].holders_cr / series[i - 1].holders_cr - 1;
    }
    if (i >= 4) R[i] = series[i].close / series[i - 4].close - 1;
    if (i >= 1 && R[i - 1] !== null) S[i] = R[i - 1];
  }
  return [L, O, R, S];
}
// aic_m1.holder_equation: 9a B7 (a), B8 (b), B9 (R2); QUIRK_FIXED_REG_WINDOW
function cdslMHolderEquation(inputs) {
  const series = cdslMMktSeries(inputs);
  const [L, , , S] = cdslMDerived(series);
  const gate = inputs.typed_in_formula.holder_regression_first_date;
  const ys = [], xs = [];
  series.forEach((rec, i) => {
    if (rec.row < 8 || rec.row > 50) return;
    if (rec.date >= gate && L[i] !== null && S[i] !== null) { ys.push(L[i]); xs.push(S[i]); }
  });
  const fit = cdslMOls(xs, ys);
  return { a: fit.intercept, b: fit.slope, r2: fit.rsq, n: fit.n };
}
// aic_m1.actual_market_rows: P&L rows 10-14 for an actual quarter
function cdslMActualMarketRows(inputs, qkey) {
  const series = cdslMMktSeries(inputs);
  const [L, O, , S] = cdslMDerived(series);
  const i = series.map(r => r.date).indexOf(cdslMQuarterEndDate(qkey));
  return { 10: O[i], 11: series[i].close, 12: S[i], 13: series[i].holders_cr, 14: L[i] };
}
// aic_m1.monthly_share: 5_CDSL_Share col E
function cdslMMonthlyShare(inputs) {
  const out = {};
  for (const d of Object.keys(inputs.cdsl_bo_lakh)) {
    const c = inputs.cdsl_bo_lakh[d], n = inputs.nsdl_lakh[d];
    out[d] = (c != null && n != null) ? c / (c + n) : null;
  }
  return out;
}
// aic_m1.share_by_fy: 5_CDSL_Share C62:C66, simple average of the monthly shares, blank months dropped
function cdslMShareByFy(inputs) {
  const sh = cdslMMonthlyShare(inputs), acc = {};
  for (const d of Object.keys(sh)) {
    if (sh[d] === null) continue;
    const k = inputs.cdsl_share_fy_key[d];
    (acc[k] = acc[k] || []).push(sh[d]);
  }
  const out = {};
  for (const fy of Object.keys(acc)) out[fy] = { months: acc[fy].length, share: cdslMSum(acc[fy]) / acc[fy].length };
  return out;
}
// aic_m1.avg_holders: 6_Method2 row 13
function cdslMAvgHolders(inputs, avgFy) {
  const n = cdslMFyNum(avgFy);
  const ds = [cdslMQuarterEndDate('Q4FY' + (n - 1))].concat([1, 2, 3, 4].map(q => cdslMQuarterEndDate('Q' + q + 'FY' + n)));
  const h = ds.map(d => inputs.holders_qe_cr[d]);
  return (0.5 * h[0] + h[1] + h[2] + h[3] + 0.5 * h[4]) / 4;
}
// aic_m1.avg_holders_fy27_to_date: 6_Method2!G13, QUIRK_FY27_AVG_SHAPE
function cdslMAvgHoldersFy27ToDate(inputs) {
  const h = inputs.holders_qe_cr;
  return (0.5 * h['2026-03-31'] + h['2026-06-30'] + 0.5 * h['2026-09-30']) / 2;
}
// aic_m1.aic_and_residual: 1_Inputs F14:F17, F21:F24; QUIRK_FY27_BILL_514
function cdslMAicAndResidual(inputs) {
  const q = inputs.aic_quarterly_cr, fac = inputs.typed_in_formula.fy27_aic_annualisation_factor;
  const aic = { FY24: cdslMSum(q.FY24), FY25: cdslMSum(q.FY25), FY26: cdslMSum(q.FY26), FY27: (q.FY27[0] + q.FY27[1]) * fac };
  const tariff = inputs.tariff_rs_per_folio, res = {}, folio = {};
  for (const fy of CDSLM_BILL_YEARS) { res[fy] = aic[fy] - inputs.billed_folios_cr[fy] * tariff; folio[fy] = inputs.billed_folios_cr[fy] * tariff; }
  return { aic, residual: res, folio_aic: folio };
}
// aic_m1.calibration: 6_Method2 rows 13, 18-21
function cdslMCalibrationM1(inputs) {
  const shares = cdslMShareByFy(inputs);
  const out = { avg_holders: {}, billed: {}, m: {}, share: {}, k: {} };
  CDSLM_AVG_YEARS.forEach((avgFy, i) => {
    const billFy = CDSLM_BILL_YEARS[i];
    out.avg_holders[avgFy] = cdslMAvgHolders(inputs, avgFy);
    out.billed[avgFy] = inputs.billed_folios_cr[billFy];
    out.m[avgFy] = out.billed[avgFy] / out.avg_holders[avgFy];
    out.share[avgFy] = shares[avgFy].share;
    out.k[avgFy] = out.m[avgFy] / out.share[avgFy];
  });
  out.avg_holders.FY27 = cdslMAvgHoldersFy27ToDate(inputs);
  out.share.FY27 = shares.FY27.share;
  return out;
}
// aic_m1.walk_forward: 6_Method2 rows 27-39 and 44-49, keyed by bill year
function cdslMWalkForward(inputs) {
  const cal = cdslMCalibrationM1(inputs), ar = cdslMAicAndResidual(inputs), tariff = inputs.tariff_rs_per_folio, out = {};
  for (const [billFy, t, tprev, tprev2] of [['FY25', 'FY24', 'FY23', null], ['FY26', 'FY25', 'FY24', 'FY23'], ['FY27', 'FY26', 'FY25', 'FY24']]) {
    const pred = cal.avg_holders[t] * cal.share[t] * cal.k[tprev];
    const actual = inputs.billed_folios_cr[billFy];
    const aicPred = pred * tariff + ar.residual[t];
    const rec = { avg_holders: cal.avg_holders[t], share: cal.share[t], k_prev: cal.k[tprev], pred_folios: pred, actual_folios: actual,
      folio_error: pred / actual - 1, pred_aic_folio_part: pred * tariff, residual_prev: ar.residual[t], pred_aic: aicPred,
      reported_aic: ar.aic[billFy], aic_error: aicPred / ar.aic[billFy] - 1 };
    const va = cal.avg_holders[t] * cal.m[tprev];
    rec.variant_a_pred = va; rec.variant_a_error = va / actual - 1;
    if (tprev2 !== null) {
      const vb = cal.avg_holders[t] * (2 * cal.m[tprev] - cal.m[tprev2]);
      rec.variant_b_pred = vb; rec.variant_b_error = vb / actual - 1;
    }
    out[billFy] = rec;
  }
  out.mae_folios = cdslMSum(['FY25', 'FY26', 'FY27'].map(f => Math.abs(out[f].folio_error))) / 3;
  out.mae_aic = cdslMSum(['FY25', 'FY26', 'FY27'].map(f => Math.abs(out[f].aic_error))) / 3;
  return out;
}
// aic_m1.trended_k_backtest: map 6.1 trended-k back-test (multiplicative, as the P&L)
function cdslMTrendedKBacktest(inputs) {
  const cal = cdslMCalibrationM1(inputs), out = {};
  for (const [billFy, t, t1, t2] of [['FY26', 'FY25', 'FY24', 'FY23'], ['FY27', 'FY26', 'FY25', 'FY24']]) {
    const pred = cal.avg_holders[t] * cal.share[t] * cal.k[t1] * (cal.k[t1] / cal.k[t2]);
    const actual = inputs.billed_folios_cr[billFy];
    out[billFy] = { pred_folios: pred, actual_folios: actual, error: pred / actual - 1 };
  }
  return out;
}
// aic_m1.nowcast_fy28: 6_Method2!G13 x G20 x F21 (7_FY28_Estimate B5*B6*B7)
function cdslMNowcastFy28M1(inputs, residual) {
  const cal = cdslMCalibrationM1(inputs);
  const folios = cal.avg_holders.FY27 * cal.share.FY27 * cal.k.FY26;
  const res = residual == null ? cdslMAicAndResidual(inputs).residual.FY27 : residual;
  return { folios, aic: folios * inputs.tariff_rs_per_folio + res };
}
// aic_m1.levers: 9a B7:B12, B14:B16
function cdslMLeversM1(inputs, ov) {
  ov = ov || {};
  const eq = cdslMHolderEquation(inputs), cal = cdslMCalibrationM1(inputs), ar = cdslMAicAndResidual(inputs);
  const L = { a: eq.a, b: eq.b, r2: eq.r2, n_regression_points: eq.n, share: cal.share.FY27, k: cal.k.FY26,
    k_growth: cal.k.FY26 / cal.k.FY25 - 1, tariff: inputs.tariff_rs_per_folio, residual: ar.residual.FY27,
    billed_folios_fy27: inputs.billed_folios_cr.FY27,
    share_step: CDSLM_SHARE_STEP, share_step_decay: CDSLM_SHARE_STEP_DECAY, // share_mode 'decay' only
    residual_growth: CDSLM_RESIDUAL_GROWTH }; // residual_mode 'grow' only
  for (const key of Object.keys(L)) if (cdslMHas(ov, key)) L[key] = ov[key];
  return L;
}
// aic_m1.share_path: CDSL share by HOLDER year FY27..FY30 (FY27 feeds the FY28 bill); 'flat' = the workbook
function cdslMSharePath(L, mode) {
  mode = mode || 'flat';
  if (mode !== 'flat' && mode !== 'decay') throw new Error("share_mode '" + mode + "' (known: flat, decay)");
  const out = { FY27: L.share };
  let s = L.share, step = L.share_step;
  for (const fy of ['FY28', 'FY29', 'FY30']) {
    if (mode === 'decay') { s = s + step; step = step * L.share_step_decay; }
    out[fy] = s;
  }
  return out;
}
// aic_m1.residual_path: residual by BILL year FY28..FY30; 'flat' = the workbook (the FY27 residual every year)
function cdslMResidualPath(L, mode) {
  mode = mode || 'flat';
  if (mode !== 'flat' && mode !== 'grow') throw new Error("residual_mode '" + mode + "' (known: flat, grow)");
  const g = mode === 'grow' ? L.residual_growth : 0.0, out = {};
  ['FY28', 'FY29', 'FY30'].forEach((fy, i) => { out[fy] = L.residual * Math.pow(1 + g, i + 1); });
  return out;
}
// aic_m1.build_rows: rows 10-15, 17-21 and 23 (method-1 AIC) for all 24 quarters
function cdslMBuildRowsM1(inputs, L, nifty_view, shareMode, residualMode) {
  const view = nifty_view != null ? nifty_view : inputs.nifty_view, shp = cdslMSharePath(L, shareMode), rp = cdslMResidualPath(L, residualMode);
  const ar = cdslMAicAndResidual(inputs), cal = cdslMCalibrationM1(inputs);
  const rows = {};
  for (const r of [10, 11, 12, 13, 14, 15, 17, 18, 19, 20, 21, 23]) rows[r] = {};
  const tariff = L.tariff, pla = inputs.pl_actual, Q = CDSLM_QUARTERS;
  for (let i = 0; i < CDSLM_N_ACTUAL; i++) {
    const k = Q[i], m = cdslMActualMarketRows(inputs, k);
    for (const r of [10, 11, 12, 13, 14]) rows[r][k] = m[r];
    const fy = cdslMFyOf(k);
    const bill = (fy === 'FY25' || fy === 'FY26') ? inputs.billed_folios_cr[fy] : L.billed_folios_fy27;
    rows[17][k] = bill;
    rows[18][k] = bill * tariff;
    rows[19][k] = ar.residual[fy];
    rows[20][k] = ar.aic[fy];
    rows[21][k] = cal.k[{ FY25: 'FY24', FY26: 'FY25', FY27: 'FY26' }[fy]];
    rows[23][k] = pla[23][k].value;
  }
  rows[15].Q4FY26 = (0.5 * rows[13].Q4FY25 + rows[13].Q1FY26 + rows[13].Q2FY26 + rows[13].Q3FY26 + 0.5 * rows[13].Q4FY26) / 4;
  for (let i = CDSLM_N_ACTUAL; i < Q.length; i++) {
    const k = Q[i], p1 = Q[i - 1], p5 = Q[i - 5], fy = cdslMFyOf(k);
    rows[10][k] = view[k];
    rows[11][k] = rows[11][p1] * (1 + rows[10][k]);
    rows[12][k] = rows[11][p1] / rows[11][p5] - 1;
    rows[13][k] = rows[13][p1] * (1 + L.a + L.b * rows[12][k]);
    rows[14][k] = rows[13][k] / rows[13][p1] - 1;
    if (k.startsWith('Q4')) { // FY average of THIS FY, held in the Q4 column only
      const q = cdslMQuartersOfFy(fy);
      rows[15][k] = (0.5 * rows[13][Q[i - 4]] + rows[13][q[0]] + rows[13][q[1]] + rows[13][q[2]] + 0.5 * rows[13][k]) / 4;
    }
    if (fy === 'FY27') {
      rows[17][k] = L.billed_folios_fy27;
      rows[19][k] = ar.residual.FY27; // QUIRK: two routes to 87.97
      rows[20][k] = ar.aic.FY27; // QUIRK_FY27_BILL_514
      rows[21][k] = cal.k.FY26;
    } else {
      const prevQ4 = 'Q4FY' + (parseInt(fy.slice(2), 10) - 1); // QUIRK_ROW17_ANCHORS
      const expo = inputs.typed_in_formula.k_growth_exponent_by_fy[fy]; // QUIRK_K_EXPONENT_TYPED
      rows[21][k] = L.k * Math.pow(1 + L.k_growth, expo);
      rows[17][k] = rows[15][prevQ4] * shp[prevQ4.slice(2)] * rows[21][k]; // holder year = FY before the bill
      rows[19][k] = rp[fy];
    }
    rows[18][k] = rows[17][k] * tariff;
    if (fy !== 'FY27') rows[20][k] = rows[18][k] + rows[19][k];
    rows[23][k] = fy === 'FY27' ? rows[23].Q2FY27 : rows[20][k] / 4; // N23, O23 = $M$23
  }
  return rows;
}

// ------------------------------------------------------------------ aic_m2.py (dashboard method 2, BO accounts)
// aic_m2.month_end: ISO date of the last day of a month
function cdslMMonthEnd(year, month) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(dim).padStart(2, '0');
}
// aic_m2.fy_month_ends: Apr..Mar month-end dates of a FY
function cdslMFyMonthEnds(fy) {
  const y = 2000 + cdslMFyNum(fy), out = [];
  for (let m = 4; m <= 12; m++) out.push(cdslMMonthEnd(y - 1, m));
  for (const m of [1, 2, 3]) out.push(cdslMMonthEnd(y, m));
  return out;
}
// aic_m2.avg_monthly: (0.5*Mar(t-1) + Apr..Feb + 0.5*Mar(t)) / 12
function cdslMAvgMonthly(bo, fy) {
  const ds = cdslMFyMonthEnds(fy), prevMar = cdslMMonthEnd(2000 + cdslMFyNum(fy) - 1, 3);
  return (0.5 * bo[prevMar] + cdslMSum(ds.slice(0, 11).map(d => bo[d])) + 0.5 * bo[ds[11]]) / 12;
}
// aic_m2.avg_quarter_end: mean of Jun, Sep, Dec, Mar month-ends
function cdslMAvgQuarterEnd(bo, fy) {
  const ds = cdslMFyMonthEnds(fy);
  return cdslMSum([ds[2], ds[5], ds[8], ds[11]].map(d => bo[d])) / 4;
}
// aic_m2.avg_to_date: partial FY average, half weight on the opening Mar and on the last month
function cdslMAvgToDate(bo, fy, lastDate) {
  const ds = cdslMFyMonthEnds(fy).filter(d => d <= lastDate);
  const pts = [cdslMMonthEnd(2000 + cdslMFyNum(fy) - 1, 3)].concat(ds), n = pts.length - 1;
  return (0.5 * bo[pts[0]] + cdslMSum(pts.slice(1, -1).map(d => bo[d])) + 0.5 * bo[pts[pts.length - 1]]) / n;
}
// aic_m2.avg_flat: last actual month carried flat to the end of the FY
function cdslMAvgFlat(bo, fy, lastDate) {
  const full = cdslMCopy(bo);
  for (const d of cdslMFyMonthEnds(fy)) if (d > lastDate) full[d] = bo[lastDate];
  return cdslMAvgMonthly(full, fy);
}
// aic_m2._avg
function cdslMAvgBasis(bo, fy, basis) { return basis === 'monthly' ? cdslMAvgMonthly(bo, fy) : cdslMAvgQuarterEnd(bo, fy); }
// aic_m2.calibrate_k: avg accounts and k (folios per account) for FY23..FY26
function cdslMCalibrateK(m2, basis) {
  const bo = m2.bo_accounts_monthly_lakh, avg = {}, k = {};
  for (const fy of CDSLM_AVG_YEARS) avg[fy] = cdslMAvgBasis(bo, fy, basis || 'monthly');
  CDSLM_AVG_YEARS.forEach((fy, i) => { k[fy] = m2.billed_folios_cr[CDSLM_BILL_YEARS[i]] * 100 / avg[fy]; });
  return { avg, k };
}
// aic_m2.residuals: reported AIC - billed x tariff, by bill year
function cdslMResiduals(m2, tariff) {
  const out = {};
  for (const fy of CDSLM_BILL_YEARS) out[fy] = m2.reported_aic_cr[fy] - m2.billed_folios_cr[fy] * tariff;
  return out;
}
// aic_m2.k_rule: k used for bill B (a_last, b_mean, c_trend)
function cdslMKRule(rule, k, billFy) {
  const b = cdslMFyNum(billFy), k1 = k['FY' + (b - 2)];
  if (rule === 'a_last') return k1;
  if (rule === 'b_mean') { const known = []; for (let y = 23; y < b - 1; y++) known.push('FY' + y); return cdslMSum(known.map(f => k[f])) / known.length; }
  if (rule === 'c_trend') return 2 * k1 - k['FY' + (b - 3)];
  throw new Error(rule);
}
// aic_m2.backtest: back-test rows of the CSV, keyed 'rule|bill_fy' (the Python key is the tuple (rule, bill_fy))
function cdslMBacktestM2(m2, tariff, basis) {
  const cal = cdslMCalibrateK(m2, basis), res = cdslMResiduals(m2, tariff), out = {};
  for (const [rule, bills] of [['a_last', ['FY25', 'FY26', 'FY27']], ['b_mean', ['FY26', 'FY27']], ['c_trend', ['FY26', 'FY27']]]) {
    for (const b of bills) {
      const t = 'FY' + (cdslMFyNum(b) - 1), kk = cdslMKRule(rule, cal.k, b);
      const folios = cal.avg[t] * kk / 100, actual = m2.billed_folios_cr[b], aic = folios * tariff + res[t], rep = m2.reported_aic_cr[b];
      out[rule + '|' + b] = { k: kk, avg: cal.avg[t], folios, actual_folios: actual, folio_error: folios / actual - 1, aic,
        reported_aic: rep, aic_error: aic / rep - 1 };
    }
  }
  return out;
}
// aic_m2.nowcast_fy28: to-date and flat variants x a_last / b_mean / c_trend; keys 'rule|variant'
function cdslMNowcastFy28M2(m2, tariff) {
  const bo = m2.bo_accounts_monthly_lakh, last = cdslMMax(Object.keys(bo)), cal = cdslMCalibrateK(m2, 'monthly');
  const res27 = cdslMResiduals(m2, tariff).FY27;
  const avgs = { to_date: cdslMAvgToDate(bo, 'FY27', last), flat: cdslMAvgFlat(bo, 'FY27', last) };
  const k = cal.k;
  const ks = { a_last: k.FY26, b_mean: cdslMSum(Object.values(k)) / 4, c_trend: 2 * k.FY26 - k.FY25 };
  const out = { avg: avgs, k: ks, last_month: last };
  for (const v of Object.keys(avgs)) for (const rule of Object.keys(ks)) {
    const f = avgs[v] * ks[rule] / 100;
    out[rule + '|' + v] = { folios: f, aic: f * tariff + res27 };
  }
  return out;
}
// aic_m2.project_month_ends: ASSUMPTION (Tusk, pending AB, 4 Dec 2026) geometric interpolation of month-end accounts
function cdslMProjectMonthEnds(bo, quarterEndAccounts) {
  const out = cdslMCopy(bo), last = cdslMMax(Object.keys(bo));
  const anchors = [[last, bo[last]]].concat(Object.keys(quarterEndAccounts).sort().map(d => [d, quarterEndAccounts[d]]));
  for (let j = 0; j + 1 < anchors.length; j++) {
    const [d0, a0] = anchors[j], [d1, a1] = anchors[j + 1];
    const y0 = parseInt(d0.slice(0, 4), 10), m0 = parseInt(d0.slice(5, 7), 10);
    const y1 = parseInt(d1.slice(0, 4), 10), m1 = parseInt(d1.slice(5, 7), 10);
    const n = (y1 - y0) * 12 + (m1 - m0);
    for (let i = 1; i <= n; i++) {
      let mm = m0 + i;
      const yy = y0 + Math.floor((mm - 1) / 12);
      mm = (mm - 1) % 12 + 1;
      out[cdslMMonthEnd(yy, mm)] = a0 * Math.pow(a1 / a0, i / n);
    }
  }
  return out;
}
// aic_m2.k_choice: k applied to bills FY28..FY30
function cdslMKChoice(m2, choice, basis) {
  const k = cdslMCopy(cdslMCalibrateK(m2, basis || 'monthly').k), out = {};
  if (choice === 'last') { for (const b of ['FY28', 'FY29', 'FY30']) out[b] = k.FY26; }
  else if (choice === 'mean4') { const m4 = cdslMSum(CDSLM_AVG_YEARS.map(f => k[f])) / 4; for (const b of ['FY28', 'FY29', 'FY30']) out[b] = m4; }
  else if (choice === 'trend') {
    for (const b of ['FY28', 'FY29', 'FY30']) {
      const y = cdslMFyNum(b), kb = 2 * k['FY' + (y - 2)] - k['FY' + (y - 3)];
      out[b] = kb; k['FY' + (y - 1)] = kb; // the estimate of k(FY y-1) feeds the next year's trend
    }
  } else throw new Error(choice);
  return out;
}
// aic_m2.project_bills: bills FY28..FY30 (no oracle)
function cdslMProjectBills(m2, quarterEndAccounts, tariff, residual, choice) {
  const bo = cdslMProjectMonthEnds(m2.bo_accounts_monthly_lakh, quarterEndAccounts), ks = cdslMKChoice(m2, choice || 'last'), out = {};
  for (const b of ['FY28', 'FY29', 'FY30']) {
    const t = 'FY' + (cdslMFyNum(b) - 1), a = cdslMAvgMonthly(bo, t), f = a * ks[b] / 100;
    const r = residual != null && typeof residual === 'object' ? residual[b] : residual; // {bill FY: residual} or one value
    out[b] = { avg_accounts: a, k: ks[b], folios: f, aic: f * tariff + r };
  }
  return out;
}
// aic_m2.aic_by_source: P&L AIC (and folios) per FY by source 'm1' | 'm2' | 'avg'
function cdslMAicBySource(source, m1ByFy, m2ByFy) {
  const out = {};
  for (const fy of Object.keys(m1ByFy)) {
    if (source === 'm1') out[fy] = cdslMCopy(m1ByFy[fy]);
    else if (source === 'm2') out[fy] = cdslMCopy(m2ByFy[fy]);
    else if (source === 'avg') out[fy] = { folios: (m1ByFy[fy].folios + m2ByFy[fy].folios) / 2, aic: (m1ByFy[fy].aic + m2ByFy[fy].aic) / 2 };
    else throw new Error(source);
  }
  return out;
}

// ------------------------------------------------------------------ txn.py (12_Txn_Charges, row 24)
// txn.nowcast: 9a B22, B24
function cdslMTxnNowcast(inputs) {
  const n = inputs.txn_nowcast, avg = (n.qtd_txn_cr - n.muhurat_cr) / n.regular_sessions_done;
  return { avg_per_session: avg, quarter_estimate: n.qtd_txn_cr + avg * n.regular_sessions_left };
}
// txn.calibration: rows 26-33
function cdslMTxnCalibration(inputs) {
  const rate = inputs.txn.rs_per_debit, rows = [];
  for (const q of CDSLM_CAL_TXN) {
    const b = inputs.pl_actual[24][q].value, c = b * 10 / rate, d = inputs.pl_actual[62][q].value / 10;
    rows.push({ quarter: q, charges: b, debits: c, accounts_mn: d, debits_per_account: c / d });
  }
  rows.forEach((r, i) => { r.yoy = i >= 4 ? r.debits_per_account / rows[i - 4].debits_per_account - 1 : null; });
  return rows;
}
// txn.levers
function cdslMLeversTxn(inputs, ov) {
  ov = ov || {};
  const cal = cdslMTxnCalibration(inputs), nc = cdslMTxnNowcast(inputs);
  const raw = cdslMSum(cal.slice(4, 8).map(r => r.yoy)) / 4; // H30:H33
  const L = {};
  L.txn_nowcast_avg_session = cdslMGet(ov, 'txn_nowcast_avg_session', nc.avg_per_session);
  L.txn_q3fy27_nowcast = cdslMGet(ov, 'txn_q3fy27_nowcast', nc.quarter_estimate);
  L.txn_rs_per_debit = cdslMGet(ov, 'txn_rs_per_debit', inputs.txn.rs_per_debit);
  L.txn_drift_raw = cdslMGet(ov, 'txn_drift_raw', raw);
  L.txn_drift = cdslMGet(ov, 'txn_drift', L.txn_drift_raw / inputs.typed_in_formula.txn_drift_divisor);
  return L;
}
// txn.project: rows 16-19 for the 14 estimate quarters
function cdslMTxnProject(inputs, L, accountsLakh) {
  const rate = L.txn_rs_per_debit, drift = L.txn_drift, cal = cdslMTxnCalibration(inputs), calDpa = {};
  for (const r of cal) calDpa[r.quarter] = r.debits_per_account;
  const out = { 16: {}, 17: {}, 18: {}, 19: {} };
  CDSLM_QUARTERS.slice(CDSLM_N_ACTUAL).forEach((q, i) => {
    out[16][q] = accountsLakh[q] / 10;
    if (i === 0) { // D: Q3FY27 back-solved from the nowcast
      out[19][q] = L.txn_q3fy27_nowcast;
      out[18][q] = out[19][q] * 10 / rate;
      out[17][q] = out[18][q] / out[16][q];
    } else {
      const base = i <= 3 ? calDpa[['Q4FY26', 'Q1FY27', 'Q2FY27'][i - 1]] : out[17][CDSLM_QUARTERS[CDSLM_N_ACTUAL + i - 4]];
      out[17][q] = base * (1 + drift);
      out[18][q] = out[16][q] * out[17][q];
      out[19][q] = out[18][q] * rate / 10;
    }
  });
  return out;
}

// ------------------------------------------------------------------ ipo_ca.py (10_IPO_CA, row 25)
// ipo_ca.main_board_count_by_quarter: SUMIFS($C$121:$C$163, $B$121:$B$163, key)
function cdslMMainBoardCount(inputs, qkey) {
  return cdslMSum(inputs.ipo.monthly.filter(r => r.quarter === qkey).map(r => r.main_board_count));
}
// ipo_ca.demerger_fees_by_quarter: holders x share x Rs per record / 10^7
function cdslMDemergerFees(inputs, qkey, share, fee) {
  const f = fee == null ? inputs.ipo.fee_per_record_rs : fee;
  return cdslMSum(inputs.ipo.demergers.filter(d => d.quarter === qkey).map(d => d.holders * share * f / Math.pow(10, 7)));
}
// ipo_ca.calibration: rows 48-61 and the fit C63:C67
function cdslMIpoCalibration(inputs, share, fee) {
  const ip = inputs.ipo, rows = [], xs = [], ys = [];
  for (const q of CDSLM_CAL_IPO) {
    let bo, rev;
    if (cdslMHas(ip.calibration_typed_fy24, q)) { const t = ip.calibration_typed_fy24[q]; bo = t.bo_accounts_lakh; rev = t.ipo_ca_revenue_cr; }
    else { bo = inputs.pl_actual[62][q].value; rev = inputs.pl_actual[25][q].value; }
    const cnt = cdslMMainBoardCount(inputs, q), dem = cdslMDemergerFees(inputs, q, share, fee), h = rev - dem, x = cnt * bo / 1000;
    rows.push({ quarter: q, main_board_ipos: cnt, bo_lakh: bo, revenue: rev, demerger: dem, revenue_ex_demerger: h, ipos_x_accounts: x });
    xs.push(x); ys.push(h);
  }
  const fit = cdslMOls(xs, ys);
  return { rows, intercept: fit.intercept, slope: fit.slope, rsq: fit.rsq, steyx: fit.steyx, n: fit.n };
}
// ipo_ca.seasonality: B12:B15, share of FY24-FY26 main-board IPOs in Q1..Q4
function cdslMSeasonality(inputs) {
  const cnt = {};
  for (const q of CDSLM_CAL_IPO.slice(0, 12)) cnt[q] = cdslMMainBoardCount(inputs, q);
  const total = cdslMSum(Object.values(cnt));
  return [1, 2, 3, 4].map(n => cdslMSum([24, 25, 26].map(fy => cnt['Q' + n + 'FY' + fy])) / total);
}
// ipo_ca.levers: levers of 10_IPO_CA; share = final 9a B10 (the demerger coupling)
function cdslMLeversIpo(inputs, share, ov) {
  ov = ov || {};
  const ann = inputs.ipo.annual_main_board_count, t = inputs.typed_in_formula;
  const fee = cdslMGet(ov, 'ipo_fee_per_record', inputs.ipo.fee_per_record_rs);
  const cal = cdslMIpoCalibration(inputs, share, fee), L = {};
  L.ipo_growth_fy27 = cdslMGet(ov, 'ipo_growth_fy27', Math.pow(ann.FY26 / ann.FY23, 1.0 / t.ipo_cagr_years_fy27) - 1);
  L.ipo_growth_after = cdslMGet(ov, 'ipo_growth_after', Math.pow(ann.FY26 / ann.FY22, 1.0 / t.ipo_cagr_years_after) - 1);
  L.ipo_base = cdslMGet(ov, 'ipo_base', cal.intercept);
  L.ipo_slope = cdslMGet(ov, 'ipo_slope', cal.slope);
  L.ipo_seasonality = cdslMGet(ov, 'ipo_seasonality', cdslMSeasonality(inputs));
  L.ipo_fee_per_record = fee;
  L.ipo_h1_actual = cdslMGet(ov, 'ipo_h1_actual', cdslMMainBoardCount(inputs, 'Q1FY27') + cdslMMainBoardCount(inputs, 'Q2FY27'));
  L.ipo_fy26_count = cdslMGet(ov, 'ipo_fy26_count', ann.FY26);
  L.ipo_appetite = cdslMGet(ov, 'ipo_appetite', cdslMCopy(inputs.ipo.appetite_factor));
  // ipo_mode 'runrate' only (no effect on the workbook run); null when inputs.json predates the listings file
  L.ipo_q3fy27_count = cdslMGet(ov, 'ipo_q3fy27_count', inputs.ipo.q3fy27_listings ? inputs.ipo.q3fy27_listings.count : null);
  L.ipo_runrate_growth_after = cdslMGet(ov, 'ipo_runrate_growth_after', CDSLM_IPO_RUNRATE_GROWTH_AFTER);
  return L;
}
// ipo_ca.annual_counts: C24:F24
function cdslMAnnualCounts(L) {
  let c = L.ipo_fy26_count * (1 + L.ipo_growth_fy27);
  const out = { FY27: c };
  for (const fy of ['FY28', 'FY29', 'FY30']) { c = c * (1 + L.ipo_growth_after); out[fy] = c; }
  return out;
}
// ipo_ca.annual_counts_runrate: FY27 = H1 actual + Q3 known listings + Q4 from the Q3 run-rate; then ipo_runrate_growth_after
function cdslMAnnualCountsRunrate(L) {
  const s = L.ipo_seasonality, q3 = L.ipo_q3fy27_count, q4 = q3 * s[3] / s[2];
  let c = L.ipo_h1_actual + q3 + q4;
  const out = { FY27: c };
  for (const fy of ['FY28', 'FY29', 'FY30']) { c = c * (1 + L.ipo_runrate_growth_after); out[fy] = c; }
  return [out, { Q3FY27: q3, Q4FY27: q4 }];
}
// ipo_ca.project: rows 34-41 for the 14 estimate quarters; mode 'workbook' | 'runrate'
function cdslMIpoProject(inputs, L, accountsLakh, share, mode) {
  mode = mode || 'workbook';
  if (mode !== 'workbook' && mode !== 'runrate') throw new Error("ipo_mode '" + mode + "' (known: workbook, runrate)");
  if (mode === 'runrate' && L.ipo_q3fy27_count == null) throw new Error('ipo_mode runrate needs inputs.ipo.q3fy27_listings');
  const s = L.ipo_seasonality, out = {};
  let ann, fy27q = null;
  if (mode === 'runrate') [ann, fy27q] = cdslMAnnualCountsRunrate(L); else ann = cdslMAnnualCounts(L);
  for (let r = 34; r <= 41; r++) out[r] = {};
  for (const q of CDSLM_QUARTERS.slice(CDSLM_N_ACTUAL)) {
    const fy = cdslMFyOf(q), qn = Number(q[1]);
    if (fy27q && cdslMHas(fy27q, q)) out[34][q] = fy27q[q];
    else if (fy === 'FY27') out[34][q] = (ann.FY27 - L.ipo_h1_actual) * s[qn - 1] / (s[2] + s[3]); // QUIRK_IPO_H1_ACTUAL
    else out[34][q] = ann[fy] * s[qn - 1];
    out[35][q] = accountsLakh[q];
    out[36][q] = L.ipo_slope * out[35][q] / 1000;
    out[37][q] = L.ipo_appetite[fy];
    out[38][q] = out[34][q] * out[36][q] * out[37][q];
    out[39][q] = L.ipo_base;
    out[40][q] = cdslMSum(inputs.ipo.demergers.filter(d => d.quarter === q).map(d => d.holders * share * L.ipo_fee_per_record / Math.pow(10, 7)));
    out[41][q] = out[38][q] + out[39][q] + out[40][q];
  }
  return out;
}

// ------------------------------------------------------------------ online.py (11_Online_Data, rows 26 and 62)
// online.industry_accounts: 5_CDSL_Share C + D at a month-end (lakh)
function cdslMIndustryAccounts(inputs, date) { return inputs.cdsl_bo_lakh[date] + inputs.nsdl_lakh[date]; }
// online.calibration: rows 34-42 and the OLS fit
function cdslMOnlineCalibration(inputs) {
  const rows = [], xs = [], ys = [];
  for (const q of CDSLM_CAL_ONLINE) {
    const i = CDSLM_QUARTERS.indexOf(q);
    const c = cdslMIndustryAccounts(inputs, cdslMQuarterEndDate(q)), prev = cdslMIndustryAccounts(inputs, cdslMQuarterEndDate(CDSLM_QUARTERS[i - 1]));
    const e = inputs.pl_actual[26][q].value;
    rows.push({ quarter: q, accounts: c, net_new: c - prev, online_income: e });
    xs.push(c - prev); ys.push(e);
  }
  const fit = cdslMOls(xs, ys);
  for (const r of rows) r.fitted = fit.intercept + fit.slope * r.net_new;
  return { rows, intercept: fit.intercept, slope: fit.slope, rsq: fit.rsq, steyx: fit.steyx, n: fit.n };
}
// online.levers: B7..B13
function cdslMLeversOnline(inputs, ov) {
  ov = ov || {};
  const cal = cdslMOnlineCalibration(inputs), L = {};
  const g0 = (cdslMIndustryAccounts(inputs, '2026-03-31') / cdslMIndustryAccounts(inputs, '2025-03-31')) - 1;
  L.online_growth_h2fy27 = cdslMGet(ov, 'online_growth_h2fy27', g0);
  L.online_taper = cdslMGet(ov, 'online_taper', inputs.online.taper);
  L.online_growth_fy28 = cdslMGet(ov, 'online_growth_fy28', L.online_growth_h2fy27 - L.online_taper);
  L.online_growth_fy29 = cdslMGet(ov, 'online_growth_fy29', L.online_growth_fy28 - L.online_taper);
  L.online_growth_fy30 = cdslMGet(ov, 'online_growth_fy30', L.online_growth_fy29 - L.online_taper);
  L.online_base = cdslMGet(ov, 'online_base', cal.intercept);
  L.online_slope = cdslMGet(ov, 'online_slope', cal.slope);
  return L;
}
// online.project: rows 21..25 for the 14 estimate quarters
function cdslMOnlineProject(inputs, L, share) {
  const g = { FY27: L.online_growth_h2fy27, FY28: L.online_growth_fy28, FY29: L.online_growth_fy29, FY30: L.online_growth_fy30 };
  const npq = inputs.typed_in_formula.online_compounding_quarters_per_year, baseInd = cdslMIndustryAccounts(inputs, '2026-09-30');
  const out = { 21: {}, 22: {}, 23: {}, 24: {}, 25: {} };
  let prev = null;
  for (const q of CDSLM_QUARTERS.slice(CDSLM_N_ACTUAL)) {
    const gq = g[cdslMFyOf(q)];
    out[21][q] = gq;
    const start = prev === null ? baseInd : out[22][prev];
    out[22][q] = start * Math.pow(1 + gq, 1.0 / npq);
    out[23][q] = out[22][q] - start;
    out[24][q] = L.online_base + L.online_slope * out[23][q];
    out[25][q] = out[22][q] * share;
    prev = q;
  }
  return out;
}

// ------------------------------------------------------------------ cas_other.py (13_Other_Income rows 26-29)
// cas_other.history: rows 50-53
function cdslMCasHistory(inputs) {
  const o = inputs.other;
  return CDSLM_CAS_HIST.map((q, i) => {
    const c = o.history_ecas_q3fy26_q2fy27[i], d = o.history_evoting_q3fy26_q2fy27[i], e = inputs.pl_actual[29][q].value;
    return { quarter: q, ecas: c, evoting: d, other_ex_inv: e, other_operating: e - c - d };
  });
}
// cas_other.levers
function cdslMLeversCas(inputs, ov) {
  ov = ov || {};
  const h = cdslMCasHistory(inputs);
  return { ecas_growth: cdslMGet(ov, 'ecas_growth', inputs.other.ecas_growth),
    evoting_growth: cdslMGet(ov, 'evoting_growth', inputs.other.evoting_growth),
    other_operating: cdslMGet(ov, 'other_operating', cdslMSum(h.map(r => r.other_operating)) / 4) };
}
// cas_other.project: rows 26-29 for the 14 estimate quarters
function cdslMCasProject(inputs, L) {
  const h = cdslMCasHistory(inputs), out = { 26: {}, 27: {}, 28: {}, 29: {} };
  CDSLM_QUARTERS.slice(CDSLM_N_ACTUAL).forEach((q, i) => {
    let baseC, baseV;
    if (i < 4) { baseC = h[i].ecas; baseV = h[i].evoting; }
    else { const p = CDSLM_QUARTERS[CDSLM_N_ACTUAL + i - 4]; baseC = out[26][p]; baseV = out[27][p]; }
    out[26][q] = baseC * (1 + L.ecas_growth);
    out[27][q] = baseV * (1 + L.evoting_growth);
    out[28][q] = L.other_operating;
    out[29][q] = out[26][q] + out[27][q] + out[28][q];
  });
  return out;
}

// ------------------------------------------------------------------ treasury.py (13_Other_Income rows 31-36)
// treasury.levers: B13 yield, B15 payout, B16 capex, B17 start
function cdslMLeversTreasury(inputs, patQ1fy27, patQ2fy27, fy26Eps, invIncomeQ2Q4Fy26, ov) {
  ov = ov || {};
  const o = inputs.other, t = inputs.typed_in_formula, b12 = o.q1fy26_investment_income + invIncomeQ2Q4Fy26, L = {};
  L.treasury_yield = cdslMGet(ov, 'treasury_yield', b12 / ((o.treasury_mar25 + o.treasury_mar26) / 2));
  L.dps = cdslMGet(ov, 'dps', o.dps_rs);
  L.payout = cdslMGet(ov, 'payout', L.dps / fy26Eps);
  L.capex = cdslMGet(ov, 'capex', o.capex_cr);
  L.treasury_start = cdslMGet(ov, 'treasury_start', o.treasury_mar26 + patQ1fy27 + patQ2fy27 - L.dps * inputs.shares_cr - L.capex / t.treasury_capex_divisor);
  L.treasury_b12 = b12;
  return L;
}
// treasury.step: one quarter of rows 31..36, returns the end balance
function cdslMTreasuryStep(start, patOfQuarter, dividend, capexPerQuarter) { return start + patOfQuarter - dividend - capexPerQuarter; }
// treasury.investment_income: row 32 = start x yield / 4
function cdslMInvestmentIncome(start, treasuryYield) { return start * treasuryYield / 4; }
// treasury.dividend: row 34, typed 0 cells or previous FY PAT x payout in the three formula cells
function cdslMDividend(inputs, L, qkey, fyPat) {
  const o = inputs.other;
  if (cdslMHas(o.dividend_typed, qkey)) return o.dividend_typed[qkey];
  if (cdslMHas(o.dividend_formula_quarters, qkey)) return fyPat['FY' + (parseInt(qkey.slice(4), 10) - 1)] * L.payout;
  throw new Error('no dividend rule for ' + qkey);
}

// ------------------------------------------------------------------ costs_workbook.py (rows 36-39)
// costs_workbook.levers: 9a B29, B30, B41:E43; actual = {row: {qkey: value}} of the typed actual quarters
function cdslMLeversCosts(inputs, actual, ov) {
  ov = ov || {};
  const ssum = (row, qs) => cdslMSum(qs.map(q => actual[row][q]));
  const h127 = ['Q1FY27', 'Q2FY27'], h126 = ['Q1FY26', 'Q2FY26'], last4 = ['Q3FY26', 'Q4FY26', 'Q1FY27', 'Q2FY27'], L = {};
  L.sebi_ipf_ratio = cdslMGet(ov, 'sebi_ipf_ratio', ssum(38, last4) / ssum(31, last4));
  L.tax_rate = cdslMGet(ov, 'tax_rate', ssum(46, last4) / ssum(45, last4));
  L.shares_cr = cdslMGet(ov, 'shares_cr', inputs.shares_cr);
  L.taper_employee_pp = cdslMGet(ov, 'taper_employee_pp', inputs.taper_employee_pp);
  L.taper_it_pp = cdslMGet(ov, 'taper_it_pp', inputs.taper_it_pp);
  const e0 = ssum(36, h127) / ssum(36, h126) - 1, i0 = ssum(37, h127) / ssum(37, h126) - 1, a0 = ssum(39, h127) / ssum(39, h126) - 1;
  const oe = cdslMGet(ov, 'employee_growth', {}), oi = cdslMGet(ov, 'it_growth', {}), oa = cdslMGet(ov, 'admin_growth', {});
  const emp = { H2FY27: cdslMGet(oe, 'H2FY27', e0) }, it = { H2FY27: cdslMGet(oi, 'H2FY27', i0) }, adm = { H2FY27: cdslMGet(oa, 'H2FY27', a0) };
  let prev = 'H2FY27';
  for (const blk of ['FY28', 'FY29', 'FY30']) {
    emp[blk] = cdslMGet(oe, blk, emp[prev] - L.taper_employee_pp);
    it[blk] = cdslMGet(oi, blk, it[prev] - L.taper_it_pp);
    adm[blk] = cdslMGet(oa, blk, blk !== 'FY29' ? adm[prev] : adm.H2FY27); // QUIRK_ADMIN_FLAT
    prev = blk;
  }
  L.employee_growth = emp; L.it_growth = it; L.admin_growth = adm;
  return L;
}
// costs_workbook.cost_rows: rows 36, 37, 39 for an estimate quarter (base = same quarter last year)
function cdslMCostRows(L, rows, qkey) {
  const base = CDSLM_QUARTERS[CDSLM_QUARTERS.indexOf(qkey) - 4], blk = CDSLM_BLOCK_OF_FY[cdslMFyOf(qkey)];
  return { 36: rows[36][base] * (1 + L.employee_growth[blk]), 37: rows[37][base] * (1 + L.it_growth[blk]),
    39: rows[39][base] * (1 + L.admin_growth[blk]) };
}

// ------------------------------------------------------------------ actuals.py
// actuals.actual_rows: {row: {qkey: value}} for the 10 actual quarters, typed rows plus derived rows
function cdslMActualRows(inputs, sharesCr) {
  const pla = inputs.pl_actual, rows = {};
  for (const r of Object.keys(pla)) { rows[r] = {}; for (const q of Object.keys(pla[r])) rows[r][q] = pla[r][q].value; }
  for (const r of [30, 31, 33, 40, 42, 45, 47, 49, 50]) rows[r] = {};
  for (const q of CDSLM_QUARTERS.slice(0, CDSLM_N_ACTUAL)) {
    const r = {};
    for (const k of Object.keys(rows)) if (cdslMHas(rows[k], q)) r[k] = rows[k][q];
    rows[31][q] = r[23] + r[24] + r[25] + r[26];
    rows[30][q] = rows[31][q] + r[27];
    rows[33][q] = rows[30][q] - r[32];
    rows[40][q] = r[36] + r[37] + r[38] + r[39];
    rows[42][q] = rows[40][q] - r[41];
    rows[45][q] = rows[30][q] - rows[40][q];
    rows[47][q] = rows[45][q] - r[46];
    rows[49][q] = rows[47][q] - r[48];
    rows[50][q] = rows[47][q] / sharesCr;
  }
  return rows;
}

// ------------------------------------------------------------------ levers.py
// levers.resolve_nifty_view: null -> typed view; number -> all 14 quarters; list of 14; partial {qkey: QoQ}
function cdslMResolveNiftyView(inputs, spec) {
  const base = cdslMCopy(inputs.nifty_view), est = CDSLM_QUARTERS.slice(CDSLM_N_ACTUAL);
  if (spec == null) return base;
  if (typeof spec === 'number') { const o = {}; for (const q of est) o[q] = spec; return o; }
  if (Array.isArray(spec)) {
    if (spec.length !== est.length) throw new Error('nifty_view list needs ' + est.length + ' values');
    const o = {}; est.forEach((q, i) => { o[q] = spec[i]; }); return o;
  }
  return Object.assign(base, spec);
}
// levers.compute_levers: ONE flat dict; any name in `overrides` replaces the computed value and flows into its dependants
function cdslMComputeLevers(inputs, overrides) {
  const ov = Object.assign({}, overrides || {}), L = {};
  Object.assign(L, cdslMLeversM1(inputs, ov));
  L.nifty_view = cdslMResolveNiftyView(inputs, ov.nifty_view);
  Object.assign(L, cdslMLeversOnline(inputs, ov));
  Object.assign(L, cdslMLeversTxn(inputs, ov));
  Object.assign(L, cdslMLeversIpo(inputs, L.share, ov));
  if (ov.ipo_appetite != null && typeof ov.ipo_appetite === 'object' && !Array.isArray(ov.ipo_appetite)) {
    L.ipo_appetite = Object.assign(cdslMCopy(inputs.ipo.appetite_factor), ov.ipo_appetite);
  }
  Object.assign(L, cdslMLeversCas(inputs, ov));
  const shares = cdslMGet(ov, 'shares_cr', inputs.shares_cr), act = cdslMActualRows(inputs, shares);
  Object.assign(L, cdslMLeversCosts(inputs, act, ov));
  const fy26Eps = cdslMSum([1, 2, 3, 4].map(q => act[50]['Q' + q + 'FY26']));
  const inv = cdslMSum(['Q2FY26', 'Q3FY26', 'Q4FY26'].map(q => act[28][q]));
  Object.assign(L, cdslMLeversTreasury(inputs, act[47].Q1FY27, act[47].Q2FY27, fy26Eps, inv, ov));
  const unknown = Object.keys(ov).filter(k => !cdslMHas(L, k));
  if (unknown.length) throw new Error('unknown lever(s): ' + unknown.sort().join(', '));
  return L;
}
// __init__.default_levers: levers computed from inputs exactly as the workbook does
function cdslModelDefaultLevers(inputs) { return cdslMComputeLevers(inputs, null); }

// ------------------------------------------------------------------ costs_v2.py (the switch costs_v2: driver model, estimate quarters only)
// Needs the AR evidence (inputs.json -> costs_v2.evidence: series, src, deck_q, deck_fy) passed as the 4th argument of cdslModelRun.
const CDSLM_HIST_FYS = ['FY21', 'FY22', 'FY23', 'FY24', 'FY25', 'FY26'];
// Cash capex, Rs lakh as printed in the cash-flow statements: [PPE incl. CWIP, intangibles incl. under development]
const CDSLM_CAPEX_LAKH = {
  standalone: { FY21: [834.16, 765.24], FY22: [1242.51, 1065.51], FY23: [18599.32, 693.60], FY24: [4756.39, 1796.17], FY25: [4995.07, 2460.91], FY26: [7775.40, 1356.97] },
  consolidated: { FY21: [919.11, 888.74], FY22: [1384.54, 1139.36], FY23: [19431.45, 1127.47], FY24: [5384.59, 1960.95], FY25: [12440.64, 3134.69], FY26: [9969.85, 2100.07] } };
const CDSLM_CAPEX_PAGES = {
  standalone: { FY21: 'AR FY21 p.111', FY22: 'AR FY22 p.126', FY23: 'AR FY23 p.173', FY24: 'AR FY24 p.190', FY25: 'AR FY25 p.190, AR FY26 p.228 PY', FY26: 'AR FY26 p.228' },
  consolidated: { FY21: 'AR FY21 p.165', FY22: 'AR FY22 p.194', FY23: 'AR FY24 p.243 PY col (restated)', FY24: 'AR FY24 p.243', FY25: 'AR FY25 p.251', FY26: 'AR FY26 p.291' } };
const CDSLM_OFFICE_PREMISES_FY23_LAKH = 17297.82, CDSLM_BUILDING_FY = 'FY23';
const CDSLM_V2_COMPONENTS = ['employee', 'it', 'sebi_fee', 'ipf', 'dp_incentive', 'fixed', 'kyc', 'evoting_cost', 'ecas_cost', 'sms', 'esign',
  'csr', 'depreciation', 'impairment', 'residual', 'associate'];
const CDSLM_V2_LABELS = { employee: 'Employee cost', it: 'IT cost', sebi_fee: 'SEBI annual fee', ipf: 'IPF contribution', dp_incentive: 'DP incentive',
  fixed: 'Fixed / other admin', kyc: 'KYC / onboarding', evoting_cost: 'e-voting cost', ecas_cost: 'e-CAS cost', sms: 'SMS and communication',
  esign: 'e-sign cost', csr: 'CSR', depreciation: 'Depreciation', impairment: 'Bad-debt impairment', residual: 'Finance cost and other (unallocated)',
  associate: 'Share of associate profit', capex: 'Cash capex', treasury_start: 'Treasury, start of quarter' };
const CDSLM_V2_DEFAULTS = { sebi_pct_aic: 0.02, dp_pct_aic: 0.052, ipf_ratio: 0.046, kyc_pct_online: 0.175, evoting_cost_pct: 0.22, ecas_cost_pct: 0.16,
  sms_rs_per_account: 0.68, esign_cr_year: 14.5, csr_pct: 0.02, impairment_pct_oprev: 0.015, capex_cr_year: 120.0, associate_profit_year: 0.0 };

// costs_v2.capex_cr: {FY: Rs crore}
function cdslMV2CapexCr(basis, exBuilding) {
  const out = {};
  for (const fy of Object.keys(CDSLM_CAPEX_LAKH[basis])) { const [a, b] = CDSLM_CAPEX_LAKH[basis][fy]; out[fy] = (a + b) / 100.0; }
  if (exBuilding) out[CDSLM_BUILDING_FY] -= CDSLM_OFFICE_PREMISES_FY23_LAKH / 100.0;
  return out;
}
function cdslMV2S(ev, name, fy) { return ev.series[name][fy]; }
// costs_v2.associate_share
function cdslMV2AssociateShare(ev, fy) {
  if (cdslMHas(ev.series.assoc_fact, fy)) return ev.series.assoc_fact[fy];
  return ev.deck_fy.pbt[fy] - cdslMV2S(ev, 'pbt_pre_assoc', fy);
}
// costs_v2.annual_components: AR split of consolidated costs for one FY, Rs crore
function cdslMV2AnnualComponents(ev, fy) {
  const g = n => cdslMV2S(ev, n, fy);
  const sms = g('sms') + g('postage');
  const named = g('kyc') + g('evoting_cost') + g('ecas_cost') + sms + g('esign_cost') + g('csr');
  const fixed = g('other_exp_total') - g('sebi') - g('ipf') - g('dp') - g('it') - named;
  const out = { employee: g('emp'), it: g('it'), sebi_fee: g('sebi'), ipf: g('ipf'), dp_incentive: g('dp'), fixed, kyc: g('kyc'),
    evoting_cost: g('evoting_cost'), ecas_cost: g('ecas_cost'), sms, esign: g('esign_cost'), csr: g('csr'), depreciation: g('dep'), impairment: g('impairment') };
  if (cdslMHas(ev.deck_fy.other_admin, fy)) {
    out.residual = ev.deck_fy.other_admin[fy] - (fixed + g('kyc') + g('evoting_cost') + g('ecas_cost') + sms + g('esign_cost') + g('csr') + g('dep') + g('impairment'));
  }
  if (cdslMHas(ev.series.assoc_fact, fy) || cdslMHas(ev.deck_fy.pbt, fy)) out.associate = cdslMV2AssociateShare(ev, fy);
  return out;
}
// costs_v2.deck_rows_from_components: the four deck rows 36..39
function cdslMV2DeckRows(c) {
  const other = c.fixed + c.kyc + c.evoting_cost + c.ecas_cost + c.sms + c.esign + c.csr + c.depreciation + c.impairment + cdslMGet(c, 'residual', 0.0);
  return { 36: c.employee, 37: c.it, 38: c.sebi_fee + c.ipf + c.dp_incentive, 39: other - cdslMGet(c, 'associate', 0.0) };
}
// costs_v2.ipf_closed_form: IPF = r x Y / (1 + r)
function cdslMV2IpfClosedForm(pbtBeforeIpf, otherIncome, r) { return r * (pbtBeforeIpf - otherIncome) / (1.0 + r); }
// costs_v2.dep_fit: implied delta per year (FY24..FY26) of the net-block difference rule
function cdslMV2DepFit(ev) {
  const cap = cdslMV2CapexCr('consolidated', true), dep = {}, rows = [];
  for (const fy of CDSLM_HIST_FYS) dep[fy] = cdslMV2S(ev, 'dep', fy);
  for (let i = 3; i < 6; i++) {
    const t = CDSLM_HIST_FYS[i], p = CDSLM_HIST_FYS[i - 1], bracket = (cap[p] - dep[p]) + (cap[t] - cap[p]) / 2.0;
    rows.push({ fy: t, dep: dep[t], dep_prev: dep[p], capex_prev_ex_bldg: cap[p], capex_ex_bldg: cap[t], bracket, delta: (dep[t] - dep[p]) / bracket });
  }
  const d = cdslMSum(rows.map(r => r.delta)) / rows.length;
  for (const r of rows) { r.dep_pred = r.dep_prev + d * r.bracket; r.diff = r.dep_pred - r.dep; }
  return { rows, delta: d };
}
// costs_v2.employee_growth: D1, YoY of the last two reported quarters combined
function cdslMV2EmployeeGrowth(rows36) {
  const Q = CDSLM_QUARTERS, last2 = Q.slice(CDSLM_N_ACTUAL - 2, CDSLM_N_ACTUAL), base = Q.slice(CDSLM_N_ACTUAL - 6, CDSLM_N_ACTUAL - 4);
  return { g: cdslMSum(last2.map(q => rows36[q])) / cdslMSum(base.map(q => rows36[q])) - 1.0, last2, base };
}
// costs_v2.levers: v2 levers; L = workbook levers, actualRows = typed actual rows (36 used), overrides = the v2_ keys without the prefix
function cdslMV2Levers(L, ev, actualRows, overrides) {
  const ov = Object.assign({}, overrides || {}), V = cdslMCopy(CDSLM_V2_DEFAULTS), e = cdslMV2EmployeeGrowth(actualRows[36]);
  V.g_employee = e.g;
  V.g_employee_basis = { last_two_quarters: e.last2, same_quarters_year_before: e.base };
  V.it_growth = cdslMCopy(L.it_growth);
  V.admin_growth = cdslMCopy(L.admin_growth);
  const fc = cdslMV2AnnualComponents(ev, 'FY26');
  V.fixed_fy26 = fc.fixed;
  V.residual_year = fc.residual;
  V.dep_fy26 = fc.depreciation;
  V.capex_fy26 = cdslMV2CapexCr('consolidated', false).FY26;
  V.dep_delta = cdslMV2DepFit(ev).delta;
  const oa = [1, 2, 3, 4].map(i => ev.deck_q.other_admin['Q' + i + 'FY26']), tot = cdslMSum(oa);
  V.fixed_phasing_by_quarter_no = {};
  oa.forEach((x, i) => { V.fixed_phasing_by_quarter_no[String(i + 1)] = x / tot; });
  V.pbt_hist = {};
  for (const fy of CDSLM_HIST_FYS) V.pbt_hist[fy] = cdslMV2S(ev, 'pbt_pre_assoc', fy);
  for (const k of Object.keys(ov)) {
    if (!cdslMHas(V, k)) throw new Error('unknown costs_v2 lever: v2_' + k);
    V[k] = ov[k];
  }
  return V;
}
function cdslMV2NewState(V) { return { dep_prev: V.dep_fy26, cap_prev: V.capex_fy26, dep_fy: {}, csr_fy: {}, fixed_fy: {} }; }
// costs_v2.fy_params: annual depreciation, CSR and fixed base of fy, computed once in FY order
function cdslMV2FyParams(V, S, fy, pbtByFy) {
  if (cdslMHas(S.dep_fy, fy)) return;
  const c = V.capex_cr_year, d = S.dep_prev + V.dep_delta * ((S.cap_prev - S.dep_prev) + (c - S.cap_prev) / 2.0);
  S.dep_fy[fy] = d;
  S.dep_prev = d; S.cap_prev = c;
  const y = parseInt(fy.slice(2), 10), prev = [0, 1, 2].map(i => 'FY' + (y - 3 + i));
  S.csr_fy[fy] = V.csr_pct * cdslMSum(prev.map(p => pbtByFy[p])) / 3.0;
  const blk = fy === 'FY27' ? 'H2FY27' : fy, pf = 'FY' + (y - 1);
  S.fixed_fy[fy] = cdslMGet(S.fixed_fy, pf, V.fixed_fy26) * (1.0 + V.admin_growth[blk]);
}
// costs_v2.quarter_costs: components and the four rows for estimate quarter q. casRows = { 26: e-CAS income, 27: e-voting income }
function cdslMV2QuarterCosts(V, S, q, rows, casRows, L, costRowsWb) {
  const fy = cdslMFyOf(q), i = CDSLM_QUARTERS.indexOf(q), base = CDSLM_QUARTERS[i - 4], qno = q[1], c = {};
  c.employee = rows[36][base] * (1.0 + V.g_employee);
  c.it = costRowsWb[37];
  const aic = rows[23][q];
  c.sebi_fee = V.sebi_pct_aic * aic;
  c.dp_incentive = V.dp_pct_aic * aic;
  c.fixed = S.fixed_fy[fy] * V.fixed_phasing_by_quarter_no[qno];
  c.kyc = V.kyc_pct_online * rows[26][q];
  c.evoting_cost = V.evoting_cost_pct * casRows[27][q];
  c.ecas_cost = V.ecas_cost_pct * casRows[26][q];
  const acc = (rows[62][CDSLM_QUARTERS[i - 1]] + rows[62][q]) / 2.0; // lakh
  c.sms = V.sms_rs_per_account * (acc / 100.0) / 4.0;
  c.esign = V.esign_cr_year / 4.0;
  c.csr = S.csr_fy[fy] / 4.0;
  c.depreciation = S.dep_fy[fy] / 4.0;
  c.impairment = V.impairment_pct_oprev * rows[31][q];
  c.residual = V.residual_year / 4.0;
  c.associate = V.associate_profit_year / 4.0;
  // IPF: closed form on the quarter's PBT before the IPF (no iteration)
  const nonIpf = cdslMSum(CDSLM_V2_COMPONENTS.filter(k => k !== 'ipf' && k !== 'associate').map(k => c[k])) - 0.0;
  const pbtBeforeIpf = rows[30][q] - nonIpf + c.associate;
  c.ipf = cdslMV2IpfClosedForm(pbtBeforeIpf, rows[28][q], V.ipf_ratio);
  return { c, four: cdslMV2DeckRows(c) };
}
// costs_v2.component_lines: { v2_<k>: { label, unit, values } } for the UI split
function cdslMV2ComponentLines(compQ, ev, capexQ, treasuryStartQ) {
  const lines = {}, est = CDSLM_QUARTERS.slice(CDSLM_N_ACTUAL);
  for (const k of CDSLM_V2_COMPONENTS.concat(['capex', 'treasury_start'])) {
    const vals = {}, isComp = CDSLM_V2_COMPONENTS.includes(k);
    for (const q of est) vals[q] = isComp ? compQ[q][k] : k === 'capex' ? capexQ[q] : treasuryStartQ[q];
    if (k !== 'treasury_start') for (const fy of ['FY28', 'FY29', 'FY30']) vals[fy] = cdslMSum(cdslMQuartersOfFy(fy).map(q => vals[q]));
    if (isComp) for (const fy of ['FY25', 'FY26']) { const ac = cdslMV2AnnualComponents(ev, fy); if (cdslMHas(ac, k)) vals[fy] = ac[k]; }
    lines['v2_' + k] = { label: CDSLM_V2_LABELS[k], unit: 'Rs crore', values: vals };
  }
  return lines;
}

// ------------------------------------------------------------------ pl.py (the orchestrator)
// pl.run (== __init__.run_model): builds every row 10-62 for the 24 quarters and the 6 FY columns
// costs_mode 'v2' (the switch costs_v2) needs the AR evidence as v2Evidence (inputs.json -> costs_v2.evidence); the levers whose name
// starts with 'v2_' override its inputs
function cdslModelRun(inputs, levers, switches, v2Evidence) {
  const sw = Object.assign({}, CDSLM_DEFAULT_SWITCHES, switches || {});
  if (sw.costs_mode !== 'workbook' && sw.costs_mode !== 'v2') throw new Error("costs_mode '" + sw.costs_mode + "' (known: 'workbook', 'v2')");
  const v2on = sw.costs_mode === 'v2';
  let v2Ov = {};
  if (levers) {
    const plain = {};
    for (const k of Object.keys(levers)) { if (k.startsWith('v2_')) v2Ov[k.slice(3)] = levers[k]; else plain[k] = levers[k]; }
    levers = plain;
  }
  if (Object.keys(v2Ov).length && !v2on) throw new Error('v2_ lever(s) given but costs_mode is not v2: ' + Object.keys(v2Ov).sort().join(', '));
  if (v2on && !v2Evidence) throw new Error('costs_mode v2 needs the AR evidence (inputs.json costs_v2.evidence)');
  if (sw.txn_nowcast_source !== 'typed') throw new Error('live nowcast is not wired; only the typed nowcast exists');
  const L = cdslMComputeLevers(inputs, levers), shares = L.shares_cr, Q = CDSLM_QUARTERS, est = Q.slice(CDSLM_N_ACTUAL);
  let rows = {};
  for (let r = 10; r <= 62; r++) rows[r] = {};
  const act = cdslMActualRows(inputs, shares);
  for (const r of Object.keys(act)) Object.assign(rows[r], act[r]);

  // rows 10-15, 17-21, 23 (method 1)
  const m1 = cdslMBuildRowsM1(inputs, L, L.nifty_view, sw.share_mode, sw.residual_mode), rp = cdslMResidualPath(L, sw.residual_mode);
  for (const r of Object.keys(m1)) Object.assign(rows[r], m1[r]);

  // sheet 11: accounts (row 62) and online data (row 26)
  const on = cdslMOnlineProject(inputs, L, L.share);
  for (const q of Q.slice(0, CDSLM_N_ACTUAL)) rows[62][q] = inputs.pl_actual[62][q].value;
  for (const q of est) { rows[62][q] = on[25][q]; rows[26][q] = on[24][q]; }
  // sheets 12, 10, 13 (non-sequential parts)
  const accountsEst = {};
  for (const q of est) accountsEst[q] = rows[62][q];
  const tx = cdslMTxnProject(inputs, L, accountsEst), ip = cdslMIpoProject(inputs, L, accountsEst, L.share, sw.ipo_mode), cas = cdslMCasProject(inputs, L);
  for (const q of est) { rows[24][q] = tx[19][q]; rows[25][q] = ip[41][q]; rows[29][q] = cas[29][q]; }

  // AIC source switch (FY28+ only; FY27 bill is already raised)
  let aicAlt = null;
  if (sw.aic_source !== 'm1') {
    const qe = {};
    for (const q of est) qe[cdslMQuarterEndDate(q)] = rows[62][q];
    const m2 = cdslMProjectBills(inputs.m2_inputs, qe, L.tariff, rp, sw.m2_k_choice);
    const m1ByFy = {};
    for (const fy of ['FY28', 'FY29', 'FY30']) { const q0 = cdslMQuartersOfFy(fy)[0]; m1ByFy[fy] = { folios: rows[17][q0], aic: rows[20][q0] }; }
    const chosen = cdslMAicBySource(sw.aic_source, m1ByFy, m2);
    for (const fy of Object.keys(chosen)) {
      for (const q of cdslMQuartersOfFy(fy)) {
        rows[17][q] = chosen[fy].folios;
        rows[18][q] = chosen[fy].folios * L.tariff;
        rows[19][q] = rp[fy];
        rows[20][q] = rows[18][q] + rows[19][q];
        rows[23][q] = rows[20][q] / 4;
      }
    }
    aicAlt = { m2, m1: m1ByFy, chosen };
  }

  // quarter loop, estimates in time order (treasury is SEQUENTIAL)
  const tre = { 31: {}, 32: {}, 33: {}, 34: {}, 35: {}, 36: {} }, fyPat = {};
  let start = L.treasury_start, V, S, pbtByFy, v2q, v2cap, v2start;
  if (v2on) { V = cdslMV2Levers(L, v2Evidence, act, v2Ov); S = cdslMV2NewState(V); pbtByFy = cdslMCopy(V.pbt_hist); v2q = {}; v2cap = {}; v2start = {}; }
  for (const q of est) {
    tre[31][q] = start;
    rows[28][q] = cdslMInvestmentIncome(start, L.treasury_yield);
    tre[32][q] = rows[28][q];
    rows[27][q] = rows[28][q] + rows[29][q];
    rows[31][q] = rows[23][q] + rows[24][q] + rows[25][q] + rows[26][q];
    rows[30][q] = rows[31][q] + rows[27][q];
    const c = cdslMCostRows(L, rows, q);
    if (v2on) {
      for (const fy of ['FY27', 'FY28', 'FY29', 'FY30']) { // FY PBT of earlier FYs is complete when its successor starts
        const qs_ = cdslMQuartersOfFy(fy);
        if (!cdslMHas(pbtByFy, fy) && qs_.every(x => cdslMHas(rows[45], x))) pbtByFy[fy] = cdslMSum(qs_.map(x => rows[45][x]));
      }
      cdslMV2FyParams(V, S, cdslMFyOf(q), pbtByFy);
      const r2 = cdslMV2QuarterCosts(V, S, q, rows, { 26: cas[26], 27: cas[27] }, L, c);
      v2q[q] = r2.c;
      rows[36][q] = r2.four[36]; rows[37][q] = r2.four[37]; rows[38][q] = r2.four[38]; rows[39][q] = r2.four[39];
      v2cap[q] = V.capex_cr_year / 4.0; v2start[q] = start;
    } else {
      rows[36][q] = c[36]; rows[37][q] = c[37]; rows[39][q] = c[39];
      rows[38][q] = rows[31][q] * L.sebi_ipf_ratio;
    }
    rows[40][q] = rows[36][q] + rows[37][q] + rows[38][q] + rows[39][q];
    rows[45][q] = rows[30][q] - rows[40][q];
    rows[46][q] = rows[45][q] * L.tax_rate;
    rows[47][q] = rows[45][q] - rows[46][q];
    rows[50][q] = rows[47][q] / shares;
    tre[33][q] = rows[47][q];
    for (const fy of ['FY27', 'FY28', 'FY29']) { // FY PAT of the previous FY is complete by the time it is paid
      const qs = cdslMQuartersOfFy(fy);
      if (qs.every(x => cdslMHas(rows[47], x))) fyPat[fy] = cdslMSum(qs.map(x => rows[47][x]));
    }
    tre[34][q] = cdslMDividend(inputs, L, q, fyPat);
    if (v2on) {
      tre[35][q] = v2cap[q];
      tre[36][q] = start + tre[33][q] + v2q[q].depreciation - tre[35][q] - tre[34][q]; // costs_v2.treasury_step
    } else {
      tre[35][q] = L.capex / 4;
      tre[36][q] = cdslMTreasuryStep(start, tre[33][q], tre[34][q], tre[35][q]);
    }
    start = tre[36][q];
  }

  // FY columns
  for (const fy of CDSLM_FYS) {
    const qs = cdslMQuartersOfFy(fy), last = qs[qs.length - 1];
    for (const r of CDSLM_POINT_ROWS) rows[r][fy] = rows[r][last];
    for (const r of CDSLM_SUM_ROWS) rows[r][fy] = cdslMSum(qs.map(q => rows[r][q]));
    if (['FY27', 'FY28', 'FY29', 'FY30'].includes(fy)) for (const r of CDSLM_SUM_ROWS_EST_ONLY) rows[r][fy] = cdslMSum(qs.map(q => rows[r][q]));
  }
  for (const p of Q.concat(CDSLM_FYS)) {
    rows[53][p] = rows[45][p] / rows[30][p];
    rows[54][p] = rows[47][p] / rows[30][p];
    rows[55][p] = rows[40][p] / rows[30][p];
  }
  Q.forEach((q, i) => {
    if (i < 4) return;
    const p4 = Q[i - 4];
    rows[56][q] = rows[30][q] / rows[30][p4] - 1;
    rows[57][q] = rows[23][q] / rows[23][p4] - 1;
    rows[58][q] = rows[47][q] / rows[47][p4] - 1;
  });
  CDSLM_FYS.forEach((fy, j) => {
    if (j < 1) return;
    const pf = CDSLM_FYS[j - 1];
    rows[56][fy] = rows[30][fy] / rows[30][pf] - 1;
    rows[57][fy] = rows[23][fy] / rows[23][pf] - 1;
    rows[58][fy] = rows[47][fy] / rows[47][pf] - 1;
  });

  const tag = {};
  Q.forEach((q, i) => { tag[q] = i < CDSLM_N_ACTUAL ? 'actual' : 'estimate'; });
  for (const fy of CDSLM_FYS) tag[fy] = (fy === 'FY25' || fy === 'FY26') ? 'actual' : 'estimate';
  const kept = {}; // drop the empty helper rows
  for (const r of Object.keys(rows)) if (Object.keys(rows[r]).length) kept[r] = rows[r];
  const out = { rows: kept, tag, levers: L, switches: sw, aux: { online: on, txn: tx, ipo: ip, cas, treasury: tre, aic_alt: aicAlt,
    aic_share: cdslMSharePath(L, sw.share_mode), aic_residual: rp } };
  if (v2on) out.v2 = { levers: V, components: v2q, lines: cdslMV2ComponentLines(v2q, v2Evidence, v2cap, v2start), state: S };
  return out;
}

// ------------------------------------------------------------------ valuation.py (CDSL tab helpers)
// valuation.ttm_eps_series: quarters = [[results_date, quarterly_eps]] chronological; returns [[date, ttm_eps]] from the 4th quarter
function cdslMTtmEpsSeries(quarters) {
  const out = [];
  for (let i = 3; i < quarters.length; i++) out.push([quarters[i][0], cdslMSum(quarters.slice(i - 3, i + 1).map(q => q[1]))]);
  return out;
}
// valuation.ttm_eps_on: TTM EPS in force on `date` (latest results date <= date), or null
function cdslMTtmEpsOn(series, date) {
  let cur = null;
  for (const [d, v] of series) { if (d <= date) cur = v; else break; }
  return cur;
}
// valuation.pe_series: prices = [[date, close]]; keeps days with a positive TTM EPS in force
function cdslMPeSeries(prices, series) {
  const out = [];
  for (const [d, close] of prices) { const e = cdslMTtmEpsOn(series, d); if (e !== null && e > 0) out.push([d, close / e]); }
  return out;
}
// valuation.window: keep observations with start <= date <= end (either bound may be null)
function cdslMWindow(pe, start, end) { return pe.filter(([d]) => (start == null || d >= start) && (end == null || d <= end)); }
// valuation.bands: mean, sample SD (STDEV.S, as the brokers' pe_bands) and the +/-1, +/-2 SD levels
function cdslMBands(values) {
  const m = cdslMMean(values), s = Math.sqrt(cdslMSum(values.map(x => Math.pow(x - m, 2))) / (values.length - 1));
  return { mean: m, sd: s, plus1: m + s, minus1: m - s, plus2: m + 2 * s, minus2: m - 2 * s };
}
// valuation.implied_price: band P/E x EPS
function cdslMImpliedPrice(pe, eps) { return pe * eps; }
// valuation.implied_prices: implied price at every band level for a given EPS
function cdslMImpliedPrices(band, eps) {
  const out = {};
  for (const k of ['minus2', 'minus1', 'mean', 'plus1', 'plus2']) out[k] = cdslMImpliedPrice(band[k], eps);
  return out;
}
// DCF tab (35-cdsl.js): two-stage earnings DCF per share. eps0 = the base year's EPS (year 0); years 1-5 grow at g1, years 6-10 at
// g2; the terminal value at year 10 is Gordon growth on year 11's EPS, EPS10 x (1 + tg) / (k - tg). Every year is discounted by
// (1 + k)^t to year 0. Returns null when k <= tg or an input is not a finite number (eps0 must be > 0).
function cdslMDcf(eps0, g1, g2, tg, k) {
  const ok = v => typeof v === 'number' && isFinite(v);
  if (![eps0, g1, g2, tg, k].every(ok) || eps0 <= 0 || k <= tg || k <= -1) return null;
  const years = [];
  let eps = eps0, pvSum = 0;
  for (let t = 1; t <= 10; t++) {
    eps *= 1 + (t <= 5 ? g1 : g2);
    const df = 1 / Math.pow(1 + k, t), pv = eps * df;
    pvSum += pv;
    years.push({ t, eps, df, pv });
  }
  const tv = eps * (1 + tg) / (k - tg), pvTv = tv * years[9].df, value = pvSum + pvTv;
  return { years, pvSum, tv, pvTv, value, tvShare: pvTv / value, pe0: value / eps0, pe1: value / years[0].eps };
}
