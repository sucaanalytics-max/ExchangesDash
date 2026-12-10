"""Futures against cash (scripts/futures_basis.py) and its tab (dashboard/js/27-basis.js).

NSE's F&O and cash bhavcopies, ban list and corporate actions parsed from tiny fixtures; the
basis, the Nifty's, a holder's swap gain and the calendar term on round numbers; each rule and
what blocks it (ban lists, dividends, days to expiry); the store, the run with the network faked,
the file rewritten only on a change; the workflow wiring; and the tab's helpers in Node."""

import csv
import io
import json
import tempfile
import unittest
import zipfile
from datetime import date, datetime, timezone
from pathlib import Path

from helpers import NODE, ROOT, js_eval

import futures_basis as fb

COLS = ["TradDt", "BizDt", "Sgmt", "Src", "FinInstrmTp", "FinInstrmId", "ISIN", "TckrSymb", "SctySrs",
        "XpryDt", "FininstrmActlXpryDt", "StrkPric", "OptnTp", "FinInstrmNm", "OpnPric", "HghPric", "LwPric",
        "ClsPric", "LastPric", "PrvsClsgPric", "UndrlygPric", "SttlmPric", "OpnIntrst", "ChngInOpnIntrst",
        "TtlTradgVol", "TtlTrfVal", "TtlNbOfTxsExctd", "SsnId", "NewBrdLotQty", "Rmks"]
D = "2026-12-04"


def make_zip(rows, name="x.csv"):
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=COLS, extrasaction="ignore")
    w.writeheader()
    for r in rows:
        w.writerow({c: r.get(c, "") for c in COLS})
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr(name, buf.getvalue())
    return out.getvalue()


def fo(tp, sym, xp, close, und="", vol="10", oi="500", lot="100", d=D):
    return {"TradDt": d, "FinInstrmTp": tp, "TckrSymb": sym, "XpryDt": xp, "ClsPric": close,
            "UndrlygPric": und, "TtlTradgVol": vol, "OpnIntrst": oi, "NewBrdLotQty": lot}


def cm(sym, close, series="EQ", d=D):
    return {"TradDt": d, "TckrSymb": sym, "SctySrs": series, "ClsPric": close}


FO_DAY = [
    fo("STF", "MCX", "2026-12-29", "1010", "1001"),
    fo("STF", "MCX", "2027-01-26", "1015", "1001"),
    fo("STF", "MCX", "2026-12-04", "1000.5", "1001"),     # expires on the day: not the near future
    fo("STO", "MCX", "2026-12-29", "20"),                  # an option: left out
    fo("STF", "INFY", "2026-12-29", "1500"),               # not in the group: left out
    fo("IDF", "NIFTY", "2026-12-29", "25843.6", "25698.9"),
    fo("IDF", "BANKNIFTY", "2026-12-29", "60000", "59900"),
]
CM_DAY = [cm("MCX", "1000"), cm("MCX", "998", "BE"), cm("BSE", "4121.4"), cm("INFY", "1490")]


