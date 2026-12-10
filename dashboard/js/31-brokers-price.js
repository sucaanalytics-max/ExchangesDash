// dashboard/js/31-brokers-price.js — Brokers → Regression (price vs ADR): each broker's share
// price against a moving average (DMA) of its published daily ADR, laid out as the exchanges'
// Regression tab (js/13-regression.js buildShareAnalysis; AB, 10 Dec 2026), top to bottom:
// - the answer: price vs the regression's fair value, and price ÷ ADR-DMA against its mean
//   (a gauge from −2σ to +2σ), with "How this model works";
// - the model checks (shareChecksHTML);
// - one control bar: ADR basis, DMA, extra lag, period or a "fit from" date, R² by DMA;
// - Regression: share price vs fair value, with the close ÷ model − 1 strip under it;
// - Regression: actual ÷ fair value (A/B), with the mean and ±1σ / ±2σ of the in-fit days;
// - Ratio: price ÷ ADR-DMA (mean, ±1σ / ±2σ) beside the Regression fit: ADR-DMA → price scatter;
//   (titles name the Valuation Model method each chart belongs to, as on the exchanges' tab);
// - Price and ADR-DMA, indexed to 100 at the start;
// - then, brokers only, the relationship in every period (one row per period), with each
//   period's A/B now, its mean, σ and z (brkAbSummary; the 8 Dec 2026 workbook's Summary sheet).
// The regression is ExchangesDash's own (computeShareModel in js/13-regression.js: a close
// paired with the ADR-DMA to the session before, an extra lag on request, Newey-West t,
// holdout, fair-value gate). ADR is the engine's sb_daily_revenue summed per day; prices are
// sb_share_prices `close` (split- and bonus-adjusted, not dividend-adjusted: dividends have
// nothing to do with ADR). A DMA that includes a projected day is drawn but kept out of the
// bands and the fit, as computeShareModel does for modelled days.

const BRK_PRICE_DMAS = [20, 30, 45, 60];
const BRK_PRICE_LAGS = [0, 45, 60, 90];
const BRK_PRICE_PERIODS = [['3m', '3 M', 3], ['6m', '6 M', 6], ['1y', '1 Y', 12], ['2y', '2 Y', 24], ['3y', '3 Y', 36], ['5y', '5 Y', 60]];
// A period counts as covered when the first paired day is at most this many days after its start
const BRK_PRICE_SLACK_DAYS = 10;
// A period whose paired data start later still shows when they cover this share of it, labelled "from <date>"
const BRK_PRICE_MIN_COVER = 0.85;

// period: until one is picked, 1 Y or the longest period the data covers; from: a "fit from" date
// (ISO) that takes over from the period buttons, as the exchanges' Range does
BRK.priceView = { basis: 'cons', dma: 45, custom: false, lag: 0, period: '1y', picked: false, from: null };

function brkPriceBases() {
  const net = BRK_BROKER_BASIS[BRK_BROKER.id];
  return [['cons', net ? 'Consolidated (net)' : 'Consolidated'], ['broking', net ? 'Broking (net)' : 'Broking'],
    ['mtf', (BRK.daily?.rows || []).some(r => r.segment === 'mtf_nii') ? 'MTF (NII)' : 'MTF']];
}

// Daily ADR of a basis from the run's sb_daily_revenue rows. A day counts once every
// segment of the basis has a row; commodities count as zero before their first
// published day (Groww started them later). The series starts once the other
// segments are all published and ends at the last day every segment has (MTF
// stops earlier than the rest when its source is late).
function brkAdrSeries(daily, basis) {
  const mtf = daily.some(r => r.segment === 'mtf_nii') ? 'mtf_nii' : 'mtf_gross';
  const segs = basis === 'mtf' ? [mtf] : basis === 'broking' ? ['fo', 'cash', 'comm'] : ['fo', 'cash', 'comm', mtf];
  const by = Object.fromEntries(segs.map(s => [s, new Map()]));
  daily.forEach(r => { if (by[r.segment] && r.revenue_cr != null) by[r.segment].set(r.trade_date, r); });
  const days = s => [...by[s].keys()].sort();
  const required = segs.filter(s => s !== 'comm');
  if (required.some(s => !by[s].size)) return { rows: [], segs };
  const start = required.map(s => days(s)[0]).sort().pop();
  const end = segs.filter(s => by[s].size).map(s => days(s).slice(-1)[0]).sort()[0];
  const commFirst = by.comm && by.comm.size ? days('comm')[0] : null;
  const rows = [];
  [...new Set(required.flatMap(days))].sort().forEach(d => {
    if (d < start || d > end || required.some(s => !by[s].has(d))) return;
    if (commFirst && d >= commFirst && !by.comm.has(d)) return;
    const parts = segs.map(s => by[s].get(d)).filter(Boolean);
    rows.push({ date: d, revenue_cr: parts.reduce((a, r) => a + r.revenue_cr, 0), modelled: parts.some(r => r.regime !== 'actual') });
  });
  return { rows, segs, start, end };
}

// "2026-10-30" minus n months
function brkMonthsBack(iso, months) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

