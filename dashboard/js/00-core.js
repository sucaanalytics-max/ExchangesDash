// dashboard/js/00-core.js — Core: global state, shared helpers, chart colours and sizing, shared rx* tab components, loading overlay, sidebar and tab navigation, exchange switcher.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.

// Unified NSE+BSE+MCX Analytics Dashboard
// Data loaded dynamically from ./data/ via fetch()

// A dashboard script that fails to download, or throws while it loads, would
// leave the files after it running against missing functions, and the page
// would break later on whichever tab needs them. Failures are recorded here,
// first thing, and startDashboard() (99-init.js) shows them instead of
// starting a half-loaded page.
const SCRIPT_LOAD_ERRORS = [];
function recordScriptLoadError(e) {
  const el = e.target;
  if (el && el.tagName === 'SCRIPT') SCRIPT_LOAD_ERRORS.push(el.src.split('/').pop());
  else if (e.filename && /\/js\/[^/]+\.js/.test(e.filename)) SCRIPT_LOAD_ERRORS.push(`${e.filename.split('/').pop()}: ${e.message}`);
}
// Capture phase: a script's load error does not bubble
window.addEventListener('error', recordScriptLoadError, true);

// ========================
// GLOBAL STATE
// ========================

let DATA = {};
let ENRICHED_DATA = {};
let SHARE_DATA = null;    // BSE Ltd share price analysis
let MARKET_DATA = {};     // Preloaded enriched data for all 3 exchanges
let MARKET_RAW = {};      // Preloaded raw dashboard_data.json for all 3 exchanges
let currentExchange = 'nse';
const charts = {};

// ========================
// UTILITIES
// ========================

function fmt(num, decimals = 1) {
  if (num == null || isNaN(num)) return '—';
  const n = Number(num);
  return '₹ ' + n.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + ' Cr';
}

function fmtNum(num, decimals = 1) {
  if (num == null || isNaN(num)) return '—';
  return Number(num).toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtPct(num) {
  if (num == null || isNaN(num)) return '—';
  const pct = (Number(num) * 100).toFixed(1);
  return pct + ' %';
}

// ========================
// SHARED HELPERS — used by several tabs
// ========================

// Escapes text for HTML content and double-quoted attributes.
function escHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtChartDate(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d)) return dateStr;
  return d.toLocaleString('en-IN', { month: 'short', year: '2-digit' }).replace(' ', '-');
}

// Shared KPI tile; styles live in style.css (.kpi-tile*).
function kpi(title, value, sub, sentiment) {
  const tone = sentiment === 'positive' ? ' kpi-tile-value--positive'
             : sentiment === 'negative' ? ' kpi-tile-value--negative'
             : '';
  return `<div class="chart-panel kpi-tile">
    <div class="kpi-tile-label">${title}</div>
    <div class="kpi-tile-value${tone}">${value}</div>
    <div class="kpi-tile-sub">${sub}</div>
  </div>`;
}

// ── Fee-basis and modelled-history labels ─────────────────────────────────────
// Date-effective NSE/BSE rows and periods carry fee_basis / fee_basis_by_product
// (scripts/fee_register.py); MCX rows carry `modelled` and MCX periods
// `modelled_days`. A displayed value is flagged when any row behind it was
// priced at a slab-era flat estimate (slab) or a provisional calibrated BSE cash
// rate (prov), or is modelled MCX history (modelled). Values get an "est." or
// "modelled" marker; a % change with modelled days on either side is shown as
// "—". Files without these fields (standard rates, older pipeline output) carry
// no flags, so nothing is marked.
const SEG_PRODUCT = { options: 'opt', futures: 'fut', cash: 'cash' };
const NO_FLAGS = Object.freeze({ slab: false, prov: false, modelled: false });
const FEE_EST_TITLES = {
  slab: 'Slab-era estimate: transaction fees were tiered by volume slab before 1 Oct 2024 (NSE; BSE options from 1 Nov 2023), so this figure uses a flat estimate of the blended rate (fee register).',
  prov: "Provisional: BSE cash revenue here uses a calibrated rate from BSE's last four reported quarters; it is updated when BSE reports the quarter.",
};
const MCX_MODELLED_TITLE = 'MCX revenue before 2 Sep 2024 is modelled — scaled to reported quarters, options split derived';

// Flags of one daily row or aggregate period, for a segment ('total' = any product)
function periodFlags(item, segKey) {
  if (!item) return NO_FLAGS;
  const prod = SEG_PRODUCT[segKey];
  const byProd = item.fee_basis_by_product;
  const bases = byProd ? (prod ? [byProd[prod]] : Object.values(byProd)) : (item.fee_basis ? [item.fee_basis] : []);
  const slab = bases.includes('slab_estimate');
  const prov = bases.includes('calibrated_provisional');
  const modelled = item.modelled === true || item.modelled_days > 0;
  return slab || prov || modelled ? { slab, prov, modelled } : NO_FLAGS;
}

function mergeFlags(list) {
  const out = { slab: false, prov: false, modelled: false };
  list.forEach(f => { if (f) { out.slab = out.slab || f.slab; out.prov = out.prov || f.prov; out.modelled = out.modelled || f.modelled; } });
  return out;
}

function rowsFlags(rows, segKey) { return mergeFlags((rows || []).map(r => periodFlags(r, segKey))); }

// "est." / "modelled" markers for a value with these flags ('' when none)
function flagTags(f) {
  if (!f) return '';
  let html = '';
  if (f.slab || f.prov) {
    const title = [f.slab && FEE_EST_TITLES.slab, f.prov && FEE_EST_TITLES.prov].filter(Boolean).join(' ');
    html += `<span class="fee-est" title="${title}">est.</span>`;
  }
  if (f.modelled) html += `<span class="mcx-modelled" title="${MCX_MODELLED_TITLE}">modelled</span>`;
  return html;
}

function anyModelled(...flags) { return flags.some(f => f && f.modelled); }

// ========================
// CHART COLORS — from CSS tokens
// ========================

const CHART_COLORS = ['#2563EB', '#C0392B', '#16A34A', '#7C3AED', '#D97706', '#0891B2'];
const FONT_FAMILY = "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Inter', system-ui, sans-serif";

// Chart chrome for the light theme, the only one (index.html sets data-theme="light")
function getGridColor() { return 'rgba(0,0,0,0.06)'; }

function getTickColor() { return '#6e6e73'; }

function getTooltipBg() { return 'rgba(255, 255, 255, 0.95)'; }

function getTooltipText() { return '#1d1d1f'; }

function getScaleBorderColor() { return 'rgba(0,0,0,0.08)'; }

// Text size for on-screen chart ticks and axis titles (the base font, legend and
// tooltip are 11 too). The off-screen report image builders keep their own
// fixed sizes, since those images are laid out for print.
const CHART_FONT = { tick: 11, title: 11 };

// Phones: a chart whose canvas is narrower than this hides its axis titles and
// puts its legend below the plot, so the plot keeps the width. Only the chart's
// own config copy is changed, and the original values come back once it is
// wider again. Charts outside a .chart-wrapper (report images) are skipped.
const COMPACT_CHART_WIDTH = 480;
let compactPluginRegistered = false;