class Parse(unittest.TestCase):
    def test_fo_keeps_the_groups_stock_futures_and_the_nifty(self):
        td, out = fb.parse_fo(make_zip(FO_DAY))
        self.assertEqual(td, D)
        self.assertEqual(sorted(out), ["MCX", "NIFTY"])
        self.assertEqual([r[0] for r in out["MCX"]], ["2026-12-04", "2026-12-29", "2027-01-26"])
        self.assertEqual(out["MCX"][1], ("2026-12-29", 1010.0, 10, 500, 100, 1001.0))
        self.assertEqual(out["NIFTY"][0][5], 25698.9)

    def test_an_unpublished_count_is_null(self):
        _, out = fb.parse_fo(make_zip([fo("STF", "MCX", "2026-12-29", "1010", vol="", oi="0")]))
        self.assertEqual(out["MCX"][0][2:4], (None, 0))

    def test_cm_keeps_the_eq_close(self):
        td, out = fb.parse_cm(make_zip(CM_DAY))
        self.assertEqual((td, out), (D, {"MCX": 1000.0, "BSE": 4121.4}))

    def test_day_rows_take_the_cash_close_and_the_first_expiry_after_the_day(self):
        _, f = fb.parse_fo(make_zip(FO_DAY))
        _, c = fb.parse_cm(make_zip(CM_DAY))
        rows = fb.day_rows(D, f, c)
        self.assertEqual(rows, [
            [D, "NIFTY", 25698.9, 25843.6, "2026-12-29", None, None, 10, 500, 100],
            [D, "MCX", 1000.0, 1010.0, "2026-12-29", 1015.0, "2027-01-26", 10, 500, 100],
        ])      # BSE has a cash close but no future: left out

    def test_ban_list(self):
        self.assertEqual(fb.parse_ban("Securities in Ban For Trade Date 04-DEC-2026:\n1,AMBUJACEM\n2,MCX\n"),
                         ("2026-12-04", ["AMBUJACEM", "MCX"]))
        self.assertEqual(fb.parse_ban("Securities in Ban For Trade Date 07-DEC-2026:\r\n"), ("2026-12-07", []))
        self.assertEqual(fb.parse_ban("Securities in Ban For Trade Date 07-DEC-2026:\n1,NIL\n"), ("2026-12-07", []))

    def test_dividends(self):
        items = [
            {"symbol": "HDFCAMC", "series": "EQ", "subject": "Dividend - Rs 54 Per Share", "exDate": "05-Jun-2026"},
            {"symbol": "ANGELONE", "series": "EQ", "subject": "Interim Dividend - Re 1 Per Share", "exDate": "21-Jul-2026"},
            {"symbol": "CAMS", "series": "EQ",
             "subject": "Final Dividend - Rs 10 Per Share / Special Dividend - Rs 5.50 Per Share", "exDate": "10-Jul-2026"},
            {"symbol": "BSE", "series": "EQ",
             "subject": "Face Value Split (Sub-Division) - From Rs 10/- Per Share To Rs 2/- Per Share / Dividend - Rs 3 Per Share",
             "exDate": "01-Aug-2026"},
            {"symbol": "MCX", "series": "EQ", "subject": "Dividend", "exDate": "28-Aug-2026"},
            {"symbol": "ANANDRATHI", "series": "EQ", "subject": "Bonus 1:1", "exDate": "03-Jun-2026"},
            {"symbol": "INFY", "series": "EQ", "subject": "Dividend - Rs 20 Per Share", "exDate": "01-Jun-2026"},
        ]
        got = {d["symbol"]: (d["ex_date"], d["amount"]) for d in fb.parse_dividends(items)}
        self.assertEqual(got, {"HDFCAMC": ("2026-06-05", 54.0), "ANGELONE": ("2026-07-21", 1.0),
                               "CAMS": ("2026-07-10", 15.5), "BSE": ("2026-08-01", 3.0),
                               "MCX": ("2026-08-28", None)})


def row(sym, S, F1, e1, F2=None, e2=None, d=D):
    return [d, sym, S, F1, e1, F2, e2, 100, 1000, 50]


NIFTY = row("NIFTY", 25000, 25125, "2027-01-03")      # 30 days: +0.5 % → 6.083 % a year


