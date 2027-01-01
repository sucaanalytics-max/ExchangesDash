// dashboard/js/23-vix-whatif.js — "What if India VIX moves": the slider on the VIX tab.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// VIX WHAT-IF — pick an India VIX level; see the view's daily revenue and its quarter at
// it, and hand the pace to the Revenue Predictor.
//   ADR(V)  = ADR45 × (V ÷ VIX45)^β, the fit and base of the tab's level table (vixPanelModel),
//             at the fees in force on the sessions ahead (vixWiBase): the tab's own base
//             (vixRowsAtFees) unless a fee change is still to come in the quarter
//   Quarter = revenue banked so far + ADR(V) × the sessions left: the Revenue Predictor's
//             own arithmetic (predictorContext, predictorScenario), so its Base shows the
//             same figure once the pace is sent there. Once every session of a quarter is
//             in, the quarter is the next one, with nothing banked.
// Every segment scales by the same factor: β is fitted on total revenue.
// ========================

// MCX full-day weekday holidays: a JS copy of trading_calendar.MCX_HOLIDAYS
// (scripts/check_expiry_calendar.py checks the two match), to count a coming quarter's sessions.
const MCX_HOLIDAYS = [
  '2025-04-18', '2025-08-15', '2025-10-02', '2025-10-21', '2025-12-25', '2026-01-26',
  '2026-04-03', '2026-10-02', '2026-12-25', '2027-01-26', '2027-03-26', '2027-10-29',
];
// The slider's ends; its thumb's width in px (the marks line up with the thumb's centre)
const VIXWI_MIN = 8;
const VIXWI_MAX = 40;
const VIXWI_THUMB = 20;

// vix: the level picked, null while it follows today's VIX (kept when the exchange is
// switched). key: what the panel was drawn for; quarters: vixWiSetup's; sent: what the
// button last saved in the Revenue Predictor and the entry it replaced, for Undo
const VIXWI = { vix: null, key: null, quarters: null, sent: null };

// Open weekdays after `after` up to `to` (ISO dates), and how many fall on or after `since`
function vixWiSessions(ex, after, to, since = null) {
  let n = 0, late = 0;
  for (let d = predictorNextIso(after); d <= to; d = predictorNextIso(d)) {
    const wd = new Date(d + 'T00:00:00Z').getUTCDay();
    if (wd === 0 || wd === 6 || (ex === 'mcx' ? MCX_HOLIDAYS.includes(d) : isExchangeHoliday(ex, d))) continue;
    n++;
    if (since && d >= since) late++;
  }
  return { n, late };
}

// The quarter the slider projects, from one exchange's dashboard and enriched files:
// { ctx (predictorContext's shape), next (true: not started yet), last (the last session
// in the file), end }. null without quarters.
function vixWiQuarter(ex, raw, enr) {
  const cur = predictorContext(ex, raw, enr);
  const rows = (raw && raw.daily_all) || [];
  const last = rows.length ? rows[rows.length - 1].date : null;
  if (!cur || !last) return null;
  if (cur.days > cur.n) return { ctx: cur, next: false, last, end: quarterEndIso(cur.cq.quarter) };
  const label = shiftQuarter(cur.cq.quarter, 1), from = quarterEndIso(cur.cq.quarter), end = quarterEndIso(label);
  if (!label || !from) return null;
  const zero = Object.fromEntries(cur.segs.map(k => [k, 0]));
  return { next: true, last, end,
    ctx: { ...cur, cq: { quarter: label }, n: 0, banked: zero, bankedTotal: 0, adr: zero, daily: [], special: 0,
           prev: cur.cq, ly: cur.quarters.find(r => r.quarter === shiftQuarter(label, -4)) || null,
           days: vixWiSessions(ex, from, end).n } };
}

