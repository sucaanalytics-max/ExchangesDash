"""
NSE Cloud Pipeline — GitHub Actions Daily Updater
Fetches NSE data via curl_cffi, upserts to Supabase, recomputes all aggregates,
writes dashboard_data.json + enriched_data.json for Vercel static build.

Environment variables (set as GitHub Secrets):
  SUPABASE_URL        — e.g. https://xxxx.supabase.co
  SUPABASE_KEY        — service_role key (not anon)
"""

import json
import os
import sys
import math
import time
from datetime import datetime, timedelta
from pathlib import Path
from collections import OrderedDict

# Load .env for local development
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

# ── Config ──
SUPABASE_URL = os.environ.get("SUPABASE_URL", "")
SUPABASE_KEY = os.environ.get("SUPABASE_KEY", "")
# Tags the rows this pipeline writes (column pipeline_source, see
# supabase_cutover.sql) so two writers can be told apart. Unset = no tag.
PIPELINE_SOURCE = os.environ.get("PIPELINE_SOURCE", "").strip()

SCRIPT_DIR = Path(__file__).parent
PROJECT_ROOT = SCRIPT_DIR.parent
DATA_DIR = PROJECT_ROOT / "data"
DASHBOARD_DIR = PROJECT_ROOT / "dashboard"

# ── Take Rates: each row at its date's standard rates (fee_register.pricing_rates,
# standard_rates below); the date-effective variant prices each day at the rules
# then in force. take_rates.py's constants (today's standard rates) are only the
# fo_revenue / cash_revenue defaults and the published take_rates block ──
import fee_register
import nse_reported_pnl
import trading_calendar
from take_rates import NSE_TR_FUT as TR_FUT, NSE_TR_OPT as TR_OPT, NSE_TR_CASH as TR_CASH


# ═══════════════════════════════════════════════════════════════
# SECTION 0: VIX DATA FETCHER (Yahoo Finance ^INDIAVIX)
# ═══════════════════════════════════════════════════════════════

def fetch_indiavix_map(start_date, end_date):
    """Fetch India VIX closing prices from Yahoo Finance.
    Returns {date_str: vix_value} for the given date range, or {} on failure.
    """
    try:
        import yfinance as yf
        end_dt = datetime.strptime(end_date, "%Y-%m-%d") + timedelta(days=2)
        ticker = yf.Ticker("^INDIAVIX")
        hist = ticker.history(start=start_date, end=end_dt.strftime("%Y-%m-%d"))
        if hist.empty:
            print("WARNING: No VIX data returned from Yahoo Finance")
            return {}
        # A partial current-day bar can carry Close NaN: skip it, or json.dump
        # writes a bare NaN that the dashboard's JSON.parse rejects
        result = {}
        for idx, row in hist.iterrows():
            close = float(row["Close"])
            if math.isfinite(close) and close > 0:
                result[str(idx.date())] = round(close, 4)
        print(f"Fetched {len(result)} India VIX data points ({start_date} to {end_date})")
        return result
    except ImportError:
        print("WARNING: yfinance not installed — VIX data unavailable. Run: pip install yfinance")
        return {}
    except Exception as e:
        print(f"WARNING: VIX fetch failed (non-fatal): {e}")
        return {}


def _finite_vix(value):
    """A VIX value as a float, or 0 when it is missing, non-numeric or not finite."""
    try:
        v = float(value or 0)
    except (TypeError, ValueError):
        return 0.0
    return v if math.isfinite(v) else 0.0


def apply_vix(all_daily, fetch=None, refresh_last=10):
    """Fill India VIX on rows missing it and re-check the last `refresh_last`
    rows (trading days), whose yfinance value can be the previous day's close.
    Older non-zero rows are never touched, and 0 never overwrites a value.
    A non-finite value (NaN, inf) is never written and counts as missing.
    `fetch` defaults to fetch_indiavix_map, looked up at call time.
    Returns the changed dates in date order."""
    if fetch is None:
        fetch = fetch_indiavix_map
    if not all_daily:
        return []
    recent = all_daily[-refresh_last:] if refresh_last > 0 else []
    recent_dates = {r["date"] for r in recent}
    zero = [r["date"] for r in all_daily if not _finite_vix(r.get("vix"))]
    starts = zero[:1] + [recent[0]["date"]] if recent else zero[:1]
    if not starts:
        print("All records already have VIX data")
        return []
    vix_start, vix_end = min(starts), all_daily[-1]["date"]
    print(f"Fetching VIX for {len(zero)} records missing it and the last "
          f"{len(recent)} days ({vix_start} to {vix_end})")
    vix_map = fetch(vix_start, vix_end)
    if not vix_map:
        return []
    changed = []
    for rec in all_daily:
        new = _finite_vix(vix_map.get(rec["date"]))
        if new <= 0:
            continue
        old = _finite_vix(rec.get("vix"))
        if old == 0 or (rec["date"] in recent_dates and abs(new - old) > 0.005):
            rec["vix"] = new
            changed.append(rec["date"])
    filled = sum(1 for r in all_daily if _finite_vix(r.get("vix")) > 0)
    print(f"VIX applied: {len(changed)} changed; {filled}/{len(all_daily)} records now have VIX data")
    return changed


# ═══════════════════════════════════════════════════════════════
# SECTION 1: NSE DATA FETCHER (curl_cffi with Chrome impersonation)
# ═══════════════════════════════════════════════════════════════

def nse_session():
    """A curl_cffi session with NSE's cookies (homepage warm-up)."""
    try:
        from curl_cffi import requests as cffi_requests
    except ImportError:
        print("ERROR: curl_cffi not installed. Run: pip install curl_cffi")
        sys.exit(1)

    session = cffi_requests.Session()

    # Warm up — get session cookies from NSE homepage
    print("Warming up NSE session...")
    resp = session.get("https://www.nseindia.com/", impersonate="chrome")
    if resp.status_code != 200:
        print(f"WARNING: Homepage returned {resp.status_code}, trying API anyway...")
    return session


def _get_json(session, url, missing_ok=False):
    print(f"Fetching: {url}")
    resp = session.get(url, impersonate="chrome", timeout=30)
    if resp.status_code != 200:
        if missing_ok:
            print(f"  HTTP {resp.status_code} — month not published yet, treating as empty")
            return []
        raise RuntimeError(f"NSE returned HTTP {resp.status_code} for {url}")
    return resp.json().get("data", []) or []


def fetch_fo_month(session, m, missing_ok=False):
    """NSE's daily F&O business-growth rows for the month of datetime `m`."""
    return _get_json(session, "https://www.nseindia.com/api/historicalOR/fo/tbg/daily"
                     f"?month={m.strftime('%b')}&year={m.year}", missing_ok)


def fetch_cm_month(session, m, missing_ok=False):
    """NSE's daily cash-market business-growth rows for the month of `m`."""
    return _get_json(session, "https://www.nseindia.com/api/historicalOR/cm/tbg/daily"
                     f"?month={m.strftime('%b')}&year={m.strftime('%y')}", missing_ok)


def fetch_nse_data(session=None):
    """Fetch current month's F&O and Cash data from NSE APIs."""
    session = session or nse_session()

    now = datetime.now()
    prev = now.replace(day=1) - timedelta(days=1)
    # Early in a month also fetch the previous one: a month-end session that
    # NSE publishes late would otherwise never be requested again.
    months = [now, prev] if now.day <= 5 else [now]

    fo_data, cm_data = [], []
    for m in months:
        # The current month may not exist yet in its first days
        missing_ok = (m is now and now.day <= 5)
        fo_data += fetch_fo_month(session, m, missing_ok)
        cm_data += fetch_cm_month(session, m, missing_ok)
    if not fo_data and prev not in months:
        # First trading day of the month not published yet
        fo_data = fetch_fo_month(session, prev)
        cm_data = fetch_cm_month(session, prev)

    print(f"F&O records: {len(fo_data)}, Cash records: {len(cm_data)}")
    return {"data": fo_data}, {"data": cm_data}


# ═══════════════════════════════════════════════════════════════
# SECTION 2: DATA PARSING (same logic as nse_updater.py)
# ═══════════════════════════════════════════════════════════════

def date_to_fy_quarter(dt):
    m, y = dt.month, dt.year
    if m >= 4:
        fy_year = y + 1
        q = 1 if m <= 6 else (2 if m <= 9 else 3)
    else:
        fy_year = y
        q = 4
    return f"Q{q} FY {fy_year}"

def date_to_fy_month(dt):
    fy_year = dt.year + 1 if dt.month >= 4 else dt.year
    return f"FY {fy_year} {dt.strftime('%B')}"

def date_to_fy(dt):
    fy_year = dt.year + 1 if dt.month >= 4 else dt.year
    return f"FY {fy_year}"

def standard_rates(d):
    """{product: two-sided fraction} a row dated `d` is published at
    (fee_register.pricing_rate: the rules of 31 Dec 2026 for every day before
    1 Jan 2027, the rule in force on the day from then on)."""
    return fee_register.pricing_rates("NSE", d)


def fo_revenue(if_turnover, sf_turnover, io_premium, so_premium, tr_fut=TR_FUT, tr_opt=TR_OPT):
    """F&O revenue fields (₹ Cr): futures on notional turnover, options on
    premium. The one formula for parsed rows and date-effective re-pricing.
    The default rates are today's: pass the row date's (standard_rates) for
    any other day."""
    if_rev  = if_turnover * tr_fut
    sf_rev  = sf_turnover * tr_fut
    fut_rev = if_rev + sf_rev
    io_rev  = io_premium * tr_opt
    so_rev  = so_premium * tr_opt
    opt_rev = io_rev + so_rev
    fo_rev  = fut_rev + opt_rev
    return {
        "if_rev": round(if_rev, 4),
        "sf_rev": round(sf_rev, 4),
        "fut_rev": round(fut_rev, 4),
        "io_rev": round(io_rev, 4),
        "so_rev": round(so_rev, 4),
        "opt_rev": round(opt_rev, 4),
        "fo_rev": round(fo_rev, 4),
    }

def cash_revenue(cash_traded_value, tr_cash=TR_CASH):
    """Cash revenue (₹ Cr); default rate today's, as fo_revenue."""
    return round(cash_traded_value * tr_cash, 4)

def total_revenue(row):
    """total_rev from a row's (rounded) fo_rev and cash_rev."""
    return round(row["fo_rev"] + row["cash_rev"], 4)

