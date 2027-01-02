// dashboard/js/19-mcx-commodity-ledger.js — the MCX view's Commodities tab: silver, gold, crude oil and
// natural gas, each in Revenue Summary's own period table (Financial Year, Quarter, Month, Week), for
// Total, Options or Futures: all four side by side, first on the page, or one beside its charts. Below them
// the coming expiries (19-mcx-expiry-strip.js), the table of every commodity (19-mcx-commodity-overview.js) and top commodities by month (19-mcx-top-commodities.js).
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.
//
// MCX reports revenue by segment, not by commodity. Each session's futures revenue is split by the
// commodities' futures notional and its options revenue by their options premium: what MCX charges on.
// The same split as mcx_revenue_by_underlying in scripts/nse_commodity_pipeline.py (`ru` in
// data/nse_commodity_daily.json, which carries only the two together), so a commodity's figures and the
// rest of MCX's add up to the Revenue Summary. Checked against it by tests/test_mcx_commodity_ledger.py.

const MCL_COMMODITIES = ['silver', 'gold', 'crude', 'natgas'];
const MCL_SEGS = [['total', 'Total'], ['options', 'Options'], ['futures', 'Futures']];
// Picked periods by row, as labels ('Q3 FY 2027'), shared by every table and segment; null = the default
let mclPicks = { fy: [], q: [], m: [] };
let mclSeg = 'total';
let mclShow = 'all';   // 'all' = the four tables (first on the page); or one commodity, beside its charts
// What to redraw when the tab is shown again, one entry per part of it (RX_TAB_REFRESH holds one function a tab)
const MCL_REFRESH = {};
function mclOnShow(part, draw) {
  MCL_REFRESH[part] = draw;
  RX_TAB_REFRESH.commodities = () => Object.values(MCL_REFRESH).forEach(f => f());
}
let mclBuildSeq = 0;

// One session's revenue per ₹ Cr of futures notional and of options premium: { fut, opt }, null when
// that revenue has nothing to split over (MCX's file giving every option a premium of 0, as its
// 23 Jun 2026 file first did)
function mclRates(mcx, futRev, optRev) {
  let notl = 0, prem = 0;
  Object.values(mcx).forEach(c => {
    if (c.f) notl += c.f[1];
    if (c.o) prem += c.o[2] || 0;
  });
  const rate = (rev, base) => (rev == null || (rev && !base) ? null : base ? rev / base : 0);
  return { fut: rate(futRev, notl), opt: rate(optRev, prem) };
}

// One commodity's sessions in the dashboard's daily-row shape (₹ Cr), oldest first, from the commodity
// file's rows and MCX's daily_all (which leaves special sessions out). A session without MCX's
// per-commodity file yet is left out; a segment that can't be split that day is null.
function mclRows(commodityDaily, mcxDaily, und) {
  const byDate = new Map((commodityDaily || []).filter(r => r.mcx).map(r => [r.date, r.mcx]));
  return (mcxDaily || []).filter(r => byDate.has(r.date)).map(r => {
    const mcx = byDate.get(r.date), c = mcx[und] || {};
    const k = mclRates(mcx, r.fut_rev, r.opt_rev);
    const fut = k.fut == null ? null : k.fut * (c.f ? c.f[1] : 0);
    const opt = k.opt == null ? null : k.opt * (c.o ? c.o[2] || 0 : 0);
    return { date: r.date, day: r.day, fy: r.fy, fy_quarter: r.fy_quarter, fy_month: r.fy_month,
      fut_rev: fut, opt_rev: opt, total_rev: fut == null || opt == null ? null : fut + opt };
  });
}

// The quarter and month just begun: with under MCO_MIN_SESSIONS sessions a period can be picked but is not
// what the tables open on, as one session against a full quarter reads as a collapse (the overview's
// mcoPeriods waits the same way). { q, m } labels (null = not waiting) and n, the sessions so far. A new
// financial year waits with its first quarter.
function mclWaiting(agg, daily) {
  const early = (list, name, field) => {
    const label = list[list.length - 1][name], n = daily.filter(r => r[field] === label).length;
    return list.length > 1 && n < MCO_MIN_SESSIONS ? { label, n } : null;
  };
  const q = early(agg.quarterly, 'quarter', 'fy_quarter'), m = early(agg.monthly, 'month', 'fy_month');
  return q || m ? { q: q && q.label, m: m && m.label, n: (m || q).n } : null;
}

