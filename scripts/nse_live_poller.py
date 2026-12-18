"""
NSE Live Market Poller — GitHub Actions script
Fetches live turnover from NSE's homepage Next.js API (getMarketTurnoverSummary),
computes exchange revenue, writes dashboard/data/nse_live.json,
and stores each intraday sample in Supabase live_samples (live_common).

Primary API (same source as NSE website live widget):
  /api/NextApi/apiClient?functionName=getMarketTurnoverSummary
  → returns today's live figures (values in ₹, not ₹ Cr)

Fallback (for history / when primary is empty):
  /api/historicalOR/fo/tbg/daily?month=Apr&year=2026
  /api/historicalOR/cm/tbg/daily?month=Apr&year=26

Run: python scripts/nse_live_poller.py
Env: SUPABASE_URL, SUPABASE_KEY  (optional — each sample is also stored in
     Supabase live_samples, see live_common.store_live_sample)
"""

import json
import math
import os
import sys
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

from curl_cffi import requests as cffi_requests
sys.path.insert(0, str(Path(__file__).parent))
from live_common import save_hourly_snapshot, in_market_session, normalize_trade_date, contract_count, sum_counts

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
SCRIPT_DIR   = Path(__file__).parent
REPO_ROOT    = SCRIPT_DIR.parent
OUTPUT_FILE  = REPO_ROOT / "dashboard" / "data" / "nse_live.json"
HOURLY_FILE  = REPO_ROOT / "dashboard" / "data" / "nse_live_hourly.json"
HISTORY_FILE = REPO_ROOT / "dashboard" / "data" / "nse_hourly_history.json"

# ---------------------------------------------------------------------------
# IST timezone
# ---------------------------------------------------------------------------
IST = timezone(timedelta(hours=5, minutes=30))

# ---------------------------------------------------------------------------
# Take rates  (one-side × 2 = round-trip)
# ---------------------------------------------------------------------------
# Single source: scripts/fee_register.py, at the session's trade date (session_rates)
import fee_register


def session_rates(trade_date):
    """{product: two-sided fraction} at standard rates for the session
    `trade_date` (the live mktTimeStamp's 'YYYY-MM-DD', or the historical
    files' 'dd-Mon-YYYY'; live_common.normalize_trade_date). A fee change
    applies from the trade date it takes effect, so a late poll of the day
    before keeps that day's rates. Today's IST date if the date does not parse."""
    return fee_register.pricing_rates("NSE", normalize_trade_date(trade_date) or fee_register.ist_today())

# ---------------------------------------------------------------------------
# NSE endpoints
# ---------------------------------------------------------------------------
NSE_HOME       = "https://www.nseindia.com/"
STATUS_API     = "https://www.nseindia.com/api/marketStatus"
ALL_INDICES_API = "https://www.nseindia.com/api/allIndices"
LIVE_TURNOVER  = "https://www.nseindia.com/api/NextApi/apiClient?functionName=getMarketTurnoverSummary"
FO_API         = "https://www.nseindia.com/api/historicalOR/fo/tbg/daily"
CM_API         = "https://www.nseindia.com/api/historicalOR/cm/tbg/daily"


# ---------------------------------------------------------------------------
# Session
# ---------------------------------------------------------------------------

def make_session():
    session = cffi_requests.Session()
    r = session.get(NSE_HOME, impersonate="chrome")
    print(f"Bootstrap: {r.status_code}")
    time.sleep(2)
    return session


# ---------------------------------------------------------------------------
# Market status
# ---------------------------------------------------------------------------

def fetch_market_status(session):
    try:
        r = session.get(STATUS_API, impersonate="chrome", timeout=15)
        if r.status_code == 200 and r.text.strip():
            return r.json()
    except Exception as e:
        print(f"marketStatus error: {e}")
    return None


# ---------------------------------------------------------------------------
# Live turnover summary — PRIMARY source (same as NSE homepage widget)
# Values are in ₹ (rupees). Divide by 1e7 to get ₹ Cr.
# ---------------------------------------------------------------------------

