"""
BSE Cloud Pipeline — GitHub Actions Daily Updater
Fetches BSE derivatives and cash data via curl_cffi, upserts to Supabase,
recomputes all aggregates, writes bse_dashboard_data.json + bse_enriched_data.json
for Vercel static build.

Environment variables (set as GitHub Secrets):
  SUPABASE_URL        — e.g. https://xxxx.supabase.co
  SUPABASE_KEY        — service_role key (not anon)
"""

import json
import os
import sys
from datetime import date, datetime, timedelta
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

# ── BSE Take Rates: today's rates from scripts/take_rates.py; the
# date-effective variant prices each day with scripts/fee_register.py ──
import fee_register
import trading_calendar
from take_rates import BSE_TR_FUT as TR_FUT, BSE_TR_OPT as TR_OPT, BSE_TR_CASH as TR_CASH


# ═══════════════════════════════════════════════════════════════
# SECTION 1: BSE DATA FETCHER (curl_cffi + REST JSON API)
# BSE migrated from ASP.NET WebForms to Angular SPA ~May 2026.
# All data now served from api.bseindia.com REST endpoints.
# ═══════════════════════════════════════════════════════════════

def _make_bse_session():
    """Create a curl_cffi session pre-warmed with BSE homepage cookies."""
    from curl_cffi import requests as cffi_requests
    session = cffi_requests.Session()
    try:
        r = session.get("https://www.bseindia.com/", impersonate="chrome", timeout=15)
        print(f"BSE session warmup: {r.status_code}")
    except Exception as e:
        print(f"WARNING: BSE homepage warmup failed: {e}")
    return session


def fetch_bse_fo_data():
    """Fetch BSE F&O daily data via REST JSON API — single date-range call to SearchProduct."""
    session = _make_bse_session()

    try:
        session.get(
            "https://www.bseindia.com/markets/derivatives/derireports/deriarchivesum",
            impersonate="chrome", timeout=15,
        )
        print("BSE F&O page warmup OK")
    except Exception as e:
        print(f"WARNING: F&O page warmup failed: {e}")

    # SearchProduct returns all trading days in one call — avoids per-day session expiry.
    # Date format for this endpoint is DD/MM/YYYY.
    end_dt   = datetime.now()
    start_dt = end_dt - timedelta(days=45)
    dttime    = start_dt.strftime("%d/%m/%Y")
    dttimeTo  = end_dt.strftime("%d/%m/%Y")

    api_url = "https://api.bseindia.com/BseIndiaAPI/api/Mkt_Deri_ArchiveSum_SearchProduct_beta/w"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Referer": "https://www.bseindia.com/markets/derivatives/derireports/deriarchivesum",
        "Origin": "https://www.bseindia.com",
    }

    try:
        resp = session.get(
            f"{api_url}?product_type=ALL&dttime={dttime}&dttimeTo={dttimeTo}",
            headers=headers,
            impersonate="chrome",
            timeout=30,
        )
        if resp.status_code != 200 or not resp.text.strip():
            print(f"ERROR: BSE F&O SearchProduct returned {resp.status_code}")
            return None  # an error, not "no trading days" — main() fails the run

        data  = resp.json()
        table = data.get("table") or data.get("Table") or []
        print(f"BSE F&O SearchProduct: {len(table)} rows for {dttime}–{dttimeTo}")

        def _n(row, key):
            v = row.get(key)
            if v is None or v == "" or v == "-":
                return 0.0
            try:
                return float(str(v).replace(",", ""))
            except (ValueError, TypeError):
                return 0.0

        all_rows = []
        for row in table:
            try:
                date_str = str(row.get("dt_tm", "")).strip()
                if not date_str:
                    continue
                dt = datetime.strptime(date_str, "%d %b %Y")

                fut_to       = _n(row, "turnover")
                opt_notional = _n(row, "NotionalTurnover")
                opt_prem     = _n(row, "PremTurnover")
                contracts    = int(_n(row, "no_of_contracts"))

                if fut_to == 0 and opt_prem == 0:
                    continue

                all_rows.append({
                    "date":                      dt.strftime("%d/%m/%Y"),
                    "total_contracts":           contracts,
                    "total_turnover":            round(fut_to + opt_notional, 2),
                    "futures_turnover":          fut_to,
                    "options_notional_turnover": opt_notional,
                    "options_premium_turnover":  opt_prem,
                })
                print(f"  F&O {dt.strftime('%Y-%m-%d')}: fut={fut_to:.0f} Cr  opt_prem={opt_prem:.0f} Cr")
            except Exception as e:
                print(f"  F&O row parse error: {e} — row: {row}")

        print(f"BSE F&O rows extracted: {len(all_rows)}")
        return all_rows

    except Exception as e:
        print(f"ERROR: BSE F&O SearchProduct failed: {e}")
        return None


