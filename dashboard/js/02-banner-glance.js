// dashboard/js/02-banner-glance.js — Live bar, phone glance view, rebuildAll.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// LIVE BAR (top of the page)
// ========================

// An exchange's dashboard file at standard rates, the basis of the live polls and
// /api/revenue: the live bar's last resort, and what live figures are compared
// with (actual close, QTD average). The preloaded MARKET_RAW copy serves when
// there is one; otherwise the file is fetched.
const TODAY_RATES_DATA = {};    // exchange → { json, at } at-today's-rates file
async function todayRatesData(ex) {
  if (MARKET_RAW[ex]) return MARKET_RAW[ex];
  const c = TODAY_RATES_DATA[ex];
  if (c && Date.now() - c.at < DATA_MAX_AGE_MS) return c.json;
  try {
    const json = (await fetchDataFile(`./data/${ex}_dashboard_data.json`)).json;
    TODAY_RATES_DATA[ex] = { json, at: Date.now() };
    return json;
  } catch (e) {
    return null;
  }
}

// /api/* responses are cached at Vercel's edge (vercel.json), so their URLs
// carry no cache-busting parameter: one function call serves every viewer.
let BANNER_AT = 0;         // ms of the bar's last refresh
let BANNER_SEQ = 0;
const LIVE_BAR = {};       // exchange → its reading (liveBarReading), once read

// ========================
// LIVE BAR — across the top of every exchange view: revenue and contracts booked so far
// and the projected full day for NSE, BSE and MCX, then India VIX (vixTickerNow, 21-vix.js).
// The figures are the live cards' (liveCardFor / liveContractsCardFor,
// 10-revenue-summary.js), so the bar, the Live Predictor and the phone view agree.
// A reading is { state, time, date, rev, ctr, note, tip }: state 'live' | 'stale' (a late
// poll in market hours) | 'over' (the session's last poll) | 'cut' (MCX: the readings stopped
// well before the close) | 'final' (its actual close, or the last day in the daily file); rev and ctr are { booked, pred, tip } (pred null once
// the session is over). Revenue is at standard rates.
// ========================
function liveBarReading(ex, rev, ctr, orDelayed) {
  if (rev.kind !== 'live' && rev.kind !== 'closed' && !(orDelayed && rev.kind === 'stale')) return null;
  const open = rev.kind !== 'closed' && rev.actual == null;
  // Polls without a count are left out of the contracts card: one older than the revenue is not shown beside it
  const old = !!ctr && ctr.actual == null && ctr.elapsed < rev.elapsed;
  const has = ctr && !old && ctr.sessDate === rev.sessDate && (ctr.actual ?? ctr.booked) != null;
  const seg = name => (rev.segs.find(s => s[0] === name) || [])[1];
  // BSE posts options premium later than cash: a cash-only poll is partial, and no basis for a full day
  const partial = ex === 'bse' && open && !seg('Options') && seg('Cash') > 0;
  return {
    state: rev.actual != null ? 'final' : open ? rev.kind : rev.cut ? 'cut' : 'over',
    time: rev.time, date: rev.sessDate, age: rev.age, partial,
    noCtr: old ? `No contract count in the latest poll; the last one was at ${ctr.time} IST` : null,
    rev: { booked: rev.actual ?? rev.booked, pred: open && !partial ? rev.pred : null,
      tip: liveCardTip(ex, partial ? { ...rev, pred: null, range: null, outsideRange: null } : rev) },
    ctr: has ? { booked: ctr.actual ?? ctr.booked, pred: open && ctr.actual == null ? ctr.pred : null, tip: liveCardTip(ex, ctr) } : null,
  };
}

// The official contracts of one daily row (null when it has none)
function liveBarDayContracts(ex, row) {
  const c = row && contractsDailyRows([row], ex)[0];
  return c ? { booked: c.total_rev, pred: null, tip: 'The official count, from the daily data' } : null;
}

// The last day in the exchange's daily file (null without one)
function liveBarLastDay(ex, data) {
  const rows = (data && (data.daily_all || data.daily)) || [], last = rows[rows.length - 1];
  if (!last) return null;
  return { state: 'final', date: last.date, rev: { booked: last.total_rev, pred: null, tip: 'The last full day in the daily data' },
    ctr: liveBarDayContracts(ex, last) };
}