// One table's figures: each section's rows as [{ label, value, chg }] with the labels to choose from.
// As in the Revenue Summary, % chg is the section's top row against that row. `picks` as mclPicks.
function mclModel(rows, segKey, picks) {
  const rf = getRevFieldObj(segKey), f = rf.dField;
  const daily = rows.filter(r => r[f] != null);   // averages divide by the sessions with a figure
  if (!daily.length) return null;
  const agg = contractsAggregates(daily);
  const waiting = mclWaiting(agg, daily);
  const open = (list, label) => (label ? list.slice(0, -1) : list);
  const defs = rsDefaultRows(open(agg.quarterly, waiting && waiting.q), open(agg.monthly, waiting && waiting.m));
  const qs = agg.quarterly.map(q => q.quarter), ms = agg.monthly.map(m => m.month), fys = rsFYList(agg.quarterly);
  const section = (key, labels, defaults, valueOf) => {
    const out = defaults.map((d, i) => {
      const label = labels.includes(picks[key][i]) ? picks[key][i] : d;
      return { label, value: valueOf(label) };
    });
    const top = out[0].value;
    return { labels, rows: out.map((r, i) => ({ ...r, chg: i && top != null && r.value ? (top - r.value) / r.value : null })) };
  };
  const mean = list => (list.length ? list.reduce((a, r) => a + r[f], 0) / list.length : null);
  const m = section('m', ms.slice().reverse(), defs.m.map(i => ms[i]), l => mAvgOf(agg.monthly[ms.indexOf(l)], rf));
  const avg6 = m6AvgOf(daily, m.rows[0].label, rf);
  m.avg6 = { value: avg6, chg: avg6 ? (m.rows[0].value - avg6) / avg6 : null };
  const s = contractsSegSummary(daily, f);
  return {
    daily,
    fy: section('fy', fys, defs.fy.filter(l => fys.includes(l)), l => fyAvgOf(agg.quarterly, l, rf)),
    q: section('q', qs.slice().reverse(), defs.q.map(i => qs[i]), l => qAvgOf(agg.quarterly[qs.indexOf(l)], rf)),
    m,
    w: { last5: s.weekly.last5, prev5: s.weekly.prev5.value, last10: mean(daily.slice(-10)),
      last20: s.weekly.last20.value, last45: s.weekly.last45.value,
      monFri: WEEKDAYS.reduce((a, d) => a + s.day_of_week[d].latest, 0) / WEEKDAYS.length },
  };
}

// 'FY 2027 December' → 'FY 2027 Dec', so it fits with four tables in a row; quarters and years as they are
function mclShortLabel(label) {
  return label.replace(/^(FY \d{4} [A-Z][a-z]{2})[a-z]+$/, '$1');
}

