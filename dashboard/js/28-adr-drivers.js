// dashboard/js/28-adr-drivers.js — ADR drivers panel on the VIX tab (Exchanges mode): ADR, F&O contracts and India VIX.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// ADR DRIVERS — how much of a change in NSE's or BSE's average daily revenue
// (total_rev, standard rates) came from the number of F&O contracts traded and
// how much from India VIX, by complete Monday-keyed weeks (cpWeekStart).
// F&O revenue is contracts × revenue per contract, and revenue per contract
// (mostly option premium per contract) moves with VIX:
//   ln(F&O rev ÷ contracts)_w = a + β · ln(VIX_w)     (OLS on weeks since ADRD_FIT_FROM)
// A change in ADR between two periods splits exactly (log-mean / LMDI weights,
// L = (F&O₁ − F&O₀) ÷ ln(F&O₁ ÷ F&O₀)) into:
//   contracts = L · ln(C₁ ÷ C₀)
//   VIX       = L · β · ln(VIX₁ ÷ VIX₀)
//   other     = L · ln(RPC₁ ÷ RPC₀) − VIX   (per-contract change VIX does not explain:
//               product and moneyness mix, expiry timing, futures' share)
//   cash      = cash revenue₁ − cash revenue₀
// Contracts: NSE's index and stock options and futures (io / so / if / sf),
// BSE's one F&O count (total_contracts). VIX is NSE's daily_all[].vix, joined
// by date for BSE. Contracts respond to VIX too; that part stays in
// "contracts", so the VIX bar is VIX's effect through revenue per contract only.
// MCX is left out: India VIX is an equity-option measure and MCX's per-option
// contract counts are not reliable.
// ========================

// Exchanges in the panel; first date of the per-contract fit, the VIX panel's (VIX_FIT_FROM,
// 21-vix.js): before Feb 2025 the Nov 2024 lot-size changes break revenue per contract.
const ADRD_EXCHANGES = ['nse', 'bse'];
const ADRD_FIT_FROM = '2025-02-01';
// [key, label, weeks shown or null for every week since ADRD_FIT_FROM]
const ADRD_RANGES = [['3m', '3 M', 13], ['6m', '6 M', 26], ['1y', '1 Y', 52], ['fit', 'Since Feb 25', null]];
// [key, label, weeks in each of the two periods compared: the latest weeks against as many before]
const ADRD_COMPARE = [['w1', '1 wk', 1], ['w4', '4 wks', 4], ['w13', '13 wks', 13]];
// The panel's title; the ADR Drivers tab is another split
const ADRD_TITLE = 'What moved ADR: contracts or India VIX';
let ADRD = { ex: null, view: null, range: '1y', cmp: 'w4', rowsByEx: null };
let adrdBuildSeq = 0;

const adrdNum = x => typeof x === 'number' && isFinite(x);

// A daily row's F&O contracts (null when not published)
function adrdContracts(r, ex) {
  if (ex === 'nse') {
    const parts = ['io_contracts', 'so_contracts', 'if_contracts', 'sf_contracts'].map(k => r[k]);
    if (parts.every(adrdNum)) return parts.reduce((s, x) => s + x, 0);
  }
  return adrdNum(r.total_contracts) && r.total_contracts > 0 ? r.total_contracts : null;
}

// A daily row's options premium, ₹ Cr (null when not published)
function adrdPremium(r, ex) {
  if (ex === 'nse') return adrdNum(r.io_premium) && adrdNum(r.so_premium) ? r.io_premium + r.so_premium : null;
  return adrdNum(r.options_premium_turnover) ? r.options_premium_turnover : null;
}

// Revenue is as charged, so the options fee rate (options revenue ÷ premium) steps on a fee
// change's effective date (BSE 3,250 → 3,550 ₹/Cr per side on 1 Jan 2027). The rate of the
// first row with both figures is the reference; a row whose rate differs from it by more than
// rounding has its options revenue restated at the reference rate in foRef, so revenue per
// contract (and the VIX fit on it) is free of the fee change and the bridge's fees term
// takes it. Rows without premium count at their own revenue.
function adrdRefRate(days, ex) {
  for (const r of days) {
    const p = adrdPremium(r, ex);
    if (p > 0 && r.opt_rev > 0) return r.opt_rev / p;
  }
  return null;
}
function adrdFoAtRef(r, ex, fo, ref) {
  const p = adrdPremium(r, ex);
  if (!ref || !(p > 0) || !(r.opt_rev > 0) || Math.abs(r.opt_rev / p / ref - 1) < 1e-3) return fo;
  return fo - r.opt_rev + p * ref;
}