async function updateLatestRevBanner() {
  if (!document.getElementById('latestRevBanner')) return;

  BANNER_AT = Date.now();
  const seq = ++BANNER_SEQ;
  const got = {};
  const fromCards = orDelayed => LIVE_CARD_EXCHANGES.forEach(ex => {
    if (got[ex]) return;
    try { got[ex] = liveBarReading(ex, liveCardFor(ex), liveContractsCardFor(ex), orDelayed); }
    catch (err) { console.error(`Live bar: ${ex} reading failed`, err); }
  });
  try {
    // 1. The live cards' reading
    await Promise.all(LIVE_CARD_EXCHANGES.map(fetchLiveCardFiles));
  } catch (err) {
    console.error('Live bar: fetch failed', err);
  }
  fromCards(false);

  // 2. Poll feed delayed or down: /api/revenue reads NSE & BSE directly (revenue only)
  if (!got.nse || !got.bse) {
    try {
      const res = await fetch('/api/revenue');
      const data = res.ok ? await res.json() : {};
      ['nse', 'bse'].forEach(ex => {
        const r = data[ex], date = r && normalizeTradeDateJS(r.trade_date);
        const today = date === istDateOf();
        // Today's figure carried forward after a failed read is no better than the delayed poll below
        if (got[ex] || !r || !r.has_data || (r.stale_since && today)) return;
        const live = !r.stale_since && today;
        got[ex] = { state: live ? 'live' : 'over', date, partial: live && !!r.options_pending,
          rev: { booked: r.total_revenue, pred: null, tip: 'Read from the exchange directly: the live polls are late, so there is no projection' }, ctr: null };
      });
    } catch (e) { /* fall through */ }
  }
  // …else the delayed poll (BSE's site often refuses the direct read)
  fromCards(true);

  // 3. The daily file's last day when it is later than a finished reading, or there is none;
  // else the finished day's official contracts when its polls had no count
  await Promise.all(LIVE_CARD_EXCHANGES.map(async ex => {
    const r = got[ex];
    if (r && (r.state === 'live' || r.state === 'stale')) return;
    const data = r ? rawFor(ex) : await todayRatesData(ex);
    const day = liveBarLastDay(ex, data);
    if (day && (!r || day.date > r.date)) got[ex] = day;
    else if (r && !r.ctr) r.ctr = liveBarDayContracts(ex, ((data && data.daily_all) || []).find(x => x.date === r.date));
  }));
  if (seq !== BANNER_SEQ) return;   // a newer refresh has started
  Object.assign(LIVE_BAR, got);
  renderLiveBar();
}

const LIVE_BAR_STATE = {
  live: r => (r.time ? `Live ${r.time}` : 'Live'), stale: r => `Delayed, ${r.time}`,
  over: r => `Session over, ${fmtTradeDate(r.date)}`, cut: r => `Last read ${r.time}, ${fmtTradeDate(r.date)}`, final: r => `Full day, ${fmtTradeDate(r.date)}`,
};
const LIVE_BAR_STATE_TIP = {
  live: () => 'Latest poll', stale: r => `The last poll is ${r.age != null ? `${r.age} min old` : 'late'}`,
  over: r => `${r.time ? `Last poll ${r.time} IST. ` : ''}The official close comes with the evening data`,
  cut: r => `The readings stopped at ${r.time} IST, before the close: not the full day. The official close comes with the evening data`,
  final: () => 'The official close, from the daily data',
};

// One exchange's cell: name and state, then revenue and contracts, booked and projected
function liveBarCellHTML(ex, r) {
  const name = `<b class="lb-name">${ex.toUpperCase()}</b>`;
  if (!r) return `<div class="lb-cell lb-cell--${ex}"><span class="lb-head"><i></i>${name}<span class="lb-state">No live feed</span></span></div>`;
  const open = r.state === 'live' || r.state === 'stale';
  const row = (cls, label, x, dp) => `<span class="lb-label lb-${cls}" title="${x ? x.tip : ''}">${label}</span>
    <span class="lb-v lb-${cls}" title="${x ? x.tip : r.noCtr || 'Not published yet'}">${x ? fmtNum(x.booked, dp) : '—'}</span>
    <span class="lb-p lb-${cls}"${x ? ` title="${x.tip}"` : ''}>${open ? (x && x.pred != null ? fmtNum(x.pred, dp) : '—') : ''}</span>`;
  const label = LIVE_BAR_STATE[r.state](r), tip = LIVE_BAR_STATE_TIP[r.state](r);
  const state = r.partial ? `<span class="lb-state lb-state--warn" title="${tip}. Cash revenue only: BSE has not posted options premium for this session yet">${r.state === 'stale' ? `${label}, cash only` : 'Cash only so far'}</span>`
    : `<span class="lb-state${r.state === 'stale' || r.state === 'cut' ? ' lb-state--warn' : ''}" title="${tip}">${label}</span>`;
  return `<div class="lb-cell lb-cell--${ex} lb--${r.state}">
    <span class="lb-head"><i></i>${name}${state}</span><span class="lb-col">Booked</span><span class="lb-col">${open ? 'Projected' : ''}</span>
    ${row('rev', 'Revenue, ₹ Cr', r.rev, 1)}
    ${row('ctr', 'Contracts, Cr', r.ctr, 2)}
  </div>`;
}