class Metrics(unittest.TestCase):
    N_ANN = fb.nifty_ann(NIFTY)

    def m(self, r, divs=(), ban_today=False, ban_next=False):
        return fb.metrics(r, self.N_ANN, list(divs), ban_today, ban_next)

    def test_nifty_basis(self):
        self.assertAlmostEqual(self.N_ANN, 0.005 * 365 / 30)

    def test_rich_basis_is_a_carry_signal(self):
        # 30 days, +1.0 % → 12.17 % a year, 6.08 points above the Nifty
        m = self.m(row("HDFCAMC", 1000, 1010, "2027-01-03", 1020, "2027-01-31"))
        self.assertEqual((m["tau1"], m["tau2"]), (30, 58))
        self.assertAlmostEqual(m["carry"], 0.01)
        self.assertAlmostEqual(m["ann"], round(0.01 * 365 / 30, 5))
        self.assertAlmostEqual(m["excess"], round(0.01 * 365 / 30 - self.N_ANN, 5))
        self.assertAlmostEqual(m["rev_gain"], round(-0.01 + self.N_ANN * 30 / 365 - 0.003, 6))
        self.assertAlmostEqual(m["fwd12"], round((1020 / 1010 - 1) * 365 / 28, 5))
        self.assertAlmostEqual(m["term"], round(m["fwd12"] - m["ann"], 5), places=4)
        self.assertEqual([s["kind"] for s in m["signals"] if s["status"] == "signal"], ["carry"])

    def test_cheap_future_is_a_swap(self):
        # 1 % below cash with the Nifty's 0.5 % carry: 1 + 0.5 − 0.3 = 1.2 % for a holder
        m = self.m(row("KFINTECH", 1000, 990, "2027-01-03"))
        self.assertAlmostEqual(m["rev_gain"], 0.012, places=6)
        self.assertEqual(m["signals"], [{"kind": "swap", "status": "signal", "why": []}])

    def test_a_small_discount_is_not_enough(self):
        # 0.2 % below cash: 0.2 + 0.5 − 0.3 = 0.4 % < 0.5 %
        self.assertEqual(self.m(row("KFINTECH", 1000, 998, "2027-01-03"))["signals"], [])

    def test_ban_lists_block(self):
        r = row("KFINTECH", 1000, 990, "2027-01-03")
        self.assertEqual(self.m(r, ban_today=True)["signals"][0],
                         {"kind": "swap", "status": "blocked", "why": ["in the day's ban list"]})
        self.assertEqual(self.m(r, ban_next=True)["signals"][0]["why"], ["in the next session's ban list"])
        self.assertEqual(self.m(r, ban_next=None)["signals"][0]["status"], "signal")   # not posted yet

    def test_a_dividend_before_expiry_is_added_and_blocks(self):
        div = {"symbol": "KFINTECH", "ex_date": "2026-12-20", "amount": 12.0, "subject": "Dividend - Rs 12 Per Share"}
        m = self.m(row("KFINTECH", 1000, 990, "2027-01-03"), [div])
        self.assertAlmostEqual(m["carry"], (990 + 12) / 1000 - 1)
        self.assertEqual(m["div_before_expiry"], 12.0)
        # the dividend makes up the discount: no swap
        self.assertEqual(m["signals"], [])
        # one going ex on the trade date itself is already out of the price
        m = self.m(row("KFINTECH", 1000, 990, "2027-01-03"), [{**div, "ex_date": D}])
        self.assertIsNone(m["div_before_expiry"])
        m = self.m(row("KFINTECH", 1000, 980, "2027-01-03"), [div])
        self.assertEqual(m["signals"][0]["why"], ["dividend before expiry"])

    def test_close_to_expiry(self):
        m = self.m(row("KFINTECH", 1000, 990, "2026-12-08"))      # 4 days
        self.assertEqual(m["signals"][0]["why"], ["under 5 days to expiry"])
        m = self.m(row("HDFCAMC", 1000, 1005, "2026-12-18"))      # 14 days, 13 % a year: rich but late
        self.assertEqual(m["signals"][0]["kind"], "carry")
        self.assertIn("outside 20–40 days", m["signals"][0]["why"][0])

    def test_calendar_watch(self):
        # near month rich (12.2 % a year), next adds 2.6 % a year: term −9.6 points
        m = self.m(row("360ONE", 1000, 1010, "2027-01-03", 1012, "2027-01-31"))
        cal = [s for s in m["signals"] if s["kind"] == "calendar"]
        self.assertEqual(cal, [{"kind": "calendar", "status": "signal", "why": []}])
        div = {"symbol": "360ONE", "ex_date": "2027-01-15", "amount": 7.5, "subject": "Interim Dividend - Rs 7.50 Per Share"}
        cal = [s for s in self.m(row("360ONE", 1000, 1010, "2027-01-03", 1012, "2027-01-31"), [div])["signals"]
               if s["kind"] == "calendar"]
        self.assertEqual(cal[0]["why"], ["dividend before the next expiry"])


class Calendar(unittest.TestCase):
    def test_trading_days_skip_weekends_and_holidays(self):
        self.assertEqual(fb.trading_days(date(2026, 12, 28), 3), ["2026-12-23", "2026-12-24", "2026-12-28"])
        self.assertEqual(fb.next_trading_day("2026-12-24"), "2026-12-28")     # 25 Dec holiday, weekend
        self.assertEqual(fb.next_trading_day("2026-12-04"), "2026-12-07")


def store_with(*days):
    store = {"days": {"fields": fb.DAY_FIELDS, "rows": []}, "bans": {}, "unavailable": []}
    for rows in days:
        fb.add_day(store, rows)
    return store


NOW = datetime(2026, 12, 7, 15, 40, tzinfo=timezone.utc)


