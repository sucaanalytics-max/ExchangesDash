// dashboard/js/23-traded-volume.js — Traded Volume tab (Exchanges mode: the NSE, BSE and NSE + BSE views).
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// TRADED VOLUME — what NSE and BSE trade, per session and by period:
//   Cash: traded value, shares and trades from each daily_all row (cash_traded_value,
//         cash_quantity, cash_trades), and how much of it was delivered, from
//         data/cash_delivery.json (scripts/cash_delivery.py: NSE's EQ series, BSE's
//         every scrip; their sums per session).
//   F&O:  contracts (NSE: options = index + stock options, futures = index + stock
//         futures; BSE publishes one F&O count), option notional, futures turnover and
//         option premium, from daily_all.
//   NSE vs BSE: BSE's share of each measure by month (NSE's is the rest).
// Delivery % is Σ delivered ÷ Σ traded over the days with a delivery figure, by volume
// (shares) and by value, never a mean of daily percentages; a period's other figures are
// averages per session over the days that have them. A figure an exchange did not
// publish is null and shows "—", never 0 (BSE stores a held-back day's cash as 0, and
// its F&O zeros before mid-May 2023 are gaps: both count as missing). NSE + BSE: the
// dates both have, summed where both have the figure. Volumes, not fees: no fee basis.
// One tab for the three views; its sheet (NSE | BSE | NSE + BSE) opens on the view's
// exchange and is kept per view.
// ========================

const TV_SHEETS = [['nse', 'NSE'], ['bse', 'BSE'], ['both', 'NSE + BSE']];
const TV_SEGS = [['cash', 'Cash'], ['fo', 'F&amp;O']];
const TV_CASH_UNITS = [['shares', 'Shares'], ['value', '₹ value']];
const TV_FO_MEASURES = [['contracts', 'Contracts'], ['premium', 'Premium'], ['notional', 'Notional']];
const TV_MA = 20;                 // sessions in the charts' rolling lines and the KPIs' comparison
const TV_SHARE_MONTHS = 12;       // months in the share table
const TV_DELIVERY_MAX_AGE_MS = 15 * 60 * 1000;
const TV_COLOR = { deliv: RX.model, rest: RX.seq[0], none: RX.light, line: RX.rev, opt: RX.model, fut: RX.above };
const TV_SHARE_KEYS = [
  ['value', 'Cash value', RX.ink],
  ['shares', 'Cash volume (shares)', RX.grey],
  ['dVal', 'Delivered value', RX.model],
  ['contracts', 'F&O contracts', RX.rev],
  ['premium', 'Option premium', RX.pos],
];
const TV_VIEW = { seg: 'cash', cashUnit: 'shares', foMeasure: 'contracts', range: '1y', sheetBy: {} };
const TV_STATE = { seq: 0, delivery: undefined, deliveryAt: 0 };

// A positive finite number, else null: a market-wide volume of 0 is a gap, not a figure
function tvPos(v) {
  return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
}

// The sum of figures, or null when any is missing
function tvSum(...vals) {
  return vals.some(v => typeof v !== 'number' || !isFinite(v)) ? null : vals.reduce((a, v) => a + v, 0);
}

// cash_delivery.json ({ fields, nse: [rows], bse: [rows] }) → Map(date → { qty, deliv_qty,
// value_cr, deliv_value_cr, cov }) for `ex`; a row without traded figures is left out
function tvDeliveryMap(file, ex) {
  const out = new Map();
  const fields = file && Array.isArray(file.fields) ? file.fields : null;
  if (!fields) return out;
  (file[ex] || []).forEach(r => {
    const o = {};
    fields.forEach((f, i) => { o[f] = r[i]; });
    if (o.date && tvPos(o.qty) && tvPos(o.value_cr)) out.set(o.date, o);
  });
  return out;
}

// One exchange's sessions from its daily_all and delivery map: [{ date, fy, fy_quarter,
// fy_month, value (₹ Cr), shares, trades, dQty, dQtyBase (shares), dVal, dValBase (₹ Cr),
// opt, fut, contracts, optNotional, futTurnover, premium (₹ Cr) }], null where not published.
// dQtyBase / dValBase are what delivery is measured against (NSE: its EQ series only).
function tvExchangeDays(rows, ex, delivery) {
  return (rows || []).filter(r => r && r.date).map(r => {
    const d = delivery ? delivery.get(r.date) : null;
    let opt = null, fut = null, contracts, optNotional, futTurnover, premium;
    if (ex === 'nse') {
      const c = ['io_contracts', 'so_contracts', 'if_contracts', 'sf_contracts'].map(k => contractsNum(r[k]));
      if (!c.includes(null) && c.reduce((a, v) => a + v, 0) > 0) { opt = c[0] + c[1]; fut = c[2] + c[3]; }
      contracts = opt == null ? null : opt + fut;
      optNotional = tvPos(tvSum(contractsNum(r.io_notional), contractsNum(r.so_notional)));
      futTurnover = tvSum(contractsNum(r.if_turnover), contractsNum(r.sf_turnover));
      premium = tvPos(tvSum(contractsNum(r.io_premium), contractsNum(r.so_premium)));
    } else {
      contracts = tvPos(contractsNum(r.total_contracts));
      optNotional = tvPos(contractsNum(r.options_notional_turnover));
      // BSE's futures trade little: no futures turnover on a day with F&O contracts is 0
      futTurnover = contracts == null ? null : contractsNum(r.futures_turnover) || 0;
      premium = tvPos(contractsNum(r.options_premium_turnover));
    }
    const hasD = d && typeof d.deliv_qty === 'number' && typeof d.deliv_value_cr === 'number';
    return {
      date: r.date, fy: r.fy, fy_quarter: r.fy_quarter, fy_month: r.fy_month,
      value: tvPos(r.cash_traded_value), shares: tvPos(r.cash_quantity), trades: tvPos(r.cash_trades),
      dQty: hasD ? d.deliv_qty : null, dQtyBase: hasD ? d.qty : null,
      dVal: hasD ? d.deliv_value_cr : null, dValBase: hasD ? d.value_cr : null,
      opt, fut, contracts, optNotional, futTurnover, premium,
    };
  }).sort((a, b) => a.date.localeCompare(b.date));
}

