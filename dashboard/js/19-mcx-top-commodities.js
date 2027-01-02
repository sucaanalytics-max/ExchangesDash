// dashboard/js/19-mcx-top-commodities.js — "Top commodities by month, MCX and NSE", on the MCX view's
// Commodities tab, last on it (the period tables of 19-mcx-commodity-ledger.js come first); moved from the
// Competition tab on 1 Jan 2027. Reads data/nse_commodity_daily.json through the Competition tab's ccLoad and helpers.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

const TC_VIEW = { metric: 'prem', month: null };   // month null = the latest
// Top commodities by month: MCX's top five and every underlying NSE competes in, each with a
// fixed colour (validated for colour-blind separation), the rest as Others
const CC_TOP_UNDS = ['crude', 'gold', 'natgas', 'silver', 'copper', 'electricity'];   // the stacks' order, as the colours were validated
const CC_TOP_ROWS = ['silver', 'gold', 'crude', 'natgas', 'copper', 'electricity'];   // the table's and legend's, as on the rest of the tab
const CC_TOP_COLORS = { crude: '#2a78d6', gold: '#eb6834', natgas: '#1baf7a', silver: '#eda100',
  copper: '#e87ba4', electricity: '#6250d6', others: '#9A9DA4' };
const CC_TOP_METRICS = [['prem', 'Options premium'], ['rev', 'Transaction revenue'], ['con', 'Contracts']];
let tcBuildSeq = 0;
// A shaded band behind the month shown in the table
const CC_TOP_BAND = {
  id: 'ccTopBand',
  beforeDatasetsDraw(chart, args, opts) {
    const x = chart.scales.x, area = chart.chartArea;
    if (!x || opts.index == null) return;
    const w = (area.right - area.left) / chart.data.labels.length;
    chart.ctx.save();
    chart.ctx.fillStyle = RX.modelBand;
    chart.ctx.fillRect(x.getPixelForValue(opts.index) - w / 2, area.top, w, area.bottom - area.top);
    chart.ctx.restore();
  },
};

// One underlying's value in a monthly period, for the top-commodities view: options premium
// (₹ Cr), transaction revenue (₹ Cr, p.ru) or contracts (futures + options); 'others' sums every
// underlying outside CC_TOP_UNDS, 'all' every underlying. null when unknown.
function ccTopVal(p, side, und, metric) {
  const cells = p[side] || {};
  const keys = und === 'all' ? Object.keys(metric === 'rev' ? (p.ru?.[side] || {}) : cells)
    : und === 'others' ? Object.keys(metric === 'rev' ? (p.ru?.[side] || {}) : cells).filter(k => !CC_TOP_UNDS.includes(k))
    : [und];
  let t = 0;
  for (const k of keys) {
    let v;
    if (metric === 'rev') {
      if (!p.ru || !p.ru[side]) return null;
      v = p.ru[side][k] || 0;
    } else if (metric === 'con') {
      const c = cells[k] || {};
      v = (c.f ? c.f[0] : 0) + (c.o ? c.o[0] : 0);
    } else {
      const c = cells[k] || {};
      v = c.o ? c.o[2] : 0;
    }
    if (v == null) return null;
    t += v;
  }
  return t;
}

// Sessions behind a period's figure: revenue counts only the days it could be split for
function ccTopDays(p, side, metric) {
  return metric === 'rev' ? (p.ru_days?.[side] ?? 0) : ccPeriodDays(p, metric);
}

// Per-session value in display units
function ccTopPer(p, side, und, metric) {
  const v = ccTopVal(p, side, und, metric), n = ccTopDays(p, side, metric);
  return v == null || !n ? null : v / n;
}

// Display unit for a chart whose largest stacked bar is `max` (per session, ₹ Cr or contracts)
function ccTopUnit(metric, max) {
  if (metric === 'con') return { k: 1e-5, axis: 'lakh contracts a session', fmt: v => `${ccCr(v)} lakh` };
  if (max < 1) return { k: 100, axis: '₹ lakh a session', fmt: v => `₹${ccCr(v)} lakh` };
  return { k: 1, axis: '₹ Cr a session', fmt: v => `₹${ccCr(v)} Cr` };
}