def fetch_bse_cash_data(extra_dates=()):
    """Fetch BSE Cash/Equity market daily data via REST JSON API: the months
    covering the last 45 days, plus the months of `extra_dates` (stored days
    whose cash figure is still missing, so they can be corrected)."""
    session = _make_bse_session()

    # Warm up with the equity page for correct origin cookies
    try:
        session.get(
            "https://www.bseindia.com/markets/Equity/EQReports/Historical_EquitySegment.aspx",
            impersonate="chrome", timeout=15,
        )
        print("BSE Cash page warmup OK")
    except Exception as e:
        print(f"WARNING: Cash page warmup failed: {e}")

    api_url = "https://api.bseindia.com/BseIndiaAPI/api/histoequitymonthdisplay/w"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Referer": "https://www.bseindia.com/markets/Equity/EQReports/Historical_EquitySegment.aspx",
        "Origin": "https://www.bseindia.com",
    }

    # Build the set of (fy_year, month) tuples covering the last 45 calendar days
    end_dt   = datetime.now()
    start_dt = end_dt - timedelta(days=45)
    months_to_fetch = set()
    cur = start_dt
    while cur <= end_dt:
        # BSE fiscal year param: April onwards = current calendar year; Jan–Mar = year - 1
        fy = cur.year if cur.month >= 4 else cur.year - 1
        months_to_fetch.add((fy, cur.month))
        cur += timedelta(days=28)
    fy = end_dt.year if end_dt.month >= 4 else end_dt.year - 1
    months_to_fetch.add((fy, end_dt.month))
    for d in extra_dates:
        dt = datetime.strptime(d, "%Y-%m-%d")
        months_to_fetch.add((dt.year if dt.month >= 4 else dt.year - 1, dt.month))

    all_rows = []
    cash_errors = 0
    for fy_year, month in sorted(months_to_fetch):
        try:
            resp = session.get(
                f"{api_url}?year={fy_year}&month={month:02d}",
                headers=headers,
                impersonate="chrome",
                timeout=20,
            )
            if resp.status_code != 200 or not resp.text.strip():
                print(f"  Cash API: no data for {fy_year}/{month:02d} (status={resp.status_code})")
                if resp.status_code != 200:
                    cash_errors += 1
                continue

            data  = resp.json()
            table = data.get("Table") or data.get("table") or []
            if not table:
                print(f"  Cash API: empty table for {fy_year}/{month:02d}")
                continue

            month_rows = 0
            for row in table:
                date_str = str(row.get("QEDATE", "")).strip()
                if not date_str:
                    continue
                try:
                    dt = datetime.strptime(date_str, "%d %b %Y")

                    def _n(key):
                        v = row.get(key, 0)
                        try:
                            return float(str(v).replace(",", ""))
                        except (ValueError, TypeError):
                            return 0.0

                    all_rows.append({
                        "date":             dt.strftime("%d/%m/%Y"),
                        "securities_traded": _n("NO_COMPNAY_TRADED"),
                        "no_of_trades":      _n("NO_TRADES"),
                        "traded_quantity":   _n("NO_OF_SHRS"),
                        "traded_value":      _n("NET_TURNOV"),
                    })
                    month_rows += 1
                except (ValueError, TypeError) as e:
                    print(f"  Cash API: skipping row with QEDATE={date_str!r}: {e}")

            print(f"  Cash month {fy_year}/{month:02d}: {month_rows} rows")

        except Exception as e:
            print(f"  Cash API error for {fy_year}/{month:02d}: {e}")
            cash_errors += 1

    print(f"BSE Cash rows extracted: {len(all_rows)}")
    if cash_errors and not all_rows:
        return None  # every request failed — an error, not an empty month
    return all_rows




def clean_number(s):
    """Clean a number string: remove commas, handle empty."""
    if not s or s.strip() == '-':
        return 0
    return float(s.replace(',', '').strip())


# ═══════════════════════════════════════════════════════════════
# SECTION 2: DATA PARSING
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
    return fee_register.pricing_rates("BSE", d)


