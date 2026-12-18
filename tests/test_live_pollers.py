"""The live pollers' parsers: F&O contract counts beside turnover and premium.

Fixtures are rows of NSE's getMarketTurnoverSummary and BSE's MTurnover/w as
they came back on 9 Dec 2026 (live-sources.yml), trimmed to the fields read."""

import importlib.util
import json
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

# The pollers import curl_cffi at module level; tests never touch the network.
# Another test may already have put a stub in sys.modules (find_spec raises on
# one), and the BSE poller opens a Session at import, so the stub needs one.
if "curl_cffi" not in sys.modules and importlib.util.find_spec("curl_cffi") is None:
    stub = types.ModuleType("curl_cffi")
    stub.requests = types.SimpleNamespace()
    sys.modules["curl_cffi"] = stub
_cffi = sys.modules.get("curl_cffi")   # None: the real package, not imported yet
if _cffi is not None and not hasattr(_cffi.requests, "Session"):
    _cffi.requests.Session = lambda: types.SimpleNamespace(headers={})

import bse_live_poller as bse   # noqa: E402
import live_common as lc        # noqa: E402
import nse_live_poller as nse   # noqa: E402

TS = "2026-12-09 15:14:02"
NSE_ROWS = {
    "equityDerivatives": [
        {"instrument": "Index Futures", "value": 83183368078, "premiumTurnover": 0, "volume": 46820, "mktTimeStamp": TS},
        {"instrument": "Stock Futures", "value": 553708004841.2, "premiumTurnover": 0, "volume": 803411, "mktTimeStamp": TS},
        {"instrument": "Index Options", "value": 390565603733.25, "premiumTurnover": 390565603733.25, "volume": 49710960, "mktTimeStamp": TS},
        {"instrument": "Stock Options", "value": 82215275945.7, "premiumTurnover": 82215275945.7, "volume": 5923061, "mktTimeStamp": TS},
        {"instrument": "Total", "value": 1109672252598.15, "volume": 56484252, "mktTimeStamp": TS},
    ],
    "equities": [{"instrument": "Equity", "value": 1126236908907.1, "volume": 4345398545, "mktTimeStamp": "2026-12-09 15:13:32"}],
}

BSE_ROWS = {"Data": [
    {"HeaderName": "Equity", "Volume": "53,04,99,601", "Turnover": "9,325.18", "PermiumTurnover": "-", "Ason": "09/12/26 | 15:13 IST"},
    {"HeaderName": "Derivatives", "Volume": "12,54,75,694", "Turnover": "2,12,70,154.34", "PermiumTurnover": "44,471.26",
     "Ason": "09/12/26 | 15:12 IST"},
]}


class FakeSession:
    def __init__(self, payload):
        self.payload = payload

    def get(self, *args, **kwargs):
        body = json.dumps(self.payload)
        return types.SimpleNamespace(status_code=200, text=body, json=lambda: json.loads(body))


def nse_parse(rows):
    with mock.patch("builtins.print"):
        return nse.fetch_live_turnover(FakeSession({"data": rows}))


def bse_parse(payload):
    with mock.patch.object(bse, "_get", return_value=payload), mock.patch("builtins.print"):
        return bse.fetch_turnover()


def without(rows, instrument, key):
    """A copy of the NSE rows with `key` dropped from one instrument's row."""
    out = json.loads(json.dumps(rows))
    for r in out["equityDerivatives"]:
        if r["instrument"] == instrument:
            r.pop(key)
    return out


class NseContracts(unittest.TestCase):
    def test_counts_per_instrument_and_totals(self):
        r = nse_parse(NSE_ROWS)
        self.assertEqual((r["if_contracts"], r["sf_contracts"], r["io_contracts"], r["so_contracts"]),
                         (46820, 803411, 49710960, 5923061))
        self.assertEqual(r["opt_contracts"], 49710960 + 5923061)
        self.assertEqual(r["fut_contracts"], 46820 + 803411)
        # the four instruments add up to NSE's own F&O total row
        self.assertEqual(r["fo_contracts"], 56484252)
        # turnover and premium as before
        self.assertEqual((r["options_premium"], r["trade_date"]), (round(39056.56 + 8221.53, 2), "2026-12-09"))

    def test_a_missing_count_is_null_never_zero(self):
        r = nse_parse(without(NSE_ROWS, "Stock Futures", "volume"))
        self.assertIsNone(r["sf_contracts"])
        self.assertIsNone(r["fut_contracts"])
        self.assertIsNone(r["fo_contracts"])               # a total with a missing part is no total
        self.assertEqual(r["opt_contracts"], 49710960 + 5923061)
        r = nse_parse({"equityDerivatives": [], "equities": NSE_ROWS["equities"]})
        self.assertEqual([r[k] for k in lc.CONTRACT_FIELDS], [None, None, None])
        self.assertTrue(r["has_data"])                      # cash alone still counts as data


