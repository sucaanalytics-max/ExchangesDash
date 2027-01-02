# Brokers in ExchangesDash

How the Brokers views from `abiyani-tools/brokersdashboard` reach the dashboard, and the rules a
Brokers pull request follows. Read the repository's `CLAUDE.md` too.

## How changes flow

1. Fork `sucaanalytics-max/ExchangesDash`, branch from `main`, and open a pull request against
   `main`. Use one PR per change, and keep it small enough to review.
2. CI runs `checks.yml` (unit tests, the dashboard JS load check, take-rate and expiry checks).
   Vercel previews of fork PRs wait for the owner to authorise them in Vercel.
3. The owner reviews and merges. Nothing reaches the live dashboard before that. A merge deploys
   on Vercel by itself, because human commits build; only the bots' data commits are skipped.
4. Never edit `dashboard/data/*.json` or `data/*.json`: the bots rewrite them on `main` every few
   minutes.

The engine, its Supabase project (`everjfpbnlbcpuarnhob`) and its daily job stay in
`abiyani-tools/brokersdashboard`. ExchangesDash only shows the results and copies the tables
(see "Data" below).

## The Exchanges | Brokers switch

The sidebar has an **Exchanges | Brokers | MTF** switch (MTF is the exchanges' margin trading books,
`js/40-mtf.js`, registered the same way with `registerModeView('mtf', …)`; it does not affect broker
views). In Brokers mode, a pill of brokers replaces the
NSE/BSE/MCX pill, and the exchange-only header parts are hidden: the revenue banner, the Fees
toggle, the Report/Mobile buttons and the phone "At a glance" view. The Brokers button stays hidden
until at least one broker view registers.

A broker view is a classic script that registers itself when it loads:

```js
// dashboard/js/30-brokers.js
registerBrokerView({
  id: 'angel',                          // [a-z0-9-]+, unique
  label: 'Angel One',                   // pill button, header badge, sidebar logo
  tabs: [                               // sidebar tabs; icon is a NAV_ICONS key (revenue, prediction, temporal, share, advanced)
    { id: 'summary', label: 'Summary', icon: 'revenue' },
    { id: 'pat', label: 'PAT Predictor', icon: 'prediction' },
  ],
  titles: { summary: 'Angel One: Revenue Summary' },   // optional; default "<label>: <tab label>"
  load: async owns => { /* fetch('/api/brokers?...'); once owns() is false, touch nothing */ },
  build: () => { brokerSection('angel', 'summary').innerHTML = '…'; },
  onShow: tab => { /* optional: tab 'summary' or 'pat' is now visible; resize or redraw its charts */ },
  meta: () => ({ quarter: 'Q3 FY 2027', updated: '30 Oct 2026' }),   // optional: header text
});
```

