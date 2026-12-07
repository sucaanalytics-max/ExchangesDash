// ========================
// FUTURES VS CASH (All view)
// ========================
// The group's F&O names' near futures against their cash closes, each evening, from
// data/futures_basis.json (scripts/futures_basis.py, which computes every figure and rule):
// the swap (future cheap: a holder sells the shares and buys the future), the selective
// cash-and-carry (basis at least 3 points a year above the Nifty's) and the calendar-spread
// watch (next month's carry 4 points below the near month's). The rules and their backtest
// record are the Capital Markets Signal Book's (section 12, Dec 2026), shown as fixed text.

const BASIS_STATE = { seq: 0, sym: null, measure: 'ann' };

const BASIS_RULES = {
  swap:     { label: 'Swap into the future', short: 'Swap', field: 'rev_gain', chip: 'ok' },
  carry:    { label: 'Cash-and-carry', short: 'Carry', field: 'excess', chip: 'ok' },
  calendar: { label: 'Calendar spread (watch)', short: 'Calendar watch', field: 'term', chip: 'data' },
};

const BASIS_MEASURES = {
  ann:      { label: 'Basis a year against the Nifty\'s', short: 'Basis vs Nifty' },
  rev_gain: { label: 'A holder\'s gain from swapping into the future', short: 'Swap gain' },
  term:     { label: 'Next month\'s carry against the near month\'s', short: 'Next vs near' },
};

// Percentage points a year: 0.0378 → "+3.8 pts"
function basisPts(frac, digits = 1) {
  if (frac == null || !isFinite(frac)) return '—';
  return `${frac >= 0 ? '+' : '−'}${Math.abs(frac * 100).toFixed(digits)} pts`;
}

// The names each rule holds for today, split into signals and blocked ones
function basisRuleCounts(names) {
  const out = {};
  Object.keys(BASIS_RULES).forEach(k => { out[k] = { signal: [], blocked: [] }; });
  (names || []).forEach(m => (m.signals || []).forEach(s => {
    if (out[s.kind]) out[s.kind][s.status === 'signal' ? 'signal' : 'blocked'].push(m.label);
  }));
  return out;
}

// Annualised lines leave out the sessions this close to expiry, where a few rupees of
// basis make tens of points a year (the carry and calendar rules need 20 days or more)
const BASIS_CHART_MIN_TAU = 10;

// Chart lines for one name and measure: [{ key, label, values }] and the rule's line, if any
function basisChartSeries(data, sym, measure) {
  const s = (data && data.series) || {};
  const own = (s.names || {})[sym] || {};
  const rules = (data && data.rules) || {};
  const label = ((data.names || []).find(m => m.symbol === sym) || {}).label || sym;
  const annual = measure !== 'rev_gain';
  const keep = (values, tau) => (values || []).map((v, i) =>
    (annual && tau && tau[i] != null && tau[i] < BASIS_CHART_MIN_TAU ? null : v));
  const lines = [{ key: 'name', label, values: keep(own[measure], own.tau1) }];
  let threshold = null;
  if (measure === 'ann') {
    const nifty = keep(s.nifty_ann, s.nifty_tau);
    lines.push({ key: 'nifty', label: 'Nifty', values: nifty });
    lines.push({ key: 'bar', label: `Nifty + ${fmtNum((rules.carry_min_excess || 0.03) * 100, 0)} pts (carry rule)`,
      values: nifty.map(v => (v == null ? null : v + (rules.carry_min_excess || 0.03))) });
  } else if (measure === 'rev_gain') {
    threshold = { label: `${fmtNum((rules.swap_min_gain || 0.005) * 100, 1)} % (swap rule)`, value: rules.swap_min_gain || 0.005 };
  } else if (measure === 'term') {
    threshold = { label: `${fmtNum((rules.calendar_max_term || -0.04) * 100, 0)} pts (calendar rule)`, value: rules.calendar_max_term || -0.04 };
  }
  return { dates: s.dates || [], lines, threshold };
}

