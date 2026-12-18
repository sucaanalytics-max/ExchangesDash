// dashboard/js/29-adr-bridge.js — ADR Drivers tab (NSE and BSE views): what moved average daily
// revenue from one week, month or quarter to the next (or the same period a year earlier).
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// ADR DRIVERS TAB
// ========================
// Options revenue is exactly option contracts × premium per contract × the options rate
// (₹ / Cr of premium; as charged, so it changes on a fee change's effective date, BSE's
// 3,250 → 3,550 on 1 Jan 2027, and the fees driver below takes that part), so a session's revenue is
//   ADR = option contracts × premium per contract × rate + futures revenue + cash revenue
// and a change in ADR between two periods (session averages) splits with no residual
// (log-mean / LMDI weights on options revenue, L = (O₁ − O₀) ÷ ln(O₁ ÷ O₀)) into:
//   contracts    = L · ln(C₁ ÷ C₀)                  option contracts a session
//   fees         = L · ln(R₁ ÷ R₀)                  options fee rate (R = options revenue ÷ premium)
//   premium      = L · ln(P₁ ÷ P₀) = (O₁ − O₀) − contracts − fees   premium per option contract
//   futures      = F₁ − F₀,  cash = rest of ADR₁ − rest of ADR₀
// India VIX is shown beside the split (its average, period-end, high and low closes against
// premium per contract) and is not a driver: premium per contract moves more or less than VIX.
// NSE: index + stock options (io / so); BSE publishes one F&O contract count
// (total_contracts), its futures being negligible. VIX is NSE's daily_all[].vix, joined by
// date for BSE.

const ADRB_GRAINS = [['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter']];
const ADRB_COMPARE = [['prev', 'Period before'], ['yoy', 'Year earlier']];
// History shown: [key, label, periods or null for all]
const ADRB_HISTORY = [['12', 'Last 12', 12], ['24', 'Last 24', 24], ['all', 'All', null]];
// The drivers, in the order they are stacked and listed: [key, label]
const ADRB_DRIVERS = [['contracts', 'Option contracts'], ['premium', 'Premium per contract'], ['fees', 'Options fee rate'], ['fut', 'Futures'], ['cash', 'Cash market']];
let ADRB = { grain: 'month', cmp: 'prev', hist: '12', pick: null, ex: null, rowsByEx: null };
let adrbBuildSeq = 0;

const ADRB_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// A daily row's figures for the split, or null when one is missing: { rev, opt, fut, cash,
// oc (option contracts), prem (option premium, ₹ Cr) }. cash is the rest of total_rev, so
// opt + fut + cash = total_rev exactly.
function adrbDay(r, ex) {
  if (!r || !r.date || r.modelled || !adrdNum(r.total_rev) || !adrdNum(r.opt_rev)) return null;
  let oc, prem;
  if (ex === 'nse') {
    const k = ['io_contracts', 'so_contracts', 'io_premium', 'so_premium'];
    if (!k.every(x => adrdNum(r[x]))) return null;
    oc = r.io_contracts + r.so_contracts;
    prem = r.io_premium + r.so_premium;
  } else {
    oc = r.total_contracts;
    prem = r.options_premium_turnover;
  }
  if (!(oc > 0) || !(prem > 0) || !(r.opt_rev > 0)) return null;
  const fut = adrdNum(r.fut_rev) ? r.fut_rev : 0;
  return { date: r.date, rev: r.total_rev, opt: r.opt_rev, fut, cash: r.total_rev - r.opt_rev - fut, oc, prem };
}

