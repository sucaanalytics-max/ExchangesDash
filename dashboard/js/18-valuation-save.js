// dashboard/js/18-valuation-save.js — Valuation inputs saved for everyone: reads them from /api/valuation-inputs over the file's defaults, keeps open pages up to date, and draws the drawer's Save (PIN) section.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// ========================
// VALUATION INPUTS SAVED FOR EVERYONE
// ========================
// Three layers, the later on top:
//   1. dashboard/data/valuation_inputs.json, the file's defaults
//   2. the inputs saved for everyone (Supabase, through /api/valuation-inputs), per exchange
//   3. this browser's own edits (js/14-valuation.js, VALUATION_STORAGE_KEY): a what-if only
//      this person sees, until they save it with the PIN
// loadValuationDefaults (js/14-valuation.js) returns 1 + 2, so every tab that reads the
// inputs follows a save. Each edit in 3 remembers the save it was made on
// (VALUATION_BASE_KEY); once someone saves that exchange again, the older edit is dropped
// and the tab says so. If 2 cannot be read, the tabs say the file's defaults are showing.
// The brokers' inputs are saved the same way, over the engine's published defaults
// (js/36-brokers-inputs.js): what differs between the two is in VALUATION_KINDS.

const VALUATION_API = './api/valuation-inputs';
const VALUATION_BASE_KEY = 'valuation_inputs_base_v1';   // { bse: updated_at of the save the edits sit on, or null }
const VALUATION_READ_MS = 8 * 1000;
const VALUATION_SAVE_MS = 15 * 1000;       // the server's own limit is two 5 s database calls and a 1 s wait
const VALUATION_RECHECK_MS = 60 * 1000;    // at most one look a minute on focus or a tab click
const VALUATION_POLL_MS = 2 * 60 * 1000;   // while the page is on screen

let VALUATION_SHARED = null;       // the last answer: { saved: { bse: { inputs, updated_at, updated_by }, … }, can_save }, or { error, off }
let VALUATION_SHARED_AT = 0;
let VALUATION_SAVES = 0;           // saves made from this page: a look that began before one is out of date
let VALUATION_LATER = null;        // an answer that came while a drawer was open: applied when it closes
let VALUATION_CHECK = { fails: 0, error: null, okAt: 0 };   // how the last looks went; okAt: the last good one
let VALUATION_DRAWER = null;       // the open inputs drawer: { ex, onNewer }
const VALUATION_NOTES = {};        // { bse: { kind: 'saved' | 'dropped' | 'failed' | 'unknown', by, at, keys, error } }: what just happened, for the tab

// What saving and its notes need to know of the thing whose inputs they are: an exchange, or a
// broker (registered in VALUATION_KINDS by js/36-brokers-inputs.js, by broker id).
//   defaults / default1 / short: what the unsaved defaults are called; keys: its inputs in order;
//   over(file, shared) → valuationWithShared's answer; send: what a save stores; block: why not
//   (held, a broker's only: edits a save leaves out and keeps in this browser)
const VALUATION_KINDS = {};
const VALUATION_EXCHANGE_KIND = {
  name: ex => SHARE_EXCHANGE_NAMES[ex] || ex,
  defaults: 'the file’s defaults', default1: 'its file default', short: 'file',
  keys: () => VALUATION_EDITABLE, label: k => VALUATION_INPUT_LABELS[k], text: (k, v) => valuationInputText(k, v),
  same: (k, a, b) => valuationSameAt(k, a, b), over: (file, shared) => valuationWithShared(file, shared),
  send: (row, v, edited) => valuationSaveInputs(row, v, edited), block: (v, edited) => valuationSaveBlock(v, edited),
  read: () => readValuationOverrides(), write: o => writeValuationOverrides(o),
};
const valuationKind = id => VALUATION_KINDS[id] || VALUATION_EXCHANGE_KIND;

// ── Reading ──────────────────────────────────────────────────────────────────