async function basisLoad() {
  try {
    return (await fetchDataFile('./data/futures_basis.json')).json;
  } catch (e) {
    return null;
  }
}

function basisRuleCell(m, kind) {
  const s = (m.signals || []).find(x => x.kind === kind);
  const v = m[BASIS_RULES[kind].field];
  const text = kind === 'swap' ? rxSignedPct(v, 2) : basisPts(v);
  if (!s) return `<td>${text}</td>`;
  const cls = s.status === 'signal' ? 'rx-hl rx-up' : 'rx-hl';
  const title = s.status === 'signal' ? `${BASIS_RULES[kind].label}: the rule holds` : `Rule holds but blocked: ${s.why.join('; ')}`;
  return `<td class="${cls}" title="${escHtml(title)}"><b>${text}</b></td>`;
}

function basisChipsHTML(m) {
  const chips = (m.signals || []).map(s => s.status === 'signal'
    ? rxChip(escHtml(BASIS_RULES[s.kind].short), BASIS_RULES[s.kind].chip)
    : `<span title="${escHtml(s.why.join('; '))}">${rxChip(`${escHtml(BASIS_RULES[s.kind].short)}: blocked`, 'warn')}</span>`);
  if (m.ban_today) chips.push(rxChip('in ban', 'bad'));
  else if (m.ban_next) chips.push(rxChip('in ban next session', 'bad'));
  if (m.div_before_expiry != null) chips.push(rxChip(`dividend ₹${fmtNum(m.div_before_expiry, 2)} before expiry`, 'warn'));
  else if (m.next_dividend) chips.push(`<span title="${escHtml(m.next_dividend.subject)}">${rxChip(`ex-dividend ${escHtml(rxDate(m.next_dividend.ex_date))}`, 'data')}</span>`);
  return chips.join(' ') || '<span class="rx-src">—</span>';
}