// ADR45 per segment at the fees of the sessions ahead: { seg, adr, paid (as published),
// from (the fee change's date, null when it makes no difference) }. Sessions before a
// change (fee_pricing) are re-priced from turnover at the rates after it, weighted by the
// share of the sessions ahead that come after it.
function vixWiBase(ex, rows, segs, fp, q) {
  const last = (rows || []).filter(r => r && !r.modelled).slice(-VIX_MA);
  if (!last.length) return null;
  const fields = FEE_FWD_FIELDS[ex], changes = (fp && fp.forward && fp.changes) || [];
  const from = fields && changes.length ? changes.reduce((m, c) => (c.effective_from > m ? c.effective_from : m), '') : null;
  const ahead = from ? vixWiSessions(ex, q.next ? quarterEndIso(shiftQuarter(q.ctx.cq.quarter, -1)) : q.last, q.end, from) : null;
  const w = ahead && ahead.n ? ahead.late / ahead.n : 0;
  const seg = {};
  segs.forEach(k => {
    const pub = last.reduce((s, r) => s + (+r[`${k}_rev`] || 0), 0) / last.length;
    const fwd = w ? last.reduce((s, r) => s + fields.filter(([, p]) => p === k).reduce((t, [f]) => t + (+r[f] || 0), 0), 0) / last.length * fp.forward[k] * 2e-7 : pub;
    seg[k] = pub + (fwd - pub) * w;
  });
  const sum = o => segs.reduce((s, k) => s + o[k], 0);
  const paid = vixBase(rows);
  return { seg, adr: sum(seg), paid, from: Math.abs(sum(seg) / paid - 1) > 5e-4 ? from : null };
}

// One exchange at a VIX level: predictorScenario's result with `adr` the daily revenue at
// that level and `v` the inputs used (the Predictor's: this browser's saved edits for the
// quarter, over the defaults, with the segments' pace at this VIX)
function vixWiScenario(e, vix, vix45) {
  const f = Math.pow(vix / vix45, e.beta);
  const v = { ...e.inputs };
  e.q.ctx.segs.forEach(k => { v[k] = e.base.seg[k] * f; });
  return { ...predictorScenario(e.ex, e.q.ctx, v), adr: e.base.adr * f, v };
}

// The view's figures at `vix` and at `now`: { quarter (null when the exchanges' files are in
// different quarters), rows: [{ ...entry, at, now }], adr, adrNow, txn, txnNow, point (the
// quarter's revenue for one VIX point more), rest, prev, ly (those quarters' revenue, null
// without comparable ones) }. entries: vixWiSetup's.
function vixWiModel(entries, vix, now, vix45) {
  const rows = entries.map(e => ({ ...e, at: vixWiScenario(e, vix, vix45), now: vixWiScenario(e, now, vix45), up: vixWiScenario(e, vix + 1, vix45) }));
  const sum = f => rows.reduce((s, r) => s + f(r), 0);
  const labels = [...new Set(rows.map(r => r.q.ctx.cq.quarter))];
  const one = labels.length === 1;
  const past = k => (one && rows.every(r => r[k] > 0) ? sum(r => r[k]) : null);
  return { quarter: one ? labels[0] : null, rows, adr: sum(r => r.at.adr), adrNow: sum(r => r.now.adr),
    txn: one ? sum(r => r.at.txn) : null, txnNow: one ? sum(r => r.now.txn) : null,
    point: one ? sum(r => r.up.txn - r.at.txn) : null, rest: Math.max(...rows.map(r => r.at.rest)), prev: past('prev'), ly: past('ly') };
}