class Build(unittest.TestCase):
    def setUp(self):
        d1, d2 = "2026-12-03", "2026-12-04"
        self.store = store_with(
            [row("NIFTY", 25000, 25125, "2027-01-03", d=d1), row("KFINTECH", 1000, 990, "2027-01-03", d=d1),
             row("HDFCAMC", 1000, 1010, "2027-01-03", d=d1)],
            [row("NIFTY", 25000, 25125, "2027-01-03", d=d2), row("KFINTECH", 1000, 985, "2027-01-03", d=d2),
             row("HDFCAMC", 1000, 1001, "2027-01-03", d=d2)])
        self.store["bans"] = {d1: [], d2: ["KFINTECH"]}
        self.out = fb.build(self.store, {"ok": True, "checked_at": None, "error": None, "events": []}, NOW, "2026-12-07")

    def test_latest_session(self):
        o = self.out
        self.assertEqual((o["trade_date"], o["next_session"]), ("2026-12-04", "2026-12-07"))
        self.assertEqual([m["symbol"] for m in o["names"]], ["HDFCAMC", "KFINTECH"])      # GROUP order
        self.assertEqual(o["names"][1]["label"], "KFin Tech")
        self.assertEqual(o["names"][1]["signals"][0]["status"], "blocked")
        self.assertIn({"symbol": "BSE", "label": "BSE"}, o["not_in_fo"])
        self.assertEqual(o["nifty"]["tau"], 30)
        self.assertEqual(o["ban"], {"date": "2026-12-04", "group": ["KFINTECH"], "known": True,
                                    "next": {"date": "2026-12-07", "posted": False, "group": []}})
        self.assertEqual(o["generated_at"], "2026-12-07T15:40:00Z")

    def test_the_day_before_sees_the_next_sessions_ban(self):
        # 3 Dec's KFin swap held, but KFin was banned on 4 Dec, so it is blocked and not listed
        sig = self.out["signals"]
        self.assertEqual([{k: e[k] for k in ("symbol", "kind", "first", "last", "sessions", "expiry", "tau1")} for e in sig],
                         [{"symbol": "HDFCAMC", "kind": "carry", "first": "2026-12-03", "last": "2026-12-03",
                           "sessions": 1, "expiry": "2027-01-03", "tau1": 31}])
        self.assertAlmostEqual(sig[0]["first_value"], (0.01 * 365 / 31) - 0.005 * 365 / 31, places=4)

    def test_series(self):
        s = self.out["series"]
        self.assertEqual(s["dates"], ["2026-12-03", "2026-12-04"])
        self.assertEqual(sorted(s["names"]), ["HDFCAMC", "KFINTECH"])
        self.assertEqual(len(s["names"]["KFINTECH"]["rev_gain"]), 2)
        self.assertEqual((s["names"]["KFINTECH"]["tau1"], s["nifty_tau"]), ([31, 30], [31, 30]))

    def test_written_only_on_a_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "f.json"
            self.assertTrue(fb.write_if_changed(self.out, None, p))
            prev = json.loads(p.read_text())
            later = {**self.out, "generated_at": "2026-12-08T00:40:00Z",
                     "dividends": {**self.out["dividends"], "checked_at": "2026-12-08T00:40:00Z"}}
            self.assertFalse(fb.write_if_changed(later, prev, p))
            self.store["bans"]["2026-12-07"] = []
            changed = fb.build(self.store, self.out["dividends"], NOW, "2026-12-07")
            self.assertTrue(fb.write_if_changed(changed, prev, p))
            self.assertTrue(json.loads(p.read_text())["ban"]["next"]["posted"])


