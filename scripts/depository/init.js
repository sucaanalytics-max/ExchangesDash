// The CDSL site's init(): scripts/build_depository_site.py puts it in place of init() in dashboard/js/99-init.js
// (startDashboard, the load check, is kept as is). One view, the CDSL model, its tabs straight under the sidebar's CDSL
// heading, with no pill (AB, 6 Dec 2026). The daily transaction tracker ('cdsl', js/30-brokers.js) is not a view of its
// own here: its three pages sit inside the Transaction income tab (cdslVTrkInTab in js/35-cdsl.js). Other broker views are
// dropped before the switch is built; exchange and MTF scripts are not loaded at all.
const DEPOSITORY_VIEWS = ['cdsl-model'];
const DEPOSITORY_PILLS = { 'cdsl-model': 'CDSL' };

async function init() {
  const views = VIEW_MODES.brokers.views;
  const kept = {};
  DEPOSITORY_VIEWS.forEach(id => { if (views[id]) kept[id] = Object.assign(views[id], { pill: DEPOSITORY_PILLS[id] }); });
  VIEW_MODES.brokers.views = kept;
  initActiveAria();
  initModeSwitch();
  document.getElementById('modeSwitch').hidden = true;   // one mode only
  document.getElementById('brokerPill').hidden = true;   // one view only
  await switchExchange('broker:' + DEPOSITORY_VIEWS[0]);
}
