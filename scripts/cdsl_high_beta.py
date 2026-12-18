"""CDSL as a high-beta market proxy: lead/lag correlation of CDSL against the Nifty 500 (AB, 11 Dec 2026).

Reads data/cdsl_high_beta_weekly.csv (weekly closes, week-starting dates, StockScans, 260 weeks) and writes
dashboard/data/cdsl_high_beta.json for the CDSL model's "High Beta Market Proxy" tab (dashboard/js/35-cdsl.js).
By hand: refresh the CSV, then `python3 scripts/cdsl_high_beta.py`.

Correlations are of log returns. Lag k > 0: the Nifty 500 leads CDSL by k periods, corr(CDSL_t, Nifty_{t-k}); k < 0: CDSL leads.
The noise band is ±1.96 / √n. Monthly closes are the last weekly close of each calendar month (by week-start date).
"""
import csv
import json
from datetime import date
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data" / "cdsl_high_beta_weekly.csv"
OUT = ROOT / "dashboard" / "data" / "cdsl_high_beta.json"
WEEK_LAGS, MONTH_LAGS, WINDOW = 8, 6, 4


def load(path=SRC):
    with open(path, newline="") as f:
        rows = [(r["week"], float(r["cdsl"]), float(r["nifty500"])) for r in csv.DictReader(f)]
    rows.sort()
    return [r[0] for r in rows], np.array([r[1] for r in rows]), np.array([r[2] for r in rows])


def corr(a, b):
    return float(np.corrcoef(a, b)[0, 1])


def ccf(c, n, maxlag):
    """[{lag, corr, n, band}] of return series c (CDSL) and n (Nifty 500); lag > 0 = Nifty leads."""
    out = []
    for k in range(-maxlag, maxlag + 1):
        a, b = (c[k:], n[:len(n) - k]) if k >= 0 else (c[:len(c) + k], n[-k:])
        out.append({"lag": k, "corr": round(corr(a, b), 4), "n": len(a), "band": round(1.96 / np.sqrt(len(a)), 4)})
    return out


def month_closes(weeks, *series):
    last = {}
    for i, w in enumerate(weeks):
        last[w[:7]] = i
    idx = [last[m] for m in sorted(last)]
    return [s[idx] for s in series]


def build(weeks, cdsl, nifty):
    rc, rn = np.diff(np.log(cdsl)), np.diff(np.log(nifty))
    beta, alpha = np.polyfit(rn, rc, 1)
    mc, mn = month_closes(weeks, cdsl, nifty)
    w4c, w4n = cdsl[WINDOW:] / cdsl[:-WINDOW] - 1, nifty[WINDOW:] / nifty[:-WINDOW] - 1
    beta = float(beta)
    return {
        "source": "StockScans weekly closes (week-starting dates), CDSL (NSE) and Nifty 500",
        "built": date.today().isoformat(),
        "first_week": weeks[0], "last_week": weeks[-1], "weeks": len(weeks),
        "stats": {
            "beta": round(beta, 4), "r2": round(corr(rn, rc) ** 2, 4),
            "vol_cdsl": round(float(rc.std(ddof=1) * np.sqrt(52)), 4), "vol_nifty": round(float(rn.std(ddof=1) * np.sqrt(52)), 4),
            "corr_week": round(corr(rc, rn), 4), "corr_month": round(corr(np.diff(np.log(mc)), np.diff(np.log(mn))), 4),
            "corr_4w": round(corr(w4c, w4n), 4),
            "ret_cdsl": round(float(cdsl[-1] / cdsl[0] - 1), 4), "ret_nifty": round(float(nifty[-1] / nifty[0] - 1), 4),
        },
        "ccf_weekly": ccf(rc, rn, WEEK_LAGS),
        "ccf_monthly": ccf(np.diff(np.log(mc)), np.diff(np.log(mn)), MONTH_LAGS),
        "ret4w": [{"week": weeks[i + WINDOW], "cdsl": round(float(a), 4), "nifty": round(float(b), 4), "nifty_beta": round(float(b) * beta, 4)}
                  for i, (a, b) in enumerate(zip(w4c, w4n))],
    }


def main():
    doc = build(*load())
    OUT.write_text(json.dumps(doc, separators=(",", ":")) + "\n")
    s = doc["stats"]
    print(f"wrote {OUT.relative_to(ROOT)}: {doc['weeks']} weeks to {doc['last_week']}, beta {s['beta']:.2f}, same-week corr {s['corr_week']:.2f}")


if __name__ == "__main__":
    main()