def parse_fo_record(rec):
    d = rec.get("data", rec)
    date_str = d.get("date", d.get("F_TIMESTAMP", ""))
    dt = datetime.strptime(date_str, "%d-%b-%Y")

    if_turnover   = float(d.get("Index_Futures_VAL", 0))
    sf_turnover   = float(d.get("Stock_Futures_VAL", 0))
    io_notional   = float(d.get("Index_Options_VAL", 0))
    io_premium    = float(d.get("Index_Options_PREM_VAL", 0))
    so_notional   = float(d.get("Stock_Options_VAL", 0))
    so_premium    = float(d.get("Stock_Options_PREM_VAL", 0))
    io_pcr        = float(d.get("Index_Options_PUT_CALL_RATIO", 0))
    total_contracts = int(d.get("F&O_Total_QTY", 0))
    total_turnover  = float(d.get("F&O_Total_VAL", 0))

    total_premium  = io_premium + so_premium
    total_notional = io_notional + so_notional
    pn_ratio = total_premium / total_notional if total_notional > 0 else 0
    rates = standard_rates(dt.strftime("%Y-%m-%d"))

    segments = {field: _count(d, key) for field, key in SEGMENT_CONTRACT_KEYS.items()}
    if None not in segments.values() and sum(segments.values()) != total_contracts:
        print(f"WARNING: {dt.strftime('%Y-%m-%d')} segment contracts {segments} "
              f"do not add up to F&O_Total_QTY {total_contracts}")

    return {
        "date": dt.strftime("%Y-%m-%d"),
        "day": dt.strftime("%A"),
        "fy_quarter": date_to_fy_quarter(dt),
        "fy_month": date_to_fy_month(dt),
        "fy": date_to_fy(dt),
        "if_turnover": round(if_turnover, 2),
        "sf_turnover": round(sf_turnover, 2),
        "io_notional": round(io_notional, 2),
        "io_premium": round(io_premium, 2),
        "so_notional": round(so_notional, 2),
        "so_premium": round(so_premium, 2),
        "io_pcr": round(io_pcr, 2),
        "total_contracts": total_contracts,
        "total_turnover": round(total_turnover, 2),
        **segments,
        **fo_revenue(if_turnover, sf_turnover, io_premium, so_premium, rates["fut"], rates["opt"]),
        "pn_ratio": pn_ratio,
        "vix": 0,
        "_dt": dt,
    }

def parse_cm_record(rec):
    d = rec.get("data", rec)
    date_str = d.get("F_TIMESTAMP", "")
    dt = datetime.strptime(date_str, "%d-%b-%Y")
    cash_traded_value = float(d.get("CDT_TRADES_VALUES", 0))
    return {
        "date": dt.strftime("%Y-%m-%d"),
        "cash_traded_value": round(cash_traded_value, 2),
        "cash_rev": cash_revenue(cash_traded_value, standard_rates(dt.strftime("%Y-%m-%d"))["cash"]),
        # Activity detail (not used in revenue). NSE reports the quantity in
        # lakh shares; stored as shares, the unit of BSE's cash_quantity.
        "cash_trades": _count(d, "CDT_NOS_OF_TRADES"),
        "cash_securities": _count(d, "CDT_NOS_OF_SECURITY_TRADES"),
        "cash_quantity": _count(d, "CDT_TRADES_QTY", scale=LAKH),
    }


# ── Activity detail: trade counts and per-segment contracts ─────────────────
# Counts carried on every daily row for downstream users (they feed no revenue
# figure). Rows stored before these were parsed, and the shadow-mode rows from
# 2026-10-16 (no per-segment contracts), are filled in by fill_detail_fields
# from a re-fetch of their months; turnover and revenue are never touched.
LAKH = 100_000
CASH_DETAIL_FIELDS = ("cash_trades", "cash_securities", "cash_quantity")
SEGMENT_CONTRACT_KEYS = {
    "if_contracts": "Index_Futures_QTY",
    "sf_contracts": "Stock_Futures_QTY",
    "io_contracts": "Index_Options_QTY",
    "so_contracts": "Stock_Options_QTY",
}
DETAIL_FIELDS = CASH_DETAIL_FIELDS + tuple(SEGMENT_CONTRACT_KEYS)


def _count(d, key, scale=1):
    """An NSE count field as an int (× scale), or None when absent or blank:
    a missing figure is never published as 0."""
    v = d.get(key)
    if v is None or str(v).strip() in ("", "-"):
        return None
    try:
        return int(round(float(str(v).replace(",", "")) * scale))
    except (TypeError, ValueError):
        return None


def missing_detail(row):
    """Which archive a row's missing activity detail comes from: a subset of
    {"cm", "fo"}. Segment contracts that are all zero on a day with contracts
    count as missing (nse_daily stored them so from 2026-10-12)."""
    parts = set()
    if any(row.get(k) is None for k in CASH_DETAIL_FIELDS):
        parts.add("cm")
    seg = [row.get(k) for k in SEGMENT_CONTRACT_KEYS]
    if any(v is None for v in seg) or (
            float(row.get("total_contracts") or 0) > 0 and not any(seg)):
        parts.add("fo")
    return parts


def detail_months(rows, skip=()):
    """{(year, month): {"cm", "fo"}} for rows missing detail, oldest first;
    months in `skip` (already fetched this run) are left out."""
    out = {}
    for r in rows:
        parts = missing_detail(r)
        ym = (int(r["date"][:4]), int(r["date"][5:7]))
        if parts and ym not in skip:
            out.setdefault(ym, set()).update(parts)
    return dict(sorted(out.items()))


def fill_detail_fields(rows, fo_by_date, cm_by_date):
    """Set the activity-detail fields of `rows` (in place) from parsed F&O
    and cash records keyed by date. Only DETAIL_FIELDS change, and only with
    published values. Returns the dates that changed."""
    changed = set()
    for r in rows:
        fresh = {}
        if "cm" in missing_detail(r) and r["date"] in cm_by_date:
            cm = cm_by_date[r["date"]]
            fresh.update({k: cm.get(k) for k in CASH_DETAIL_FIELDS})
            stored, published = _num(r, "cash_traded_value"), _num(cm, "cash_traded_value")
            if published and abs(stored - published) > 0.01:
                print(f"NOTE: {r['date']} stored cash_traded_value {stored} differs from "
                      f"NSE's {published}; revenue left as stored")
        if "fo" in missing_detail(r) and r["date"] in fo_by_date:
            fo = fo_by_date[r["date"]]
            fresh.update({k: fo.get(k) for k in SEGMENT_CONTRACT_KEYS})
        fresh = {k: v for k, v in fresh.items() if v is not None and r.get(k) != v}
        if fresh:
            r.update(fresh)
            changed.add(r["date"])
    return changed


# ── Confirmed cash-turnover corrections ─────────────────────────────────────
# Stored rows whose cash traded value is wrong, each with the figure confirmed
# from NSE files independent of the business-growth archive this pipeline
# reads. Shadow mode never rewrites a stored row, so these are applied
# explicitly on every run. "stored" is the wrong value being replaced: a row
# already at the confirmed figure (e.g. nse_daily fixed at cutover) is a no-op,
# and a row holding any other value is left alone with a warning. Only add a
# date once its figure is confirmed, and name the source.
#
# Confirmed 2026-11-02 from NSE's Market Activity report (archives/equities/
# mkt/MA<DDMMYY>.csv: header lines "Traded Value (Rs. In Crores)", "Traded
# Quantity (in Lakhs)", "Number of Trades") and the CM bhavcopy summed over all
# series (legacy cm<DD><MON><YYYY>bhav.csv.zip for 2023, UDiFF BhavCopy_NSE_CM_
# 0_0_0_<YYYYMMDD>_F_0000.csv.zip for 2025; securities = its row count). For
# 2023-08-11, which has no MA report, the second source is the market-total row
# of Pd110823.csv in archives/equities/bhavcopy/pr/PR110823.zip. On seven
# control days (2023-08-04/10/16, 2025-06-12/16, 2025-12-11/12) these files
# reproduce the business-growth archive's value, trades, quantity and
# securities exactly. Quantities are stored the archive's way: lakh shares to
# two decimals, times LAKH.
NSE_CASH_CORRECTIONS = {
    # Missing from NSE's Aug-2023 business-growth archive; stored with cash 0.
    "2023-08-07": {"stored": 0, "cash_traded_value": 72004.11, "cash_trades": 26047803,
                   "cash_securities": 2518, "cash_quantity": 3899524000,
                   "source": "MA070823.csv and cm07AUG2023bhav.csv.zip"},
    "2023-08-08": {"stored": 0, "cash_traded_value": 75684.62, "cash_trades": 26511968,
                   "cash_securities": 2486, "cash_quantity": 3874596000,
                   "source": "MA080823.csv and cm08AUG2023bhav.csv.zip"},
    "2023-08-09": {"stored": 0, "cash_traded_value": 73035.56, "cash_trades": 24929653,
                   "cash_securities": 2479, "cash_quantity": 4127955000,
                   "source": "MA090823.csv and cm09AUG2023bhav.csv.zip"},
    "2023-08-11": {"stored": 0, "cash_traded_value": 75826.21, "cash_trades": 25955635,
                   "cash_securities": 2491, "cash_quantity": 3799221000,
                   "source": "cm11AUG2023bhav.csv.zip and Pd110823.csv (PR110823.zip); no MA report"},
    "2023-08-14": {"stored": 0, "cash_traded_value": 67601.46, "cash_trades": 26422116,
                   "cash_securities": 2493, "cash_quantity": 3404087000,
                   "source": "MA140823.csv and cm14AUG2023bhav.csv.zip"},
    # nse_daily held 119,525.75, which none of NSE's files for the day show;
    # the archive, MA report and bhavcopy all give 104,981.80.
    "2025-06-13": {"stored": 119525.75, "cash_traded_value": 104981.80,
                   "source": "MA130625.csv and BhavCopy_NSE_CM_0_0_0_20250613_F_0000.csv.zip"},
    # nse_daily held 2025-12-11's figure (79,300.78) for this day too.
    "2025-12-15": {"stored": 79300.78, "cash_traded_value": 79972.97,
                   "source": "MA151225.csv and BhavCopy_NSE_CM_0_0_0_20251215_F_0000.csv.zip"},
}
CASH_CORRECTION_FIELDS = ("cash_traded_value",) + CASH_DETAIL_FIELDS


def apply_cash_corrections(rows, corrections=None):
    """Copies of `rows` whose cash_traded_value is an entry's known-wrong
    `stored` value, set to the confirmed figure (plus any cash counts the
    entry carries); cash_rev (at the row date's standard rate) and total_rev
    via cash_revenue / total_revenue.
    F&O fields are kept and the input is not modified."""
    corrections = NSE_CASH_CORRECTIONS if corrections is None else corrections
    out = []
    for r in rows:
        c = corrections.get(r["date"])
        if not c:
            continue
        stored = _num(r, "cash_traded_value")
        if abs(stored - c["cash_traded_value"]) < 0.005:
            continue
        if abs(stored - c["stored"]) >= 0.005:
            print(f"WARNING: {r['date']} cash_traded_value {stored} is neither the known-wrong "
                  f"{c['stored']} nor the confirmed {c['cash_traded_value']}; left as stored")
            continue
        fixed = dict(r)
        fixed.update({k: c[k] for k in CASH_CORRECTION_FIELDS if c.get(k) is not None})
        fixed["cash_rev"] = cash_revenue(fixed["cash_traded_value"], standard_rates(r["date"])["cash"])
        fixed["total_rev"] = total_revenue(fixed)
        out.append(fixed)
    return out


