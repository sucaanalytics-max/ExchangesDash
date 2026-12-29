/**
 * The figures behind /api/pulse (pulse.js), as pure functions of the published
 * JSON: no fetches, no clock except the `now` passed in. The leading underscore
 * keeps Vercel from making this file an endpoint.
 *
 * Revenue is ₹ Cr a day at standard rates, as the dashboard shows it. Sessions
 * are full weekday sessions: Muhurat and DR-test days are already out of `daily`,
 * and weekend sessions (a Budget Sunday) are left out here.
 *
 * Copies of dashboard rules, checked against the originals in Node by
 * tests/test_pulse_api.py:
 *   liveEstimate   the live card's headline (liveCardModel, js/15-live-predictor.js)
 *   trendSettings  the Logic Tree's windows and bands (ltSettingsFrom, js/26-logic-tree.js)
 *   EXPIRY_RULES   scripts/expiry_calendar.py; movedExpiry against computeWeekExpiryDates
 *                  (js/10-revenue-summary.js)
 */

const DAY_MS = 86400000;
const IST_MS = 330 * 60000;
const USUAL_SESSIONS = 8;                         // "usual": the last 8 of the same weekday
const AVERAGES = [['d10', 10], ['d20', 20], ['d45', 45]];
const TRADING_WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// The weekly expiry's weekday, by date (inclusive; null = open-ended). MCX has none.
const EXPIRY_RULES = [
  { exchange: 'nse', effective_from: null,         effective_to: '2025-08-31', weekday: 'Thursday' },
  { exchange: 'nse', effective_from: '2025-09-01', effective_to: null,         weekday: 'Tuesday' },
  { exchange: 'bse', effective_from: null,         effective_to: '2025-01-05', weekday: 'Friday' },
  { exchange: 'bse', effective_from: '2025-01-06', effective_to: '2025-08-31', weekday: 'Tuesday' },
  { exchange: 'bse', effective_from: '2025-09-01', effective_to: null,         weekday: 'Thursday' },
];

const SESSION_OPEN_MIN = 555;                     // 09:15 IST
const SESSION_MINUTES = 405;                      // to the 16:00 close
const LIVE_STALE_MINUTES = 20;
const CHECKPOINTS = [['10:00', 45], ['11:00', 105], ['12:00', 165], ['13:00', 225], ['14:00', 285], ['15:00', 345], ['16:00', 405]];

const isNum = x => typeof x === 'number' && isFinite(x);
const isIso = x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
const weekdayOf = iso => new Date(iso + 'T00:00:00Z').getUTCDay();
const sum = xs => xs.reduce((t, x) => t + x, 0);
const round = (x, dp = 4) => (isNum(x) ? Math.round(x * 10 ** dp) / 10 ** dp : null);

// ── Sessions ────────────────────────────────────────────────────────────────

/** Finished weekday sessions of a {exchange}_dashboard_data.json, oldest first: [{ date, wd, rev }] */
function sessionsOf(data) {
  const special = new Set(((data && data.special_sessions) || []).map(r => r.date));
  const rows = ((data && data.daily) || [])
    .filter(r => isIso(r.date) && isNum(r.total_rev) && !r.modelled && !special.has(r.date))
    .map(r => ({ date: r.date, wd: weekdayOf(r.date), rev: r.total_rev }))
    .filter(r => TRADING_WEEKDAYS.includes(r.wd))
    .sort((a, b) => a.date.localeCompare(b.date));
  return rows.filter((r, i) => i === rows.length - 1 || rows[i + 1].date !== r.date);
}

const isScheduledExpiry = (ex, iso) => EXPIRY_RULES.some(r => r.exchange === ex && WEEKDAY_NAMES[weekdayOf(iso)] === r.weekday
  && (r.effective_from === null || iso >= r.effective_from) && (r.effective_to === null || iso <= r.effective_to));
const nextDay = iso => new Date(Date.parse(iso + 'T00:00:00Z') + DAY_MS).toISOString().slice(0, 10);

/** Whether a holiday later in the week moved the expiry onto session `iso` (NSE: Mon 23 Nov
 *  2026, before the Tuesday holiday). A weekday before `focus`, the day on show, that has no
 *  session was a holiday. */
function movedExpiry(ex, iso, traded, focus) {
  if (isScheduledExpiry(ex, iso)) return false;
  for (let d = nextDay(iso); TRADING_WEEKDAYS.includes(weekdayOf(d)); d = nextDay(d)) {
    if (d >= focus || traded.has(d)) return false;
    if (isScheduledExpiry(ex, d)) return true;
  }
  return false;
}

