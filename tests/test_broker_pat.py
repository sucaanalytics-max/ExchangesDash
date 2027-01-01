"""Brokers → PAT Predictor (dashboard/js/33-brokers-pat.js): the in-browser recompute of the
PAT model (patRecompute, a port of the brokers engine's src/engine/pat_kit.py) against the
engine's own vectors, the load-time check, the fallback for runs without the new rows, and
the Valuation tab's re-weighting at the reader's inputs (34-brokers-valuation.js).

tests/fixtures/pat_vectors_<BROKER>.json are the engine's vectors (contract of 10 Nov 2026;
two growth inputs since 13 Nov 2026): {"rows": [sb_pat_lines rows as /api/brokers?view=pat
returns them], "cases": [{g, gm, pe, disc, today, expect: {"<period>|<line>|<scenario>":
value}}]}, written by seed/build_pat_vectors.py of abiyani-tools/brokersdashboard (whose
tests/test_pat_kit.py checks the recompute against pat.build()). g is the broking (and cash)
ADR growth a quarter, gm the MTF ADR growth."""

import json
import unittest

from helpers import NODE, ROOT, js_eval

FIXTURES = ROOT / "tests" / "fixtures"
BROKERS = ("ANGELONE", "GROWW")
PAT = ["brkPeriodOrder", "BRK_FY_MONTHS", "BRK_PAT_SCENARIOS", "BRK_PAT_REV", "BRK_PAT_COST", "BRK_PAT_FIXED_Q",
       "BRK_PAT_FIXED_FY2", "BRK_PAT_TOTALS", "BRK_PAT_TREASURY", "BRK_PAT_KIT_KEYS", "BRK_PAT_KIT_BROKER",
       "brkPatKit", "brkPatGrowth", "brkPatBookDays", "brkPatBook", "patRecompute", "brkPatTol", "brkPatCheck"]


def vectors(broker):
    return json.loads((FIXTURES / f"pat_vectors_{broker}.json").read_text())


def recompute_cases(doc):
    """[{key: recomputed}] per case, from patRecompute on the kit of doc's rows."""
    return js_eval(PAT, """(() => { const { kit, missing } = brkPatKit(DATA.rows);
      if (!kit) throw new Error('kit incomplete: ' + missing.join(', '));
      return DATA.cases.map(c => patRecompute(kit, c.g, c.pe, c.disc, c.today, c.gm, c.g29, c.gm29)); })()""", doc)


