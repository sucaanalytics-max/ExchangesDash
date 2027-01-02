# CLAUDE.md

Exchange revenue analytics for NSE, BSE and MCX: Python pipelines on GitHub Actions write JSON that a static dashboard on Vercel reads. Remediation plan and audit findings: see the "Exchange Analytics — Audit Findings and Remediation Plan" doc (phases 0–5).

This file is the map and the rules that bite. The detail is in `docs/areas/` and counts as part of these instructions: **open the area file before changing that area**, and keep it true when you change the code.

| Area | Detail |
|---|---|
| Every pipeline: schedule, sources, outputs, gotchas | `docs/areas/pipelines.md` |
| Dashboard: modes, views, tabs, JS files, serverless, caching, deploys | `docs/areas/dashboard.md` |
| Business rules in full | `docs/areas/business-rules.md` |
| Sign-in (Microsoft, `@tuskinvest.com`) | `docs/AUTH.md` |
| Brokers PRs | `docs/BROKERS_INTEGRATION.md` |
| Analyst loader, which store is current, backtest checklist | `analyst/README.md` |

## Data flow (summary)

GitHub Actions run the writers. The daily update, the mirror, the live polls and the #tex-dash-build bridge (another repo, `HUB_DISPATCH_PAT`) are dispatched on time by Vercel Cron (`dashboard/api/trigger-scheduled.js`, `trigger-live-polls.js`), because GitHub's own schedule runs hours late and is only a fallback; `SLOTS`, the `crons` in `dashboard/vercel.json` and the workflows' `schedule:` must match (`tests/test_trigger_scheduled.py`). Outputs go to `dashboard/data/` (NSE/BSE copies in `data/`) and, behind repository variables, Supabase.

| Writer (`scripts/`) | When | Writes |
|---|---|---|
| `nse_pipeline.py`, `bse_pipeline.py` | `exchange-update.yml`, 00:30 / 12:30 / 15:30 UTC Mon–Fri | `{nse,bse}_{dashboard,enriched}_data.json`, `…_data_eff.json`, Supabase `nse_daily` / `bse_daily`; NSE job also `india_vix_history.json` and `commodity_vix_history.json` (`commodity_vix.py`: FRED OVX / GVZ, CBOE VXSLV, UNG realised) |
| `mcx_pipeline.py` | same, plus MCX-only 01:45 UTC Tue–Sat and 00:30 UTC Sat–Sun | `mcx_*`, read from the separate "OctoTusk + MCX" Supabase project (`mcx_daily_revenue`, `mcx_commodity_daily`) |
| `nse_commodity_pipeline.py` | a step after `mcx_pipeline.py` | `nse_commodity_daily.json` |
| `*_share_analysis.py` | after each daily job | `*_share_analysis.json` |
| `*_live_poller.py` + `live_common.py` | `*-live.yml`, every 5 min, Mon–Fri 08:55–16:30 IST; MCX also every 15 min to 00:05 | `*_live.json`, `*_live_hourly.json`, `*_hourly_history.json`; Supabase `live_samples` (on since 4 Dec 2026; past sessions: `backfill_live_samples.py`) |
| `excel_sync.py` | after daily jobs | OneDrive Excel (append-only) |
| `mtf_pipeline.py` | `mtf-update` job each slot, plus 19:15 UTC MTF-only | `mtf_daily.json`, `mtf_stocks_latest.json`, `nse_mtf_daily.json`, `mtf_brokers.json`, `mtf_broker_live.json` |
| `participants_pipeline.py`, `participants_report.py` | `participants-update` job each slot | `participants_<source>.json`, `participants_monthly.json`, `participants_daily.json` |
| `brokers_mirror.py` | `brokers-mirror.yml`, 15:02 / 23:32 UTC, if `ENABLE_BROKERS_MIRROR` | the brokers project's `sb_*` tables into ours |
| `intraday_prices.py` | `intraday-prices.yml`, 11:47 UTC (GitHub schedule) | `data/intraday/5m/` |
| `stock_options_history.py` | `options-history.yml`, 13:30 UTC (GitHub schedule) | `data/options/` |
| `results_calendar.py` | `results-calendar.yml`, 14:47 UTC (GitHub schedule) | `results_calendar.json` |
| `futures_basis.py` | `basis-update` job each main slot | `futures_basis.json` (Futures vs Cash and Signal Tracker tabs) |
| `cash_delivery.py` | `delivery-update` job each main slot | `cash_delivery.json` (Traded Volume tab: NSE EQ / BSE delivery sums per session) |
| `active_clients.py` | `clients-update` job each main slot | `active_clients.json` (Brokers, All brokers page: NSE active clients by broker and month) |
| `signal_tree_backtest.py` | by hand | `data/signal_tree/` |

