#!/usr/bin/env python3
"""NSE active clients by broker, month by month, from NSE's Report 1C.

An "active client" is a client who traded at least once in the last twelve months in the CM, CD,
FO or COM segment (NSE's own footnote). NSE publishes the count per trading member inside its
complaints report ("Report 1C"), one .xls per financial year:

    nsearchives.nseindia.com/miscellaneous/ArbitrationReports/isc_report1C_<FY>.xls    (2627 = FY27)

and OVERWRITES that file each month (around the 7th, as at the previous month end). It keeps no
monthly archive, so each daily run stores the month it finds, and a stored month is replaced only
when NSE republishes that month. Past months (--backfill) come from the Internet Archive's copies
of the same NSE file; years before FY21 have one point each, the year's last file.

What the file does and does not say, and how it is stored:
  - The layout moves: from FY27 the column that used to hold active clients holds registered UCCs.
    Columns are found by their headings, never by position; no heading, no figures (an error).
  - It lists members with a complaint that year (plus a few), not every member, so a small broker can
    be missing from a month. Missing, or "-", is null, never 0; `total` is NSE's own exchange-wide
    figure and is a little above the sum of the rows.
  - In a few months (May 2022, December 2023, February 2025) NSE printed the exact sum of the rows
    as the exchange total, which leaves out every member not listed. `total` is null there and the
    printed figure is kept as `total_rows_only`. (May 2022's total is on NSE's web page of it, below.)
  - The month is the last month end before the file was saved (Last-Modified): NSE saves a month's
    file on the 5th to 12th of the next. The footnote's period ("… to November 30, 2026") and the
    sheet name (isc_report1C_2627_301126) confirm it, but never override it, because NSE leaves old
    ones in place: March 2026's file, saved 9 April, is still named 280226. Only a file saved in the
    first days of a month (before FIRST_SAVE_DAY) is taken at the older month its text names.
  - A finished year's file is March's. NSE's current copy is the one read: archived later copies of
    FY23 and FY24 carried the exchange total of the month they were saved in.
  - The file has no member code. A broker's rows are joined on its name without case, punctuation
    and company suffixes, plus RENAMES, a hand-kept list of renamed companies. Nothing else is merged.
  - Months NSE's file could not be had for come from data/active_clients_lists.csv: the lists members
    of the TradingQnA forum copied from NSE's file each month (source "tradingqna", basis "list").
    They leave out the smallest brokers and have no exchange total, so `total` is null. NSE's own
    file, or an archived copy of it, always replaces one.
  - NSE also put the report on its site as a web page until 2023. Where a month still lacks the file
    or its total, the archived copy of that page is read (source "archive_page"). December 2021's page
    has that month's total over a table some ten years old, so only the total is taken from it
    (`total_url`); the brokers stay the copied list's.
  - Where `total` is null, `total_about` holds the exchange total others reported or implied, if any
    (REPORTED_TOTALS): rounded, so for reading only, never for shares or changes.
  - Proven mistakes in NSE's file (one member's count on another's row) are in NOT_ITS_COUNT.

Output: dashboard/data/active_clients.json
    {updated_at, months: [{month, as_of, basis, total, listed, members, source, url, modified,
               total_rows_only?, total_about?: {value, from, url}, total_url?}],
     brokers: [{id, name, member, clients: [one per month, null = not listed]}]}
rewritten only when something but updated_at changed.

    python scripts/active_clients.py [--backfill] [--check] [--out FILE]

--check reads NSE's current file and writes nothing. In GitHub Actions the number of new or revised
months goes to $GITHUB_OUTPUT (new_days) and the latest month to the job summary.
"""
import argparse
import calendar
import csv
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "dashboard" / "data" / "active_clients.json"
LISTS_PATH = ROOT / "data" / "active_clients_lists.csv"

NSE_URL = "https://nsearchives.nseindia.com/miscellaneous/ArbitrationReports/isc_report1C_{fy}.xls"
NSE_REFERER = "https://www.nseindia.com/"
# the addresses NSE has served the file at, as the Internet Archive knows them
ARCHIVED_PATHS = tuple(f"{host}.nseindia.com/{folder}/isc_report1C_{{fy}}.xls"
                       for host in ("nsearchives", "archives", "www1", "www")
                       for folder in ("miscellaneous/ArbitrationReports", "content/assist"))
CDX_URL = ("https://web.archive.org/cdx/search/cdx?url={url}&output=json&fl=timestamp,original,digest"
           "&filter=statuscode:200&collapse=digest")
