#!/usr/bin/env python3
"""Daily ADR card for the CIO: NSE, BSE and MCX on one image.

Reads the dashboard JSON that ExchangesDash's pipelines publish (the same
figures as the dashboard's Revenue Summary, Total segment, at today's rates):
  dashboard/data/{ex}_enriched_data.json  -> same-weekday 3 / 10 averages, 20 / 45 day averages
  dashboard/data/{ex}_dashboard_data.json -> daily_all for Last 10 and the Mon-Fri week

Re-run:
  python3 -I adr_daily.py --repo /path/to/ExchangesDash --out /path/to/adr_YYYY-MM-DD.png
Writes the PNG (Playwright Chromium) and the HTML beside it, and prints a JSON
summary (dates per exchange, stale flags) on stdout.
"""
import argparse
import datetime as dt
import html
import json
import os
import sys

EXCHANGES = [("nse", "NSE"), ("bse", "BSE"), ("mcx", "MCX")]
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]
MINUS = "−"


def load(repo, name):
    with open(os.path.join(repo, "dashboard", "data", name)) as f:
        return json.load(f)


def expiry_dates(repo, exchange, daily):
    """Each week's benchmark expiry from scripts/expiry_calendar.py, moved to the
    previous trading day when the scheduled day did not trade."""
    if exchange == "MCX":
        return set()
    sys.path.insert(0, os.path.join(repo, "scripts"))
    import expiry_calendar as ec  # noqa: E402
    traded = sorted(r["date"] for r in daily)
    tset = set(traded)
    out = set()
    weeks = {}
    for iso in traded:
        d = dt.date.fromisoformat(iso)
        weeks.setdefault(d.isocalendar()[:2], []).append(d)
    for days in weeks.values():
        monday = days[0] - dt.timedelta(days=days[0].weekday())
        wd = ec.expiry_weekday(exchange, monday)
        if wd is None:
            continue
        sched = monday + dt.timedelta(days=wd)
        cands = [d for d in days if d <= sched]
        if sched.isoformat() in tset:
            out.add(sched.isoformat())
        elif cands and sched <= dt.date.fromisoformat(traded[-1]):
            out.add(max(cands).isoformat())
    return out


def pct(cur, base):
    return (cur - base) / base if base else None


def fmt_pct(p):
    if p is None:
        return "—"
    v = round(p * 100)
    if v == 0:
        return "0%"
    return ("+" if v > 0 else MINUS) + f"{abs(v)}%"


def tone(p):
    if p is None or round(p * 100) == 0:
        return "flat"
    return "up" if p > 0 else "down"


def chip(p, extra=""):
    return f'<span class="chip {tone(p)}">{fmt_pct(p)}{extra}</span>'


def avg(vals):
    return sum(vals) / len(vals) if vals else None


def exchange_block(repo, key, name):
    dash = load(repo, f"{key}_dashboard_data.json")
    enr = load(repo, f"{key}_enriched_data.json")["summary_total"]
    daily = [r for r in dash["daily_all"] if r.get("total_rev") is not None]
    last = daily[-1]
    wd = last["day"]
    dow = enr["day_of_week"][wd]
    wk = enr["weekly"]

    # Last 5 as the latest session of each weekday (Mon-Fri), and the week before it
    latest_by_day, prev_by_day = {}, {}
    for r in reversed(daily):
        if r["day"] not in WEEKDAYS:
            continue
        if r["day"] not in latest_by_day:
            latest_by_day[r["day"]] = r
        elif r["day"] not in prev_by_day:
            prev_by_day[r["day"]] = r
    l5 = avg([r["total_rev"] for r in latest_by_day.values()])
    p5 = avg([r["total_rev"] for r in prev_by_day.values()])
    trailing5 = avg([r["total_rev"] for r in daily[-5:]])
    l10 = avg([r["total_rev"] for r in daily[-10:]])
    l20 = wk["last20"]["value"]
    l45 = wk["last45"]["value"]
    exp = expiry_dates(repo, name, daily)

    def count_exp(rows):
        return sum(1 for r in rows if r["date"] in exp)

    week_rows = list(latest_by_day.values())
    return {
        "name": name,
        "date": last["date"],
        "day": wd,
        "latest": dow["latest"],
        "avg3": dow["avg_3d"], "avg10": dow["avg_10d"],
        "do3": pct(dow["latest"], dow["avg_3d"]), "do10": pct(dow["latest"], dow["avg_10d"]),
        "last_is_expiry": last["date"] in exp,
        "l5": l5, "p5": wk["prev5"]["value"], "wow": wk["last5"]["wow"], "trailing5": trailing5,
        "l10": l10, "l20": l20, "l45": l45,
        "exp5": count_exp(week_rows), "exp5t": count_exp(daily[-5:]), "expp5": count_exp(daily[-10:-5]),
        "exp10": count_exp(daily[-10:]), "exp20": count_exp(daily[-20:]), "exp45": count_exp(daily[-45:]),
        "bars": [{"date": r["date"], "day": r["day"][:2], "v": r["total_rev"], "exp": r["date"] in exp}
                 for r in daily[-10:]],
        "dashboard_l5": wk["last5"]["value"],
    }