const TV_SUM_FIELDS = ['value', 'shares', 'trades', 'dQty', 'dQtyBase', 'dVal', 'dValBase',
  'contracts', 'optNotional', 'futTurnover', 'premium'];

// A sheet's sessions: one exchange's (`which` 'nse' / 'bse'), or NSE + BSE ('both') on the
// dates both have, each figure summed where both have it, with the exchanges' own rows
// under nse / bse. NSE + BSE options = NSE's options + BSE's one F&O count, futures =
// NSE's (as on the Contracts to Premium tab).
function tvDays(nseRows, bseRows, file, which) {
  const nse = which === 'bse' ? [] : tvExchangeDays(nseRows, 'nse', tvDeliveryMap(file, 'nse'));
  const bse = which === 'nse' ? [] : tvExchangeDays(bseRows, 'bse', tvDeliveryMap(file, 'bse'));
  if (which === 'nse') return nse;
  if (which === 'bse') return bse;
  const byDate = new Map(bse.map(r => [r.date, r]));
  return nse.filter(n => byDate.has(n.date)).map(n => {
    const x = byDate.get(n.date);
    const row = { date: n.date, fy: n.fy || x.fy, fy_quarter: n.fy_quarter || x.fy_quarter,
      fy_month: n.fy_month || x.fy_month, nse: n, bse: x };
    TV_SUM_FIELDS.forEach(k => { row[k] = tvSum(n[k], x[k]); });
    row.opt = tvSum(n.opt, x.contracts);
    row.fut = row.opt == null ? null : n.fut;
    return row;
  });
}

// A period's figures: { days, from, to, per-session averages over the days that have each
// figure (value, shares, trades, dQty, dVal, opt, fut, contracts, optNotional,
// futTurnover, premium), tradeSize (₹ a trade, Σ value ÷ Σ trades), dPctQty / dPctVal
// (Σ delivered ÷ Σ base), dDays (days with a delivery figure), ratio (the `headline`
// average, for contractsPremiumPeriods' % chg) }
function tvTotals(rows, headline = 'shares') {
  const n = rows.length;
  const avg = k => {
    let s = 0, c = 0;
    rows.forEach(r => { if (r[k] != null) { s += r[k]; c += 1; } });
    return c ? s / c : null;
  };
  const ratio = (num, den) => {
    let a = 0, b = 0;
    rows.forEach(r => { if (r[num] != null && r[den] > 0) { a += r[num]; b += r[den]; } });
    return b > 0 ? a / b : null;
  };
  const out = {
    days: n, from: n ? rows[0].date : null, to: n ? rows[n - 1].date : null,
    value: avg('value'), shares: avg('shares'), trades: avg('trades'),
    tradeSize: (() => { const v = ratio('value', 'trades'); return v == null ? null : v * 1e7; })(),
    dQty: avg('dQty'), dVal: avg('dVal'),
    dPctQty: ratio('dQty', 'dQtyBase'), dPctVal: ratio('dVal', 'dValBase'),
    dDays: rows.filter(r => r.dQty != null && r.dQtyBase > 0).length,
    opt: avg('opt'), fut: avg('fut'), contracts: avg('contracts'),
    optNotional: avg('optNotional'), futTurnover: avg('futTurnover'), premium: avg('premium'),
  };
  out.ratio = out[headline];
  return out;
}

// The period table's groups (contractsPremiumPeriods: FY, quarter, month, trading days),
// % chg on the segment's headline: shares traded (cash) or contracts (F&O)
function tvPeriods(days, seg) {
  const headline = seg === 'fo' ? 'contracts' : 'shares';
  return contractsPremiumPeriods(days, undefined, rows => tvTotals(rows, headline));
}

// Σ num ÷ Σ den (den null: the mean of num) over the `win` sessions to each day; null on
// a day without the figure, or with fewer than three quarters of the window having it
function tvRolling(days, num, den, win = TV_MA) {
  const need = Math.ceil(win * 0.75);
  return days.map((r, i) => {
    if (r[num] == null || (den && !(r[den] > 0))) return null;
    let a = 0, b = 0, c = 0;
    for (let j = Math.max(0, i - win + 1); j <= i; j++) {
      const x = days[j];
      if (x[num] == null || (den && !(x[den] > 0))) continue;
      a += x[num]; b += den ? x[den] : 1; c += 1;
    }
    return c >= need && b > 0 ? a / b : null;
  });
}

