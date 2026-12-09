"""Futures against cash for the group's F&O names, each evening from NSE's end-of-day files.

The Capital Markets Signal Book (section 12, Dec 2026) found two carry trades worth running on the
listed exchanges, depositories, RTAs, AMCs and brokers that have stock futures, and a calendar spread
worth watching. This script reads NSE's own files for every trading day, computes each name's basis
against its cash close and the Nifty's, and flags the three rules for the Futures vs Cash tab.

Sources (nsearchives.nseindia.com, plain GET; www.nseindia.com's API through a curl_cffi session):
  F&O bhavcopy, UDiFF  content/fo/BhavCopy_NSE_FO_0_0_0_YYYYMMDD_F_0000.csv.zip
                       FinInstrmTp STF = stock future, IDF = index future (NIFTY; UndrlygPric = the index)
  Cash bhavcopy, UDiFF content/cm/BhavCopy_NSE_CM_0_0_0_YYYYMMDD_F_0000.csv.zip (EQ series close; the
                       F&O file's UndrlygPric differs from it by up to 0.6 %, so it is not used for stocks)
  F&O ban list         archives/fo/sec_ban/fo_secban_DDMMYYYY.csv, named for the day it applies to and
                       posted the evening before
  Dividends            api/corporates-corporateActions (ex-dates and amounts from the subject line)

For each name and session, with S the cash close, F1 / F2 the near and next futures' closes (the
nearest expiries after the trade date), tau the calendar days to each expiry and d1 the dividends going
ex after the trade date up to the near expiry:

  carry     = (F1 + d1) / S - 1                   locked return to the near expiry, gross
  ann       = carry x 365 / tau1                  annualised basis
  nifty_ann = (F / index - 1) x 365 / tau         the Nifty's near future, the same way
  excess    = ann - nifty_ann
  rev_gain  = -carry + nifty_ann x tau1 / 365 - 0.3 %
              a holder's gain from selling the shares and buying the future (the sale proceeds earn
              the Nifty's carry to expiry; 0.3 % round-trip costs)
  fwd12     = (F2 / F1 - 1) x 365 / (tau2 - tau1)  the carry the next month adds
  term      = fwd12 - ann

Rules (the Signal Book's backtests; thresholds are fixed, not tuned here):
  swap      rev_gain > 0.5 %, i.e. the future is more than 0.8 % below its fair value (the cash price
            plus interest to expiry at the Nifty's rate); at least 5 days to expiry
  carry     excess >= 3 points a year, 20 to 40 days to expiry (the start of a monthly series)
  calendar  term <= -4 points (the next month's carry 4 points below the near month's), at least 20
            days to expiry: short the near month, buy the next (watch only)
A rule that holds is `blocked` instead of a signal when the stock is in the day's or the next
session's ban list (no new futures positions), or a dividend goes ex before the near expiry (before
the next expiry, for the calendar): NSE adjusts futures for large dividends and the backtests left
such series out.

Tracker: each signal (name, rule, monthly series; blocked days left out) is valued as a trade held
to the near expiry, entered at the close of its first signal session and, a day late, at the next
session's close (the backtests quote both). With S0 / F0 the entry closes, S / F the latest (on the
expiry day the future settles at the cash close, so F = S), r the Nifty's basis a year at entry, t the
calendar days held and D the dividends going ex meanwhile, as a fraction of the entry cash price:
  swap      (S0 - S - D + F - F0) / S0 + r x t / 365 - 0.3 %     at expiry: the entry's rev_gain
  carry     (S - S0 + D - (F - F0)) / S0, gross, with the Nifty's r x t / 365 beside it
            at expiry: the entry's carry
  calendar  ((F0 - F) + (F2 - F2_0)) / F0 - 0.15 % (short the near future, long the next; not locked
            until the near expiry, when F2 is the next future's close that day)
`result` (closed trades) is the swap's and calendar's gain and the carry's gain less the Nifty's;
`record` sums the closed ones per rule and entry, all stored and from LIVE_FROM (after the backtest);
`trades` lists the open ones and those signalled in the last SIGNAL_SESSIONS.

Output: dashboard/data/futures_basis.json (the Futures vs Cash tab under the All view). `days` keeps
the inputs of every stored session ({fields, rows}, the last HISTORY_SESSIONS sessions) and `bans`
each session's ban list for the group, so every derived figure is rebuilt from them on each run;
`names` is the latest session, `series` the history for charts, `signals` the rules' first sessions
per name, series and rule over the last SIGNAL_SESSIONS, `tracker` every stored signal as a trade. Trading days are weekdays less
trading_calendar's EQUITY_HOLIDAYS (every weekday after HOLIDAYS_KNOWN_TO). A day NSE has not posted
within PENDING_DAYS goes under `unavailable` and is asked again only with --retry. The file is
rewritten only when something but generated_at changed.

    python scripts/futures_basis.py [--max-days N] [--budget-s S] [--retry] [--dry-run]

In GitHub Actions it writes new_days to $GITHUB_OUTPUT and the day's signals to the job summary.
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
from trading_calendar import EQUITY_HOLIDAYS, HOLIDAYS_KNOWN_TO  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "dashboard" / "data" / "futures_basis.json"
ARCHIVES = "https://nsearchives.nseindia.com/"
FO_URL = ARCHIVES + "content/fo/BhavCopy_NSE_FO_0_0_0_{ymd}_F_0000.csv.zip"
CM_URL = ARCHIVES + "content/cm/BhavCopy_NSE_CM_0_0_0_{ymd}_F_0000.csv.zip"
BAN_URL = ARCHIVES + "archives/fo/sec_ban/fo_secban_{dmy}.csv"
NSE_HOME = "https://www.nseindia.com/"
CA_URL = NSE_HOME + "api/corporates-corporateActions?index=equities&from_date={lo}&to_date={hi}"
CA_REFERER = NSE_HOME + "companies-listing/corporate-filings-actions"

# The group's listed names (NSE symbols) and how the tab labels them. A name is read whenever NSE's
# F&O file has its stock futures; the rest are listed as not in F&O.
GROUP = (
    ("BSE", "BSE"), ("MCX", "MCX"), ("CDSL", "CDSL"), ("ANGELONE", "Angel One"),
    ("HDFCAMC", "HDFC AMC"), ("NAM-INDIA", "Nippon Life AMC"), ("CAMS", "CAMS"), ("KFINTECH", "KFin Tech"),
    ("360ONE", "360 ONE"), ("MOTILALOFS", "Motilal Oswal"), ("ANANDRATHI", "Anand Rathi"),
    ("GROWW", "Groww"), ("ICICIAMC", "ICICI Pru AMC"), ("SBIFUNDS", "SBI Funds"), ("NUVAMA", "Nuvama"),
    ("UTIAMC", "UTI AMC"), ("ABSLAMC", "Aditya Birla Sun Life AMC"), ("NSDL", "NSDL"), ("IEX", "IEX"),
)
SYMBOLS = tuple(s for s, _ in GROUP)
LABELS = dict(GROUP)
INDEX = "NIFTY"

HISTORY_SESSIONS = 250      # sessions kept (about a year)
SIGNAL_SESSIONS = 60        # sessions the signals list covers
MAX_DAYS = 30               # days fetched per run (newest missing first)
BUDGET_S = 8 * 60           # and at most this long, so the 15:30 UTC deploy does not wait
PENDING_DAYS = 4            # a missing file this recent is "not posted yet", older is unavailable
PAUSE_S = 0.3
STOP_STATUSES = (401, 403, 429)

COSTS = 0.003               # a swap's round-trip costs
SWAP_MIN_GAIN = 0.005
SWAP_MIN_TAU = 5
CARRY_MIN_EXCESS = 0.03
CARRY_TAU = (20, 40)
CAL_MAX_TERM = -0.04
CAL_MIN_TAU = 20
CAL_COSTS = 0.0015          # a calendar spread's costs (the Signal Book's backtest)
LIVE_FROM = "2026-12-07"    # the tab's first evening: earlier signals fell in the Signal Book's sample
TRACK_ENTRIES = ("signal", "late")

DAY_FIELDS = ["date", "symbol", "S", "F1", "e1", "F2", "e2", "contracts1", "oi1", "lot"]
IST = timezone(timedelta(hours=5, minutes=30))


class FetchError(Exception):
    def __init__(self, msg, refused=False):
        super().__init__(msg)
        self.refused = refused


def _f(x):
    try:
        return float(str(x).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def _count(x):
    """A count as published; blank (not published) is None, never 0."""
    v = _f(x)
    return None if v is None else int(v)


def _r(x, nd):
    return None if x is None else round(x, nd)


# ---------------------------------------------------------------- calendar

_HOLIDAYS = frozenset(EQUITY_HOLIDAYS)


def is_trading_day(d):
    return d.weekday() < 5 and d.isoformat() not in _HOLIDAYS


def trading_days(end, n):
    """The last n trading days up to and including `end`, oldest first."""
    out, d = [], end
    while len(out) < n:
        if is_trading_day(d):
            out.append(d.isoformat())
        d -= timedelta(days=1)
    return out[::-1]


def next_trading_day(iso):
    d = date.fromisoformat(iso) + timedelta(days=1)
    while not is_trading_day(d):
        d += timedelta(days=1)
    return d.isoformat()


# ---------------------------------------------------------------- parsing

def _csv_rows(zip_bytes):
    z = zipfile.ZipFile(io.BytesIO(zip_bytes))
    name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
    return csv.DictReader(io.TextIOWrapper(z.open(name), encoding="utf-8-sig"))


def parse_fo(zip_bytes, symbols=SYMBOLS):
    """(trade date, {symbol: [(expiry, close, contracts, oi, lot, underlying), …] by expiry}) for the
    symbols' stock futures and the Nifty's index futures."""
    want = set(symbols)
    out, trade_date = {}, None
    for r in _csv_rows(zip_bytes):
        sym, tp = (r.get("TckrSymb") or "").strip(), (r.get("FinInstrmTp") or "").strip()
        if not ((tp == "STF" and sym in want) or (tp == "IDF" and sym == INDEX)):
            continue
        trade_date = trade_date or (r.get("TradDt") or "").strip()
        close = _f(r.get("ClsPric"))
        if not close:
            continue
        out.setdefault(sym, []).append((
            (r.get("XpryDt") or "").strip(), close, _count(r.get("TtlTradgVol")),
            _count(r.get("OpnIntrst")), _count(r.get("NewBrdLotQty")), _f(r.get("UndrlygPric"))))
    for rows in out.values():
        rows.sort()
    return trade_date, out


def parse_cm(zip_bytes, symbols=SYMBOLS):
    """(trade date, {symbol: close}) for the symbols' EQ series."""
    want = set(symbols)
    out, trade_date = {}, None
    for r in _csv_rows(zip_bytes):
        sym = (r.get("TckrSymb") or "").strip()
        if sym not in want or (r.get("SctySrs") or "").strip() != "EQ":
            continue
        trade_date = trade_date or (r.get("TradDt") or "").strip()
        close = _f(r.get("ClsPric"))
        if close:
            out[sym] = close
    return trade_date, out


