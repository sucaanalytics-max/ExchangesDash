"""
Effective-dated expiry calendar for NSE and BSE index options — the single
source of truth for which weekday is the weekly expiry (and whose last
occurrence in a calendar month is the monthly expiry) on any given date.

dashboard/js/10-revenue-summary.js keeps a JS copy (const EXPIRY_RULES) for the Revenue Summary
expiry tables; scripts/check_expiry_calendar.py fails CI if the two drift.

Each rule: exchange, effective_from / effective_to (inclusive 'YYYY-MM-DD',
None = open-ended), weekday (English name), source. NSE is the Nifty weekly;
BSE is the Sensex weekly. Boundaries sit on week edges (from = Monday,
to = Sunday) so every Mon–Sun week has exactly one scheduled expiry day;
the check script enforces that, and contiguity, per exchange.

Holidays are not modelled here: when a scheduled day is not a trading day,
expiry moves to the previous trading day. That shift needs the list of
sessions that actually happened, so it stays with the callers
(live_common.classify_day, computeMonthExpiryDates/computeWeekExpiryDates).
"""

from datetime import date, timedelta

WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

EXPIRY_RULES = [
    {"exchange": "nse", "effective_from": None, "effective_to": "2025-08-31", "weekday": "Thursday",
     "source": "Nifty weekly on Thursday, monthly on the month's last Thursday. Last Thursday "
               "expiry 2025-08-28 (weekly options-revenue peaks fall on Thursday through it)."},
    {"exchange": "nse", "effective_from": "2025-09-01", "effective_to": None, "weekday": "Tuesday",
     "source": "NSE circular FAOP68589: index derivatives expiry Thursday -> Tuesday from "
               "2025-09-01. First Tuesday expiry 2025-09-02."},
    {"exchange": "bse", "effective_from": None, "effective_to": "2025-01-05", "weekday": "Friday",
     "source": "Sensex weekly on Friday, monthly on the month's last Friday (Sensex options "
               "relaunched May 2023; turnover ~0 before). Last Friday expiry 2025-01-03."},
    {"exchange": "bse", "effective_from": "2025-01-06", "effective_to": "2025-08-31", "weekday": "Tuesday",
     "source": "BSE circular: Sensex expiry Friday -> Tuesday from January 2025. First Tuesday "
               "expiry 2025-01-07, last 2025-08-26 (weekly options-revenue peaks)."},
    {"exchange": "bse", "effective_from": "2025-09-01", "effective_to": None, "weekday": "Thursday",
     "source": "BSE circular: Sensex expiry Tuesday -> Thursday from 2025-09-01, alongside "
               "NSE's move to Tuesday. First Thursday expiry 2025-09-04."},
]

