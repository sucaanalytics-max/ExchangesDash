// dashboard/js/35-cdsl.js — Brokers → "CDSL model": the engine's published CDSL run (/api/cdsl) as eight tabs. The tabs: AIC, Transaction income, IPO income,
// CAS, Cost drivers, Consolidated P&L, Valuation, DCF, High Beta Market Proxy (a static study, data/cdsl_high_beta.json) and Sell Side (a hand-kept register of broker reports, data/cdsl_sellside.json). Every number shown is a published line (sb_cdsl_model_lines),
// a published evidence panel (sb_cdsl_evidence), or, for a scenario and for the Method 2 AIC (not published), a result of
// cdslModelRun in 35-cdsl-model.js, the tested mirror of the engine. Nothing is computed here beyond display arithmetic
// (a YoY of two shown numbers, a Δ, a unit change). Scenarios live in memory (sessionStorage) and are never saved.
// Loads after 35-cdsl-model.js (needs cdslModelRun and friends) and the rx* components of 00-core.js. Names: CDSL_V_*, cdslV*.

const CDSL_V_ID = 'cdsl-model';
const CDSL_V_TABS = [
  { id: 'aic', label: 'AIC', icon: 'revenue' },
  { id: 'txn', label: 'Transaction income', icon: 'calendar' },
  { id: 'ipo', label: 'IPO income', icon: 'prediction' },
  { id: 'cas', label: 'CAS', icon: 'share' },
  { id: 'costs', label: 'Cost drivers', icon: 'inputs' },
  { id: 'pl', label: 'Consolidated P&L', icon: 'temporal' },
  { id: 'val', label: 'Valuation', icon: 'advanced' },
  { id: 'dcf', label: 'DCF', icon: 'ratio' },
  { id: 'beta', label: 'High Beta Market Proxy', icon: 'versus' },
  { id: 'ss', label: 'Sell Side', icon: 'book' },
];
const CDSL_V_RATIO_ROWS = new Set([10, 12, 14, 21, 37, 53, 54, 55, 56, 57, 58]);   // checked to 1e-6, the rest to 0.01
const CDSL_V_FYS = ['FY27', 'FY28', 'FY29', 'FY30'];
const CDSL_V_EST_Q = ['Q3FY27', 'Q4FY27', 'Q1FY28', 'Q2FY28', 'Q3FY28', 'Q4FY28', 'Q1FY29', 'Q2FY29', 'Q3FY29', 'Q4FY29', 'Q1FY30', 'Q2FY30', 'Q3FY30', 'Q4FY30'];
const CDSL_V_ALL_Q = ['Q1FY25', 'Q2FY25', 'Q3FY25', 'Q4FY25', 'Q1FY26', 'Q2FY26', 'Q3FY26', 'Q4FY26', 'Q1FY27', 'Q2FY27'].concat(CDSL_V_EST_Q);
const CDSL_V_STORE = 'cdslScenario';
// Drawer fields: lever name, label, unit, display scale (a % lever is stored as a fraction), step, decimals, group
const CDSL_V_FIELDS = [
  { key: 'a', label: 'a: holder growth, intercept', unit: '% a quarter', scale: 100, step: 0.01, dp: 3, group: 'm1' },
  { key: 'b', label: 'b: slope on the Nifty 500 return', unit: '×', scale: 1, step: 0.005, dp: 4, group: 'm1' },
  { key: 'share', label: 'CDSL share of market holders', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'm1' },
  { key: 'k_growth', label: 'k growth a year', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'm1' },
  { key: 'residual', label: 'Residual (AIC beyond folios)', unit: '₹ Cr', scale: 1, step: 0.5, dp: 2, group: 'm1' },
  { key: 'tariff', label: '₹ per folio', unit: '₹', scale: 1, step: 0.5, dp: 2, group: 'm1' },
  { key: 'online_growth_h2fy27', label: 'CDSL account growth a year', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'm2' },
  { key: 'txn_drift', label: 'Debits per account vs same quarter last year', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'txn' },
  { key: 'txn_rs_per_debit', label: 'Tariff, ₹ per debit', unit: '₹', scale: 1, step: 0.05, dp: 2, group: 'txn' },
  { key: 'txn_q3fy27_nowcast', label: 'Q3 FY27 nowcast (typed in the workbook)', unit: '₹ Cr', scale: 1, step: 0.5, dp: 2, group: 'txn' },
  { key: 'online_growth_h2fy27', label: 'CDSL account growth a year', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'txn' },
  { key: 'ipo_growth_fy27', label: 'Main-board IPO count growth, FY27', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'ipo' },
  { key: 'ipo_growth_after', label: 'IPO count growth a year, FY28 to FY30', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'ipo' },
  { key: 'ipo_base', label: 'Base income a quarter', unit: '₹ Cr', scale: 1, step: 0.1, dp: 2, group: 'ipo' },
  { key: 'ipo_slope', label: 'Slope: ₹ Cr per IPO per 1,000 lakh accounts', unit: '₹ Cr', scale: 1, step: 0.01, dp: 4, group: 'ipo' },
  { key: 'ipo_fee_per_record', label: 'Demerger fee per record', unit: '₹', scale: 1, step: 0.5, dp: 2, group: 'ipo' },
  { key: 'ipo_appetite.FY27', label: 'Appetite factor, FY27', unit: '×', scale: 1, step: 0.05, dp: 2, group: 'ipo' },
  { key: 'ipo_appetite.FY28', label: 'Appetite factor, FY28', unit: '×', scale: 1, step: 0.05, dp: 2, group: 'ipo' },
  { key: 'ipo_appetite.FY29', label: 'Appetite factor, FY29', unit: '×', scale: 1, step: 0.05, dp: 2, group: 'ipo' },
  { key: 'ipo_appetite.FY30', label: 'Appetite factor, FY30', unit: '×', scale: 1, step: 0.05, dp: 2, group: 'ipo' },
  { key: 'ecas_growth', label: 'e-CAS growth on the same quarter last year', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'cas' },
  { key: 'evoting_growth', label: 'e-voting growth on the same quarter last year', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'cas' },
  { key: 'other_operating', label: 'Other operating income a quarter', unit: '₹ Cr', scale: 1, step: 0.1, dp: 2, group: 'cas' },
  { key: 'employee_growth.H2FY27', label: 'Employee cost growth YoY from H2 FY27; each later year less the taper, to FY30', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'costs' },
  { key: 'it_growth.H2FY27', label: 'IT cost growth YoY from H2 FY27; each later year less the taper, to FY30', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'costs' },
  { key: 'admin_growth.H2FY27', label: 'Other admin growth YoY, H2 FY27 to FY30 (same each year)', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'costs' },
  { key: 'taper_employee_pp', label: 'Employee growth taper: pp off each year, FY28 to FY30', unit: 'pp', scale: 100, step: 0.5, dp: 2, group: 'costs' },
  { key: 'taper_it_pp', label: 'IT growth taper: pp off each year, FY28 to FY30', unit: 'pp', scale: 100, step: 0.5, dp: 2, group: 'costs' },
  { key: 'sebi_ipf_ratio', label: 'SEBI / IPF, share of operating revenue', unit: '%', scale: 100, step: 0.1, dp: 3, group: 'costs' },
  { key: 'tax_rate', label: 'Tax rate', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'costs' },
  { key: 'shares_cr', label: 'Shares', unit: 'Cr', scale: 1, step: 0.1, dp: 2, group: 'costs' },
  { key: 'online_base', label: 'Online data: base a quarter', unit: '₹ Cr', scale: 1, step: 0.1, dp: 3, group: 'pl' },
  { key: 'online_slope', label: 'Online data: ₹ Cr per lakh net new accounts', unit: '₹ Cr', scale: 1, step: 0.01, dp: 4, group: 'pl' },
  { key: 'treasury_yield', label: 'Treasury yield a year', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'pl' },
  { key: 'payout', label: 'Dividend payout of FY PAT', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'pl' },
  { key: 'capex', label: 'Capex a year', unit: '₹ Cr', scale: 1, step: 0.5, dp: 2, group: 'pl' },
  // Driver model v2 (costs_v2): shown in the drawer only when the cost mode is v2; lever names carry the engine's v2_ prefix
  { key: 'v2_g_employee', label: 'Employee growth a year (D1), same each year H2 FY27 to FY30', unit: '%', scale: 100, step: 0.25, dp: 2, group: 'v2' },
  { key: 'v2_ipf_ratio', label: 'IPF ratio r (of PBT less investment income, D3)', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'v2' },
  { key: 'v2_capex_cr_year', label: 'Cash capex a year (D4)', unit: '₹ Cr', scale: 1, step: 5, dp: 1, group: 'v2' },
  { key: 'v2_dep_delta', label: 'Depreciation rate delta', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'v2' },
  { key: 'v2_sebi_pct_aic', label: 'SEBI annual fee, share of AIC', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'v2' },
  { key: 'v2_dp_pct_aic', label: 'DP incentive, share of AIC', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'v2' },
  { key: 'v2_kyc_pct_online', label: 'KYC / onboarding, share of online data income', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'v2' },
  { key: 'v2_evoting_cost_pct', label: 'e-voting cost, share of e-voting income', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'v2' },
  { key: 'v2_ecas_cost_pct', label: 'e-CAS cost, share of e-CAS income', unit: '%', scale: 100, step: 0.5, dp: 2, group: 'v2' },
  { key: 'v2_sms_rs_per_account', label: 'SMS and communication, ₹ per average BO account a year', unit: '₹', scale: 1, step: 0.01, dp: 2, group: 'v2' },
  { key: 'v2_esign_cr_year', label: 'e-sign cost a year', unit: '₹ Cr', scale: 1, step: 0.5, dp: 2, group: 'v2' },
  { key: 'v2_csr_pct', label: 'CSR, share of 3-year average PBT', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'v2' },
  { key: 'v2_impairment_pct_oprev', label: 'Bad debt, share of operating revenue', unit: '%', scale: 100, step: 0.1, dp: 2, group: 'v2' },
];
const CDSL_V_COST_MODES = [['v2', 'Driver model v2'], ['workbook', 'Workbook']];
const CDSL_V_AIC_SOURCES = [['m1', 'Market holders'], ['m2', 'BO accounts'], ['avg', 'Average']];
const CDSL_V_K_CHOICES = [['last', 'Last'], ['mean4', '4-yr mean'], ['trend', 'Trend']];
const CDSL_V_NIFTY_PRESETS = [['ab', 'AB view'], ['flat', 'Flat (0 %)'], ['up5', '+5 % a quarter'], ['dn3', '−3 % ×4, then +3 %']];

// State. base = published lines { row: { period: { value, tag, ... } } }; baseRun = the mirror at the default levers (equal to
// the published lines, checked on load); sc = the mirror run of the open scenario, null when nothing is changed
let CDSL_V = null;
function cdslVFresh() {
  return { lines: [], ev: {}, doc: null, run: null, model: null, base: {}, baseRun: null, baseSwitches: {}, defLevers: {}, ok: false, reason: '',
    val: null, valDef: null, valSave: null, valWin: '3Y', valFrom: '', valTo: '', scen: { levers: {}, switches: {} }, sc: null, scErr: '', m2cache: {}, open: {}, draw: {}, plView: 'a', aicView: 'sum', txnView: 'model', regWin: 'ALL', regFrom: '', regTo: '', regLines: { holder: true, nifty: true, aic: false }, aicSens: null, v2ev: null, pubV2: false, wbCache: {} };
}

// ── data ─────────────────────────────────────────────────────────────────────
// 'Q3 FY 2027' → 'Q3FY27', 'FY 2028' → 'FY28'
function cdslVPeriod(key) {
  let m = /^Q(\d) FY (\d{4})$/.exec(key);
  if (m) return `Q${m[1]}FY${m[2].slice(2)}`;
  m = /^FY (\d{4})$/.exec(key);
  return m ? `FY${m[1].slice(2)}` : key;
}
function cdslVLabel(p) { return p.replace(/^(Q\d)(FY\d+)$/, '$1 $2'); }
async function cdslVFetch(view, runId) {
  const url = `/api/cdsl?view=${view}${runId ? `&run=${runId}` : ''}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}
function cdslVIndex(lines) {
  const base = {};
  for (const l of lines) {
    if (!/^r\d+$/.test(String(l.line))) continue;   // the v2_* component lines of a costs_v2 run are not P&L rows
    const row = parseInt(String(l.line).slice(1), 10);
    (base[row] = base[row] || {})[cdslVPeriod(l.period_key)] = { value: l.value, tag: l.tag, unit: l.unit, label: l.label, row_ref: l.row_ref };
  }
  return base;
}
// The mirror at the default levers must give every published line (0.01 for ₹ Cr, 1e-6 for ratios); returns the offenders
function cdslVParityOff(base, rows) {
  const off = [];
  for (const row of Object.keys(base)) for (const p of Object.keys(base[row])) {
    const want = base[row][p].value, got = rows[row] && rows[row][p];
    if (want == null) continue;
    const tol = CDSL_V_RATIO_ROWS.has(+row) ? 1e-6 : 0.01;
    if (got == null || !(Math.abs(got - want) <= tol)) off.push(`r${row} ${p}`);
  }
  return off;
}
async function cdslVLoad(owns) {
  // The run first: lines, evidence and inputs are then asked for that run, so they always come from one run
  const hbP = fetch('./data/cdsl_high_beta.json').then(r => r.ok ? r.json() : null).catch(() => null);   // static study, not the run
  const ssP = fetch('./data/cdsl_sellside.json').then(r => r.ok ? r.json() : null).catch(() => null);   // hand-kept sell-side register, not the run
  const defP = fetch('/api/cdsl-defaults').then(r => r.ok ? r.json() : null).catch(() => null);   // target price settings saved as the default
  const [run, val] = await Promise.all([cdslVFetch('run'), cdslVFetch('valuation').catch(() => null)]);
  const [lines, evidence, doc] = await Promise.all(['lines', 'evidence', 'inputs'].map(v => cdslVFetch(v, run && run.run_id)));
  if (owns && !owns()) return;
  const S = cdslVFresh();
  S.lines = lines; S.doc = doc; S.run = run; S.hb = await hbP; S.ss = await ssP;
  S.valDef = cdslWDefParse(await defP);
  if (S.valDef) S.valWin = S.valDef.period;
  S.val = val && Array.isArray(val.daily) && val.daily.some(r => r.pe != null) ? val : null;
  evidence.forEach(e => { S.ev[e.chart_key] = e.payload; });
  S.base = cdslVIndex(lines);
  try {
    S.model = cdslModelInputs(doc.inputs);
    // The base is the published run. Since AB approved costs_v2 (4 Dec 2026) that is the driver model v2: the mirror runs on the
    // published switches and must give every published line (estimates included). Workbook mode is a scenario switch.
    S.v2ev = doc.costs_v2 && doc.costs_v2.evidence ? doc.costs_v2.evidence : null;
    S.pubV2 = doc.switches.costs_mode === 'v2';
    S.baseSwitches = Object.assign({}, doc.switches);
    S.baseRun = cdslModelRun(S.model, null, S.baseSwitches, S.v2ev);
    S.defLevers = Object.assign({}, S.baseRun.levers);
    const off = cdslVParityOff(S.base, S.baseRun.rows);
    if (S.v2ev) {
      const v2 = (S.baseRun.v2 || cdslModelRun(S.model, null, Object.assign({}, S.baseSwitches, { costs_mode: 'v2' }), S.v2ev).v2).levers;
      Object.keys(v2).forEach(k => { if (typeof v2[k] === 'number') S.defLevers['v2_' + k] = v2[k]; });
    }
    S.ok = off.length === 0;
    S.reason = off.length ? `${off.length} published lines differ, first ${off.slice(0, 3).join(', ')}` : '';
  } catch (err) { S.ok = false; S.reason = err.message; }
  CDSL_V = S;
  if (S.ok) cdslVRestore();
}
function cdslVRestore() {
  try {
    const saved = cdslWStoreGet(CDSL_V_STORE) || JSON.parse(sessionStorage.getItem(CDSL_V_STORE) || 'null');
    if (saved && saved.levers && saved.switches && !(saved.switches.costs_mode === 'v2' && !CDSL_V.v2ev)) {
      Object.keys(saved.levers).forEach(k => { if (!cdslVHas(CDSL_V.defLevers, k) || !CDSL_V_DRAWER_BASE.includes(k)) delete saved.levers[k]; });   // only what the drawer can show
      Object.keys(saved.switches).forEach(k => { if (k !== 'costs_mode') delete saved.switches[k]; });
      Object.keys(saved.switches).forEach(k => { if (saved.switches[k] === CDSL_V.baseSwitches[k]) delete saved.switches[k]; });   // a switch equal to the base is no change
      CDSL_V.scen = saved; cdslVScenarioRun();
    }
  } catch (err) { CDSL_V.scen = { levers: {}, switches: {} }; CDSL_V.sc = null; }
}

// ── scenario ─────────────────────────────────────────────────────────────────
function cdslVSame(x, y) {
  if (x && typeof x === 'object') return JSON.stringify(x) === JSON.stringify(y);
  return Math.abs(x - y) <= 1e-12 * Math.max(1, Math.abs(x));
}
// What is changed from the workbook defaults: [{ id, label }], one per Nifty quarter, lever and switch
function cdslVChanges() {
  const out = [], S = CDSL_V.scen, def = CDSL_V.defLevers;
  Object.keys(S.levers).forEach(k => {
    if (k === 'nifty_view') CDSL_V_EST_Q.forEach(q => { if (!cdslVSame(S.levers[k][q], def[k][q])) out.push({ id: `nifty ${q}`, label: `Nifty 500 ${cdslVLabel(q)}` }); });
    else if (cdslVBlocks(k)) Object.keys(S.levers[k]).forEach(b => out.push({ id: `${k}.${b}`, label: `${k}.${b}` }));
    else out.push({ id: k, label: k });
  });
  Object.keys(S.switches).forEach(k => out.push({ id: k, label: k === 'costs_mode' ? `Cost mode: ${S.switches[k] === 'v2' ? 'Driver model v2' : 'Workbook'}` : k }));
  return out;
}
function cdslVScenarioRun() {
  const S = CDSL_V;
  S.m2cache = {}; S.scErr = '';
  if (!cdslVChanges().length) { S.sc = null; return; }
  S.wbCache = {};
  try { S.sc = cdslModelRun(S.model, S.scen.levers, Object.assign({}, S.baseSwitches, S.scen.switches), S.v2ev); }
  catch (err) { S.sc = null; S.scErr = err.message; }
}
// levers keyed by block (a year or half-year): a scenario holds only the blocks that are changed, as the mirror takes them
const CDSL_V_BLOCK_LEVERS = ['ipo_appetite', 'employee_growth', 'it_growth', 'admin_growth'];
function cdslVBlocks(k) { return CDSL_V_BLOCK_LEVERS.includes(k); }
function cdslVLeverVal(eff, key) { const [k, b] = key.split('.'); return b ? eff[k][b] : eff[k]; }
function cdslVLeverSet(levers, key) { const [k, b] = key.split('.'); return b ? !!(levers[k] && cdslVHas(levers[k], b)) : cdslVHas(levers, k); }
function cdslVSetLever(key, value) {
  const S = CDSL_V, [bk, blk] = key.split('.');
  if (blk) {
    const cur = Object.assign({}, S.scen.levers[bk]);
    cur[blk] = value;
    if (cdslVSame(value, S.defLevers[bk][blk])) delete cur[blk];
    if (Object.keys(cur).length) S.scen.levers[bk] = cur; else delete S.scen.levers[bk];
    return;
  }
  if (key === 'nifty_view') S.scen.levers.nifty_view = value;
  else S.scen.levers[key] = value;
  if (cdslVSame(S.scen.levers[key], S.defLevers[key])) delete S.scen.levers[key];
}
function cdslVSetSwitch(key, value) {
  const S = CDSL_V;
  S.scen.switches[key] = value;
  if (value === S.baseSwitches[key]) delete S.scen.switches[key];
  if (key === 'costs_mode' && value !== 'v2') Object.keys(S.scen.levers).forEach(k => { if (k.startsWith('v2_')) delete S.scen.levers[k]; });   // v2 levers only exist under v2
}
function cdslVEff() { return CDSL_V.sc || CDSL_V.baseRun; }   // the run behind the 'Scenario' figures: the open scenario, else the published base
function cdslVIsV2() { return !!cdslVEff().v2; }
function cdslVApply() {
  cdslVScenarioRun();
  cdslWStoreSet(CDSL_V_STORE, cdslVChanges().length ? CDSL_V.scen : null);   // the applied inputs stay the default in this browser until changed or reset
  cdslVRender();
  cdslVSyncDrawer();
}
function cdslVReset() {
  CDSL_V.scen = { levers: {}, switches: {} };
  cdslVApply();
}

// ── value access: mode 'b' = published, 's' = scenario (falls back to the published figure when nothing is changed) ──
function cdslVG(mode, row, p) {
  if (mode === 's' && CDSL_V.sc) { const r = CDSL_V.sc.rows[row]; return r && r[p] != null ? r[p] : null; }
  const c = CDSL_V.base[row] && CDSL_V.base[row][p];
  return c ? c.value : null;
}
function cdslVTag(row, p) { const c = CDSL_V.base[row] && CDSL_V.base[row][p]; return c ? c.tag : 'estimate'; }
function cdslVLev(mode, key) { return mode === 's' && CDSL_V.sc ? CDSL_V.sc.levers[key] : CDSL_V.defLevers[key]; }
function cdslVAux(mode) { return mode === 's' && CDSL_V.sc ? CDSL_V.sc.aux : CDSL_V.baseRun.aux; }
function cdslVSwitch(key) { return Object.assign({}, CDSL_V.baseSwitches, CDSL_V.scen.switches)[key]; }
// Method 1 bill of a FY (folios, AIC) whatever the P&L source is: the mirror keeps the Method 1 numbers in aic_alt
function cdslVM1(mode, fy) {
  const res = mode === 's' && CDSL_V.sc ? CDSL_V.sc : null, q4 = 'Q4' + fy;
  if (!res) return { folios: cdslVG('b', 17, q4), aic: cdslVG('b', 20, q4) };
  if (res.switches.aic_source === 'm1' || !res.aux.aic_alt || !res.aux.aic_alt.m1[fy]) return { folios: res.rows[17][q4], aic: res.rows[20][q4] };
  return res.aux.aic_alt.m1[fy];
}
// Method 2 bills FY28..FY30 (avg_accounts lakh, k, folios, aic): not in the published run, so the mirror with aic_source m2
function cdslVM2(mode) {
  const S = CDSL_V, key = mode === 's' && S.sc ? 's' : 'b';
  if (!S.m2cache[key]) {
    const lev = key === 's' ? S.scen.levers : null, sw = Object.assign({}, S.baseSwitches, key === 's' ? S.scen.switches : {}, { aic_source: 'm2' });
    S.m2cache[key] = cdslModelRun(S.model, lev, sw, S.v2ev).aux.aic_alt.m2;
  }
  return S.m2cache[key];
}

// ── formatting and shared pieces ─────────────────────────────────────────────
function cdslVNum(v, d = 1) { return v == null || !isFinite(v) ? '—' : fmtNum(v, d); }
function cdslVPct(v, d = 1) { return v == null || !isFinite(v) ? '—' : `${(v * 100).toFixed(d)} %`; }
function cdslVSigned(v, d = 1, pct = false) {
  if (v == null || !isFinite(v)) return '—';
  const x = pct ? v * 100 : v, r = +x.toFixed(d);
  return r === 0 ? '—' : `${r > 0 ? '+' : '−'}${fmtNum(Math.abs(r), d)}${pct ? ' pp' : ''}`;
}
function cdslVYoy(v, prev) { return v == null || prev == null || !prev ? null : v / prev - 1; }
function cdslVYearNum(fy) { return parseInt(String(fy).slice(2), 10); }
function cdslVPrevFy(fy) { return 'FY' + (cdslVYearNum(fy) - 1); }
function cdslVSources(panels) {
  const out = [];
  panels.forEach(k => ((CDSL_V.ev[k] && CDSL_V.ev[k].source_refs) || []).forEach(r => { r = String(r).replace(/\s*\(saved[^)]*\)/, ''); if (!out.includes(r)) out.push(r); }));
  return out;
}
// "Source" footer: published rows (9_PL_Model row numbers) and evidence panels' own references
function cdslVFoot(rows, panels = []) {
  const refs = rows.map(r => `<code>${r}</code>`).join(', ');
  const ev = cdslVSources(panels);
  return `Source: published CDSL run ${escHtml(CDSL_V.run.as_of)} (engine ${escHtml(CDSL_V.run.engine_version)})${rows.length ? `, 9_PL_Model rows ${refs}` : ''}${ev.length ? `; ${ev.map(escHtml).join('; ')}` : ''}.`;
}
function cdslVHow(html) { return rxHow('How this is calculated', `<p class="rx-val-p">${html}</p>`); }

// A period table: columns [{ p, label, tag }], rows [{ label, d, pct, get(p, mode) }]. With a scenario open, a row that differs in
// any period shows Base | Scenario | Δ as three lines and the header chip of an estimate period turns to Scenario.
function cdslVTable(cols, rows, { first = 'Rs crore', cls = '' } = {}) {
  const sc = !!CDSL_V.sc;
  const diff = (r, p) => { if (r.sect) return false; const b = r.get(p, 'b'), s = r.get(p, 's'); return sc && b != null && s != null && Math.abs(b - s) > 1e-9 * Math.max(1, Math.abs(b)); };
  const rowDiff = r => sc && cols.some(c => diff(r, c.p));
  const chip = c => c.tag === 'actual' ? rxChip('Actual', 'ok') : rows.some(r => diff(r, c.p)) ? rxChip('Scenario', 'warn') : rxChip('Estimate', 'data');
  const f = (v, r) => r.pct ? cdslVPct(v, r.d == null ? 1 : r.d) : cdslVNum(v, r.d == null ? 1 : r.d);
  const body = rows.map(r => {
    if (r.sect) return `<tr class="cdsl-sec"><td class="rx-l" colspan="${cols.length + 1}">${r.label}</td></tr>`;
    if (!rowDiff(r)) return `<tr class="${r.cls || ''}"><td class="rx-l">${r.label}</td>${cols.map(c => `<td>${f(r.get(c.p, 's'), r)}</td>`).join('')}</tr>`;
    const tr = (c, label, cell) => `<tr class="${c}"><td class="rx-l">${label}</td>${cols.map(c => `<td>${cell(c)}</td>`).join('')}</tr>`;
    return tr(`cdsl-r-b ${r.cls || ''}`, `${r.label} <span class="cdsl-sub">Base</span>`, c => f(r.get(c.p, 'b'), r))
      + tr('cdsl-r-s', '<span class="cdsl-sub">Scenario</span>', c => f(r.get(c.p, 's'), r))
      + tr('cdsl-r-d', '<span class="cdsl-sub">Δ</span>', c => { const b = r.get(c.p, 'b'), s = r.get(c.p, 's'); return b == null || s == null ? '—' : cdslVSigned(s - b, r.d == null ? 1 : r.d, !!r.pct); });
  }).join('');
  return `<div class="rx-scroll"><table class="rx-table cdsl-tbl ${cls}"><thead>
    <tr><th scope="col" class="rx-l">${first}</th>${cols.map(c => `<th scope="col">${c.label}</th>`).join('')}</tr>
    <tr class="cdsl-tags"><td class="rx-l"></td>${cols.map(c => `<td>${chip(c)}</td>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}
function cdslVFyCols(fys) { return fys.map(fy => ({ p: fy, label: fy, tag: cdslVTag(20, 'Q4' + fy) })); }

function cdslVRunLabel(run) { run = run || CDSL_V.run; return (run.switches_named || []).includes('costs_v2') ? 'Published run: 4 Dec 2026 workbook inputs, driver model v2' : 'Parity run of the 4 Dec 2026 workbook'; }
function cdslVTop(tab) {
  const S = CDSL_V, n = cdslVChanges().length;
  const meta = `<div class="brk-runbar"><span>As of <b>${escHtml(rxDate(S.run.as_of))}</b></span><span>${escHtml(cdslVRunLabel())}</span><span>Engine <code>${escHtml(S.run.engine_version)}</code></span>
    <span>${rxChip('Actual', 'ok')} ${rxChip('Estimate', 'data')} ${rxChip('Scenario', 'warn')}</span></div>`;
  const btn = S.ok ? `<button type="button" class="rx-btn" data-cdsl="inputs">Inputs</button>` : '';
  const mode = S.ok && S.v2ev ? `<div class="cdsl-ctl"><div><div class="rx-lbl">Cost mode</div>${rxSeg('cdslCost', CDSL_V_COST_MODES, cdslVSwitch('costs_mode'), 'Cost mode')}</div></div>` : '';
  const warn = S.ok ? '' : rxAlert(`<b>Scenario unavailable: engine mirror differs.</b> ${escHtml(S.reason)}. The published figures are shown as they are.`);
  const banner = n ? rxAlert(`<b>Scenario active: ${n} input${n === 1 ? '' : 's'} changed.</b> Tables show Base, Scenario and Δ. Nothing is saved to the server. <button type="button" class="rx-btn" data-cdsl="reset">Reset to base</button>`, 'info')
    : S.scErr ? rxAlert(`Scenario could not run: ${escHtml(S.scErr)}`) : '';
  return `<div class="cdsl-top">${meta}${btn}</div>${mode}${warn}${banner}`;
}
function cdslVBlock(tab, key, title, body) {
  const open = CDSL_V.open[`${tab}-${key}`] !== false;
  return `<details class="cdsl-block" data-cdsl-det="${tab}-${key}"${open ? ' open' : ''}><summary><h2 class="cdsl-bh">${title}</h2></summary>${body}</details>`;
}
function cdslVShell(tab, lead, proj, meth, evid) {
  return `<div class="rx cdsl-wrap">${cdslVTop(tab)}${lead}
    <section class="cdsl-block cdsl-proj"><h2 class="cdsl-bh">Projections</h2>${proj}</section>
    ${cdslVBlock(tab, 'meth', 'Methodology', meth)}${cdslVBlock(tab, 'evid', 'Evidence', evid)}</div>`;
}
function cdslVKpi(label, v, vb, sub, d = 1) {
  const sc = CDSL_V.sc && vb != null && v != null && Math.abs(v - vb) > 1e-9 * Math.max(1, Math.abs(vb));
  // the change between the two figures as shown, so it never disagrees with them by a rounding step
  const extra = sc ? `<div class="rx-kpi-s">Base ${cdslVNum(vb, d)} (${cdslVSigned(+v.toFixed(d) - +vb.toFixed(d), d)})</div>` : '';
  return rxKpi(label, cdslVNum(v, d), sub, { accent: !!sc, extra });
}

// ── charts ───────────────────────────────────────────────────────────────────
const CDSL_V_EST_FROM = 9;   // dashed from the last reported quarter
function cdslVLine(label, data, color, extra = {}) {
  return Object.assign({ type: 'line', label, data, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0, spanGaps: false }, extra);
}
function cdslVDash(from) { return { segment: { borderDash: c => c.p0DataIndex >= from ? [5, 4] : undefined } }; }

// ── tab 1: AIC ───────────────────────────────────────────────────────────────
function cdslVAicChainQ() {
  const act = CDSL_V_ALL_Q.map(q => cdslVG('b', 11, q));
  const holders = CDSL_V_ALL_Q.map(q => cdslVG('b', 13, q));
  const ds = [cdslVLine('Nifty 500', act, RX.grey, Object.assign({ yAxisID: 'y' }, cdslVDash(CDSL_V_EST_FROM))),
    cdslVLine('Market holders, Cr', holders, RX.model, Object.assign({ yAxisID: 'y1' }, cdslVDash(CDSL_V_EST_FROM)))];
  if (CDSL_V.sc) {
    const cut = (row, q, i) => i >= CDSL_V_EST_FROM ? cdslVG('s', row, q) : null;
    ds.push(cdslVLine('Nifty 500, scenario', CDSL_V_ALL_Q.map((q, i) => cut(11, q, i)), RX.rev, { yAxisID: 'y', borderDash: [2, 3] }));
    ds.push(cdslVLine('Holders, scenario', CDSL_V_ALL_Q.map((q, i) => cut(13, q, i)), RX.rev, { yAxisID: 'y1' }));
  }
  rxChart('brk-cdsl-aic-chainq', 'cdsl-cv-aic-chainq', 300, { type: 'line', data: { labels: CDSL_V_ALL_Q.map(cdslVLabel), datasets: ds },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: {
      y: { position: 'left', title: { display: true, text: 'Nifty 500' }, ticks: { callback: v => fmtNum(v, 0), maxTicksLimit: 6 } },
      y1: { position: 'right', title: { display: true, text: 'Holders, Cr' }, grid: { drawOnChartArea: false }, ticks: { maxTicksLimit: 6 } },
      x: { ticks: { maxRotation: 60, autoSkip: true, maxTicksLimit: 12 }, grid: { display: false } } } } });
}
function cdslVAicBillYears() { return ['FY25', 'FY26', 'FY27', 'FY28', 'FY29', 'FY30']; }
function cdslVAvgHoldersFor(mode, fy) {   // bill FY → average holders of the previous FY (Cr)
  const rows = (CDSL_V.ev.m1_k_by_year || {}).rows || [], hit = rows.find(r => r.avg_fy === cdslVPrevFy(fy));
  if (cdslVYearNum(fy) > 26) return cdslVG(mode, 15, 'Q4' + cdslVPrevFy(fy));
  if (hit) return hit.avg_holders_cr;
  // before the workbook's years: the same half-weighted average of 8a's cleaned quarter-end holders (m1_organic_vs_new)
  const H = {}, y = 2000 + cdslVYearNum(cdslVPrevFy(fy));
  (((CDSL_V.ev.m1_organic_vs_new || {}).rows) || []).forEach(r => { H[r.quarter] = r.cleaned_holders_cr; });
  const q = [`Mar-${y - 1}`, `Jun-${y - 1}`, `Sep-${y - 1}`, `Dec-${y - 1}`, `Mar-${y}`].map(k => H[k]);
  return q.every(cdslWOk) ? (0.5 * q[0] + q[1] + q[2] + q[3] + 0.5 * q[4]) / 4 : null;
}
function cdslVAicRegression() {
  const e = CDSL_V.ev.m1_regression;
  if (!e) return;
  const pts = e.points.map(p => ({ x: p.x_nifty500_trailing_return_to_prior_qe, y: p.y_holder_growth_qoq }));
  const xs = pts.map(p => p.x), lo = Math.min(...xs), hi = Math.max(...xs);
  const line = (a, b) => [{ x: lo, y: a + b * lo }, { x: hi, y: a + b * hi }];
  const ds = [{ type: 'scatter', label: 'Quarters', data: pts, backgroundColor: RX.model, pointRadius: 4 },
    { type: 'line', label: 'Fit', data: line(e.a, e.b), borderColor: RX.ink, borderWidth: 2, pointRadius: 0, parsing: false }];
  if (CDSL_V.sc && (cdslVLev('s', 'a') !== cdslVLev('b', 'a') || cdslVLev('s', 'b') !== cdslVLev('b', 'b'))) {
    ds.push({ type: 'line', label: 'Fit, scenario', data: line(cdslVLev('s', 'a'), cdslVLev('s', 'b')), borderColor: RX.rev, borderDash: [5, 4], borderWidth: 2, pointRadius: 0, parsing: false });
  }
  const pct = v => `${(v * 100).toFixed(0)}%`;
  rxChart('brk-cdsl-aic-reg', 'cdsl-cv-aic-reg', 300, { data: { datasets: ds }, options: { responsive: true, maintainAspectRatio: false, parsing: false,
    scales: { x: { type: 'linear', title: { display: true, text: e.x_label }, ticks: { callback: pct } }, y: { title: { display: true, text: 'Holder growth QoQ' }, ticks: { callback: pct } } },
    plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: x ${(c.parsed.x * 100).toFixed(1)}%, y ${(c.parsed.y * 100).toFixed(2)}%` } } } } });
}
// Holder growth vs the lagged Nifty 500 return over time, line against line as in the workbook (AB, 8 Dec 2026): up to 10 years
// (8a rows 11-50, Dec-2016 on; the payload's history), cut to the period picked. The fit uses only the in_regression quarters.
const CDSL_V_REG_WINS = [['5Y', '5Y'], ['4Y', '4Y'], ['3Y', '3Y'], ['2Y', '2Y'], ['custom', 'Custom'], ['ALL', 'ALL']];
const CDSL_V_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function cdslVQLab(d) { return `${CDSL_V_MON[+d.slice(5, 7) - 1]}-${d.slice(2, 4)}`; }
function cdslVRegHistory() {
  const e = CDSL_V.ev.m1_regression;
  if (!e) return [];
  return e.history || e.points.map(p => ({ date: p.date, holder_growth_qoq: p.y_holder_growth_qoq, nifty500_12m_to_prior_qe: p.x_nifty500_trailing_return_to_prior_qe, in_regression: true }));
}
// Pure: the quarters of `hist` in the period `win` ('ALL', 'NY', or 'custom' with from / to quarter-end dates, inclusive)
function cdslVRegWindow(hist, win, from, to) {
  if (!hist.length || win === 'ALL') return hist.slice();
  if (win === 'custom') return hist.filter(p => (!from || p.date >= from) && (!to || p.date <= to));
  const last = hist[hist.length - 1].date, n = parseInt(win, 10);
  const start = `${+last.slice(0, 4) - n}${last.slice(4)}`;   // the quarter-end n years back is excluded: n × 4 quarters
  return hist.filter(p => p.date > start);
}
function cdslVAicRegCtl() {
  const S = CDSL_V, hist = cdslVRegHistory();
  if (!hist.length) return '';
  const opt = sel => hist.map(p => `<option value="${p.date}"${p.date === sel ? ' selected' : ''}>${cdslVQLab(p.date)}</option>`).join('');
  const custom = S.regWin === 'custom' ? ` <label class="cdsl-wlbl">From <select data-cdsl-reg="from">${opt(S.regFrom || hist[0].date)}</select></label>
    <label class="cdsl-wlbl">To <select data-cdsl-reg="to">${opt(S.regTo || hist[hist.length - 1].date)}</select></label>` : '';
  const chk = CDSL_V_REG_LINES.map(l => `<label class="cdsl-wchk"><input type="checkbox" data-cdsl-regline="${l.key}" style="accent-color:${RX[l.color]}"${S.regLines[l.key] ? ' checked' : ''}> ${l.label}</label>`).join('');
  return `<div class="cdsl-wrow">${cdslWSeg('cdslRegWin', CDSL_V_REG_WINS, S.regWin, 'Period', true)}${custom}
    <span class="cdsl-wlbl">${hist.length} quarters on file, ${cdslVQLab(hist[0].date)} to ${cdslVQLab(hist[hist.length - 1].date)}</span></div>
    <div class="cdsl-wrow cdsl-wchks" role="group" aria-label="Lines shown"><span class="cdsl-wlbl">Show</span>${chk}</div>`;
}
// The lines AB can switch on and off (8 Dec 2026): holder growth and the Nifty 500 return by default, AIC income on request
const CDSL_V_REG_LINES = [{ key: 'holder', label: 'Holder growth QoQ', color: 'model' }, { key: 'nifty', label: 'Nifty 500, 12m to prior quarter-end', color: 'rev' },
  { key: 'aic', label: 'AIC income growth, YoY', color: 'ink' }];