class Tracker(unittest.TestCase):
    D1, D2, E, NEXT = "2026-12-03", "2026-12-04", "2026-12-29", "2027-01-26"
    DIVS = {"ok": True, "checked_at": None, "error": None, "events": []}

    def store(self, with_expiry=True, kfin_on_expiry=True):
        d1, d2, e, nx = self.D1, self.D2, self.E, self.NEXT
        days = [
            # Nifty +0.5 % to the expiry both days; KFin's future 1 % below cash (a swap), HDFC AMC's and
            # 360 ONE's 1 % above (carry), 360 ONE's next month adding little (calendar)
            [row("NIFTY", 25000, 25125, e, d=d1), row("KFINTECH", 1000, 990, e, d=d1),
             row("HDFCAMC", 1000, 1010, e, d=d1), row("360ONE", 1000, 1010, e, 1012, nx, d=d1)],
            [row("NIFTY", 25000, 25125, e, d=d2), row("KFINTECH", 1010, 1001, e, d=d2),
             row("HDFCAMC", 1005, 1012, e, d=d2), row("360ONE", 1002, 1011, e, 1013, nx, d=d2)],
        ]
        if with_expiry:
            on_e = [row("NIFTY", 25500, 25600, nx, d=e), row("HDFCAMC", 1030, 1040, nx, d=e),
                    row("360ONE", 1005, 1011, nx, d=e)]
            days.append(on_e + ([row("KFINTECH", 1020, 1025, nx, d=e)] if kfin_on_expiry else []))
        return store_with(*days)

    def trades(self, store, next_day="2026-12-30"):
        out = fb.build(store, self.DIVS, NOW, next_day)["tracker"]
        return out, {(t["symbol"], t["kind"]): t for t in out["trades"]}

    def test_contract_close(self):
        r = row("MCX", 1000, 1010, self.E, 1020, self.NEXT, d=self.D1)
        self.assertEqual([fb.contract_close(r, x) for x in (self.E, self.NEXT, "2027-02-23")], [1010, 1020, None])
        # on the expiry day the expiring future settles at the cash close
        self.assertEqual(fb.contract_close(row("MCX", 1005, 1011, self.NEXT, d=self.E), self.E), 1005)

    def test_position_gain(self):
        entry = {"S": 1000, "F": 990, "F2": 1000, "nifty_ann": 0.073}
        # swap at expiry (future = cash, wherever the price went): the 1 % discount, 100 days at 7.3 %, less 0.3 %
        self.assertAlmostEqual(fb.position_gain("swap", entry, 1005, 1005, None, 100, 0)[0], 0.01 + 0.02 - 0.003)
        # a dividend gone ex meanwhile is forgone by the swap and received by the carry
        self.assertAlmostEqual(fb.position_gain("swap", entry, 995, 995, None, 0, 5)[0], 0.01 - 0.005 - 0.003)
        carry = {"S": 1000, "F": 1010, "nifty_ann": 0.073}
        self.assertEqual(tuple(round(x, 6) for x in fb.position_gain("carry", carry, 990, 995, None, 50, 4)),
                         (0.009, 0.01))
        # calendar: short the near at 990, long the next at 1000; near 980, next 995: +10 − 5 on 990
        self.assertAlmostEqual(fb.position_gain("calendar", entry, None, 980, 995, 10, 0)[0], 5 / 990 - fb.CAL_COSTS)

    def test_closed_trades_end_at_what_they_locked(self):
        out, t = self.trades(self.store())
        self.assertEqual(sorted(t), [("360ONE", "calendar"), ("360ONE", "carry"), ("HDFCAMC", "carry"), ("KFINTECH", "swap")])
        k = t[("KFINTECH", "swap")]
        self.assertEqual((k["signal"], k["expiry"], k["status"], k["marked"], k["live"], k["days_left"]),
                         (self.D1, self.E, "closed", self.E, False, 0))
        sig, late = k["entries"]["signal"], k["entries"]["late"]
        # 1 % below cash + 0.5 % of carry − 0.3 %: locked at the entry, and so at expiry
        self.assertEqual((sig["date"], sig["S"], sig["F"], sig["days"]), (self.D1, 1000, 990, 26))
        self.assertAlmostEqual(sig["locked"], 0.012)
        self.assertAlmostEqual(sig["locked_ann"], round(0.012 * 365 / 26, 5))
        self.assertAlmostEqual(sig["now"], 0.012)
        self.assertEqual(sig["result"], sig["now"])
        # a day late: 9 below 1010, the Nifty's 0.5 % over 25 days
        self.assertEqual((late["date"], late["S"], late["F"]), (self.D2, 1010, 1001))
        self.assertAlmostEqual(late["locked"], 9 / 1010 + 0.005 - 0.003, places=6)
        self.assertAlmostEqual(late["now"], late["locked"], places=6)
        h = t[("HDFCAMC", "carry")]["entries"]["signal"]
        self.assertEqual((h["locked"], h["bench_locked"], h["now"], h["bench_now"], h["result"]), (0.01, 0.005, 0.01, 0.005, 0.005))
        c = t[("360ONE", "calendar")]
        self.assertEqual(c["expiry2"], self.NEXT)
        self.assertIsNone(c["entries"]["signal"]["locked"])
        self.assertAlmostEqual(c["entries"]["signal"]["now"], ((1010 - 1005) + (1011 - 1012)) / 1010 - fb.CAL_COSTS, places=6)
        rec = out["record"]["all"]["swap"]
        self.assertEqual((rec["signal"]["n"], rec["signal"]["gained"], rec["signal"]["median"]), (1, 1, 0.012))
        self.assertEqual(out["record"]["live"]["swap"]["signal"], {"n": 0, "gained": 0, "median": None, "worst": None})
        self.assertEqual((out["live_from"], out["from"], out["trades_from"], out["costs"]),
                         (fb.LIVE_FROM, self.D1, self.D1, {"swap": 0.003, "calendar": 0.0015}))

    def test_the_list_keeps_open_trades_and_recent_signals(self):
        open_store = self.store(with_expiry=False)
        fb.add_day(open_store, [row("NIFTY", 25000, 25125, self.E, d="2026-12-07")])
        closed_store = self.store()
        fb.add_day(closed_store, [row("NIFTY", 25500, 25600, self.NEXT, d="2026-12-30")])
        old = fb.SIGNAL_SESSIONS
        fb.SIGNAL_SESSIONS = 1
        try:
            out, t = self.trades(open_store, "2026-12-08")
            closed, _ = self.trades(closed_store, "2026-12-31")
        finally:
            fb.SIGNAL_SESSIONS = old
        self.assertEqual(out["trades_from"], "2026-12-07")
        self.assertEqual(({x["status"] for x in t.values()}, len(t)), ({"open"}, 4))   # older signals, still open: kept
        # closed and signalled before the window: off the list, still in the record; only HDFC AMC's
        # January carry, signalled on the expiry day (1 % over 28 days), is listed
        self.assertEqual([(x["symbol"], x["kind"], x["signal"], x["status"]) for x in closed["trades"]],
                         [("HDFCAMC", "carry", self.E, "open")])
        self.assertEqual(closed["record"]["all"]["swap"]["signal"]["n"], 1)

    def test_open_trades_are_marked_at_the_latest_close(self):
        _, t = self.trades(self.store(with_expiry=False), "2026-12-07")
        k = t[("KFINTECH", "swap")]
        self.assertEqual((k["status"], k["marked"], k["days_left"]), ("open", self.D2, 25))
        sig = k["entries"]["signal"]
        # unwound at 4 Dec's close: cash up 10, future up 11, a day of carry, less costs
        self.assertAlmostEqual(sig["now"], (1000 - 1010 + 1001 - 990) / 1000 + (0.005 * 365 / 26) / 365 - 0.003, places=6)
        self.assertIsNone(sig["result"])
        self.assertAlmostEqual(sig["locked"], 0.012)

    def test_a_signal_at_the_last_close_waits_for_the_next(self):
        store = self.store(with_expiry=False)
        store["days"]["rows"] = [r for r in store["days"]["rows"] if r[0] == self.D1]
        _, t = self.trades(store, self.D2)
        self.assertEqual(t[("KFINTECH", "swap")]["entries"]["late"], {"date": self.D2, "pending": True})

    def test_an_expiry_without_its_close_is_missing(self):
        store = self.store(kfin_on_expiry=False)
        fb.add_day(store, [row("NIFTY", 25500, 25600, self.NEXT, d="2026-12-30")])
        out, t = self.trades(store, "2026-12-31")
        k = t[("KFINTECH", "swap")]
        self.assertEqual((k["status"], k["marked"], k["entries"]["signal"]["result"]), ("missing", self.D2, None))
        self.assertEqual(out["record"]["all"]["swap"]["signal"]["n"], 0)


