// ========================
// LOGIC TREE TAB: the desk's ADR momentum × valuation tree (brief of 3 Dec 2026,
// Slack #dec-ideas), under the BSE, MCX and NSE views
// ========================
// Check 1: 20-session ADR against 45-session ADR → Strong / Moderate / Flat / Negative.
// Check 2: a 0–10 valuation score at today's price from the Valuation Model's three
//          methods (Regression, Ratio = the brief's "A/B", ADR model; its 45 DMA table,
//          valuationModel in 14-valuation.js), weighted → Attractive / Fair / Rich; a score
//          under the override line means hold / sell whatever the momentum.
// Check 3: 10-session ADR above or below the 20-session ADR.
// Leaf: LT_MATRIX[momentum][valuation][above | below].
// Revenue checks use finished sessions; the price is the live quote while the market
// is open (re-read every minute while the tab is on screen), else the last close.
// Thresholds and score anchors: `logic_tree` in data/valuation_inputs.json. The score's weights are
// each exchange's own Valuation Model weights (this browser's edits included): `ltWithWeights`.

const LT_DEFAULTS = {
  windows: { short: 10, mid: 20, long: 45 },
  momentum: { strong: 30, moderate: 5, flat: -5 },      // % gap of the mid ADR over the long ADR
  score: { attractive: 7, fair: 5, override: 3 },
  // [distance from the base case in that method's SDs, score]: −1 SD ≈ 7.5, mean = 5,
  // +1 SD ≈ 4–5 (4.5 used), +2 SD ≈ 2, from the call; linear between, held flat beyond the ends
  anchors: [[-2, 10], [-1, 7.5], [0, 5], [1, 4.5], [2, 2], [3, 0]],
  pace: 5,                                              // sessions whose average the projection repeats
};

const LT_MOM = [['strong', 'Strong'], ['moderate', 'Moderate'], ['flat', 'Flat'], ['negative', 'Negative']];
const LT_VAL = [['attractive', 'Attractive'], ['fair', 'Fair'], ['rich', 'Rich']];
const LT_OVERRIDE_LEAF = 'Hold / sell (override)';

// The brief's strategy matrix: [10d above 20d, 10d below 20d]; p = marked "(proposed)" in the brief
const LT_MATRIX = {
  strong:   { attractive: [{ t: 'Aggressive buy (futures / calls)' }, { t: 'Buy' }], fair: [{ t: 'Buy' }, { t: 'Hold' }], rich: [{ t: 'Buy (conflict: see open question 3)' }, { t: 'Hold / sell' }] },
  moderate: { attractive: [{ t: 'Buy' }, { t: 'Buy' }], fair: [{ t: 'Sell OTM puts / OTM calls, or do nothing' }, { t: 'Hold / sell OTM calls', p: true }], rich: [{ t: 'Hold', p: true }, { t: 'Hold / sell' }] },
  flat:     { attractive: [{ t: 'Buy' }, { t: 'Buy', p: true }], fair: [{ t: 'Hold', p: true }, { t: 'Hold', p: true }], rich: [{ t: 'Hold / sell', p: true }, { t: 'Sell', p: true }] },
  negative: { attractive: [{ t: 'Wait, or small buy', p: true }, { t: "Don't buy", p: true }], fair: [{ t: "Don't buy" }, { t: "Don't buy" }], rich: [{ t: "Don't buy" }, { t: 'Sell', p: true }] },
};

// valuation_inputs.json's `logic_tree` block → settings; a missing or unusable value keeps its default
function ltSettingsFrom(json) {
  const b = (json && json.logic_tree) || {};
  const num = x => typeof x === 'number' && isFinite(x);
  const s = JSON.parse(JSON.stringify(LT_DEFAULTS));
  const bad = [];
  const w = b.windows_sessions || {};
  if (['short', 'mid', 'long'].every(k => Number.isInteger(w[k]) && w[k] > 0) && w.short < w.mid && w.mid < w.long) s.windows = { short: w.short, mid: w.mid, long: w.long };
  else if (b.windows_sessions) bad.push('windows_sessions');
  const m = b.momentum_gap_pct || {};
  if (['strong', 'moderate', 'flat'].every(k => num(m[k])) && m.strong > m.moderate && m.moderate > m.flat) s.momentum = { strong: m.strong, moderate: m.moderate, flat: m.flat };
  else if (b.momentum_gap_pct) bad.push('momentum_gap_pct');
  const sc = b.score_bands || {};
  if (['attractive', 'fair', 'override'].every(k => num(sc[k])) && sc.attractive > sc.fair && sc.fair > sc.override) s.score = { attractive: sc.attractive, fair: sc.fair, override: sc.override };
  else if (b.score_bands) bad.push('score_bands');
  const a = b.score_anchors;
  if (Array.isArray(a) && a.length >= 2 && a.every(p => Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1]))
      && a.every((p, i) => i === 0 || (p[0] > a[i - 1][0] && p[1] <= a[i - 1][1]))) s.anchors = a.map(p => [p[0], p[1]]);
  else if (b.score_anchors) bad.push('score_anchors');
  return { ...s, fromFile: !!json && !!json.logic_tree, bad };
}