# the same report as a web page; {fy} is 2020_21
ARCHIVED_PAGE = "www1.nseindia.com/invest/content/arbitration_reports/report_1c_{fy}.htm"
PAGES_TO_FY = 2023           # the pages stop with FY23
WAYBACK_URL = "https://web.archive.org/web/{ts}id_/{original}"

FIRST_FY = 2014              # FY14: the first report with active clients (before: registered codes)
MONTHLY_FROM_FY = 2021       # monthly copies exist from FY21
FIRST_SAVE_DAY = 5           # a month's file has never been saved before the 5th of the next
DUE_DAYS = 45                # by then (about the 15th) the next month end's file is out: latest older = overdue
PAUSE_S = 1.0                # between Internet Archive requests
IST = timezone(timedelta(hours=5, minutes=30))

MONTH_NAMES = {m.lower(): i for i, m in enumerate(calendar.month_name) if m}


class SourceError(Exception):
    """The file could not be fetched, or does not read as Report 1C."""


class WrongRows(SourceError):
    """The rows can't belong to the exchange total above them (`total`)."""
    def __init__(self, message, total):
        super().__init__(message)
        self.total = total


# ═══════════════════════════════════════════════════════════════
# NAMES
# ═══════════════════════════════════════════════════════════════

SUFFIXES = {"PRIVATE", "PVT", "LIMITED", "LTD", "LLP", "P", "CO", "COMPANY", "INDIA", "THE"}


def name_key(name):
    """A member's name without case, punctuation, bracketed notes and company suffixes."""
    s = re.sub(r"\(.*?\)", " ", str(name).upper()).replace("&", " AND ")
    words = re.sub(r"[^A-Z0-9]+", " ", s).split()
    return " ".join(w for w in words if w not in SUFFIXES) or " ".join(words)


# A few members share a name_key, so a rename of one of them goes by the name as filed (words only):
# Fortune Capital Services Private Limited became Flattrade (BSE member notice, 6 March 2026); the
# other member, Fortune Capital Services, still files its own count.
RENAMED_MEMBERS = {"FORTUNE CAPITAL SERVICES PRIVATE LIMITED": "FLATTRADE BROKING"}

# name_key of an older or other name → name_key the broker is stored under (its latest name).
# In each pair the old name stops as the new one starts with about the same count, and the two
# are never listed in the same month with clients, unless with the same count. Pairs that could not
# be shown to be one broker (an old-name note of the company's, or NSE's own file carrying the same
# count under the other name) stay apart: ISE Securities & Services / ISS Enterprise, KIFS, Zuari.
RENAMES = {
    "RKSV SECURITIES": "UPSTOX SECURITIES",
    "NEXTBILLION TECHNOLOGY": "GROWW INVEST TECH",
    "ANGEL BROKING": "ANGEL ONE",
    "ZERODHA": "ZERODHA BROKING",
    "MONEYLICIOUS SECURITIES": "RAISE SECURITIES",
    "INDMONEY": "INDSTOCKS",
    "INFOLINE": "IIFL CAPITAL SERVICES",                 # India Infoline
    "IIFL SECURITIES": "IIFL CAPITAL SERVICES",
    "MOTILAL OSWAL SECURITIES": "MOTILAL OSWAL FINANCIAL SERVICES",
    "GEOJIT BNP PARIBAS FINANCIAL SERVICES": "GEOJIT INVESTMENTS",
    "GEOJIT FINANCIAL SERVICES": "GEOJIT INVESTMENTS",
    "EDELWEISS BROKING": "NUVAMA WEALTH AND INVESTMENT",
    "RELIGARE SECURITIES": "RELIGARE BROKING",
    "RELIANCE SECURITIES": "INDUSIND SECURITIES",
    "INDIABULLS VENTURES": "INDIABULLS SECURITIES",
    "DHANI STOCKS": "INDIABULLS SECURITIES",
    "JAINAM SHARE CONSULTANTS": "JAINAM BROKING",
    "SHCIL SERVICES": "STOCKHOLDING SERVICES",
    "SHAREKHAN COMTRADE": "ESPRESSO FINANCIAL SERVICES",
    "FNO SECURITIES": "MARKETWOLF SECURITIES",
    "VNS FINANCE AND CAPITAL SERVICES": "TRADESMART FINTECH SECURITIES",
    "SKY COMMODITIES": "GOPOCKET INVEST TECH",
    "ARHAM SHARE CONSULTANTS": "ARHAM SHARE",
    "ALANKIT ASSIGNMENTS": "ALANKIT IMAGINATIONS",
    "SHAH INVESTOR S HOME": "SHAH INVESTORS HOME",
    "IDBI CAPITAL MARKET SERVICES": "IDBI CAPITAL MARKETS AND SECURITIES",
    "INDIANIVESH SECURITIES": "INDIANIVESH SHARES AND SECURITIES",
    "SHREE BAHUBALI INTERNATIONAL": "SHREE BAHUBALI STOCK BROKING",
    "KISAN RATILAL CHOKSEY SHARES AND SECURITIES LIMTIED": "KRCHOKSEY SHARES AND SECURITIES",   # NSE's spelling
    "JM FINANCIAL": "JM FINANCIAL SERVICES",            # June 2024: the same count filed under both names
    "ASE CAPITAL MARKETS": "ACML CAPITAL MARKETS",
    "LSE SECURITIES": "LSC SECURITIES",
    "INDUS PORTFOLIO": "INDUS SHARESHREE",
    "NETWORTH STOCK BROKING": "MONARCH NETWORTH CAPITAL",
    "ESCORTS SECURITIES": "SHREEYAM SECURITIES",
    "DESTIMONEY SECURITIES": "DEALMONEY COMMODITIES",
    "DEALMONEY SECURITIES": "DEALMONEY COMMODITIES",     # Nov 2026: the same count filed under both names
    # NSE's current FY23 and FY24 files carry these brokers' counts under the other name
    "DAILY GONG FINANCIAL SERVICES": "ISS ENTERPRISE",
    "JYOTI PORTFOLIO": "JYOTI BROKING",
    "FAIR INTERMEDIATE INVESTMENTS": "FAIR INTERMEDIATE INVESTMENT",
}