// The view's exchanges with all the slider needs, or null when one lacks a fit or a quarter
// (never an understated sum)
function vixWiSetup(model, exs) {
  const own = exs.length === 1;
  const out = exs.map(ex => {
    const p = model.perEx[ex], raw = rawFor(ex), enr = own ? ENRICHED_DATA : MARKET_DATA[ex];
    const q = p && Number.isFinite(p.beta) && raw ? vixWiQuarter(ex, raw, enr || {}) : null;
    const base = q && vixWiBase(ex, raw.daily_all, q.ctx.segs, raw.fee_pricing, q);
    if (!base || !(base.adr > 0)) return null;
    // The Predictor's inputs; the P&L ones exist only in an exchange's own view
    const inputs = own ? predictorDefaults(ex, q.ctx) : { days: q.ctx.days };
    const saved = readPredictorSaved(ex, q.ctx.cq.quarter);
    if (saved) Object.entries(saved.v).forEach(([k, x]) => { if (k in inputs && isFinite(x) && x >= 0) inputs[k] = k === 'days' ? Math.max(Math.round(x), q.ctx.n) : x; });
    const rev = r => (r && !periodFlags(r, 'total').modelled ? r.total_rev : null);
    return { ex, q, base, tab: p.adr, beta: p.beta, r2: p.fit.r2Vix, inputs, prev: rev(q.ctx.prev), ly: rev(q.ctx.ly) };
  });
  return out.every(Boolean) ? out : null;
}

// Where a level sits along the slider, as a CSS length
function vixWiPos(vix) {
  const f = Math.min(1, Math.max(0, (vix - VIXWI_MIN) / (VIXWI_MAX - VIXWI_MIN)));
  return `calc(${VIXWI_THUMB / 2}px + (100% - ${VIXWI_THUMB}px) * ${f.toFixed(4)})`;
}

// The named levels: [key, name, VIX]
function vixWiPresets(now, vix45, hist) {
  const out = [['now', 'Now', now], ['avg', '45-day average', vix45]];
  if (hist) out.push(['mean', '10-year mean', hist.mean], ['high', 'Mean + 1σ', hist.mean + hist.sd]);
  return out;
}

function vixWiKpis(m, name, moved, now) {
  const against = (a, b, d, unit = ' Cr') => (moved ? `${rxChangeHTML(a / b - 1)} · ${a >= b ? '+' : '−'}₹${fmtNum(Math.abs(a - b), d)}${unit} against VIX ${fmtNum(now, 2)}` : 'at today\'s VIX');
  const one = m.rows.length === 1 ? m.rows[0] : null;
  const banked = m.rows.reduce((s, r) => s + r.q.ctx.bankedTotal, 0);
  const days = one ? `${one.at.rest} session${one.at.rest === 1 ? '' : 's'} left` : `up to ${m.rest} sessions left`;
  const cmp = [m.prev ? `QoQ ${rxSignedPct(m.txn / m.prev - 1)}` : '', m.ly ? `YoY ${rxSignedPct(m.txn / m.ly - 1)}` : ''].filter(Boolean).join(' · ');
  const items = [
    rxKpi(`${name} daily revenue`, `₹${fmtNum(m.adr, 1)} Cr`, against(m.adr, m.adrNow, 1), { accent: true }),
    rxKpi(`${m.quarter || 'Quarter'} revenue`, m.txn == null ? '—' : `₹${fmtNum(m.txn, 0)} Cr`,
      m.txn == null ? 'the exchanges\' files are in different quarters' : `${against(m.txn, m.txnNow, 0)}<br>${cmp ? `${cmp}<br>` : ''}${banked > 0 ? `₹${fmtNum(banked, 0)} Cr banked, ` : ''}${days}`),
  ];
  if (one && one.at.pat != null) items.push(
    rxKpi(`${m.quarter} PAT`, `₹${fmtNum(one.at.pat, 0)} Cr`, against(one.at.pat, one.now.pat, 0)),
    rxKpi(`${m.quarter} EPS`, rxRupee(one.at.eps, 2), against(one.at.eps, one.now.eps, 2, '')));
  else items.push(rxKpi('One VIX point more', m.point == null ? '—' : `₹${fmtNum(m.point, 0)} Cr`, `of ${m.quarter || 'quarter'} revenue, from this level`));
  return items.join('');
}