// ISO date shifted by whole months (day kept; callers pass the 1st)
function adrbAddMonths(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

function adrbAddDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// The period a date falls in, keyed by its first day: the week's Monday, the month's 1st,
// or the Indian FY quarter's 1st (Apr / Jul / Oct / Jan)
function adrbKey(iso, grain) {
  if (grain === 'week') return cpWeekStart(iso);
  const y = iso.slice(0, 4), m = +iso.slice(5, 7);
  if (grain === 'month') return `${y}-${iso.slice(5, 7)}-01`;
  const q0 = [1, 4, 7, 10].filter(s => s <= m).pop();
  return `${y}-${String(q0).padStart(2, '0')}-01`;
}

// Last calendar day of the period starting on key
function adrbEnd(key, grain) {
  if (grain === 'week') return adrbAddDays(key, 6);
  return adrbAddDays(adrbAddMonths(key, grain === 'month' ? 1 : 3), -1);
}

// The period compared with: the one before, or the same one a year earlier
function adrbCompareKey(key, grain, cmp) {
  if (grain === 'week') return adrbAddDays(key, cmp === 'yoy' ? -364 : -7);
  return adrbAddMonths(key, cmp === 'yoy' ? -12 : grain === 'month' ? -1 : -3);
}

// "w/c 1 Dec 2026", "Nov 2026", "Q3 FY 2027"
function adrbLabel(key, grain) {
  if (grain === 'week') return `w/c ${rxDate(key)}`;
  const y = +key.slice(0, 4), m = +key.slice(5, 7);
  if (grain === 'month') return `${ADRB_MONTHS[m - 1]} ${y}`;
  return `Q${[0, 4, 4, 4, 1, 1, 1, 2, 2, 2, 3, 3, 3][m]} FY ${m >= 4 ? y + 1 : y}`;
}

// One exchange's periods, oldest first: { key, label, sessions, from, to, partial (the period
// is still trading: its last calendar day is after the data's last date), adr, opt, fut, cash
// (₹ Cr a session), oc (option contracts a session), ppc (premium per contract, ₹ Cr), vix
// (average close over its sessions, null when none has one), vixEnd / vixHi / vixLo (the last,
// highest and lowest of those closes), skipped (sessions left out for a missing figure) }.
// vixMap: { date: VIX close }.
function adrbPeriods(rows, ex, vixMap, grain) {
  const all = (rows || []).filter(r => r && r.date && !r.modelled && adrdNum(r.total_rev))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!all.length) return [];
  const last = all[all.length - 1].date;
  const by = new Map();
  all.forEach(r => {
    const k = adrbKey(r.date, grain);
    if (!by.has(k)) by.set(k, { days: [], skipped: 0 });
    const d = adrbDay(r, ex);
    if (d) by.get(k).days.push(d); else by.get(k).skipped++;
  });
  const out = [];
  [...by.keys()].sort().forEach(key => {
    const { days, skipped } = by.get(key);
    const n = days.length;
    if (!n) return;
    const sum = f => days.reduce((s, d) => s + d[f], 0);
    const vs = days.map(d => vixMap[d.date]).filter(v => v > 0);
    const oc = sum('oc');
    out.push({ key, label: adrbLabel(key, grain), sessions: n, from: days[0].date, to: days[n - 1].date,
      partial: adrbEnd(key, grain) > last, adr: sum('rev') / n, opt: sum('opt') / n, fut: sum('fut') / n,
      cash: sum('cash') / n, oc: oc / n, ppc: sum('prem') / oc,
      vix: vs.length ? vs.reduce((s, v) => s + v, 0) / vs.length : null, vixEnd: vs.length ? vs[vs.length - 1] : null,
      vixHi: vs.length ? Math.max(...vs) : null, vixLo: vs.length ? Math.min(...vs) : null, skipped });
  });
  return out;
}

// A period's options fee rate as charged, a two-sided fraction of premium: options revenue ÷
// premium (null without either). Constant unless a fee change falls between or inside the periods.
function adrbOptRate(p) {
  const prem = p.ppc * p.oc;
  return p.opt > 0 && prem > 0 ? p.opt / prem : null;
}