def fetch_live_turnover(session):
    """
    Returns parsed revenue dict from getMarketTurnoverSummary, or None.

    Response structure:
      data.equityDerivatives[] — segment FO instruments:
        "Index Futures"  → value          = IF turnover (₹)
        "Stock Futures"  → value          = SF turnover (₹)
        "Index Options"  → premiumTurnover = IO premium (₹)
        "Stock Options"  → premiumTurnover = SO premium (₹)
        each one's volume = contracts traded so far (prevVolume, the previous
        session's, equals the daily pipeline's *_QTY for that day)
      data.equities[]    — segment CM instruments:
        "Equity"         → value          = cash traded (₹)
    """
    try:
        r = session.get(LIVE_TURNOVER, impersonate="chrome", timeout=15)
        print(f"Live turnover API: {r.status_code}, {len(r.text)} bytes")
        if r.status_code != 200 or not r.text.strip():
            return None
        raw = r.json().get("data", {})
    except Exception as e:
        print(f"Live turnover error: {e}")
        return None

    def _find(arr, instrument):
        return next((x for x in arr if x.get("instrument") == instrument), {})

    def _cr(v):
        """Convert rupees → crores (divide by 1e7)."""
        return round(float(v or 0) / 1e7, 2)

    eq_deriv = raw.get("equityDerivatives", [])
    equities = raw.get("equities", [])

    if_row = _find(eq_deriv, "Index Futures")
    sf_row = _find(eq_deriv, "Stock Futures")
    io_row = _find(eq_deriv, "Index Options")
    so_row = _find(eq_deriv, "Stock Options")
    cm_row = _find(equities,  "Equity")

    if_val  = _cr(if_row.get("value", 0))
    sf_val  = _cr(sf_row.get("value", 0))
    io_prem = _cr(io_row.get("premiumTurnover", 0))
    so_prem = _cr(so_row.get("premiumTurnover", 0))
    cash_val= _cr(cm_row.get("value", 0))

    fut_turnover = if_val + sf_val
    opt_premium  = io_prem + so_prem

    # F&O contracts so far, per instrument (null when NSE sent no count, never 0)
    if_ctr, sf_ctr, io_ctr, so_ctr = (contract_count(r.get("volume")) for r in (if_row, sf_row, io_row, so_row))
    opt_ctr = sum_counts(io_ctr, so_ctr)
    fut_ctr = sum_counts(if_ctr, sf_ctr)
    fo_ctr  = sum_counts(opt_ctr, fut_ctr)

    # Use the most recent mktTimeStamp as the trade date; revenue at its standard rates
    ts = (if_row.get("mktTimeStamp") or cm_row.get("mktTimeStamp") or "")
    trade_date = ts[:10] if ts else raw.get("asOnDate", "")
    rates = session_rates(trade_date)

    fut_rev   = fut_turnover * rates["fut"]
    opt_rev   = opt_premium  * rates["opt"]
    cash_rev  = cash_val     * rates["cash"]
    total_rev = fut_rev + opt_rev + cash_rev

    has_data = bool(fut_turnover or opt_premium or cash_val)
    if has_data:
        print(
            f"Live ({trade_date}) — "
            f"IF ₹{if_val} Cr  SF ₹{sf_val} Cr  "
            f"IO prem ₹{io_prem} Cr  SO prem ₹{so_prem} Cr  "
            f"Cash ₹{cash_val} Cr"
        )
        print(f"  F&O contracts → Opt {opt_ctr} | Fut {fut_ctr} | Total {fo_ctr}")
        print(
            f"  Revenue → Fut ₹{round(fut_rev,4)} Cr | "
            f"Opt ₹{round(opt_rev,4)} Cr | "
            f"Cash ₹{round(cash_rev,4)} Cr | "
            f"Total ₹{round(total_rev,4)} Cr"
        )
    else:
        print("Live turnover: no data in response")

    return {
        "trade_date":               trade_date,
        "index_futures_turnover":   if_val,
        "stock_futures_turnover":   sf_val,
        "futures_turnover":         round(fut_turnover, 2),
        "index_options_premium":    io_prem,
        "stock_options_premium":    so_prem,
        "options_premium":          round(opt_premium, 2),
        "cash_traded_value":        cash_val,
        "take_rate_futures":        rates["fut"],
        "take_rate_options":        rates["opt"],
        "take_rate_cash":           rates["cash"],
        "futures_revenue":          round(fut_rev,   4),
        "options_revenue":          round(opt_rev,   4),
        "cash_revenue":             round(cash_rev,  4),
        "total_revenue":            round(total_rev, 4),
        "has_data":                 has_data,
        "source":                   "live",
        "if_contracts":             if_ctr,
        "sf_contracts":             sf_ctr,
        "io_contracts":             io_ctr,
        "so_contracts":             so_ctr,
        "opt_contracts":            opt_ctr,
        "fut_contracts":            fut_ctr,
        "fo_contracts":             fo_ctr,
    }


# ---------------------------------------------------------------------------
# Historical month data — for the chart (all trading days this month)
# ---------------------------------------------------------------------------