def parse_ban(text):
    """(the date it applies to, every symbol in ban) from NSE's fo_secban file:
    'Securities in Ban For Trade Date 04-DEC-2026:' then '1,AMBUJACEM' lines."""
    lines = [x.strip() for x in text.replace("\r", "").split("\n") if x.strip()]
    if not lines:
        return None, []
    m = re.search(r"(\d{2})-([A-Za-z]{3})-(\d{4})", lines[0])
    applies = datetime.strptime("-".join(m.groups()), "%d-%b-%Y").date().isoformat() if m else None
    syms = []
    for x in lines[1:]:
        parts = [p.strip() for p in x.split(",")]
        if len(parts) >= 2 and parts[1] and parts[1].upper() != "NIL":
            syms.append(parts[1])
    return applies, syms


AMOUNT = re.compile(r"\bR[se]\.?\s*([\d,]*\.?\d+)", re.I)


def parse_dividends(items, symbols=SYMBOLS):
    """[{symbol, ex_date, amount, subject}] for the symbols' dividends from the corporate-actions
    API (EQ series). amount is ₹ a share summed over the subject's dividends, None if none is given."""
    want = set(symbols)
    out = []
    for x in items or []:
        sym, subj = (x.get("symbol") or "").strip(), (x.get("subject") or "").strip()
        if sym not in want or "divid" not in subj.lower() or (x.get("series") or "EQ") != "EQ":
            continue
        try:
            ex = datetime.strptime((x.get("exDate") or "").strip(), "%d-%b-%Y").date().isoformat()
        except ValueError:
            continue
        # only the parts that name a dividend: a subject can also carry a split's face values
        parts = [x for x in re.split(r"\s*/\s*|\s+and\s+|;", subj, flags=re.I) if "divid" in x.lower()]
        amounts = [_f(a) for x in parts for a in AMOUNT.findall(x)]
        amt = round(sum(a for a in amounts if a), 4) if any(amounts) else None
        out.append({"symbol": sym, "ex_date": ex, "amount": amt, "subject": subj})
    uniq = {(d["symbol"], d["ex_date"], d["subject"]): d for d in out}
    return sorted(uniq.values(), key=lambda d: (d["ex_date"], d["symbol"]))


