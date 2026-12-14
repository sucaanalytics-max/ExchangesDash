"""Delivery in NSE's and BSE's cash markets, each session, from the exchanges' end-of-day files.

The Traded Volume tab (dashboard/js/21-cash-volume.js) shows each exchange's traded volume (stored
on every daily row as cash_quantity / cash_traded_value / cash_trades) and how much of it went to
delivery. Neither revenue pipeline reads delivery, so this script keeps it in a file of its own.

Sources (plain GET through a curl_cffi session):
  NSE  nsearchives.nseindia.com/products/content/sec_bhavdata_full_DDMMYYYY.csv
       one row per security and series: TTL_TRD_QNTY, TURNOVER_LACS (₹ lakh), AVG_PRICE, DELIV_QTY,
       DELIV_PER. NSE publishes delivery for the EQ series only (other series show "-"; trade-for-trade
       series settle by delivery but carry no figure), which is about 99.4 % of its cash value.
  BSE  www.bseindia.com/BSEDATA/gross/YYYY/SCBSEALLDDMM.zip (a Referer from bseindia.com is needed)
       one pipe-separated row per scrip: DELIVERY QTY, DELIVERY VAL (₹), DAY'S VOLUME, DAY'S TURNOVER (₹).

Each session and exchange is stored as sums over the rows that carry a delivery figure:
  qty             shares traded
  deliv_qty       shares delivered
  value_cr        ₹ Cr traded
  deliv_value_cr  ₹ Cr delivered (NSE: DELIV_QTY x AVG_PRICE per row, its own method being a quantity;
                  BSE: DELIVERY VAL as published)
  cov             value_cr / the whole file's traded value (NSE ~0.994, BSE 1)
so delivery % = deliv_qty / qty by volume and deliv_value_cr / value_cr by value, summed over any
period before dividing (never a mean of daily percentages). A figure not published is null, never 0.

Sessions: the dates of each exchange's daily_all in dashboard/data/<ex>_dashboard_data.json (special
sessions are already moved out of it; trading_calendar has no holiday list before 2025), then the
trading days after its last date up to today (weekdays less EQUITY_HOLIDAYS), Muhurat and DR-test
sessions left out. History starts with the revenue history, 2023-04-03. A day the exchange has not
posted within PENDING_DAYS goes under `unavailable` and is asked again only with --retry.

Output: dashboard/data/cash_delivery.json, {fields, nse: [rows], bse: [rows], unavailable, generated_at},
rewritten only when something but generated_at changed.

    python scripts/cash_delivery.py [--max-days N] [--budget-s S] [--backfill] [--retry] [--dry-run]

--backfill asks for every missing session since 2023-04-03 in one run (about 910 a side). In GitHub
Actions it writes new_days to $GITHUB_OUTPUT and the latest session's figures to the job summary.
"""
import argparse
import csv
import io
import json
import os
import re
import sys
import time
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from trading_calendar import EQUITY_HOLIDAYS, special_session  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "dashboard" / "data"
OUT_PATH = DATA / "cash_delivery.json"
EXCHANGES = ("nse", "bse")
NSE_URL = "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{dmy}.csv"
NSE_REFERER = "https://www.nseindia.com/"
BSE_URL = "https://www.bseindia.com/BSEDATA/gross/{yyyy}/SCBSEALL{ddmm}.zip"
BSE_REFERER = "https://www.bseindia.com/"

FIRST_DAY = "2023-04-03"     # the revenue history's first session
MAX_DAYS = 30                # sessions fetched per exchange per run (newest missing first)
BUDGET_S = 8 * 60            # and at most this long, so the 15:30 UTC deploy does not wait
BACKFILL_DAYS = 2000
BACKFILL_BUDGET_S = 45 * 60
PENDING_DAYS = 4             # a missing file this recent is "not posted yet", older is unavailable
PAUSE_S = 0.3
STOP_STATUSES = (401, 403, 429)

FIELDS = ["date", "qty", "deliv_qty", "value_cr", "deliv_value_cr", "cov"]
CRORE = 1e7
LAKH = 1e5
IST = timezone(timedelta(hours=5, minutes=30))
METHOD = ("Sums over the securities with a delivery figure: NSE's EQ series (sec_bhavdata_full; "
          "delivered value = DELIV_QTY x AVG_PRICE), BSE's every scrip (SCBSEALL, DELIVERY VAL). "
          "cov = their traded value / the file's whole. Delivery % = deliv / traded, summed over "
          "a period first.")