async function fetchValuationShared() {
  const r = await readValuationShared();
  if (r.error) VALUATION_CHECK = { ...VALUATION_CHECK, fails: VALUATION_CHECK.fails + 1, error: r.error };
  else {
    VALUATION_CHECK = { fails: 0, error: null, okAt: Date.now() };
    Object.keys(VALUATION_NOTES).forEach(ex => { if (VALUATION_NOTES[ex].kind === 'unknown') delete VALUATION_NOTES[ex]; });   // this answer settles it
  }
  return r;
}

// The saved inputs: { saved, can_save }, or { error, off } (off: not set up on this deployment)
async function readValuationShared() {
  try {
    const { status, body } = await fetchWithTimeout(VALUATION_API, VALUATION_READ_MS, async res => ({ status: res.status, body: await res.json().catch(() => null) }));
    if (status === 200 && body && body.saved) return { saved: body.saved, can_save: body.can_save === true };
    if (status === 503 && body && body.configured === false) return { error: 'not set up', off: true };
    return { error: status === 401 ? 'you are signed out' : `HTTP ${status}` };
  } catch (e) {
    return { error: e && e.name === 'AbortError' ? 'no answer in time' : 'no connection' };
  }
}

// The last good answer, or a new one: one read shared by all who ask at once
let VALUATION_SHARED_LOADING = null;
async function loadValuationShared() {
  if (VALUATION_SHARED && !VALUATION_SHARED.error) return VALUATION_SHARED;
  if (!VALUATION_SHARED_LOADING) {
    VALUATION_SHARED_LOADING = fetchValuationShared().then(s => {
      if (!VALUATION_SHARED || VALUATION_SHARED.error) { VALUATION_SHARED = s; VALUATION_SHARED_AT = Date.now(); }
      return VALUATION_SHARED;
    }).finally(() => { VALUATION_SHARED_LOADING = null; });
  }
  return VALUATION_SHARED_LOADING;
}

// The file's defaults with the saved inputs on top, in the same shape, so everything that
// reads the defaults reads the saved values. Adds: file (the file's own, untouched), saved
// (per exchange: inputs, updated_at, updated_by, bad = saved keys the page cannot use),
// can_save, and sharedError / sharedOff when the saved inputs could not be read.
function valuationWithShared(file, shared) {
  const out = { ...file, file, ex: { ...file.ex }, saved: {}, can_save: false, sharedError: null, sharedOff: false };
  if (!shared || shared.error) return { ...out, sharedError: (shared && shared.error) || 'not loaded', sharedOff: !!(shared && shared.off) };
  out.can_save = shared.can_save;
  VALUATION_EXCHANGES.forEach(ex => {
    const s = shared.saved[ex] || {}, inputs = s.inputs || {}, v = { ...file.ex[ex] }, bad = [];
    valuationEditable(ex).forEach(k => {
      if (!(k in inputs)) return;
      if (valuationInputOk(k, inputs[k])) v[k] = inputs[k]; else bad.push(k);
    });
    // The estimate comes with the quarter it was saved for: it is priced at that quarter's fees,
    // so a number without one cannot be used
    if ('adr' in inputs && !bad.includes('adr')) {
      if (inputs.adr === null || parseFYQuarter(inputs.adrQ)) v.adrQ = inputs.adr === null ? null : inputs.adrQ;
      else { v.adr = file.ex[ex].adr; bad.push('adr'); }
    }
    out.ex[ex] = v;
    out.saved[ex] = { inputs, updated_at: s.updated_at || null, updated_by: s.updated_by || null, bad };
  });
  return out;
}

const valuationSavedAt = (shared, ex) => (shared && shared.saved && shared.saved[ex] && shared.saved[ex].updated_at) || null;

// ── This browser's edits and the save they sit on ────────────────────────────

