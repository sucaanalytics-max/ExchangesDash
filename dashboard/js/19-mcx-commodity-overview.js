// dashboard/js/19-mcx-commodity-overview.js — the top of the MCX view's Commodities tab: every commodity's
// revenue a day in one table, what moved MCX between two periods, and each commodity's last five
// sessions against what is usual at that point of its options expiry cycle. Drawn by
// buildMcxCommodityLedgers (19-mcx-commodity-ledger.js), which splits MCX's revenue by commodity.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// MCX's options expiry dates: a JS copy of expiry_calendar.MCX_OPTIONS_EXPIRIES
// (scripts/check_expiry_calendar.py checks the two match)
const MCX_OPTIONS_EXPIRIES = {
  silver: [
    '2024-11-26', '2025-02-24', '2025-04-24', '2025-06-25', '2025-07-28', '2025-08-27', '2025-09-25',
    '2025-10-28', '2025-11-26', '2025-12-24', '2026-01-27', '2026-02-24', '2026-03-26', '2026-04-24',
    '2026-05-26', '2026-06-24', '2026-07-28', '2026-08-28', '2026-09-24', '2026-10-27', '2026-11-27',
    '2026-12-28', '2027-01-25', '2027-02-26', '2027-03-25', '2027-04-28', '2027-05-26', '2027-06-28',
    '2027-07-27', '2027-08-27', '2027-09-27', '2027-10-25', '2027-11-26',
  ],
  gold: [
    '2024-09-24', '2024-11-26', '2024-12-31', '2025-01-27', '2025-02-28', '2025-03-26', '2025-04-30',
    '2025-05-27', '2025-06-30', '2025-07-25', '2025-08-29', '2025-09-23', '2025-10-31', '2025-11-26',
    '2025-12-31', '2026-01-27', '2026-02-27', '2026-03-24', '2026-04-30', '2026-05-27', '2026-06-30',
    '2026-07-29', '2026-08-31', '2026-09-25', '2026-10-30', '2026-11-27', '2026-12-31', '2027-01-29',
    '2027-02-26', '2027-03-29', '2027-04-30', '2027-05-28', '2027-06-30', '2027-07-29', '2027-08-31',
    '2027-09-28', '2027-10-28', '2027-11-26',
  ],
  crude: [
    '2024-09-17', '2024-10-17', '2024-11-15', '2024-12-16', '2025-01-15', '2025-02-17', '2025-03-17',
    '2025-04-16', '2025-05-15', '2025-06-16', '2025-07-17', '2025-08-14', '2025-09-17', '2025-10-16',
    '2025-11-17', '2025-12-16', '2026-01-14', '2026-02-17', '2026-03-17', '2026-04-16', '2026-05-14',
    '2026-06-16', '2026-07-16', '2026-08-17', '2026-09-17', '2026-10-15', '2026-11-17', '2026-12-16',
    '2027-01-15', '2027-02-17', '2027-03-17', '2027-04-15', '2027-05-17', '2027-06-17',
  ],
  natgas: [
    '2026-01-22', '2026-02-20', '2026-03-24', '2026-04-23', '2026-05-22', '2026-06-23', '2026-07-24',
    '2026-08-24', '2026-09-23', '2026-10-23', '2026-11-20', '2026-12-23', '2027-01-21', '2027-02-19',
    '2027-03-23', '2027-04-23', '2027-05-21',
  ],
};
// The tab's one order
const MCO_KEYS = ['silver', 'gold', 'crude', 'natgas', 'copper', 'others'];
const MCO_COMPARE = [['m', 'Month'], ['q', 'Quarter'], ['fy', 'FY']];
// A period with fewer so far is not compared yet
const MCO_MIN_SESSIONS = 5;
// The sessions read against the cycle
const MCO_LAST = 5;
// The average the cycle is measured on
const MCO_BASE = 45;
// Past cycles behind "usual", at most
const MCO_CYCLES = 8;
const MCO_MIN_CYCLES = 4;
// Sessions either side of expiry on the cycle chart
const MCO_SPAN = 10;
// Further than this from any listed expiry: the list has run out
const MCO_NEAR = 15;
let mcoCompare = 'm';

function mcoMean(list) { return list.length ? list.reduce((a, v) => a + v, 0) / list.length : null; }

