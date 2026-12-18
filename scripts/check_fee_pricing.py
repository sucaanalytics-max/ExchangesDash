"""
Fail if any published NSE/BSE revenue is not at standard rates for its own
date (scripts/fee_register.py pricing_rule): every day before 1 Jan 2027 at
the rules in force on 31 Dec 2026 (BSE options 3,250 / cash 375 ₹/Cr per
side), every day from 1 Jan 2027 at the rule in force that day (BSE options
3,550 / cash 300). So a fee change can show only from its effective date.

Checks, naming every offending date:
  rows      each daily_all and special_sessions row: every revenue field equals
            turnover × its date's rate (4-decimal rounding)
  periods   quarterly / monthly / weekly revenue equals the sum of its rows
  live      {nse,bse}_live.json: the latest poll's revenue at its trade date's rate
  dates     the register's rates on fixed dates either side of the change

Run: python scripts/check_fee_pricing.py [--exchange nse|bse] [data_dir ...]
     (default: both exchanges; dashboard/data and data, the committed files).
     exchange-update.yml runs it after each pipeline, before the commit, so a
     mis-priced row is never published.
"""

import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import fee_register  # noqa: E402

ROOT = Path(__file__).parent.parent
DEFAULT_DIRS = [ROOT / "dashboard" / "data", ROOT / "data"]
TOL = 0.00015      # ₹ Cr: one 4-decimal rounding step and a half
PERIOD_TOL = 0.02  # ₹ Cr: sums of rounded rows, rounded again

# ₹/Cr per side the register must give on these dates (fut, opt, cash)
EXPECTED_ON = {
    "BSE": {"2023-06-01": (0, 3250, 375), "2026-12-31": (0, 3250, 375),
            "2027-01-01": (0, 3550, 300), "2027-06-01": (0, 3550, 300)},
    "NSE": {"2023-06-01": (183, 3553, 307), "2026-12-31": (183, 3553, 307),
            "2027-01-01": (183, 3553, 307), "2027-06-01": (183, 3553, 307)},
}


def _n(row, key):
    return float(row.get(key) or 0)


def expected_revenue(exchange, row):
    """{field: ₹ Cr} a row of `exchange` dated row['date'] should carry, with
    the pipelines' own formulas and rounding."""
    r = fee_register.pricing_rates(exchange, row["date"])
    if exchange == "BSE":
        fut, opt = _n(row, "futures_turnover") * r["fut"], _n(row, "options_premium_turnover") * r["opt"]
        out = {"fut_rev": round(fut, 4), "opt_rev": round(opt, 4), "fo_rev": round(fut + opt, 4)}
    else:
        i, s = _n(row, "if_turnover") * r["fut"], _n(row, "sf_turnover") * r["fut"]
        io, so = _n(row, "io_premium") * r["opt"], _n(row, "so_premium") * r["opt"]
        out = {"if_rev": round(i, 4), "sf_rev": round(s, 4), "fut_rev": round(i + s, 4),
               "io_rev": round(io, 4), "so_rev": round(so, 4), "opt_rev": round(io + so, 4),
               "fo_rev": round(i + s + io + so, 4)}
    out["cash_rev"] = round(_n(row, "cash_traded_value") * r["cash"], 4)
    out["total_rev"] = round(out["fo_rev"] + out["cash_rev"], 4)
    return out


def check_rows(exchange, rows, where=""):
    """Problems: rows whose revenue is not at their date's standard rates."""
    bad = []
    for row in rows:
        want = expected_revenue(exchange, row)
        off = {k: (row.get(k), v) for k, v in want.items() if abs(_n(row, k) - v) > TOL}
        if off:
            bad.append(f"{where}{exchange} {row['date']}: {off}")
    return bad


def _week(d):
    dt = datetime.strptime(d, "%Y-%m-%d")
    return (dt - timedelta(days=dt.weekday())).strftime("%Y-%m-%d")


PERIODS = (("quarterly", "quarter", lambda r: r["fy_quarter"]),
           ("monthly", "month", lambda r: r["fy_month"]),
           ("weekly", "week", lambda r: _week(r["date"])))