# NSE's own filing mistakes: (name_key, month) → why that count is not the broker's. Stored as not
# published. Add one only with proof from NSE's files themselves.
_BOI = "the count on Bank of India's row is Share India Securities' (0 before, '-' after)"
NOT_ITS_COUNT = {("BANK OF", "2026-01"): _BOI, ("BANK OF", "2026-02"): _BOI, ("BANK OF", "2026-03"): _BOI}

# NSE's exchange-wide total as others reported it, for months without an exact one: rounded figures,
# or (the last words say so) worked out from brokers' published shares and the counts on file.
_MO = "Motilal Oswal"
REPORTED_TOTALS = {
    "2023-02": (33_600_000, _MO, "https://www.india.com/business/number-of-active-users-on-nse-declines-for-eighth-consecutive-month-5943807/"),
    "2023-12": (36_200_000, _MO, "https://www.goodreturns.in/news/42-lakhs-demat-opened-in-december-2023-how-it-will-reflect-in-an-investment-boost-1324549.html"),
    "2024-02": (40_050_000, _MO, "https://investmentguruindia.com/newsdetail/total-demat-accounts-increased-to-148m-in-feb-24-by-motilal-oswal-financial-services-245434-105062"),
    "2024-04": (41_800_000, _MO, "https://www.goodreturns.in/news/indian-demat-accounts-surge-to-154-million-amid-retail-investors-lead-motilal-oswal-1346553.html"),
    "2024-07": (45_670_000, "three brokers’ published shares", "https://tradebrains.in/biggest-stockbrokers-india-with-highest-clients/"),
    "2025-04": (48_800_000, "BusinessLine", "https://www.precize.in/unlistedsharesnews/nses-active-client-base-shrinks-by-34-lakh-in-april-2025"),
}

