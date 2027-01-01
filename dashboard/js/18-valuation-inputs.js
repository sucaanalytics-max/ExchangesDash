// dashboard/js/18-valuation-inputs.js — Valuation inputs: the drawer the Valuation Model tab opens to edit the shown exchange's inputs (the workbook's "Valuation Inputs" sheet), and the strip of BSE, MCX and NSE base-case targets.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// VALUATION INPUTS — a side drawer on the Valuation Model tab (js/14-valuation.js)
// ========================
// The editable inputs of the exchange on show (ADR estimate, QoQ ADR growth, P/E,
// method weights, the discount to today, the regression's data-from date; for BSE also the
// PAT margin and the fee step-up). An edit is a
// what-if in this browser, over the inputs everyone sees, until Save for everyone and its
// PIN (js/18-valuation-save.js); under them, folded, what
// they feed (the ADR reference, the fixed inputs, the fit from that date). On a wide screen
// the panel is docked beside the tables (openRxDrawer's dock), on others it covers them. Each
// edit re-renders the Valuation Model. The model is
// valuationModel in js/14-valuation.js.

// The panel's inputs by group: { title (HTML), cols, inputs: [{ key, label, unit, step, type }], note (HTML) }.
// A group or an input only some exchanges have (VALUATION_ONLY) is left out for the rest.
function valuationInputGroups(qLabel, fy, ex) {
  const has = valuationEditable(ex), y1 = valuationFYShort(fy);
  return [
    { title: 'ADR', cols: 2, note: `<span data-vd-out="adrNote"></span>. An estimate you type is for ${qLabel}; blank = the 45 DMA table only. Growth is <span data-vd-out="gA"></span> a year.`, inputs: [
      { key: 'adr', label: 'Estimate, ₹ Cr', step: 0.1 },
      { key: 'g', label: 'Growth a quarter', unit: '%', step: 0.5 }] },
    { title: `P/E on ${y1}E EPS`, cols: 3, inputs: [
      { key: 'pe0', label: 'Bear', unit: '×', step: 1 }, { key: 'pe1', label: 'Base', unit: '×', step: 1 }, { key: 'pe2', label: 'Bull', unit: '×', step: 1 }] },
    { title: 'Weights, total <span data-vd-out="wSum"></span>', cols: 3, inputs: [
      { key: 'w0', label: 'Regression', unit: '%', step: 5 }, { key: 'w1', label: 'Ratio', unit: '%', step: 5 }, { key: 'w2', label: 'ADR model', unit: '%', step: 5 }] },
    { title: 'ADR model', cols: 3, note: has.includes('fee') ? 'Discount is from FY end to today. The fee step-up applies only to sessions at the old fees, so on the 45 DMA it fades to nothing as new ones replace them.' : 'Discount is from FY end to today.', inputs: [
      { key: 'margin', label: 'PAT margin', unit: '%', step: 0.5 }, { key: 'fee', label: 'Fee step-up', unit: '%', step: 0.5 }, { key: 'd2', label: 'Discount', unit: '%', step: 0.25 }] },
    { title: 'Regression data from', cols: 1, note: 'Revenue and prices from this date. Blank = the published fit.', inputs: [
      { key: 'from', type: 'date', label: 'Regression data from' }] },
  ].map(g => ({ ...g, inputs: g.inputs.filter(x => has.includes(x.key)) })).filter(g => g.inputs.length);
}