function basisTableHTML(data) {
  // The rule columns come first after the name, so a phone shows them without scrolling
  const rows = (data.names || []).map(m => `<tr>
      <td><b>${escHtml(m.label)}</b></td>
      <td>${rxSignedPct(m.carry, 2)}</td>
      <td>${rxSignedPct(m.ann, 1)}</td>
      ${basisRuleCell(m, 'carry')}
      ${basisRuleCell(m, 'swap')}
      ${basisRuleCell(m, 'calendar')}
      <td class="basis-flags">${basisChipsHTML(m)}</td>
      <td>${escHtml(rxDate(m.e1).replace(/ \d{4}$/, ''))} · ${m.tau1} d</td>
      <td>${rxRupee(m.S, 2)}</td>
      <td>${rxRupee(m.F1, 2)}</td>
      <td>${fmtNum(m.contracts1, 0)}</td>
      <td class="rx-l"><span class="rx-src">${escHtml(m.symbol)}</span></td>
    </tr>`).join('');
  return `<div class="rx-scroll"><table class="rx-table">
    <thead><tr><th scope="col">Name</th>
      <th scope="col" title="(future + dividends going ex before expiry) ÷ cash − 1">Basis to expiry</th>
      <th scope="col" title="Basis to expiry × 365 ÷ days">A year</th>
      <th scope="col" class="rx-hl" title="Basis a year − the Nifty future's basis a year. Carry rule: at least +3 pts, 20–40 days to expiry">vs Nifty</th>
      <th scope="col" class="rx-hl" title="Discount to cash + the Nifty's carry to expiry − 0.3 % costs. Swap rule: above +0.5 %, 5 days or more to expiry">Swap gain</th>
      <th scope="col" class="rx-hl" title="Next month's carry a year − the near month's. Calendar watch: −4 pts or lower, 20 days or more to expiry">Next vs near</th>
      <th scope="col" class="rx-l">Rules and flags</th>
      <th scope="col" title="Near expiry and calendar days to it">Expiry</th>
      <th scope="col" title="NSE cash close (EQ series)">Cash</th>
      <th scope="col" title="Near-month future's close">Future</th>
      <th scope="col" title="Near future's contracts traded on the day">Contracts</th>
      <th scope="col" class="rx-l">NSE symbol</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function basisSignalsHTML(data) {
  const list = data.signals || [];
  const n = ((data.rules || {}).signal_sessions) || 60;
  if (!list.length) return `<div class="rx-empty"><b>No rule held in the last ${n} sessions</b></div>`;
  const val = (kind, v) => (kind === 'swap' ? rxSignedPct(v, 2) : basisPts(v));
  const rows = list.map(e => `<tr>
      <td>${escHtml(rxDate(e.first))}</td>
      <td class="rx-l"><b>${escHtml(e.label)}</b></td>
      <td class="rx-l">${escHtml(BASIS_RULES[e.kind].label)}</td>
      <td>${val(e.kind, e.first_value)}</td>
      <td>${val(e.kind, e.best_value)}</td>
      <td>${e.sessions}</td>
      <td>${escHtml(rxDate(e.last))}</td>
      <td>${escHtml(rxDate(e.expiry))}</td>
    </tr>`).join('');
  return `<div class="rx-scroll"><table class="rx-table">
    <thead><tr><th scope="col">First session</th><th scope="col" class="rx-l">Name</th><th scope="col" class="rx-l">Rule</th>
      <th scope="col" title="The rule's figure at the first session it held">At first</th>
      <th scope="col" title="Highest swap gain or excess, lowest calendar term, while it held">Best</th>
      <th scope="col" title="Sessions the rule held in this series">Sessions</th>
      <th scope="col">Last held</th><th scope="col">Series expiry</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function basisHowHTML() {
  return rxHow('How this is read', `
    <p><b>Where the figures come from.</b> NSE's end-of-day F&amp;O and cash bhavcopies for every session (the near future is the nearest expiry after the day; the cash price is the EQ close), its F&amp;O ban list for the day and the next session, and dividends from its corporate-actions feed, read each weekday evening. A year's figures use calendar days to expiry; the Nifty's is its near future against the index. Figures are at the close: on screen during the day the gaps differ.</p>
    <ul>
      <li><b>Swap into the future</b> (reverse cash-and-carry). A holder sells the shares, buys the near future and takes the shares back at expiry, since stock futures settle by delivery; the sale proceeds earn the Nifty's carry meanwhile. The rule: the gain after 0.3 % round-trip costs is above 0.5 %, i.e. the future is more than 0.8 % below its fair value (the cash price plus interest to expiry), with 5 days or more to go. Since 2021, outside ban days, 87 swaps (one per name and series) made a median 0.83 % over a median 27 days at the closes that showed the gap; taken a day late, at the next close, a median 0.43 % (76 % still gained, worst −0.85 %). Acting while both prices are on screen keeps more of it. Selling realises capital gains, and the future needs margin (about 20 %).</li>
      <li><b>Cash-and-carry, only when the basis is rich.</b> Buy cash and sell the future when the name's basis a year is at least 3 points above the Nifty's, at the start of a monthly series (20–40 days to expiry), and roll while the gap lasts. Since late 2024: 8.9 % a year gross, 7.6 % after rolling the future, against 3.9 % for the Nifty on the same dates, all 78 series positive after rolling costs; entered a day late, 6.4 % against 4.7 %, one series lost 0.26 %. Otherwise use Nifty arbitrage or a liquid fund.</li>
      <li><b>Calendar spread (watch only).</b> When the next month's future implies a carry at least 4 points a year below the near month's (with 20 days or more to go), short the near month and buy the next, held to near expiry: +0.25 % of notional a trade after 0.15 % costs, 70 % won, t 2.75 over 295 series. The 4-point line is the backtest's quartile cut, chosen in sample: paper-trade it.</li>
      <li><b>Blocked.</b> A rule that holds is shown as blocked when the stock is in the day's or the next session's ban list (no new futures positions), or a dividend goes ex before the near expiry (before the next expiry, for the calendar): NSE adjusts futures for large dividends, and the backtests left those series out. Until NSE posts the next session's ban list (in the evening), that check is open.</li>
      <li>Source of the backtest figures: Tusk's Capital Markets Signal Book, section 12 (December 2026), on NSE's files from 2019. They are fixed text, not recomputed from this file. Groww, ICICI Pru AMC, SBI Funds, Nuvama, UTI, ABSL, NSDL and IEX have no stock futures; NSE itself trades only on BSE.</li>
    </ul>`);
}

async function buildBasis() {
  const el = document.getElementById('basisContent');
  if (!el) return;
  const seq = ++BASIS_STATE.seq, ex = currentExchange;
  el.innerHTML = `<div class="rx">${rxPanel({ title: 'Futures vs cash', body: '<div class="rx-empty"><b>Loading NSE\'s futures and cash closes…</b></div>' })}</div>`;
  const data = await basisLoad();
  if (seq !== BASIS_STATE.seq || currentExchange !== ex) return;   // rebuilt or switched away while loading
  VIEW_SOURCES.basis = [];   // its own file: not the exchanges' revenue snapshots
  updateSnapshotNotice();
  if (!data || !(data.names || []).length) {
    el.innerHTML = `<div class="rx">${rxPanel({ title: 'Futures vs cash', body: '<div class="rx-empty"><b>No futures data yet</b>The evening run fills data/futures_basis.json from NSE\'s files.</div>' })}</div>`;
    return;
  }
  const names = data.names;
  if (!names.some(m => m.symbol === BASIS_STATE.sym)) {
    // open on the first name a rule holds for, else the first name
    BASIS_STATE.sym = (names.find(m => (m.signals || []).some(s => s.status === 'signal')) || names[0]).symbol;
  }
  const n = data.nifty || {};
  const counts = basisRuleCounts(names);
  const ban = data.ban || {}, next = ban.next || {};
  const divs = data.dividends || {};
  const status = [
    rxChip(`close of ${escHtml(rxDate(data.trade_date))}`, 'data'),
    next.posted ? rxChip(`ban list for ${escHtml(rxDate(next.date))} read`, 'ok')
      : rxChip(`ban list for ${escHtml(rxDate(next.date))} not posted yet`, 'warn'),
    divs.ok ? rxChip('dividends checked', 'ok') : `<span title="${escHtml(divs.error || '')}">${rxChip('dividends not checked', 'warn')}</span>`,
  ].join(' ');
  const kpi = (kind, i) => {
    const c = counts[kind];
    const value = c.signal.length ? String(c.signal.length) : '0';
    const sub = c.signal.length ? escHtml(c.signal.join(', '))
      : c.blocked.length ? `none; blocked: ${escHtml(c.blocked.join(', '))}` : 'no name today';
    return rxKpi(escHtml(BASIS_RULES[kind].label), value, sub, { accent: i === 0 && c.signal.length > 0 });
  };
  const kpis = rxKpis([
    rxKpi('Nifty basis a year', rxSignedPct(n.ann, 1),
      n.index ? `future ${fmtNum(n.future, 1)} against ${fmtNum(n.index, 1)} · ${n.tau} days to ${escHtml(rxDate(n.expiry))}` : 'not in the file'),
    kpi('swap', 0), kpi('carry', 1), kpi('calendar', 2),
  ], `Rules at the close of ${rxDate(data.trade_date)}`);
  const notIn = (data.not_in_fo || []).map(x => x.label).join(', ');
  const measures = Object.entries(BASIS_MEASURES).map(([k, m]) => [k, escHtml(m.short)]);

  el.innerHTML = `<div class="rx">
    <div class="rx-bar" style="position:static">
      <div class="rx-grp">${status}</div>
      <p class="rx-foot">Futures against cash at the close of ${escHtml(rxDate(data.trade_date))}; a rule that holds today is acted on at the next session (${escHtml(rxDate(data.next_session))}).</p>
    </div>
    ${kpis}
    ${rxPanel({ title: 'Each name\'s near future against its cash close', meta: `${names.length} names with stock futures · ${escHtml(rxDate(data.trade_date))}`,
      body: basisTableHTML(data),
      foot: `Highlighted figures meet their rule; a bold figure without colour meets it but is blocked (hover for why). Basis to expiry adds dividends going ex before expiry to the future. ${notIn ? `No stock futures: ${escHtml(notIn)}.` : ''}`,
      how: basisHowHTML() })}
    ${rxPanel({ title: 'Over time', meta: '<span data-basis="meta"></span>',
      body: `<div class="basis-ctl">${rxSeg('basisMeasure', measures, BASIS_STATE.measure, 'Measure')}
          <label class="basis-pick">Name <select class="rx-in basis-sel" data-basis="sym" aria-label="Name shown">${names.map(m =>
            `<option value="${escHtml(m.symbol)}"${m.symbol === BASIS_STATE.sym ? ' selected' : ''}>${escHtml(m.label)}</option>`).join('')}</select></label></div>
        ${rxCanvas('chartBasisHistory')}<div class="rx-pb" data-basis="legend"></div>`,
      foot: `Each session's close. The annualised lines leave out the last ${BASIS_CHART_MIN_TAU} days before each expiry, where a few rupees of basis make tens of points a year; the swap gain is not annualised and keeps them. Other gaps are sessions the name had no near future with a cash close (before it joined F&amp;O, or files NSE did not post).` })}
    ${rxPanel({ title: 'When the rules held', meta: `last ${(data.rules || {}).signal_sessions || 60} sessions · one line per name, rule and monthly series`,
      body: basisSignalsHTML(data),
      foot: 'Signals only (blocked days left out). The backtests took the first session; acting at the next close kept about half of a swap\'s gap.' })}
  </div>`;
  const root = el.firstElementChild;
  const draw = () => {
    const s = basisChartSeries(data, BASIS_STATE.sym, BASIS_STATE.measure);
    const colors = { name: RX.model, nifty: RX.ink2, bar: RX.grey };
    const sets = s.lines.map(l => ({
      label: l.label, data: l.values.map(v => (v == null ? null : v * 100)),
      borderColor: colors[l.key], backgroundColor: colors[l.key], borderWidth: l.key === 'name' ? 2 : 1.5,
      borderDash: l.key === 'bar' ? [4, 3] : undefined, pointRadius: 0, pointHoverRadius: 3, tension: 0, spanGaps: false }));
    if (s.threshold) {
      sets.push({ label: s.threshold.label, data: s.dates.map(() => s.threshold.value * 100), borderColor: RX.grey,
        borderWidth: 1.5, borderDash: [4, 3], pointRadius: 0, pointHoverRadius: 0, tension: 0 });
    }
    const meta = root.querySelector('[data-basis="meta"]');
    if (meta) meta.textContent = `${BASIS_MEASURES[BASIS_STATE.measure].label} · ${s.dates.length} sessions`;
    root.querySelector('[data-basis="legend"]').innerHTML = rxLegend(sets.map((d, i) => ({
      label: escHtml(d.label), color: d.borderColor, kind: d.borderDash ? 'dash' : 'line' })));
    const unit = BASIS_STATE.measure === 'rev_gain' ? '% of the price' : '% a year';
    rxChart('basisHistory', 'chartBasisHistory', 260, {
      type: 'line',
      data: { labels: s.dates.map(d => rxDate(d)), datasets: sets },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { tooltip: { callbacks: {
          label: ctx => (ctx.parsed.y == null ? '' : ` ${ctx.dataset.label}: ${ctx.parsed.y >= 0 ? '+' : '−'}${Math.abs(ctx.parsed.y).toFixed(2)} %`) } } },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 7, maxRotation: 0, autoSkip: true } },
          y: { grace: '6%', title: { display: true, text: unit }, ticks: { includeBounds: false, callback: v => `${v > 0 ? '+' : ''}${fmtNum(v, 1)} %` } },
        },
      },
    });
  };
  root.querySelector('[data-basis="sym"]').addEventListener('change', e => { BASIS_STATE.sym = e.target.value; draw(); });
  rxOnSeg(root, 'basisMeasure', v => { BASIS_STATE.measure = v; draw(); });
  draw();
  RX_TAB_REFRESH.basis = draw;
}
