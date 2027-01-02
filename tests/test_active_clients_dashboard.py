"""The All brokers page's calculations (dashboard/js/35-brokers-clients.js), run in Node: months,
changes between two published counts, the league, the split of the exchange's change by broker,
runs and year-ends. The page itself is checked in a browser."""

import json
import re
import unittest

from helpers import DASHBOARD, NODE, js_eval, js_source

HELPERS = ["acShift", "acGap", "acFyBase", "acIndex", "acPrev", "acDelta", "acShare", "acDiff", "acBefore",
           "acHorizons", "acLeague", "acTotal", "acBridge", "acTopShare", "acOthers", "acStreak", "acYears", "AC_COLS", "acSort",
           "mpAddMonths", "mpLedgerKeys", "AC_LEDGER", "acPeriods", "acLedger"]


def js(expr, data=None):
    return js_eval(HELPERS, expr, data)


def doc(months, **brokers):
    return {"months": [{"month": m, "total": t} for m, t in months],
            "brokers": [{"key": k, "name": k, "member": k, "clients": v} for k, v in brokers.items()]}


DOC = doc([("2025-10", 1000), ("2026-03", 1100), ("2026-08", 1150), ("2026-09", None), ("2026-10", 1200), ("2026-11", 1180)],
          A=[400, 500, 560, 570, 600, 620], B=[500, 480, 450, 440, 430, 400], C=[None, 20, 30, 35, 40, 30],
          NEW=[None, None, None, None, None, 25], GONE=[50, 40, 30, 20, 10, None])


@unittest.skipUnless(NODE, "node not installed")
class Calendar(unittest.TestCase):
    def test_months_shift_across_years_and_measure_gaps(self):
        self.assertEqual(js("[acShift('2026-01',-1),acShift('2026-11',-12),acShift('2026-12',1),acGap('2025-11','2026-02')]"),
                         ["2025-12", "2025-11", "2027-01", 3])

    def test_the_financial_year_is_measured_from_last_march(self):
        self.assertEqual(js("['2026-11','2027-03','2026-04','2026-01'].map(acFyBase)"),
                         ["2026-03", "2026-03", "2026-03", "2025-03"])


