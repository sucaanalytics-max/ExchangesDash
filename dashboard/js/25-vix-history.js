// dashboard/js/25-vix-history.js — India VIX: 10-year mean ± σ, on the VIX tab (Exchanges mode).
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// INDIA VIX OVER 10 YEARS, mean ± σ. Daily closes of the last 10 years from
// data/india_vix_history.json (scripts/india_vix_history.py: Yahoo ^INDIAVIX,
// written by the NSE job each slot), with the window's mean and sample σ as
// published there, drawn as a mean line and ±1σ / ±2σ bands. The 5- and 1-year
// views zoom the same chart: the bands stay the 10-year ones. Shown under the
// India VIX panels (21-vix.js), whatever the exchange switcher shows. Under the
// chart, the 26 Nov test: sessions with India VIX below its 10-year mean and the
// 20-session ADR ≥ 5 % above the 45-session ADR (the Logic Tree's Check 1), and
// what ADR did over the next 45 sessions, against other sessions.
//
// COMMODITY VIX (MCX and All views): CBOE's gold (GVZ), silver (VXSLV) and crude oil
// (OVX) volatility indices from data/commodity_vix_history.json (scripts/commodity_vix.py:
// FRED, CBOE), and natural gas's realised volatility, our own from the UNG ETF, as it has
// no live free index (CBOE's VXUNG stopped on 3 Dec 2026). Each with its 10-year mean ± σ, MCX's
// elasticity to each beside its India VIX one, and the same low-VIX test for MCX.
// Each MCX session is paired with the previous US close (a day's lag).
// ========================

const VIX_HIST_URL = './data/india_vix_history.json';
// [key, label, years shown]; the mean and σ are always the file's 10-year ones
const VIX_HIST_RANGES = [['10y', '10 years', 10], ['5y', '5 years', 5], ['1y', '1 year', 1]];
let vixHistBuildSeq = 0;
let VIX_HIST = { doc: null, range: '10y' };

// "2026-11-26" → the same day `years` earlier, as an ISO date (29 Feb → 28 Feb)
function vixHistYearsBefore(iso, years) {
  const y = +iso.slice(0, 4) - years, md = iso.slice(5);
  return `${y}-${md === '02-29' ? '02-28' : md}`;
}

// The file's rows, mean and σ, checked, for the last `years` of it:
// { rows: [{ date, vix, z }], mean, sd, n, from, to, latest: { date, vix, z,
// pctBelow }, bands: { m2, m1, p1, p2 } }, or null when the file is not usable
// (no rows, or a mean / σ that isn't a positive number). z = (close − mean) ÷ σ.
function vixHistModel(doc, years = 10) {
  const st = doc && doc.stats;
  const mean = st && +st.mean, sd = st && +st.sd;
  if (!doc || !Array.isArray(doc.daily) || !(mean > 0) || !(sd > 0)) return null;
  const all = doc.daily.filter(r => Array.isArray(r) && typeof r[0] === 'string' && isFinite(r[1]) && r[1] > 0)
    .map(([date, vix]) => ({ date, vix: +vix, z: (vix - mean) / sd }));
  if (!all.length) return null;
  const to = all[all.length - 1].date;
  const start = vixHistYearsBefore(to, years);
  const rows = all.filter(r => r.date > start);
  const last = all[all.length - 1];
  const pctBelow = st.latest && st.latest.date === last.date && isFinite(st.latest.pct_below)
    ? +st.latest.pct_below : all.filter(r => r.vix < last.vix).length / all.length;
  return {
    rows, mean, sd, n: Number.isFinite(+st.n) ? +st.n : all.length, from: all[0].date, to,
    latest: { date: last.date, vix: last.vix, z: last.z, pctBelow },
    bands: { m2: mean - 2 * sd, m1: mean - sd, p1: mean + sd, p2: mean + 2 * sd },
  };
}

// x-axis tick positions: the index of each year's (byYear) or month's first
// session among the sorted ISO `dates`, the first row only when it starts one
function vixHistTickIdx(dates, byYear) {
  const key = d => (byYear ? d.slice(0, 4) : d.slice(0, 7));
  return dates.reduce((out, d, i) => (i > 0 && key(d) !== key(dates[i - 1]) ? out.concat(i) : out), []);
}

// "+0.07σ" / "−1.25σ"
function vixHistZ(z) {
  return z == null || !isFinite(z) ? '—' : `${z >= 0 ? '+' : '−'}${fmtNum(Math.abs(z), 2)}σ`;
}

