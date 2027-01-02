// dashboard/js/19-mcx-commodity-split.js — the MCX view's Commodities tab: each commodity's change in revenue
// between two periods split into volume (barrels, mmBtu, kilograms traded) and price (what each unit
// carried: the futures price, or the option premium). Drawn inside the tab's top panel by
// drawMcxCommodityOverview (19-mcx-commodity-overview.js), for the periods and segment picked there.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.
//
// Quantities are `mq` in data/nse_commodity_daily.json (contracts × lot size, mcx_quantities in
// scripts/nse_commodity_pipeline.py). Lots can't be used: GOLD is 1 kg and GOLDM 100 g, so a move from
// one to the other would read as a change in price.

// How each commodity's quantity and its price or premium are shown: units ÷ q and ₹ per `per` units
const MCV_UNITS = {
  silver: { q: 1e3, qty: 'tonnes', per: 1, unit: 'kg' },
  gold: { q: 1e3, qty: 'tonnes', per: 0.01, unit: '10 g' },
  crude: { q: 1e6, qty: 'mn barrels', per: 1, unit: 'barrel' },
  natgas: { q: 1e6, qty: 'mn mmBtu', per: 1, unit: 'mmBtu' },
  copper: { q: 1e3, qty: 'tonnes', per: 1, unit: 'kg' },
};
const MCV_VOLUME = RX.model;
const MCV_PRICE = RX.rev;

// Revenue (₹ Cr) and quantity a session over `rows` (mcoRows) for one commodity: { f: [rev, qty], o: [rev, qty] }.
// null when a session has no quantity for a commodity that traded (a file from before `mq`)
function mcvAverage(rows, com, mcxRev, und) {
  const sum = { f: [0, 0, 0], o: [0, 0, 0] };   // revenue, quantity, and what the exchange charges on (₹ Cr)
  for (const r of rows) {
    const day = com.get(r.date), c = day && day.mcx[und], rev = mcxRev.get(r.date);
    if (!c) continue;
    const q = day.mq && day.mq[und];
    if (!q) return null;
    const k = mclRates(day.mcx, rev.fut_rev, rev.opt_rev);
    if (c.f) { sum.f[0] += (k.fut || 0) * c.f[1]; sum.f[1] += q[0]; sum.f[2] += c.f[1]; }
    if (c.o) { sum.o[0] += (k.opt || 0) * (c.o[2] || 0); sum.o[1] += q[1]; sum.o[2] += c.o[2] || 0; }
  }
  const n = rows.length || 1;
  return { f: sum.f.map(v => v / n), o: sum.o.map(v => v / n) };
}

// One segment's change, b − a with a and b = [revenue, quantity, value] a session, as
//   volume  change in quantity × average revenue per unit
// + price   change in revenue per unit × average quantity
// Nothing traded in one of the two: there is no price to compare, so all of it is volume.
function mcvEffects(a, b) {
  if (!a[1] || !b[1]) return { volume: b[0] - a[0], price: 0 };
  const pa = a[0] / a[1], pb = b[0] / b[1];
  return { volume: (b[1] - a[1]) * (pa + pb) / 2, price: (pb - pa) * (a[1] + b[1]) / 2 };
}

// The split between p.before and p.now (mcoPeriods) for a segment: { by: { und: { volume, price, segs } }, volume,
// price }, segs giving each segment's { before, now } averages. null while the file has no quantities.
// "Others" (zinc, lead, electricity, indices …) have no common unit and are not split.
function mcvSplit(p, commodityDaily, mcxDaily, seg) {
  const com = new Map((commodityDaily || []).filter(r => r.mcx).map(r => [r.date, r]));
  const rev = new Map((mcxDaily || []).map(r => [r.date, r]));
  const out = { by: {}, volume: 0, price: 0 };
  for (const u of Object.keys(MCV_UNITS)) {
    const a = mcvAverage(p.before.rows, com, rev, u), b = mcvAverage(p.now.rows, com, rev, u);
    if (!a || !b) return null;
    const one = { volume: 0, price: 0, segs: {} };
    for (const [k, skip] of [['o', 'futures'], ['f', 'options']]) {
      if (seg === skip || !(a[k][1] || b[k][1])) continue;
      const e = mcvEffects(a[k], b[k]);
      one.volume += e.volume;
      one.price += e.price;
      one.segs[k] = { before: a[k], now: b[k] };
    }
    out.by[u] = one;
    out.volume += one.volume;
    out.price += one.price;
  }
  return out;
}