// Draws the bar from the last readings (nothing before the first). The VIX cell and the
// VIX panel's sync are fenced off, so a VIX failure never takes down the exchanges.
function renderLiveBar() {
  const el = document.getElementById('latestRevBanner');
  if (!el || !Object.keys(LIVE_BAR).length) return;
  let vix = '';
  try { vix = vixTickerHTML(vixTickerNow()); } catch (e) { console.warn('VIX ticker failed', e); }
  el.innerHTML = `<div class="lb-phone" aria-hidden="true"><span>Booked, then projected</span><span>Revenue, ₹ Cr</span><span>Contracts, Cr</span></div>`
    + LIVE_CARD_EXCHANGES.map(ex => liveBarCellHTML(ex, LIVE_BAR[ex])).join('') + vix;
  try { vixPanelSyncToday(); } catch (e) { console.warn('VIX panel sync failed', e); }
}

// ========================
// GLANCE VIEW (phones)
// ========================
// The default screen at ≤640 px: one card stack per exchange (today's live
// revenue and its age, predicted end of day, the Revenue Summary block at its
// default rows per segment, share price against the regression fair value),
// with its own exchange switch and a link to the full
// dashboard. It reads the preloaded MARKET_DATA / MARKET_RAW caches and the
// live files, so it never waits for the full view's tabs to build. A viewer
// who picks "Full view" keeps it on later visits (localStorage).
const GLANCE_STORAGE_KEY = 'exchangesdash.view';
const GLANCE_MEDIA = window.matchMedia ? window.matchMedia('(max-width: 640px)') : { matches: false };
const GLANCE_SHARE = {};   // exchange → { json, at } share file with the live quote applied
let GLANCE_EX = 'nse';
let GLANCE_SEQ = 0;        // drops a render that a newer one has overtaken

function glancePref() {
  try { return localStorage.getItem(GLANCE_STORAGE_KEY); } catch (e) { return null; }
}

function setGlancePref(v) {
  try { localStorage.setItem(GLANCE_STORAGE_KEY, v); } catch (e) { /* storage blocked: not remembered */ }
}

function glanceActive() { return document.body.classList.contains('glance-mode'); }

function enterGlance(remember) {
  if (isViewKey(currentExchange)) return;   // the glance covers exchanges only
  if (remember) setGlancePref('glance');
  if (COMBINED_VIEWS[currentExchange] == null) GLANCE_EX = currentExchange;
  document.body.classList.add('glance-mode');
  document.getElementById('glanceView').hidden = false;
  document.getElementById('headerTitle').textContent = 'At a glance';
  updateHeaderExchange(GLANCE_EX);
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.glance === '1'));
  document.getElementById('sidebar').classList.remove('open');
  renderGlance();
}

// Leaves the glance for the full dashboard; with `remember`, later visits open
// on the full view too. A tab chosen from the menu leaves it without that.
async function exitGlance(remember) {
  if (!glanceActive()) return;
  if (remember) setGlancePref('full');
  document.body.classList.remove('glance-mode');
  document.getElementById('glanceView').hidden = true;
  if (GLANCE_EX !== currentExchange) {
    document.querySelectorAll('.exchange-btn').forEach(b => b.classList.toggle('active', b.dataset.exchange === GLANCE_EX));
    await switchExchange(GLANCE_EX);
  } else {
    updateHeaderExchange(currentExchange);
    const active = document.querySelector('.nav-item.active[data-tab]') || document.querySelector('.nav-item[data-tab]');
    if (active) active.click();
  }
}