# name_key → the name people use (the app's, where the company's differs)
SHORT = {
    "GROWW INVEST TECH": "Groww", "ANGEL ONE": "Angel One", "ZERODHA BROKING": "Zerodha",
    "ICICI SECURITIES": "ICICI Direct", "UPSTOX SECURITIES": "Upstox", "KOTAK SECURITIES": "Kotak Securities",
    "HDFC SECURITIES": "HDFC Securities", "RAISE SECURITIES": "Dhan", "SBICAP SECURITIES": "SBI Securities",
    "MOTILAL OSWAL FINANCIAL SERVICES": "Motilal Oswal", "INDSTOCKS": "INDmoney", "PAYTM MONEY": "Paytm Money",
    "SHAREKHAN": "Sharekhan", "AXIS SECURITIES": "Axis Direct", "AARITYA BROKING": "Sahi",
    "IIFL CAPITAL SERVICES": "IIFL Capital", "5PAISA CAPITAL": "5paisa", "CHOICE EQUITY BROKING": "Choice",
    "PHONEPE WEALTH BROKING": "PhonePe Share.Market", "NU INVESTORS TECHNOLOGIES": "Lemonn", "GEOJIT INVESTMENTS": "Geojit",
    "FYERS SECURITIES": "Fyers", "MIRAE ASSET CAPITAL MARKETS": "Mirae Asset m.Stock", "JAINAM BROKING": "Jainam",
    "SMC GLOBAL SECURITIES": "SMC Global", "ANAND RATHI SHARE AND STOCK BROKERS": "Anand Rathi",
    "NUVAMA WEALTH AND INVESTMENT": "Nuvama", "NIRMAL BANG SECURITIES": "Nirmal Bang",
    "MARWADI SHARES AND FINANCE": "Marwadi", "RELIGARE BROKING": "Religare", "JM FINANCIAL SERVICES": "JM Financial",
    "VENTURA SECURITIES": "Ventura", "ALICE BLUE FIN SVCS": "Alice Blue", "YES SECURITIES": "YES Securities",
    "FINVASIA SECURITIES": "Finvasia (Shoonya)", "TRADEBULLS SECURITIES": "Tradebulls", "NJ INVEST": "NJ India Invest",
    "STOCKHOLDING SERVICES": "StockHolding", "BAJAJ FINANCIAL SECURITIES": "Bajaj Broking",
    "FINWIZARD TECHNOLOGY": "Fisdom", "ESPRESSO FINANCIAL SERVICES": "Espresso (Sharekhan)", "SAMCO SECURITIES": "Samco",
    "INDUSIND SECURITIES": "IndusInd Securities", "INDIABULLS SECURITIES": "Indiabulls Securities",
    "MARKETWOLF SECURITIES": "MarketWolf", "TRADESMART FINTECH SECURITIES": "TradeSmart",
    "IDBI CAPITAL MARKETS AND SECURITIES": "IDBI Capital", "FLATTRADE BROKING": "Flattrade",
}


def broker_key(name):
    member = " ".join(re.sub(r"[^A-Z0-9]+", " ", str(name).upper()).split())
    if member in RENAMED_MEMBERS:
        return RENAMED_MEMBERS[member]
    k = name_key(name)
    return RENAMES.get(k, k)


def broker_id(key):
    return re.sub(r"[^a-z0-9]+", "-", key.lower()).strip("-")


def tidy(name):
    """The member's name as filed, in title case when NSE shouts it."""
    s = re.sub(r"\s+", " ", str(name)).strip()
    return s.title() if s.isupper() else s


# ═══════════════════════════════════════════════════════════════
# PARSING
# ═══════════════════════════════════════════════════════════════

def _count(v):
    """A published count as int; "-" and blanks are not published (None)."""
    if isinstance(v, (int, float)):
        return int(round(v))
    t = str(v).replace(",", "").strip()
    return int(t) if t.isdigit() else None


def parse_rows(rows, sheet_name=""):
    """Report 1C's cells → {total, members: [(name, clients)], note_end, sheet_end}."""
    head = next((i for i, r in enumerate(rows)
                 if any("NAME OF THE TM" in str(c).upper() for c in r)), None)
    if head is None:
        raise SourceError("no 'NAME OF THE TM' heading")
    name_col = next(i for i, c in enumerate(rows[head]) if "NAME OF THE TM" in str(c).upper())
    first = next((i for i in range(head + 1, len(rows)) if isinstance(rows[i][0], (int, float))), None)
    if first is None:
        raise SourceError("no member rows")
    cols = {i for r in rows[head:first] for i, c in enumerate(r)
            if i != name_col and "ACTIVE CLIENTS" in " ".join(str(c).upper().split())
            and "PERCENTAGE" not in str(c).upper()}
    if len(cols) != 1:
        raise SourceError(f"{len(cols)} 'active clients' columns, expected 1")
    col = cols.pop()

    total = None
    for r in rows[:head]:
        for i, c in enumerate(r):
            if str(c).strip().lower().startswith("total number of active clients"):
                total = next((n for n in map(_count, r[i + 1:]) if n is not None), None)
    if not total:
        raise SourceError("no exchange-wide active clients total")

    members = [(str(r[name_col]).strip(), _count(r[col])) for r in rows[first:]
               if isinstance(r[0], (int, float)) and str(r[name_col]).strip()]
    listed = sum(n or 0 for _, n in by_broker(members).values())
    if listed > total * 1.001 or listed < total * 0.8:
        raise WrongRows(f"members add up to {listed:,}, the exchange total is {total:,}", total)

    note_end = None
    for r in rows[first:]:
        m = re.search(r"active client.*?\bto\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})", str(r[0]), re.I | re.S)
        if m and m.group(1).lower() in MONTH_NAMES:
            note_end = month_end(int(m.group(3)), MONTH_NAMES[m.group(1).lower()])
    return {"total": total, "members": members, "note_end": note_end, "sheet_end": sheet_date(sheet_name)}