// ADR change from p0 to p1 (adrbPeriods' entries) by driver, ₹ Cr a session: option contracts,
// premium per contract, the options fee rate, futures and cash add up to total = p1.adr − p0.adr.
// fees = L · ln(rate₁ ÷ rate₀), the part of the options change from a fee change (BSE options
// 3,250 → 3,550 ₹/Cr per side from 1 Jan 2027; zero between periods at one rate); premium is the
// rest of the options change, L · ln(ppc₁ ÷ ppc₀).
function adrbBridge(p0, p1) {
  if (!p0 || !p1) return null;
  const L = adrdLogMean(p0.opt, p1.opt);
  const contracts = L * Math.log(p1.oc / p0.oc);
  const r0 = adrbOptRate(p0), r1 = adrbOptRate(p1);
  const fees = r0 && r1 && Math.abs(r1 / r0 - 1) > 1e-4 ? L * Math.log(r1 / r0) : 0;   // rounding moves R by ~1e-6
  return { total: p1.adr - p0.adr, contracts, fees, premium: (p1.opt - p0.opt) - contracts - fees,
    opt: p1.opt - p0.opt, fut: p1.fut - p0.fut, cash: p1.cash - p0.cash, rate0: r0, rate1: r1, p0, p1 };
}

// The tab's figures for one exchange: { ex, periods, rows (newest first: each period with a
// compared period, { p, p0, b }) }
function adrbModel(rowsByEx, ex, grain, cmp) {
  const vixMap = {};
  ((rowsByEx && rowsByEx.nse) || []).forEach(r => { if (r && r.vix > 0) vixMap[r.date] = r.vix; });
  const rows = rowsByEx && rowsByEx[ex];
  const periods = adrbPeriods(rows, ex, vixMap, grain);
  const byKey = new Map(periods.map(p => [p.key, p]));
  const out = [];
  periods.forEach(p => {
    const p0 = byKey.get(adrbCompareKey(p.key, grain, cmp));
    if (p0) out.push({ p, p0, b: adrbBridge(p0, p) });
  });
  return { ex, grain, cmp, periods, rows: out.reverse() };
}

// The row shown: the picked period if it is still there, else the latest
function adrbPicked(m, pick) {
  return m.rows.find(r => r.p.key === pick) || m.rows[0] || null;
}

// ── Rendering ───────────────────────────────────────────────────────────────
function adrbColors() {
  return { contracts: RX.model, premium: '#1F8A8A', fees: '#8E5BB5', fut: RX.grey, cash: RX.above, adr: RX.rev };
}

const adrbCr = (x, d = 2) => x == null || !isFinite(x) ? '—' : `${x >= 0 ? '+' : '−'}₹${fmtNum(Math.abs(x), d)} Cr`;
const adrbPeriodText = p => `${p.label}${p.partial ? ' to date' : ''}`;
// Whether the exchange has futures revenue worth a line (BSE's is nil)
const adrbHasFut = m => m.rows.some(r => Math.abs(r.p.fut) > 0.005 || Math.abs(r.p0.fut) > 0.005);
// Whether any compared pair spans a fee change (the fee-rate line is shown only then)
const adrbHasFees = m => m.rows.some(r => Math.abs(r.b.fees) > 0.0005);
// The drivers worth a line for this exchange and window
const adrbDrivers = m => ADRB_DRIVERS.filter(([k]) => (k !== 'fut' || adrbHasFut(m)) && (k !== 'fees' || adrbHasFees(m)));
// ₹/Cr per side from a two-sided fraction
const adrbRateCr = x => x == null ? '—' : `₹${fmtNum(x / 2 * 1e7, 0)}`;