BACKFILL_MAX_MONTHS = 48          # Apr 2023 → today is 43 months
BACKFILL_TIME_BUDGET_S = 300      # the job's timeout is 15 min; the rest waits a run
BACKFILL_PAUSE_S = 1.0


def fetch_detail_months(session, months, clock=time.monotonic, pause=time.sleep):
    """Re-fetch NSE's archives for `months` ({(y, m): {"cm", "fo"}}) and
    return (fo_by_date, cm_by_date) of parsed records. A month that fails is
    skipped with a warning (retried next run); stops at the time budget."""
    fo_by, cm_by = {}, {}
    start = clock()
    for i, ((y, mo), parts) in enumerate(months.items()):
        if i >= BACKFILL_MAX_MONTHS or clock() - start > BACKFILL_TIME_BUDGET_S:
            print(f"Backfill stopped after {i} month(s); the rest continue next run")
            break
        m = datetime(y, mo, 1)
        try:
            if "fo" in parts:
                for rec in fetch_fo_month(session, m):
                    p = parse_fo_record(rec)
                    fo_by[p["date"]] = p
            if "cm" in parts:
                for rec in fetch_cm_month(session, m):
                    p = parse_cm_record(rec)
                    cm_by[p["date"]] = p
        except Exception as e:
            print(f"WARNING: backfill of {m:%b %Y} failed ({e}); retried next run")
        pause(BACKFILL_PAUSE_S)
    return fo_by, cm_by


def _num(row, key):
    return float(row.get(key) or 0)


def reprice_date_effective(daily):
    """Copies of `daily` rows with every revenue field re-priced from turnover
    at the fee rules in force on each row's date (scripts/fee_register.py),
    plus fee_basis (least exact basis of the row's products) and
    fee_basis_by_product. Same formulas and rounding as parsed rows.

    A row whose rules all equal its standard rates is already priced at them
    and keeps its stored figures, so both variants agree exactly from
    2026-03-01 (some stored total_rev values were rounded from unrounded
    components and would otherwise differ by ₹0.0001 Cr)."""
    out = []
    for d in daily:
        rates = fee_register.day_rates("NSE", d["date"])
        std = standard_rates(d["date"])
        r = dict(d)
        if any(rates[p][0] != std[p] for p in fee_register.PRODUCTS):
            r.update(fo_revenue(_num(d, "if_turnover"), _num(d, "sf_turnover"),
                                _num(d, "io_premium"), _num(d, "so_premium"),
                                rates["fut"][0], rates["opt"][0]))
            r["cash_rev"] = cash_revenue(_num(d, "cash_traded_value"), rates["cash"][0])
            r["total_rev"] = total_revenue(r)
        r["fee_basis"] = fee_register.combined_basis(b for _, b in rates.values())
        r["fee_basis_by_product"] = {p: b for p, (_, b) in rates.items()}
        out.append(r)
    return out


REV_FIELDS = ("if_rev", "sf_rev", "fut_rev", "io_rev", "so_rev", "opt_rev", "fo_rev", "cash_rev", "total_rev")
PRICING_TOL = 0.00015   # ₹ Cr: the 4-decimal rounding of each revenue field
# (216 stored total_rev values are rounded from unrounded parts, ₹0.0001 off)


def priced_at_standard(d):
    """The revenue fields of row `d` re-computed from its turnover at the
    standard rates of its date."""
    rates = standard_rates(d["date"])
    r = fo_revenue(_num(d, "if_turnover"), _num(d, "sf_turnover"),
                   _num(d, "io_premium"), _num(d, "so_premium"), rates["fut"], rates["opt"])
    r["cash_rev"] = cash_revenue(_num(d, "cash_traded_value"), rates["cash"])
    r["total_rev"] = total_revenue(r)
    return r


def mispriced(d):
    """Revenue fields of row `d` that differ from its date's standard rates."""
    want = priced_at_standard(d)
    return [k for k in REV_FIELDS if abs(_num(d, k) - want[k]) > PRICING_TOL]


def enforce_pricing(daily):
    """(rows, repaired): `daily` with every row priced at its own date's
    standard rates, and copies of the rows that were not (stored before a fee
    change was recorded, or priced at another date's rate), for re-upserting.
    A fee change therefore lands on its effective date and nowhere else."""
    out, repaired = [], []
    for d in daily:
        if mispriced(d):
            fixed = dict(d, **priced_at_standard(d))
            out.append(fixed)
            repaired.append(fixed)
        else:
            out.append(d)
    return out, repaired


def assert_priced(daily, what="published"):
    """Raise if any row is not at its date's standard rates."""
    bad = [(d["date"], mispriced(d)) for d in daily if mispriced(d)]
    if bad:
        raise RuntimeError(f"{len(bad)} {what} NSE row(s) not at their date's standard rates: {bad[:10]}")


# ═══════════════════════════════════════════════════════════════
# SECTION 3: SUPABASE OPERATIONS
# ═══════════════════════════════════════════════════════════════

def get_supabase_client():
    from supabase import create_client
    return create_client(SUPABASE_URL, SUPABASE_KEY)

def get_existing_dates(supabase, batch_size=1000):
    """Every date stored in nse_daily, read in pages: the API returns at most
    1,000 rows a request, so a single select would miss dates once the table
    holds more."""
    dates, offset = set(), 0
    while True:
        result = (supabase.table("nse_daily")
                  .select("date")
                  .order("date")
                  .range(offset, offset + batch_size - 1)
                  .execute())
        dates.update(row["date"] for row in result.data)
        if len(result.data) < batch_size:
            return dates
        offset += batch_size

def upsert_daily_records(supabase, records):
    """Upsert parsed daily records into Supabase."""
    if not records:
        return 0

    # Remove internal keys, prepare for upsert
    clean = []
    for r in records:
        row = {k: v for k, v in r.items() if k != "_dt"}
        clean.append(row)

    # Upsert in batches of 50
    inserted = 0
    for i in range(0, len(clean), 50):
        batch = [dict(r, pipeline_source=PIPELINE_SOURCE) if PIPELINE_SOURCE else r
                 for r in clean[i:i+50]]
        supabase.table("nse_daily").upsert(batch, on_conflict="date").execute()
        inserted += len(batch)

    return inserted

def fetch_all_daily(supabase):
    """Fetch all daily records from Supabase, ordered by date."""
    all_records = []
    offset = 0
    batch_size = 1000
    while True:
        result = (supabase.table("nse_daily")
                  .select("*")
                  .order("date")
                  .range(offset, offset + batch_size - 1)
                  .execute())
        if not result.data:
            break
        all_records.extend(result.data)
        if len(result.data) < batch_size:
            break
        offset += batch_size
    return all_records

def quarter_sort_key(label):
    """'Q3 FY 2026' → (2026, 3), so quarters sort chronologically. Ordering by
    the label text puts every Q1 before every Q2 regardless of year."""
    try:
        q, _, fy = str(label).split()
        return (int(fy), int(q[1:]))
    except (ValueError, AttributeError):
        return (0, 0)


def fetch_pnl(supabase):
    """Fetch P&L data, oldest quarter first."""
    result = supabase.table("nse_pnl").select("*").execute()
    return sorted(result.data, key=lambda r: quarter_sort_key(r.get("quarter")))

def fetch_pnl_fy(supabase):
    result = supabase.table("nse_pnl_fy").select("*").order("fy").execute()
    return result.data

def fetch_cost_ratios(supabase):
    result = supabase.table("nse_cost_ratios").select("*").execute()
    return {row["quarter"]: {k: v for k, v in row.items() if k != "quarter"} for row in result.data}

def save_aggregates(supabase, key, data):
    """Save a computed aggregate to nse_aggregates table."""
    supabase.table("nse_aggregates").upsert({
        "key": key,
        "data": data,
        "updated_at": datetime.utcnow().isoformat()
    }, on_conflict="key").execute()

def log_pipeline_run(supabase, new_days, latest_date, status="success", details=""):
    supabase.table("nse_pipeline_runs").insert({
        "new_days_added": new_days,
        "latest_date": latest_date,
        "status": status,
        "details": details,
        "source": PIPELINE_SOURCE or "github_actions"
    }).execute()


# ═══════════════════════════════════════════════════════════════
# SECTION 4: AGGREGATE COMPUTATIONS (same as nse_updater.py)
# ═══════════════════════════════════════════════════════════════

def recompute_quarterly(daily):
    quarters = OrderedDict()
    for d in daily:
        q = d["fy_quarter"]
        if q not in quarters:
            quarters[q] = {"quarter": q, "opt_rev": 0, "fut_rev": 0, "cash_rev": 0,
                           "total_rev": 0, "days": 0, "io_rev": 0, "so_rev": 0,
                           "if_rev": 0, "sf_rev": 0}
        for k in ["opt_rev","fut_rev","cash_rev","total_rev","io_rev","so_rev","if_rev","sf_rev"]:
            quarters[q][k] += float(d.get(k, 0) or 0)
        quarters[q]["days"] += 1

    return [{k: round(v, 2) if isinstance(v, float) else v
             for k, v in q.items()} for q in quarters.values()]

def recompute_monthly(daily):
    months = OrderedDict()
    for d in daily:
        m = d["fy_month"]
        if m not in months:
            months[m] = {"month": m, "opt_rev": 0, "fut_rev": 0, "cash_rev": 0,
                         "total_rev": 0, "days": 0}
        for k in ["opt_rev","fut_rev","cash_rev","total_rev"]:
            months[m][k] += float(d.get(k, 0) or 0)
        months[m]["days"] += 1

    return [{k: round(v, 2) if isinstance(v, float) else v
             for k, v in m.items()} for m in months.values()]

def week_label(d):
    """Monday of the row's week, 'YYYY-MM-DD' (the weekly aggregate's key)."""
    dt = datetime.strptime(d["date"], "%Y-%m-%d")
    return (dt - timedelta(days=dt.weekday())).strftime("%Y-%m-%d")

def recompute_weekly(daily):
    weeks = OrderedDict()
    for d in daily:
        wk = week_label(d)
        if wk not in weeks:
            weeks[wk] = {"week": wk, "opt_rev": 0, "fut_rev": 0, "cash_rev": 0,
                         "total_rev": 0, "days": 0}
        for k in ["opt_rev","fut_rev","cash_rev","total_rev"]:
            weeks[wk][k] += float(d.get(k, 0) or 0)
        weeks[wk]["days"] += 1

    return [{k: round(v, 2) if isinstance(v, float) else v
             for k, v in w.items()} for w in weeks.values()]