function mcoMedian(list) {
  const s = list.slice().sort((a, b) => a - b), h = s.length >> 1;
  return !s.length ? null : s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

// Each session's revenue by commodity for a segment: { date, fy, fy_quarter, by, all }, oldest first. `by` has
// MCO_KEYS, others being whatever the first five leave. Sessions without the per-commodity file, or
// whose revenue can't be split (mclRates), are left out.
function mcoRows(commodityDaily, mcxDaily, seg) {
  const byDate = new Map((commodityDaily || []).filter(r => r.mcx).map(r => [r.date, r.mcx]));
  const out = [];
  (mcxDaily || []).forEach(r => {
    const mcx = byDate.get(r.date);
    if (!mcx) return;
    const k = mclRates(mcx, r.fut_rev, r.opt_rev);
    if ((seg !== 'options' && k.fut == null) || (seg !== 'futures' && k.opt == null)) return;
    const of = c => (seg === 'options' || !c.f ? 0 : k.fut * c.f[1]) + (seg === 'futures' || !c.o ? 0 : k.opt * (c.o[2] || 0));
    const all = (seg === 'options' ? 0 : r.fut_rev) + (seg === 'futures' ? 0 : r.opt_rev);
    const by = {};
    let named = 0;
    MCO_KEYS.slice(0, -1).forEach(u => { by[u] = of(mcx[u] || {}); named += by[u]; });
    by.others = Math.max(0, all - named);
    out.push({ date: r.date, fy: r.fy, fy_quarter: r.fy_quarter, by, all });
  });
  return out;
}

// Weekdays MCX trades after `after`, up to and including `to` (ISO dates)
function mcoOpenDays(after, to) {
  let n = 0;
  for (let t = Date.parse(after) + 864e5; t <= Date.parse(to); t += 864e5) {
    const d = new Date(t), iso = d.toISOString().slice(0, 10);
    if (d.getUTCDay() % 6 && !MCX_HOLIDAYS.includes(iso)) n++;
  }
  return n;
}

// Last calendar day of the month, quarter or financial year holding `iso`
function mcoPeriodEnd(iso, cmp) {
  const y = +iso.slice(0, 4), m = +iso.slice(5, 7);
  const end = cmp === 'm' ? m : cmp === 'q' ? Math.ceil(m / 3) * 3 : m > 3 ? 15 : 3;
  return new Date(Date.UTC(y, end, 0)).toISOString().slice(0, 10);
}

// The latest period and the one before it: { now, before, part, waiting }, each { key, rows }. A period
// still under way is set against the same number of sessions from the start of the one before, so both
// cover the same part of the expiry cycle; one with under MCO_MIN_SESSIONS sessions waits (`waiting`).
function mcoPeriods(rows, cmp) {
  const keyOf = r => (cmp === 'm' ? r.date.slice(0, 7) : cmp === 'q' ? r.fy_quarter : r.fy);
  const groups = [];
  rows.forEach(r => {
    const g = groups[groups.length - 1], key = keyOf(r);
    if (g && g.key === key) g.rows.push(r); else groups.push({ key, rows: [r] });
  });
  if (groups.length < 2) return null;
  const last = rows[rows.length - 1].date;
  let part = mcoOpenDays(last, mcoPeriodEnd(last, cmp)) > 0, waiting = null;
  if (part && groups[groups.length - 1].rows.length < MCO_MIN_SESSIONS && groups.length > 2) {
    waiting = groups.pop();
    part = false;
  }
  const now = groups[groups.length - 1], prev = groups[groups.length - 2];
  return { now, before: part ? { key: prev.key, rows: prev.rows.slice(0, now.rows.length) } : prev, part, waiting };
}

// Averages a session in both periods, the change, and the share of MCX's revenue, by commodity and for 'all'
function mcoMoves(p) {
  const avg = (rows, k) => mcoMean(rows.map(r => (k === 'all' ? r.all : r.by[k])));
  const all = avg(p.now.rows, 'all');
  return Object.fromEntries(MCO_KEYS.concat('all').map(k => {
    const now = avg(p.now.rows, k), before = avg(p.before.rows, k);
    return [k, { now, before, diff: now - before, pct: before >= 0.005 ? now / before - 1 : null, share: all ? now / all : null }];
  }));
}

// The session index of each listed expiry. One still to come is counted on in MCX's open weekdays
function mcoAnchors(dates, expiries) {
  const last = dates[dates.length - 1];
  return expiries.filter(e => e >= dates[0]).map(e => {
    if (e > last) return dates.length - 1 + mcoOpenDays(last, e);
    let i = dates.length - 1;
    while (dates[i] > e) i--;
    return i;
  });
}

// A commodity's last MCO_LAST sessions against what is usual that many sessions from an expiry. At the same
// distance in up to MCO_CYCLES past cycles, the same average was some share of its MCO_BASE-session
// average; the median of those shares × today's MCO_BASE-session average is the usual. Scaling by the
// average, rather than comparing ₹ with ₹, keeps growth in MCX's volumes out of it.
// { now, base, usual, vs, off, expiry, n, curve: [{ off, usual, now }] }, null when it can't be said.
function mcoCycle(dates, vals, expiries) {
  const i = dates.length - 1;
  const anchors = mcoAnchors(dates, expiries || []);
  if (!anchors.length || i + 1 < MCO_BASE) return null;
  const at = anchors.reduce((b, z, j) => (Math.abs(z - i) < Math.abs(anchors[b] - i) ? j : b), 0);
  const a = anchors[at], off = i - a;
  if (Math.abs(off) > MCO_NEAR) return null;
  const avg = (end, n) => mcoMean(vals.slice(end - n + 1, end + 1));
  const ratio = (end, n) => avg(end, n) / avg(end, MCO_BASE);
  const past = anchors.slice(0, at).filter(z => z + off - MCO_BASE + 1 >= 0).slice(-MCO_CYCLES);
  if (past.length < MCO_MIN_CYCLES) return null;
  const now = avg(i, MCO_LAST), base = avg(i, MCO_BASE);
  const usual = base * mcoMedian(past.map(z => ratio(z + off, MCO_LAST)));
  const curve = [];
  for (let k = -MCO_SPAN; k <= MCO_SPAN; k++) {
    const seen = past.filter(z => z + k - MCO_BASE + 1 >= 0 && z + k <= i);
    curve.push({ off: k, usual: mcoMedian(seen.map(z => ratio(z + k, 1))),
      now: a + k <= i && a + k - MCO_BASE + 1 >= 0 ? ratio(a + k, 1) : null });
  }
  return { now, base, usual, vs: usual ? now / usual - 1 : null, off, expiry: expiries.filter(e => e >= dates[0])[at], n: past.length, curve };
}

// mcoCycle for a segment: futures have no options expiry cycle
function mcoCycleFor(und, seg, dates, vals) { return seg === 'futures' ? null : mcoCycle(dates, vals, MCX_OPTIONS_EXPIRIES[und]); }

function mcoCr(v) { return `₹${fmtNum(Math.abs(v), 2)} Cr`; }

function mcoSigned(v) {
  const r = +v.toFixed(2);
  return r ? `${r > 0 ? '+' : '−'}${fmtNum(Math.abs(r), 2)}` : '0.00';
}

// Signed whole %, with no sign on a change that rounds to 0
function mcoPct(v) { return v == null ? '—' : Math.round(v * 100) ? rxSignedPct(v, 0) : '0 %'; }

function mcoJoin(list) { return list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`; }

// "10 sessions after expiry (16 Dec)"
function mcoWhen(c) {
  const n = Math.abs(c.off), day = rxDate(c.expiry).replace(/ \d{4}$/, '');
  return n ? `${n} session${n === 1 ? '' : 's'} ${c.off > 0 ? 'after' : 'before'} ${day}` : `expiry day, ${day}`;
}

// The reading above the table: the change, the commodities behind it, and the last five sessions
// allowing for the expiry cycle. `name` gives a commodity's name.
function mcoReadHTML(moves, cycles, nowText, beforeText, name) {
  const t = moves.all, up = t.diff >= 0;
  const named = MCO_KEYS.filter(k => k !== 'others').map(k => ({ k, d: moves[k].diff })).filter(x => Math.abs(x.d) >= 0.05);
  const same = named.filter(x => x.d >= 0 === up && Math.abs(x.d) >= 0.1 * Math.abs(t.diff)).sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 3);
  const other = named.filter(x => x.d >= 0 !== up).sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 2);
  const list = xs => mcoJoin(xs.map((x, i) => `${i ? name(x.k).toLowerCase() : name(x.k)} ${mcoCr(x.d)}`));
  const low = s => s.charAt(0).toLowerCase() + s.slice(1);
  let html = `<b>${nowText} averaged ${mcoCr(t.now)} a day, ${Math.abs(t.diff) < 0.005 ? 'level with' : `${mcoCr(t.diff)} (${fmtNum(Math.abs(t.pct) * 100, 0)} %) ${up ? 'more' : 'less'} than`} ${beforeText}.</b>`;
  if (same.length) html += ` ${list(same).replace(' ₹', ` ${up ? 'added' : 'took off'} ₹`)}${other.length ? `; ${low(list(other)).replace(' ₹', ` ${up ? 'took off' : 'added'} ₹`)}` : ''}.`;
  const cyc = Object.keys(cycles).filter(k => cycles[k]).map(k => ({ k, vs: cycles[k].vs }));
  if (cyc.length) {
    const lo = cyc.filter(x => x.vs <= -0.1).sort((a, b) => a.vs - b.vs), hi = cyc.filter(x => x.vs >= 0.1).sort((a, b) => b.vs - a.vs);
    const say = (xs, word) => `${mcoJoin(xs.map(x => `${name(x.k).toLowerCase()} (${rxSignedPct(x.vs, 0)})`))} ${word} usual`;
    const bits = [lo.length ? say(lo, 'below') : '', hi.length ? say(hi, 'above') : ''].filter(Boolean);
    html += ` Last ${MCO_LAST} sessions, allowing for the expiry cycle: ${bits.length ? bits.join('; ') : 'all close to usual'}.`;
  }
  return html.replace(/ (?=%|Cr)/g, '\u00a0');   // a figure and its unit stay on one line
}

// A commodity's 20-session average over the last year of sessions, as a small line on its own range
function mcoSpark(vals) {
  const from = Math.max(19, vals.length - 250), pts = [];
  for (let i = from; i < vals.length; i++) pts.push(mcoMean(vals.slice(i - 19, i + 1)));
  if (pts.length < 2) return '';
  const lo = Math.min(...pts), span = Math.max(...pts) - lo || 1, w = 96, h = 24;
  const xy = pts.map((v, i) => `${(2 + i / (pts.length - 1) * (w - 6)).toFixed(1)},${(h - 3 - (v - lo) / span * (h - 6)).toFixed(1)}`);
  const [ex, ey] = xy[xy.length - 1].split(',');
  return `<svg class="mco-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${xy.join(' ')}" fill="none" stroke="${RX.model}" stroke-width="1.5" stroke-linejoin="round"/><circle cx="${ex}" cy="${ey}" r="2" fill="${RX.model}"/></svg>`;
}

function mcoTableHTML(rows, moves, cycles, nowHead, beforeHead, name) {
  const chg = (v, text) => `<td class="${+v.toFixed(3) > 0 ? 'rx-up' : +v.toFixed(3) < 0 ? 'rx-dn' : ''}">${text}</td>`;
  const body = MCO_KEYS.concat('all').map(k => {
    const m = moves[k], vals = rows.map(r => (k === 'all' ? r.all : r.by[k])), c = cycles[k];
    const last5 = mcoMean(vals.slice(-MCO_LAST)), base = mcoMean(vals.slice(-MCO_BASE));
    const label = k === 'all' ? 'All MCX' : escHtml(name(k));
    const first = MCL_COMMODITIES.includes(k)
      ? `<button type="button" class="mco-open" data-mco-open="${k}" aria-pressed="${mclShow === k}" title="Show ${label}'s period table and charts">${label}</button>` : label;
    return `<tr${k === 'all' ? ' class="rx-sub"' : mclShow === k ? ' class="mco-on"' : ''}>
      <td class="rx-l"><i class="cc-sw" style="background:${CC_TOP_COLORS[k] || 'transparent'}"></i>${first}</td>
      <td>${fmtNum(m.now, 2)}</td><td class="mco-nar">${fmtNum(m.before, 2)}</td>
      ${chg(m.diff, mcoSigned(m.diff))}${m.pct == null ? '<td>—</td>' : chg(Math.round(m.pct * 100), mcoPct(m.pct))}
      <td class="mco-nar">${m.share == null ? '—' : `${fmtNum(m.share * 100, k === 'all' ? 0 : 1)} %`}</td>
      <td class="mco-nar">${mcoSpark(vals)}</td>
      <td class="mco-g">${fmtNum(last5, 2)}</td>
      <td class="rx-dim mco-nar">${mcoPct(base >= 0.005 ? last5 / base - 1 : null)}</td>
      <td class="rx-hl">${c ? `<b class="${Math.round(c.vs * 100) > 0 ? 'mco-up' : Math.round(c.vs * 100) < 0 ? 'mco-dn' : ''}">${mcoPct(c.vs)}</b>` : '—'}</td>
      <td class="rx-l mco-when">${c ? escHtml(mcoWhen(c)) : ''}</td>
    </tr>`;
  }).join('');
  return `<div class="rx-scroll"><table class="rx-table mco-t">
    <thead>
      <tr><th scope="col" class="rx-l" rowspan="2">Commodity</th><th scope="colgroup" colspan="6" class="rx-c">Average a session, ₹ Cr</th>
        <th scope="colgroup" colspan="4" class="rx-c mco-g">Last ${MCO_LAST} sessions</th></tr>
      <tr><th scope="col">${nowHead}</th><th scope="col" class="mco-nar">${beforeHead}</th><th scope="col">Change</th><th scope="col">%</th>
        <th scope="col" class="mco-nar" title="Share of MCX's revenue in the later period">Share</th><th scope="col" class="mco-nar" title="20-session average over the last year of sessions, each on its own scale">1 year</th>
        <th scope="col" class="mco-g">₹ Cr</th><th scope="col" class="mco-nar" title="Against the last ${MCO_BASE} sessions' average, wherever the expiry falls">vs ${MCO_BASE}D</th>
        <th scope="col" class="rx-hl" title="Against the usual at this distance from an options expiry">vs usual</th><th scope="col" class="rx-l">Options expiry</th></tr>
    </thead>
    <tbody>${body}</tbody>
  </table></div>`;
}

// Figures on a bar chart's bars: `text(i)` above (or below a fall), in ink
const MCO_BAR_TEXT = {
  id: 'mcoBarText',
  afterDatasetsDraw(chart, args, opts) {
    const ctx = chart.ctx, bars = chart.getDatasetMeta(0).data;
    ctx.save();
    ctx.font = `600 ${bars.length && bars[0].width < 34 ? 10 : 11.5}px ${RX_FONT}`;
    ctx.fillStyle = RX.ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    bars.forEach((b, i) => ctx.fillText(opts.text[i], b.x, Math.min(b.y, b.base) - 4));
    ctx.restore();
  },
};

// The steps from one period's average to the next, largest change first: [{ label, from, to, text, kind }]
function mcoSteps(moves, beforeHead, nowHead, name) {
  let at = moves.all.before;
  const steps = MCO_KEYS.map(k => ({ k, d: moves[k].diff })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).map(({ k, d }) => {
    const s = { label: name(k), from: at, to: at + d, text: mcoSigned(d), kind: d >= 0 ? 'up' : 'down' };
    at += d;
    return s;
  });
  const total = (label, v) => ({ label, from: 0, to: v, text: fmtNum(v, 2), kind: 'total' });
  return [total(beforeHead, moves.all.before), ...steps, total(nowHead, moves.all.now)];
}

function mcoDrawSteps(steps) {
  const color = { total: RX.ink2, up: RX.pos, down: RX.neg };
  const chart = rxChart('mcoMove', 'chartMcoMove', 230, {
    type: 'bar',
    data: { labels: steps.map(s => s.label.split(' ')), datasets: [{ data: steps.map(s => [s.from, s.to]),
      backgroundColor: steps.map(s => color[s.kind]), borderSkipped: false, minBarLength: 2, maxBarThickness: 84 }] },
    options: {
      layout: { padding: { top: 18 } },
      plugins: { mcoBarText: { text: steps.map(s => s.text) },
        tooltip: { callbacks: { title: i => steps[i[0].dataIndex].label, label: i => ` ${steps[i.dataIndex].kind === 'total' ? '₹' : ''}${steps[i.dataIndex].text} Cr a session` } } },
      scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, keepAll: true } },
        y: { beginAtZero: true, ticks: { maxTicksLimit: 6 }, title: { display: true, text: '₹ Cr a session' } } },
    },
    plugins: [MCO_BAR_TEXT],
  });
  rxFixHeight(chart);
}

// Fills #mcxCommodityOverview for the picked segment. onSeg(v) changes the segment everywhere on the
// tab, onOpen(und) shows a commodity in the period tables above.
function drawMcxCommodityOverview(doc, daily, onSeg, onOpen) {
  const root = document.getElementById('mcxCommodityOverview');
  if (!root) return;
  const rows = mcoRows(doc.daily, daily, mclSeg);
  const p = rows.length ? mcoPeriods(rows, mcoCompare) : null;
  if (!p) { root.innerHTML = ''; return; }
  const name = k => (k === 'others' ? 'Others' : ccLabel(doc, k));
  const label = key => (mcoCompare === 'm' ? ccMonthLabel(key) : key);
  const moves = mcoMoves(p), n = p.now.rows.length, dates = rows.map(r => r.date);
  const cycles = Object.fromEntries(MCL_COMMODITIES.map(u => [u, mcoCycleFor(u, mclSeg, dates, rows.map(r => r.by[u]))]));
  const split = mcvSplit(p, doc.daily, daily, mclSeg);
  const nowHead = label(p.now.key), beforeHead = label(p.before.key);
  const beforeCol = p.part ? `${beforeHead}, first ${p.before.rows.length}` : beforeHead;
  const nowText = p.part ? `${nowHead} to date` : nowHead;
  const beforeText = p.part ? `the first ${p.before.rows.length} sessions of ${beforeHead}` : beforeHead;
  const segText = MCL_SEGS.find(s => s[0] === mclSeg)[1].toLowerCase();
  const waiting = p.waiting ? ` ${label(p.waiting.key)} has ${p.waiting.rows.length} session${p.waiting.rows.length === 1 ? '' : 's'} so far: it is compared from its ${MCO_MIN_SESSIONS}th.` : '';
  root.innerHTML = rxPanel({ title: 'MCX revenue by commodity', meta: `${segText === 'total' ? 'futures and options' : segText} · to ${rxDate(dates[dates.length - 1])}`,
    right: rxSeg('mcoSeg', MCL_SEGS, mclSeg, 'Segment') + rxSeg('mcoCompare', MCO_COMPARE, mcoCompare, 'Compare by'),
    body: `<div class="rx-pb"><p class="mco-read">${mcoReadHTML(moves, cycles, nowText, beforeText, name)}</p></div>
      ${mcoTableHTML(rows, moves, cycles, nowHead, beforeCol, name)}
      <div class="rx-pb cc-top-grid mcv-grid"><div><h3 class="cc-top-h">What moved MCX <span class="rx-meta">from ${beforeText} to ${nowText}, ₹ Cr a session</span></h3>${rxCanvas('chartMcoMove')}</div>
        <div>${mcvChartHTML(split)}</div></div>
      ${mcvDetailHTML(split, p, mclSeg, name)}`,
    foot: `${mclSeg === 'futures' ? 'Futures do not follow the options expiry cycle, so "vs usual" is for Total and Options only.'
      : `"vs usual" allows for the expiry cycle: options revenue builds up to an expiry and falls after it, so "vs ${MCO_BASE}D" alone mostly shows where the expiry fell.`}${waiting}`,
    how: rxHow('How this is worked out', `<ul>
      <li><b>Split:</b> MCX reports revenue by segment. Each session's futures revenue is split across commodities by futures notional, its options revenue by options premium. Others: zinc, aluminium, lead, nickel, steel, electricity, agri and indices.</li>
      <li><b>Periods:</b> the latest month, quarter or financial year against the one before. One still under way is set against the same number of sessions from the start of the one before.</li>
      <li><b>vs usual:</b> the last ${MCO_LAST} sessions' average against the usual at the same distance from the nearest options expiry. At that distance in the last ${MCO_CYCLES} cycles, the same five-session average was some share of its ${MCO_BASE}-session average; the usual is the median share × today's ${MCO_BASE}-session average. Over May to December 2026 this strayed less from the actual figure than "vs ${MCO_BASE}D" for all four commodities, in Total and in Options. It is a comparison, not a forecast.</li>
      ${MCV_HOW}
      <li><b>Expiry dates:</b> the full-size contracts' options, from MCX's files; natural gas's are two business days before its futures expiry. Mini contracts can expire on other days. Copper and Others have too little options trading for a cycle.</li>
    </ul>`) });
  mcoDrawSteps(mcoSteps(moves, beforeHead, nowHead, name));
  mcvDraw(split, name);
  const again = (group, set) => rxOnSeg(root, group, v => {
    set(v);
    root.querySelector(`[data-rx-seg="${group}"] [data-value="${v}"]`)?.focus();
  });
  again('mcoSeg', onSeg);
  again('mcoCompare', v => { mcoCompare = v; drawMcxCommodityOverview(doc, daily, onSeg, onOpen); });
  root.onclick = e => {
    const b = e.target.closest('[data-mco-open]');
    if (b) onOpen(b.dataset.mcoOpen);
  };
}

// ── One commodity's charts, beside its period table ─────────────────────────
function mcoDetailHTML(title, cycle) {
  return `<div class="mco-side">
    <h3 class="cc-top-h">${escHtml(title)} by month <span class="rx-meta">₹ Cr a session</span></h3>
    ${mclSeg === 'total' ? rxLegend([{ label: 'Options', color: RX.model }, { label: 'Futures', color: RX.above }]) : ''}
    ${rxCanvas('chartMcoMonth')}
    ${cycle ? `<h3 class="cc-top-h mco-h2">Through the options expiry cycle <span class="rx-meta">each session as % of its ${MCO_BASE}-session average</span></h3>
    ${rxLegend([{ label: `This cycle (expiry ${rxDate(cycle.expiry)})`, color: RX.ink, kind: 'line' }, { label: `Usual: median of ${cycle.n} past cycles`, color: RX.model, kind: 'dash' }])}
    ${rxCanvas('chartMcoCycle')}` : ''}
  </div>`;
}

// `rows`: mclRows of the commodity
function mcoDrawDetail(rows, cycle) {
  const months = [];
  rows.forEach(r => {
    const key = r.date.slice(0, 7), g = months[months.length - 1];
    if (g && g.key === key) g.rows.push(r); else months.push({ key, rows: [r] });
  });
  const last = rows[rows.length - 1].date, part = mcoOpenDays(last, mcoPeriodEnd(last, 'm')) > 0;
  const set = (label, field, color) => ({ label, data: months.map(m => mcoMean(m.rows.map(r => r[field]).filter(v => v != null))),
    backgroundColor: months.map((m, i) => (part && i === months.length - 1 ? rxAlpha(color, 0.45) : color)), borderColor: '#FFFFFF', borderWidth: { top: 1 }, stack: 's' });
  const sets = [mclSeg !== 'futures' ? set('Options', 'opt_rev', RX.model) : null, mclSeg !== 'options' ? set('Futures', 'fut_rev', RX.above) : null].filter(Boolean);
  rxFixHeight(rxChart('mcoMonth', 'chartMcoMonth', 225, {
    type: 'bar',
    data: { labels: months.map(m => ccMonthLabel(m.key)), datasets: sets },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { tooltip: { callbacks: {
        title: i => `${ccMonthLabel(months[i[0].dataIndex].key)}${part && i[0].dataIndex === months.length - 1 ? ' to date' : ''}`,
        label: c => ` ${c.dataset.label}: ₹${fmtNum(c.raw, 2)} Cr a session`,
        footer: i => `${sets.length > 1 ? `Total: ₹${fmtNum(i.reduce((a, c) => a + c.raw, 0), 2)} Cr · ` : ''}${months[i[0].dataIndex].rows.length} sessions` } } },
      scales: { x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { stacked: true, beginAtZero: true, ticks: { maxTicksLimit: 6 } } },
    },
  }));
  if (!cycle) return;
  const line = (label, key, color, extra) => ({ label, data: cycle.curve.map(c => (c[key] == null ? null : c[key] * 100)), borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0, ...extra });
  rxFixHeight(rxChart('mcoCycle', 'chartMcoCycle', 225, {
    type: 'line',
    data: { labels: cycle.curve.map(c => (c.off ? `${c.off > 0 ? '+' : '−'}${Math.abs(c.off)}` : 'Expiry')),
      datasets: [line('This cycle', 'now', RX.ink, {}), line('Usual', 'usual', RX.model, { borderDash: [5, 4] })] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { cpSwitchLine: { indices: [MCO_SPAN] }, tooltip: { callbacks: {
        title: i => { const o = cycle.curve[i[0].dataIndex].off; return o ? `${Math.abs(o)} session${Math.abs(o) === 1 ? '' : 's'} ${o > 0 ? 'after' : 'before'} expiry` : 'Expiry day'; },
        label: c => ` ${c.dataset.label}: ${fmtNum(c.raw, 0)} %` } } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 11, maxRotation: 0 }, title: { display: true, text: 'sessions from expiry' } },
        y: { beginAtZero: true, ticks: { maxTicksLimit: 6, callback: v => `${v} %` } } },
    },
    plugins: [CP_SWITCH_LINE],
  }));
}