// BSE's share of each measure by month (TV_SHARE_KEYS), Σ BSE ÷ Σ (NSE + BSE) over the
// month's dates on which both have the figure, from tvDays(…, 'both'); oldest first
function tvShareByMonth(bothDays) {
  const groups = new Map();
  (bothDays || []).forEach(r => {
    if (!groups.has(r.fy_month)) groups.set(r.fy_month, []);
    groups.get(r.fy_month).push(r);
  });
  return [...groups.entries()].sort((a, b) => monthSortKey(a[0]) - monthSortKey(b[0])).map(([month, rows]) => {
    const out = { month, days: rows.length, from: rows[0].date, to: rows[rows.length - 1].date };
    TV_SHARE_KEYS.forEach(([k]) => {
      let b = 0, t = 0;
      rows.forEach(r => { if (r.nse[k] != null && r.bse[k] != null) { b += r.bse[k]; t += r.nse[k] + r.bse[k]; } });
      out[k] = t > 0 ? b / t : null;
    });
    return out;
  });
}

// "FY 2027 December" → "Dec 2026"; "FY 2027 January" → "Jan 2027"
function tvMonthShort(label) {
  const m = /^FY\s+(\d+)\s+(\w+)$/.exec(label || '');
  if (!m || !FY_MONTH_ORDER[m[2]]) return label || '—';
  return `${m[2].slice(0, 3)} ${FY_MONTH_ORDER[m[2]] <= 9 ? +m[1] - 1 : +m[1]}`;
}

// Every date either exchange has, one line each: NSE's and BSE's own columns, blank
// where not published (delivery % from that day's own figures)
function tvCsv(nseRows, bseRows, file) {
  const sides = ['nse', 'bse'].map(ex => [ex, new Map(tvDays(nseRows, bseRows, file, ex).map(r => [r.date, r]))]);
  const dates = [...new Set(sides.flatMap(([, m]) => [...m.keys()]))].sort();
  const f = (v, dp = 0) => (v == null || !isFinite(v) ? '' : dp ? String(Math.round(v * 10 ** dp) / 10 ** dp) : String(Math.round(v)));
  const pct = (a, b) => (a != null && b > 0 ? a / b * 100 : null);
  const cols = ['cash_value_cr', 'cash_shares', 'cash_trades', 'delivered_shares', 'delivery_base_shares',
    'delivered_value_cr', 'delivery_base_value_cr', 'delivery_pct_volume', 'delivery_pct_value',
    'option_contracts', 'futures_contracts', 'fo_contracts', 'option_notional_cr', 'futures_turnover_cr', 'option_premium_cr'];
  const head = ['date'].concat(...sides.map(([ex]) => cols.map(c => `${ex}_${c}`)));
  const lines = dates.map(d => [d].concat(...sides.map(([, m]) => {
    const r = m.get(d);
    if (!r) return cols.map(() => '');
    return [f(r.value, 2), f(r.shares), f(r.trades), f(r.dQty), f(r.dQtyBase), f(r.dVal, 2), f(r.dValBase, 2),
      f(pct(r.dQty, r.dQtyBase), 2), f(pct(r.dVal, r.dValBase), 2),
      f(r.opt), f(r.fut), f(r.contracts), f(r.optNotional, 2), f(r.futTurnover, 2), f(r.premium, 2)];
  })).join(','));
  return [head.join(',')].concat(lines).join('\n') + '\n';
}

// ── Formatting ──────────────────────────────────────────────────────────────
function tvCrN(v, dp = 1) { return v == null || !isFinite(v) ? '—' : fmtNum(v / 1e7, dp); }   // a count in crore
function tvPct(v, dp = 1) { return v == null || !isFinite(v) ? '—' : `${fmtNum(v * 100, dp)} %`; }
function tvRs(v, dp = 0) { return v == null || !isFinite(v) ? '—' : fmtNum(v, dp); }
function tvLakhCr(v) { return v == null || !isFinite(v) ? '—' : fmtNum(v / 1e5, 1); }          // ₹ Cr → ₹ lakh Cr

function tvChg(cur, base) {
  return cur != null && base > 0 ? cur / base - 1 : null;
}

// ── Tables ──────────────────────────────────────────────────────────────────
function tvPeriodRowHead(r) {
  const tag = r.toDate ? ` ${rxChip('to date')}` : '';
  const span = r.days ? ` title="${escHtml(rxDate(r.from) + ' to ' + rxDate(r.to))}"` : '';
  return `<td${span}>${escHtml(r.label || '—')}${tag}</td><td>${r.days || '—'}</td>`;
}