def month_end(y, m):
    return date(y, m, calendar.monthrange(y, m)[1])


def sheet_date(name):
    """isc_report1C_2627_301126 → 30 Nov 2026; None without a date in the sheet's name."""
    m = re.search(r"_(\d{2})(\d{2})(\d{2}|\d{4})$", str(name).strip())
    if not m:
        return None
    y = int(m.group(3))
    try:
        d = date(y if y > 99 else 2000 + y, int(m.group(2)), int(m.group(1)))
    except ValueError:
        return None
    return month_end(d.year, d.month)


def resolve_month(parsed, saved, fy):
    """(month end, basis) of a file of financial year `fy` last saved on `saved` (a date)."""
    if saved is None:
        raise SourceError("no save date, so no month")
    fy_first, fy_last = date(fy - 1, 4, 30), date(fy, 3, 31)
    d = saved.replace(day=1) - timedelta(days=1)
    named = [(parsed["note_end"], "note"), (parsed["sheet_end"], "sheet")]
    if saved.day < FIRST_SAVE_DAY:
        before = d.replace(day=1) - timedelta(days=1)
        d = next((before for when, _ in named if when == before), d)
    if d > fy_last:
        return fy_last, "year_end"       # a finished year's file, saved again later
    if d < fy_first:
        raise SourceError(f"saved {saved}, before FY{fy % 100}'s first month end")
    return d, next((how for when, how in named if when == d), "saved")


def parse_xls(content):
    import xlrd
    try:
        sheet = xlrd.open_workbook(file_contents=content).sheet_by_index(0)
    except Exception as e:  # xlrd raises several types on a damaged or non-Excel file
        raise SourceError(f"not an Excel file ({type(e).__name__}: {e})") from e
    return parse_rows([sheet.row_values(i) for i in range(sheet.nrows)], sheet.name)


class _Cells(HTMLParser):
    """The cells of a page's tables, row by row; whole numbers as numbers, as Excel gives them."""
    def __init__(self):
        super().__init__()
        self.rows, self.cell = [], None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.rows.append([])
        elif tag in ("td", "th") and self.rows:
            self.cell = ""

    def handle_data(self, data):
        if self.cell is not None:
            self.cell += data

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None:
            c = self.cell.strip()
            self.rows[-1].append(float(c) if c.isdigit() else c)
            self.cell = None


def parse_page(content, fy, saved):
    """The report as NSE's web page → {month, as_of, total, members}; members is None when the rows
    under the total are another year's (WrongRows). The page must name the month end it was saved after."""
    html = content.decode("latin-1")
    cells = _Cells()
    cells.feed(html)
    m = re.search(r"Last updated on (\d{1,2})-([A-Za-z]{3})-(\d{4})", html)
    named = m and date(int(m.group(3)), list(calendar.month_abbr).index(m.group(2).title()), int(m.group(1)))
    d, _ = resolve_month({"note_end": None, "sheet_end": None}, saved, fy)
    if named != d:
        raise SourceError(f"the page says {named}, its save date {saved} says {d}")
    try:
        p = parse_rows([r for r in cells.rows if r])
        total, members = p["total"], p["members"]
    except WrongRows as e:
        print(f"  {d.isoformat()[:7]}: only the total is read from the page: {e}")
        total, members = e.total, None
    return {"month": d.isoformat()[:7], "as_of": d.isoformat(), "total": total, "members": members}


# ═══════════════════════════════════════════════════════════════
# FETCHING
# ═══════════════════════════════════════════════════════════════

def fy_code(fy):
    return f"{(fy - 1) % 100:02d}{fy % 100:02d}"


def fy_of(d):
    return d.year + (1 if d.month >= 4 else 0)


def http_date(s):
    try:
        return parsedate_to_datetime(s).astimezone(IST).date()
    except (TypeError, ValueError):
        return None


def _get(session, url, headers=None, tries=1):
    err = None
    for i in range(tries):
        if i:
            time.sleep(5 * i)
        try:
            r = session.get(url, impersonate="chrome", timeout=60, headers=headers or {})
        except Exception as e:  # curl_cffi raises its own error types
            err = f"{type(e).__name__}: {e}"
            continue
        if r.status_code in (200, 404):
            return r
        err = f"HTTP {r.status_code}"
    raise SourceError(f"{url}: {err}")


