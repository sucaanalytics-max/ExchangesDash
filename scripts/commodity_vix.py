#!/usr/bin/env python3
"""Commodity VIX: CBOE's crude oil (OVX) and gold (GVZ) volatility indices over the
last 10 years, each with its mean and standard deviation, for Revenue Summary's
"Commodity VIX" panel in the MCX and All views (dashboard/js/25-vix-history.js).
MCX's revenue is mostly crude and bullion options, so these are its VIX (meeting of
30 Nov 2026); the panel pairs each MCX session with the previous US close.

Source: FRED's daily close series OVXCLS and GVZCLS (St. Louis Fed, CBOE data), the
no-key CSV download; a missing day is written "." there and is dropped. Run by the
nse-update job in exchange-update.yml after India VIX's history, every slot; the file
is rewritten only when its closes change.

Window, mean, σ (sample, n − 1), z and the share of closes below the latest are
worked out per series exactly as india_vix_history.py does for India VIX.

Output: dashboard/data/commodity_vix_history.json
  {source, window_years, from, to, series: {ovx: {name, fred_id, from, to, stats},
   gvz: {…}}, daily: [[date, ovx, gvz], …]}   (one row per line; null where a
   series has no close that day)
A failed or short fetch keeps the file as it is (exit 0; the job goes on).
"""

import csv
import io
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import india_vix_history as ivh

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "dashboard" / "data" / "commodity_vix_history.json"
FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv"
# key → (FRED series id, name)
SERIES = {
    "ovx": ("OVXCLS", "CBOE Crude Oil Volatility Index (OVX)"),
    "gvz": ("GVZCLS", "CBOE Gold ETF Volatility Index (GVZ)"),
}
WINDOW_YEARS = ivh.WINDOW_YEARS
# A 10-year window holds about 2,500 US sessions; fewer than this means FRED served a
# partial history, which must not replace a good file
MIN_ROWS = 2000


def parse_fred_csv(text, series_id):
    """{date: close} from FRED's CSV (header `observation_date` or `DATE`, then the
    series id). "." (no value) and anything not a positive number are dropped."""
    reader = csv.reader(io.StringIO(text))
    header = next(reader, None)
    if not header or series_id not in header:
        raise ValueError(f"FRED CSV for {series_id} has no {series_id} column: {header}")
    col = header.index(series_id)
    return ivh.clean_closes((row[0], row[col]) for row in reader if len(row) > col and row[0])


def build_doc(windows, years=WINDOW_YEARS):
    """windows: {key: sorted [(date, close)]} → the published document."""
    dates = sorted({d for rows in windows.values() for d, _ in rows})
    by = {k: dict(rows) for k, rows in windows.items()}
    keys = list(SERIES)
    return {
        "source": "FRED (St. Louis Fed): CBOE " + ", ".join(SERIES[k][0] for k in keys) + ", daily close",
        "window_years": years,
        "from": dates[0] if dates else None,
        "to": dates[-1] if dates else None,
        "series": {k: {"name": SERIES[k][1], "fred_id": SERIES[k][0],
                       "from": windows[k][0][0] if windows[k] else None,
                       "to": windows[k][-1][0] if windows[k] else None,
                       "stats": ivh.vix_stats(windows[k])} for k in keys},
        "daily": [[d] + [by[k].get(d) for k in keys] for d in dates],
    }


def fetch_series(series_id, now=None, session=None):
    """{date: close} for one FRED series from a little over WINDOW_YEARS ago."""
    import requests
    now = now or datetime.now(timezone.utc)
    start = ivh.years_before(now.date(), WINDOW_YEARS) - timedelta(days=10)
    get = (session or requests).get
    r = get(FRED_CSV, params={"id": series_id, "cosd": start.isoformat()}, timeout=60)
    r.raise_for_status()
    return parse_fred_csv(r.text, series_id)


def stale_series(old, doc):
    """Keys whose latest close in `doc` is older than the stored file's."""
    olds = (old or {}).get("series") or {}
    return [k for k in SERIES if ((olds.get(k) or {}).get("to") or "") > (doc["series"][k]["to"] or "")]


def main(out=OUT, fetch=fetch_series):
    windows = {}
    for key, (series_id, _) in SERIES.items():
        try:
            closes = fetch(series_id)
        except Exception as e:  # network, FRED: never fail the NSE job
            print(f"::warning::Commodity VIX history not updated: {series_id}: {e}")
            return 0
        rows = ivh.trim_window(closes)
        if len(rows) < MIN_ROWS:
            print(f"::warning::Commodity VIX history not updated: only {len(rows)} {series_id} closes from FRED (need {MIN_ROWS})")
            return 0
        windows[key] = rows
    doc = build_doc(windows)
    if out.exists():
        try:
            old = json.loads(out.read_text())
        except ValueError:
            old = None
        stale = stale_series(old, doc)
        if stale:
            print(f"::warning::Commodity VIX history not updated: FRED's latest {', '.join(SERIES[k][0] for k in stale)} "
                  f"close is older than the file's")
            return 0
        if old == json.loads(ivh.dumps_doc(doc)):
            print(f"Commodity VIX history unchanged ({doc['from']} → {doc['to']})")
            return 0
    out.write_text(ivh.dumps_doc(doc))
    for k, s in doc["series"].items():
        st = s["stats"]
        print(f"{SERIES[k][0]}: {st['n']} closes {s['from']} → {s['to']}; mean {st['mean']:.2f}, σ {st['sd']:.2f}; "
              f"latest {st['latest']['vix']:.2f} (z {st['latest']['z']:+.2f})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