function adrbKpisHTML(row, m) {
  const b = row.b;
  const pct = x => x == null ? '' : `${rxSignedPct(x / b.p0.adr, 1)} of ADR`;
  const tile = (label, x, sub, accent = false) => rxKpi(label, x == null ? '—' : adrbCr(x), [x == null ? '' : pct(x), sub].filter(Boolean).join(' · '), { accent });
  const ch = (a, z) => rxSignedPct(z / a - 1, 1);
  const tiles = [
    tile('ADR change', b.total, `₹${fmtNum(b.p0.adr, 1)} → ₹${fmtNum(b.p1.adr, 1)} Cr`, true),
    tile('Option contracts', b.contracts, `${ch(b.p0.oc, b.p1.oc)} a session`),
    tile('Premium per contract', b.premium, `${ch(b.p0.ppc, b.p1.ppc)}, ₹${fmtNum(b.p0.ppc * 1e7, 0)} → ₹${fmtNum(b.p1.ppc * 1e7, 0)}`),
  ];
  if (adrbHasFees(m)) tiles.push(tile('Options fee rate', b.fees, `${adrbRateCr(b.rate0)} → ${adrbRateCr(b.rate1)} per Cr per side`));
  if (adrbHasFut(m)) tiles.push(tile('Futures', b.fut, `₹${fmtNum(b.p0.fut, 1)} → ₹${fmtNum(b.p1.fut, 1)} Cr`));
  tiles.push(tile('Cash market', b.cash, `₹${fmtNum(b.p0.cash, 1)} → ₹${fmtNum(b.p1.cash, 1)} Cr`));
  return rxKpis(tiles, 'ADR change by driver');
}

// Driver table: each driver's level in both periods, its change and its effect on ADR
function adrbTableHTML(row, m) {
  const b = row.b, p0 = b.p0, p1 = b.p1;
  const share = x => x == null || Math.abs(b.total) < 0.05 ? '—' : `${x / b.total < 0 ? '−' : ''}${fmtNum(Math.abs(x / b.total) * 100, 0)} %`;
  const cls = x => x == null ? '' : x > 0.005 ? 'rx-up' : x < -0.005 ? 'rx-dn' : '';
  const ch = (a, z) => a > 0 && z > 0 ? rxSignedPct(z / a - 1, 1) : '—';
  const cr = x => `₹${fmtNum(x, 2)} Cr`;
  const line = (label, a, z, change, eff, { sub = false } = {}) =>
    `<tr${sub ? ' class="rx-sub"' : ''}><td class="rx-l">${label}</td><td>${a}</td><td>${z}</td><td>${change}</td>
      <td class="${cls(eff)}">${eff == null ? '—' : adrbCr(eff)}</td><td>${share(eff)}</td></tr>`;
  const conCr = x => `${fmtNum(x / CONTRACTS_PER_CRORE, 2)} cr`;
  const ppc = x => `₹${fmtNum(x * 1e7, 0)}`;
  const rows = [
    line('Option contracts a session', conCr(p0.oc), conCr(p1.oc), ch(p0.oc, p1.oc), b.contracts),
    line('Premium per contract', ppc(p0.ppc), ppc(p1.ppc), ch(p0.ppc, p1.ppc), b.premium),
    ...(adrbHasFees(m) ? [line('Options fee rate, ₹ / Cr per side', adrbRateCr(b.rate0), adrbRateCr(b.rate1),
      b.rate0 && b.rate1 ? rxSignedPct(b.rate1 / b.rate0 - 1, 1) : '—', b.fees)] : []),
    line('Options revenue a session', cr(p0.opt), cr(p1.opt), ch(p0.opt, p1.opt), b.opt, { sub: true }),
  ];
  if (adrbHasFut(m)) rows.push(line('Futures revenue a session', cr(p0.fut), cr(p1.fut), ch(p0.fut, p1.fut), b.fut));
  rows.push(line('Cash market revenue a session', cr(p0.cash), cr(p1.cash), ch(p0.cash, p1.cash), b.cash));
  rows.push(line('ADR', cr(p0.adr), cr(p1.adr), ch(p0.adr, p1.adr), b.total, { sub: true }));
  return `<div class="rx-scroll"><table class="rx-table">
    <thead><tr><th class="rx-l">Driver</th><th>${adrbPeriodText(p0)}</th><th>${adrbPeriodText(p1)}</th><th>Change</th><th>Effect on ADR</th><th>Share of change</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table></div>`;
}

