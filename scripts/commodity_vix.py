#!/usr/bin/env python3
"""Commodity VIX: CBOE's crude oil (OVX), gold (GVZ) and silver (VXSLV) volatility indices over
the last 10 years, each with its mean and standard deviation, for Revenue Summary's
"Commodity VIX" panel in the MCX and All views (dashboard/js/25-vix-history.js).
MCX's revenue is mostly crude and bullion options, so these are its VIX (meeting of
30 Nov 2026); the panel pairs each MCX session with the previous US close.

Source: FRED's daily close series OVXCLS and GVZCLS (St. Louis Fed, CBOE data), the
no-key CSV download; a missing day is written "." there and is dropped. Silver is CBOE's own
history file (FRED's VXSLVCLS stops on 11 Feb 2022, when CBOE paused the index's file until
15 May 2025); Yahoo's ^VXSLV fills the days inside that gap. Natural gas has no live free index:
CBOE's (VXUNG, on the UNG ETF) has no close after 3 Dec 2026, when CBOE was retiring it, and
none from 8 Nov 2022 to 14 May 2025; CME's (NGVL, CVOL) is licensed. In its place is our own
realised volatility (`ngrv`): the sample SD of UNG's last RV_DAYS daily log returns (Yahoo,
split-adjusted closes), × √252, in %. It looks back where the others look ahead, so it is
labelled apart. UNG, not the front-month future (NG=F), whose rolls between contracts read as
returns (64 % on 29 Jan 2026). Run by the
nse-update job in exchange-update.yml after India VIX's history, every slot; the file
is rewritten only when its closes change.

Window, mean, σ (sample, n − 1), z and the share of closes below the latest are
worked out per series exactly as india_vix_history.py does for India VIX.

Output: dashboard/data/commodity_vix_history.json
  {source, window_years, from, to, series: {ovx: {name, fred_id, from, to, stats},
   gvz: {…}, vxslv: {…}, ngrv: {…}}, daily: [[date, ovx, gvz, vxslv, ngrv], …]}   (one row per
   line; columns in the order of `series`; null where a series has no value that day)
A failed or short FRED fetch keeps the file as it is (exit 0; the job goes on). Silver and
natural gas never hold the other two back: what their sources give is laid over the values
already in the file, and a series (and its column) is left out while it has too few.
"""