@unittest.skipUnless(NODE, "node not installed")
class Changes(unittest.TestCase):
    def test_a_change_needs_both_counts(self):
        self.assertEqual(js("[acDelta(5,null),acDelta(null,5),acDelta(110,100).net,acDelta(3,0)]"),
                         [None, None, 10, {"net": 3, "pct": None, "from": 0}])
        self.assertEqual(js("[acShare(5,null),acShare(null,5),acShare(1,4),acDiff(null,1),acDiff(3,1)]"), [None, None, 0.25, None, 2])

    def test_the_league_ranks_and_leaves_unlisted_brokers_out(self):
        rows = {r["key"]: r for r in js("acLeague(DATA,'2026-11')", DOC)}
        self.assertEqual([rows[k]["rank"] for k in ("A", "B", "C", "NEW")], [1, 2, 3, 4])
        self.assertNotIn("GONE", rows)
        self.assertEqual((rows["A"]["d1"]["net"], rows["A"]["fy"]["net"], rows["A"]["d3"]["net"]), (20, 120, 60))
        self.assertIsNone(rows["A"]["d12"])          # November 2025 is not on file
        self.assertIsNone(rows["NEW"]["d1"])         # first listed: not an addition of 25
        self.assertIsNone(rows["NEW"]["rankBefore"])
        self.assertAlmostEqual(rows["A"]["share"], 620 / 1180)

    def test_the_split_by_broker_adds_up_to_the_exchange(self):
        b = js("acBridge(DATA,'2026-11','d1')", DOC)
        self.assertEqual((b["total"]["net"], b["added"], b["lost"], b["gainers"], b["losers"]), (-20, 20, -40, 1, 2))
        self.assertEqual(sum(p["net"] for p in b["parts"]) + b["rest"], -20)

    def test_without_an_exchange_total_brokers_still_move_but_nothing_is_a_share(self):
        b = js("acBridge(DATA,'2026-10','d1')", DOC)
        self.assertEqual((b["total"], b["rest"], b["added"], b["lost"]), (None, None, 35, -20))
        self.assertTrue(all(p["baseShare"] is None for p in b["parts"]))
        self.assertIsNone(js("acTopShare(DATA,3,3)", DOC))
        self.assertIsNone(js("acLeague(DATA,'2026-09')[0].share", DOC))
        self.assertIsNone(js("acBridge(DATA,'2026-11','d12')", DOC))

    def test_the_largest_gain_is_read_against_all_gains_not_the_net_change(self):
        year = doc([("2025-11", 1000), ("2026-11", 1100)], A=[400, 570], B=[300, 430], C=[300, 100])
        text = js_eval(HELPERS + ["acGrossHTML", "acShort", "acSigned", "acPct", "acNum", "escHtml"],
                       "acGrossHTML(DATA,'2026-11')", year)
        self.assertIn("2 added 300 clients and 1 lost 200", text)
        self.assertIn("<b>A</b> added the most, 170: <b>57 % of all additions</b>", text)
        self.assertIn("net change (+100) is after the losses", text)
        self.assertEqual(js_eval(HELPERS + ["acGrossHTML"], "acGrossHTML(DATA,'2025-11')", year), "")
        for end in (900, 1400):         # a fall, or new brokers' clients: the net change is no base to warn about
            year["months"][1]["total"] = end
            self.assertNotIn("net change", js_eval(HELPERS + ["acGrossHTML", "acShort", "acSigned", "acPct", "acNum",
                                                              "escHtml"], "acGrossHTML(DATA,'2026-11')", year))

    def test_the_rest_absorbs_a_shown_broker_without_both_counts(self):
        shown = "['A','NEW'].map(k=>DATA.brokers.find(b=>b.key===k).clients)"
        self.assertEqual(js(f"acOthers(DATA,{shown},5,4)", DOC), {"now": 1180 - 620, "was": 1200 - 600})
        self.assertEqual(js(f"acOthers(DATA,{shown},5,null).now", DOC), 1180 - 620 - 25)
        self.assertEqual(js(f"acOthers(DATA,{shown},4,3)", DOC), {"now": None, "was": None})

    def test_the_change_after_a_month_without_a_figure_spans_it(self):
        total = "DATA.months.map(m=>m.total)"
        self.assertEqual(js(f"[acBefore(DATA,{total},4),acBefore(DATA,{total},5),acBefore(DATA,{total},0)]", DOC),
                         [{"i": 2, "gap": 2}, {"i": 4, "gap": 1}, None])

    def test_a_run_ends_at_a_turn_and_at_a_missing_month(self):
        self.assertEqual(js("DATA.brokers.map(b=>acStreak(DATA,b.clients,5))", DOC)[:3],
                         [{"dir": 1, "n": 3}, {"dir": -1, "n": 3}, {"dir": -1, "n": 1}])
        self.assertEqual(js("acStreak(DATA,DATA.months.map(m=>m.total),4).n", DOC), 0)

    def test_year_ends(self):
        d = doc([("2025-03", 100), ("2025-09", 150), ("2026-03", 120)], A=[40, 90, 50], B=[60, 60, 70])
        rows = js("acYears(DATA)", d)
        self.assertEqual([(r["fy"], r["leader"], r["d"] and r["d"]["net"]) for r in rows], [(2025, "B", None), (2026, "B", 20)])

    def test_sorting_puts_missing_figures_last_either_way(self):
        for d in (1, -1):
            keys = js(f"acSort(acLeague(DATA,'2026-11'),'d1',{d}).map(r=>r.key)", DOC)
            self.assertEqual(keys, ["B", "C", "A", "NEW"] if d > 0 else ["A", "C", "B", "NEW"])


@unittest.skipUnless(NODE, "node not installed")
class PublishedFile(unittest.TestCase):
    def test_the_published_file_fits_the_page(self):
        d = json.loads((DASHBOARD / "data" / "active_clients.json").read_text())
        months = [m["month"] for m in d["months"]]
        self.assertEqual(months, sorted(set(months)))
        self.assertTrue(all(len(b["clients"]) == len(months) for b in d["brokers"]))
        for i, m in enumerate(d["months"]):
            listed = sum(b["clients"][i] or 0 for b in d["brokers"])
            self.assertEqual(listed, m["listed"], m["month"])
            if "total_about" in m:
                self.assertIsNone(m["total"])
                self.assertTrue(0.9 * m["total_about"]["value"] < listed < m["total_about"]["value"], m["month"])
            if m["source"] == "tradingqna":
                self.assertEqual((m["basis"], m["total"] is None), ("list", "total_url" not in m))
                self.assertNotIn("total_rows_only", m)
            elif m["total"] is None:
                self.assertEqual(m["total_rows_only"], listed)
            else:
                self.assertTrue(0.8 * m["total"] < listed < m["total"] * 1.001, m["month"])
        b = js(f"acBridge(DATA,'{months[-1]}','d1')", d)
        if b and b["total"]:
            self.assertEqual(sum(p["net"] for p in b["parts"]) + b["rest"], b["total"]["net"])
        keys = {b["key"] for b in d["brokers"]}
        self.assertTrue(set(re.findall(r"\['([A-Z0-9 ]+)'", js_source("AC_LINES"))) <= keys)



