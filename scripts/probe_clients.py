"""Temporary: what the Internet Archive holds of NSE's Report 1C pages and files for the missing months."""
import json, os, re, sys, time
from urllib.parse import quote
from curl_cffi import requests
s = requests.Session(); os.makedirs("probe", exist_ok=True)
def get(u, tries=3):
    for i in range(tries):
        try:
            r = s.get(u, impersonate="chrome", timeout=60)
            if r.status_code in (200, 404): return r
            e = f"HTTP {r.status_code}"
        except Exception as x: e = str(x)[:100]
        time.sleep(4 * (i + 1))
    print("  !", e, u[:150], flush=True)
def cdx(q):
    r = get("https://web.archive.org/cdx/search/cdx?" + q + "&output=json&fl=timestamp,original,statuscode,mimetype,digest,length")
    try: return json.loads(r.content)[1:]
    except Exception: return []
want = {"2020-10": ("20201108", "20201206"), "2020-11": ("20201207", "20210107"), "2020-12": ("20210108", "20210206"),
        "2021-12": ("20220108", "20220206"), "2023-01": ("20230207", "20230309"), "2023-02": ("20230309", "20230409"),
        "2024-02": ("20240308", "20240407"), "2024-04": ("20240508", "20240608"), "2024-07": ("20240807", "20240908"),
        "2025-04": ("20250507", "20250606"), "2025-05": ("20250607", "20250707")}
rows = []
for host in ("www1", "www", "archives", "nsearchives", "static"):
    for path in ("invest/content/arbitration_reports/", "invest/content/", "content/assist/isc_", "miscellaneous/ArbitrationReports/"):
        x = cdx(f"url={host}.nseindia.com/{path}&matchType=prefix&filter=urlkey:.*1c.*")
        print(host, path, len(x), flush=True); rows += x; time.sleep(1.5)
json.dump(rows, open("probe/cdx.json", "w"))
seen = set()
for m, (a, b) in want.items():
    hit = sorted({(t, o, c, mt, l) for t, o, c, mt, d, l in rows if a <= t[:8] <= b})
    print("==", m, len(hit), flush=True)
    for t, o, c, mt, l in hit:
        print("  ", t, o[-95:], c, mt, l)
        if (t, o) in seen or c not in ("200", "-"): continue
        seen.add((t, o))
        r = get(f"https://web.archive.org/web/{t}id_/{o}", 2)
        if r is None: continue
        sv = re.search(r"/web/(\d{14})", str(r.url)); sv = sv and sv.group(1)
        txt = r.text if b"<" in r.content[:200] else ""
        tot = re.findall(r"(?is)active client.{0,200}?(\d[\d,]{6,})", txt)[:2]
        print("     ->", r.status_code, "served", sv, len(r.content), r.headers.get("x-archive-orig-last-modified"), tot, flush=True)
        open(f"probe/{m}_{t}_{sv}_{re.sub(r'[^A-Za-z0-9.]+','_',o)[-50:]}", "wb").write(r.content); time.sleep(1.5)