/** Mean of a set of sessions with the span it covers; null when the set is short of `need` */
function averageOf(rows, need) {
  if (rows.length < need || !rows.length) return null;
  const dates = rows.map(r => r.date).sort();
  return { value: sum(rows.map(r => r.rev)) / rows.length, n: rows.length, from: dates[0], to: dates[dates.length - 1] };
}

const lastN = (rows, n) => averageOf(rows.slice(-n), n);

/** The last 8 of a weekday, without expiries a holiday moved onto it (`moved`): they earn an
 *  expiry's revenue, not that weekday's. `skipped`: the ones passed over since the oldest used. */
function usualOf(rows, wd) {
  const same = rows.filter(r => r.wd === wd);
  const avg = averageOf(same.filter(r => !r.moved).slice(-USUAL_SESSIONS), USUAL_SESSIONS);
  return avg && { ...avg, skipped: same.filter(r => r.moved && r.date > avg.from).map(r => r.date) };
}

/** The latest session of each weekday, Monday to Friday (`back` = 1: the one before it). A
 *  holiday falls back a week, so the five always hold one of each weekday, expiries included. */
function weekOf(rows, back = 0) {
  const picked = TRADING_WEEKDAYS.map(wd => {
    const same = rows.filter(r => r.wd === wd);
    return same[same.length - 1 - back];
  });
  return averageOf(picked.filter(Boolean), 5);
}

// ── Live estimate (js/15-live-predictor.js) ─────────────────────────────────

function quantile(vals, p) {
  const xs = vals.slice().sort((a, b) => a - b);
  if (!xs.length) return null;
  const k = (xs.length - 1) * p, f = Math.floor(k), c = Math.min(f + 1, xs.length - 1);
  return xs[f] + (xs[c] - xs[f]) * (k - f);
}

// Share of the close an archived day had reached m minutes after the open
function dayFractionAt(day, m) {
  const pts = [[0, 0]];
  for (const [label, min] of CHECKPOINTS) {
    const cp = day.checkpoints && day.checkpoints[label];
    if (!cp || cp.fraction == null) return null;
    pts.push([min, cp.fraction]);
  }
  for (let i = 1; i < pts.length; i++) {
    if (m <= pts[i][0]) return pts[i - 1][1] + (m - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]) * (pts[i][1] - pts[i - 1][1]);
  }
  return 1;
}

/** The live card's full-day figure from a poll file and its archive: revenue so far ÷ the
 *  median share of the close that past sessions of the same type had reached by now, else the
 *  poller's own prediction. null when the file holds no usable poll. */
function liveEstimate(hourly, history) {
  const samples = ((hourly && hourly.samples) || []).filter(s => s.elapsed_minutes > 0 && s.total_revenue != null);
  const latest = samples[samples.length - 1];
  if (!latest || !isIso(hourly.date)) return null;
  const at = latest.elapsed_minutes, booked = latest.total_revenue;
  const complete = ((history && history.days) || []).filter(d => dayFractionAt(d, SESSION_MINUTES) != null);
  const same = complete.filter(d => d.day_type === (hourly.day_type || 'normal'));
  const shares = (same.length >= 3 ? same : complete).map(d => dayFractionAt(d, at)).filter(x => x > 0);
  const median = quantile(shares, 0.5);
  const value = median ? booked / median : latest.predicted_eod ?? null;
  return {
    date: hourly.date, value, booked, elapsed: at,
    captured_ist: latest.captured_ist || null,
    source: median ? 'share' : value != null ? 'model' : null,
    full_day: at >= SESSION_MINUTES,
  };
}

/** live, delayed (the market is open but the last poll is old) or closed */
function sessionState(date, capturedIst, nowMs) {
  const ist = new Date(nowMs + IST_MS);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const open = TRADING_WEEKDAYS.includes(ist.getUTCDay()) && mins >= SESSION_OPEN_MIN && mins < SESSION_OPEN_MIN + SESSION_MINUTES;
  if (!open || date !== ist.toISOString().slice(0, 10)) return 'closed';
  const age = (ist.getTime() - Date.parse(capturedIst + 'Z')) / 60000;
  return Math.round(age) <= LIVE_STALE_MINUTES ? 'live' : 'delayed';
}

// ── Trend (js/26-logic-tree.js) ─────────────────────────────────────────────

/** The mid and long windows and the % gaps that make a trend positive or negative,
 *  from valuation_inputs.json's `logic_tree` */