// The combined views' split by exchange
function vixWiTable(m, moved) {
  if (m.rows.length < 2) return '';
  return `<div class="rx-scroll"><table class="rx-table vix-wi-t"><thead><tr><th scope="col">Exchange</th><th scope="col">Daily revenue</th><th scope="col">${m.quarter || 'Quarter'} revenue</th><th scope="col">Against VIX now</th><th scope="col" class="vix-nar">VIX explains</th></tr></thead><tbody>${m.rows.map(r =>
    `<tr><th scope="row">${r.ex.toUpperCase()}</th><td>${fmtNum(r.at.adr, 2)}</td><td>${fmtNum(r.at.txn, 0)}</td><td>${moved ? rxChangeHTML(r.at.txn / r.now.txn - 1) : '—'}</td><td class="vix-nar">${fmtNum(r.r2 * 100, 0)} %${r.r2 < VIX_WEAK_R2 ? ' <span class="vix-tag">weak link</span>' : ''}</td></tr>`).join('')}</tbody></table></div>`;
}

// How usual the level is, and whether the fit covers it
function vixWiNote(vix, model, hist) {
  const r = model.range, lo = r ? r.min * model.vix45 : null, hi = r ? r.max * model.vix45 : null;
  const out = r && (vix < lo || vix > hi)
    ? `${rxChip('Extrapolates', 'warn')} The link was fitted on VIX ${fmtNum(lo, 1)} to ${fmtNum(hi, 1)}; treat this as a rough guide.` : '';
  if (!hist) return out;
  const high = vix >= hist.mean, n = hist.rows.filter(x => (high ? x.vix >= vix : x.vix <= vix)).length;
  const share = n / hist.rows.length * 100;
  const often = `VIX closed this ${high ? 'high or higher' : 'low or lower'} on ${n === 0 ? 'no day' : share < 1 ? 'under 1 % of days' : `${fmtNum(share, 0)} % of days`} in 10 years.`;
  return out ? `${out} ${often}` : often;
}

// What a fee change does to the base: one in force is in the whole tab's figures; one still
// to come in the quarter is in the slider's alone (tab: the exchange's ADR45 elsewhere on it)
function vixWiFeeNote(rows) {
  return rows.filter(r => r.base.from).map(r => {
    const name = r.ex.toUpperCase(), from = fmtLongDate(r.base.from), cr = v => `₹${fmtNum(v, 1)} Cr`;
    return Math.abs(r.base.adr / r.tab - 1) > 5e-4
      ? `${name}'s sessions from ${from} are at its fees from that day, which takes its 45-session ${cr(r.tab)} to ${cr(r.base.adr)}; the rest of the tab is at today's fees.`
      : `The whole tab has ${name} at its fees from ${from}: its last 45 sessions brought in ${cr(r.base.paid)} a day as charged, ${cr(r.base.adr)} at these fees.`;
  }).join(' ');
}

function vixWiHow(entries) {
  const pnl = entries.length === 1 && entries[0].ex !== 'mcx';
  return rxHow('How this is worked out', `<ul>
    <li><b>Daily revenue:</b> the last 45 sessions' average × (the VIX picked ÷ its 45-session average)<sup>β</sup>, the link the level table uses: ${entries.map(e => `${e.ex.toUpperCase()} β ${fmtNum(e.beta, 2)}, VIX explains ${fmtNum(e.r2 * 100, 0)} % of daily swings`).join('; ')}. Options, futures and cash scale together, as the link is measured on total revenue.</li>
    <li><b>Quarter:</b> revenue banked so far + that daily revenue × the sessions left, as if VIX averaged the level picked over all of them. Once a quarter's last session is in, the slider moves to the next quarter. QoQ and YoY are against those quarters' revenue as charged.</li>
    ${pnl ? '<li><b>PAT and EPS:</b> the Revenue Predictor\'s P&amp;L at that revenue, with any assumptions you saved there for the quarter.</li>' : ''}
    <li><b>Against the Predictor's Base:</b> Base runs the quarter's own pace by expiry, pre-expiry and other days, with no view on VIX, so the two differ even at today's VIX.</li>
    <li><b>Not a forecast of VIX:</b> it shows what revenue has gone with each level. Volumes, expiries and fees move revenue too.</li>
  </ul>`);
}