// What the inputs feed, folded under them: { sec } headings and { out } figures (valuationInputsCell).
// band: the exchange's Regression band (v.band from valuation_inputs.json), which the SE and A/B notes name.
function valuationReferenceRows(qLabel, fy, band, ex) {
  const pct = band === 'pct', has = valuationEditable(ex);
  const y1 = valuationFYShort(fy), y0 = valuationFYShort(fy - 1);
  return [
    { sec: 'ADR, ₹ Cr a session' },
    { out: 'adr45', label: 'Current 45 DMA' },
    { out: 'adr45up', label: '45 DMA with the fee step-up' },
    { out: 'feeTo', label: 'Fee change from turnover', note: 'the last 45 sessions re-priced at the new fees, to check the step-up against' },
    { out: 'qAdr', label: `${qLabel} to date` },
    { out: 'adrFY', label: `${y1} average, from the 45 DMA` },
    { out: 'adrFYEst', label: `${y1} average, from the estimate` },
    { sec: 'Fixed inputs' },
    { out: 'oi', label: `Other income ${y1}, ₹ Cr` },
    { out: 'margin', label: 'PAT margin' },
    { out: 'days', label: `Sessions in ${y1}` },
    { out: 'shares', label: 'Shares outstanding, Cr' },
    { out: 'd1', label: `Discount ${y1} → ${y0}` },
    { sec: 'Regression and ratio fit' },
    { out: 'first', label: 'First point', note: 'the close after the 45th session from the date' },
    { out: 'n', label: 'Sessions' },
    { out: 'a', label: 'Intercept a, ₹' },
    { out: 'b', label: 'Slope b, ₹ per ₹ Cr ADR' },
    { out: 'r2', label: 'R², in-sample' },
    { out: 'se', label: 'Standard error, ₹', note: pct ? 'for reference; Bear / Bull use the A/B band' : 'Regression Bear / Bull = base ∓ this' },
    { out: 'ab', label: 'Actual ÷ model (A/B), mean ∓ σ', note: pct ? 'Regression Bear / Bull = base × (mean ∓ σ)' : 'not used here (Bear / Bull are ₹ ∓ SE)' },
    { out: 'rMean', label: 'Price ÷ MA, mean ×' },
    { out: 'rSd', label: 'Price ÷ MA, σ ×' },
    { out: 'pub', label: 'Published fit', note: 'the Regression tab’s: MA over all revenue' },
    { out: 'cmp', label: 'CMP, ₹' },
  ].filter(r => (r.out === 'margin' ? !has.includes('margin') : !['feeTo', 'adr45up'].includes(r.out) || has.includes('fee')));
}

// The panel's markup for a list of groups, and for the folded figures (the brokers' panel uses both)
function valuationGroupsHTML(groups, control) {
  return groups.map(g => `<fieldset class="rx-vgrp"><legend class="rx-lbl">${g.title}</legend><div class="rx-vgrp-g" style="--cols:${g.cols}">${g.inputs.map(i =>
    `<label>${g.inputs.length > 1 || i.label !== g.title ? `<span>${i.label}</span>` : ''}<span class="rx-vgrp-i">${control(i)}${i.unit ? `<i>${i.unit}</i>` : ''}</span></label>`).join('')}</div>${g.note ? `<p class="rx-foot">${g.note}</p>` : ''}</fieldset>`).join('');
}
function valuationReferenceHTML(rows) {
  return `<details class="rx-how"><summary>Figures behind these inputs</summary>${rows.map(r => (r.sec ? `<div class="rx-drawer-sec">${r.sec}</div>`
    : `<div class="rx-drawer-row"><span class="rx-dl">${r.label}${r.note ? `<small>${r.note}</small>` : ''}</span><span class="rx-dv" data-vd-out="${r.out}"></span></div>`)).join('')}</details>`;
}
// "Base target 4,563 → 4,772 (+209)": before and now = the two base targets; from: what `before` is at
function valuationTargetMoveHTML(before, now, from) {
  if (!valuationNum(now)) return '<span>Base target</span><span>—</span>';
  const d = valuationNum(before) ? Math.round(now) - Math.round(before) : 0;
  return `<span>Base target</span><span>${d ? `<small title="${from}">${fmtNum(before, 0)} → </small>` : ''}<strong>${rxRupee(now)}</strong>${d ? ` <small>(${d > 0 ? '+' : '−'}${fmtNum(Math.abs(d), 0)})</small>` : ''}</span>`;
}