function trendSettings(inputs) {
  const b = (inputs && inputs.logic_tree) || {};
  const w = b.windows_sessions || {}, m = b.momentum_gap_pct || {};
  const okW = ['short', 'mid', 'long'].every(k => Number.isInteger(w[k]) && w[k] > 0) && w.short < w.mid && w.mid < w.long;
  const okM = ['strong', 'moderate', 'flat'].every(k => isNum(m[k])) && m.strong > m.moderate && m.moderate > m.flat;
  return { mid: okW ? w.mid : 20, long: okW ? w.long : 45, up: okM ? m.moderate : 5, down: okM ? m.flat : -5 };
}

/** Mid-window ADR against long-window ADR over finished sessions */
function trendNow(rows, s) {
  const mid = lastN(rows, s.mid), long = lastN(rows, s.long);
  if (!mid || !long || mid.value <= 0 || long.value <= 0) return null;
  const gap = (mid.value / long.value - 1) * 100;
  const g = Math.round(gap * 1e9) / 1e9;
  return { state: g >= s.up ? 'positive' : g >= s.down ? 'flat' : 'negative', gap_pct: gap, to: long.to };
}

/** The day's revenue at which the trend turns positive / negative. Holding a pace P for the
 *  next `mid` sessions makes the mid ADR P and the long ADR (mid × P + S) ÷ long, S being the
 *  latest (long − mid) sessions; solved for P at each threshold. × the weekday factor (that
 *  weekday's usual ÷ the mean of the five weekdays' usuals), so an expiry day is held to an
 *  expiry day's level. */
function trendLevels(rows, wd, s) {
  const tail = rows.slice(-(s.long - s.mid));
  const usuals = TRADING_WEEKDAYS.map(d => usualOf(rows, d));
  if (tail.length < s.long - s.mid || usuals.some(u => !u)) return null;
  const mean = sum(usuals.map(u => u.value)) / 5;
  const factor = usuals[TRADING_WEEKDAYS.indexOf(wd)].value / mean;
  const S = sum(tail.map(r => r.rev));
  const pace = pct => { const k = 1 + pct / 100, den = s.long - s.mid * k; return den > 0 ? k * S / den : null; };
  const up = pace(s.up), down = pace(s.down);
  if (!(factor > 0) || up == null || down == null) return null;
  return { positive: up * factor, negative: down * factor, factor, from: usuals.map(u => u.from).concat(tail[0].date).sort()[0], to: tail[tail.length - 1].date };
}

// ── Fee changes ─────────────────────────────────────────────────────────────

/** Which figures mix sessions before and after a fee change that counts within them, or
 *  compare the day with sessions priced before it. null when nothing does. */
function feeNote(pricing, focusDate, spans) {
  const froms = [...new Set(((pricing && pricing.changes) || []).map(c => c.effective_from).filter(isIso))].sort();
  for (const from of froms.reverse()) {
    if (focusDate < from) continue;
    const mixed = Object.keys(spans).filter(k => spans[k] && spans[k].from < from);
    if (mixed.length) return { from, spans: mixed };
  }
  return null;
}

// ── One exchange ────────────────────────────────────────────────────────────

/**
 * Everything Pulse shows for one exchange.
 *
 * The day on show is the live session while it has no official close yet
 * (kind "projected"), else the last finished session (kind "actual"). Its usual
 * and its trend levels use only sessions before it, so they do not move when its
 * close arrives; the averages and the trend use every finished session, as the
 * dashboard's own windows do.
 */
function exchangePulse({ ex, data, hourly, history, inputs, nowMs, hasLive }) {
  const rows = sessionsOf(data);
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  const live = hasLive ? liveEstimate(hourly, history) : null;
  const special = new Set(((data && data.special_sessions) || []).map(r => r.date));
  const running = live && isNum(live.value) && live.date > last.date
    && TRADING_WEEKDAYS.includes(weekdayOf(live.date)) && !special.has(live.date);

  const date = running ? live.date : last.date;
  const wd = weekdayOf(date);
  const traded = new Set(rows.map(r => r.date));
  const before = rows.filter(r => r.date < date).map(r => ({ ...r, moved: movedExpiry(ex, r.date, traded, date) }));
  const value = running ? live.value : last.rev;
  const usual = usualOf(before, wd);
  const s = trendSettings(inputs);
  const levels = trendLevels(before, wd, s);
  const averages = { usual, d5: weekOf(rows) };
  AVERAGES.forEach(([key, n]) => { averages[key] = lastN(rows, n); });
  const trend = trendNow(rows, s);
  const spans = { ...averages, levels };
  const out = v => v && { ...v, value: round(v.value) };
  return {
    date, weekday: WEEKDAY_NAMES[wd],
    kind: running ? 'projected' : 'actual',
    state: running ? sessionState(date, live.captured_ist, nowMs) : 'closed',
    value: round(value),
    booked: running ? round(live.booked) : null,
    captured_ist: running ? live.captured_ist : null,
    estimate: running ? live.source : null,
    full_day: running ? live.full_day : true,
    has_live: !!hasLive,
    vs_usual_pct: usual && usual.value > 0 ? round((value / usual.value - 1) * 100) : null,
    averages: Object.fromEntries(Object.entries(averages).map(([k, v]) => [k, out(v)])),
    trend: trend && { ...trend, gap_pct: round(trend.gap_pct), windows: [s.mid, s.long], thresholds_pct: [s.down, s.up] },
    levels: levels && { negative: round(levels.negative), positive: round(levels.positive), weekday_factor: round(levels.factor), through: levels.to },
    last_close: { date: last.date, value: round(last.rev) },
    fee_change: feeNote(data.fee_pricing, date, spans),
  };
}