def day_rows(iso, fo, cm):
    """Stored rows for one session: [date, symbol, S, F1, e1, F2, e2, contracts1, oi1, lot] for each
    name with a cash close and a future expiring after the day, and the Nifty (S = the index)."""
    rows = []
    for sym in (INDEX,) + SYMBOLS:
        futs = [f for f in fo.get(sym, []) if f[0] > iso]
        spot = (futs[0][5] if futs else None) if sym == INDEX else cm.get(sym)
        if not futs or not spot:
            continue
        f1 = futs[0]
        f2 = futs[1] if len(futs) > 1 else None
        rows.append([iso, sym, spot, f1[1], f1[0], f2[1] if f2 else None, f2[0] if f2 else None,
                     f1[2], f1[3], f1[4]])
    return rows


# ---------------------------------------------------------------- metrics and rules

def _days(a, b):
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def dividends_between(divs, sym, lo, hi):
    """(₹ total, events) of the symbol's dividends going ex after lo, up to and including hi."""
    ev = [d for d in divs if d["symbol"] == sym and lo < d["ex_date"] <= hi]
    return sum(d["amount"] or 0 for d in ev), ev


def nifty_ann(row):
    if not row:
        return None
    d = dict(zip(DAY_FIELDS, row))
    return (d["F1"] / d["S"] - 1) * 365 / max(_days(d["date"], d["e1"]), 1)


