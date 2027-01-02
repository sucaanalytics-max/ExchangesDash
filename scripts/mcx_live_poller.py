"""
MCX Live Poller — GitHub Actions script

Two files, each left untouched when its source gives nothing new:

- mcx_live.json: MCX Ltd's own share price (MCX.NS) via yfinance fast_info, an
  intraday quote (~15 min delayed), in the equity session only.
- mcx_live_hourly.json: the session's revenue and contracts so far and the
  projected full day, for the dashboard's live bar. MCX is read by the relay of
  the mcx-vercel project (a Mac; MCX blocks cloud addresses), which saves a
  reading about every 15 min to `mcx_snapshots` in the "OctoTusk + MCX" Supabase
  project until MCX closes (23:30 IST, 23:55 while the US is on standard time).
  This copies the latest session's readings; the projection is the relay's own.

In `mcx_snapshots` fut_rev_cr / opt_rev_cr are the PROJECTED full-day revenue;
booked so far is the traded volume at the same rate, i.e. that revenue × traded ÷
projected volume (no fee rate is copied here). Contracts are projected the same
way: each side's contracts × its projected ÷ traded volume.

Run: python scripts/mcx_live_poller.py            (writes; no-op outside the sessions)
     python scripts/mcx_live_poller.py --check    (prints what the relay's rows hold)
"""

import json
import os
import sys
import urllib.error
from datetime import date, datetime, timezone, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).parent))
import mcx_pipeline
from live_common import in_market_session
from trading_calendar import HOLIDAYS

IST = timezone(timedelta(hours=5, minutes=30))

SCRIPT_DIR  = Path(__file__).parent
REPO_ROOT   = SCRIPT_DIR.parent
OUTPUT_FILE = REPO_ROOT / "dashboard" / "data" / "mcx_live.json"
HOURLY_FILE = REPO_ROOT / "dashboard" / "data" / "mcx_live_hourly.json"

MCX_START_MIN = 8 * 60 + 55          # the relay starts at 08:55 IST
MCX_LAST_POLL_MIN = 24 * 60 + 10     # its closing reading lands by 23:57: the last poll is after midnight

SNAPSHOT_FIELDS = ("trading_date,elapsed_min,captured_at,session_closed,day_type,uncertainty_pct,"
                   "fut_notl_cr,opt_prem_cr,proj_fut_cr,proj_opt_cr,fut_rev_cr,opt_rev_cr")
CONTRACT_FIELDS = "fut_contracts,opt_contracts"   # saved by the relay from Jan 2027


def fetch_stock_price(ticker="MCX.NS"):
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
# The session's revenue and contracts, from the relay's readings
# ---------------------------------------------------------------------------

def in_mcx_session(now_ist: datetime) -> bool:
    """True Mon–Fri from MCX_START_MIN to MCX_LAST_POLL_MIN, which is ten minutes into
    the next calendar day."""
    t = now_ist - timedelta(minutes=MCX_LAST_POLL_MIN - 24 * 60)
    mins = t.hour * 60 + t.minute + MCX_LAST_POLL_MIN - 24 * 60
    return t.weekday() <= 4 and mins >= MCX_START_MIN


def close_minutes(d: date) -> int:
    """MCX's close on `d` in minutes since 00:00 IST: 23:55 while the US is on standard
    time, else 23:30 (as mcx-vercel's lib/calendar.py session_end)."""
    noon = datetime(d.year, d.month, d.day, 12, tzinfo=ZoneInfo("America/New_York"))
    return 23 * 60 + (30 if noon.dst() else 55)


def fetch_snapshots():
    """The latest session's readings, newest first. Asks again without the contract
    columns while the table does not have them (PostgREST answers 400)."""
    query = "mcx_snapshots?select={}&order=trading_date.desc,elapsed_min.desc"
    try:
        rows = mcx_pipeline._sb_get(query.format(f"{SNAPSHOT_FIELDS},{CONTRACT_FIELDS}"), page_size=100, max_rows=100)
    except urllib.error.HTTPError as e:
        if e.code != 400:
            raise
        rows = mcx_pipeline._sb_get(query.format(SNAPSHOT_FIELDS), page_size=100, max_rows=100)
    return [r for r in rows if r["trading_date"] == rows[0]["trading_date"]]


def sample(row):
    """One reading as a live-hourly sample (₹ Cr; contracts as counts), or None when it
    has no volume yet."""
    def num(k):
        return float(row[k]) if row.get(k) is not None else None
    sides = {}
    for side, vol, proj in (("fut", "fut_notl_cr", "proj_fut_cr"), ("opt", "opt_prem_cr", "proj_opt_cr")):
        v, p = num(vol) or 0.0, num(proj) or 0.0
        sides[side] = {"share": v / p if p > 0 else None, "rev": num(f"{side}_rev_cr") or 0.0,
                       "n": num(f"{side}_contracts")}
    if not any(s["share"] for s in sides.values()):
        return None
    booked = {k: s["rev"] * (s["share"] or 0) for k, s in sides.items()}
    counts = [s["n"] for s in sides.values()]
    has_counts = None not in counts and sum(counts) > 0
    ist = datetime.fromisoformat(row["captured_at"].replace("Z", "+00:00")).astimezone(IST)
    out = {
        "captured_ist": ist.strftime("%Y-%m-%dT%H:%M:%S"),
        "elapsed_minutes": int(row["elapsed_min"]),          # from 09:00
        "total_revenue": round(sum(booked.values()), 4),
        "options_revenue": round(booked["opt"], 4),
        "futures_revenue": round(booked["fut"], 4),
        "cash_revenue": None,
        "predicted_eod": round(sides["fut"]["rev"] + sides["opt"]["rev"], 4),
        "pred_method": "mcx_relay",
        "uncertainty_pct": num("uncertainty_pct"),
        "fo_contracts": int(sum(counts)) if has_counts else None,
        "opt_contracts": int(sides["opt"]["n"]) if has_counts else None,
        "fut_contracts": int(sides["fut"]["n"]) if has_counts else None,
        "predicted_contracts": None,
    }
    if has_counts:
        out["predicted_contracts"] = int(sum(s["n"] / s["share"] for s in sides.values() if s["share"]))
    return out


