"""
Fail if the JS expiry calendar (const EXPIRY_RULES in dashboard/js/) drifts
from scripts/expiry_calendar.py (the Python source of truth), if the JS holiday
list (const EQUITY_HOLIDAYS) drifts from scripts/trading_calendar.py's, if the JS copy of
MCX's options expiry dates (const MCX_OPTIONS_EXPIRIES) drifts from expiry_calendar.py's or lists
a weekend, a holiday or a month twice, or if the Python
table itself is malformed: per exchange the rules must be sorted, contiguous
(no gap, no overlap), open-ended at both ends, and change only on week edges
(effective_from a Monday, effective_to a Sunday) so every week has exactly one
scheduled expiry day.

Run: python scripts/check_expiry_calendar.py
"""

import re
import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import expiry_calendar as ec
import trading_calendar as tc

# Searched across every dashboard script, so moving EXPIRY_RULES between files is safe
JS_DIR = Path(__file__).parent.parent / "dashboard" / "js"
FIELDS = ("exchange", "effective_from", "effective_to", "weekday")


def js_rules(js: str):
    m = re.search(r"const EXPIRY_RULES\s*=\s*\[(.*?)\];", js, re.S)
    if not m:
        return None
    rules = []
    for body in re.findall(r"\{([^{}]*)\}", m.group(1)):
        rule = {}
        for key, val in re.findall(r"(\w+)\s*:\s*(null|'[^']*'|\"[^\"]*\")", body):
            rule[key] = None if val == "null" else val[1:-1]
        rules.append(rule)
    return rules


def table_problems():
    bad = []
    for r in ec.EXPIRY_RULES:
        if r["weekday"] not in ec.WEEKDAY_NAMES[:5]:
            bad.append(f"{r}: weekday must be Monday–Friday")
        if not r.get("source"):
            bad.append(f"{r['exchange']} {r['effective_from']}: missing source note")
    for ex in sorted({r["exchange"] for r in ec.EXPIRY_RULES}):
        rules = [r for r in ec.EXPIRY_RULES if r["exchange"] == ex]
        if rules[0]["effective_from"] is not None or rules[-1]["effective_to"] is not None:
            bad.append(f"{ex}: first rule must start open (None) and last must end open (None)")
        for r in rules:
            f, t = r["effective_from"], r["effective_to"]
            if f is not None and date.fromisoformat(f).weekday() != 0:
                bad.append(f"{ex}: effective_from {f} is not a Monday")
            if t is not None and date.fromisoformat(t).weekday() != 6:
                bad.append(f"{ex}: effective_to {t} is not a Sunday")
        for a, b in zip(rules, rules[1:]):
            if a["effective_to"] is None or b["effective_from"] is None or (
                    date.fromisoformat(a["effective_to"]) + timedelta(days=1)
                    != date.fromisoformat(b["effective_from"])):
                bad.append(f"{ex}: rules not contiguous at {a['effective_to']} / {b['effective_from']}")
    return bad


def mcx_expiry_problems(js):
    """MCX_OPTIONS_EXPIRIES: sorted weekdays MCX trades, one a month at most, and the JS copy equal"""
    bad = []
    for und, days in ec.MCX_OPTIONS_EXPIRIES.items():
        if list(days) != sorted(set(days)):
            bad.append(f"MCX {und}: expiry dates not sorted or repeated")
        if len({d[:7] for d in days}) != len(days):
            bad.append(f"MCX {und}: two expiries in one month")
        shut = [d for d in days if date.fromisoformat(d).weekday() > 4 or d in tc.MCX_HOLIDAYS]
        if shut:
            bad.append(f"MCX {und}: expiry on a day MCX is closed: {shut}")
    m = re.search(r"const MCX_OPTIONS_EXPIRIES\s*=\s*\{(.*?)\};", js, re.S)
    if not m:
        return bad + ["const MCX_OPTIONS_EXPIRIES not found in dashboard/js/*.js"]
    got = {k: tuple(re.findall(r"'(\d{4}-\d{2}-\d{2})'", v)) for k, v in re.findall(r"(\w+): \[(.*?)\]", m.group(1), re.S)}
    for und in sorted(set(got) | set(ec.MCX_OPTIONS_EXPIRIES)):
        a, b = got.get(und, ()), ec.MCX_OPTIONS_EXPIRIES.get(und, ())
        if a != tuple(b):
            bad.append(f"dashboard/js MCX_OPTIONS_EXPIRIES.{und} != expiry_calendar.py's (differ on {sorted(set(a) ^ set(b))})")
    return bad


def main():
    bad = table_problems()
    got = js_rules("\n".join(p.read_text() for p in sorted(JS_DIR.glob("*.js"))))
    want = [{k: r[k] for k in FIELDS} for r in ec.EXPIRY_RULES]
    if got is None:
        bad.append("const EXPIRY_RULES not found in dashboard/js/*.js")
    elif got != want:
        bad.append("dashboard/js EXPIRY_RULES != expiry_calendar.py EXPIRY_RULES")
        for i in range(max(len(got), len(want))):
            g = got[i] if i < len(got) else None
            w = want[i] if i < len(want) else None
            if g != w:
                bad.append(f"  rule {i}: dashboard/js {g} vs python {w}")
    js = "\n".join(p.read_text() for p in sorted(JS_DIR.glob("*.js")))
    for name in ("EQUITY_HOLIDAYS", "MCX_HOLIDAYS"):
        days = getattr(tc, name)
        m = re.search(rf"const {name}\s*=\s*\[(.*?)\];", js, re.S)
        if not m:
            bad.append(f"const {name} not found in dashboard/js/*.js")
            continue
        js_days = re.findall(r"'(\d{4}-\d{2}-\d{2})'", m.group(1))
        if js_days != list(days):
            missing = sorted(set(days) - set(js_days))
            extra = sorted(set(js_days) - set(days))
            bad.append(f"dashboard/js {name} != trading_calendar.{name} "
                       f"(missing {missing}, extra {extra}{', order differs' if not (missing or extra) else ''})")
    bad += mcx_expiry_problems(js)
    if tc.HOLIDAYS["nse"] != tc.HOLIDAYS["bse"]:
        bad.append("trading_calendar: NSE and BSE holidays differ, but the dashboard keeps one equity list")
    if bad:
        print("Expiry calendar problems:\n  " + "\n  ".join(bad))
        sys.exit(1)
    print(f"Expiry calendar consistent ({len(want)} rules, {len(tc.EQUITY_HOLIDAYS)} holidays checked)")


if __name__ == "__main__":
    main()