def num(v, dp=1):
    return "—" if v is None else f"{v:,.{dp}f}"


def fmt_ledger_pct(p):
    """Period Ledger: whole numbers, no plus sign, minus on falls; '—' when missing."""
    if p is None:
        return "—"
    v = round(p * 100)
    return f"{v}%" if v != 0 else "0%"


def badge(p):
    cls = "neu" if p is None or round(p * 100) == 0 else ("pos" if p > 0 else "neg")
    return f'<td class="bdg {cls}">{fmt_ledger_pct(p)}</td>'


def panel(b):
    d = dt.date.fromisoformat(b["date"])
    plural = b["day"] + "s"
    show_exp = b["name"] != "MCX"
    exp_flag = '<span class="evt">expiry</span>' if b["last_is_expiry"] else ""
    ex_hdr = "<th scope=\"col\">Expiries</th>" if show_exp else ""

    def ex_td(n):
        return f'<td class="num exp">{n}</td>' if show_exp else ""

    l5 = b["trailing5"]
    rows = [
        f'<tr class="cur"><td class="lbl strong">Last 5 Days</td><td class="num">{num(l5, 2)}</td>'
        f'{badge(b["wow"])}{badge(pct(l5, b["l45"]))}{ex_td(b["exp5t"])}</tr>',
        f'<tr><td class="lbl">Prev 5 Days</td><td class="num">{num(b["p5"], 2)}</td><td></td><td></td>{ex_td(b["expp5"])}</tr>',
        f'<tr><td class="lbl">Last 10 Days</td><td class="num">{num(b["l10"], 2)}</td><td></td><td></td>{ex_td(b["exp10"])}</tr>',
        f'<tr><td class="lbl">Last 20 Days</td><td class="num">{num(b["l20"], 2)}</td><td></td><td></td>{ex_td(b["exp20"])}</tr>',
        f'<tr><td class="lbl">Last 45 Days</td><td class="num">{num(b["l45"], 2)}</td><td></td><td></td>{ex_td(b["exp45"])}</tr>',
        f'<tr><td class="lbl">Mon–Fri Avg (Latest)</td><td class="num">{num(b["l5"], 2)}</td><td></td><td></td>{ex_td(b["exp5"])}</tr>',
    ]
    return f"""
<section class="panel">
  <div class="band"><span class="band-title">{b['name']}</span><span class="band-unit">Total Revenue · ₹ Cr · daily avg · at today's rates</span></div>
  <table class="wire">
    <thead><tr><th scope="col" class="first">Week&gt;&gt;</th><th scope="col">Val (In Cr)</th><th scope="col">Do 3D</th><th scope="col">Do 10D</th></tr></thead>
    <tbody>
      <tr class="main"><td class="lbl">{b['day']} <span class="dt">{d.day} {d.strftime('%b')}</span>{exp_flag}</td><td class="num">{num(b['latest'])}</td>{badge(b['do3'])}{badge(b['do10'])}</tr>
      <tr class="detail"><td class="lbl">Average of last 3 {plural}</td><td class="num">{num(b['avg3'])}</td><td></td><td></td></tr>
      <tr class="detail"><td class="lbl">Average of last 10 {plural}</td><td class="num">{num(b['avg10'])}</td><td></td><td></td></tr>
    </tbody>
  </table>
  <table class="period">
    <thead><tr><th scope="col" class="first">Week&gt;&gt;</th><th scope="col">Val (In Cr)</th><th scope="col">WoW</th><th scope="col">vs 45D</th>{ex_hdr}</tr></thead>
    <tbody>{''.join(rows)}</tbody>
  </table>
</section>"""


