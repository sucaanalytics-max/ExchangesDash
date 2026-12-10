"""Results calendar for the dashboard's Results Signals tab (dashboard/js/24-signals.js).

For each name the tab reads (Angel One, MCX, MOSL, BSE, Groww, CDSL) it records:
  - the next results date: the board meeting the company has announced, or, until it does, last
    year's date for the same quarter moved forward 52 weeks to the same weekday (provisional);
  - the Signal Book's trade dates for it: buy at the close ENTRY_SESSIONS_BEFORE sessions before
    the results day (the first trading day on or after the results date), so the position holds
    the 10 sessions before it, and sell at the close of the session after;
  - for the latest results, the filing's time stamp and whether it came before the open, during
    trading hours, after the close or on a non-trading day, with the session that first trades on
    it (the Signal Book scores results reactions from the filing time since 26 Nov 2026).

Sources: NSE's board-meeting notices (api/corporate-board-meetings) and announcements
(api/corporate-announcements) for the NSE-listed names, and BSE's announcements for MCX (scrip
534091), which NSE's feeds do not carry. NSE lists only a company's last 20 board-meeting
records, so each run keeps every results meeting it has seen in the file's `history`;
SEED_RESULTS starts it with the four quarters before the first run. Trading days are weekdays
less trading_calendar.EQUITY_HOLIDAYS; after HOLIDAYS_KNOWN_TO every weekday is assumed to
trade (the file says so in `holidays_known_to`).

The file is rewritten only when something in it changes (not for generated_at alone); a name
whose sources fail keeps what the previous file had, and the failure is listed in `errors`.

    python scripts/results_calendar.py [--out dashboard/data/results_calendar.json]
                                       [--today YYYY-MM-DD] [--offline]
"""
import argparse
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from trading_calendar import EQUITY_HOLIDAYS, HOLIDAYS_KNOWN_TO  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "dashboard" / "data" / "results_calendar.json"
IST = timezone(timedelta(hours=5, minutes=30))

# id (the tab's SIG_NAMES key), name, exchange whose feeds are read, symbol or BSE scrip code
NAMES = [
    {"id": "angelone", "name": "Angel One", "feed": "nse", "symbol": "ANGELONE"},
    {"id": "mcx", "name": "MCX", "feed": "bse", "symbol": "534091"},
    {"id": "mosl", "name": "Motilal Oswal (MOSL)", "feed": "nse", "symbol": "MOTILALOFS"},
    {"id": "bse", "name": "BSE", "feed": "nse", "symbol": "BSE"},
    {"id": "groww", "name": "Groww", "feed": "nse", "symbol": "GROWW"},
    {"id": "cdsl", "name": "CDSL", "feed": "nse", "symbol": "CDSL"},
]

# Results board-meeting dates of Q3 FY 2026 – Q2 FY 2027 (the Signal Book's results register,
# checked against the exchanges' filings on 26 Nov 2026), so the first run can date Q3 FY 2027
# provisionally before NSE's 20-row list has dropped them.
SEED_RESULTS = {
    "angelone": ["2026-01-15", "2026-04-16", "2026-07-15", "2026-10-15"],
    "mcx": ["2026-01-23", "2026-05-08", "2026-08-04", "2026-11-03"],
    "mosl": ["2026-01-27", "2026-04-29", "2026-07-23", "2026-10-29"],
    "bse": ["2026-02-09", "2026-05-07", "2026-08-04", "2026-11-04"],
    "groww": ["2026-01-14", "2026-04-20", "2026-07-15", "2026-10-14"],
    "cdsl": ["2026-01-31", "2026-05-02", "2026-08-01", "2026-10-31"],
}

ENTRY_SESSIONS_BEFORE = 11   # buy at this session's close: the position then holds the 10 before the results day
EXIT_SESSIONS_AFTER = 1      # sell at the close of the session after the results day
OPEN_MIN, CLOSE_MIN = 9 * 60 + 15, 15 * 60 + 30
FILING_LOOKBACK_DAYS = 400   # look up filing times for results this recent
FILING_SETTLED_DAYS = 5      # a filing not found this long after the results date is not asked for again
HIST_KEYS = ("date", "announced_on", "source", "filed_at", "filing_checked")
MAX_FILING_LOOKUPS = 30      # announcement queries a run may make for filing times