def metrics(row, n_ann, divs, ban_today, ban_next):
    """The derived figures and rules for one stored row (see the module docstring)."""
    d = dict(zip(DAY_FIELDS, row))
    iso, sym, S, F1 = d["date"], d["symbol"], d["S"], d["F1"]
    tau1 = _days(iso, d["e1"])
    tau2 = _days(iso, d["e2"]) if d["e2"] else None
    d1, ev1 = dividends_between(divs, sym, iso, d["e1"])
    _, ev12 = dividends_between(divs, sym, d["e1"], d["e2"]) if d["e2"] else (0, [])
    carry = (F1 + d1) / S - 1
    ann = carry * 365 / max(tau1, 1)
    excess = ann - n_ann if n_ann is not None else None
    rev_gain = -carry + n_ann * tau1 / 365 - COSTS if n_ann is not None else None
    fwd12 = (d["F2"] / F1 - 1) * 365 / max(tau2 - tau1, 1) if d["F2"] else None
    term = fwd12 - ann if fwd12 is not None else None
    banned = [x for x, on in (("in the day's ban list", ban_today), ("in the next session's ban list", ban_next)) if on]
    sig = []

    def rule(kind, holds, guards):
        if holds:
            why = [g for g, bad in guards if bad] + banned
            sig.append({"kind": kind, "status": "blocked" if why else "signal", "why": why})

    rule("swap", rev_gain is not None and rev_gain > SWAP_MIN_GAIN,
         [(f"under {SWAP_MIN_TAU} days to expiry", tau1 < SWAP_MIN_TAU), ("dividend before expiry", bool(ev1))])
    rule("carry", excess is not None and excess >= CARRY_MIN_EXCESS,
         [(f"outside {CARRY_TAU[0]}–{CARRY_TAU[1]} days to expiry (a series' start)",
           not CARRY_TAU[0] <= tau1 <= CARRY_TAU[1]), ("dividend before expiry", bool(ev1))])
    rule("calendar", term is not None and term <= CAL_MAX_TERM,
         [(f"under {CAL_MIN_TAU} days to expiry", tau1 < CAL_MIN_TAU),
          ("dividend before the next expiry", bool(ev1 or ev12))])
    return {
        "date": iso, "symbol": sym, "S": S, "F1": F1, "e1": d["e1"], "tau1": tau1,
        "F2": d["F2"], "e2": d["e2"], "tau2": tau2,
        "contracts1": d["contracts1"], "oi1": d["oi1"], "lot": d["lot"],
        "div_before_expiry": round(d1, 4) if ev1 else None,
        "carry": _r(carry, 6), "ann": _r(ann, 5), "nifty_ann": _r(n_ann, 5), "excess": _r(excess, 5),
        "rev_gain": _r(rev_gain, 6), "fwd12": _r(fwd12, 5), "term": _r(term, 5),
        "ban_today": ban_today, "ban_next": ban_next, "signals": sig,
    }


def _ban_flag(bans, iso, sym):
    """True / False from the stored list for that date, None when it is not known."""
    lst = bans.get(iso)
    return None if lst is None else sym in lst


# ---------------------------------------------------------------- tracker

def contract_close(row, expiry):
    """The close of the future expiring on `expiry` in a stored row (the near or the next one), or on
    the expiry day itself the cash close, at which stock futures settle; None when it has neither."""
    d = dict(zip(DAY_FIELDS, row))
    if d["date"] == expiry:
        return d["S"]
    return d["F1"] if d["e1"] == expiry else d["F2"] if d["e2"] and d["e2"] == expiry else None


def position_gain(kind, entry, S, F, F2, days, div):
    """(gain as a fraction of the entry price, the Nifty's carry over the same days or None) from an
    entry to a close: cash S, the position's future F, for the calendar the next future F2; `div` is
    the dividends gone ex since the entry (see the module docstring)."""
    S0, F0 = entry["S"], entry["F"]
    if kind == "calendar":
        return ((F0 - F) + (F2 - entry["F2"])) / F0 - CAL_COSTS, None
    bench = entry["nifty_ann"] * days / 365
    if kind == "swap":
        return (S0 - S - div + F - F0) / S0 + bench - COSTS, None
    return (S - S0 + div - (F - F0)) / S0, bench