def session_payload(rows):
    """mcx_live_hourly.json from one session's readings (any order), or None."""
    if not rows:
        return None
    rows = sorted(rows, key=lambda r: r["elapsed_min"])
    d = date.fromisoformat(rows[-1]["trading_date"])
    # An equity holiday MCX does not share has its evening session only, from 17:00
    opens = 480 if d.isoformat() in HOLIDAYS["nse"] - HOLIDAYS["mcx"] else 0
    read = [s for s in map(sample, rows) if s]
    samples = []
    for i, s in enumerate(read):
        # Just after the open MCX can still return the previous session's totals: a
        # projection above 30 Cr in the first 20 minutes (mcx-vercel's api/refresh.py),
        # or more booked in the first 30 than at the next reading
        m = s["elapsed_minutes"] - opens
        nxt = read[i + 1]["total_revenue"] if i + 1 < len(read) else None
        if (m <= 20 and s["predicted_eod"] > 30) or (m <= 30 and nxt is not None and s["total_revenue"] > nxt * 1.01):
            continue
        # What has traded cannot fall: one lower reading is a partial answer, but when the
        # next one is lower too, the earlier higher reading was the wrong one
        while samples and nxt is not None and max(s["total_revenue"], nxt) < samples[-1]["total_revenue"] * 0.99:
            samples.pop()
        if samples and s["total_revenue"] < samples[-1]["total_revenue"] * 0.99:
            continue
        samples.append(s)
    if not samples:
        return None
    close = close_minutes(d)
    return {
        "date": d.isoformat(), "weekday": d.weekday(), "weekday_name": d.strftime("%A"),
        "day_type": rows[-1].get("day_type"),
        "close_ist": f"{close // 60:02d}:{close % 60:02d}",
        "session_closed": bool(rows[-1].get("session_closed")),
        "samples": samples,
    }


def update_session(path=None):
    """Writes the latest session's file when it has changed; True when it did."""
    path = path or HOURLY_FILE
    payload = session_payload(fetch_snapshots())
    if not payload:
        print("  No usable relay reading — keeping the previous file")
        return False
    last = payload["samples"][-1]
    print(f"  MCX {payload['date']} {last['captured_ist'][11:16]} IST: booked {last['total_revenue']} Cr, "
          f"projected {last['predicted_eod']} Cr, contracts {last['fo_contracts']}")
    text = json.dumps(payload, indent=2)
    if path.exists() and path.read_text() == text:
        print("  Unchanged since the last poll")
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    print(f"Wrote {path} ({path.stat().st_size} bytes)")
    return True


def check():
    """Read-only: what the relay's rows hold and what this makes of them."""
    rows = fetch_snapshots()
    print(f"{len(rows)} readings for {rows[0]['trading_date']}; fields: {', '.join(rows[0])}")
    payload = session_payload(rows)
    if not payload:
        sys.exit("No usable reading")
    print(json.dumps({**payload, "samples": len(payload["samples"])}))
    for s in payload["samples"][:2] + payload["samples"][-2:]:
        print(json.dumps(s))


def main():
    now_utc = datetime.now(timezone.utc)
    now_ist = now_utc.astimezone(IST)
    ts_iso  = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"[{ts_iso}] MCX live poller starting…")
    force = os.environ.get("FORCE_POLL") == "1"

    if not (force or in_mcx_session(now_ist) or in_market_session(now_ist)):
        print("Outside market session — nothing to do")
        return

    if not mcx_pipeline.MCX_SUPABASE_KEY:
        print("  MCX_SUPABASE_KEY not set — no live revenue")
    else:
        try:
            update_session()
        except Exception as e:   # the share price below is separate: a failed read keeps the last file
            print(f"::warning::MCX live revenue not read: {e}")

    # MCX Ltd's shares trade on the NSE equity session
    if force or in_market_session(now_ist):
        update_stock_price(ts_iso)


def update_stock_price(ts_iso):
    stock_price = fetch_stock_price("MCX.NS")
    if not stock_price:
        # Leave the previous file untouched: no commit, and its updated_at
        # keeps telling the dashboard how old the last good quote is.
        print("  No quote — keeping previous mcx_live.json")
        return
    print(f"  MCX.NS {stock_price['last_price']}  ({stock_price['pct_change']}%)")

    payload = {
        "updated_at":  ts_iso,
        "stock_price": stock_price,
    }
    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_FILE.write_text(json.dumps(payload, indent=2, default=str))
    size = OUTPUT_FILE.stat().st_size
    print(f"Wrote {OUTPUT_FILE} ({size} bytes)")


if __name__ == "__main__":
    check() if "--check" in sys.argv else main()