// Rewrites the figures for the level picked; the controls stay as they are, so a drag or
// typing is never interrupted
function vixWiUpdate(el) {
  const ticker = vixTickerNow(), model = VIX_PANEL.model, exs = viewExchanges();
  const now = ticker.last, moved = VIXWI.vix != null && Math.abs(VIXWI.vix - now) >= 0.005;
  const vix = moved ? VIXWI.vix : now;
  const hist = VIX_HIST.doc ? vixHistModel(VIX_HIST.doc, 10) : null;
  const m = vixWiModel(VIXWI.quarters, vix, now, model.vix45);
  const $ = k => el.querySelector(`[data-wi="${k}"]`);
  const range = $('range'), num = $('num');
  range.value = vix;
  range.setAttribute('aria-valuetext', `India VIX ${fmtNum(vix, 2)}`);
  if (document.activeElement !== num) num.value = vix.toFixed(2);
  $('nowMark').style.left = vixWiPos(now);
  const presets = vixWiPresets(now, model.vix45, hist);
  $('presets').querySelectorAll('button').forEach(b => {
    const p = presets.find(x => x[0] === b.dataset.value);
    b.querySelector('small').textContent = fmtNum(p[2], 2);
    b.setAttribute('aria-pressed', String(p[0] === 'now' ? !moved : moved && Math.abs(p[2] - vix) < 0.005));
  });
  $('kpis').innerHTML = vixWiKpis(m, exs.length === 3 ? 'Group' : exs.map(e => e.toUpperCase()).join(' + '), moved, now);
  $('table').innerHTML = vixWiTable(m, moved);
  $('note').innerHTML = vixWiNote(vix, model, hist);
  const send = $('send');
  if (send) send.textContent = `Use ₹${fmtNum(m.adr, 1)} Cr a day in the Revenue Predictor`;
  return m;
}