def _open(kind, row, n_ann, expiry, expiry2):
    """An entry at a stored row's close, or None when the row lacks a price it needs."""
    F = contract_close(row, expiry)
    F2 = contract_close(row, expiry2) if kind == "calendar" else None
    if F is None or n_ann is None or (kind == "calendar" and F2 is None):
        return None
    return {"date": row[0], "S": row[2], "F": F, "F2": F2, "nifty_ann": _r(n_ann, 5), "days": _days(row[0], expiry)}


def _value(kind, sym, entry, mark, expiry, expiry2, divs):
    """The entry's figures: what it locks at expiry and its gain at the mark row's close."""
    if mark is None:
        return {**entry, "locked": None, "locked_ann": None, "bench_locked": None, "now": None, "bench_now": None}
    S0, days = entry["S"], entry["days"]
    div_all, _ = dividends_between(divs, sym, entry["date"], expiry)
    div_now, _ = dividends_between(divs, sym, entry["date"], mark[0])
    locked, bench_locked = (None, None) if kind == "calendar" else \
        position_gain(kind, entry, S0, S0, None, days, div_all)
    now, bench_now = position_gain(kind, entry, mark[2], contract_close(mark, expiry),
                                   contract_close(mark, expiry2) if kind == "calendar" else None,
                                   _days(entry["date"], mark[0]), div_now)
    return {**entry, "locked": _r(locked, 6), "locked_ann": _r(locked * 365 / max(days, 1), 5) if locked is not None else None,
            "bench_locked": _r(bench_locked, 6), "now": _r(now, 6), "bench_now": _r(bench_now, 6)}


def _stats(results):
    xs = sorted(results)
    n = len(xs)
    med = None if not n else (xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2)
    return {"n": n, "gained": sum(1 for x in xs if x > 0), "median": _r(med, 6), "worst": _r(xs[0], 6) if n else None}


def track(derived, by_date, dates, divs):
    """Every stored signal as a trade (see the module docstring): {live_from, costs, trades, record}."""
    first = {}
    for (iso, sym), m in sorted(derived.items()):
        for s in m["signals"]:
            if s["status"] == "signal":
                first.setdefault((sym, s["kind"], m["e1"]), m)
    latest = dates[-1] if dates else None
    n_anns = {iso: nifty_ann(by_date[iso].get(INDEX)) for iso in dates}
    trades = []
    for (sym, kind, expiry), m in first.items():
        expiry2 = m["e2"] if kind == "calendar" else None
        # the latest stored close with the position's prices, up to the expiry day
        mark = next((by_date[i][sym] for i in reversed(dates)
                     if i <= expiry and sym in by_date[i] and _open(kind, by_date[i][sym], 0, expiry, expiry2)), None)
        status = "open" if latest < expiry else "closed" if mark and mark[0] == expiry else "missing"
        t0, t1 = m["date"], next_trading_day(m["date"])
        entries = {"signal": _open(kind, by_date[t0][sym], n_anns[t0], expiry, expiry2), "late": None}
        if t1 > latest:
            entries["late"] = {"date": t1, "pending": True}
        elif t1 < expiry and sym in by_date.get(t1, {}):
            entries["late"] = _open(kind, by_date[t1][sym], n_anns.get(t1), expiry, expiry2)
        for k, e in entries.items():
            if e and not e.get("pending"):
                v = _value(kind, sym, e, mark, expiry, expiry2, divs)
                v["result"] = None if status != "closed" else (
                    _r(v["now"] - v["bench_now"], 6) if kind == "carry" else v["now"])
                entries[k] = v
        trades.append({"symbol": sym, "label": LABELS[sym], "kind": kind, "signal": t0, "expiry": expiry,
                       "expiry2": expiry2, "live": t0 >= LIVE_FROM, "status": status,
                       "marked": mark[0] if mark else None, "days_left": max(_days(latest, expiry), 0),
                       "entries": entries})
    trades.sort(key=lambda t: (t["signal"], t["symbol"], t["kind"]), reverse=True)

    def record(pick):
        return {kind: {k: _stats([t["entries"][k]["result"] for t in trades
                                  if t["kind"] == kind and pick(t) and t["status"] == "closed"
                                  and t["entries"][k] and t["entries"][k].get("result") is not None])
                       for k in TRACK_ENTRIES} for kind in ("swap", "carry", "calendar")}

    # the record covers every stored signal; the list, the open trades and the last SIGNAL_SESSIONS' signals
    recent = dates[-SIGNAL_SESSIONS:][0] if dates else None
    return {"live_from": LIVE_FROM, "from": dates[0] if dates else None, "trades_from": recent,
            "costs": {"swap": COSTS, "calendar": CAL_COSTS},
            "trades": [t for t in trades if t["status"] == "open" or t["signal"] >= recent],
            "record": {"all": record(lambda t: True), "live": record(lambda t: t["live"])}}