# MCX options expiry dates per commodity (the full-size contracts: SILVER, GOLD, CRUDEOIL,
# NATURALGAS), from Sep 2024, for the MCX Commodities tab's expiry-cycle comparison. MCX has no
# weekday rule, so they are listed. Crude, gold and silver are mcx-vercel's lists
# (lib/calendar.py), read from MCX's Bhavcopy on 9 Dec 2026. Crude from Apr 2027 and all of natural gas
# are two MCX business days before the futures expiry (crude's from the same file, natural gas's
# from MCXCCL's margin file, known from Jan 2026). That rule gives every listed crude date since
# 2024, and natural gas's options notional peaked on the date it gives in all 12 months of 2026.
# Extend each December with the holiday lists. dashboard/js keeps a copy
# (const MCX_OPTIONS_EXPIRIES), checked by check_expiry_calendar.py; past the last date
# the tab shows no comparison for that commodity.
MCX_OPTIONS_EXPIRIES = {
    "silver": (
        "2024-11-26", "2025-02-24", "2025-04-24", "2025-06-25", "2025-07-28", "2025-08-27", "2025-09-25",
        "2025-10-28", "2025-11-26", "2025-12-24", "2026-01-27", "2026-02-24", "2026-03-26", "2026-04-24",
        "2026-05-26", "2026-06-24", "2026-07-28", "2026-08-28", "2026-09-24", "2026-10-27", "2026-11-27",
        "2026-12-28", "2027-01-25", "2027-02-26", "2027-03-25", "2027-04-28", "2027-05-26", "2027-06-28",
        "2027-07-27", "2027-08-27", "2027-09-27", "2027-10-25", "2027-11-26",
    ),
    "gold": (
        "2024-09-24", "2024-11-26", "2024-12-31", "2025-01-27", "2025-02-28", "2025-03-26", "2025-04-30",
        "2025-05-27", "2025-06-30", "2025-07-25", "2025-08-29", "2025-09-23", "2025-10-31", "2025-11-26",
        "2025-12-31", "2026-01-27", "2026-02-27", "2026-03-24", "2026-04-30", "2026-05-27", "2026-06-30",
        "2026-07-29", "2026-08-31", "2026-09-25", "2026-10-30", "2026-11-27", "2026-12-31", "2027-01-29",
        "2027-02-26", "2027-03-29", "2027-04-30", "2027-05-28", "2027-06-30", "2027-07-29", "2027-08-31",
        "2027-09-28", "2027-10-28", "2027-11-26",
    ),
    "crude": (
        "2024-09-17", "2024-10-17", "2024-11-15", "2024-12-16", "2025-01-15", "2025-02-17", "2025-03-17",
        "2025-04-16", "2025-05-15", "2025-06-16", "2025-07-17", "2025-08-14", "2025-09-17", "2025-10-16",
        "2025-11-17", "2025-12-16", "2026-01-14", "2026-02-17", "2026-03-17", "2026-04-16", "2026-05-14",
        "2026-06-16", "2026-07-16", "2026-08-17", "2026-09-17", "2026-10-15", "2026-11-17", "2026-12-16",
        "2027-01-15", "2027-02-17", "2027-03-17", "2027-04-15", "2027-05-17", "2027-06-17",
    ),
    "natgas": (
        "2026-01-22", "2026-02-20", "2026-03-24", "2026-04-23", "2026-05-22", "2026-06-23", "2026-07-24",
        "2026-08-24", "2026-09-23", "2026-10-23", "2026-11-20", "2026-12-23", "2027-01-21", "2027-02-19",
        "2027-03-23", "2027-04-23", "2027-05-21",
    ),
}


def _iso(d) -> str:
    return d if isinstance(d, str) else d.strftime("%Y-%m-%d")


def expiry_rule(exchange: str, d):
    """The rule in force for `exchange` on date `d` (date or 'YYYY-MM-DD'), or None."""
    s = _iso(d)
    exchange = exchange.lower()
    for r in EXPIRY_RULES:
        if (r["exchange"] == exchange
                and (r["effective_from"] is None or s >= r["effective_from"])
                and (r["effective_to"] is None or s <= r["effective_to"])):
            return r
    return None


def expiry_weekday(exchange: str, d):
    """Expiry weekday in force on `d` as date.weekday() (0=Mon … 6=Sun), or None
    if no rule covers the exchange (e.g. 'mcx')."""
    r = expiry_rule(exchange, d)
    return WEEKDAY_NAMES.index(r["weekday"]) if r else None


def is_scheduled_expiry(exchange: str, d: date) -> bool:
    """True when `d` falls on the expiry weekday in force on `d` itself
    (before any holiday shift)."""
    return d.weekday() == expiry_weekday(exchange, d)


def next_scheduled_expiry(exchange: str, d: date):
    """First scheduled expiry on or after `d`, or None. A rule change is
    handled by asking each candidate day which rule is in force on that day."""
    for k in range(14):
        c = d + timedelta(days=k)
        if is_scheduled_expiry(exchange, c):
            return c
    return None