@unittest.skipUnless(NODE, "node not installed")
class EngineVectors(unittest.TestCase):
    def test_every_case_matches_the_engine(self):
        for broker in BROKERS:
            doc = vectors(broker)
            published = {f"{r['period_key']}|{r['line']}|{r['scenario']}": r["value"] for r in doc["rows"]}
            got = recompute_cases(doc)
            self.assertGreaterEqual(len(doc["cases"]), 4)
            for case, out in zip(doc["cases"], got):
                for key, want in case["expect"].items():
                    with self.subTest(broker=broker, g=case["g"], pe=case["pe"], key=key):
                        # a line the recompute leaves alone is the published one (filed, or independent of the inputs)
                        have = out[key] if key in out else published[key]
                        self.assertAlmostEqual(have, want, delta=1e-6 * max(1.0, abs(want)))

    def test_every_line_that_moves_is_recomputed(self):
        # any expected line that differs between cases must come from patRecompute, not the published row
        for broker in BROKERS:
            doc = vectors(broker)
            got = recompute_cases(doc)
            keys = set(doc["cases"][0]["expect"])
            moving = {k for k in keys if len({round(c["expect"][k], 9) for c in doc["cases"]}) > 1}
            self.assertTrue(moving)
            self.assertEqual(moving - set(got[0]), set(), broker)

    def test_groww_finance_floor(self):
        # k_finance_base (engine, 14 Nov 2026): Groww's finance cost never falls below its latest filed quarter, and
        # FY28 is 4 × Q4 FY27 plus new borrowing, not below 4 × the floor; a run without the row keeps the old rule
        doc = vectors("GROWW")
        base = next(r["value"] for r in doc["rows"] if r["line"] == "k_finance_base")
        for out in recompute_cases(doc):
            for q in ("Q3 FY 2027", "Q4 FY 2027"):
                self.assertGreaterEqual(out[f"{q}|finance|"], base - 1e-9)
            self.assertGreaterEqual(out["FY 2028|finance|"], 4 * base - 1e-9)
        old = dict(doc, rows=[r for r in doc["rows"] if r["line"] != "k_finance_base"])
        got = recompute_cases(old)[0]
        self.assertLess(got["Q3 FY 2027|finance|"], base)          # the shrinking MTF book repays it, as before
        self.assertNotIn("k_finance_base", {r["line"] for r in vectors("ANGELONE")["rows"]})

    def test_top_block_sums_to_total_income(self):
        for broker in BROKERS:
            out = recompute_cases(vectors(broker))[2]       # a case off the defaults
            for fy in ("FY 2026", "FY 2027", "FY 2028"):
                parts = sum(out[f"{fy}|{k}|"] for k in ("op_revenue", "treasury_rev", "other_inc"))
                self.assertAlmostEqual(parts, out[f"{fy}|total_income|"] if f"{fy}|total_income|" in out else
                                       next(r["value"] for r in vectors(broker)["rows"]
                                            if r["period_key"] == fy and r["line"] == "total_income"), places=6)
            # FY28 operating revenue = FY28 average consolidated ADR × trading days = broking + MTF
            self.assertAlmostEqual(out["FY 2028|op_revenue|"], out["FY 2028|broking|"] + out["FY 2028|mtf|"], places=6)

    def test_build_up_compounds_quarterly(self):
        # broking at (1 + g) and MTF at (1 + gm) a quarter, each from its own start ADR
        for broker in BROKERS:
            doc = vectors(broker)
            inp = {r["line"]: r["value"] for r in doc["rows"] if r["period_key"] == "inputs"}
            b0, m0 = inp["k_adr_broking0"], inp["k_adr_mtf0"]
            for case, out in zip(doc["cases"], recompute_cases(doc)):
                g, gm = case["g"], case["gm"]
                self.assertAlmostEqual(out["Q3 FY 2027|adr_consol|"], b0 + m0, places=9)
                self.assertAlmostEqual(out["Q4 FY 2027|adr_consol|"], b0 * (1 + g) + m0 * (1 + gm), places=9)
                fy28 = [out[f"Q{k} FY 2028|adr_consol|"] for k in (1, 2, 3, 4)]
                self.assertAlmostEqual(out["FY 2028|adr_consol|"], sum(fy28) / 4, places=9)
                self.assertAlmostEqual(out["FY 2028|adr_mtf|"], m0 * sum((1 + gm) ** k for k in (2, 3, 4, 5)) / 4, places=9)
                self.assertAlmostEqual(out["FY 2028|adr_broking|"], b0 * sum((1 + g) ** k for k in (2, 3, 4, 5)) / 4, places=9)

    def test_mtf_growth_leaves_broking_alone(self):
        doc = vectors("GROWW")
        cases, out = doc["cases"], recompute_cases(doc)
        d = next(i for i, c in enumerate(cases) if c["name"] == "defaults")
        # a case at the default broking rate with faster MTF growth than the default
        m = next(i for i, c in enumerate(cases) if c["g"] == cases[d]["g"] and c["gm"] > cases[d]["gm"] + 0.01)
        base, mtf = out[d], out[m]
        for k in ("FY 2028|broking|", "FY 2028|adr_broking|", "Q4 FY 2027|broking|"):
            self.assertAlmostEqual(base[k], mtf[k], places=9)
        self.assertGreater(mtf["FY 2028|mtf|"], base["FY 2028|mtf|"] + 100)
        self.assertGreater(mtf["FY 2028|pat|"], base["FY 2028|pat|"])

    def test_fy29_follows_fy28(self):
        # FY 2029 (engine, 8 Dec 2026): four more quarters on the growth path, every other line from FY28 by FY28's
        # rules; a P&L column only (no valuation)
        for broker in BROKERS:
            doc = vectors(broker)
            inp = {r["line"]: r["value"] for r in doc["rows"] if r["period_key"] == "inputs"}
            b0, m0, d29 = inp["k_adr_broking0"], inp["k_adr_mtf0"], inp["k_fy29_days"]
            self.assertEqual(js_eval(PAT, "brkPatKit(DATA.rows).kit.fy3", doc), "FY 2029")
            for case, out in zip(doc["cases"], recompute_cases(doc)):
                g, gm = case["g"], case["gm"]
                g29, gm29 = case.get("g29", g), case.get("gm29", gm)   # FY29's own rates from Q4 FY28 (step 5) on
                fy29 = [out[f"Q{k} FY 2029|adr_consol|"] for k in (1, 2, 3, 4)]
                self.assertAlmostEqual(out["FY 2029|adr_consol|"], sum(fy29) / 4, places=9)
                self.assertAlmostEqual(out["FY 2029|adr_broking|"], b0 * (1 + g) ** 5 * sum((1 + g29) ** k for k in (1, 2, 3, 4)) / 4, places=9)
                self.assertAlmostEqual(out["FY 2029|adr_mtf|"], m0 * (1 + gm) ** 5 * sum((1 + gm29) ** k for k in (1, 2, 3, 4)) / 4, places=9)
                self.assertAlmostEqual(out["FY 2029|op_revenue|"], out["FY 2029|adr_consol|"] * d29, places=6)
                parts = sum(out[f"FY 2029|{k}|"] for k in ("op_revenue", "treasury_rev", "other_inc"))
                self.assertAlmostEqual(parts, out["FY 2029|total_income|"], places=6)
                self.assertAlmostEqual(out["FY 2029|other|"], out["FY 2028|other|"], places=9)
                if broker == "GROWW":
                    self.assertGreaterEqual(out["FY 2029|finance|"], 4 * inp["k_finance_base"] - 1e-9)
                # FY29's valuation (8 Dec 2026): the same P/E, ÷ (1 + d)² to FY27, then ÷ (1 + today)
                d, t = case["disc"], case["today"]
                for i, s in enumerate(("bear", "base", "bull")):
                    eps = out["FY 2029|pat|"] / inp["k_shares"] if "k_shares" in inp else out[f"FY 2029|eps|{s}"]
                    self.assertAlmostEqual(out[f"FY 2029|eps|{s}"] * out["FY 2028|pat|"], out["FY 2028|eps|base"] * out["FY 2029|pat|"], places=6)
                    self.assertAlmostEqual(out[f"FY 2029|price_disc|{s}"], case["pe"][i] * eps / (1 + d) ** 2, places=6)
                    self.assertAlmostEqual(out[f"FY 2029|target_today|{s}"], out[f"FY 2029|price_disc|{s}"] / (1 + t), places=6)

    def test_build_up_book_is_the_pnl_book(self):
        # the build-up's yearly MTF book (ADR × that year's days ÷ yield) equals the P&L's, FY29 at FY29's own days;
        # a year's average is the mean of its four quarters
        for broker in BROKERS:
            doc = vectors(broker)
            got = js_eval(PAT, """(() => { const { kit } = brkPatKit(DATA.rows), gf = brkPatGrowth(kit), m0 = kit.inputs.k_adr_mtf0;
              return DATA.cases.map(c => { const out = patRecompute(kit, c.g, c.pe, c.disc, c.today, c.gm, c.g29, c.gm29);
                return [[kit.fy2, kit.fy2q], [kit.fy3, kit.fy3q]].map(([fy, qs]) => ({ pnl: out[`${fy}|mtf_book|`],
                  avg: brkPatBook(kit, fy, out[`${fy}|adr_mtf|`]),
                  mean: qs.reduce((a, q) => a + brkPatBook(kit, q, m0 * gf(q, c.gm, c.gm29 ?? c.gm)), 0) / 4 })); }); })()""", doc)
            for case, years in zip(doc["cases"], got):
                for fy, y in zip(("FY28", "FY29"), years):
                    with self.subTest(broker=broker, case=case["name"], fy=fy):
                        self.assertAlmostEqual(y["avg"], y["pnl"], places=6)
                        self.assertAlmostEqual(y["mean"], y["pnl"], places=6)

    def test_fy29_rates_move_only_fy29(self):
        # FY29's own QoQ rates (8 Dec 2026): nothing up to Q4 FY28 moves, FY29 does
        for broker in BROKERS:
            doc = vectors(broker)
            cases, outs = doc["cases"], recompute_cases(doc)
            d = next(i for i, c in enumerate(cases) if c["name"] == "defaults")
            f = next(i for i, c in enumerate(cases) if "g29" in c and c["g"] == cases[d]["g"] and c["gm"] == cases[d]["gm"])
            for k, v in outs[d].items():
                if "FY 2029" not in k:
                    self.assertAlmostEqual(outs[f][k], v, places=9, msg=(broker, k))
            self.assertNotAlmostEqual(outs[f]["FY 2029|pat|"], outs[d]["FY 2029|pat|"], places=3)
            dflt = js_eval(PAT, "brkPatKit(DATA.rows).kit.defaults", doc)
            self.assertEqual((dflt["g29"], dflt["gm29"]), (dflt["g"], dflt["gm"]))

    def test_omitted_gm_is_the_published_default(self):
        doc = vectors("GROWW")
        a, b = js_eval(PAT, """(() => { const { kit } = brkPatKit(DATA.rows);
          return [patRecompute(kit, 0.02, [20, 25, 30], 0.2, 0.1)['FY 2028|mtf|'],
                  patRecompute(kit, 0.02, [20, 25, 30], 0.2, 0.1, kit.defaults.gm)['FY 2028|mtf|']]; })()""", doc)
        self.assertAlmostEqual(a, b, places=9)