def fetch_historical_month(session):
    """Returns list of {timestamp, revenue} dicts for current month, oldest-first,
    or None if NSE could not be reached (caller keeps the previous history)."""
    try:
        return _fetch_historical_month(session)
    except Exception as e:
        print(f"Historical month fetch error: {e}")
        return None


def _fetch_historical_month(session):
    now = datetime.now(IST)
    month_abbr = now.strftime("%b")
    year_full  = str(now.year)
    year_short = now.strftime("%y")

    fo_url = f"{FO_API}?month={month_abbr}&year={year_full}"
    cm_url = f"{CM_API}?month={month_abbr}&year={year_short}"
    print(f"History F&O:  {fo_url}")
    fo_r = session.get(fo_url, impersonate="chrome", timeout=15)
    cm_r = session.get(cm_url, impersonate="chrome", timeout=15)

    fo_raw = fo_r.json().get("data", []) if fo_r.status_code == 200 and fo_r.text.strip() else []
    cm_raw = cm_r.json().get("data", []) if cm_r.status_code == 200 and cm_r.text.strip() else []

    if not fo_raw:
        prev = now.replace(day=1) - timedelta(days=1)
        pm, py, pys = prev.strftime("%b"), str(prev.year), prev.strftime("%y")
        print(f"No historical F&O for {month_abbr} — falling back to {pm}")
        fo_r = session.get(f"{FO_API}?month={pm}&year={py}", impersonate="chrome", timeout=15)
        cm_r = session.get(f"{CM_API}?month={pm}&year={pys}", impersonate="chrome", timeout=15)
        fo_raw = fo_r.json().get("data", []) if fo_r.status_code == 200 else []
        cm_raw = cm_r.json().get("data", []) if cm_r.status_code == 200 else []

    print(f"Historical records: {len(fo_raw)} F&O, {len(cm_raw)} cash")

    def _u(rec):
        return rec.get("data", rec) if isinstance(rec, dict) else {}

    fo_by_date = {_u(r).get("date", _u(r).get("F_TIMESTAMP", "")): _u(r) for r in fo_raw}
    cm_by_date = {_u(r).get("F_TIMESTAMP", ""): _u(r) for r in cm_raw}
    all_dates  = sorted(set(fo_by_date) | set(cm_by_date))

    history = []
    for d in all_dates:
        fo = fo_by_date.get(d, {})
        cm = cm_by_date.get(d, {})
        ifv  = float(fo.get("Index_Futures_VAL",      0) or 0)
        sfv  = float(fo.get("Stock_Futures_VAL",      0) or 0)
        iop  = float(fo.get("Index_Options_PREM_VAL", 0) or 0)
        sop  = float(fo.get("Stock_Options_PREM_VAL", 0) or 0)
        cv   = float(cm.get("CDT_TRADES_VALUES",      0) or 0)
        ft   = ifv + sfv
        op   = iop + sop
        rates = session_rates(d)
        fr   = ft  * rates["fut"]
        orev = op  * rates["opt"]
        cr   = cv  * rates["cash"]
        history.append({
            "timestamp": d,
            "revenue": {
                "has_data":               bool(ft or op or cv),
                "trade_date":             d,
                "futures_turnover":       round(ft,   2),
                "options_premium":        round(op,   2),
                "cash_traded_value":      round(cv,   2),
                "index_futures_turnover": round(ifv,  2),
                "stock_futures_turnover": round(sfv,  2),
                "index_options_premium":  round(iop,  2),
                "stock_options_premium":  round(sop,  2),
                "futures_revenue":        round(fr,   4),
                "options_revenue":        round(orev, 4),
                "cash_revenue":           round(cr,   4),
                "total_revenue":          round(fr + orev + cr, 4),
                "source":                 "historical",
            },
        })
    return history


# ---------------------------------------------------------------------------
# save_hourly_snapshot imported from live_common (handles archiving + prediction)


# ---------------------------------------------------------------------------
# NSE's own listed share price (intraday quote, ~15 min delayed) — listed 2026-09-24
# ---------------------------------------------------------------------------

def fetch_stock_price(ticker="NSE.BO"):
    try:
        import yfinance as yf
        fi = yf.Ticker(ticker).fast_info
        last = fi.last_price
        prev_close = fi.previous_close
        if last is None:
            return None
        return {
            "last_price":     round(float(last), 2),
            "previous_close": round(float(prev_close), 2) if prev_close else None,
            "open":           round(float(fi.open), 2) if fi.open else None,
            "day_high":       round(float(fi.day_high), 2) if fi.day_high else None,
            "day_low":        round(float(fi.day_low), 2) if fi.day_low else None,
            "pct_change":     round((last - prev_close) / prev_close * 100, 2) if prev_close else None,
        }
    except Exception as e:
        print(f"  stock price fetch error: {e}")
        return None


