"""
Fail if the dated take-rate tables in dashboard/api/revenue.js drift from
scripts/fee_register.py (the single source of every rate; pricing_rule is the
rate each trade date is priced at), or if the fee register itself is malformed
(gaps or overlaps in a statutory chain, unknown basis, no open-ended current rule).

Run: python scripts/check_take_rates.py
"""

import re
import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import fee_register

JS_FILE = Path(__file__).parent.parent / "dashboard" / "api" / "revenue.js"
EXCHANGES = ("nse", "bse")


def rate_table(js, ex):
    """revenue.js's RATES[ex]: [(from | None, {fut, opt, cash} one-side %)], or None."""
    m = re.search(r"const RATES\s*=\s*\{(.*?)\n\};", js, re.S)
    t = m and re.search(rf"\b{ex}:\s*\[(.*?)\]", m.group(1), re.S)
    if not t:
        return None
    rows = re.findall(r"\{\s*from:\s*(null|'(\d{4}-\d{2}-\d{2})'),\s*fut:\s*([\d.]+),"
                      r"\s*opt:\s*([\d.]+),\s*cash:\s*([\d.]+)\s*\}", t.group(1))
    return [(d or None, {"fut": float(f), "opt": float(o), "cash": float(c)}) for _, d, f, o, c in rows]


def check_rate_table(js, ex):
    """Problems with revenue.js's dated table for `ex` against fee_register.pricing_rule:
    each entry must hold on its first day and on the day before the next entry,
    and the entries' dates must be exactly the dates the exchange's standard rates change."""
    name, EX = f"RATES.{ex}", ex.upper()
    table = rate_table(js, ex)
    if not table:
        return [f"{name}: not found in revenue.js"]
    bad = []
    want_dates = sorted({c["effective_from"] for c in fee_register.pricing_meta(EX)["changes"]})
    got_dates = [d for d, _ in table[1:]]
    if table[0][0] is not None:
        bad.append(f"{name}: first entry must have from: null")
    if got_dates != want_dates:
        bad.append(f"{name}: change dates {got_dates} != fee register {want_dates}")
    for i, (frm, pcts) in enumerate(table):
        days = [frm or "2000-01-01"]
        if i + 1 < len(table) and table[i + 1][0]:
            days.append((date.fromisoformat(table[i + 1][0]) - timedelta(days=1)).isoformat())
        for d in days:
            for prod in fee_register.PRODUCTS:
                got, want = pcts[prod] / 100 * 2, fee_register.pricing_rate(EX, prod, d)
                if abs(got - want) > 1e-12:
                    bad.append(f"{name} {prod} on {d}: revenue.js {got:.4e} != fee register {want:.4e}")
    return bad


def main():
    js = JS_FILE.read_text()
    bad = [f"fee_register: {p}" for p in fee_register.validate()]
    for ex in EXCHANGES:
        bad += check_rate_table(js, ex)
    if bad:
        print("Take-rate drift:\n  " + "\n  ".join(bad))
        sys.exit(1)
    counts = " + ".join(f"{len(rate_table(js, ex))} {ex.upper()}" for ex in EXCHANGES)
    print(f"Take rates consistent ({counts} dated entries checked); "
          f"fee register valid ({len(fee_register.RULES)} rules)")


if __name__ == "__main__":
    main()
