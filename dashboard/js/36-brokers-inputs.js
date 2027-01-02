// dashboard/js/36-brokers-inputs.js — Brokers' inputs saved for everyone: the Valuation Model's and the PAT Predictor's, one set per broker (Angel One, Groww), over the defaults the engine publishes.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// BROKERS' INPUTS SAVED FOR EVERYONE
// ========================
// As the exchanges' (js/18-valuation-save.js: the same table, PIN, save panel and look for newer
// saves), in three layers, the later on top:
//   1. the defaults of the engine's run (brkPublished): its weights, ADR, growth, P/E, discounts
//   2. the inputs saved for everyone, one row per broker id, with what differs from 1
//   3. this browser's own edits (BRK_VAL_STORAGE_KEY), until saved with the PIN or discarded
// One set covers both tabs, because the PAT Predictor's target is the Valuation Model's ADR method:
// a save from either tab saves every edit of that broker, and its panel lists them all.

// As VALUATION_BASE_KEY: the save each broker's edits sit on
const BRK_INPUTS_BASE_KEY = 'brk_valuation_inputs_base_v1';
// Saved three together
const BRK_INPUT_SETS = [['w0', 'w1', 'w2'], ['pe0', 'pe1', 'pe2']];
const BRK_STALE_MS = 5000;
const BRK_INPUT_BROKERS = BRK_VIEWS.filter(v => v.pat).map(v => ({ id: v.broker, label: v.label }));
let BRK_PAT_Y3 = 'FY29';   // the PAT model's last year, from the run (brkPatState), for the labels

function brkInputLabel(k) {
  return { g: 'Broking growth a quarter', gm: 'MTF growth a quarter', g29: `${BRK_PAT_Y3} broking growth a quarter`, gm29: `${BRK_PAT_Y3} MTF growth a quarter`,
    pe0: 'P/E bear', pe1: 'P/E base', pe2: 'P/E bull', disc: 'Discount, next FY to this FY', today: 'Discount to today' }[k] || BRK_VAL_INPUT_LABELS[k];
}

function brkInputText(k, v) {
  if (v[k] === undefined) return '—';
  if (k === 'regBase' || k === 'ratBase') return brkValSdBase(v[k]);
  if (k === 'regBand' || k === 'ratBand') return brkValSdBand(v[k]);
  return valuationInputText(k, v);
}

// One broker's saved row: { inputs, updated_at, updated_by, bad: the saved keys the page cannot use,
// use: the rest, with the estimate's quarter }. An estimate without its quarter cannot be used.
function brkSavedRow(id, shared) {
  const s = (shared && shared.saved && shared.saved[id]) || {}, inputs = s.inputs || {}, use = {};
  const bad = BRK_INPUTS.filter(k => k in inputs && (!brkValInputOk(k, inputs[k]) || (k === 'adr' && inputs.adr !== null && !parseFYQuarter(inputs.adrQ))));
  BRK_INPUTS.forEach(k => { if (k in inputs && !bad.includes(k)) use[k] = inputs[k]; });
  if (use.adr != null) use.adrQ = inputs.adrQ;
  return { inputs, updated_at: s.updated_at || null, updated_by: s.updated_by || null, bad, use };
}

// The save panel's defaults for one broker (the shape of valuationWithShared's answer).
// file: { ex: { [id]: the run's defaults } }
function brkSharedDefaults(id, file, shared) {
  const failed = !shared || !!shared.error, row = brkSavedRow(id, failed ? null : shared);
  return { file, ex: { [id]: brkOverPublished(file.ex[id], row.use) }, saved: { [id]: row }, can_save: !failed && shared.can_save === true,
    sharedError: failed ? (shared && shared.error) || 'not loaded' : null, sharedOff: !!(shared && shared.off) };
}

// What a save stores: what is saved now with these edits over it, less the edits back to the run's
// defaults (so those follow the engine again). A saved value nobody edited here stays even when it
// equals the run's: the next run's can differ, and this page may not have seen it. The three weights
// go together or not at all, as do the P/Es: the server checks each set whole, and a later change of
// the engine's cannot break it up.
function brkInputsToSave(row, v, edited, published) {
  const out = {};
  BRK_INPUTS.forEach(k => {
    const from = edited.includes(k) ? v : k in row.use ? row.use : null;
    if (!from) return;
    out[k] = from[k];
    if (k === 'adr' && from.adr !== null) out.adrQ = from.adrQ;
  });
  const sets = BRK_INPUT_SETS;
  sets.forEach(set => {
    if (!set.some(k => k in out)) return;
    set.forEach(k => { if (!(k in out)) out[k] = v[k]; });
    if (set.some(k => edited.includes(k)) && set.every(k => brkSameAt(k, out, published))) set.forEach(k => delete out[k]);
  });
  BRK_INPUTS.filter(k => !sets.flat().includes(k) && k in out && edited.includes(k) && brkSameAt(k, out, published)).forEach(k => { delete out[k]; if (k === 'adr') delete out.adrQ; });
  return out;
}