class FakeResp:
    def __init__(self, status, body=b""):
        self.status_code, self.content = status, body


class FakeSession:
    def __init__(self, files):
        self.files, self.calls = files, []

    def get(self, url, **kw):
        self.calls.append(url)
        for key, resp in self.files.items():
            if key in url:
                return resp
        return FakeResp(404, b"<html>not found</html>")


class Run(unittest.TestCase):
    def test_plan_newest_first_skipping_stored_and_unavailable(self):
        store = store_with([row("NIFTY", 1, 1, "2027-01-03", d="2026-12-02")])
        store["unavailable"] = ["2026-12-01"]
        days = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]
        self.assertEqual(fb.plan(days, store), ["2026-12-03", "2026-11-30"])
        self.assertEqual(fb.plan(days, store, retry=True), ["2026-12-03", "2026-12-01", "2026-11-30"])
        self.assertEqual(fb.plan(days, store, max_days=1), ["2026-12-03"])

    def test_run_stores_a_day_and_marks_old_gaps_unavailable(self):
        s = FakeSession({"FO_0_0_0_20261204": FakeResp(200, make_zip(FO_DAY)),
                         "CM_0_0_0_20261204": FakeResp(200, make_zip(CM_DAY))})
        store = store_with()
        added, refused = fb.run(s, ["2026-12-04", "2026-12-03", "2026-11-20"], store, date(2026, 12, 7),
                                pause=lambda _: None)
        self.assertEqual((added, refused), (["2026-12-04"], False))
        self.assertEqual({r[1] for r in store["days"]["rows"]}, {"NIFTY", "MCX"})
        self.assertEqual(store["unavailable"], ["2026-11-20"])         # 3 Dec is recent: not posted yet

    def test_a_refusal_stops_the_run(self):
        s = FakeSession({"FO_0_0_0": FakeResp(403)})
        added, refused = fb.run(s, ["2026-12-04", "2026-12-03"], store_with(), date(2026, 12, 7), pause=lambda _: None)
        self.assertEqual((added, refused), ([], True))
        self.assertEqual(len(s.calls), 1)

    def test_a_file_for_another_day_is_left_out(self):
        s = FakeSession({"FO_0_0_0_20261207": FakeResp(200, make_zip(FO_DAY)),
                         "CM_0_0_0_20261207": FakeResp(200, make_zip(CM_DAY))})
        store = store_with()
        added, _ = fb.run(s, ["2026-12-07"], store, date(2026, 12, 7), pause=lambda _: None)
        self.assertEqual((added, store["unavailable"]), ([], ["2026-12-07"]))

    def test_ban_lists_read_once_and_unknown_when_too_old(self):
        s = FakeSession({"fo_secban_04122026": FakeResp(200, b"Securities in Ban For Trade Date 04-DEC-2026:\n1,MCX\n2,ACC\n")})
        store = store_with()
        store["bans"]["2026-12-03"] = []
        fb.refresh_bans(s, store, ["2026-11-20", "2026-12-03", "2026-12-04", "2026-12-07"], date(2026, 12, 7),
                        pause=lambda _: None)
        self.assertEqual(store["bans"], {"2026-11-20": None, "2026-12-03": [], "2026-12-04": ["MCX"]})
        self.assertEqual(len(s.calls), 3)

    def test_trim_keeps_the_window(self):
        store = store_with([row("NIFTY", 1, 1, "2027-01-03", d="2026-12-03")],
                           [row("NIFTY", 1, 1, "2027-01-03", d="2026-12-04")])
        store["bans"] = {"2026-12-03": [], "2026-12-04": [], "2026-12-07": []}
        store["unavailable"] = ["2026-12-02"]
        fb.trim(store, ["2026-12-04", "2026-12-07"])
        self.assertEqual([r[0] for r in store["days"]["rows"]], ["2026-12-04"])
        self.assertEqual(sorted(store["bans"]), ["2026-12-04", "2026-12-07"])
        self.assertEqual(store["unavailable"], [])