// Text of a read-only cell for one exchange (d: valuationExchange's result with its context
// fitted from the data-from date, v: its inputs, m: its model)
function valuationInputsCell(key, d, v, m) {
  const c = d.c;
  const dash = '—';
  switch (key) {
    case 'gA': return fmtPct(Math.pow(1 + v.g / 100, 4) - 1);
    case 'wSum': {
      const s = v.w0 + v.w1 + v.w2;
      return Math.abs(s - 100) < 1e-9 ? valuationPct(s) : `<span class="rx-dn" title="The weights do not add to 100 %: the average divides by the weights of the methods with a value">${valuationPct(s)} ✕</span>`;
    }
    case 'oi': return fmtNum(v.oi, 0);
    case 'margin': return valuationPct(v.margin);
    case 'days': return fmtNum(v.days, 0);
    case 'shares': return fmtNum(SHARES_OUTSTANDING_CR[d.ex].value, 2);
    case 'd1': return valuationPct(v.d1);
  }
  if (!c) return dash;
  switch (key) {
    case 'adr45': return fmtNum(c.adr45, 2);
    case 'adr45up': return `${fmtNum(m.dma.adr, 2)} <span class="rx-vi-sub">${rxSignedPct(m.dma.lift - 1, 1)}</span>`;
    case 'feeTo': return c.fwd && c.fwd.changeFrom ? rxSignedPct(c.fwd.estFactor - 1, 2) : dash;
    case 'qAdr': return `${fmtNum(c.qAdr, 2)} <span class="rx-vi-sub">${c.qN} sessions</span>`;
    case 'adrFY': return fmtNum(m.path.adr, 2);
    case 'adrFYEst': return v.adr == null ? '<span class="rx-vi-sub">no estimate</span>' : fmtNum(m.pathEst.adr, 2);
    case 'adrNote': return v.adr == null ? `No estimate; the 45 DMA is ${fmtNum(c.adr45, 2)}` : `${v.adrQ ? `Set for ${valuationFYQuarterShort(v.adrQ)}` : 'No quarter recorded'}: ${fmtNum(v.adr, 2)} against a 45 DMA of ${fmtNum(c.adr45, 2)} (${rxSignedPct(v.adr / c.adr45 - 1, 1)})`;
    case 'first': {
      const w = c.win, note = valuationWindowNote(w);
      if (!w.firstPoint) return note ? `${dash} <span class="rx-vi-sub" title="${escHtml(note)}">date not applied</span>` : dash;
      return `${rxDate(w.firstPoint)}${note ? ` <span class="rx-vi-sub" title="${escHtml(note)}">${w.modelledOut ? `${fmtNum(w.modelledOut, 0)} modelled out` : 'date not applied'}</span>` : ''}`;
    }
    case 'n': return c.win.n ? fmtNum(c.win.n, 0) : dash;
    case 'a': return c.fit ? fmtNum(c.fit.intercept, 1) : `<span class="rx-vi-sub" title="${escHtml(c.fitWhy)}">no fit</span>`;
    case 'b': return c.fit ? fmtNum(c.fit.slope, 2) : dash;
    case 'r2': return c.fit ? fmtNum(c.fit.r2, 2) : dash;
    case 'se': return c.fit ? fmtNum(c.fit.se, 0) : dash;
    case 'ab': return c.fit && valuationNum(c.fit.abMean) && valuationNum(c.fit.abSd) ? `${fmtNum(c.fit.abMean, 3)} ∓ ${fmtNum(c.fit.abSd, 3)}` : dash;
    case 'pub': return c.win.pubStart && c.win.pubN ? `from ${rxDate(c.win.pubStart)} <span class="rx-vi-sub">${fmtNum(c.win.pubN, 0)} sessions</span>` : dash;
    case 'rMean': return c.ratio ? fmtNum(c.ratio.mean, 1) : dash;
    case 'rSd': return c.ratio ? fmtNum(c.ratio.sd, 1) : dash;
    case 'cmp': return c.cmp != null ? `${fmtNum(c.cmp, 2)} <span class="rx-vi-sub">${valuationCmpWhen(c)}</span>` : dash;
  }
  return dash;
}