// Pure: AIC income growth of each FY over the FY before (P&L row 23, filed actuals both years) at that FY's March
// quarter-end; other quarters null (AB, 8 Dec 2026: growth, not the level)
function cdslVRegAic(pts) {
  return pts.map(p => {
    if (p.date.slice(5, 7) !== '03') return null;
    const y = +p.date.slice(2, 4), c = cdslWCell(23, `FY${y}`), b = cdslWCell(23, `FY${String(y - 1).padStart(2, '0')}`);
    if (c.v == null || c.est || b.v == null || b.est || !(b.v > 0)) return null;
    return { v: c.v / b.v - 1, src: `AIC FY${y} ₹ ${c.v} Cr ÷ FY${y - 1} ₹ ${b.v} Cr − 1. FY${y}: ${c.src}. FY${y - 1}: ${b.src}` };
  });
}
function cdslVAicRegTime() {
  const S = CDSL_V, pts = cdslVRegWindow(cdslVRegHistory(), S.regWin, S.regFrom, S.regTo), on = S.regLines;
  if (!pts.length) return;
  const pct = v => `${(v * 100).toFixed(0)}%`, aic = cdslVRegAic(pts);
  const ds = [];
  if (on.holder) ds.push(cdslVLine('Holder growth QoQ (left)', pts.map(p => p.holder_growth_qoq), RX.model, { yAxisID: 'y', pointRadius: 2, _fmt: 'pct' }));
  if (on.nifty) ds.push(cdslVLine('Nifty 500, 12 months to prior quarter-end (right)', pts.map(p => p.nifty500_12m_to_prior_qe), RX.rev, { yAxisID: 'y1', pointRadius: 2, _fmt: 'pct' }));
  if (on.aic) ds.push(cdslVLine('AIC income growth YoY, FY ending that March (right)', aic.map(a => a && a.v), RX.ink, { yAxisID: 'y1', pointRadius: 3, spanGaps: true, borderDash: [5, 3] }));
  rxChart('brk-cdsl-aic-regts', 'cdsl-cv-aic-regts', 320, { data: { labels: pts.map(p => cdslVQLab(p.date)), datasets: ds },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: {
      y: { display: !!on.holder, position: 'left', title: { display: true, text: 'Holder growth QoQ' }, ticks: { callback: pct } },
      y1: { display: !!(on.nifty || on.aic), position: 'right', title: { display: true, text: [on.nifty && 'Nifty 500 12m return', on.aic && 'AIC growth YoY'].filter(Boolean).join(' · ') }, ticks: { callback: pct }, grid: { drawOnChartArea: false } },
      x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 14 } } },
    plugins: { tooltip: { callbacks: {
      label: c => `${c.dataset.label}: ${(c.parsed.y * 100).toFixed(1)}%`,
      footer: items => { if (!items.length) return ''; const i = items[0].dataIndex, f = [];
        if (aic[i] && on.aic) f.push(aic[i].src);
        if (!pts[i].in_regression) f.push('Before the regression window: context only');
        return f.join('\n'); } } } } } });
}
function cdslVAicCompare() {
  const yrs = cdslVAicBillYears(), ev = CDSL_V.ev, sc = CDSL_V.sc;
  const m1bt = {}, m2bt = {};
  ((ev.m1_backtest || {}).rows || []).forEach(r => { m1bt[r.bill_fy] = r.pred_folios; });
  (((ev.m2_backtest || {}).bases || {}).monthly || { backtest: [] }).backtest.filter(r => r.rule === 'a_last').forEach(r => { m2bt[r.bill_fy] = r.folios; });
  const proj = (mode, fy, which) => cdslVYearNum(fy) <= 27 ? null : which === 1 ? cdslVM1(mode, fy).folios : cdslVM2(mode)[fy].folios;
  const m1 = yrs.map(fy => cdslVYearNum(fy) <= 27 ? (m1bt[fy] != null ? m1bt[fy] : null) : proj('b', fy, 1));
  const m2 = yrs.map(fy => cdslVYearNum(fy) <= 27 ? (m2bt[fy] != null ? m2bt[fy] : null) : (CDSL_V.ok ? proj('b', fy, 2) : null));
  const ds = [{ type: 'bar', label: 'Billed folios, actual (Cr)', data: yrs.map(fy => cdslVYearNum(fy) <= 27 ? cdslVG('b', 17, 'Q4' + fy) : null), backgroundColor: RX.light, borderWidth: 0 },
    cdslVLine('Method 1 (market holders)', m1, RX.model, { pointRadius: 4 }), cdslVLine('Method 2 (BO accounts)', m2, RX.rev, { pointRadius: 4 })];
  if (sc) {
    ds.push(cdslVLine('M1, scenario', yrs.map(fy => proj('s', fy, 1)), RX.model, { borderDash: [4, 3], pointRadius: 4, pointStyle: 'rectRot' }));
    ds.push(cdslVLine('M2, scenario', yrs.map(fy => (CDSL_V.ok && cdslVYearNum(fy) > 27) ? cdslVM2('s')[fy].folios : null), RX.rev, { borderDash: [4, 3], pointRadius: 4, pointStyle: 'rectRot' }));
  }
  rxChart('brk-cdsl-aic-cmp', 'cdsl-cv-aic-cmp', 300, { data: { labels: yrs.map(fy => `${fy} bill`), datasets: ds },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { title: { display: true, text: 'Billed folios, Cr' }, beginAtZero: true }, x: { grid: { display: false } } } } });
}

function cdslVBacktestRows(rows) {
  return rows.map(r => `<tr><td class="rx-l">${r.bill_fy}</td><td>${cdslVNum(r.pred_folios, 2)}</td><td>${cdslVNum(r.actual_folios, 2)}</td><td>${cdslVPct(r.folio_error)}</td>
    <td>${cdslVNum(r.pred_aic, 1)}</td><td>${cdslVNum(r.reported_aic, 1)}</td><td>${cdslVPct(r.aic_error)}</td></tr>`).join('');
}
// ── AIC, simplified for the CIO (AB, 6 Dec 2026): four views in the wealth dashboard's format.
// Summary = one bill-year table and one sentence; Drivers = levers, the quarterly chain and a sensitivity grid; Evidence = the
// three panels behind the growth equation; Appendix = everything else (BO-accounts method, extra checks, methodology).
const CDSL_V_AIC_VIEWS = [['sum', 'Summary'], ['drv', 'Drivers'], ['evd', 'Evidence'], ['app', 'Appendix']];
// Transaction income: the forecast, then the daily tracker's three pages (js/30-brokers.js, broker CDSL) shown inside this tab
// where the tracker has no view of its own (the depository site; AB, 6 Dec 2026). Its builders write into the section ids the
// tracker view would have had (tab-brk-cdsl-summary / -daily / -calib), so they run unchanged.
const CDSL_V_TXN_VIEWS = [['model', 'Forecast'], ['summary', 'Revenue summary'], ['daily', 'Daily revenue'], ['calib', 'Calibration']];
function cdslVTrkInTab() {
  return typeof BRK_VIEWS !== 'undefined' && BRK_VIEWS.some(d => d.view === 'cdsl') && !VIEW_MODES.brokers.views.cdsl;
}
async function cdslVTrkShow(view) {
  const el = document.getElementById('tab-' + brokerTabId('cdsl', view));
  if (!el) return;
  try {
    if (!BRK.summary || BRK_BROKER.id !== 'CDSL') {
      el.innerHTML = '<div class="brk-wrap"><div class="brk-empty">Loading the daily tracker…</div></div>';
      await brkLoad(BRK_VIEWS.find(d => d.view === 'cdsl'), 'live');
    }
    if (CDSL_V.txnView !== view || !document.body.contains(el)) return;   // moved on while loading
    if (view === 'summary') buildBrokersSummary(); else brkShow(view);
  } catch (err) {
    console.error('CDSL tracker failed', err);
    el.innerHTML = `<div class="brk-wrap"><div class="brk-empty">The daily tracker could not load: ${escHtml(err.message)}</div></div>`;
  }
}
const CDSL_V_AIC_ACT = ['FY23', 'FY24', 'FY25', 'FY26', 'FY27'], CDSL_V_AIC_EST = ['FY28', 'FY29', 'FY30'];
function cdslVAicMode(fy) { return CDSL_V_AIC_EST.includes(fy) ? 's' : 'b'; }   // a bill already raised is actual
function cdslVAicSrc(fy, what) { return `${CDSL_V_AIC_EST.includes(fy) ? (CDSL_V.sc ? 'Scenario: your inputs, engine mirror' : `Estimate: published run ${CDSL_V.run.as_of}`) : `Actual bill: published run ${CDSL_V.run.as_of}`}, ${what}`; }
// Nifty 500 return over a holder year: the four QoQ returns compounded (9_PL_Model row 10 from Q1 FY25; 8a col O before)
function cdslVAicN500Fy(hy, mode) {
  const qs = cdslVQuarters(hy);
  let r = qs.map(q => cdslVG(mode, 10, q));
  if (r.some(v => v == null)) {
    const yr = 2000 + cdslVYearNum(hy), lab = [`Jun-${yr - 1}`, `Sep-${yr - 1}`, `Dec-${yr - 1}`, `Mar-${yr}`];
    const ud = ((CDSL_V.ev.m1_up_down || {}).quarters || []);
    r = lab.map(l => { const h = ud.find(x => x.quarter === l); return h ? h.n500_qoq : null; });
  }
  return r.some(v => v == null) ? null : r.reduce((a, x) => a * (1 + x), 1) - 1;
}
function cdslVAicShare(hy, mode) {   // CDSL share of the holder year: calibrated years from 6_Method2, then the run's path
  const k = ((CDSL_V.ev.m1_k_by_year || {}).rows || []).find(r => r.avg_fy === hy);
  if (cdslVYearNum(hy) <= 27) return k ? k.share : null;   // none before FY23: no NSDL account counts
  const sp = (cdslVAux(mode) || {}).aic_share;   // flat (workbook) or share_decay path, per holder year
  return sp && sp[hy] != null ? sp[hy] : cdslVLev(mode, 'share');
}
// Bills before the 9_PL_Model quarters (FY23, FY24): k and folios from 6_Method2, the residual from the next back-test row,
// the P&L AIC from pl_history. CDSL disclosed no folios for the FY23 bill, so its folios, k and residual stay n/d.
function cdslVAicHist(fy) {
  const ev = CDSL_V.ev, k = (((ev.m1_k_by_year || {}).rows) || []).find(r => r.avg_fy === cdslVPrevFy(fy)) || {};
  const nx = 'FY' + (cdslVYearNum(fy) + 1), bt = (((ev.m1_backtest || {}).rows) || []).find(r => r.bill_fy === nx) || {};
  const pl = ((((ev.pl_history || {}).annual || {}).r23 || {})[fy] || {}).v;
  const folios = k.billed_folios_cr, res = bt.residual_prev;
  return { k: k.k, folios, res, pl, aic: cdslWOk(folios) && cdslWOk(res) ? folios * 11 + res : pl };
}
// The bill-year chain: { label, cls, fmt, get(fy) → { v, src } }
function cdslVAicChain() {
  const P = cdslVPrevFy, M = cdslVAicMode, cr = (v, d) => cdslWCr(v, d), pct = v => cdslWPct(v, 1);
  const val = (fy, v, what) => ({ v, src: cdslVAicSrc(fy, what) });
  const aicOf = fy => cdslVM1(M(fy), fy).aic ?? cdslVAicHist(fy).aic;
  const foliosOf = fy => cdslVM1(M(fy), fy).folios ?? cdslVAicHist(fy).folios;
  return [
    { group: 'Market: the holder year (the FY before the bill)' },
    { label: 'Nifty 500 return over the holder year', fmt: pct, noGrowth: true, get: fy => val(fy, cdslVAicN500Fy(P(fy), M(fy)), `${P(fy)}: four quarterly Nifty 500 returns compounded (9_PL_Model row 10; 8a col O before FY25)`) },
    { label: 'Average market holders, Cr', fmt: v => cr(v, 2), get: fy => val(fy, cdslVAvgHoldersFor(M(fy), fy), `average holders of ${P(fy)}: (½ opening March + Jun + Sep + Dec + ½ closing March) ÷ 4 (6_Method2 row 13; 9_PL_Model row 15)`) },
    { group: 'Bill: billed folios × ₹ per folio + residual' },
    { label: '× CDSL share of demat accounts', fmt: pct, noGrowth: true, get: fy => val(fy, cdslVAicShare(P(fy), M(fy)), cdslVSwitch('share_mode') === 'decay' ? `CDSL ÷ (CDSL + NSDL) accounts, ${P(fy)} average (5_CDSL_Share to FY27; then +2.15 pp a year, each year's rise 0.95× the last: share_decay, AB 11 Dec 2026)` : `CDSL ÷ (CDSL + NSDL) accounts, ${P(fy)} average (5_CDSL_Share; lever from FY28)`) },
    { label: '× k (folios per CDSL holder)', fmt: v => cdslWCr(v, 3), noGrowth: true, get: fy => val(fy, cdslVG(M(fy), 21, 'Q4' + fy) ?? cdslVAicHist(fy).k, 'billed folios ÷ (holders × share): calibrated to FY27, then FY26 k × (1 + k growth) a year (9_PL_Model row 21)') },
    { label: '= Billed folios, Cr', fmt: v => cr(v, 2), strong: true, get: fy => val(fy, foliosOf(fy), 'holders × share × k; FY25–FY27 disclosed by CDSL (9_PL_Model row 17)') },
    { label: '× ₹ per folio', fmt: v => cr(v, 0), noGrowth: true, get: fy => val(fy, cdslVLev(M(fy), 'tariff'), 'SEBI tariff, unchanged since FY16') },
    { label: '+ Residual, ₹ Cr', fmt: v => cr(v, 0), noGrowth: true, get: fy => val(fy, cdslVG(M(fy), 19, 'Q4' + fy) ?? cdslVAicHist(fy).res, cdslVSwitch('residual_mode') === 'grow' ? 'reported AIC − folios × ₹ 11: slab minimums, unlisted issuers (9_PL_Model row 19; FY27 value, then +10% a year from FY28: residual_growth, AB 11 Dec 2026)' : 'reported AIC − folios × ₹ 11: slab minimums, unlisted issuers (9_PL_Model row 19; held at FY27)') },
    { label: '= AIC for the bill year, ₹ Cr', fmt: v => cr(v, 0), strong: true, tot: true, get: fy => val(fy, aicOf(fy), fy === 'FY23' ? 'AIC booked in FY23 (CDSL Annual Report FY23): folios not disclosed, so the bill is not split' : 'folios × ₹ per folio + residual; FY27 = H1 × 2 (9_PL_Model row 20)') },
    // AIC growth year on year: each bill ÷ the bill before − 1, on the bills shown above (AB, 18 Dec 2026)
    { label: 'YoY', fmt: v => cdslWSgn(v), memo: true, noGrowth: true, noNd: true, cls: 'yoy', get: fy => {
      const pf = P(fy), a = aicOf(fy), b = aicOf(pf), v = cdslWOk(a) && cdslWOk(b) && b > 0 ? a / b - 1 : null;
      const booked = [pf, fy].filter(y => !cdslWOk(foliosOf(y)));   // a year without billed folios shows AIC booked, not a bill
      return { v, src: v === null ? `AIC YoY ${fy}: blank — no ${pf} bill to compare` : `AIC YoY ${fy}: ₹ ${cr(a, 0)} Cr ÷ ₹ ${cr(b, 0)} Cr (${pf}) − 1`
        + (booked.length ? ` (${booked.join(' and ')}: AIC booked in the P&L, as CDSL disclosed no bill split)` : '') };
    } },
    { label: 'AIC booked in the P&L, ₹ Cr', fmt: v => cr(v, 0), memo: true, get: fy => val(fy, cdslVG(M(fy), 23, fy) ?? cdslVAicHist(fy).pl, 'the four quarters of row 23 (a quarter of the bill each quarter)') },
  ];
}
function cdslVAicSumTable() {
  const act = CDSL_V_AIC_ACT, est = CDSL_V_AIC_EST, lastA = act[act.length - 1], lastE = est[est.length - 1], cols = act.length + est.length + 3;
  const thead = `<tr><th class="th l stick">Bill year</th>${act.map(y => `<th class="th">${y}</th>`).join('')}<th class="th">YoY (${lastA})</th>${est.map(y => `<th class="th est">${y}E</th>`).join('')}<th class="th">${lastA}–${lastE.slice(2)}E CAGR</th></tr>`;
  const body = cdslVAicChain().map(r => {
    if (r.group) return `<tr class="grp"><td colspan="${cols}">${r.group}</td></tr>`;
    const c = {}, at = y => (c[y] = c[y] || r.get(y));
    const g = (a, b, n, what) => {
      if (r.noGrowth) return '<td class="td num mut">—</td>';
      const x = at(a).v, y = at(b).v, v = cdslWOk(x) && cdslWOk(y) && x > 0 && y > 0 ? Math.pow(y / x, 1 / n) - 1 : null;
      return `<td class="td num ${v == null || r.memo ? 'mut' : v > 0 ? 'up' : 'dn'}">${cdslWNum(cdslWSgn(v), what)}</td>`;
    };
    const V = (y, fc) => { const x = at(y), nd = !fc && !r.noNd && !cdslWOk(x.v);   // an actual year with no disclosure (not for a derived row)
      return `<td class="td num${fc ? ' fc' : ''}${nd ? ' mut' : ''}">${cdslWNum(nd ? 'n/d' : r.fmt(x.v), nd ? 'Not disclosed: CDSL gave no billed folios for the FY23 bill, and there are no NSDL account counts for FY22' : x.src)}</td>`; };
    return `<tr class="${r.memo ? 'memo' : ''}${r.strong ? ' strong' : ''}${r.tot ? ' tot' : ''}${r.cls ? ` ${r.cls}` : ''}"><td class="td stick">${r.label}</td>${act.map(y => V(y, false)).join('')}${g('FY26', lastA, 1, `${lastA} ÷ FY26 − 1`)}${est.map(y => V(y, true)).join('')}${g(lastA, lastE, est.length, `(${lastE} ÷ ${lastA})^(1/${est.length}) − 1`)}</tr>`;
  }).join('');
  return `<div class="cdsl-scroll"><table class="cdsl-wt"><thead>${thead}</thead><tbody>${body}</tbody></table></div>`;
}
function cdslVAicHeadline() {
  const a27 = cdslVM1('b', 'FY27').aic, a28 = cdslVM1('s', 'FY28'), a30 = cdslVM1('s', 'FY30').aic;
  const cagr = cdslWOk(a27) && cdslWOk(a30) ? Math.pow(a30 / a27, 1 / 3) - 1 : null;
  return `<p class="cdsl-head"><b>FY28E AIC ₹ ${cdslWCr(a28.aic, 0)} Cr</b> (${cdslWSgn(cdslVYoy(a28.aic, a27))} on the FY27 bill of ₹ ${cdslWCr(a27, 0)} Cr) on ${cdslWCr(a28.folios, 1)} Cr billed folios; <b>FY30E ₹ ${cdslWCr(a30, 0)} Cr</b>, ${cdslWSgn(cagr)} a year.
    Billed folios follow market holders, and holders follow the Nifty 500 with a lag (Evidence); k, the folios per CDSL holder, is the main swing factor (Drivers).</p>`;
}
function cdslVAicCrossCheck() {
  if (!CDSL_V.ok) return '';
  const m2 = cdslVM2('s'), cells = CDSL_V_AIC_EST.map(fy => { const a = m2[fy].aic, b = cdslVM1('s', fy).aic; return `${fy}E ₹ ${cdslWCr(a, 0)} Cr (${cdslWSgn(cdslVYoy(a, b))} vs the table)`; });
  return `<p class="cdsl-ties"><b>Cross-check, BO-accounts method</b> (average CDSL BO accounts × folios per account, Appendix): ${cells.join(' · ')}. The P&L uses the ${{ m1: 'market-holders method (this table)', m2: 'BO-accounts method', avg: 'average of the two methods' }[cdslVSwitch('aic_source')] || 'market-holders method'}.</p>`;
}
function cdslVAicSummary() {
  return cdslVAicHeadline() + cdslWSection('AIC by bill year', '₹ Cr unless stated · a bill is raised in April on the previous FY\'s holders · estimates shaded',
    cdslVAicSumTable() + cdslWFoot(`${cdslWTag('Actual')} FY23–FY27: bills CDSL disclosed (FY27 AIC = H1 × 2). n/d: not disclosed (CDSL gave no folios for the FY23 bill; no FY22 NSDL accounts for the share). ${cdslWTag('Estimate', 'info')} FY28E–FY30E: the published run of ${escHtml(rxDate(CDSL_V.run.as_of))}${CDSL_V.sc ? ', replaced by the open scenario' : ''}. AIC YoY: each bill ÷ the bill before − 1. Hover any number for its source.`))
    + cdslVAicCrossCheck();
}
// Drivers: the inputs, the quarterly chain, and a sensitivity grid on the published inputs
function cdslVAicKg3() {
  const r = ((CDSL_V.ev.m1_k_by_year || {}).rows || []), k = fy => (r.find(x => x.avg_fy === fy) || {}).k;
  return cdslWOk(k('FY26')) && cdslWOk(k('FY23')) ? Math.pow(k('FY26') / k('FY23'), 1 / 3) - 1 : null;
}
function cdslVAicLevers() {
  const S = CDSL_V, L = S.defLevers, sc = S.sc, nv = m => cdslVLev(m, 'nifty_view'), qs = Object.keys(L.nifty_view);
  const avg = (m, sel) => { const v = nv(m), x = qs.filter(sel).map(q => v[q]); return x.reduce((a, b) => a + b, 0) / x.length; };
  const rows = [
    ['Nifty 500 view, Q3 FY27–Q4 FY28', m => cdslWPct(avg(m, q => cdslVYearNum(q.slice(-4)) <= 28), 2) + ' a quarter', 'Sets the 12-month return that drives holder growth; the biggest lever from the FY29 bill'],
    ['Nifty 500 view, FY29–FY30', m => cdslWPct(avg(m, q => cdslVYearNum(q.slice(-4)) > 28), 2) + ' a quarter', 'Same, later years'],
    ['a: holder growth with a flat market', m => cdslWPct(cdslVLev(m, 'a'), 2) + ' a quarter', `Fitted, Mar-22 to Sep-26 (R² ${fmtNum(L.r2, 2)}, ${L.n_regression_points} quarters)`],
    ['b: extra growth per 1.00 of 12-month return', m => fmtNum(cdslVLev(m, 'b'), 3), 'So +10% on the Nifty 500 adds about ' + cdslWPct(L.b * 0.1, 1) + ' a quarter'],
    ['CDSL share of demat accounts', m => cdslWPct(cdslVLev(m, 'share'), 1), cdslVSwitch('share_mode') === 'decay' ? 'FY27 to date; the AIC bills then use +2.15 pp a year, decaying 5% a year (share_decay)' : 'FY27 to date, held flat'],
    ...(cdslVSwitch('share_mode') === 'decay' ? [['Share rise, first year (FY28 holders)', m => cdslWPct(cdslVLev(m, 'share_step'), 2), 'Average yearly rise FY24–FY27 (AB, 11 Dec 2026); then × the decay each year'],
      ['Share rise decay a year', m => fmtNum(cdslVLev(m, 'share_step_decay'), 2) + '×', 'FY28 holders 82.5%, FY29 84.5%, FY30 86.5% on the published inputs']] : []),
    ['k growth a year (from the FY28 bill)', m => cdslWPct(cdslVLev(m, 'k_growth'), 1), `Last year's rise in k; the 3-year average is ${cdslWPct(cdslVAicKg3(), 1)}`],
    ['Residual, ₹ Cr a year', m => cdslWCr(cdslVLev(m, 'residual'), 0), cdslVSwitch('residual_mode') === 'grow' ? 'FY27 value; grows from the FY28 bill (residual_growth)' : 'Held at the FY27 run-rate'],
    ...(cdslVSwitch('residual_mode') === 'grow' ? [['Residual growth a year (from FY28)', m => cdslWPct(cdslVLev(m, 'residual_growth'), 1), 'AB, 11 Dec 2026: ₹ 96.8 / 106.4 / 117.1 Cr for the FY28 / FY29 / FY30 bills on the published inputs']] : []),
    ['₹ per folio', m => cdslWCr(cdslVLev(m, 'tariff'), 0), 'SEBI tariff'],
  ];
  const body = rows.map(([l, f, w]) => { const b = f('b'), s = sc ? f('s') : b; return `<tr><td class="td stick">${l}</td><td class="td num">${b}</td>${sc ? `<td class="td num${s !== b ? ' cell-unfav' : ''}">${s}</td>` : ''}<td class="td wrap mut">${w}</td></tr>`; }).join('');
  return `<div class="cdsl-scroll"><table class="cdsl-wt"><thead><tr><th class="th l stick">Input</th><th class="th">Published</th>${sc ? '<th class="th est">Scenario</th>' : ''}<th class="th l">What it does</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
const CDSL_V_AIC_SENS_NIFTY = [['flat', 'Flat (0% a quarter)'], ['ab', 'Published view'], ['up5', '+5% a quarter'], ['dn3', '−3% ×4, then +3%']];
function cdslVAicSens() {
  const S = CDSL_V;
  if (!S.ok) return '<p class="cdsl-winfo warn">The grid needs the engine mirror, which differs from the published run.</p>';
  const kg = [[0, 'k flat'], [cdslVAicKg3(), 'k, 3-yr avg'], [S.defLevers.k_growth, 'k, last year']].filter(x => cdslWOk(x[0]));
  S.aicSens = S.aicSens || {};
  const cell = (nk, g) => {
    const key = `${nk}|${g}`;
    if (!S.aicSens[key]) { const r = cdslModelRun(S.model, { k_growth: g, nifty_view: cdslVNiftyPreset(nk) }, Object.assign({}, S.baseSwitches, { aic_source: 'm1' }), S.v2ev); S.aicSens[key] = { f29: r.rows[20].Q4FY29, f30: r.rows[20].Q4FY30 }; }
    return S.aicSens[key];
  };
  const pub = cell('ab', S.defLevers.k_growth);
  const body = CDSL_V_AIC_SENS_NIFTY.map(([nk, nl]) => `<tr><td class="td stick">${nl}</td>${kg.map(([g]) => {
    const c = cell(nk, g), base = nk === 'ab' && g === S.defLevers.k_growth;
    return `<td class="td num${base ? ' b' : ''}">${cdslWNum(`${cdslWCr(c.f29, 0)} / ${cdslWCr(c.f30, 0)}`, `FY29E / FY30E AIC, ₹ Cr: published inputs with this Nifty view and k growth ${cdslWPct(g, 2)} (engine mirror). Published: ${cdslWCr(pub.f29, 0)} / ${cdslWCr(pub.f30, 0)}`)}</td>`;
  }).join('')}</tr>`).join('');
  return `<div class="cdsl-scroll"><table class="cdsl-wt"><thead><tr><th class="th l stick">Nifty 500 view</th>${kg.map(([g, l]) => `<th class="th">${l} (${cdslWPct(g, 1)})</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}
function cdslVAicDrivers() {
  return cdslWSection('Inputs behind the projection', 'the Nifty 500 view can be changed with Inputs (top right); the rest are the published run', cdslVAicLevers())
    + cdslWSection('Sensitivity: FY29E / FY30E AIC, ₹ Cr', 'published inputs, one change at a time · bold = published', cdslVAicSens()
      + cdslWFoot('The FY28 bill is set by FY27 holders, already half reported, so it barely moves; the Nifty view and k matter from the FY29 bill. Each cell re-runs the engine mirror with that Nifty view and k growth.'))
    + cdslWSection('Nifty 500 → market holders, by quarter', 'dashed from Q3 FY27: the view, not reported', `<div class="cdsl-scroll pad">${rxCanvas('cdsl-cv-aic-chainq')}${rxLegend([{ label: 'Nifty 500 (left)', color: RX.grey, kind: 'line' }, { label: 'Market holders, Cr (right)', color: RX.model, kind: 'line' }].concat(CDSL_V.sc ? [{ label: 'Scenario', color: RX.rev, kind: 'line' }] : []))}</div>` + cdslWFoot(cdslVFoot([11, 13])));
}
// Evidence: the three panels behind the growth equation
function cdslVAicWhyTable() {
  const ev = CDSL_V.ev, ic = ev.m1_index_choice, cor = ev.m1_correlations, rows = [];
  if (ic) {
    rows.push({ group: `Quarterly: total holder growth, Mar-22 to Sep-26 (the fit the projection uses)` });
    ic.rows.forEach(r => rows.push({ l: r.label.replace(/\s*\(used\)$/, ''), c: r.correlation, n: r.n, src: r.cells, b: r.used }));
  }
  if (cor) {
    rows.push({ group: 'Workbook checks: organic holder growth, Mar-16 to Sep-26' });
    cor.rows.forEach(r => { const l = r.label.replace(/^Correlation:\s*/i, ''); rows.push({ l: l.charAt(0).toUpperCase() + l.slice(1), c: r.value, src: r.cell }); });
  }
  if (ic && ic.annual) {
    rows.push({ group: 'Annual: FY organic holder growth, FY18–FY26' });
    ic.annual.forEach(r => rows.push({ l: r.label, c: r.correlation, n: 9, src: r.cells }));
  }
  if (!rows.length) return cdslVMissingNote([['m1_index_choice', 'the Nifty 500 vs other-driver correlations']]);
  const body = rows.map(r => r.group ? `<tr class="grp"><td colspan="4">${r.group}</td></tr>`
    : `<tr${r.b ? ' class="strong"' : ''}><td class="td stick wrap">${escHtml(r.l)}${r.b ? ' ' + cdslWTag('used', 'accent') : ''}</td><td class="td num">${cdslWNum(fmtNum(r.c, 2), r.src)}</td><td class="td num">${cdslWNum(fmtNum(r.c * r.c, 2), 'correlation squared')}</td><td class="td num mut">${r.n == null ? '—' : r.n}</td></tr>`).join('');
  return `<div class="cdsl-scroll"><table class="cdsl-wt"><thead><tr><th class="th l stick">Holder growth against</th><th class="th">Correlation</th><th class="th">R²</th><th class="th">Points</th></tr></thead><tbody>${body}</tbody></table></div>`
    + (ic ? cdslWFoot(escHtml(ic.note)) : '');
}
function cdslVAicBacktestTable() {
  const ev = CDSL_V.ev, bt = ev.m1_backtest, tk = ev.m1_trended_k, kby = ev.m1_k_by_year;
  if (!bt) return '';
  const tkOf = Object.fromEntries(((tk || {}).rows || []).map(r => [r.bill_fy, r]));
  const body = bt.rows.map(r => `<tr><td class="td stick">${r.bill_fy}</td><td class="td num">${cdslWCr(r.actual_folios, 2)}</td><td class="td num">${cdslWCr(r.pred_folios, 2)}</td><td class="td num">${cdslWSgn(r.folio_error)}</td>
    <td class="td num">${tkOf[r.bill_fy] ? cdslWCr(tkOf[r.bill_fy].pred_folios, 2) : '—'}</td><td class="td num">${tkOf[r.bill_fy] ? cdslWSgn(tkOf[r.bill_fy].error) : '—'}</td><td class="td num">${cdslWCr(r.reported_aic, 0)}</td><td class="td num">${cdslWCr(r.pred_aic, 0)}</td><td class="td num">${cdslWSgn(r.aic_error)}</td></tr>`).join('');
  const k = kby ? `<p class="cdsl-ties" style="padding:8px 12px">k by year (billed folios ÷ holders ÷ share): ${kby.rows.filter(r => r.k != null).map(r => `${r.avg_fy} ${fmtNum(r.k, 3)}`).join(' → ')}. It has risen every year, so a flat k under-predicts; the projection grows k by last year's rise.</p>` : '';
  return `<div class="cdsl-scroll"><table class="cdsl-wt"><thead><tr><th class="th l stick">Bill</th><th class="th">Actual folios, Cr</th><th class="th">Predicted (flat k)</th><th class="th">Error</th><th class="th">Predicted (trended k)</th><th class="th">Error</th><th class="th">Reported AIC</th><th class="th">Predicted AIC</th><th class="th">Error</th></tr></thead><tbody>${body}</tbody></table></div>${k}`
    + cdslWFoot(`Walk-forward: each bill predicted with only the data before it. Mean absolute error ${cdslWPct(bt.mae_folios, 1)} on folios, ${cdslWPct(bt.mae_aic, 1)} on AIC. ${cdslVFoot([], ['m1_backtest', 'm1_trended_k', 'm1_k_by_year'])}`);
}
function cdslVAicEvidenceW() {
  const reg = CDSL_V.ev.m1_regression;
  const s1 = reg ? cdslWSection('1 · Holders follow the Nifty 500 with a lag', `holder growth = a + b × Nifty 500 return over the 12 months to the prior quarter-end · a ${cdslWPct(reg.a, 2)}, b ${fmtNum(reg.b, 3)}, R² ${fmtNum(reg.r2, 2)}, ${reg.n} quarters`,
    `<div class="pad">${cdslVAicRegCtl()}${rxCanvas('cdsl-cv-aic-regts')}</div>
    <div class="cdsl-grid2 cdsl-scroll pad"><div>${rxCanvas('cdsl-cv-aic-reg')}${rxLegend([{ label: 'Quarter', color: RX.model, kind: 'dot' }, { label: 'Fit: a + b × return', color: RX.ink, kind: 'line' }])}</div><div></div></div>`
    + cdslWFoot(`Top: holder growth and the Nifty 500 return over the 12 months to the prior quarter-end, quarter by quarter, as in the workbook (8a columns L and S, from Dec-2016). AIC income growth, if ticked: P&L row 23 of each FY over the FY before, plotted at that FY's March quarter-end, on the right-hand axis. The bill is raised each April on the previous FY's holders, so a year's AIC growth follows the holder growth of the year before. The tooltip gives each year's source. Bottom: the ${reg.n} quarters the fit uses (from ${cdslVQLab(((reg.points || [])[0] || { date: '2022-03-31' }).date)}) as a scatter, with the fitted line the projection uses; earlier quarters are context only. ${cdslVFoot([], ['m1_regression'])}`)) : cdslVMissingNote([['m1_regression', 'the holder-growth regression']]);
  return s1 + cdslWSection('2 · Why the Nifty 500, and why 12 months lagged', 'correlation with holder growth, by driver', cdslVAicWhyTable())
    + cdslWSection('3 · Has it worked? Back-test of past bills', 'market-holders method', cdslVAicBacktestTable());
}
// Appendix: the rest, in the old panel style
function cdslVAicAppendix() {
  const ev = CDSL_V.ev, m2b = ev.m2_backtest, m2k = ev.m2_k_by_year, src = cdslVSwitch('aic_source');
  const srcSeg = CDSL_V.ok ? `<div class="cdsl-ctl"><div><div class="rx-lbl">AIC used in the P&L</div>${rxSeg('cdslSrc', CDSL_V_AIC_SOURCES, src, 'AIC used in the P&L')}</div></div>` : '';
  const panels = [
    rxPanel({ title: 'Which AIC the P&L uses', right: srcSeg, body: cdslVTable(cdslVFyCols(CDSL_V_FYS), [{ label: `AIC in the P&L (${{ m1: 'market holders', m2: 'BO accounts', avg: 'average' }[src] || 'market holders'})`, d: 1, get: (p, m) => cdslVG(m, 23, p) }]), foot: cdslVFoot([23]) }),
    rxPanel({ title: 'BO-accounts method by bill year', meta: 'not in the published run: computed by the engine mirror', body: cdslVM2Table(), foot: 'Source: engine mirror (js/35-cdsl-model.js, tested against the engine) on the published inputs; projected month-ends are a Tusk assumption pending AB.' }),
    rxPanel({ title: 'Market-holders vs BO-accounts method vs billed folios', body: `${rxCanvas('cdsl-cv-aic-cmp')}${rxLegend([{ label: 'Billed folios, actual', color: RX.light }, { label: 'Market holders', color: RX.model, kind: 'line' }, { label: 'BO accounts', color: RX.rev, kind: 'line' }])}<p class="rx-chart-note">Up to the FY27 bill: back-test predictions (monthly basis, last k); from the FY28 bill: projections.</p>`, foot: cdslVFoot([17], ['m1_backtest', 'm2_backtest']) })];
  const m2t = base => { const b = ((m2b || {}).bases || {})[base]; return !b ? '' : `<div class="rx-scroll"><table class="rx-table"><thead><tr><th class="rx-l">Rule</th><th class="rx-l">Bill</th><th>k (folios per account)</th><th>Avg accounts, lakh</th><th>Folios, Cr</th><th>Actual, Cr</th><th>Error</th><th>AIC</th><th>Reported</th><th>Error</th></tr></thead><tbody>
    ${b.backtest.map(r => `<tr><td class="rx-l">${r.rule}</td><td class="rx-l">${r.bill_fy}</td><td>${fmtNum(r.k, 3)}</td><td>${cdslVNum(r.avg, 0)}</td><td>${cdslVNum(r.folios, 2)}</td><td>${cdslVNum(r.actual_folios, 2)}</td><td>${cdslVPct(r.folio_error)}</td><td>${cdslVNum(r.aic, 1)}</td><td>${cdslVNum(r.reported_aic, 1)}</td><td>${cdslVPct(r.aic_error)}</td></tr>`).join('')}</tbody></table></div>`; };
  if (m2b) panels.push(rxPanel({ title: 'Back-test, BO-accounts method', meta: 'monthly basis, then quarter-end basis', body: `<div class="rx-table-cap">Monthly basis (default): average of the 12 monthly intervals</div>${m2t('monthly')}<div class="rx-table-cap">Quarter-end basis: mean of Jun, Sep, Dec, Mar</div>${m2t('quarter_end')}<p class="rx-foot">${escHtml(m2b.note || '')} Rules: a = last k, b = 4-year mean, c = trend.</p>`, foot: cdslVFoot([], ['m2_backtest']) }));
  if (m2k) panels.push(rxPanel({ title: 'Folios per BO account by year', body: `<div class="rx-scroll"><table class="rx-table"><thead><tr><th class="rx-l">Average of</th><th>Monthly basis</th><th>Quarter-end basis</th></tr></thead><tbody>
    ${m2k.rows.map(r => `<tr><td class="rx-l">${r.avg_fy}</td><td>${fmtNum(r.k_monthly, 3)}</td><td>${fmtNum(r.k_quarter_end, 3)}</td></tr>`).join('')}</tbody></table></div>`, foot: cdslVFoot([], ['m2_k_by_year']) }));
  return `<div class="rx cdsl-app">${rxPanel({ title: 'Methodology', body: cdslVAicMethodology() })}<div class="cdsl-stack">${panels.concat(cdslVAicEvidenceMore()).join('')}</div>
    ${cdslVMissingNote([['m1_index_choice', 'the Nifty 500 vs other-driver correlations'], ['m1_up_down', 'up vs down quarters'], ['m1_organic_vs_new', 'organic vs new-listing growth'], ['m1_implied_folios_monthly', 'the monthly implied-folios cross-check'], ['m2_bo_monthly', 'the monthly BO-accounts chart'], ['m2_active_accounts', 'the active-accounts note']])}</div>`;
}
function cdslVAicMethodology() {
  const L = CDSL_V.defLevers, v = CDSL_V.doc.levers.nifty_view, q = Object.keys(v);
  return `<div class="cdsl-steps"><ol>
    <li><b>Tariff.</b> ₹ ${fmtNum(L.tariff, 0)} a year per folio, billed in April on the previous FY's average folios and booked evenly over the four quarters.</li>
    <li><b>Market holders.</b> Quarter-end holders across all listed companies (shareholder database, cleaned of spikes, half-yearly filers filled): ${cdslVNum(cdslVG('b', 13, 'Q2FY27'), 2)} Cr at Sep-26.</li>
    <li><b>Growth.</b> Holder growth in a quarter = a + b × Nifty 500 return over the 12 months to the prior quarter-end: a ${cdslVPct(L.a, 2)}, b ${fmtNum(L.b, 3)} (R² ${fmtNum(L.r2, 2)}, ${L.n_regression_points} quarters).</li>
    <li><b>Nifty view.</b> ${cdslVPct(v[q[0]])} a quarter to Q4 FY28, ${cdslVPct(v[q[q.length - 1]])} after (the workbook).</li>
    <li><b>FY average.</b> (½ × opening March + June + September + December + ½ × closing March) ÷ 4.</li>
    <li><b>Billed folios.</b> Previous FY average holders × CDSL share (${cdslVPct(L.share, 2)}${cdslVSwitch('share_mode') === 'decay' ? `, then +${cdslVPct(L.share_step, 2)} a year decaying ${fmtNum(L.share_step_decay, 2)}× a year from the FY29 bill` : ''}) × k (${fmtNum(L.k, 4)} for FY26, growing ${cdslVPct(L.k_growth, 2)} a year from the FY28 bill).</li>
    <li><b>AIC.</b> Billed folios × ₹ ${fmtNum(L.tariff, 0)} + residual (₹ ${fmtNum(L.residual, 2)} Cr${cdslVSwitch('residual_mode') === 'grow' ? `, growing ${cdslVPct(L.residual_growth, 1)} a year from the FY28 bill` : ''}); each quarter is a quarter of the year. FY27 AIC is H1 × 2 because the FY27 bill is already raised.</li></ol>
    <p><b>BO-accounts method</b> (the cross-check; the workbook's "method 1"): bill of FY t+1 = average CDSL BO accounts over FY t × folios per account (last / 4-year mean / trend), × ₹ ${fmtNum(L.tariff, 0)} + the same residual. Projected month-ends are a Tusk assumption (industry accounts growing at the online-data rate, CDSL at its share), pending AB. The market-holders method is the workbook's "Method 2".</p></div>`;
}
function cdslVM2Table() {
  if (!CDSL_V.ok) return '<div class="rx-empty">BO-accounts projections need the engine mirror, which differs from the published run.</div>';
  const fy = ['FY28', 'FY29', 'FY30'], tar = m => cdslVLev(m, 'tariff');
  const res = (p, m) => { const rp = (cdslVAux(m) || {}).aic_residual; return rp && rp[p] != null ? rp[p] : cdslVLev(m, 'residual'); };
  const rows = [
    { label: 'Average CDSL BO accounts, lakh', d: 0, get: (p, m) => cdslVM2(m)[p].avg_accounts },
    { label: 'Folios per account (k)', d: 3, get: (p, m) => cdslVM2(m)[p].k },
    { label: 'Billed folios, Cr', d: 2, get: (p, m) => cdslVM2(m)[p].folios },
    { label: 'Folios × ₹ per folio', d: 1, get: (p, m) => cdslVM2(m)[p].folios * tar(m) },
    { label: 'Residual', d: 1, get: (p, m) => res(p, m) },
    { label: '<b>AIC</b>', d: 1, get: (p, m) => cdslVM2(m)[p].aic }];
  return cdslVTable(fy.map(f => ({ p: f, label: f, tag: 'estimate' })), rows, { first: 'Bill year' });
}
function cdslVBuildAic() {
  const S = CDSL_V, view = S.aicView || 'sum', n = cdslVChanges().length;
  const seg = cdslWSeg('cdslAicView', CDSL_V_AIC_VIEWS, view, 'AIC views');
  const intro = `<p class="cdsl-intro">Annual issuer charges: ₹ ${fmtNum(S.defLevers.tariff, 0)} a year on every folio CDSL holds, billed each April on the previous year's average.
    Actuals: CDSL's disclosed bills. Estimates ${cdslWTag('Estimate', 'info')}: the published run of ${escHtml(rxDate(S.run.as_of))}; change the Nifty 500 view with Inputs.${n ? ` ${cdslWTag('Scenario', 'known')} Scenario active: ${n} input${n === 1 ? '' : 's'} changed, saved in this browser until you change or reset them. <button type="button" class="cdsl-wlink" data-cdsl="reset">Reset to base</button>` : ''}</p>`;
  const top = `<div class="cdsl-wrow">${seg}${intro}${cdslWCtl()}</div>${cdslWAlerts()}`;
  const body = { sum: cdslVAicSummary, drv: cdslVAicDrivers, evd: cdslVAicEvidenceW, app: cdslVAicAppendix }[view]();
  return `<div class="rx cdsl-w cdsl-aic">${top}${body}</div>`;
}
function cdslVDrawAic() {
  const view = CDSL_V.aicView || 'sum';
  if (view === 'drv') cdslVAicChainQ();
  if (view === 'evd') { cdslVAicRegression(); cdslVAicRegTime(); }
  if (view === 'app') {
    try { cdslVDrawAicMore(); } catch (err) { console.error('CDSL model: evidence charts failed', err); }
    try { cdslVAicCompare(); } catch (err) { console.error('CDSL model: comparison chart failed', err); }
  }
}

// ── tab 2: Transaction income ────────────────────────────────────────────────
function cdslVTxnAux(mode, row, q) { const t = cdslVAux(mode).txn; return t && t[row] ? t[row][q] : null; }
function cdslVBuildTxn() {
  const inTab = cdslVTrkInTab(), view = inTab ? CDSL_V.txnView || 'model' : 'model';
  // the view switch sits first, in the wealth style, on every view, so it does not move when the view changes
  const seg = inTab ? `<div class="cdsl-w"><div class="cdsl-wrow">${cdslWSeg('cdslTxnView', CDSL_V_TXN_VIEWS, view, 'Transaction income views')}</div></div>` : '';
  if (view !== 'model') return `<div class="rx cdsl-wrap">${seg}<div class="cdsl-trk" id="tab-${brokerTabId('cdsl', view)}"></div></div>`;
  const lead = rxAlert('The Q3 FY27 figure is the workbook\'s typed nowcast, ₹ ' + fmtNum(cdslVLev('b', 'txn_q3fy27_nowcast'), 2) + ' Cr, until the live-nowcast switch. ' + (inTab ? 'The day-by-day tracker is under Revenue summary, Daily revenue and Calibration above.' : 'The day-by-day tracker is the existing CDSL view (button on the chart).'), 'info');
  const kpis = rxKpis(CDSL_V_FYS.map(fy => {
    const v = cdslVG('s', 24, fy), vb = cdslVG('b', 24, fy), pv = cdslVG('s', 24, cdslVPrevFy(fy));
    return cdslVKpi(`${fy} transaction charges, ₹ Cr`, v, vb, `${rxSignedPct(cdslVYoy(v, pv))} YoY`);
  }), 'Transaction charges');
  const qc = CDSL_V_EST_Q.map(q => ({ p: q, label: cdslVLabel(q), tag: cdslVTag(24, q) }));
  const aux = (row, d, label) => ({ label, d, get: (p, m) => cdslVTxnAux(m, row, p) });
  const qrows = [aux(16, 1, 'CDSL BO accounts, mn'), aux(17, 3, 'Debits per account in the quarter'), aux(18, 1, 'Debits, mn'),
    { label: '<b>Transaction charges</b>', d: 1, get: (p, m) => cdslVG(m, 24, p) }];
  const frows = [{ label: '<b>Transaction charges</b>', d: 1, get: (p, m) => cdslVG(m, 24, p) },
    { label: 'YoY', pct: true, d: 1, get: (p, m) => cdslVYoy(cdslVG(m, 24, p), cdslVG(m, 24, cdslVPrevFy(p))) },
    { label: 'BO accounts at year-end, mn', d: 1, get: (p, m) => cdslVG(m, 62, 'Q4' + p) / 10 }];
  const tracker = `<button type="button" class="rx-btn" data-cdsl="tracker">${inTab ? 'Daily revenue' : 'Open the daily transaction tracker'}</button>`;
  const proj = `${kpis}
    ${rxPanel({ title: 'Quarterly transaction charges', right: tracker, body: `${rxCanvas('cdsl-cv-txn-q')}${rxLegend([{ label: 'Actual', color: RX.ink }, { label: 'Estimate', color: RX.model }].concat(CDSL_V.sc ? [{ label: 'Scenario', color: RX.rev }] : []))}`, foot: cdslVFoot([24]) })}
    ${rxPanel({ title: 'Forecast by quarter', meta: 'accounts × debits per account × ₹ per debit', body: cdslVTable(qc, qrows, { first: 'Quarter' }), foot: cdslVFoot([24, 62], ['txn_calibration']) + ' Accounts, debits per account and debits come from the engine mirror (the published run carries charges and BO accounts).',
      how: cdslVHow('Charges = CDSL BO accounts × debits per account × ₹ per debit. Debits per account = the same quarter last year × (1 + drift); the drift is half the average year-on-year change of the last four reported quarters. Q3 FY27 is the typed nowcast, back-solved to debits.') })}
    ${rxPanel({ title: 'Forecast by financial year', body: cdslVTable(cdslVFyCols(CDSL_V_FYS), frows, { first: 'Financial year' }), foot: cdslVFoot([24, 62]) })}`;
  const L = CDSL_V.doc.levers, T = CDSL_V.model, nc = T.txn_nowcast, cal = (CDSL_V.ev.txn_calibration || { rows: [] }).rows;
  const meth = `<div class="cdsl-steps"><ol>
    <li><b>Reported quarters:</b> debits = charges × 10 ÷ ₹ per debit; debits per account = debits ÷ accounts.</li>
    <li><b>Drift.</b> The average year-on-year change in debits per account over the last four reported quarters is ${cdslVPct(L.txn_drift_raw, 2)}; the workbook applies ${cdslVPct(L.txn_drift, 2)} a year (÷ ${T.typed_in_formula.txn_drift_divisor}, typed).</li>
    <li><b>Forward quarters.</b> Debits per account = same quarter last year × (1 + drift); × accounts × ₹ ${fmtNum(L.txn_rs_per_debit, 2)} per debit.</li>
    <li><b>Q3 FY27 nowcast.</b> ₹ ${fmtNum(nc.qtd_txn_cr, 2)} Cr to date over ${nc.regular_sessions_done} regular sessions (plus ₹ ${fmtNum(nc.muhurat_cr, 2)} Cr of Muhurat), ${nc.regular_sessions_left} sessions to go: quarter estimate ₹ ${fmtNum(L.txn_q3fy27_nowcast, 2)} Cr.</li></ol></div>`;
  const evid = `<div class="cdsl-stack">${rxPanel({ title: 'Debits per account by quarter', body: `${rxCanvas('cdsl-cv-txn-dpa')}${rxLegend([{ label: 'Reported', color: RX.ink, kind: 'line' }, { label: 'Projected', color: RX.model, kind: 'dash' }].concat(CDSL_V.sc ? [{ label: 'Scenario', color: RX.rev, kind: 'dash' }] : []))}`, foot: cdslVFoot([], ['txn_calibration']) })}
    ${rxPanel({ title: 'Calibration: reported quarters', meta: `₹ ${fmtNum((CDSL_V.ev.txn_calibration || {}).rs_per_debit || 0, 2)} per debit`, body: `<div class="rx-scroll"><table class="rx-table"><thead><tr><th class="rx-l">Quarter</th><th>Charges, ₹ Cr</th><th>Debits, mn</th><th>Accounts, mn</th><th>Debits per account</th><th>YoY</th></tr></thead><tbody>
      ${cal.map(r => `<tr><td class="rx-l">${cdslVLabel(r.quarter)}</td><td>${cdslVNum(r.charges, 1)}</td><td>${cdslVNum(r.debits, 1)}</td><td>${cdslVNum(r.accounts_mn, 1)}</td><td>${fmtNum(r.debits_per_account, 3)}</td><td>${r.yoy == null ? '—' : rxSignedPct(r.yoy)}</td></tr>`).join('')}</tbody></table></div>`, foot: cdslVFoot([24, 62], ['txn_calibration']) })}
    ${cdslVTxnBacktestPanel()}</div>${cdslVMissingNote([['txn_backtest', 'back-test misses and revenue per trade']])}`;
  return cdslVShell('txn', lead, proj, meth, evid).replace('<div class="rx cdsl-wrap">', '<div class="rx cdsl-wrap">' + seg);
}
function cdslVDrawTxn() {
  if (cdslVTrkInTab() && (CDSL_V.txnView || 'model') !== 'model') { cdslVTrkShow(CDSL_V.txnView); return; }
  const qs = CDSL_V_ALL_Q, col = (q, i) => cdslVTag(24, q) === 'actual' ? RX.ink : RX.model;
  const ds = [{ type: 'bar', label: 'Transaction charges (₹ Cr)', data: qs.map(q => cdslVG('b', 24, q)), backgroundColor: qs.map(col), borderWidth: 0 }];
  if (CDSL_V.sc) ds.push(cdslVLine('Scenario', qs.map(q => cdslVTag(24, q) === 'actual' ? null : cdslVG('s', 24, q)), RX.rev, { pointRadius: 3 }));
  rxChart('brk-cdsl-txn-q', 'cdsl-cv-txn-q', 280, { data: { labels: qs.map(cdslVLabel), datasets: ds },
    options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, title: { display: true, text: '₹ Cr' } }, x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 12, maxRotation: 60 } } } } });
  const cal = (CDSL_V.ev.txn_calibration || { rows: [] }).rows, last = cal.length - 1;
  const labels = cal.map(r => r.quarter).concat(CDSL_V_EST_Q), rep = cal.map(r => r.debits_per_account).concat(CDSL_V_EST_Q.map(() => null));
  const proj = mode => cal.map((r, i) => i === last ? r.debits_per_account : null).concat(CDSL_V_EST_Q.map(q => cdslVTxnAux(mode, 17, q)));
  const dl = [cdslVLine('Reported', rep, RX.ink, { pointRadius: 3 }), cdslVLine('Projected', proj('b'), RX.model, { borderDash: [5, 4], pointRadius: 2 })];
  if (CDSL_V.sc) dl.push(cdslVLine('Scenario', proj('s'), RX.rev, { borderDash: [5, 4], pointRadius: 2 }));
  rxChart('brk-cdsl-txn-dpa', 'cdsl-cv-txn-dpa', 260, { type: 'line', data: { labels: labels.map(cdslVLabel), datasets: dl },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { title: { display: true, text: 'Debits per account' } }, x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 12, maxRotation: 60 } } } } });
}