// Average total_rev of the last n rows (null when there are fewer)
function ltMean(rows, n) {
  if (rows.length < n) return null;
  return rows.slice(-n).reduce((t, r) => t + r.total_rev, 0) / n;
}

// Checks 1 and 3 from daily rows sorted by date
function ltMomentum(rows, s) {
  const a10 = ltMean(rows, s.windows.short), a20 = ltMean(rows, s.windows.mid), a45 = ltMean(rows, s.windows.long);
  if (a10 == null || a20 == null || a45 == null || a45 <= 0 || a20 <= 0) return null;
  const gap = a20 / a45 - 1, lead = a10 / a20 - 1;
  // rounded to 1e-9 % so a gap exactly on a threshold lands where the brief puts it, not on float noise
  const g = Math.round(gap * 1e11) / 1e9, t = s.momentum;
  const band = g >= t.strong ? 'strong' : g >= t.moderate ? 'moderate' : g >= t.flat ? 'flat' : 'negative';
  return { a10, a20, a45, gap, lead, band, below: a10 < a20 };
}

// Distance of a price from one method's base case, in that method's own SDs:
// above the base in (bull − base), below it in (base − bear)
function ltZ(price, v) {
  if (!v || !(price > 0)) return null;
  const [bear, base, bull] = v, up = bull - base, dn = base - bear;
  if (!(up > 0) || !(dn > 0)) return null;
  return (price - base) / (price >= base ? up : dn);
}

// Score for a distance, linear between the anchors and flat beyond the first and last
function ltScoreAt(z, anchors) {
  if (z == null) return null;
  if (z <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i++) {
    const [z0, s0] = anchors[i - 1], [z1, s1] = anchors[i];
    if (z <= z1) return s0 + (s1 - s0) * (z - z0) / (z1 - z0);
  }
  return anchors[anchors.length - 1][1];
}

// The tree's settings with one exchange's Valuation Model weights (w0 / w1 / w2, in %)
function ltWithWeights(s, v) {
  return { ...s, weights: { reg: v.w0, ratio: v.w1, adr: v.w2 } };
}

// Check 2: each method's distance and score, and the weighted score over the methods with a value
function ltValuation(vals, price, s) {
  const methods = VALUATION_METHODS.map(([k, label]) => {
    const z = ltZ(price, vals[k]);
    return { k, label, vals: vals[k] || null, w: s.weights[k], z, score: ltScoreAt(z, s.anchors) };
  });
  const used = methods.filter(m => m.score != null && m.w > 0);
  const wUsed = used.reduce((t, m) => t + m.w, 0);
  const score = wUsed > 0 ? used.reduce((t, m) => t + m.w * m.score, 0) / wUsed : null;
  const b = s.score;
  const band = score == null ? null : score >= b.attractive ? 'attractive' : score >= b.fair ? 'fair' : 'rich';
  return { methods, score, band, override: score != null && score < b.override, used: used.map(m => m.k), wUsed };
}

// The leaf for a momentum reading and a valuation
function ltLeaf(mom, val) {
  if (!mom || !val || !val.band) return null;
  if (val.override) return { t: LT_OVERRIDE_LEAF, override: true };
  return LT_MATRIX[mom.band][val.band][mom.below ? 1 : 0];
}

function ltEvaluate(rows, vals, price, s) {
  const mom = ltMomentum(rows, s), val = ltValuation(vals, price, s);
  return { mom, val, leaf: ltLeaf(mom, val) };
}