CSS = """
@import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;700&family=IBM+Plex+Sans+Condensed:wght@400;500;700&display=swap');
:root{--bg:#f7f7f5;--card:#fff;--border:#d9d9d4;--muted:#686b72;--primary:#bd1117;--ink:#16181d;--head:#050505;--grid:#e31b23;
--cell:#333;--strong:#151515;--detail:#4d4d4d;--rule:#eef0f3;--pos:#08711e;--posbg:#c6efce;--neg:#a30c15;--negbg:#ffc7ce;--neubg:#eee;--warn:#a56000}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);font-family:'IBM Plex Sans',Arial,sans-serif;color:var(--ink)}
.wrap{width:1240px;padding:16px;background:var(--bg)}
.title{background:var(--ink);color:#fff;display:flex;justify-content:space-between;align-items:baseline;padding:8px 14px;border-bottom:3px solid var(--primary)}
.title h1{margin:0;font-size:15px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.title .sub{font-size:11px;opacity:.75;letter-spacing:.02em}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:12px}
.panel{background:var(--card);border:1px solid var(--border)}
.band{background:var(--primary);color:#fff;padding:6px 12px;display:flex;gap:10px;align-items:baseline}
.band-title{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.band-unit{font-size:11px;opacity:.75;letter-spacing:.02em}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th{background:var(--head);color:#fff;border:1px solid var(--grid);font-weight:500;text-align:center}
.wire{font-family:'IBM Plex Sans Condensed','Arial Narrow',Arial,sans-serif;border-bottom:2px solid var(--border)}
.wire th{font-size:12px;height:28px;padding:3px 6px;line-height:1.1}
.wire td{font-size:13px;line-height:1.18;padding:3px 6px}
.wire tr.main td{height:30px;padding-top:7px}
.wire tr.main .lbl{font-weight:700;color:var(--strong)}
.wire tr.detail td{height:23px;padding:2px 6px}
.wire tr.detail .lbl{color:var(--detail)}
.wire tr.detail:last-child td{padding-bottom:8px}
.dt{font-weight:400;color:var(--muted);font-size:12px;margin-left:2px}
.evt{display:inline-block;margin-left:6px;font-size:9px;font-weight:700;color:var(--warn);border:1px solid var(--warn);border-radius:2px;padding:0 3px;letter-spacing:.02em;vertical-align:2px}
.period th{font-size:12px;padding:3px 4px;line-height:1.6}
.period td{font-size:12px;line-height:1.6;padding:4px 8px;border-bottom:1px solid var(--rule);color:var(--cell)}
.period tr:last-child td{border-bottom:0}
.num{text-align:right;color:var(--cell)}
.lbl{color:var(--cell);white-space:nowrap}.lbl.strong{font-weight:700;color:var(--strong)}
.exp{text-align:center;color:var(--cell)}
.first{width:auto}
td.bdg{text-align:center;font-weight:700;letter-spacing:.01em;border:1px solid var(--grid);width:62px}
td.bdg.pos{color:var(--pos);background:var(--posbg)}td.bdg.neg{color:var(--neg);background:var(--negbg)}td.bdg.neu{color:var(--cell);background:var(--neubg)}
.wire td.bdg{font-size:13px}
.foot{margin-top:10px;font-size:11px;color:var(--muted);line-height:1.5}
"""


def page(blocks):
    dates = sorted({b["date"] for b in blocks})
    head_date = dt.date.fromisoformat(dates[-1])
    notes = []
    for b in blocks:
        if b["date"] != dates[-1]:
            notes.append(f"{b['name']}'s latest published day is {b['date']}; its figures are as of then.")
    foot = ("Every figure is a daily average of total transaction revenue (₹ Cr, all segments), each day priced at today's fee rates, "
            "as on the ExchangesDash Revenue Summary. Do 3D / Do 10D: the latest day vs the average of the last 3 / 10 of the same weekday (which includes it). "
            "WoW: Last 5 Days vs Prev 5 Days. vs 45D: Last 5 Days vs Last 45 Days. Expiries: weekly index expiry days in the window. "
            "Muhurat and DR-test sessions are excluded.")
    if notes:
        foot += "<br>" + " ".join(html.escape(n) for n in notes)
    return f"""<!doctype html><html><head><meta charset="utf-8"><title>Exchange ADR</title><style>{CSS}</style></head>
<body><div class="wrap">
<div class="title"><h1>Exchange ADR · {head_date.strftime('%A')} {head_date.day} {head_date.strftime('%B %Y')}</h1><span class="sub">NSE · BSE · MCX · ₹ Cr · daily avg</span></div>
<div class="grid">{''.join(panel(b) for b in blocks)}</div>
<div class="foot">{foot}</div>
</div></body></html>"""


def render_png(html_path, png_path):
    """Screenshot with Playwright (Node; Chromium preinstalled in the cloud container)."""
    import subprocess
    js = ("const {chromium}=require('playwright');(async()=>{const b=await chromium.launch();"
          "const p=await b.newPage({viewport:{width:1200,height:800},deviceScaleFactor:2});"
          "await p.goto('file://'+process.argv[1]);await p.evaluate(()=>document.fonts.ready);await (await p.$('.wrap')).screenshot({path:process.argv[2]});"
          "await b.close();})().catch(e=>{console.error(e);process.exit(1)});")
    subprocess.run(["node", "-e", js, os.path.abspath(html_path), os.path.abspath(png_path)], check=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--out", required=True, help="PNG path")
    a = ap.parse_args()
    blocks = [exchange_block(a.repo, k, n) for k, n in EXCHANGES]
    html_path = os.path.splitext(a.out)[0] + ".html"
    with open(html_path, "w") as f:
        f.write(page(blocks))
    render_png(html_path, a.out)
    r = lambda p: None if p is None else round(p * 100)
    print(json.dumps({b["name"]: {"date": b["date"], "day": b["day"], "expiry_day": b["last_is_expiry"],
                                  "latest_cr": round(b["latest"], 1), "do3d_pct": r(b["do3"]), "do10d_pct": r(b["do10"]),
                                  "last5_cr": round(b["trailing5"], 2), "wow_pct": r(b["wow"]),
                                  "vs45d_pct": r(pct(b["trailing5"], b["l45"]))} for b in blocks}, indent=1))


if __name__ == "__main__":
    main()