// ── evidence panels beyond the calibrations (spec sections 3.1, 3.3, 3.4, 3.5 and 5): every payload comes from sb_cdsl_evidence ──────────
// A panel is drawn only when its payload is in the run; a payload with status 'source_needed' shows its [SOURCE NEEDED] note, not a number.
function cdslVMissingNote(pairs) {   // pairs [[chart_key, what]]: names only the panels this run does not carry
  const miss = pairs.filter(([k]) => !CDSL_V.ev[k]).map(([, what]) => what);
  return miss.length ? `<p class="rx-foot">Not in this run's published evidence: ${miss.join('; ')}.</p>` : '';
}
function cdslVPageOf(src) { const m = String(src || '').match(/PDF p\.[\d-]+/g); return m ? [...new Set(m.map(x => x.replace('PDF ', '')))].join(', ') : ''; }
function cdslVNeedPanel(title, p, key) { return rxPanel({ title, body: `<div class="rx-empty">${escHtml(p.note)}</div>`, foot: cdslVFoot([], [key]) }); }
function cdslVSmall(rows, head, cls = '') {   // head [[label, left?]]; rows = arrays of cell html
  return `<div class="rx-scroll"><table class="rx-table cdsl-tbl ${cls}"><thead><tr>${head.map(([h, l]) => `<th${l ? ' class="rx-l"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(r => `<tr>${r.map((c, i) => `<td${head[i][1] ? ' class="rx-l"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const CDSL_V_PCT_AXIS = { callback: v => `${v}%` };
function cdslVXLabels() { return { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 14, maxRotation: 60 } }; }

function cdslVAicEvidenceMore() {
  const ev = CDSL_V.ev, ud = ev.m1_up_down, og = ev.m1_organic_vs_new, im = ev.m1_implied_folios_monthly, bo = ev.m2_bo_monthly, ac = ev.m2_active_accounts, out = [];
  if (ud) out.push(rxPanel({ title: 'Holder growth in up quarters vs down quarters', meta: `${ud.n_quarters} quarters to Sep-26 · organic growth = same companies`,
    body: cdslVSmall(ud.rows.map(r => [escHtml(r.type), r.quarters, cdslVPct(r.avg_organic_qoq, 2), r.quarters_organic_negative, cdslVPct(r.avg_total_qoq, 2)]),
      [['Nifty 500 in the quarter', true], ['Quarters'], ['Avg organic growth QoQ'], ['Quarters with organic growth below 0'], ['Avg total growth QoQ']]) + `<p class="rx-foot">${escHtml(ud.note)}</p>`,
    foot: cdslVFoot([], ['m1_up_down']), how: cdslVHow('Each quarter is put in the up or the down group by the sign of the Nifty 500 return in that same quarter; the average is the mean of the organic holder growth (same companies in both quarters). Equal averages mean holders do not react to the quarter\'s own market move: the link is with the trailing return to the prior quarter-end (the regression above).') }));
  if (og) {
    const last = og.rows.slice(-8), c = og.cumulative_organic, g = og.cleaned_growth;
    out.push(rxPanel({ title: 'Organic vs new-listing holder growth, by quarter', meta: `${og.rows.length} quarters, ${og.rows[0].quarter} to ${og.rows[og.rows.length - 1].quarter}`,
      body: `${rxCanvas('cdsl-cv-aic-org')}${rxLegend([{ label: 'Organic (same companies)', color: RX.model }, { label: 'New listings (new ISINs, % of prior holders)', color: RX.rev }])}
        <div class="rx-table-cap">Last eight quarters</div>${cdslVSmall(last.map(r => [r.quarter, cdslVNum(r.cleaned_holders_cr, 2), cdslVPct(r.organic_qoq, 2), cdslVPct(r.seasoned_organic_qoq, 2), cdslVPct(r.new_isin_contribution, 2), cdslVPct(r.total_qoq, 2)]),
          [['Quarter', true], ['Cleaned holders, Cr'], ['Organic QoQ'], ['Seasoned companies QoQ'], ['New-listing contribution'], ['Total QoQ']])}
        <p class="rx-foot">Organic growth compounded over ${c.quarters} quarters (${c.from} to ${c.to}): <b>${cdslVPct(c.value, 1)}</b>. Cleaned holders ${g.from} to ${g.to}: <b>${cdslVPct(g.value, 1)}</b>, so new listings carry the growth while the existing base is flat to down.</p>`,
      foot: cdslVFoot([], ['m1_organic_vs_new']), how: cdslVHow(`Organic = ${escHtml(og.definitions.organic_qoq)}. New-listing contribution = ${escHtml(og.definitions.new_isin_contribution)}. Seasoned = ${escHtml(og.definitions.seasoned_organic_qoq)}. Total growth is the cleaned market holder series the model grows.`) }));
  }
  if (im) out.push(rxPanel({ title: 'Monthly cross-check: implied folios per CDSL account', meta: 'billed folios ÷ BO accounts at each month-end',
    body: `${rxCanvas('cdsl-cv-aic-implied')}${rxLegend([{ label: 'Implied folios per account, month-end', color: RX.model, kind: 'line' }, { label: 'k on the monthly basis (the model\'s)', color: RX.ink, kind: 'dash' }])}
      ${cdslVSmall(im.fys.map(f => [f.avg_fy, cdslVNum(f.folios_cr, 2), escHtml(f.basis), f.months, fmtNum(f.min, 3), fmtNum(f.mean_of_months, 3), fmtNum(f.max, 3), f.k_monthly_basis == null ? '—' : fmtNum(f.k_monthly_basis, 3)]),
        [['Average of', true], ['Folios, Cr'], ['Folios basis', true], ['Months'], ['Min'], ['Mean of months'], ['Max'], ['k, monthly basis']])}
      <p class="rx-foot">${escHtml(im.note)}</p>`,
    foot: cdslVFoot([], ['m1_implied_folios_monthly']), how: cdslVHow('The folios billed in April after each financial year divided by the CDSL BO accounts at every month-end of that year. The yearly k the model uses is the average over the 12 intervals; a month far from it says how much the bill depends on when accounts are counted.') }));
  if (bo) out.push(rxPanel({ title: 'CDSL BO accounts, monthly (BO-accounts method base)', meta: `${bo.rows[0].month} to ${bo.rows[bo.rows.length - 1].month}`,
    body: `${rxCanvas('cdsl-cv-aic-bo')}${rxLegend([{ label: 'CDSL BO accounts, lakh', color: RX.model, kind: 'line' }])}
      ${cdslVSmall(Object.keys(bo.fy_average_lakh).map(fy => [fy, cdslVNum(bo.fy_average_lakh[fy], 0)]), [['Average of FY', true], ['Average accounts, lakh']])}<p class="rx-foot">${escHtml(bo.note)}</p>`,
    foot: cdslVFoot([], ['m2_bo_monthly']) }));
  if (ac) out.push(cdslVNeedPanel('Why active accounts were rejected', ac, 'm2_active_accounts'));
  return out;
}
function cdslVDrawAicMore() {
  const ev = CDSL_V.ev, og = ev.m1_organic_vs_new, im = ev.m1_implied_folios_monthly, bo = ev.m2_bo_monthly;
  if (og) rxChart('brk-cdsl-aic-org', 'cdsl-cv-aic-org', 280, { type: 'bar', data: { labels: og.rows.map(r => r.quarter), datasets: [
    { label: 'Organic', data: og.rows.map(r => r.organic_qoq == null ? null : r.organic_qoq * 100), backgroundColor: RX.model, borderWidth: 0, stack: 'g' },
    { label: 'New listings', data: og.rows.map(r => r.new_isin_contribution == null ? null : r.new_isin_contribution * 100), backgroundColor: RX.rev, borderWidth: 0, stack: 'g' }] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { x: Object.assign(cdslVXLabels(), { stacked: true }), y: { stacked: true, title: { display: true, text: 'Growth QoQ, %' }, ticks: CDSL_V_PCT_AXIS } } } });
  if (im) {
    const kOf = Object.fromEntries(im.fys.map(f => [f.avg_fy, f.k_monthly_basis]));
    rxChart('brk-cdsl-aic-implied', 'cdsl-cv-aic-implied', 260, { type: 'line', data: { labels: im.rows.map(r => r.month), datasets: [
      cdslVLine('Implied', im.rows.map(r => r.implied_folios_per_account), RX.model, { pointRadius: 2, segment: { borderDash: c => im.rows[c.p0DataIndex].basis.startsWith('actual') ? undefined : [5, 4] } }),
      cdslVLine('k, monthly basis', im.rows.map(r => kOf[r.avg_fy] == null ? null : kOf[r.avg_fy]), RX.ink, { borderDash: [3, 3] })] },
      options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { x: cdslVXLabels(), y: { title: { display: true, text: 'Folios per CDSL account' } } } } });
  }
  if (bo) rxChart('brk-cdsl-aic-bo', 'cdsl-cv-aic-bo', 260, { type: 'line', data: { labels: bo.rows.map(r => r.month), datasets: [cdslVLine('CDSL BO accounts (lakh)', bo.rows.map(r => r.accounts_lakh), RX.model, { pointRadius: 2 })] },
    options: { responsive: true, maintainAspectRatio: false, scales: { x: cdslVXLabels(), y: { title: { display: true, text: 'Lakh accounts' } } } } });
}

function cdslVTxnBacktestPanel() {
  const bt = CDSL_V.ev.txn_backtest;
  if (!bt) return '';
  return rxPanel({ title: 'Back-test: cash trades × the trailing-two-quarter ratio vs reported charges', meta: `₹ ${fmtNum(bt.rs_per_debit, 2)} per debit`,
    body: cdslVSmall(bt.rows.map(r => [cdslVLabel(r.quarter), cdslVNum(r.charges_cr, 0), cdslVNum(r.cash_trades_mn, 0), fmtNum(r.trades_per_debit, 2), r.predicted_cr == null ? '—' : cdslVNum(r.predicted_cr, 1), r.miss == null ? '—' : rxSignedPct(r.miss), fmtNum(r.revenue_per_trade_rs, 3)]),
      [['Quarter', true], ['Reported charges, ₹ Cr'], ['NSE + BSE cash trades, mn'], ['Trades per debit'], ['Predicted, ₹ Cr'], ['Miss, %'], ['Revenue per trade, ₹']]) +
      `<p class="rx-foot">${escHtml(bt.rule)}.</p><p class="rx-foot">${escHtml(bt.note)}</p><p class="rx-foot">Spec quotes: ${bt.spec_quoted.map(q => `${cdslVLabel(q.quarter)} ${rxSignedPct(q.miss)}`).join(', ')}. Trades: ${escHtml(bt.cash_trades_source)}.</p>`,
    foot: cdslVFoot([24], ['txn_backtest']), how: cdslVHow('Each reported quarter gives trades per debit = cash trades ÷ (charges × 10 ÷ ₹ per debit). The live nowcast prices an open quarter with the average ratio of the last two reported quarters; the same rule applied back in time gives the predicted charges and the miss. Revenue per trade = charges × 10 ÷ trades.') });
}

function cdslVIpoEvidenceMore() {
  const ev = CDSL_V.ev, mo = ev.ipo_counts_monthly, an = ev.ipo_counts_annual, tf = ev.ipo_tariff, ms = ev.ipo_appetite_misses, out = [];
  if (ms) out.push(rxPanel({ title: 'Misses vs the fit, and retail appetite', meta: `typical miss ₹ ${fmtNum(ms.steyx, 1)} Cr a quarter`,
    body: `${rxCanvas('cdsl-cv-ipo-miss')}${rxLegend([{ label: 'Actual less fitted, ₹ Cr', color: RX.ink }])}
      <p class="rx-foot">${escHtml(ms.workbook_note || '')}</p><div class="rx-empty">${escHtml(ms.retail_subscription.note)}</div>`,
    foot: cdslVFoot([], ['ipo_appetite_misses']) }));
  if (mo) out.push(rxPanel({ title: 'Main-board IPOs by month, SEBI bulletin', meta: `${mo.rows[0].month} to ${mo.rows[mo.rows.length - 1].month}`,
    body: `${rxCanvas('cdsl-cv-ipo-month')}${rxLegend([{ label: 'Main-board IPOs', color: RX.model }, { label: 'SME IPOs (not in the model)', color: RX.light, kind: 'line' }])}<p class="rx-foot">${escHtml(mo.note)}</p>`,
    foot: cdslVFoot([], ['ipo_counts_monthly']) }));
  if (an) out.push(rxPanel({ title: 'Main-board IPOs a year, FY14 to FY27 to date', meta: `5-year CAGR FY21 to FY26 ${cdslVPct(an.cagr_reference.five_year_fy21_fy26, 1)} · 10-year FY16 to FY26 ${cdslVPct(an.cagr_reference.ten_year_fy16_fy26, 1)}`,
    body: cdslVSmall(an.rows.map(r => [escHtml(r.fy), fmtNum(r.mainboard_ipos, 0), cdslVNum(r.mainboard_raised_cr, 0), fmtNum(r.sme_ipos, 0), escHtml(r.check)]),
      [['Financial year', true], ['Main-board IPOs'], ['Raised, ₹ Cr'], ['SME IPOs'], ['Check', true]]) + `<p class="rx-foot">${escHtml(an.note)}</p>`,
    foot: cdslVFoot([], ['ipo_counts_annual']) }));
  if (tf) out.push(rxPanel({ title: 'CDSL tariff behind the per-IPO income', body: cdslVSmall(tf.rows.map(r => [escHtml(r.item), fmtNum(r.rs, 0), escHtml(r.unit), `<code>${escHtml(r.cell)}</code>`]), [['Charge', true], ['₹'], ['Unit', true], ['Workbook cell', true]]) +
    `<p class="rx-foot">${escHtml(tf.note)}</p>`, foot: cdslVFoot([], ['ipo_tariff']) }));
  return out;
}
function cdslVDrawIpoMore() {
  const ev = CDSL_V.ev, mo = ev.ipo_counts_monthly, ms = ev.ipo_appetite_misses;
  if (ms) rxChart('brk-cdsl-ipo-miss', 'cdsl-cv-ipo-miss', 240, { type: 'bar', data: { labels: ms.rows.map(r => cdslVLabel(r.quarter)), datasets: [{ label: 'Actual less fitted (₹ Cr)', data: ms.rows.map(r => r.miss), backgroundColor: ms.rows.map(r => r.miss >= 0 ? RX.ink : RX.rev), borderWidth: 0 }] },
    options: { responsive: true, maintainAspectRatio: false, scales: { y: { title: { display: true, text: '₹ Cr' } }, x: { grid: { display: false } } } } });
  if (mo) rxChart('brk-cdsl-ipo-month', 'cdsl-cv-ipo-month', 260, { data: { labels: mo.rows.map(r => r.month), datasets: [
    { type: 'bar', label: 'Main-board IPOs', data: mo.rows.map(r => r.mainboard_ipos), backgroundColor: RX.model, borderWidth: 0 }, cdslVLine('SME IPOs', mo.rows.map(r => r.sme_ipos), RX.light, { pointRadius: 2 })] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { beginAtZero: true, title: { display: true, text: 'IPOs in the month' } }, x: cdslVXLabels() } } });
}