// This browser's edits that the run has no default for (not in v), though its figures loaded: the PAT
// model cannot be used, or does not project FY29. A save leaves them out and keeps them for later.
function brkHeldEdits(id, v, valLoaded, patLoaded) {
  return Object.keys(brkValReadOverrides()[id] || {}).filter(k => BRK_INPUTS.includes(k) && !(k in v) && (BRK_PAT_INPUTS.includes(k) ? patLoaded : valLoaded));
}

// Why these inputs cannot be saved, or null. An edit whose default did not load is neither in v nor
// held: saving would drop it unseen
function brkSaveBlock(id, v, edited, held = []) {
  const lost = Object.keys(brkValReadOverrides()[id] || {}).filter(k => BRK_INPUTS.includes(k) && !(k in v) && !held.includes(k));
  if (lost.length) return `your ${lost.map(brkInputLabel).join(', ')} could not be checked, as the other tab’s figures did not load; reload the page first`;
  return valuationSaveBlock('pe0' in v ? v : { ...v, pe0: 1, pe1: 1, pe2: 1 }, edited);
}

// Why a save from this page would go by an older run's defaults, or null: a later run changes the
// default of an input being saved (or of its set of three, saved together). published: the defaults
// this page has; runs: { valuation, pat }, the runs they are from, or null. A check that gets no
// answer in time lets the save go on.
async function brkStaleDefaults(id, mode, published, edited, runs) {
  const again = (view, run) => (run ? Promise.race([brkFetch(view, mode, id), new Promise(r => setTimeout(r, BRK_STALE_MS, null))]).catch(() => null)
    .then(a => (a && a.run && a.run.run_id !== run.run_id && !(Date.parse(a.run.started_at) < Date.parse(run.started_at)) ? a : null)) : null);
  const [val, pat] = await Promise.all([again('valuation', runs.valuation), again('pat', runs.pat)]);
  if (!val && !pat) return null;
  const now = brkPublished(val && brkValIndex(val.rows || []), val ? val.run.as_of_date : '', pat && brkPatState(pat));
  const keys = [...new Set(edited.flatMap(k => BRK_INPUT_SETS.find(s => s.includes(k)) || [k]))].filter(k => k in now && k in published && !brkSameAt(k, now, published));
  return keys.length ? `The engine has published a newer run with a different ${keys.map(brkInputLabel).join(', ')}. Reload the page, check your edits (they are kept) and save again` : null;
}

BRK_INPUT_BROKERS.forEach(({ id, label }) => {
  VALUATION_KINDS[id] = {
    name: () => label, defaults: 'the engine’s published defaults', default1: 'the engine’s published default', short: 'published',
    keys: () => BRK_INPUTS, label: brkInputLabel, text: brkInputText, same: brkSameAt,
    over: (file, shared) => brkSharedDefaults(id, file, shared),
    send: brkInputsToSave, block: (v, edited, held) => brkSaveBlock(id, v, edited, held),
    read: () => brkValReadOverrides(), write: o => brkValWriteOverrides(o),
  };
});

// ── Loading ──

// The saved inputs, read once for the page; edits made before a broker's latest save are dropped, and its tab says so
async function brkLoadShared() {
  const shared = await loadValuationShared();
  if (shared.error) return shared;
  const edits = brkValReadOverrides(), base = readValuationBase(BRK_INPUTS_BASE_KEY), { keep, dropped } = valuationSplitEdits(edits, base, shared);
  const unknown = Object.keys(keep).filter(id => base[id] === 'unknown');   // they sit on this save from now on
  if (unknown.length) setValuationBase({ ...base, ...Object.fromEntries(unknown.map(id => [id, valuationSavedAt(shared, id)])) }, BRK_INPUTS_BASE_KEY);
  if (!dropped.length) return shared;
  dropped.forEach(id => {
    const row = brkSavedRow(id, shared), keys = BRK_INPUTS.filter(k => k in edits[id] && !(k in row.use && brkSameAt(k, edits[id], row.use)));
    if (keys.length) VALUATION_NOTES[id] = { kind: 'dropped', by: row.updated_by, at: row.updated_at, keys };
  });
  brkValWriteOverrides(keep);
  return shared;
}

// Whether a broker's Valuation Model needs its PAT model: a PAT input is saved for everyone, or edited here
function brkNeedsPat(id, shared) {
  const use = brkSavedRow(id, shared).use, mine = brkValReadOverrides()[id] || {};
  return BRK_PAT_INPUTS.some(k => k in use || k in mine);
}