// Complete weeks, oldest first: { week (Monday), sessions, adr, fo, cash, c (contracts a
// session), vix, fee (F&O revenue as charged ÷ at the reference fee rate, 1 without a fee
// change), rpc (F&O revenue per contract at the reference fee rate, ₹ Cr) }, from one
// exchange's daily_all.
// A week counts only when every session in it has revenue and contracts and at least one
// has a VIX (vixMap: { date: vix }); it is complete once a later session exists or it
// has a Friday session (the latest, still trading week is left out).
function adrdWeeks(rows, ex, vixMap) {
  const days = (rows || []).filter(r => r && r.date && !r.modelled && adrdNum(r.total_rev))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const byWeek = new Map();
  days.forEach(r => {
    const k = cpWeekStart(r.date);
    if (!byWeek.has(k)) byWeek.set(k, []);
    byWeek.get(k).push(r);
  });
  const lastWeek = days.length ? cpWeekStart(days[days.length - 1].date) : null;
  const ref = adrdRefRate(days, ex);
  const out = [];
  byWeek.forEach((rs, week) => {
    const hasFri = rs.some(r => new Date(r.date + 'T00:00:00Z').getUTCDay() === 5);
    if (week === lastWeek && !hasFri) return;
    const cs = rs.map(r => adrdContracts(r, ex));
    if (cs.some(c => c == null)) return;
    const vs = rs.map(r => vixMap[r.date]).filter(v => v > 0);
    if (!vs.length) return;
    const n = rs.length;
    const rev = rs.reduce((s, r) => s + r.total_rev, 0);
    const cash = rs.reduce((s, r) => s + (adrdNum(r.cash_rev) ? r.cash_rev : 0), 0);
    const con = cs.reduce((s, c) => s + c, 0);
    const fo = rev - cash;
    if (!(fo > 0)) return;
    const foRef = rs.reduce((s, r) => s + adrdFoAtRef(r, ex, r.total_rev - (adrdNum(r.cash_rev) ? r.cash_rev : 0), ref), 0);
    out.push({ week, sessions: n, adr: rev / n, fo: fo / n, cash: cash / n, c: con / n,
      vix: vs.reduce((s, v) => s + v, 0) / vs.length, fee: fo / foRef, rpc: foRef / con,
      _sum: { rev, fo, foRef, cash, con, vix: vs.reduce((s, v) => s + v, 0), vixN: vs.length, n } });
  });
  return out;
}

// Session-weighted average of a run of weeks, in adrdWeeks' fields (null for none)
function adrdPeriod(weeks) {
  if (!weeks || !weeks.length) return null;
  const s = weeks.reduce((a, w) => {
    Object.keys(a).forEach(k => { a[k] += w._sum[k]; });
    return a;
  }, { rev: 0, fo: 0, foRef: 0, cash: 0, con: 0, vix: 0, vixN: 0, n: 0 });
  return { from: weeks[0].week, to: weeks[weeks.length - 1].week, weeks: weeks.length, sessions: s.n,
    adr: s.rev / s.n, fo: s.fo / s.n, cash: s.cash / s.n, c: s.con / s.n, vix: s.vix / s.vixN,
    fee: s.fo / s.foRef, rpc: s.foRef / s.con };
}

// OLS of ln(revenue per contract) on ln(VIX) over the weeks from `from`:
// { beta, alpha, r, n } or null with fewer than 8 weeks or no spread in VIX
function adrdFit(weeks, from = ADRD_FIT_FROM) {
  const pts = (weeks || []).filter(w => w.week >= cpWeekStart(from) && w.rpc > 0 && w.vix > 0)
    .map(w => [Math.log(w.vix), Math.log(w.rpc)]);
  const n = pts.length;
  if (n < 8) return null;
  const mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  pts.forEach(([x, y]) => { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; });
  if (!(sxx > 0) || !(syy > 0)) return null;
  const beta = sxy / sxx;
  return { beta, alpha: my - beta * mx, r: sxy / Math.sqrt(sxx * syy), n, from: pts.length ? cpWeekStart(from) : null };
}