function cdslVCasEvidenceMore() {
  const h = CDSL_V.ev.cas_ar_history;
  if (!h) return cdslVNoEvidence('The annual-report revenue history for e-CAS and e-voting was not published with this run.');
  const nd = (v, d) => v == null ? '—' : cdslVNum(v, d), pc = v => v == null ? '—' : cdslVPct(v, 0);
  return rxPanel({ title: 'Annual-report revenue history: e-CAS and e-voting', meta: 'consolidated, FY21 to FY26, ₹ Cr',
    body: `${rxCanvas('cdsl-cv-cas-ar')}${rxLegend([{ label: 'e-CAS income', color: RX.model }, { label: 'e-voting income', color: RX.rev }, { label: 'e-CAS cost ÷ income', color: RX.ink, kind: 'line' }, { label: 'e-voting cost ÷ income', color: RX.grey, kind: 'line' }])}
      ${cdslVSmall(h.rows.map(r => [r.fy, `${nd(r.ecas_income_cr, 1)}<br><span class="cdsl-sub">${escHtml(cdslVPageOf(r.ecas_income_src))}</span>`, `${nd(r.evoting_income_cr, 1)}<br><span class="cdsl-sub">${escHtml(cdslVPageOf(r.evoting_income_src))}</span>`,
        nd(r.avg_cdsl_accounts_lakh, 0), r.ecas_income_per_account_rs == null ? '—' : fmtNum(r.ecas_income_per_account_rs, 2), r.evoting_income_per_account_rs == null ? '—' : fmtNum(r.evoting_income_per_account_rs, 2), pc(r.ecas_cost_ratio), pc(r.evoting_cost_ratio)]),
        [['Financial year', true], ['e-CAS income, ₹ Cr'], ['e-voting income, ₹ Cr'], ['Avg CDSL accounts, lakh'], ['e-CAS income per account, ₹'], ['e-voting income per account, ₹'], ['e-CAS cost ÷ income'], ['e-voting cost ÷ income']], 'cdsl-tbl')}
      <p class="rx-foot">${escHtml(h.per_account_note)}</p><p class="rx-foot">${escHtml(h.ratio_note)}</p>`,
    foot: cdslVFoot([], ['cas_ar_history']), how: cdslVHow('Income and expense lines are the annual report\'s consolidated revenue note 19 and other-expense note 24 (page under each income figure). Income per account = income × 100 ÷ average CDSL BO accounts in lakh (the monthly basis the AIC Method 2 uses). The cost ratio divides the AR\'s e-CAS (or e-voting) expense by its income.') });
}
function cdslVDrawCasMore() {
  const h = CDSL_V.ev.cas_ar_history;
  if (!h) return;
  rxChart('brk-cdsl-cas-ar', 'cdsl-cv-cas-ar', 260, { data: { labels: h.rows.map(r => r.fy), datasets: [
    { type: 'bar', label: 'e-CAS income (₹ Cr)', data: h.rows.map(r => r.ecas_income_cr), backgroundColor: RX.model, borderWidth: 0, yAxisID: 'y' },
    { type: 'bar', label: 'e-voting income (₹ Cr)', data: h.rows.map(r => r.evoting_income_cr), backgroundColor: RX.rev, borderWidth: 0, yAxisID: 'y' },
    cdslVLine('e-CAS cost ÷ income', h.rows.map(r => r.ecas_cost_ratio == null ? null : r.ecas_cost_ratio * 100), RX.ink, { pointRadius: 3, yAxisID: 'y1' }),
    cdslVLine('e-voting cost ÷ income', h.rows.map(r => r.evoting_cost_ratio == null ? null : r.evoting_cost_ratio * 100), RX.grey, { pointRadius: 3, yAxisID: 'y1' })] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { beginAtZero: true, title: { display: true, text: '₹ Cr' } },
      y1: { position: 'right', beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: 'Cost ÷ income, %' }, ticks: CDSL_V_PCT_AXIS }, x: { grid: { display: false } } } } });
}

function cdslVCostsEvidenceMore() {
  const ev = CDSL_V.ev, ar = ev.costs_ar_evidence, hi = ev.costs_history, mp = ev.costs_deck_ar_map, cm = ev.costs_commentary, out = [];
  const pct = v => v == null ? '—' : cdslVPct(v, 1);
  if (ar) {
    const fys = ['FY21', 'FY22', 'FY23', 'FY24', 'FY25', 'FY26'];
    const cell = (l, fy) => { const v = l.by_fy[fy]; return v ? `${cdslVNum(v.value, l.line === 'headcount' ? 0 : 2)}<br><span class="cdsl-sub">p.${escHtml([...new Set(v.parts.map(p => p.page))].join(', '))}</span>` : '—'; };
    out.push(rxPanel({ title: 'Annual-report cost evidence, FY21 to FY26, with PDF pages', meta: '₹ Cr unless stated; the page is the PDF page of the annual report that prints the figure',
      body: cdslVSmall(ar.lines.map(l => [escHtml(l.label)].concat(fys.map(fy => cell(l, fy)))), [['Line', true]].concat(fys.map(fy => [fy])), 'cdsl-tbl') +
        `<div class="rx-table-cap">Employee cost per head (₹ lakh) and the NRC increment</div>${cdslVSmall(ar.cost_per_head.map(p => [p.fy, cdslVNum(p.standalone_employee_cost_cr, 2), `${fmtNum(p.headcount_open, 0)} → ${fmtNum(p.headcount_close, 0)}`, fmtNum(p.cost_per_head_lakh, 2), (ar.nrc_increment.find(n => n.fy === p.fy) || {}).increment == null ? '—' : cdslVPct(ar.nrc_increment.find(n => n.fy === p.fy).increment, 1)]),
          [['FY', true], ['Standalone employee cost, ₹ Cr'], ['Employees, opening → closing'], ['Cost per head, ₹ lakh'], ['NRC increment']])}
        <p class="rx-foot">${escHtml(ar.per_head_note)}.</p><p class="rx-foot">${escHtml(ar.ipf_unexplained)}</p>`,
      foot: cdslVFoot([], ['costs_ar_evidence']) }));
  }
  if (hi) out.push(rxPanel({ title: 'Cost history: annual report FY21 to FY26 and the deck quarters', meta: 'consolidated, ₹ Cr',
    body: `<div class="cdsl-grid2"><div>${rxCanvas('cdsl-cv-cost-ar')}${rxLegend([{ label: 'Employee', color: RX.model }, { label: 'IT', color: RX.rev }, { label: 'Depreciation', color: RX.grey }])}<p class="rx-chart-note">Annual report, by financial year.</p></div>
      <div>${rxCanvas('cdsl-cv-cost-deck')}${rxLegend(CDSL_V_COST_LINES.map(([, n], i) => ({ label: n, color: cdslVCostColor(i), kind: 'line' })))}<p class="rx-chart-note">Investor deck, by quarter.</p></div></div>
      <div class="rx-table-cap">IT cost ÷ total income</div>${cdslVSmall(hi.it_share_of_total_income.map(r => [r.fy, cdslVNum(r.it_cr, 1), cdslVNum(r.total_income_cr, 1), pct(r.it_share_of_income)]), [['FY', true], ['IT cost, ₹ Cr'], ['Total income, ₹ Cr'], ['IT ÷ income']])}
      <p class="rx-foot">${escHtml(hi.note)}</p>`, foot: cdslVFoot([], ['costs_history']) }));
  if (mp) out.push(rxPanel({ title: 'Deck lines ↔ annual-report lines, and the SEBI / IPF reclassification', meta: 'FY23 to FY26',
    body: cdslVSmall(mp.mapping.map(m => [escHtml(m.deck_line), escHtml(m.ar_lines), escHtml(m.basis)]), [['Deck line', true], ['Annual-report lines', true], ['Basis', true]]) +
      `<div class="rx-table-cap">AR mapped to the deck line, ₹ Cr</div>${cdslVSmall(mp.rows.map(r => [r.fy, escHtml(r.deck_line), cdslVNum(r.ar_mapped_cr, 2), cdslVNum(r.deck_cr, 2), cdslVSigned(r.diff_cr, 2) + (r.itemised ? '' : ' (not itemised)')]), [['FY', true], ['Deck line', true], ['AR lines', ], ['Deck'], ['Difference']])}
      <p class="rx-foot">${escHtml(mp.other_admin_note)}</p>
      <div class="rx-table-cap">SEBI / IPF growth, like for like</div>${cdslVSmall(mp.sebi_ipf_growth.map(g => [g.fy, pct(g.deck_sebi_ipf_yoy), pct(g.ar_sebi_ipf_dp_yoy), pct(g.ar_sebi_ipf_ex_dp_yoy)]), [['FY', true], ['Deck SEBI / IPF YoY'], ['AR SEBI + IPF + DP incentive YoY'], ['AR SEBI + IPF YoY (no DP incentive)']])}
      <p class="rx-foot">${escHtml(mp.reclassification_note)}</p>`, foot: cdslVFoot([], ['costs_deck_ar_map']) }));
  if (cm) {
    const cv = cm.claim_vs_data;
    out.push(rxPanel({ title: 'Management commentary on costs, with transcript pages', meta: 'no guidance on costs',
      body: cdslVSmall(cm.items.map(i => [escHtml(i.quarter), `p.${i.page}`, escHtml(i.topic), `“${escHtml(i.excerpt.replace(/^"|"$/g, ''))}”`, escHtml(i.summary)]), [['Call', true], ['Page'], ['Topic', true], ['Excerpt', true], ['What it says', true]]) +
        rxAlert(`<b>Claim vs data.</b> ${escHtml(cv.claim)} (${escHtml(cv.claim_source)}). IT ÷ total income: ${cv.data.map(d => `${d.fy} ${cdslVPct(d.it_share, 1)}`).join(' → ')}. ${escHtml(cv.note)}.`, 'warn') +
        `<p class="rx-foot">${escHtml(cm.method)}.</p>`, foot: cdslVFoot([], ['costs_commentary']) }));
  }
  return out.length ? out.join('') : cdslVNoEvidence('The annual-report cost evidence was not published with this run.');
}
function cdslVDrawCostsMore() {
  const hi = CDSL_V.ev.costs_history;
  if (!hi) return;
  const fys = ['FY21', 'FY22', 'FY23', 'FY24', 'FY25', 'FY26'], A = hi.annual_ar;
  rxChart('brk-cdsl-cost-ar', 'cdsl-cv-cost-ar', 260, { type: 'line', data: { labels: fys, datasets: [cdslVLine('Employee', fys.map(f => A.employee[f]), RX.model, { pointRadius: 3 }), cdslVLine('IT', fys.map(f => A.it[f]), RX.rev, { pointRadius: 3 }), cdslVLine('Depreciation', fys.map(f => A.depreciation[f]), RX.grey, { pointRadius: 3 })] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { beginAtZero: true, title: { display: true, text: '₹ Cr' } }, x: { grid: { display: false } } } } });
  const Q = hi.quarterly_deck, names = ['employee', 'it', 'sebi_ipf', 'other_admin'], qs = Q.it.map(r => r.quarter);
  rxChart('brk-cdsl-cost-deck', 'cdsl-cv-cost-deck', 260, { type: 'line', data: { labels: qs.map(cdslVLabel), datasets: names.map((n, i) => cdslVLine(CDSL_V_COST_LINES[i][1], qs.map(q => { const r = Q[n].find(x => x.quarter === q); return r ? r.value : null; }), cdslVCostColor(i), { pointRadius: 2 })) },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { beginAtZero: true, title: { display: true, text: '₹ Cr' } }, x: cdslVXLabels() } } });
}

// ── tabs 3-7: shared pieces ──────────────────────────────────────────────────
const CDSL_V_BLOCK_OF_FY = { FY27: 'H2FY27', FY28: 'FY28', FY29: 'FY29', FY30: 'FY30' };
function cdslVRes(mode) { return mode === 's' && CDSL_V.sc ? CDSL_V.sc : CDSL_V.baseRun; }
function cdslVQuarters(fy) { return [1, 2, 3, 4].map(n => `Q${n}${fy}`); }
function cdslVQcols(qs, row) { return qs.map(q => ({ p: q, label: cdslVLabel(q), tag: cdslVTag(row, q) })); }
// A published line in either mode; a line the mirror does not rebuild (reported figures) stays the published one
function cdslVGp(mode, row, p) {
  if (mode === 's' && CDSL_V.sc) { const r = CDSL_V.sc.rows[row]; if (r && r[p] != null) return r[p]; }
  const c = CDSL_V.base[row] && CDSL_V.base[row][p];
  return c ? c.value : null;
}
function cdslVSumOf(xs) { return xs.some(x => x == null) ? null : xs.reduce((a, b) => a + b, 0); }
function cdslVYoyKpi(v, prev) { const y = cdslVYoy(v, prev); return y == null ? 'no prior year in the run' : `${rxSignedPct(y)} YoY`; }
function cdslVLegendEs() { return rxLegend([{ label: 'Actual', color: RX.ink }, { label: 'Estimate', color: RX.model }].concat(CDSL_V.sc ? [{ label: 'Scenario', color: RX.rev }] : [])); }
// Quarterly bars of one series, actual vs estimate; get(mode, q) -> value; scenario as a line over the estimate quarters
function cdslVBarQ(key, id, qs, label, get, tagRow) {
  const col = q => cdslVTag(tagRow, q) === 'actual' ? RX.ink : RX.model;
  const ds = [{ type: 'bar', label, data: qs.map(q => get('b', q)), backgroundColor: qs.map(col), borderWidth: 0 }];
  if (CDSL_V.sc) ds.push(cdslVLine('Scenario', qs.map(q => cdslVTag(tagRow, q) === 'actual' ? null : get('s', q)), RX.rev, { pointRadius: 3 }));
  rxChart(key, id, 280, { data: { labels: qs.map(cdslVLabel), datasets: ds },
    options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, title: { display: true, text: '₹ Cr' } }, x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 12, maxRotation: 60 } } } } });
}
function cdslVNoEvidence(what) {
  return rxPanel({ title: 'Evidence not published yet', body: `<div class="rx-empty">${what}</div>`, foot: 'Shown here as soon as the engine publishes it in sb_cdsl_evidence.' });
}

// ── tab 3: IPO income ────────────────────────────────────────────────────────
function cdslVIpoAux(mode, row, q) { const t = cdslVAux(mode).ipo; return t && t[row] ? t[row][q] : null; }
function cdslVIpoFySum(mode, row, fy) { return fy === 'FY27' ? null : cdslVSumOf(cdslVQuarters(fy).map(q => cdslVIpoAux(mode, row, q))); }
function cdslVBuildIpo() {
  const L = CDSL_V.baseRun.levers, ev = CDSL_V.ev.ipo_calibration;
  const lead = rxAlert(`FY27 IPO / corporate action income includes two reported quarters. The main-board count is the year's total (FY26 ${fmtNum(L.ipo_fy26_count, 0)} × ${fmtNum(1 + L.ipo_growth_fy27, 3)}); the ${fmtNum(L.ipo_h1_actual, 0)} IPOs of H1 FY27 are already in the reported quarters. SME IPOs are excluded.`, 'info');
  const kpis = rxKpis(CDSL_V_FYS.map(fy => {
    const v = cdslVG('s', 25, fy), vb = cdslVG('b', 25, fy), pv = cdslVG('s', 25, cdslVPrevFy(fy));
    return cdslVKpi(`${fy} IPO / CA income, ₹ Cr`, v, vb, cdslVYoyKpi(v, pv));
  }), 'IPO and corporate action income');
  const qc = cdslVQcols(CDSL_V_EST_Q, 25), fc = cdslVFyCols(CDSL_V_FYS).map(c => ({ p: c.p, label: c.label, tag: cdslVTag(25, c.p) }));
  const ia = (row, d, label) => ({ label, d, get: (p, m) => cdslVIpoAux(m, row, p) });
  const qrows = [ia(34, 1, 'Main-board IPOs in the quarter'), ia(35, 0, 'CDSL BO accounts, lakh'), ia(36, 4, 'Income per IPO, ₹ Cr (slope × accounts ÷ 1,000)'), ia(37, 2, 'Appetite factor'),
    ia(38, 1, 'IPO-driven income'), ia(39, 1, 'Base income'), ia(40, 1, 'Demerger fees'), { label: '<b>IPO / corporate action income</b>', d: 1, get: (p, m) => cdslVG(m, 25, p) }];
  const counts = m => cdslMAnnualCounts(cdslVRes(m).levers);
  const frows = [{ label: 'Main-board IPOs in the year', d: 1, get: (p, m) => counts(m)[p] },
    { label: 'IPO-driven income', d: 1, get: (p, m) => cdslVIpoFySum(m, 38, p) }, { label: 'Base income', d: 1, get: (p, m) => cdslVIpoFySum(m, 39, p) },
    { label: 'Demerger fees', d: 1, get: (p, m) => cdslVIpoFySum(m, 40, p) },
    { label: '<b>IPO / corporate action income</b>', d: 1, get: (p, m) => cdslVG(m, 25, p) },
    { label: 'YoY', pct: true, d: 1, get: (p, m) => cdslVYoy(cdslVG(m, 25, p), cdslVG(m, 25, cdslVPrevFy(p))) }];
  const proj = `${kpis}
    ${rxPanel({ title: 'Quarterly IPO / corporate action income', body: `${rxCanvas('cdsl-cv-ipo-q')}${cdslVLegendEs()}`, foot: cdslVFoot([25]) })}
    ${rxPanel({ title: 'What builds each quarter', meta: 'IPOs × accounts × slope × appetite + base + demerger fees', body: cdslVTable(qc, qrows, { first: 'Quarter' }),
      foot: cdslVFoot([25, 62], ['ipo_calibration']) + ' IPO count, income per IPO, appetite and the three components come from the engine mirror; the published run carries the total.',
      how: cdslVHow('Income of a quarter = ₹ ' + fmtNum(L.ipo_base, 2) + ' Cr base + main-board IPOs × (₹ ' + fmtNum(L.ipo_slope, 4) + ' Cr × CDSL BO accounts in lakh ÷ 1,000) × appetite + demerger fees. The slope and base are the least-squares fit of the calibration table below.') })}
    ${rxPanel({ title: 'By financial year', body: cdslVTable(fc, frows, { first: 'Financial year' }), foot: cdslVFoot([25]) + ' FY27 has two reported quarters, so its components are not split.' })}`;
  const meth = cdslVIpoMethodology();
  const evid = ev ? cdslVIpoEvidence(ev) : cdslVNoEvidence('The IPO calibration was not published with this run.');
  return cdslVShell('ipo', lead, proj, meth, evid);
}
function cdslVIpoMethodology() {
  const R = CDSL_V.baseRun, L = R.levers, ann = cdslMAnnualCounts(L), q = 'Q2FY28', a = k => cdslVIpoAux('b', k, q), sea = L.ipo_seasonality;
  return `<div class="cdsl-steps"><ol>
    <li><b>IPO count.</b> FY27 = ${fmtNum(L.ipo_fy26_count, 0)} (FY26) × (1 + ${cdslVPct(L.ipo_growth_fy27, 1)}, the FY23 to FY26 growth rate) = ${fmtNum(ann.FY27, 1)}; then +${cdslVPct(L.ipo_growth_after, 1)} a year (the FY22 to FY26 growth rate): FY28 ${fmtNum(ann.FY28, 1)}, FY29 ${fmtNum(ann.FY29, 1)}, FY30 ${fmtNum(ann.FY30, 1)}. SME IPOs are excluded.</li>
    <li><b>Quarter split.</b> Q1 ${cdslVPct(sea[0], 1)}, Q2 ${cdslVPct(sea[1], 1)}, Q3 ${cdslVPct(sea[2], 1)}, Q4 ${cdslVPct(sea[3], 1)} (the FY24 to FY26 pattern). H2 FY27 = the year less the ${fmtNum(L.ipo_h1_actual, 0)} IPOs of H1, split Q3 : Q4.</li>
    <li><b>Income per IPO.</b> ₹ ${fmtNum(L.ipo_slope, 4)} Cr × CDSL BO accounts in lakh ÷ 1,000, times the appetite factor (${Object.keys(L.ipo_appetite).map(k => `${k} ${fmtNum(L.ipo_appetite[k], 2)}`).join(', ')}).</li>
    <li><b>Base and demerger fees.</b> ₹ ${fmtNum(L.ipo_base, 2)} Cr a quarter, plus demerger holders × CDSL share (${cdslVPct(L.share, 2)}) × ₹ ${fmtNum(L.ipo_fee_per_record, 0)} per record.</li>
    <li><b>Worked example, Q2 FY28.</b> ${fmtNum(a(34), 1)} IPOs × ₹ ${fmtNum(a(36), 4)} Cr × ${fmtNum(a(37), 2)} = ${fmtNum(a(38), 1)}; + base ${fmtNum(a(39), 1)} + demergers ${fmtNum(a(40), 1)} = <b>${fmtNum(a(41), 1)}</b> (₹ Cr).</li></ol></div>`;
}
function cdslVIpoEvidence(ev) {
  const rows = ev.rows.map(r => `<tr><td class="rx-l">${cdslVLabel(r.quarter)}</td><td>${fmtNum(r.main_board_ipos, 0)}</td><td>${fmtNum(r.bo_lakh, 0)}</td><td>${fmtNum(r.ipos_x_accounts, 2)}</td><td>${cdslVNum(r.revenue, 1)}</td><td>${cdslVNum(r.demerger, 1)}</td><td>${cdslVNum(r.revenue_ex_demerger, 1)}</td><td>${cdslVNum(r.fitted, 1)}</td><td>${cdslVSigned(r.actual - r.fitted, 1)}</td></tr>`).join('');
  return `<div class="cdsl-stack">${rxPanel({ title: 'Calibration: fitted vs actual', meta: `Q1 FY24 to Q2 FY27 · R² ${fmtNum(ev.rsq, 2)} · typical miss ₹ ${fmtNum(ev.steyx, 1)} Cr a quarter · n ${ev.n}`,
      body: `${rxCanvas('cdsl-cv-ipo-cal')}${rxLegend([{ label: 'Actual, ex demerger fees', color: RX.ink }, { label: 'Fitted', color: RX.model, kind: 'line' }])}
      <div class="rx-scroll"><table class="rx-table"><thead><tr><th class="rx-l">Quarter</th><th>Main-board IPOs</th><th>BO accounts, lakh</th><th>IPOs × accounts ÷ 1,000</th><th>Reported income</th><th>Demerger fees</th><th>Ex demerger</th><th>Fitted</th><th>Miss</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="rx-foot">Fit: income ex demerger fees = ₹ ${fmtNum(ev.intercept, 2)} Cr + ₹ ${fmtNum(ev.slope, 4)} Cr × IPOs × accounts ÷ 1,000. These two numbers are the base and the slope above.</p>`,
      foot: cdslVFoot([], ['ipo_calibration']) })}${cdslVIpoEvidenceMore().join('')}</div>${cdslVMissingNote([['ipo_appetite_misses', 'misses vs retail appetite'], ['ipo_counts_monthly', 'the monthly SEBI bulletin counts'], ['ipo_counts_annual', 'the annual IPO counts'], ['ipo_tariff', 'the CDSL tariff table']])}`;
}
function cdslVDrawIpo() {
  cdslVBarQ('brk-cdsl-ipo-q', 'cdsl-cv-ipo-q', CDSL_V_ALL_Q, 'IPO / corporate action income (₹ Cr)', (m, q) => cdslVG(m, 25, q), 25);
  try { cdslVDrawIpoMore(); } catch (err) { console.error('CDSL model: IPO evidence charts failed', err); }
  const ev = CDSL_V.ev.ipo_calibration;
  if (!ev) return;
  rxChart('brk-cdsl-ipo-cal', 'cdsl-cv-ipo-cal', 260, { data: { labels: ev.rows.map(r => cdslVLabel(r.quarter)), datasets: [
    { type: 'bar', label: 'Actual, ex demerger fees', data: ev.rows.map(r => r.actual), backgroundColor: RX.ink, borderWidth: 0 },
    cdslVLine('Fitted', ev.rows.map(r => r.fitted), RX.model, { pointRadius: 3 })] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { beginAtZero: true, title: { display: true, text: '₹ Cr' } }, x: { grid: { display: false } } } } });
}

// ── tab 4: CAS ───────────────────────────────────────────────────────────────
// 13_Other_Income: e-CAS (row 26), e-voting (27), other operating (28). Reported quarters Q3 FY26 to Q2 FY27 come from the inputs,
// the estimate quarters from the mirror; the published P&L carries only their sum (9_PL_Model row 29).
function cdslVCasQ(mode, row, q) {
  const S = CDSL_V;
  S.casHist = S.casHist || cdslMCasHistory(S.model);
  const h = S.casHist.find(x => x.quarter === q);
  if (h) return { 26: h.ecas, 27: h.evoting, 28: h.other_operating }[row];
  const t = cdslVAux(mode).cas;
  return t && t[row] && t[row][q] != null ? t[row][q] : null;
}
function cdslVCasFy(mode, row, fy) { return cdslVSumOf(cdslVQuarters(fy).map(q => cdslVCasQ(mode, row, q))); }
function cdslVBuildCas() {
  const L = CDSL_V.baseRun.levers;
  const lead = rxAlert('The published P&L carries one line for these three, "other income ex-investment" (9_PL_Model row 29). The split into e-CAS, e-voting and other operating is the model\'s own: reported quarters Q3 FY26 to Q2 FY27 from the workbook\'s history, estimates from the engine mirror.', 'info');
  const kpis = rxKpis(CDSL_V_FYS.map(fy => {
    const v = cdslVCasFy('s', 26, fy), vb = cdslVCasFy('b', 26, fy), pv = cdslVCasFy('s', 26, cdslVPrevFy(fy)), tot = cdslVG('s', 29, fy);
    return cdslVKpi(`${fy} e-CAS income, ₹ Cr`, v, vb, `${cdslVYoyKpi(v, pv)} · all three lines ${cdslVNum(tot, 1)}`);
  }), 'e-CAS income');
  const qs = CDSL_V_EST_Q, qc = cdslVQcols(qs, 29), fc = CDSL_V_FYS.map(fy => ({ p: fy, label: fy, tag: cdslVTag(29, fy) }));
  const qrows = [{ label: 'e-CAS', d: 1, get: (p, m) => cdslVCasQ(m, 26, p) }, { label: 'e-voting', d: 1, get: (p, m) => cdslVCasQ(m, 27, p) },
    { label: 'Other operating', d: 1, get: (p, m) => cdslVCasQ(m, 28, p) }, { label: '<b>Other income ex-investment</b>', d: 1, get: (p, m) => cdslVG(m, 29, p) }];
  const frows = [{ label: 'e-CAS', d: 1, get: (p, m) => cdslVCasFy(m, 26, p) }, { label: 'e-voting', d: 1, get: (p, m) => cdslVCasFy(m, 27, p) },
    { label: 'Other operating', d: 1, get: (p, m) => cdslVCasFy(m, 28, p) }, { label: '<b>Other income ex-investment</b>', d: 1, get: (p, m) => cdslVG(m, 29, p) },
    { label: 'YoY of the total', pct: true, d: 1, get: (p, m) => cdslVYoy(cdslVG(m, 29, p), cdslVG(m, 29, cdslVPrevFy(p))) }];
  const proj = `${kpis}
    ${rxPanel({ title: 'Quarterly other income ex-investment', meta: 'e-CAS + e-voting + other operating', body: `${rxCanvas('cdsl-cv-cas-q')}${cdslVLegendEs()}<p class="rx-chart-note">Lines: e-CAS and e-voting, from Q3 FY26 (the first quarter of the split history).</p>`, foot: cdslVFoot([29]) })}
    ${rxPanel({ title: 'What builds each quarter', body: cdslVTable(qc, qrows, { first: 'Quarter' }), foot: cdslVFoot([29]) + ' The three components come from the engine mirror and the workbook history; the total is the published line.',
      how: cdslVHow(`e-CAS = same quarter last year × (1 + ${cdslVPct(L.ecas_growth, 1)}); e-voting = same quarter last year × (1 + ${cdslVPct(L.evoting_growth, 1)}); other operating is flat at ₹ ${fmtNum(L.other_operating, 2)} Cr a quarter (the average of the last four reported quarters). Q3 FY27 to Q2 FY28 start from the reported quarters Q3 FY26 to Q2 FY27.`) })}
    ${rxPanel({ title: 'By financial year', body: cdslVTable(fc, frows, { first: 'Financial year' }), foot: cdslVFoot([29]) })}
    <section class="cdsl-block cdsl-proj"><h2 class="cdsl-bh">Online data and investment income</h2>${cdslVOnlinePanels()}</section>`;
  const h = CDSL_V.casHist || (CDSL_V.casHist = cdslMCasHistory(CDSL_V.model));
  const meth = `<div class="cdsl-steps"><ol>
    <li><b>e-CAS.</b> Each quarter = the same quarter a year earlier × ${fmtNum(1 + L.ecas_growth, 2)}. The four reported quarters Q3 FY26 to Q2 FY27 are the base for the next four.</li>
    <li><b>e-voting.</b> Same rule with × ${fmtNum(1 + L.evoting_growth, 2)}.</li>
    <li><b>Other operating.</b> Flat: ₹ ${fmtNum(L.other_operating, 2)} Cr a quarter, the average of the four reported quarters' remainder (other income ex-investment less e-CAS less e-voting).</li>
    <li><b>Investment income is not here.</b> It has its own line (below, with online data charges).</li></ol></div>`;
  const evid = `<div class="cdsl-stack">${rxPanel({ title: 'Reported quarters behind the projection', meta: '13_Other_Income rows 50 to 53', body: `<div class="rx-scroll"><table class="rx-table"><thead><tr><th class="rx-l">Quarter</th><th>e-CAS</th><th>e-voting</th><th>Other operating</th><th>Other income ex-investment</th></tr></thead><tbody>
      ${h.map(r => `<tr><td class="rx-l">${cdslVLabel(r.quarter)}</td><td>${cdslVNum(r.ecas, 2)}</td><td>${cdslVNum(r.evoting, 2)}</td><td>${cdslVNum(r.other_operating, 2)}</td><td>${cdslVNum(r.other_ex_inv, 1)}</td></tr>`).join('')}</tbody></table></div>`,
      foot: 'Source: engine inputs (workbook 13_Other_Income rows 50 to 53; the Q2 FY27 e-voting figure of ₹ 22 Cr is typed from the call).' })}
    ${cdslVCasEvidenceMore()}</div>`;
  return cdslVShell('cas', lead, proj, meth, evid);
}
// Online data charges and investment income, their own P&L lines (moved here from the Consolidated P&L tab, 6 Dec 2026)
function cdslVOnlinePanels() {
  const L = CDSL_V.baseRun.levers, fc = CDSL_V_FYS.map(fy => ({ p: fy, label: fy, tag: cdslVTag(26, fy) }));
  const orows = [{ label: 'Online data charges', d: 1, get: (p, m) => cdslVG(m, 26, p) }, { label: 'YoY', pct: true, d: 1, cls: 'cdsl-ind cdsl-drv', get: (p, m) => cdslVYoy(cdslVG(m, 26, p), cdslVG(m, 26, cdslVPrevFy(p))) },
    { label: 'Investment income', d: 1, get: (p, m) => cdslVG(m, 28, p) }, { label: 'YoY', pct: true, d: 1, cls: 'cdsl-ind cdsl-drv', get: (p, m) => cdslVYoy(cdslVG(m, 28, p), cdslVG(m, 28, cdslVPrevFy(p))) },
    { label: 'CDSL BO accounts at year-end, lakh', d: 0, cls: 'cdsl-ind cdsl-drv', get: (p, m) => cdslVG(m, 62, 'Q4' + p) }];
  const on = CDSL_V.ev.online_calibration;
  return `<div class="cdsl-grid2">${rxPanel({ title: 'Online data and investment income', meta: 'their own lines in the P&L', body: cdslVTable(fc, orows, { first: 'Financial year' }),
      foot: cdslVFoot([26, 28, 62], ['online_calibration']) + ' Investment income FY25 and FY26 are not split in the run.',
      how: cdslVHow(`<b>Online data (KYC)</b> = ₹ ${fmtNum(L.online_base, 2)} Cr + ₹ ${fmtNum(L.online_slope, 3)} Cr × industry net new demat accounts in the quarter, in lakh; industry accounts grow ${cdslVPct(L.online_growth_h2fy27, 1)} a year. <b>Investment income</b> = treasury × ${cdslVPct(L.treasury_yield, 2)} ÷ 4, the treasury rolling forward from ₹ ${fmtNum(L.treasury_start, 1)} Cr at Sep-26 with PAT added and dividends (${cdslVPct(L.payout, 1)} payout, paid in Q2) and capex (₹ ${fmtNum(L.capex, 2)} Cr a year) taken out.`) })}
    ${on ? rxPanel({ title: 'Online data: fitted vs actual', meta: `Q2 FY25 to Q2 FY27 · R² ${fmtNum(on.rsq, 2)} · typical miss ₹ ${fmtNum(on.steyx, 1)} Cr`, body: `${rxCanvas('cdsl-cv-cas-online')}${rxLegend([{ label: 'Actual', color: RX.ink }, { label: 'Fitted', color: RX.model, kind: 'line' }])}`, foot: cdslVFoot([], ['online_calibration']) }) : cdslVNoEvidence('The online data calibration was not published with this run.')}</div>`;
}
function cdslVDrawOnline() {
  const on = CDSL_V.ev.online_calibration;
  if (!on) return;
  rxChart('brk-cdsl-cas-online', 'cdsl-cv-cas-online', 260, { data: { labels: on.rows.map(r => cdslVLabel(r.quarter)), datasets: [
    { type: 'bar', label: 'Online data charges (₹ Cr)', data: on.rows.map(r => r.online_income), backgroundColor: RX.ink, borderWidth: 0 }, cdslVLine('Fitted', on.rows.map(r => r.fitted), RX.model, { pointRadius: 3 })] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { beginAtZero: true, title: { display: true, text: '₹ Cr' } }, x: { grid: { display: false } } } } });
}
function cdslVDrawCas() {
  try { cdslVDrawCasMore(); } catch (err) { console.error('CDSL model: CAS evidence chart failed', err); }
  try { cdslVDrawOnline(); } catch (err) { console.error('CDSL model: online data chart failed', err); }
  const qs = ['Q3FY26', 'Q4FY26', 'Q1FY27', 'Q2FY27'].concat(CDSL_V_EST_Q);
  const ds = [{ type: 'bar', label: 'Other income ex-investment (₹ Cr)', data: qs.map(q => cdslVG('b', 29, q)), backgroundColor: qs.map(q => cdslVTag(29, q) === 'actual' ? RX.ink : RX.model), borderWidth: 0 },
    cdslVLine('e-CAS', qs.map(q => cdslVCasQ('b', 26, q)), RX.rev, { pointRadius: 2 }), cdslVLine('e-voting', qs.map(q => cdslVCasQ('b', 27, q)), RX.grey, { pointRadius: 2 })];
  if (CDSL_V.sc) ds.push(cdslVLine('Scenario, total', qs.map(q => cdslVTag(29, q) === 'actual' ? null : cdslVG('s', 29, q)), RX.rev, { borderDash: [4, 3], pointRadius: 3 }));
  rxChart('brk-cdsl-cas-q', 'cdsl-cv-cas-q', 280, { data: { labels: qs.map(cdslVLabel), datasets: ds },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { beginAtZero: true, title: { display: true, text: '₹ Cr' } }, x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 12, maxRotation: 60 } } } } });
}