def recompute_dow_avg(daily):
    recent = daily[-50:] if len(daily) > 50 else daily
    days = ["Monday","Tuesday","Wednesday","Thursday","Friday"]
    dow = {}
    for day_name in days:
        day_data = [d for d in recent if d["day"] == day_name]
        if day_data:
            n = len(day_data)
            dow[day_name] = {
                "avg_total": round(sum(float(d.get("total_rev",0) or 0) for d in day_data) / n, 4),
                "avg_options": round(sum(float(d.get("opt_rev",0) or 0) for d in day_data) / n, 4),
                "avg_futures": round(sum(float(d.get("fut_rev",0) or 0) for d in day_data) / n, 4),
                "avg_cash": round(sum(float(d.get("cash_rev",0) or 0) for d in day_data) / n, 4),
                "count": n,
            }
        else:
            dow[day_name] = {"avg_total": 0, "avg_options": 0, "avg_futures": 0, "avg_cash": 0, "count": 0}
    return dow

def compute_summary(daily, quarterly):
    last = daily[-1] if daily else {}
    cq = quarterly[-1] if quarterly else {}
    last5 = daily[-5:] if len(daily) >= 5 else daily
    prev5 = daily[-10:-5] if len(daily) >= 10 else []
    l5_total = sum(float(d.get("total_rev",0) or 0) for d in last5)
    p5_total = sum(float(d.get("total_rev",0) or 0) for d in prev5)
    wow = (l5_total - p5_total) / p5_total if p5_total else 0

    return {
        "current_quarter": cq.get("quarter", ""),
        "cq_total_rev": round(float(cq.get("total_rev", 0)), 2),
        "cq_options_rev": round(float(cq.get("opt_rev", 0)), 2),
        "cq_futures_rev": round(float(cq.get("fut_rev", 0)), 2),
        "cq_cash_rev": round(float(cq.get("cash_rev", 0)), 2),
        "cq_trading_days": cq.get("days", 0),
        "last5_total": round(l5_total, 2),
        "prev5_total": round(p5_total, 2),
        "wow_change": round(wow, 4),
        "last_date": last.get("date", ""),
    }


# ═══════════════════════════════════════════════════════════════
# SECTION 5: ENRICHED DATA (segment summaries, predictor)
# ═══════════════════════════════════════════════════════════════

def seg_summary(daily_data, rev_key):
    q = recompute_quarterly(daily_data)
    cq = q[-1] if q else None
    pq = q[-2] if len(q) > 1 else None
    yoy_q = None
    if cq:
        parts = cq["quarter"].split()
        target_label = f"{parts[0]} FY {int(parts[2]) - 1}"
        yoy_q = next((x for x in q if x["quarter"] == target_label), None)

    cq_avg = float(cq[rev_key]) / max(cq["days"], 1) if cq else 0
    pq_avg = float(pq[rev_key]) / max(pq["days"], 1) if pq else 0
    yoy_avg = float(yoy_q[rev_key]) / max(yoy_q["days"], 1) if yoy_q else 0

    quarterly_data = {
        "current":  {"label": cq["quarter"] if cq else "", "value": round(cq_avg, 4),
                     "qoq": round((cq_avg - pq_avg) / pq_avg, 4) if pq_avg else 0,
                     "yoy": round((cq_avg - yoy_avg) / yoy_avg, 4) if yoy_avg else 0},
        "previous": {"label": pq["quarter"] if pq else "", "value": round(pq_avg, 4)},
        "prev2":    {"label": yoy_q["quarter"] if yoy_q else "", "value": round(yoy_avg, 4)},
    }

    m = recompute_monthly(daily_data)
    cm = m[-1] if m else None
    pm = m[-2] if len(m) > 1 else None
    cm_avg = float(cm[rev_key]) / max(cm["days"], 1) if cm else 0
    pm_avg = float(pm[rev_key]) / max(pm["days"], 1) if pm else 0
    # 125 trading days (~6 months at ~21 trading days/month) of actual daily
    # rows, not an average of 6 calendar-month buckets -- avoids over/under-
    # weighting a short month (e.g. one with a cluster of holidays) the same
    # as a full one.
    last125 = daily_data[-125:] if len(daily_data) >= 125 else daily_data
    avg_6m = sum(float(x[rev_key]) for x in last125) / max(len(last125), 1)

    monthly_data = {
        "current":  {"label": cm["month"] if cm else "", "value": round(cm_avg, 4),
                     "mom": round((cm_avg - pm_avg) / pm_avg, 4) if pm_avg else 0,
                     "mo6m": round((cm_avg - avg_6m) / avg_6m, 4) if avg_6m else 0},
        "previous": {"label": pm["month"] if pm else "", "value": round(pm_avg, 4)},
        "avg_6m":   {"label": "Avg Of Last 6 Months", "value": round(avg_6m, 4)},
    }

    last5 = daily_data[-5:] if len(daily_data) >= 5 else daily_data
    prev5 = daily_data[-10:-5] if len(daily_data) >= 10 else []
    last20 = daily_data[-20:] if len(daily_data) >= 20 else daily_data
    last45 = daily_data[-45:] if len(daily_data) >= 45 else daily_data
    l5_avg = sum(float(d[rev_key]) for d in last5) / max(len(last5), 1)
    p5_avg = sum(float(d[rev_key]) for d in prev5) / max(len(prev5), 1) if prev5 else 0
    l20_avg = sum(float(d[rev_key]) for d in last20) / max(len(last20), 1)
    l45_avg = sum(float(d[rev_key]) for d in last45) / max(len(last45), 1)

    weekly_data = {
        "last5":  {"label": "Last 5 Trading Days", "value": round(l5_avg, 4),
                   "wow": round((l5_avg - p5_avg) / p5_avg, 4) if p5_avg else 0,
                   "wo10w": round((l5_avg - l45_avg) / l45_avg, 4) if l45_avg else 0},
        "prev5":  {"label": "Previous 5 Trading Days", "value": round(p5_avg, 4)},
        "last20": {"label": "Last 20 Trading Days", "value": round(l20_avg, 4)},
        "last45": {"label": "Last 45 Trading Days", "value": round(l45_avg, 4)},
    }

    pq_label = pq["quarter"] if pq else None
    cq_label = cq["quarter"] if cq else None
    yoy_label = yoy_q["quarter"] if yoy_q else None

    days_list = ["Monday","Tuesday","Wednesday","Thursday","Friday"]
    dow = {}
    prev_week = {}
    for day_name in days_list:
        recs = [d for d in daily_data if d["day"] == day_name]
        latest = float(recs[-1][rev_key]) if recs else 0
        last3 = recs[-3:] if len(recs) >= 3 else recs
        last10 = recs[-10:] if len(recs) >= 10 else recs
        avg3 = sum(float(d[rev_key]) for d in last3) / max(len(last3), 1)
        avg10 = sum(float(d[rev_key]) for d in last10) / max(len(last10), 1)

        pq_recs = [d for d in recs if d.get("fy_quarter") == pq_label] if pq_label else []
        pq_day_avg = sum(float(d[rev_key]) for d in pq_recs) / len(pq_recs) if pq_recs else None

        # Per-weekday quarter comparison — this weekday's average revenue within
        # the current quarter, previous quarter, and same quarter a year ago.
        cq_recs = [d for d in recs if d.get("fy_quarter") == cq_label] if cq_label else []
        cq_day_avg = sum(float(d[rev_key]) for d in cq_recs) / len(cq_recs) if cq_recs else None
        yoy_recs = [d for d in recs if d.get("fy_quarter") == yoy_label] if yoy_label else []
        yoy_day_avg = sum(float(d[rev_key]) for d in yoy_recs) / len(yoy_recs) if yoy_recs else None

        dow[day_name] = {
            "latest": round(latest, 4),
            "do3d": round((latest - avg3) / avg3, 4) if avg3 else 0,
            "do10d": round((latest - avg10) / avg10, 4) if avg10 else 0,
            "avg_3d": round(avg3, 4), "avg_10d": round(avg10, 4),
            "prev_q_label": pq_label,
            "prev_q_avg": round(pq_day_avg, 4) if pq_day_avg is not None else None,
            "do_prev_q": round((latest - pq_day_avg) / pq_day_avg, 4) if pq_day_avg else None,
            "cur_q_label": cq_label,
            "cur_q_avg": round(cq_day_avg, 4) if cq_day_avg is not None else None,
            "yoy_q_label": yoy_label,
            "yoy_q_avg": round(yoy_day_avg, 4) if yoy_day_avg is not None else None,
            "qoq": round((cq_day_avg - pq_day_avg) / pq_day_avg, 4) if cq_day_avg is not None and pq_day_avg else None,
            "yoy": round((cq_day_avg - yoy_day_avg) / yoy_day_avg, 4) if cq_day_avg is not None and yoy_day_avg else None,
        }
        # Previous week = this weekday's own second-to-last occurrence, not a fixed
        # daily_data[-10:-5] slice — that assumes the trailing 10 rows split evenly
        # into two complete 5-day weeks, which breaks on holiday gaps or an
        # in-progress current week.
        if len(recs) >= 2:
            prev_week[day_name] = round(float(recs[-2][rev_key]), 4)

    # FY-level YoY
    fy_groups = OrderedDict()
    for d in daily_data:
        f = d["fy"]
        if f not in fy_groups:
            fy_groups[f] = {"sum": 0, "count": 0}
        fy_groups[f]["sum"] += float(d.get(rev_key, 0) or 0)
        fy_groups[f]["count"] += 1
    fy_list = list(fy_groups.values())
    curr_fy_avg = fy_list[-1]["sum"] / max(fy_list[-1]["count"], 1) if fy_list else 0
    prev_fy_avg = fy_list[-2]["sum"] / max(fy_list[-2]["count"], 1) if len(fy_list) > 1 else 0
    fy_yoy = (curr_fy_avg - prev_fy_avg) / prev_fy_avg if prev_fy_avg else 0

    return {
        "quarterly": quarterly_data,
        "monthly": monthly_data,
        "weekly": weekly_data,
        "day_of_week": dow,
        "previous_week": prev_week,
        "fy": {"current": round(curr_fy_avg, 4), "previous": round(prev_fy_avg, 4), "yoy": round(fy_yoy, 4)},
    }

def _next_quarter(quarter_name):
    """Return the quarter immediately following quarter_name.
    e.g. 'Q4 FY 2026' -> 'Q1 FY 2027', 'Q2 FY 2026' -> 'Q3 FY 2026'
    """
    parts = quarter_name.split()          # ["Q4", "FY", "2026"]
    q_num   = int(parts[0][1])
    fy_year = int(parts[2])
    if q_num == 4:
        return f"Q1 FY {fy_year + 1}"
    return f"Q{q_num + 1} FY {fy_year}"