// Rank of `und` among every underlying an exchange traded in the period (1 = largest); null if none
function ccTopRank(p, side, und, metric) {
  const keys = Object.keys(metric === 'rev' ? (p.ru?.[side] || {}) : (p[side] || {}));
  const vals = keys.map(k => [k, ccTopVal(p, side, k, metric) || 0]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const i = vals.findIndex(([k]) => k === und);
  return i < 0 ? null : i + 1;
}

function ccTopTableHTML(doc, months, idx, metric) {
  const p = months[idx], prev = months[idx - 1];
  const money = metric !== 'con';
  const tot = side => ccTopPer(p, side, 'all', metric);
  const allM = tot('mcx'), allN = tot('nse');
  const unitM = ccTopUnit(metric, allM || 0), unitN = ccTopUnit(metric, allN || 0);
  const share = (q, und) => {
    if (!q || !money) return null;
    const n = ccTopVal(q, 'nse', und, metric), m = ccTopVal(q, 'mcx', und, metric);
    return n == null || m == null || n + m <= 0 ? null : n / (n + m);
  };
  const rank = r => (r == null ? '—' : r <= 5 ? `<b>#${r}</b>` : `#${r}`);
  const row = (und, label, cls = '') => {
    const m = ccTopPer(p, 'mcx', und, metric), n = ccTopPer(p, 'nse', und, metric);
    const solo = und !== 'all' && und !== 'others';
    const s = share(p, und);
    return `<tr${cls ? ` class="${cls}"` : ''}>
      <td class="rx-l"><i class="cc-sw" style="background:${CC_TOP_COLORS[und] || 'transparent'}"></i>${escHtml(label)}</td>
      <td>${m == null ? '—' : unitM.fmt(m * unitM.k)}</td><td>${m == null || !allM ? '—' : ccPct(m / allM)}</td><td>${solo ? rank(ccTopRank(p, 'mcx', und, metric)) : ''}</td>
      <td>${n == null ? '—' : unitN.fmt(n * unitN.k)}</td><td>${n == null || !allN ? '—' : ccPct(n / allN)}</td><td>${solo ? rank(ccTopRank(p, 'nse', und, metric)) : ''}</td>
      ${money ? `<td class="rx-hl">${ccPct(s)}</td>${ccPp(s, prev && s != null ? share(prev, und) : null)}` : ''}
    </tr>`;
  };
  const body = CC_TOP_ROWS.map(k => row(k, ccLabel(doc, k))).join('') + row('others', 'Others') + row('all', 'All commodities', 'rx-sub');
  return `<div class="rx-scroll"><table class="rx-table mco-t">
    <thead>
      <tr><th scope="col" class="rx-l" rowspan="2">Underlying</th>
        <th scope="colgroup" colspan="3" class="rx-c">MCX</th><th scope="colgroup" colspan="3" class="rx-c">NSE</th>
        ${money ? '<th scope="col" rowspan="2" class="rx-hl">NSE share</th><th scope="col" rowspan="2">vs month before</th>' : ''}</tr>
      <tr><th scope="col">A session</th><th scope="col" title="Share of the exchange's own total">Mix</th><th scope="col" title="Rank among every underlying the exchange traded">Rank</th>
        <th scope="col">A session</th><th scope="col" title="Share of the exchange's own total">Mix</th><th scope="col" title="Rank among every underlying the exchange traded">Rank</th></tr>
    </thead>
    <tbody>${body}</tbody>
  </table></div>`;
}

// Fills #mcxTopCommodities on the Commodities tab
async function buildMcxTopCommodities() {
  const root = document.getElementById('mcxTopCommodities');
  if (!root) return;
  const seq = ++tcBuildSeq;
  try {
    await ccLoad();
  } catch (err) {
    console.error('Top commodities failed to load:', err);
    if (!CC_DATA.doc) return;   // the commodity tables above say the file didn't load
  }
  if (seq !== tcBuildSeq || currentExchange !== 'mcx') return;   // rebuilt or switched away while loading
  const doc = CC_DATA.doc;
  if (!(doc.monthly || []).some(p => p.days > 0)) { root.innerHTML = ''; return; }
  const q = k => root.querySelector(`[data-cc="${k}"]`);
  root.innerHTML = rxPanel({ title: 'Top commodities by month, MCX and NSE', meta: '<span data-cc="topmeta"></span>',
      right: rxSeg('ccTop', CC_TOP_METRICS, TC_VIEW.metric, 'Measure'),
      body: `<div class="rx-pb">
          ${rxLegend(CC_TOP_ROWS.map(k => ({ label: escHtml(ccLabel(doc, k)), color: CC_TOP_COLORS[k] })).concat([{ label: 'Others', color: CC_TOP_COLORS.others }]))}
          <div class="cc-top-grid">
            <div><h3 class="cc-top-h">MCX <span class="rx-meta" data-cc="topunitM"></span></h3>${rxCanvas('chartCcTopMcx')}</div>
            <div><h3 class="cc-top-h">NSE <span class="rx-meta" data-cc="topunitN"></span></h3>${rxCanvas('chartCcTopNse')}</div>
          </div>
          <div class="cc-top-bar"><label class="cc-top-pick">Month <select class="rx-in cc-top-sel" data-cc="topsel" aria-label="Month shown in the table"></select></label>
            <h3 class="cc-top-h" data-cc="toptitle"></h3></div>
        </div>
        <div data-cc="toptable"></div>`,
      foot: 'Each chart has its own scale: NSE\'s volumes are a small fraction of MCX\'s. Pick a month, or click it on either chart, to show it in the table.',
      how: rxHow('How this is worked out', `<ul>
        <li>Averages per session in each month, over sessions with both exchanges' figures. Rank is among every underlying the exchange traded that month (top five in bold); mix is the share of the exchange's own total.</li>
        <li><b>Transaction revenue</b> is at standard rates: NSE's priced on its commodity charges (Competition tab); MCX's is its reported futures and options transaction revenue for each day, split across underlyings by their share of futures notional and options premium.</li>
        <li><b>Contracts</b> are each exchange's own count (futures and options), not comparable across exchanges, as contract sizes differ, so they carry no NSE share.</li>
        <li><b>Others:</b> MCX's zinc, aluminium, lead, nickel, steel, agri and indices; NSE's Brent crude.</li></ul>`) });

  const draw = () => {
    const metric = TC_VIEW.metric;
    const months = (doc.monthly || []).filter(p => p.days > 0);
    const metricText = CC_TOP_METRICS.find(m => m[0] === metric)[1].toLowerCase();
    if (!months.length) return;
    const lastDay = doc.daily[doc.daily.length - 1].date, lastMonth = months[months.length - 1].month;
    const toDate = i => i === months.length - 1 && lastDay.slice(0, 7) === lastMonth && mcoOpenDays(lastDay, mcoPeriodEnd(lastDay, 'm')) > 0;
    const sel = q('topsel');
    if (metric === 'rev' && !months.some(p => p.ru)) {
      q('topmeta').textContent = 'Revenue per underlying arrives with the next data update';
      q('toptable').innerHTML = '';
      q('toptitle').textContent = '';
      sel.parentElement.hidden = true;
      ['ccTopMcx', 'ccTopNse'].forEach(k => { if (charts[k]) { charts[k].destroy(); delete charts[k]; } });
      return;
    }
    sel.parentElement.hidden = false;
    let idx = months.findIndex(p => p.month === TC_VIEW.month);
    if (idx < 0) idx = months.length - 1;
    // The month picker, latest first; the selected month stands on a shaded band
    sel.innerHTML = months.map((p, i) => `<option value="${p.month}"${i === idx ? ' selected' : ''}>${ccMonthLabel(p.month)}${toDate(i) ? ' to date' : ''}</option>`).reverse().join('');
    const series = CC_TOP_UNDS.concat(['others']);   // crude, the largest, at the base of each bar
    const drawSide = (side, key, canvas, unitEl) => {
      const per = months.map(p => ccTopPer(p, side, 'all', metric) || 0);
      const unit = ccTopUnit(metric, Math.max(0, ...per));
      q(unitEl).textContent = unit.axis;
      const sets = series.map(und => ({
        label: und === 'others' ? 'Others' : ccLabel(doc, und),
        und,
        data: months.map(p => { const v = ccTopPer(p, side, und, metric); return v == null ? null : v * unit.k; }),
        backgroundColor: CC_TOP_COLORS[und],
        borderColor: '#FFFFFF', borderWidth: { top: 1 }, borderSkipped: 'bottom',
        stack: 's',
      })).filter(ds => ds.data.some(v => v));
      rxChart(key, canvas, 240, {
        type: 'bar',
        data: { labels: months.map(p => ccMonthLabel(p.month)), datasets: sets },
        options: {
          interaction: { mode: 'index', intersect: false },
          onHover: (evt, els, chart) => { chart.canvas.style.cursor = els.length ? 'pointer' : ''; },
          onClick: (evt, els, chart) => {
            const hit = chart.getElementsAtEventForMode(evt, 'index', { intersect: false }, false)[0];
            if (!hit) return;
            TC_VIEW.month = months[hit.index].month;
            draw();
          },
          plugins: { ccTopBand: { index: idx }, tooltip: {
            itemSort: (a, b) => (b.raw || 0) - (a.raw || 0),
            filter: item => item.raw > 0,
            callbacks: {
              title: items => `${ccMonthLabel(months[items[0].dataIndex].month)}${toDate(items[0].dataIndex) ? ' to date' : ''}`,
              label: ctx => {
                const total = per[ctx.dataIndex] * unit.k;
                return ` ${ctx.dataset.label}: ${unit.fmt(ctx.raw)}${total ? ` · ${ccPct(ctx.raw / total)}` : ''}`;
              },
              footer: items => {
                const p = months[items[0].dataIndex];
                return `All: ${unit.fmt(per[items[0].dataIndex] * unit.k)} a session · ${ccTopDays(p, side, metric)} sessions`;
              },
            } } },
          scales: {
            x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 9, maxRotation: 0, autoSkip: true } },
            y: { stacked: true, min: 0, ticks: { callback: v => (v === 0 ? '0' : fmtNum(v, v >= 10 ? 0 : v >= 1 ? 1 : 2)) } },
          },
        },
        plugins: [CC_TOP_BAND],
      });
    };
    drawSide('mcx', 'ccTopMcx', 'chartCcTopMcx', 'topunitM');
    drawSide('nse', 'ccTopNse', 'chartCcTopNse', 'topunitN');
    const p = months[idx];
    q('topmeta').textContent = `${metricText} · ${ccMonthLabel(months[0].month)} to ${ccMonthLabel(months[months.length - 1].month)}`;
    // The heading names the month too (it is also in the picker), so it reads on its own
    q('toptitle').textContent = `${ccMonthLabel(p.month)}${toDate(idx) ? ' to date' : ''}, ${metricText} a session${idx > 0 && metric !== 'con' ? ` · NSE share against ${ccMonthLabel(months[idx - 1].month)}` : ''}`;
    q('toptable').innerHTML = ccTopTableHTML(doc, months, idx, metric);
  };

  draw();
  rxOnSeg(root, 'ccTop', v => { TC_VIEW.metric = v; draw(); });
  q('topsel').addEventListener('change', e => { TC_VIEW.month = e.target.value; draw(); });
  mclOnShow('top', draw);
}
