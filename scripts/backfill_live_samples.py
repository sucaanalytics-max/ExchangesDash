#!/usr/bin/env python3
"""Rebuild Supabase live_samples for past sessions from the git history of the
live pollers' per-session files.

The NSE and BSE pollers rewrite dashboard/data/{nse,bse}_live_hourly.json every
5 minutes with that session's samples, and the bots commit it, so the last
commit of each IST day holds the whole session. Those files exist from
16 Oct 2026; before that this repository kept only hourly checkpoints, which are
not samples and are not rebuilt here.

For each exchange and IST day the script reads the newest few commits of that
day, keeps the version whose own "date" is that day (a holiday or a pre-open
commit still carries the previous session) with the most samples, and turns
every sample into a live_samples row exactly as the live writer does
(live_common.live_sample_row), with captured_at from the sample's own
captured_ist and raw left empty (the poller's revenue dict was never committed).
Rows the live writer already stored win: the upsert ignores duplicates.

Read-only by default (prints what it found). Writes only with --apply, through
SUPABASE_URL / SUPABASE_KEY (service-role key), or writes SQL with --sql FILE.

  python3 scripts/backfill_live_samples.py                 # dry run, summary
  python3 scripts/backfill_live_samples.py --sql out.sql   # INSERT ... ON CONFLICT DO NOTHING
  SUPABASE_URL=... SUPABASE_KEY=... python3 scripts/backfill_live_samples.py --apply

The repository must have full history: in a shallow clone run
`git fetch --unshallow --filter=blob:none origin main` first.
"""
import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from live_common import live_sample_row  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
IST = timezone(timedelta(hours=5, minutes=30))
EXCHANGES = ("nse", "bse")
COMMITS_PER_DAY = 3
BATCH = 500
LAST_MINUTE = 435          # 16:30 IST, the pollers' last session minute


def _git(*args):
    return subprocess.run(["git", "-C", str(ROOT), *args], check=True,
                          capture_output=True, text=True).stdout


def commits_by_ist_day(path, ref):
    """{IST date: [commit sha, newest first]} for every commit touching path."""
    days = defaultdict(list)
    for line in _git("log", ref, "--format=%H %ct", "--", path).splitlines():
        sha, ts = line.split()
        day = datetime.fromtimestamp(int(ts), IST).date().isoformat()
        days[day].append(sha)
    return days


def read_version(sha, path):
    try:
        return json.loads(_git("show", f"{sha}:{path}"))
    except (subprocess.CalledProcessError, json.JSONDecodeError):
        return None


def pick_session(day, versions):
    """The version of the day's file that belongs to that day, with the most
    samples; None when no version is that day's session."""
    best = None
    for doc in versions:
        if not isinstance(doc, dict) or doc.get("date") != day:
            continue
        if best is None or len(doc.get("samples") or []) > len(best.get("samples") or []):
            best = doc
    return best


def session_rows(exchange, doc):
    """live_samples rows for one session file, one per distinct elapsed minute
    (the later capture wins, as the live upsert would), session readings only."""
    by_minute = {}
    for s in doc.get("samples") or []:
        if not isinstance(s, dict) or s.get("elapsed_minutes") is None or not s.get("captured_ist"):
            continue
        captured = datetime.fromisoformat(s["captured_ist"])
        # The live writer stores only the session's own readings, 09:15-16:30
        # IST; the first committed file (16 Oct 2026) also carried overnight ones.
        if captured.date().isoformat() != doc["date"] or not 0 <= s["elapsed_minutes"] <= LAST_MINUTE:
            continue
        row = live_sample_row(exchange, doc["date"], doc.get("day_type"), s, None, captured)
        by_minute[row["elapsed_minutes"]] = row
    return [by_minute[m] for m in sorted(by_minute)]


def collect(ref, since=None):
    out = {}
    for ex in EXCHANGES:
        path = f"dashboard/data/{ex}_live_hourly.json"
        for day, shas in sorted(commits_by_ist_day(path, ref).items()):
            if since and day < since:
                continue
            doc = pick_session(day, [read_version(s, path) for s in shas[:COMMITS_PER_DAY]])
            if doc:
                out[(ex, day)] = session_rows(ex, doc)
    return out


def _sql_value(v):
    if v is None:
        return "null"
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("'", "''") + "'"


COLUMNS = ("exchange", "trade_date", "elapsed_minutes", "captured_at", "day_type",
           "total_revenue", "cash_revenue", "options_revenue", "futures_revenue",
           "predicted_eod", "pred_method")


def to_sql(rows):
    stmts = []
    for i in range(0, len(rows), BATCH):
        values = ",\n".join("(" + ", ".join(_sql_value(r.get(c)) for c in COLUMNS) + ")"
                            for r in rows[i:i + BATCH])
        stmts.append(f"insert into public.live_samples ({', '.join(COLUMNS)}) values\n{values}\n"
                     "on conflict (exchange, trade_date, elapsed_minutes) do nothing;")
    return "\n\n".join(stmts) + "\n"


def upsert(rows, url, key):
    for i in range(0, len(rows), BATCH):
        req = urllib.request.Request(
            f"{url.rstrip('/')}/rest/v1/live_samples?on_conflict=exchange,trade_date,elapsed_minutes",
            data=json.dumps(rows[i:i + BATCH], allow_nan=False).encode(), method="POST",
            headers={"apikey": key, "Authorization": f"Bearer {key}",
                     "Content-Type": "application/json",
                     "Prefer": "resolution=ignore-duplicates,return=minimal"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            if not 200 <= resp.status < 300:
                raise RuntimeError(f"live_samples upsert answered {resp.status}")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--ref", default="origin/main")
    ap.add_argument("--since", help="first IST date to rebuild (YYYY-MM-DD)")
    ap.add_argument("--sql", help="write INSERT statements to this file")
    ap.add_argument("--apply", action="store_true", help="upsert through SUPABASE_URL / SUPABASE_KEY")
    args = ap.parse_args(argv)

    if _git("rev-parse", "--is-shallow-repository").strip() == "true":
        sys.exit("shallow clone: run `git fetch --unshallow --filter=blob:none origin main` first")

    sessions = collect(args.ref, args.since)
    rows = [r for k in sorted(sessions) for r in sessions[k]]
    for ex in EXCHANGES:
        days = sorted(d for e, d in sessions if e == ex)
        n = sum(len(sessions[(ex, d)]) for d in days)
        span = f"{days[0]} to {days[-1]}" if days else "none"
        print(f"{ex}: {len(days)} sessions, {n} samples ({span})")

    if args.sql:
        Path(args.sql).write_text(to_sql(rows))
        print(f"wrote {args.sql}")
    if args.apply:
        url, key = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_KEY", "")
        if not url or not key:
            sys.exit("--apply needs SUPABASE_URL and SUPABASE_KEY")
        upsert(rows, url, key)
        print(f"upserted {len(rows)} rows (existing rows kept)")


if __name__ == "__main__":
    main()