// The price at which the score reaches `target` (the score falls as the price rises);
// null when no price between 0.2× and 5× the bases reaches it
function ltPriceAt(vals, s, target) {
  const bases = VALUATION_METHODS.map(([k]) => vals[k] && vals[k][1]).filter(x => x > 0);
  if (!bases.length) return null;
  let lo = 0.2 * Math.min(...bases), hi = 5 * Math.max(...bases);
  const f = p => ltValuation(vals, p, s).score;
  if (f(lo) == null || f(lo) < target || f(hi) > target) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) >= target) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// If the next sessions earn the last `s.pace` sessions' average, the first session (1–horizon)
// whose close changes the momentum band, the 10d / 20d side or the leaf, at today's price
function ltProjection(rows, vals, price, s, horizon = 15) {
  const pace = ltMean(rows, s.pace);
  const now = ltEvaluate(rows, vals, price, s);
  if (pace == null || !now.mom) return null;
  const sim = rows.slice();
  for (let k = 1; k <= horizon; k++) {
    sim.push({ date: null, total_rev: pace });
    const nx = ltEvaluate(sim, vals, price, s);
    if (!nx.mom) return null;
    const changed = nx.mom.band !== now.mom.band || nx.mom.below !== now.mom.below || (nx.leaf && now.leaf && nx.leaf.t !== now.leaf.t);
    if (changed) return { pace, k, after: nx };
  }
  return { pace, k: null, after: null };
}

