// dashboard/js/19-mcx-competition-cycle.js — the top of the Competition tab (19-mcx-competition.js):
// which sessions are compared, and the answer in words and figures.
//
// Most of NSE's options premium comes on its expiry day and the session before, once a month per
// commodity. A window that holds one of NSE's crude expiries reads about twice as high as one that
// holds none, so shares are compared from expiry to expiry: a cycle is every session after one NSE
// crude options expiry up to and including the next. Each such cycle has also held one natural gas
// expiry. Periods still under way are set against the same number of sessions of the one before.

// A month, quarter or FY with fewer so far waits: the one before is shown
const CC_MIN_SESSIONS = 5;

// NSE's crude expiry cycles over `days` (sessions with both exchanges' figures), oldest first:
// { expiry, rows, done }. The sessions before the first expiry on file are left out (their start is
// unknown); the last one is under way (done false, expiry null) until its expiry is in `days`.
function ccCycles(daily, days) {
  const exp = daily.filter(r => (r.xo || []).includes('crude')).map(r => r.date);
  const last = days.length ? days[days.length - 1].date : '';
  const out = [];
  exp.forEach((from, i) => {
    const to = exp[i + 1] && exp[i + 1] <= last ? exp[i + 1] : null;
    const rows = days.filter(r => r.date > from && (!to || r.date <= to));
    if (rows.length && from <= last) out.push({ expiry: to, rows, done: !!to });
  });
  return out;
}

// "11 Nov – 9 Dec 2026"
function ccSpan(rows) {
  const a = rxDate(rows[0].date), b = rxDate(rows[rows.length - 1].date);
  if (a === b) return b;
  return `${a.slice(-4) === b.slice(-4) ? a.slice(0, -5) : a} – ${b}`;
}

// The sessions shown and the ones they are compared with: { rows, prev, label, prevLabel, open }.
// 'cyc' the last full expiry cycle, 'run' the sessions since the last expiry, 'day' the latest
// session, 'mtd' / 'qtd' / 'fytd' the month, quarter and FY. A part period (open) is compared with
// the first sessions, as many, of the one before.
function ccWindow(days, win, cycles) {
  if (!days.length) return null;
  const last = days[days.length - 1].date;
  const s = n => (n === 1 ? 'session' : `${n} sessions`);
  if (win === 'day') {
    return { rows: days.slice(-1), prev: days.slice(-2, -1), label: rxDate(last), open: false,
      prevLabel: days.length > 1 ? rxDate(days[days.length - 2].date) : '' };
  }
  if (win === 'cyc' || win === 'run') {
    const done = cycles.filter(c => c.done), run = cycles.find(c => !c.done);
    if (win === 'run' && run) {
      const before = done.length ? done[done.length - 1].rows.slice(0, run.rows.length) : [];
      return { rows: run.rows, prev: before, label: `${ccSpan(run.rows)}, since NSE's last crude expiry`, open: true,
        prevLabel: before.length ? `the first ${s(before.length)} of the cycle before` : '' };
    }
    if (done.length) {
      const cur = done[done.length - 1], before = done[done.length - 2];
      return { rows: cur.rows, prev: before ? before.rows : [], label: ccSpan(cur.rows), open: false,
        prevLabel: before ? `the cycle before (${ccSpan(before.rows)})` : '' };
    }
    win = 'mtd';   // no full cycle on file
  }
  const [fn, cmp, name] = { mtd: [d => d.slice(0, 7), 'm', ccMonthLabel], qtd: [ccQuarter, 'q', ccQuarterLabel],
    fytd: [ccFy, 'fy', k => `FY ${k}`] }[win];
  const keys = [...new Set(days.map(r => fn(r.date)))];
  let i = keys.length - 1;
  const of = k => days.filter(r => fn(r.date) === k);
  let open = mcoOpenDays(last, mcoPeriodEnd(last, cmp)) > 0;
  if (open && i > 0 && of(keys[i]).length < CC_MIN_SESSIONS) { i -= 1; open = false; }
  const rows = of(keys[i]), whole = i > 0 ? of(keys[i - 1]) : [];
  const prev = open ? whole.slice(0, rows.length) : whole;
  return { rows, prev, label: `${name(keys[i])}${open ? ' to date' : ''}`, open,
    prevLabel: !prev.length ? '' : open ? `the first ${s(prev.length)} of ${name(keys[i - 1])}` : name(keys[i - 1]) };
}

// NSE's premium (or notional) on its expiry days: for each row, the sessions of `ew`
// (ccExpiryWindow: an underlying's NSE expiry and the session before). Summed over `rows`, ₹ Cr
function ccExpirySum(rows, ew, und, metric) {
  let t = 0;
  for (const r of ccRowsFor(rows, metric)) {
    for (const u of ew.win.get(r.date) || []) if (und === 'all' || u === und) t += ccVal(r.nse, u, metric) || 0;
  }
  return t;
}