// The saves a broker tab was drawn with: it is redrawn only when one of them has changed
const brkSharedSig = ids => JSON.stringify([VALUATION_SHARED && VALUATION_SHARED.error, VALUATION_SHARED && VALUATION_SHARED.can_save, ...ids.map(id => valuationSavedAt(VALUATION_SHARED, id))]);
const BRK_DRAWN = {};   // { val, pat }: that signature, and the broker

const brkDrawnSig = tab => `${BRK_BROKER.id} ${brkSharedSig(tab === 'pat' ? [BRK_BROKER.id] : BRK_INPUT_BROKERS.map(b => b.id))}`;

// The broker tab on show again, after a save (mine or a colleague's) or a discard
async function brkInputsRebuild() {
  const tab = brkActiveTab();
  if (!['val', 'pat'].includes(tab) || BRK_DRAWN[tab] === brkDrawnSig(tab)) return;
  await (tab === 'val' ? buildBrokersValuation() : buildBrokersPat());
}

// ── The PAT Predictor's edits under way, and a newer save ──

// The PAT Predictor as last drawn: { id, root, edits() → whether there are unsaved ones, onNewer() }. Its inputs are
// on the tab, not in a drawer, so a newer save of that broker waits while there are edits on show
let BRK_PAT_TAB = null;
function brkPatHolds(shared) {
  const t = BRK_PAT_TAB;
  return !!t && !!shared && !shared.error && !!VALUATION_SHARED && !VALUATION_SHARED.error && t.root.isConnected && modeOf(currentExchange) === 'brokers'
    && BRK_BROKER.id === t.id && brkActiveTab() === 'pat' && t.edits() && valuationSavedAt(shared, t.id) !== valuationSavedAt(VALUATION_SHARED, t.id);
}

// The tab's note on that save, with the drawer's two ways out; '' when none is waiting
function brkPatHeldNote(id) {
  if (!VALUATION_LATER || !brkPatHolds(VALUATION_LATER)) return '';
  const r = VALUATION_LATER.saved[id], who = valuationWho(r.updated_by);
  return rxAlert(`<strong>${who} saved new ${valuationKind(id).name(id)} inputs</strong> (${valuationWhen(r.updated_at)}). They replace your edits when you leave this tab, unless you save yours over them.
    <span class="rx-save-btns"><button type="button" class="rx-btn" data-held-theirs>Use theirs</button> <button type="button" class="rx-btn" data-held-mine>Compare and save mine</button></span>`, 'info');
}

// ── The PAT Predictor's save: the same panel, in the side drawer ──

// ctx: { id, pst (brkPatState), run (the PAT model's), onChange } ; the Valuation Model's rows are read for that tab's edits and defaults
async function openBrkPatSave(ctx) {
  const { id, pst, run, onChange, live } = ctx, name = valuationKind(id).name(id), mode = BRK.mode;
  delete BRK_VAL_OTHERS[`${mode}|${id}`];   // the latest run's, not one read earlier in this page's life
  const val = await brkValOther(id, mode).catch(() => null);
  if (!live()) return;
  const X = val && Object.keys(val.X.sum).length ? val.X : null, asOf = val && val.run ? val.run.as_of_date : '';
  const file = { ex: { [id]: brkPublished(X, asOf, pst) } };
  const inputs = d => {
    const c = X && brkValContext(X, asOf, brkValReadOverrides(), id, pst, d.saved[id].use);
    const u = c && c.v ? c : brkValInputsFor(d.ex[id], brkValReadOverrides(), id);
    return { v: u.v, edited: u.edited, held: [...(u.held || []), ...brkHeldEdits(id, u.v, !!val, true)] };
  };
  const el = openRxDrawer({
    title: `${escHtml(name)} inputs`,
    body: `<div class="rx-save" data-vd-save></div>
      <p class="rx-drawer-note">${escHtml(name)}’s Valuation Model and PAT Predictor share one set of inputs, saved together. Only you see edits until you save them for everyone.</p>`,
    onClose: () => { VALUATION_DRAWER = null; applyValuationLater(); },
  });
  const panel = valuationSavePanel(el.querySelector('[data-vd-save]'), {
    ex: id, defaults: brkSharedDefaults(id, file, VALUATION_SHARED), inputs, lock: () => {},
    stale: edited => brkStaleDefaults(id, mode, file.ex[id], edited, { valuation: val && val.run, pat: run }),
    rebase: d => onChange(d.saved[id].use),
    discard: () => {
      const o = brkValReadOverrides();
      delete o[id];
      brkValWriteOverrides(o);
      closeRxDrawer();
      onChange();
    },
  });
  VALUATION_DRAWER = { ex: id, onNewer: panel.onNewer };
  delete VALUATION_NOTES[id];
  const later = VALUATION_LATER;   // a save held back while there were edits on the tab: straight to the choice
  if (later && valuationSavedAt(later, id) !== valuationSavedAt(VALUATION_SHARED, id)) panel.meet(later.saved[id]);
  else panel.draw('confirm');
}