def fetch_nse(session, fy):
    """One year's file as NSE serves it now, or None when it has none (404: the year's first
    file comes out in May)."""
    url = NSE_URL.format(fy=fy_code(fy))
    r = _get(session, url, {"Referer": NSE_REFERER}, tries=3)
    if r.status_code == 404:
        return None
    return reading(r.content, fy, http_date(r.headers.get("last-modified")), "nse", url)


def reading(content, fy, saved, source, url):
    p = parse_xls(content)
    d, basis = resolve_month(p, saved, fy)
    return {"month": d.isoformat()[:7], "as_of": d.isoformat(), "basis": basis, "total": p["total"],
            "members": p["members"], "source": source, "url": url,
            "modified": saved.isoformat() if saved else None,
            "evidence": f"note {p['note_end']}, sheet {p['sheet_end']}"}


def archived_readings(session, fy):
    """Every distinct copy of a year's file in the Internet Archive, oldest first."""
    seen, out = set(), []
    for path in ARCHIVED_PATHS:
        try:
            r = _get(session, CDX_URL.format(url=path.format(fy=fy_code(fy))), tries=4)
        except SourceError as e:
            print(f"::warning::FY{fy % 100}: no list of copies: {e}")
            continue
        rows = json.loads(r.content or b"[]") if r.status_code == 200 else []
        time.sleep(PAUSE_S)
        print(f"  FY{fy % 100}: {max(0, len(rows) - 1)} copies under {path.format(fy=fy_code(fy))}")
        for ts, original, digest in rows[1:]:
            if digest not in seen:
                seen.add(digest)
                out.append((ts, original))
    for ts, original in sorted(out):
        url = WAYBACK_URL.format(ts=ts, original=original)
        try:
            r = _get(session, url, tries=5)
            if r.status_code != 200:
                raise SourceError("HTTP 404")
            saved = (http_date(r.headers.get("x-archive-orig-last-modified"))
                     or datetime.strptime(ts[:8], "%Y%m%d").date())
            served = re.search(r"/web/(\d{14})", str(r.url))    # the Archive may redirect to another copy
            if served and served.group(1) != ts:
                print(f"  FY{fy % 100}: asked for the copy of {ts}, served {served.group(1)}")
            copy = reading(r.content, fy, saved, "archive", str(r.url).replace("id_/", "/"))
            if copy["basis"] == "year_end":
                continue                 # see the docstring: only NSE's current copy is read for March
            yield copy
        except SourceError as e:
            print(f"::warning::FY{fy % 100} copy of {ts} left out: {e}")
        time.sleep(PAUSE_S)


def archived_pages(session, fy, lacks_total):
    """The archived copies of a year's web page that can hold a month `lacks_total` says yes to."""
    path = ARCHIVED_PAGE.format(fy=f"{fy - 1}_{fy % 100:02d}")
    r = _get(session, CDX_URL.format(url=path), tries=4)
    time.sleep(PAUSE_S)
    for ts, original, _ in (json.loads(r.content or b"[]") if r.status_code == 200 else [])[1:]:
        taken = datetime.strptime(ts[:8], "%Y%m%d").date()
        if not lacks_total((taken.replace(day=1) - timedelta(days=1)).isoformat()[:7]):
            continue
        try:
            r = _get(session, WAYBACK_URL.format(ts=ts, original=original), tries=5)
            page = parse_page(r.content, fy, http_date(r.headers.get("x-archive-orig-last-modified")))
            yield {**page, "basis": "page", "source": "archive_page", "url": str(r.url).replace("id_/", "/"),
                   "modified": http_date(r.headers["x-archive-orig-last-modified"]).isoformat()}
        except SourceError as e:
            print(f"::warning::FY{fy % 100} page of {ts} left out: {e}")
        time.sleep(PAUSE_S)


# ═══════════════════════════════════════════════════════════════
# STORE
# ═══════════════════════════════════════════════════════════════

def by_broker(members):
    """{broker key: (name as filed, clients)}. NSE repeats some members on two rows with the same
    count (one member, counted once); two rows with different counts are two registrations, added."""
    out = {}
    for name, n in members:
        k = broker_key(name)
        old = out.get(k)
        if old is None or old[1] is None:
            out[k] = (name, n)
        elif n is not None and n != old[1]:
            out[k] = (old[0] if old[1] >= n else name, old[1] + n)
    return out