def check_periods(exchange, doc, where=""):
    """Problems: period revenue that is not the sum of its daily_all rows."""
    bad = []
    rows = doc.get("daily_all") or []
    for key, label, of in PERIODS:
        sums = {}
        for r in rows:
            s = sums.setdefault(of(r), {})
            for f in ("opt_rev", "fut_rev", "cash_rev", "total_rev"):
                s[f] = s.get(f, 0) + _n(r, f)
        for p in doc.get(key) or []:
            got = sums.get(p.get(label))
            if got is None:
                continue
            off = {f: (p.get(f), round(v, 4)) for f, v in got.items()
                   if f in p and abs(_n(p, f) - v) > PERIOD_TOL}
            if off:
                bad.append(f"{where}{exchange} {key} {p.get(label)}: {off}")
    return bad


def live_trade_date(exchange, rev):
    t = (rev.get("trade_date") or "").strip()
    if not t:
        return None
    try:
        return (datetime.strptime(t, "%d/%m/%y") if exchange == "BSE"
                else datetime.strptime(t[:10], "%Y-%m-%d")).strftime("%Y-%m-%d")
    except ValueError:
        return None


def check_live(exchange, live, where=""):
    """Problems: the latest poll's revenue not at its trade date's rates."""
    rev = (live or {}).get("revenue") or {}
    d = live_trade_date(exchange, rev)
    if not rev.get("has_data") or not d:
        return []
    r = fee_register.pricing_rates(exchange, d)
    if exchange == "BSE":
        want = {"cash_revenue": _n(rev, "equity_turnover") * r["cash"],
                "options_revenue": _n(rev, "options_premium") * r["opt"]}
    else:
        want = {"futures_revenue": _n(rev, "futures_turnover") * r["fut"],
                "options_revenue": _n(rev, "options_premium") * r["opt"],
                "cash_revenue": _n(rev, "cash_traded_value") * r["cash"]}
    # Live inputs are rounded to 2 decimals before they are written: allow that
    off = {k: (rev.get(k), round(v, 4)) for k, v in want.items() if abs(_n(rev, k) - v) > 0.002}
    return [f"{where}{exchange} live {d}: {off}"] if off else []


def check_dates():
    """Problems: the register's standard rates on the fixed dates."""
    bad = []
    for ex, dates in EXPECTED_ON.items():
        for d, want in dates.items():
            got = tuple(fee_register.pricing_rule(ex, p, d)["rate_per_cr_per_side"]
                        for p in ("fut", "opt", "cash"))
            if got != want:
                bad.append(f"{ex} standard rates on {d}: {got} != {want} (fut, opt, cash)")
    return bad


def check_dir(data_dir, exchanges=("bse", "nse")):
    """(problems, rows checked) for the files in one data directory."""
    bad, n = [], 0
    for ex in exchanges:
        path = data_dir / f"{ex}_dashboard_data.json"
        if ex == "nse" and not path.exists():
            path = data_dir / "dashboard_data.json"   # data/'s NSE copy
        if path.exists():
            doc = json.loads(path.read_text())
            rows = (doc.get("daily_all") or []) + (doc.get("special_sessions") or [])
            n += len(rows)
            where = f"{path.relative_to(ROOT) if path.is_relative_to(ROOT) else path}: "
            bad += check_rows(ex.upper(), rows, where)
            bad += check_periods(ex.upper(), doc, where)
        live = data_dir / f"{ex}_live.json"
        if live.exists():
            bad += check_live(ex.upper(), json.loads(live.read_text()), f"{live.name}: ")
    return bad, n


def main(argv):
    exchanges = ("bse", "nse")
    if "--exchange" in argv:
        i = argv.index("--exchange")
        exchanges = (argv[i + 1].lower(),)
        argv = argv[:i] + argv[i + 2:]
    dirs = [Path(a) for a in argv] or DEFAULT_DIRS
    bad, n = check_dates(), 0
    for d in dirs:
        b, k = check_dir(d, exchanges)
        bad += b
        n += k
    if bad:
        print(f"Fee pricing errors ({len(bad)}):\n  " + "\n  ".join(bad[:50]))
        sys.exit(1)
    meta = fee_register.pricing_meta("BSE")
    print(f"Fee pricing consistent: {n} rows at their date's standard rates "
          f"(as charged from {meta['as_charged_from']}; BSE changes: "
          + ", ".join(f"{c['product']} {c['from_rate']}→{c['to_rate']} from {c['effective_from']}"
                      for c in meta["changes"]) + ")")


if __name__ == "__main__":
    main(sys.argv[1:])