# ── NSE P&L definitions ──
# Checked against every actual nse_pnl quarter: total_revenue is exactly the sum
# of the operating and non-operating revenue lines below, and total_expense is
# exactly the sum of all expense lines INCLUDING depreciation and
# sebi_settlement. The stored `ebitda` column is total_revenue − total_expense:
# after depreciation and including non-operating income, so it is not EBITDA.
# pbt = that + share_profit_associates + profit_sale_investment +
# labour_codes + discontinued_operations (labour_codes: the new Labour Codes
# provision and its reversal, a column only rows from nse_reported_pnl carry;
# Q3 FY 2026's ₹126 Cr provision is in no nse_pnl column, so it is reported
# below as unreconciled_pbt_gap).
PNL_OPERATING_REVENUE = (
    "transaction_rev", "listing_income", "data_centre", "data_feed",
    "index_licensing", "clearing_settlement", "operating_investment", "other_operating",
)
PNL_NON_OPERATING_INCOME = ("investment_income", "other_non_operating")
# Non-recurring items inside total_expense: shown on the reported basis for
# actual quarters (and footnoted), left out of the forecast ratios.
PNL_ONE_OFF_EXPENSES = ("sebi_settlement",)
# Non-recurring items between EBITDA and PBT; forecasts never include them.
PNL_EXCEPTIONAL_ITEMS = ("profit_sale_investment", "labour_codes", "discontinued_operations")
# A base quarter whose one-offs exceed this share of PBT is skipped for the tax
# rate: nse_pnl does not report the tax effect of a one-off (Q2 FY 2026, with the
# ₹1,297 Cr settlement and a ₹1,201 Cr investment gain, shows a 31 % rate).
ONE_OFF_TAX_MATERIALITY = 0.10
EBITDA_DEFINITION = ("Operating EBITDA = revenue from operations − operating expenses, "
                     "before depreciation, excluding other (non-operating) income.")


def _pnl_num(row, key):
    v = row.get(key)
    return float(v) if v is not None else 0.0


def _pnl_has_revenue_split(row):
    """Manual forecast rows leave the non-operating lines empty and put all
    non-transaction revenue in operating_investment, so operating revenue
    cannot be separated from other income there. A reported row may leave one
    non-operating line empty when the filing does not split other income."""
    return any(row.get(k) is not None for k in PNL_NON_OPERATING_INCOME)


def pnl_operating_view(row):
    """Operating EBITDA for one nse_pnl row, on the reported basis (any one-off
    in that quarter included), with the one-offs listed for footnotes."""
    dep = _pnl_num(row, "depreciation")
    op_exp = _pnl_num(row, "total_expense") - dep
    one_offs = {k: round(_pnl_num(row, k), 2) for k in PNL_ONE_OFF_EXPENSES if _pnl_num(row, k)}
    reported_pre_items = _pnl_num(row, "total_revenue") - _pnl_num(row, "total_expense")
    exceptional = {k: round(_pnl_num(row, k), 2) for k in PNL_EXCEPTIONAL_ITEMS if _pnl_num(row, k)}
    gap = _pnl_num(row, "pbt") - (reported_pre_items + _pnl_num(row, "share_profit_associates")
                                  + sum(_pnl_num(row, k) for k in PNL_EXCEPTIONAL_ITEMS))
    if row.get("pbt") is not None and abs(gap) >= 0.5:
        exceptional["unreconciled_pbt_gap"] = round(gap, 2)
    view = {
        "quarter": row.get("quarter"),
        "is_predicted": bool(row.get("is_predicted")),
        "revenue_split_available": _pnl_has_revenue_split(row),
        "operating_revenue": None,
        "non_operating_income": None,
        "operating_expenses": round(op_exp, 2),
        "depreciation": round(dep, 2),
        "operating_ebitda": None,
        "operating_ebitda_margin": None,
        "one_offs": one_offs,
        "operating_ebitda_ex_one_offs": None,
        "operating_ebitda_margin_ex_one_offs": None,
        "exceptional_items": exceptional,
    }
    if view["revenue_split_available"]:
        op_rev = sum(_pnl_num(row, k) for k in PNL_OPERATING_REVENUE)
        ebitda = op_rev - op_exp
        ebitda_ex = ebitda + sum(one_offs.values())
        view.update({
            "operating_revenue": round(op_rev, 2),
            "non_operating_income": round(sum(_pnl_num(row, k) for k in PNL_NON_OPERATING_INCOME), 2),
            "operating_ebitda": round(ebitda, 2),
            "operating_ebitda_margin": round(ebitda / op_rev, 4) if op_rev else None,
            "operating_ebitda_ex_one_offs": round(ebitda_ex, 2),
            "operating_ebitda_margin_ex_one_offs": round(ebitda_ex / op_rev, 4) if op_rev else None,
        })
    return view


def nse_ratio_model(pnl_history):
    """Assumptions of the default NSE forecast (the "ratio model"): ratios from
    the last two actual nse_pnl quarters, with one-off items removed.

    Revenue lines are ratios to transaction revenue, costs ratios to operating
    revenue; associates' share is the average ₹ Cr amount; the tax rate skips a
    base quarter whose one-offs are material (falls back to both if all are)."""
    base = [r for r in (pnl_history or [])
            if not r.get("is_predicted") and _pnl_has_revenue_split(r)
            and _pnl_num(r, "transaction_rev") > 0][-2:]
    if not base:
        return None

    def mean(vals):
        vals = [v for v in vals if v is not None]
        return sum(vals) / len(vals) if vals else None

    per_q = []
    for r in base:
        v = pnl_operating_view(r)
        txn, op_rev, pbt, pat = (_pnl_num(r, "transaction_rev"), v["operating_revenue"],
                                 _pnl_num(r, "pbt"), _pnl_num(r, "pat"))
        one_off = sum(v["one_offs"].values())
        items = abs(one_off) + sum(abs(x) for x in v["exceptional_items"].values())
        per_q.append({
            "quarter": r.get("quarter"),
            "one_offs": v["one_offs"],
            "other_operating_revenue_ratio": (op_rev - txn) / txn,
            "non_operating_income_ratio": v["non_operating_income"] / txn,
            "operating_expense_ratio": (v["operating_expenses"] - one_off) / op_rev if op_rev else None,
            "depreciation_ratio": v["depreciation"] / op_rev if op_rev else None,
            "share_profit_associates": _pnl_num(r, "share_profit_associates"),
            "tax_rate": _pnl_num(r, "income_tax") / pbt if pbt > 0 else None,
            "material_one_offs": pbt <= 0 or items > ONE_OFF_TAX_MATERIALITY * pbt,
            "eps_per_pat": _pnl_num(r, "eps") / pat if pat else None,
        })

    tax_q = [q for q in per_q if not q["material_one_offs"] and q["tax_rate"] is not None] \
        or [q for q in per_q if q["tax_rate"] is not None]
    model = {k: mean(q[k] for q in per_q) for k in (
        "other_operating_revenue_ratio", "non_operating_income_ratio", "operating_expense_ratio",
        "depreciation_ratio", "share_profit_associates", "eps_per_pat")}
    model["tax_rate"] = mean(q["tax_rate"] for q in tax_q)
    if any(v is None for v in model.values()):
        return None
    return {
        "name": "ratio",
        "label": "Default forecast — ratio model",
        "ebitda_definition": EBITDA_DEFINITION,
        "base_quarters": [q["quarter"] for q in per_q],
        "one_offs_excluded": {q["quarter"]: q["one_offs"] for q in per_q if q["one_offs"]},
        "tax_rate_quarters": [q["quarter"] for q in tax_q],
        **model,
    }


def nse_other_txn_charges(pnl_history, daily, special_sessions=None):
    """NSE's transaction charges that are not in the daily equity F&O and cash
    files (mutual fund platform, currency derivatives, NSEIX), in ₹ Cr per
    trading session: reported transaction_rev less the daily sum, averaged over
    the ratio model's base quarters. The daily sum is priced at the fee rules
    then in force (reprice_date_effective), since it is compared with what NSE
    actually charged; at standard rates a fee change would show up as a gap.

    special_sessions (Muhurat, DR tests; kept out of `daily` by
    trading_calendar.split_special) are in NSE's reported charges too, so their
    revenue is added to the daily sum, but they are not counted as sessions;
    otherwise a Muhurat (₹19.33 Cr on 8 Nov 2026) would be read as other
    charges and spread over every forecast session.

    Our daily sum fell short of reported transaction charges by ₹27–50 Cr a
    quarter from Q3 FY 2025 (flat fees) to Q2 FY 2027; NSE's own model types
    these charges in (₹39 Cr in Q1 FY 2027, ₹49 Cr in Q2). Returns None when a
    base quarter has no daily rows or a negative gap, and prints a WARNING
    naming the quarter and the reason: the forecast then leaves these charges
    out (about ₹45 Cr a quarter in FY 2027), which must not pass unnoticed."""
    def missing(reason):
        print(f"WARNING: NSE other transaction charges not measured ({reason}); "
              "the forecast leaves them out (0 a session)")
        return None

    m = nse_ratio_model(pnl_history)
    if not m:
        return missing("no ratio model: no reported quarter with a revenue split, or one of its ratios is missing")
    base = set(m["base_quarters"])
    def in_base(rows):
        return reprice_date_effective([d for d in (rows or []) if d.get("fy_quarter") in base])

    by_q = {}
    for d in in_base(daily):
        s = by_q.setdefault(d["fy_quarter"], [0.0, 0])
        s[0] += _num(d, "total_rev")
        s[1] += 1
    special = {}
    for d in in_base(special_sessions):
        special[d["fy_quarter"]] = special.get(d["fy_quarter"], 0.0) + _num(d, "total_rev")
    reported = {r["quarter"]: _pnl_num(r, "transaction_rev") for r in pnl_history
                if r.get("quarter") in base and not r.get("is_predicted")}
    per_q = []
    for q in m["base_quarters"]:
        daily_sum, days = by_q.get(q, (0.0, 0))
        daily_sum += special.get(q, 0.0)
        if not days:
            return missing(f"{q}, a base quarter, has no daily rows")
        if q not in reported:
            return missing(f"{q}, a base quarter, has no reported transaction_rev")
        if reported[q] < daily_sum:
            return missing(f"{q}'s reported transaction_rev ₹{reported[q]:,.2f} Cr is below "
                           f"the daily files' ₹{daily_sum:,.2f} Cr")
        per_q.append({"quarter": q, "reported": round(reported[q], 2), "daily_sum": round(daily_sum, 2),
                      "special_rev": round(special.get(q, 0.0), 2),
                      "days": days, "per_day": round((reported[q] - daily_sum) / days, 4)})
    return {
        "per_day": round(sum(x["per_day"] for x in per_q) / len(per_q), 4),
        "quarters": per_q,
    }


def standard_turnover(r):
    """{product: turnover (₹ Cr)} a row's revenue is charged on: futures on
    notional, options on premium, cash on traded value."""
    return {"fut": _num(r, "if_turnover") + _num(r, "sf_turnover"),
            "opt": _num(r, "io_premium") + _num(r, "so_premium"),
            "cash": _num(r, "cash_traded_value")}