async function glanceShare(ex) {
  const c = GLANCE_SHARE[ex];
  if (c && Date.now() - c.at < DATA_MAX_AGE_MS) return c.json;
  try {
    const json = (await fetchDataFile(`./data/${ex}_share_analysis.json`)).json;
    await applyLiveStockPrice(json, ex);
    GLANCE_SHARE[ex] = { json, at: Date.now() };
    return json;
  } catch (e) {
    return null;
  }
}

async function glanceLiveFiles(ex) {
  if (ex !== 'nse' && ex !== 'bse') return { live: null, hourly: null };
  const hourly = async () => {
    for (const url of [`/api/live?exchange=${ex}&file=hourly`, `./data/${ex}_live_hourly.json`]) {
      try {
        const res = await fetch(url);
        if (res.ok) return await res.json();
      } catch (e) { /* next source */ }
    }
    return null;
  };
  const [live, hr] = await Promise.all([fetchLiveFile(ex), hourly()]);
  return { live, hourly: hr };
}

function glanceAge(ts) {
  const mins = Math.round((Date.now() - parseUtcTs(ts).getTime()) / 60000);
  if (!isFinite(mins) || mins < 0) return '';
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  return h < 24 ? `${h} h ${mins % 60} min ago` : `${Math.floor(h / 24)} d ago`;
}

function glanceBadge(v, na) {
  if (na || v == null || isNaN(v)) return '<span class="glance-chg glance-chg--na">—</span>';
  const cls = v > 0.0001 ? 'up' : v < -0.0001 ? 'down' : 'flat';
  return `<span class="glance-chg glance-chg--${cls}">${(v > 0.0001 ? '+' : '') + (v * 100).toFixed(1)}%</span>`;
}

function glanceCard(title, body, extraClass = '') {
  return `<section class="glance-card${extraClass}"><h2 class="glance-card-title">${title}</h2>${body}</section>`;
}

