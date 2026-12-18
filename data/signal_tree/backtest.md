# Trading-logic tree: walk-forward backtest

The tree, as drawn on the desk's whiteboard: each day, for each name,
  Gate 1 · revenue turning: a short ADR window against the 45-session ADR;
  Gate 2 · price cheap: on the ratio model (price ÷ 45-session revenue MA, mean ∓ σ) and/or
           below the regression line (price on the lagged MA, ∓ its standard error);
  Gate 3 · ADR model agrees: price at or below the ADR model's base (the 45-session ADR grown
           at the QoQ rate to the next FY × sessions + other income → PAT → EPS × P/E,
           discounted, as js/14-valuation.js's valuationAdrPath / valuationAdrModel);
and the ladder on the ratio: at or below bear (−1σ) buy futures, between bear and base sell a
put, at base sell a covered call, between base and bull cut the futures, at bull (+1σ) exit or,
with revenue also below the 45-day, go short. A 30 % override lets a long through when the short
window beats the 45-day by 30 % even if price is not cheap (up to +0.5σ).

**Caveat.** Not point-in-time: every day uses today's valuation_inputs.json for Gate 3 (P/E, the next FY's other income, PAT margin, sessions and both discount rates) and for the fit's start date (regression_from, an analyst's later choice). The price and revenue fits use only sessions before each day, but these inputs were set later, so results before they were set are not a clean out-of-sample test.

## BSE

Fit from 2025-01-01; first signal 2025-03-05, first day with bands and option data 2025-06-05, last 2026-12-10; 504 days of NSE option data.