# ---------------------------------------------------------------------------
# India VIX (NSE allIndices; yfinance ^INDIAVIX as fallback)
# ---------------------------------------------------------------------------

def parse_india_vix(payload, ts_iso):
    """The INDIA VIX entry of NSE's allIndices payload, or None. trade_date is
    the payload's timestamp as YYYY-MM-DD (None if absent); main() replaces it
    with marketStatus's Capital Market trade date when it has one."""
    entry = next((d for d in (payload or {}).get("data", []) if d.get("index") == "INDIA VIX"), None)
    if not entry:
        return None

    def _num(v):
        return None if isinstance(v, bool) or not isinstance(v, (int, float)) else round(float(v), 2)

    last = _num(entry.get("last"))
    if last is None:
        return None
    return {
        "last":           last,
        "previous_close": _num(entry.get("previousClose")),
        "change":         _num(entry.get("variation")),
        "pct_change":     _num(entry.get("percentChange")),
        "as_of":          ts_iso,
        "source":         "nse",
        "trade_date":     normalize_trade_date((payload or {}).get("timestamp")),
    }


def fetch_india_vix(session, ts_iso):
    try:
        r = session.get(ALL_INDICES_API, impersonate="chrome", timeout=15)
        if r.status_code == 200 and r.text.strip():
            vix = parse_india_vix(r.json(), ts_iso)
            if vix:
                return vix
    except Exception as e:
        print(f"  allIndices error: {e}")
    try:
        import yfinance as yf
        fi = yf.Ticker("^INDIAVIX").fast_info
        last, prev = fi.last_price, fi.previous_close
        if last is None or not math.isfinite(float(last)):
            return None
        last = float(last)
        prev = float(prev) if prev is not None and math.isfinite(float(prev)) and prev else None
        return {
            "last":           round(last, 2),
            "previous_close": round(prev, 2) if prev else None,
            "change":         round(last - prev, 2) if prev else None,
            "pct_change":     round((last - prev) / prev * 100, 2) if prev else None,
            "as_of":          ts_iso,
            "source":         "yfinance",
        }
    except Exception as e:
        print(f"  India VIX fetch error: {e}")
        return None


def capital_market_trade_date(market_status):
    """marketStatus's Capital Market tradeDate ('19-Nov-2026 10:45') as YYYY-MM-DD, or None."""
    cm = next((m for m in (market_status or {}).get("marketState", []) or []
               if isinstance(m, dict) and m.get("market") == "Capital Market"), {})
    return normalize_trade_date(cm.get("tradeDate"))


def with_trade_date(vix, trade_date):
    """A fresh VIX reading keyed on the exchange's trade date (CLAUDE.md: live
    samples are keyed on the trade date, never the wall clock): marketStatus's,
    else the one parse_india_vix took from allIndices. On a weekday NSE holiday
    it is the previous session's date, so the dashboard shows a close, not "Live"."""
    if vix is None:
        return None
    return {**vix, "trade_date": trade_date or vix.get("trade_date")}


def keep_last_vix(new, previous, ts_iso):
    """A failed fetch keeps the last good reading, flagged stale."""
    prev_vix = previous.get("india_vix")
    if new is None and prev_vix:
        return {**prev_vix, "stale_since": prev_vix.get("stale_since") or previous.get("updated_at")}
    return new


def attach_india_vix(hourly_file, vix):
    """Set india_vix on the existing hourly JSON, leaving the rest as is."""
    if vix is None:
        return False
    try:
        data = json.loads(Path(hourly_file).read_text())
    except Exception:
        return False
    if not isinstance(data, dict):
        return False
    data["india_vix"] = vix
    Path(hourly_file).write_text(json.dumps(data, indent=2, default=str))
    return True


# ---------------------------------------------------------------------------
# Source check (--check): read-only, for .github/workflows/live-sources.yml
# ---------------------------------------------------------------------------

def _summary(lines):
    """Print `lines` and append them to the job summary when there is one."""
    text = "\n".join(lines)
    print(text)
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a") as f:
            f.write(text + "\n")