RESULTS_TEXT = re.compile(r"financial result", re.I)
FILING_GOOD = re.compile(r"financial result|outcome of (the )?board meeting|board meeting outcome|"
                         r"results? for the (quarter|period)|unaudited|audited", re.I)
FILING_BAD = re.compile(r"intimation|newspaper|presentation|press release|transcript|analyst|investor meet|"
                        r"recording|audio|clarification|record date|dividend|book closure", re.I)
BSE_SCHEDULED = re.compile(r"scheduled on (\d{2})/(\d{2})/(\d{4})")


# ── Quarters and trading days ────────────────────────────────────────────────

def quarter_of(d):
    """The Indian FY quarter a date falls in: 2026-11-04 → 'Q3 FY 2027'."""
    q = (d.month - 4) % 12 // 3 + 1
    return f"Q{q} FY {d.year + 1 if d.month >= 4 else d.year}"


def quarter_end(label):
    q, fy = int(label[1]), int(label[-4:])
    return {1: date(fy - 1, 6, 30), 2: date(fy - 1, 9, 30), 3: date(fy - 1, 12, 31), 4: date(fy, 3, 31)}[q]


def next_quarter(label):
    q, fy = int(label[1]), int(label[-4:])
    return f"Q1 FY {fy + 1}" if q == 4 else f"Q{q + 1} FY {fy}"


def prev_quarter(label):
    q, fy = int(label[1]), int(label[-4:])
    return f"Q4 FY {fy - 1}" if q == 1 else f"Q{q - 1} FY {fy}"


def reported_quarter(results_date):
    """The quarter whose results come out on `results_date`: the one before the quarter it falls in."""
    return prev_quarter(quarter_of(results_date))


def is_trading_day(d):
    return d.weekday() < 5 and d.isoformat() not in EQUITY_HOLIDAYS


def results_session(d):
    """The first trading day on or after d."""
    while not is_trading_day(d):
        d += timedelta(days=1)
    return d


def shift_sessions(d, n):
    """The trading day n sessions after (n > 0) or before (n < 0) trading day d."""
    step = 1 if n > 0 else -1
    for _ in range(abs(n)):
        d += timedelta(days=step)
        while not is_trading_day(d):
            d += timedelta(days=step)
    return d


def trade_dates(results_date):
    d0 = results_session(results_date)
    return {"results_session": d0.isoformat(),
            "entry_close": shift_sessions(d0, -ENTRY_SESSIONS_BEFORE).isoformat(),
            "exit_close": shift_sessions(d0, EXIT_SESSIONS_AFTER).isoformat()}


def filing_timing(filed_at):
    """('after close' | 'during hours' | 'before open' | 'non-trading day', the session that first trades on it)."""
    t = datetime.fromisoformat(filed_at)
    d, mins = t.date(), t.hour * 60 + t.minute
    if not is_trading_day(d):
        return "non-trading day", results_session(d).isoformat()
    if mins < OPEN_MIN:
        return "before open", d.isoformat()
    if mins < CLOSE_MIN:
        return "during hours", d.isoformat()
    return "after close", shift_sessions(d, 1).isoformat()


# ── Parsing the feeds ────────────────────────────────────────────────────────

def _nse_dt(s):
    """'06-Oct-2026 16:16:53' or '15-Oct-2026' → datetime, else None."""
    for fmt in ("%d-%b-%Y %H:%M:%S", "%d-%b-%Y"):
        try:
            return datetime.strptime((s or "").strip(), fmt)
        except ValueError:
            pass
    return None


def parse_nse_meetings(rows):
    """Results board meetings from NSE's board-meeting records: {date iso: announced_on iso}.
    A record counts when its purpose or description mentions financial results; a meeting
    announced in several records takes the earliest time stamp."""
    out = {}
    for r in rows or []:
        when = _nse_dt(r.get("bm_date"))
        if not when or not RESULTS_TEXT.search(f"{r.get('bm_purpose') or ''} {r.get('bm_desc') or ''}"):
            continue
        ts = _nse_dt(r.get("bm_timestamp"))
        k = when.date().isoformat()
        ann = ts.date().isoformat() if ts else None
        if k not in out or (ann and (out[k] is None or ann < out[k])):
            out[k] = ann
    return out