Elasticity of price to the 45-session ADR: log–log slope 0.675 (ratio model assumes 1; the linear regression implies 0.745 at today's MA).

| Config | Trades | Episodes | Win % | Mean % | Sum % | Worst % | Train n / sum % | Test n / sum % |
|---|---|---|---|---|---|---|---|---|
| 10d-T10-and-not_falling | 5 | 5 | 80.0 | 25.0 | 125.01 | -4.13 | 4 / 102.58 | 1 / 22.44 |
| 2w-T10-and-not_falling | 6 | 5 | 83.3 | 18.07 | 108.44 | -4.13 | 4 / 97.39 | 2 / 11.06 |
| 10d-T10-ratio-not_falling | 7 | 7 | 71.4 | 15.35 | 107.46 | -5.42 | 4 / 102.58 | 3 / 4.89 |
| 10d-T10-or-not_falling | 7 | 7 | 71.4 | 15.35 | 107.46 | -5.42 | 4 / 102.58 | 3 / 4.89 |
| 10d-T10-and-rising | 5 | 5 | 80.0 | 20.66 | 103.28 | -4.13 | 4 / 80.85 | 1 / 22.44 |
| 2w-T10-ratio-not_falling | 7 | 7 | 71.4 | 14.59 | 102.16 | -5.53 | 4 / 97.39 | 3 / 4.77 |
| 2w-T10-or-not_falling | 7 | 7 | 71.4 | 14.59 | 102.16 | -5.53 | 4 / 97.39 | 3 / 4.77 |
| 10d-T20-and-not_falling | 6 | 6 | 83.3 | 15.59 | 93.56 | -4.13 | 5 / 71.12 | 1 / 22.44 |
| 10d-T10-ratio-rising | 6 | 6 | 83.3 | 14.47 | 86.85 | -4.13 | 4 / 80.85 | 2 / 6.0 |
| 10d-T10-or-rising | 6 | 6 | 83.3 | 14.47 | 86.85 | -4.13 | 4 / 80.85 | 2 / 6.0 |
| 10d-T20-ratio-not_falling | 7 | 7 | 85.7 | 11.63 | 81.43 | -4.13 | 5 / 71.12 | 2 / 10.31 |
| 10d-T20-or-not_falling | 7 | 7 | 85.7 | 11.63 | 81.43 | -4.13 | 5 / 71.12 | 2 / 10.31 |
| 2w-T20-and-not_falling | 7 | 6 | 85.7 | 11.0 | 76.99 | -4.13 | 5 / 65.93 | 2 / 11.06 |
| 2w-T20-ratio-not_falling | 7 | 7 | 85.7 | 10.89 | 76.24 | -4.13 | 5 / 65.93 | 2 / 10.31 |
| 2w-T20-or-not_falling | 7 | 7 | 85.7 | 10.89 | 76.24 | -4.13 | 5 / 65.93 | 2 / 10.31 |
| 2w-T10-and-rising | 6 | 5 | 83.3 | 11.0 | 66.01 | -4.13 | 5 / 61.35 | 1 / 4.66 |
| 2w-T10-ratio-rising | 7 | 6 | 71.4 | 9.23 | 64.6 | -4.13 | 5 / 61.35 | 2 / 3.25 |
| 2w-T10-or-rising | 7 | 6 | 71.4 | 9.23 | 64.6 | -4.13 | 5 / 61.35 | 2 / 3.25 |
| 10d-T20-and-rising | 6 | 6 | 83.3 | 10.28 | 61.71 | -5.5 | 5 / 39.27 | 1 / 22.44 |
| 10d-T20-ratio-rising | 6 | 6 | 83.3 | 7.2 | 43.18 | -5.5 | 5 / 39.27 | 1 / 3.91 |
| 10d-T20-or-rising | 6 | 6 | 83.3 | 7.2 | 43.18 | -5.5 | 5 / 39.27 | 1 / 3.91 |
| 2w-T20-ratio-rising | 7 | 7 | 85.7 | 6.07 | 42.46 | -4.13 | 6 / 38.55 | 1 / 3.91 |
| 2w-T20-or-rising | 7 | 7 | 85.7 | 6.07 | 42.46 | -4.13 | 6 / 38.55 | 1 / 3.91 |
| 2w-T20-and-rising | 7 | 7 | 85.7 | 6.06 | 42.45 | -4.13 | 6 / 38.55 | 1 / 3.9 |

Today (2026-12-10): price 4039.0, 45-day ADR 22.78, 10-session 22.88, 2 whole weeks 25.91; ratio [3971, 4706, 5440], regression [3662, 3987, 4313], ADR model [3618, 4070, 4522] → ladder **bear-base**.

All three gates pass today in 10 of 24 configs: 10d-T10-ratio-not_falling, 10d-T10-or-not_falling, 10d-T20-ratio-not_falling, 10d-T20-or-not_falling, 2w-T10-ratio-rising, 2w-T10-ratio-not_falling, 2w-T10-or-rising, 2w-T10-or-not_falling, 2w-T20-ratio-not_falling, 2w-T20-or-not_falling.

## MCX

Fit from 2024-11-01; first signal 2025-01-07, first day with bands and option data 2025-04-03, last 2026-12-10; 669 days of NSE option data.

Elasticity of price to the 45-session ADR: log–log slope 0.845 (ratio model assumes 1; the linear regression implies 0.902 at today's MA).

| Config | Trades | Episodes | Win % | Mean % | Sum % | Worst % | Train n / sum % | Test n / sum % |
|---|---|---|---|---|---|---|---|---|
| 2w-T10-ratio-not_falling | 10 | 6 | 100.0 | 14.13 | 141.27 | 0.92 | 6 / 134.34 | 4 / 6.93 |
| 2w-T10-or-not_falling | 10 | 6 | 100.0 | 14.13 | 141.27 | 0.92 | 6 / 134.34 | 4 / 6.93 |
| 10d-T20-ratio-rising | 10 | 6 | 80.0 | 13.77 | 137.71 | -1.88 | 8 / 134.25 | 2 / 3.45 |
| 10d-T20-or-rising | 10 | 6 | 80.0 | 13.77 | 137.71 | -1.88 | 8 / 134.25 | 2 / 3.45 |
| 2w-T10-and-not_falling | 8 | 5 | 100.0 | 17.03 | 136.22 | 0.13 | 6 / 134.34 | 2 / 1.88 |
| 10d-T20-and-rising | 10 | 5 | 80.0 | 13.61 | 136.14 | -1.88 | 8 / 134.25 | 2 / 1.88 |
| 10d-T10-ratio-rising | 9 | 6 | 100.0 | 13.98 | 125.82 | 0.92 | 6 / 122.22 | 3 / 3.6 |
| 10d-T10-or-rising | 9 | 6 | 100.0 | 13.98 | 125.82 | 0.92 | 6 / 122.22 | 3 / 3.6 |
| 10d-T10-and-rising | 8 | 5 | 100.0 | 15.51 | 124.1 | 0.13 | 6 / 122.22 | 2 / 1.88 |
| 2w-T20-and-not_falling | 9 | 5 | 88.9 | 12.74 | 114.63 | -1.88 | 7 / 112.74 | 2 / 1.88 |
| 10d-T20-ratio-not_falling | 12 | 6 | 91.7 | 9.06 | 108.68 | -0.19 | 8 / 101.74 | 4 / 6.93 |
| 10d-T20-or-not_falling | 12 | 6 | 91.7 | 9.06 | 108.68 | -0.19 | 8 / 101.74 | 4 / 6.93 |
| 2w-T20-ratio-not_falling | 11 | 6 | 100.0 | 9.7 | 106.68 | 0.92 | 7 / 99.75 | 4 / 6.93 |
| 2w-T20-or-not_falling | 11 | 6 | 100.0 | 9.7 | 106.68 | 0.92 | 7 / 99.75 | 4 / 6.93 |
| 10d-T20-and-not_falling | 9 | 5 | 88.9 | 11.3 | 101.69 | -0.19 | 7 / 99.81 | 2 / 1.88 |
| 10d-T10-ratio-not_falling | 11 | 6 | 100.0 | 9.12 | 100.33 | 0.92 | 7 / 93.4 | 4 / 6.93 |
| 10d-T10-or-not_falling | 11 | 6 | 100.0 | 9.12 | 100.33 | 0.92 | 7 / 93.4 | 4 / 6.93 |
| 2w-T10-ratio-rising | 7 | 6 | 100.0 | 13.84 | 96.87 | 0.92 | 5 / 94.38 | 2 / 2.49 |
| 2w-T10-or-rising | 7 | 6 | 100.0 | 13.84 | 96.87 | 0.92 | 5 / 94.38 | 2 / 2.49 |
| 2w-T10-and-rising | 7 | 5 | 100.0 | 13.75 | 96.27 | 0.13 | 5 / 94.38 | 2 / 1.88 |
| 2w-T20-ratio-rising | 7 | 5 | 100.0 | 13.75 | 96.27 | 0.13 | 5 / 94.38 | 2 / 1.88 |
| 2w-T20-and-rising | 7 | 5 | 100.0 | 13.75 | 96.27 | 0.13 | 5 / 94.38 | 2 / 1.88 |
| 2w-T20-or-rising | 7 | 5 | 100.0 | 13.75 | 96.27 | 0.13 | 5 / 94.38 | 2 / 1.88 |
| 10d-T10-and-not_falling | 8 | 5 | 100.0 | 11.67 | 93.34 | 0.13 | 6 / 91.46 | 2 / 1.88 |

Today (2026-12-10): price 4100.0, 45-day ADR 14.4, 10-session 14.34, 2 whole weeks 17.11; ratio [3304, 3882, 4461], regression [3168, 3521, 3874], ADR model [3800, 4264, 4727] → ladder **base**.

All three gates pass today in 0 of 24 configs.

## Replay cases

### BSE from 1 Oct 2026: the tree should catch the run

- `10d-T10-and-not_falling`: futures long 2026-10-22 at 3265.0 → 2026-12-10 (open at end) 22.436 %
- `10d-T10-and-rising`: futures long 2026-10-22 at 3265.0 → 2026-12-10 (open at end) 22.436 %
- `10d-T10-or-not_falling`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `10d-T10-or-rising`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `10d-T10-ratio-not_falling`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `10d-T10-ratio-rising`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `10d-T20-and-not_falling`: futures long 2026-10-22 at 3265.0 → 2026-12-10 (open at end) 22.436 %
- `10d-T20-and-rising`: futures long 2026-10-22 at 3265.0 → 2026-12-10 (open at end) 22.436 %
- `10d-T20-or-not_falling`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `10d-T20-or-rising`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `10d-T20-ratio-not_falling`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `10d-T20-ratio-rising`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `2w-T10-and-not_falling`: put sold 2026-10-23 at 3230.8 → 2026-11-23 (expiry) 4.66 %
- `2w-T10-and-rising`: put sold 2026-10-23 at 3230.8 → 2026-11-23 (expiry) 4.66 %
- `2w-T10-or-not_falling`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `2w-T10-or-rising`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `2w-T10-ratio-not_falling`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `2w-T10-ratio-rising`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `2w-T20-and-not_falling`: put sold 2026-10-23 at 3230.8 → 2026-11-23 (expiry) 4.66 %
- `2w-T20-and-rising`: put sold 2026-10-26 at 3359.0 → 2026-11-23 (expiry) 3.903 %
- `2w-T20-or-not_falling`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `2w-T20-or-rising`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `2w-T20-ratio-not_falling`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %
- `2w-T20-ratio-rising`: put sold 2026-10-22 at 3265.0 → 2026-11-23 (expiry) 3.908 %

### MCX puts sold near 3,700 in mid-Nov: the tree should avoid them

No config traded in this window.


### MCX at 3,700–3,800: the tree should be at base–bull (cut futures, sell calls)

- `10d-T10-or-not_falling`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `10d-T10-or-rising`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `10d-T10-ratio-not_falling`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `10d-T10-ratio-rising`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `10d-T20-or-not_falling`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `10d-T20-or-rising`: put sold 2026-11-25 at 3565.0 → 2026-12-10 (open at end) 2.53 %
- `10d-T20-ratio-not_falling`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `10d-T20-ratio-rising`: put sold 2026-11-25 at 3565.0 → 2026-12-10 (open at end) 2.53 %
- `2w-T10-or-not_falling`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `2w-T10-or-rising`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `2w-T10-ratio-not_falling`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `2w-T10-ratio-rising`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `2w-T20-or-not_falling`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %
- `2w-T20-ratio-not_falling`: put sold 2026-11-23 at 3581.6 → 2026-12-10 (open at end) 1.565 %