// A live quote the dashboard can use against a close dated `closeDate`: { price, at } or null
// (the same rule as applyLiveStockPrice: a quote from a later IST day, from 09:15)
function ltLiveQuote(live, closeDate) {
  const sp = live && live.stock_price;
  if (!sp || !(sp.last_price > 0) || !live.updated_at) return null;
  const day = istDateOf(live.updated_at);
  if (!day || (closeDate && day <= closeDate)) return null;
  const hhmm = parseUtcTs(live.updated_at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  if (hhmm < '09:15') return null;
  return { price: sp.last_price, at: live.updated_at, hhmm };
}

// ── Data ─────────────────────────────────────────────────────────────────────
let LT_SETTINGS_CACHE = null;

// { s: settings } or { error } when valuation_inputs.json did not load (retried next time)
async function loadLogicTreeSettings() {
  if (LT_SETTINGS_CACHE) return LT_SETTINGS_CACHE;
  try {
    const { json } = await fetchDataFile('./data/valuation_inputs.json');
    return (LT_SETTINGS_CACHE = { s: ltSettingsFrom(json) });
  } catch (e) {
    return { error: (e && e.message) || 'not loaded' };
  }
}

// One exchange's reading: the daily rows, the Valuation Model's 45 DMA table at this
// browser's inputs, and the tree at the context's price
async function ltExchange(ex, defaults, s) {
  const [raw, share] = await Promise.all([valuationOnShow(ex) ? DATA : todayRatesData(ex), valuationShareData(ex)]);
  const c0 = raw ? valuationContextFor(raw, share, ex) : null;
  if (!c0) return { ex, error: !raw ? 'daily data did not load' : 'no daily rows' };
  const rows = raw.daily_all.filter(r => valuationNum(r.total_rev)).slice().sort((a, b) => a.date.localeCompare(b.date));
  const { v } = valuationInputsFor(defaults, readValuationOverrides(), ex, c0.lastDate);
  const c = valuationFitted(c0, v.from);
  const m = valuationModel(c, v, SHARES_OUTSTANDING_CR[ex].value);
  const sx = ltWithWeights(s, v);
  const st = { ex, c, rows, vals: m.dma.vals, adr45: m.dma.adr, price: c.cmp, live: c.cmpLive ? { hhmm: null } : null, error: null, s: sx,
    band: valuationRegBand(c.fit, v.band) };
  return ltRead(st, sx);
}

function ltRead(st, s) {
  st.ev = st.price > 0 ? ltEvaluate(st.rows, st.vals, st.price, s) : null;
  if (!st.ev || !st.ev.mom) st.error = st.price > 0 ? 'too few sessions for the ADR checks' : 'no share price';
  return st;
}

// ── Rendering ────────────────────────────────────────────────────────────────
const ltLabel = (list, k) => (list.find(([x]) => x === k) || [k, k])[1];
const ltLeafText = leaf => (leaf ? leaf.t + (leaf.p ? ' (proposed)' : '') : '—');
const ltNode = (on, title, sub) => `<div class="lt-node${on ? ' is-on' : ''}"${on ? ' aria-current="true"' : ''}><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
const ltSd = z => (z == null ? '—' : `${z >= 0 ? '+' : '−'}${fmtNum(Math.abs(z), 2)} SD`);
const ltScoreTxt = x => (x == null ? '—' : fmtNum(x, 1));

function ltStripTile(st, s, shownEx) {
  const name = SHARE_EXCHANGE_NAMES[st.ex] || st.ex.toUpperCase();
  if (st.error || !st.ev) return rxKpi(name, '—', escHtml(st.error || 'loading…'), { accent: st.ex === shownEx });
  const { mom, val, leaf } = st.ev;
  return rxKpi(name, escHtml(ltLeafText(leaf)),
    `${ltLabel(LT_MOM, mom.band)} · ${val.band ? ltLabel(LT_VAL, val.band) : '—'} ${ltScoreTxt(val.score)} · 10d ${mom.below ? 'below' : 'above'} 20d`,
    { accent: st.ex === shownEx });
}

function ltTreeHTML(st, s) {
  const { mom, val, leaf } = st.ev, w = s.windows, t = s.momentum, b = s.score;
  const pAttr = ltPriceAt(st.vals, s, b.attractive), pFair = ltPriceAt(st.vals, s, b.fair), pOver = ltPriceAt(st.vals, s, b.override);
  const away = p => (p == null ? '' : ` · ${rxSignedPct(p / st.price - 1, 1)} from here`);
  const gapTxt = `${w.mid}d ${fmtNum(mom.a20, 2)} vs ${w.long}d ${fmtNum(mom.a45, 2)} = ${rxSignedPct(mom.gap, 1)}`;
  const leadTxt = `${w.short}d ${fmtNum(mom.a10, 2)} vs ${w.mid}d ${fmtNum(mom.a20, 2)} = ${rxSignedPct(mom.lead, 1)}`;
  const parts = val.methods.filter(m => m.score != null && m.w > 0).map(m => `${m.label.split(' ')[0]} ${ltScoreTxt(m.score)}`).join(' · ');
  const scoreTxt = `<br>score ${ltScoreTxt(val.score)}${parts ? ` (${parts})` : ''}`;
  const cell = LT_MATRIX[mom.band][val.band || 'rich'];
  const col = (h, q, nodes) => `<div class="lt-col"><h3 class="rx-lbl">${h}</h3><p class="lt-q">${q}</p>${nodes}</div>`;
  return `<div class="lt-tree">
    ${col('Check 1 · momentum', `${w.mid}-session ADR vs ${w.long}-session ADR`, [
      ltNode(mom.band === 'strong', 'Strong', `≥ +${fmtNum(t.strong, 0)} %${mom.band === 'strong' ? `<br>${gapTxt}` : ''}`),
      ltNode(mom.band === 'moderate', 'Moderate', `+${fmtNum(t.moderate, 0)} % to +${fmtNum(t.strong, 0)} %${mom.band === 'moderate' ? `<br>${gapTxt}` : ''}`),
      ltNode(mom.band === 'flat', 'Flat', `${rxSignedPct(t.flat / 100, 0)} to +${fmtNum(t.moderate, 0)} %${mom.band === 'flat' ? `<br>${gapTxt}` : ''}`),
      ltNode(mom.band === 'negative', 'Negative', `below ${rxSignedPct(t.flat / 100, 0)}${mom.band === 'negative' ? `<br>${gapTxt}` : ''}`),
    ].join(''))}
    ${col('Check 2 · valuation score', `0–10 at ${rxRupee(st.price, 1)}`, [
      ltNode(val.band === 'attractive', 'Attractive', `${fmtNum(b.attractive, 0)}+${pAttr ? ` · below ${rxRupee(pAttr)}` : ''}${val.band === 'attractive' ? scoreTxt : ''}`),
      ltNode(val.band === 'fair', 'Fair', `${fmtNum(b.fair, 0)} to ${fmtNum(b.attractive, 0)}${pAttr && pFair ? ` · ${rxRupee(pAttr)} – ${rxRupee(pFair)}` : ''}${val.band === 'fair' ? scoreTxt : ''}`),
      ltNode(val.band === 'rich', 'Rich', `below ${fmtNum(b.fair, 0)}${pFair ? ` · above ${rxRupee(pFair)}` : ''}${val.band === 'rich' ? scoreTxt : ''}`),
      ltNode(val.override, 'Override: hold / sell', `score below ${fmtNum(b.override, 0)}${pOver ? ` · above ${rxRupee(pOver)}${away(pOver)}` : ''}`),
    ].join(''))}
    ${col('Check 3 · confirmation', `${w.short}-session ADR vs ${w.mid}-session ADR`, [
      ltNode(!mom.below, `${w.short}d above ${w.mid}d`, !mom.below ? leadTxt : ''),
      ltNode(mom.below, `${w.short}d below ${w.mid}d`, mom.below ? leadTxt : ''),
    ].join(''))}
    ${col('Strategy', `${ltLabel(LT_MOM, mom.band)} × ${val.band ? ltLabel(LT_VAL, val.band) : '—'}`, [
      ltNode(!val.override && !mom.below, escHtml(ltLeafText(cell[0])), `with ${w.short}d above ${w.mid}d`),
      ltNode(!val.override && mom.below, escHtml(ltLeafText(cell[1])), `with ${w.short}d below ${w.mid}d`),
      ltNode(val.override, LT_OVERRIDE_LEAF, `when the score is below ${fmtNum(b.override, 0)}`),
    ].join(''))}
  </div>
  <p class="lt-leaf">Today’s leaf: <strong>${escHtml(ltLeafText(leaf))}</strong></p>`;
}

function ltScoreTable(st, s) {
  const { val } = st.ev;
  const rows = val.methods.map(m => `<tr><td>${m.label}</td><td>${valuationPct(m.w)}</td>${m.vals ? m.vals.map(x => `<td>${rxRupee(x)}</td>`).join('') : '<td colspan="3" class="rx-l rx-foot">no value (see the Valuation Model tab)</td>'}<td>${ltSd(m.z)}</td><td>${ltScoreTxt(m.score)}</td></tr>`).join('');
  const dropped = val.methods.filter(m => m.w > 0 && m.score == null).map(m => m.label);
  return rxPanel({
    title: 'Valuation score', meta: `at ${rxRupee(st.price, 1)} · Valuation Model’s 45 DMA table (ADR ${fmtNum(st.adr45, 2)})`,
    body: `<div class="rx-pb rx-scroll"><table class="rx-table"><thead><tr><th scope="col">Method</th><th scope="col">Weight</th><th scope="col">Bear</th><th scope="col">Base</th><th scope="col">Bull</th><th scope="col">Price vs base</th><th scope="col">Score</th></tr></thead>
      <tbody>${rows}<tr class="rx-sub"><td>Weighted score</td><td>${val.wUsed ? valuationPct(val.wUsed) : '—'}</td><td colspan="4"></td><td><strong>${ltScoreTxt(val.score)}</strong></td></tr></tbody></table></div>`,
    foot: `Price vs base: in that method’s own SDs, above the base in (Bull − Base), below it in (Base − Bear). Score: ${s.anchors.map(([z, x]) => `${ltSd(z)} → ${fmtNum(x, 1)}`).join(', ')}, linear between.${dropped.length ? ` ${dropped.join(' and ')} ${dropped.length > 1 ? 'have' : 'has'} no value, so the weights of the others are rescaled.` : ''}`,
  });
}

function ltNextHTML(st, s) {
  const pr = ltProjection(st.rows, st.vals, st.price, s);
  const b = s.score, w = s.windows;
  const lines = [[b.attractive, 'Attractive (score ' + fmtNum(b.attractive, 0) + ')'], [b.fair, 'Fair (score ' + fmtNum(b.fair, 0) + ')'], [b.override, 'the override (score ' + fmtNum(b.override, 0) + ')']]
    .map(([x, lab]) => { const p = ltPriceAt(st.vals, s, x); return p ? `<tr><td>${lab}</td><td>${rxRupee(p)}</td><td>${rxSignedPct(p / st.price - 1, 1)}</td></tr>` : ''; }).join('');
  let proj = 'Not enough sessions to project.';
  if (pr && pr.k == null) proj = `If the next 15 sessions earn ${rxCr(pr.pace, 2)} a day (the last ${s.pace} sessions’ average), nothing changes at today’s price.`;
  else if (pr) {
    const nx = pr.after, when = rxAddWeekdays(st.c.lastDate, pr.k);
    proj = `If the next sessions earn ${rxCr(pr.pace, 2)} a day (the last ${s.pace} sessions’ average), session ${pr.k} (about ${rxDate(when)}, holidays not counted) moves it to <strong>${ltLabel(LT_MOM, nx.mom.band)} · ${w.short}d ${nx.mom.below ? 'below' : 'above'} ${w.mid}d → ${escHtml(ltLeafText(nx.leaf))}</strong> at today’s price.`;
  }
  return rxPanel({
    title: 'What would change the leaf', meta: 'price thresholds at today’s fit; revenue at the recent pace',
    body: `<div class="rx-pb"><div class="rx-scroll"><table class="rx-table"><thead><tr><th scope="col">Score reaches</th><th scope="col">At price</th><th scope="col">vs now</th></tr></thead><tbody>${lines}</tbody></table></div><p class="lt-proj">${proj}</p></div>`,
  });
}

function ltMatrixHTML(st, s) {
  const { mom, val } = st.ev, w = s.windows;
  const head = LT_VAL.map(([, l]) => `<th scope="colgroup" colspan="2">${l}</th>`).join('');
  const sub = LT_VAL.map(() => `<th scope="col">${w.short}d above</th><th scope="col">${w.short}d below</th>`).join('');
  const body = LT_MOM.map(([mk, ml]) => `<tr><th scope="row" class="rx-l">${ml}</th>${LT_VAL.map(([vk]) => LT_MATRIX[mk][vk].map((c, i) => {
    const on = !val.override && mk === mom.band && vk === val.band && i === (mom.below ? 1 : 0);
    return `<td class="lt-cell${on ? ' is-on' : ''}${c.p ? ' is-prop' : ''}">${escHtml(c.t)}${c.p ? '<sup>p</sup>' : ''}</td>`;
  }).join('')).join('')}</tr>`).join('');
  return rxPanel({
    title: 'Strategy matrix', meta: 'the desk’s brief, 3 Dec 2026',
    body: `<div class="rx-pb rx-scroll"><table class="rx-table lt-matrix"><thead><tr><th scope="col" rowspan="2" class="rx-l">Momentum</th>${head}</tr><tr>${sub}</tr></thead><tbody>${body}</tbody></table></div>`,
    foot: `<sup>p</sup> marked “(proposed)” in the brief. A score below ${fmtNum(s.score.override, 0)} overrides the matrix: hold / sell.`,
  });
}

function ltTabHTML(st, s) {
  const name = SHARE_EXCHANGE_NAMES[st.ex] || st.ex.toUpperCase();
  const when = st.live ? `live quote${st.live.hhmm ? ` ${st.live.hhmm} IST` : ''}` : `close ${fmtTradeDate(st.c.cmpDate)}`;
  const notes = [];
  if (!s.fromFile) notes.push(rxAlert('No <code>logic_tree</code> block in data/valuation_inputs.json: the brief’s defaults are in use.', 'info'));
  if (s.bad.length) notes.push(rxAlert(`Unusable <code>logic_tree</code> values (${s.bad.map(escHtml).join(', ')}) in data/valuation_inputs.json: their defaults are in use.`));
  const how = rxHow('How this reads the brief, and what is still an assumption', `<ul class="lt-how">
    <li>The ADR checks use finished sessions (to ${rxDate(st.c.lastDate)}), at today’s rates; special sessions are left out as everywhere else. They move once a day, when the day’s revenue lands.</li>
    <li>The price is the live quote while the market is open, read again every minute while this tab is on screen; otherwise the last close.</li>
    <li>Bear / Base / Bull are the Valuation Model tab’s 45 DMA table, with this browser’s inputs (P/E, growth, data-from date); the score’s weights are that tab’s own for ${name} (Regression / Ratio / ADR model ${valuationPct(s.weights.reg)} / ${valuationPct(s.weights.ratio)} / ${valuationPct(s.weights.adr)}), so an edit in its drawer moves the tree too.</li>
    <li>Assumptions not yet confirmed by the desk: the brief’s “A/B” is the Ratio method (price ÷ revenue MA); each method’s SD is its Bull − Base (Regression: ${st.band === 'pct' ? 'base × the A/B σ, its % band' : 'the fit’s standard error, its ₹ band'}; Ratio: σ of price ÷ MA; ADR model: one P/E step); +1 SD scores 4.5.</li>
    <li>Thresholds and score anchors live in the <code>logic_tree</code> block of data/valuation_inputs.json.</li></ul>`);
  return `<div class="rx">
    ${notes.join('')}
    <div class="rx-val-bar"><span><strong>${name}</strong> · ${rxRupee(st.price, 2)} <span class="rx-foot">${when}</span></span>
      <span class="rx-foot">ADR ₹ Cr / session to ${rxDate(st.c.lastDate)}</span>${rxChip(escHtml(ltLeafText(st.ev.leaf)), st.ev.leaf && st.ev.leaf.override ? 'warn' : '')}</div>
    <section class="rx-kpis" aria-label="Logic tree leaf, BSE, MCX and NSE" data-lt-strip></section>
    ${rxPanel({ title: `Where ${name} is on the tree`, meta: when, body: `<div class="rx-pb">${ltTreeHTML(st, s)}</div>` })}
    <div class="rx-row">${ltScoreTable(st, s).replace('rx-panel ', 'rx-panel rx-col-half ')}${ltNextHTML(st, s).replace('rx-panel ', 'rx-panel rx-col-half ')}</div>
    ${ltMatrixHTML(st, s)}
    ${how}
  </div>`;
}

// ── Tab ──────────────────────────────────────────────────────────────────────
const LT_LIVE_MS = 60 * 1000;
let LT_TIMER = null;
let LT_BUILD_SEQ = 0;

async function buildLogicTree(ex) {
  const el = document.getElementById('logicTreeContent');
  if (!el) return;
  const seq = ++LT_BUILD_SEQ;
  if (LT_TIMER) { clearInterval(LT_TIMER); LT_TIMER = null; }
  const [defaults, set] = await Promise.all([loadValuationDefaults(), loadLogicTreeSettings()]);
  if (seq !== LT_BUILD_SEQ || currentExchange !== ex) return;
  if (defaults.error || set.error) {
    el.innerHTML = `<div class="rx">${rxAlert(`<strong>No logic tree:</strong> data/valuation_inputs.json did not load (${escHtml(defaults.error || set.error)}).`)}</div>`;
    return;
  }
  const s0 = set.s;
  const st = await ltExchange(ex, defaults, s0);
  if (seq !== LT_BUILD_SEQ || currentExchange !== ex) return;
  if (st.error) {
    el.innerHTML = `<div class="rx">${rxAlert(`<strong>No logic tree for ${escHtml(SHARE_EXCHANGE_NAMES[ex] || ex)}:</strong> ${escHtml(st.error)}.`)}</div>`;
    return;
  }
  const s = st.s;
  let others = null;
  const fillStrip = () => {
    const strip = el.querySelector('[data-lt-strip]');
    if (!strip) return;
    strip.innerHTML = VALUATION_EXCHANGES.map(e => ltStripTile(e === ex ? st : (others && others.find(o => o.ex === e)) || { ex: e, error: 'loading…' }, s, ex)).join('');
  };
  const render = () => { el.innerHTML = ltTabHTML(st, s); fillStrip(); };
  render();
  // The live quote: read again every minute while this tab is on screen
  const tick = async () => {
    if (seq !== LT_BUILD_SEQ || currentExchange !== ex) { clearInterval(LT_TIMER); LT_TIMER = null; return; }
    if (document.hidden || !document.getElementById('tab-logictree')?.classList.contains('active')) return;
    const q = ltLiveQuote(await fetchLiveFile(ex), st.c.cmpDate);
    if (!q || seq !== LT_BUILD_SEQ) return;
    if (q.price === st.price && st.live && st.live.hhmm === q.hhmm) return;
    st.price = q.price;
    st.live = { hhmm: q.hhmm };
    ltRead(st, s);
    render();
  };
  LT_TIMER = setInterval(tick, LT_LIVE_MS);
  RX_TAB_REFRESH.logictree = tick;
  const rest = VALUATION_EXCHANGES.filter(e => e !== ex);
  await ensureFreshMarketData(rest.filter(e => !valuationOnShow(e)));
  const got = await Promise.all(rest.map(e => ltExchange(e, defaults, s0).catch(err => ({ ex: e, error: (err && err.message) || 'failed' }))));
  if (seq !== LT_BUILD_SEQ || currentExchange !== ex) return;
  others = got;
  fillStrip();
}