def build(store, divs_state, now, next_day):
    """The published file from the store: latest session, series, signals."""
    rows = store["days"]["rows"]
    bans = store["bans"]
    divs = divs_state.get("events", [])
    dates = sorted({r[0] for r in rows})
    by_date = {}
    for r in rows:
        by_date.setdefault(r[0], {})[r[1]] = r
    derived = {}
    for iso in dates:
        n_ann = nifty_ann(by_date[iso].get(INDEX))
        nxt = next_trading_day(iso)
        for sym, r in by_date[iso].items():
            if sym == INDEX:
                continue
            derived[(iso, sym)] = metrics(r, n_ann, divs, _ban_flag(bans, iso, sym), _ban_flag(bans, nxt, sym))

    latest = dates[-1] if dates else None
    names, missing = [], []
    for sym in SYMBOLS:
        m = derived.get((latest, sym))
        if not m:
            missing.append({"symbol": sym, "label": LABELS[sym]})
            continue
        upcoming = [d for d in divs if d["symbol"] == sym and d["ex_date"] > latest]
        names.append({**m, "label": LABELS[sym], "next_dividend": upcoming[0] if upcoming else None})

    n_row = by_date.get(latest, {}).get(INDEX) if latest else None
    nifty = None
    if n_row:
        d = dict(zip(DAY_FIELDS, n_row))
        nifty = {"index": d["S"], "future": d["F1"], "expiry": d["e1"], "tau": _days(latest, d["e1"]),
                 "ann": _r(nifty_ann(n_row), 5)}

    in_fo = [s for s in SYMBOLS if any((iso, s) in derived for iso in dates)]
    n_rows = [by_date[i].get(INDEX) for i in dates]
    # tau1 / nifty_tau: days to the near expiry, so a chart can leave out the last days before it,
    # where a few rupees of basis annualise to tens of points
    series = {"dates": dates, "nifty_ann": [_r(nifty_ann(r), 5) for r in n_rows],
              "nifty_tau": [_days(r[0], r[4]) if r else None for r in n_rows],
              "names": {s: {k: [derived[(i, s)][k] if (i, s) in derived else None for i in dates]
                            for k in ("ann", "rev_gain", "term", "tau1")} for s in in_fo}}

    recent = set(dates[-SIGNAL_SESSIONS:])
    events = {}
    for (iso, sym), m in sorted(derived.items()):
        if iso not in recent:
            continue
        for s in m["signals"]:
            if s["status"] != "signal":
                continue
            key = (sym, s["kind"], m["e1"])
            value = {"swap": m["rev_gain"], "carry": m["excess"], "calendar": m["term"]}[s["kind"]]
            if key not in events:
                events[key] = {"symbol": sym, "label": LABELS[sym], "kind": s["kind"], "first": iso,
                               "last": iso, "sessions": 0, "expiry": m["e1"], "first_value": value,
                               "best_value": value, "tau1": m["tau1"]}
            e = events[key]
            e["last"], e["sessions"] = iso, e["sessions"] + 1
            better = (value < e["best_value"]) if s["kind"] == "calendar" else (value > e["best_value"])
            if better:
                e["best_value"] = value
    signals = sorted(events.values(), key=lambda e: (e["first"], e["symbol"], e["kind"]), reverse=True)

    return {
        "generated_at": now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "trade_date": latest,
        "next_session": next_day,
        "rules": {"costs": COSTS, "swap_min_gain": SWAP_MIN_GAIN, "swap_min_tau": SWAP_MIN_TAU,
                  "carry_min_excess": CARRY_MIN_EXCESS, "carry_tau": list(CARRY_TAU),
                  "calendar_max_term": CAL_MAX_TERM, "calendar_min_tau": CAL_MIN_TAU,
                  "signal_sessions": SIGNAL_SESSIONS},
        "nifty": nifty,
        "ban": {"date": latest, "group": sorted(bans.get(latest) or []) if latest else [],
                "known": latest in bans and bans[latest] is not None,
                "next": {"date": next_day, "posted": next_day in bans and bans[next_day] is not None,
                         "group": sorted(bans.get(next_day) or [])}},
        "dividends": divs_state,
        "names": names,
        "not_in_fo": missing,
        "signals": signals,
        "tracker": track(derived, by_date, dates, divs),
        "series": series,
        "holidays_known_to": HOLIDAYS_KNOWN_TO,
        "days": store["days"],
        "bans": bans,
        "unavailable": store["unavailable"],
    }