def check_source():
    """Print getMarketTurnoverSummary's rows as NSE sends them (every field)
    and what fetch_live_turnover makes of them. Writes no file. Returns 1 only
    when NSE could not be reached at all."""
    session = make_session()
    status = None
    try:
        r = session.get(LIVE_TURNOVER, impersonate="chrome", timeout=15)
        status = r.status_code
        raw = r.json().get("data", {}) if r.status_code == 200 and r.text.strip() else None
    except Exception as e:
        print(f"Live turnover error: {e}")
        raw = None
    if raw is None:
        _summary(["## NSE getMarketTurnoverSummary", "",
                  f"NSE could not be reached (HTTP {status}). NSE refuses some runners' addresses: re-run the job."])
        return 1
    lines = ["## NSE getMarketTurnoverSummary", "",
             f"Top-level keys: `{sorted(raw)}`", ""]
    for seg in ("equityDerivatives", "equities"):
        for row in raw.get(seg) or []:
            lines.append(f"- `{seg}` / **{row.get('instrument')}**: `{json.dumps(row, default=str)}`")
    lines += ["", "Parsed:", "", "```", json.dumps(fetch_live_turnover(session), indent=1), "```", ""]
    _summary(lines)
    return 0


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    if "--check" in sys.argv[1:]:
        sys.exit(check_source())

    now_utc = datetime.now(timezone.utc)
    now_ist = now_utc.astimezone(IST)
    ts_iso  = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"[{ts_iso}] NSE live poller starting…")

    if not in_market_session(now_ist) and os.environ.get("FORCE_POLL") != "1":
        print(f"Outside market session ({now_ist:%a %H:%M} IST) — nothing to do")
        return

    previous = {}
    if OUTPUT_FILE.exists():
        try:
            previous = json.loads(OUTPUT_FILE.read_text())
        except Exception:
            previous = {}

    session = make_session()

    # ── 1. Market status ──
    market_status = fetch_market_status(session)
    if market_status:
        nifty = next(
            (m for m in market_status.get("marketState", []) if m.get("market") == "Capital Market"), {}
        )
        print(f"NIFTY 50: {nifty.get('last')}  ({nifty.get('percentChange')}%)  [{nifty.get('marketStatus')}]")

    # ── 2. Live turnover (primary — same source as NSE homepage) ──
    revenue = fetch_live_turnover(session)

    # A failed fetch keeps the last good value (flagged stale) rather than
    # overwriting it with null.
    if not (revenue and revenue.get("has_data")) and previous.get("revenue"):
        revenue = {**previous["revenue"],
                   "stale_since": previous["revenue"].get("stale_since") or previous.get("updated_at")}
        print(f"Live turnover unavailable — keeping last good value (stale since {revenue['stale_since']})")

    # ── 3. Monthly history (for chart) ──
    month_history = fetch_historical_month(session)
    if month_history is None:
        month_history = previous.get("history") or []

    # ── 4. If today's live data came back, replace/append today's entry in history ──
    if revenue and revenue["has_data"] and not revenue.get("stale_since"):
        today_str = revenue["trade_date"]
        # Remove any existing entry for today from history (will be replaced by live)
        month_history = [h for h in month_history if h["timestamp"] != today_str]
        month_history.append({
            "timestamp": today_str,
            "revenue":   {**revenue, "source": "live"},
        })
        month_history.sort(key=lambda x: x["timestamp"])

    # ── 5. Hourly snapshot + archive ──
    if revenue and not revenue.get("stale_since"):
        save_hourly_snapshot(revenue, now_ist, HOURLY_FILE, HISTORY_FILE, exchange="nse")

    # ── 6. India VIX ──
    fresh_vix = with_trade_date(fetch_india_vix(session, ts_iso), capital_market_trade_date(market_status))
    vix = keep_last_vix(fresh_vix, previous, ts_iso)
    if vix:
        print(f"India VIX: {vix['last']}  ({vix.get('pct_change')}%)  [{vix['source']}]")
        attach_india_vix(HOURLY_FILE, vix)

    # ── 7b. NSE's own share price ──
    print("Stock price:")
    stock_price = fetch_stock_price("NSE.BO")
    if stock_price:
        print(f"  NSE.BO {stock_price['last_price']}  ({stock_price['pct_change']}%)")

    # ── 8. Write nse_live.json ──
    payload = {
        "updated_at":    ts_iso,
        "market_status": market_status,
        "revenue":       revenue,
        "history":       month_history,
        "stock_price":   stock_price,
        "india_vix":     vix,
    }
    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_FILE.write_text(json.dumps(payload, indent=2, default=str))
    size     = OUTPUT_FILE.stat().st_size
    hist_len = len(month_history)
    print(f"Wrote {OUTPUT_FILE} ({size} bytes, {hist_len} history entries)")


if __name__ == "__main__":
    main()