// Expiry-day sessions of one underlying in the window against the window before, when they differ
// by more than a quarter: the two are then not like for like. null when they match
function ccExpiryGap(w, ew, und) {
  const n = rows => rows.filter(r => (ew.win.get(r.date) || new Set()).has(und)).length;
  if (!w.prev.length) return null;
  const now = n(w.rows), before = n(w.prev);
  return Math.abs(now - before) > 0.25 * Math.max(now, before) ? { now, before } : null;
}

// What moved NSE's overall share between two sets of sessions, in share points (fractions):
// the overall share is Σ weight × share over the commodities, so its change is
//   own  Σ average weight × change in share   (NSE gaining or losing inside commodities)
// + mix  Σ average share × change in weight   (the market moving towards or away from
//                                              the commodities NSE trades)
// A commodity that traded in one of the two only counts in the mix. `thin`: the weight, before and
// now, of the commodities where NSE's share is under 0.1 % both times. null when either is unknown.
function ccShareDrivers(rows0, rows1, metric) {
  rows0 = ccRowsFor(rows0, metric); rows1 = ccRowsFor(rows1, metric);
  const keys = [...new Set(rows0.concat(rows1).flatMap(r => Object.keys(r.nse || {}).concat(Object.keys(r.mcx || {}))))];
  const side = rows => {
    const by = {};
    let all = 0;
    for (const k of keys) {
      const n = ccSum(rows, 'nse', k, metric), m = ccSum(rows, 'mcx', k, metric);
      if (n == null || m == null) return null;
      by[k] = { n, t: n + m };
      all += n + m;
    }
    return all > 0 ? { by, all } : null;
  };
  const a = side(rows0), b = side(rows1);
  if (!a || !b) return null;
  const out = { own: 0, mix: 0, thin: [0, 0] };
  for (const k of keys) {
    const w0 = a.by[k].t / a.all, w1 = b.by[k].t / b.all;
    if (!w0 && !w1) continue;
    let s0 = w0 ? a.by[k].n / a.by[k].t : null, s1 = w1 ? b.by[k].n / b.by[k].t : null;
    if (s0 == null) s0 = s1;
    if (s1 == null) s1 = s0;
    out.own += (w0 + w1) / 2 * (s1 - s0);
    out.mix += (s0 + s1) / 2 * (w1 - w0);
    if (s0 < 0.001 && s1 < 0.001) { out.thin[0] += w0; out.thin[1] += w1; }
  }
  return out;
}

// ── The answer ───────────────────────────────────────────────────────────────────────────

// A change in NSE's share, coloured for MCX (a gain for NSE is red); d in share points (a fraction)
function ccMoveHTML(d) {
  const t = ccPpText(d * 100);
  return t.moved ? `<span class="${d > 0 ? 'rx-dn' : 'rx-up'}">${t.text}</span>` : t.text;
}

// A share with a second decimal under 10 %, so it agrees with its change in pp
function ccPctFine(s) { return s >= 0.01 && s < 0.1 ? `${(s * 100).toFixed(2)} %` : ccPct(s); }

// The reading, from { w, all, unds: [{ label, s, p }], drv, expPart, metric text }: NSE's share of
// options premium and its change, where NSE itself gained or lost, and what the mix did
function ccAnswerHTML({ w, all, before, unds, drv, expPart }) {
  if (all == null) return 'NSE\'s share of options premium is not known for this window.';
  const d = before == null ? null : all - before, t = d == null ? null : ccPpText(d * 100);
  const word = x => (x > 0 ? 'up' : 'down');
  let html = `<b>NSE took ${ccPctFine(all)} of commodity options premium, ${escHtml(w.label)}${t == null ? '.'
    : t.moved ? `: ${word(d)} ${t.text.slice(1)} from ${escHtml(w.prevLabel)}.` : `, level with ${escHtml(w.prevLabel)}.`}</b>`;
  const moved = unds.filter(u => u.s != null && u.p != null && ccPpText((u.s - u.p) * 100).moved);
  const clause = (up, verb) => {
    const l = moved.filter(u => (u.s > u.p) === up).map(u => `${u.label.toLowerCase()} (${ccPctFine(u.p)} to ${ccPctFine(u.s)})`);
    return l.length ? `${verb} in ${mcoJoin(l)}` : '';
  };
  const parts = [clause(true, 'rose'), clause(false, 'fell')].filter(Boolean);
  if (parts.length) html += ` Its share ${parts.join(' and ')}.`;
  if (drv && t && t.moved && drv.own * d < 0) {
    const [a, b] = drv.thin;
    html += ` The total went the other way because the market's mix moved: commodities NSE barely trades went from ${ccPct(a)} to ${ccPct(b)} of all premium.`;
  }
  if (expPart != null) html += ` ${fmtNum(expPart * 100, 0)} % of NSE's premium came on its expiry days and the sessions before them.`;
  return html.replace(/ (?=%|pp)/g, '\u00a0');
}