function setCompactChartLayout(chart, width) {
  if (!width || !chart.canvas || !chart.canvas.closest('.chart-wrapper')) return;
  const narrow = width < COMPACT_CHART_WIDTH;
  if (narrow === Boolean(chart.$compactSaved)) return;
  // chart.config.options is Chart.js's per-chart copy; it carries edits made
  // here into every later update until they are undone.
  const opts = chart.config.options;
  if (narrow) {
    const saved = { titles: [], legend: null, ticks: [] };
    Object.entries(opts.scales || {}).forEach(([id, s]) => {
      if (s && s.title && s.title.display) { s.title.display = false; saved.titles.push(id); }
    });
    // Horizontal axis: no rotated labels and at most 6 of them (all of them with ticks.keepAll)
    const x = opts.scales && opts.scales.x;
    if (x && x.type !== 'linear' && x.type !== 'logarithmic' && !(x.ticks && x.ticks.keepAll)) {
      const t = x.ticks || (x.ticks = {});
      saved.ticks.push({ id: 'x', maxRotation: t.maxRotation, maxTicksLimit: t.maxTicksLimit, autoSkip: t.autoSkip });
      t.maxRotation = 0;
      t.autoSkip = true;
      t.maxTicksLimit = Math.min(t.maxTicksLimit || Infinity, 6);
    }
    opts.plugins = opts.plugins || {};
    const legend = opts.plugins.legend || (opts.plugins.legend = {});
    if (legend.display !== false && legend.position !== 'bottom') {
      saved.legend = { had: Object.prototype.hasOwnProperty.call(legend, 'position'), position: legend.position };
      legend.position = 'bottom';
    }
    chart.$compactSaved = saved;
  } else {
    const saved = chart.$compactSaved;
    saved.titles.forEach(id => {
      const s = opts.scales && opts.scales[id];
      if (s && s.title) s.title.display = true;
    });
    saved.ticks.forEach(({ id, ...orig }) => {
      const t = opts.scales && opts.scales[id] && opts.scales[id].ticks;
      if (t) Object.entries(orig).forEach(([k, v]) => { if (v === undefined) delete t[k]; else t[k] = v; });
    });
    const legend = opts.plugins && opts.plugins.legend;
    if (saved.legend && legend) {
      if (saved.legend.had) legend.position = saved.legend.position;
      else delete legend.position;
    }
    chart.$compactSaved = null;
  }
}

// `resize` runs just before Chart.js re-lays out for a new size (including the
// first sizing when the chart attaches), so the edits apply in that same pass.
// `beforeUpdate` is only a fallback: legend changes made there show from the
// next update, because the legend reads its position earlier in the cycle.
const compactOnNarrowPlugin = {
  id: 'compactOnNarrow',
  resize(chart, args) { setCompactChartLayout(chart, args.size.width); },
  afterInit(chart) { setCompactChartLayout(chart, chart.width); },
  beforeUpdate(chart) { setCompactChartLayout(chart, chart.width); },
};

function applyChartDefaults() {
  if (!compactPluginRegistered) {
    Chart.register(compactOnNarrowPlugin);
    compactPluginRegistered = true;
  }
  Chart.defaults.color = getTickColor();
  Chart.defaults.font.family = FONT_FAMILY;
  Chart.defaults.font.size = 11;
  Chart.defaults.plugins.legend.labels.boxWidth = 10;
  Chart.defaults.plugins.legend.labels.padding = 14;
  Chart.defaults.plugins.tooltip.backgroundColor = getTooltipBg();
  Chart.defaults.plugins.tooltip.titleColor = getTooltipText();
  Chart.defaults.plugins.tooltip.bodyColor = getTooltipText();
  Chart.defaults.plugins.tooltip.borderColor = 'rgba(0,0,0,0.1)';
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.titleFont = { size: 11, weight: '600' };
  Chart.defaults.plugins.tooltip.bodyFont = { size: 11 };
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;
  // Merge, never replace: a replaced grid/border object drops Chart.js's other
  // scale defaults, which leaves bar elements without a base (nothing drawn).
  // Grid lines, tick marks and axis borders stay off unless a chart asks for
  // them, which is how the replaced objects used to resolve.
  Object.assign(Chart.defaults.scale.grid, { color: getGridColor(), display: false, drawTicks: false });
  Object.assign(Chart.defaults.scale.border, { color: getScaleBorderColor(), display: false });
  Chart.defaults.elements.line.tension = 0.3;
  Chart.defaults.elements.line.borderWidth = 2;
  Chart.defaults.elements.point.radius = 0;
  Chart.defaults.elements.point.hoverRadius = 5;
  Chart.defaults.animation.duration = 700;
  Chart.defaults.responsive = true;
  Chart.defaults.maintainAspectRatio = false;
}

applyChartDefaults();

// Chart heights. Each chart passes the height it has always had; that is its
// floor. On a wrapper at least CHART_GROW_FROM_WIDTH wide the height follows
// the width (CHART_HEIGHT_PER_WIDTH, capped at CHART_MAX_HEIGHT), so a
// full-width desktop chart is no longer a thin strip. Narrower or hidden
// (width 0) wrappers keep the floor. Charts are responsive with
// maintainAspectRatio off, so Chart.js follows the wrapper height.
const CHART_GROW_FROM_WIDTH = 640;
const CHART_HEIGHT_PER_WIDTH = 0.36;
const CHART_MAX_HEIGHT = 440;

function sizeChartWrapper(wrapper) {
  const minH = Number(wrapper.dataset.minH);
  if (!minH) return;
  const width = wrapper.clientWidth;
  // data-fixed: a strip chart that keeps its floor height at any width
  const h = width >= CHART_GROW_FROM_WIDTH && !wrapper.dataset.fixed
    ? Math.round(Math.max(minH, Math.min(CHART_MAX_HEIGHT, width * CHART_HEIGHT_PER_WIDTH)))
    : minH;
  const px = h + 'px';
  if (wrapper.style.height !== px) wrapper.style.height = px;
}

function resizeChartWrappers() {
  document.querySelectorAll('[data-min-h]').forEach(sizeChartWrapper);
}

function setCanvasHeight(id, h) {
  const c = document.getElementById(id);
  if (!c) return;
  c.parentElement.dataset.minH = h;
  sizeChartWrapper(c.parentElement);
}

let chartWrapperResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(chartWrapperResizeTimer);
  chartWrapperResizeTimer = setTimeout(resizeChartWrappers, 150);
});

// ========================
// REDESIGNED TABS — shared components (Revenue Predictor, Live Predictor,
// Regression, Valuation Model). Markup uses the .rx / .rx-* classes in
// style.css; the Revenue Summary tab keeps its own components.
// ========================

// Colour jobs, kept in sync with the .rx tokens in style.css: ink = actual or
// subtotal, model = model / forecast, rev = revenue; pos/neg only for up/down.
const RX = {
  ink: '#16181D', ink2: '#3B3E46', muted: '#62656D', grey: '#9A9DA4', light: '#C9CBCF',
  grid: '#EEEEEA', axis: '#CFCFC8',
  model: '#2B5CC8', modelBand: '#DCE5F7', modelBand2: '#F1F4FB',
  rev: '#C4621A', pos: '#176C2E', neg: '#A01822',
  above: '#D39A6E', below: '#8AA5E0',
  add: '#5E8A6B', deduct: '#C0868B',
  seq: ['#C9D6F3', '#9FB6EA', '#6F8FDB', '#3F67C9', '#1E3F8F'],
};
const RX_FONT = "'IBM Plex Sans', Arial, sans-serif";

// `color` (#RGB or #RRGGBB) at opacity `a` (0–1) as rgba(); any other colour
// string comes back unchanged (drawn solid rather than as an invalid colour)
function rxAlpha(color, a) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color || '').trim());
  if (!m) return color;
  const h = m[1].length === 3 ? m[1].replace(/./g, c => c + c) : m[1];
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