@unittest.skipUnless(NODE, "node not installed")
class LoadCheck(unittest.TestCase):
    def test_defaults_reproduce_the_published_lines(self):
        for broker in BROKERS:
            self.assertEqual(js_eval(PAT, "brkPatCheck(brkPatKit(DATA.rows).kit, DATA.rows)", vectors(broker)), [], broker)

    def test_a_differing_line_is_named(self):
        doc = vectors("GROWW")
        for r in doc["rows"]:
            if r["period_key"] == "FY 2028" and r["line"] == "pat":
                r["value"] += 1.0
        bad = js_eval(PAT, "brkPatCheck(brkPatKit(DATA.rows).kit, DATA.rows)", doc)
        self.assertEqual([b["key"] for b in bad], ["FY 2028|pat|"])

    def test_tolerances(self):
        self.assertEqual(js_eval(PAT, "['Rs Cr', 'Rs', 'Rs Cr / day', 'fraction', 'x'].map(brkPatTol)"),
                         [0.01, 0.01, 0.01, 1e-6, 1e-6])


@unittest.skipUnless(NODE, "node not installed")
class OlderRuns(unittest.TestCase):
    def test_run_without_the_new_rows_falls_back(self):
        doc = vectors("ANGELONE")
        old = [r for r in doc["rows"] if r["period_key"] != "inputs" and not r["line"].startswith("k_")
               and r["line"] not in ("adr_consol", "op_revenue", "treasury_rev", "other_inc") and r["period_key"] != "FY 2026"]
        out = js_eval(PAT, "brkPatKit(DATA)", old)
        self.assertNotIn("kit", out)
        self.assertIn("in_qoq_growth", out["missing"])
        self.assertIn("k_step Q1 FY 2028", out["missing"])

    def test_run_before_fy29_shows_three_years(self):
        # a run published before 8 Dec 2026 has no FY 2029 rows and no k_fy29_days: no FY29, and the check still passes
        for broker in BROKERS:
            doc = vectors(broker)
            rows = [r for r in doc["rows"] if "FY 2029" not in r["period_key"] and r["line"] != "k_fy29_days"]
            out = js_eval(PAT, """(() => { const { kit } = brkPatKit(DATA); const d = kit.defaults;
              return [kit.fy3, kit.fy3q, brkPatCheck(kit, DATA),
                      Object.keys(patRecompute(kit, d.g, d.pe, d.disc, d.today, d.gm)).filter(k => k.includes('FY 2029'))]; })()""", rows)
            self.assertEqual(out, [None, [], [], []], broker)

    def test_one_missing_input_is_reported(self):
        doc = vectors("GROWW")
        rows = [r for r in doc["rows"] if not (r["line"] == "in_pe" and r["scenario"] == "bull") and r["line"] != "k_prev_float"]
        out = js_eval(PAT, "brkPatKit(DATA)", rows)
        self.assertEqual(sorted(out["missing"]), ["in_pe bull", "k_prev_float"])

    def test_quarter_with_no_days_left(self):
        # the engine's start rule with fewer than 5 days in the current quarter: the quarter before it is still
        # projected, at step -1 with 0 remaining days (its figures are the engine's days so far)
        doc = vectors("ANGELONE")
        pub = {(r["period_key"], r["line"]): r["value"] for r in doc["rows"] if r["scenario"] == ""}
        q = "Q2 FY 2027"
        extra = {"k_step": -1, "k_rem_days": 0, "k_sofar_broking": pub[(q, "broking")], "k_sofar_mtf": pub[(q, "mtf")],
                 "k_sofar_cash": 100.0}
        doc["rows"] += [{"period_key": q, "line": k, "scenario": "", "label": k, "value": v, "unit": "n",
                         "regime": "projected", "rule": None, "sort_order": 1200} for k, v in extra.items()]
        out = js_eval(PAT, """(() => { const { kit } = brkPatKit(DATA.rows); const a = patRecompute(kit, 0.01, [20, 25, 30], 0.2, 0.1),
            b = patRecompute(kit, 0.09, [20, 25, 30], 0.2, 0.1);
            return [kit.proj, kit.buildup[0], a['Q2 FY 2027|broking|'], b['Q2 FY 2027|broking|'], 'Q2 FY 2027|adr_consol|' in a,
                    Object.values(a).every(Number.isFinite)]; })()""", doc)
        self.assertEqual(out[0], ["Q2 FY 2027", "Q3 FY 2027", "Q4 FY 2027"])
        self.assertEqual(out[1], "Q3 FY 2027")
        self.assertEqual(out[2], out[3])           # no days left: independent of g
        self.assertAlmostEqual(out[2], pub[(q, "broking")])
        self.assertFalse(out[4])
        self.assertTrue(out[5])

    def test_kit_reads_the_defaults(self):
        out = js_eval(PAT, "(({ kit }) => [kit.broker, kit.fy1, kit.fy2, kit.fy0, kit.proj, kit.defaults])(brkPatKit(DATA.rows))",
                      vectors("ANGELONE"))
        self.assertEqual(out[:5], ["ANGELONE", "FY 2027", "FY 2028", "FY 2026", ["Q3 FY 2027", "Q4 FY 2027"]])
        self.assertEqual(out[5], {"g": 0.03, "gm": 0.03, "g29": 0.03, "gm29": 0.03, "pe": [22, 27, 32], "disc": 0.2, "today": 0.05})

    def test_run_without_mtf_growth_row_grows_mtf_at_the_broking_rate(self):
        doc = vectors("GROWW")
        rows = [r for r in doc["rows"] if r["line"] != "in_mtf_qoq_growth"]
        out = js_eval(PAT, "(({ kit }) => kit.defaults)(brkPatKit(DATA))", rows)
        self.assertEqual(out["gm"], out["g"])