// Logarithmic mean of two positive numbers (a when they are equal)
function adrdLogMean(a, b) {
  return Math.abs(a - b) < 1e-12 * Math.max(a, b) ? a : (b - a) / Math.log(b / a);
}

// ADR change from period p0 to p1 (adrdPeriod's) split into contracts, VIX (through
// revenue per contract, at per-contract elasticity beta), other per-contract change, the fee
// rate (fees = L · ln(fee₁ ÷ fee₀), zero without a fee change between them) and cash, in ₹ Cr a
// session; they add up to total = p1.adr − p0.adr. beta null: no VIX split (vix null, the whole
// per-contract change in other).
function adrdBridge(p0, p1, beta) {
  if (!p0 || !p1) return null;
  const L = adrdLogMean(p0.fo, p1.fo);
  const contracts = L * Math.log(p1.c / p0.c);
  const perContract = L * Math.log(p1.rpc / p0.rpc);
  const fees = L * Math.log((p1.fee || 1) / (p0.fee || 1));
  const vix = adrdNum(beta) ? L * beta * Math.log(p1.vix / p0.vix) : null;
  return { total: p1.adr - p0.adr, contracts, vix, other: perContract - (vix || 0), fees, cash: p1.cash - p0.cash,
    base: p0.adr, p0, p1 };
}

// The panel's figures for one exchange: { ex, weeks (all), fit, view (the range's weeks),
// bridge (the comparison), cmpN, rel (each view week against the view's average) }
function adrdModel(rowsByEx, ex, range, cmp) {
  const nse = rowsByEx && rowsByEx.nse;
  const vixMap = {};
  (nse || []).forEach(r => { if (r && r.vix > 0) vixMap[r.date] = r.vix; });
  const weeks = adrdWeeks(rowsByEx && rowsByEx[ex], ex, vixMap);
  const fit = adrdFit(weeks);
  const nW = (ADRD_RANGES.find(r => r[0] === range) || ADRD_RANGES[2])[2];
  const fitWeek = cpWeekStart(ADRD_FIT_FROM);
  const view = nW ? weeks.slice(-nW) : weeks.filter(w => w.week >= fitWeek);
  const k = (ADRD_COMPARE.find(c => c[0] === cmp) || ADRD_COMPARE[1])[2];
  const bridge = weeks.length >= 2 * k
    ? adrdBridge(adrdPeriod(weeks.slice(-2 * k, -k)), adrdPeriod(weeks.slice(-k)), fit && fit.beta) : null;
  const avg = adrdPeriod(view);
  const rel = view.map(w => ({ week: w.week, ...adrdBridge(avg, adrdPeriod([w]), fit && fit.beta) }));
  return { ex, weeks, fit, view, bridge, cmpN: k, rel, avg };
}

// ── Rendering ───────────────────────────────────────────────────────────────
// Told apart by colour-blind readers too (contracts was the model blue, next to VIX's purple);
// revenue per contract is a dashed grey line, so ADR's orange and it never rest on hue alone
function adrdColors() {
  const vix = (getComputedStyle(document.documentElement).getPropertyValue('--vix-accent') || '').trim() || '#6B4FBB';
  return { adr: RX.rev, c: '#1492A6', vix, rpc: RX.muted, other: RX.grey, fees: '#B8286B', cash: '#C9822B' };
}

// "4 weeks to 30 Nov" style label of a period
function adrdPeriodText(p) {
  const end = new Date(p.to + 'T00:00:00Z');
  end.setUTCDate(end.getUTCDate() + 4);
  const to = rxDate(end.toISOString().slice(0, 10));
  return p.weeks === 1 ? `week of ${rxDate(p.from)}` : `${p.weeks} weeks ${rxDate(p.from)} – ${to}`;
}