# ---------------------------------------------------------------- store

def load(path=None):
    try:
        d = json.loads(Path(path or OUT_PATH).read_text())
    except (OSError, ValueError):
        d = {}
    days = d.get("days") or {}
    rows = days.get("rows") if days.get("fields") == DAY_FIELDS else []
    return ({"days": {"fields": DAY_FIELDS, "rows": rows or []}, "bans": d.get("bans") or {},
             "unavailable": sorted(set(d.get("unavailable") or []))},
            d.get("dividends") or {"ok": False, "checked_at": None, "error": "not checked yet", "events": []},
            d)


def add_day(store, rows):
    iso = rows[0][0]
    store["days"]["rows"] = [r for r in store["days"]["rows"] if r[0] != iso] + rows
    store["days"]["rows"].sort(key=lambda r: (r[0], r[1]))


def trim(store, keep):
    keep = set(keep)
    store["days"]["rows"] = [r for r in store["days"]["rows"] if r[0] in keep]
    first = min(keep)
    store["bans"] = {k: v for k, v in store["bans"].items() if k >= first}
    store["unavailable"] = [x for x in store["unavailable"] if x >= first]


def plan(days, store, retry=False, max_days=MAX_DAYS):
    """Missing days, newest first, at most max_days."""
    have = {r[0] for r in store["days"]["rows"]}
    skip = have | (set() if retry else set(store["unavailable"]))
    return [d for d in reversed(days) if d not in skip][:max_days]


# ---------------------------------------------------------------- network

def make_session():
    from curl_cffi import requests as cffi
    return cffi.Session(impersonate="chrome")


def fetch(session, url, zipped=True):
    """Body bytes, or None when not posted (404, or not a zip). FetchError otherwise."""
    try:
        r = session.get(url, timeout=40, headers={"Referer": NSE_HOME})
    except Exception as e:  # curl_cffi raises its own error types
        raise FetchError(f"{type(e).__name__}: {e}") from e
    if r.status_code == 404:
        return None
    if r.status_code != 200:
        raise FetchError(f"HTTP {r.status_code}", refused=r.status_code in STOP_STATUSES)
    body = r.content or b""
    if zipped:
        return body if len(body) >= 64 and body.startswith(b"PK") else None
    return None if body.lstrip()[:1] == b"<" else body


def fetch_ban(session, iso):
    return fetch(session, BAN_URL.format(dmy=date.fromisoformat(iso).strftime("%d%m%Y")), zipped=False)


def fetch_dividends(session, lo, hi):
    try:
        session.get(NSE_HOME, timeout=30)
    except Exception:
        pass
    last = None
    for k in range(3):
        try:
            r = session.get(CA_URL.format(lo=lo.strftime("%d-%m-%Y"), hi=hi.strftime("%d-%m-%Y")),
                            timeout=40, headers={"Referer": CA_REFERER, "Accept": "application/json"})
            if r.status_code == 200:
                j = r.json()
                return j.get("data", j) if isinstance(j, dict) else j
            last = f"HTTP {r.status_code}"
        except Exception as e:  # network, JSON
            last = f"{type(e).__name__}: {str(e)[:100]}"
        time.sleep(3 + 3 * k)
    raise FetchError(last or "no answer")


def run(session, todo, store, today, budget_s=BUDGET_S, pause=time.sleep, clock=time.monotonic):
    """Fetches each planned day's F&O and cash files; returns (added, refused)."""
    added, refused, t0 = [], False, clock()
    for iso in todo:
        if clock() - t0 > budget_s:
            print(f"  time budget of {budget_s}s used — the rest next run")
            break
        ymd = iso.replace("-", "")
        try:
            fo_body = fetch(session, FO_URL.format(ymd=ymd))
            pause(PAUSE_S)
            cm_body = fetch(session, CM_URL.format(ymd=ymd)) if fo_body else None
            pause(PAUSE_S)
        except FetchError as e:
            print(f"  {iso}: {e}")
            if e.refused:
                print("  NSE refused the request — stopping this run")
                refused = True
                break
            continue
        if fo_body is None or cm_body is None:
            if (today - date.fromisoformat(iso)).days > PENDING_DAYS:
                store["unavailable"] = sorted(set(store["unavailable"]) | {iso})
                print(f"  {iso}: not posted — marked unavailable")
            else:
                print(f"  {iso}: not posted yet")
            continue
        fo_date, fo = parse_fo(fo_body)
        cm_date, cm = parse_cm(cm_body)
        if fo_date != iso or cm_date != iso:
            print(f"  {iso}: the files are for {fo_date} / {cm_date} — left out")
            store["unavailable"] = sorted(set(store["unavailable"]) | {iso})
            continue
        rows = day_rows(iso, fo, cm)
        if not any(r[1] == INDEX for r in rows):
            print(f"  {iso}: no Nifty future in the file — left out")
            continue
        add_day(store, rows)
        store["unavailable"] = [x for x in store["unavailable"] if x != iso]
        added.append(iso)
        print(f"  {iso}: {len(rows) - 1} name(s)")
    return added, refused