function tvCashTableHTML(groups) {
  const body = groups.map(g => `<tbody>
      <tr><th scope="rowgroup" colspan="10" class="rx-l">${g.title}</th></tr>
      ${g.rows.map((r, i) => {
        const d = r.days > 0;
        const dd = d && r.dDays > 0;
        const partial = dd && r.dDays < r.days ? ` title="${r.dDays} of ${r.days} days have a delivery figure"` : '';
        return `<tr${i === 0 ? ' class="rx-sub"' : ''}>
          ${tvPeriodRowHead(r)}
          <td>${d ? tvRs(r.value) : '—'}</td>
          <td class="rx-hl">${d ? tvCrN(r.shares) : '—'}</td>
          <td>${i === 0 ? '' : rxSignedPct(r.chg)}</td>
          <td>${d ? tvCrN(r.trades, 2) : '—'}</td>
          <td>${d ? tvRs(r.tradeSize) : '—'}</td>
          <td${partial}>${dd ? tvCrN(r.dQty) : '—'}</td>
          <td${partial}>${dd ? tvPct(r.dPctQty) : '—'}</td>
          <td${partial}>${dd ? tvPct(r.dPctVal) : '—'}</td>
        </tr>`;
      }).join('')}
    </tbody>`).join('');
  return `<div class="rx-scroll"><table class="rx-table tv-table">
    <thead><tr><th scope="col">Period</th><th scope="col" title="Sessions">Days</th>
      <th scope="col" title="Cash traded value, ₹ Cr per session">Value, ₹ Cr</th>
      <th scope="col" class="rx-hl" title="Shares traded, crore per session">Volume, Cr shares</th>
      <th scope="col" title="The current period's volume against this row's: (current − row) ÷ row">% chg</th>
      <th scope="col" title="Trades, crore per session">Trades, Cr</th>
      <th scope="col" title="Σ value ÷ Σ trades, ₹ a trade">Avg trade, ₹</th>
      <th scope="col" title="Shares delivered, crore per session">Delivered, Cr shares</th>
      <th scope="col" title="Σ shares delivered ÷ Σ shares traded (NSE: EQ series)">Delivery, volume</th>
      <th scope="col" title="Σ value delivered ÷ Σ value traded (NSE: EQ series)">Delivery, value</th></tr></thead>
    ${body}
  </table></div>`;
}

function tvFoTableHTML(groups, which) {
  const body = groups.map(g => `<tbody>
      <tr><th scope="rowgroup" colspan="9" class="rx-l">${g.title}</th></tr>
      ${g.rows.map((r, i) => {
        const d = r.days > 0;
        return `<tr${i === 0 ? ' class="rx-sub"' : ''}>
          ${tvPeriodRowHead(r)}
          <td>${d ? tvCrN(r.opt, 2) : '—'}</td><td>${d ? tvCrN(r.fut, 2) : '—'}</td>
          <td class="rx-hl">${d ? tvCrN(r.contracts, 2) : '—'}</td>
          <td>${i === 0 ? '' : rxSignedPct(r.chg)}</td>
          <td>${d ? tvLakhCr(r.optNotional) : '—'}</td>
          <td>${d ? tvRs(r.futTurnover) : '—'}</td>
          <td>${d ? tvRs(r.premium) : '—'}</td>
        </tr>`;
      }).join('')}
    </tbody>`).join('');
  const optTitle = which === 'bse' ? 'BSE publishes one F&amp;O count (see Total)' : which === 'both' ? 'NSE options + BSE F&amp;O count' : 'Index + stock option contracts';
  const futTitle = which === 'bse' ? 'BSE publishes one F&amp;O count (see Total)' : which === 'both' ? 'NSE futures only' : 'Index + stock futures contracts';
  return `<div class="rx-scroll"><table class="rx-table tv-table">
    <thead><tr><th scope="col">Period</th><th scope="col" title="Sessions">Days</th>
      <th scope="col" title="${optTitle}">Options, Cr</th><th scope="col" title="${futTitle}">Futures, Cr</th>
      <th scope="col" class="rx-hl" title="All F&amp;O contracts, crore per session">Contracts, Cr</th>
      <th scope="col" title="The current period's contracts against this row's: (current − row) ÷ row">% chg</th>
      <th scope="col" title="Option notional turnover, ₹ lakh Cr per session">Option notional, ₹ lakh Cr</th>
      <th scope="col" title="Futures turnover, ₹ Cr per session">Futures, ₹ Cr</th>
      <th scope="col" title="Option premium turnover, ₹ Cr per session">Premium, ₹ Cr</th></tr></thead>
    ${body}
  </table></div>`;
}