function vixHistLegend(m, name = 'India VIX') {
  const b = m.bands, f = v => fmtNum(v, 2);
  return rxLegend([
    { label: escHtml(name), color: 'var(--vix-accent)', kind: 'line' },
    { label: `10-year mean ${f(m.mean)}`, color: RX.ink, kind: 'dash' },
    { label: `±1σ ${f(b.m1)}–${f(b.p1)}`, color: RX.modelBand },
    { label: `±2σ ${f(b.m2)}–${f(b.p2)}`, color: RX.modelBand2, style: `outline:1px solid ${RX.modelBand}` },
  ]);
}

// The chart's top when a spike would flatten everything else (March 2020: India VIX 84 on a
// mean of 16, OVX 325 on 41): { top, i, date, vix } with the peak to name, or null when the
// view's highest close is not far past mean + 5σ. The line runs off the top; the peak is written there.
function vixHistCap(m) {
  const lim = m.mean + 5 * m.sd;
  const step = lim > 100 ? 20 : 10;   // the axis's own tick steps, so the top is one of them
  const i = m.rows.reduce((best, r, k) => (r.vix > m.rows[best].vix ? k : best), 0);
  const peak = m.rows[i];
  return peak.vix > 1.25 * lim ? { top: Math.ceil(lim / step) * step, i, date: peak.date, vix: peak.vix } : null;
}

// Low VIX + rising ADR, per session of one exchange: [{ date, z, gap (ADR20 ÷ ADR45 − 1),
// flag (z < 0 and Check 1 Strong or Moderate), fwd (mean revenue of the next 45 sessions ÷
// ADR45 to the session − 1; null for the last 45) }] and a summary. vixMap: { date: close };
// mean / sd: the VIX's 10-year ones, today's (look-ahead: descriptive, not a backtest). rows:
// daily_all (modelled rows dropped). s: Logic Tree settings (ltMomentum's windows and bands).
// { days, n, flagged, now, fwdFlag, fwdOther, nFwdFlag, nFwdOther, upFlag, upOther }
function vixLowRising(rows, vixMap, mean, sd, s = LT_DEFAULTS) {
  const r = (rows || []).filter(x => x && x.date && !x.modelled && Number(x.total_rev) > 0)
    .slice().sort((a, b) => a.date.localeCompare(b.date)).map(x => ({ date: x.date, total_rev: Number(x.total_rev) }));
  if (!(sd > 0)) return null;
  const L = s.windows.long, days = [];
  r.forEach((x, i) => {
    const v = vixMap[x.date];
    if (!(v > 0) || i < L - 1) return;
    const mom = ltMomentum(r.slice(0, i + 1), s);
    if (!mom) return;
    const z = (v - mean) / sd;
    const next = i + L < r.length ? r.slice(i + 1, i + 1 + L).reduce((a, y) => a + y.total_rev, 0) / L : null;
    days.push({ date: x.date, z, gap: mom.gap, flag: z < 0 && (mom.band === 'strong' || mom.band === 'moderate'),
      fwd: next == null ? null : next / mom.a45 - 1 });
  });
  const avg = xs => (xs.length ? xs.reduce((a, v) => a + v, 0) / xs.length : null);
  const fl = days.filter(d => d.flag && d.fwd != null).map(d => d.fwd), ot = days.filter(d => !d.flag && d.fwd != null).map(d => d.fwd);
  return { days, n: days.length, flagged: days.filter(d => d.flag).length, now: days.length ? days[days.length - 1] : null,
    fwdFlag: avg(fl), fwdOther: avg(ot), nFwdFlag: fl.length, nFwdOther: ot.length,
    upFlag: fl.length ? fl.filter(v => v > 0).length / fl.length : null, upOther: ot.length ? ot.filter(v => v > 0).length / ot.length : null };
}