function adrdKpisHTML(m) {
  const b = m.bridge;
  if (!b) return `<div class="rx-empty"><b>Not enough complete weeks</b>for this comparison.</div>`;
  const cr = x => `${x >= 0 ? '+' : '−'}₹${fmtNum(Math.abs(x), 2)} Cr`;
  const pct = x => rxSignedPct(x / b.base, 1);
  const ch = (a, z, d = 1) => rxSignedPct(z / a - 1, d);
  const tile = (label, x, sub, accent = false) => rxKpi(label, x == null ? '—' : cr(x), x == null ? sub : `${pct(x)} of ADR · ${sub}`, { accent });
  const { p0, p1 } = b;
  return rxKpis([
    tile('ADR change', b.total, `₹${fmtNum(p0.adr, 1)} → ₹${fmtNum(p1.adr, 1)} Cr`, true),
    tile('From contracts traded', b.contracts, `contracts a day ${ch(p0.c, p1.c)} (${fmtNum(p0.c / CONTRACTS_PER_CRORE, 1)} → ${fmtNum(p1.c / CONTRACTS_PER_CRORE, 1)} cr)`),
    tile('From India VIX', b.vix, m.fit ? `VIX ${fmtNum(p0.vix, 1)} → ${fmtNum(p1.vix, 1)} (${ch(p0.vix, p1.vix)}) × per-contract elasticity ${fmtNum(m.fit.beta, 2)}` : 'no VIX fit'),
    tile('Other per-contract change', b.other, `revenue per contract ${ch(p0.rpc, p1.rpc)}, less VIX's part`),
    ...(Math.abs(b.fees) > 0.0005 ? [tile('Fee rate', b.fees, `F&amp;O revenue ${ch(p0.fee, p1.fee)} from a fee change (as charged)`)] : []),
    tile('Cash market', b.cash, `₹${fmtNum(p0.cash, 1)} → ₹${fmtNum(p1.cash, 1)} Cr`),
  ], 'ADR change by driver');
}

function adrdHowHTML(m) {
  const f = m.fit;
  return rxHow('How this is worked out', `<ul>
    <li><b>Weeks:</b> complete Monday-to-Friday weeks; each figure is the week's average per session (revenue as charged at standard rates, ${m.ex === 'nse' ? 'index and stock options and futures contracts' : 'BSE\'s F&amp;O contract count'}, India VIX's close). The week still trading is left out, and Muhurat and DR-test sessions are already out of the daily rows.</li>
    <li><b>Split:</b> F&amp;O revenue = contracts × revenue per contract. Revenue per contract moves with VIX (options cost more when volatility is high): ln(revenue per contract) on ln(VIX) over ${f ? `${f.n} weeks from ${rxDate(f.from)}` : 'the weeks since Feb 2025'} gives ${f ? `a per-contract elasticity of ${fmtNum(f.beta, 2)} (r ${fmtNum(f.r, 2)}; weekly, unlike the VIX panel’s daily β of revenue itself): 10 % more VIX, about ${fmtNum((Math.pow(1.1, f.beta) - 1) * 100, 1)} % more revenue per contract` : 'no usable fit'}. A change in ADR is then split exactly, with log-mean weights, into contracts, VIX (its fitted effect on revenue per contract), the rest of the per-contract change, and cash.</li>
    <li><b>Fee changes:</b> revenue is as charged, so the options fee rate steps on a change's effective date (BSE ₹3,250 → ₹3,550 per Cr of premium per side from 1 Jan 2027). Revenue per contract, and the VIX fit on it, are measured at the first session's options rate, so the step is not read as a VIX or per-contract move; a <b>fee rate</b> line takes it, shown when a comparison spans a change.</li>
    <li><b>Reading it:</b> contracts also rise with VIX; that part is counted under contracts, so the VIX bar is VIX's effect through the price of each contract only. "Other" collects what VIX does not explain: weeks with no expiry or two, the mix of index and stock options, how far out of the money contracts trade, and futures' share. Before Feb 2025 the November 2024 lot-size changes moved revenue per contract on their own, so the fit starts after them.</li>
    <li><b>Lower chart:</b> each week against the average week of the range shown, split the same way: bars above zero lifted that week's ADR above the range's average.</li>
  </ul>`);
}