// key: the brokers' edits keep their bases apart (js/36-brokers-inputs.js)
function readValuationBase(key = VALUATION_BASE_KEY) {
  try {
    const o = JSON.parse(localStorage.getItem(key) || 'null');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (e) { return {}; }
}

// The bases once the edits go from `before` to `after`: a new edit sits on the save now in
// use ('unknown' when it could not be read), an edit under way keeps its own, and a dropped
// edit has none
function valuationBaseAfter(base, before, after, shared) {
  const known = shared && (!shared.error || shared.off), out = {};
  Object.keys(after).forEach(ex => { out[ex] = before[ex] ? base[ex] ?? null : known ? valuationSavedAt(shared, ex) : 'unknown'; });
  return out;
}

function setValuationBase(base, key = VALUATION_BASE_KEY) {
  try { localStorage.setItem(key, JSON.stringify(base)); } catch (e) { /* storage blocked: nor are the edits kept */ }
}
const writeValuationBase = (before, after) => setValuationBase(valuationBaseAfter(readValuationBase(), before, after, VALUATION_SHARED));

// Edits made before the save now in use: { keep: the rest, dropped: [exchange, …] }. An
// exchange nobody has saved drops nothing, nor does an edit made while the saved inputs could
// not be read ('unknown'), or on a later save than this one (another tab has read it).
function valuationSplitEdits(overrides, base, shared) {
  const keep = {}, dropped = [];
  Object.keys(overrides).forEach(ex => {
    const at = valuationSavedAt(shared, ex);
    const b = base[ex] ?? null;
    if (at && b !== 'unknown' && !(b && Date.parse(at) <= Date.parse(b))) dropped.push(ex); else keep[ex] = overrides[ex];
  });
  return { keep, dropped };
}

// Drops the superseded edits, noting for the tab any that differed from what was saved
function dropSupersededEdits(defaults) {
  if (defaults.sharedError) return;
  const overrides = readValuationOverrides();
  const base = readValuationBase(), { keep, dropped } = valuationSplitEdits(overrides, base, defaults);
  const unknown = Object.keys(keep).filter(ex => base[ex] === 'unknown');   // they sit on this save from now on
  if (unknown.length) setValuationBase({ ...base, ...Object.fromEntries(unknown.map(ex => [ex, valuationSavedAt(defaults, ex)])) });
  if (!dropped.length) return;
  dropped.forEach(ex => {
    if (!defaults.saved[ex]) return;
    const keys = valuationInputsFor(defaults, overrides, ex).edited;
    if (keys.length) VALUATION_NOTES[ex] = { kind: 'dropped', by: defaults.saved[ex].updated_by, at: defaults.saved[ex].updated_at, keys };
  });
  writeValuationOverrides(keep);
}

// ── Keeping an open page up to date ──────────────────────────────────────────

const valuationSharedSig = s => JSON.stringify(!s || s.error ? [s && s.error] : [s.can_save, ...Object.keys(s.saved).sort().map(ex => valuationSavedAt(s, ex))]);

// Puts a fresh answer in use and redraws the tabs that read it. A failed look at a page that
// already holds saved inputs keeps them, the last ones known (valuationCheckNote says so).
// Everything it needs is in memory by now, so the tabs are redrawn before any click can land.
async function applyValuationShared(shared) {
  if (shared.error && VALUATION_SHARED && !VALUATION_SHARED.error) return false;
  if (valuationSharedSig(shared) === valuationSharedSig(VALUATION_SHARED)) return false;
  VALUATION_SHARED = shared;
  VALUATION_DEFAULTS_CACHE = null;
  await loadValuationDefaults();
  await rebuildValuationTabs();
  return true;
}

// Said on the tabs once looks for newer inputs keep failing: at once when signed out, else from
// the second failure in a row (one is often just a laptop waking up). '' when all is well.
function valuationCheckNote() {
  const c = VALUATION_CHECK;
  if (!VALUATION_SHARED || VALUATION_SHARED.error || !c.error || (c.fails < 2 && c.error !== 'you are signed out')) return '';
  return `<strong>Cannot check for newer saved inputs</strong> (${escHtml(c.error)}): these are the ones saved as of ${valuationWhen(c.okAt)}. ${c.error === 'you are signed out' ? 'Reload the page to sign in again.' : 'It keeps trying.'}`;
}

// What a tab says about the looks and about a save that failed after its drawer was closed. No
// input changes with these, so they have an element of their own on each tab, rewritten in place
function valuationCheckHTML(ex) {
  const n = VALUATION_NOTES[ex], name = valuationKind(ex).name(ex), look = valuationCheckNote();
  return (look ? rxAlert(look) : '')
    + (n && n.kind === 'failed' ? rxAlert(`<strong>${name}’s inputs were not saved for everyone:</strong> ${escHtml(n.error)}`) : '')
    + (n && n.kind === 'unknown' ? rxAlert(`<strong>No answer to the save of ${name}’s inputs</strong>, so it may or may not have saved. Checking.`) : '');
}
function showValuationChecks() {
  document.querySelectorAll('[data-val-check]').forEach(el => { el.innerHTML = valuationCheckHTML(el.dataset.valCheck); });
}

// Looks for a newer save. With a drawer open the numbers under it are left alone: the inputs
// drawer says a newer save is there, and it is applied once the drawer closes. The brokers' PAT
// Predictor has its inputs on the tab, so edits under way there hold it in the same way (brkPatHolds).
async function refreshValuationShared() {
  if (document.hidden || !VALUATION_SHARED || Date.now() - VALUATION_SHARED_AT < VALUATION_RECHECK_MS) return;
  VALUATION_SHARED_AT = Date.now();
  const saves = VALUATION_SAVES;
  const shared = await fetchValuationShared();
  showValuationChecks();
  if (saves !== VALUATION_SAVES) return;
  if (!rxDrawerOpen() && !brkPatHolds(shared)) {
    if (!shared.error) VALUATION_LATER = null;
    await applyValuationShared(shared);
    return;
  }
  if (shared.error) return;
  VALUATION_LATER = shared;
  if (!rxDrawerOpen()) { BRK_PAT_TAB.onNewer(); return; }
  const d = VALUATION_DRAWER;
  if (d && !VALUATION_SHARED.error && valuationSavedAt(shared, d.ex) !== valuationSavedAt(VALUATION_SHARED, d.ex)) d.onNewer(shared.saved[d.ex]);
}

function applyValuationLater() {
  const later = VALUATION_LATER;
  VALUATION_LATER = null;
  if (later) applyValuationShared(later);
}

// Redraws the tabs on show that read the valuation inputs (an exchange's or a broker's)
async function rebuildValuationTabs() {
  const ex = currentExchange;
  if (modeOf(ex) === 'brokers') { if (shownExchange === ex) await brkInputsRebuild(); return; }
  if (!VALUATION_EXCHANGES.includes(ex) || shownExchange !== ex) return;   // still loading, or a view without them
  buildShareAnalysis(ex);
  await Promise.all([buildValuation(ex), buildLogicTree(ex), ex === 'mcx' ? buildMcxCompetition() : null]);
  if (currentExchange !== ex) return;
  const nav = document.querySelector('.nav-item.active[data-tab]');
  if (nav && RX_TAB_REFRESH[nav.dataset.tab]) RX_TAB_REFRESH[nav.dataset.tab]();
}

function initValuationShared() {
  const look = () => { if (VALUATION_LATER && !rxDrawerOpen() && !brkPatHolds(VALUATION_LATER)) applyValuationLater(); else refreshValuationShared(); };
  document.addEventListener('visibilitychange', look);
  window.addEventListener('focus', look);
  document.addEventListener('click', e => { if (e.target.closest && e.target.closest('.nav-item[data-tab]')) look(); });
  setInterval(look, VALUATION_POLL_MS);
}

// ── Words ────────────────────────────────────────────────────────────────────

const valuationWho = by => (by ? escHtml(String(by).split('@')[0]) : 'someone');
function valuationWhen(iso) {
  const d = new Date(iso);
  if (!iso || isNaN(d)) return '';
  return `${d.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} IST`;
}

// An input's value in words; the estimate with the quarter it is for
function valuationInputText(k, v) {
  const x = v[k];
  if (k === 'adr') {
    return x == null ? 'blank (45 DMA only)' : `₹${fmtNum(x, 2)} Cr${v.adrQ ? ` for ${valuationFYQuarterShort(v.adrQ)}` : ''}`;
  }
  if (k === 'from') return x == null ? 'all data' : rxDate(x);
  if (k[0] === 'p') return `${fmtNum(x, Number.isInteger(x) ? 0 : 2)}×`;
  return valuationPct(x);
}

// What the tabs that use the inputs must say about them: the saved inputs could not be read
// (so these are the file's defaults), a saved value is unusable, or what just happened
function valuationSharedNotes(defaults, ex) {
  if (!defaults || defaults.error) return '';
  const kind = valuationKind(ex), name = kind.name(ex), notes = [];
  if (defaults.sharedOff) notes.push(rxAlert(`<strong>Saving for everyone is not set up on this site yet.</strong> These are ${kind.defaults} with your own edits; nobody else sees your edits.`, 'info'));
  else if (defaults.sharedError) notes.push(rxAlert(`<strong>The saved valuation inputs did not load</strong> (${escHtml(defaults.sharedError)}). These targets use ${kind.defaults}, <strong>not</strong> the inputs saved for everyone. Reload the page to try again.`));
  notes.push(`<div data-val-check="${ex}">${valuationCheckHTML(ex)}</div>`);
  const s = defaults.saved && defaults.saved[ex];
  if (s && s.bad.length) notes.push(rxAlert(`<strong>A saved input cannot be used</strong> (${s.bad.map(k => kind.label(k)).join(', ')}), so ${kind.default1} is showing. Save ${name}’s inputs again.`));
  const n = VALUATION_NOTES[ex];
  if (n && n.kind === 'saved' && s && Date.parse(s.updated_at) !== Date.parse(n.at)) notes.push(rxAlert(`<strong>${valuationWho(s.updated_by)} saved new ${name} inputs</strong> (${valuationWhen(s.updated_at)}) after yours of ${valuationWhen(n.at)}.`, 'info'));
  else if (n && (n.kind === 'saved' || n.kind === 'dropped')) notes.push(rxAlert(n.kind === 'saved'
    ? `<strong>${name}’s inputs are saved for everyone</strong> (${valuationWhen(n.at)}).`
    : `<strong>${valuationWho(n.by)} saved new ${name} inputs</strong> (${valuationWhen(n.at)}). Your own edits were made before that and have been dropped: ${n.keys.map(k => kind.label(k)).join(', ')}.`, 'info'));
  return notes.join('');
}

// ── Saving ───────────────────────────────────────────────────────────────────

// The inputs to save: what is saved now (row: { inputs, bad }), without anything unusable in it,
// with this browser's edits over it. An ADR estimate goes with the quarter it is for.
function valuationSaveInputs(row, v, edited) {
  const out = {};
  VALUATION_EDITABLE.forEach(k => {
    const from = edited.includes(k) ? v : k in row.inputs && !row.bad.includes(k) ? row.inputs : null;
    if (!from) return;
    out[k] = from[k];
    if (k === 'adr' && from.adr !== null) out.adrQ = from.adrQ;
  });
  return out;
}

// Why these inputs cannot be saved for everyone, or null
function valuationSaveBlock(v, edited) {
  if (edited.includes('adr') && v.adr !== null && !v.adrQ) return 'the quarter of your ADR estimate is not known; type the estimate again';
  if (Math.abs(v.w0 + v.w1 + v.w2 - 100) > 1e-9) return `the weights add to ${valuationPct(v.w0 + v.w1 + v.w2)}, not 100 %`;
  if (!(v.pe0 <= v.pe1 && v.pe1 <= v.pe2)) return 'the P/Es must run bear ≤ base ≤ bull';
  return null;
}

// { status, body }; status 0 when no answer came
async function postValuationSave(body) {
  try {
    return await fetchWithTimeout(VALUATION_API, VALUATION_SAVE_MS, async res => ({ status: res.status, body: (await res.json().catch(() => null)) || {} }),
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch (e) {
    return { status: 0, body: {} };
  }
}

// What a refused or lost save says. `unknown`: it may have reached the database all the same
function valuationSaveError(status, body) {
  if (status === 401) return { text: 'You are signed out. Reload the page and sign in: your edits are kept in this browser.' };
  if (status === 0 || (status >= 500 && status !== 503)) return { unknown: true, text: `${body.error || 'No answer from the server'}. It may or may not have saved: press Save again, which is safe.` };
  return { text: body.error || `Not saved (HTTP ${status}).` };
}

// Puts one exchange's row, as the server gave it, in use here; its edits in this browser go, but
// for the held ones, which the save left out: they sit on this save from now on
function useSavedRow(ex, row, held = []) {
  const s = VALUATION_LATER || VALUATION_SHARED;
  VALUATION_LATER = null;
  VALUATION_SAVES++;
  VALUATION_SHARED = { ...s, saved: { ...s.saved, [ex]: row } };
  VALUATION_DEFAULTS_CACHE = null;
  const kind = valuationKind(ex), o = kind.read(), mine = o[ex] || {};
  delete o[ex];
  kind.write(o);
  const kept = held.filter(k => k in mine);
  if (!kept.length) return;
  o[ex] = Object.fromEntries(kept.map(k => [k, mine[k]]));
  if ('adr' in o[ex] && mine.adrQ) o[ex].adrQ = mine.adrQ;
  kind.write(o);
}

// The drawer's last section. box: its element; ctx: { ex, defaults, inputs(defaults) → { v, edited,
// held } now, discard() → drops the edits, lock(on) → holds the inputs while a save is on its way,
// rebase(defaults) → moves the drawer and the tab behind it onto newer saved inputs, stale(edited) →
// why the defaults are out of date, or null (a broker's) }. Returns { draw } for the drawer to call
// after each edit, onNewer for a save seen meanwhile, and meet to open on a save already seen.
//   idle     → the edits, Save for everyone, Discard my edits, who saved last
//   confirm  → each change, old → new, and the PIN
//   conflict → someone saved meanwhile: the drawer moves onto theirs with my edits on top, so what
//              it shows is what a save would store; use theirs, or save mine over them
function valuationSavePanel(box, ctx) {
  const { ex } = ctx, kind = valuationKind(ex), name = kind.name(ex);
  let defaults = ctx.defaults, mode = 'idle', busy = false, error = '', newer = null;
  let conflict = null;   // { by, at, also: [[key, before, after], …] }: also = what they changed that I did not
  box.tabIndex = -1;     // takes focus while a save is on its way and every control is off
  const row = () => defaults.saved[ex];
  const toSave = edited => [...edited, ...(row() ? row().bad.filter(k => !edited.includes(k)) : [])];   // an unusable saved value is replaced too

  function lastSaved() {
    const s = row();
    if (!s || !s.updated_at) return `Nobody has saved ${name}’s inputs yet: these are ${kind.defaults}.`;
    const f = defaults.file.ex[ex], d = defaults.ex[ex];
    // (a broker's weights and P/Es are saved three together, so some can equal the default)
    const own = kind.keys().filter(k => k in s.inputs && !s.bad.includes(k) && !(k in f && kind.same(k, d, f)));
    return `Last saved by ${valuationWho(s.updated_by)}, ${valuationWhen(s.updated_at)}.`
      + (own.length ? ` Saved over ${kind.defaults}: ${own.map(k => `${kind.label(k)} ${kind.text(k, d)}${k in f ? ` (${kind.short} ${kind.text(k, f)})` : ''}`).join('; ')}.` : ` Same as ${kind.defaults}.`);
  }

  function changesTable(keys, v) {
    const d = defaults.ex[ex], bad = row().bad;
    return `<table class="rx-table rx-save-table"><thead><tr><th scope="col" class="rx-l">Input</th><th scope="col">${conflict ? `${valuationWho(conflict.by)}’s` : 'Saved now'}</th><th scope="col">${conflict ? 'Yours' : 'New'}</th></tr></thead><tbody>${
      keys.map(k => `<tr><td class="rx-l">${kind.label(k)}</td><td>${bad.includes(k) ? 'unusable' : kind.text(k, d)}</td><td><strong>${kind.text(k, v)}</strong></td></tr>`).join('')}</tbody></table>`;
  }

  function draw() {
    const { v, edited, held = [] } = ctx.inputs(defaults), keys = toSave(edited), off = busy ? ' disabled' : '';
    const why = defaults.sharedOff ? 'saving for everyone is not set up on this site yet'
      : defaults.sharedError ? 'the saved inputs did not load; reload the page first'
        : !defaults.can_save ? 'the save PIN is not set up yet' : kind.block(v, edited, held);
    if (mode === 'confirm' && (!keys.length || why)) mode = 'idle';
    const err = error ? `<div class="rx-save-err" role="alert">${escHtml(error)}</div>` : '';
    const pin = `<label class="rx-save-pin">PIN <input class="rx-in" type="password" inputmode="numeric" autocomplete="off" maxlength="100" data-save-pin data-1p-ignore data-lpignore="true"${off}></label>`;
    let html;
    if (conflict) {
      const who = valuationWho(conflict.by), can = edited.length && !why;
      html = `<p><strong>${who} saved ${name}’s inputs</strong> while you were editing (${valuationWhen(conflict.at)}). Nothing of yours was saved. This panel now shows theirs with your edits on top; closing it uses theirs.</p>
        ${edited.length ? changesTable(edited, v) : '<p>None of your edits differ from theirs now.</p>'}
        ${conflict.also.length ? `<p>${who} also changed, and it stays either way: ${conflict.also.map(([k, a, b]) => `${kind.label(k)} ${a} → ${b}`).join('; ')}.</p>` : ''}
        ${edited.length && why ? `<p class="rx-foot">Yours cannot be saved: ${escHtml(why)}.</p>` : ''}${can ? pin : ''}${err}
        <div class="rx-save-btns"><button type="button" class="rx-btn rx-btn--primary" data-save-theirs${off}>Use theirs</button>
          ${can ? `<button type="button" class="rx-btn" data-save-go${off}>${busy ? 'Saving…' : 'Save mine over theirs'}</button>` : ''}</div>`;
    } else if (mode === 'confirm') {
      html = `<p><strong>Save for everyone?</strong> ${name}’s targets change for every user, and their own unsaved ${name} edits are dropped.</p>
        ${changesTable(keys, v)}${pin}${err}
        <div class="rx-save-btns"><button type="button" class="rx-btn rx-btn--primary" data-save-go${off}>${busy ? 'Saving…' : 'Save for everyone'}</button>
          <button type="button" class="rx-btn" data-save-cancel${off}>Cancel</button></div>`;
    } else {
      html = `${edited.length ? `<div>${rxChip(`Not saved, only you see this: ${edited.map(k => kind.label(k)).join(', ')}`, 'edit')}</div>` : ''}${err}
        <div class="rx-save-btns"><button type="button" class="rx-btn rx-btn--primary" data-save-open${!keys.length || why ? ' disabled' : ''}>Save for everyone</button>
          ${edited.length || held.length ? '<button type="button" class="rx-btn" data-save-discard>Discard my edits</button>' : ''}</div>
        ${why ? `<p class="rx-foot">Cannot save: ${escHtml(why)}.</p>` : ''}`;
    }
    if (newer && !conflict) html = `${rxAlert(`<strong>${valuationWho(newer.updated_by)} saved new ${name} inputs</strong> (${valuationWhen(newer.updated_at)}). They replace your edits when you close this drawer, unless you save yours over them.`, 'info')}${html}`;
    if (held.length) html += `<p class="rx-foot">Switched off for now, so not part of a save: ${held.map(k => kind.label(k)).join(', ')}. ${conflict ? 'Saving yours keeps' : 'A save keeps'} ${held.length === 1 ? 'this edit' : 'these edits'} in your browser.</p>`;
    if (!defaults.sharedError) html += `<p class="rx-foot">${lastSaved()}</p>`;
    // A redraw replaces the control in use: focus stays in the drawer, or its Escape and Tab stop working
    const focused = box.contains(document.activeElement);
    box.innerHTML = html;
    if (focused) (box.querySelector('[data-save-pin]:enabled, button:enabled') || box).focus({ preventScroll: true });
  }

  const focusPin = () => { const p = box.querySelector('[data-save-pin]'); if (p) p.focus(); };
  const rebuild = () => rebuildValuationTabs().catch(e => console.error('valuation tabs:', e));

  // One row, saved by me or taken from a colleague, in use on the whole page. The drawer goes at
  // once (one opened again meanwhile too: it holds the inputs from before)
  function finish(saved, note, held) {
    useSavedRow(ex, saved, held);
    if (note) VALUATION_NOTES[ex] = note;
    if (box.isConnected || VALUATION_DRAWER) closeRxDrawer();
    rebuild();
  }

  async function go() {
    if (busy) return;
    const p = box.querySelector('[data-save-pin]'), pin = p ? p.value.trim() : '';
    if (!pin) { error = 'Enter the PIN'; draw(); focusPin(); return; }
    const { v, edited, held = [] } = ctx.inputs(defaults);
    busy = true; error = ''; draw(); ctx.lock(true);   // nothing typed now could be part of this save
    const stale = ctx.stale ? await ctx.stale(edited) : null;
    const { status, body } = stale ? { status: 412, body: { error: stale } }
      : await postValuationSave({ exchange: ex, inputs: kind.send(row(), v, edited, defaults.file.ex[ex]), base_updated_at: row().updated_at, pin });
    if (status === 200 && body.saved) { finish(body.saved, { kind: 'saved', at: body.saved.updated_at }, held); return; }
    busy = false; ctx.lock(false);
    if (status === 409 && body.current) { meet(body.current); return; }
    const err = valuationSaveError(status, body);
    if (box.isConnected) { error = err.text; draw(); focusPin(); return; }
    // Closed while saving: the tab says what came of it
    VALUATION_NOTES[ex] = err.unknown ? { kind: 'unknown' } : { kind: 'failed', error: err.text };
    showValuationChecks();
    if (err.unknown) { VALUATION_SHARED_AT = 0; refreshValuationShared(); }
  }

  // Someone saved since the drawer opened: onto theirs, my edits on top. Closing the drawer
  // without choosing takes theirs (VALUATION_LATER)
  function meet(theirs) {
    const s = VALUATION_LATER || VALUATION_SHARED, before = defaults.ex[ex];
    VALUATION_LATER = { ...s, saved: { ...s.saved, [ex]: theirs } };
    if (!box.isConnected) { if (!rxDrawerOpen()) applyValuationLater(); return; }
    defaults = { ...kind.over(defaults.file, { saved: { ...defaults.saved, [ex]: theirs }, can_save: true }), error: null };
    const now = defaults.ex[ex], { edited, held } = ctx.inputs(defaults);
    if (!edited.length) { finish(theirs, { kind: 'saved', at: theirs.updated_at }, held); return; }   // they saved the same values
    conflict = { by: theirs.updated_by, at: theirs.updated_at,
      also: kind.keys().filter(k => !edited.includes(k) && !kind.same(k, before, now)).map(k => [k, kind.text(k, before), kind.text(k, now)]) };
    ctx.rebase(defaults);
    mode = 'idle'; draw();   // here, not left to rebase: the PAT Predictor's drawer has no fields of its own to redraw
    focusPin();
  }

  box.addEventListener('click', e => {
    const hit = sel => e.target.closest && e.target.closest(sel);
    if (hit('[data-save-open]')) { mode = 'confirm'; error = ''; draw(); focusPin(); }
    else if (hit('[data-save-cancel]')) { mode = 'idle'; error = ''; draw(); }
    else if (hit('[data-save-discard]')) { error = ''; ctx.discard(); }
    else if (hit('[data-save-theirs]')) finish((VALUATION_LATER || VALUATION_SHARED).saved[ex], null);
    else if (hit('[data-save-go]')) go();
  });
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches && e.target.matches('[data-save-pin]')) { e.preventDefault(); go(); } });

  return {
    // After an edit: back to the first step, so what is confirmed is always what is on screen
    // (to: 'confirm' opens it on the PIN)
    draw(to = 'idle') { if (busy) return; mode = to; error = ''; draw(); },
    onNewer(r) { newer = r; if (!busy && mode === 'idle') draw(); },
    meet,
  };
}