function mclTableHTML(model, name) {
  const hdr = cells => `<tr class="xl-col-hdr">${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
  const tr = (cur, label, value, c1 = '', c2 = '') =>
    `<tr${cur ? ' class="xl-r-cur"' : ''}><td>${label}</td><td>${xlValPlain(value, 2)}</td><td>${c1}</td><td>${c2}</td></tr>`;
  const picker = (key, what, s) => s.rows.map((r, i) => tr(i === 0,
    `<select class="xl-row-sel" data-mcl-sel="${key}" data-mcl-row="${i}" aria-label="${escHtml(name)}, ${what} row ${i + 1}">${
      s.labels.map(l => `<option value="${escHtml(l)}"${l === r.label ? ' selected' : ''}>${escHtml(mclShortLabel(l))}</option>`).join('')}</select>`,
    r.value, i ? wireChg(r.chg) : '')).join('');
  const { w, m } = model;
  const l5 = lastFiveBreakdown(model.segKey, [{ exchange: 'mcx', daily_all: model.daily }]);
  const l5Title = lastFiveTitle(l5);
  return `<table class="xl-period-table">
    <colgroup><col class="xl-col-period"><col class="xl-col-val"><col class="xl-col-chg1"><col class="xl-col-chg2"></colgroup>
    <tbody class="xl-sec">${hdr(['Financial Year', '₹ Cr', '% chg', ''])}${picker('fy', 'financial year', model.fy)}</tbody>
    <tbody class="xl-sec">${hdr(['Quarter&gt;&gt;', '₹ Cr', '% chg', ''])}${picker('q', 'quarter', model.q)}</tbody>
    <tbody class="xl-sec">${hdr(['Month&gt;&gt;', '₹ Cr', '% chg', ''])}${picker('m', 'month', m)}${
      tr(false, `<span class="mcl-avg6">${AVG_6M_LABEL}</span>`, m.avg6.value, wireChg(m.avg6.chg))}</tbody>
    <tbody class="xl-sec">${hdr(['Week&gt;&gt;', '₹ Cr', 'WoW', '<span title="Last 5, 10 and 20 days, each vs the last 45 days">vs 45D</span>'])}${
      tr(true, lastFiveLabel(l5Title) + lastFiveChip(l5, l5Title), w.last5.value, wireChg(w.last5.wow), wireChg(w.last5.wo10w))}${
      tr(false, 'Prev 5 Days', w.prev5)}${tr(false, 'Last 10 Days', w.last10, '', wireChg(rsVs45(w.last10, w.last45)))}${tr(false, 'Last 20 Days', w.last20, '', wireChg(rsVs45(w.last20, w.last45)))}${
      tr(false, 'Last 45 Days', w.last45)}${tr(false, '<span title="The latest Monday to Friday, averaged">Mon–Fri Avg</span>', w.monFri)}</tbody>
  </table>`;
}

// One segment's tables: the commodity on show beside its charts, or all four
function mclSegHTML(doc, rowsBy, segKey, mcxLast, show, cycle) {
  const segLabel = MCL_SEGS.find(s => s[0] === segKey)[1];
  const tables = MCL_COMMODITIES.filter(u => show === 'all' || u === show).map(und => {
    const name = ccLabel(doc, und), model = mclModel(rowsBy[und], segKey, mclPicks);
    return `<div class="xl-segment"><div class="xl-seg-header">${escHtml(name)}</div><div class="mcl-scroll">${
      model ? mclTableHTML({ ...model, segKey }, name) : '<p class="rs-unit-empty">No data.</p>'}</div></div>`;
  }).join('');
  const rows = rowsBy[MCL_COMMODITIES[0]], f = getRevFieldObj(segKey).dField;
  const first = rows[0].date, last = rows[rows.length - 1].date;
  const out = rows.filter(r => r[f] == null).map(r => rxDate(r.date));
  const withFigure = rows.filter(r => r[f] != null);
  const wait = withFigure.length ? mclWaiting(contractsAggregates(withFigure), withFigure) : null;
  const early = wait ? [wait.q, wait.m].filter(Boolean).map(mclShortLabel) : [];
  const waitText = wait ? `${escHtml(early.join(' and '))} ${early.length > 1 ? 'have' : 'has'} ${wait.n} session${wait.n === 1 ? '' : 's'} so far, `
    + `so the tables open on the periods before until the ${MCO_MIN_SESSIONS}th; pick ${early.length > 1 ? 'them' : 'it'} in a row to see ${early.length > 1 ? 'them' : 'it'} now. ` : '';
  const split = { total: 'futures revenue is split across commodities by futures notional, and its options revenue by options premium',
    options: 'options revenue is split across commodities by options premium',
    futures: 'futures revenue is split across commodities by futures notional' }[segKey];
  const names = [['all', 'All four']].concat(MCL_COMMODITIES.map(u => [u, escHtml(ccLabel(doc, u))]));
  return rxPanel({ title: 'Period tables', meta: `${segLabel.toLowerCase()} revenue · ₹ Cr · daily avg · to ${rxDate(last)}`,
    right: rxSeg('mclShow', names, show, 'Commodity') + rxSeg('mclSeg', MCL_SEGS, segKey, 'Segment'),
    body: `<div class="rx-pb">${show === 'all' ? `<div class="mcl-grid">${tables}</div>`
      : `<div class="mco-detail">${tables}${mcoDetailHTML(ccLabel(doc, show), cycle)}</div>`}</div>`,
    foot: `${waitText}MCX reports revenue by segment: each session's ${split}. A commodity includes all its contract sizes. `
    + `Choosing a period changes that row for all four commodities. Data start ${rxDate(first)}, so ${escHtml(rows[0].fy)} and ${escHtml(rows[0].fy_quarter)} are part periods.`
    + `${out.length ? ` ${out.join(', ')} left out: MCX's file gives every option a premium of 0.` : ''}`
    + `${mcxLast > last ? ` MCX's commodity figures for ${rxDate(mcxLast)} are not in yet.` : ''}` });
}