// Called after a redesigned tab becomes visible, so its charts are drawn at
// their real size (Chart.js mis-sizes some charts built while display:none).
// Keyed by tab id; rebuildAll clears it, each builder sets its own entry.
let RX_TAB_REFRESH = {};

const RX_ICONS = {
  ok: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  warn: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 15 14.5H1z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 6v4M8 11.8v.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  fail: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  info: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 7v4.5M8 4.6v.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

function rxPanel({ title, meta = '', right = '', body = '', foot = '', how = '', cls = '', attrs = '' }) {
  return `<section class="rx-panel ${cls}" ${attrs}>
    <div class="rx-ph"><h2>${title}</h2>${meta ? `<span class="rx-meta">${meta}</span>` : ''}${right ? `<div class="rx-ph-right">${right}</div>` : ''}</div>
    ${body}${foot ? `<p class="rx-foot">${foot}</p>` : ''}${how}
  </section>`;
}

function rxKpi(label, value, sub = '', { cls = '', accent = false, extra = '' } = {}) {
  return `<div class="rx-kpi${accent ? ' rx-kpi--accent' : ''}">
    <div class="rx-lbl">${label}</div>
    <div class="rx-kpi-v ${cls}">${value}</div>
    ${sub ? `<div class="rx-kpi-s">${sub}</div>` : ''}${extra}
  </div>`;
}

function rxKpis(items, aria = '') {
  return `<section class="rx-kpis"${aria ? ` aria-label="${escHtml(aria)}"` : ''}>${items.join('')}</section>`;
}

function rxChip(text, kind = '') {
  return `<span class="rx-chip${kind ? ' rx-chip--' + kind : ''}">${text}</span>`;
}

// Segmented control; rxOnSeg wires it. `options` are [value, label] pairs.
function rxSeg(group, options, active, aria) {
  return `<div class="rx-seg" role="group" aria-label="${escHtml(aria || group)}" data-rx-seg="${group}">${options.map(([v, label]) =>
    `<button type="button" data-value="${v}" aria-pressed="${String(v) === String(active)}">${label}</button>`).join('')}</div>`;
}

function rxOnSeg(root, group, onPick) {
  const seg = root.querySelector(`[data-rx-seg="${group}"]`);
  if (!seg) return;
  seg.addEventListener('click', e => {
    const btn = e.target.closest('button[data-value]');
    if (!btn || btn.getAttribute('aria-pressed') === 'true') return;
    seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    onPick(btn.dataset.value);
  });
}

function rxCheck(state, title, sub) {
  return `<div class="rx-check rx-check--${state}">${RX_ICONS[state] || RX_ICONS.info}<div><b>${title}</b><span>${sub}</span></div></div>`;
}

function rxAlert(html, kind = 'warn') {
  return `<div class="rx-alert${kind === 'info' ? ' rx-alert--info' : ''}" role="note">${RX_ICONS[kind === 'info' ? 'info' : 'warn']}<div>${html}</div></div>`;
}

function rxHow(summary, html) {
  return `<details class="rx-how"><summary>${summary}</summary>${html}</details>`;
}

// Legend swatches: box (fill), line, dash, dot, tick, hatch
// An item with `toggle` (a key) is a button that shows or hides its line: aria-pressed is
// `on`, and the chart's owner listens for clicks on [data-rx-leg] (rxLegendToggled).
function rxLegend(items) {
  return `<div class="rx-legend">${items.map(({ label, color, kind = 'box', style = '', toggle = null, on = true }) => {
    const sw = kind === 'box' ? `<i style="background:${color};${style}"></i>`
      : kind === 'hatch' ? `<i class="rx-hatch" style="${style}"></i>`
      : kind === 'tick' ? `<i class="rx-tick" style="color:${color}"></i>`
      : `<i class="rx-ln${kind === 'dash' ? ' rx-ln--dash' : kind === 'dot' ? ' rx-ln--dot' : ''}" style="color:${color}"></i>`;
    if (toggle) return `<button type="button" class="rx-leg-tog" data-rx-leg="${escHtml(toggle)}" aria-pressed="${on ? 'true' : 'false'}" title="${on ? 'Hide' : 'Show'} ${escHtml(label)}">${sw}${label}</button>`;
    return `<span>${sw}${label}</span>`;
  }).join('')}</div>`;
}

// Click handler for a legend's toggle buttons (rxLegend items with `toggle`): flips the
// button's aria-pressed and calls onToggle(key, on). Returns false when the click was not
// on a toggle. Listen on the element whose innerHTML holds the legend.
function rxLegendToggled(e, onToggle) {
  const b = e.target.closest('[data-rx-leg]');
  if (!b) return false;
  const on = b.getAttribute('aria-pressed') !== 'true';
  b.setAttribute('aria-pressed', String(on));
  b.title = `${on ? 'Hide' : 'Show'} ${b.textContent.trim()}`;
  onToggle(b.dataset.rxLeg, on);
  return true;
}

// Signed percentage of a ratio change (0.039 → "▲ +3.9 %"), with its class
function rxChange(frac, digits = 1) {
  if (frac == null || !isFinite(frac)) return { text: '—', cls: '' };
  // a change that rounds to 0 at the digits shown is no change: no arrow, no colour (never a red "−0.0 %")
  const r = +(frac * 100).toFixed(digits);
  if (r === 0) return { text: `${(0).toFixed(digits)} %`, cls: '' };
  const up = r > 0;
  return { text: `${up ? '▲ +' : '▼ −'}${Math.abs(r).toFixed(digits)} %`, cls: up ? 'rx-up' : 'rx-dn' };
}

function rxChangeHTML(frac, digits = 1) {
  const c = rxChange(frac, digits);
  return `<span class="${c.cls}">${c.text}</span>`;
}

// Plain signed percent without arrow, for table cells ("+3.9 %")
function rxSignedPct(frac, digits = 1) {
  if (frac == null || !isFinite(frac)) return '—';
  return `${frac >= 0 ? '+' : '−'}${Math.abs(frac * 100).toFixed(digits)} %`;
}

function rxRupee(v, digits = 0) {
  return v == null || !isFinite(v) ? '—' : '₹' + fmtNum(v, digits);
}

function rxCr(v, digits = 1) {
  return v == null || !isFinite(v) ? '—' : '₹' + fmtNum(v, digits) + ' Cr';
}

// "2025-03-01" → "1 Mar 2025"
function rxDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  if (!m) return iso || '—';
  return `${+m[3]} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m[2] - 1]} ${m[1]}`;
}

// Chart.js config in the redesigned style: Plex type, hairline grid, dark
// tooltip, no canvas legend (panels carry an HTML legend instead).
function rxChartConfig(config) {
  const o = config.options || (config.options = {});
  const font = { family: RX_FONT, size: 11 };
  o.plugins = o.plugins || {};
  o.plugins.legend = Object.assign({ display: false }, o.plugins.legend);
  o.plugins.tooltip = Object.assign({
    backgroundColor: RX.ink, titleColor: '#FFFFFF', bodyColor: '#FFFFFF', footerColor: '#D5D7DB',
    borderColor: RX.ink, borderWidth: 0, cornerRadius: 2, padding: 8, boxPadding: 4,
    titleFont: { family: RX_FONT, size: 11.5, weight: '600' }, bodyFont: font, footerFont: { family: RX_FONT, size: 11, weight: '400' },
  }, o.plugins.tooltip);
  // Bars are not animated: Chart.js leaves a bar's animated `base` unset (bar
  // never drawn) when its chart was resized during the opening animation.
  if (o.animation === undefined) o.animation = config.type === 'bar' ? false : { duration: 250 };
  Object.values(o.scales || {}).forEach(s => {
    s.ticks = Object.assign({ color: RX.muted }, s.ticks, { font });
    s.grid = Object.assign({ display: true, drawTicks: false, color: RX.grid }, s.grid);
    s.border = Object.assign({ display: true, color: RX.axis }, s.border);
    if (s.title) s.title = Object.assign({ color: RX.muted }, s.title, { font });
  });
  return config;
}

