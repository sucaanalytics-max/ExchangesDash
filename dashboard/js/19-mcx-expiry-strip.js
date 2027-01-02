// dashboard/js/19-mcx-expiry-strip.js — the strip of coming options expiries at the top of the MCX view's
// Commodities and Competition tabs: MCX's four commodities, and NSE's crude oil and natural gas.
// index.html loads dashboard/js/*.js in name order as classic scripts sharing one global scope.
//
// MCX's dates are MCX_OPTIONS_EXPIRIES (19-mcx-commodity-overview.js); NSE's are `nse_expiries` in
// data/nse_commodity_daily.json, the dates its own latest bhavcopy lists.

const MEX_NSE = [['crude', 'CRUDEOIL'], ['natgas', 'NATURALGAS']];
// Sessions each side of an expiry compared, and how many past expiries the median needs and uses
const MEX_SPAN = 5;
const MEX_MIN = 4;
const MEX_MAX = 8;

// The next expiry of each: [{ ex, und, date, n }], soonest first; n = sessions from `today` (0 = today).
// A commodity whose list has run out has date null and comes last
function mexNext(doc, today) {
  const listed = (doc.nse_expiries && doc.nse_expiries.dates) || {};
  const one = (ex, und, dates) => {
    const date = (dates || []).find(d => d >= today) || null;
    return { ex, und, date, n: date ? mcoOpenDays(today, date) : null };
  };
  return MCL_COMMODITIES.map(u => one('MCX', u, MCX_OPTIONS_EXPIRIES[u]))
    .concat(MEX_NSE.filter(([, s]) => listed[s]).map(([u, s]) => one('NSE', u, listed[s])))
    .sort((a, b) => (a.date || '9').localeCompare(b.date || '9'));
}

// The usual change in a commodity's revenue after an expiry: the MEX_SPAN sessions after it against the
// MEX_SPAN up to and including it, median over the last MEX_MAX expiries. null with under MEX_MIN
function mexAfter(dates, vals, expiries) {
  const i = dates.length - 1;
  const seen = mcoAnchors(dates, (expiries || []).filter(e => e <= dates[i]))
    .filter(z => z - MEX_SPAN + 1 >= 0 && z + MEX_SPAN <= i).slice(-MEX_MAX);
  if (seen.length < MEX_MIN) return null;
  return mcoMedian(seen.map(z => mcoMean(vals.slice(z + 1, z + 1 + MEX_SPAN)) / mcoMean(vals.slice(z - MEX_SPAN + 1, z + 1)) - 1));
}

// The part of NSE's premium in a commodity that came on its expiry day and the session before, over NSE's
// last full crude expiry cycle
function mexNsePart(doc, und) {
  const days = ccDays(doc), done = ccCycles(doc.daily || [], days).filter(c => c.done);
  if (!done.length) return null;
  const rows = done[done.length - 1].rows, all = ccSum(rows, 'nse', und, 'prem');
  return all ? ccExpirySum(rows, ccExpiryWindow(doc.daily || []), und, 'prem') / all : null;
}

function mexStripHTML(doc, mcxDaily, today) {
  const rows = mcoRows(doc.daily, mcxDaily, 'total'), dates = rows.map(r => r.date);
  const items = mexNext(doc, today).map(x => {
    const day = x.date && new Date(`${x.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '');
    const when = !x.date ? 'not listed yet' : x.date === today ? 'today' : x.n === 1 ? 'next session' : `in ${x.n} sessions`;
    let note = '';
    if (x.ex === 'MCX') {
      const d = dates.length ? mexAfter(dates, rows.map(r => r.by[x.und]), MCX_OPTIONS_EXPIRIES[x.und]) : null;
      if (d != null) note = `revenue usually <b>${mcoPct(d)}</b> after`;
    } else {
      const part = mexNsePart(doc, x.und);
      if (part != null) note = `brings <b>${fmtNum(part * 100, 0)} %</b> of its premium`;
    }
    return `<li class="mex-i${x.date && x.n <= 1 ? ' mex-near' : ''}">
      <span class="mex-n"><i class="mex-ex mex-${x.ex.toLowerCase()}">${x.ex}</i>${escHtml(ccLabel(doc, x.und))}</span>
      <span class="mex-d">${day || '—'}</span><span class="mex-w">${when}</span>${note ? `<span class="mex-w">${note}</span>` : ''}</li>`;
  }).join('');
  return rxPanel({ title: 'Next options expiries', cls: 'mex', body: `<ol class="mex-l">${items}</ol>`,
    foot: `MCX: a commodity's revenue in the ${MEX_SPAN} sessions after expiry against the ${MEX_SPAN} up to it, median of the last ${MEX_MAX}. NSE: what came on expiry day and the session before in its last full crude cycle.` });
}

// Fills every strip on the page (.mex-slot). Called by the two tabs once the commodity file is loaded
function drawMexStrips() {
  const doc = CC_DATA.doc;
  if (!doc || currentExchange !== 'mcx') return;
  const html = mexStripHTML(doc, DATA.daily_all || [], istDateOf());
  document.querySelectorAll('.mex-slot').forEach(el => { el.innerHTML = html; });
}