// Value shown in an input: the ADR estimate to 2 decimals, blank when it is the 45 DMA;
// the data-from date as YYYY-MM-DD, blank for all data
function valuationInputShown(v, key) {
  const x = v[key];
  return x == null ? '' : key === 'adr' ? String(Math.round(x * 100) / 100) : String(x);
}

// The strip above the Valuation Model: each exchange's base-case target from its
// ADR-estimate table (list: valuationExchange results, in VALUATION_EXCHANGES order)
function valuationTargetTiles(list, defaults, overrides, shownEx) {
  return valuationStripHTML(list.map(d => {
    const tile = { name: SHARE_EXCHANGE_NAMES[d.ex], on: d.ex === shownEx, value: '—' };
    if (!d.c) return { ...tile, sub: escHtml(d.error || 'loading…') };
    const { v } = valuationInputsFor(defaults, overrides, d.ex, d.c.lastDate);
    const c = valuationFitted(d.c, v.from);
    const m = c ? valuationModel(c, v, SHARES_OUTSTANDING_CR[d.ex].value) : null;
    const avg = m && m.est.avg;
    if (!avg) return { ...tile, sub: 'no method has a value' };
    return { ...tile, value: rxRupee(avg[1]), up: d.c.cmp ? valuationUpHTML(avg[1], d.c.cmp) : '',
      sub: `${d.c.cmp ? `CMP ${fmtNum(d.c.cmp, 0)}` : 'no CMP yet'}${m.estIsDma ? ', at the 45 DMA' : ''}` };
  }));
}