class Wiring(unittest.TestCase):
    def setUp(self):
        self.wf = (ROOT / ".github" / "workflows" / "exchange-update.yml").read_text()

    def test_job_runs_on_the_main_slots_and_deploy_waits(self):
        job = self.wf[self.wf.index("\n  basis-update:"):self.wf.index("\n  deploy:")]
        self.assertIn("python scripts/futures_basis.py", job)
        self.assertIn("git add dashboard/data/futures_basis.json", job)
        self.assertIn("📊 Futures basis update:", job)
        for slot in ("45 1 * * 2-6", "30 0 * * 0,6", "15 19 * * 1-5"):
            self.assertIn(f"github.event.schedule != '{slot}'", job)
        self.assertIn("github.event.inputs.exchange == 'basis'", job)
        self.assertIn("- basis", self.wf)
        for j in ("deploy", "summary"):
            block = self.wf[self.wf.index(f"\n  {j}:"):]
            needs = block[block.index("needs:"):block.index("\n", block.index("needs:"))]
            self.assertIn("basis-update", needs)
        self.assertIn('"📊 Futures basis update: "*', (ROOT / "dashboard" / "vercel-ignore-build.sh").read_text())

    def test_tab_is_registered(self):
        html = (ROOT / "dashboard" / "index.html").read_text()
        self.assertIn('<script src="./js/27-basis.js"></script>', html)
        self.assertIn('id="basisContent"', html)
        self.assertIn('id="trackContent"', html)
        glance = (ROOT / "dashboard" / "js" / "02-banner-glance.js").read_text()
        self.assertIn("buildBasis,", glance)
        self.assertIn("buildBasisTracker", glance)
        core = (ROOT / "dashboard" / "js" / "00-core.js").read_text()
        self.assertIn("{ id: 'track',", core)


BASIS_JS = ["fmtNum", "escHtml", "rxDate", "rxSignedPct", "BASIS_RULES", "BASIS_CHART_MIN_TAU", "basisPts", "basisRuleCounts",
            "basisChartSeries", "basisTrackRows", "basisShortDate", "basisTrackCell", "basisTrackSummary"]


