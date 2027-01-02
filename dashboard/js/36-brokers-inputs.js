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

// What a save stores: what is saved now with these edits over it, less what equals the run's defaults
// (so that keeps following the engine). The three weights go together or not at all, as do the P/Es:
// the server checks each set whole, and a later change of the engine's cannot break it up.
function brkInputsToSave(row, v, edited, published) {
  const out = {};
  BRK_INPUTS.forEach(k => {
    const from = edited.includes(k) ? v : k in row.use ? row.use : null;
    if (!from) return;
    out[k] = from[k];
    if (k === 'adr' && from.adr !== null) out.adrQ = from.adrQ;
  });
  const sets = [['w0', 'w1', 'w2'], ['pe0', 'pe1', 'pe2']];
  sets.forEach(set => {
    if (!set.some(k => k in out)) return;
    set.forEach(k => { if (!(k in out)) out[k] = v[k]; });
    if (set.every(k => brkSameAt(k, out, published))) set.forEach(k => delete out[k]);
  });
  BRK_INPUTS.filter(k => !sets.flat().includes(k) && k in out && brkSameAt(k, out, published)).forEach(k => { delete out[k]; if (k === 'adr') delete out.adrQ; });
  return out;
}

// Why these inputs cannot be saved, or null. An edit whose default did not load is not in v: saving
// would drop it unseen
function brkSaveBlock(id, v, edited) {
  const lost = Object.keys(brkValReadOverrides()[id] || {}).filter(k => BRK_INPUTS.includes(k) && !(k in v));
  if (lost.length) return `your ${lost.map(brkInputLabel).join(', ')} could not be checked, as the other tab’s figures did not load; reload the page first`;
  return valuationSaveBlock('pe0' in v ? v : { ...v, pe0: 1, pe1: 1, pe2: 1 }, edited);
}

BRK_INPUT_BROKERS.forEach(({ id, label }) => {
  VALUATION_KINDS[id] = {
    name: () => label, defaults: 'the engine’s published defaults', default1: 'the engine’s published default', short: 'published',
    keys: () => BRK_INPUTS, label: brkInputLabel, text: brkInputText, same: brkSameAt,
    over: (file, shared) => brkSharedDefaults(id, file, shared),
    send: brkInputsToSave, block: (v, edited) => brkSaveBlock(id, v, edited),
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

// ── The PAT Predictor's save: the same panel, in the side drawer ──

// ctx: { id, pst (brkPatState), onChange } ; the Valuation Model's rows are read for that tab's edits and defaults
async function openBrkPatSave(ctx) {
  const { id, pst, onChange, live } = ctx, name = valuationKind(id).name(id);
  const val = await brkValOther(id, BRK.mode).catch(() => null);
  if (!live()) return;
  const X = val && Object.keys(val.X.sum).length ? val.X : null, asOf = val && val.run ? val.run.as_of_date : '';
  const file = { ex: { [id]: brkPublished(X, asOf, pst) } };
  const inputs = d => {
    const c = X && brkValContext(X, asOf, brkValReadOverrides(), id, pst, d.saved[id].use);
    return c && c.v ? { v: c.v, edited: c.edited } : brkValInputsFor(d.ex[id], brkValReadOverrides(), id);
  };
  const el = openRxDrawer({
    title: `${escHtml(name)} inputs`,
    body: `<div class="rx-save" data-vd-save></div>
      <p class="rx-drawer-note">${escHtml(name)}’s Valuation Model and PAT Predictor share one set of inputs, saved together. Only you see edits until you save them for everyone.</p>`,
    onClose: () => { VALUATION_DRAWER = null; applyValuationLater(); },
  });
  const panel = valuationSavePanel(el.querySelector('[data-vd-save]'), {
    ex: id, defaults: brkSharedDefaults(id, file, VALUATION_SHARED), inputs, lock: () => {},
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
  panel.draw('confirm');
}