function tvShareTableHTML(months) {
  const rows = months.slice(-TV_SHARE_MONTHS).reverse();
  return `<div class="rx-scroll"><table class="rx-table tv-table">
    <thead><tr><th scope="col">Month</th><th scope="col" title="Sessions both exchanges traded">Days</th>
      ${TV_SHARE_KEYS.map(([, label]) => `<th scope="col">${escHtml(label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((m, i) => `<tr${i === 0 ? ' class="rx-sub"' : ''}>
      <td title="${escHtml(rxDate(m.from) + ' to ' + rxDate(m.to))}">${escHtml(tvMonthShort(m.month))}</td><td>${m.days}</td>
      ${TV_SHARE_KEYS.map(([k]) => `<td>${tvPct(m[k])}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

function tvHowHTML(file, deliv) {
  const cov = deliv.nseCov;
  return rxHow('How this is measured', `
    <ul>
      <li><b>Cash</b>: traded value, shares and trades are the exchanges' own daily totals for the whole cash segment, as stored on every daily row (NSE publishes shares in lakh). A period's figure is the average per session.</li>
      <li><b>Delivery</b>: from each exchange's end-of-day delivery file, read every evening by <code>scripts/cash_delivery.py</code>: NSE's <code>sec_bhavdata_full</code>, BSE's <code>SCBSEALL</code>. NSE publishes delivery for its EQ series only${cov != null ? `, ${tvPct(cov, 1)} of its cash value on the latest session` : ''}, so NSE's delivery % is measured against EQ trading; its delivered value is each security's delivered shares × its average price. BSE's file covers every scrip and gives the delivered value itself.</li>
      <li>Delivery % over a period is Σ delivered ÷ Σ traded over its sessions, never the average of daily percentages, so a heavy day weighs what it traded. Days such as index rebalances (30 Nov 2026: 58 % of NSE's value) are kept, not smoothed. The chart's line is the same ratio over the last ${TV_MA} sessions.</li>
      <li><b>F&amp;O</b>: NSE's contracts split into options (index + stock) and futures (index + stock); BSE publishes one F&amp;O count, so its options and futures are "—" and NSE + BSE options are NSE's options plus BSE's count, as on the Contracts to Premium tab. Option notional is the strike-value turnover; premium is what changed hands.</li>
      <li><b>NSE + BSE</b>: the dates both exchanges traded, each figure summed where both have it. A figure an exchange did not publish (BSE before mid-May 2023 for F&amp;O, a held-back cash day) is "—", never 0. Muhurat and DR-test sessions are left out, as everywhere on the dashboard.</li>
      <li>These are traded volumes, not fees: no fee basis applies.${file && file.generated_at ? ` Delivery file written ${escHtml(file.generated_at.slice(0, 16).replace('T', ' '))} UTC.` : ''}</li>
    </ul>`);
}

// ── Data ────────────────────────────────────────────────────────────────────
// data/cash_delivery.json, cached for TV_DELIVERY_MAX_AGE_MS; null when it cannot be read
async function tvLoadDelivery() {
  if (TV_STATE.delivery !== undefined && Date.now() - TV_STATE.deliveryAt < TV_DELIVERY_MAX_AGE_MS) return TV_STATE.delivery;
  try {
    TV_STATE.delivery = (await fetchDataFile('./data/cash_delivery.json')).json;
  } catch (e) {
    TV_STATE.delivery = TV_STATE.delivery || null;   // keep an earlier copy
  }
  TV_STATE.deliveryAt = Date.now();
  return TV_STATE.delivery;
}

function tvSheetFor(ex) {
  return TV_VIEW.sheetBy[ex] || (ex === 'bse' ? 'bse' : ex === 'nsebse' ? 'both' : 'nse');
}

// ── The tab ─────────────────────────────────────────────────────────────────
async function buildTradedVolume() {
  const el = document.getElementById('tradedVolumeContent');
  if (!el) return;
  const seq = ++TV_STATE.seq, ex = currentExchange;
  // A single NSE or BSE view has its own file in DATA; the other comes from the shared cache
  const own = VIEW_LOADED && !DATA.components ? VIEW_LOADED.exchange : null;
  const cached = ['nse', 'bse'].filter(e => e !== own);
  if (cached.some(e => !MARKET_RAW[e]) || TV_STATE.delivery === undefined) {
    el.innerHTML = `<div class="rx">${rxPanel({ title: 'Traded volume', body: '<div class="rx-empty"><b>Loading NSE and BSE data…</b></div>' })}</div>`;
  }
  const [, file] = await Promise.all([ensureFreshMarketData(cached), tvLoadDelivery()]);
  if (seq !== TV_STATE.seq || currentExchange !== ex) return;   // rebuilt or switched away while loading
  const nseRaw = rawFor('nse'), bseRaw = rawFor('bse');
  if (!nseRaw?.daily_all || !bseRaw?.daily_all) {
    el.innerHTML = `<div class="rx">${rxPanel({ title: 'Traded volume', body: '<div class="rx-empty"><b>Couldn\'t load NSE and BSE data</b>Try again in a moment.</div>' })}</div>`;
    return;
  }
  cached.forEach(e => { VIEW_BUILT_FROM[e] = marketSig(e); });
  VIEW_SOURCES.volume = [{ ex: 'nse', date: lastTradeDate(nseRaw.daily_all) }, { ex: 'bse', date: lastTradeDate(bseRaw.daily_all) }];
  updateSnapshotNotice();
  tvRender(el, ex, nseRaw.daily_all, bseRaw.daily_all, file);
}

function tvRender(el, ex, nseRows, bseRows, file) {
  const sheet = tvSheetFor(ex), seg = TV_VIEW.seg;
  const days = tvDays(nseRows, bseRows, file, sheet);
  const sheetName = (TV_SHEETS.find(s => s[0] === sheet) || TV_SHEETS[0])[1];
  if (!days.length) {
    el.innerHTML = `<div class="rx">${rxPanel({ title: 'Traded volume', body: '<div class="rx-empty"><b>No sessions to show</b></div>' })}</div>`;
    return;
  }
  const last = days[days.length - 1];
  const tail = days.slice(-TV_MA);
  const t20 = tvTotals(tail);
  const nseD = tvDeliveryMap(file, 'nse'), bseD = tvDeliveryMap(file, 'bse');
  const delivDays = days.filter(r => r.dQty != null);
  const deliv = {
    any: delivDays.length > 0,
    first: delivDays.length ? delivDays[0].date : null,
    nseCov: nseD.size ? [...nseD.values()].pop().cov : null,
  };
  const groups = tvPeriods(days, seg);
  const shareMonths = tvShareByMonth(tvDays(nseRows, bseRows, file, 'both'));

  // KPIs: the latest session against the last TV_MA sessions' average
  const vs = (cur, base) => `vs ${TV_MA}-session avg ${rxSignedPct(tvChg(cur, base))}`;
  const kpis = seg === 'fo' ? rxKpis([
    rxKpi(`Contracts · ${escHtml(rxDate(last.date))}`, `${tvCrN(last.contracts, 2)} Cr`, vs(last.contracts, t20.contracts), { accent: true }),
    rxKpi('Option premium', `₹${tvRs(last.premium)} Cr`, vs(last.premium, t20.premium)),
    rxKpi('Option notional', `₹${tvLakhCr(last.optNotional)} lakh Cr`, vs(last.optNotional, t20.optNotional)),
    rxKpi('Futures turnover', `₹${tvRs(last.futTurnover)} Cr`, vs(last.futTurnover, t20.futTurnover)),
  ], `${sheetName} F&O volume`) : rxKpis([
    rxKpi(`Volume · ${escHtml(rxDate(last.date))}`, `${tvCrN(last.shares)} Cr shares`, vs(last.shares, t20.shares), { accent: true }),
    rxKpi('Traded value', `₹${tvRs(last.value)} Cr`, vs(last.value, t20.value)),
    rxKpi('Trades', `${tvCrN(last.trades, 2)} Cr`, `avg ₹${tvRs(last.value != null && last.trades ? last.value * 1e7 / last.trades : null)} a trade`),
    last.dQty != null
      ? rxKpi('Delivered, by volume', tvPct(last.dQtyBase > 0 ? last.dQty / last.dQtyBase : null),
        `by value ${tvPct(last.dValBase > 0 ? last.dVal / last.dValBase : null)} · ${TV_MA} sessions ${tvPct(t20.dPctQty)} / ${tvPct(t20.dPctVal)}`)
      : rxKpi('Delivered', '—', deliv.any ? `no delivery figure for ${escHtml(rxDate(last.date))} yet` : 'delivery figures not loaded'),
  ], `${sheetName} cash volume`);

  const chips = [rxChip(sheetName, 'data'), rxChip('Not fee-dependent')];
  if (seg === 'cash') {
    chips.push(deliv.any ? rxChip(`delivery from ${escHtml(rxDate(deliv.first))}`, 'ok')
      : `<span title="data/cash_delivery.json is missing or empty">${rxChip('no delivery figures', 'warn')}</span>`);
  }
  const chartRight = seg === 'fo'
    ? `${rxSeg('tvFoMeasure', TV_FO_MEASURES, TV_VIEW.foMeasure, 'Chart measure')} ${rxSeg('tvRange', CP_RANGES.map(r => [r[0], r[1]]), TV_VIEW.range, 'Chart range')}`
    : `${rxSeg('tvCashUnit', TV_CASH_UNITS, TV_VIEW.cashUnit, 'Chart unit')} ${rxSeg('tvRange', CP_RANGES.map(r => [r[0], r[1]]), TV_VIEW.range, 'Chart range')}`;
  const chartFoot = seg === 'fo'
    ? `Bars: each session${TV_VIEW.foMeasure === 'contracts' && sheet !== 'bse' ? ', options and futures stacked' : ''}. Line: the average over the last ${TV_MA} sessions.`
    : `Bars: each session's ${TV_VIEW.cashUnit === 'value' ? 'traded value' : 'shares traded'}, the delivered part dark${sheet !== 'bse' ? ' (NSE: EQ series; other series count as not delivered)' : ''}; grey where no delivery figure is in. Line (right axis): delivery % by ${TV_VIEW.cashUnit === 'value' ? 'value' : 'volume'}, Σ delivered ÷ Σ traded over the last ${TV_MA} sessions.`;

  el.innerHTML = `<div class="rx">
    <div class="rx-bar" style="position:static">
      <div class="rx-grp">${rxSeg('tvSheet', TV_SHEETS, sheet, 'Exchange')} ${rxSeg('tvSeg', TV_SEGS, seg, 'Segment')}</div>
      <div class="rx-grp">${chips.join(' ')}</div>
      <p class="rx-foot">${seg === 'fo' ? 'F&amp;O contracts, notional and premium' : 'Cash market shares, value, trades and delivery'} · data to ${escHtml(rxDate(last.date))}</p>
    </div>
    ${kpis}
    ${rxPanel({ title: seg === 'fo' ? 'F&amp;O volume by session' : 'Cash volume and delivery by session', meta: '<span data-tv="meta"></span>',
      right: chartRight,
      body: `${rxCanvas('chartTradedVolume')}<div class="rx-pb" data-tv="legend"></div>`,
      foot: chartFoot })}
    ${rxPanel({ title: 'By period', meta: `per session · ${escHtml(sheetName)}`,
      right: '<button type="button" class="rx-btn" data-tv-csv>Download CSV</button>',
      body: seg === 'fo' ? tvFoTableHTML(groups, sheet) : tvCashTableHTML(groups),
      foot: seg === 'fo'
        ? 'Contracts in crore (10 million) per session; notional in ₹ lakh crore, futures and premium in ₹ Cr per session. % chg: the current period of each kind against that row; for the trading-day rows, the last 5 days against each. Hover a period for its dates. The CSV holds every session, NSE\'s and BSE\'s own columns.'
        : 'Value in ₹ Cr, shares and trades in crore (10 million), all per session; delivery % is Σ delivered ÷ Σ traded over the period. % chg: the current period of each kind against that row; for the trading-day rows, the last 5 days against each. Hover a period for its dates. The CSV holds every session, NSE\'s and BSE\'s own columns.',
      how: tvHowHTML(file, deliv) })}
    ${rxPanel({ title: 'NSE vs BSE', meta: 'BSE\'s share by month · NSE\'s is the rest',
      body: `${rxCanvas('chartTradedVolumeShare')}<div class="rx-pb" data-tv="shareLegend"></div>${tvShareTableHTML(shareMonths)}`,
      foot: `Σ BSE ÷ Σ (NSE + BSE) over each month's sessions on which both have the figure. Delivered value: NSE's EQ series against BSE's every scrip. The table shows the last ${TV_SHARE_MONTHS} months, the chart every month.` })}
  </div>`;
  const root = el.firstElementChild;

  const draw = () => {
    const start = cpRangeStart(last.date, TV_VIEW.range);
    const first = start ? Math.max(0, days.findIndex(r => r.date >= start)) : 0;
    const rows = days.slice(first), dates = rows.map(r => r.date);
    const meta = root.querySelector('[data-tv="meta"]');
    if (meta) meta.textContent = `${rxDate(rows[0].date)} to ${rxDate(last.date)} · ${rows.length} sessions`;
    const x = { stacked: true, grid: { display: false }, afterBuildTicks: brkMonthTicks(dates, 7), ticks: { maxTicksLimit: 7, maxRotation: 0, autoSkip: true } };
    const bar = { type: 'bar', stack: 'v', borderWidth: 0, categoryPercentage: 1, barPercentage: rows.length > 300 ? 1 : 0.85, order: 2 };
    let datasets, legend, yTitle, fmt, extraScales = {}, footer;
    if (seg === 'fo') {
      const m = TV_VIEW.foMeasure;
      if (m === 'contracts') {
        const split = sheet !== 'bse';
        datasets = split
          ? [{ ...bar, label: sheet === 'both' ? 'Options (BSE: all F&O)' : 'Options', data: rows.map(r => r.opt == null ? null : r.opt / 1e7), backgroundColor: TV_COLOR.opt },
            { ...bar, label: 'Futures', data: rows.map(r => r.fut == null ? null : r.fut / 1e7), backgroundColor: TV_COLOR.fut }]
          : [{ ...bar, label: 'F&O contracts', data: rows.map(r => r.contracts == null ? null : r.contracts / 1e7), backgroundColor: TV_COLOR.opt }];
        const avg = tvRolling(days, 'contracts', null).slice(first);
        datasets.push({ type: 'line', label: `${TV_MA}-session average`, data: avg.map(v => v == null ? null : v / 1e7), borderColor: TV_COLOR.line, borderWidth: 2, pointRadius: 0, tension: 0, order: 0, stack: 'line' });
        yTitle = 'Contracts, Cr'; fmt = v => fmtNum(v, 2);
        legend = (split ? [{ label: sheet === 'both' ? 'Options (BSE: all F&amp;O)' : 'Options', color: TV_COLOR.opt }, { label: 'Futures', color: TV_COLOR.fut }]
          : [{ label: 'F&amp;O contracts', color: TV_COLOR.opt }]);
      } else {
        const key = m === 'premium' ? 'premium' : 'optNotional';
        const scale = m === 'premium' ? 1 : 1e5;
        datasets = [{ ...bar, label: m === 'premium' ? 'Option premium' : 'Option notional', data: rows.map(r => r[key] == null ? null : r[key] / scale), backgroundColor: TV_COLOR.opt }];
        const avg = tvRolling(days, key, null).slice(first);
        datasets.push({ type: 'line', label: `${TV_MA}-session average`, data: avg.map(v => v == null ? null : v / scale), borderColor: TV_COLOR.line, borderWidth: 2, pointRadius: 0, tension: 0, order: 0, stack: 'line' });
        yTitle = m === 'premium' ? 'Premium, ₹ Cr' : 'Notional, ₹ lakh Cr';
        fmt = v => fmtNum(v, m === 'premium' ? 0 : 1);
        legend = [{ label: m === 'premium' ? 'Option premium' : 'Option notional', color: TV_COLOR.opt }];
      }
      legend.push({ label: `${TV_MA}-session average`, color: TV_COLOR.line, kind: 'line' });
    } else {
      const byValue = TV_VIEW.cashUnit === 'value';
      const tot = byValue ? 'value' : 'shares', dk = byValue ? 'dVal' : 'dQty', base = byValue ? 'dValBase' : 'dQtyBase';
      const scale = byValue ? 1 : 1e7;
      const dv = r => (r[dk] == null || r[tot] == null ? null : Math.min(r[dk], r[tot]) / scale);
      datasets = [
        { ...bar, label: 'Delivered', data: rows.map(dv), backgroundColor: TV_COLOR.deliv },
        { ...bar, label: 'Not delivered', data: rows.map(r => (dv(r) == null ? null : r[tot] / scale - dv(r))), backgroundColor: TV_COLOR.rest },
        { ...bar, label: 'No delivery figure', data: rows.map(r => (dv(r) == null && r[tot] != null ? r[tot] / scale : null)), backgroundColor: TV_COLOR.none },
      ];
      const pct = tvRolling(days, dk, base).slice(first);
      datasets.push({ type: 'line', label: `Delivery %, ${TV_MA} sessions`, data: pct.map(v => v == null ? null : v * 100), yAxisID: 'y1',
        borderColor: TV_COLOR.line, borderWidth: 2, pointRadius: 0, tension: 0, order: 0, stack: 'line', spanGaps: false });
      yTitle = byValue ? 'Traded value, ₹ Cr' : 'Shares traded, Cr';
      fmt = v => fmtNum(v, byValue ? 0 : 1);
      extraScales = { y1: { position: 'right', grace: '5%', grid: { display: false }, title: { display: true, text: 'Delivery %' },
        ticks: { includeBounds: false, callback: v => `${fmtNum(v, 0)} %` } } };
      legend = [{ label: 'Delivered', color: TV_COLOR.deliv }, { label: 'Not delivered', color: TV_COLOR.rest },
        { label: 'No delivery figure', color: TV_COLOR.none }, { label: `Delivery % (${TV_MA} sessions, right axis)`, color: TV_COLOR.line, kind: 'line' }];
      footer = items => {
        const r = rows[items[0].dataIndex];
        const day = r[dk] != null && r[base] > 0 ? `day's delivery ${tvPct(r[dk] / r[base])}` : 'no delivery figure';
        return `${tvCrN(r.shares)} Cr shares · ₹${tvRs(r.value)} Cr · ${day}`;
      };
    }
    rxChart('tradedVolume', 'chartTradedVolume', 280, {
      type: 'bar',
      data: { labels: dates.map(fmtChartDate), datasets },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: { filter: item => item.raw != null, callbacks: {
          title: items => rxDate(dates[items[0].dataIndex]),
          label: c => ` ${c.dataset.label}: ${c.dataset.yAxisID === 'y1' ? `${fmtNum(c.raw, 1)} %` : fmt(c.raw)}`,
          ...(footer ? { footer } : {}),
        } } },
        scales: { x, y: { stacked: true, beginAtZero: true, title: { display: true, text: yTitle }, ticks: { callback: v => fmt(v) } }, ...extraScales },
      },
    });
    root.querySelector('[data-tv="legend"]').innerHTML = rxLegend(legend);
  };

  const drawShare = () => {
    if (!shareMonths.length) return;
    const labels = shareMonths.map(m => tvMonthShort(m.month));
    rxChart('tradedVolumeShare', 'chartTradedVolumeShare', 220, {
      type: 'line',
      data: { labels, datasets: TV_SHARE_KEYS.map(([k, label, color]) => ({
        label, data: shareMonths.map(m => (m[k] == null ? null : m[k] * 100)), borderColor: color, backgroundColor: color,
        borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0, spanGaps: false })) },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: { filter: item => item.raw != null, callbacks: {
          title: items => `${shareMonths[items[0].dataIndex].month.replace(/^FY \d+ /, '')} · ${shareMonths[items[0].dataIndex].days} sessions`,
          label: c => ` ${c.dataset.label}: ${fmtNum(c.raw, 1)} %`,
        } } },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0, autoSkip: true } },
          y: { beginAtZero: true, grace: '5%', title: { display: true, text: 'BSE\'s share' }, ticks: { callback: v => `${fmtNum(v, 0)} %` } },
        },
      },
    });
    root.querySelector('[data-tv="shareLegend"]').innerHTML = rxLegend(TV_SHARE_KEYS.map(([, label, color]) => ({ label: escHtml(label), color, kind: 'line' })));
  };

  draw();
  drawShare();
  const rerender = () => tvRender(el, ex, nseRows, bseRows, file);
  rxOnSeg(root, 'tvSheet', v => { TV_VIEW.sheetBy[ex] = v; rerender(); });
  rxOnSeg(root, 'tvSeg', v => { TV_VIEW.seg = v; rerender(); });
  rxOnSeg(root, 'tvRange', v => { TV_VIEW.range = v; draw(); });
  rxOnSeg(root, 'tvCashUnit', v => { TV_VIEW.cashUnit = v; rerender(); });
  rxOnSeg(root, 'tvFoMeasure', v => { TV_VIEW.foMeasure = v; rerender(); });
  root.querySelector('[data-tv-csv]')?.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([tvCsv(nseRows, bseRows, file)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `traded-volume-nse-bse-${last.date}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  RX_TAB_REFRESH.volume = () => { draw(); drawShare(); };
}