@unittest.skipUnless(NODE, "needs node")
class Tab(unittest.TestCase):
    DATA = {
        "rules": {"carry_min_excess": 0.03, "swap_min_gain": 0.005, "calendar_max_term": -0.04},
        "names": [
            {"symbol": "KFINTECH", "label": "KFin Tech", "signals": [{"kind": "swap", "status": "signal", "why": []}]},
            {"symbol": "HDFCAMC", "label": "HDFC AMC", "signals": [
                {"kind": "carry", "status": "blocked", "why": ["in the day's ban list"]},
                {"kind": "calendar", "status": "signal", "why": []}]},
        ],
        "series": {"dates": ["2026-12-03", "2026-12-04", "2026-12-24"], "nifty_ann": [0.06, None, 0.9],
                   "nifty_tau": [26, 25, 5],
                   "names": {"HDFCAMC": {"ann": [0.12, 0.13, 1.5], "rev_gain": [-0.01, -0.012, -0.02],
                                         "term": [-0.05, -0.07, -0.9], "tau1": [26, 25, 5]}}},
    }

    def test_points(self):
        self.assertEqual(js_eval(BASIS_JS, "[0.0378, -0.0735, null].map(x => basisPts(x))"),
                         ["+3.8 pts", "−7.3 pts", "—"])

    def test_rule_counts(self):
        self.assertEqual(js_eval(BASIS_JS, "basisRuleCounts(DATA.names)", self.DATA), {
            "swap": {"signal": ["KFin Tech"], "blocked": []},
            "carry": {"signal": [], "blocked": ["HDFC AMC"]},
            "calendar": {"signal": ["HDFC AMC"], "blocked": []}})

    def test_chart_series(self):
        got = js_eval(BASIS_JS, "basisChartSeries(DATA, 'HDFCAMC', 'ann')", self.DATA)
        self.assertEqual([l["label"] for l in got["lines"]], ["HDFC AMC", "Nifty", "Nifty + 3 pts (carry rule)"])
        self.assertEqual(got["lines"][2]["values"][1], None)
        self.assertAlmostEqual(got["lines"][2]["values"][0], 0.09)
        # 5 days before expiry: the annualised lines leave the session out
        self.assertEqual([l["values"][2] for l in got["lines"]], [None, None, None])
        got = js_eval(BASIS_JS, "basisChartSeries(DATA, 'HDFCAMC', 'term')", self.DATA)
        self.assertEqual((got["threshold"]["value"], got["lines"][0]["values"]), (-0.04, [-0.05, -0.07, None]))
        got = js_eval(BASIS_JS, "basisChartSeries(DATA, 'HDFCAMC', 'rev_gain')", self.DATA)
        self.assertEqual(got["lines"][0]["values"], [-0.01, -0.012, -0.02])      # not annualised: kept

    TRADES = {
        "series": {"dates": ["2026-11-20", "2026-11-23", "2026-12-07", "2026-12-08"]},
        "tracker": {"trades": [
            {"symbol": "A", "kind": "swap", "signal": "2026-12-08", "expiry": "2026-12-29", "status": "open"},
            {"symbol": "B", "kind": "carry", "signal": "2026-12-07", "expiry": "2027-01-26", "status": "open"},
            {"symbol": "C", "kind": "carry", "signal": "2026-12-01", "expiry": "2026-12-29", "status": "open"},
            {"symbol": "D", "kind": "swap", "signal": "2026-11-23", "expiry": "2026-11-24", "status": "closed"},
            {"symbol": "E", "kind": "swap", "signal": "2026-11-20", "expiry": "2026-11-24", "status": "missing"},
            {"symbol": "F", "kind": "swap", "signal": "2026-10-27", "expiry": "2026-11-24", "status": "closed"},
        ]},
    }

    def test_track_rows(self):
        rows = lambda view, n: [t["symbol"] for t in js_eval(BASIS_JS, f"basisTrackRows(DATA, '{view}', {n})", self.TRADES)]
        self.assertEqual(rows("open", 60), ["A", "C", "B"])         # nearest expiry first, latest signal first
        self.assertEqual(rows("closed", 60), ["D", "E"])            # signals in the stored sessions shown
        self.assertEqual(rows("closed", 3), ["D"])                  # the last 3 sessions start on 23 Nov
        data = {**self.TRADES, "tracker": {**self.TRADES["tracker"], "trades_from": "2026-11-23"}}
        self.assertEqual([t["symbol"] for t in js_eval(BASIS_JS, "basisTrackRows(DATA, 'closed', 60)", data)], ["D"])

    def test_track_cells(self):
        cell = lambda t, e, which: js_eval(BASIS_JS, f"basisTrackCell(DATA.t, DATA.e, '{which}')", {"t": t, "e": e})
        swap, carry = {"kind": "swap", "status": "open"}, {"kind": "carry", "status": "open"}
        got = cell(swap, {"now": -0.0002, "locked": 0.0113, "locked_ann": 0.147}, "locked")
        self.assertIn("+1.13 %", got)
        self.assertIn("+14.7 % a year", got)
        self.assertIn('class="rx-dn">−0.02 %', cell(swap, {"now": -0.0002}, "now"))
        self.assertIn("Nifty +0.17 %", cell(carry, {"now": 0.0072, "bench_now": 0.0017}, "now"))
        self.assertIn("enters 9 Dec", cell(swap, {"date": "2026-12-09", "pending": True}, "now"))
        self.assertIn("not locked", cell({"kind": "calendar", "status": "open"}, {"now": 0.001, "locked": None}, "locked"))
        self.assertIn("at 20 Nov", cell({"kind": "swap", "status": "missing", "marked": "2026-11-20"}, {"now": 0.01}, "now"))
        self.assertIn("—", cell(swap, None, "now"))

    def test_track_summary(self):
        late = {"n": 37, "gained": 23, "median": 0.0029, "worst": -0.0085}
        data = {"tracker": {**self.TRADES["tracker"], "record": {"all": {"swap": {"late": late}}}}}
        got = js_eval(BASIS_JS, "basisTrackSummary(DATA)", data)
        self.assertEqual(got["open"], 3)
        self.assertEqual(got["byKind"], {"swap": 1, "carry": 2, "calendar": 0})
        self.assertEqual(got["late"]["swap"], late)
        self.assertEqual(got["late"]["carry"], {"n": 0, "gained": 0, "median": None, "worst": None})
        self.assertEqual(js_eval(BASIS_JS, "basisTrackSummary({})", {})["open"], 0)


if __name__ == "__main__":
    unittest.main()