class BseContracts(unittest.TestCase):
    def test_derivatives_volume_is_the_f_and_o_count(self):
        r = bse_parse(BSE_ROWS)
        # the Derivatives row's Volume, not Equity's (shares)
        self.assertEqual((r["fo_contracts"], r["opt_contracts"], r["fut_contracts"]), (125475694, 125475694, None))
        self.assertEqual(r["options_premium"], 44471.26)

    def test_not_posted_is_null(self):
        payload = json.loads(json.dumps(BSE_ROWS))
        payload["Data"][1].update(Volume="-", PermiumTurnover="-")
        r = bse_parse(payload)
        self.assertIsNone(r["fo_contracts"])
        self.assertIsNone(r["opt_contracts"])
        self.assertTrue(r["options_pending"])


class ContractCount(unittest.TestCase):
    def test_forms(self):
        cases = {"12,54,75,694": 125475694, 46820: 46820, 46820.0: 46820, "0": 0, 0: 0,
                 "-": None, "": None, None: None, "n/a": None, -5: None, float("nan"): None, True: None}
        for raw, want in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(lc.contract_count(raw), want)

    def test_sum_counts(self):
        self.assertEqual(lc.sum_counts(1, 2, 3), 6)
        self.assertEqual(lc.sum_counts(0, 0), 0)
        self.assertIsNone(lc.sum_counts(1, None))


class BseSessionRates(unittest.TestCase):
    """BSE's fee change of 1 Jan 2027 applies from that trade date: a late poll of
    31 Dec 2026 keeps that day's rates (options ₹3,250, cash ₹375 per Cr per side)."""

    def test_session_rates_follow_the_trade_date(self):
        self.assertEqual(bse.trade_date_iso("31/12/26"), "2026-12-31")
        self.assertIsNone(bse.trade_date_iso(""))
        self.assertAlmostEqual(bse.session_rates("31/12/26")["opt"], 0.00065)
        self.assertAlmostEqual(bse.session_rates("31/12/26")["cash"], 0.000075)
        self.assertAlmostEqual(bse.session_rates("01/01/27")["opt"], 0.00071)
        self.assertAlmostEqual(bse.session_rates("01/01/27")["cash"], 0.00006)


class NseSessionRates(unittest.TestCase):
    """NSE polls are priced at their trade date's standard rates (the live ISO date
    or the historical files' dd-Mon-YYYY), so a future fee change applies from its date."""

    def test_session_rates_follow_the_trade_date(self):
        import fee_register as fr
        from test_fee_pricing import future_nse_rule
        self.assertAlmostEqual(nse.session_rates("2026-12-18")["opt"], fr.fraction(3553))
        with future_nse_rule(frm="2027-07-01", rate=3600):
            self.assertAlmostEqual(nse.session_rates("2027-06-30")["opt"], fr.fraction(3553))
            self.assertAlmostEqual(nse.session_rates("2027-07-01")["opt"], fr.fraction(3600))
            self.assertAlmostEqual(nse.session_rates("01-Jul-2027")["opt"], fr.fraction(3600))
            self.assertAlmostEqual(nse.session_rates("30-Jun-2027")["opt"], fr.fraction(3553))
            self.assertAlmostEqual(nse.session_rates("2027-07-01")["cash"], fr.fraction(307))

    def test_a_poll_is_priced_at_its_trade_date(self):
        import fee_register as fr
        from test_fee_pricing import future_nse_rule

        def dated(d):
            rows = json.loads(json.dumps(NSE_ROWS).replace("2026-12-09", d))
            return nse_parse(rows)
        with future_nse_rule(frm="2027-07-01", rate=3600):
            jun, jul = dated("2027-06-30"), dated("2027-07-01")
        self.assertEqual((jun["trade_date"], jul["trade_date"]), ("2027-06-30", "2027-07-01"))
        self.assertAlmostEqual(jun["take_rate_options"], fr.fraction(3553))
        self.assertAlmostEqual(jul["take_rate_options"], fr.fraction(3600))
        self.assertAlmostEqual(jul["options_revenue"], round(jul["options_premium"] * fr.fraction(3600), 4), places=3)
        self.assertAlmostEqual(jul["cash_revenue"], jun["cash_revenue"])


if __name__ == "__main__":
    unittest.main()