// Replaces charts[key] with a new chart on canvas `id` (height floor minH)
function rxChart(key, id, minH, config) {
  if (charts[key]) { charts[key].destroy(); delete charts[key]; }
  const canvas = document.getElementById(id);
  if (!canvas) return null;
  setCanvasHeight(id, minH);
  charts[key] = new Chart(canvas, rxChartConfig(config));
  return charts[key];
}

// Keeps a chart at its floor height at any width (strip and secondary charts)
function rxFixHeight(chart) {
  if (!chart || !chart.canvas) return;
  chart.canvas.parentElement.dataset.fixed = '1';
  sizeChartWrapper(chart.canvas.parentElement);
  chart.resize();   // Chart.js took the taller box when it was made, and does not always notice the shrink
}

function rxCanvas(id, cls = '') {
  return `<div class="chart-wrapper ${cls}"><canvas id="${id}"></canvas></div>`;
}

// ── Side drawer (rx) ─────────────────────────────────────────────────────────
// One drawer for the page: a dialog on the right (a full-screen sheet on phones)
// over a scrim. openRxDrawer({ title, body, onClose }) fills and shows it;
// rxDrawerBody() is its content element, for the caller's handlers. Esc, the
// scrim and the X close it; Tab stays inside while it is open, and focus goes
// back to whatever opened it. A tab or exchange switch closes it. `dock` (an element in the
// tab): on a wide screen the panel sits there, beside the figures, and the page stays in use.
let RX_DRAWER = null;
function rxDrawerEl() {
  if (RX_DRAWER) return RX_DRAWER;
  const scrim = document.createElement('div');
  scrim.className = 'rx-drawer-scrim';
  scrim.hidden = true;
  const box = document.createElement('aside');
  box.className = 'rx-drawer rx';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'rxDrawerTitle');
  box.hidden = true;
  box.innerHTML = `<div class="rx-drawer-head"><h2 id="rxDrawerTitle"></h2>
      <button type="button" class="rx-drawer-x" aria-label="Close">×</button></div>
    <div class="rx-drawer-body"></div>`;
  document.body.append(scrim, box);
  scrim.addEventListener('click', () => closeRxDrawer());
  box.querySelector('.rx-drawer-x').addEventListener('click', () => closeRxDrawer());
  box.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); closeRxDrawer(); return; }
    if (e.key !== 'Tab' || box.classList.contains('is-docked')) return;
    const f = [...box.querySelectorAll('button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
      .filter(n => !n.disabled && n.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  RX_DRAWER = { scrim, box, body: box.querySelector('.rx-drawer-body'), title: box.querySelector('#rxDrawerTitle'), opener: null, onClose: null };
  return RX_DRAWER;
}
function rxDrawerOpen() { return !!RX_DRAWER && !RX_DRAWER.box.hidden; }
function rxDrawerBody() { return rxDrawerEl().body; }
const RX_DOCK_MIN = '(min-width: 1180px)';   // wide enough for the panel beside its tab
function openRxDrawer({ title, body = '', onClose = null, dock = null } = {}) {
  const d = rxDrawerEl();
  if (rxDrawerOpen() && d.onClose) d.onClose();
  d.opener = rxDrawerOpen() ? d.opener : document.activeElement;
  d.onClose = onClose;
  d.title.innerHTML = title;
  // A fresh body each time, so the last opener's listeners go with the old one
  const nb = d.body.cloneNode(false);
  d.body.replaceWith(nb);
  d.body = nb;
  d.body.innerHTML = body;
  const docked = !!dock && window.matchMedia(RX_DOCK_MIN).matches, home = docked ? dock : document.body;
  if (d.box.parentElement !== home) home.append(d.box);
  d.box.classList.toggle('is-docked', docked);
  d.box.setAttribute('role', docked ? 'region' : 'dialog');
  if (docked) d.box.removeAttribute('aria-modal'); else d.box.setAttribute('aria-modal', 'true');
  d.scrim.hidden = docked;
  d.box.hidden = false;
  document.body.classList.toggle('rx-drawer-on', !docked);
  requestAnimationFrame(() => {
    d.box.classList.add('is-open');
    d.scrim.classList.add('is-open');
    const target = d.body.querySelector('input, select, button') || d.box.querySelector('.rx-drawer-x');
    if (target) target.focus({ preventScroll: true });
  });
  return d.body;
}
function closeRxDrawer() {
  if (!rxDrawerOpen()) return;
  const d = RX_DRAWER;
  const cb = d.onClose;
  d.onClose = null;
  d.box.classList.remove('is-open');
  d.scrim.classList.remove('is-open');
  d.box.hidden = true;
  d.scrim.hidden = true;
  d.body.innerHTML = '';
  if (d.box.parentElement !== document.body) document.body.append(d.box);   // out of the tab, which may be redrawn
  document.body.classList.remove('rx-drawer-on');
  if (cb) cb();
  let back = d.opener;
  d.opener = null;
  // The opener re-rendered while the drawer was open (the tab behind redraws on each
  // edit): its replacement, found by the opener's first data- attribute, takes focus
  if (back && !back.isConnected) {
    const attr = [...back.attributes].find(a => a.name.startsWith('data-'));
    back = attr ? [...document.querySelectorAll(`[${attr.name}]`)].find(n => n.offsetParent !== null) : null;
  }
  if (back && back.focus) back.focus({ preventScroll: true });
}

// Buttons that jump to another tab (e.g. "value it →" on the predictor)
document.addEventListener('click', e => {
  const go = e.target.closest && e.target.closest('[data-rx-goto]');
  if (!go) return;
  closeRxDrawer();
  const nav = document.querySelector(`.nav-item[data-tab="${go.dataset.rxGoto}"]`);
  if (nav) nav.click();
});

// Date `n` weekdays after `iso` (holidays not counted)
function rxAddWeekdays(iso, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d.toISOString().slice(0, 10);
}

// ========================
// LOADING OVERLAY
// ========================

function showLoading(exchange) {
  const overlay = document.getElementById('loadingOverlay');
  document.getElementById('loadingText').textContent = 'Loading ' + viewLabel(exchange) + ' data...';
  clearLoadError();
  overlay.classList.add('visible');
}

function hideLoading() {
  clearLoadError();
  document.getElementById('loadingOverlay').classList.remove('visible');
}

function clearLoadError() {
  document.getElementById('loadingOverlay').classList.remove('is-error');
  const actions = document.getElementById('loadingActions');
  actions.hidden = true;
  actions.innerHTML = '';
}

// ========================
// NAV ICONS (SVG strings)
// ========================

const NAV_ICONS = {
  vix: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M6 15l3-6 3 8 3-11 3 7 2-3"/></svg>',
  revenue: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/></svg>',
  temporal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
  prediction: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>',
  advanced: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>',
  inputs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>',
  ratio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="6" r="1.5"/><line x1="5" y1="12" x2="19" y2="12"/><circle cx="12" cy="18" r="1.5"/></svg>',
  // One icon per kind of tab, so no two tabs in a menu look alike
  glance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>',
  live: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49M7.76 16.24a6 6 0 0 1 0-8.49M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.3a6.5 6.5 0 0 1 3.5 5.7"/></svg>',
  versus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M5 21h14"/><path d="M5 7h14"/><path d="M5 7l-3 7a3 3 0 0 0 6 0z"/><path d="M19 7l-3 7a3 3 0 0 0 6 0z"/></svg>',
  pie: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.2 15.9A10 10 0 1 1 8 2.8"/><path d="M22 12A10 10 0 0 0 12 2v10z"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/></svg>',
  tree: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="5"/><rect x="2" y="17" width="6" height="5"/><rect x="16" y="17" width="6" height="5"/><path d="M12 7v5M5 17v-5h14v5"/></svg>',
  layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12.5l9 5 9-5"/><path d="M3 17l9 5 9-5"/></svg>',
  target: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg>',
  waterfall: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"/><rect x="4" y="11" width="3" height="10"/><rect x="10.5" y="7" width="3" height="4"/><rect x="17" y="4" width="3" height="17"/></svg>',
  volume: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 21h18"/><path d="M6 18v-5M10 18V8M14 18v-7M18 18V5"/></svg>',
  briefcase: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>',
};

// ========================
// TAB DEFINITIONS PER EXCHANGE
// ========================

// Contracts to Premium (js/16-contracts-premium.js) is market-wide, NSE + BSE
// combined: the same tab under every view that has NSE or BSE data (not MCX).
// Participants (js/17-participants.js) is under the NSE and BSE views, each with
// its own exchange's participant data and NSDL's market-wide FPI flows
// Valuation inputs are a drawer on the Valuation Model tab (js/18-valuation-inputs.js),
// not a tab of their own
// ADR Drivers (js/29-adr-bridge.js): a change in ADR split into option contracts, India VIX,
// the rest of premium per contract, futures and cash, under the NSE and BSE views
// Logic Tree (js/26-logic-tree.js): the desk's ADR momentum × valuation tree, live,
// under each exchange's own view
// VIX (js/25-vix-history.js, buildVixTab): India VIX and, under MCX (first) and All, its
// commodities' volatility; under every exchange view, after Regression where there is one
// Commodities (js/19-mcx-commodity-ledger.js, js/19-mcx-top-commodities.js): MCX's revenue by
// commodity and the top commodities by month, under the MCX view
// Traded Volume (js/23-traded-volume.js): NSE's and BSE's cash volume with delivery, and F&O
// volume, under the NSE, BSE and NSE+BSE views (one tab; its sheet opens on the view's exchange)
// Results Signals (js/24-signals.js) reads NSE, BSE and MCX together, so it is
// under the All view only; so are Futures vs Cash (js/27-basis.js), which covers
// the whole group's F&O names from its own file, and Signal Tracker, its signals
// held as trades (buildBasisTracker in the same file)
const EXCHANGE_TABS = {
  nse: [
    { id: 'revenue',    label: 'Revenue Summary',    icon: 'revenue' },
    { id: 'drivers',    label: 'ADR Drivers',        icon: 'waterfall' },
    { id: 'prediction', label: 'Revenue Predictor',   icon: 'prediction' },
    { id: 'intraday',   label: 'Live Predictor',      icon: 'live' },
    { id: 'share',      label: 'Regression',          icon: 'share' },
    { id: 'vix',        label: 'VIX',                 icon: 'vix' },
    { id: 'valuation',  label: 'Valuation Model',     icon: 'advanced' },
    { id: 'logictree',  label: 'Logic Tree',          icon: 'tree' },
    { id: 'volume',     label: 'Traded Volume',       icon: 'volume' },
    { id: 'contracts',  label: 'Contracts to Premium', icon: 'ratio' },
    { id: 'participants', label: 'Participants',      icon: 'users' },
  ],
  bse: [
    { id: 'revenue',    label: 'Revenue Summary',     icon: 'revenue' },
    { id: 'drivers',    label: 'ADR Drivers',         icon: 'waterfall' },
    { id: 'prediction', label: 'Revenue Predictor',    icon: 'prediction' },
    { id: 'intraday',   label: 'Live Predictor',       icon: 'live' },
    { id: 'share',      label: 'Regression',            icon: 'share' },
    { id: 'vix',        label: 'VIX',                 icon: 'vix' },
    { id: 'valuation',  label: 'Valuation Model',       icon: 'advanced' },
    { id: 'logictree',  label: 'Logic Tree',            icon: 'tree' },
    { id: 'volume',     label: 'Traded Volume',       icon: 'volume' },
    { id: 'contracts',  label: 'Contracts to Premium', icon: 'ratio' },
    { id: 'participants', label: 'Participants',        icon: 'users' },
  ],
  mcx: [
    { id: 'revenue',    label: 'Revenue Summary',     icon: 'revenue' },
    { id: 'prediction', label: 'Revenue Predictor',    icon: 'prediction' },
    { id: 'share',      label: 'Regression',            icon: 'share' },
    { id: 'vix',        label: 'VIX',                 icon: 'vix' },
    { id: 'commodities', label: 'Commodities',         icon: 'layers' },
    { id: 'valuation',  label: 'Valuation Model',       icon: 'advanced' },
    { id: 'logictree',  label: 'Logic Tree',            icon: 'tree' },
    { id: 'competition', label: 'Competition',          icon: 'versus' },
  ],
  all: [
    { id: 'revenue',    label: 'Revenue Summary',     icon: 'revenue' },
    { id: 'vix',        label: 'VIX',                 icon: 'vix' },
    { id: 'contracts',  label: 'Contracts to Premium', icon: 'ratio' },
    { id: 'signals',    label: 'Results Signals',     icon: 'list' },
    { id: 'basis',      label: 'Futures vs Cash',     icon: 'versus' },
    { id: 'track',      label: 'Signal Tracker',      icon: 'target' },
  ],
  nsebse: [
    { id: 'revenue',      label: 'Revenue Summary',     icon: 'revenue' },
    { id: 'vix',        label: 'VIX',                 icon: 'vix' },
    { id: 'marketshare',  label: 'Market Share Trend',  icon: 'pie' },
    { id: 'volume',       label: 'Traded Volume',       icon: 'volume' },
    { id: 'contracts',    label: 'Contracts to Premium', icon: 'ratio' },
  ],
};

const TAB_TITLES = {
  nse: {
    revenue: 'Revenue Summary',
    drivers: 'ADR Drivers — what moved average daily revenue',
    prediction: 'Revenue Predictor',
    intraday: 'Live Predictor',
    share: 'Regression',
    vix: 'VIX — India VIX',
    valuation: 'Valuation Model',
    logictree: 'Logic Tree — ADR momentum × valuation, live',
    volume: 'Traded Volume — cash, delivery and F&O',
    contracts: 'Contracts to Premium — NSE + BSE',
    participants: 'Participants — FII, DII, Pro, Client (NSE + NSDL)',
  },
  bse: {
    revenue: 'Revenue Summary',
    drivers: 'ADR Drivers — what moved average daily revenue',
    prediction: 'Revenue Predictor',
    intraday: 'Live Predictor',
    share: 'Regression',
    vix: 'VIX — India VIX',
    valuation: 'Valuation Model',
    logictree: 'Logic Tree — ADR momentum × valuation, live',
    volume: 'Traded Volume — cash, delivery and F&O',
    contracts: 'Contracts to Premium — NSE + BSE',
    participants: 'Participants — FII, DII, Pro, Client (BSE + NSDL)',
  },
  mcx: {
    revenue: 'Revenue Summary',
    prediction: 'Revenue Predictor',
    share: 'Regression',
    vix: 'VIX — commodity volatility and India VIX',
    commodities: 'Commodities — silver, gold, crude oil and natural gas',
    valuation: 'Valuation Model',
    logictree: 'Logic Tree — ADR momentum × valuation, live',
    competition: 'Competition — NSE against MCX in commodity derivatives',
  },
  all: {
    revenue: 'Combined Revenue — NSE + BSE + MCX',
    vix: 'VIX — India VIX and commodity VIX',
    contracts: 'Contracts to Premium — NSE + BSE',
    signals: 'Results Signals — activity into results',
    basis: 'Futures vs Cash — swaps, carry and calendar spreads',
    track: 'Signal Tracker — each futures signal held as a trade',
  },
  nsebse: {
    revenue: 'NSE + BSE Revenue Summary',
    vix: 'VIX — India VIX',
    marketshare: 'NSE vs BSE Market Share Trend',
    volume: 'Traded Volume — cash, delivery and F&O',
    contracts: 'Contracts to Premium — NSE + BSE',
  },
};

// ========================
// VIEW MODES: the Exchanges | Brokers | MTF switch
// ========================
// Besides the exchanges, the dashboard has modes whose views register
// themselves here as their files load: Brokers (js/30-*.js, registerBrokerView)
// and MTF (js/40-mtf.js, registerModeView('mtf', …)). The switch above the
// exchange pill appears once any view has registered, with a button for each
// mode that has views. A view is shown through the same path as an exchange
// (switchExchange), under the key "<prefix><id>" ("broker:angel", "mtf:nse"), so
// loading, Retry / Back, sidebar tabs and chart clean-up work the same way.
// Contract, also in docs/BROKERS_INTEGRATION.md:
//   registerBrokerView({                    // = registerModeView('brokers', {...})
//     id: 'angel',                          // [a-z0-9-]+, unique within its mode
//     label: 'Angel One',                   // header badge, logo, loading text
//     pill: 'Angel',                        // optional: shorter pill button text
//     tabs: [{ id: 'summary', label: 'Summary', icon: 'revenue' }],   // icon: a NAV_ICONS key
//     titles: { summary: 'Angel One: Revenue Summary' },              // optional header titles
//     load: async owns => {},               // fetch data; once owns() is false, touch nothing
//     build: () => {},                      // render into brokerSection('angel', 'summary')
//     onShow: tab => {},                    // optional: tab shown, charts now have their size
//     meta: () => ({ quarter, updated }),   // optional: header quarter / "Last Updated" text
//   });
// prefix: key prefix; tab: sidebar / section id prefix; pill: the mode's pill element
const VIEW_MODES = {
  brokers: { prefix: 'broker:', tab: 'brk', pill: 'brokerPill', views: {} },
  mtf:     { prefix: 'mtf:',    tab: 'mtf', pill: 'mtfPill',    views: {} },
};
// The key last shown in each mode, restored when switching back to it
const LAST_KEY = { exchanges: 'nse', brokers: null, mtf: null };

// 'exchanges' for an exchange key ('nse', 'nsebse', …), else the view's mode
function modeOf(key) {
  if (typeof key === 'string') {
    for (const mode of Object.keys(VIEW_MODES)) {
      if (key.startsWith(VIEW_MODES[mode].prefix)) return mode;
    }
  }
  return 'exchanges';
}

function isViewKey(key) { return modeOf(key) !== 'exchanges'; }

function viewOf(key) {
  const mode = modeOf(key);
  if (mode === 'exchanges') return null;
  return VIEW_MODES[mode].views[key.slice(VIEW_MODES[mode].prefix.length)] || null;
}

function modeKeys(mode) {
  const m = VIEW_MODES[mode];
  return m ? Object.keys(m.views).map(id => m.prefix + id) : [];
}

// A view tab's sidebar id and section id suffix: namespaced by mode and view,
// so it never collides with an exchange tab or another view's
function viewTabId(key, tab) {
  const m = VIEW_MODES[modeOf(key)];
  return `${m.tab}-${key.slice(m.prefix.length)}-${tab}`;
}

function viewSection(key, tab) { return document.getElementById('tab-' + viewTabId(key, tab)); }

function registerModeView(mode, view) {
  const who = mode === 'brokers' ? 'registerBrokerView' : `registerModeView(${JSON.stringify(mode)})`;
  const bad = msg => { throw new Error(`${who}: ${msg}`); };
  const m = VIEW_MODES[mode];
  if (!m) bad('unknown mode');
  if (!view || typeof view !== 'object') bad('expects an object');
  const id = view.id;
  if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id)) bad(`id must match [a-z0-9-]+, got ${JSON.stringify(id)}`);
  if (m.views[id]) bad(`duplicate id "${id}"`);
  if (!view.label || typeof view.label !== 'string') bad(`"${id}" needs a label`);
  if (!Array.isArray(view.tabs) || !view.tabs.length) bad(`"${id}" needs at least one tab`);
  const seen = new Set();
  view.tabs.forEach(t => {
    if (!t || typeof t.id !== 'string' || !/^[a-z0-9-]+$/.test(t.id) || !t.label) bad(`"${id}" has a tab without a valid id and label`);
    if (seen.has(t.id)) bad(`"${id}" repeats tab "${t.id}"`);
    seen.add(t.id);
  });
  if (typeof view.load !== 'function' || typeof view.build !== 'function') bad(`"${id}" needs load() and build()`);
  m.views[id] = view;
  return view;
}