def compute_predicted_quarters(pnl_predictor, pnl_history, quarterly, special_sessions=None):
    """Build the pnl_predicted_quarters dict: the default NSE forecast (ratio
    model, see nse_ratio_model) for

      - each quarter that has ended but is not yet reported (after the latest
        reported quarter, before the current one; normally the last quarter,
        from its end to results day), from all its sessions: its daily files'
        revenue + its special sessions + the other transaction charges per
        session over its sessions. At the fee rules then in force, with the
        other charges of the two quarters before, that was within 0.35 % of
        the reported figure on each of the ten quarters Q1 FY 2025 to Q2 FY
        2027 (mean 0.17 %; business-rules.md). Without it, that quarter would
        have no row from its end until results day (nse_pnl's hand-kept
        forecasts were deleted on 7 Dec 2026)
      - the current quarter (label "CURRENT" in the dashboard), from the
        transaction revenue extrapolated by pnl_predictor (its sessions left
        at the fees in force on their dates)
      - the next quarter, at the current quarter's pace per session (the
        daily files' revenue, restated at the next quarter's fees, see
        fee_register.projection_fields, and the other transaction charges,
        nse_other_txn_charges) over its own expected sessions
        (trading_calendar.quarter_sessions); the current quarter's special
        sessions are not carried over. Until Dec 2026 it grew the current
        quarter at its year-on-year per-session rate, which put a year's
        growth into one quarter: on the nine complete quarters Q2 FY 2025 to
        Q2 FY 2027, seen at the current quarter's 43rd session, that missed
        by 35 % on average (worst +47 %) against 17 % (worst +33 %) for the
        flat pace (business-rules.md)

    Each entry's `horizon` says which: "ended", "current" or "next".
    EBITDA is operating EBITDA (EBITDA_DEFINITION); forecasts carry no one-offs.
    transaction_rev is on NSE's reported basis (daily files + the quarter's
    special sessions + other transaction charges), the basis the ratio model's
    ratios are taken on.
    """
    if not pnl_predictor or not pnl_history:
        return {}
    m = nse_ratio_model(pnl_history)
    if not m:
        return {}

    other_txn = float(pnl_predictor.get("other_txn_rev") or 0)
    special = float(pnl_predictor.get("special_rev") or 0)

    def build_entry(txn_rev, trading_days, special_rev=0.0, other_txn_rev=other_txn):
        op_rev  = txn_rev * (1 + m["other_operating_revenue_ratio"])
        non_op  = txn_rev * m["non_operating_income_ratio"]
        total   = op_rev + non_op
        op_exp  = op_rev * m["operating_expense_ratio"]
        ebitda  = op_rev - op_exp
        dep     = op_rev * m["depreciation_ratio"]
        pbt     = ebitda - dep + non_op + m["share_profit_associates"]
        tax     = pbt * m["tax_rate"]
        pat     = pbt - tax
        margin  = round(ebitda / op_rev, 4) if op_rev else 0
        return {
            "transaction_rev":         round(txn_rev, 2),
            "trading_days":            trading_days,
            "segments_rev":            round(txn_rev - other_txn_rev - special_rev, 2),
            "special_rev":             round(special_rev, 2),
            "other_txn_rev":           round(other_txn_rev, 2),
            "operating_revenue":       round(op_rev, 2),
            "non_operating_income":    round(non_op, 2),
            "total_revenue":           round(total, 2),
            "operating_expenses":      round(op_exp, 2),
            "depreciation":            round(dep, 2),
            "total_expense":           round(op_exp + dep, 2),
            "operating_ebitda":        round(ebitda, 2),
            "operating_ebitda_margin": margin,
            # Legacy keys, same operating definition.
            "ebitda":                  round(ebitda, 2),
            "ebitda_margin":           margin,
            "share_profit_associates": round(m["share_profit_associates"], 2),
            "pbt":                     round(pbt, 2),
            "income_tax":              round(tax, 2),
            "pat":                     round(pat, 2),
            "pat_margin":              round(pat / total, 4) if total else 0,
            "eps":                     round(pat * m["eps_per_pat"], 2),
            "one_offs":                {},
        }

    result = {}
    other_per_day = float(pnl_predictor.get("other_txn_per_day") or 0)

    # Current quarter: from live trading data via pnl_predictor. Named from the
    # data (latest quarter with trading days), not the wall clock.
    cq_name = quarterly[-1]["quarter"] if quarterly else date_to_fy_quarter(datetime.now())

    # Ended quarters awaiting results: every session is in, so the estimate is
    # the quarter's own revenue on the reported basis, not an extrapolation.
    reported = [r.get("quarter") for r in pnl_history if not r.get("is_predicted")]
    last_reported = max((quarter_sort_key(q) for q in reported), default=None)
    for q in (quarterly or [])[:-1]:
        key = quarter_sort_key(q["quarter"])
        if last_reported is None or key <= last_reported or key >= quarter_sort_key(cq_name):
            continue
        days = int(q.get("days") or 0)
        spc = round(sum(_num(d, "total_rev") for d in (special_sessions or [])
                        if d.get("fy_quarter") == q["quarter"]), 2)
        otx = other_per_day * days
        result[q["quarter"]] = {**build_entry(float(q["total_rev"]) + spc + otx, days, spc, otx),
                                "horizon": "ended"}

    result[cq_name] = {**build_entry(pnl_predictor["transaction_rev_extrapolated"],
                                     pnl_predictor.get("expected_trading_days"), special),
                       "horizon": "current"}

    # Next quarter: this quarter's pace per session over the next quarter's
    # sessions. A Muhurat or DR test is a one-off and is not carried.
    nq_name = _next_quarter(cq_name)
    nq_days = _quarter_sessions_ahead(nq_name)
    # At the next quarter's own fees (fee_register.projection_fields; 0 with no change).
    seg_per_day = float(pnl_predictor["daily_avg_rev"]) + float(pnl_predictor.get("next_fee_delta_per_day") or 0)
    result[nq_name] = {**build_entry((seg_per_day + other_per_day) * nq_days, nq_days,
                                     other_txn_rev=other_per_day * nq_days),
                       "horizon": "next"}

    return result


def compute_enriched(daily, quarterly, pnl, special_sessions=None):
    enriched = {
        "summary_total": seg_summary(daily, "total_rev"),
        "seg_options":   seg_summary(daily, "opt_rev"),
        "seg_futures":   seg_summary(daily, "fut_rev"),
        "seg_cash":      seg_summary(daily, "cash_rev"),
    }

    model = nse_ratio_model(pnl)
    cq = quarterly[-1] if quarterly else None
    if cq and pnl:
        days_so_far = cq["days"]
        q_rows = [r for r in daily if r.get("fy_quarter") == cq["quarter"]]
        last_date = max(r["date"] for r in q_rows)
        expected_days, days_basis = trading_calendar.quarter_sessions(
            "nse", cq["quarter"], days_so_far, last_date)
        daily_avg = float(cq["total_rev"]) / max(days_so_far, 1)
        # The sessions left, and the next quarter's, at the fees in force on
        # their own dates (fee_register.projection_delta): a fee change from a
        # date ahead restates only the sessions from that date.
        rest = fee_register.projection_delta(
            "NSE", q_rows, standard_turnover,
            (datetime.strptime(last_date, "%Y-%m-%d") + timedelta(days=1)).date().isoformat(),
            fee_register.quarter_bounds(cq["quarter"])[1])
        nxt = fee_register.projection_delta("NSE", q_rows, standard_turnover,
                                            *fee_register.quarter_bounds(_next_quarter(cq["quarter"])))
        # All non-transaction revenue (other operating revenue + non-operating
        # income) per ₹ of transaction revenue, from the ratio model.
        other_income_ratio = 0.4714
        if model:
            other_income_ratio = model["other_operating_revenue_ratio"] + model["non_operating_income_ratio"]
        # The daily files cover equity F&O and cash only; NSE's reported
        # transaction charges (the ratio model's base) also hold its MF,
        # currency and NSEIX charges, carried here per session.
        other = nse_other_txn_charges(pnl, daily, special_sessions)
        other_per_day = other["per_day"] if other else 0.0
        segments_extrap = round(daily_avg * expected_days
                                + rest["per_day"] * max(expected_days - days_so_far, 0), 2)
        other_txn_rev = round(other_per_day * expected_days, 2)
        # This quarter's special sessions (Muhurat, DR tests) are in NSE's
        # reported charges but kept out of the session average: add them as
        # banked, at standard rates like every row here.
        special_rev = round(sum(_num(d, "total_rev") for d in (special_sessions or [])
                                if d.get("fy_quarter") == cq["quarter"]), 2)
        txn_rev_extrap = round(segments_extrap + special_rev + other_txn_rev, 2)
        total_rev_pred = txn_rev_extrap * (1 + other_income_ratio)
        enriched["pnl_predictor"] = {
            "quarter": cq["quarter"],
            "daily_avg_rev": round(daily_avg, 4),
            "trading_days_so_far": days_so_far,
            "expected_trading_days": expected_days,
            "expected_days_basis": days_basis,
            "segments_rev_extrapolated": segments_extrap,
            "special_rev": special_rev,
            "other_txn_per_day": other_per_day,
            "other_txn_rev": other_txn_rev,
            "other_txn_basis": other["quarters"] if other else [],
            "transaction_rev_extrapolated": txn_rev_extrap,
            "other_income_ratio": round(other_income_ratio, 4),
            "total_revenue_predicted": round(total_rev_pred, 2),
            **fee_register.projection_fields(rest, nxt, cq, days_so_far),
        }
    else:
        enriched["pnl_predictor"] = {}

    enriched["pnl_predicted_quarters"] = compute_predicted_quarters(
        enriched.get("pnl_predictor"), pnl, quarterly, special_sessions
    )
    # One PAT/EPS figure: the current quarter's row of the default forecast.
    cq_pred = enriched["pnl_predicted_quarters"].get(cq["quarter"]) if cq else None
    if cq_pred:
        enriched["pnl_predictor"]["pat_predicted"] = cq_pred["pat"]
        enriched["pnl_predictor"]["eps_predicted"] = cq_pred["eps"]
    enriched["pnl_forecast_model"] = {
        k: (round(v, 6) if isinstance(v, float) else v) for k, v in model.items()
    } if model else {}
    # Operating EBITDA for every nse_pnl row (actuals on the reported basis, with
    # one-offs listed; manual forecast rows have no revenue split -> None).
    enriched["pnl_operating"] = [pnl_operating_view(r) for r in (pnl or [])]
    return enriched


# ═══════════════════════════════════════════════════════════════
# SECTION 6: BUILD dashboard_data.json (for static Vercel deploy)
# ═══════════════════════════════════════════════════════════════

