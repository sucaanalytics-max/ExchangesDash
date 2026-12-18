"""
Fail if the JS take rates in dashboard/api/revenue.js drift from
scripts/take_rates.py (derived from scripts/fee_register.py, the single
source of every rate), or if the fee register itself is malformed (gaps or
overlaps in a statutory chain, unknown basis, no open-ended current rule).

Run: python scripts/check_take_rates.py
"""

import re
import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import fee_register
import take_rates as tr

JS_FILE = Path(__file__).parent.parent / "dashboard" / "api" / "revenue.js"

EXPECTED = {
    "TR_FUT_NSE":  tr.NSE_TR_FUT,
    "TR_OPT_NSE":  tr.NSE_TR_OPT,
    "TR_CASH_NSE": tr.NSE_TR_CASH,
}


def bse_table(js):
    """revenue.js's BSE_RATES: [(from | None, opt %, cash %)], or None."""
    m = re.search(r"const BSE_RATES\s*=\s*\[(.*?)\];", js, re.S)
    if not m:
        return None
    rows = re.findall(r"\{\s*from:\s*(null|'(\d{4}-\d{2}-\d{2})'),\s*opt:\s*([\d.]+),\s*cash:\s*([\d.]+)\s*\}",
                      m.group(1))
    return [(d or None, float(o), float(c)) for _, d, o, c in rows]


def check_bse_table(js):
    """Problems with revenue.js's dated BSE table against fee_register.pricing_rule:
    each entry must hold on its first day and on the day before the next entry,
    and the entries' dates must be exactly the dates the standard BSE rates change."""
    bad = []
    table = bse_table(js)
    if not table:
        return ["BSE_RATES: not found in revenue.js"]
    want_dates = sorted({c["effective_from"] for c in fee_register.pricing_meta("BSE")["changes"]
                         if c["product"] in ("opt", "cash")})
    got_dates = [d for d, _, _ in table[1:]]
    if table[0][0] is not None:
        bad.append("BSE_RATES: first entry must have from: null")
    if got_dates != want_dates:
        bad.append(f"BSE_RATES: change dates {got_dates} != fee register {want_dates}")
    for i, (frm, opt, cash) in enumerate(table):
        days = [frm or "2000-01-01"]
        if i + 1 < len(table) and table[i + 1][0]:
            days.append((date.fromisoformat(table[i + 1][0]) - timedelta(days=1)).isoformat())
        for d in days:
            for prod, pct in (("opt", opt), ("cash", cash)):
                want = fee_register.pricing_rate("BSE", prod, d)
                if abs(pct / 100 * 2 - want) > 1e-12:
                    bad.append(f"BSE_RATES {prod} on {d}: revenue.js {pct / 100 * 2:.4e} != fee register {want:.4e}")
    if fee_register.pricing_rate("BSE", "fut", "2000-01-01") or fee_register.forward_rule("BSE", "fut")["rate_per_cr_per_side"]:
        bad.append("BSE futures now carry a fee: add them to revenue.js")
    return bad


def main():
    js = JS_FILE.read_text()
    bad = [f"fee_register: {p}" for p in fee_register.validate()]
    bad += check_bse_table(js)
    for name, want in EXPECTED.items():
        m = re.search(rf"const {name}\s*=\s*([\d.]+)\s*/\s*100\s*\*\s*2\s*;", js)
        if not m:
            bad.append(f"{name}: not found in {JS_FILE.name}")
            continue
        got = float(m.group(1)) / 100 * 2
        if abs(got - want) > 1e-12:
            bad.append(f"{name}: revenue.js {got:.4e} != take_rates.py {want:.4e}")
    if bad:
        print("Take-rate drift:\n  " + "\n  ".join(bad))
        sys.exit(1)
    print(f"Take rates consistent ({len(EXPECTED)} NSE + {len(bse_table(js))} dated BSE entries checked); "
          f"fee register valid ({len(fee_register.RULES)} rules)")


if __name__ == "__main__":
    main()