// The Brokers mode's names, as broker views (js/30-*.js) and docs/BROKERS_INTEGRATION.md use them
function registerBrokerView(view) { return registerModeView('brokers', view); }
function isBrokerKey(key) { return modeOf(key) === 'brokers'; }
function brokerViewOf(key) { return isBrokerKey(key) ? viewOf(key) : null; }
function brokerKeys() { return modeKeys('brokers'); }
function brokerTabId(id, tab) { return viewTabId(VIEW_MODES.brokers.prefix + id, tab); }
function brokerSection(id, tab) { return viewSection(VIEW_MODES.brokers.prefix + id, tab); }

// Sidebar tabs of an exchange or view key
function tabsFor(key) {
  const view = viewOf(key);
  if (!view) return EXCHANGE_TABS[key] || [];
  return view.tabs.map(t => ({ id: viewTabId(key, t.id), label: t.label, icon: NAV_ICONS[t.icon] ? t.icon : 'revenue' }));
}

// Header titles by sidebar tab id
function titlesFor(key) {
  const view = viewOf(key);
  if (!view) return TAB_TITLES[key] || {};
  const out = {};
  view.tabs.forEach(t => {
    out[viewTabId(key, t.id)] = (view.titles && view.titles[t.id]) || `${view.label}: ${t.label}`;
  });
  return out;
}