@unittest.skipUnless(NODE, "node not installed")
class PeriodLedger(unittest.TestCase):
    # March only for two years, then every month from September 2025 to November 2026
    MONTHS = ["2024-03", "2025-03"] + [f"{y}-{m:02}" for y, a, b in ((2025, 9, 12), (2026, 1, 11)) for m in range(a, b + 1)]
    TOTALS = [500, 800] + [1000 + 10 * k for k in range(15)]
    LEDGER = doc(list(zip(MONTHS, TOTALS)), A=[200, 300] + [400 + 5 * k for k in range(15)],
                 NEW=[None] * 14 + [7, 8, 9])
    AT = "(c => (i, j) => ({now: c[i], was: j == null ? null : c[j]}))"

    def ledger(self, series="DATA.months.map(m=>m.total)", month="2026-11", picks="{fy:[],q:[],m:[]}", data=None):
        return js(f"acLedger(DATA,'{month}',{self.AT}({series}),{picks})", data or self.LEDGER)

    def test_periods_end_in_their_last_month_and_the_running_ones_at_the_month_picked(self):
        p = js("acPeriods(DATA,'2026-11')", self.LEDGER)
        self.assertEqual([x["key"] for x in p["fy"]], ["2024-03", "2025-03", "2026-03", "2027-03"])
        self.assertEqual([x["key"] for x in p["q"]], ["2025-09", "2025-12", "2026-03", "2026-06", "2026-09", "2026-12"])
        self.assertEqual(self.MONTHS[p["q"][-1]["i"]], "2026-11")
        self.assertEqual(p["m"][0]["key"], "2025-09")          # monthly figures start; the lone Marches are not months
        self.assertEqual(js("acPeriods(DATA,'2026-09').q.slice(-1)[0].key", self.LEDGER), "2026-09")

    def test_each_row_has_its_end_its_net_and_the_top_row_against_it(self):
        t = self.ledger()
        at = dict(zip(self.MONTHS, self.TOTALS))
        fy, fy1 = t["fy"]
        self.assertEqual((fy["value"], fy["net"], fy["chg"]), (at["2026-11"], at["2026-11"] - at["2026-03"], None))
        self.assertEqual((fy1["value"], fy1["net"]), (at["2026-03"], at["2026-03"] - 800))
        self.assertAlmostEqual(fy1["chg"], at["2026-11"] / at["2026-03"] - 1)
        self.assertEqual([r["key"] for r in t["q"]], ["2026-12", "2026-09", "2026-06", "2025-12"])
        self.assertEqual([r["net"] for r in t["q"]], [20, 30, 30, 30])
        self.assertEqual([r["key"] for r in t["m"]], ["2026-11", "2026-10", "2026-09", "2025-11"])

    def test_picked_periods_hold_and_the_top_one_is_what_the_rest_are_measured_by(self):
        t = self.ledger(picks="{fy:[],q:['2026-03'],m:[null,'2026-01']}")
        self.assertEqual((t["q"][0]["key"], t["m"][1]["key"]), ("2026-03", "2026-01"))
        at = dict(zip(self.MONTHS, self.TOTALS))
        self.assertAlmostEqual(t["q"][1]["chg"], at["2026-03"] / at["2026-09"] - 1)
        # a period after the month picked is not there to show: back to the default
        self.assertEqual(self.ledger(month="2026-05", picks="{fy:[],q:[],m:['2026-09']}")["m"][0]["key"], "2026-05")

    def test_a_count_not_published_leaves_a_dash_not_an_addition(self):
        t = self.ledger("DATA.brokers[1].clients")
        self.assertEqual([(r["value"], r["net"]) for r in t["m"]], [(9, 1), (8, 1), (7, None), (None, None)])
        self.assertIsNone(t["q"][1]["net"])                    # first listed in the quarter
        self.assertIsNone(t["fy"][0]["net"])
        self.assertEqual([r.get("chg") for r in t["fy"]], [None, None])


if __name__ == "__main__":
    unittest.main()