def parse_bse_meetings(rows):
    """Results board meetings from BSE announcements (MCX): the intimations' 'scheduled on DD/MM/YYYY'."""
    out = {}
    for r in rows or []:
        text = f"{r.get('NEWSSUB') or ''} {r.get('HEADLINE') or ''}"
        m = BSE_SCHEDULED.search(text)
        if not m or "intimation" not in text.lower() or not RESULTS_TEXT.search(text):
            continue
        k = f"{m.group(3)}-{m.group(2)}-{m.group(1)}"
        ann = (r.get("DissemDT") or r.get("NEWS_DT") or "")[:10] or None
        if k not in out or (ann and (out[k] is None or ann < out[k])):
            out[k] = ann
    return out


def filing_from_nse(items, results_date):
    """The earliest results filing within a day before to two days after the results date, as
    'YYYY-MM-DD HH:MM:SS' IST (dissemination time, else submission time)."""
    lo, hi = results_date - timedelta(days=1), results_date + timedelta(days=3)
    best = None
    for x in items or []:
        if not FILING_GOOD.search(f"{x.get('desc') or ''} | {x.get('attchmntText') or ''}") or FILING_BAD.search(x.get("desc") or ""):
            continue
        ts = x.get("exchdisstime") if x.get("exchdisstime") not in (None, "", "-") else x.get("an_dt")
        t = _nse_dt(ts)
        if t and lo <= t.date() < hi and (best is None or t < best):
            best = t
    return best.isoformat(sep=" ") if best else None


def filing_from_bse(items, results_date):
    lo, hi = results_date - timedelta(days=1), results_date + timedelta(days=3)
    best = None
    for x in items or []:
        text = f"{x.get('HEADLINE') or ''} {x.get('NEWSSUB') or ''} {x.get('CATEGORYNAME') or ''}"
        if not FILING_GOOD.search(text) or FILING_BAD.search(text):
            continue
        try:
            t = datetime.fromisoformat((x.get("DissemDT") or x.get("NEWS_DT") or "")[:19])
        except ValueError:
            continue
        if lo <= t.date() < hi and (best is None or t < best):
            best = t
    return best.isoformat(sep=" ") if best else None


# ── One name's record ────────────────────────────────────────────────────────

def merge_history(previous, seed, fresh, today, fresh_ok):
    """Every results meeting known for a name: {date: {date, quarter, announced_on, source, filed_at}}.
    previous: the last file's history list; seed: SEED_RESULTS dates; fresh: this run's
    {date: announced_on} from the exchange. When this run read the exchange, a future meeting it no
    longer lists was moved or withdrawn and is dropped."""
    h = {}
    for d in seed:
        h[d] = {"date": d, "announced_on": None, "source": "seed", "filed_at": None}
    for e in previous or []:
        h[e["date"]] = {**h.get(e["date"], {}), **{k: e.get(k) for k in HIST_KEYS}}
    if fresh_ok:
        for d in [d for d, e in h.items() if d > today.isoformat() and e.get("source") != "seed" and d not in fresh]:
            del h[d]
    for d, ann in (fresh or {}).items():
        e = h.get(d, {"date": d, "filed_at": None})
        h[d] = {**e, "announced_on": ann or e.get("announced_on"), "source": "exchange"}
    for d, e in h.items():
        e["quarter"] = reported_quarter(date.fromisoformat(d))
    return h