def load_store(path):
    """{month: {meta…, clients: {broker key: (name, n)}}} from the published file."""
    try:
        doc = json.loads(Path(path).read_text())
    except OSError:
        return {}
    store = {}
    for i, m in enumerate(doc["months"]):
        store[m["month"]] = {**m, "clients": {b["key"]: (b["member"], b["clients"][i])
                                              for b in doc["brokers"] if b["clients"][i] is not None}}
    return store


def add_reading(store, r, replace=True):
    """Store one reading; True when the month is new or its figures changed."""
    clients = {k: v for k, v in by_broker(r["members"]).items()
               if v[1] is not None and (k, r["month"]) not in NOT_ITS_COUNT}
    row = {k: r[k] for k in ("month", "as_of", "basis", "total", "source", "url", "modified")}
    row.update(listed=sum(n for _, n in clients.values()), members=sum(1 for _, n in clients.values() if n),
               clients=clients)
    if row["total"] == row["listed"]:
        row.update(total=None, total_rows_only=row["listed"])     # see the docstring
    old = store.get(r["month"])
    if old is not None:
        same = (old["total"] == row["total"]
                and {k: n for k, (_, n) in old["clients"].items()} == {k: n for k, (_, n) in clients.items()})
        if same or not replace:
            return False
    store[r["month"]] = row
    return True


def add_page(store, r):
    """Use a web page for a month without NSE's total; True when it changed something."""
    old = store.get(r["month"])
    if old is not None and old["total"] is not None:
        return False
    if r["members"] is not None:
        return add_reading(store, r)
    if old is None or not old["listed"] < r["total"]:
        return False
    old.update(total=r["total"], total_url=r["url"])
    return True


def add_missing(store, r):
    """Add the members a stored month lacks from NSE's current file of it (a finished year's March:
    the first copies of March 2021 and 2022 had no Bajaj Financial Securities). Stored counts stay."""
    m = store[r["month"]]
    new = {k: v for k, v in by_broker(r["members"]).items() if v[1] and k not in m["clients"]
           and (k, r["month"]) not in NOT_ITS_COUNT}
    m["clients"].update(new)
    m["listed"] += sum(n for _, n in new.values())
    m["members"] += len(new)
    return sorted(new)


def add_lists(store, path=LISTS_PATH):
    """Fill the months the store lacks from the copied lists (see the docstring); the months filled."""
    months = {}
    with open(path, newline="") as fh:
        for r in csv.DictReader(fh):
            months.setdefault(r["month"], []).append(r)
    added = []
    for month, rows in sorted(months.items()):
        if month in store:
            continue
        y, m = map(int, month.split("-"))
        add_reading(store, {"month": month, "as_of": month_end(y, m).isoformat(), "basis": "list", "total": None,
                            "members": [(r["member"], int(r["clients"])) for r in rows], "source": "tradingqna",
                            "url": rows[0]["url"], "modified": rows[0]["posted"]})
        added.append(month)
    return added


def document(store, now):
    months = [store[m] for m in sorted(store)]
    names, keys = {}, set()
    for m in months:
        for k, (name, n) in m["clients"].items():
            names[k] = name              # the latest name filed
            if n:
                keys.add(k)              # a member that never had an active client is left out
    last = {k: next((m["clients"][k][1] for m in reversed(months) if k in m["clients"]), 0) for k in keys}
    brokers = [{"id": broker_id(k), "key": k, "name": SHORT.get(k) or tidy(names[k]), "member": tidy(names[k]),
                "clients": [m["clients"][k][1] if k in m["clients"] else None for m in months]}
               for k in sorted(keys, key=lambda k: (-last[k], k))]
    meta = [{k: v for k, v in m.items() if k not in ("clients", "total_about")} for m in months]
    for m in meta:
        if m["total"] is None and m["month"] in REPORTED_TOTALS:
            m["total_about"] = dict(zip(("value", "from", "url"), REPORTED_TOTALS[m["month"]]))
    return {"updated_at": now, "months": meta,
            "brokers": brokers}


def write_if_changed(path, doc):
    path = Path(path)
    try:
        old = json.loads(path.read_text())
    except (OSError, ValueError):
        old = {}
    if {**old, "updated_at": 0} == {**doc, "updated_at": 0}:
        return False
    head = json.dumps(doc["months"], separators=(",", ":"), ensure_ascii=False).replace("},{", "},\n{")
    body = json.dumps(doc["brokers"], separators=(",", ":"), ensure_ascii=False).replace("},{", "},\n{")
    path.write_text(f'{{"updated_at":{json.dumps(doc["updated_at"])},\n"months":{head},\n"brokers":{body}}}\n')
    return True