function renderAdrDriversPanel(el) {
  const ex = ADRD.ex;
  const name = SHARE_EXCHANGE_NAMES[ex] || ex.toUpperCase();
  const m = adrdModel(ADRD.rowsByEx, ex, ADRD.range, ADRD.cmp);
  const title = ADRD_TITLE;
  const controls = rxSeg('adrdEx', ADRD_EXCHANGES.map(e => [e, SHARE_EXCHANGE_NAMES[e] || e.toUpperCase()]), ex, 'Exchange');
  if (m.view.length < 2) {
    el.innerHTML = rxPanel({ title, right: controls, body: `<div class="rx-empty"><b>Not enough weeks</b>${name} has too few complete weeks with contracts and VIX.</div>` });
    rxOnSeg(el, 'adrdEx', v => { ADRD.ex = v; vixRedraw(el, () => renderAdrDriversPanel(el)); });
    return;
  }
  const col = adrdColors();
  const hasFees = m.rel.some(r => Math.abs(r.fees || 0) > 0.0005);
  const b = m.bridge;
  el.innerHTML = rxPanel({
    title,
    meta: `${name}${b ? ` · ${adrdPeriodText(b.p1)} vs ${adrdPeriodText(b.p0)}` : ''}`,
    right: controls + ' ' + `<span class="rx-lbl">Compare</span> ` + rxSeg('adrdCmp', ADRD_COMPARE.map(([k, label]) => [k, label]), ADRD.cmp, 'Latest weeks against as many weeks before'),
    body: `<div class="rx-pb">${adrdKpisHTML(m)}
      <div class="vix-chart-bar"><h3 class="vix-h">Each driver by week, first week = 100</h3>${rxSeg('adrdRange', ADRD_RANGES.map(([k, label]) => [k, label]), ADRD.range, 'Weeks shown')}</div>
      ${rxLegend([
        { label: 'ADR', color: col.adr, kind: 'line' }, { label: 'F&amp;O contracts a day', color: col.c, kind: 'line' },
        { label: 'India VIX', color: col.vix, kind: 'line' }, { label: 'Revenue per contract', color: col.rpc, kind: 'dash' },
      ])}
      ${rxCanvas('adrdLines')}
      <h3 class="vix-h">What put each week above or below the average week (₹${fmtNum(m.avg.adr, 1)} Cr)</h3>
      ${rxLegend([
        { label: 'Contracts', color: col.c }, { label: 'India VIX', color: col.vix }, { label: 'Other per contract', color: col.other },
        ...(hasFees ? [{ label: 'Fee rate', color: col.fees }] : []),
        { label: 'Cash', color: col.cash }, { label: 'ADR vs average', color: RX.ink, kind: 'line' },
      ])}
      ${rxCanvas('adrdBars')}</div>`,
    foot: `₹ Cr a session at standard rates, weekly averages. The first chart sets the week of ${rxDate(m.view[0].week)} to 100; hover or tap for the levels.`,
    how: adrdHowHTML(m),
    attrs: 'id="adrDriversPanelInner"',
  });
  rxOnSeg(el, 'adrdEx', v => { ADRD.ex = v; vixRedraw(el, () => renderAdrDriversPanel(el)); });
  rxOnSeg(el, 'adrdCmp', v => { ADRD.cmp = v; vixRedraw(el, () => renderAdrDriversPanel(el)); });
  rxOnSeg(el, 'adrdRange', v => { ADRD.range = v; vixRedraw(el, () => renderAdrDriversPanel(el)); });

  const v = m.view, f0 = v[0];
  const labels = v.map(w => fmtChartDate(w.week));
  const idx = key => v.map(w => w[key] / f0[key] * 100);
  const title0 = items => `Week of ${rxDate(v[items[0].dataIndex].week)} · ${v[items[0].dataIndex].sessions} sessions`;
  const level = (key, i) => {
    const w = v[i];
    return key === 'adr' ? `₹${fmtNum(w.adr, 2)} Cr` : key === 'c' ? `${fmtNum(w.c / CONTRACTS_PER_CRORE, 2)} cr`
      : key === 'vix' ? fmtNum(w.vix, 2) : `₹${fmtNum(w.rpc * 1e7, 2)}`;
  };
  const line = (label, key, color, dash) => ({ label, key, data: idx(key), borderColor: color, borderWidth: key === 'adr' ? 2 : 1.6,
    borderDash: dash ? [5, 3] : undefined, pointRadius: 0, pointHoverRadius: 3, tension: 0 });
  rxChart('adrdLines', 'adrdLines', 260, {
    type: 'line',
    data: { labels, datasets: [line('ADR', 'adr', col.adr), line('F&O contracts a day', 'c', col.c), line('India VIX', 'vix', col.vix), line('Revenue per contract', 'rpc', col.rpc, true)] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { callbacks: {
        title: title0,
        label: ctx => ` ${ctx.dataset.label}: ${level(ctx.dataset.key, ctx.dataIndex)} (${fmtNum(ctx.raw, 0)})`,
      } } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0, autoSkip: true } },
        y: { ticks: { callback: x => fmtNum(x, 0) } } },
    },
  });

  const bar = (label, key, color) => ({ type: 'bar', label, key, data: m.rel.map(r => r[key] == null ? 0 : r[key]), backgroundColor: color, stack: 'd', order: 2 });
  rxChart('adrdBars', 'adrdBars', 220, {
    type: 'bar',
    data: { labels, datasets: [
      { type: 'line', label: 'ADR vs average', data: m.rel.map(r => r.total), borderColor: RX.ink, borderWidth: 1.5, pointRadius: 2, pointBackgroundColor: RX.ink, tension: 0, order: 1 },
      bar('Contracts', 'contracts', col.c), bar('India VIX', 'vix', col.vix), bar('Other per contract', 'other', col.other),
      ...(hasFees ? [bar('Fee rate', 'fees', col.fees)] : []), bar('Cash', 'cash', col.cash),
    ] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { callbacks: {
        title: title0,
        label: ctx => ` ${ctx.dataset.label}: ${ctx.raw >= 0 ? '+' : '−'}₹${fmtNum(Math.abs(ctx.raw), 2)} Cr`,
      } } },
      scales: { x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0, autoSkip: true } },
        y: { stacked: true, ticks: { callback: x => `${x < 0 ? '−' : ''}₹${fmtNum(Math.abs(x), 0)}` } } },
    },
  });
  rxFixHeight(charts.adrdLines);
  rxFixHeight(charts.adrdBars);
}