// ── Brokers, MTF book, GIFT Nifty ───────────────────────────────────────────

/**
 * A broker's 5D ADR (consolidated, as the Brokers pages) from its engine's daily
 * rows, against the five sessions before. `segments` is the Consolidated panel's
 * list. Only equity days count (F&O and cash rows both there; MCX trades alone on
 * some holidays), and only days with every segment the broker publishes: MTF comes
 * a day later than the rest, and a day without it would read as a fall.
 */
function brokerPulse(rows, segments, asOf) {
  const days = {}, published = new Set();
  rows.filter(r => segments.includes(r.segment) && isIso(r.trade_date) && r.trade_date <= asOf && r.revenue_cr != null).forEach(r => {
    published.add(r.segment);
    const d = days[r.trade_date] = days[r.trade_date] || { rev: 0, segs: new Set(), estimate: false };
    if (d.segs.has(r.segment)) return;
    d.segs.add(r.segment);
    d.rev += Number(r.revenue_cr);
    if (r.regime !== 'actual') d.estimate = true;
  });
  const need = [...published];
  const full = Object.keys(days).sort()
    .filter(k => days[k].segs.has('fo') && days[k].segs.has('cash') && need.every(s => days[k].segs.has(s)))
    .map(k => ({ date: k, wd: weekdayOf(k), rev: days[k].rev, estimate: days[k].estimate }))
    .filter(r => TRADING_WEEKDAYS.includes(r.wd));
  const now = weekOf(full), prev = weekOf(full, 1);
  if (!now) return null;
  return {
    value: round(now.value), date: now.to, from: now.from,
    previous: prev ? round(prev.value) : null,
    change_pct: prev && prev.value > 0 ? round((now.value / prev.value - 1) * 100) : null,
    estimate: full.some(r => r.date >= now.from && r.date <= now.to && r.estimate),
  };
}

/** Latest combined NSE + BSE margin funding book, against the reporting day before */
function mtfPulse(mtf) {
  const rows = ((mtf && mtf.combined) || []).filter(r => isIso(r.date) && isNum(r.total_cr)).slice().sort((a, b) => a.date.localeCompare(b.date));
  const now = rows[rows.length - 1], prev = rows[rows.length - 2];
  if (!now) return null;
  return {
    value: round(now.total_cr, 2), date: now.date,
    previous: prev ? round(prev.total_cr, 2) : null, previous_date: prev ? prev.date : null,
    change_pct: prev && prev.total_cr > 0 ? round((now.total_cr / prev.total_cr - 1) * 100) : null,
  };
}

const MONTHS = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

/** GIFT Nifty as NSE's market status carried it at the last NSE poll; its own time, IST */
function giftPulse(nseLive) {
  const g = nseLive && nseLive.market_status && nseLive.market_status.giftnifty;
  const value = g ? Number(g.LASTPRICE) : NaN;
  const t = /^(\d{2})-([A-Z][a-z]{2})-(\d{4}) (\d{2}:\d{2})/.exec((g && g.TIMESTMP) || '');
  if (!(value > 0) || !t || !MONTHS[t[2]]) return null;
  const change = g.PERCHANGE === '' || g.PERCHANGE == null ? NaN : Number(g.PERCHANGE);
  return { value, change_pct: isNum(change) ? change : null, at_ist: `${t[3]}-${MONTHS[t[2]]}-${t[1]}T${t[4]}`, expiry: g.EXPIRYDATE || null };
}

module.exports = {
  DAY_MS, EXPIRY_RULES, sessionsOf, movedExpiry, usualOf, weekOf, liveEstimate, sessionState, trendSettings, trendNow, trendLevels,
  feeNote, exchangePulse, brokerPulse, mtfPulse, giftPulse,
};
