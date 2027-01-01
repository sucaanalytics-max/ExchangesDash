// dashboard/js/25-vix-history.js — India VIX: 10-year mean ± σ, on the VIX tab (Exchanges mode).
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// INDIA VIX — 10-YEAR MEAN ± σ. Daily closes of the last 10 years from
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

function vixHistLegend(m, name = 'India VIX', what = 'daily close') {
  const b = m.bands, f = v => fmtNum(v, 2);
  return rxLegend([
    { label: `${escHtml(name)}${what ? ` (${what})` : ''}`, color: 'var(--vix-accent)', kind: 'line' },
    { label: `10-year mean ${f(m.mean)}`, color: RX.ink, kind: 'dash' },
    { label: `±1σ ${f(b.m1)}–${f(b.p1)}`, color: RX.modelBand },
    { label: `±2σ ${f(b.m2)}–${f(b.p2)} (σ ${f(m.sd)})`, color: RX.modelBand2, style: `outline:1px solid ${RX.modelBand}` },
    { label: `Latest ${f(m.latest.vix)} · z ${vixHistZ(m.latest.z)}`, color: 'var(--vix-accent)', kind: 'tick' },
  ]);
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
function vixLowRisingHTML(items, vixName) {
  const pct = v => rxSignedPct(v);
  const share = v => (v == null ? '—' : `${fmtNum(v * 100, 0)} %`);
  const rows = items.map(([label, t]) => {
    if (!t || !t.n) return `<tr><th scope="row" class="rx-l">${label}</th><td colspan="6" class="rx-l rx-foot">no sessions with ${vixName} and 45 sessions of revenue</td></tr>`;
    const now = t.now;
    return `<tr><th scope="row" class="rx-l">${label}</th>
      <td class="rx-l">${now.flag ? rxChip('Low VIX + rising ADR', 'ok') : rxChip('No')} <span class="rx-foot">${escHtml(rxDate(now.date))}: z ${vixHistZ(now.z)}, ADR20 ${pct(now.gap)} vs ADR45</span></td>
      <td>${fmtNum(t.flagged, 0)} of ${fmtNum(t.n, 0)}</td>
      <td>${pct(t.fwdFlag)} <span class="rx-foot">(${fmtNum(t.nFwdFlag, 0)})</span></td><td>${pct(t.fwdOther)} <span class="rx-foot">(${fmtNum(t.nFwdOther, 0)})</span></td>
      <td>${share(t.upFlag)}</td><td>${share(t.upOther)}</td></tr>`;
  }).join('');
  return `<div class="rx-scroll"><table class="rx-table vix-lr">
    <thead><tr><th scope="col" class="rx-l"></th><th scope="col" class="rx-l">Latest session</th><th scope="col">Sessions flagged</th>
      <th scope="col" title="Mean revenue of the next 45 sessions ÷ the 45 to that session − 1">Next 45 vs last 45: flagged</th><th scope="col">Other sessions</th>
      <th scope="col" title="Share of sessions after which the next 45 averaged more than the last 45">Higher after: flagged</th><th scope="col">Other sessions</th></tr></thead>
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
  rxChart(key, canvasId, 300, {
    type: 'line',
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
        y: { min: 0, ticks: { callback: v => fmtNum(v, 0) } },
      },
    },
  });
}

function vixHistHowHTML(m) {
  return rxHow('How this is worked out', `<ul>
    <li><b>Data:</b> India VIX's daily close from Yahoo Finance (^INDIAVIX), the same feed as the VIX on NSE's daily rows, for the ${fmtNum(m.n, 0)} sessions from ${rxDate(m.from)} to ${rxDate(m.to)}: every close dated after the same day ten years before the latest. It is refreshed with NSE's data each run; before 16:00 IST today's unfinished bar is left out.</li>
    <li><b>Mean and σ:</b> the plain average of those closes and their sample standard deviation (n − 1, Excel's STDEV.S). The bands are mean ± 1σ and ± 2σ; z = (close − mean) ÷ σ. The 5- and 1-year views zoom in on the same 10-year mean and bands.</li>
    <li><b>Reading it:</b> VIX is skewed: it spends most days below its mean and spikes far above it (${fmtNum(Math.max(...m.rows.map(r => r.vix)), 2)} at most in the view shown), so the bands are a yardstick, not a normal range: mean − 2σ (${fmtNum(m.bands.m2, 2)}) sits below anything VIX has closed at. The latest close is above ${fmtNum(m.latest.pctBelow * 100, 0)} % of the window's closes.</li>
  </ul>`);
}

function renderVixHistPanel(el) {
  const yrs = (VIX_HIST_RANGES.find(r => r[0] === VIX_HIST.range) || VIX_HIST_RANGES[0])[2];
  const m = vixHistModel(VIX_HIST.doc, yrs);
  const title = 'India VIX: 10-year mean ± SD';   // h2 is set in capitals: σ would become Σ
  if (!m) {
    el.innerHTML = rxPanel({ title, body: '<div class="rx-empty"><b>No India VIX history</b>The 10-year file couldn\'t be read.</div>' });
    return;
  }
  const L = m.latest;
  el.innerHTML = rxPanel({
    title,
    meta: `daily closes · mean and σ over all ${fmtNum(m.n, 0)}, ${escHtml(rxDate(m.from))} – ${escHtml(rxDate(m.to))}${yrs < 10 ? ` · showing the last ${yrs === 1 ? 'year' : `${yrs} years`}` : ''}`,
    right: rxChip(`Latest ${fmtNum(L.vix, 2)} · ${escHtml(rxDate(L.date))}`, 'data') + ' '
      + rxChip(`z ${vixHistZ(L.z)}`, Math.abs(L.z) >= 1 ? 'warn' : '') + ' '
      + rxChip(`mean ${fmtNum(m.mean, 2)} · σ ${fmtNum(m.sd, 2)}`)
      + rxSeg('vixHistRange', VIX_HIST_RANGES.map(([k, label]) => [k, label]), VIX_HIST.range, 'Years shown'),
    body: `<div class="rx-pb">${vixHistLegend(m)}${rxCanvas('vixHistChart')}</div>`,
    how: vixHistHowHTML(m),
    attrs: 'id="vixHistPanelInner"',
  });
  rxOnSeg(el, 'vixHistRange', v => { VIX_HIST.range = v; renderVixHistPanel(el); });
  vixHistDraw('vixHist', 'vixHistChart', m, yrs, 'India VIX');
}

// India VIX's { date: close } and its 10-year mean / σ from the history file, or null
function vixHistMap(doc) {
  const m = vixHistModel(doc, 10);
  return m ? { map: Object.fromEntries(m.rows.map(r => [r.date, r.vix])), mean: m.mean, sd: m.sd } : null;
}

function vixLowRisingPanelHTML(rowsByEx, doc) {
  const v = vixHistMap(doc);
  if (!v || !rowsByEx) return '';
  const items = [['bse', 'BSE'], ['mcx', 'MCX'], ['nse', 'NSE']].map(([ex, label]) => [label, vixLowRising(rowsByEx[ex], v.map, v.mean, v.sd)]);
  return rxPanel({ title: 'Low VIX and rising ADR',
    meta: `India VIX below its 10-year mean and 20-session ADR ≥ ${fmtNum(LT_DEFAULTS.momentum.moderate, 0)} % above the 45-session ADR`,
    body: vixLowRisingHTML(items, 'India VIX'),
    foot: `The 26 Nov test, on every session the daily data hold (NSE and BSE from Apr 2023, MCX's actual days from Sep 2024). Flagged: India VIX's z < 0 that day and the Logic Tree's Check 1 Strong or Moderate. Then: the next 45 sessions' average revenue against the 45 to the flagged session. Descriptive, not a backtest: z uses today's 10-year mean and σ, and the 45-session windows overlap, so neighbouring sessions are nearly the same observation.` });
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
  // The low-VIX test needs every exchange's rows: drawn below the chart once they are in
  const { rowsByEx, sigs } = await loadCrossExchangeRows(['bse', 'mcx', 'nse']);
  if (seq !== vixHistBuildSeq) return;
  registerCrossPanel('vixHistory', sigs, buildVixHistoryPanel, 'vixHistoryPanel');
  const box = document.getElementById('vixLowRisingPanel');
  if (box) {
    try { box.innerHTML = vixLowRisingPanelHTML(rowsByEx, doc); } catch (err) { console.warn('Low-VIX test failed:', err); box.innerHTML = ''; }
  }
}

// ── Commodity VIX (MCX and All views) ───────────────────────────────────────
const CVIX_URL = './data/commodity_vix_history.json';
// [key, label, short name], in the commodity tables' order; a series the file lacks (natural
// gas, until the first run that has it) is not shown
const CVIX_SERIES = [['vxslv', 'VXSLV (silver)', 'VXSLV'], ['gvz', 'GVZ (gold)', 'GVZ'], ['ovx', 'OVX (crude oil)', 'OVX'],
  ['ngrv', 'Nat gas (realised)', 'Nat gas realised']];
let cvixBuildSeq = 0;
let CVIX = { doc: null, rowsByEx: null, key: 'ovx', range: '10y' };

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
// [{ key, label, fit }]
function cvixMcxFits(mcxRows, nseRows, doc) {
  const dates = (mcxRows || []).filter(r => r && r.date && !r.modelled).map(r => r.date);
  const out = [{ key: 'india', label: 'India VIX, same day', fit: nseRows ? vixFit(vixFitSample(mcxRows, vixByDate(nseRows), VIX_FIT_FROM, 'mcx')) : null }];
  cvixShown(doc).forEach(([key, label]) => {
    const sd = cvixSeriesDoc(doc, key);
    out.push({ key, label: `${label}, previous US close`, fit: sd ? vixFit(vixFitSample(mcxRows, cvixLagMap(dates, sd.daily), VIX_FIT_FROM, 'mcx')) : null });
  });
  return out;
}

function cvixFitsHTML(fits) {
  const rows = fits.map(({ label, fit }) => `<tr><th scope="row" class="rx-l">${escHtml(label)}</th>
    <td>${fit ? fmtNum(fit.beta, 2) : '—'}</td><td>${fit ? fmtNum(fit.r2Vix * 100, 1) + ' %' : '—'}</td><td>${fit ? fmtNum(fit.n, 0) : '—'}</td></tr>`).join('');
  return `<div class="rx-scroll"><table class="rx-table">
    <thead><tr><th scope="col" class="rx-l">MCX revenue against</th><th scope="col" title="% change in revenue against its 45-session average for a 1 % move in the VIX against its 45-session average">Elasticity (β)</th>
      <th scope="col" title="R² the VIX term adds over the weekday dummies">R² added</th><th scope="col">Sessions</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function renderCommodityVixPanel(el) {
  const title = 'Commodity VIX: 10-year mean ± SD';   // h2 is set in capitals: σ would become Σ
  const yrs = (VIX_HIST_RANGES.find(r => r[0] === CVIX.range) || VIX_HIST_RANGES[0])[2];
  const shown = cvixShown(CVIX.doc);
  const series = shown.find(x => x[0] === CVIX.key) || shown[0] || CVIX_SERIES[0];
  const m = vixHistModel(cvixSeriesDoc(CVIX.doc, series[0]), yrs);
  if (!m) {
    el.innerHTML = rxPanel({ title, body: '<div class="rx-empty"><b>No commodity VIX history yet</b>The file is written by the NSE job; it appears after its first run.</div>' });
    return;
  }
  const latest = shown.map(([k, , short]) => {
    const mm = vixHistModel(cvixSeriesDoc(CVIX.doc, k), 10);
    return mm ? rxChip(`${short} ${fmtNum(mm.latest.vix, 2)} · z ${vixHistZ(mm.latest.z)}`, Math.abs(mm.latest.z) >= 1 ? 'warn' : '') : '';
  }).join(' ');
  const mcx = CVIX.rowsByEx && CVIX.rowsByEx.mcx;
  const fits = mcx ? cvixMcxFits(mcx, CVIX.rowsByEx.nse, CVIX.doc) : null;
  const dates = mcx ? mcx.filter(r => r && !r.modelled).map(r => r.date) : [];
  const tests = mcx ? shown.map(([k, , short]) => {
    const sd = cvixSeriesDoc(CVIX.doc, k), mm = sd && vixHistModel(sd, 10);
    return [`MCX · ${short}`, mm ? vixLowRising(mcx, cvixLagMap(dates, sd.daily), mm.mean, mm.sd) : null];
  }) : null;
  el.innerHTML = rxPanel({
    title,
    meta: `${series[0] === 'ngrv' ? 'Our own figure, not an index: UNG ETF\'s last 21 daily returns, annualised, %' : 'CBOE, daily US closes'} · mean and σ over ${fmtNum(m.n, 0)}, ${escHtml(rxDate(m.from))} – ${escHtml(rxDate(m.to))}${yrs < 10 ? ` · showing the last ${yrs === 1 ? 'year' : `${yrs} years`}` : ''}`,
    right: latest + ' ' + rxSeg('cvixKey', shown.map(([k, label]) => [k, label]), series[0], 'Series')
      + rxSeg('cvixRange', VIX_HIST_RANGES.map(([k, label]) => [k, label]), CVIX.range, 'Years shown'),
    body: `<div class="rx-pb">${(series[0] === 'ngrv' ? vixHistLegend(m, 'Nat gas realised volatility, %', '') : vixHistLegend(m, series[1]))}${rxCanvas('cvixChart')}</div>
      ${fits ? `<div class="rx-pb"><h3 class="cvix-h">MCX's sensitivity to each VIX</h3>${cvixFitsHTML(fits)}</div>` : ''}
      ${tests ? `<div class="rx-pb"><h3 class="cvix-h">Low commodity VIX and rising MCX ADR</h3>${vixLowRisingHTML(tests, 'that VIX')}</div>` : ''}`,
    foot: `MCX's revenue is mostly crude and bullion options, so these are its VIX. ${shown.some(x => x[0] === 'vxslv') ? 'Silver is CBOE\'s file, with Yahoo\'s closes for Feb 2022 to May 2025, which it lacks. ' : ''}${shown.some(x => x[0] === 'ngrv') ? 'Natural gas is our own realised volatility, as CBOE\'s index for it (VXUNG) stopped in Dec 2026 and CME\'s (NGVL) is licensed: the standard deviation of the UNG ETF\'s last 21 daily returns, annualised. It measures moves already made, where the CBOE indices are what options price for the next 30 days, so compare its z, not its level, with theirs. ' : ''}Each MCX session (it trades to 23:30 IST, into the US session) is paired with the previous US close. Elasticity: ln(revenue ÷ its 45-session average) on ln(VIX ÷ its 45-session average) with weekday dummies, MCX's actual sessions from ${escHtml(rxDate(VIX_FIT_FROM))}, as the India VIX panel fits it. The low-VIX test is the India VIX one with that VIX: descriptive, as z uses today's 10-year mean and σ.`,
    attrs: 'id="commodityVixInner"',
  });
  rxOnSeg(el, 'cvixKey', v => { CVIX.key = v; renderCommodityVixPanel(el); });
  rxOnSeg(el, 'cvixRange', v => { CVIX.range = v; renderCommodityVixPanel(el); });
  vixHistDraw('cvix', 'cvixChart', m, yrs, series[2]);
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
// Builds the tab's five panels: India VIX sensitivity and week-on-week VIX (21-vix.js),
// ADR drivers: contracts and India VIX (28-adr-drivers.js), India VIX's 10-year mean ± SD
// with the low-VIX test below it, and commodity VIX (MCX and All views only). Each loads
// its own data and is not awaited. The tab is hidden while they build, so showing it
// redraws the two VIX charts from what they loaded. ADR drivers' charts keep a fixed
// height (rxFixHeight) and need only the resize every chart gets when a tab is shown:
// redrawing them here left a canvas at its first, taller size now and then.
function buildVixTab() {
  buildVixPanel().catch(err => console.warn('VIX panel failed:', err));
  buildAdrDriversPanel().catch(err => console.warn('ADR drivers panel failed:', err));
  buildVixHistoryPanel().catch(err => console.warn('VIX history panel failed:', err));
  buildCommodityVixPanel().catch(err => console.warn('Commodity VIX panel failed:', err));
  RX_TAB_REFRESH.vix = () => {
    const hist = document.getElementById('vixHistoryPanel');
    if (hist && hist.firstChild && VIX_HIST.doc) renderVixHistPanel(hist);
    const cvix = document.getElementById('commodityVixPanel');
    if (cvix && cvix.firstChild && CVIX.rowsByEx) renderCommodityVixPanel(cvix);
  };
}