@unittest.skipUnless(NODE, "node not installed")
class ValuationFit(unittest.TestCase):
    """The regression and ratio the Valuation tab fits on the published days (brkValFit, AB 10 Dec 2026), and the
    on-load check that over every day it reproduces the engine's own 'all' fit (brkValFitCheck)."""
    NAMES = ["computeOLS", "brkValFit", "brkValFitCheck"]
    DAYS = [{"date": f"2026-0{m}-1{d}", "dma": x, "price": y} for (m, d, x, y) in (
        (1, 0, 20.0, 200.0), (1, 1, 21.0, 212.0), (1, 2, 22.0, 215.0), (2, 0, 23.0, 231.0), (2, 1, 24.0, 236.0), (2, 2, 25.0, 252.0))]
    # a day without a 45-day ADR (the series' first 44) and one without a close are left out
    EXTRA = [{"date": "2026-01-01", "dma": None, "price": 190.0}, {"date": "2026-02-28", "dma": 25.5, "price": None}]

    def fit(self, frm=None):
        return js_eval(self.NAMES, f"brkValFit(DATA, {json.dumps(frm)})", self.EXTRA + self.DAYS)

    def test_least_squares_standard_error_and_ratio(self):
        f = self.fit()
        xs = [d["dma"] for d in self.DAYS]; ys = [d["price"] for d in self.DAYS]; n = len(xs)
        mx, my = sum(xs) / n, sum(ys) / n
        b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
        a = my - b * mx
        se = (sum((y - (a + b * x)) ** 2 for x, y in zip(xs, ys)) / (n - 2)) ** 0.5
        r = [y / x for x, y in zip(xs, ys)]; rm = sum(r) / n
        self.assertEqual(f["n"], 6)
        self.assertAlmostEqual(f["slope"], b); self.assertAlmostEqual(f["intercept"], a); self.assertAlmostEqual(f["se"], se)
        self.assertAlmostEqual(f["mean"], rm)
        self.assertAlmostEqual(f["sd"], (sum((x - rm) ** 2 for x in r) / n) ** 0.5)   # population, as the engine's
        self.assertEqual((f["first"], f["last"]), ("2026-01-10", "2026-02-12"))

    def test_data_from_a_date(self):
        f = self.fit("2026-01-12")
        self.assertEqual((f["n"], f["first"]), (4, "2026-01-12"))
        self.assertIsNone(self.fit("2026-02-12"))   # fewer than 3 days: no fit

    def test_check_against_the_published_fit(self):
        f = self.fit()
        pub = {"slope": {"value": f["slope"]}, "intercept": {"value": f["intercept"]}, "ratio_mean": {"value": f["mean"]},
               "ratio_sd": {"value": f["sd"]}, "fit_days": {"value": 6}}
        self.assertEqual(js_eval(self.NAMES, "brkValFitCheck(DATA.f, DATA.pub)", {"f": f, "pub": pub}), [])
        pub["slope"]["value"] += 0.01
        del pub["ratio_sd"]
        self.assertEqual(js_eval(self.NAMES, "brkValFitCheck(DATA.f, DATA.pub)", {"f": f, "pub": pub}), ["slope", "ratio_sd"])
        self.assertEqual(len(js_eval(self.NAMES, "brkValFitCheck(null, DATA)", pub)), 5)