import csv
import io
import json
import math
import statistics
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import india_vix_history as ivh

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "dashboard" / "data" / "commodity_vix_history.json"
FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv"
# key → (FRED series id, name)
SERIES = {
    "ovx": ("OVXCLS", "CBOE Crude Oil Volatility Index (OVX)"),
    "gvz": ("GVZCLS", "CBOE Gold ETF Volatility Index (GVZ)"),
}
SILVER = "vxslv"
SILVER_NAME = "CBOE Silver ETF Volatility Index (VXSLV)"
CBOE_CSV = "https://cdn.cboe.com/api/global/us_indices/daily_prices/VXSLV_History.csv"
SILVER_YAHOO = "^VXSLV"
NATGAS = "ngrv"
NATGAS_NAME = "Natural gas realised volatility (UNG ETF, 21 sessions, annualised)"
NATGAS_YAHOO = "UNG"
RV_DAYS = 21          # about the 30 calendar days a CBOE volatility index looks ahead
NEW_YORK = ZoneInfo("America/New_York")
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
    keys = list(SERIES) + [k for k in (SILVER, NATGAS) if windows.get(k)]
    about = {k: {"name": name, "fred_id": fred_id} for k, (fred_id, name) in SERIES.items()}
    about[SILVER] = {"name": SILVER_NAME, "source": f"CBOE VXSLV history file; Yahoo {SILVER_YAHOO} where it has a gap"}
    about[NATGAS] = {"name": NATGAS_NAME, "realised": True,
                     "source": f"our own, from Yahoo {NATGAS_YAHOO} split-adjusted daily closes"}
    return {
        "source": "FRED (St. Louis Fed): CBOE " + ", ".join(SERIES[k][0] for k in SERIES) + ", daily close"
                  + ("; CBOE: VXSLV" if SILVER in keys else "")
                  + ("; natural gas: our own realised volatility from UNG (Yahoo)" if NATGAS in keys else ""),
        "window_years": years,
        "from": dates[0] if dates else None,
        "to": dates[-1] if dates else None,
        "series": {k: {**about[k],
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


def last_final_day(now=None):
    """The latest US date whose close is final: today from 17:00 in New York, else yesterday."""
    now = (now or datetime.now(timezone.utc)).astimezone(NEW_YORK)
    return (now.date() if now.hour >= 17 else now.date() - timedelta(days=1)).isoformat()


def parse_cboe_csv(text, now=None):
    """{date: close} from CBOE's history CSV (DATE as MM/DD/YYYY, …, CLOSE), today's row left
    out until 17:00 in New York, when the session's close is final."""
    reader = csv.DictReader(io.StringIO(text))
    if not {"DATE", "CLOSE"} <= set(reader.fieldnames or []):
        raise ValueError(f"CBOE CSV has no DATE / CLOSE columns: {reader.fieldnames}")
    closes = ivh.clean_closes((datetime.strptime(r["DATE"], "%m/%d/%Y").date().isoformat(), r["CLOSE"])
                              for r in reader if r["DATE"])
    last = last_final_day(now)
    return {d: v for d, v in closes.items() if d <= last}


def fetch_cboe_silver():
    import requests
    r = requests.get(CBOE_CSV, timeout=60)
    r.raise_for_status()
    return parse_cboe_csv(r.text)


def fetch_yahoo_silver():
    import yfinance as yf
    hist = yf.Ticker(SILVER_YAHOO).history(period="max", interval="1d", auto_adjust=False)
    return ivh.clean_closes((str(idx.date()), row["Close"]) for idx, row in hist.iterrows())


def stored_closes(old, key):
    """{date: close} of one series in the stored file ({} when it isn't there)."""
    keys = list((old or {}).get("series") or {})
    if key not in keys:
        return {}
    i = keys.index(key) + 1
    return {r[0]: r[i] for r in old.get("daily", []) if len(r) > i and r[i]}


def silver_window(old, cboe=fetch_cboe_silver, yahoo=fetch_yahoo_silver):
    """Silver's sorted window: CBOE's closes, Yahoo's on the days inside CBOE's span it has
    none, over the stored ones; [] (with a warning) when that is still too few."""
    got = {}
    for name, fetch in (("CBOE", cboe), ("Yahoo", yahoo)):
        try:
            got[name] = fetch()
        except Exception as e:  # network, CBOE, Yahoo: the stored closes stand
            print(f"::warning::Silver volatility (VXSLV): nothing from {name}: {e}")
            got[name] = {}
    last = max(got["CBOE"], default="")
    gap = {d: v for d, v in got["Yahoo"].items() if d < last}   # never Yahoo's running day
    rows = ivh.trim_window({**stored_closes(old, SILVER), **gap, **got["CBOE"]})
    if len(rows) < MIN_ROWS:
        print(f"::warning::Silver volatility (VXSLV) left out: only {len(rows)} closes (need {MIN_ROWS})")
        return []
    return rows


def realised_vol(closes, days=RV_DAYS):
    """{date: annualised volatility in %} from {date: close}: the sample SD of the last `days`
    daily log returns × √252, to 2 places; the first `days` closes have none."""
    rows = sorted(closes.items())
    rets = [math.log(b / a) for (_, a), (_, b) in zip(rows, rows[1:])]
    return {rows[i][0]: round(100 * math.sqrt(252) * statistics.stdev(rets[i - days:i]), 2)
            for i in range(days, len(rows))}


def fetch_ung(now=None):
    """{date: UNG's split-adjusted close}, final sessions only, from before the window so its
    first day has RV_DAYS returns."""
    import yfinance as yf
    now = now or datetime.now(timezone.utc)
    start = ivh.years_before(now.date(), WINDOW_YEARS) - timedelta(days=60)
    hist = yf.Ticker(NATGAS_YAHOO).history(start=start.isoformat(), interval="1d", auto_adjust=True)
    last = last_final_day(now)
    return {d: v for d, v in ((str(i.date()), float(r["Close"])) for i, r in hist.iterrows())
            if d <= last and math.isfinite(v) and v > 0}


def natgas_window(old, fetch=fetch_ung):
    """Natural gas's sorted window, over the stored one; a short price history is not used, as
    its missing days would read as one day's return. [] (with a warning) when too few."""
    try:
        closes = fetch()
    except Exception as e:  # network, Yahoo: the stored values stand
        print(f"::warning::Natural gas realised volatility: no UNG closes from Yahoo: {e}")
        closes = {}
    if closes and len(closes) < MIN_ROWS:
        print(f"::warning::Natural gas realised volatility: only {len(closes)} UNG closes (need {MIN_ROWS})")
        closes = {}
    rows = ivh.trim_window({**stored_closes(old, NATGAS), **realised_vol(closes)})
    if len(rows) < MIN_ROWS:
        print(f"::warning::Natural gas realised volatility left out: only {len(rows)} days (need {MIN_ROWS})")
        return []
    return rows


def stale_series(old, doc):
    """Keys whose latest close in `doc` is older than the stored file's."""
    olds = (old or {}).get("series") or {}
    return [k for k in SERIES if ((olds.get(k) or {}).get("to") or "") > (doc["series"][k]["to"] or "")]


def main(out=OUT, fetch=fetch_series, silver=silver_window, natgas=natgas_window):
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
    old = None
    if out.exists():
        try:
            old = json.loads(out.read_text())
        except ValueError:
            pass
    windows[SILVER] = silver(old)
    windows[NATGAS] = natgas(old)
    doc = build_doc(windows)
    if old:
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
        print(f"{k.upper()}: {st['n']} closes {s['from']} → {s['to']}; mean {st['mean']:.2f}, σ {st['sd']:.2f}; "
              f"latest {st['latest']['vix']:.2f} (z {st['latest']['z']:+.2f})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