Deploys: Vercel's project root is `dashboard/`; `vercel-ignore-build.sh` skips builds for live-only and bot data commits, so the day's data goes live with the `[deploy]` commit pushed after the 15:30 UTC run, the 19:15 UTC MTF run, the 01:45 UTC MCX-only run (MCX's previous session, which closes after 15:30 UTC) and every manual run; Redeploy of the live commit always builds.

## Dashboard (summary)

`dashboard/index.html` + one vanilla-JS file per tab in `dashboard/js/` (Chart.js) + `style.css`. Classic scripts sharing one global scope, loaded in name order: a new file needs its `<script>` tag, load-time code may only use what earlier files declare, and no top-level name may be declared twice (`tests/test_dashboard_js.py`). An **Exchanges | Brokers | MTF** switch; views register with `registerModeView`. Shared helpers and the `rx*` components live in `00-core.js`; domain pieces stay with their tab. The whole dashboard is at standard rates (no fee toggle). `/api/live` and `/api/revenue` are cached at Vercel's edge, so never add cache-busting query parameters to `/api/*` URLs. `dashboard/middleware.js` puts everything behind Microsoft sign-in once `AUTH_REQUIRED` is `1` (`docs/AUTH.md`). `/api/pulse` feeds OctoTusk's Tusk Pulse page (own token, `PULSE_READ_TOKEN`). Tab-by-tab detail: `docs/areas/dashboard.md`.

## Business rules

One line each; the full rule, with dates and sources, is in `docs/areas/business-rules.md`. Read it before touching revenue, calendars, MCX, MTF, participants, regressions or the backtest.

- Indian FY runs Apr–Mar (`Q3 FY 2027` = Oct–Dec 2026). Sort quarters with `quarter_sort_key` / `quarterSortKey`, never by label.
- Every fee rate lives only in `scripts/fee_register.py` (effective-dated, ₹/Cr per side, revenue = 2 × rate × turnover); `revenue.js` keeps a JS copy checked by `check_take_rates.py`. BSE cash uses per-quarter calibrated rates: add each reported quarter to `BSE_CASH_CALIBRATED_QUARTERS`.
- NSE/BSE JSON: `…_{dashboard,enriched}_data.json` are at standard rates (what the dashboard reads): each day to 31 Dec 2026 at the rules in force on 31 Dec 2026, each day from 1 Jan 2027 at the rules in force that day (`fee_register.pricing_rule`; BSE options ₹3,550 / cash ₹300 from 1 Jan 2027), checked by `check_fee_pricing.py`; projections past a change use `forward_rule`. `…_data_eff.json` re-price at the rules then in force. Slab-era periods are flat estimates and must be labelled.
- NSE's reported quarters go in `scripts/nse_reported_pnl.py` on results day (they replace `nse_pnl`'s row); the forecast is on NSE's reported basis, including other transaction charges.
- MCX rows before 2024-09-02 are modelled (`modelled: true`) and stay out of YoY, mix comparisons and regressions. MCX `total_rev` = fut + opt; never use `total_rev_cr`.
- NSE commodity shares are per underlying, never per contract; NSE's commodity charges are never added to NSE's `total_rev`.
- Muhurat and DR-test sessions and each exchange's holidays live in `scripts/trading_calendar.py`; special sessions stay out of every average and count. Add next year's lists each December and move `HOLIDAYS_KNOWN_TO`.
- Live samples are keyed on the exchange's trade date, never the wall clock; EOD is 16:00 IST.
- Expiry rules live only in `scripts/expiry_calendar.py` (JS copies `EXPIRY_RULES` and, for MCX's listed options expiries, `MCX_OPTIONS_EXPIRIES`, checked by `check_expiry_calendar.py` and `tests/test_pulse_api.py`); a holiday moves expiry to the previous trading day.
- Activity counts (contracts, trades) ride along for downstream users; a count not published is `null`, never 0.
- Delivery % is Σ delivered ÷ Σ traded over a period (NSE: EQ series only), never a mean of daily %; a missing day is `null`.
- NSE active clients come from NSE's Report 1C, overwritten monthly: find columns by heading, date a file by its save date, join renamed brokers only through `RENAMES`; not listed is `null`, never 0.
- A known-wrong stored NSE cash turnover is fixed through `NSE_CASH_CORRECTIONS`, never by hand.
- Timestamps written by pollers are UTC with a `Z` suffix.
- MTF rows are keyed on the reporting date; bump `PARSER_VERSION` when a parser fix changes stored figures; `spike` days stay out of `combined`.
- Brokers' MTF figures come only from the broker's own documents, checked before they go in; compare the same `measure` only. Use the `broker-mtf` skill.
- Participant data is stored as each source publishes it; nothing is merged across sources.
- Share-price regressions pair each close with the revenue MA up to the previous session; a fair value needs n ≥ 60, slope t ≥ 2 and a revenue MA that moved ≥ 10 %.
- The trading-logic backtest has no look-ahead in its fits and nothing tuned on returns; its 24-config grid is fixed.
- Supabase writes are on (`ENABLE_SUPABASE_WRITES`) since the 28 Oct 2026 cutover from the old repo; every NSE/BSE row carries `pipeline_source`.

## Working here efficiently

- Do not read `dashboard/data/*.json` or `data/*.json` whole (up to ~850 KB each; `.claude/settings.json` denies Read on the generated ones, leaving the hand-edited `analyst_targets.json`, `valuation_inputs.json` and `bse_revenue_seed.csv` readable). Query them: `python3 -I -c "import json; d=json.load(open('dashboard/data/nse_dashboard_data.json')); print(d.keys())"`.
- Dashboard JS is one file per tab in `dashboard/js/`; the list of what each file holds is in `docs/areas/dashboard.md`. Open the tab's file.
- Most commits are bot data updates. For human history: `git log --invert-grep --grep='📡' --grep='📈' --grep='📊' --grep='📅'`.
- Analysts read the data through `analyst/` (`python3 -m analyst list`): a stdlib loader that flattens the published JSON and CSV into rows, pinned to one commit (a date ref gives the data as it stood then, on main's first-parent line), with caveat flags kept, never filtered. `analyst/README.md` says which store is current for each dataset and holds the backtest checklist. Supabase access is the read-only `vatsal_ro` login (`analyst_readonly_role.sql`). When a pipeline adds or renames a published file or key, update `REGISTRY` in `analyst/loader.py`; `tests/test_analyst_loader.py` fails on a missing path or participants source.
- Results day (a reported NSE/BSE quarter, a new Muhurat or DR session): follow the `results-day` skill (`.claude/skills/results-day/SKILL.md`); a broker's new MTF figure: the `broker-mtf` skill.
- Never edit committed live/data JSON by hand on a branch: bots rewrite those files on `main` every few minutes. Fix the generating code instead.
- Keep this file under 16 KB (`tests/test_claude_md_budget.py`): new detail goes in the area file, with at most a one-line rule here.

## Verify before pushing

- `python3 -m unittest discover -s tests` (tiny fixtures; also checks the dashboard JS mirrors in Node)
- `python3 scripts/check_take_rates.py`
- `python3 scripts/check_fee_pricing.py`
- `python3 scripts/check_expiry_calendar.py`
- `python3 -m pyflakes scripts/<changed>.py`
- `for f in dashboard/js/*.js; do node -e "new (require('vm').Script)(require('fs').readFileSync('$f','utf8'))" || echo "$f"; done`
- UI changes: serve `dashboard/` with `python3 -m http.server` and check in Playwright (Chromium at `/opt/pw-browsers`) at 1440 and 390 px; `/api/*` must be stubbed locally.