def build_dashboard_json(daily_all, quarterly, monthly, weekly, dow_avg, summary,
                         pnl, pnl_fy, cost_ratios, take_rates, vix_data):
    """Build the exact same structure as the current dashboard_data.json."""
    # daily = last 120 records (for charts), daily_all = everything
    daily_recent = daily_all[-120:] if len(daily_all) > 120 else daily_all

    return {
        "daily": daily_recent,
        "daily_all": daily_all,
        "monthly": monthly,
        "quarterly": quarterly,
        "weekly": weekly[-15:] if len(weekly) > 15 else weekly,
        "dow_avg": dow_avg,
        "pnl": pnl,
        "pnl_fy": pnl_fy,
        "cost_ratios": cost_ratios,
        "take_rates": take_rates,
        "vix": vix_data,
        "summary": summary,
    }


# ── Published P&L rows ──
# Supabase nse_pnl is hand-kept, and its forecast rows for future quarters went
# stale once the old pipeline stopped (28 Oct 2026): Q3 FY 2027's was 62 × the
# session average to 23 Oct. The published `pnl` therefore carries the default
# forecast (pnl_predicted_quarters) for the quarters it covers (an ended quarter
# awaiting results, the current and the next), marked forecast "model". Those
# stale rows were deleted from nse_pnl on 7 Dec 2026; any predicted row it
# still holds for another quarter is kept, marked forecast "manual". A
# reported row is never replaced. Supabase is not written.

def model_forecast_row(quarter, f, trading_days, model, as_of):
    """One pnl_predicted_quarters entry in nse_pnl's columns. Its totals (revenue,
    expenses, PBT, tax, PAT, EPS) are the forecast's own; lines the forecast does
    not split are lumped, as in a reported row whose filing does not split them:
    other_operating holds all operating revenue other than transaction charges,
    investment_income all other income, other_expense all operating expenses.
    ebitda is total_revenue − total_expense, as in every nse_pnl row."""
    total, expense = f["total_revenue"], f["total_expense"]
    ebitda = round(total - expense, 2)
    base = ", ".join((model or {}).get("base_quarters") or [])
    return {
        "quarter": quarter, "trading_days": trading_days, "is_predicted": True, "forecast": "model",
        "transaction_rev": f["transaction_rev"],
        "segments_rev": f.get("segments_rev"), "special_rev": f.get("special_rev"),
        "other_txn_rev": f.get("other_txn_rev"),
        "listing_income": None, "data_centre": None, "data_feed": None, "index_licensing": None,
        "clearing_settlement": None, "operating_investment": None,
        "other_operating": round(total - f["transaction_rev"] - f["non_operating_income"], 2),
        "investment_income": f["non_operating_income"], "other_non_operating": None,
        "total_revenue": total,
        "employee_cost": None, "regulatory_fees": None, "depreciation": f["depreciation"],
        "technology_expense": None, "sebi_settlement": 0, "csr_expense": None,
        "other_expense": round(expense - f["depreciation"], 2), "sgf_contribution": None,
        "total_expense": expense,
        "ebitda": ebitda, "ebitda_margin": round(ebitda / total, 2) if total else None,
        "share_profit_associates": f["share_profit_associates"],
        "profit_sale_investment": 0, "labour_codes": 0, "discontinued_operations": 0,
        "pbt": f["pbt"], "income_tax": f["income_tax"],
        "tax_rate": round(f["income_tax"] / f["pbt"], 2) if f["pbt"] else None,
        "pat": f["pat"], "pat_margin": round(f["pat"] / total, 2) if total else None, "eps": f["eps"],
        "as_of": as_of,
        "source": (f"Estimate from all {trading_days} sessions, results not yet reported (ratio model on {base}), "
                   "scripts/nse_pipeline.py" if f.get("horizon") == "ended" else
                   f"Default forecast (ratio model on {base}; trading data to {as_of}), scripts/nse_pipeline.py"),
        "note": "The same figures as nse_enriched_data.json pnl_predicted_quarters. Lines the forecast "
                "does not split are lumped: other_operating holds all operating revenue other than "
                "transaction charges, investment_income all other income, other_expense all operating "
                "expenses. No one-offs.",
    }


def _quarter_sessions_ahead(quarter):
    """Expected NSE sessions in a quarter that has not started (holiday calendar)."""
    start, _ = fee_register.quarter_bounds(quarter)
    before = (datetime.strptime(start, "%Y-%m-%d") - timedelta(days=1)).date().isoformat()
    return trading_calendar.quarter_sessions("nse", quarter, 0, before)[0]


def with_model_forecast(pnl, predicted, predictor, model, as_of):
    """The P&L rows to publish: `pnl` (nse_pnl with reported quarters applied)
    with each quarter of `predicted` (pnl_predicted_quarters) as the model's
    row, unless that quarter is reported. Every other predicted row is marked
    forecast "manual". Returns new rows, oldest first; `pnl` is not changed."""
    predicted = predicted or {}
    reported = {r.get("quarter") for r in pnl or [] if not r.get("is_predicted")}
    out = [r if not r.get("is_predicted") else {**r, "forecast": r.get("forecast") or "manual"}
           for r in pnl or [] if r.get("quarter") not in predicted or r.get("quarter") in reported]
    for q, f in predicted.items():
        if q in reported:
            continue
        days = f.get("trading_days") or (
            predictor.get("expected_trading_days") if (predictor or {}).get("quarter") == q
            else _quarter_sessions_ahead(q))
        out.append(model_forecast_row(q, f, days, model, as_of))
    return sorted(out, key=lambda r: quarter_sort_key(r.get("quarter")))


def fy_from_quarters(pnl, pnl_fy):
    """FY rows to publish: a year whose four quarters are all in `pnl` and any of
    them a forecast is their sum (is_predicted true, predicted_quarters naming
    the forecast ones and `forecast` their kind); every other year is the stored
    nse_pnl_fy row as it is. ebitda is total_revenue − total_expense, as stored."""
    quarters = {}
    for r in pnl or []:
        q = str(r.get("quarter") or "").split()
        if len(q) == 3:
            quarters.setdefault(f"FY {q[2]}", {})[q[0]] = r
    out = {r.get("fy"): r for r in pnl_fy or []}
    for fy, qs in quarters.items():
        rows = [qs.get(f"Q{i}") for i in range(1, 5)]
        if None in rows or not any(r.get("is_predicted") for r in rows):
            continue

        def tot(k):
            return round(sum(_pnl_num(r, k) for r in rows), 2)
        revenue, expense, pat = tot("total_revenue"), tot("total_expense"), tot("pat")
        ebitda = round(revenue - expense, 2)
        out[fy] = {
            "fy": fy, "total_revenue": revenue, "total_expense": expense, "ebitda": ebitda,
            "ebitda_margin": round(ebitda / revenue, 2) if revenue else None,
            "pbt": tot("pbt"), "pat": pat, "pat_margin": round(pat / revenue, 2) if revenue else None,
            "eps": tot("eps"), "is_predicted": True, "basis": "sum of quarters",
            "predicted_quarters": [r["quarter"] for r in rows if r.get("is_predicted")],
            "forecast": {r["quarter"]: r.get("forecast") or "manual" for r in rows if r.get("is_predicted")},
        }
    return sorted(out.values(), key=lambda r: str(r.get("fy")))


def publish_pnl(pnl, pnl_fy, enriched, as_of):
    """(pnl, pnl_fy) as published, from the enriched document's forecast."""
    rows = with_model_forecast(pnl, enriched.get("pnl_predicted_quarters"), enriched.get("pnl_predictor"),
                               enriched.get("pnl_forecast_model"), as_of)
    return rows, fy_from_quarters(rows, pnl_fy)


def build_outputs(all_daily, pnl, pnl_fy, cost_ratios):
    """Every aggregate and both JSON documents from the daily rows. Pure: the
    same code path builds the at-standard-rates and the date-effective files.
    Special sessions (Muhurat, DR tests: scripts/trading_calendar.py) stay out
    of every aggregate and of daily_all, and are listed in special_sessions.
    The published pnl / pnl_fy carry the model's forecast (publish_pnl)."""
    all_daily, special = trading_calendar.split_special(all_daily, "nse")
    quarterly = recompute_quarterly(all_daily)
    monthly   = recompute_monthly(all_daily)
    weekly    = recompute_weekly(all_daily)
    dow_avg   = recompute_dow_avg(all_daily)
    summary_obj = compute_summary(all_daily, quarterly)

    # VIX data (from daily records)
    vix_data = [{"date": d["date"], "price": float(d.get("vix", 0) or 0)}
                for d in all_daily[-120:] if float(d.get("vix", 0) or 0) > 0]

    take_rates = {"futures": TR_FUT, "options": TR_OPT, "cash": TR_CASH}

    enriched = compute_enriched(all_daily, quarterly, pnl, special)
    pub_pnl, pub_fy = publish_pnl(pnl, pnl_fy, enriched, all_daily[-1]["date"] if all_daily else None)
    enriched["pnl_operating"] = [pnl_operating_view(r) for r in pub_pnl]

    dashboard_json = build_dashboard_json(
        all_daily, quarterly, monthly, weekly, dow_avg, summary_obj,
        pub_pnl, pub_fy, cost_ratios, take_rates, vix_data
    )
    dashboard_json["special_sessions"] = special
    dashboard_json["fee_pricing"] = fee_register.pricing_meta("NSE")
    return {"quarterly": quarterly, "monthly": monthly, "weekly": weekly,
            "dow_avg": dow_avg, "summary": summary_obj, "enriched": enriched,
            "dashboard": dashboard_json}


# Forward-looking enriched blocks. Future quarters are priced at standard rates
# in both variants, so they must grow from activity measured at standard rates:
# growth measured on date-effective history would include one-off fee changes
# (e.g. the March 2026 increase) and inflate the forecast.
FORECAST_KEYS = ("pnl_predictor", "pnl_predicted_quarters", "pnl_forecast_model")


def build_date_effective_outputs(all_daily, pnl, pnl_fy, cost_ratios, forecast_from=None):
    """build_outputs on rows re-priced at the fee rules in force on each date.
    Adds fee_basis to every daily row and aggregate period, and fee_mode /
    fee_rules at the top of both documents. take_rates stays today's standard rates.
    forecast_from: the at-standard-rates enriched document; its FORECAST_KEYS
    replace the date-effective ones so both variants show the same forecast,
    and the published pnl / pnl_fy are rebuilt from it."""
    eff_daily = reprice_date_effective(all_daily)
    out = build_outputs(eff_daily, pnl, pnl_fy, cost_ratios)
    out["dashboard"].pop("fee_pricing", None)   # describes the standard-rates files
    if forecast_from is not None:
        for k in FORECAST_KEYS:
            if k in forecast_from:
                out["enriched"][k] = forecast_from[k]
        rows, fy = publish_pnl(pnl, pnl_fy, out["enriched"], out["dashboard"]["daily_all"][-1]["date"]
                               if out["dashboard"]["daily_all"] else None)
        out["dashboard"]["pnl"], out["dashboard"]["pnl_fy"] = rows, fy
        out["enriched"]["pnl_operating"] = [pnl_operating_view(r) for r in rows]
    fee_register.annotate_periods(out["quarterly"], "quarter", eff_daily, lambda d: d["fy_quarter"])
    fee_register.annotate_periods(out["monthly"], "month", eff_daily, lambda d: d["fy_month"])
    fee_register.annotate_periods(out["weekly"], "week", eff_daily, week_label)
    meta = {
        "fee_mode": "date_effective",
        "fee_rules": fee_register.rules_for(
            "NSE", eff_daily[0]["date"] if eff_daily else None,
            eff_daily[-1]["date"] if eff_daily else None),
    }
    out["dashboard"].update(meta)
    out["enriched"].update(meta)
    return out