// Opens the drawer on one exchange's inputs. ctx: { ex, defaults, data (its
// valuationExchange result), onChange (re-renders the Valuation Model), dock (where the panel
// sits on a wide screen), onOpenClose }
function openValuationDrawer(ctx) {
  const { ex, data, onChange, dock, onOpenClose } = ctx;
  let { defaults } = ctx;   // the save panel moves it onto a colleague's save (rebase)
  const name = SHARE_EXCHANGE_NAMES[ex];
  const latest = () => data.c && data.c.lastDate;
  const anyC = data.c;
  const qLabel = anyC ? `Q${anyC.start.q} ${valuationFYShort(anyC.start.fy)}` : 'This quarter';
  const fy = anyC ? anyC.start.fy + 1 : defaults.fy;
  const outs = ['adrNote', 'gA', 'wSum', ...valuationReferenceRows(qLabel, fy, defaults.ex[ex].band, ex).filter(r => r.out).map(r => r.out)];
  let overrides = readValuationOverrides();
  const control = i => i.type === 'date'
    ? `<input class="rx-in rx-date-in" type="date"${anyC ? `${anyC.dataFirst ? ` min="${anyC.dataFirst}"` : ''} max="${anyC.lastDate}"` : ''} data-vd="${i.key}" aria-label="${escHtml(i.label)}">`
    : `<input class="rx-in rx-num-in" type="number" step="${i.step}" inputmode="decimal" data-vd="${i.key}" aria-label="${escHtml(VALUATION_INPUT_LABELS[i.key])}">`;

  const el = openRxDrawer({
    title: `${name} inputs`, dock,
    body: `${valuationGroupsHTML(valuationInputGroups(qLabel, fy, ex), control)}
      ${valuationReferenceHTML(valuationReferenceRows(qLabel, fy, defaults.ex[ex].band, ex))}
      <div class="rx-vmove" data-vd-move aria-live="polite"></div>
      <div class="rx-save" data-vd-save></div>
      <p class="rx-drawer-note">Only you see edits until you save them for everyone.</p>`,
    onClose: () => { VALUATION_DRAWER = null; if (onOpenClose) onOpenClose(); applyValuationLater(); },
  });
  if (onOpenClose) onOpenClose();
  const q = sel => el.querySelector(sel);
  const panel = valuationSavePanel(q('[data-vd-save]'), {
    ex, defaults,
    rebase: d => { defaults = d; el.querySelectorAll('input[data-vd]').forEach(showInUse); update(); if (onChange) onChange(d); },
    inputs: d => valuationInputsFor(d, overrides, ex, latest()),
    lock: on => el.querySelectorAll('input[data-vd]').forEach(i => { i.disabled = on; }),
    discard: () => {
      overrides = { ...overrides };
      delete overrides[ex];
      save();
      el.querySelectorAll('input[data-vd]').forEach(showInUse);
    },
  });
  VALUATION_DRAWER = { ex, onNewer: panel.onNewer };
  delete VALUATION_NOTES[ex];   // read, or about to be out of date

  function update() {
    const { v, edited } = valuationInputsFor(defaults, overrides, ex, latest());
    const c = valuationFitted(data.c, v.from);
    const m = c ? valuationModel(c, v, SHARES_OUTSTANDING_CR[ex].value) : null;
    outs.forEach(k => {
      const n = q(`[data-vd-out="${k}"]`);
      if (n) n.innerHTML = valuationInputsCell(k, { ...data, c }, v, m);
    });
    // The base target now, and at the inputs saved for everyone
    const s0 = defaults.ex[ex], c0 = valuationFitted(data.c, s0.from), m0 = c0 ? valuationModel(c0, s0, SHARES_OUTSTANDING_CR[ex].value) : null;
    const base = x => (x && x.est.avg ? x.est.avg[1] : null);
    q('[data-vd-move]').innerHTML = valuationTargetMoveHTML(base(m0), base(m), 'at the inputs everyone sees');
    valuationEditable(ex).forEach(k => {
      const i = q(`input[data-vd="${k}"]`);
      if (!i) return;
      i.classList.toggle('is-edited', edited.includes(k));
      if (document.activeElement !== i) i.value = valuationInputShown(v, k);
      if (k === 'adr') i.placeholder = data.c ? fmtNum(data.c.adr45, 2) : '45 DMA';
    });
    panel.draw();
  }
  const save = () => { writeValuationOverrides(overrides); update(); if (onChange) onChange(); };
  const showInUse = i => { i.value = valuationInputShown(valuationInputsFor(defaults, overrides, ex, latest()).v, i.dataset.vd); };

  el.addEventListener('input', e => {
    const i = e.target.closest && e.target.closest('input[data-vd]');
    if (!i) return;
    const key = i.dataset.vd, text = i.value.trim();
    let value;
    if (key === 'from') {
      if (i.validity && i.validity.badInput) return;   // a date half typed: wait for the rest
      value = text === '' ? null : text;                 // blank: all data
    } else {
      if (text === '') return;   // cleared to retype, or not a number yet: decided when the field is left
      value = parseFloat(text);
    }
    if (!valuationInputOk(key, value, latest())) return;
    overrides = setValuationOverride(overrides, defaults, ex, key, value, anyC && anyC.qLabel);
    save();
  });
  // Leaving a field shows the value in use (an unusable entry reverts); an ADR box left
  // empty means the 45 DMA. A date input also fires change after each keystroke while it
  // is edited (Chromium), so a half-typed date is left alone until focus leaves.
  el.addEventListener('change', e => {
    const i = e.target.closest && e.target.closest('input[data-vd]');
    if (!i || i.type === 'date') return;
    if (i.dataset.vd === 'adr' && i.value.trim() === '' && !(i.validity && i.validity.badInput)) {
      overrides = setValuationOverride(overrides, defaults, ex, 'adr', null);
      save();
    }
    showInUse(i);
  });
  el.addEventListener('focusout', e => {
    const i = e.target.closest && e.target.closest('input[data-vd]');
    if (i && i.type === 'date') showInUse(i);
  });
  update();
}