def fo_revenue(fut_to, opt_prem, tr_fut=TR_FUT, tr_opt=TR_OPT):
    """F&O revenue fields (₹ Cr): futures on notional turnover, options on
    premium. The one formula for parsed rows and date-effective re-pricing.
    The default rates are today's: pass the row date's (standard_rates) for
    any other day."""
    fut_rev = fut_to * tr_fut
    opt_rev = opt_prem * tr_opt
    fo_rev = fut_rev + opt_rev
    return {
        "fut_rev": round(fut_rev, 4),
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
    """Parse one BSE F&O daily row into the standard format."""
    date_str = rec.get("date", "")
    dt = None
    for fmt_str in ["%Y-%m-%d", "%d/%m/%Y", "%d-%b-%Y", "%d-%m-%Y", "%d %b %Y"]:
        try:
            dt = datetime.strptime(date_str, fmt_str)
            break
        except ValueError:
            continue
    if dt is None:
        raise ValueError(f"Cannot parse date: {date_str}")

    fut_to = float(rec.get("futures_turnover", 0) or 0)
    opt_prem = float(rec.get("options_premium_turnover", 0) or 0)
    opt_notional = float(rec.get("options_notional_turnover", 0) or 0)
    total_contracts = int(float(rec.get("total_contracts", 0) or 0))
    total_to = float(rec.get("total_turnover", 0) or 0)

    pn_ratio = opt_prem / opt_notional if opt_notional > 0 else 0
    rates = standard_rates(dt.strftime("%Y-%m-%d"))

    return {
        "date": dt.strftime("%Y-%m-%d"),
        "day": dt.strftime("%A"),
        "fy_quarter": date_to_fy_quarter(dt),
        "fy_month": date_to_fy_month(dt),
        "fy": date_to_fy(dt),
        "total_contracts": total_contracts,
        "total_turnover": round(total_to, 2),
        "futures_turnover": round(fut_to, 2),
        "options_notional_turnover": round(opt_notional, 2),
        "options_premium_turnover": round(opt_prem, 2),
        **fo_revenue(fut_to, opt_prem, rates["fut"], rates["opt"]),
        "pn_ratio": round(pn_ratio, 6),
        "_dt": dt,
    }


def parse_cash_record(rec):
    """Parse one BSE Cash daily row."""
    date_str = rec.get("date", "")
    dt = None
    for fmt_str in ["%Y-%m-%d", "%d/%m/%Y", "%d-%b-%Y", "%d-%m-%Y", "%d %b %Y"]:
        try:
            dt = datetime.strptime(date_str, fmt_str)
            break
        except ValueError:
            continue
    if dt is None:
        raise ValueError(f"Cannot parse date: {date_str}")

    cash_traded_value = float(rec.get("traded_value", 0) or 0)
    cash_securities = int(float(rec.get("securities_traded", 0) or 0))
    cash_trades = int(float(rec.get("no_of_trades", 0) or 0))
    cash_quantity = int(float(rec.get("traded_quantity", 0) or 0))

    return {
        "date": dt.strftime("%Y-%m-%d"),
        "cash_traded_value": round(cash_traded_value, 2),
        "cash_securities": cash_securities,
        "cash_trades": cash_trades,
        "cash_quantity": cash_quantity,
        "cash_rev": cash_revenue(cash_traded_value, standard_rates(dt.strftime("%Y-%m-%d"))["cash"]),
    }


def _num(row, key):
    return float(row.get(key) or 0)


def reprice_date_effective(daily):
    """Copies of `daily` rows with every revenue field re-priced from turnover
    at the fee rules in force on each row's date (scripts/fee_register.py:
    statutory options/futures rates, calibrated cash rates), plus fee_basis
    (least exact basis of the row's products) and fee_basis_by_product.
    Same formulas and rounding as parsed rows; a row whose rules all equal
    its standard rates (what it is stored at) keeps its stored figures."""
    out = []
    for d in daily:
        rates = fee_register.day_rates("BSE", d["date"])
        std = standard_rates(d["date"])
        r = dict(d)
        if any(rates[p][0] != std[p] for p in fee_register.PRODUCTS):
            r.update(fo_revenue(_num(d, "futures_turnover"), _num(d, "options_premium_turnover"),
                                rates["fut"][0], rates["opt"][0]))
            r["cash_rev"] = cash_revenue(_num(d, "cash_traded_value"), rates["cash"][0])
            r["total_rev"] = total_revenue(r)
        r["fee_basis"] = fee_register.combined_basis(b for _, b in rates.values())
        r["fee_basis_by_product"] = {p: b for p, (_, b) in rates.items()}
        out.append(r)
    return out


REV_FIELDS = ("fut_rev", "opt_rev", "fo_rev", "cash_rev", "total_rev")
PRICING_TOL = 0.00015   # ₹ Cr: the 4-decimal rounding of each revenue field


def priced_at_standard(d):
    """The revenue fields of row `d` re-computed from its turnover at the
    standard rates of its date."""
    rates = standard_rates(d["date"])
    r = fo_revenue(_num(d, "futures_turnover"), _num(d, "options_premium_turnover"),
                   rates["fut"], rates["opt"])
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
        raise RuntimeError(f"{len(bad)} {what} BSE row(s) not at their date's standard rates: {bad[:10]}")


# ═══════════════════════════════════════════════════════════════
# SECTION 3: SUPABASE OPERATIONS
# ═══════════════════════════════════════════════════════════════

def get_supabase_client():
    from supabase import create_client
    return create_client(SUPABASE_URL, SUPABASE_KEY)

def get_existing_dates(supabase, batch_size=1000):
    """Every date stored in bse_daily, read in pages: the API returns at most
    1,000 rows a request, so a single select would miss dates once the table
    holds more."""
    dates, offset = set(), 0
    while True:
        result = (supabase.table("bse_daily")
                  .select("date")
                  .order("date")
                  .range(offset, offset + batch_size - 1)
                  .execute())
        dates.update(row["date"] for row in result.data)
        if len(result.data) < batch_size:
            return dates
        offset += batch_size

# ── Incomplete days ─────────────────────────────────────────────────────────
# BSE posts the derivatives and the cash files separately. A day stored with
# one of them missing used to stay that way: only zero-F&O days were ever
# re-fetched, so a day whose cash had not posted kept cash_rev = 0 for good
# (2026-06-15 and 2026-09-08). Recent days missing either part are now held
# back, and stored days missing either part are corrected when it appears.
# A recent day whose F&O had not posted used to be stored cash-only and
# published as the day's close until the correction (2026-11-25, stored at
# 16:37 IST with ₹1.08 Cr of cash against ₹42.8 Cr traded): such days are held
# back too, and a recent cash-only day already stored is left out of the
# published files until its F&O arrives.
CASH_HOLD_BACK_DAYS = 7   # older than this, store the F&O day and correct cash later
FO_HOLD_BACK_DAYS = 7     # older than this, store the cash-only day and correct F&O later


def missing_parts(row):
    """'fo' for a cash-only day, 'cash' for an F&O day with no cash, else None."""
    if not float(row.get("fo_rev") or 0):
        return "fo"
    if not float(row.get("cash_rev") or 0):
        return "cash"
    return None


def zero_cash_dates(rows):
    """Stored F&O days whose cash figure is missing."""
    return sorted(r["date"] for r in rows if missing_parts(r) == "cash")


def hold_back_missing_cash(new_parsed, cash_dates, today):
    """Drop recent F&O days whose cash file has not posted yet; they are
    stored on a later run. Older ones are kept (cash corrected later)."""
    kept, held = [], []
    for r in new_parsed:
        recent = (today - datetime.strptime(r["date"], "%Y-%m-%d")).days <= CASH_HOLD_BACK_DAYS
        if float(r.get("fo_rev") or 0) and r["date"] not in cash_dates and recent:
            held.append(r["date"])
        else:
            kept.append(r)
    if held:
        print(f"WARNING: holding back {sorted(held)}: F&O posted but cash not yet — stored once BSE publishes it")
    return kept


def hold_back_missing_fo(rows, today, what="holding back"):
    """Drop recent cash-only days (F&O not posted yet): new ones are stored, and
    stored ones published, on a later run once both parts are in. Older ones are
    kept (F&O corrected later, as before). Regular sessions only: a Muhurat or
    DR-test day (trading_calendar) is kept, since this runs before
    build_outputs moves those into special_sessions, and dropping one would hide
    it there too; it is stored and corrected like an older day."""
    kept, held = [], []
    for r in rows:
        recent = (today - datetime.strptime(r["date"], "%Y-%m-%d")).days <= FO_HOLD_BACK_DAYS
        special = trading_calendar.special_session("bse", r["date"])
        if recent and not special and missing_parts(r) == "fo":
            held.append(r["date"])
        else:
            kept.append(r)
    if held:
        print(f"WARNING: {what} {sorted(held)}: cash posted but F&O not yet — published once BSE publishes it")
    return kept


def corrections(existing_rows, new_parsed):
    """Dates already stored with a missing part that the fresh fetch now has."""
    by_date = {r["date"]: missing_parts(r) for r in existing_rows}
    out = set()
    for r in new_parsed:
        gap = by_date.get(r["date"])
        if gap and missing_parts(r) is None:
            out.add(r["date"])
    return out


CASH_FIELDS = ("cash_traded_value", "cash_securities", "cash_trades", "cash_quantity", "cash_rev")


def merge_cash_into_stored(stored_rows, cash_by_date):
    """Copies of stored F&O days whose cash is missing, completed with the
    cash figure a re-fetch of their month now has. corrections() cannot do
    this for a day older than the 45-day F&O window: the fresh fetch has no
    F&O row for it, so the day stayed at cash 0 (2026-06-15). The stored F&O
    fields are kept; cash_rev and total_rev use the usual formulas."""
    out = []
    for r in stored_rows:
        cm = cash_by_date.get(r["date"])
        if missing_parts(r) != "cash" or not cm or not float(cm.get("cash_rev") or 0):
            continue
        merged = dict(r)
        merged.update({k: cm[k] for k in CASH_FIELDS if k in cm})
        merged["total_rev"] = total_revenue(merged)
        out.append(merged)
    return out


def fetch_stored_rows(supabase, dates):
    """Full bse_daily rows for `dates`."""
    if not dates:
        return []
    return supabase.table("bse_daily").select("*").in_("date", sorted(dates)).execute().data


def fetch_incomplete_rows(supabase):
    """Stored rows missing their F&O or their cash part."""
    result = (supabase.table("bse_daily")
              .select("date, fo_rev, cash_rev")
              .or_("fo_rev.eq.0,cash_rev.eq.0")
              .execute())
    return result.data


def upsert_daily_records(supabase, records):
    """Upsert parsed daily records into Supabase."""
    if not records:
        return 0
    clean = [{k: v for k, v in r.items() if k != "_dt"} for r in records]
    inserted = 0
    for i in range(0, len(clean), 50):
        batch = [dict(r, pipeline_source=PIPELINE_SOURCE) if PIPELINE_SOURCE else r
                 for r in clean[i:i+50]]
        supabase.table("bse_daily").upsert(batch, on_conflict="date").execute()
        inserted += len(batch)
    return inserted

def fetch_all_daily(supabase):
    """Fetch all daily records from Supabase, ordered by date."""
    all_records = []
    offset = 0
    batch_size = 1000
    while True:
        result = (supabase.table("bse_daily")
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

def save_aggregates(supabase, key, data):
    """Save a computed aggregate to bse_aggregates table."""
    supabase.table("bse_aggregates").upsert({
        "key": key,
        "data": data,
        "updated_at": datetime.utcnow().isoformat()
    }, on_conflict="key").execute()

def log_pipeline_run(supabase, new_days, latest_date, status="success", details=""):
    supabase.table("bse_pipeline_runs").insert({
        "new_days_added": new_days,
        "latest_date": latest_date,
        "status": status,
        "details": details,
        "source": PIPELINE_SOURCE or "github_actions"
    }).execute()


# ═══════════════════════════════════════════════════════════════
# SECTION 4: AGGREGATE COMPUTATIONS
# ═══════════════════════════════════════════════════════════════

def recompute_quarterly(daily):
    quarters = OrderedDict()
    for d in daily:
        q = d["fy_quarter"]
        if q not in quarters:
            quarters[q] = {"quarter": q, "opt_rev": 0, "fut_rev": 0, "cash_rev": 0,
                           "total_rev": 0, "days": 0, "options_premium_turnover": 0,
                           "futures_turnover": 0, "cash_traded_value": 0}
        for k in ["opt_rev", "fut_rev", "cash_rev", "total_rev",
                   "options_premium_turnover", "futures_turnover", "cash_traded_value"]:
            quarters[q][k] += float(d.get(k, 0) or 0)
        quarters[q]["days"] += 1
    return [{k: round(v, 4) if isinstance(v, float) else v
             for k, v in q.items()} for q in quarters.values()]

def recompute_monthly(daily):
    months = OrderedDict()
    for d in daily:
        m = d["fy_month"]
        if m not in months:
            months[m] = {"month": m, "opt_rev": 0, "fut_rev": 0, "cash_rev": 0,
                         "total_rev": 0, "days": 0}
        for k in ["opt_rev", "fut_rev", "cash_rev", "total_rev"]:
            months[m][k] += float(d.get(k, 0) or 0)
        months[m]["days"] += 1
    return [{k: round(v, 4) if isinstance(v, float) else v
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
        for k in ["opt_rev", "fut_rev", "cash_rev", "total_rev"]:
            weeks[wk][k] += float(d.get(k, 0) or 0)
        weeks[wk]["days"] += 1
    return [{k: round(v, 4) if isinstance(v, float) else v
             for k, v in w.items()} for w in weeks.values()]

def compute_summary(daily, quarterly):
    last = daily[-1] if daily else {}
    cq = quarterly[-1] if quarterly else {}
    return {
        "current_quarter": cq.get("quarter", ""),
        "last_date": last.get("date", ""),
        "total_trading_days": len(daily),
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

    days_list = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]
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


def standard_turnover(r):
    """{product: turnover (₹ Cr)} a row's revenue is charged on: futures on
    notional, options on premium, cash on traded value."""
    return {"fut": float(r.get("futures_turnover") or 0),
            "opt": float(r.get("options_premium_turnover") or 0),
            "cash": float(r.get("cash_traded_value") or 0)}


def compute_enriched(daily, quarterly):
    enriched = {
        "summary_total": seg_summary(daily, "total_rev"),
        "seg_options":   seg_summary(daily, "opt_rev"),
        "seg_futures":   seg_summary(daily, "fut_rev"),
        "seg_cash":      seg_summary(daily, "cash_rev"),
    }

    # Revenue predictor
    cq = quarterly[-1] if quarterly else None
    if cq:
        days_so_far = cq["days"]
        q_rows = [r for r in daily if r.get("fy_quarter") == cq["quarter"]]
        last_date = max(r["date"] for r in q_rows)
        expected_days, days_basis = trading_calendar.quarter_sessions(
            "bse", cq["quarter"], days_so_far, last_date)
        daily_avg = float(cq["total_rev"]) / max(days_so_far, 1)
        other_income_ratio = 0.15  # BSE ~15% other income
        # The sessions left at the fees in force on their own dates
        # (fee_register.projection_delta): 0 unless a fee change falls in them.
        rest = fee_register.projection_delta(
            "BSE", q_rows, standard_turnover,
            (date.fromisoformat(last_date) + timedelta(days=1)).isoformat(),
            fee_register.quarter_bounds(cq["quarter"])[1])
        txn_rev_extrap = daily_avg * expected_days + rest["per_day"] * max(expected_days - days_so_far, 0)
        total_rev_pred = txn_rev_extrap * (1 + other_income_ratio)
        enriched["pnl_predictor"] = {
            "daily_avg_rev": round(daily_avg, 4),
            "trading_days_so_far": days_so_far,
            "expected_trading_days": expected_days,
            "expected_days_basis": days_basis,
            "transaction_rev_extrapolated": round(txn_rev_extrap, 2),
            "other_income_ratio": round(other_income_ratio, 4),
            "total_revenue_predicted": round(total_rev_pred, 2),
            **fee_register.projection_fields(rest, None, cq, days_so_far),
        }
    else:
        enriched["pnl_predictor"] = {}

    return enriched


# ═══════════════════════════════════════════════════════════════
# SECTION 6: BUILD bse_dashboard_data.json
# ═══════════════════════════════════════════════════════════════

def build_dashboard_json(daily_all, quarterly, monthly, weekly, summary):
    daily_recent = daily_all[-120:] if len(daily_all) > 120 else daily_all
    return {
        "daily": daily_recent,
        "daily_all": daily_all,
        "monthly": monthly,
        "quarterly": quarterly,
        "weekly": weekly[-15:] if len(weekly) > 15 else weekly,
        "summary": summary,
    }


def build_outputs(all_daily):
    """Every aggregate and both JSON documents from the daily rows. Pure: the
    same code path builds the at-today's-rates and the date-effective files.
    Special sessions (Muhurat, DR tests: scripts/trading_calendar.py) stay out
    of every aggregate and of daily_all, and are listed in special_sessions."""
    all_daily, special = trading_calendar.split_special(all_daily, "bse")
    quarterly = recompute_quarterly(all_daily)
    monthly   = recompute_monthly(all_daily)
    weekly    = recompute_weekly(all_daily)
    summary_obj = compute_summary(all_daily, quarterly)
    enriched = compute_enriched(all_daily, quarterly)
    dashboard_json = build_dashboard_json(all_daily, quarterly, monthly, weekly, summary_obj)
    dashboard_json["special_sessions"] = special
    dashboard_json["fee_pricing"] = fee_register.pricing_meta("BSE")
    return {"quarterly": quarterly, "monthly": monthly, "weekly": weekly,
            "summary": summary_obj, "enriched": enriched, "dashboard": dashboard_json}


def build_date_effective_outputs(all_daily):
    """build_outputs on rows re-priced at the fee rules in force on each date.
    Adds fee_basis to every daily row and aggregate period, and fee_mode /
    fee_rules at the top of both documents."""
    eff_daily = reprice_date_effective(all_daily)
    out = build_outputs(eff_daily)
    out["dashboard"].pop("fee_pricing", None)   # describes the standard-rates files
    fee_register.annotate_periods(out["quarterly"], "quarter", eff_daily, lambda d: d["fy_quarter"])
    fee_register.annotate_periods(out["monthly"], "month", eff_daily, lambda d: d["fy_month"])
    fee_register.annotate_periods(out["weekly"], "week", eff_daily, week_label)
    meta = {
        "fee_mode": "date_effective",
        "fee_rules": fee_register.rules_for(
            "BSE", eff_daily[0]["date"] if eff_daily else None,
            eff_daily[-1]["date"] if eff_daily else None),
    }
    out["dashboard"].update(meta)
    out["enriched"].update(meta)
    return out


def write_json(path, data):
    with open(path, "w") as f:
        json.dump(data, f, separators=(',', ':'))
    print(f"Wrote {path}")


# ═══════════════════════════════════════════════════════════════
# SECTION 7: MAIN PIPELINE
# ═══════════════════════════════════════════════════════════════

def main():
    print("=" * 60)
    print("BSE Cloud Pipeline — Daily Update")
    print(f"Run time: {datetime.utcnow().isoformat()}Z")
    print("=" * 60)

    # Step 0: stored days still missing their cash figure (their months are
    # re-fetched below so they can be corrected)
    supabase = get_supabase_client() if SUPABASE_URL and SUPABASE_KEY else None
    if supabase:
        incomplete = fetch_incomplete_rows(supabase)
    else:
        existing_path = DATA_DIR / "bse_dashboard_data.json"
        existing_doc = json.loads(existing_path.read_text()) if existing_path.exists() else {}
        incomplete = trading_calendar.merge_special(
            existing_doc.get("daily_all", []), existing_doc.get("special_sessions"))
    refetch = zero_cash_dates(incomplete)
    if refetch:
        print(f"Stored days missing cash, re-fetching their months: {refetch}")

    # Step 1: Fetch from BSE
    fo_rows = fetch_bse_fo_data()
    cash_rows = fetch_bse_cash_data(refetch)

    if fo_rows is None or cash_rows is None:
        # Fail the run (red in Actions) instead of exiting green with stale data
        print("ERROR: BSE fetch failed — see errors above.")
        sys.exit(1)

    if not fo_rows and not cash_rows:
        print("No data returned from BSE. Exiting.")
        return 0

    # Step 2: Parse records
    cash_by_date = {}
    for rec in cash_rows:
        try:
            parsed = parse_cash_record(rec)
            cash_by_date[parsed["date"]] = parsed
        except Exception as e:
            print(f"Warning: skipping cash record: {e}")
            continue

    new_parsed = []
    cash_dates = set(cash_by_date)
    for rec in fo_rows:
        try:
            parsed = parse_fo_record(rec)
        except Exception as e:
            print(f"Warning: skipping F&O record: {e}")
            continue
        date_key = parsed["date"]
        cm = cash_by_date.get(date_key, {})
        parsed["cash_traded_value"] = cm.get("cash_traded_value", 0)
        parsed["cash_securities"] = cm.get("cash_securities", 0)
        parsed["cash_trades"] = cm.get("cash_trades", 0)
        parsed["cash_quantity"] = cm.get("cash_quantity", 0)
        parsed["cash_rev"] = cm.get("cash_rev", 0)
        parsed["total_rev"] = round(parsed["fo_rev"] + parsed["cash_rev"], 4)
        del parsed["_dt"]
        new_parsed.append(parsed)

    # Also handle cash-only dates
    fo_dates = {r["date"] for r in new_parsed}
    for date_key, cm in cash_by_date.items():
        if date_key not in fo_dates:
            dt = datetime.strptime(date_key, "%Y-%m-%d")
            new_parsed.append({
                "date": date_key,
                "day": dt.strftime("%A"),
                "fy_quarter": date_to_fy_quarter(dt),
                "fy_month": date_to_fy_month(dt),
                "fy": date_to_fy(dt),
                "total_contracts": 0,
                "total_turnover": 0,
                "futures_turnover": 0,
                "options_notional_turnover": 0,
                "options_premium_turnover": 0,
                "fut_rev": 0,
                "opt_rev": 0.0,
                "fo_rev": 0.0,
                "cash_traded_value": cm.get("cash_traded_value", 0),
                "cash_securities": cm.get("cash_securities", 0),
                "cash_trades": cm.get("cash_trades", 0),
                "cash_quantity": cm.get("cash_quantity", 0),
                "cash_rev": cm.get("cash_rev", 0),
                "total_rev": cm.get("cash_rev", 0),
                "pn_ratio": 0,
            })

    if not fo_rows and cash_rows:
        print(f"WARNING: BSE F&O returned 0 records while cash data has "
              f"{len(cash_rows)} record(s). Likely a data-posting delay — "
              "re-run pipeline after BSE publishes F&O data.")

    new_parsed = hold_back_missing_cash(new_parsed, cash_dates, datetime.now())
    new_parsed = hold_back_missing_fo(new_parsed, datetime.now())
    print(f"Parsed {len(new_parsed)} records from BSE")

    # Known BSE trading holidays whose data must never enter the DB.
    # Apr 3 = Eid al-Fitr 2026 (BSE API returned Mar 4 data by mistake).
    # May 1 = Maharashtra Day 2026 (BSE API returned artifact F&O data).
    BSE_HOLIDAY_EXCLUSIONS = {"2026-04-03", "2026-05-01"}
    new_parsed = [r for r in new_parsed if r["date"] not in BSE_HOLIDAY_EXCLUSIONS]

    # Step 3: Supabase operations
    to_insert = new_parsed  # default
    holidays_deleted = 0
    cash_merged = []
    if not supabase:
        print("WARNING: Supabase credentials not set. Writing local files only.")
    else:
        # One-time cleanup: remove any previously inserted holiday records
        for bad_date in BSE_HOLIDAY_EXCLUSIONS:
            result = supabase.table("bse_daily").delete().eq("date", bad_date).execute()
            if result.data:
                print(f"Removed holiday record: {bad_date}")
                holidays_deleted += 1

        existing_dates = get_existing_dates(supabase)
        fixed = corrections(incomplete, new_parsed)
        to_insert = [r for r in new_parsed
                     if r["date"] not in existing_dates or r["date"] in fixed]
        # Older days missing cash: completed from their month's cash re-fetch
        stale = [d for d in refetch if d not in fixed and d in cash_by_date]
        cash_merged = merge_cash_into_stored(fetch_stored_rows(supabase, stale), cash_by_date)
        if cash_merged:
            print(f"Cash now published for stored F&O days: {[r['date'] for r in cash_merged]}")
            to_insert += cash_merged
        print(f"Existing dates in DB: {len(existing_dates)}, "
              f"Incomplete dates now corrected: {sorted(fixed)}, "
              f"Records to upsert: {len(to_insert)}")

        if to_insert:
            upsert_daily_records(supabase, to_insert)
            print(f"Upserted {len(to_insert)} new daily records to Supabase")
        else:
            print("No new records to insert into Supabase")

    # Step 4: Fetch full dataset and recompute
    if supabase:
        all_daily = fetch_all_daily(supabase)
    else:
        existing_path = DATA_DIR / "bse_dashboard_data.json"
        if existing_path.exists():
            with open(existing_path) as f:
                existing = json.load(f)
            all_daily = trading_calendar.merge_special(
                existing.get("daily_all", []), existing.get("special_sessions"))
            existing_dates_local = {d["date"] for d in all_daily}
            # Stored days missing their F&O or cash part (posting lag) are
            # replaced once the fresh fetch has both. Same rule as the
            # Supabase path (corrections()).
            correctable = corrections(all_daily, new_parsed)
            if correctable:
                print(f"Correcting {len(correctable)} incomplete date(s) now that both parts have posted: {sorted(correctable)}")
                all_daily = [d for d in all_daily if d["date"] not in correctable]
            new_local = [r for r in new_parsed if r["date"] not in existing_dates_local or r["date"] in correctable]
            all_daily = sorted(all_daily + new_local, key=lambda x: x["date"])
            # Older days missing cash: completed from their month's cash re-fetch
            cash_merged = merge_cash_into_stored(all_daily, cash_by_date)
            if cash_merged:
                print(f"Cash now published for stored F&O days: {[r['date'] for r in cash_merged]}")
                merged_by_date = {r["date"]: r for r in cash_merged}
                all_daily = [merged_by_date.get(d["date"], d) for d in all_daily]
        else:
            all_daily = sorted(new_parsed, key=lambda x: x["date"])

    # Every row at its own date's standard rates: a row stored at another
    # date's rate (e.g. before a fee change was recorded) is re-priced from its
    # turnover here and in Supabase, so a fee change shows from its effective
    # date only (fee_register.pricing_rule)
    all_daily, repaired = enforce_pricing(all_daily)
    if repaired:
        print(f"Re-priced {len(repaired)} row(s) to their date's standard rates: "
              f"{[r['date'] for r in repaired][:20]}")
        if supabase:
            upsert_daily_records(supabase, repaired)

    # A recent day stored before its F&O posted stays out of the published files
    # (it is corrected, or stored afresh, once both parts are in)
    all_daily = hold_back_missing_fo(all_daily, datetime.now(), what="leaving out of the published files")
    print(f"Total daily records: {len(all_daily)}")

    # Steps 5-6: Recompute aggregates and enriched data (at today's rates)
    out = build_outputs(all_daily)
    assert_priced(out["dashboard"]["daily_all"] + out["dashboard"]["special_sessions"])
    quarterly, monthly, weekly = out["quarterly"], out["monthly"], out["weekly"]
    summary_obj, enriched = out["summary"], out["enriched"]

    # Step 7: Save aggregates to Supabase
    if supabase:
        save_aggregates(supabase, "quarterly", quarterly)
        save_aggregates(supabase, "monthly", monthly)
        save_aggregates(supabase, "weekly", weekly)
        save_aggregates(supabase, "summary", summary_obj)
        save_aggregates(supabase, "enriched", enriched)
        new_count = len(to_insert)
        log_pipeline_run(supabase, new_count, summary_obj.get("last_date", ""),
                         details=f"Total records: {len(all_daily)}")
        print("Saved aggregates to Supabase")

    # Step 8: Write local JSON files (for git commit → Vercel deploy)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    dashboard_json = out["dashboard"]
    # The run's count: days whose published row is new, corrected or gone (a
    # deleted holiday row counts), against the file as last committed, not
    # the days BSE's fetch returned
    previous_path = DATA_DIR / "bse_dashboard_data.json"
    previous = json.loads(previous_path.read_text()) if previous_path.exists() else {}
    changed = trading_calendar.changed_days(previous, dashboard_json)

    with open(DATA_DIR / "bse_dashboard_data.json", "w") as f:
        json.dump(dashboard_json, f, separators=(',', ':'))
    with open(DATA_DIR / "bse_enriched_data.json", "w") as f:
        json.dump(enriched, f, separators=(',', ':'))

    print(f"Wrote {DATA_DIR / 'bse_dashboard_data.json'}")
    print(f"Wrote {DATA_DIR / 'bse_enriched_data.json'}")

    # Also write to dashboard/data/ (for unified dashboard fetch())
    dash_data_dir = DASHBOARD_DIR / "data"
    dash_data_dir.mkdir(parents=True, exist_ok=True)
    with open(dash_data_dir / "bse_dashboard_data.json", "w") as f:
        json.dump(dashboard_json, f, separators=(',', ':'))
    with open(dash_data_dir / "bse_enriched_data.json", "w") as f:
        json.dump(enriched, f, separators=(',', ':'))
    print(f"Wrote {dash_data_dir / 'bse_dashboard_data.json'}")
    print(f"Wrote {dash_data_dir / 'bse_enriched_data.json'}")

    # Date-effective variant (each day at the fee rules then in force; cash at
    # calibrated rates). JSON only; Supabase keeps the at-today's-rates rows.
    eff = build_date_effective_outputs(all_daily)
    write_json(dash_data_dir / "bse_dashboard_data_eff.json", eff["dashboard"])
    write_json(dash_data_dir / "bse_enriched_data_eff.json", eff["enriched"])

    print("\n" + "=" * 60)
    print(f"Pipeline complete.")
    print(f"  Latest date: {summary_obj.get('last_date', 'N/A')}")
    print(f"  Total daily records: {len(all_daily)}")
    print(f"  Current quarter: {summary_obj.get('current_quarter', 'N/A')}")
    if holidays_deleted:
        print(f"  Holiday rows deleted from Supabase: {holidays_deleted}")
    print(f"  New or changed days this run: {len(changed)}"
          + (f" ({changed[0]} … {changed[-1]})" if changed else ""))
    print("=" * 60)

    # The workflow runs the share analysis and the Excel sync only when this is non-zero
    return len(changed)


if __name__ == "__main__":
    count = main()
    count_file = PROJECT_ROOT / ".new_bse_days_count"
    count_file.write_text(str(count or 0))