class FetchError(Exception):
    def __init__(self, msg, refused=False):
        super().__init__(msg)
        self.refused = refused


def _f(x):
    try:
        return float(str(x).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- parsing

def parse_nse(body):
    """(trade date ISO, sums) from NSE's sec_bhavdata_full CSV; (None, None) when it is not one."""
    text = body.decode("utf-8-sig", "replace") if isinstance(body, bytes) else body
    reader = csv.reader(io.StringIO(text))
    header = next(reader, None)
    if not header:
        return None, None
    col = {h.strip().upper(): i for i, h in enumerate(header)}
    need = ("SERIES", "DATE1", "TTL_TRD_QNTY", "TURNOVER_LACS", "AVG_PRICE", "DELIV_QTY")
    if any(k not in col for k in need):
        return None, None
    day, qty, dq, val, dval, whole = None, 0, 0, 0.0, 0.0, 0.0
    for r in reader:
        if len(r) < len(header):
            continue
        get = lambda k: r[col[k]].strip()  # noqa: E731
        turnover = _f(get("TURNOVER_LACS"))
        if turnover is None:
            continue
        if day is None:
            try:
                day = datetime.strptime(get("DATE1"), "%d-%b-%Y").date().isoformat()
            except ValueError:
                return None, None
        whole += turnover * LAKH
        if get("SERIES") != "EQ":
            continue
        q, d, avg = _f(get("TTL_TRD_QNTY")), _f(get("DELIV_QTY")), _f(get("AVG_PRICE"))
        if q is None or d is None or avg is None:
            continue
        qty += q
        dq += d
        val += turnover * LAKH
        dval += d * avg
    return day, _sums(qty, dq, val, dval, whole)


def parse_bse(body):
    """(trade date ISO, sums) from BSE's SCBSEALL zip (or its text); (None, None) when it is not one."""
    if isinstance(body, bytes) and body.startswith(b"PK"):
        z = zipfile.ZipFile(io.BytesIO(body))
        name = next((n for n in z.namelist() if n.lower().endswith(".txt")), None)
        if name is None:
            return None, None
        body = z.read(name)
    text = body.decode("utf-8-sig", "replace") if isinstance(body, bytes) else body
    rows = [r for r in csv.reader(io.StringIO(text), delimiter="|") if r]
    if not rows or not rows[0] or rows[0][0].strip().upper() != "DATE":
        return None, None
    # Some days' headers spell DAY'S with a backtick or a curly quote (25 Apr 2024: DAY`S)
    col = {re.sub(r"[`\u2018\u2019\u00b4]", "'", h.strip().upper()): i for i, h in enumerate(rows[0])}
    need = ("DATE", "DELIVERY QTY", "DELIVERY VAL", "DAY'S VOLUME", "DAY'S TURNOVER")
    if any(k not in col for k in need):
        return None, None
    day, qty, dq, val, dval, whole = None, 0, 0, 0.0, 0.0, 0.0
    for r in rows[1:]:
        if len(r) < len(need):
            continue
        get = lambda k: r[col[k]].strip()  # noqa: E731
        turnover = _f(get("DAY'S TURNOVER"))
        if turnover is None:
            continue
        if day is None:
            try:
                day = datetime.strptime(get("DATE"), "%d%m%Y").date().isoformat()
            except ValueError:
                return None, None
        whole += turnover
        q, d, dv = _f(get("DAY'S VOLUME")), _f(get("DELIVERY QTY")), _f(get("DELIVERY VAL"))
        if q is None or d is None or dv is None:
            continue
        qty += q
        dq += d
        val += turnover
        dval += dv
    return day, _sums(qty, dq, val, dval, whole)


def _sums(qty, dq, val, dval, whole):
    if not qty or not val:
        return None
    return {"qty": int(round(qty)), "deliv_qty": int(round(dq)),
            "value_cr": round(val / CRORE, 2), "deliv_value_cr": round(dval / CRORE, 2),
            "cov": round(val / whole, 4) if whole else None}


PARSERS = {"nse": parse_nse, "bse": parse_bse}


def row_of(iso, s):
    return [iso] + [s[k] for k in FIELDS[1:]]


# ---------------------------------------------------------------- sessions

_HOLIDAYS = frozenset(EQUITY_HOLIDAYS)


def is_trading_day(d):
    return d.weekday() < 5 and d.isoformat() not in _HOLIDAYS


def stored_dates(ex, path=None):
    """The dates of the exchange's daily_all (special sessions are not in it), or [] if unreadable."""
    try:
        d = json.loads(Path(path or DATA / f"{ex}_dashboard_data.json").read_text())
        return sorted({r["date"] for r in d.get("daily_all") or [] if r.get("date")})
    except (OSError, ValueError, KeyError, TypeError):
        return []


def sessions(ex, today, known=None):
    """The exchange's sessions from FIRST_DAY to today, oldest first: its stored dates, then the
    trading days after the last of them. Special sessions are left out."""
    known = [x for x in (known or []) if x >= FIRST_DAY]
    days = set(known)
    d = date.fromisoformat(known[-1]) + timedelta(days=1) if known else date.fromisoformat(FIRST_DAY)
    while d <= today:
        if is_trading_day(d):
            days.add(d.isoformat())
        d += timedelta(days=1)
    return sorted(x for x in days if x <= today.isoformat() and not special_session(ex, x))


# ---------------------------------------------------------------- store

def load(path=None):
    try:
        d = json.loads(Path(path or OUT_PATH).read_text())
    except (OSError, ValueError):
        d = {}
    ok = d.get("fields") == FIELDS
    store = {ex: (d.get(ex) or []) if ok else [] for ex in EXCHANGES}
    una = d.get("unavailable") or {}
    store["unavailable"] = {ex: sorted(set(una.get(ex) or [])) for ex in EXCHANGES}
    return store, d


def add_day(store, ex, row):
    store[ex] = sorted([r for r in store[ex] if r[0] != row[0]] + [row], key=lambda r: r[0])
    store["unavailable"][ex] = [x for x in store["unavailable"][ex] if x != row[0]]


def mark_unavailable(store, ex, iso):
    store["unavailable"][ex] = sorted(set(store["unavailable"][ex]) | {iso})


def plan(days, store, ex, retry=False, max_days=MAX_DAYS):
    """The exchange's missing days, newest first, at most max_days."""
    have = {r[0] for r in store[ex]}
    skip = have | (set() if retry else set(store["unavailable"][ex]))
    return [d for d in reversed(days) if d not in skip][:max_days]


# ---------------------------------------------------------------- network

def make_session():
    from curl_cffi import requests as cffi
    return cffi.Session(impersonate="chrome")


def url_for(ex, iso):
    d = date.fromisoformat(iso)
    if ex == "nse":
        return NSE_URL.format(dmy=d.strftime("%d%m%Y")), NSE_REFERER
    return BSE_URL.format(yyyy=d.strftime("%Y"), ddmm=d.strftime("%d%m")), BSE_REFERER


def fetch(session, ex, iso):
    """The day's file as bytes, or None when not posted (404, or not the file). FetchError otherwise."""
    url, referer = url_for(ex, iso)
    try:
        r = session.get(url, timeout=40, headers={"Referer": referer})
    except Exception as e:  # curl_cffi raises its own error types
        raise FetchError(f"{type(e).__name__}: {e}") from e
    if r.status_code == 404:
        return None
    if r.status_code != 200:
        raise FetchError(f"HTTP {r.status_code}", refused=r.status_code in STOP_STATUSES)
    body = r.content or b""
    if ex == "nse":
        return body if body.lstrip(b"\xef\xbb\xbf \t\r\n")[:6].upper() == b"SYMBOL" else None
    return body if len(body) >= 64 and body.startswith(b"PK") else None


def run(session, todo, store, today, budget_s=BUDGET_S, pause=time.sleep, clock=time.monotonic):
    """Fetches each planned (exchange, day); returns ({ex: [added]}, {ex: refused})."""
    added = {ex: [] for ex in EXCHANGES}
    refused = {ex: False for ex in EXCHANGES}
    t0 = clock()
    for ex, iso in todo:
        if refused[ex]:
            continue
        if clock() - t0 > budget_s:
            print(f"  time budget of {budget_s}s used — the rest next run")
            break
        try:
            body = fetch(session, ex, iso)
        except FetchError as e:
            print(f"  {ex.upper()} {iso}: {e}")
            if e.refused:
                print(f"  {ex.upper()} refused the request — no more {ex.upper()} days this run")
                refused[ex] = True
            continue
        finally:
            pause(PAUSE_S)
        if body is None:
            if (today - date.fromisoformat(iso)).days > PENDING_DAYS:
                mark_unavailable(store, ex, iso)
                print(f"  {ex.upper()} {iso}: not posted — marked unavailable")
            else:
                print(f"  {ex.upper()} {iso}: not posted yet")
            continue
        try:
            day, sums = PARSERS[ex](body)
        except (ValueError, zipfile.BadZipFile, StopIteration) as e:
            print(f"  {ex.upper()} {iso}: unreadable file ({e}) — left out")
            mark_unavailable(store, ex, iso)
            continue
        if day != iso or sums is None:
            print(f"  {ex.upper()} {iso}: the file is for {day} or has no delivery figures — left out")
            mark_unavailable(store, ex, iso)
            continue
        add_day(store, ex, row_of(iso, sums))
        added[ex].append(iso)
        print(f"  {ex.upper()} {iso}: {sums['deliv_value_cr'] / sums['value_cr']:.1%} of value delivered")
    return added, refused


def interleave(plans):
    """[(ex, day)], newest first, the exchanges' days alternating."""
    out, n = [], max((len(p) for p in plans.values()), default=0)
    for i in range(n):
        for ex in EXCHANGES:
            if i < len(plans.get(ex, [])):
                out.append((ex, plans[ex][i]))
    return out


# ---------------------------------------------------------------- output

def build(store, now):
    return {
        "fields": FIELDS,
        "nse": store["nse"],
        "bse": store["bse"],
        "unavailable": store["unavailable"],
        "method": METHOD,
        "generated_at": now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def comparable(d):
    return {k: v for k, v in d.items() if k != "generated_at"}


def write_if_changed(out, previous, path=None):
    if previous and comparable(previous) == comparable(out):
        return False
    path = Path(path or OUT_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False) + "\n")
    tmp.replace(path)
    return True


def summary_lines(out):
    lines = ["### Cash delivery"]
    for ex in EXCHANGES:
        rows = out.get(ex) or []
        if not rows:
            lines.append(f"- {ex.upper()}: nothing stored yet")
            continue
        r = dict(zip(FIELDS, rows[-1]))
        lines.append(f"- {ex.upper()} {r['date']}: {r['deliv_value_cr'] / r['value_cr']:.1%} of ₹{r['value_cr']:,.0f} Cr, "
                     f"{r['deliv_qty'] / r['qty']:.1%} of {r['qty'] / CRORE:,.1f} Cr shares delivered "
                     f"({len(rows)} sessions stored)")
    return lines


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--max-days", type=int, default=None)
    ap.add_argument("--budget-s", type=int, default=None)
    ap.add_argument("--backfill", action="store_true", help=f"every missing session since {FIRST_DAY}")
    ap.add_argument("--retry", action="store_true", help="ask again for days marked unavailable")
    ap.add_argument("--dry-run", action="store_true", help="list the days it would fetch")
    a = ap.parse_args(argv)
    max_days = a.max_days or (BACKFILL_DAYS if a.backfill else MAX_DAYS)
    budget_s = a.budget_s or (BACKFILL_BUDGET_S if a.backfill else BUDGET_S)
    now = datetime.now(IST)
    today = now.date()
    store, previous = load()
    plans = {ex: plan(sessions(ex, today, stored_dates(ex)), store, ex, a.retry, max_days) for ex in EXCHANGES}
    print("Cash delivery: " + ", ".join(f"{ex.upper()} {len(p)} day(s) to fetch" for ex, p in plans.items()))
    if a.dry_run:
        for ex, p in plans.items():
            print(f"  {ex.upper()}: " + " ".join(p))
        return 0
    todo = interleave(plans)
    added, refused = run(make_session(), todo, store, today, budget_s) if todo else ({}, {})
    out = build(store, now)
    changed = write_if_changed(out, previous)
    lines = summary_lines(out)
    print("\n".join(lines))
    n_added = sum(len(v) for v in added.values())
    print(f"Added {n_added} session-file(s); file {'rewritten' if changed else 'unchanged'}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as fh:
            fh.write(f"new_days={n_added}\nchanged={'true' if changed else 'false'}\n")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as fh:
            fh.write("\n".join(lines) + "\n")
    return 1 if any(refused.values()) and not n_added else 0


if __name__ == "__main__":
    sys.exit(main())