@unittest.skipUnless(NODE, "node not installed")
class ValuationSdLevels(unittest.TestCase):
    """Bear / Base / Bull at the SD levels (the wealth dashboard's Target price settings; AB, 10 Dec 2026): Base k SD
    from the mean, Bear / Bull j SD either side. On Groww's published 'all' fit of run 90c0d655 (as of 12 Nov 2026)."""
    NAMES = ["brkValRegression", "brkValRatio", "fmtNum", "brkValSdTrio"]
    FIT = {"slope": 4.229642796825565, "intercept": 104.32483843062298, "se": 12.5,
           "mean": 9.491947493027286, "sd": 0.8657462447032565}
    ADR0 = 22.931837906451413
    # the engine's published lines at ADR0: its ratio is (mean ∓ 1 SD) × ADR, its regression base slope × ADR + intercept
    PUB_RATIO = [197.81464877499548, 217.6678013266496, 237.5209538783037]
    PUB_REG_BASE = 201.31832144961663

    def test_default_is_mean_plus_minus_one_sd(self):
        reg = js_eval(self.NAMES, "brkValRegression(DATA.f, DATA.a)", {"f": self.FIT, "a": self.ADR0})
        rat = js_eval(self.NAMES, "brkValRatio(DATA.f, DATA.a)", {"f": self.FIT, "a": self.ADR0})
        self.assertAlmostEqual(reg[1], self.PUB_REG_BASE, places=9)
        self.assertAlmostEqual(reg[0], self.PUB_REG_BASE - 12.5); self.assertAlmostEqual(reg[2], self.PUB_REG_BASE + 12.5)
        for got, want in zip(rat, self.PUB_RATIO):
            self.assertAlmostEqual(got, want, places=9)   # the engine's ratio lines, unchanged at the default

    def test_base_and_band(self):
        f, a = self.FIT, 26
        reg = js_eval(self.NAMES, "brkValRegression(DATA.f, 26, 0.5, 2)", {"f": f})
        base = f["intercept"] + f["slope"] * a + 0.5 * f["se"]
        self.assertEqual([round(x, 9) for x in reg], [round(x, 9) for x in (base - 2 * f["se"], base, base + 2 * f["se"])])
        rat = js_eval(self.NAMES, "brkValRatio(DATA.f, 26, -1.5, 0.5)", {"f": f})
        m = f["mean"] - 1.5 * f["sd"]
        for got, want in zip(rat, ((m - 0.5 * f["sd"]) * a, m * a, (m + 0.5 * f["sd"]) * a)):
            self.assertAlmostEqual(got, want)

    def test_no_value_without_a_fit_or_an_adr(self):
        self.assertIsNone(js_eval(self.NAMES, "brkValRegression(null, 22)"))
        self.assertIsNone(js_eval(self.NAMES, "brkValRatio(DATA, null)", self.FIT))

    def test_labels(self):
        t = lambda k, j: js_eval(self.NAMES, f"brkValSdTrio({k}, {j})")
        self.assertEqual(t(0, 1), "−1 / Mean / +1 SD")
        self.assertEqual(t(0.5, 1), "−0.5 / +0.5 / +1.5 SD")
        self.assertEqual(t(1, 1), "Mean / +1 / +2 SD")