// India VIX beside the driver table: its closes in both periods against premium per contract
// (for reading the split, not a driver of it)
function adrbVixTableHTML(row) {
  const p0 = row.b.p0, p1 = row.b.p1;
  const v = x => x > 0 ? fmtNum(x, 2) : '—';
  const ch = (a, z) => a > 0 && z > 0 ? rxChangeHTML(z / a - 1, 1) : '—';
  const line = (label, a, z, { sub = false, fmt = v } = {}) =>
    `<tr${sub ? ' class="rx-sub"' : ''}><td class="rx-l">${label}</td><td>${fmt(a)}</td><td>${fmt(z)}</td><td>${ch(a, z)}</td></tr>`;
  return `<div class="rx-scroll"><table class="rx-table adrb-vix">
    <thead><tr><th class="rx-l">India VIX</th><th>${adrbPeriodText(p0)}</th><th>${adrbPeriodText(p1)}</th><th>Change</th></tr></thead>
    <tbody>${[
      line('Average close', p0.vix, p1.vix, { sub: true }),
      line('Close at period end', p0.vixEnd, p1.vixEnd),
      line('Highest close', p0.vixHi, p1.vixHi),
      line('Lowest close', p0.vixLo, p1.vixLo),
      line('Premium per contract', p0.ppc, p1.ppc, { fmt: x => `₹${fmtNum(x * 1e7, 0)}` }),
    ].join('')}</tbody></table></div>`;
}

// History table: every period against its compared period, newest first; a row picks that period
function adrbHistoryTableHTML(m, rows, pickKey) {
  const fut = adrbHasFut(m), fees = adrbHasFees(m);
  const cell = x => `<td class="${x == null ? '' : x > 0.005 ? 'rx-up' : x < -0.005 ? 'rx-dn' : ''}">${x == null ? '—' : adrbCr(x)}</td>`;
  return `<div class="rx-scroll"><table class="rx-table adrb-hist">
    <thead><tr><th class="rx-l">${ADRB_GRAINS.find(g => g[0] === m.grain)[1]}</th><th>Sessions</th><th>ADR</th><th>Change</th>
      <th>Contracts</th><th>Premium</th>${fees ? '<th>Fee rate</th>' : ''}${fut ? '<th>Futures</th>' : ''}<th>Cash</th></tr></thead>
    <tbody>${rows.map(({ p, p0, b }) => `<tr data-adrb-key="${p.key}"${p.key === pickKey ? ' class="adrb-on"' : ''} title="Show ${escHtml(p.label)} against ${escHtml(p0.label)}">
      <td class="rx-l">${adrbPeriodText(p)}</td><td>${p.sessions}</td><td>₹${fmtNum(p.adr, 2)} Cr</td>
      <td class="${b.total > 0.005 ? 'rx-up' : b.total < -0.005 ? 'rx-dn' : ''}">${adrbCr(b.total)} <span class="adrb-pct">(${rxSignedPct(b.total / p0.adr, 1)})</span></td>
      ${cell(b.contracts)}${cell(b.premium)}${fees ? cell(b.fees) : ''}${fut ? cell(b.fut) : ''}${cell(b.cash)}</tr>`).join('')}</tbody></table></div>`;
}

// India VIX history beside the history table, row for row: average close and its change
// against the compared period, next to premium per contract's change
function adrbVixHistoryHTML(rows, pickKey) {
  const ch = (a, z) => a > 0 && z > 0 ? rxChangeHTML(z / a - 1, 1) : '—';
  return `<div class="rx-scroll"><table class="rx-table adrb-hist adrb-vix">
    <thead><tr><th>Avg VIX</th><th>VIX chg</th><th title="Premium per contract: change against the compared period">Premium / contract chg</th></tr></thead>
    <tbody>${rows.map(({ p, p0 }) => `<tr data-adrb-key="${p.key}"${p.key === pickKey ? ' class="adrb-on"' : ''}>
      <td>${p.vix > 0 ? fmtNum(p.vix, 2) : '—'}</td><td>${ch(p0.vix, p.vix)}</td><td>${ch(p0.ppc, p.ppc)}</td></tr>`).join('')}</tbody></table></div>`;
}