// Draws the panel, or only refreshes its figures when what it was drawn for still holds
// (renderVixNow calls this, so it follows the live tick). `again` forces a redraw.
function renderVixWhatIf(again = false) {
  const el = document.getElementById('vixWhatIfPanel');
  if (!el) return;
  const ticker = vixTickerNow(), exs = viewExchanges();
  const key = VIX_PANEL && ticker && VIX_PANEL.model.vix45 > 0 ? VIX_PANEL.model : null;
  if (key && !again && VIXWI.key === key && VIXWI.hist === VIX_HIST.doc && el.firstChild) { vixWiUpdate(el); return; }
  const entries = key && vixWiSetup(key, exs);
  Object.assign(VIXWI, { key, hist: VIX_HIST.doc, quarters: entries });
  if (!entries) { el.innerHTML = ''; return; }
  const own = entries.length === 1 ? entries[0] : null;
  const label = entries[0].q.ctx.cq.quarter;
  const weak = own && own.r2 < VIX_WEAK_R2;
  const r = key.range, hist = VIX_HIST.doc ? vixHistModel(VIX_HIST.doc, 10) : null;
  const fee = vixWiFeeNote(entries);
  const presets = vixWiPresets(ticker.last, key.vix45, hist);
  // Only a quarter with a session in it has a Revenue Predictor to send the pace to
  const act = !own ? '' : own.q.next
    ? `<p class="rx-foot">The Revenue Predictor moves to ${label} with its first session's data; the pace can be sent there from then.</p>`
    : '<button type="button" class="rx-btn rx-btn--primary" data-wi="send"></button><span class="rx-foot" data-wi="sent" role="status"></span>';
  if (VIXWI.sent && !vixWiSentHolds()) VIXWI.sent = null;
  const held = document.activeElement && el.contains(document.activeElement) ? document.activeElement.dataset.wi : null;
  const open = !!el.querySelector('details[open]');
  el.innerHTML = rxPanel({
    title: 'What if India VIX moves',
    meta: `daily revenue and ${label} if VIX averages the level you pick${weak ? ` · ${rxChip(`weak link: VIX explains ${fmtNum(own.r2 * 100, 0)} % of ${own.ex.toUpperCase()}'s daily swings`)}` : ''}`,
    body: `<div class="vix-wi">
        <div class="vix-wi-pick"><label class="rx-lbl" for="vixWiNum">India VIX</label><input class="rx-in vix-wi-num" id="vixWiNum" data-wi="num" type="number" min="${VIXWI_MIN}" max="${VIXWI_MAX}" step="0.1" inputmode="decimal"></div>
        <div class="vix-wi-slide">
          <div class="vix-wi-track">${r ? `<i class="vix-wi-fit" style="left:${vixWiPos(r.min * key.vix45)};right:calc(100% - ${vixWiPos(r.max * key.vix45)})"></i>` : ''}<i class="vix-wi-now" data-wi="nowMark"></i>
            <input type="range" data-wi="range" min="${VIXWI_MIN}" max="${VIXWI_MAX}" step="0.1" aria-label="India VIX level"></div>
          <div class="vix-wi-ticks" aria-hidden="true">${[10, 15, 20, 25, 30, 35, 40].map(t => `<span style="left:${vixWiPos(t)}">${t}</span>`).join('')}</div>
        </div>
        <div class="vix-wi-presets" data-wi="presets" role="group" aria-label="Named VIX levels">${presets.map(([k, n]) => `<button type="button" class="rx-btn" data-value="${k}" aria-pressed="false">${n} <small></small></button>`).join('')}</div>
        <p class="rx-foot vix-wi-note" data-wi="note"></p>
      </div>
      <div class="rx-kpis vix-wi-kpis" data-wi="kpis"></div><div data-wi="table"></div>
      ${act ? `<div class="vix-wi-act">${act}</div>` : ''}<span class="vix-sr" data-wi="say" role="status"></span>`,
    foot: `${r ? 'Shaded on the slider: the VIX levels the link was fitted on. The line marks VIX now. ' : ''}${fee}`,
    how: vixWiHow(entries),
  });
  vixWiUpdate(el);
  if (own && !own.q.next && VIXWI.sent && VIXWI.sent.ex === own.ex) el.querySelector('[data-wi="sent"]').innerHTML = vixWiSentHTML();
  if (open) el.querySelector('details').open = true;
  const back = held && el.querySelector(`[data-wi="${held}"]`);
  if (back) back.focus({ preventScroll: true });
  vixWiBind(el);
}

// One set of listeners on the container, which outlives every redraw
function vixWiBind(el) {
  if (el._wiBound) return;
  el._wiBound = true;
  const say = m => { el.querySelector('[data-wi="say"]').textContent = `Daily revenue ₹${fmtNum(m.adr, 1)} Cr${m.txn != null ? `, ${m.quarter} ₹${fmtNum(m.txn, 0)} Cr` : ''}`; };
  const pick = vix => { VIXWI.vix = vix; return vixWiUpdate(el); };
  const typed = t => { const x = parseFloat(t.value); return isFinite(x) ? Math.min(VIXWI_MAX, Math.max(VIXWI_MIN, x)) : null; };
  el.addEventListener('input', e => {
    const k = e.target.dataset.wi;
    if (k === 'range') pick(+e.target.value);
    // While typing, only a finished level inside the slider's ends counts ("2" on the way to "22" does not)
    else if (k === 'num' && typed(e.target) === parseFloat(e.target.value)) pick(typed(e.target));
  });
  el.addEventListener('change', e => {
    const k = e.target.dataset.wi;
    if (k !== 'range' && k !== 'num') return;
    const m = pick(k === 'num' ? typed(e.target) : +e.target.value);
    if (k === 'num') e.target.value = (VIXWI.vix == null ? vixTickerNow().last : VIXWI.vix).toFixed(2);
    say(m);
  });
  el.addEventListener('click', e => {
    const p = e.target.closest('[data-wi="presets"] button');
    if (p) {
      const hist = VIX_HIST.doc ? vixHistModel(VIX_HIST.doc, 10) : null;
      const lvl = vixWiPresets(vixTickerNow().last, VIX_PANEL.model.vix45, hist).find(x => x[0] === p.dataset.value);
      say(pick(p.dataset.value === 'now' ? null : lvl[2]));
    } else if (e.target.closest('[data-wi="send"]')) vixWiSend(el);
    else if (e.target.closest('[data-wi="undo"]')) vixWiUndo(el);
  });
}