// Fills #mcxCommodityOverview and #mcxCommodityLedger on the Commodities tab; the segment, the commodity
// on show and the picked periods survive a rebuild
async function buildMcxCommodityLedgers() {
  const box = document.getElementById('mcxCommodityLedger');
  if (!box) return;
  const seq = ++mclBuildSeq;
  let failed = false;
  try {
    await ccLoad();
  } catch (err) {
    console.error('MCX commodity tables failed to load:', err);
    failed = !CC_DATA.doc;
  }
  if (seq !== mclBuildSeq || currentExchange !== 'mcx') return;   // rebuilt or switched away while loading
  const daily = DATA.daily_all || [];
  const rowsBy = failed ? {} : Object.fromEntries(MCL_COMMODITIES.map(u => [u, mclRows(CC_DATA.doc.daily, daily, u)]));
  if (failed || !rowsBy[MCL_COMMODITIES[0]].length) {
    const top = document.getElementById('mcxCommodityOverview');
    if (top) top.innerHTML = '';
    box.innerHTML = `<p class="fee-note">${failed ? 'Couldn\'t load the per-commodity data. Try again in a moment.' : 'No per-commodity data yet.'}</p>`;
    return;
  }
  const draw = () => {
    const field = getRevFieldObj(mclSeg).dField;
    const rows = mclShow === 'all' ? [] : rowsBy[mclShow].filter(r => r[field] != null);
    const cycle = rows.length ? mcoCycleFor(mclShow, mclSeg, rows.map(r => r.date), rows.map(r => r[field])) : null;
    box.innerHTML = mclSegHTML(CC_DATA.doc, rowsBy, mclSeg, daily[daily.length - 1].date, mclShow, cycle);
    if (rows.length) mcoDrawDetail(rows, cycle);
    const pick = (group, set) => rxOnSeg(box, group, v => {
      set(v);
      box.querySelector(`[data-rx-seg="${group}"] [data-value="${v}"]`)?.focus();
    });
    pick('mclSeg', onSeg);
    pick('mclShow', onShow);
  };
  const overview = () => drawMcxCommodityOverview(CC_DATA.doc, daily, onSeg, und => {
    onShow(und);
    document.querySelector(`#mcxCommodityOverview [data-mco-open="${und}"]`)?.focus({ preventScroll: true });
    box.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
  const drawAll = () => { drawMexStrips(); overview(); draw(); };
  const onSeg = v => { mclSeg = v; drawAll(); };
  const onShow = v => { mclShow = v; drawAll(); };
  box.onchange = e => {
    const s = e.target.closest('select[data-mcl-sel]');
    if (!s) return;
    const { mclSel: key, mclRow: row } = s.dataset;
    const table = [...box.querySelectorAll('table')].indexOf(s.closest('table'));
    const picks = mclPicks[key].slice();
    picks[+row] = s.value;
    mclPicks = { ...mclPicks, [key]: picks };
    draw();
    box.querySelectorAll('table')[table]?.querySelector(`select[data-mcl-sel="${key}"][data-mcl-row="${row}"]`)?.focus();
  };
  drawAll();
  mclOnShow('tables', drawAll);
}