function adrbHowHTML(m) {
  const name = SHARE_EXCHANGE_NAMES[m.ex] || m.ex.toUpperCase();
  return rxHow('How this is worked out', `<ul>
    <li><b>The identity:</b> options revenue is option contracts × premium per contract × the options fee rate, so ADR = option contracts × premium per contract × rate + futures revenue + cash market revenue, every figure a session's average over the period. Revenue is as charged: the rate changes only on a fee change's effective date (BSE options ₹3,250 → ₹3,550 per Cr per side from 1 Jan 2027), and the <b>options fee rate</b> line, shown when a compared pair spans one, takes that part of the change, L · ln(rate₁ ÷ rate₀). ${m.ex === 'nse' ? 'Option contracts are NSE\'s index and stock options; premium per contract is their premium divided by their contracts.' : 'BSE publishes one F&amp;O contract count; its futures trade almost nothing, so the count is used as option contracts.'}</li>
    <li><b>The split:</b> the change in options revenue is divided between contracts, premium per contract and the fee rate with log-mean weights, which leave nothing unexplained: the lines add up to the change in ADR exactly.</li>
    <li><b>India VIX</b> is shown beside the split, not as a part of it: premium per contract follows volatility, but also how many expiries fall in the period, the mix of index and stock options, how far from the market contracts trade and lot sizes, so it can move more or less than VIX.</li>
    <li><b>Reading it:</b> a period still trading is marked "to date" and compared on its sessions so far. ${name}'s Muhurat and DR-test sessions are already out of the daily rows.</li>
  </ul>`);
}

function adrbWaterfall(row, m, col) {
  const b = row.b;
  const steps = adrbDrivers(m).map(([k, label]) => [k, label, b[k] || 0]);
  const labels = [adrbPeriodText(b.p0), ...steps.map(s => s[1]), adrbPeriodText(b.p1)];
  let run = b.p0.adr;
  const data = [[0, b.p0.adr]];
  steps.forEach(([, , x]) => { data.push([run, run + x]); run += x; });
  data.push([0, b.p1.adr]);
  const colors = [RX.light, ...steps.map(([k]) => col[k]), col.adr];
  const lows = data.slice(1, -1).flatMap(d => d);
  const lo = Math.min(...lows, b.p0.adr, b.p1.adr), hi = Math.max(...lows, b.p0.adr, b.p1.adr);
  const pad = Math.max((hi - lo) * 0.25, 0.5);
  const step = hi - lo > 20 ? 5 : hi - lo > 6 ? 2 : 1;   // the axis floor lands on a tick
  rxChart('adrbWater', 'adrbWater', 240, {
    type: 'bar',
    data: { labels, datasets: [{ data, backgroundColor: colors, borderWidth: 0, barPercentage: 0.7 }] },
    options: {
      plugins: { tooltip: { callbacks: {
        label: ctx => {
          const i = ctx.dataIndex;
          if (i === 0 || i === data.length - 1) return ` ADR ₹${fmtNum(data[i][1], 2)} Cr`;
          const x = data[i][1] - data[i][0];
          return ` ${adrbCr(x)} (${rxSignedPct(x / b.p0.adr, 1)} of ADR)`;
        },
      } } },
      scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, callback(v) { const t = this.getLabelForValue(v); return t.length > 14 ? t.split(' ') : t; } } },
        y: { min: Math.max(0, Math.floor((lo - pad) / step) * step), suggestedMax: hi + pad * 0.3, ticks: { callback: x => `₹${fmtNum(x, 0)}` } } },
    },
  });
  rxFixHeight(charts.adrbWater);
}