// ── tab 5: Cost drivers ──────────────────────────────────────────────────────
const CDSL_V_COST_LINES = [[36, 'Employee cost', 'employee_growth'], [37, 'IT cost', 'it_growth'], [38, 'SEBI / IPF', null], [39, 'Other admin', 'admin_growth']];
const CDSL_V_V2_NOTE = 'Costs: driver model v2, approved by AB on 4 Dec 2026. Workbook mode is kept for comparison.';
function cdslVBuildCosts() {
  const L = CDSL_V.baseRun.levers, v2 = cdslVIsV2();
  const wbScen = CDSL_V.pubV2 && !v2;   // Workbook picked as a scenario on a v2 base
  const lead = rxAlert(v2 ? `<b>Driver model v2${CDSL_V.pubV2 ? ', the published run' : ' (scenario)'}.</b> ${CDSL_V_V2_NOTE} Employee, IT and the rest of the cost lines below are rebuilt from the annual-report drivers.${CDSL_V.pubV2 ? '' : ' Every tab shows Base (Workbook) | Scenario | Δ.'}`
    : wbScen ? `<b>Workbook mode (scenario).</b> ${CDSL_V_V2_NOTE} Employee, IT and other admin grow on the same quarter last year; SEBI / IPF is a share of operating revenue. Every tab shows Base (v2) | Scenario | Δ; choose Driver model v2 in the Cost mode switch above to return.`
    : `<b>Workbook mode, the published run.</b> Employee, IT and other admin grow on the same quarter last year; SEBI / IPF is a share of operating revenue. ${CDSL_V.v2ev ? 'Choose Driver model v2 in the Cost mode switch above to re-run the model on the annual-report drivers.' : 'This run does not carry the annual-report cost evidence, so the Driver model v2 switch is not offered.'}`, 'info');
  const kpis = rxKpis(CDSL_V_FYS.map(fy => {
    const v = cdslVG('s', 40, fy), vb = cdslVG('b', 40, fy), pv = cdslVG('s', 40, cdslVPrevFy(fy));
    return cdslVKpi(`${fy} total costs, ₹ Cr`, v, vb, `${cdslVYoyKpi(v, pv)} · ${cdslVPct(cdslVG('s', 55, fy), 1)} of total income`);
  }), 'Total expenses, excluding tax');
  const qc = cdslVQcols(CDSL_V_EST_Q, 40), fc = CDSL_V_FYS.map(fy => ({ p: fy, label: fy, tag: cdslVTag(40, fy) }));
  const lev = (m, key, fy) => {
    const run = m === 's' ? cdslVEff() : CDSL_V.baseRun;
    if (run.v2) {   // under v2 the employee growth is one constant; other admin has no single growth rate
      if (key === 'employee_growth') return run.v2.levers.g_employee;
      if (key === 'admin_growth') return cdslVYoy(cdslVG(m, 39, fy), cdslVG(m, 39, cdslVPrevFy(fy)));
    }
    const v = cdslVLev(m, key); return v ? v[CDSL_V_BLOCK_OF_FY[fy]] : null;
  };
  const frows = [];
  CDSL_V_COST_LINES.forEach(([row, name, key]) => {
    frows.push({ label: name, d: 1, get: (p, m) => cdslVG(m, row, p) });
    if (key) frows.push({ label: v2 && key === 'employee_growth' ? '&nbsp;&nbsp;growth applied to the same quarter last year (v2: constant)' : v2 && key === 'admin_growth' ? '&nbsp;&nbsp;YoY (v2: sum of its drivers)' : '&nbsp;&nbsp;growth applied to the same quarter last year', pct: true, d: 2, cls: 'cdsl-ind cdsl-drv', get: (p, m) => lev(m, key, p) });
    else frows.push({ label: '&nbsp;&nbsp;share of operating revenue', pct: true, d: 2, cls: 'cdsl-ind cdsl-drv', get: (p, m) => (m === 's' ? cdslVEff() : CDSL_V.baseRun).v2 ? cdslVG(m, 38, p) / cdslVG(m, 31, p) : cdslVLev(m, 'sebi_ipf_ratio') });
  });
  frows.push({ label: '<b>Total expenses (excl. tax)</b>', d: 1, get: (p, m) => cdslVG(m, 40, p) },
    { label: 'YoY', pct: true, d: 1, cls: 'cdsl-ind cdsl-drv', get: (p, m) => cdslVYoy(cdslVG(m, 40, p), cdslVG(m, 40, cdslVPrevFy(p))) },
    { label: 'Operating revenue (the SEBI / IPF base)', d: 1, cls: 'cdsl-ind cdsl-drv', get: (p, m) => cdslVG(m, 31, p) },
    { label: 'Expenses ÷ total income', pct: true, d: 1, cls: 'cdsl-ind cdsl-drv', get: (p, m) => cdslVG(m, 55, p) });
  const qrows = CDSL_V_COST_LINES.map(([row, name]) => ({ label: name, d: 1, get: (p, m) => cdslVG(m, row, p) })).concat([{ label: '<b>Total expenses (excl. tax)</b>', d: 1, get: (p, m) => cdslVG(m, 40, p) }]);
  const proj = `${kpis}${v2 ? cdslVV2Panels() : ''}
    <div class="cdsl-grid2">${rxPanel({ title: 'Quarterly total costs', body: `${rxCanvas('cdsl-cv-cost-q')}${cdslVLegendEs()}`, foot: cdslVFoot([40]) })}
    ${rxPanel({ title: 'The four cost lines', body: `${rxCanvas('cdsl-cv-cost-lines')}${rxLegend(CDSL_V_COST_LINES.map(([, n], i) => ({ label: n, color: cdslVCostColor(i), kind: 'line' })))}<p class="rx-chart-note">Dashed from Q3 FY27 (estimate).</p>`, foot: cdslVFoot([36, 37, 38, 39]) })}</div>
    ${rxPanel({ title: 'Cost drivers by financial year', meta: 'FY27: growth applies to H2 only (H1 is reported)', body: cdslVTable(fc, frows, { first: 'Financial year' }), foot: cdslVFoot([31, 36, 37, 38, 39, 40, 55]),
      how: cdslVHow('Each estimate quarter of employee, IT and other admin = the same quarter last year × (1 + the growth shown). SEBI / IPF = operating revenue (AIC + transaction + IPO / CA + online data) × the share shown. Total = the four lines; tax and PAT follow in the Consolidated P&L.') })}
    ${rxPanel({ title: 'Cost lines by quarter', body: cdslVTable(qc, qrows, { first: 'Quarter' }), foot: cdslVFoot([36, 37, 38, 39, 40]) })}`;
  const emp = L.employee_growth, it = L.it_growth, adm = L.admin_growth;
  const V2L = CDSL_V.baseRun.v2 && CDSL_V.baseRun.v2.levers;
  const meth = V2L ? `<div class="cdsl-steps"><ol>
    <li><b>Employee.</b> Same quarter last year × (1 + ${cdslVPct(V2L.g_employee, 2)}), the year-on-year change of the last two reported quarters combined, held constant to FY30 (D1).</li>
    <li><b>IT.</b> The workbook rule: same quarter last year × (1 + ${cdslVPct(L.it_growth.H2FY27, 2)} for H2 FY27, then ${cdslVPct(L.it_growth.FY28, 2)}, ${cdslVPct(L.it_growth.FY29, 2)}, ${cdslVPct(L.it_growth.FY30, 2)}).</li>
    <li><b>SEBI / IPF.</b> SEBI fee ${cdslVPct(V2L.sebi_pct_aic, 1)} and DP incentive ${cdslVPct(V2L.dp_pct_aic, 1)} of AIC, plus the IPF at ${cdslVPct(V2L.ipf_ratio, 1)} of profit before IPF less investment income (D3).</li>
    <li><b>Other admin.</b> Fixed costs, KYC (${cdslVPct(V2L.kyc_pct_online, 1)} of online data income), e-voting, e-CAS, SMS, e-sign, CSR, depreciation (capex ₹ ${fmtNum(V2L.capex_cr_year, 0)} Cr a year, D4) and bad debt: the component table above.</li>
    <li><b>Tax and shares.</b> Tax ${cdslVPct(L.tax_rate, 2)} of PBT; ${fmtNum(L.shares_cr, 2)} Cr shares.</li></ol></div>` : `<div class="cdsl-steps"><ol>
    <li><b>Employee.</b> Same quarter last year × (1 + growth): ${cdslVPct(emp.H2FY27, 2)} for H2 FY27 (the H1 FY27 year-on-year change), then ${cdslVPct(emp.FY28, 2)}, ${cdslVPct(emp.FY29, 2)}, ${cdslVPct(emp.FY30, 2)} (a ${fmtNum(L.taper_employee_pp * 100, 1)} point taper a year).</li>
    <li><b>IT.</b> Same rule: ${cdslVPct(it.H2FY27, 2)} for H2 FY27, then ${cdslVPct(it.FY28, 2)}, ${cdslVPct(it.FY29, 2)}, ${cdslVPct(it.FY30, 2)} (a ${fmtNum(L.taper_it_pp * 100, 1)} point taper a year).</li>
    <li><b>SEBI / IPF.</b> ${cdslVPct(L.sebi_ipf_ratio, 3)} of operating revenue, the ratio of the last four reported quarters.</li>
    <li><b>Other admin.</b> Same quarter last year × (1 + ${cdslVPct(adm.H2FY27, 2)}); the workbook holds this rate flat.</li>
    <li><b>Tax and shares.</b> Tax ${cdslVPct(L.tax_rate, 2)} of PBT; ${fmtNum(L.shares_cr, 2)} Cr shares.</li></ol></div>`;
  const act = CDSL_V_ALL_Q.slice(0, 10), pa = q => cdslVYoy(cdslVG('b', 37, q), cdslVG('b', 37, CDSL_V_ALL_Q[CDSL_V_ALL_Q.indexOf(q) - 4]));
  const evid = `<div class="cdsl-stack">${rxPanel({ title: 'Reported cost lines, deck', meta: 'Q1 FY25 to Q2 FY27', body: `<div class="rx-scroll"><table class="rx-table"><thead><tr><th class="rx-l">₹ Cr</th>${act.map(q => `<th>${cdslVLabel(q)}</th>`).join('')}</tr></thead><tbody>
      ${CDSL_V_COST_LINES.concat([[40, 'Total expenses']]).map(([row, name]) => `<tr><td class="rx-l">${name}</td>${act.map(q => `<td>${cdslVNum(cdslVG('b', row, q), 0)}</td>`).join('')}</tr>`).join('')}
      <tr><td class="rx-l">IT cost ÷ total income</td>${act.map(q => `<td>${cdslVPct(cdslVG('b', 37, q) / cdslVG('b', 30, q), 1)}</td>`).join('')}</tr>
      <tr><td class="rx-l">IT cost YoY</td>${act.map(q => `<td>${pa(q) == null ? '—' : cdslVPct(pa(q), 0)}</td>`).join('')}</tr></tbody></table></div>`,
      foot: cdslVFoot([30, 36, 37, 38, 39, 40]) })}
    ${cdslVCostsEvidenceMore()}</div>`;
  return cdslVShell('costs', lead, proj, meth, evid);
}
// ── Cost drivers under v2: component table, the four-row mapping, the bridge from the Workbook ──
function cdslVWbRun() {   // the Workbook run on the same non-v2 levers and switches as the open scenario
  const S = CDSL_V, lev = {};
  Object.keys(S.scen.levers).forEach(k => { if (!k.startsWith('v2_')) lev[k] = S.scen.levers[k]; });
  const sw = Object.assign({}, S.baseSwitches, S.scen.switches, { costs_mode: 'workbook' }), key = JSON.stringify([lev, sw]);
  if (!S.wbCache[key]) S.wbCache[key] = Object.keys(lev).length || JSON.stringify(sw) !== JSON.stringify(S.baseSwitches) ? cdslModelRun(S.model, lev, sw, S.v2ev) : S.baseRun;
  return S.wbCache[key];
}
// 'AR FY26 consolidated note 24, PDF p.323 [csv row 186] + ...' -> first reference and the number of further ones
function cdslVSrcShort(name, fy) {
  const raw = CDSL_V.v2ev.src[name] && CDSL_V.v2ev.src[name][fy];
  if (!raw) return null;
  const parts = raw.split(' + ');
  return escHtml(parts[0].replace(' consolidated', '')) + (parts.length > 1 ? ` and ${parts.length - 1} more row${parts.length > 2 ? 's' : ''}` : '');
}
// [component, evidence series for the source, driver text from the live v2 levers]
function cdslVV2Drivers(V, L) {
  const pc = (x, d = 2) => cdslVPct(x, d), as = (...a) => a.filter(Boolean).join('; ');
  return [
    ['employee', 'emp', `prior-year quarter × (1 + ${pc(V.g_employee)}), constant to FY30 (D1: Q1+Q2 FY27 over Q1+Q2 FY26)`],
    ['it', 'it', `Workbook rule: prior-year quarter × (1 + ${pc(V.it_growth.H2FY27)} for H2 FY27, ${pc(V.it_growth.FY28)}, ${pc(V.it_growth.FY29)}, ${pc(V.it_growth.FY30)})`],
    ['sebi_fee', 'sebi', `${pc(V.sebi_pct_aic)} of AIC`],
    ['dp_incentive', 'dp', `${pc(V.dp_pct_aic)} of AIC`],
    ['ipf', 'ipf', `${pc(V.ipf_ratio)} × (PBT after IPF − investment income), closed form (D3)`],
    ['kyc', 'kyc', `${pc(V.kyc_pct_online, 1)} of online data income (row 26)`],
    ['evoting_cost', 'evoting_cost', `${pc(V.evoting_cost_pct, 1)} of e-voting income`],
    ['ecas_cost', 'ecas_cost', `${pc(V.ecas_cost_pct, 1)} of e-CAS income`],
    ['sms', 'sms', `₹ ${fmtNum(V.sms_rs_per_account, 2)} per average BO account a year`],
    ['esign', 'esign_cost', `flat ₹ ${fmtNum(V.esign_cr_year, 1)} Cr a year`],
    ['csr', 'csr', `${pc(V.csr_pct, 1)} × average PBT of the 3 preceding FYs`],
    ['fixed', 'other_exp_total', `FY26 base ₹ ${fmtNum(V.fixed_fy26, 1)} Cr × (1 + ${pc(V.admin_growth.FY28)}) a year (D2), phased by the FY26 quarterly pattern`],
    ['depreciation', 'dep', `rate ${pc(V.dep_delta, 1)} on net block, capex ₹ ${fmtNum(V.capex_cr_year, 0)} Cr a year (D4)`],
    ['impairment', 'impairment', `${pc(V.impairment_pct_oprev, 1)} of operating revenue (row 31)`],
    ['residual', null, `FY26 residual ₹ ${fmtNum(V.residual_year, 2)} Cr a year (finance cost and other)`],
  ];
}
function cdslVV2ComponentTable() {
  const sc = cdslVEff(), V = sc.v2.levers, lines = sc.v2.lines, cols = ['FY27', 'FY28', 'FY29', 'FY30'];
  const h2 = k => cdslVSumOf(['Q3FY27', 'Q4FY27'].map(q => lines['v2_' + k].values[q]));
  const val = (k, fy) => fy === 'FY27' ? h2(k) : lines['v2_' + k].values[fy];
  const body = cdslVV2Drivers(V, sc.levers).map(([k, ev, drv]) => `<tr><td class="rx-l">${CDSLM_V2_LABELS[k]}</td>${cols.map(fy => `<td>${cdslVNum(val(k, fy), 1)}</td>`).join('')}
    <td class="rx-l">${drv}</td><td class="rx-l">${ev ? cdslVSrcShort(ev, 'FY26') || '—' : 'derived: P&L history other admin less the named components, FY26'}</td></tr>`).join('');
  const tot = fy => cdslVSumOf(CDSLM_V2_COMPONENTS.filter(k => k !== 'associate').map(k => val(k, fy)));
  return `<div class="rx-scroll"><table class="rx-table cdsl-tbl"><thead><tr><th scope="col" class="rx-l">₹ Cr</th><th>FY27 (H2 only)</th><th>FY28</th><th>FY29</th><th>FY30</th><th scope="col" class="rx-l">Driver</th><th scope="col" class="rx-l">Source (FY26 annual report)</th></tr></thead><tbody>${body}
    <tr><td class="rx-l"><b>Total of the components</b></td>${cols.map(fy => `<td><b>${cdslVNum(tot(fy), 1)}</b></td>`).join('')}<td class="rx-l" colspan="2">Share of associate profit is forecast at ${cdslVNum(V.associate_profit_year, 1)} and is not in the total</td></tr></tbody></table></div>`;
}
function cdslVV2Mapping() {
  const fys = CDSL_V_FYS, row = (n, name, parts, r) => `<tr><td class="rx-l">${n}. ${name}</td><td class="rx-l">${parts}</td>${fys.map(fy => `<td>${cdslVNum(cdslVG('s', r, fy), 1)}</td>`).join('')}</tr>`;
  return `<div class="rx-scroll"><table class="rx-table cdsl-tbl"><thead><tr><th scope="col" class="rx-l">Deck row</th><th scope="col" class="rx-l">Built from</th>${fys.map(fy => `<th>${fy}</th>`).join('')}</tr></thead><tbody>
    ${row(36, 'Employee', 'employee cost', 36)}${row(37, 'IT', 'IT cost', 37)}
    ${row(38, 'SEBI / IPF', 'SEBI annual fee + IPF contribution + DP incentive', 38)}
    ${row(39, 'Other admin', 'fixed / other + KYC + e-voting + e-CAS + SMS + e-sign + CSR + depreciation + bad debt + finance cost − share of associate profit', 39)}
    <tr><td class="rx-l"><b>Total costs</b></td><td class="rx-l">the four rows; PBT = total income − total costs</td>${fys.map(fy => `<td><b>${cdslVNum(cdslVG('s', 40, fy), 1)}</b></td>`).join('')}</tr></tbody></table></div>`;
}
const CDSL_V_BRIDGE_LINES = [['Employee', 36, 1], ['IT', 37, 1], ['SEBI / IPF', 38, 1], ['Other admin', 39, 1], ['Total costs', 40, 1], ['Investment income', 28, 1],
  ['PBT', 45, 1], ['PAT', 47, 1], ['EPS (₹)', 50, 2]];
function cdslVV2Bridge() {
  const wb = cdslVWbRun().rows, v2 = cdslVEff().rows, fys = CDSL_V_FYS;
  const body = CDSL_V_BRIDGE_LINES.map(([name, r, d]) => `<tr${r === 40 || r === 47 ? ' class="cdsl-tot"' : ''}><td class="rx-l">${name}</td>${fys.map(fy => {
    const a = wb[r][fy], b = v2[r][fy];
    return `<td>${cdslVNum(a, d)} → ${cdslVNum(b, d)} <span class="cdsl-sub">(${cdslVSigned(b - a, d) === '—' ? '0.0' : cdslVSigned(b - a, d)})</span></td>`;
  }).join('')}</tr>`).join('');
  return `<div class="rx-scroll"><table class="rx-table cdsl-tbl"><thead><tr><th scope="col" class="rx-l">Workbook → v2 (Δ)</th>${fys.map(fy => `<th>${fy}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}
function cdslVV2Panels() {
  const note = 'FY27 is Q1 and Q2 reported plus two v2 quarters, so its gap is small. v2 replaces only the estimate quarters; the ten reported quarters stay the deck figures.';
  return `${rxPanel({ title: 'Driver model v2: cost components', meta: 'FY27 shows H2 only: the H1 split is not disclosed', body: cdslVV2ComponentTable(), foot: 'Source: engine costs_v2 run in your browser on the annual-report evidence (consolidated, ₹ Cr); drivers are AB\'s decisions D1 to D4 or the named defaults.',
      how: cdslVHow('Each driver is a share, a growth rate or a flat amount applied to a line the model already projects (AIC, online data, e-CAS, e-voting, operating revenue, accounts) or to the prior year. IPF is solved in closed form because it is a share of profit after itself. Depreciation rolls the capex through a net-block rate; treasury under v2 adds back depreciation and deducts cash capex.') })}
    ${rxPanel({ title: 'Mapping to the four deck rows', body: cdslVV2Mapping(), foot: 'Source: scenario run; the components above add to these rows.' })}
    ${rxPanel({ title: 'Bridge: Workbook → v2', meta: '₹ Cr unless stated, financial years', body: cdslVV2Bridge(), foot: `${note} Both runs use the same revenue, treasury start and tax rate; investment income differs only through the treasury.` })}`;
}
function cdslVCostColor(i) { return [RX.model, RX.rev, RX.grey, RX.ink][i]; }
function cdslVDrawCosts() {
  try { cdslVDrawCostsMore(); } catch (err) { console.error('CDSL model: cost evidence charts failed', err); }
  cdslVBarQ('brk-cdsl-cost-q', 'cdsl-cv-cost-q', CDSL_V_ALL_Q, 'Total expenses, excl. tax (₹ Cr)', (m, q) => cdslVG(m, 40, q), 40);
  const ds = CDSL_V_COST_LINES.map(([row, name], i) => cdslVLine(name, CDSL_V_ALL_Q.map(q => cdslVG('b', row, q)), cdslVCostColor(i), cdslVDash(CDSL_V_EST_FROM)));
  rxChart('brk-cdsl-cost-lines', 'cdsl-cv-cost-lines', 280, { type: 'line', data: { labels: CDSL_V_ALL_Q.map(cdslVLabel), datasets: ds },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { beginAtZero: true, title: { display: true, text: '₹ Cr' } }, x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 12, maxRotation: 60 } } } } });
}