// Follow the view's exchange (NSE first on MCX or a combined view); a pick in the panel
// stays until the view changes, so a data refresh (same view) keeps it. Mutates state.
function adrdFollowView(state, view) {
  if (ADRD_EXCHANGES.includes(view) && state.view !== view) state.ex = view;
  state.view = view;
  if (!state.ex) state.ex = 'nse';
  return state;
}

async function buildAdrDriversPanel() {
  const el = document.getElementById('adrDriversPanel');
  if (!el || isViewKey(currentExchange)) return;
  const seq = ++adrdBuildSeq;
  // NSE and BSE figures only, so not on MCX's own view
  if (currentExchange === 'mcx') { el.innerHTML = ''; return; }
  const { rowsByEx, sigs } = await loadCrossExchangeRows(ADRD_EXCHANGES, () => {
    if (!el.firstChild) el.innerHTML = rxPanel({ title: ADRD_TITLE, body: '<div class="rx-empty"><b>Loading NSE and BSE data…</b></div>' });
  });
  if (seq !== adrdBuildSeq) return;   // a later build took over while loading
  registerCrossPanel('adrd', sigs, buildAdrDriversPanel, 'adrDriversPanel');
  if (!rowsByEx.nse) {
    el.innerHTML = rxPanel({ title: ADRD_TITLE, body: '<div class="rx-empty"><b>Couldn\'t load NSE data</b>Try again in a moment.</div>' });
    return;
  }
  ADRD.rowsByEx = rowsByEx;
  adrdFollowView(ADRD, currentExchange);
  renderAdrDriversPanel(el);
}