def build_record(spec, history, today):
    """The tab's record for one name from its known results meetings."""
    days = sorted(history.values(), key=lambda e: e["date"])
    t = today.isoformat()
    past = [e for e in days if e["date"] <= t]
    future = [e for e in days if e["date"] > t]
    last = None
    if past:
        e = past[-1]
        last = {"quarter": e["quarter"], "date": e["date"], "filed_at": e.get("filed_at"),
                **trade_dates(date.fromisoformat(e["date"]))}
        if e.get("filed_at"):
            last["timing"], last["reaction_session"] = filing_timing(e["filed_at"])
    nxt = None
    if future:
        # one meeting per quarter: a rescheduled meeting keeps the most recently announced date
        by_q = {}
        for e in future:
            cur = by_q.get(e["quarter"])
            if cur is None or (e.get("announced_on") or "") >= (cur.get("announced_on") or ""):
                by_q[e["quarter"]] = e
        e = min(by_q.values(), key=lambda x: x["date"])
        nxt = {"quarter": e["quarter"], "date": e["date"], "status": "announced", "announced_on": e.get("announced_on")}
    else:
        q = next_quarter(last["quarter"]) if last else reported_quarter(today)
        prior = [e for e in days if e["quarter"] == f"Q{q[1]} FY {int(q[-4:]) - 1}"]
        if prior:
            d = date.fromisoformat(prior[-1]["date"]) + timedelta(weeks=52)
            nxt = {"quarter": q, "date": d.isoformat(), "status": "provisional", "announced_on": None,
                   "basis": f"{prior[-1]['date']} + 52 weeks"}
    if nxt:
        nxt.update(trade_dates(date.fromisoformat(nxt["date"])))
    return {"name": spec["name"], "listing": f"{spec['feed'].upper()}:{spec['symbol']}", "next": nxt, "last": last,
            "history": [{k: e.get(k) for k in ("date", "quarter", *HIST_KEYS[1:])} for e in days]}


def payload(records, errors, today):
    return {"today": today.isoformat(), "holidays_known_to": HOLIDAYS_KNOWN_TO,
            "rule": {"entry_sessions_before": ENTRY_SESSIONS_BEFORE, "exit_sessions_after": EXIT_SESSIONS_AFTER,
                     "note": "Buy at the close entry_sessions_before sessions before the results session (the first "
                             "trading day on or after the results date), so the position holds the 10 sessions before "
                             "it; sell at the close of the session after."},
            "sources": "NSE corporate board meetings and announcements; BSE announcements for MCX (scrip 534091)",
            "names": records, "errors": errors}