// ── Consolidated P&L CSV: the run's 9_PL_Model rows as published (incl. the deck check rows) ──
// Rows in the workbook's order (9_PL_Model rows 23 to 62). t = label, r = row, d = decimals, pct, cls (indent / muted / bold),
// pt = point in time (an FY column shows its Q4), q = quarterly view only (reported figures and checks)
const CDSL_V_PL_ROWS = [
  { sect: 'Revenue' },
  { t: 'AIC', r: 23 }, { t: 'Transaction charges', r: 24 }, { t: 'IPO / corporate action income', r: 25 }, { t: 'Online data charges', r: 26 },
  { t: 'Other income, incl. investment income', r: 27 },
  { t: 'of which investment income', r: 28, cls: 'cdsl-ind cdsl-drv' }, { t: 'of which other income ex-investment', r: 29, cls: 'cdsl-ind cdsl-drv' },
  { t: 'Total income', r: 30, cls: 'cdsl-tot' },
  { t: 'Operating revenue (AIC + transaction + IPO / CA + online data)', r: 31, cls: 'cdsl-ind cdsl-drv' },
  { t: 'Reported total income (deck)', r: 32, cls: 'cdsl-ind cdsl-drv', q: true }, { t: 'Check: total less reported', r: 33, cls: 'cdsl-ind cdsl-chk', q: true },
  { sect: 'Expenses' },
  { t: 'Employee cost', r: 36 }, { t: 'IT cost', r: 37 }, { t: 'SEBI / IPF', r: 38 }, { t: 'Other admin', r: 39 },
  { t: 'Total expenses (excl. tax)', r: 40, cls: 'cdsl-tot' },
  { t: 'Reported total expenses (deck)', r: 41, cls: 'cdsl-ind cdsl-drv', q: true }, { t: 'Check: total less reported', r: 42, cls: 'cdsl-ind cdsl-chk', q: true },
  { sect: 'Profit' },
  { t: 'Profit before tax', r: 45, cls: 'cdsl-tot' }, { t: 'Tax', r: 46 }, { t: 'Net profit (PAT)', r: 47, cls: 'cdsl-tot' },
  { t: 'Reported net profit (deck)', r: 48, cls: 'cdsl-ind cdsl-drv', q: true }, { t: 'Check: PAT less reported', r: 49, cls: 'cdsl-ind cdsl-chk', q: true },
  { t: 'EPS, ₹', r: 50, d: 2, cls: 'cdsl-tot' },
  { sect: 'Margins and growth' },
  { t: 'PBT margin', r: 53, pct: true }, { t: 'PAT margin', r: 54, pct: true }, { t: 'Expenses ÷ total income', r: 55, pct: true },
  { t: 'Total income growth YoY', r: 56, pct: true }, { t: 'AIC growth YoY', r: 57, pct: true }, { t: 'PAT growth YoY', r: 58, pct: true },
  { sect: 'Driver' },
  { t: 'CDSL BO accounts, period-end, lakh', r: 62, d: 0, pt: true, cls: 'cdsl-ind cdsl-drv' },
];
function cdslVPlCols(view) {
  return view === 'a' ? ['FY25', 'FY26', 'FY27', 'FY28', 'FY29', 'FY30'].map(fy => ({ p: fy, label: fy, tag: cdslVTag(47, fy) }))
    : CDSL_V_ALL_Q.map(q => ({ p: q, label: cdslVLabel(q), tag: cdslVTag(47, q) }));
}
function cdslVPlRowsFor(view) {
  return CDSL_V_PL_ROWS.filter(r => !(r.q && view === 'a')).map(r => r.sect ? { sect: true, label: r.sect }
    : Object.assign({}, r, { label: r.t, d: r.d == null ? 1 : r.d, get: (p, m) => cdslVGp(m, r.r, r.pt && view === 'a' ? 'Q4' + p : p) }));
}
function cdslVDiffers(b, s) { return b != null && s != null && Math.abs(b - s) > 1e-9 * Math.max(1, Math.abs(b)); }
// CSV of the table as shown (values rounded as on screen, percentages in per cent); with a scenario, a changed row adds Scenario and Delta rows
function cdslVPlCsv(view) {
  const cols = cdslVPlCols(view), rows = cdslVPlRowsFor(view).filter(r => !r.sect), sc = !!CDSL_V.sc;
  const esc = v => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  const cell = (v, r) => v == null || !isFinite(v) ? '' : (r.pct ? v * 100 : v).toFixed(r.d);
  const status = c => c.tag === 'actual' ? 'Actual' : sc && rows.some(r => cdslVDiffers(r.get(c.p, 'b'), r.get(c.p, 's'))) ? 'Scenario' : 'Estimate';
  const out = [['Rs crore unless stated'].concat(cols.map(c => c.label)), ['Status'].concat(cols.map(status))];
  rows.forEach(r => {
    const name = r.label + (r.pct ? ' (%)' : '');
    out.push([name].concat(cols.map(c => cell(r.get(c.p, 'b'), r))));
    if (sc && cols.some(c => cdslVDiffers(r.get(c.p, 'b'), r.get(c.p, 's')))) {
      out.push([`${name} [Scenario]`].concat(cols.map(c => cell(r.get(c.p, 's'), r))));
      out.push([`${name} [Delta]`].concat(cols.map(c => { const b = r.get(c.p, 'b'), s = r.get(c.p, 's'); return b == null || s == null ? '' : cell(s - b, r); })));
    }
  });
  return out.map(line => line.map(esc).join(',')).join('\n') + '\n';
}
function cdslVDownloadPl() {
  const view = CDSL_V.plView, blob = new Blob(['﻿', cdslVPlCsv(view)], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cdsl_pl_${view === 'a' ? 'annual' : 'quarterly'}_${CDSL_V.run.as_of}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
// ── wealth format: the Consol P&L and Valuation tabs ──────────────────────────
// Ports of the wealth dashboard's Consol P&L / Valuation pages (Nuvama, 360 ONE): ConsolPnlTable, the quarterly table,
// SegmentPatTable, the SOTP table, BandChart, BandLevels / Notes, TargetPrice and the 360 ONE Inputs table. HTML strings,
// styled by the scoped `.cdsl-w` block of cdsl.css. Names: CDSL_W_*, cdslW*. Actuals before the run (FY19–FY24,
// Q1 FY23–Q4 FY24) come from the published evidence panel 'pl_history'; everything from FY25 is the run.
const CDSL_W_MINUS = '−';
const CDSL_W_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CDSL_W_ACT_FY = ['FY21', 'FY22', 'FY23', 'FY24', 'FY25', 'FY26'];
const CDSL_W_EST_FY = ['FY27', 'FY28', 'FY29', 'FY30'];
function cdslWOk(v) { return typeof v === 'number' && isFinite(v); }
// ₹ Cr, Indian grouping; a value that rounds to 0 prints 0, never -0 (lib/format.ts cr)
function cdslWCr(v, dp = 0) {
  if (!cdslWOk(v)) return '—';
  const x = Math.abs(v) < 0.5 * Math.pow(10, -dp) ? 0 : v;
  return x.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
function cdslWPct(v, dp = 1) { return cdslWOk(v) ? `${cdslWCr(v * 100, dp)}%` : '—'; }
// growth: +17.5% / −19.2% (U+2212), — when null
function cdslWSgn(v) { return cdslWOk(v) ? `${v > 0 ? '+' : v < 0 ? CDSL_W_MINUS : ''}${(Math.abs(v) * 100).toFixed(1)}%` : '—'; }
function cdslWX(v, dp = 1) { return cdslWOk(v) ? `${cdslWCr(v, dp)}x` : '—'; }
function cdslWDLong(iso) { return iso ? `${+iso.slice(8, 10)} ${CDSL_W_MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : '—'; }
function cdslWDShort(iso) { return `${+iso.slice(8, 10)} ${CDSL_W_MON[+iso.slice(5, 7) - 1]} ${iso.slice(2, 4)}`; }
function cdslWFyShift(fy, n) { return 'FY' + String(cdslVYearNum(fy) + n).padStart(2, '0'); }
function cdslWQShift(q, n) {   // 'Q1FY26', -4 → 'Q1FY25'
  const m = /^Q(\d)FY(\d+)$/.exec(q), i = (+m[2]) * 4 + (+m[1] - 1) + n;
  return `Q${(i % 4) + 1}FY${String(Math.floor(i / 4)).padStart(2, '0')}`;
}
// Compound annual growth from a to b over n years; null when either end is missing or not positive (lib/wm/segmentPat.ts)
function cdslWCagr(a, b, n) {
  if (!cdslWOk(a) || !cdslWOk(b) || a <= 0 || b <= 0 || n <= 0) return null;
  return Math.pow(b / a, 1 / n) - 1;
}
// The four growth columns: YoY, 3- and 5-year CAGR to the last actual year, CAGR from it to the last estimate year
function cdslWGrowth(get, lastA, lastE) {
  const c = (from, to, n, what) => {
    const v = cdslWCagr(get(from), get(to), n);
    return { v, src: v === null ? `${what}: blank — ${from} or ${to} is missing or not positive` : `${what}: (${to} ÷ ${from})^(1/${n}) − 1` };
  };
  const p1 = cdslWFyShift(lastA, -1), p3 = cdslWFyShift(lastA, -3), p5 = cdslWFyShift(lastA, -5);
  return { yoy: c(p1, lastA, 1, `YoY ${lastA} vs ${p1}`), c3: c(p3, lastA, 3, `3-year CAGR ${p3}–${lastA}`), c5: c(p5, lastA, 5, `5-year CAGR ${p5}–${lastA}`),
    cE: c(lastA, lastE, cdslVYearNum(lastE) - cdslVYearNum(lastA), `${lastA}–${lastE}E CAGR`) };
}
// A number with its source on hover (components/ui/Num.tsx)
function cdslWNum(text, src) { return `<span class="cdsl-n" tabindex="0" title="${escHtml(src || '')}">${text}</span>`; }
function cdslWTag(text, tone = 'muted') { return `<span class="cdsl-tag cdsl-tag-${tone}">${text}</span>`; }
function cdslWSection(title, sub, body, cls = '') {
  return `<section class="cdsl-wsec ${cls}" aria-label="${escHtml(title)}"><div class="cdsl-bar"><span>${title}</span>${sub ? `<span class="cdsl-bar-sub">${sub}</span>` : ''}</div>${body}</section>`;
}
function cdslWFoot(html) { return `<p class="cdsl-wfoot">${html}</p>`; }
function cdslWStoreGet(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (err) { return null; } }
function cdslWStoreSet(key, v) { try { if (v == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(v)); } catch (err) { /* storage blocked */ } }

// One P&L cell { v, src, est } of a model line (row) for a period ('FY24', 'Q1FY23', 'FY28'). Before the run: pl_history.
function cdslWInRun(p) { const m = /FY(\d+)$/.exec(p); return !!m && +m[1] >= 25; }
function cdslWCell(row, p) {
  const S = CDSL_V;
  if (!cdslWInRun(p)) {
    const h = S.ev.pl_history, side = h && h[/^Q/.test(p) ? 'quarterly' : 'annual'], c = side && side[`r${row}`] && side[`r${row}`][cdslVLabel(p)];
    return c && cdslWOk(c.v) ? { v: c.v, est: false, src: `Actual: ${c.src}${c.type === 'derived' ? ' (derived)' : ''}` } : { v: null, est: false, src: `${cdslVLabel(p)}: not in the filings on file` };
  }
  const c = S.base[row] && S.base[row][p], est = !c || c.tag !== 'actual', ref = c && c.row_ref ? c.row_ref : `9_PL_Model row ${row}`;
  const v = cdslVG(est ? 's' : 'b', row, p);
  const part = p === 'FY27' ? ' (Q1–Q2 FY27 reported + Q3–Q4 FY27 estimates)' : '';
  return { v, est, src: est ? `${S.sc ? 'Scenario: your inputs, engine mirror' : 'Estimate: published run'} ${S.run.as_of}, ${ref}${part}` : `Actual: published run ${S.run.as_of}, ${ref} (CDSL filed results)` };
}
// Lines of the P&L, grouped like the wealth table. r = model line; ratio = [numerator, denominator] lines (display arithmetic)
const CDSL_W_PL = [
  { group: 'Revenue' },
  { t: 'AIC', r: 23 }, { t: 'Transaction charges', r: 24 }, { t: 'IPO / corporate action income', r: 25 }, { t: 'Online data charges', r: 26 },
  { t: 'Other income, incl. investment income', r: 27, dp: 2 },
  { t: 'Total income', r: 30, strong: true, yoy: true },
  { t: 'Operating revenue (total income ex other income)', r: 31, memo: true },
  { group: 'Expenses' },
  { t: 'Employee cost', r: 36 }, { t: 'IT cost', r: 37 }, { t: 'SEBI / IPF', r: 38 }, { t: 'Other admin', r: 39 },
  { t: 'Total expenses (excl. tax)', r: 40, strong: true },
  { group: 'Profit' },
  { t: 'Profit before tax', r: 45, yoy: true }, { t: 'Tax', r: 46 }, { t: 'Net profit (PAT)', r: 47, strong: true, yoy: true }, { t: 'EPS, ₹', r: 50, dp: 2, yoy: true },
  { group: 'Margins' },
  { t: 'PBT margin', ratio: [45, 30], what: 'PBT ÷ total income' }, { t: 'PAT margin', ratio: [47, 30], what: 'PAT ÷ total income' },
  { t: 'Expenses ÷ total income', ratio: [40, 30], what: 'total expenses ÷ total income' },
];
function cdslWLineCell(l, p) {
  if (!l.ratio) return cdslWCell(l.r, p);
  const n = cdslWCell(l.ratio[0], p), d = cdslWCell(l.ratio[1], p);
  const v = cdslWOk(n.v) && cdslWOk(d.v) && d.v !== 0 ? n.v / d.v : null;
  return { v, est: n.est || d.est, src: `${l.what}, ${cdslVLabel(p)}: ${cdslWCr(n.v, 2)} ÷ ${cdslWCr(d.v, 2)}` };
}
function cdslWFmt(l, v) { return l.ratio || l.pct ? cdslWPct(v, 1) : cdslWCr(v, l.dp || 0); }

// Annual table with growth columns (ConsolPnlTable / SegmentPatTable). rows: { group } or { label, cell(p) → { v, src }, fmt(v), strong, memo, noGrowth }
function cdslWGrowthTable(rows, { first = '₹ Cr', actual = CDSL_W_ACT_FY, est = CDSL_W_EST_FY, suffix = '' } = {}) {
  const lastA = actual[actual.length - 1], lastE = est[est.length - 1], cols = actual.length + est.length + 5;
  const head = { yoy: `YoY (${lastA})`, c3: '3-year CAGR', c5: '5-year CAGR', cE: `${lastA}–${lastE.slice(2)}E CAGR` };
  const thead = `<tr><th class="th l stick">${first}</th>${actual.map(y => `<th class="th">${y}${suffix}</th>`).join('')}
    ${['yoy', 'c3', 'c5'].map(k => `<th class="th">${head[k]}</th>`).join('')}${est.map(y => `<th class="th est">${y}E${suffix}</th>`).join('')}<th class="th">${head.cE}</th></tr>`;
  const body = rows.map(r => {
    if (r.group) return `<tr class="grp"><td colspan="${cols}">${r.group}</td></tr>`;
    const cells = {};
    const at = y => (cells[y] = cells[y] || r.cell(y));
    const g = cdslWGrowth(y => at(y).v, lastA, lastE);
    const G = k => {
      if (r.noGrowth) return '<td class="td num mut">—</td>';
      const v = g[k].v, cls = v === null || r.memo ? 'mut' : v > 0 ? 'up' : 'dn';
      return `<td class="td num ${cls}">${cdslWNum(cdslWSgn(v), `${g[k].src}. Blank when either end is missing or a loss.`)}</td>`;
    };
    const V = (y, fc) => `<td class="td num${fc ? ' fc' : ''}">${cdslWNum(r.fmt(at(y).v), at(y).src)}</td>`;
    return `<tr class="${r.memo ? 'memo' : ''}${r.strong ? ' strong' : ''}${r.cls ? ` ${r.cls}` : ''}"><td class="td stick">${r.label}</td>${actual.map(y => V(y, false)).join('')}${G('yoy')}${G('c3')}${G('c5')}${est.map(y => V(y, true)).join('')}${G('cE')}</tr>`;
  }).join('');
  return `<div class="cdsl-scroll"><table class="cdsl-wt"><thead>${thead}</thead><tbody>${body}</tbody></table></div>`;
}
function cdslWPlAnnualRows() {
  return CDSL_W_PL.map(l => l.group ? { group: l.group }
    : { label: l.t, strong: l.strong, memo: l.memo || !!l.ratio, noGrowth: !!l.ratio, cell: p => cdslWLineCell(l, p), fmt: v => cdslWFmt(l, v) });
}
// Quarterly columns: the last six reported quarters and every estimate quarter
function cdslWPlQuarters() {
  const act = CDSL_V_ALL_Q.filter(q => cdslVTag(47, q) === 'actual'), est = CDSL_V_ALL_Q.filter(q => cdslVTag(47, q) !== 'actual');
  return { act: act.slice(-6), est };
}
function cdslWPlQuarterTable() {
  const { act, est } = cdslWPlQuarters(), cols = act.concat(est), isE = q => est.includes(q);
  const thead = `<tr><th class="th l stick">₹ Cr</th>${cols.map(q => `<th class="th${isE(q) ? ' est' : ''}">${cdslVLabel(q)}${isE(q) ? 'E' : ''}</th>`).join('')}</tr>`;
  const body = CDSL_W_PL.map(l => {
    if (l.group) return `<tr class="grp-q"><td colspan="${cols.length + 1}" class="th l">${l.group}</td></tr>`;
    const memo = l.memo || !!l.ratio;
    let out = `<tr class="${memo ? 'memo' : ''}"><td class="td stick${l.strong ? ' b' : ''}">${l.t}</td>${cols.map(q => {
      const c = cdslWLineCell(l, q);
      return `<td class="td num${l.strong ? ' b' : ''}${isE(q) ? ' fc' : ''}">${cdslWNum(cdslWFmt(l, c.v), c.src)}</td>`;
    }).join('')}</tr>`;
    if (l.yoy) out += `<tr class="memo yoy"><td class="td stick">YoY</td>${cols.map(q => {
      const pq = cdslWQShift(q, -4), a = cdslWLineCell(l, q).v, b = cdslWLineCell(l, pq).v;
      const t = !cdslWOk(a) || !cdslWOk(b) ? '—' : b <= 0 ? 'n.m.' : cdslWSgn(a / b - 1);
      return `<td class="td num${isE(q) ? ' fc' : ''}">${cdslWNum(t, `${cdslVLabel(q)} ÷ ${cdslVLabel(pq)} − 1`)}</td>`;
    }).join('')}</tr>`;
    return out;
  }).join('');
  return `<div class="cdsl-scroll"><table class="cdsl-wt"><thead>${thead}</thead><tbody>${body}</tbody></table></div>`;
}
// Wealth black-and-red segment around an rxSeg (wired with rxOnSeg); sm = the band-period size
function cdslWSeg(group, options, active, aria, sm = false) { return `<div class="cdsl-wseg${sm ? ' sm' : ''}">${rxSeg(group, options, active, aria)}</div>`; }
// Scenario controls kept on these two tabs: cost mode, Inputs drawer, scenario state
function cdslWCtl(extra = '') {
  const S = CDSL_V;
  const mode = S.ok && S.v2ev ? `<span class="cdsl-wlbl">Cost mode</span><div class="cdsl-wseg2">${rxSeg('cdslCost', CDSL_V_COST_MODES, cdslVSwitch('costs_mode'), 'Cost mode')}</div>` : '';
  const btn = S.ok ? '<button type="button" class="cdsl-wbtn plain" data-cdsl="inputs">Inputs</button>' : '';
  return `<span class="cdsl-wctl">${mode}${btn}${extra}</span>`;
}
function cdslWAlerts() {
  const S = CDSL_V;
  return (S.ok ? '' : `<p class="cdsl-winfo warn"><b>Scenario unavailable: engine mirror differs.</b> ${escHtml(S.reason)}. The published figures are shown as they are.</p>`)
    + (S.scErr ? `<p class="cdsl-winfo warn">Scenario could not run: ${escHtml(S.scErr)}</p>` : '');
}
function cdslWScenarioNote() {
  const n = cdslVChanges().length;
  return n ? ` ${cdslWTag('Scenario', 'known')} the open scenario (${n} input${n === 1 ? '' : 's'} changed, saved in this browser until you change or reset them) replaces the estimates. <button type="button" class="cdsl-wlink" data-cdsl="reset">Reset to base</button>` : '';
}

// ── tab 6: Consolidated P&L ──────────────────────────────────────────────────
function cdslVBuildPl() {
  const S = CDSL_V, view = S.plView, L = S.baseRun.levers, q = view === 'q';
  const seg = cdslWSeg('cdslPlView', [['a', 'Annual'], ['q', 'Quarterly']], view, 'P&L periods');
  const csv = '<button type="button" class="cdsl-wbtn plain" data-cdsl="csv">Download CSV</button>';
  const intro = `<p class="cdsl-intro">Actuals: CDSL filed results (FY23 on; the published run from FY25) and the StockScans data vendor for FY19–FY22 totals.
    Estimates ${cdslWTag('Estimate', 'info')}: the published run of ${escHtml(rxDate(S.run.as_of))} (${escHtml(cdslVRunLabel())}); change the Nifty 500 view or cost growth with Inputs.${cdslWScenarioNote()}</p>`;
  const top = `<div class="cdsl-wrow">${seg}${intro}${cdslWCtl(csv)}</div>${cdslWAlerts()}`;
  const ver = `engine ${escHtml(S.run.engine_version)}`;
  const card = q
    ? cdslWSection('Consolidated P&L · quarterly', '₹ Cr · shaded columns are estimates', cdslWPlQuarterTable()
      + cdslWFoot(`${cdslWTag('Actual')} ${cdslVLabel(cdslWPlQuarters().act[0])}–${cdslVLabel(cdslWPlQuarters().act.slice(-1)[0])}: published run (CDSL filed results; 9_PL_Model rows, ${ver}). ${cdslWTag('Estimate', 'info')} the rest: the published run${S.sc ? ', replaced by the open scenario' : ''}. YoY rows: the quarter ÷ the same quarter a year earlier − 1 (Q1 FY23–Q4 FY24 from CDSL filings). Margins are display arithmetic on the lines shown. Hover any number for its source.`))
    : cdslWSection('Consolidated P&L', '₹ Cr · actuals from CDSL\'s filed results · estimates labelled', cdslWGrowthTable(cdslWPlAnnualRows())
      + cdslWFoot(`${cdslWTag('Actual')} FY21–FY22: StockScans data vendor, consolidated totals only (other income, total income, employee cost, PBT, tax, PAT, EPS; no line split); FY23–FY24: CDSL annual reports, Reg 33 results and investor decks (page in each source); FY25–FY26: the published run (CDSL filed results, 9_PL_Model rows, ${ver}). EPS before the 1:1 bonus (Aug 2024) is halved.
        ${cdslWTag('Estimate', 'info')} FY27E–FY30E: the published run (FY27E = reported Q1–Q2 + estimate Q3–Q4)${S.sc ? ', replaced by the open scenario' : ''}; tax ${cdslVPct(L.tax_rate, 1)} of PBT, ${fmtNum(L.shares_cr, 1)} Cr shares.
        Growth: YoY and 3- / 5-year CAGRs to FY26 (the 5-year CAGR runs from FY21), and the FY26–30E CAGR; blank when either end is missing or a loss, and for ratios. Margins are display arithmetic on the lines shown. Hover any number for its source.`));
  const ties = '<p class="cdsl-ties">Ties: AIC + transaction + IPO / CA + online data + other income = total income; employee + IT + SEBI / IPF + other admin = total expenses; total income − total expenses = PBT; PBT − tax = PAT; EPS = PAT ÷ shares (a FY EPS is the sum of its four quarters). The run\'s check rows against the deck (reported total income, expenses and PAT) are zero for every reported quarter.</p>';
  return `<div class="rx cdsl-w">${top}${card}${ties}</div>`;
}
function cdslVDrawPl() {}

// ── tab 7: Valuation ─────────────────────────────────────────────────────────
// Daily TTM P/E and Mcap / TTM total income from the engine's valuation.json (NSE CM bhavcopy close × shares in force ÷ TTM PAT or
// TTM total income). Bands: mean ± 1 and ± 2 sample SD (STDEV.S; cdslMBands in 35-cdsl-model.js) over the period picked, ending at
// the latest date. The target price weighs the two bands (TargetPrice.tsx). P/E: the band multiple × FY30E consolidated EPS, discounted
// to FY27 at 18% a year (AB, 11 Dec 2026); Mcap / Sales stays on the latest TTM total income.
const CDSL_V_WIN_MONTHS = { '3M': 3, '6M': 6, '1Y': 12, '2Y': 24, '3Y': 36 };
const CDSL_W_PERIODS = [['3M', '3M'], ['6M', '6M'], ['1Y', '1Y'], ['2Y', '2Y'], ['3Y', '3Y']];
function cdslVAddMonths(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
// Daily rows of the window and the bands of `field` ('pe' or 'mcap_sales'). win = a preset key, 'since_YYYY-MM-DD', or 'custom'
// (from, to as ISO dates; to defaults to the latest date). Returns { from, to, rows, band }; band null under two days.
function cdslVValWindow(daily, win, from, to, field = 'pe') {
  const xs = daily.filter(r => cdslWOk(r[field])), last = xs.length ? xs[xs.length - 1].date : '';
  let f = from, t = to || last;
  if (win !== 'custom') {
    t = last;
    const since = /^since_(\d{4}-\d{2}-\d{2})$/.exec(win);
    f = since ? since[1] : last ? cdslVAddMonths(last, -CDSL_V_WIN_MONTHS[win]) : '';
  }
  const rows = xs.filter(r => (!f || r.date >= f) && (!t || r.date <= t));
  return { from: f, to: t, rows, band: rows.length > 1 ? Object.assign(cdslMBands(rows.map(r => r[field])), { n: rows.length }) : null };
}
function cdslVValCurrent(field = 'pe') { const S = CDSL_V; return cdslVValWindow(S.val.daily, S.valWin, S.valFrom, S.valTo, field); }
function cdslWLast() { const d = CDSL_V.val.daily; return d[d.length - 1]; }

const CDSL_W_TW_STORE = 'cdsl-target-weights-v2', CDSL_W_SD_STORE = 'cdsl-sd-levels-v1';   // weights v2: P/E and Mcap / Sales only (AB, 6 Dec 2026)
const CDSL_W_CASES = [['bear', 'Bear'], ['base', 'Base'], ['bull', 'Bull']];

// BandChart port: ink series, blue mean, grey dashed ±1 / ±2 SD, legend at the bottom, tooltip with the day's inputs and the source
function cdslWBandChart(key, id, rows, field, band, label, fmt, details, src, extra = []) {
  const dates = rows.map(r => r.date), flat = v => dates.map(() => v);
  const line = (l, v, c, dash) => ({ type: 'line', label: l, data: flat(v), borderColor: c, borderWidth: 1.2, borderDash: dash, pointRadius: 0, pointHoverRadius: 0, fill: false });
  const ds = [{ type: 'line', label, data: rows.map(r => r[field]), borderColor: '#16181d', borderWidth: 1.6, pointRadius: 0, pointHoverRadius: 3, spanGaps: false, fill: false },
    line('Average', band.mean, '#2B5CC8', []), line('+1 SD', band.mean + band.sd, '#7a7d85', [5, 4]), line(`${CDSL_W_MINUS}1 SD`, band.mean - band.sd, '#7a7d85', [5, 4]),
    line('+2 SD', band.mean + 2 * band.sd, '#b8bbc2', [2, 3]), line(`${CDSL_W_MINUS}2 SD`, band.mean - 2 * band.sd, '#b8bbc2', [2, 3])].concat(extra);
  const ch = rxChart(key, id, 260, { type: 'line', data: { labels: dates.map(cdslWDShort), datasets: ds },
    options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: true, position: 'bottom', labels: { boxWidth: 12, font: { family: RX_FONT, size: 11 } } },
        tooltip: { filter: i => i.datasetIndex === 0 || (i.dataset.label === 'Bonus ex-date' && i.raw != null),
          callbacks: { title: items => items[0] ? dates[items[0].dataIndex] : '',
            label: i => i.datasetIndex === 0 ? `${label}: ${cdslWOk(i.raw) ? fmt(i.raw) : '—'}  (avg ${fmt(band.mean)}, SD ${fmt(band.sd)})` : 'Bonus ex-date (1:1 bonus)',
            footer: items => items[0] ? details(items[0].dataIndex).concat([src]) : [] } } },
      scales: { x: { grid: { display: false }, ticks: { autoSkip: true, autoSkipPadding: 12, maxTicksLimit: 8, maxRotation: 0 } }, y: { ticks: { callback: v => fmt(+v) } } } } });
  rxFixHeight(ch);
  return ch;
}
function cdslWLevels(b, fmt, w) {
  const lv = [[`${CDSL_W_MINUS}2 SD`, b.minus2, 2], [`${CDSL_W_MINUS}1 SD`, b.minus1, 1], ['Mean', b.mean, 0], ['+1 SD', b.plus1, 1], ['+2 SD', b.plus2, 2]];
  return `<dl class="cdsl-lv">${lv.map(([k, v, n]) => `<div><dt class="label-cond">${k}</dt><dd class="num${n === 0 ? ' b' : ''}">${cdslWNum(fmt(v), n === 0 ? `Average of ${b.n} daily values, ${cdslWDLong(w.rows[0].date)} – ${cdslWDLong(w.rows[w.rows.length - 1].date)}` : `Mean ${k[0]} ${n} × sample SD (n − 1) of the same days`)}</dd></div>`).join('')}</dl>`;
}
function cdslWNotes(html) { return `<details class="cdsl-notes"><summary class="label-cond"><span class="arr">▸</span> <span class="sh">Show notes</span><span class="hi">Hide notes</span></summary><p>${html}</p></details>`; }

// Target price (TargetPrice.tsx): methods P/E band and Mcap / Sales band only. Each case = (mean + k × SD) × denominator ÷ shares ÷ disc.
// P/E: denominator = FY30E EPS, shares 1, disc = 1.18^3 (FY30 back to FY27; AB, 11 Dec 2026). Mcap / Sales: TTM total income ÷ shares.
const CDSL_W_TP_DEF = { pe: 60, ps: 40 };
const CDSL_W_PE_FY = 'FY30', CDSL_W_PE_TO = 'FY27', CDSL_W_PE_RATE = 0.18;
const CDSL_W_PE_YRS = cdslVYearNum(CDSL_W_PE_FY) - cdslVYearNum(CDSL_W_PE_TO);
const CDSL_W_PE_STORE = 'cdsl-pe-disc-v1';   // the P/E discount rate, editable beside the target price (AB, 11 Dec 2026)
const CDSL_W_BASES = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2], CDSL_W_SPREADS = [0.5, 1, 1.5, 2];
// "Save as default" (AB, 17 Dec 2026): the settings everyone opens with are the ones saved on the page (sb_cdsl_val_defaults,
// read and written through /api/cdsl-defaults), else the standard 60 / 40, Mean ± 1 SD, 18 %, 3Y. Edits in this browser
// (localStorage) sit on top until they are saved or reset; Reset returns to the default.
const CDSL_W_LV_STD = { base: 0, spread: 1 };
function cdslWStd() { return { weights: Object.assign({}, CDSL_W_TP_DEF), sd: { pe: Object.assign({}, CDSL_W_LV_STD), ps: Object.assign({}, CDSL_W_LV_STD) }, disc: CDSL_W_PE_RATE, period: '3Y', saved_at: null }; }
function cdslWLvOk(o) { return !!o && CDSL_W_BASES.includes(+o.base) && CDSL_W_SPREADS.includes(+o.spread); }
// Pure: the API's saved row → { weights, sd, disc, period, saved_at }; null when absent or not readable (the standard applies)
function cdslWDefParse(o) {
  if (!o || typeof o !== 'object' || !o.weights || !o.sd_levels) return null;
  const w = o.weights, lv = o.sd_levels, disc = +o.pe_disc, num = v => typeof v === 'number' || (typeof v === 'string' && v !== '' && isFinite(+v));
  if (!num(w.pe) || !num(w.ps) || +w.pe < 0 || +w.ps < 0 || +w.pe + +w.ps <= 0 || !cdslWLvOk(lv.pe) || !cdslWLvOk(lv.ps)) return null;
  if (!num(o.pe_disc) || !(disc >= 0 && disc < 1) || !CDSL_W_PERIODS.some(([k]) => k === o.period)) return null;
  return { weights: { pe: +w.pe, ps: +w.ps }, sd: { pe: { base: +lv.pe.base, spread: +lv.pe.spread }, ps: { base: +lv.ps.base, spread: +lv.ps.spread } },
    disc, period: o.period, saved_at: o.saved_at || null };
}
function cdslWDef() { return (CDSL_V && CDSL_V.valDef) || cdslWStd(); }
function cdslWSameRate(a, b) { return Math.abs(a - b) < 1e-9; }
function cdslWRateTxt(r) { return cdslWPct(r, Number.isInteger(+(r * 100).toFixed(6)) ? 0 : 2); }
// The P/E discount rate a year: the one edited in this browser (0 to < 100%), else the default
function cdslWPeRate() { const s = cdslWStoreGet(CDSL_W_PE_STORE); return cdslWOk(s) && s >= 0 && s < 1 ? s : cdslWDef().disc; }
function cdslWKTxt(k) { return k === 0 ? 'Mean' : `${k > 0 ? '+' : CDSL_W_MINUS}${Math.abs(k)} SD`; }
function cdslWKs(lv) { return { bear: lv.base - lv.spread, base: lv.base, bull: lv.base + lv.spread }; }
function cdslWLvTxt(lv) { const k = cdslWKs(lv); return [k.bear, k.base, k.bull].map(cdslWKTxt).join(' / '); }
// Pure: ₹ / share of a band at k SDs; null when the multiple or shares are not positive
function cdslWBandValue(b, k) { const m = b.mean + k * b.sd; return m > 0 && b.shares > 0 && cdslWOk(b.denom) ? m * b.denom / b.shares / (b.disc || 1) : null; }
// Pure: Σ w v ÷ Σ w over methods with a weight > 0; null if any of those has no value
function cdslWWeighted(items) {
  const on = items.filter(i => i.w > 0), tw = on.reduce((a, i) => a + i.w, 0);
  if (!on.length || tw <= 0 || on.some(i => !cdslWOk(i.v))) return null;
  return on.reduce((a, i) => a + i.w * i.v, 0) / tw;
}
function cdslWWeights() {
  const s = cdslWStoreGet(CDSL_W_TW_STORE), out = Object.assign({}, cdslWDef().weights);
  if (s && typeof s === 'object') Object.keys(out).forEach(k => { if (cdslWOk(s[k]) && s[k] >= 0) out[k] = s[k]; });
  return out;
}
function cdslWSdLevels() {
  const s = cdslWStoreGet(CDSL_W_SD_STORE) || {}, d = cdslWDef().sd, ok = o => o && CDSL_W_BASES.includes(o.base) && CDSL_W_SPREADS.includes(o.spread);
  return { pe: ok(s.pe) ? s.pe : Object.assign({}, d.pe), ps: ok(s.ps) ? s.ps : Object.assign({}, d.ps) };
}
function cdslWTargetPrice(pe, ps) {
  const S = CDSL_V, last = cdslWLast(), price = last.close, w = cdslWWeights(), lv = cdslWSdLevels(), per = S.valWin;
  const band = (wb, denom, shares = last.shares_cr, disc = 1) => wb.band ? { mean: wb.band.mean, sd: wb.band.sd, denom, shares, disc } : null;
  const rate = cdslWPeRate(), eps = cdslWCell(50, CDSL_W_PE_FY), disc = Math.pow(1 + rate, CDSL_W_PE_YRS), dTxt = `${cdslWRateTxt(rate)} a year for ${CDSL_W_PE_YRS} years (${CDSL_W_PE_FY}E → ${CDSL_W_PE_TO}), ÷ ${disc.toFixed(4)}`;
  const methods = [
    { key: 'pe', label: 'P/E', b: band(pe, eps.v, 1, disc), per: 'share', what: `${CDSL_W_PE_FY}E consolidated EPS ₹${cdslWCr(eps.v, 2)} (${eps.src})`, tail: ` discounted at ${dTxt}` },
    { key: 'ps', label: 'Mcap / Sales', b: band(ps, last.ttm_sales_cr), what: `Latest TTM total income ₹${cdslWCr(last.ttm_sales_cr, 0)} Cr (same four quarters) — the Mcap / TTM total income chart` },
  ];
  const rows = methods.map(m => {
    if (!m.b) return { key: m.key, label: m.label, sub: '—', note: `${m.label}: fewer than two days in the ${per} window`, values: null };
    const k = cdslWKs(lv[m.key]), ms = ['bear', 'base', 'bull'].map(c => m.b.mean + k[c] * m.b.sd);
    return { key: m.key, label: m.label, sub: `${cdslWLvTxt(lv[m.key])} · ${ms.map(v => v.toFixed(v >= 10 ? 1 : 2)).join(' / ')}x${m.key === 'pe' ? ` × ${CDSL_W_PE_FY}E EPS ÷ ${disc.toFixed(3)}` : ''}`,
      note: `${m.what} × ${ms.map(v => cdslWX(v, 2)).join(' / ')} (${cdslWLvTxt(lv[m.key])} of the ${per} band: mean ${cdslWX(m.b.mean, 2)}, SD ${cdslWX(m.b.sd, 2)})${m.per === 'share' ? '' : ` ÷ ${m.b.shares.toFixed(2)} Cr shares in force`}${m.tail || ''}`,
      values: { bear: cdslWBandValue(m.b, k.bear), base: cdslWBandValue(m.b, k.base), bull: cdslWBandValue(m.b, k.bull) } };
  });
  const avg = {};
  ['bear', 'base', 'bull'].forEach(c => { avg[c] = cdslWWeighted(rows.map(r => ({ w: w[r.key], v: r.values ? r.values[c] : null }))); });
  const total = rows.reduce((a, r) => a + w[r.key], 0);
  const vs = v => cdslWOk(v) && price ? v / price - 1 : null;
  const sgn = v => cdslWOk(v) ? `${v >= 0 ? '+' : CDSL_W_MINUS}${cdslWPct(Math.abs(v), 1)}` : '—';
  const cell = v => { const u = vs(v); return `<td class="td top"><div class="num b">${cdslWOk(v) ? cdslWCr(v, 0) : '—'}</div><div class="chip ${u === null ? 'none' : u >= 0 ? 'cell-fav' : 'cell-unfav'}" title="${cdslWOk(v) ? `₹${cdslWCr(v, 2)} ÷ CMP ₹${cdslWCr(price, 2)} − 1` : ''}">${sgn(u)}</div></td>`; };
  const I = t => `<span class="cdsl-i" tabindex="0" title="${escHtml(t)}" aria-label="${escHtml(t)}">i</span>`;
  const same = JSON.stringify(lv.pe) === JSON.stringify(lv.ps), k = same ? cdslWKs(lv.pe) : null;
  const left = `<div class="cdsl-scroll"><table class="cdsl-wt"><thead><tr><th class="th l">Method</th><th class="th c">Weight</th>
      ${CDSL_W_CASES.map(([c, l]) => `<th class="th"><div>${l}</div>${k ? `<div class="sdk">${cdslWKTxt(k[c])}</div>` : ''}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(r => `<tr><td class="td top wrap"><div class="b">${r.label}${I(r.note)}</div><div class="cdsl-small mut">${r.sub}</div></td>
      <td class="td c top"><span class="cdsl-in" style="width:64px"><input inputmode="decimal" data-cdsl-w="w:${r.key}" value="${w[r.key]}" aria-label="${r.label} weight, %"></span><span class="cdsl-small mut"> %</span></td>
      ${['bear', 'base', 'bull'].map(c => cell(r.values ? r.values[c] : null)).join('')}</tr>`).join('')}
    <tr class="tot"><td class="td top wrap"><div class="b">Weighted average${I('Σ weight × value ÷ Σ weight, per case; blank if a weighted method has no value.')}</div>
      <div class="cdsl-small mut">${rows.map(r => `${r.label} ${w[r.key]}%`).join(' · ')}${total !== 100 && total > 0 ? ` — weights sum to ${total}%, so each is ÷ ${total}` : ''}</div></td>
      <td class="td c top b ${total === 100 ? 'up' : 'dn'}">${total}%</td>${['bear', 'base', 'bull'].map(c => cell(avg[c])).join('')}</tr></tbody></table></div>`;
  const sel = (key, kind, opts, val, txt) => `<select class="cdsl-sel" data-cdsl-w="${kind}:${key}" aria-label="${key} ${kind === 'sdb' ? 'Base case, SD from the mean' : 'Bear and Bull, SD either side of Base'}">${opts.map(o => `<option value="${o}"${o === val ? ' selected' : ''}>${txt(o)}</option>`).join('')}</select>`;
  const def = cdslWDef(), saved = !!def.saved_at, dw = def.weights;
  const wEdited = Object.keys(dw).some(x => w[x] !== dw[x]), sdEdited = JSON.stringify(lv) !== JSON.stringify(def.sd), discEdited = !cdslWSameRate(rate, def.disc), perEdited = per !== def.period;
  const split = `${dw.pe} / ${dw.ps}`, dflt = saved ? 'the saved default' : 'the standard';
  const sv = S.valSave || {}, dirty = wEdited || sdEdited || discEdited || perEdited;
  const status = sv.state === 'saving' ? 'Saving…' : sv.state === 'ok' && !dirty ? sv.msg : sv.state === 'err' ? sv.msg
    : dirty ? `Changed: ${[wEdited && 'weights', sdEdited && 'SD levels', discEdited && 'discount rate', perEdited && 'period'].filter(Boolean).join(', ')}` : `These are ${dflt}`;
  const when = saved ? `Default saved ${escHtml(cdslWDLong(String(def.saved_at).slice(0, 10)))}: ${split} weights, P/E ${cdslWLvTxt(def.sd.pe)}, Mcap / Sales ${cdslWLvTxt(def.sd.ps)}, ${cdslWRateTxt(def.disc)} discount rate, ${def.period}.`
    : `No default saved yet: the standard ${Object.values(CDSL_W_TP_DEF).join(' / ')} weights, Mean ± 1 SD, ${cdslWRateTxt(CDSL_W_PE_RATE)} discount rate, 3Y.`;
  const right = `<div class="cdsl-set"><div class="th c">Settings</div><div class="cdsl-set-b">
    <div class="hd label-cond">SD levels · by method</div>
    <div class="sdgrid"><span class="cdsl-small mut">Method</span><span class="cdsl-small mut">Base${I('Where the Base case sits on the band: the mean, or a number of SDs from it.')}</span><span class="cdsl-small mut">Bear / Bull${I('How far Bear and Bull sit below and above Base, in SDs.')}</span>
      ${methods.map(m => `<span>${m.label}</span>${sel(m.key, 'sdb', CDSL_W_BASES, lv[m.key].base, cdslWKTxt)}${sel(m.key, 'sds', CDSL_W_SPREADS, lv[m.key].spread, x => `± ${x} SD`)}`).join('')}</div>
    ${sdEdited ? `<div class="rowb"><button type="button" class="cdsl-wbtn" data-cdsl="tp-sd-reset">Reset SD levels</button><span class="mut">edited in this browser only; resets to ${dflt}</span></div>` : ''}
    <div class="hd label-cond">Bands · period for the mean and SD</div>
    <div class="rowb"><span>Period${I('Sets the mean and SD of the P/E and Mcap / Sales bands, and so their Bear / Base / Bull. Same buttons as above the charts.')}</span><div class="cdsl-wseg2">${rxSeg('cdslValWin2', CDSL_W_PERIODS, per, 'Target price period')}</div></div>
    <div class="hd label-cond">P/E discounting</div>
    <div class="rowb"><span>Discount rate${I(`${CDSL_W_PE_FY}E EPS × P/E is discounted back to ${CDSL_W_PE_TO}: ÷ (1 + rate)^${CDSL_W_PE_YRS}. Default ${cdslWRateTxt(def.disc)}${saved ? ' (saved)' : ''}.`)}</span><span><span class="cdsl-in" style="width:64px"><input inputmode="decimal" data-cdsl-w="disc:pe" value="${+(rate * 100).toFixed(2)}" aria-label="P/E discount rate, % a year"></span><span class="cdsl-small mut"> % a year · ${CDSL_W_PE_FY}E → ${CDSL_W_PE_TO}, ${CDSL_W_PE_YRS} years</span></span></div>
    ${discEdited ? `<div class="rowb"><button type="button" class="cdsl-wbtn" data-cdsl="tp-disc-reset">Reset to ${cdslWRateTxt(def.disc)}</button><span class="mut">edited in this browser only</span></div>` : ''}
    <div class="hd label-cond">Weights</div>
    <div class="rowb"><button type="button" class="cdsl-wbtn" data-cdsl="tp-w-reset"${wEdited ? '' : ' disabled'}>Reset weights to ${split}</button><span class="mut">${wEdited ? 'edited in this browser only' : `${dflt} ${split}`}</span></div>
    <div class="hd label-cond">Default for everyone</div>
    <div class="rowb"><button type="button" class="cdsl-wbtn" data-cdsl="tp-save"${dirty && sv.state !== 'saving' ? '' : ' disabled'}>Save as default</button><span class="mut cdsl-save-st${sv.state === 'err' ? ' dn' : ''}" role="status">${escHtml(status)}</span></div>
    <p class="rowb mut">${when} Edits stay in this browser until you save them as the default; then everyone who opens the page starts from them, and Reset returns to them.</p></div></div>`;
  return `<div class="cdsl-tp"><div class="cdsl-bar"><span>Target price</span><span class="cdsl-bar-sub">₹ per share · vs CMP ₹${cdslWCr(price, 2)} (NSE close ${escHtml(cdslWDLong(last.date))})</span></div>
    <div class="cdsl-tp-g">${left}${right}</div>
    ${cdslWFoot(`${cdslWTag('Derived', 'accent')} ${cdslWTag('Not a recommendation')} P/E and Mcap / Sales use the SD levels set for each in Settings (shown under each method; ${saved ? 'the saved default' : 'standard Mean ± 1 SD'}) over the ${per} window. P/E: band multiple × ${CDSL_W_PE_FY}E consolidated EPS ₹${cdslWCr(eps.v, 2)}${CDSL_V.sc ? ' (open scenario)' : ''}, discounted to ${CDSL_W_PE_TO} at ${dTxt}. Mcap / Sales: band multiple × latest TTM total income ÷ shares (no forecast). Hover ⓘ for each method's arithmetic and sources. Upside is each value vs CMP ₹${cdslWCr(price, 2)}.`)}</div>`;
}
function cdslWQLabel(q) { return String(q).replace(/^(Q\d) FY 20(\d\d)$/, '$1 FY$2'); }
// 360 ONE-style Inputs table and the collapsed sources
function cdslWInputs() {
  const V = CDSL_V.val, last = cdslWLast(), qs = V.quarters || [], ttm = (last.ttm_quarters || []).map(q => qs.find(x => x.quarter === q)).filter(Boolean);
  const mcap = last.close * last.shares_cr, lastQ = cdslWQLabel((last.ttm_quarters || []).slice(-1)[0] || '');
  const parts = (f, srcF) => ttm.map((q, i) => `${i ? ' + ' : ''}${cdslWNum(cdslWCr(q[f], 0), q[srcF] || '')} <span class="cdsl-small">(${cdslWQLabel(q.quarter)})</span>`).join('');
  const row = (l, v, cls = '') => `<tr><td class="td wrap ${cls}">${l}</td><td class="td num ${cls}">${v}</td></tr>`;
  const sub = h => `<tr><td class="td wrap cdsl-small mut" colspan="2">= ${h}</td></tr>`;
  const sharesSrc = (V.notes || []).find(n => /^Shares:/.test(n)) || 'valuation.json shares in force';
  return `<div class="cdsl-inputs"><h3 class="label-cond mut">Inputs</h3><table class="cdsl-wt"><tbody>
    ${row(`TTM total income to ${lastQ} <span class="blk cdsl-small mut">AIC + transaction + IPO / CA + online data + other income</span>`, `<b>${cdslWNum(`₹${cdslWCr(last.ttm_sales_cr, 0)} Cr`, 'Sum of the last four reported quarters of total income, counted from each results date (valuation.json ttm_sales_cr)')}</b>`)}
    ${sub(parts('sales_cr', 'sales_source'))}
    ${row(`TTM PAT to ${lastQ} <span class="blk cdsl-small mut">consolidated, attributable to owners</span>`, `<b>${cdslWNum(`₹${cdslWCr(last.ttm_pat_cr, 0)} Cr`, `Sum of the last four reported quarters: ₹${cdslWCr(last.ttm_pat_cr, 2)} Cr (valuation.json ttm_pat_cr)`)}</b>`)}
    ${sub(parts('pat_cr', 'source'))}
    ${row('Shares in force', cdslWNum(`${cdslWCr(last.shares_cr, 2)} cr`, sharesSrc))}
    ${row('CMP', cdslWNum(`₹${cdslWCr(last.close, 2)}`, `NSE CM bhavcopy close, ${cdslWDLong(last.date)}`))}
    ${row('Market cap today', cdslWNum(`₹${cdslWCr(mcap, 0)} Cr`, `₹${cdslWCr(last.close, 2)} × ${cdslWCr(last.shares_cr, 2)} cr shares`))}
    ${row('Mcap / TTM total income today', cdslWNum(cdslWX(last.mcap_sales, 2), `₹${cdslWCr(mcap, 0)} Cr ÷ ₹${cdslWCr(last.ttm_sales_cr, 0)} Cr`))}
    ${row('P/E (TTM) today', cdslWNum(cdslWX(last.pe, 1), `₹${cdslWCr(mcap, 0)} Cr ÷ ₹${cdslWCr(last.ttm_pat_cr, 2)} Cr`))}
    </tbody></table></div>`;
}
function cdslWShareHistory(daily) {
  const out = [];
  daily.forEach(r => { if (!out.length || out[out.length - 1].shares !== r.shares_cr) out.push({ from: r.date, shares: r.shares_cr }); });
  return out;
}
function cdslWSources() {
  const V = CDSL_V.val, qs = V.quarters || [], last = cdslWLast(), ttm = new Set(last.ttm_quarters || []);
  const qrows = qs.map(q => `<tr class="${ttm.has(q.quarter) ? 'strong' : ''}"><td class="td">${escHtml(q.quarter)}</td><td class="td num">${cdslWNum(cdslWCr(q.pat_cr, 2), q.source || '')}</td>
    <td class="td num">${cdslWNum(cdslWCr(q.sales_cr, 0), q.sales_source || '')}</td><td class="td">${escHtml(rxDate(q.results_date))}</td></tr>`).join('');
  const sh = cdslWShareHistory(V.daily), ex = V.ex_dates || [];
  const srows = sh.map((s, i) => {
    const e = ex.find(x => x.ex_date === s.from);
    const what = i === 0 ? 'First day of the price series' : e ? `<span class="cdsl-n" tabindex="0" title="${escHtml(e.note || '')}">1:1 bonus ex-date${(/record date ([^(]+?)\s*\(/.exec(e.note || '') || [])[1] ? ` (record date ${escHtml(/record date ([^(]+?)\s*\(/.exec(e.note)[1])})` : ''}</span>` : 'Change in shares in force';
    return `<tr><td class="td">${escHtml(cdslWDShort(s.from))}</td><td class="td wrap">${what}</td><td class="td num">${cdslWNum(`${cdslWCr(s.shares, 2)} cr`, ((V.notes || []).find(n => /^Shares:/.test(n))) || '')}</td></tr>`;
  }).join('');
  return `<details class="cdsl-src"><summary class="label-cond mut">Sources · quarterly PAT, total income and share-count history</summary><div class="cdsl-src-g">
    <div class="cdsl-scroll"><table class="cdsl-wt"><thead><tr><th class="th l">Quarter</th><th class="th">PAT ₹ Cr</th><th class="th">Total income ₹ Cr</th><th class="th l">Results date</th></tr></thead><tbody>${qrows}</tbody></table>
      <p class="cdsl-small mut">Consolidated PAT attributable to owners and total income, from CDSL's filed results (hover a number for its page). Bold: the four quarters in the latest TTM; a quarter enters the TTM from its results date.</p></div>
    <div class="cdsl-scroll"><table class="cdsl-wt"><thead><tr><th class="th l">From</th><th class="th l">Event</th><th class="th">Shares</th></tr></thead><tbody>${srows}</tbody></table>
      <p class="cdsl-small mut">Closes are raw (not bonus-adjusted); each day uses the shares in force that day, so P/E and Mcap / Sales stay comparable across the bonus.</p></div></div></details>`;
}
// PAT check: the Workbook cost run vs the driver model v2, FY27E–FY30E
function cdslWPatCheck() {
  const S = CDSL_V, v2run = cdslVIsV2() ? cdslVEff() : S.pubV2 ? S.baseRun : null;
  if (!v2run || !S.v2ev) return '';
  const wb = cdslVWbRun(), fys = CDSL_W_EST_FY;
  const lines = [['Total expenses (excl. tax)', 40, 0, false], ['Profit before tax', 45, 0, true], ['Net profit (PAT)', 47, 0, true], ['EPS, ₹', 50, 2, true]];
  const d = (a, b, good) => {
    const v = cdslWOk(a) && cdslWOk(b) && a !== 0 ? b / a - 1 : null;
    const cls = v === null ? 'mut' : Math.abs(v) < 0.005 ? '' : (v > 0) === good ? 'cell-fav' : 'cell-unfav';
    return `<td class="td num ${cls}">${cdslWNum(cdslWSgn(v), 'v2 ÷ Workbook − 1')}</td>`;
  };
  const body = lines.map(([l, r, dp, good]) => `<tr class="${r === 47 ? 'strong' : ''}"><td class="td">${l}<span class="blk cdsl-small mut">9_PL_Model row ${r}</span></td>${fys.map(fy =>
    `<td class="td num">${cdslWNum(cdslWCr(wb.rows[r][fy], dp), `Workbook cost mode, ${fy}E (engine mirror)`)}</td><td class="td num">${cdslWNum(cdslWCr(v2run.rows[r][fy], dp), `Driver model v2, ${fy}E (${v2run === S.baseRun ? 'the published run' : 'the open scenario'})`)}</td>${d(wb.rows[r][fy], v2run.rows[r][fy], good)}`).join('')}</tr>`).join('');
  return cdslWSection('PAT check · Workbook vs driver model v2', '₹ Cr · is the PAT on this page the workbook\'s PAT?', `<div class="cdsl-scroll pad"><table class="cdsl-wt"><thead><tr><th class="th l">Line</th>${fys.map(fy => `<th class="th">${fy}E workbook</th><th class="th">${fy}E v2</th><th class="th">v2 vs workbook</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>
    <div class="cdsl-wnote">${cdslWTag('Estimate', 'info')}<span>They differ by design: the Workbook mode grows employee, IT and other admin on the same quarter last year and takes SEBI / IPF as a share of operating revenue; the driver model v2 (approved by AB on 4 Dec 2026, the published run) rebuilds the cost lines from the annual-report drivers. Revenue is the same in both. Green: v2 is more favourable (lower costs, higher profit).</span></div>`);
}
function cdslWPatGrowth() {
  const mk = (label, r, dp, strong) => ({ label, strong, cell: p => cdslWCell(r, p), fmt: v => cdslWCr(v, dp) });
  // EPS growth year on year: each year's EPS ÷ the year before − 1 (bonus-adjusted EPS on both sides)
  const yoy = r => ({ label: 'YoY', memo: true, noGrowth: true, cls: 'yoy', fmt: v => cdslWSgn(v), cell: p => {
    const pp = cdslWFyShift(p, -1), a = cdslWCell(r, p), b = cdslWCell(r, pp);
    const v = cdslWOk(a.v) && cdslWOk(b.v) && b.v > 0 ? a.v / b.v - 1 : null;
    return { v, est: a.est, src: v === null ? `EPS YoY ${p}: blank — ${pp} or ${p} is missing or not positive` : `EPS YoY ${p}: ${cdslWCr(a.v, 2)} ÷ ${cdslWCr(b.v, 2)} (${pp}) − 1` };
  } });
  return cdslWSection('PAT and EPS growth', '₹ Cr · EPS in ₹ · actuals from CDSL\'s filed results · estimates labelled', cdslWGrowthTable([mk('Profit before tax', 45, 0), mk('Net profit (PAT)', 47, 0, true), mk('EPS, ₹', 50, 2), yoy(50)], { first: 'Line' })
    + cdslWFoot(`${cdslWTag('Actual')} FY21–FY22: StockScans data vendor (consolidated); FY23–FY24: CDSL filings; FY25–FY26: the published run. EPS before the 1:1 bonus (Aug 2024) is halved. ${cdslWTag('Estimate', 'info')} FY27E–FY30E: the published run${CDSL_V.sc ? ', replaced by the open scenario' : ''}. EPS YoY: each year's EPS ÷ the year before − 1. CDSL reports one business, so there is no segment PAT. CAGRs blank when either end is missing or a loss; the 5-year CAGR runs from FY21.`));
}
function cdslVBuildVal() {
  const S = CDSL_V, V = S.val;
  const intro = (extra = '') => `<div class="cdsl-wrow sb"><p class="cdsl-intro">Trailing P/E and Mcap / TTM total income bands, and a target price weighted from both. The growth table and PAT check carry estimates: ${S.sc ? `${cdslWTag('Scenario', 'known')} the open scenario` : `${cdslWTag('Estimate', 'info')} the published run`} (change it with Inputs).${cdslWScenarioNote()}</p>
    <span class="cdsl-wctl">${extra}${cdslWCtl()}</span></div>${cdslWAlerts()}`;
  if (!V) {
    const nv = ((S.run.counts || {}).sb_cdsl_valuation) || 0;
    const empty = cdslWSection('P/E bands', '', `<p class="cdsl-winfo"><b>[SOURCE NEEDED: CDSL daily share price series] — P/E bands appear once the engine publishes valuation.json</b><br>${nv ? `The run reports ${nv} valuation rows, but no daily P/E series was served.` : 'The published run has no valuation rows (sb_cdsl_valuation is empty) and the dashboard holds no CDSL price series, so no P/E, band or implied price is shown.'}${S.run.valuation_note ? ` ${escHtml(S.run.valuation_note)}.` : ''}</p>`);
    return `<div class="rx cdsl-w">${intro()}${cdslWPatGrowth()}${empty}${cdslWPatCheck()}</div>`;
  }
  const pe = cdslVValCurrent('pe'), ps = cdslVValCurrent('mcap_sales'), last = cdslWLast();
  const ex = (V.ex_dates || []).map(x => `${cdslWDLong(x.ex_date)}`).join(', ');
  const chart = (title, id, w, fmt, notes) => `<div class="cdsl-band"><h3 class="label-cond mut">${title}</h3>${w.band ? `${rxCanvas(id)}${cdslWLevels(w.band, fmt, w)}${cdslWNotes(notes(w))}` : '<p class="cdsl-winfo">Fewer than two trading days in this window: pick a longer one.</p>'}</div>`;
  const win = w => `Window ${cdslWDLong(w.rows[0].date)} – ${cdslWDLong(w.rows[w.rows.length - 1].date)}, ${w.band.n} trading days (${S.valWin}, ending at the latest close).`;
  const z = (w, v) => cdslWOk(v) && w.band.sd ? `${(v - w.band.mean) / w.band.sd >= 0 ? '+' : CDSL_W_MINUS}${Math.abs((v - w.band.mean) / w.band.sd).toFixed(1)} SD from the mean` : '—';
  const bands = `<div class="cdsl-tags">${cdslWTag('Derived · cross-check', 'accent')} ${cdslWTag('Not a recommendation')} ${cdslWTag('Inputs: actuals', 'info')} <span class="mut">Band multiple × latest TTM PAT or total income ÷ shares in force. Hover any number for its source.</span></div>
    <div class="cdsl-wrow pad">${cdslWSeg('cdslValWin', CDSL_W_PERIODS, S.valWin, 'Chart period', true)}<span class="cdsl-small mut">Period for both charts — it sets each band's mean and SD, and the Bear / Base / Bull valuation below.</span></div>
    <div class="cdsl-bands">
    ${chart('Mcap / TTM total income (x)', 'cdsl-cv-val-ps', ps, v => cdslWX(v, 2), w => `Mean ${cdslWNum(cdslWX(w.band.mean, 2), `Average of ${w.band.n} daily values`)}, SD ${cdslWNum(cdslWX(w.band.sd, 2), 'Sample standard deviation (n − 1, Excel STDEV.S) of the same days')}; latest ${cdslWNum(cdslWX(last.mcap_sales, 2), `${cdslWDLong(last.date)}: close ₹${cdslWCr(last.close, 2)} × ${cdslWCr(last.shares_cr, 2)} cr shares ÷ TTM total income ₹${cdslWCr(last.ttm_sales_cr, 0)} Cr`)} (${z(w, last.mcap_sales)}). ${win(w)} Total income is consolidated total income incl. other (mostly treasury) income: Q1 FY23–Q4 FY24 as filed (investor decks), then the run's actual 9_PL_Model row 30; a quarter enters the TTM from its results date (no look-ahead). Closes: NSE CM bhavcopy, raw; shares in force each day (${cdslWShareHistory(V.daily).map((x, i) => `${cdslWCr(x.shares, 2)} cr from ${cdslWDLong(x.from)}`).join(', ')}; the change is the 1:1 bonus, ex-date ${escHtml(ex)}).`)}
    ${chart('Trailing P/E (x) — market cap ÷ TTM PAT attributable to owners', 'cdsl-cv-val-pe', pe, v => cdslWX(v, 1), w => `Mean ${cdslWNum(cdslWX(w.band.mean, 1), `Average of ${w.band.n} daily values`)}, SD ${cdslWNum(cdslWX(w.band.sd, 1), 'Sample standard deviation (n − 1) of the same days')}; latest ${cdslWNum(cdslWX(last.pe, 1), `${cdslWDLong(last.date)}: mcap ÷ TTM PAT ₹${cdslWCr(last.ttm_pat_cr, 2)} Cr`)} (${z(w, last.pe)}). ${win(w)} Same no-look-ahead rule. PAT is consolidated PAT attributable to owners from the Reg 33 results; it includes treasury income. The diamond marks the bonus ex-date (1:1, ${escHtml(ex)}): closes are raw, and P/E stays comparable across it because each day uses the shares in force that day. Cross-check against StockScans on 4 Dec 2026: P/E 59.35x (ours 59.4x); Price / Sales 23.9x on revenue from operations (ours 22.0x on total income, a wider denominator). StockScans history starts Apr 2025, so it is too short for a 3Y band.`)}
    </div>
    ${cdslWTargetPrice(pe, ps)}
    <div class="cdsl-inp-g">${cdslWInputs()}</div>${cdslWSources()}`;
  const card = cdslWSection('Mcap / TTM total income and P/E bands · CDSL consolidated', 'derived valuation cross-check — not a recommendation', bands);
  return `<div class="rx cdsl-w">${intro()}${cdslWPatGrowth()}${card}${cdslWPatCheck()}</div>`;
}
function cdslVDrawVal() {
  const S = CDSL_V;
  if (!S.val) return;
  const pe = cdslVValCurrent('pe'), ps = cdslVValCurrent('mcap_sales');
  const det = (rows, what, denomF, fmt) => i => { const r = rows[i]; return [`Close ₹${cdslWCr(r.close, 2)} × ${cdslWCr(r.shares_cr, 2)} cr shares = mcap ₹${cdslWCr(r.close * r.shares_cr, 0)} Cr`,
    `÷ ${what} ₹${cdslWCr(r[denomF], denomF === 'ttm_pat_cr' ? 2 : 0)} Cr (${(r.ttm_quarters || []).map(cdslWQLabel).join(', ')}) = ${fmt(r[what === 'TTM PAT' ? 'pe' : 'mcap_sales'])}`]; };
  const src = 'Close: NSE CM bhavcopy (raw) · shares in force · ';
  if (ps.band) cdslWBandChart('brk-cdsl-val-ps', 'cdsl-cv-val-ps', ps.rows, 'mcap_sales', ps.band, 'Mcap / TTM total income', v => cdslWX(v, 2), det(ps.rows, 'TTM total income', 'ttm_sales_cr', v => cdslWX(v, 2)), src + 'total income: CDSL filings / the run\'s row 30');
  if (pe.band) {
    const dates = pe.rows.map(r => r.date), ex = (S.val.ex_dates || []).filter(x => dates.includes(x.ex_date));
    const extra = ex.length ? [{ type: 'line', label: 'Bonus ex-date', data: dates.map(d => ex.some(x => x.ex_date === d) ? pe.rows[dates.indexOf(d)].pe : null), showLine: false, borderColor: '#e31b23', backgroundColor: '#e31b23', pointStyle: 'rectRot', pointRadius: 6, pointHoverRadius: 7 }] : [];
    cdslWBandChart('brk-cdsl-val-pe', 'cdsl-cv-val-pe', pe.rows, 'pe', pe.band, 'P/E (TTM)', v => cdslWX(v, 1), det(pe.rows, 'TTM PAT', 'ttm_pat_cr', v => cdslWX(v, 1)), src + 'PAT: CDSL Reg 33 results', extra);
  }
}
// Save as default: posts the settings in use (weights, SD levels, discount rate, period); on success they become the default
// for everyone and this browser's edits are cleared (they now equal the default)
async function cdslWSaveDefault() {
  const S = CDSL_V;
  if (!S || (S.valSave && S.valSave.state === 'saving')) return;
  const redraw = () => { cdslVRenderTab('val'); cdslVDraw('val'); };
  const body = { weights: cdslWWeights(), sd_levels: cdslWSdLevels(), pe_disc: cdslWPeRate(), period: S.valWin };
  S.valSave = { state: 'saving' }; redraw();
  try {
    const res = await fetch('/api/cdsl-defaults', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out || !out.ok) throw new Error((out && out.error) || `the server answered ${res.status}`);
    const def = cdslWDefParse(out.saved);
    if (!def) throw new Error('the saved values could not be read back');
    S.valDef = def;
    [CDSL_W_TW_STORE, CDSL_W_PE_STORE, CDSL_W_SD_STORE].forEach(k => cdslWStoreSet(k, null));
    S.valSave = { state: 'ok', msg: 'Saved: everyone now opens with these settings' };
  } catch (err) { S.valSave = { state: 'err', msg: `Not saved: ${err.message}` }; }
  redraw();
}
function cdslVWireVal(el) {
  const redraw = () => { cdslVRenderTab('val'); cdslVDraw('val'); };
  rxOnSeg(el, 'cdslValWin', v => { CDSL_V.valWin = v; redraw(); });
  rxOnSeg(el, 'cdslValWin2', v => { CDSL_V.valWin = v; redraw(); });
}
// Valuation inputs (delegated 'change' on the tab): target weights, SD levels and the P/E discount rate, in localStorage
function cdslWOnInput(el) {
  const k = el.dataset.cdslW;
  if (!k) return false;
  if (CDSL_V && CDSL_V.valSave && CDSL_V.valSave.state !== 'saving') CDSL_V.valSave = null;   // an edit clears the last Save's message
  if (k.startsWith('w:')) {
    const n = parseFloat(el.value), w = cdslWWeights();
    w[k.slice(2)] = isFinite(n) && n >= 0 ? n : 0;
    const dw = cdslWDef().weights;
    cdslWStoreSet(CDSL_W_TW_STORE, Object.keys(dw).every(x => w[x] === dw[x]) ? null : w);   // back at the default: no edit
  } else if (k === 'disc:pe') {
    const n = parseFloat(el.value);   // in %; blank or out of range returns to the standard rate
    cdslWStoreSet(CDSL_W_PE_STORE, isFinite(n) && n >= 0 && n < 100 && !cdslWSameRate(n / 100, cdslWDef().disc) ? n / 100 : null);
  } else if (k.startsWith('sdb:') || k.startsWith('sds:')) {
    const lv = cdslWSdLevels(), m = k.slice(4);
    lv[m] = Object.assign({}, lv[m], { [k.startsWith('sdb:') ? 'base' : 'spread']: parseFloat(el.value) });
    cdslWStoreSet(CDSL_W_SD_STORE, JSON.stringify(lv) === JSON.stringify(cdslWDef().sd) ? null : lv);
  } else return false;
  return true;
}

// ── tab 8: DCF ───────────────────────────────────────────────────────────────
// Two-stage earnings DCF per share (cdslMDcf in 35-cdsl-model.js) for Bear / Base / Bull (AB, 11 Dec 2026). Each case has its own
// EPS growth for years 1-5 and 6-10; terminal growth and the cost of capital are shared. Year 0 = FY27E consolidated EPS (the run or the
// open scenario), so the value is at FY27, like the P/E target on the Valuation tab. Out: value per share and the implied P/Es.
// Inputs stay in this browser (localStorage), like the Valuation tab's settings.
const CDSL_D_STORE = 'cdsl-dcf-v1';
const CDSL_D_FY0 = 'FY27';
const CDSL_D_DEF = { cases: { bear: { g1: 0.10, g2: 0.08 }, base: { g1: 0.15, g2: 0.12 }, bull: { g1: 0.20, g2: 0.15 } }, tg: 0.06, k: 0.12 };
function cdslDFy(t) { return 'FY' + (cdslVYearNum(CDSL_D_FY0) + t); }
// Saved inputs over the defaults; a saved value that is not a number in (-100%, 100%) falls back to the default
function cdslDInputs() {
  const s = cdslWStoreGet(CDSL_D_STORE) || {}, ok = v => cdslWOk(v) && v > -1 && v < 1, pick = (v, d) => ok(v) ? v : d, out = { cases: {} };
  CDSL_W_CASES.forEach(([c]) => { const sc = (s.cases || {})[c] || {}, d = CDSL_D_DEF.cases[c]; out.cases[c] = { g1: pick(sc.g1, d.g1), g2: pick(sc.g2, d.g2) }; });
  out.tg = pick(s.tg, CDSL_D_DEF.tg); out.k = pick(s.k, CDSL_D_DEF.k);
  return out;
}
function cdslDEdited() { return JSON.stringify(cdslDInputs()) !== JSON.stringify(CDSL_D_DEF); }
// data-cdsl-d = 'bear:g1' / 'base:g2' / 'tg' / 'k'; the field is in %. Returns true when it was a DCF input.
function cdslDOnInput(el) {
  const k = el.dataset && el.dataset.cdslD;
  if (!k) return false;
  const n = parseFloat(el.value), inp = cdslDInputs(), v = isFinite(n) && n > -100 && n < 100 ? n / 100 : null;
  const [a, b] = k.split(':');
  if (b) inp.cases[a][b] = v == null ? CDSL_D_DEF.cases[a][b] : v; else inp[a] = v == null ? CDSL_D_DEF[a] : v;
  cdslWStoreSet(CDSL_D_STORE, JSON.stringify(inp) === JSON.stringify(CDSL_D_DEF) ? null : inp);
  return true;
}
// The three cases on the inputs: { inp, eps0, eps1m (model FY28E EPS), ttmEps, price, cases: { bear: { g1, g2, r } } }
function cdslDRun() {
  const inp = cdslDInputs(), e0 = cdslWCell(50, CDSL_D_FY0), last = CDSL_V.val ? cdslWLast() : null;
  const cases = {};
  CDSL_W_CASES.forEach(([c]) => { const x = inp.cases[c]; cases[c] = Object.assign({}, x, { r: cdslMDcf(e0.v, x.g1, x.g2, inp.tg, inp.k) }); });
  return { inp, eps0: e0, price: last ? last.close : null, date: last ? last.date : null, ttmEps: last && last.shares_cr ? last.ttm_pat_cr / last.shares_cr : null, cases };
}
function cdslDPctIn(key, v, label) {
  return `<span class="cdsl-in" style="width:72px"><input inputmode="decimal" data-cdsl-d="${key}" value="${+(v * 100).toFixed(2)}" aria-label="${escHtml(label)}, %"></span><span class="cdsl-small mut"> %</span>`;
}
function cdslDTable(R) {
  const C = CDSL_W_CASES, inp = R.inp, eps0 = R.eps0.v, fy1 = cdslDFy(1), fy5 = cdslDFy(5), fy6 = cdslDFy(6), fy10 = cdslDFy(10);
  const ok = c => !!R.cases[c].r, bad = `cost of capital ${cdslWPct(inp.k, 1)} must exceed terminal growth ${cdslWPct(inp.tg, 1)}`;
  const cells = f => C.map(([c]) => `<td class="td num">${ok(c) ? f(R.cases[c].r, c) : cdslWNum('—', bad)}</td>`).join('');
  const row = (label, f, cls = '') => `<tr class="${cls}"><td class="td wrap">${label}</td>${cells(f)}</tr>`;
  const grp = t => `<tr class="grp"><td colspan="${C.length + 1}">${t}</td></tr>`;
  const shared = (label, key, sub) => `<tr><td class="td wrap">${label}<span class="blk cdsl-small mut">${sub}</span></td><td class="td c" colspan="${C.length}">${cdslDPctIn(key, inp[key], label)}</td></tr>`;
  const vsCmp = v => { const u = R.price ? v / R.price - 1 : null; return u == null ? '—' : `<span class="${u >= 0 ? 'up' : 'dn'}">${cdslWSgn(u)}</span>`; };
  const pe = (v, eps, what) => cdslWNum(cdslWX(v, 1), `₹${cdslWCr(v * eps, 0)} value ÷ ${what}`);
  const modelCagr = cdslWCagr(eps0, cdslWCell(50, 'FY30').v, cdslVYearNum('FY30') - cdslVYearNum(CDSL_D_FY0));
  return `<div class="cdsl-scroll pad"><table class="cdsl-wt"><thead><tr><th class="th l">₹ per share unless stated</th>${C.map(([, l]) => `<th class="th">${l}</th>`).join('')}</tr></thead><tbody>
    ${grp('Inputs · by case')}
    <tr><td class="td wrap">EPS growth, years 1–5<span class="blk cdsl-small mut">${fy1}E–${fy5}E, a year · the run's ${CDSL_D_FY0}E–FY30E EPS CAGR is ${cdslWNum(cdslWPct(modelCagr, 1), `(FY30E EPS ₹${cdslWCr(cdslWCell(50, 'FY30').v, 2)} ÷ ${CDSL_D_FY0}E EPS ₹${cdslWCr(eps0, 2)})^(1/3) − 1`)}</span></td>
      ${C.map(([c, l]) => `<td class="td num">${cdslDPctIn(`${c}:g1`, inp.cases[c].g1, `${l} EPS growth, years 1–5`)}</td>`).join('')}</tr>
    <tr><td class="td wrap">EPS growth, years 6–10<span class="blk cdsl-small mut">${fy6}E–${fy10}E, a year</span></td>
      ${C.map(([c, l]) => `<td class="td num">${cdslDPctIn(`${c}:g2`, inp.cases[c].g2, `${l} EPS growth, years 6–10`)}</td>`).join('')}</tr>
    ${grp('Inputs · same for all cases')}
    ${shared('Terminal growth', 'tg', `a year after ${fy10}E, for ever`)}
    ${shared('Cost of capital', 'k', `cost of equity, a year · discounts every year to ${CDSL_D_FY0}`)}
    ${grp(`Value at ${CDSL_D_FY0}`)}
    ${row(`${fy10}E EPS`, r => cdslWNum(cdslWCr(r.years[9].eps, 2), `₹${cdslWCr(eps0, 2)} × (1 + g₁)^5 × (1 + g₂)^5`))}
    ${row('PV of EPS, years 1–10', r => cdslWNum(cdslWCr(r.pvSum, 0), 'Σ EPSₜ ÷ (1 + k)^t, t = 1…10'))}
    ${row('PV of terminal value', r => cdslWNum(cdslWCr(r.pvTv, 0), `${fy10}E EPS × (1 + g) ÷ (k − g) = ₹${cdslWCr(r.tv, 0)}, ÷ (1 + k)^10`))}
    ${row('Terminal value, share of value', r => cdslWNum(cdslWPct(r.tvShare, 0), 'PV of terminal value ÷ value per share'))}
    ${row('Value per share', r => `<b>${cdslWNum(cdslWCr(r.value, 0), 'PV of years 1–10 + PV of terminal value')}</b>`, 'tot')}
    ${row(`vs CMP${R.price ? ` ₹${cdslWCr(R.price, 0)}` : ''}`, r => vsCmp(r.value))}
    ${grp('Implied P/E')}
    ${row(`On ${CDSL_D_FY0}E EPS ₹${cdslWCr(eps0, 2)}`, r => `<b>${pe(r.pe0, eps0, `${CDSL_D_FY0}E EPS ₹${cdslWCr(eps0, 2)}`)}</b>`, 'strong')}
    ${row(`On ${fy1}E EPS (the case's year 1)`, r => pe(r.pe1, r.years[0].eps, `${fy1}E EPS ₹${cdslWCr(r.years[0].eps, 2)} (${CDSL_D_FY0}E × (1 + g₁))`))}
    ${R.ttmEps ? row(`On TTM EPS ₹${cdslWCr(R.ttmEps, 2)}`, r => pe(r.value / R.ttmEps, R.ttmEps, `TTM EPS ₹${cdslWCr(R.ttmEps, 2)}`)) : ''}
    ${R.price ? `<tr><td class="td wrap mut">Market today, for reference<span class="blk cdsl-small">CMP ₹${cdslWCr(R.price, 0)} (NSE close ${escHtml(cdslWDLong(R.date))})</span></td><td class="td c mut" colspan="${C.length}">${cdslWNum(cdslWX(R.price / eps0, 1), `CMP ÷ ${CDSL_D_FY0}E EPS ₹${cdslWCr(eps0, 2)}`)} on ${CDSL_D_FY0}E · ${cdslWNum(cdslWX(R.price / R.ttmEps, 1), `CMP ÷ TTM EPS ₹${cdslWCr(R.ttmEps, 2)}`)} on TTM</td></tr>` : ''}
    </tbody></table></div>
    <div class="cdsl-wrow pad"><button type="button" class="cdsl-wbtn" data-cdsl="dcf-reset"${cdslDEdited() ? '' : ' disabled'}>Reset DCF inputs</button><span class="cdsl-small mut">${cdslDEdited() ? 'edited in this browser only' : `standard: Bear ${cdslWPct(CDSL_D_DEF.cases.bear.g1, 0)} / ${cdslWPct(CDSL_D_DEF.cases.bear.g2, 0)}, Base ${cdslWPct(CDSL_D_DEF.cases.base.g1, 0)} / ${cdslWPct(CDSL_D_DEF.cases.base.g2, 0)}, Bull ${cdslWPct(CDSL_D_DEF.cases.bull.g1, 0)} / ${cdslWPct(CDSL_D_DEF.cases.bull.g2, 0)}; terminal ${cdslWPct(CDSL_D_DEF.tg, 0)}, cost of capital ${cdslWPct(CDSL_D_DEF.k, 0)}`}</span></div>`;
}
// EPS path by case, oldest year left; the discount factor row under it
function cdslDPath(R) {
  const ts = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const head = ts.map(t => `<th class="th${t ? ' est' : ''}">${cdslDFy(t)}E</th>`).join('') + '<th class="th est">Terminal</th>';
  const body = CDSL_W_CASES.map(([c, l]) => { const r = R.cases[c].r; return `<tr><td class="td">${l}</td>${r ? ts.map(t => `<td class="td num">${cdslWCr(t ? r.years[t - 1].eps : R.eps0.v, 2)}</td>`).join('') + `<td class="td num">${cdslWNum(cdslWCr(r.tv, 0), 'Year-10 EPS × (1 + g) ÷ (k − g), undiscounted')}</td>` : `<td class="td mut" colspan="${ts.length + 1}">—</td>`}</tr>`; }).join('');
  const any = CDSL_W_CASES.map(([c]) => R.cases[c].r).find(Boolean);
  const df = any ? `<tr class="mut"><td class="td">Discount factor</td>${ts.map(t => `<td class="td num">${(t ? any.years[t - 1].df : 1).toFixed(3)}</td>`).join('')}<td class="td num">${any.years[9].df.toFixed(3)}</td></tr>` : '';
  return `<div class="cdsl-scroll pad"><table class="cdsl-wt"><thead><tr><th class="th l">EPS, ₹</th>${head}</tr></thead><tbody>${body}${df}</tbody></table></div>`;
}
function cdslVBuildDcf() {
  const S = CDSL_V, R = cdslDRun();
  const intro = `<div class="cdsl-wrow sb"><p class="cdsl-intro">Two-stage earnings DCF per share for Bear / Base / Bull: each case sets its own EPS growth for years 1–5 and 6–10; terminal growth and the cost of capital are the same for all three. Year 0 is ${CDSL_D_FY0}E EPS from ${S.sc ? `${cdslWTag('Scenario', 'known')} the open scenario` : `${cdslWTag('Estimate', 'info')} the published run`}.${cdslWScenarioNote()}</p>${cdslWCtl()}</div>${cdslWAlerts()}`;
  if (!cdslWOk(R.eps0.v) || R.eps0.v <= 0) return `<div class="rx cdsl-w">${intro}${cdslWSection('DCF', '', `<p class="cdsl-winfo">No positive ${CDSL_D_FY0}E EPS in the run, so no DCF is shown.</p>`)}</div>`;
  const card = cdslWSection('DCF · implied P/E by case', `₹ per share · value at ${CDSL_D_FY0}`, cdslDTable(R)
    + cdslWFoot(`${cdslWTag('Derived', 'accent')} ${cdslWTag('Not a recommendation')} Value = Σ EPSₜ ÷ (1 + k)^t for t = 1…10 (${cdslDFy(1)}E–${cdslDFy(10)}E) + ${cdslDFy(10)}E EPS × (1 + g) ÷ (k − g) ÷ (1 + k)^10, where EPS₀ = ${CDSL_D_FY0}E consolidated EPS ₹${cdslWCr(R.eps0.v, 2)} (${escHtml(R.eps0.src)}), years 1–5 grow at the case's g₁ and years 6–10 at g₂.
      Earnings stand in for free cash flow to equity: CDSL carries no debt and its capex is close to its depreciation, so this assumes growth needs no retained cash. Implied P/E = value ÷ EPS; on ${CDSL_D_FY0}E it depends only on the growth rates, terminal growth and cost of capital, not on the EPS level. TTM EPS = TTM PAT ÷ shares in force (valuation.json). Inputs stay in this browser.`));
  const path = cdslWSection('EPS path by case', '₹ · year 0 is the run, the rest the case\'s growth', cdslDPath(R));
  return `<div class="rx cdsl-w">${intro}${card}${path}</div>`;
}

// ── tab 9: High Beta Market Proxy ────────────────────────────────────────────
// CDSL against the Nifty 500 (AB, 11 Dec 2026): same-week co-movement at ~1.8× beta, and no lead or lag either way. A static study,
// not part of the model run: scripts/cdsl_high_beta.py writes dashboard/data/cdsl_high_beta.json from weekly closes
// (data/cdsl_high_beta_weekly.csv). Correlations are of log returns; lag k > 0 = the Nifty 500 leads CDSL by k periods.
function cdslHbLagLabel(k, unit) {
  if (!k) return `<b>Same ${unit}</b>`;
  const n = Math.abs(k), u = n === 1 ? unit : unit + 's';
  return k > 0 ? `Nifty 500 leads by ${n} ${u}` : `CDSL leads by ${n} ${u}`;
}
function cdslHbCell(r) {
  if (!r) return '<td class="td num mut">—</td>';
  const sig = Math.abs(r.corr) > r.band, src = `corr of ${r.n} pairs of log returns; noise band ±${r.band.toFixed(3)} (1.96 ÷ √${r.n})${sig ? ': significant' : ': inside the noise band'}`;
  return `<td class="td num${sig ? ' cell-fav' : ''}">${cdslWNum((r.corr >= 0 ? '+' : CDSL_W_MINUS) + Math.abs(r.corr).toFixed(2), src)}</td>`;
}
function cdslHbTable(H) {
  const wk = new Map(H.ccf_weekly.map(r => [r.lag, r])), mo = new Map(H.ccf_monthly.map(r => [r.lag, r]));
  const lags = [...wk.keys()].sort((a, b) => b - a), band = m => { const r = m.get(0); return r ? `±${r.band.toFixed(2)}` : ''; };
  const body = lags.map(k => `<tr class="${k ? '' : 'strong tot'}"><td class="td">${cdslHbLagLabel(k, 'week')}</td>${cdslHbCell(wk.get(k))}<td class="td">${mo.has(k) ? cdslHbLagLabel(k, 'month') : ''}</td>${cdslHbCell(mo.get(k))}</tr>`).join('');
  return `<div class="cdsl-scroll pad"><table class="cdsl-wt"><thead><tr><th class="th l">Weekly returns · lag</th><th class="th">Correlation <span class="sdk">band ${band(wk)}</span></th><th class="th l">Monthly returns · lag</th><th class="th">Correlation <span class="sdk">band ${band(mo)}</span></th></tr></thead><tbody>${body}</tbody></table></div>`;
}
function cdslHbKpis(H) {
  const s = H.stats, pc = v => `${Math.round(v * 100)}%`;
  const off = H.ccf_weekly.filter(r => r.lag).reduce((m, r) => Math.abs(r.corr) > Math.abs(m.corr) ? r : m, { corr: 0 });
  return rxKpis([
    rxKpi('Same-week correlation', s.corr_week.toFixed(2), `monthly ${s.corr_month.toFixed(2)} · 4-week ${s.corr_4w.toFixed(2)}`, { accent: true }),
    rxKpi('Beta to the Nifty 500', `${s.beta.toFixed(2)}×`, `weekly · R² ${s.r2.toFixed(2)}`),
    rxKpi('Volatility, a year', `${pc(s.vol_cdsl)} vs ${pc(s.vol_nifty)}`, 'CDSL vs Nifty 500, weekly'),
    rxKpi('Largest lagged correlation', (off.corr >= 0 ? '+' : CDSL_W_MINUS) + Math.abs(off.corr).toFixed(2), off.lag ? `${cdslHbLagLabel(off.lag, 'week')} · band ±${off.band.toFixed(2)}` : ''),
    rxKpi('Return over the period', `${pc(s.ret_cdsl)} vs ${pc(s.ret_nifty)}`, 'CDSL vs Nifty 500, price'),
  ], 'CDSL against the Nifty 500');
}
function cdslVBuildBeta() {
  const H = CDSL_V && CDSL_V.hb;
  if (!H || !Array.isArray(H.ret4w)) return '<div class="rx cdsl-w"><p class="cdsl-winfo warn">The study\'s data (data/cdsl_high_beta.json) did not load.</p></div>';
  const s = H.stats, span = `${cdslWDLong(H.first_week)} to ${cdslWDLong(H.last_week)}, ${H.weeks} weeks`;
  const intro = `<div class="cdsl-wrow sb"><p class="cdsl-intro">CDSL trades as a high-beta proxy for the market: it moves with the Nifty 500 in the same week at about ${s.beta.toFixed(1)}× the size, and neither leads the other. Unlike AIC, which follows the Nifty 500 with a lag, the share price prices the market in at once, so the lag helps forecast revenue, not the stock. ${cdslWTag('Static study')} Weekly closes, ${escHtml(span)}.</p></div>`;
  const chart = cdslWSection('Rolling 4-week return · CDSL vs Nifty 500 × beta', `Nifty 500 return scaled by ${s.beta.toFixed(2)} so both swing alike · correlation ${s.corr_4w.toFixed(2)}`,
    `<div class="cdsl-scroll pad">${rxCanvas('cdsl-cv-hb-4w')}${rxLegend([{ label: 'CDSL', color: RX.rev, kind: 'line' }, { label: `Nifty 500 × ${s.beta.toFixed(2)}`, color: RX.model, kind: 'line' }])}</div>`
    + cdslWFoot(`Each point: the return over the 4 weeks to that week (overlapping windows). The lines peak and trough in the same weeks; CDSL breaks away on its own news (Nov 2023 rerating, Aug 2024 F&O and IPO activity, Jun 2025). Hover a point for the unscaled Nifty 500 return.`));
  const table = cdslWSection('Lead / lag correlation of returns', 'highlighted: outside the 95% noise band', cdslHbTable(H)
    + cdslWFoot(`Correlation of CDSL's log return in period t with the Nifty 500's in t − k. "Nifty 500 leads" = the index's earlier return against CDSL's later one; "CDSL leads" the reverse. Noise band ±1.96 ÷ √n. Monthly closes: the last weekly close of each month. Only the same period is significant: one borderline lag in 16 is what chance gives. Source: ${escHtml(H.source)}; built ${escHtml(cdslWDLong(H.built))} by scripts/cdsl_high_beta.py.`));
  return `<div class="rx cdsl-w">${intro}${cdslHbKpis(H)}${chart}${table}</div>`;
}
function cdslVDrawBeta() {
  const H = CDSL_V && CDSL_V.hb;
  if (!H || !Array.isArray(H.ret4w)) return;
  const R = H.ret4w, pct = v => v == null ? null : +(v * 100).toFixed(2);
  rxChart('brk-cdsl-hb-4w', 'cdsl-cv-hb-4w', 320, { type: 'line', data: { labels: R.map(r => cdslWDShort(r.week)), datasets: [
    cdslVLine('CDSL', R.map(r => pct(r.cdsl)), RX.rev, { borderWidth: 1.5 }),
    cdslVLine(`Nifty 500 × ${H.stats.beta.toFixed(2)}`, R.map(r => pct(r.nifty_beta)), RX.model, { borderWidth: 1.5 })] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { callbacks: { title: it => `4 weeks to the week of ${cdslWDLong(R[it[0].dataIndex].week)}`,
        label: c => ` ${c.dataset.label}: ${c.parsed.y >= 0 ? '+' : ''}${c.parsed.y.toFixed(1)}%`,
        footer: it => `Nifty 500 unscaled: ${(R[it[0].dataIndex].nifty * 100).toFixed(1)}%` } } },
      scales: { x: { ticks: { maxTicksLimit: 12, autoSkip: true, maxRotation: 0 }, grid: { display: false } },
        y: { ticks: { callback: v => `${v}%` }, grid: { color: c => c.tick.value === 0 ? RX.axis : RX.grid } } } } });
}

// ── drawer ───────────────────────────────────────────────────────────────────
// Workbook cost levers that Driver model v2 replaces: hidden under v2, where they would change nothing (AB, 11 Dec 2026)
const CDSL_V_NOT_V2 = ['employee_growth.H2FY27', 'taper_employee_pp', 'sebi_ipf_ratio'];
function cdslVField(f) {
  return `<div class="rx-field cdsl-fld" data-cdsl-fld="${f.key}"${CDSL_V_NOT_V2.includes(f.key) ? ' data-cdsl-notv2' : f.group === 'v2' ? ' data-cdsl-v2fld' : ''}><label>${f.label}</label>
    <span class="cdsl-inwrap"><input class="rx-in rx-num-in" type="number" inputmode="decimal" step="${f.step}" data-cdsl-lever="${f.key}" aria-label="${escHtml(f.label)}"><span class="brk-val-unit">${f.unit}</span></span></div>`;
}
// The Inputs drawer holds only the Nifty 500 view and the cost growth rates to FY30 (AB, 11 Dec 2026); every other
// lever stays at the published run. Under v2, D1 replaces the workbook's employee growth and taper (and the reverse)
const CDSL_V_DRAWER_COSTS = ['v2_g_employee', 'employee_growth.H2FY27', 'taper_employee_pp', 'it_growth.H2FY27', 'taper_it_pp', 'admin_growth.H2FY27'];
const CDSL_V_DRAWER_BASE = ['nifty_view', ...new Set(CDSL_V_DRAWER_COSTS.map(k => k.split('.')[0]))];
function cdslVDrawerHtml() {
  const costs = CDSL_V_DRAWER_COSTS.map(k => cdslVField(CDSL_V_FIELDS.find(f => f.key === k))).join('');
  const nifty = CDSL_V_EST_Q.map(q => `<label class="cdsl-nq">${cdslVLabel(q).replace(' ', '&nbsp;')}<input class="rx-in rx-num-in" type="number" step="0.1" inputmode="decimal" data-cdsl-nifty="${q}" aria-label="Nifty 500 QoQ, ${cdslVLabel(q)}"></label>`).join('');
  return `<p class="rx-drawer-note">Change the Nifty 500 view or the cost growth, then press Apply at the end: the model re-runs in your browser, every tab shows the Scenario, and these inputs stay your default in this browser until you change them again or reset. Closing without Apply discards the changes. Nothing is saved to the server. All other inputs stay at the published run.</p>
    <div class="cdsl-dacts"><button type="button" class="rx-btn" data-cdsl="reset">Reset to base</button></div>
    <div class="rx-drawer-sec"><h3 class="cdsl-h3">Nifty 500 view</h3>
      <div class="rx-lbl">Nifty 500 QoQ per quarter, %</div><div class="cdsl-nifty">${nifty}</div>
      <div class="cdsl-presets">${CDSL_V_NIFTY_PRESETS.map(([k, l]) => `<button type="button" class="rx-btn" data-cdsl-preset="${k}">${l}</button>`).join('')}</div></div>
    <div class="rx-drawer-sec"><h3 class="cdsl-h3">Cost drivers: growth to FY30</h3>${costs}
      <p class="rx-drawer-note">Cost mode (top of the page) picks the employee input: Driver model v2 uses employee growth a year (D1); Workbook uses employee growth and its taper.</p>
      <p class="rx-drawer-note" data-cdsl-v2only>Driver model v2: other admin growth grows only the fixed overhead in other admin. The rest of that line (KYC, e-voting and e-CAS costs, SMS, e-sign, CSR, depreciation, bad debt) moves with the business, so other admin still rises with growth at 0%. In Workbook mode the whole line follows the growth input.</p></div>
    <div class="cdsl-apply"><span class="cdsl-apply-msg" data-cdsl-applymsg aria-live="polite"></span><button type="button" class="rx-btn cdsl-apply-btn" data-cdsl="apply">Apply</button></div>`;
}
function cdslVNiftyPreset(kind) {
  const def = CDSL_V.defLevers.nifty_view, out = {};
  CDSL_V_EST_Q.forEach((q, i) => { out[q] = kind === 'ab' ? def[q] : kind === 'flat' ? 0 : kind === 'up5' ? 0.05 : (i < 4 ? -0.03 : 0.03); });
  return out;
}
function cdslVSyncDrawer() {
  if (typeof rxDrawerOpen !== 'function' || !rxDrawerOpen()) return;
  const body = rxDrawerBody(), S = CDSL_V, eff = Object.assign({}, S.defLevers, S.scen.levers), act = document.activeElement;
  CDSL_V_BLOCK_LEVERS.forEach(k => { eff[k] = Object.assign({}, S.defLevers[k], S.scen.levers[k]); });
  body.querySelectorAll('[data-cdsl-lever]').forEach(el => {
    const f = CDSL_V_FIELDS.find(x => x.key === el.dataset.cdslLever);
    if (el !== act) el.value = (cdslVLeverVal(eff, f.key) * f.scale).toFixed(f.dp);
    el.closest('.cdsl-fld').classList.toggle('cdsl-changed', cdslVLeverSet(S.scen.levers, f.key));
  });
  const nv = eff.nifty_view, dv = S.defLevers.nifty_view;
  body.querySelectorAll('[data-cdsl-nifty]').forEach(el => {
    const q = el.dataset.cdslNifty;
    if (el !== act) el.value = (nv[q] * 100).toFixed(2);
    el.closest('.cdsl-nq').classList.toggle('cdsl-changed', !cdslVSame(nv[q], dv[q]));
  });
  const v2 = cdslVSwitch('costs_mode') === 'v2';
  body.querySelectorAll('[data-cdsl-notv2]').forEach(el => { el.hidden = v2; });
  body.querySelectorAll('[data-cdsl-v2fld], [data-cdsl-v2only]').forEach(el => { el.hidden = !v2; });
  const msg = body.querySelector('[data-cdsl-applymsg]'), pend = cdslVPending();
  if (msg) { msg.textContent = pend ? 'Changes not applied yet' : (S.justApplied ? 'Applied and saved as your default' : ''); msg.classList.toggle('pend', pend); }
}
function cdslVHas(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
// The drawer edits a draft of the scenario (CDSL_V.scen); CDSL_V.applied is the scenario the model last ran and saved
function cdslVCopy(o) { return JSON.parse(JSON.stringify(o)); }
function cdslVPending() { return !!CDSL_V.applied && JSON.stringify(CDSL_V.scen) !== JSON.stringify(CDSL_V.applied); }
// Read one drawer input into the draft (true if it held a number)
function cdslVReadInput(el) {
  const v = parseFloat(el.value);
  if (!isFinite(v)) return false;
  if (el.dataset.cdslLever) {
    const f = CDSL_V_FIELDS.find(x => x.key === el.dataset.cdslLever);   // the field shows the value rounded: as shown = unchanged
    if (v !== +(cdslVLeverVal(cdslVDraftEff(), f.key) * f.scale).toFixed(f.dp)) cdslVSetLever(f.key, v / f.scale);
  } else if (el.dataset.cdslNifty) {
    const cur = Object.assign({}, CDSL_V.scen.levers.nifty_view || CDSL_V.defLevers.nifty_view), q = el.dataset.cdslNifty;
    if (v !== +(cur[q] * 100).toFixed(2)) { cur[q] = v / 100; cdslVSetLever('nifty_view', cur); }
  }
  return true;
}
function cdslVDraftEff() {
  const S = CDSL_V, eff = Object.assign({}, S.defLevers, S.scen.levers);
  CDSL_V_BLOCK_LEVERS.forEach(k => { eff[k] = Object.assign({}, S.defLevers[k], S.scen.levers[k]); });
  return eff;
}
// Apply: take every input as shown (a field still being typed in included), re-run the model, save as the default
function cdslVApplyDrawer(body) {
  body.querySelectorAll('[data-cdsl-lever], [data-cdsl-nifty]').forEach(el => { if (!el.closest('[hidden]')) cdslVReadInput(el); });
  cdslVApply();
  CDSL_V.applied = cdslVCopy(CDSL_V.scen); CDSL_V.justApplied = true;
  cdslVSyncDrawer();
}
function cdslVOpenDrawer() {
  if (!CDSL_V.ok) return;
  CDSL_V.applied = cdslVCopy(CDSL_V.scen); CDSL_V.justApplied = false;
  const body = openRxDrawer({ title: 'Inputs · scenario', body: cdslVDrawerHtml(), onClose: () => {
    if (cdslVPending()) CDSL_V.scen = cdslVCopy(CDSL_V.applied);   // closed without Apply: the draft goes
    CDSL_V.applied = null;
  } });
  const draft = () => { CDSL_V.justApplied = false; cdslVSyncDrawer(); };
  body.addEventListener('change', e => {
    const el = e.target;
    if (!el.dataset.cdslLever && !el.dataset.cdslNifty) return;
    cdslVReadInput(el);
    draft();
  });
  body.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.cdsl === 'apply') cdslVApplyDrawer(body);
    else if (b.dataset.cdsl === 'reset') { cdslVReset(); CDSL_V.applied = cdslVCopy(CDSL_V.scen); CDSL_V.justApplied = false; cdslVSyncDrawer(); }
    else if (b.dataset.cdslPreset) { cdslVSetLever('nifty_view', cdslVNiftyPreset(b.dataset.cdslPreset)); draft(); }
  });
  cdslVSyncDrawer();
}

// ── render and shell ─────────────────────────────────────────────────────────
function cdslVSection(tab) { return brokerSection(CDSL_V_ID, tab); }
function cdslVWire(el) {
  if (!el || el.dataset.cdslWired) return;
  el.dataset.cdslWired = '1';
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-cdsl]');
    if (!b) return;
    if (b.dataset.cdsl === 'inputs') cdslVOpenDrawer();
    else if (b.dataset.cdsl === 'reset') cdslVReset();
    else if (b.dataset.cdsl === 'tracker') {
      if (cdslVTrkInTab()) { CDSL_V.txnView = 'daily'; cdslVRenderTab('txn'); cdslVDraw('txn'); } else switchExchange('broker:cdsl');
    }
    else if (b.dataset.cdsl === 'csv') cdslVDownloadPl();
    else if (b.dataset.cdsl === 'tp-w-reset') { cdslWStoreSet(CDSL_W_TW_STORE, null); cdslVRenderTab('val'); cdslVDraw('val'); }
    else if (b.dataset.cdsl === 'tp-disc-reset') { cdslWStoreSet(CDSL_W_PE_STORE, null); cdslVRenderTab('val'); cdslVDraw('val'); }
    else if (b.dataset.cdsl === 'tp-sd-reset') { cdslWStoreSet(CDSL_W_SD_STORE, null); cdslVRenderTab('val'); cdslVDraw('val'); }
    else if (b.dataset.cdsl === 'tp-save') cdslWSaveDefault();
    else if (b.dataset.cdsl === 'dcf-reset') { cdslWStoreSet(CDSL_D_STORE, null); cdslVRenderTab('dcf'); }
  });
  el.addEventListener('change', e => { if (cdslWOnInput(e.target)) { cdslVRenderTab('val'); cdslVDraw('val'); } else if (cdslDOnInput(e.target)) cdslVRenderTab('dcf'); });
  el.addEventListener('toggle', e => { const d = e.target; if (d.dataset && d.dataset.cdslDet) CDSL_V.open[d.dataset.cdslDet] = d.open; }, true);
}
// ── tab 10: Sell Side ────────────────────────────────────────────────────────
// CDSL sell-side reports on file (AB, 17 Dec 2026), in the wealth dashboard's Sell Side format: ratings and targets with upside,
// broker estimates beside our published run, revenue lines where the broker prints them, scenarios, and one card per report.
// A hand-kept static file (data/cdsl_sellside.json), typed as printed with the PDF page. Broker views only, never a source of
// record: nothing here feeds the model. INR mn → ₹ Cr (÷ 10) and upside are the only arithmetic.
const CDSL_SS_FY = ['FY27', 'FY28', 'FY29'];
const CDSL_SS_LINES = [   // our published line for each broker revenue line: rows of 9_PL_Model
  ['aic', 'Annual issuer charges', [23]], ['txn', 'Transaction charges', [24]], ['ipo_ca', 'IPO / corporate action', [25]], ['online_data', 'Online data (KYC)', [26]],
];
function cdslSsWhen(r) { return cdslWDLong(r.date); }
function cdslSsSrc(r, loc) { return `${r.broker}, ${cdslSsWhen(r)}: ${r.file}, ${loc}. Broker view, not a source of record.`; }
function cdslSsInr(v, dp = 0) { return `₹${cdslWCr(v, dp)}`; }
// each broker's latest report that carries a target (the street now)
function cdslSsLatest(R) {
  const m = {};
  R.filter(r => r.tp).forEach(r => { if (!m[r.broker] || m[r.broker].date < r.date) m[r.broker] = r; });
  return Object.values(m).sort((a, b) => b.date.localeCompare(a.date));
}
function cdslSsOurs(fy) {   // our published run, ₹ Cr / ₹ (base, never the scenario)
  const g = row => cdslVG('b', row, fy);
  const op = g(31), ex = g(29);
  return { revenue: op == null || ex == null ? null : op + ex, pat: g(47), eps: g(50), aic: g(23), txn: g(24), ipo_ca: g(25), online_data: g(26) };
}
function cdslSsPx() {
  const V = CDSL_V && CDSL_V.val;
  if (!V || !Array.isArray(V.daily) || !V.daily.length) return null;
  const l = V.daily[V.daily.length - 1];
  return cdslWOk(l.close) ? { close: l.close, date: l.date } : null;
}
// each broker's latest report with a target only: superseded reports are left out (AB, 17 Dec 2026)
function cdslSsTargets(latest, px) {
  const body = latest.map(r => {
    const up = (tp, p) => cdslWSgn(tp / p - 1);
    return `<tr><td class="td l">${escHtml(r.broker)}</td><td class="td l">${cdslSsWhen(r)}</td><td class="td l">${escHtml(r.rating)}</td>
      <td class="td num"><b>${cdslWNum(cdslSsInr(r.tp.v), cdslSsSrc(r, r.tp.loc))}</b></td>
      <td class="td num">${r.prevTp ? cdslWNum(cdslSsInr(r.prevTp.v), cdslSsSrc(r, r.prevTp.loc)) : '—'}</td>
      <td class="td num">${cdslWNum(cdslSsInr(r.price.v, r.price.v % 1 ? 2 : 0), `${cdslSsSrc(r, r.price.loc)} (${r.price.asOf})`)}</td>
      <td class="td num">${cdslWNum(up(r.tp.v, r.price.v), `${cdslSsInr(r.tp.v)} ÷ ${cdslSsInr(r.price.v, 2)} − 1`)}</td>
      <td class="td num">${px ? cdslWNum(up(r.tp.v, px.close), `${cdslSsInr(r.tp.v)} ÷ ${cdslSsInr(px.close, 2)} (close ${cdslWDLong(px.date)}) − 1`) : '—'}</td>
      <td class="td l">${cdslWNum(escHtml(r.multiple), cdslSsSrc(r, r.methodLoc))}</td></tr>`;
  }).join('');
  return `<div class="cdsl-scroll pad"><table class="cdsl-wt"><thead><tr><th class="th l">Broker</th><th class="th l">Date</th><th class="th l">Rating</th><th class="th">Target</th><th class="th">Previous</th><th class="th">Price used</th><th class="th">Upside then</th><th class="th">Upside today</th><th class="th l">Basis</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
// FY27-29 estimates, ₹ Cr (EPS ₹): each current broker, then ours and the street mean
function cdslSsEstimates(latest) {
  const fields = [['revenue', 'Revenue, ₹ Cr', true], ['pat', 'PAT, ₹ Cr', true], ['eps', 'EPS, ₹', false]];
  const head = `<tr><th class="th l stick">Broker</th>${fields.map(([, l]) => CDSL_SS_FY.map(fy => `<th class="th">${l.split(',')[0]} ${fy}E</th>`).join('')).join('')}</tr>`;
  const cell = (r, k, fy, mn) => { const c = r[k] && r[k][fy]; return c ? cdslWNum(mn ? cdslWCr(c.v / 10, 0) : cdslWCr(c.v, 1), cdslSsSrc(r, c.loc) + (mn ? ` As printed: INR ${cdslWCr(c.v, 0)} mn.` : '')) : '—'; };
  const rows = latest.map(r => `<tr><td class="td l stick">${escHtml(r.broker)}</td>${fields.map(([k, , mn]) => CDSL_SS_FY.map(fy => `<td class="td num">${cell(r, k, fy, mn)}</td>`).join('')).join('')}</tr>`).join('');
  const mean = (k, fy, mn) => { const v = latest.map(r => r[k] && r[k][fy] ? r[k][fy].v / (mn ? 10 : 1) : null).filter(cdslWOk); return v.length ? { v: v.reduce((a, b) => a + b, 0) / v.length, n: v.length } : null; };
  const street = `<tr class="strong"><td class="td l stick">Street mean</td>${fields.map(([k, , mn]) => CDSL_SS_FY.map(fy => { const m = mean(k, fy, mn); return `<td class="td num">${m ? cdslWNum(cdslWCr(m.v, mn ? 0 : 1), `mean of ${m.n} brokers' latest reports`) : '—'}</td>`; }).join('')).join('')}</tr>`;
  const ours = `<tr class="strong tot"><td class="td l stick">Ours (published run)</td>${fields.map(([k, , mn]) => CDSL_SS_FY.map(fy => { const v = cdslSsOurs(fy)[k]; return `<td class="td num">${cdslWOk(v) ? cdslWNum(cdslWCr(v, mn ? 0 : 1), k === 'revenue' ? `9_PL_Model ${fy}: operating revenue (r31) + other income ex-investment (r29), the brokers' net revenue` : `9_PL_Model ${fy}, r${k === 'pat' ? 47 : 50}`) : '—'}</td>`; }).join('')).join('')}</tr>`;
  return `<div class="cdsl-scroll pad"><table class="cdsl-wt"><thead>${head}</thead><tbody>${rows}${street}${ours}</tbody></table></div>`;
}
function cdslSsLines(R) {
  const seg = R.filter(r => r.segments && r.segments.aic);
  const latestSeg = Object.values(seg.reduce((m, r) => (!m[r.broker] || m[r.broker].date < r.date ? Object.assign(m, { [r.broker]: r }) : m), {}));
  if (!latestSeg.length) return '';
  const head = `<tr><th class="th l stick">Line</th><th class="th l">Who</th>${CDSL_SS_FY.map(fy => `<th class="th">${fy}E</th>`).join('')}</tr>`;
  const body = CDSL_SS_LINES.map(([k, label, rows]) => {
    const br = latestSeg.filter(r => r.segments[k]).map(r => `<tr><td class="td l stick">${label}</td><td class="td l">${escHtml(r.broker)}</td>${CDSL_SS_FY.map(fy => { const v = r.segments[k][fy]; return `<td class="td num">${cdslWOk(v) ? cdslWNum(cdslWCr(v / 10, 0), `${cdslSsSrc(r, r.segments.loc)} As printed: INR ${cdslWCr(v, 0)} mn.`) : '—'}</td>`; }).join('')}</tr>`).join('');
    const ours = `<tr class="strong"><td class="td l stick">${label}</td><td class="td l">Ours</td>${CDSL_SS_FY.map(fy => { const v = cdslVG('b', rows[0], fy); return `<td class="td num">${cdslWOk(v) ? cdslWNum(cdslWCr(v, 0), `9_PL_Model ${fy}, r${rows[0]}`) : '—'}</td>`; }).join('')}</tr>`;
    return br + ours;
  }).join('');
  return cdslWSection('Revenue lines against ours', '₹ Cr · only brokers that print the split', `<div class="cdsl-scroll pad"><table class="cdsl-wt"><thead>${head}</thead><tbody>${body}</tbody></table></div>`
    + cdslWFoot('JM Financial prints online data inside "Others", so it has no online data row. Lines as each broker labels them; JM\'s AIC includes nothing beyond the issuer charges line it prints.'));
}
function cdslSsCard(r) {
  const li = a => (a || []).map(x => `<li>${escHtml(x)}</li>`).join('');
  const sc = (r.scenarios || []).length ? `<div class="rx-table-cap">Scenarios</div><ul class="cdsl-ul">${r.scenarios.map(s => `<li><b>${escHtml(s.name)}</b> ${cdslWNum(cdslSsInr(s.tp.v), cdslSsSrc(r, s.tp.loc))}: ${escHtml(s.basis)}</li>`).join('')}</ul>` : '';
  const tp = r.tp ? ` · target ${cdslWNum(cdslSsInr(r.tp.v), cdslSsSrc(r, r.tp.loc))}` : '';
  return cdslWSection(`${escHtml(r.broker)} · ${escHtml(r.kind)} · ${cdslSsWhen(r)}`, `${escHtml(r.rating)}${tp}`,
    `<div class="cdsl-ss-card"><p class="cdsl-intro"><b>${escHtml(r.title)}</b></p>
      <p class="cdsl-intro">Valuation: ${cdslWNum(escHtml(r.method), cdslSsSrc(r, r.methodLoc))}</p>
      <ul class="cdsl-ul">${li(r.summary)}</ul>${sc}
      ${(r.risks || []).length ? `<div class="rx-table-cap">Risks the broker names</div><ul class="cdsl-ul">${li(r.risks)}</ul>` : ''}
      ${(r.notes || []).length ? `<div class="rx-table-cap">Notes</div><ul class="cdsl-ul">${li(r.notes)}</ul>` : ''}</div>`
    + cdslWFoot(`File: ${escHtml(r.file)} (not in the repo).`));
}
function cdslVBuildSs() {
  const D = CDSL_V && CDSL_V.ss;
  if (!D || !Array.isArray(D.reports)) return '<div class="rx cdsl-w"><p class="cdsl-winfo warn">The sell-side register (data/cdsl_sellside.json) did not load.</p></div>';
  const R = D.reports.slice().sort((a, b) => b.date.localeCompare(a.date)), latest = cdslSsLatest(R), px = cdslSsPx();
  const tps = latest.map(r => r.tp.v), mean = tps.reduce((a, b) => a + b, 0) / tps.length;
  const o28 = cdslSsOurs('FY28').eps, e28 = latest.map(r => r.eps && r.eps.FY28 ? r.eps.FY28.v : null).filter(cdslWOk);
  const intro = `<div class="cdsl-wrow sb"><p class="cdsl-intro"><b>Broker views, not facts.</b> CDSL sell-side reports on file, never a source of record: nothing here feeds the model. Figures as printed (INR mn shown as ₹ Cr); hover a figure for its report and page. Summaries are our paraphrase. ${cdslWTag('Hand-kept')}</p></div>`;
  const kpis = rxKpis([
    rxKpi('Street mean target', cdslSsInr(mean), `${latest.length} brokers · ${cdslSsInr(Math.min(...tps))} to ${cdslSsInr(Math.max(...tps))}`, { accent: true }),
    rxKpi('Upside to the mean', px ? cdslWSgn(mean / px.close - 1) : '—', px ? `close ${cdslSsInr(px.close, 2)}, ${cdslWDLong(px.date)}` : 'no price loaded'),
    rxKpi('Ratings', latest.map(r => escHtml(r.rating.split(' (')[0])).join(' · '), latest.map(r => escHtml(r.broker)).join(' · ')),
    rxKpi('FY28E EPS, ours vs street', `₹${cdslWCr(o28, 1)} vs ₹${e28.length ? cdslWCr(e28.reduce((a, b) => a + b, 0) / e28.length, 1) : '—'}`, e28.length ? `street ₹${cdslWCr(Math.min(...e28), 1)} to ₹${cdslWCr(Math.max(...e28), 1)}` : ''),
  ], 'CDSL sell side');
  const t = cdslWSection('Ratings and targets', px ? `upside today at ${cdslSsInr(px.close, 2)} (${cdslWDLong(px.date)})` : 'upside today: no price loaded', cdslSsTargets(latest, px)
    + cdslWFoot('Each broker\'s latest report with a target; earlier reports and those without a target (sector monitors) are in Reports below.'));
  const e = cdslWSection('Estimates against ours', 'FY27-29E · each broker\'s latest report', cdslSsEstimates(latest)
    + cdslWFoot('Ours is the published run, never a scenario. Our revenue is operating revenue plus other income excluding treasury income, the brokers\' "net revenue".'));
  const cards = cdslWSection('Reports', `${R.length} on file`, '') + R.map(cdslSsCard).join('');
  return `<div class="rx cdsl-w">${intro}${kpis}${t}${e}${cdslSsLines(R)}${cards}</div>`;
}

function cdslVRenderTab(tab) {
  const el = cdslVSection(tab);
  if (!el) return;
  const build = { aic: cdslVBuildAic, txn: cdslVBuildTxn, ipo: cdslVBuildIpo, cas: cdslVBuildCas, costs: cdslVBuildCosts, pl: cdslVBuildPl, val: cdslVBuildVal, dcf: cdslVBuildDcf, beta: cdslVBuildBeta, ss: cdslVBuildSs }[tab];
  el.innerHTML = build();
  cdslVWire(el);
  rxOnSeg(el, 'cdslCost', v => { cdslVSetSwitch('costs_mode', v); cdslVApply(); });
  if (tab === 'aic') rxOnSeg(el, 'cdslSrc', v => { cdslVSetSwitch('aic_source', v); cdslVApply(); });
  if (tab === 'val' && CDSL_V.val) cdslVWireVal(el);
  if (tab === 'aic') {
    const redraw = () => { cdslVRenderTab('aic'); cdslVDraw('aic'); };
    rxOnSeg(el, 'cdslRegWin', v => { CDSL_V.regWin = v; redraw(); });
    el.querySelectorAll('[data-cdsl-regline]').forEach(cb => { cb.onchange = () => { CDSL_V.regLines[cb.dataset.cdslRegline] = cb.checked; cdslVAicRegTime(); }; });
    el.querySelectorAll('[data-cdsl-reg]').forEach(sel => { sel.onchange = () => { CDSL_V[sel.dataset.cdslReg === 'from' ? 'regFrom' : 'regTo'] = sel.value; redraw(); }; });
  }
  if (tab === 'aic') rxOnSeg(el, 'cdslAicView', v => { CDSL_V.aicView = v; cdslVRenderTab('aic'); cdslVDraw('aic'); });
  if (tab === 'txn') rxOnSeg(el, 'cdslTxnView', v => { CDSL_V.txnView = v; cdslVRenderTab('txn'); cdslVDraw('txn'); });
  if (tab === 'pl') rxOnSeg(el, 'cdslPlView', v => { CDSL_V.plView = v; cdslVRenderTab('pl'); cdslVDraw('pl'); });
}
function cdslVDraw(tab) {
  try { ({ aic: cdslVDrawAic, txn: cdslVDrawTxn, ipo: cdslVDrawIpo, cas: cdslVDrawCas, costs: cdslVDrawCosts, pl: cdslVDrawPl, val: cdslVDrawVal, beta: cdslVDrawBeta }[tab] || (() => {}))(); } catch (err) { console.error(`CDSL model: ${tab} charts failed`, err); }
}
function cdslVRender() { CDSL_V_TABS.forEach(t => { cdslVRenderTab(t.id); cdslVDraw(t.id); }); }
function cdslVMeta() {
  const r = CDSL_V && CDSL_V.run;
  if (!r) return { quarter: '—', updated: 'no run yet' };
  const first = CDSL_V_EST_Q.find(q => cdslVTag(24, q) === 'estimate') || CDSL_V_EST_Q[0];
  return { quarter: cdslVLabel(first), updated: fmtLongDate(r.as_of), updatedTitle: `${cdslVRunLabel(r)}, engine ${r.engine_version}` };
}

registerBrokerView({
  id: CDSL_V_ID,
  label: 'CDSL model',
  tabs: CDSL_V_TABS,
  titles: { aic: 'CDSL model: annual issuer charges (AIC)', txn: 'CDSL model: transaction income', ipo: 'CDSL model: IPO and corporate action income', cas: 'CDSL model: CAS and other income', costs: 'CDSL model: cost drivers', pl: 'Consol P&L · CDSL', val: 'Valuation · CDSL', dcf: 'DCF · CDSL', beta: 'High Beta Market Proxy · CDSL', ss: 'Sell Side · CDSL' },
  load: owns => cdslVLoad(owns),
  build: cdslVRender,
  onShow: tab => cdslVDraw(tab),
  meta: cdslVMeta,
});