# ═══════════════════════════════════════════════════════════════
# RUN
# ═══════════════════════════════════════════════════════════════

def backfill(session, store, today):
    """Every month the Internet Archive kept (the first copy of a month wins, so months compare as
    first published), then NSE's own file of each year: March where no April copy exists."""
    for fy in range(FIRST_FY, fy_of(today) + 1):
        if fy >= MONTHLY_FROM_FY:
            for r in archived_readings(session, fy):
                no_total = r["month"] in store and store[r["month"]]["total"] is None
                new = add_reading(store, r, replace=no_total)     # a later copy may have the real total
                print(f"  {r['month']} {r['total']:>12,} basis={r['basis']:8} saved={r['modified']} "
                      f"rows={len(r['members'])} {r['evidence']} {'stored' if new else 'already there'} {r['url']}")
        try:
            r = fetch_nse(session, fy)
        except SourceError as e:
            print(f"::warning::FY{fy % 100}: NSE's own file not read: {e}")
            continue
        if r:
            new = add_reading(store, r, replace=r["basis"] != "year_end")
            added = add_missing(store, r) if r["basis"] == "year_end" and not new else []
            print(f"  {r['month']} {r['total']:>12,} basis={r['basis']:8} saved={r['modified']} "
                  f"rows={len(r['members'])} {r['evidence']} {'stored' if new else 'already there'} (NSE, FY{fy % 100})"
                  + (f", added {added}" if added else ""))
    add_lists(store)                     # a page's total may need the list's brokers
    for fy in range(MONTHLY_FROM_FY, PAGES_TO_FY + 1):
        try:
            for r in archived_pages(session, fy, lambda m: store.get(m, {"total": None})["total"] is None):
                new = add_page(store, r)
                print(f"  {r['month']} {r['total']:>12,} basis=page saved={r['modified']} "
                      f"{'stored' if new else 'already there'} {r['url']}")
        except SourceError as e:
            print(f"::warning::FY{fy % 100}: no list of pages: {e}")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--backfill", action="store_true", help="rebuild the past months too")
    ap.add_argument("--check", action="store_true", help="read NSE's current file, write nothing")
    ap.add_argument("--out", default=str(OUT_PATH))
    args = ap.parse_args(argv)
    from curl_cffi import requests as cffi_requests
    session = cffi_requests.Session()
    today = datetime.now(IST).date()
    store = load_store(args.out)
    changed = 0
    if args.backfill:
        before = len(store)
        backfill(session, store, today)
        changed += len(store) - before
    filled = add_lists(store)
    changed += len(filled)
    if filled:
        print(f"From the copied lists: {', '.join(filled)}")
    # April to June: last year's file still gets March; this year's first file comes out in May
    fys = [fy_of(today)] if today.month not in (4, 5, 6) else [fy_of(today) - 1, fy_of(today)]
    failed = None
    for fy in fys:
        try:
            r = fetch_nse(session, fy)
        except SourceError as e:
            failed = str(e)
            print(f"::warning::{e}")
            continue
        if r is None:
            print(f"FY{fy % 100}: no file yet")
            continue
        # a finished year's re-saved file adds March only if it was missed
        new = add_reading(store, r, replace=r["basis"] != "year_end")
        changed += new
        print(f"FY{fy % 100}: {r['month']} ({r['basis']}), {r['total']:,} active clients as filed, "
              f"{len(r['members'])} members listed{', new or revised' if new else ''}")
    if not any(m["source"] != "tradingqna" for m in store.values()):
        raise SourceError("no month read")
    latest = store[max(store)]
    age = (today - date.fromisoformat(latest["as_of"])).days
    overdue = age > DUE_DAYS
    if overdue:
        print(f"::warning::NSE active clients stop at {latest['as_of']}, {age} days ago; has the file moved?")
    if not args.check:
        written = write_if_changed(args.out, document(store, datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")))
        print(f"{args.out}: {'written' if written else 'unchanged'}, {len(store)} months to {latest['month']}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as fh:
            fh.write(f"new_days={changed}\n")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as fh:
            fh.write(f"NSE active clients: {latest['total'] or latest['listed']:,} at {latest['as_of']}; {changed} new or revised month(s)\n")
    # NSE refuses a runner now and then; that matters only once a month is missing
    return 1 if failed and (overdue or args.check) else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SourceError as e:
        print(f"::error::{e}")
        sys.exit(1)