// Today: the live reading when it is a fresh sample of today's IST session,
// else the latest full day from the daily file.
function glanceTodayCard(ex, live, hourly, raw) {
  const rev = live && live.revenue;
  const todayIST = istDateOf();
  const tradeDate = rev && (normalizeTradeDateJS(rev.trade_date));
  const isLive = !!rev && rev.has_data && !rev.stale_since && tradeDate === todayIST;
  const daily = (raw && raw.daily_all) || [];
  const last = daily[daily.length - 1];
  if (!isLive) {
    if (!last) return '';
    return glanceCard('Latest full day', `
      <div class="glance-big">₹${fmtNum(last.total_rev, 1)}<span class="glance-unit"> Cr</span></div>
      <div class="glance-sub">${fmtTradeDate(last.date, true)} · end-of-day file${ex === 'mcx' ? '' : ' · market closed or not yet open'}</div>`);
  }
  const hhmm = parseUtcTs(live.updated_at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const samples = hourly && hourly.date === todayIST ? (hourly.samples || []) : [];
  const lastS = samples[samples.length - 1];
  // The figure the live bar shows (liveCardModel: the latest hourly
  // sample), so the phone never shows two "today" numbers on one screen
  const cardS = samples.filter(s => s.elapsed_minutes > 0 && s.total_revenue != null).slice(-1)[0];
  const booked = cardS ? cardS.total_revenue : rev.total_revenue;
  // The live card's predicted close (the share-of-day estimate), so the phone
  // shows what the full view shows; the poll's own model when the card has none
  const card = typeof liveCardFor === 'function' ? liveCardFor(ex) : null;
  const useCard = card && card.sessDate === todayIST && card.pred != null;
  const pred = useCard ? card.pred : lastS && lastS.predicted_eod;
  const method = useCard && card.predSource === 'share'
    ? `share of the close past sessions had reached by now${card.range ? ` · range ₹${fmtNum(card.range.lo, 1)}–${fmtNum(card.range.hi, 1)} Cr` : ''}`
    : lastS && lastS.pred_method ? (lastS.pred_method.startsWith('historical') ? 'from past sessions\' intraday curves' : 'straight-line') : '';
  const partial = rev.options_pending ? '<div class="glance-note">Partial: BSE has not posted options premium yet — cash only.</div>' : '';
  return glanceCard(`Today <span class="glance-live">LIVE</span>`, `
      <div class="glance-big">₹${fmtNum(booked, 1)}<span class="glance-unit"> Cr</span></div>
      <div class="glance-sub">as of ${hhmm} IST · ${glanceAge(live.updated_at)}</div>
      ${partial}
      <div class="glance-row"><span>Predicted end of day</span><strong>${pred != null ? '₹' + fmtNum(pred, 1) + ' Cr' : '—'}</strong></div>
      ${pred != null ? `<div class="glance-sub">${method}</div>` : ''}`);
}

// '16-Oct-2026 14:30' / '16/10/26' / '2026-10-16' → '2026-10-16'
function normalizeTradeDateJS(s) {
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  let m = /^(\d{2})[\/-](\d{2})[\/-](\d{2,4})(?!\d)/.exec(s);
  if (m) return (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + m[2] + '-' + m[1];
  m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(s);
  if (m) {
    const mon = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2].toLowerCase()) + 1;
    return mon ? `${m[3]}-${String(mon).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
  }
  return null;
}

function glanceShareCard(ex, share) {
  if (!share || !share.latest) return '';
  const lat = share.latest;
  const priceSub = lat.is_live
    ? `live ${parseUtcTs(lat.live_updated_at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} IST`
    : `close ${fmtTradeDate(lat.date)}`;
  let fv;
  if (share.status === 'collecting') {
    fv = `<div class="glance-sub">Regression fair value after ${share.min_days_required} trading days (${share.n_days} so far)</div>`;
  } else if (lat.price_pred == null) {
    const why = share.methodology && share.methodology.gate_reasons && share.methodology.gate_reasons[0];
    fv = `<div class="glance-row"><span>Fair value</span><strong>withheld</strong></div>${why ? `<div class="glance-sub">${why}</div>` : ''}`;
  } else {
    const up = lat.price_pred / lat.price_actual - 1;
    const h = share.methodology && share.methodology.holdout;
    fv = `<div class="glance-row"><span>Regression fair value</span><strong>₹${fmtNum(lat.price_pred, 0)}</strong></div>
      <div class="glance-row"><span>Upside</span>${glanceBadge(up)}</div>
      ${h && !h.beats_naive ? '<div class="glance-note">Out of sample this model has not beaten “price unchanged”.</div>' : ''}`;
  }
  return glanceCard(`Share price · ${share.ticker}`, `
    <div class="glance-big">₹${fmtNum(lat.price_actual, 0)}</div>
    <div class="glance-sub">${priceSub}${lat.is_live && lat.live_pct_change != null ? ' · ' + (lat.live_pct_change >= 0 ? '+' : '') + Number(lat.live_pct_change).toFixed(2) + '% today' : ''}</div>
    ${fv}`);
}

// The desktop Revenue Summary block at its default rows (rsPhoneSummary,
// 10-revenue-summary.js), with Total / Options / Futures / Cash pills. The
// segment is remembered per viewer; a pill redraws only this card.
const GLANCE_SEG_KEY = 'exchangesdash.glanceSeg';
const GLANCE_SEG_LABELS = { total: 'Total', options: 'Options', futures: 'Futures', cash: 'Cash' };
let GLANCE_SEG = (() => {
  try { const v = localStorage.getItem(GLANCE_SEG_KEY); return GLANCE_SEG_LABELS[v] ? v : 'total'; } catch (e) { return 'total'; }
})();

function glanceSumVal(v, flags) {
  return `<span class="xl-num">${wireVal(v, 2)}</span>${flagTags(flags)}`;
}

function glanceSumChg(v, na) {
  return na ? CMP_MODELLED_SPAN : wireChg(v);
}

function glanceSummaryCard(ex, raw, enr) {
  // A segment with no data, or only zeros (MCX's file carries an empty cash segment), gets no pill
  const avail = Object.keys(GLANCE_SEG_LABELS).filter(k => {
    const s = rsPhoneSummary(ex, raw, enr, k);
    return s && [...s.fy, ...s.q, ...s.m, ...s.week].some(r => r.value);
  });
  if (!avail.length) return '';
  const seg = avail.includes(GLANCE_SEG) ? GLANCE_SEG : avail[0];
  const m = rsPhoneSummary(ex, raw, enr, seg);
  const pills = avail.length > 1 ? `<div class="glance-seg" role="group" aria-label="Segment">${avail.map(k =>
    `<button type="button" class="glance-seg-btn${k === seg ? ' active' : ''}" data-glance-seg="${k}" aria-pressed="${k === seg}">${GLANCE_SEG_LABELS[k]}</button>`).join('')}</div>` : '';

  const hdr = (cells) => `<tr class="glance-sum-hdr">${cells.map(c => `<th>${c}</th>`).join('')}</tr>`;
  const l5Chip = m.l5Repeats.length
    ? `<span class="l5-glance-note">${m.l5Repeats.map(r => `${r.n}× ${r.day.slice(0, 3)}`).join(', ')}${m.l5Missing.length ? `, no ${m.l5Missing.map(d => d.slice(0, 3)).join('/')}` : ''}</span>` : '';
  const row = r => `<tr class="${r.cur ? 'glance-sum-cur' : ''}${r.muted ? ' glance-sum-muted' : ''}">
      <td>${r.label}${r.l5 ? l5Chip : ''}</td>
      <td>${glanceSumVal(r.value, r.flags)}</td>
      <td>${r.cur && !r.l5 ? '' : (r.chg !== undefined || r.na ? glanceSumChg(r.chg, r.na) : '')}</td>
      <td>${r.chg2 !== undefined || r.na2 ? glanceSumChg(r.chg2, r.na2) : ''}</td>
    </tr>`;
  const section = (title, cols, rows) => `<tbody>${hdr([title, ...cols])}${rows.map(row).join('')}</tbody>`;

  const dayRows = m.days.map(d => `<tr>
      <td>${d.day.slice(0, 3)}</td>
      <td class="glance-sum-strong">${wireVal(d.latest, 1)}${flagTags(d.flags)}</td>
      <td>${wireVal(d.avg3, 1)}</td>
      <td>${wireVal(d.avg10, 1)}</td>
      <td>${glanceSumChg(d.do3d, d.na3)}</td>
      <td>${glanceSumChg(d.do10d, d.na10)}</td>
    </tr>`).join('');

  const unit = `₹ Cr · daily avg · ${FEE_BASIS_SHORT[feeBasisOf(ex)]}`;
  return `<section class="glance-card glance-sum">
    ${pills}
    <div class="glance-sum-title">${GLANCE_SEG_LABELS[seg]} revenue <span>${unit}</span></div>
    <table class="glance-sum-table">
      <colgroup><col><col class="glance-sum-c-val"><col class="glance-sum-c-chg"><col class="glance-sum-c-chg"></colgroup>
      ${section('Financial Year', ['Total', '% chg', ''], m.fy)}
      ${section('Quarter', ['Val', '% chg', ''], m.q)}
      ${section('Month', ['Val', '% chg', ''], m.m)}
      ${section('Week', ['Val', 'WoW', 'vs 45D'], m.week)}
    </table>
    <table class="glance-sum-table glance-sum-days">
      <thead>${hdr(['Day', 'Latest', 'Avg 3', 'Avg 10', 'Do 3D', 'Do 10D'])}</thead>
      <tbody>${dayRows}</tbody>
    </table>
    <div class="glance-sub">Do 3D / Do 10D: the latest day against the average of the last 3 / 10 of that weekday.</div>
  </section>`;
}

function attachGlanceSegHandlers(el) {
  el.querySelectorAll('[data-glance-seg]').forEach(b => b.addEventListener('click', () => {
    GLANCE_SEG = b.dataset.glanceSeg;
    try { localStorage.setItem(GLANCE_SEG_KEY, GLANCE_SEG); } catch (e) { /* not remembered */ }
    const box = document.getElementById('glanceSummary');
    const ex = GLANCE_EX;
    if (!box || !MARKET_DATA[ex] || !MARKET_RAW[ex]) return;
    box.innerHTML = glanceSummaryCard(ex, MARKET_RAW[ex], MARKET_DATA[ex]);
    attachGlanceSegHandlers(box);
  }));
}

async function renderGlance() {
  const el = document.getElementById('glanceView');
  if (!el || !glanceActive()) return;
  const seq = ++GLANCE_SEQ;
  const ex = GLANCE_EX;
  const switcher = `
    <div class="glance-top">
      <div class="glance-switch" role="group" aria-label="Exchange">
        ${['nse', 'bse', 'mcx'].map(e => `<button type="button" class="glance-ex${e === ex ? ' active' : ''}" data-glance-ex="${e}" aria-pressed="${e === ex}">${e.toUpperCase()}</button>`).join('')}
      </div>
      <button type="button" class="glance-full" data-glance-full>Full view →</button>
    </div>`;
  if (!MARKET_DATA[ex] || !MARKET_RAW[ex]) el.innerHTML = switcher + '<div class="glance-loading">Loading…</div>';
  attachGlanceHandlers(el);

  await preloadMarketData([ex]);
  const [share, lf] = await Promise.all([glanceShare(ex), glanceLiveFiles(ex)]);
  if (seq !== GLANCE_SEQ || !glanceActive()) return;
  const enr = MARKET_DATA[ex], raw = MARKET_RAW[ex];
  if (!enr || !raw) {
    el.innerHTML = switcher + '<div class="glance-card glance-card--error">Could not load this exchange\'s data. <button type="button" class="glance-retry" data-glance-retry>Retry</button></div>';
    attachGlanceHandlers(el);
    return;
  }

  const feeLine = hasFeeVariant(ex)
    ? `Fees at standard rates.${feeStepCaveat([ex])}`
    : 'MCX: source values.';

  el.innerHTML = switcher
    + glanceTodayCard(ex, lf.live, lf.hourly, raw)
    + `<div id="glanceSummary">${glanceSummaryCard(ex, raw, enr)}</div>`
    + glanceShareCard(ex, share)
    + `<p class="glance-foot">${feeLine} Data to ${fmtTradeDate((raw.daily_all || []).slice(-1)[0]?.date, true)}. <button type="button" class="glance-link" data-glance-full>Open the full dashboard</button></p>`;
  attachGlanceHandlers(el);
}

function attachGlanceHandlers(el) {
  el.querySelectorAll('[data-glance-ex]').forEach(b => b.addEventListener('click', () => {
    GLANCE_EX = b.dataset.glanceEx;
    updateHeaderExchange(GLANCE_EX);
    renderGlance();
  }));
  el.querySelectorAll('[data-glance-full]').forEach(b => b.addEventListener('click', () => exitGlance(true)));
  attachGlanceSegHandlers(el);
  el.querySelectorAll('[data-glance-retry]').forEach(b => b.addEventListener('click', () => renderGlance()));
}

// ========================
// REBUILD ALL
// ========================

function rebuildAll() {
  applyChartDefaults();
  RX_TAB_REFRESH = {};

  // Combined views read every exchange's rows through DATA.components
  VIEW_SOURCES = {};
  if (DATA.components) {
    const sources = DATA.components.map(c => ({ ex: c.exchange, date: lastTradeDate(c.daily_all) }));
    (EXCHANGE_TABS[currentExchange] || []).forEach(t => { VIEW_SOURCES[t.id] = sources; });
  }
  // buildNseCommodityMemo hides itself outside the NSE view
  const common = [updateSnapshotNotice, buildFeeNote, buildRevenueSummary, buildVixTab, updateLatestRevBanner, buildNseCommodityMemo];
  const byExchange = {
    nsebse: [() => buildMarketSharePanel(['nse', 'bse']), buildMarketShareTrend, buildTradedVolume, buildContractsPremium],
    all:    [() => buildMarketSharePanel(['nse', 'bse', 'mcx']), buildContractsPremium, buildSignals, buildBasis, buildBasisTracker],
    nse:    [() => buildAdrBridge('nse'), () => buildRevenuePredictor('nse'), () => buildValuation('nse'), () => buildLogicTree('nse'), () => buildShareAnalysis('nse'),
             () => buildLivePredictor('nse'), buildTradedVolume, buildContractsPremium, () => buildParticipants('nse')],
    bse:    [() => buildAdrBridge('bse'), () => buildRevenuePredictor('bse'), () => buildShareAnalysis('bse'), () => buildValuation('bse'), () => buildLogicTree('bse'),
             () => buildLivePredictor('bse'), buildTradedVolume, buildContractsPremium, () => buildParticipants('bse')],
    mcx:    [buildMcxCommodityLedgers, buildMcxTopCommodities, () => buildRevenuePredictor('mcx'), () => buildShareAnalysis('mcx'), () => buildValuation('mcx'), () => buildLogicTree('mcx'),
             buildMcxCompetition],
  };
  runSections(common.concat(byExchange[currentExchange] || []));
}

// Runs each section builder on its own: one that throws (an unexpected gap in
// a data file) leaves that section empty and is logged, instead of stopping
// every section after it and leaving the loading overlay up.
function runSections(builders) {
  builders.forEach(build => {
    try {
      build();
    } catch (err) {
      console.error(`Section ${build.name || 'builder'} failed:`, err);
    }
  });
}