# ═══════════════════════════════════════════════════════════════
# SECTION 7: WRITE DASHBOARD DATA FILES
# (Unified dashboard uses fetch() from dashboard/data/*.json)
# ═══════════════════════════════════════════════════════════════

def write_dashboard_data(dashboard_data, enriched_data, suffix="", out_dir=None):
    """Write NSE data files to dashboard/data/ for Vercel serving.
    suffix "_eff" writes the date-effective variant."""
    dash_data_dir = Path(out_dir) if out_dir else DASHBOARD_DIR / "data"
    dash_data_dir.mkdir(parents=True, exist_ok=True)

    nse_dash_path = dash_data_dir / f"nse_dashboard_data{suffix}.json"
    nse_enrich_path = dash_data_dir / f"nse_enriched_data{suffix}.json"

    with open(nse_dash_path, "w") as f:
        json.dump(dashboard_data, f, separators=(',', ':'))
    with open(nse_enrich_path, "w") as f:
        json.dump(enriched_data, f, separators=(',', ':'))

    print(f"Wrote {nse_dash_path}")
    print(f"Wrote {nse_enrich_path}")
    return True


# ═══════════════════════════════════════════════════════════════
# SECTION 8: MAIN PIPELINE
# ═══════════════════════════════════════════════════════════════

def main():
    print("=" * 60)
    print("NSE Cloud Pipeline — Daily Update")
    print(f"Run time: {datetime.utcnow().isoformat()}Z")
    print("=" * 60)

    # Step 1: Fetch from NSE
    session = nse_session()
    fo_json, cm_json = fetch_nse_data(session)

    fo_records = fo_json.get("data", [])
    cm_records = cm_json.get("data", [])

    if not fo_records:
        print("No F&O data returned from NSE. Exiting.")
        return

    # Step 2: Parse records
    cm_by_date = {}
    for rec in cm_records:
        parsed = parse_cm_record(rec)
        cm_by_date[parsed["date"]] = parsed

    new_parsed = []
    fo_by_date = {}
    for rec in fo_records:
        parsed = parse_fo_record(rec)
        date_key = parsed["date"]
        fo_by_date[date_key] = parsed
        cm = cm_by_date.get(date_key)
        if not cm:
            # Storing the day with cash = 0 would freeze it: existing dates are
            # never re-fetched. Hold it back until NSE publishes the cash figure.
            print(f"WARNING: {date_key} has F&O but no cash data yet — holding back until it is published")
            continue
        parsed = dict(parsed)
        parsed["cash_traded_value"] = cm.get("cash_traded_value", 0)
        parsed["cash_rev"] = cm.get("cash_rev", 0)
        parsed["total_rev"] = round(parsed["fo_rev"] + parsed["cash_rev"], 4)
        for k in CASH_DETAIL_FIELDS:
            parsed[k] = cm.get(k)
        del parsed["_dt"]
        new_parsed.append(parsed)

    print(f"Parsed {len(new_parsed)} records from NSE")

    # Step 3: Supabase operations
    if not SUPABASE_URL or not SUPABASE_KEY:
        print("WARNING: Supabase credentials not set. Writing local files only.")
        supabase = None
    else:
        supabase = get_supabase_client()
        existing_dates = get_existing_dates(supabase)
        to_insert = [r for r in new_parsed if r["date"] not in existing_dates]
        print(f"Existing dates in DB: {len(existing_dates)}, New records to insert: {len(to_insert)}")

        if to_insert:
            upsert_daily_records(supabase, to_insert)
            print(f"Upserted {len(to_insert)} new daily records to Supabase")
        else:
            print("No new records to insert into Supabase")

    # Step 4: Fetch full dataset and recompute
    if supabase:
        all_daily = fetch_all_daily(supabase)
        pnl = fetch_pnl(supabase)
        pnl_fy = fetch_pnl_fy(supabase)
        cost_ratios = fetch_cost_ratios(supabase)
    else:
        # Fallback: read from existing data file
        existing_path = DATA_DIR / "dashboard_data.json"
        if existing_path.exists():
            with open(existing_path) as f:
                existing = json.load(f)
            all_daily = trading_calendar.merge_special(
                existing.get("daily_all", []), existing.get("special_sessions"))
            pnl = sorted(existing.get("pnl", []), key=lambda r: quarter_sort_key(r.get("quarter")))
            pnl_fy = existing.get("pnl_fy", [])
            cost_ratios = existing.get("cost_ratios", {})
            # Merge new records
            existing_dates_local = {d["date"] for d in all_daily}
            new_local = [r for r in new_parsed if r["date"] not in existing_dates_local]
            all_daily = sorted(all_daily + new_local, key=lambda x: x["date"])
        else:
            all_daily = sorted(new_parsed, key=lambda x: x["date"])
            pnl, pnl_fy, cost_ratios = [], [], {}
    # Reported quarters from NSE's results filings replace nse_pnl's rows
    pnl = sorted(nse_reported_pnl.apply(pnl), key=lambda r: quarter_sort_key(r.get("quarter")))

    # Stored cash turnover confirmed wrong (NSE_CASH_CORRECTIONS)
    corrected = {r["date"]: r for r in apply_cash_corrections(all_daily)}
    for r in all_daily:
        if r["date"] in corrected:
            c = corrected[r["date"]]
            print(f"Corrected {r['date']} cash_traded_value {r.get('cash_traded_value')} → "
                  f"{c['cash_traded_value']}, total_rev {r.get('total_rev')} → {c['total_rev']}")
    all_daily = [corrected.get(r["date"], r) for r in all_daily]

    # Every row at its own date's standard rates (a fee change lands on its date only)
    all_daily, repaired = enforce_pricing(all_daily)
    for r in repaired:
        print(f"Re-priced {r['date']} at its standard rates: total_rev {r['total_rev']}")

    # Activity detail (trade counts, per-segment contracts) for stored rows
    # that lack it: from this run's fetch, then from a re-fetch of the months
    # still missing it. Turnover and revenue are not touched.
    detail_filled = fill_detail_fields(all_daily, fo_by_date, cm_by_date)
    fetched = {(int(d[:4]), int(d[5:7])) for d in fo_by_date}
    months = detail_months(all_daily, skip=fetched)
    if months:
        print(f"Rows missing activity detail in {len(months)} month(s); re-fetching them")
        fo_more, cm_more = fetch_detail_months(session, months)
        detail_filled |= fill_detail_fields(all_daily, fo_more, cm_more)
    still = [r["date"] for r in all_daily if missing_detail(r)]
    print(f"Activity detail filled on {len(detail_filled)} row(s); still missing on {len(still)}"
          + (f" ({still[0]} … {still[-1]})" if still else ""))
    # Fill missing VIX and re-check the last 10 days (yfinance sometimes returns
    # the previous day's close)
    vix_changed = apply_vix(all_daily)

    to_rewrite = detail_filled | set(corrected) | set(vix_changed) | {r["date"] for r in repaired}
    if supabase and to_rewrite:
        upsert_daily_records(supabase, [r for r in all_daily if r["date"] in to_rewrite])

    print(f"Total daily records: {len(all_daily)}")

    # Steps 5-6: Recompute aggregates and enriched data (at standard rates)
    out = build_outputs(all_daily, pnl, pnl_fy, cost_ratios)
    assert_priced(out["dashboard"]["daily_all"] + out["dashboard"]["special_sessions"])
    quarterly, monthly, weekly = out["quarterly"], out["monthly"], out["weekly"]
    dow_avg, summary_obj, enriched = out["dow_avg"], out["summary"], out["enriched"]

    # Step 7: Save aggregates to Supabase
    if supabase:
        save_aggregates(supabase, "quarterly", quarterly)
        save_aggregates(supabase, "monthly", monthly)
        save_aggregates(supabase, "weekly", weekly)
        save_aggregates(supabase, "dow_avg", dow_avg)
        save_aggregates(supabase, "summary", summary_obj)
        save_aggregates(supabase, "enriched", enriched)
        new_count = len(to_insert) if 'to_insert' in dir() else 0
        log_pipeline_run(supabase, new_count, summary_obj.get("last_date", ""),
                         details=f"Total records: {len(all_daily)}")
        print("Saved aggregates to Supabase")

    # Step 8: Write local JSON files (for git commit → Vercel deploy)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    dashboard_json = out["dashboard"]
    # The run's count: days whose published row is new, corrected or gone,
    # against the file as last committed (not the days NSE's fetch returned)
    previous_path = DATA_DIR / "dashboard_data.json"
    previous = json.loads(previous_path.read_text()) if previous_path.exists() else {}
    changed = trading_calendar.changed_days(previous, dashboard_json)

    with open(DATA_DIR / "dashboard_data.json", "w") as f:
        json.dump(dashboard_json, f, separators=(',', ':'))
    with open(DATA_DIR / "enriched_data.json", "w") as f:
        json.dump(enriched, f, separators=(',', ':'))

    print(f"Wrote {DATA_DIR / 'dashboard_data.json'}")
    print(f"Wrote {DATA_DIR / 'enriched_data.json'}")

    # Step 9: Write data files to dashboard/data/ (for unified dashboard fetch())
    write_dashboard_data(dashboard_json, enriched)

    # Step 10: Date-effective variant (each day at the fee rules then in force).
    # JSON only; Supabase keeps the at-standard-rates rows and aggregates.
    eff = build_date_effective_outputs(all_daily, pnl, pnl_fy, cost_ratios, forecast_from=enriched)
    write_dashboard_data(eff["dashboard"], eff["enriched"], suffix="_eff")

    # Summary
    print("\n" + "=" * 60)
    print(f"Pipeline complete.")
    print(f"  Latest date: {summary_obj.get('last_date', 'N/A')}")
    print(f"  Total daily records: {len(all_daily)}")
    print(f"  Current quarter: {summary_obj.get('current_quarter', 'N/A')}")
    print(f"  New or changed days this run: {len(changed)}"
          + (f" ({changed[0]} … {changed[-1]})" if changed else ""))
    print("=" * 60)

    # The workflow runs the share analysis and the Excel sync only when this is non-zero
    return len(changed)


if __name__ == "__main__":
    count = main()
    # Write count to a file so GitHub Actions can read it
    count_file = PROJECT_ROOT / ".new_days_count"
    count_file.write_text(str(count or 0))