def refresh_bans(session, store, dates, today, pause=time.sleep):
    """Reads the ban list of every stored day without one, and of the next session."""
    for iso in dates:
        if iso in store["bans"]:      # read, or marked unknown (None) once it was too old to wait for
            continue
        try:
            body = fetch_ban(session, iso)
        except FetchError as e:
            print(f"  ban list {iso}: {e}")
            if e.refused:
                return
            continue
        finally:
            pause(PAUSE_S)
        if body is None:
            if iso <= today.isoformat() and (today - date.fromisoformat(iso)).days > PENDING_DAYS:
                store["bans"][iso] = None
            continue
        applies, syms = parse_ban(body.decode("utf-8", "replace"))
        if applies and applies != iso:
            print(f"  ban list {iso}: the file is for {applies} — left out")
            continue
        store["bans"][iso] = sorted(s for s in syms if s in SYMBOLS)


# ---------------------------------------------------------------- output

def comparable(d):
    """The file less its run times: a run that only re-read the same files leaves it as it was."""
    out = {k: v for k, v in d.items() if k != "generated_at"}
    if isinstance(out.get("dividends"), dict):
        out["dividends"] = {k: v for k, v in out["dividends"].items() if k != "checked_at"}
    return out


def write_if_changed(out, previous, path=None):
    if previous and comparable(previous) == comparable(out):
        return False
    path = Path(path or OUT_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False) + "\n")
    tmp.replace(path)
    return True


def pct(x, nd=2):
    return "—" if x is None else f"{x * 100:+.{nd}f} %"


def summary_lines(out):
    lines = [f"### Futures vs cash, {out['trade_date']}"]
    n = out.get("nifty")
    if n:
        lines.append(f"Nifty basis {pct(n['ann'], 1)} a year · ban list for {out['next_session']}: "
                     f"{'posted' if out['ban']['next']['posted'] else 'not posted yet'}")
    hits = [(m, s) for m in out["names"] for s in m["signals"]]
    if not hits:
        lines.append("No rule holds today.")
    for m, s in hits:
        val = {"swap": m["rev_gain"], "carry": m["excess"], "calendar": m["term"]}[s["kind"]]
        lines.append(f"- {m['label']}: {s['kind']} {pct(val)}"
                     + (f" — blocked: {', '.join(s['why'])}" if s["status"] == "blocked" else ""))
    return lines


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--max-days", type=int, default=MAX_DAYS)
    ap.add_argument("--budget-s", type=int, default=BUDGET_S)
    ap.add_argument("--retry", action="store_true", help="ask again for days marked unavailable")
    ap.add_argument("--dry-run", action="store_true", help="list the days it would fetch")
    a = ap.parse_args(argv)
    now = datetime.now(IST)
    today = now.date()
    days = trading_days(today, HISTORY_SESSIONS)
    store, divs_state, previous = load()
    todo = plan(days, store, a.retry, a.max_days)
    print(f"Futures basis: {len(todo)} day(s) to fetch")
    if a.dry_run:
        print("  " + " ".join(todo))
        return 0
    session = make_session()
    added, refused = run(session, todo, store, today, a.budget_s)
    trim(store, days)
    stored = sorted({r[0] for r in store["days"]["rows"]})
    if not stored:
        print("Nothing stored yet")
        return 1 if refused else 0
    next_day = next_trading_day(stored[-1])
    if not refused:
        refresh_bans(session, store, stored + [next_day], today)
        try:
            items = fetch_dividends(session, date.fromisoformat(stored[0]), today + timedelta(days=120))
            divs_state = {"ok": True, "checked_at": now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                          "error": None, "events": parse_dividends(items)}
        except FetchError as e:
            print(f"  dividends: {e} — keeping the last list")
            divs_state = {**divs_state, "ok": False, "error": str(e)}
    out = build(store, divs_state, now, next_day)
    changed = write_if_changed(out, previous)
    lines = summary_lines(out)
    print("\n".join(lines))
    print(f"Added {len(added)} day(s); file {'rewritten' if changed else 'unchanged'}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as fh:
            fh.write(f"new_days={len(added)}\nchanged={'true' if changed else 'false'}\n")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as fh:
            fh.write("\n".join(lines) + "\n")
    return 1 if refused and not added else 0


if __name__ == "__main__":
    sys.exit(main())
