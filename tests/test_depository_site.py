"""The CDSL-only depository-tracking build (scripts/build_depository_site.py): what it keeps and drops."""
import importlib.util
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('build_depository_site', ROOT / 'scripts' / 'build_depository_site.py')
site = importlib.util.module_from_spec(spec)
spec.loader.exec_module(site)


class DepositorySiteTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.html = site.index_html((ROOT / 'dashboard' / 'index.html').read_text())
        cls.cfg = site.vercel_json(json.loads((ROOT / 'dashboard' / 'vercel.json').read_text()))

    def test_loads_only_cdsl_scripts(self):
        self.assertEqual(re.findall(r'<script src="\./js/([^"]+)"', self.html), site.KEEP_JS)

    def test_no_exchange_markup(self):
        for marker in ('id="tab-revenue"', 'data-exchange="nse"', 'btn-download-pdf', 'id="tab-competition"'):
            self.assertNotIn(marker, self.html)
        self.assertIn('id="mainContent"', self.html)
        self.assertIn(f'<title>{site.TITLE}</title>', self.html)
        self.assertIn('#brokerPill{display:none!important}', self.html)   # no P&L model / Transaction tracker pills
        self.assertNotIn('exchangesdash.vercel.app', self.html)   # no exchange share image

    def test_vercel_config(self):
        self.assertNotIn('crons', self.cfg)
        self.assertNotIn('rewrites', self.cfg)   # no /data proxy, no /live
        self.assertEqual(sorted(self.cfg['functions']), ['api/brokers.js', 'api/cdsl-defaults.js', 'api/cdsl.js'])
        self.assertTrue(all('trigger' not in h['source'] and '/data' not in h['source'] for h in self.cfg['headers']))

    def test_build_swaps_in_the_cdsl_init_only(self):
        out = site.build() / 'js' / '99-init.js'
        js = out.read_text()
        self.assertEqual(js.count('async function init()'), 1)
        self.assertIn('DEPOSITORY_VIEWS', js)
        self.assertIn("const DEPOSITORY_VIEWS = ['cdsl-model'];", js)   # the tracker sits inside Transaction income
        self.assertIn('function startDashboard()', js)   # the main site's load check, unchanged
        self.assertFalse((out.parent.parent / 'tusk-exchange-logo.png').exists())
        data = out.parent.parent / 'data'
        self.assertEqual(sorted(f.name for f in data.iterdir()), sorted(site.KEEP_DATA))   # only the CDSL model's static files
        for name in site.KEEP_DATA:
            self.assertIn(f"'./data/{name}'", (ROOT / 'dashboard' / 'js' / '35-cdsl.js').read_text())

    def test_brokers_api_cdsl_only(self):
        src = (ROOT / 'dashboard' / 'api' / 'brokers.js').read_text()
        self.assertEqual(src.count('const ONLY_BROKERS = null;'), 1)   # the line the build rewrites


if __name__ == '__main__':
    unittest.main()
