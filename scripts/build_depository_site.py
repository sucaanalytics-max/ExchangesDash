#!/usr/bin/env python3
"""Build the deploy folder for the Vercel project 'depository-tracking' (AB, 4-5 Dec 2026).

    python3 scripts/build_depository_site.py            # writes deploy/depository-tracking/

A CDSL-only copy of dashboard/ (AB, 5 Dec 2026: "only needs to have the CDSL work"):
  1. The CDSL model (js/35-cdsl*.js, /api/cdsl), the only view (DEPOSITORY_VIEWS), with no pill. The CDSL transaction
     tracker (js/30-brokers.js, /api/brokers?broker=CDSL) shows inside its Transaction income tab (AB, 6 Dec 2026). Exchanges, the other brokers and MTF are left out: their scripts are
     not copied or loaded, index.html loses their markup, and js/99-init.js gets the init() of
     scripts/depository/init.js, which drops the non-CDSL broker views and opens the CDSL model.
  2. No /data proxy and none of the exchange data files: data/ holds only KEEP_DATA, the static files the CDSL model reads
     (the High Beta Market Proxy study, AB 11 Dec 2026).
  3. Only api/brokers.js (set to serve CDSL alone), api/cdsl.js and api/cdsl-defaults.js (the target price Save as default,
     AB 17 Dec 2026); no crons, no cron endpoints, no ignoreCommand (CLI deploys).
Both APIs read Supabase with env BROKERS_SUPABASE_KEY (publishable, read-only). Sign-in middleware is kept as is:
it enforces nothing unless AUTH_REQUIRED=1 (not set: the site is public, AB's choice).
"""
import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'dashboard'
OUT = ROOT / 'deploy' / 'depository-tracking'
INIT = ROOT / 'scripts' / 'depository' / 'init.js'   # the CDSL init(), swapped into js/99-init.js

KEEP_JS = ['00-core.js', '01-data.js', '02-banner-glance.js', '30-brokers.js', '34-brokers-valuation.js',
           '35-cdsl-model.js', '35-cdsl.js',
           '99-init.js']
KEEP_API = ['brokers.js', 'cdsl.js', 'cdsl-defaults.js']   # cdsl-defaults: target price Save as default (AB, 17 Dec 2026)
KEEP_DATA = ['cdsl_high_beta.json', 'cdsl_sellside.json']   # js/35-cdsl.js fetches ./data/<name>
SKIP = {'data', 'js', 'api', '.vercel', 'vercel-ignore-build.sh', 'live.html', 'index.html', 'vercel.json',
        'tusk-exchange-logo.png'}   # the logo: BRAND_HTML replaces it

TITLE = 'Depository Tracking — CDSL'
DESCRIPTION = ('CDSL: driver model of annual issuer charges, transaction, IPO and CAS income, costs and valuation, '
               'and daily transaction revenue.')

BRAND_HTML = ('<div class="sidebar-logo dep-brand" role="img" aria-label="Depository Analytics">'
              '<span class="dep-mark" aria-hidden="true">D</span>'
              '<span class="dep-name" aria-hidden="true">Depository<br>Analytics</span></div>')
SITE_CSS = (
    '.nav-item--glance{display:none!important}'
    '#brokerPill{display:none!important}'   # one view (the CDSL model): no pill
    '.sidebar-logo.dep-brand{gap:14px;padding:18px 18px;background:#0A0A0A;border-top:4px solid var(--color-primary);'
    'border-bottom:0;margin-bottom:var(--space-3)}'
    '.dep-mark{font-family:var(--font-display);font-weight:700;font-size:30px;line-height:1;color:#D7262E}'
    '.dep-name{font-family:var(--font-body);font-weight:700;font-size:15px;line-height:1.25;letter-spacing:.12em;'
    'text-transform:uppercase;color:#FFFFFF}'
    '.dep-section{margin:var(--space-2) var(--space-3) var(--space-2);padding:0 var(--space-3);font-family:var(--font-display);'
    'font-weight:700;font-size:13px;letter-spacing:.14em;color:var(--color-text);border-left:3px solid var(--color-primary)}'
)


def _sub(pattern, repl, text, flags=re.S):
    """re.sub that must match exactly once, so a markup change upstream fails the build instead of passing silently."""
    out, n = re.subn(pattern, repl, text, flags=flags)
    if n != 1:
        raise SystemExit(f'build_depository_site: expected one match for {pattern!r}, found {n}')
    return out