// Whether the Revenue Predictor still holds just what was sent: an edit made there since
// must not be undone from here
function vixWiSentHolds() {
  const s = VIXWI.sent;
  return !!s && JSON.stringify(readPredictorSaved(s.ex, s.quarter)) === s.saved;
}

function vixWiSentHTML() {
  return `Set: Base runs ₹${fmtNum(VIXWI.sent.adr, 1)} Cr a day, VIX ${fmtNum(VIXWI.sent.vix, 2)}, in this browser. <button type="button" class="rx-link" data-rx-goto="prediction">Open Revenue Predictor →</button> <button type="button" class="rx-link" data-wi="undo">Undo</button>`;
}

// Saves the pace at this VIX as the Revenue Predictor's Base for the sessions left, as if
// typed in its Assumptions (this browser only). Its other saved inputs stay.
function vixWiSend(el) {
  const e = VIXWI.quarters[0], quarter = e.q.ctx.cq.quarter;
  const vix = VIXWI.vix == null ? vixTickerNow().last : VIXWI.vix;
  const s = vixWiScenario(e, vix, VIX_PANEL.model.vix45);
  const had = readPredictorSaved(e.ex, quarter);
  const again = VIXWI.sent && VIXWI.sent.ex === e.ex && vixWiSentHolds();
  const segs = Object.fromEntries(e.q.ctx.segs.map(k => [k, s.v[k]]));
  writePredictorSaved(e.ex, quarter, { ...(had ? had.v : {}), ...segs }, had && isFinite(had.spread) ? had.spread : PREDICTOR_PRESET_PCT);
  const out = el.querySelector('[data-wi="sent"]');
  if (!readPredictorSaved(e.ex, quarter)) { out.textContent = 'Not saved: this browser does not let the page store data.'; return; }
  // Undo goes back to before the first of several sends in a row
  VIXWI.sent = { ex: e.ex, quarter, had: again ? VIXWI.sent.had : had, adr: s.adr, vix, saved: JSON.stringify(readPredictorSaved(e.ex, quarter)) };
  buildRevenuePredictor(e.ex);
  out.innerHTML = vixWiSentHTML();
}

function vixWiUndo(el) {
  const s = VIXWI.sent;
  if (!s) return;
  // Checked again at the click: another browser tab may have edited the Predictor since
  if (!vixWiSentHolds()) {
    VIXWI.sent = null;
    el.querySelector('[data-wi="sent"]').textContent = 'Not undone: the Revenue Predictor\'s assumptions have been changed since, and were left as they are.';
    return;
  }
  writePredictorSaved(s.ex, s.quarter, s.had ? s.had.v : {}, s.had && isFinite(s.had.spread) ? s.had.spread : PREDICTOR_PRESET_PCT);
  VIXWI.sent = null;
  buildRevenuePredictor(s.ex);
  el.querySelector('[data-wi="sent"]').textContent = 'Undone: the Revenue Predictor is as it was.';
  el.querySelector('[data-wi="send"]').focus({ preventScroll: true });
}