@unittest.skipUnless(NODE, "node not installed")
class ValuationFitMismatch(unittest.TestCase):
    """JB's review of #175 (10 Dec 2026): when the page's fit does not reproduce the engine's, Regression and Ratio
    are the engine's own published lines (fit and ∓ band), and the SD levels and data-from date are off."""
    NAMES = ["computeOLS", "brkValFit", "brkValFitCheck", "brkValEngineFit", "brkValRegression", "brkValRatio",
             "BRK_VAL_METHODS", "BRK_VAL_SCEN", "BRK_VAL_EDITABLE", "BRK_VAL_FIT_KEYS", "BRK_VAL_SD_BASE", "BRK_VAL_SD_BAND",
             "valuationNum", "valuationIsoDate", "valuationSameInput", "brkValInputOk", "brkValDefaults", "brkValInputsFor",
             "VALUATION_METHODS", "valuationTriangulate", "brkValModel", "brkValLatestDma", "brkValQuarter", "brkValContext"]
    DAYS = [{"date": f"2026-0{m}-1{d}", "dma": x, "price": y} for (m, d, x, y) in (
        (1, 0, 20.0, 200.0), (1, 1, 21.0, 212.0), (1, 2, 22.0, 215.0), (2, 0, 23.0, 231.0), (2, 1, 24.0, 236.0), (2, 2, 25.0, 252.0))]
    # the published 'all' fit: Groww's of run 90c0d655, which these six days do not reproduce
    PUB = {"slope": 4.229642796825565, "intercept": 104.32483843062298, "ratio_mean": 9.491947493027286,
           "ratio_sd": 0.8657462447032565, "fit_days": 221, "r2": 0.3}
    ADR = 22.931837906451413

    def ctx(self, saved=None, pub=None):
        pub = self.PUB if pub is None else pub
        X = {"days": self.DAYS, "inputs": {"all": {k: {"value": v} for k, v in pub.items()}},
             "common": {"band": {"value": 0.1}, "adr_now": {"value": self.ADR}, "close": {"value": 237.5, "rule": ""}},
             "weight": {"regression": {"value": 0.2}, "ratio": {"value": 0.3}, "adr": {"value": 0.5}},
             "sum": {"all": {"adr": {s: {"value": x, "rule": ""} for s, x in (("bear", 250), ("base", 280), ("bull", 310))}}}}
        return js_eval(self.NAMES, "(() => { const c = brkValContext(DATA.X, '2026-12-09', { GROWW: DATA.o }, 'GROWW', null);"
                       " return { locked: c.fitLocked, off: c.fitOff, eng: !!(c.fit && c.fit.engine), v: c.v, edited: c.edited, est: c.m.est.vals }; })()",
                       {"X": X, "o": saved or {}})

    def test_the_engines_lines_on_a_mismatch(self):
        c = self.ctx()
        self.assertTrue(c["locked"]); self.assertTrue(c["eng"])
        self.assertEqual(sorted(c["off"]), ["fit_days", "intercept", "ratio_mean", "ratio_sd", "slope"])
        b, a = self.PUB["slope"] * self.ADR, self.PUB["intercept"]
        for got, want in zip(c["est"]["reg"], (a + b * 0.9, a + b, a + b * 1.1)):          # slope term ∓ 10 %
            self.assertAlmostEqual(got, want, places=9)
        for got, want in zip(c["est"]["ratio"], (197.81464877499548, 217.6678013266496, 237.5209538783037)):   # published
            self.assertAlmostEqual(got, want, places=9)

    def test_sd_levels_and_data_from_are_off(self):
        c = self.ctx({"regBase": 1, "ratBand": 2, "from": "2026-01-11", "w0": 40})
        self.assertEqual((c["v"]["regBase"], c["v"]["ratBand"], c["v"]["from"]), (0, 1, None))
        self.assertEqual(c["edited"], ["w0"])   # the weights still apply
        b, a = self.PUB["slope"] * self.ADR, self.PUB["intercept"]
        self.assertAlmostEqual(c["est"]["reg"][1], a + b, places=9)

    def test_no_regression_or_ratio_without_the_published_fit(self):
        c = self.ctx(pub={"fit_days": 6})
        self.assertTrue(c["locked"]); self.assertFalse(c["eng"])
        self.assertIsNone(c["est"]["reg"]); self.assertIsNone(c["est"]["ratio"])

    def test_runs_that_publish_the_standard_error(self):
        # engine runs from 10 Dec 2026 (AB): Bear / Bull = Base ∓ the published SE, no band; on a mismatch the
        # engine's lines are Base ∓ that SE
        c = self.ctx(pub={**self.PUB, "se": 12.5})
        self.assertTrue(c["locked"]); self.assertTrue(c["eng"])
        base = self.PUB["intercept"] + self.PUB["slope"] * self.ADR
        for got, want in zip(c["est"]["reg"], (base - 12.5, base, base + 12.5)):
            self.assertAlmostEqual(got, want, places=9)
        f = js_eval(self.NAMES, "brkValFit(DATA, null)", self.DAYS)
        pub = {"slope": f["slope"], "intercept": f["intercept"], "ratio_mean": f["mean"], "ratio_sd": f["sd"], "fit_days": 6}
        self.assertFalse(self.ctx(pub={**pub, "se": f["se"]})["locked"])                 # the SE matches too
        self.assertEqual(self.ctx(pub={**pub, "se": f["se"] + 1})["off"], ["se"])        # a different SE is a mismatch

    def test_the_pages_fit_when_it_matches(self):
        f = js_eval(self.NAMES, "brkValFit(DATA, null)", self.DAYS)
        c = self.ctx({"regBase": 1}, {"slope": f["slope"], "intercept": f["intercept"], "ratio_mean": f["mean"], "ratio_sd": f["sd"], "fit_days": 6})
        self.assertFalse(c["locked"]); self.assertFalse(c["eng"])
        self.assertEqual(c["v"]["regBase"], 1)
        self.assertAlmostEqual(c["est"]["reg"][1], f["intercept"] + f["slope"] * self.ADR + f["se"], places=9)