function adrbHistoryChart(m, rows, col) {
  const asc = rows.slice().reverse();
  const keys = adrbDrivers(m);
  rxChart('adrbHist', 'adrbHist', 240, {
    type: 'bar',
    data: { labels: asc.map(r => r.p.label + (r.p.partial ? '*' : '')), datasets: [
      { type: 'line', label: 'ADR change', data: asc.map(r => r.b.total), borderColor: RX.ink, borderWidth: 1.5, pointRadius: 2.5,
        pointBackgroundColor: RX.ink, tension: 0, order: 1 },
      ...keys.map(([k, label]) => ({ type: 'bar', label, key: k, data: asc.map(r => r.b[k] || 0), backgroundColor: col[k], stack: 'd', order: 2 })),
    ] },
    options: {
      interaction: { mode: 'index', intersect: false },
      onClick: (e, els) => { if (els.length) { ADRB.pick = asc[els[0].index].p.key; renderAdrBridge(); } },
      plugins: { tooltip: { callbacks: {
        title: items => { const r = asc[items[0].dataIndex]; return `${adrbPeriodText(r.p)} vs ${adrbPeriodText(r.p0)}`; },
        label: ctx => ` ${ctx.dataset.label}: ${adrbCr(ctx.raw)}`,
      } } },
      scales: { x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 12, maxRotation: 0, autoSkip: true } },
        y: { stacked: true, ticks: { callback: x => `${x < 0 ? '−' : ''}₹${fmtNum(Math.abs(x), 0)}` } } },
    },
  });
  rxFixHeight(charts.adrbHist);
}