// Name of an exchange or view key for loading and error messages
function viewLabel(key) {
  const view = viewOf(key);
  if (view) return view.label;
  return key === 'all' ? 'All Exchanges' : key === 'nsebse' ? 'NSE+BSE' : String(key).toUpperCase();
}

// One <section class="tab-content"> per view tab, so view files need no markup
function ensureViewSections(key) {
  const view = viewOf(key);
  const main = document.getElementById('mainContent');
  if (!view || !main) return;
  const cls = { brokers: 'broker-tab', mtf: 'mtf-tab' }[modeOf(key)] || '';
  view.tabs.forEach(t => {
    const id = 'tab-' + viewTabId(key, t.id);
    if (document.getElementById(id)) return;
    const section = document.createElement('section');
    section.className = 'tab-content ' + cls;
    section.id = id;
    main.appendChild(section);
  });
}

// Builds each mode's pill and reveals the switch, with a button for each mode
// that has views; without any registered view it does nothing and the
// dashboard stays exchanges-only
function initModeSwitch() {
  const sw = document.getElementById('modeSwitch');
  if (!sw) return;
  let any = false;
  Object.keys(VIEW_MODES).forEach(mode => {
    const keys = modeKeys(mode);
    const btn = sw.querySelector(`.mode-btn[data-mode="${mode}"]`);
    const pill = document.getElementById(VIEW_MODES[mode].pill);
    if (btn) btn.hidden = !keys.length;
    if (!keys.length || !pill) return;
    any = true;
    pill.innerHTML = keys.map(k => {
      const view = viewOf(k);
      return `<button type="button" class="exchange-btn" data-exchange="${escHtml(k)}">${escHtml(view.pill || view.label)}</button>`;
    }).join('');
    pill.querySelectorAll('.exchange-btn').forEach(bindExchangeButton);
  });
  if (!any) return;
  sw.querySelectorAll('.mode-btn').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  sw.hidden = false;
  syncModeSwitch();
}