@unittest.skipUnless(NODE, "node not installed")
class ValuationInputs(unittest.TestCase):
    """The drawer's inputs: defaults from the run, this browser's edits over them (brkValInputsFor), and the two
    triangulations (brkValModel, the exchanges' valuationTriangulate)."""
    NAMES = ["BRK_VAL_METHODS", "BRK_VAL_EDITABLE", "BRK_VAL_SD_BASE", "BRK_VAL_SD_BAND", "valuationNum", "valuationIsoDate",
             "valuationSameInput", "brkValInputOk", "brkValDefaults", "brkValInputsFor", "brkValSetOverride",
             "VALUATION_METHODS", "valuationTriangulate", "brkValRegression", "brkValRatio", "brkValModel"]
    X = {"weight": {"regression": {"value": 0.2}, "ratio": {"value": 0.3}, "adr": {"value": 0.5}},
         "common": {"adr_now": {"value": 22.7}}, "inputs": {}}
    BOUNDS = {"first": "2026-01-14", "last": "2026-12-09"}

    def inputs(self, saved):
        return js_eval(self.NAMES, "brkValInputsFor(brkValDefaults(DATA.X), DATA.o, 'GROWW', DATA.b)",
                       {"X": self.X, "o": {"GROWW": saved}, "b": self.BOUNDS})

    def test_defaults_from_the_run(self):
        d = js_eval(self.NAMES, "brkValDefaults(DATA)", self.X)
        self.assertEqual(d, {"adr": 22.7, "w0": 20, "w1": 30, "w2": 50, "regBase": 0, "regBand": 1, "ratBase": 0, "ratBand": 1, "from": None})
        self.assertIsNone(js_eval(self.NAMES, "brkValDefaults(DATA)", {**self.X, "weight": {}}))

    def test_saved_edits_over_the_defaults(self):
        out = self.inputs({"w0": 40, "ratBase": 0.5, "regBand": 2, "from": "2026-06-09", "adr": None})
        self.assertEqual(sorted(out["edited"]), ["adr", "from", "ratBase", "regBand", "w0"])
        self.assertEqual((out["v"]["w0"], out["v"]["ratBase"], out["v"]["adr"]), (40, 0.5, None))

    def test_unusable_saved_values_are_ignored(self):
        out = self.inputs({"w0": -5, "ratBase": 0.7, "regBand": 0, "from": "2025-12-01", "adr": 0, "w1": 30})
        self.assertEqual(out["edited"], [])   # out of range, not an SD level, before the data, same as the default

    def test_an_edit_back_to_the_default_is_removed(self):
        out = js_eval(self.NAMES, """(() => { const d = brkValDefaults(DATA);
          let o = brkValSetOverride({}, d, 'GROWW', 'w0', 35); const a = JSON.parse(JSON.stringify(o));
          o = brkValSetOverride(o, d, 'GROWW', 'w0', 20); return [a, o]; })()""", self.X)
        self.assertEqual(out, [{"GROWW": {"w0": 35}}, {}])

    def test_two_tables_and_the_weighted_average(self):
        fit = {"slope": 7, "intercept": 50, "se": 10, "mean": 9.5, "sd": 0.8}
        ctx = {"fit": fit, "adr45": 22.0, "adrLeg": [250, 280, 310]}
        v = {"adr": 23.0, "w0": 20, "w1": 30, "w2": 50, "regBase": 0, "regBand": 1, "ratBase": 0, "ratBand": 1}
        m = js_eval(self.NAMES, "brkValModel(DATA.c, DATA.v)", {"c": ctx, "v": v})
        self.assertFalse(m["estIsDma"])
        self.assertEqual((m["dma"]["adr"], m["est"]["adr"]), (22.0, 23.0))
        base = 0.2 * (50 + 7 * 23) + 0.3 * 9.5 * 23 + 0.5 * 280
        self.assertAlmostEqual(m["est"]["avg"][1], base)
        m2 = js_eval(self.NAMES, "brkValModel(DATA.c, { ...DATA.v, adr: null, w0: 40 })", {"c": ctx, "v": v})
        self.assertTrue(m2["estIsDma"])
        self.assertEqual(m2["est"]["adr"], 22.0)
        self.assertAlmostEqual(m2["dma"]["avg"][1], (0.4 * (50 + 7 * 22) + 0.3 * 9.5 * 22 + 0.5 * 280) / 1.2)   # Σ w × v ÷ Σ w

    def test_the_quarter_comes_from_the_as_of_date(self):
        q = lambda d: js_eval(["brkValQuarter"], f"brkValQuarter({d!r})")
        self.assertEqual(q("2026-11-13"), "Q3 FY27")
        self.assertEqual(q("2026-04-01"), "Q1 FY27")
        self.assertEqual(q("2026-06-30"), "Q1 FY27")
        self.assertEqual(q("2026-03-31"), "Q4 FY26")
        self.assertEqual(q("2027-01-05"), "Q4 FY27")
        self.assertEqual(q(""), "")

    def test_the_45dma_is_the_latest_published_45dma(self):
        # the series' last day can lack a 45-DMA (no price yet): the 45 DMA table takes the latest day that has one
        days = [{"date": "2026-11-11", "dma": 21.4}, {"date": "2026-11-12", "dma": 21.52}, {"date": "2026-11-13", "dma": None}]
        self.assertEqual(js_eval(["brkValLatestDma"], "brkValLatestDma(DATA)", days), {"date": "2026-11-12", "dma": 21.52})
        self.assertIsNone(js_eval(["brkValLatestDma"], "brkValLatestDma([])"))


@unittest.skipUnless(NODE, "node not installed")
class ValuationPeWindows(unittest.TestCase):
    """Which P/E bands the Valuation tab draws (brkValPeWindows)."""
    NAMES = ["brkValPeWindows"]
    ANGEL = {k: {} for k in ("all", "3m", "6m", "1y", "2y", "3y", "apr25")}
    GROWW = {k: {} for k in ("all", "3m", "6m")}   # listed Nov 2025: no 1y yet, no 3y / since Apr 2025

    def test_all_shows_the_workbook_windows_where_covered(self):
        self.assertEqual(js_eval(self.NAMES, "brkValPeWindows('all', DATA)", self.ANGEL), ["3y", "apr25"])

    def test_all_falls_back_to_the_whole_series(self):
        self.assertEqual(js_eval(self.NAMES, "brkValPeWindows('all', DATA)", self.GROWW), ["all"])

    def test_a_window_shows_its_own_band_or_none(self):
        self.assertEqual(js_eval(self.NAMES, "brkValPeWindows('6m', DATA)", self.GROWW), ["6m"])
        self.assertEqual(js_eval(self.NAMES, "brkValPeWindows('2y', DATA)", self.GROWW), [])
        self.assertEqual(js_eval(self.NAMES, "brkValPeWindows('all', DATA)", {}), [])