// The low-VIX test as a table: one row per [label, result]
// needs: the ADR20-over-ADR45 gap the test asks for, a fraction
function vixLowRisingHTML(items, vixName, needs = LT_DEFAULTS.momentum.moderate / 100) {
  const n = v => `<span class="vix-lr-n">n ${fmtNum(v, 0)}</span>`;
  const share = v => (v == null ? '—' : `${fmtNum(v * 100, 0)} %`);
  const rows = items.map(([label, t]) => {
    if (!t || !t.n) return `<tr><th scope="row" class="rx-l">${label}</th><td colspan="6" class="rx-l rx-foot">no sessions with ${vixName} and 45 sessions of revenue</td></tr>`;
    const now = t.now, low = now.z < 0, up = now.gap >= needs;
    return `<tr><th scope="row" class="rx-l">${label}</th>
      <td class="rx-l">${now.flag ? rxChip('On', 'ok') : rxChip('Off')}<span class="vix-lr-why">VIX ${low ? 'below' : 'above'} its mean (z&nbsp;${vixHistZ(now.z)}) · recent ADR ${rxSignedPct(now.gap)}${up ? '' : `, needs +${fmtNum(needs * 100, 0)} %`}</span></td>
      <td class="vix-lr-c">${fmtNum(t.flagged, 0)} of ${fmtNum(t.n, 0)}</td>
      <td class="rx-strong vix-lr-g">${rxSignedPct(t.fwdFlag)} ${n(t.nFwdFlag)}</td><td>${rxSignedPct(t.fwdOther)} ${n(t.nFwdOther)}</td>
      <td class="rx-strong vix-lr-g">${share(t.upFlag)}</td><td>${share(t.upOther)}</td></tr>`;
  }).join('');
  return `<div class="rx-scroll"><table class="rx-table vix-lr">
    <thead><tr><th scope="col" rowspan="2" class="rx-l"><span class="vix-sr">Series</span></th><th scope="col" rowspan="2" class="rx-l">Now</th><th scope="col" rowspan="2" class="vix-lr-c">Days on</th>
      <th scope="colgroup" colspan="2" class="rx-c vix-lr-g" title="Mean revenue of the next 45 sessions ÷ the 45 to that session − 1">Next 45 sessions' ADR</th>
      <th scope="colgroup" colspan="2" class="rx-c vix-lr-g" title="Share of sessions after which the next 45 averaged more than the last 45">How often higher</th></tr>
      <tr><th scope="col" class="vix-lr-g">When on</th><th scope="col">Otherwise</th><th scope="col" class="vix-lr-g">When on</th><th scope="col">Otherwise</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

// x-axis and series drawing shared by the India and commodity VIX charts: the close
// with ±1σ / ±2σ bands and the mean, for vixHistModel's `m`
function vixHistDraw(key, canvasId, m, yrs, label) {
  const rows = m.rows, n = rows.length, b = m.bands;
  const flat = v => rows.map(() => v);
  // `order`: a higher order is drawn first (underneath): ±2σ, ±1σ, mean, then VIX on top
  const band = (lbl, data, fill, color, order) => ({ label: lbl, data, borderWidth: 0, pointRadius: 0, pointHitRadius: 0, fill, backgroundColor: color, pointHoverRadius: 0, band: true, order });
  const yearTicks = yrs > 1;
  const tickIdx = vixHistTickIdx(rows.map(r => r.date), yearTicks);
  const cap = vixHistCap(m);
  // Names the peak where the line leaves the top of a capped chart
  const peakNote = { id: 'vixPeak', afterDatasetsDraw(chart) {
    if (!cap) return;
    const { ctx, chartArea: a, scales } = chart, x = scales.x.getPixelForValue(cap.i);
    const right = x < (a.left + a.right) / 2;
    ctx.save();
    ctx.font = `500 11px ${RX_FONT}`; ctx.fillStyle = RX.ink2; ctx.textBaseline = 'top'; ctx.textAlign = right ? 'left' : 'right';
    ctx.fillText(`↑ peak ${fmtNum(cap.vix, 1)}, ${rxDate(cap.date)}`, x + (right ? 8 : -8), a.top + 3);
    ctx.restore();
  } };
  const box = document.getElementById(canvasId);
  if (box) box.parentElement.dataset.fixed = '1';   // before the chart is made: one height at any width (rxFixHeight)
  rxChart(key, canvasId, 300, {
    type: 'line',
    plugins: [peakNote],
    data: {
      labels: rows.map(r => r.date),
      datasets: [
        // ±2σ band (outer, lighter), then ±1σ on top of it; each upper edge fills to its lower edge
        band('+2σ', flat(b.p2), 1, RX.modelBand2, 4), band('−2σ', flat(b.m2), false, RX.modelBand2, 4),
        band('+1σ', flat(b.p1), 3, RX.modelBand, 3), band('−1σ', flat(b.m1), false, RX.modelBand, 3),
        { label: 'Mean', data: flat(m.mean), borderColor: RX.ink, borderWidth: 1.25, borderDash: [5, 4], pointRadius: 0, pointHitRadius: 0, pointHoverRadius: 0, band: true, order: 2 },
        { label, data: rows.map(r => r.vix), borderColor: getComputedStyle(document.documentElement).getPropertyValue('--vix-accent').trim() || '#6B4FBB',
          borderWidth: yrs > 1 ? 1.1 : 1.6, tension: 0,
          pointRadius: rows.map((r, i) => (i === n - 1 ? 3.5 : 0)), pointHoverRadius: 3.5, pointBackgroundColor: RX.ink, order: 1 },
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: {
        filter: it => !it.dataset.band,
        callbacks: {
          title: items => rxDate(rows[items[0].dataIndex].date),
          label: ctx => ` ${label} ${fmtNum(ctx.raw, 2)} · z ${vixHistZ(rows[ctx.dataIndex].z)}`,
          footer: () => `10-year mean ${fmtNum(m.mean, 2)} · σ ${fmtNum(m.sd, 2)}`,
        },
      } },
      scales: {
        // a tick at each year's (1 year: month's) first session, thinned on narrow charts
        x: { grid: { display: false }, afterBuildTicks: sc => { sc.ticks = tickIdx.map(value => ({ value })); },
          ticks: { maxRotation: 0, autoSkip: true, autoSkipPadding: 10,
            callback(v) { const d = this.getLabelForValue(v); return yearTicks ? d.slice(0, 4) : fmtChartDate(d); } } },
        y: { min: 0, ...(cap ? { max: cap.top } : {}), ticks: { callback: v => fmtNum(v, 0) } },
      },
    },
  });
}

function vixHistHowHTML(m) {
  return rxHow('How this is worked out', `<ul>
    <li><b>Data:</b> India VIX's daily close from Yahoo Finance (^INDIAVIX), the same feed as the VIX on NSE's daily rows, for the ${fmtNum(m.n, 0)} sessions from ${rxDate(m.from)} to ${rxDate(m.to)}: every close dated after the same day ten years before the latest. It is refreshed with NSE's data each run; before 16:00 IST today's unfinished bar is left out.</li>
    <li><b>Mean and σ:</b> the plain average of those closes and their sample standard deviation (n − 1, Excel's STDEV.S). The bands are mean ± 1σ and ± 2σ; z = (close − mean) ÷ σ. The 5- and 1-year views zoom in on the same 10-year mean and bands.</li>
    <li><b>Reading it:</b> VIX is skewed: it spends most days below its mean and spikes far above it (${fmtNum(Math.max(...m.rows.map(r => r.vix)), 2)} at most in the view shown), so the bands are a yardstick, not a normal range: mean − 2σ (${fmtNum(m.bands.m2, 2)}) sits below anything VIX has closed at. The latest close is above ${fmtNum(m.latest.pctBelow * 100, 0)} % of the window's closes.</li>
    <li><b>Scale:</b> where a spike goes far past mean + 5σ the chart stops there and names the peak, so ordinary days stay readable; hover shows the true figure.</li>
  </ul>`);
}

function renderVixHistPanel(el) {
  const yrs = (VIX_HIST_RANGES.find(r => r[0] === VIX_HIST.range) || VIX_HIST_RANGES[0])[2];
  const m = vixHistModel(VIX_HIST.doc, yrs);
  const title = 'India VIX over 10 years';
  if (!m) {
    el.innerHTML = rxPanel({ title, body: '<div class="rx-empty"><b>No India VIX history</b>The 10-year file couldn\'t be read.</div>' });
    return;
  }
  el.innerHTML = rxPanel({
    title,
    meta: `daily closes to ${escHtml(rxDate(m.to))} · mean and bands always over the full 10 years`,
    right: rxSeg('vixHistRange', VIX_HIST_RANGES.map(([k, label]) => [k, label]), VIX_HIST.range, 'Years shown'),
    body: `<div class="rx-pb">${vixHistLegend(m)}${rxCanvas('vixHistChart')}</div>`,
    how: vixHistHowHTML(m),
    attrs: 'id="vixHistPanelInner"',
  });
  rxOnSeg(el, 'vixHistRange', v => { VIX_HIST.range = v; vixRedraw(el, () => renderVixHistPanel(el)); });
  vixHistDraw('vixHist', 'vixHistChart', m, yrs, 'India VIX');
}

// India VIX's { date: close } and its 10-year mean / σ from the history file, or null
function vixHistMap(doc) {
  const m = vixHistModel(doc, 10);
  return m ? { map: Object.fromEntries(m.rows.map(r => [r.date, r.vix])), mean: m.mean, sd: m.sd } : null;
}

// rowsByEx, fees: vixRowsAtFees'
function vixLowRisingPanelHTML(rowsByEx, doc, fees = null) {
  const v = vixHistMap(doc);
  if (!v || !rowsByEx) return '';
  const own = ['bse', 'mcx', 'nse'].includes(currentExchange) ? currentExchange : null;   // the view's exchange first
  const items = [['bse', 'BSE'], ['mcx', 'MCX'], ['nse', 'NSE']].sort((a, b) => (b[0] === own) - (a[0] === own))
    .map(([ex, label]) => [label, vixLowRising(rowsByEx[ex], v.map, v.mean, v.sd)]);
  return rxPanel({ title: 'Low VIX and rising ADR',
    meta: 'does a quiet market with revenue picking up lead to higher revenue?',
    body: vixLowRisingHTML(items, 'India VIX'),
    foot: `On: India VIX below its 10-year mean and the 20-session ADR at least ${fmtNum(LT_DEFAULTS.momentum.moderate, 0)} % above the 45-session ADR. Descriptive, not a backtest.`,
    how: rxHow('How this is worked out', `<ul>
      <li><b>Sessions:</b> the 26 Nov test, on every session the daily data hold: NSE and BSE from Apr 2023, MCX's actual days from Sep 2024.</li>
      <li><b>On:</b> India VIX's z below 0 that day and the Logic Tree's Check 1 Strong or Moderate.${vixFeeNote(fees, ['bse', 'mcx', 'nse'])}${Object.keys(fees || {}).length ? ' The Logic Tree itself reads revenue as charged, so its Check 1 can differ around a fee change.' : ''}</li>
      <li><b>Next 45 sessions' ADR:</b> their average revenue against that of the 45 sessions to the day tested; n is how many days have 45 sessions after them.</li>
      <li><b>Care:</b> z uses today's 10-year mean and σ, which were not known then, and the 45-session windows overlap, so neighbouring sessions are nearly the same observation.</li>
    </ul>`) });
}

async function buildVixHistoryPanel() {
  const el = document.getElementById('vixHistoryPanel');
  if (!el || isViewKey(currentExchange)) return;
  const seq = ++vixHistBuildSeq;
  let doc = null;
  try { doc = (await fetchDataFile(VIX_HIST_URL)).json; } catch (err) { console.warn('India VIX history not loaded:', err); }
  if (seq !== vixHistBuildSeq) return;   // a later build took over while loading
  VIX_HIST.doc = doc;
  renderVixHistPanel(el);
  renderVixNow();   // its "Against 10 years" needs this file
  // The low-VIX test needs every exchange's rows: drawn below the chart once they are in
  const { rowsByEx, sigs } = await loadCrossExchangeRows(['bse', 'mcx', 'nse']);
  if (seq !== vixHistBuildSeq) return;
  registerCrossPanel('vixHistory', sigs, buildVixHistoryPanel, 'vixHistoryPanel');
  const box = document.getElementById('vixLowRisingPanel');
  if (box) {
    try { const at = vixRowsAtFees(rowsByEx); box.innerHTML = vixLowRisingPanelHTML(at.rowsByEx, doc, at.fees); } catch (err) { console.warn('Low-VIX test failed:', err); box.innerHTML = ''; }
  }
}

// ── Commodity VIX (MCX and All views) ───────────────────────────────────────
const CVIX_URL = './data/commodity_vix_history.json';
// [key, commodity, index], in the commodity tables' order; a series the file lacks (natural
// gas, until the first run that has it) is not shown
const CVIX_SERIES = [['vxslv', 'Silver', 'VXSLV'], ['gvz', 'Gold', 'GVZ'], ['ovx', 'Crude oil', 'OVX'],
  ['ngrv', 'Natural gas', 'realised']];
let cvixBuildSeq = 0;
let CVIX = { doc: null, rowsByEx: null, key: 'vxslv', range: '10y' };

// One series of the commodity file in the India VIX file's shape, for vixHistModel
function cvixSeriesDoc(doc, key) {
  const s = doc && doc.series && doc.series[key];
  const col = s ? Object.keys(doc.series).indexOf(key) + 1 : 0;   // the daily rows' columns follow `series`
  if (!col || !s || !Array.isArray(doc.daily)) return null;
  return { stats: s.stats, daily: doc.daily.filter(r => Array.isArray(r) && r[col] > 0).map(r => [r[0], r[col]]) };
}

// The series the file holds
function cvixShown(doc) { return CVIX_SERIES.filter(([k]) => cvixSeriesDoc(doc, k)); }

// { session date: the latest close dated before it } (closes: sorted [[date, close]]):
// an MCX session on Tuesday takes Monday's US close, Monday Friday's
function cvixLagMap(dates, closes) {
  const out = {};
  let j = -1;
  [...dates].sort().forEach(d => {
    while (j + 1 < closes.length && closes[j + 1][0] < d) j++;
    if (j >= 0) out[d] = closes[j][1];
  });
  return out;
}

// MCX's elasticity to each VIX (vixFit on vixFitSample from VIX_FIT_FROM, as the India VIX
// panel fits it): India VIX on the same day, each commodity VIX at the previous US close.
// [{ key, label, name, fit }]
function cvixMcxFits(mcxRows, nseRows, doc) {
  const dates = (mcxRows || []).filter(r => r && r.date && !r.modelled).map(r => r.date);
  const out = [{ key: 'india', label: 'India VIX', fit: nseRows ? vixFit(vixFitSample(mcxRows, vixByDate(nseRows), VIX_FIT_FROM, 'mcx')) : null }];
  cvixShown(doc).forEach(([key, label, index]) => {
    const sd = cvixSeriesDoc(doc, key);
    out.push({ key, label: `${label} (${index})`, name: label, fit: sd ? vixFit(vixFitSample(mcxRows, cvixLagMap(dates, sd.daily), VIX_FIT_FROM, 'mcx')) : null });
  });
  return out;
}

function cvixFitsHTML(fits) {
  const max = Math.max(0.01, ...fits.map(f => (f.fit ? f.fit.r2Vix : 0)));
  const ordered = [...fits].sort((a, b) => (b.fit ? b.fit.r2Vix : -1) - (a.fit ? a.fit.r2Vix : -1));
  const rows = ordered.map(({ label, fit }) => `<tr><th scope="row" class="rx-l">${escHtml(label)}</th>
    <td class="vix-r2">${fit ? `<span class="vix-r2-row"><span class="vix-r2-bar" aria-hidden="true"><i style="width:${fmtNum(Math.max(0, fit.r2Vix) / max * 100, 1)}%"></i></span><span class="vix-r2-v">${fmtNum(fit.r2Vix * 100, 1)} %</span></span>` : '—'}</td>
    <td class="rx-strong">${fit ? rxSignedPct(vixLift10(fit.beta)) : '—'}</td><td class="vix-nar">${fit ? fmtNum(fit.beta, 2) : '—'}</td></tr>`).join('');
  return `<div class="rx-scroll"><table class="rx-table vix-fits">
    <thead><tr><th scope="col" class="rx-l">Volatility of</th><th scope="col" class="rx-l" title="R² the VIX term adds over the weekday dummies">MCX's daily swings explained</th>
      <th scope="col" title="Change in MCX revenue that goes with a 10 % higher index, each against its 45-session average: 1.1^β − 1">If 10 % higher</th><th scope="col" class="vix-nar" title="Elasticity: % change in revenue for a 1 % move in the index">β</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

// The sentence above the table: which commodity's volatility MCX follows most, beside India VIX
function cvixTakeaway(fits) {
  const c = fits.filter(f => f.key !== 'india' && f.fit).sort((a, b) => b.fit.r2Vix - a.fit.r2Vix)[0];
  const india = fits.find(f => f.key === 'india');
  if (!c) return '';
  return `${c.name} volatility tracks MCX's revenue best: it explains ${fmtNum(c.fit.r2Vix * 100, 0)} % of the daily swings`
    + `${india && india.fit ? `, India VIX ${fmtNum(india.fit.r2Vix * 100, 0)} %` : ''}.`;
}

// One commodity's tile: its latest close, the change on the day and where it stands in
// 10 years; pressing it draws that series below
function cvixTileHTML([key, name, index], on) {
  const sd = cvixSeriesDoc(CVIX.doc, key), m = vixHistModel(sd, 10);
  if (!m) return '';
  const prev = m.rows.length > 1 ? m.rows[m.rows.length - 2].vix : null, d = prev ? m.latest.vix - prev : null;
  return `<button type="button" class="rx-kpi vix-pick" data-value="${key}" aria-pressed="${on}">
    <span class="rx-lbl">${name} <span class="vix-pick-i">${index}</span></span>
    <span class="rx-kpi-v">${fmtNum(m.latest.vix, 2)}${d == null ? '' : ` <small>${d >= 0 ? '▲' : '▼'} ${fmtNum(Math.abs(d), 2)}</small>`}</span>
    ${vixMeter(m.latest.pctBelow)}
    <span class="rx-kpi-s">higher than ${fmtNum(m.latest.pctBelow * 100, 0)} % of days · z&nbsp;${vixHistZ(m.latest.z)}</span>
  </button>`;
}

function cvixHowHTML(shown) {
  const has = k => shown.some(x => x[0] === k);
  return rxHow('How this is worked out', `<ul>
    <li><b>Gold, silver, crude oil:</b> CBOE's indices of the volatility options price for the next 30 days (GVZ, VXSLV, OVX), daily US closes.${has('vxslv') ? ' Silver is CBOE\'s file, with Yahoo\'s closes for Feb 2022 to May 2025, which it lacks.' : ''}</li>
    ${has('ngrv') ? '<li><b>Natural gas:</b> our own realised volatility, not an index, as CBOE\'s (VXUNG) stopped in Dec 2026 and CME\'s (NGVL) is licensed: the standard deviation of the UNG ETF\'s last 21 daily returns, annualised, in %. It measures moves already made, so compare its place in its own history, not its level, with the others.</li>' : ''}
    <li><b>Mean, bands and z:</b> as for India VIX, over each series' own 10 years. Where a spike goes far past mean + 5σ the chart stops there and names the peak.</li>
    <li><b>Link to MCX's revenue:</b> ln(revenue ÷ its 45-session average) on ln(index ÷ its 45-session average) with weekday dummies, MCX's actual sessions from ${escHtml(rxDate(VIX_FIT_FROM))}, as the India VIX panel fits it. Each MCX session (it trades to 23:30 IST, into the US session) takes the previous US close; India VIX is the same day's. "Explained" is the R² the index adds over the weekday dummies.</li>
    <li><b>Low volatility and rising ADR:</b> the India VIX test with that index: on when it is below its 10-year mean and MCX's 20-session ADR is at least ${fmtNum(LT_DEFAULTS.momentum.moderate, 0)} % above the 45-session ADR. Descriptive, as z uses today's 10-year mean and σ, and neighbouring 45-session windows overlap.</li>
  </ul>`);
}

function renderCommodityVixPanel(el) {
  const title = 'Commodity volatility';
  const yrs = (VIX_HIST_RANGES.find(r => r[0] === CVIX.range) || VIX_HIST_RANGES[0])[2];
  const shown = cvixShown(CVIX.doc);
  const series = shown.find(x => x[0] === CVIX.key) || shown[0] || CVIX_SERIES[0];
  const m = vixHistModel(cvixSeriesDoc(CVIX.doc, series[0]), yrs);
  if (!m) {
    el.innerHTML = rxPanel({ title, body: '<div class="rx-empty"><b>No commodity VIX history yet</b>The file is written by the NSE job; it appears after its first run.</div>' });
    return;
  }
  const mcx = CVIX.rowsByEx && CVIX.rowsByEx.mcx;
  const fits = mcx ? cvixMcxFits(mcx, CVIX.rowsByEx.nse, CVIX.doc) : null;
  const dates = mcx ? mcx.filter(r => r && !r.modelled).map(r => r.date) : [];
  const tests = mcx ? shown.map(([k, name]) => {
    const sd = cvixSeriesDoc(CVIX.doc, k), mm = sd && vixHistModel(sd, 10);
    return [name, mm ? vixLowRising(mcx, cvixLagMap(dates, sd.daily), mm.mean, mm.sd) : null];
  }) : null;
  const what = series[0] === 'ngrv' ? 'Natural gas realised volatility, % (21 days, UNG ETF)' : `${series[1]} (${series[2]})`;
  el.innerHTML = rxPanel({
    title,
    meta: `what moves MCX's options premiums · US closes to ${escHtml(rxDate(m.to))}`,
    body: `<div class="rx-kpis vix-picks" role="group" aria-label="Commodity shown in the chart" data-rx-seg="cvixKey">${shown.map(s => cvixTileHTML(s, s[0] === series[0])).join('')}</div>
      <div class="rx-pb"><div class="vix-chart-bar"><h3 class="vix-h">${series[1]} over ${yrs === 1 ? '1 year' : `${yrs} years`}</h3>${rxSeg('cvixRange', VIX_HIST_RANGES.map(([k, label]) => [k, label]), CVIX.range, 'Years shown')}</div>
      ${vixHistLegend(m, what)}${rxCanvas('cvixChart')}</div>
      ${fits ? `<div class="vix-split"><div class="rx-pb"><h3 class="vix-h">What MCX's revenue follows</h3><p class="rx-foot">${cvixTakeaway(fits)}</p>${cvixFitsHTML(fits)}</div>
      <div class="rx-pb"><h3 class="vix-h">Low volatility and rising MCX ADR</h3><p class="rx-foot">On: the index below its 10-year mean while MCX's 20-session ADR runs ${fmtNum(LT_DEFAULTS.momentum.moderate, 0)} % or more above its 45-session ADR.</p>${vixLowRisingHTML(tests, 'that index')}</div></div>` : ''}`,
    how: cvixHowHTML(shown),
    attrs: 'id="commodityVixInner"',
  });
  rxOnSeg(el, 'cvixKey', v => { CVIX.key = v; vixRedraw(el, () => renderCommodityVixPanel(el)); });
  rxOnSeg(el, 'cvixRange', v => { CVIX.range = v; vixRedraw(el, () => renderCommodityVixPanel(el)); });
  vixHistDraw('cvix', 'cvixChart', m, yrs, series[0] === 'ngrv' ? 'Nat gas realised' : series[2]);
}

async function buildCommodityVixPanel() {
  const el = document.getElementById('commodityVixPanel');
  if (!el) return;
  if (isViewKey(currentExchange) || !viewExchanges().includes('mcx')) { el.innerHTML = ''; return; }
  const seq = ++cvixBuildSeq;
  let doc = null;
  try { doc = (await fetchDataFile(CVIX_URL)).json; } catch (err) { console.warn('Commodity VIX history not loaded:', err); }
  if (seq !== cvixBuildSeq) return;
  const { rowsByEx, sigs } = await loadCrossExchangeRows(['mcx', 'nse']);
  if (seq !== cvixBuildSeq) return;
  registerCrossPanel('commodityVix', sigs, buildCommodityVixPanel, 'commodityVixPanel');
  CVIX = { ...CVIX, doc, rowsByEx };
  renderCommodityVixPanel(el);
}

// ── The VIX tab (10 Dec 2026: the VIX and ADR drivers panels moved off the Revenue Summary) ──
// Builds the tab's panels: the VIX-now strip, revenue at each India VIX level and VIX week by
// week (21-vix.js), what moved ADR (28-adr-drivers.js; not on MCX's view), India VIX's 10
// years with the low-VIX test below it, and commodity volatility (MCX and All views only).
// MCX's view puts its commodities first, as India VIX explains little of its revenue
// (vixPanelOrder). Each loads its own data and is not awaited. The tab is hidden while they
// build, so showing it redraws the two VIX charts from what they loaded. ADR drivers' charts
// keep a fixed height (rxFixHeight) and need only the resize every chart gets when a tab is
// shown: redrawing them here left a canvas at its first, taller size now and then.
function vixPanelOrder(view) {
  const india = ['vixNowPanel', 'vixWhatIfPanel', 'vixPanel', 'adrDriversPanel', 'vixHistoryPanel', 'vixLowRisingPanel'];
  return view === 'mcx' ? ['commodityVixPanel', 'vixIndiaHead', ...india] : [...india, 'commodityVixPanel', 'vixIndiaHead'];
}

function buildVixTab() {
  const tab = document.getElementById('tab-vix');
  // Moved in the page, not with CSS order, so the keyboard and screen readers follow it too
  if (tab) vixPanelOrder(currentExchange).forEach(id => { const el = document.getElementById(id); if (el) tab.append(el); });
  const head = document.getElementById('vixIndiaHead');
  if (head) head.hidden = currentExchange !== 'mcx';
  buildVixPanel().catch(err => console.warn('VIX panel failed:', err));
  buildAdrDriversPanel().catch(err => console.warn('ADR drivers panel failed:', err));
  buildVixHistoryPanel().catch(err => console.warn('VIX history panel failed:', err));
  buildCommodityVixPanel().catch(err => console.warn('Commodity VIX panel failed:', err));
  RX_TAB_REFRESH.vix = () => {
    renderVixWhatIf(true);   // the Revenue Predictor's saved inputs may have changed
    const hist = document.getElementById('vixHistoryPanel');
    if (hist && hist.firstChild && VIX_HIST.doc) renderVixHistPanel(hist);
    const cvix = document.getElementById('commodityVixPanel');
    if (cvix && cvix.firstChild && CVIX.rowsByEx) renderCommodityVixPanel(cvix);
  };
}