Tab names, order and icons follow the Exchanges sidebar where a tab does the same job, so the
modes read alike: Revenue Summary (`summary`), Daily Revenue (`daily`), PAT Predictor (`pat`, in the
Revenue Predictor's slot), Regression (`price`), Valuation Model (`val`), then the broker-only F&O vs
Exchanges (`fo`) and Calibration (`calib`). Keep that when adding or renaming a tab; tab ids stay as
they are.

The shell lives in `dashboard/js/00-core.js` ("BROKERS MODE"). It handles the rest:
- It creates one `<section class="tab-content">` per tab, `brokerSection(id, tab)` returns it, and
  the view needs no markup in `index.html`.
- It shows the loading overlay while `load()` runs. If `load()` or `build()` throws, it shows
  Retry and "Back to …". A switch made while a view is still loading wins: `owns()` turns false.
- Charts put in the shared `charts` object (key them `brk-<id>-…`) are destroyed when the viewer
  switches away, and resized when a tab is shown.

## Rules for a Brokers PR

- **Files:** new code goes in new files, named so they load after the exchange tabs and before
  `99-init.js`: `dashboard/js/30-brokers.js`, `31-brokers-price.js`, … `33-brokers-pat.js`, `34-brokers-valuation.js`.
  (`35-brokers-clients.js` is the All brokers page: NSE's published active clients, not the engine's
  tables, so the rules on data access and numbers below do not apply to it. `36-brokers-inputs.js` saves the brokers'
  inputs for everyone.) Each needs its
  `<script src="./js/NN-….js"></script>` tag in `index.html`, in name order. Styles go in a
  separate CSS file linked from `index.html`. No changes to `00-core.js`/`01-data.js` should be
  needed; if one is, explain it in the PR.
- **Classic scripts, one global scope:** no modules, no build step, no Next.js. Two files may not
  declare the same top-level name, so prefix yours (`brk…`, `BRK_…`). Top-level code may only use
  what earlier files declare. `tests/test_dashboard_js.py` checks all of this.
- **Data access:** read through a serverless proxy, `dashboard/api/brokers.js`, with the
  publishable key from the Vercel environment variable `BROKERS_SUPABASE_KEY`. Never put a key in
  the browser code. Set `Cache-Control` (`s-maxage`) **identically** in the function and in
  `dashboard/vercel.json`, and never add cache-busting query parameters to `/api/*` URLs.
- **Numbers:** the front end shows what the engine published (`sb_summary_cells`,
  `sb_daily_revenue`, `sb_calibration`). It never re-computes ADR. The Summary's blocks are laid out as the exchange
  Revenue Summary's (30 Dec 2026): 2 financial years, 4 quarters and 3 months, each row with its own drop-down that
  stays in step across the panels, then Avg 6M and the six Week rows. Each value is the period's own published cell; the
  page derives only the `% chg` ((first row − this row) ÷ this row), Last 10 Days (the mean of the published last 5 and
  previous 5), `vs 45D` for Last 10 and Last 20 Days (÷ the published last 45; the engine gives Last 5 Days' only), Mon–Fri Avg (the mean of the five published weekday figures) and the `Exp` counts (days on which NSE's or
  BSE's weekly index expiry fell, over the run's daily rows; Muhurat, DR-test and weekend sessions out, except
  for MTF, as in the engine's averages). `tests/test_brokers_summary.py` covers them. Another exception: when the reader
  edits the PAT Predictor's inputs (QoQ growth of broking ADR and of MTF ADR, two inputs since 13 Nov 2026, and
  FY29's own pair since 8 Dec 2026, which compound from Q4 FY28 and move only the FY29 column; P/E;
  discount rates; from 8 Dec 2026 FY29 is valued beside FY28 at FY28's P/E, its price discounted two years to
  FY27, ÷ (1 + discount)², then to today, and the Valuation tab's ADR method takes FY29's target when the run
  publishes it, FY28's before), `patRecompute` in
  `33-brokers-pat.js` re-runs the engine's PAT recompute (a port of its `src/engine/pat_kit.py`)
  from the kit rows the engine publishes in `sb_pat_lines`, and the Valuation Model tab re-weights its ADR
  method with it; at the defaults it must reproduce the published lines (checked on load), and
  `tests/test_broker_pat.py` runs it on the engine's vectors (`tests/fixtures/pat_vectors_*.json`). The Valuation
  Model tab (laid out as the exchanges' since 10 Dec 2026) computes its Regression and Ratio rows on the page: `brkValFit` in
  `34-brokers-valuation.js` fits close on the 45-day ADR, and the mean and SD of close ÷ 45-day ADR, over the engine's
  published daily series (`sb_valuation_lines` section `series`; it never re-computes ADR), from the inputs' "Regression
  data from" date. Over every published day it must reproduce the engine's 'all' fit (slope, intercept, ratio mean and SD,
  days, and the standard error where the run publishes it), checked on load (`brkValFitCheck`). If it does not, the tab says so and shows the engine's own lines
  instead (`brkValEngineFit`: its published fit with Base ∓ its standard error, or ∓ the band on runs before 10 Dec 2026; no
  Regression and Ratio without them), with the SD
  levels and data-from date off until it does. Otherwise Bear / Base / Bull follow
  the SD levels the reader picks (`brkValRegression`: Base = fitted price + k × the fit's standard error, Bear / Bull ∓
  j × it; `brkValRatio`: (mean + k × SD ∓ j × SD) × ADR; mean, ± 1 SD by default, when both rows equal the
  engine's published lines: from 10 Dec 2026 the engine publishes the regression's standard error (`inputs` line `se`)
  and its Bear / Bull are Base ∓ it, in place of the workbook's ∓ 10 % on the slope term). Each table's weighted average is the exchanges' `valuationTriangulate` (Σ weight × price ÷ Σ weight over the
  methods with a value) at the reader's weights, by default the published ones; the ADR estimate defaults to the
  published `adr_now`. `tests/test_broker_pat.py` checks these on a published Groww run. The inputs of both tabs
  are saved for everyone with the exchanges' PIN and panel (since 2 Jan 2027, `36-brokers-inputs.js`): one set per broker,
  in the `valuation_inputs` row of its broker id, read in three layers: the run's published defaults, the saved row over
  them, then this browser's own unsaved edits (`brk_valuation_inputs_v1`). A save adds this browser's edits to what is saved,
  and an edit back to the published default (an ADR estimate: as shown, to 2 decimals) takes that input out again, so it
  follows each run; a saved input nobody edited stays, even if equal to this run's default. Before it is sent, the page
  re-reads the latest run and refuses a save whose defaults have changed since the page loaded (`brkStaleDefaults`). Edits
  that are switched off (the page's fit or the PAT model does not reproduce the engine's) are left out of a save, named in
  the panel and kept in the browser. The three weights, and the three P/Es, are saved together or
  not at all; a saved ADR estimate carries its quarter (`adrQ`) and is flagged once that quarter is over. A newer save
  drops the browser's older edits of that broker and says so (`brk_valuation_inputs_base_v1`); while there are edits on the
  PAT Predictor tab on show, it waits and the tab offers "Use theirs" or saving over it (`brkPatHolds`). The strip marks a
  broker whose PAT inputs cannot be applied. The engine never reads a
  save. A new PAT-model broker needs its id in `BROKERS` (`dashboard/api/valuation-inputs.js`) and in both tables' checks. Motilal Oswal has a Valuation
  tab without a PAT model (`val: true` in `BRK_VIEWS`): it shows only the consolidated P/B the engine publishes in
  `sb_valuation_lines` (sections `pb`, `pb_bands`, `pb_book`), with mean ± 1 / 2 SD bands per period (3M, 6M, 1Y, 2Y, 3Y,
  since Apr 2025; every period in one table on one scale, and a toggle over the chart, 3Y by default); the page draws the bands from the published mean and SD and
  computes nothing else. A broker with both draws the P/B panel under its other charts. The summary view also returns each
  panel's last data day (`through`); the run bar shows MTF's, and a panel whose data ends before the
  run's as-of date is flagged (the engine has published runs whose MTF stopped days early). The Regression tab
  (`31-brokers-price.js`) fits price on the published ADR in the browser with the exchanges' own `computeShareModel`
  (`js/13-regression.js`; no ADR is re-computed), per period (3M–5Y), and from 10 Dec 2026 shows that fit's A/B as the
  exchanges' Regression tab does: close ÷ the period's regression price, mean and ±1σ / ±2σ over the in-fit days (a DMA
  that includes projected ADR is drawn, not counted), today's A/B and z (`brkAbSummary`), as a KPI, a chart and four
  columns of "Relationship by period"; hidden, with the reason, where the period has no fair value. The tab opens on 1Y
  (or the longest shorter period covered), or, when that fit has no fair value, on the longest covered period that has
  one, with a note saying why (`brkDefaultPeriod`). Its Range also has "Since Mar 25", as BSE's, and a custom start
  date; a date before the broker's first paired close starts there, with a note. Use the Indian FY (Apr–Mar),
  ₹ Cr, and `quarterSortKey` to sort quarters.
- **Checks before opening the PR:**
  - `python3 -m unittest discover -s tests`
  - `for f in dashboard/js/*.js; do node -e "new (require('vm').Script)(require('fs').readFileSync('$f','utf8'))" || echo "$f"; done`
  - a look at the page at 1440 px and 390 px (serve `dashboard/` with `python3 -m http.server`;
    `/api/*` needs stubbing locally).
- **Schema changes:** tell the owner before changing an `sb_*` table's columns or adding a table.
  The copy in our lake (below) needs the same change.

## Data: MTF

Exchange-wide margin trading (MTF) books are published daily, without a key, at
`https://raw.githubusercontent.com/sucaanalytics-max/ExchangesDash/main/dashboard/data/mtf_daily.json`:
`nse` (opening, fresh, liquidated, closing book per reporting date), `bse` (amount financed) and
`combined` (their sum, on dates both published), in ₹ Cr. `mtf_stocks_latest.json` has the latest day
per security. Rows are keyed on the reporting date; each exchange publishes a day the next trading
day, so the latest date trails the exchange data by one session.

`nse_mtf_daily.json`, beside it, is NSE's closing book alone in the shape the engine's
`src/live/refresh_market.py` already reads for `mtf_industry/book_cr`: `{"daily": [{"date", "book_cr"}]}`.
It is the same figure as `codex_public_nse_mtf_daily.closing_outstanding_cr` (it matches the engine's four
check values), needs no key, and has every NSE reporting date the pipeline holds (back to April 2021 once the backfill has run). Until
it existed the engine's industry book stopped at 19 Oct 2026 (the view answered 401 to its key), so
Angel One's and Motilal Oswal's MTF, and with them Consolidated ADR and the Price tab's latest close,
stopped there too. If the engine reads the view again: new-style keys (`sb_publishable_…`) go in the
`apikey` header only; sent as `Authorization: Bearer`, a key that is not a JWT is refused.

## Data: one lake

The dashboard reads the broker results from the brokers-dashboard project through
`/api/brokers`. Separately, `scripts/brokers_mirror.py` (workflow `brokers-mirror.yml`, weekdays
at 15:02 and 23:32 UTC, started by Vercel Cron; the engine's job is due at 14:17 UTC but runs on
GitHub's schedule, which is often hours late) copies the `sb_*` tables that the publishable key
can read into the ExchangesDash Supabase project (NSE-BSE), with the same names and columns.
`brokers_mirror_schema.sql` defines the copies. Their schema endpoint refuses the publishable key,
so `--emit-ddl` cannot generate that file; it comes from the brokers team's catalog (#36, 3 Nov
2026: 8 tables; `sb_pat_lines`, the PAT model's output, from their 5 Nov 2026 migration, created there on
6 Nov and here on 7 Nov; `sb_valuation_lines`, the valuation's output, defined on #75, created there on 9 Nov
and here on 10 Nov). Create a new table's copy
only once the table exists on their side: the mirror copies every `sb_*` table that exists here, and one
their side lacks fails every run. The copies keep their columns, types and primary keys, but not their foreign keys
or CHECK constraints, because the mirror loads tables in name order.

- Each run copies only what changed. A table whose primary key includes `run_id` (`sb_calibration`,
  `sb_daily_revenue`, `sb_summary_cells`, `sb_pat_lines`, `sb_valuation_lines`)
  reads only the runs our `sb_runs` lacks or holds in a different state (one that has finished since),
  plus each broker and mode's latest successful run on either side, and upserts only rows that differ
  from the copy. This relies on how the engine writes: `src/live/publish.py` inserts a run's
  calibration, daily and summary rows before marking it `success` and never touches them after, while
  `run_pat.py` upserts `sb_pat_lines` / `sb_valuation_lines` into the latest successful live run after
  it has finished, and again on a later day while no newer run exists. If the engine ever rewrites an
  older run, or deletes rows inside a run, tell the ExchangesDash owner: the copy would need a full
  resync. A run deleted from `sb_runs` there is deleted from every copy here (at most 20 % of the runs
  at once).
- `sb_runs` is copied whole, after the run-keyed tables, and records which runs are copied: when one
  run-keyed table fails, new runs stay out of it and are read again on the next run. `sb_brokers`,
  `sb_calendar`, `sb_broker_daily` and `sb_share_prices` are copied whole each run.
- A full resync (`brokers-mirror.yml` run by hand with mode `full`, or `brokers_mirror.py --full`)
  re-reads and re-upserts every row of every table.
- A column change on the brokers side makes that table's copy stop with an error until the copy's
  definition is updated.
- While their schema endpoint is closed, a new table on their side is not detected. The brokers
  team announces new tables on the PR, and the copy's definition is added to
  `brokers_mirror_schema.sql`.