function renderAdrBridge() {
  const el = document.getElementById('adrBridgeContent');
  if (!el || !ADRB.rowsByEx) return;
  const ex = ADRB.ex;
  const name = SHARE_EXCHANGE_NAMES[ex] || ex.toUpperCase();
  const m = adrbModel(ADRB.rowsByEx, ex, ADRB.grain, ADRB.cmp);
  const grainName = ADRB_GRAINS.find(g => g[0] === ADRB.grain)[1].toLowerCase();
  const controls = `<span class="rx-lbl">Period</span> ${rxSeg('adrbGrain', ADRB_GRAINS, ADRB.grain, 'Period length')}
    <span class="rx-lbl">Against</span> ${rxSeg('adrbCmp', ADRB_COMPARE, ADRB.cmp, 'Compared with')}`;
  const wire = () => {
    rxOnSeg(el, 'adrbGrain', v => { ADRB.grain = v; ADRB.pick = null; renderAdrBridge(); });
    rxOnSeg(el, 'adrbCmp', v => { ADRB.cmp = v; renderAdrBridge(); });
  };
  const row = adrbPicked(m, ADRB.pick);
  if (!row) {
    el.innerHTML = `<div class="rx">${rxPanel({ title: 'What moved ADR', right: controls,
      body: `<div class="rx-empty"><b>Not enough data</b>${name} has no ${grainName} with a period to compare it with.</div>` })}</div>`;
    wire();
    return;
  }
  const col = adrbColors();
  const nHist = (ADRB_HISTORY.find(h => h[0] === ADRB.hist) || ADRB_HISTORY[0])[2];
  const hist = nHist ? m.rows.slice(0, nHist) : m.rows;
  const cmpText = ADRB.cmp === 'yoy' ? `the same ${grainName} a year earlier` : `the ${grainName} before`;
  const futLeg = [...(adrbHasFees(m) ? [{ label: 'Options fee rate', color: col.fees }] : []),
    ...(adrbHasFut(m) ? [{ label: 'Futures', color: col.fut }] : [])];
  const pickSel = `<label class="adrb-pick"><span class="rx-lbl">${ADRB_GRAINS.find(g => g[0] === ADRB.grain)[1]}</span>
    <select class="rx-in adrb-sel" data-adrb="pick" aria-label="Period shown">${m.rows.map(r =>
      `<option value="${r.p.key}"${r.p.key === row.p.key ? ' selected' : ''}>${escHtml(adrbPeriodText(r.p))}</option>`).join('')}</select></label>`;
  el.innerHTML = `<div class="rx">
    ${rxPanel({
      title: 'What moved ADR',
      meta: `${name} · ${adrbPeriodText(row.p)} (${row.p.sessions} sessions) against ${adrbPeriodText(row.p0)} (${row.p0.sessions}) · ₹ Cr a session at standard rates`,
      right: controls,
      body: `<div class="rx-pb">
        <div class="rx-bar" style="margin-bottom:10px"><div class="rx-grp">${pickSel}</div>
          <p class="rx-foot">The lines add up to the change in ADR exactly.</p></div>
        ${adrbKpisHTML(row, m)}
        ${rxLegend([{ label: 'ADR', color: RX.light }, { label: 'Option contracts', color: col.contracts }, { label: 'Premium per contract', color: col.premium },
          ...futLeg, { label: 'Cash market', color: col.cash }])}
        ${rxCanvas('adrbWater')}
        <div class="adrb-two">${adrbTableHTML(row, m)}${adrbVixTableHTML(row)}</div></div>`,
      how: adrbHowHTML(m),
    })}
    ${rxPanel({
      title: `Every ${grainName} against ${cmpText}`,
      meta: `${name} · change in ADR by driver, ₹ Cr a session · click a ${grainName} to see it above`,
      right: rxSeg('adrbHist', ADRB_HISTORY.map(([k, l]) => [k, l]), ADRB.hist, 'Periods shown'),
      body: `<div class="rx-pb">
        ${rxLegend([{ label: 'Option contracts', color: col.contracts }, { label: 'Premium per contract', color: col.premium },
          ...futLeg, { label: 'Cash market', color: col.cash },
          { label: 'ADR change', color: RX.ink, kind: 'line' }])}
        ${rxCanvas('adrbHist')}
        <div class="adrb-two adrb-two--hist">${adrbHistoryTableHTML(m, hist, row.p.key)}${adrbVixHistoryHTML(hist, row.p.key)}</div></div>`,
      foot: hist.some(r => r.p.partial) ? '* still trading: its sessions so far.' : '',
    })}</div>`;
  wire();
  rxOnSeg(el, 'adrbHist', v => { ADRB.hist = v; renderAdrBridge(); });
  el.querySelector('[data-adrb="pick"]')?.addEventListener('change', e => { ADRB.pick = e.target.value; renderAdrBridge(); });
  el.querySelectorAll('tr[data-adrb-key]').forEach(tr => tr.addEventListener('click', () => {
    ADRB.pick = tr.dataset.adrbKey;
    renderAdrBridge();
    document.getElementById('adrBridgeContent')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  adrbWaterfall(row, m, col);
  adrbHistoryChart(m, hist, col);
}

async function buildAdrBridge(ex) {
  const el = document.getElementById('adrBridgeContent');
  if (!el || !ADRD_EXCHANGES.includes(ex)) return;
  const seq = ++adrbBuildSeq;
  const { rowsByEx, sigs } = await loadCrossExchangeRows(ADRD_EXCHANGES, () => {
    el.innerHTML = `<div class="rx">${rxPanel({ title: 'What moved ADR', body: '<div class="rx-empty"><b>Loading NSE and BSE data…</b></div>' })}</div>`;
  });
  if (seq !== adrbBuildSeq || currentExchange !== ex) return;   // a later build or another view took over
  registerCrossPanel('adrb', sigs, () => buildAdrBridge(currentExchange), 'adrBridgeContent');
  if (!rowsByEx[ex]) {
    el.innerHTML = `<div class="rx">${rxPanel({ title: 'What moved ADR', body: `<div class="rx-empty"><b>Couldn't load ${escHtml(ex.toUpperCase())} data</b>Try again in a moment.</div>` })}</div>`;
    return;
  }
  if (ADRB.ex !== ex) ADRB.pick = null;
  ADRB.ex = ex;
  ADRB.rowsByEx = rowsByEx;
  renderAdrBridge();
  RX_TAB_REFRESH.drivers = renderAdrBridge;
}