// body.mode-<mode> (style.css shows that mode's pill and hides the exchange-only
// header parts) and the switch's state
function syncModeSwitch() {
  const mode = modeOf(currentExchange);
  Object.keys(VIEW_MODES).forEach(m => document.body.classList.toggle('mode-' + m, m === mode));
  document.querySelectorAll('#modeSwitch .mode-btn').forEach(b => {
    const on = b.dataset.mode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

// Screen readers: the selected menu item, exchange and segment button carry
// aria-current / aria-pressed, kept in step with their .active class wherever
// it is toggled (one observer instead of a call beside every toggle)
const ACTIVE_ARIA_SEL = '.nav-item, .exchange-btn, .sub-tab';
function syncActiveAria(el) {
  const on = el.classList.contains('active');
  if (el.classList.contains('nav-item')) {
    if (on) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
  } else {
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
}
function initActiveAria() {
  document.querySelectorAll(ACTIVE_ARIA_SEL).forEach(syncActiveAria);
  new MutationObserver(muts => {
    for (const m of muts) {
      if (m.type === 'attributes') {
        if (m.target.matches(ACTIVE_ARIA_SEL)) syncActiveAria(m.target);
      } else {
        m.addedNodes.forEach(n => {
          if (n.nodeType !== 1) return;
          if (n.matches(ACTIVE_ARIA_SEL)) syncActiveAria(n);
          n.querySelectorAll(ACTIVE_ARIA_SEL).forEach(syncActiveAria);
        });
      }
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
}

// Exchanges → the last exchange shown (NSE at first); another mode → the last
// view shown in it, or its first
async function setMode(mode) {
  if (mode === modeOf(currentExchange)) return;
  const target = mode === 'exchanges' ? LAST_KEY.exchanges
    : VIEW_MODES[mode] ? (viewOf(LAST_KEY[mode]) ? LAST_KEY[mode] : modeKeys(mode)[0]) : null;
  if (!target) return;
  if (glanceActive()) {   // the phone glance view covers exchanges only
    document.body.classList.remove('glance-mode');
    document.getElementById('glanceView').hidden = true;
  }
  await switchExchange(target);
}

// Header quarter / "Last Updated" for a broker or MTF view, from its meta(): { quarter,
// updated, updatedExtra (after `updated`, hidden on phones), updatedTitle }
function updateViewHeaderInfo(view) {
  let m = {};
  try { m = (view.meta && view.meta()) || {}; } catch (err) { console.error(`${view.label} meta() failed:`, err); }
  const quarter = document.getElementById('currentQuarterSpan');
  const span = document.getElementById('lastUpdatedSpan');
  if (quarter) quarter.textContent = m.quarter || '—';
  if (span) {
    span.innerHTML = '<span class="lu-label">Last Updated: </span>' + escHtml(m.updated || '—')
      + (m.updatedExtra ? `<span class="lu-extra"> · ${escHtml(m.updatedExtra)}</span>` : '');   // hidden on phones
    span.title = m.updatedTitle || '';
  }
}

// ========================
// SIDEBAR NAV BUILDER
// ========================

function buildSidebarNav(exchange) {
  const nav = document.getElementById('sidebarNav');
  const tabs = tabsFor(exchange);
  // Phones only (CSS hides it above 640 px): back to the glance view
  const glance = `<button class="nav-item nav-item--glance" data-glance="1" aria-label="At a glance">
      ${NAV_ICONS.glance}
      At a glance
    </button>`;
  nav.innerHTML = glance + tabs.map((t, i) =>
    `<button class="nav-item${i === 0 ? ' active' : ''}" data-tab="${t.id}" aria-label="${t.label}">
      ${NAV_ICONS[t.icon]}
      ${t.label}
    </button>`
  ).join('');
  nav.querySelector('[data-glance]').addEventListener('click', () => {
    document.getElementById('sidebarOverlay').classList.remove('open');
    enterGlance(true);
  });
  attachTabListeners();
}

// ========================
// TAB NAVIGATION
// ========================

function attachTabListeners() {
  document.querySelectorAll('.nav-item[data-tab]').forEach(btn => {
    btn.addEventListener('click', e => {
      const tab = btn.dataset.tab;
      // A tab the viewer picks from the menu leaves the glance view; the
      // programmatic first-tab click after a load keeps it.
      if (e.isTrusted && glanceActive()) {
        document.body.classList.remove('glance-mode');
        document.getElementById('glanceView').hidden = true;
        updateHeaderExchange(currentExchange);
      }
      closeRxDrawer();
      document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
      const tabEl = document.getElementById('tab-' + tab);
      if (tabEl) tabEl.classList.add('active');
      const titles = titlesFor(currentExchange);
      // Phones show the menu's short name; the long title wraps nothing useful into an ellipsis there
      const long = titles[tab] || tab, short = btn.textContent.trim();
      document.getElementById('headerTitle').innerHTML = short && short !== long
        ? `<span class="ht-long">${escHtml(long)}</span><span class="ht-short">${escHtml(short)}</span>` : escHtml(long);
      if (glanceActive()) {
        document.getElementById('headerTitle').textContent = 'At a glance';
        updateHeaderExchange(GLANCE_EX);
        btn.classList.remove('active');
        document.querySelector('.nav-item[data-glance]')?.classList.add('active');
      }
      // Flag mixed snapshots for this view, then refetch anything it uses that has gone stale
      updateSnapshotNotice();
      checkDataFreshness();
      // Close mobile nav
      document.getElementById('sidebar').classList.remove('open');
      document.getElementById('sidebarOverlay').classList.remove('open');
      // Resize charts after tab switch: wrappers first (charts built while
      // hidden only got their minimum height), then the charts
      setTimeout(() => {
        resizeChartWrappers();
        Object.values(charts).forEach(c => { if (c && c.resize) c.resize(); });
        // Redesigned tabs redraw their charts now that the canvas has its real size
        RX_TAB_REFRESH[tab]?.();
        // A broker or MTF view hears which of its tabs is shown (its own tab id)
        const view = viewOf(currentExchange);
        if (view && view.onShow) {
          try { view.onShow(tab.slice(viewTabId(currentExchange, '').length)); } catch (err) { console.error(`${view.label} onShow failed:`, err); }
        }
      }, 50);
    });
  });
}

// Sub-tabs — use event delegation since content is dynamic
document.addEventListener('click', function(e) {
  const btn = e.target.closest('.sub-tab');
  if (!btn) return;
  const st = btn.dataset.subtab;
  if (!st) return;
  const container = btn.closest('.tab-content');
  // Deactivate siblings
  btn.parentElement.querySelectorAll('.sub-tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  // Find the correct scope for sub-content toggling
  const scope = container;
  if (!scope) return;
  scope.querySelectorAll('.sub-content').forEach(c => c.classList.remove('active'));
  const target = document.getElementById('subtab-' + st);
  if (target) target.classList.add('active');
  setTimeout(() => {
    resizeChartWrappers();
    Object.values(charts).forEach(c => { if (c && c.resize) c.resize(); });
  }, 50);
});

// Mobile nav
document.getElementById('mobileNavToggle').addEventListener('click', () => {
  document.getElementById('sidebar').classList.toggle('open');
  document.getElementById('sidebarOverlay').classList.toggle('open');
});
document.getElementById('sidebarOverlay').addEventListener('click', () => {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebarOverlay').classList.remove('open');
});

// ========================
// EXCHANGE SWITCHER
// ========================

function initExchangeSwitcher() {
  document.querySelectorAll('.exchange-btn').forEach(bindExchangeButton);
}

// An exchange or broker pill button (data-exchange holds its key)
function bindExchangeButton(btn) {
  btn.addEventListener('click', async () => {
    const exchange = btn.dataset.exchange;
    // In the glance view a single exchange only changes the glance's own switch
    if (glanceActive() && !COMBINED_VIEWS[exchange] && !isViewKey(exchange)) {
      document.getElementById('sidebar').classList.remove('open');
      document.getElementById('sidebarOverlay').classList.remove('open');
      GLANCE_EX = exchange;
      updateHeaderExchange(exchange);
      renderGlance();
      return;
    }
    if (glanceActive()) {
      document.body.classList.remove('glance-mode');
      document.getElementById('glanceView').hidden = true;
    }
    if (exchange === currentExchange) return;
    document.querySelectorAll('.exchange-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    await switchExchange(exchange);
  });
}

// Phones/tablets hide the sidebar, so the header carries a badge naming the
// current exchange (same label as its switcher button).
function updateHeaderExchange(exchange) {
  const badge = document.getElementById('headerExchange');
  const btn = document.querySelector(`.exchange-btn[data-exchange="${exchange}"]`);
  if (badge) badge.textContent = btn ? btn.textContent.trim() : exchange.toUpperCase();
}

let switchSeq = 0;          // latest exchange load; an older one still in flight yields to it
let shownExchange = null;  // last exchange whose views were built, for "Back to …" after a failed load

// Loads an exchange and builds its views. A switch made while this one is
// still loading takes over (the older load never touches the page). If the
// data cannot be loaded, the overlay says so and offers Retry, and a way back
// to the exchange shown before, instead of spinning forever. Resolves to true
// once the views are built.
async function switchExchange(exchange) {
  closeRxDrawer();
  const seq = ++switchSeq;
  const owns = () => seq === switchSeq;
  const view = viewOf(exchange);   // a broker or MTF key loads through its view
  showLoading(exchange);
  // Destroy all existing charts
  Object.values(charts).forEach(c => { if (c && c.destroy) c.destroy(); });
  Object.keys(charts).forEach(k => delete charts[k]);
  currentExchange = exchange;
  LAST_KEY[modeOf(exchange)] = exchange;
  syncModeSwitch();
  document.querySelectorAll('.exchange-btn').forEach(b => b.classList.toggle('active', b.dataset.exchange === exchange));
  updateHeaderExchange(exchange);
  // Update sidebar nav
  buildSidebarNav(exchange);
  // Show/hide exchange-specific content sections
  toggleExchangeContent(exchange);
  if (view) {
    ensureViewSections(exchange);
    try {
      await view.load(owns);
      if (!owns()) return false;
      view.build();
    } catch (err) {
      console.error(`Loading ${view.label} failed:`, err);
      if (owns()) showLoadError(exchange, err);
      return false;
    }
    updateViewHeaderInfo(view);
  } else {
    try {
      if (!await loadExchangeData(exchange, owns)) return false;
    } catch (err) {
      console.error(`Loading ${exchange} failed:`, err);
      if (owns()) showLoadError(exchange, err);
      return false;
    }
    // Update header info
    updateHeaderInfo();
    // Build all visualizations
    rebuildAll();
  }
  shownExchange = exchange;
  hideLoading();
  // Activate first tab
  const firstNavItem = document.querySelector('.nav-item[data-tab]');
  if (firstNavItem) firstNavItem.click();
  return true;
}

// The loading overlay's failure state: what failed, Retry, and (after a
// switch) Back to the exchange shown before.
function showLoadError(exchange, err) {
  const overlay = document.getElementById('loadingOverlay');
  const name = viewLabel(exchange);
  const status = err && err.status ? ` (HTTP ${err.status})` : '';
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  document.getElementById('loadingText').textContent = offline
    ? `Couldn't load ${name} data: you appear to be offline.`
    : `Couldn't load ${name} data${status}. The data files may be updating; try again in a moment.`;
  const actions = document.getElementById('loadingActions');
  const back = shownExchange && shownExchange !== exchange ? shownExchange : null;
  actions.innerHTML = `<button type="button" class="loading-btn loading-btn--primary" data-act="retry">Retry</button>`
    + (back ? `<button type="button" class="loading-btn" data-act="back">Back to ${escHtml(viewLabel(back))}</button>` : '');
  actions.hidden = false;
  actions.querySelector('[data-act="retry"]').onclick = () => switchExchange(exchange);
  if (back) actions.querySelector('[data-act="back"]').onclick = () => switchExchange(back);
  overlay.classList.add('visible', 'is-error');
  actions.querySelector('[data-act="retry"]').focus();
}

function toggleExchangeContent(exchange) {
  const isNSE = exchange === 'nse';
  const isBSE = exchange === 'bse';
  const isMCX = exchange === 'mcx';

  const show = (id, visible) => {
    const el = document.getElementById(id);
    if (el) el.style.display = visible ? '' : 'none';
  };

  // NSE-only sections
  show('nseSegmentContent',   isNSE);
  show('nseTemporalContent',  isNSE);
  show('nseAdvancedContent',  isNSE);
  show('nseExecExtras',       isNSE);
  show('nsePredictionContent', isNSE);
  show('nseValuationContent', isNSE);
  show('nseIntradayContent',  isNSE);
  show('nse-share-inner',     isNSE);

  // BSE-only sections
  show('bseSegmentContent',   isBSE);
  show('bseQuarterlyContent', isBSE);
  show('bseMonthlyContent',   isBSE);
  show('bseExecExtras',       isBSE);
  show('bsePredictionContent', isBSE);
  show('bse-share-inner',     isBSE);
  show('bseIntradayContent',  isBSE);

  // MCX-only sections
  show('mcxPredictionContent', isMCX);
  show('mcx-share-inner',      isMCX);
  show('mcxValuationContent',  isMCX);

  // BSE-only (continued)
  show('bseValuationContent',  isBSE);

  // Market share panel — visible for nsebse (NSE+BSE) and all (NSE+BSE+MCX)
  show('marketSharePanel', exchange === 'nsebse' || exchange === 'all');
}
