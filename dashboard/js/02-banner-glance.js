// dashboard/js/02-banner-glance.js — Latest-revenue banner, phone glance view, rebuildAll.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// LATEST REVENUE BANNER
// ========================

// An exchange's dashboard file at standard rates, the basis of the live polls and
// /api/revenue: the banner's last resort, and what live figures are compared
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
let BANNER_AT = 0;         // ms of the banner's last refresh
let BANNER_SEQ = 0;

// The banner's figure for an exchange is its Revenue Summary live card's: the
// latest poll, or the session's actual close once the daily data has it, so
// the two always match. null while the card has no current poll (delayed,
// none since the open, or the feed is down): the banner then reads the
// exchange directly, and takes a delayed poll (`orDelayed`) only if that fails.
function bannerReadingFromCard(ex, m, orDelayed) {
  if (m.kind !== 'live' && m.kind !== 'closed' && !(orDelayed && m.kind === 'stale')) return null;
  if (m.actual != null) return { total_revenue: m.actual, trade_date: m.sessDate, has_data: true, source: 'historical' };
  const seg = name => (m.segs.find(s => s[0] === name) || [])[1];
  return {
    total_revenue: m.booked, trade_date: m.sessDate, has_data: true, source: 'poll',
    time: m.time, live: m.kind === 'live',
    // BSE posts options premium later than cash: a cash-only poll is partial
    options_pending: ex === 'bse' && !seg('Options') && seg('Cash') > 0,
  };
}

async function updateLatestRevBanner() {
  const el = document.getElementById('latestRevBanner');
  if (!el) return;

  BANNER_AT = Date.now();
  const seq = ++BANNER_SEQ;
  let nse = null, bse = null;
  try {
    // 1. The live cards' reading, fetched once for both
    await Promise.all(LIVE_CARD_EXCHANGES.map(fetchLiveCardFiles));
    renderLiveCards();
    nse = bannerReadingFromCard('nse', liveCardFor('nse'));
    bse = bannerReadingFromCard('bse', liveCardFor('bse'));
  } catch (err) {
    console.error('Banner live reading failed:', err);
  }

  // 2. Poll feed delayed or down: /api/revenue reads NSE & BSE directly
  if (!nse || !bse) {
    try {
      const res = await fetch('/api/revenue');
      if (res.ok) {
        const data = await res.json();
        if (!nse && data.nse && data.nse.has_data) nse = data.nse;
        if (!bse && data.bse && data.bse.has_data) bse = data.bse;
      }
    } catch(e) { /* fall through */ }
  }
  // …else the delayed poll the card shows (BSE's site often refuses the direct read)
  try {
    if (!nse) nse = bannerReadingFromCard('nse', liveCardFor('nse'), true);
    if (!bse) bse = bannerReadingFromCard('bse', liveCardFor('bse'), true);
  } catch (err) { /* fall through */ }

  // 3. Final fallback — latest completed day from historical dashboard JSON
  const needNse2 = !nse || !nse.has_data;
  const needBse2 = !bse || !bse.has_data;
  if (needNse2 || needBse2) {
    const [nseDash, bseDash] = await Promise.all([
      needNse2 ? todayRatesData('nse') : null,
      needBse2 ? todayRatesData('bse') : null,
    ]);
    function lastFromDash(data) {
      if (!data) return null;
      const daily = data.daily_all || data.daily;
      if (!daily || !daily.length) return null;
      const last = daily[daily.length - 1];
      return { total_revenue: last.total_rev, trade_date: last.date, has_data: true, source: 'historical' };
    }
    if (needNse2) nse = lastFromDash(nseDash);
    if (needBse2) bse = lastFromDash(bseDash);
  }
  if (seq !== BANNER_SEQ) return;   // a newer refresh has started

  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const days   = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  function formatDate(dateStr) {
    const iso = normalizeTradeDateJS(dateStr);
    if (!iso) return dateStr || '';
    const d = new Date(iso + 'T00:00:00');
    if (isNaN(d.getTime())) return dateStr;
    return days[d.getDay()] + ' ' + d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear();
  }

  // LIVE only for a current reading of today's IST session: a poll the cards
  // also show as live, or a direct read of today (not the historical fallback,
  // not a value the poller carried forward after a failed fetch, and not
  // yesterday's totals still showing before the open or on a holiday).
  const todayIST = istDateOf();
  const isToday = info => !!info && normalizeTradeDateJS(info.trade_date) === todayIST;
  function isLiveToday(info) {
    if (!info) return false;
    if (info.source === 'poll') return !!info.live;
    return info.source !== 'historical' && !info.stale_since && isToday(info);
  }

  function chip(label, info) {
    if (!info) return '';
    const isLive  = isLiveToday(info);
    const partial = isLive && !!info.options_pending;
    const liveTag = !isLive ? '' : partial
      ? '<span class="rev-banner-live rev-banner-partial" title="Cash revenue only — BSE has not posted options premium turnover for this session yet">PARTIAL</span>'
      : '<span class="rev-banner-live">LIVE</span>';
    const asOf = info.time ? ' · ' + info.time + ' IST' : '';
    return '<span class="rev-banner-chip">' +
      '<span class="rev-banner-label">' + label + '</span>' +
      liveTag +
      '<span class="rev-banner-value"' + (partial ? ' title="Options premium not yet posted — cash revenue only"' : '') + '>₹ ' + Number(info.total_revenue).toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' Cr</span>' +
      '<span class="rev-banner-date"' + (info.time ? ' title="Latest live poll, the figure the Revenue Summary live cards show"' : '') + '>' + formatDate(info.trade_date) + asOf + '</span>' +
      '</span>';
  }

  // "Today's" while either chip shows today's session in progress or at its last poll
  const inToday = info => isToday(info) && info.source !== 'historical';
  const title = inToday(nse) || inToday(bse) ? "Today's Revenue" : 'Latest Full Day Revenue';
  el.innerHTML = '<span class="rev-banner-title">' + title + '</span>' + chip('NSE', nse) + chip('BSE', bse);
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
  // The figure the banner and live cards show (liveCardModel: the latest hourly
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
  // buildNseCommodityMemo hides itself outside the NSE view; buildMcxTopCommodities empties itself outside MCX's
  const common = [updateSnapshotNotice, buildFeeNote, buildRevenueSummary, buildVixTab, buildLiveCards, buildNseCommodityMemo, buildMcxTopCommodities];
  const byExchange = {
    nsebse: [() => buildMarketSharePanel(['nse', 'bse']), buildMarketShareTrend, buildTradedVolume, buildContractsPremium],
    all:    [() => buildMarketSharePanel(['nse', 'bse', 'mcx']), buildContractsPremium, buildSignals, buildBasis, buildBasisTracker],
    nse:    [() => buildAdrBridge('nse'), () => buildRevenuePredictor('nse'), () => buildValuation('nse'), () => buildLogicTree('nse'), () => buildShareAnalysis('nse'),
             () => buildLivePredictor('nse'), buildTradedVolume, buildContractsPremium, () => buildParticipants('nse')],
    bse:    [() => buildAdrBridge('bse'), () => buildRevenuePredictor('bse'), () => buildShareAnalysis('bse'), () => buildValuation('bse'), () => buildLogicTree('bse'),
             () => buildLivePredictor('bse'), buildTradedVolume, buildContractsPremium, () => buildParticipants('bse')],
    mcx:    [buildMcxCommodityLedgers, () => buildRevenuePredictor('mcx'), () => buildShareAnalysis('mcx'), () => buildValuation('mcx'), () => buildLogicTree('mcx'),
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