def index_html(src):
    html = _sub(r'<title>.*?</title>', f'<title>{TITLE}</title>', src)
    html = _sub(r'(<meta name="description" content=")[^"]*', r'\g<1>' + DESCRIPTION, html)
    html = _sub(r'(<meta property="og:title" content=")[^"]*', r'\g<1>' + TITLE, html)
    html = _sub(r'(<meta property="og:description" content=")[^"]*', r'\g<1>' + DESCRIPTION, html)
    # The share image is the exchange site's NSE/BSE card: no image here, a text-only card
    html = _sub(r'<meta property="og:image" .*?<meta property="og:image:height"[^>]*>\n', '', html)
    html = _sub(r'(<meta name="twitter:card" content=")summary_large_image', r'\g<1>summary', html)
    html = _sub(r'<meta name="twitter:image"[^>]*>\n', '', html)
    # Exchange pill buttons (NSE, BSE, …): no exchange views here
    html = _sub(r'(<div class="exchange-pill" id="exchangePill">).*?(</div>)', r'\1\2', html)
    # Report / Mobile buttons: exchange PDF reports (js/20-reports.js, not loaded)
    html = _sub(r'\s*<button class="btn-download-pdf".*?</button>\s*<button class="btn-download-mobile".*?</button>',
                '', html)
    # Exchange tab sections; view sections are created at run time (ensureViewSections)
    html = _sub(r'\s*<!-- =+ TAB 1: REVENUE SUMMARY =+ -->.*?(\s*</main>)', r'\1', html)
    # Brand block in place of the Tusk Exchange logo, and a "CDSL" heading over the CDSL model's tabs (AB, 5 Dec 2026)
    html = _sub(r'<div class="sidebar-logo">.*?</div>', BRAND_HTML, html)
    html = _sub(r'(\s*<!-- Exchanges \| Brokers \| MTF)', '\n    <div class="dep-section">CDSL</div>\\1', html)
    # The phone "At a glance" screen covers exchanges only (js/02-banner-glance.js)
    html = _sub(r'(</head>)', '<style>' + SITE_CSS + '</style>\n\\1', html, flags=0)
    # Scripts: CDSL only (34-brokers-valuation.js: the P/E band chart the CDSL Valuation tab reuses)
    tags = re.findall(r'<script src="\./js/([^"]+)"></script>\n?', html)
    if not set(KEEP_JS) <= set(tags):
        raise SystemExit(f'build_depository_site: index.html no longer loads {sorted(set(KEEP_JS) - set(tags))}')
    for name in tags:
        if name not in KEEP_JS:
            html = _sub(r'<script src="\./js/' + re.escape(name) + r'"></script>\n?', '', html, flags=0)
    return html


def vercel_json(cfg):
    cfg.pop('crons', None)
    cfg.pop('ignoreCommand', None)
    cfg.pop('rewrites', None)   # /live (live.html) is gone; no /data proxy
    cfg['functions'] = {k: v for k, v in cfg.get('functions', {}).items() if k in {f'api/{a}' for a in KEEP_API}}
    keep_headers = {f'/api/{a[:-3]}' for a in KEEP_API} | {'/(.*\\.js|.*\\.css|.*\\.html)'}
    cfg['headers'] = [h for h in cfg.get('headers', []) if h['source'] in keep_headers]
    return cfg


def build():
    keep = False
    if OUT.exists():
        vercel_link = OUT / '.vercel'
        keep = vercel_link.exists() and shutil.copytree(vercel_link, OUT.parent / '.vercel-keep', dirs_exist_ok=True)
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    for p in SRC.iterdir():
        if p.name in SKIP:
            continue
        if p.is_dir():
            shutil.copytree(p, OUT / p.name)
        else:
            shutil.copy2(p, OUT / p.name)
    (OUT / 'js').mkdir()
    for name in KEEP_JS:
        shutil.copy2(SRC / 'js' / name, OUT / 'js' / name)
    init = OUT / 'js' / '99-init.js'
    init.write_text(_sub(r'async function init\(\) \{.*?\n\}\n', lambda _: INIT.read_text(), init.read_text()))
    (OUT / 'data').mkdir()
    for name in KEEP_DATA:
        shutil.copy2(SRC / 'data' / name, OUT / 'data' / name)
    (OUT / 'api').mkdir()
    for name in KEEP_API:
        shutil.copy2(SRC / 'api' / name, OUT / 'api' / name)
    # /api/brokers serves CDSL only here: other brokers answer 404 and are left out of the broker list
    api = OUT / 'api' / 'brokers.js'
    api.write_text(_sub(r'const ONLY_BROKERS = null;', "const ONLY_BROKERS = ['CDSL'];", api.read_text(), flags=0))
    (OUT / 'index.html').write_text(index_html((SRC / 'index.html').read_text()))
    cfg = vercel_json(json.loads((SRC / 'vercel.json').read_text()))
    (OUT / 'vercel.json').write_text(json.dumps(cfg, indent=2) + '\n')
    if keep:
        shutil.move(str(OUT.parent / '.vercel-keep'), str(OUT / '.vercel'))
    return OUT


if __name__ == '__main__':
    out = build()
    files = [p for p in out.rglob('*') if p.is_file() and '.vercel' not in p.parts]
    print(f'{out}: {len(files)} files, {sum(p.stat().st_size for p in files) / 1e6:.1f} MB')