// The model for one period, or from a date: { status: 'ok', model, start, view } or { status: 'short', from }.
// months: the period's length; lag: the extra lag in sessions (computeShareModel's extraLag); from: a "fit from"
// date (ISO) that replaces the period: the fit and the charts start there, or at the first paired day if that is
// later (clamped: true, as the exchanges' Range is held at the regression start).
function brkPriceModel(adr, prices, dma, months, lag = 0, from = null) {
  if (!adr.rows.length || !prices.length) return { status: 'short', from: null };
  // A close is paired with the ADR-DMA of the session before it, so prices stop one session after the ADR does
  const lastRev = adr.rows[adr.rows.length - 1].date;
  const next = prices.find(p => p.date > lastRev);
  const px = prices.filter(p => p.date <= lastRev || (next && p.date === next.date));
  if (!px.length) return { status: 'short', from: null };
  const start = from || brkMonthsBack(px[px.length - 1].date, months);
  const model = computeShareModel({ series: px, regression_start: start, revenue_daily: adr.rows }, dma, lag);
  const first = model && model.series.length ? model.series[0].date : null;
  if (!model || !first) return { status: 'short', from: first };
  if (from) {
    const s = first > from ? first : from;
    return { status: 'ok', model, start: s, view: model.series.filter(r => r.date >= s), clamped: first > from };
  }
  const slack = new Date(start + 'T00:00:00Z');
  slack.setUTCDate(slack.getUTCDate() + BRK_PRICE_SLACK_DAYS);
  if (first <= slack.toISOString().slice(0, 10)) return { status: 'ok', model, start, view: model.series.filter(r => r.date >= start) };
  // Paired data start after the window does (the ADR history is shorter than the period): show the period from the
  // first paired day when that still covers most of the window, and say so; otherwise it is not covered.
  const end = px[px.length - 1].date, span = (a, b) => (new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5;
  const cover = span(first, end) / span(start, end);
  if (cover < BRK_PRICE_MIN_COVER) return { status: 'short', from: first, cover };
  return { status: 'ok', model, start: first, view: model.series, partial: { from: first, cover, months: span(first, end) / 30.44 } };
}

// Actual ÷ regression (A/B) for the period's rows, as the exchanges' Regression tab draws it
// (shareAbSeries / shareAbStats in js/13-regression.js): each close ÷ the regression's fitted
// price that day, with the mean and population σ of A/B over the in-fit days (a day whose
// ADR-DMA includes a projected day is drawn but left out). { ab: per row, null where there is
// no fitted price; st: { mean, sd, n }; last: the latest A/B row }, or null when the fair value
// is withheld (the gate failed, so no fitted prices) or fewer than 2 days are in the fit.
function brkAbView(rows, start) {
  const all = shareAbSeries(rows);
  const st = shareAbStats(all, start);
  if (!all.length || !st) return null;
  const byDate = new Map(all.map(r => [r.date, r.ab]));
  return { ab: rows.map(r => (byDate.has(r.date) ? byDate.get(r.date) : null)), st, last: all[all.length - 1] };
}

// A/B for one period's model (brkPriceModel's result), for the Relationship by period table, the
// 8 Dec 2026 workbook's Summary sheet: brkAbView over the period's view, plus the latest day's z.
// The latest day may include projected ADR (in_fit false); it is shown, as on the A/B chart.
// { rows, st, last, z } or { why } when the period has no fair value.
function brkAbSummary(res) {
  if (!res || res.status !== 'ok' || !res.model) return { why: 'insufficient history' };
  const m = res.model;
  if (!m.meth || !m.meth.fair_value_supported) {
    return { why: (m.meth && m.meth.gate_reasons && m.meth.gate_reasons.length) ? m.meth.gate_reasons.join('; ') : 'the fit does not pass the significance checks' };
  }
  const v = brkAbView(res.view, res.start);
  if (!v) return { why: 'fewer than 2 in-fit sessions with a fair value' };
  return { rows: shareAbSeries(res.view), st: v.st, last: v.last, z: v.st.sd > 0 ? (v.last.ab - v.st.mean) / v.st.sd : null };
}

const brkAbX = v => `${fmtNum(v, 2)}×`;
const brkSigma = z => (z == null ? '—' : `${z >= 0 ? '+' : '−'}${Math.abs(z).toFixed(1)}σ`);

// The answer at the top, as the exchanges' shareHeroHTML: price vs the fair value (with the holdout's error
// for context), the equation and the fit; beside it, price ÷ ADR-DMA against its mean on a ±2σ gauge.
// d: the model, rows: the rows shown (from `start`), fit: { label, from }, dma / lag: the controls.
function brkPriceHeroHTML(d, rows, start, fitLabel, dma, lag, basisLabel) {
  const last = rows[rows.length - 1], price = last.price, fv = last.price_pred;
  const m = d.meth, h = m && m.holdout;
  const inFit = rows.filter(r => r.in_fit);
  const fitSpan = inFit.length ? `${rxDate(inFit[0].date)} – ${rxDate(inFit[inFit.length - 1].date)}` : `from ${rxDate(start)}`;
  const lagTxt = 1 + lag === 1 ? 'one session' : `${1 + lag} sessions`;
  const eq = `Price = ${d.reg.slope.toFixed(2)} × ADR-DMA${dma}[t−${1 + lag}] ${d.reg.intercept >= 0 ? '+' : '−'} ${fmtNum(Math.abs(d.reg.intercept), 2)}`;
  let main;
  if (fv != null && price) {
    const gap = price / fv - 1;
    const word = gap >= 0 ? 'above' : 'below';
    let ctx = '';
    if (h && !h.beats_naive) ctx = `The model loses to “price unchanged” out of sample (${h.mape_pct.toFixed(1)} % vs ${h.naive_mape_pct.toFixed(1)} % error): read the gap as context, not a signal.`;
    else if (h && Math.abs(gap * 100) < h.mape_pct) ctx = `Inside the model’s ${h.mape_pct.toFixed(1)} % out-of-sample error, so not a signal on its own.`;
    else if (h) ctx = `Wider than the model’s ${h.mape_pct.toFixed(1)} % out-of-sample error.`;
    main = `<div class="rx-lbl">Price vs ADR fair value</div>
      <div class="rx-hero-v">${rxRupee(price)} <small>vs fair value</small> ${rxRupee(fv)}</div>
      <div class="rx-hero-line">Price is <strong>${Math.abs(gap * 100).toFixed(1)} % ${word}</strong> the model. <span class="rx-foot" style="font-size:13px">${ctx}</span></div>`;
  } else {
    const why = m && m.gate_reasons && m.gate_reasons.length ? m.gate_reasons.join('; ') : 'the fit does not pass the significance checks';
    main = `<div class="rx-lbl">Price vs ADR fair value</div>
      <div class="rx-hero-v">${rxRupee(price)} <small>· fair value withheld</small></div>
      <div class="rx-hero-line">No fair value for ${escHtml(fitLabel)}: ${escHtml(why)}.</div>`;
  }
  main += `<div class="rx-mono">${eq}</div>
    <p class="rx-foot" style="margin-top:3px">n ${fmtNum(d.n, 0)} sessions · fitted over ${fitSpan} (${escHtml(fitLabel)}) · ADR ${escHtml(basisLabel)}, lagged ${lagTxt} · R² ${d.reg.r_squared.toFixed(2)}, r ${d.reg.pearson_r.toFixed(2)} (in-sample) · close ${rxDate(last.date)}</p>`;

  const rs = shareRatioStats(rows, start);
  let side = '';
  if (rs && rs.sd > 0 && last.rev_ma > 0) {
    const ratio = price / last.rev_ma;
    const z = (ratio - rs.mean) / rs.sd;
    const where = z <= -1 ? 'low against' : z >= 1 ? 'high against' : 'near';
    const pin = Math.max(0, Math.min(100, (z + 2) / 4 * 100));
    side = `<div class="rx-lbl">Price ÷ ADR-DMA${dma}</div>
      <div class="rx-hero-v">${fmtNum(ratio, 1)} <small>mean ${fmtNum(rs.mean, 1)} · σ ${fmtNum(rs.sd, 2)}</small></div>
      <div class="rx-hero-line">${z >= 0 ? '+' : '−'}${Math.abs(z).toFixed(1)} σ: <strong>${where}</strong> its average over the fit</div>
      <div class="rx-gauge" role="img" aria-label="Ratio at ${z >= 0 ? 'plus' : 'minus'} ${Math.abs(z).toFixed(1)} standard deviations, on a scale from minus 2 to plus 2">
        <div class="rx-gauge-track"><div style="background:#C9D6F3"></div><div style="background:#EAF0FB"></div><div style="background:#EAF0FB"></div><div style="background:#C9D6F3"></div></div>
        <div class="rx-gauge-mid"></div>
        <div class="rx-gauge-pin" style="left:${pin.toFixed(1)}%"></div>
      </div>
      <div class="rx-gauge-axis"><span>−2σ ${fmtNum(rs.mean - 2 * rs.sd, 1)}</span><span>mean</span><span>+2σ ${fmtNum(rs.mean + 2 * rs.sd, 1)}</span></div>
      <p class="rx-foot" style="margin-top:6px">At the average ratio the price would be ${rxRupee(rs.mean * last.rev_ma)} (ADR-DMA${dma} ${rxCr(last.rev_ma, 2)}${last.in_fit ? '' : ', includes projected ADR'}).</p>`;
  }

  const how = rxHow('How this model works', `<ul>
    <li>Each close is paired with the ${dma}-session average of the broker's daily ADR (${escHtml(basisLabel)}, the engine's published figures) up to the previous session${lag ? `, shifted back a further ${lag} sessions` : ''}.</li>
    <li>The fit is ordinary least squares over ${escHtml(fitLabel)}. R² and r describe that same window (in-sample), as do the price ÷ ADR-DMA mean and σ. Days whose DMA includes a projected ADR day are drawn faint and left out of the fit and the bands.</li>
    <li>The period buttons re-fit on their span; a "fit from" date re-fits on the sessions from that date (the DMA still runs over every ADR day before it).</li>
    <li>Slope significance uses Newey-West standard errors (bandwidth 1.3·√n), which allow for the autocorrelation Durbin-Watson measures.</li>
    <li>Holdout: the model is refitted on the first 80 % of the window and scored on the last 20 % against “price unchanged”.</li>
    <li>A fair value is shown only with ≥ ${SHARE_GATE.minN} sessions, a positive slope with t ≥ ${SHARE_GATE.minT}, and an ADR-DMA that moved ≥ ${Math.round(SHARE_GATE.minSpread * 100)} %.</li>
    <li>The Valuation Model tab values the regression and the ratio on the engine's 45-day ADR fit, from its own "Regression data from" input; nothing picked here moves it.</li>
  </ul>`);
  return `<section class="rx-panel"><div class="rx-hero"><div class="rx-hero-main">${main}</div>${side ? `<div class="rx-hero-side">${side}</div>` : ''}</div>${how}</section>`;
}

async function buildBrokersPrice() {
  const el = brkSection('price'), summary = BRK.summary, st = BRK.priceView;
  if (!summary.run) { el.innerHTML = `<div class="brk-wrap">${brkRunBar({ legend: false })}${brkNoRunHTML()}</div>`; return; }
  if (!BRK.daily || !BRK.prices) {
    el.innerHTML = '<div class="brk-wrap"><div class="brk-empty">Loading daily ADR and share prices…</div></div>';
    let daily, prices;
    try {
      [daily, prices] = await Promise.all([BRK.daily || brkFetch('daily', BRK.mode), BRK.prices || brkFetch('prices', BRK.mode)]);
    } catch (err) { el.innerHTML = `<div class="brk-wrap"><div class="brk-empty">Couldn't load prices: ${escHtml(err.message)}</div></div>`; return; }
    if (BRK.summary !== summary) return;   // the broker or run changed meanwhile
    BRK.daily = daily; BRK.prices = prices;
  }
  const view = BRK_BROKER.view, name = escHtml(BRK_BROKER.name);
  const prices = BRK.prices.prices.filter(p => p.close > 0).map(p => ({ date: p.trade_date, price: p.close }));
  if (!prices.length) {
    el.innerHTML = `<div class="brk-wrap">${brkRunBar({ legend: false })}<div class="chart-panel brk-norun" role="status">
      <b>No share prices published for ${name} yet.</b>
      <p>The brokers-dashboard engine stores daily closes in <code>sb_share_prices</code>; this tab fills in once it has ${name}'s (ticker ${escHtml(BRK_BROKER.id)}).</p></div></div>`;
    return;
  }
  const bases = brkPriceBases();
  const basisLabel = bases.find(b => b[0] === st.basis)[1];
  const adr = brkAdrSeries(BRK.daily.rows, st.basis);
  const dma = st.dma, lag = st.lag;
  if (!st.picked) {
    const covered = BRK_PRICE_PERIODS.filter(p => p[2] <= 12 && brkPriceModel(adr, prices, dma, p[2], lag).status === 'ok');
    st.period = covered.length ? covered[covered.length - 1][0] : '1y';
  }
  const months = BRK_PRICE_PERIODS.find(p => p[0] === st.period)[2];
  const res = brkPriceModel(adr, prices, dma, months, lag, st.from);
  const periodName = BRK_PRICE_PERIODS.find(p => p[0] === st.period)[1];
  const fitLabel = st.from ? `the sessions from ${fmtLongDate(res.start || st.from)}`
    : res.partial ? `${periodName} (from ${fmtLongDate(res.partial.from)})` : `the last ${periodName}`;
  const id = s => `brk-${view}-price-${s}`;
  const paired = adr.rows.length ? (prices.find(p => p.date > adr.rows[0].date) || {}).date : null;

  // The bar, as the exchanges' (MA window, Extra lag, Range or fit from, R² by window), with the brokers' ADR basis
  // and their DMA list (a custom DMA too) and periods
  const r2 = BRK_PRICE_DMAS.concat(st.custom && !BRK_PRICE_DMAS.includes(dma) ? [dma] : []).map(w => {
    const r = w === dma ? res : brkPriceModel(adr, prices, w, months, lag, st.from);
    const v = r.status === 'ok' ? r.model.reg.r_squared.toFixed(2) : '—';
    return w === dma ? `<strong class="rx-strong">${w} D ${v}</strong>` : `${w} D ${v}`;
  }).join(' · ');
  const bar = `<div class="rx-bar" role="toolbar" aria-label="Model and chart controls">
      <div class="rx-grp"><span class="rx-lbl">ADR</span>${rxSeg('brkBasis', bases, st.basis, 'ADR basis')}</div>
      <div class="rx-grp"><span class="rx-lbl">DMA window</span>${rxSeg('brkDma', BRK_PRICE_DMAS.map(n => [String(n), n + ' D']).concat([['custom', 'Custom']]), st.custom ? 'custom' : String(dma), 'DMA window, trading days')}
        ${st.custom ? `<input class="rx-in rx-num-in brk-dma-in" type="number" min="2" max="250" step="1" value="${dma}" aria-label="Custom DMA, trading days" data-brk-dma>` : ''}</div>
      <div class="rx-grp"><span class="rx-lbl">Extra lag</span>${rxSeg('brkLag', BRK_PRICE_LAGS.map(l => [String(l), l ? l + ' D' : 'None']), String(lag), 'Extra ADR lag')}</div>
      <div class="rx-grp"><span class="rx-lbl">Range</span>${rxSeg('brkPeriod', BRK_PRICE_PERIODS.map(p => [p[0], p[1]]), st.from ? '' : st.period, 'Fit and chart period')}
        <label class="rx-from"><span class="rx-lbl">or fit from</span><input class="rx-in rx-date-in${st.from ? ' is-edited' : ''}" type="date" data-brk-from${paired ? ` min="${paired}"` : ''} max="${prices[prices.length - 1].date}" value="${st.from || ''}" aria-label="Fit and chart from this date"></label></div>
      <p class="rx-foot">R² by DMA (in-sample, this range): ${r2}</p>
    </div>
    <p class="rx-foot brk-price-foot">ADR: ${escHtml(basisLabel)}, the engine's published daily figures (${adr.segs.map(s => ({ fo: 'F&O', cash: 'cash', comm: 'commodities', mtf_gross: 'MTF gross', mtf_nii: 'MTF NII' })[s]).join(' + ')})${adr.end ? `, ${escHtml(fmtLongDate(adr.start))} to ${escHtml(fmtLongDate(adr.end))}` : ''}.</p>`;

  // Relationship in every period: one row per horizon (at the DMA and lag picked)
  const horizons = BRK_PRICE_PERIODS.map(([k, label, mo]) => {
    const r = brkPriceModel(adr, prices, dma, mo, lag);
    if (r.status !== 'ok') return `<tr><td class="rx-l">${label}</td><td colspan="10" class="rx-l rx-foot">insufficient history${r.from ? ` (paired data from ${escHtml(fmtLongDate(r.from))})` : ''}</td></tr>`;
    const m = r.model, t = m.meth.t_stat_newey_west, ab = brkAbSummary(r);
    const abCells = ab.st ? `<td>${brkAbX(ab.last.ab)}</td><td>${brkAbX(ab.st.mean)}</td><td>${fmtNum(ab.st.sd, 3)}</td><td>${brkSigma(ab.z)}</td>`
      : '<td>—</td><td>—</td><td>—</td><td>—</td>';
    return `<tr${!st.from && k === st.period ? ' class="rx-out"' : ''}><td class="rx-l">${label}${r.partial ? ` <span class="rx-foot">from ${escHtml(fmtLongDate(r.partial.from))}</span>` : ''}</td><td>${fmtNum(m.n, 0)}</td><td>${fmtNum(m.reg.slope, 2)}</td><td>${fmtNum(m.reg.intercept, 1)}</td>
      <td>${fmtNum(m.reg.r_squared, 2)}</td><td>${t == null ? '—' : t.toFixed(2)}</td><td class="rx-l">${m.meth.fair_value_supported ? rxChip('Supported', 'ok') : rxChip('Not supported', 'warn')}</td>${abCells}</tr>`;
  }).join('');
  const horizonPanel = rxPanel({ title: 'Relationship by period', meta: `price = intercept + slope × ADR-DMA${dma}${lag ? ` lagged ${1 + lag} sessions` : ''} · ${escHtml(basisLabel)}`,
    body: `<div class="rx-scroll"><table class="rx-table"><thead><tr><th scope="col" class="rx-l">Period</th><th scope="col">Sessions</th><th scope="col">Slope, ₹ per ₹ Cr</th><th scope="col">Intercept, ₹</th><th scope="col">R²</th><th scope="col">Newey-West t</th><th scope="col" class="rx-l">Fair value</th><th scope="col">A/B now</th><th scope="col">A/B mean</th><th scope="col">A/B σ</th><th scope="col">A/B z</th></tr></thead><tbody>${horizons}</tbody></table></div>`,
    foot: 'A fair value is published only when ExchangesDash\'s gate passes: ≥ 60 sessions, a positive slope with Newey-West t ≥ 2, and an ADR-DMA that moved ≥ 10 % over the period. A/B = the latest close ÷ that period\'s regression price; its mean and σ are over the period\'s in-fit days and z = (A/B − mean) ÷ σ, so σ is the regression\'s spread in %. Shown only where there is a fair value.' });

  if (res.status !== 'ok') {
    const lagTxt = lag ? ` with a ${lag}-session lag` : '';
    el.innerHTML = `<div class="brk-wrap">${brkRunBar({ legend: false })}<div class="rx">
      ${rxAlert(st.from
        ? `<strong>Too few sessions from ${escHtml(fmtLongDate(st.from))}.</strong> Fewer than 10 sessions from that date have a ${dma}-day ADR average${lagTxt}, so there is nothing to fit. Pick an earlier date.`
        : `<strong>Insufficient history for ${periodName}.</strong> ${res.from ? `Prices paired with the ${dma}-day ADR average${lagTxt} start on ${escHtml(fmtLongDate(res.from))}` : 'There are no prices paired with this ADR'}, so this period is not covered. Pick a shorter period.`)}
      ${bar}${horizonPanel}</div></div>`;
    brkPriceListeners(el.firstElementChild);
    return;
  }

  const { model: d, start, view: rows } = res;
  const rs = shareRatioStats(rows, start);
  const last = rows[rows.length - 1];
  const abv = brkAbView(rows, start);
  const hasFv = rows.some(r => r.price_pred != null);
  const notes = (res.partial ? rxAlert(`<strong>${periodName} is partly covered.</strong> ${escHtml(basisLabel)} ADR starts on ${escHtml(fmtLongDate(adr.start))}, so prices paired with its ${dma}-day average start on ${escHtml(fmtLongDate(res.partial.from))}: ${fmtNum(res.partial.months, 1)} of ${months} months. Every figure below is over that span.`, 'info') : '')
    + (res.clamped ? rxAlert(`<strong>Fitted from ${escHtml(fmtLongDate(start))}</strong>, the first close paired with a ${dma}-day ADR average${lag ? ` lagged ${1 + lag} sessions` : ''}: the date picked, ${escHtml(fmtLongDate(st.from))}, is before it.`, 'info') : '');
  const span = `${rxDate(rows[0].date)} – ${rxDate(last.date)}`;
  const h = d.meth && d.meth.holdout;
  el.innerHTML = `<div class="brk-wrap">${brkRunBar({ legend: false })}<div class="rx">${notes}
    ${brkPriceHeroHTML(d, rows, start, fitLabel, dma, lag, basisLabel)}
    ${shareChecksHTML(d)}
    ${bar}
    ${rxPanel({ title: 'Regression: share price vs fair value', meta: `₹ · ${span}`,
      right: rxLegend([{ label: 'Close', color: RX.ink, kind: 'line' }].concat(hasFv ? [{ label: 'Model (fair value)', color: RX.model, kind: 'dash' }, { label: 'Close above model', color: RX.above }, { label: 'Below', color: RX.below }] : [])),
      body: `<div class="rx-pb" style="padding-bottom:4px">${rxCanvas(id('fit'))}${hasFv ? rxCanvas(id('resid')) : ''}</div>`,
      foot: hasFv ? 'Lower strip: close ÷ model − 1. Long runs on one side are the Durbin-Watson warning made visible.' : 'No model line: the fair value is withheld for this range (see the checks above).' })}
    ${rxPanel({ title: 'Regression: actual ÷ fair value (A/B)', meta: `close ÷ the regression's fair value · 1.00× = at the model${abv ? ` · bands: ± 1σ and ± 2σ over the fit, ${fmtNum(abv.st.n, 0)} sessions` : ''}`,
      right: '<span data-brk-leg="ab"></span>',
      body: abv ? `<div class="rx-pb" style="padding-bottom:4px">${rxCanvas(id('ab'))}</div>`
        : `<div class="rx-pb">${rxAlert(`No fair value for this range, so no A/B: ${escHtml(d.meth.gate_reasons.join('; ') || 'the fit does not pass the significance checks')}.`, 'info')}</div>`,
      foot: abv ? `Above 1.00× the close is above the regression's fair value; below, under it. Mean over the fit ${fmtNum(abv.st.mean, 2)}×, σ ${fmtNum(abv.st.sd, 3)}.${h ? ` Out of sample the model's typical miss is ${h.mape_pct.toFixed(1)} %${h.beats_naive ? '' : ', worse than "price unchanged"'}.` : ''}` : '' })}
    <div class="rx-row">
      ${rxPanel({ cls: 'rx-col-half', title: `Ratio: price ÷ ADR-DMA${dma}`, meta: 'mean ± 1σ and ± 2σ over the fitted range · the ratio behind the Valuation Model\'s Ratio row',
        body: `<div class="rx-pb" style="padding-bottom:4px">${rxCanvas(id('ratio'))}</div><div class="rx-chart-note" data-brk-leg="ratio"></div>` })}
      ${rxPanel({ cls: 'rx-col-half', title: `Regression fit: ADR-DMA${dma} → price`, meta: 'each session, shaded by date',
        body: `<div class="rx-pb" style="padding-bottom:4px">${rxCanvas(id('scatter'))}</div><div class="rx-chart-note" data-brk-leg="scatter"></div>` })}
    </div>
    ${rxPanel({ title: `Price and ADR-DMA${dma}, indexed`, meta: 'start of range = 100 · one axis, so the two lines compare like for like',
      right: '<span data-brk-leg="index"></span>',
      body: `<div class="rx-pb" style="padding-bottom:10px">${rxCanvas(id('index'))}</div>` })}
    ${horizonPanel}
  </div></div>`;
  const root = el.firstElementChild;
  brkPriceListeners(root);

  const labels = rows.map(r => fmtChartDate(r.date));
  const dates = rows.map(r => r.date);
  const dateTitle = items => rxDate(rows[items[0].dataIndex].date);
  const xAxis = n => ({ grid: { display: false }, afterBuildTicks: brkMonthTicks(dates, n), ticks: { maxTicksLimit: n, maxRotation: 0, autoSkip: true } });
  const faint = { borderColor: c => rows[c.p1DataIndex].in_fit ? RX.ink : RX.grey, borderDash: c => rows[c.p1DataIndex].in_fit ? undefined : [3, 3] };
  const leg = (k, html) => { const n = root.querySelector(`[data-brk-leg="${k}"]`); if (n) n.innerHTML = html; };

  // Share price: actual vs model, and the close ÷ model − 1 strip
  rxChart(`brk-${view}-fit`, id('fit'), 300, {
    type: 'line',
    data: { labels, datasets: [
      { label: 'Close', data: rows.map(r => r.price), borderColor: RX.ink, borderWidth: 1.75, pointRadius: 0, tension: 0 },
      { label: 'Model', data: rows.map(r => r.price_pred), borderColor: RX.model, borderWidth: 1.75, borderDash: [5, 3], pointRadius: 0, tension: 0 },
    ] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { callbacks: {
        title: dateTitle,
        label: ctx => ctx.raw == null ? null : ` ${ctx.dataset.label}: ₹${fmtNum(ctx.raw, 0)}`,
        footer: items => { const r = rows[items[0].dataIndex]; return r.price_pred ? `Close vs model ${rxSignedPct(r.price / r.price_pred - 1)}${r.in_fit ? '' : ' · includes projected ADR'}` : ''; },
      } } },
      scales: { x: xAxis(8), y: { ticks: { callback: v => '₹' + fmtNum(v, 0) } } },
    },
  });
  if (hasFv) {
    const gaps = rows.map(r => r.price_pred ? (r.price / r.price_pred - 1) * 100 : null);
    const lim = Math.max(10, Math.ceil(Math.max(...gaps.filter(g => g != null).map(Math.abs)) / 10) * 10);
    rxChart(`brk-${view}-resid`, id('resid'), 84, {
      type: 'line',
      data: { labels, datasets: [{ label: 'Close vs model', data: gaps, borderWidth: 0, pointRadius: 0, tension: 0,
        fill: { target: 'origin', above: RX.above, below: RX.below } }] },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: { callbacks: { title: dateTitle, label: ctx => ctx.raw == null ? null : ` Close vs model: ${ctx.raw >= 0 ? '+' : '−'}${Math.abs(ctx.raw).toFixed(1)} %` } } },
        scales: { x: { display: false }, y: { min: -lim, max: lim, ticks: { stepSize: lim, callback: v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v) + ' %' } } },
      },
    });
    rxFixHeight(charts[`brk-${view}-resid`]);
  }

  // Actual ÷ model (A/B)
  if (abv) {
    const { st: s } = abv;
    const x = v => `${fmtNum(v, 2)}×`;
    const pct = v => `${v >= 1 ? '+' : '−'}${Math.abs((v - 1) * 100).toFixed(1)} %`;
    const zOf = v => (s.sd > 0 ? (v - s.mean) / s.sd : 0);
    const flat = v => rows.map(() => v);
    const band = (lbl, v, fill, bg) => ({ label: lbl, data: flat(v), borderWidth: 0, pointRadius: 0, fill, backgroundColor: bg, tension: 0 });
    rxChart(`brk-${view}-ab`, id('ab'), 220, {
      type: 'line',
      data: { labels, datasets: [
        band('+2σ', s.mean + 2 * s.sd, { target: 4 }, 'rgba(43, 92, 200, 0.07)'),
        band('+1σ', s.mean + s.sd, { target: 3 }, 'rgba(43, 92, 200, 0.12)'),
        { label: 'At the model', data: flat(1), borderColor: RX.model, borderWidth: 1.25, borderDash: [5, 3], pointRadius: 0, fill: false },
        band('−1σ', s.mean - s.sd, false, 'transparent'),
        band('−2σ', s.mean - 2 * s.sd, false, 'transparent'),
        { label: 'A/B', data: abv.ab, borderColor: RX.ink, borderWidth: 1.75, pointRadius: 0, tension: 0, fill: false, spanGaps: true, segment: faint },
      ] },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: {
          filter: item => item.datasetIndex === 5 && item.raw != null,
          callbacks: {
            title: dateTitle,
            label: ctx => { const z = zOf(ctx.raw); return ` A/B ${x(ctx.raw)} (${pct(ctx.raw)} vs model, ${z >= 0 ? '+' : '−'}${Math.abs(z).toFixed(1)}σ)${rows[ctx.dataIndex].in_fit ? '' : ' · includes projected ADR'}`; },
            footer: items => { const r = rows[items[0].dataIndex]; return r.price_pred > 0 ? `Close ₹${fmtNum(r.price, 0)} · model ₹${fmtNum(r.price_pred, 0)}` : ''; },
          },
        } },
        scales: { x: xAxis(8), y: { grace: '4%', ticks: { callback: v => fmtNum(v, 2) + '×' } } },
      },
    });
    rxFixHeight(charts[`brk-${view}-ab`]);
    leg('ab', rxLegend([
      { label: `A/B ${x(abv.last.ab)} (${fmtTradeDate(abv.last.date)}, ${zOf(abv.last.ab) >= 0 ? '+' : '−'}${Math.abs(zOf(abv.last.ab)).toFixed(1)}σ)`, color: RX.ink, kind: 'line' },
      { label: `± 1σ (${x(s.mean - s.sd)}–${x(s.mean + s.sd)})`, color: 'rgba(43, 92, 200, 0.19)' },
      { label: '± 2σ', color: 'rgba(43, 92, 200, 0.07)', style: 'box-shadow:inset 0 0 0 1px #DCE5F7' },
      { label: 'At the model 1.00×', color: RX.model, kind: 'dash' },
    ]));
  }

  // Price ÷ ADR-DMA with its mean and bands
  if (rs) {
    const flat = v => rows.map(() => v);
    const band = (lbl, v, fill, bg) => ({ label: lbl, data: flat(v), borderWidth: 0, pointRadius: 0, fill, backgroundColor: bg, tension: 0 });
    rxChart(`brk-${view}-ratio`, id('ratio'), 260, {
      type: 'line',
      data: { labels, datasets: [
        band('+2σ', rs.mean + 2 * rs.sd, { target: 4 }, 'rgba(43, 92, 200, 0.07)'),
        band('+1σ', rs.mean + rs.sd, { target: 3 }, 'rgba(43, 92, 200, 0.12)'),
        { label: 'Mean', data: flat(rs.mean), borderColor: RX.muted, borderWidth: 1, borderDash: [4, 3], pointRadius: 0, fill: false },
        band('−1σ', rs.mean - rs.sd, false, 'transparent'),
        band('−2σ', rs.mean - 2 * rs.sd, false, 'transparent'),
        { label: 'Price ÷ ADR-DMA', data: rows.map(r => r.price / r.rev_ma), borderColor: RX.ink, borderWidth: 1.75, pointRadius: 0, tension: 0, fill: false, segment: faint },
      ] },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: {
          filter: item => item.datasetIndex === 5,
          callbacks: {
            title: dateTitle,
            label: ctx => { const zz = (ctx.raw - rs.mean) / rs.sd; return ` Ratio ${fmtNum(ctx.raw, 1)} (${zz >= 0 ? '+' : '−'}${Math.abs(zz).toFixed(1)}σ)${rows[ctx.dataIndex].in_fit ? '' : ' · includes projected ADR'}`; },
            footer: items => `At the mean ratio: ₹${fmtNum(rs.mean * rows[items[0].dataIndex].rev_ma, 0)}`,
          },
        } },
        scales: { x: xAxis(6), y: { ticks: { callback: v => fmtNum(v, 0) } } },
      },
    });
    leg('ratio', rxLegend([
      { label: 'Price ÷ ADR-DMA', color: RX.ink, kind: 'line' },
      { label: `± 1σ (${fmtNum(rs.mean - rs.sd, 1)}–${fmtNum(rs.mean + rs.sd, 1)})`, color: 'rgba(43, 92, 200, 0.19)' },
      { label: `± 2σ (${fmtNum(rs.mean - 2 * rs.sd, 1)}–${fmtNum(rs.mean + 2 * rs.sd, 1)})`, color: 'rgba(43, 92, 200, 0.07)', style: 'box-shadow:inset 0 0 0 1px #DCE5F7' },
      { label: `Mean ${fmtNum(rs.mean, 1)}`, color: RX.muted, kind: 'dash' },
    ]));
  }

  // ADR-DMA → price: each session, shaded by date, the latest ringed, the fit dashed
  const fitRows = rows.filter(r => r.in_fit && r !== last), out = rows.filter(r => !r.in_fit && r !== last);
  const xs = rows.map(r => r.rev_ma), xMin = Math.min(...xs), xMax = Math.max(...xs);
  const pt = r => ({ x: r.rev_ma, y: r.price, date: r.date });
  const sets = [
    { label: 'Session', data: fitRows.map(pt), pointBackgroundColor: fitRows.map((r, i) => RX.seq[Math.min(4, Math.floor(i / Math.max(fitRows.length, 1) * 5))]),
      pointBorderColor: '#FFFFFF', pointBorderWidth: 0.5, pointRadius: 3.2, pointHoverRadius: 5 },
    { label: 'Projected ADR', data: out.map(pt), pointBackgroundColor: RX.light, pointBorderColor: RX.grey, pointBorderWidth: 0.5, pointRadius: 3, pointHoverRadius: 5 },
    { label: 'Latest', data: [pt(last)], pointBackgroundColor: '#FFFFFF', pointBorderColor: RX.ink, pointBorderWidth: 2, pointRadius: 6, pointHoverRadius: 7 },
  ];
  if (hasFv) sets.push({ type: 'line', label: 'Fit', data: [{ x: xMin, y: d.reg.slope * xMin + d.reg.intercept }, { x: xMax, y: d.reg.slope * xMax + d.reg.intercept }],
    borderColor: RX.model, borderDash: [5, 3], borderWidth: 1.75, pointRadius: 0, tension: 0 });
  rxChart(`brk-${view}-scatter`, id('scatter'), 260, {
    type: 'scatter',
    data: { datasets: sets },
    options: {
      plugins: { tooltip: {
        filter: item => item.dataset.label !== 'Fit',
        callbacks: { title: items => rxDate(items[0].raw.date), label: ctx => ` ADR-DMA ₹${fmtNum(ctx.parsed.x, 2)} Cr · close ₹${fmtNum(ctx.parsed.y, 0)}` },
      } },
      scales: {
        x: { type: 'linear', grace: '4%', title: { display: true, text: `ADR-DMA${dma}, ₹ Cr / day` }, ticks: { callback: v => '₹' + fmtNum(v, 0) } },
        y: { grace: '4%', ticks: { callback: v => '₹' + fmtNum(v, 0) } },
      },
    },
  });
  leg('scatter', rxLegend([
    { label: 'Older', color: RX.seq[0] }, { label: 'Recent', color: RX.seq[4] },
  ].concat(out.length ? [{ label: 'Projected ADR (not in fit)', color: RX.light }] : [], [
    { label: `Latest (${fmtTradeDate(last.date)})`, color: '#FFFFFF', style: `border:2px solid ${RX.ink};border-radius:50%;width:11px;height:11px` },
  ], hasFv ? [{ label: 'Fit', color: RX.model, kind: 'dash' }] : [])));

  // Price and ADR-DMA, indexed to 100 at the start of the range
  const p0 = rows[0].price, m0 = rows[0].rev_ma;
  const pIdx = rows.map(r => r.price / p0 * 100), mIdx = rows.map(r => r.rev_ma / m0 * 100);
  rxChart(`brk-${view}-index`, id('index'), 240, {
    type: 'line',
    data: { labels, datasets: [
      { label: 'Share price', data: pIdx, borderColor: RX.ink, borderWidth: 1.75, pointRadius: 0, tension: 0 },
      { label: `ADR-DMA${dma}`, data: mIdx, borderColor: RX.rev, borderWidth: 1.75, pointRadius: 0, tension: 0 },
    ] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { callbacks: {
        title: dateTitle,
        label: ctx => {
          const r = rows[ctx.dataIndex];
          return ctx.datasetIndex === 0 ? ` Price ${fmtNum(ctx.raw, 0)} (₹${fmtNum(r.price, 0)})` : ` ADR-DMA ${fmtNum(ctx.raw, 0)} (₹${fmtNum(r.rev_ma, 2)} Cr)`;
        },
      } } },
      scales: { x: xAxis(8), y: { ticks: { callback: v => fmtNum(v, 0) } } },
    },
  });
  rxFixHeight(charts[`brk-${view}-index`]);
  leg('index', rxLegend([
    { label: `Share price ${fmtNum(pIdx[pIdx.length - 1], 0)}`, color: RX.ink, kind: 'line' },
    { label: `ADR-DMA${dma} ${fmtNum(mIdx[mIdx.length - 1], 0)}`, color: RX.rev, kind: 'line' },
  ]));
}

// Controls; listeners sit on this build's wrapper, so a rebuild never stacks them. A "fit from" date takes over
// from the period buttons (none pressed); a period button clears the date, and clearing the date goes back to
// the period.
function brkPriceListeners(root) {
  const st = BRK.priceView;
  rxOnSeg(root, 'brkBasis', v => { st.basis = v; buildBrokersPrice(); });
  rxOnSeg(root, 'brkPeriod', v => { st.period = v; st.picked = true; st.from = null; buildBrokersPrice(); });
  rxOnSeg(root, 'brkLag', v => { st.lag = +v; buildBrokersPrice(); });
  rxOnSeg(root, 'brkDma', v => {
    st.custom = v === 'custom';
    if (!st.custom) st.dma = +v;
    buildBrokersPrice();
  });
  root.querySelector('[data-brk-dma]')?.addEventListener('change', e => {
    const n = Math.round(+e.target.value);
    if (n >= 2 && n <= 250) { st.dma = n; buildBrokersPrice(); }
  });
  const fromIn = root.querySelector('[data-brk-from]');
  fromIn?.addEventListener('change', () => {
    // a date half typed (Chromium fires change per keystroke; a year being typed passes 0002, 0020, 0202): wait
    if (fromIn.validity && fromIn.validity.badInput) return;
    const v = fromIn.value || null;
    if (v === st.from || (v && !valuationIsoDate(v))) return;
    st.from = v;
    buildBrokersPrice();
  });
}