// Commodities whose options expiries differ by more than a quarter between the two periods. Trading in
// an option peaks on its expiry day at very little premium, so such a pair is not like for like
function mcvExpiryGaps(p, seg) {
  if (seg === 'futures') return [];
  const listed = und => MCX_OPTIONS_EXPIRIES[und][0] <= p.before.rows[0].date;   // natural gas's list starts in Jan 2026
  return MCL_COMMODITIES.filter(listed).map(und => {
    const n = rows => rows.filter(r => MCX_OPTIONS_EXPIRIES[und].includes(r.date)).length;
    return { und, now: n(p.now.rows), before: n(p.before.rows) };
  }).filter(g => Math.abs(g.now - g.before) > 0.25 * Math.max(g.now, g.before));
}

// The reading: how much of the change was volume and how much price, and the commodities behind each
function mcvReadHTML(split, seg, name) {
  const what = { volume: 'volumes', price: seg === 'options' ? 'premiums' : seg === 'futures' ? 'prices' : 'prices and premiums' };
  const said = key => {
    const v = split[key];
    return Math.abs(v) < 0.005 ? `${what[key]} made no difference` : `${v > 0 ? 'higher' : 'lower'} ${what[key]} ${v > 0 ? 'added' : 'took off'} ${mcoCr(v)}`;
  };
  const behind = (key, label) => {
    const xs = Object.keys(split.by).map(u => ({ u, v: split.by[u][key] }))
      .filter(x => Math.abs(x.v) >= 0.05 && x.v > 0 === split[key] > 0).sort((x, y) => Math.abs(y.v) - Math.abs(x.v)).slice(0, 2);
    return xs.length ? ` ${label}: mostly ${mcoJoin(xs.map(x => `${name(x.u).toLowerCase()} (${mcoSigned(x.v)})`))}.` : '';
  };
  const keys = Math.abs(split.price) > Math.abs(split.volume) ? ['price', 'volume'] : ['volume', 'price'];   // the larger first
  const head = keys.map(said).join('; ');
  return `<b>${head.charAt(0).toUpperCase()}${head.slice(1)}.</b>${keys.map(k => behind(k, k === 'price' ? 'Price' : 'Volume')).join('')}`
    .replace(/ (?=%|Cr)/g, '\u00a0');
}

// "₹150 → ₹113" under a change in %
function mcvCell(before, now, digits, prefix) {
  if (!before || !now) return '<td>—</td>';
  const d = now / before - 1, n = v => `${prefix}${fmtNum(v, digits(v))}`;
  return `<td>${mcoPct(d)}<small class="mcv-was">${n(before)} → ${n(now)}</small></td>`;
}

function mcvTableHTML(split, seg, name) {
  const segs = [['o', 'Options', 'futures'], ['f', 'Futures', 'options']].filter(s => s[2] !== seg);
  const amount = v => `<td class="${+v.toFixed(2) > 0 ? 'rx-up' : +v.toFixed(2) < 0 ? 'rx-dn' : ''}">${mcoSigned(v)}</td>`;
  const digits = v => (v >= 100 ? 0 : v >= 10 ? 1 : 2);
  const body = Object.keys(MCV_UNITS).map(u => {
    const s = split.by[u], m = MCV_UNITS[u];
    const cells = segs.map(([k], i) => {
      const g = s.segs[k];
      if (!g) return '<td>—</td><td>—</td>';
      const per = x => (x[1] ? x[2] * 1e7 / x[1] * m.per : 0);
      const cell = mcvCell(g.before[1] / m.q, g.now[1] / m.q, digits, '') + mcvCell(per(g.before), per(g.now), digits, '₹');
      return i ? cell.replace('<td', '<td class="mco-g"') : cell;
    }).join('');
    return `<tr><td class="rx-l">${escHtml(name(u))}<small class="mcv-was">${m.qty} · ₹ per ${m.unit}</small></td>${amount(s.volume)}${amount(s.price)}${
      cells.replace('<td', '<td class="mco-g"')}</tr>`;
  }).join('');
  return `<div class="rx-scroll"><table class="rx-table mco-t mcv-t">
    <thead><tr><th scope="col" class="rx-l" rowspan="2">Commodity</th><th scope="colgroup" colspan="2" class="rx-c">Change due to, ₹ Cr</th>${
      segs.map(s => `<th scope="colgroup" colspan="2" class="rx-c mco-g">${s[1]}</th>`).join('')}</tr>
      <tr><th scope="col">Volume</th><th scope="col">Price</th>${
      segs.map(s => `<th scope="col" class="mco-g">Traded a session</th><th scope="col">${s[0] === 'o' ? 'Premium' : 'Price'} per unit</th>`).join('')}</tr></thead>
    <tbody>${body}<tr class="rx-sub"><td class="rx-l">All five</td>${amount(split.volume)}${amount(split.price)}<td colspan="${segs.length * 2}" class="mco-g"></td></tr></tbody>
  </table></div>`;
}