def write_if_changed(path, body):
    """Write body (+ generated_at) when it differs from the file's; returns True when written."""
    path = Path(path)
    if path.exists():
        try:
            old = json.loads(path.read_text())
            old.pop("generated_at", None)
            if old == json.loads(json.dumps(body)):
                return False
        except (ValueError, OSError):
            pass
    out = {"generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), **body}
    path.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    return True


# ── Network ──────────────────────────────────────────────────────────────────

class Feeds:
    NSE_HOME = "https://www.nseindia.com/"

    def __init__(self):
        from curl_cffi import requests
        self.s = requests.Session(impersonate="chrome")
        self.warm()

    def warm(self):
        try:
            self.s.get(self.NSE_HOME, timeout=30)
        except Exception:
            pass

    def _get(self, url, referer, tries=3):
        last = None
        for k in range(tries):
            try:
                headers = {"Referer": referer}
                if "bseindia" in url:
                    headers["Origin"] = "https://www.bseindia.com"
                r = self.s.get(url, timeout=40, headers=headers)
                if r.status_code == 200:
                    return r.json()
                last = f"HTTP {r.status_code}"
            except Exception as e:  # network, JSON
                last = str(e)[:120]
            time.sleep(3 + 3 * k)
            if "nseindia" in url:
                self.warm()
        raise RuntimeError(f"{url.split('?')[0]}: {last}")

    def nse_meetings(self, symbol):
        d = self._get(f"https://www.nseindia.com/api/corporate-board-meetings?index=equities&symbol={symbol}",
                      "https://www.nseindia.com/companies-listing/corporate-filings-board-meetings")
        return d.get("data", d) if isinstance(d, dict) else d

    def nse_announcements(self, symbol, lo, hi):
        d = self._get(f"https://www.nseindia.com/api/corporate-announcements?index=equities&from_date={lo:%d-%m-%Y}"
                      f"&to_date={hi:%d-%m-%Y}&symbol={symbol}",
                      "https://www.nseindia.com/companies-listing/corporate-filings-announcements")
        return d.get("data", d) if isinstance(d, dict) else d

    def bse_announcements(self, code, lo, hi):
        """BSE serves at most a year per query and 50 items per page."""
        items, page = [], 1
        while True:
            d = self._get(f"https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno={page}&strCat=-1"
                          f"&strPrevDate={lo:%Y%m%d}&strScrip={code}&strSearch=P&strToDate={hi:%Y%m%d}&strType=C&subcategory=-1",
                          "https://www.bseindia.com/")
            rows = d.get("Table") or []
            items += rows
            total = ((d.get("Table1") or [{}])[0] or {}).get("ROWCNT") or 0
            if not rows or len(items) >= total or page >= 10:
                return items
            page += 1
            time.sleep(1.0)


def run(today, out_path, offline=False):
    prev = {}
    if Path(out_path).exists():
        try:
            prev = json.loads(Path(out_path).read_text()).get("names", {})
        except ValueError:
            prev = {}
    feeds = None if offline else Feeds()
    records, errors, lookups = {}, [], 0
    for spec in NAMES:
        i, fresh, ok = spec["id"], {}, False
        if feeds:
            try:
                if spec["feed"] == "nse":
                    fresh = parse_nse_meetings(feeds.nse_meetings(spec["symbol"]))
                else:
                    fresh = parse_bse_meetings(feeds.bse_announcements(spec["symbol"], today - timedelta(days=330), today))
                ok = True
            except Exception as e:
                errors.append(f"{spec['name']}: board meetings: {e}")
            time.sleep(1.0)
        hist = merge_history((prev.get(i) or {}).get("history"), SEED_RESULTS.get(i, []), fresh, today, ok)
        # filing times for recent results that have none yet
        for e in sorted(hist.values(), key=lambda x: x["date"], reverse=True):
            d = date.fromisoformat(e["date"])
            settled = e.get("filing_checked") and (date.fromisoformat(e["filing_checked"]) - d).days >= FILING_SETTLED_DAYS
            if (not feeds or e.get("filed_at") or settled or d > today or (today - d).days > FILING_LOOKBACK_DAYS
                    or lookups >= MAX_FILING_LOOKUPS):
                continue
            lookups += 1
            try:
                if spec["feed"] == "nse":
                    e["filed_at"] = filing_from_nse(feeds.nse_announcements(spec["symbol"], d - timedelta(days=1), d + timedelta(days=2)), d)
                else:
                    e["filed_at"] = filing_from_bse(feeds.bse_announcements(spec["symbol"], d - timedelta(days=1), d + timedelta(days=2)), d)
                if not e["filed_at"]:
                    e["filing_checked"] = today.isoformat()
            except Exception as ex:
                errors.append(f"{spec['name']}: filing for {e['date']}: {ex}")
            time.sleep(1.0)
        records[i] = build_record(spec, hist, today)
    body = payload(records, errors, today)
    changed = write_if_changed(out_path, body)
    return body, changed


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", default=str(OUT))
    ap.add_argument("--today", help="YYYY-MM-DD (default: today in IST)")
    ap.add_argument("--offline", action="store_true", help="no network: rebuild from the file's history and the seed")
    a = ap.parse_args(argv)
    today = date.fromisoformat(a.today) if a.today else datetime.now(IST).date()
    body, changed = run(today, a.out, a.offline)
    announced = sum(1 for r in body["names"].values() if r["next"] and r["next"]["status"] == "announced")
    entries = sorted((r["next"]["entry_close"], r["name"]) for r in body["names"].values()
                     if r["next"] and r["next"]["entry_close"] >= today.isoformat())
    for r in body["names"].values():
        n, l = r["next"], r["last"]
        print(f"{r['name']:22s} next {n['quarter'] + ' ' + n['date'] + ' (' + n['status'] + '), enter ' + n['entry_close'] if n else '—':58s}"
              f" last {l['date'] + ' filed ' + str(l.get('filed_at')) + ' ' + str(l.get('timing') or '') if l else '—'}")
    for e in body["errors"]:
        print(f"::warning::{e}")
    print(f"{'Wrote' if changed else 'Unchanged:'} {a.out}")
    gh = os.environ.get("GITHUB_OUTPUT")
    if gh:
        with open(gh, "a") as f:
            f.write(f"changed={int(changed)}\nannounced={announced}\nnext_entry={entries[0][0] + ' ' + entries[0][1] if entries else 'none'}\n"
                    f"errors={len(body['errors'])}\n")
    return 1 if len(body["errors"]) >= len(NAMES) else 0


if __name__ == "__main__":
    sys.exit(main())