class Markup(unittest.TestCase):
    def test_shared_state_lives_in_the_shell(self):
        src = {n: (ROOT / "dashboard" / "js" / n).read_text() for n in ("30-brokers.js", "33-brokers-pat.js", "34-brokers-valuation.js")}
        self.assertIn("const BRK_PAT_LIVE = {};", src["30-brokers.js"])
        self.assertIn("BRK_PAT_LIVE[broker] =", src["33-brokers-pat.js"])
        self.assertIn("BRK_PAT_LIVE[broker]", src["34-brokers-valuation.js"])

    def test_valuation_is_laid_out_as_the_exchanges(self):
        # The strip, the bar with its Edit button, two tables, the workings, the P/E charts last; the exchanges' own parts
        src = (ROOT / "dashboard" / "js" / "34-brokers-valuation.js").read_text()
        page = src[src.index("const pePanels = "):]
        order = ["data-val-strip", "data-val-alerts", "data-val-bar", "data-val-tables", "data-val-how", "${pePanels.length ?", "data-val-dock"]
        at = [page.index(k) for k in order]
        self.assertEqual(at, sorted(at))
        for part in ("valuationBarHTML(", "valuationStripHTML(", "valuationTriPanel(", "valuationInputCells(", "valuationHowHTML("):
            self.assertIn(part, src)
        self.assertLess(page.index("'45 DMA'"), page.index("'ADR estimate'"))
        self.assertNotIn("brkValWin", src)   # no Timeline above the tables: the drawer's data-from date instead

    def test_valuation_inputs_are_in_a_drawer_saved_in_this_browser(self):
        src = (ROOT / "dashboard" / "js" / "34-brokers-valuation.js").read_text()
        self.assertIn("openRxDrawer(", src)
        self.assertIn("const BRK_VAL_STORAGE_KEY = 'brk_valuation_inputs_v1';", src)
        self.assertIn("localStorage.setItem(BRK_VAL_STORAGE_KEY", src)
        for k in ("adr", "w0", "w1", "w2", "regBase", "regBand", "ratBase", "ratBand", "from"):
            self.assertIn(f"'{k}'", src.split("const BRK_VAL_EDITABLE = ")[1].split("\n")[0])
        self.assertIn("data-vd-reset", src)

    def test_each_pe_chart_has_its_own_timeline(self):
        src = (ROOT / "dashboard" / "js" / "34-brokers-valuation.js").read_text()
        self.assertIn("brkValPeriods(`brkVal-${n}`", src)                     # one period control per chart
        self.assertIn("chartWin[`pe${i}`] = k; drawPe(`pe${i}`, k);", src)   # a pick redraws only its chart

    def test_regression_is_laid_out_as_the_exchanges(self):
        src = (ROOT / "dashboard" / "js" / "31-brokers-price.js").read_text()
        order = ["brkPriceHeroHTML(d, rows", "shareChecksHTML(d)", "${bar}", "Regression: share price vs fair value", "Regression: actual ÷ fair value (A/B)",
                 "title: `Ratio: price ÷ ADR-DMA${dma}`", "Regression fit: ADR-DMA${dma} → price", "Price and ADR-DMA${dma}, indexed", "${horizonPanel}\n  </div></div>`;"]
        page = src[src.index("<div class=\"rx\">${notes}"):]   # the tab's markup, once a period is fitted
        at = [page.index(k) for k in order]
        self.assertEqual(at, sorted(at))
        self.assertIn("rxSeg('brkLag'", src)        # extra lag
        self.assertIn("data-brk-from", src)         # or fit from a date
        self.assertNotIn("rxKpi(", src)             # no KPI tiles



@unittest.skipUnless(NODE, "node not installed")
class BrokerValuationPriceToBook(unittest.TestCase):
    """Motilal Oswal's P/B lines (AB, 19 Nov 2026): brkValIndex reads them, brkValPbWin picks the period."""
    NAMES = ["quarterSortKey", "brkValIndex", "BRK_VAL_WINDOWS", "BRK_PB_WINDOWS", "BRK_PB_DEFAULT", "brkValPbWin"]
    ROWS = [
        {"section": "pb_bands", "period_key": "3y", "line": "pb_mean", "value": 3.96, "rule": "2023-11-20 to 2026-11-18, 744 days"},
        {"section": "pb_bands", "period_key": "3y", "line": "pb_sd", "value": 0.71, "rule": ""},
        {"section": "pb_bands", "period_key": "1y", "line": "pb_mean", "value": 3.92, "rule": ""},
        {"section": "pb_book", "period_key": "Q2 FY 2027", "line": "bvps", "value": 257.73, "rule": ""},
        {"section": "pb_book", "period_key": "Q4 FY 2026", "line": "bvps", "value": 211.09, "rule": ""},
        {"section": "pb", "period_key": "2026-11-18", "line": "pb", "value": 4.77, "rule": "close …"},
        {"section": "pb", "period_key": "2026-11-18", "line": "bvps", "value": 257.73, "rule": ""},
        {"section": "pb", "period_key": "2026-11-17", "line": "pb", "value": 4.81, "rule": "close …"},
    ]

    def test_index(self):
        out = js_eval(self.NAMES, "(() => { const X = brkValIndex(DATA); return [X.pb, Object.keys(X.pbBands).sort(), X.book.map(b => b.quarter), Object.keys(X.sum)]; })()", self.ROWS)
        self.assertEqual([r["date"] for r in out[0]], ["2026-11-17", "2026-11-18"])
        self.assertEqual(out[0][1]["bvps"], 257.73)
        self.assertEqual(out[1], ["1y", "3y"])
        self.assertEqual(out[2], ["Q4 FY 2026", "Q2 FY 2027"])
        self.assertEqual(out[3], [])          # no ADR valuation: the tab shows only the P/B

    def test_period(self):
        self.assertEqual(js_eval(self.NAMES, "brkValPbWin(undefined, { '1y': {}, '3y': {} })"), "3y")
        self.assertEqual(js_eval(self.NAMES, "brkValPbWin('1y', { '1y': {}, '3y': {} })"), "1y")
        self.assertEqual(js_eval(self.NAMES, "brkValPbWin('3m', { '6m': {}, '1y': {} })"), "1y")
        self.assertIsNone(js_eval(self.NAMES, "brkValPbWin('3y', {})"))


if __name__ == "__main__":
    unittest.main()