// The split's part of the top panel, below "What moved MCX": '' when there is nothing to say
function mcvChartHTML(split) {
  return `<h3 class="cc-top-h">Volume or price? <span class="rx-meta">each commodity's change, ₹ Cr a session</span></h3>${split
    ? `${rxLegend([{ label: 'Volume: quantity traded', color: MCV_VOLUME }, { label: 'Price: what each unit carried', color: MCV_PRICE }])}${rxCanvas('chartMcvSplit')}`
    : '<p class="rx-foot">Starts with the next daily update, which adds the quantity traded for every session.</p>'}`;
}

function mcvDetailHTML(split, p, seg, name) {
  if (!split) return '';
  const gaps = mcvExpiryGaps(p, seg);
  return `<div class="rx-pb mcv-read"><p class="mco-read">${mcvReadHTML(split, seg, name)}</p>${gaps.length ? `<p class="cc-gap"><b>Not like for like:</b> ${
    mcoJoin(gaps.map(g => `${name(g.und).toLowerCase()} had ${g.now} options ${g.now === 1 ? 'expiry' : 'expiries'} against ${g.before}`))
    }. Options trade most on expiry day, at little premium, so volume reads high and price low where there are more.</p>` : ''}</div>${mcvTableHTML(split, seg, name)}`;
}

const MCV_HOW = `<li><b>Volume or price:</b> revenue is the quantity traded × what each unit carried × MCX's fee. Volume is the change in quantity (barrels, mmBtu, kilograms: contracts × lot size) at the two periods' average revenue per unit; price is the change in revenue per unit at the average quantity. The two add up to the commodity's change. For futures, "price" is the commodity's own price; for options it is the premium, which also moves with volatility, time to expiry and the strikes traded. Others have no common unit and are not split.</li>`;

function mcvDraw(split, name) {
  if (!split) return;
  const keys = Object.keys(MCV_UNITS);
  const set = (label, key, color) => ({ label, data: keys.map(u => split.by[u][key]), backgroundColor: color, minBarLength: 1, maxBarThickness: 34, categoryPercentage: 0.72, barPercentage: 0.94 });
  rxFixHeight(rxChart('mcvSplit', 'chartMcvSplit', 230, {
    type: 'bar',
    data: { labels: keys.map(u => name(u).split(' ')), datasets: [set('Volume', 'volume', MCV_VOLUME), set('Price', 'price', MCV_PRICE)] },
    options: {
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: 16, bottom: 4 } },
      plugins: { mcvBarText: {}, tooltip: { callbacks: { title: i => name(keys[i[0].dataIndex]), label: c => ` ${c.dataset.label}: ${mcoSigned(c.raw)} Cr a session`,
        footer: i => `Together: ${mcoSigned(i.reduce((a, c) => a + c.raw, 0))} Cr` } } },
      scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, keepAll: true } },
        y: { grace: '12%', ticks: { maxTicksLimit: 6 }, title: { display: true, text: '₹ Cr a session' } } },
    },
    plugins: [MCV_BAR_TEXT],
  }));
}

// Each bar's figure at its end: above a rise, below a fall
const MCV_BAR_TEXT = {
  id: 'mcvBarText',
  afterDatasetsDraw(chart) {
    const ctx = chart.ctx;
    ctx.save();
    ctx.fillStyle = RX.ink;
    ctx.textAlign = 'center';
    chart.data.datasets.forEach((d, j) => chart.getDatasetMeta(j).data.forEach((b, i) => {
      ctx.font = `600 ${b.width < 24 ? 9.5 : 11}px ${RX_FONT}`;
      const down = d.data[i] < 0;
      if (b.width < 24) {   // narrow: each figure grows away from its neighbour; the smallest stay in the table and tooltip
        if (Math.abs(d.data[i]) < 0.05) return;
        ctx.textAlign = j ? 'left' : 'right';
      }
      const x = b.width < 24 ? b.x + (j ? -1 : 1) * b.width / 2 : b.x;
      ctx.textBaseline = down ? 'top' : 'bottom';
      ctx.fillText(mcoSigned(d.data[i]), x, b.y + (down ? 3 : -3));
    }));
    ctx.restore();
  },
};
