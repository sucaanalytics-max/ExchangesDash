/**
 * The calculation behind /api/house-targets: the Valuation Model tab's "ADR
 * estimate" table's weighted average, worked out on the server by the page's own scripts.
 *
 * Nothing is copied: SCRIPTS are the files index.html loads, run in one Node vm context as
 * the browser runs them, and the figures come from the same functions the tab calls
 * (valuationWithShared → valuationInputsFor → valuationFitted → valuationModel). So a
 * change to the model changes both, and tests/test_house_targets_api.py checks it.
 *
 * The data files are the ones deployed with the page, read once per function instance: a
 * new deployment is a new instance. Only the saved inputs can change in between.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');           // dashboard/ (vercel.json includeFiles ships these files with the function)
const SCRIPTS = ['00-core', '01-data', '13-regression', '14-valuation', '18-valuation-save'];
const EXCHANGES = ['bse', 'mcx', 'nse'];
// Target year → the year after: the growth the house vF files use (Summary F12). The step
// up to the target year is the model's own two discounts, reversed.
const NEXT_YEAR_GROWTH_PCT = 18;

// The files' top-level code may touch the browser (none of it matters here): a no-op for all of it
function browserStub() {
  const stub = new Proxy(function () {}, {
    get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : stub),
    apply: () => stub, construct: () => stub, set: () => true,
  });
  return stub;
}

function loadModel(read) {
  const stub = browserStub();
  const ctx = { console, setTimeout: () => 0, setInterval: () => 0, clearTimeout() {}, clearInterval() {} };
  ['document', 'Chart', 'localStorage', 'sessionStorage', 'navigator', 'location', 'history', 'matchMedia',
    'getComputedStyle', 'fetch', 'addEventListener', 'requestAnimationFrame'].forEach(k => { ctx[k] = stub; });
  ctx.window = ctx.self = ctx;
  vm.createContext(ctx);
  SCRIPTS.forEach(f => new vm.Script(read(`js/${f}.js`), { filename: `${f}.js` }).runInContext(ctx));
  // const / let at the top of a script are visible to later scripts, not on the context object
  return new vm.Script(`({ valuationDefaultsFrom, valuationWithShared, valuationInputsFor, valuationContextFor,
    valuationFitted, valuationModel, SHARES_OUTSTANDING_CR })`).runInContext(ctx);
}

const readFile = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const isNum = x => typeof x === 'number' && isFinite(x);
const allNum = a => Array.isArray(a) && a.length === 3 && a.every(x => isNum(x) && x > 0);

/** One exchange's targets, or { reason } when any part of them is missing. */
function exchangeTargets(M, defaults, c0, ex) {
  if (!c0) return { reason: 'no daily rows' };
  const saved = defaults.saved[ex];
  if (saved.bad.length) return { reason: `saved inputs not usable: ${saved.bad.join(', ')}` };
  const { v } = M.valuationInputsFor(defaults, {}, ex, c0.lastDate);
  const c = M.valuationFitted(c0, v.from);
  const m = M.valuationModel(c, v, M.SHARES_OUTSTANDING_CR[ex].value);
  const today = m.est.avg && Array.from(m.est.avg);
  if (!allNum(today)) return { reason: 'no weighted average' };
  // The page still prints a figure here, under a warning: other income, margin and sessions are another year's
  if (m.path.fy !== defaults.fy) return { reason: `fixed inputs are for FY ${defaults.fy}, the model now runs to FY ${m.path.fy}` };
  if (m.est.dropped.length) return { reason: `no value for: ${m.est.dropped.join(', ')}` };
  const y1 = today.map(x => x * (1 + v.d2 / 100) * (1 + v.d1 / 100));
  const y2 = y1.map(x => x * (1 + NEXT_YEAR_GROWTH_PCT / 100));
  const pe = [v.pe0, v.pe1, v.pe2];
  if (!allNum(y1) || !allNum(y2) || !allNum(pe)) return { reason: 'a target is not a number' };
  return {
    today, y1, y2, pe,
    y1_fy: m.path.fy, y2_fy: m.path.fy + 1,
    discount_to_fy_end_pct: v.d1, discount_to_today_pct: v.d2, next_year_growth_pct: NEXT_YEAR_GROWTH_PCT,
    data_date: c0.lastDate, quarter: c0.qLabel,
    saved_at: saved.updated_at,
    // quarter / stale are null when the inputs do not say which quarter the estimate is for: unknown, not current
    estimate: { adr: v.adr, quarter: m.estIsDma ? null : v.adrQ || null, stale: m.estIsDma || v.adrQ ? m.estStale : null, is_45dma: m.estIsDma },
  };
}

/** read(path under dashboard/) → text; returns saved → { exchanges: { bse, mcx, nse }, unavailable: { bse: reason } } */
function makeTargets(read = readFile) {
  const M = loadModel(read), json = f => JSON.parse(read(`data/${f}.json`));
  const file = M.valuationDefaultsFrom(json('valuation_inputs'));
  if (!file) throw new Error('valuation_inputs.json: a value is missing or not a number');
  const contexts = Object.fromEntries(EXCHANGES.map(ex => [ex, M.valuationContextFor(json(`${ex}_dashboard_data`), json(`${ex}_share_analysis`), ex)]));
  return saved => {
    const defaults = M.valuationWithShared(file, { saved, can_save: false });
    const exchanges = {}, unavailable = {};
    EXCHANGES.forEach(ex => {
      const t = exchangeTargets(M, defaults, contexts[ex], ex);
      exchanges[ex] = t.reason ? null : t;
      if (t.reason) unavailable[ex] = t.reason;
    });
    return { exchanges, unavailable };
  };
}

module.exports = { makeTargets, loadModel, EXCHANGES, SCRIPTS, NEXT_YEAR_GROWTH_PCT };
