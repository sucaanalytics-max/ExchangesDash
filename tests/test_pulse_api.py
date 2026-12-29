"""/api/pulse (dashboard/api/pulse.js, _pulse-core.js), the feed behind OctoTusk's
Tusk Pulse page, in Node: the figures agreed with the desk for Thursday 24 Dec 2026
(from the closes to 23 Dec), parity with the live card and the Logic Tree it copies,
holidays, weekend and special sessions, the 1 Jan 2027 fee change, the brokers' 5D
ADR, and the handler's token check and per-section failures."""

import json
import subprocess
import unittest
from datetime import date, timedelta

from helpers import DASHBOARD, NODE, ROOT, js_eval

import expiry_calendar

CORE = DASHBOARD / "api" / "_pulse-core.js"
API = DASHBOARD / "api" / "pulse.js"
CLOSES = json.loads((ROOT / "tests" / "fixtures" / "pulse_sessions.json").read_text())

PRICING = {"changes": [{"product": "opt", "effective_from": "2027-01-01", "from_rate": 3250, "to_rate": 3550},
                       {"product": "cash", "effective_from": "2027-01-01", "from_rate": 375, "to_rate": 300}]}


def node(script):
    out = subprocess.run([NODE, "-"], input=script, capture_output=True, text=True)
    if out.returncode:
        raise RuntimeError(out.stderr)
    return json.loads(out.stdout)


def core(expr, data=None):
    return node(f"const c = require({json.dumps(str(CORE))}); const DATA = {json.dumps(data)};\n"
                f"process.stdout.write(JSON.stringify({expr}));")


def dashboard_data(rows, **extra):
    return {"daily": [{"date": d, "total_rev": v} for d, v in rows], "special_sessions": [], **extra}


def archive_day(iso, day_type, fractions, eod=50.0):
    labels = ["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00"]
    return {"date": iso, "day_type": day_type, "eod_revenue": eod,
            "checkpoints": {k: {"revenue": eod * f, "fraction": f} for k, f in zip(labels, fractions)}}


HISTORY = {"days": [
    archive_day("2026-12-15", "expiry", [.21, .40, .52, .66, .78, .93, 1]),
    archive_day("2026-12-16", "normal", [.22, .37, .50, .63, .75, .90, 1]),
    archive_day("2026-12-17", "normal", [.19, .36, .49, .64, .77, .91, 1]),
    archive_day("2026-12-18", "normal", [.24, .41, .55, .67, .79, .92, 1]),
    {"date": "2026-12-19", "day_type": "normal", "checkpoints": {"10:00": {"fraction": .2}}},   # incomplete
    archive_day("2026-12-21", "pre_expiry", [.18, .33, .47, .61, .74, .89, 1]),
]}


def poll(iso="2026-12-24", minutes=130, revenue=20.0, day_type="normal", predicted=51.0):
    hh, mm = divmod(555 + minutes, 60)
    return {"date": iso, "day_type": day_type, "samples": [
        {"captured_ist": f"{iso}T09:14:00", "elapsed_minutes": -1, "total_revenue": 0},
        {"captured_ist": f"{iso}T{hh:02d}:{mm:02d}:10", "elapsed_minutes": minutes, "total_revenue": revenue,
         "predicted_eod": predicted, "pred_method": "historical/normal/wd3"}]}


def pulse(data, hourly=None, history=None, inputs=None, now="2026-12-24T06:00:00Z", has_live=True, ex=None):
    return core("c.exchangePulse({ ...DATA, nowMs: Date.parse(DATA.now) })",
                {"data": data, "hourly": hourly, "history": history, "inputs": inputs, "now": now, "hasLive": has_live, "ex": ex})


@unittest.skipUnless(NODE, "node not installed")
class AgreedFigures(unittest.TestCase):
    """The design's numbers for Thursday 24 Dec, reproduced from the closes to 23 Dec. NSE's levels
    were 41.9 and 50.2 until moved expiries left the usual Monday (29 Dec 2026)."""

    #       usual   5D    10D   20D   45D   gap   down   up
    WANT = {"nse": (47.9, 57.6, 57.2, 60.4, 66.9, -9.7, 42.8, 51.3),
            "bse": (46.6, 18.8, 18.8, 20.8, 22.3, -6.5, 43.8, 52.5),
            "mcx": (14.5, 10.7, 12.9, 13.6, 14.7, -7.2, 13.2, 15.8)}

    def test_thursday_24_december(self):
        for ex, want in self.WANT.items():
            with self.subTest(ex=ex):
                out = pulse(dashboard_data(CLOSES[ex]), poll(), HISTORY, ex=ex)
                a = out["averages"]
                got = [a[k]["value"] for k in ("usual", "d5", "d10", "d20", "d45")]
                got += [out["trend"]["gap_pct"], out["levels"]["negative"], out["levels"]["positive"]]
                self.assertEqual(tuple(round(x, 1) for x in got), want)
                self.assertEqual((out["date"], out["weekday"], out["kind"], out["state"]),
                                 ("2026-12-24", "Thursday", "projected", "live"))
                self.assertEqual(out["trend"]["state"], "negative")

    def test_holding_a_level_for_twenty_sessions_lands_on_the_threshold(self):
        # The levels before the weekday factor, held for 20 sessions, put 20D exactly ±5% from 45D
        for ex, rows in CLOSES.items():
            out = pulse(dashboard_data(rows), poll(), HISTORY)
            for side, gap in (("positive", 5), ("negative", -5)):
                pace = out["levels"][side] / out["levels"]["weekday_factor"]
                later = [v for _, v in rows] + [pace] * 20
                got = (sum(later[-20:]) / 20) / (sum(later[-45:]) / 45) * 100 - 100
                self.assertAlmostEqual(got, gap, delta=0.02, msg=f"{ex} {side}")

    def test_the_close_moves_the_averages_not_the_yardsticks(self):
        rows = CLOSES["nse"]
        during = pulse(dashboard_data(rows), poll(), HISTORY)
        after = pulse(dashboard_data(rows + [["2026-12-24", 46.054]]), poll(minutes=405, revenue=45.9), HISTORY,
                      now="2026-12-24T15:00:00Z")
        self.assertEqual((after["kind"], after["state"], after["value"]), ("actual", "closed", 46.054))
        self.assertEqual(after["averages"]["usual"], during["averages"]["usual"])
        self.assertEqual(after["levels"], during["levels"])
        self.assertNotEqual(after["averages"]["d20"], during["averages"]["d20"])
        self.assertAlmostEqual(after["vs_usual_pct"], (46.054 / after["averages"]["usual"]["value"] - 1) * 100, places=2)

    def test_no_live_feed_shows_the_last_finished_session(self):
        out = pulse(dashboard_data(CLOSES["mcx"]), None, None, has_live=False)
        self.assertEqual((out["date"], out["kind"], out["state"], out["has_live"]), ("2026-12-23", "actual", "closed", False))
        self.assertIsNone(out["captured_ist"])


LIVE_NAMES = ["INTRADAY_CHECKPOINTS", "SESSION_MINUTES", "LIVE_STALE_MINUTES", "NO_FLAGS", "quantile", "dayFractionAt",
              "istDateOf", "liveStatus", "liveDefaultType", "liveDayPool", "typicalPathRange", "sessionClock",
              "intradayMethodLabel", "liveCardModel"]


@unittest.skipUnless(NODE, "node not installed")
class DashboardParity(unittest.TestCase):
    def test_estimate_is_the_live_cards_headline(self):
        cases = [poll(minutes=m, day_type=t) for m in (3, 45, 130, 288, 404, 405, 430) for t in ("normal", "expiry", "pre_expiry")]
        for history in (HISTORY, {"days": HISTORY["days"][:2]}, {"days": []}, None):
            data = {"cases": cases, "history": history}
            want = js_eval(LIVE_NAMES, "DATA.cases.map(h => { const m = liveCardModel(h, DATA.history, [], "
                                       "{ kind: 'live', isToday: true, age: 1 }); return [m.pred, m.booked, m.predSource, m.elapsed]; })", data)
            got = core("DATA.cases.map(h => { const e = c.liveEstimate(h, DATA.history); "
                       "return [e.value, e.booked, e.source, e.elapsed]; })", data)
            self.assertEqual(got, want)

    def test_a_file_without_polls_has_no_estimate(self):
        empty = {"date": "2026-12-24", "samples": [{"elapsed_minutes": -5, "total_revenue": 0}]}
        self.assertEqual(core("[c.liveEstimate(DATA, null), c.liveEstimate(null, null)]", empty), [None, None])
        self.assertEqual(pulse(dashboard_data(CLOSES["nse"]), empty)["date"], "2026-12-23")

    def test_live_delayed_closed(self):
        at = "2026-12-24T11:25:10"
        times = {"2026-12-24T06:00:00Z": "live", "2026-12-24T06:15:00Z": "live", "2026-12-24T06:30:00Z": "delayed",
                 "2026-12-24T10:29:00Z": "delayed", "2026-12-24T10:30:00Z": "closed", "2026-12-25T06:00:00Z": "closed"}
        got = core("DATA.times.map(t => c.sessionState('2026-12-24', DATA.at, Date.parse(t)))", {"at": at, "times": list(times)})
        self.assertEqual(got, list(times.values()))

    def test_trend_is_the_logic_trees_check_1(self):
        settings = [{}, {"logic_tree": {"windows_sessions": {"short": 5, "mid": 15, "long": 30},
                                        "momentum_gap_pct": {"strong": 20, "moderate": 3, "flat": -2}}},
                    {"logic_tree": {"windows_sessions": {"short": 30, "mid": 15, "long": 30}}}]
        for inputs in settings:
            for ex, rows in CLOSES.items():
                data = {"rows": [{"date": d, "total_rev": v} for d, v in rows], "inputs": inputs}
                want = js_eval(["LT_DEFAULTS", "ltSettingsFrom", "ltMean", "ltMomentum"],
                               "(() => { const m = ltMomentum(DATA.rows, ltSettingsFrom(DATA.inputs)); return [m.gap * 100, m.band]; })()", data)
                got = core("(() => { const t = c.trendNow(c.sessionsOf({ daily: DATA.rows }), c.trendSettings(DATA.inputs)); return [t.gap_pct, t.state]; })()", data)
                self.assertAlmostEqual(got[0], want[0], places=9)
                self.assertEqual(got[1], {"strong": "positive", "moderate": "positive"}.get(want[1], want[1]), ex)


def weekdays(start, n):
    out, d = [], date.fromisoformat(start)
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


@unittest.skipUnless(NODE, "node not installed")
class MovedExpiry(unittest.TestCase):
    """An expiry that a holiday moved onto another weekday is not one of its usual days."""

    MONDAYS = ["2026-10-19", "2026-11-09", "2026-11-23"]            # before the Tuesday holidays of 20 Oct, 10 and 24 Nov

    def test_rules_are_the_expiry_calendars(self):
        want = [{k: r[k] for k in ("exchange", "effective_from", "effective_to", "weekday")} for r in expiry_calendar.EXPIRY_RULES]
        self.assertEqual(core("c.EXPIRY_RULES"), want)

    def test_moved_days_are_the_dashboards_off_weekday_expiries(self):
        names = ["EXPIRY_RULES", "EXPIRY_DOW_NAMES", "EQUITY_HOLIDAYS", "isExchangeHoliday", "expiryRuleFor", "isScheduledExpiry",
                 "expiryCanTrade", "computeWeekExpiryDates"]
        for ex, want in (("nse", self.MONDAYS), ("bse", [])):
            data = {"ex": ex, "rows": [{"date": d, "total_rev": v} for d, v in CLOSES[ex]]}
            theirs = js_eval(names, "computeWeekExpiryDates(DATA.rows, DATA.ex).map(r => r.expiryDate).filter(d => !isScheduledExpiry(DATA.ex, d))", data)
            ours = core("(() => { const t = new Set(DATA.rows.map(r => r.date)); return DATA.rows.map(r => r.date)"
                        ".filter(d => c.movedExpiry(DATA.ex, d, t, '2026-12-24')); })()", data)
            self.assertEqual((theirs, ours), (want, want), ex)

    def test_usual_monday_takes_older_mondays_instead(self):
        rows = [r for r in CLOSES["nse"]] + [["2026-12-24", 46.054]]
        mondays = [v for d, v in rows if date.fromisoformat(d).weekday() == 0 and d not in self.MONDAYS][-8:]
        out = pulse(dashboard_data(rows), poll("2026-12-28"), HISTORY, now="2026-12-28T06:00:00Z", ex="nse")
        usual = out["averages"]["usual"]
        self.assertAlmostEqual(usual["value"], sum(mondays) / 8, places=3)
        self.assertEqual((usual["n"], usual["from"], usual["to"], usual["skipped"]), (8, "2026-10-12", "2026-12-21", self.MONDAYS))
        # The close does not move it, and MCX, which has no weekly expiry, leaves nothing out
        after = pulse(dashboard_data(rows + [["2026-12-28", 70.0]]), None, None, ex="nse")
        self.assertEqual((after["averages"]["usual"], after["levels"]), (usual, out["levels"]))
        self.assertEqual(pulse(dashboard_data(CLOSES["mcx"]), None, None, has_live=False, ex="mcx")["averages"]["usual"]["skipped"], [])

    def test_known_once_the_holiday_has_passed_and_never_from_the_future(self):
        t = ["2027-01-22", "2027-01-25", "2027-01-27"]
        got = core("['2027-01-25', '2027-01-26', '2027-01-27', '2027-02-01'].map(f => c.movedExpiry('nse', '2027-01-25', new Set(DATA), f))", t)
        self.assertEqual(got, [False, False, True, True])
        self.assertEqual(core("DATA.map(d => c.movedExpiry('nse', d, new Set(DATA), '2027-02-01'))", t), [False, True, False])

    def test_two_holidays_before_the_expiry(self):
        t = ["2027-04-12", "2027-04-13", "2027-04-16"]              # BSE: Wed 14 and Thu 15 Apr are holidays
        self.assertEqual(core("DATA.map(d => c.movedExpiry('bse', d, new Set(DATA), '2027-04-19'))", t), [False, True, False])


@unittest.skipUnless(NODE, "node not installed")
class Calendar(unittest.TestCase):
    def test_a_holiday_falls_back_a_week_in_5d(self):
        rows = [[d, 10.0] for d in weekdays("2026-10-05", 60) if d != "2026-12-24"]
        rows = [[d, 40.0 if d == "2026-12-17" else v] for d, v in rows if d <= "2026-12-25"]
        d5 = pulse(dashboard_data(rows), None, None)["averages"]["d5"]
        self.assertEqual((d5["value"], d5["from"], d5["to"]), (16.0, "2026-12-17", "2026-12-25"))

    def test_weekend_and_special_sessions_stay_out(self):
        rows = CLOSES["nse"]
        plain = pulse(dashboard_data(rows), poll(), HISTORY)
        noisy = dashboard_data(rows + [["2026-12-19", 900.0], ["2026-12-20", 900.0]])
        self.assertEqual(pulse(noisy, poll(), HISTORY), plain)
        # A poll file from a special session, or for a weekend, never becomes the day on show
        data = dashboard_data(rows, special_sessions=[{"date": "2026-12-24", "total_rev": 7.0}])
        self.assertEqual(pulse(data, poll(), HISTORY)["date"], "2026-12-23")
        self.assertEqual(pulse(dashboard_data(rows), poll("2026-12-26"), HISTORY)["date"], "2026-12-23")

    def test_short_history_is_null_not_a_shorter_average(self):
        out = pulse(dashboard_data(CLOSES["nse"][-12:]), None, None)
        self.assertIsNotNone(out["averages"]["d10"])
        self.assertEqual([out["averages"][k] for k in ("usual", "d20", "d45")] + [out["trend"], out["levels"], out["vs_usual_pct"]], [None] * 6)
        self.assertIsNone(pulse({"daily": []}))

    def test_fee_change_on_1_january(self):
        rows = CLOSES["bse"] + [[d, 20.0] for d in weekdays("2026-12-24", 6)]
        old = pulse(dashboard_data(rows, fee_pricing=PRICING), None, None)
        self.assertEqual((old["date"], old["fee_change"]), ("2026-12-31", None))
        # The first day at the new fees is compared with sessions priced before them
        new = pulse(dashboard_data(rows, fee_pricing=PRICING), poll("2027-01-01"), HISTORY, now="2027-01-01T06:00:00Z")
        self.assertEqual(new["fee_change"], {"from": "2027-01-01", "spans": ["usual", "d5", "d10", "d20", "d45", "levels"]})
        # and each average drops off the list once it no longer reaches back past the change
        later = dashboard_data(rows + [[d, 20.0] for d in weekdays("2027-01-01", 15)], fee_pricing=PRICING)
        self.assertEqual(pulse(later, None, None)["fee_change"]["spans"], ["usual", "d20", "d45", "levels"])
        self.assertIsNone(pulse(dashboard_data(CLOSES["nse"], fee_pricing={"changes": []}), None, None)["fee_change"])


SEGS = ["fo", "cash", "comm", "mtf_gross", "mtf_nii"]


@unittest.skipUnless(NODE, "node not installed")
class BrokersMtfGift(unittest.TestCase):
    def broker(self, rows, as_of="2026-12-24"):
        return core("c.brokerPulse(DATA.rows, DATA.segs, DATA.asOf)", {"rows": rows, "segs": SEGS, "asOf": as_of})

    def rows(self):
        out = []
        for i, d in enumerate(weekdays("2026-12-07", 14)):
            for seg, v in (("fo", 10 + i), ("cash", 2), ("comm", 1), ("mtf_gross", 5)):
                out.append({"trade_date": d, "segment": seg, "revenue_cr": str(v), "regime": "actual" if d < "2026-12-10" else "projected"})
            out.append({"trade_date": d, "segment": "mtf_net", "revenue_cr": 99, "regime": "actual"})
        return out

    def test_5d_against_the_five_before(self):
        # 14 sessions to 24 Dec; MTF for the 24th is not out yet, so the week ends on the 23rd
        rows = [r for r in self.rows() if not (r["trade_date"] == "2026-12-24" and r["segment"] == "mtf_gross")]
        got = self.broker(rows)
        self.assertEqual((got["date"], got["from"]), ("2026-12-23", "2026-12-17"))
        self.assertEqual((got["value"], got["previous"]), (28.0, 23.0))        # 18 + F&O 8..12 → mean 28
        self.assertAlmostEqual(got["change_pct"], (28 / 23 - 1) * 100, places=3)
        self.assertTrue(got["estimate"])

    def test_commodity_only_days_and_later_days_are_left_out(self):
        extra = [{"trade_date": "2026-12-25", "segment": s, "revenue_cr": 500, "regime": "projected"} for s in SEGS[:4]]
        rows = [r for r in self.rows() if r["trade_date"] != "2026-12-22" or r["segment"] == "comm"] + extra
        got = self.broker(rows)
        self.assertEqual((got["date"], got["from"]), ("2026-12-24", "2026-12-15"))   # Tuesday falls back a week
        self.assertIsNone(self.broker(rows[:10]))

    def test_mtf_book(self):
        book = {"combined": [{"date": "2026-12-21", "total_cr": 200.0}, {"date": "2026-12-22", "total_cr": 198.0}]}
        self.assertEqual(core("c.mtfPulse(DATA)", book), {"value": 198, "date": "2026-12-22", "previous": 200,
                                                          "previous_date": "2026-12-21", "change_pct": -1})
        self.assertIsNone(core("c.mtfPulse({ combined: [] })"))

    def test_gift_nifty_keeps_its_own_time(self):
        live = {"market_status": {"giftnifty": {"LASTPRICE": 25444.5, "PERCHANGE": -0.01, "TIMESTMP": "25-Dec-2026 16:17", "EXPIRYDATE": "29-Dec-2026"}}}
        self.assertEqual(core("c.giftPulse(DATA)", live),
                         {"value": 25444.5, "change_pct": -0.01, "at_ist": "2026-12-25T16:17", "expiry": "29-Dec-2026"})
        for bad in ({}, {"market_status": {"giftnifty": {"LASTPRICE": 25444.5}}}, {"market_status": {"giftnifty": {"LASTPRICE": "-", "TIMESTMP": "25-Dec-2026 16:17"}}}):
            self.assertIsNone(core("c.giftPulse(DATA)", bad))


HANDLER = r"""
const handler = require(%(api)s);
const DATA = %(data)s;
Object.assign(process.env, DATA.env);
const urls = [];
console.log = () => {};
const realTimeout = setTimeout;
if (DATA.hang.length) globalThis.setTimeout = (fn, ms) => realTimeout(fn, ms / 50);
globalThis.fetch = async (url, opts) => {
  urls.push(url);
  const name = String(url).split('?')[0].split('/').pop();
  if (DATA.hang.includes(name)) return new Promise(() => {});
  if (!(name in DATA.files)) return { ok: false, status: 404, headers: new Map(), json: async () => ({}) };
  return { ok: true, status: 200, headers: new Map(), json: async () => DATA.files[name] };
};
const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
handler({ method: DATA.method, headers: DATA.headers, query: {} }, res).then(() =>
  process.stdout.write(JSON.stringify({ code: res.code, body: res.body, cache: res.headers['Cache-Control'], urls })));
"""
TOKEN = "t" * 40


@unittest.skipUnless(NODE, "node not installed")
class Handler(unittest.TestCase):
    def call(self, auth=f"Bearer {TOKEN}", token=TOKEN, files=None, method="GET", hang=()):
        env = {"BROKERS_SUPABASE_KEY": "publishable"}
        if token is not None:
            env["PULSE_READ_TOKEN"] = token
        data = {"env": env, "files": files or {}, "hang": list(hang), "method": method, "headers": {"authorization": auth} if auth is not None else {}}
        return node(HANDLER % {"api": json.dumps(str(API)), "data": json.dumps(data)})

    def test_refuses_everything_but_the_token(self):
        cases = [("Bearer wrong", TOKEN), (None, TOKEN), ("", TOKEN), (TOKEN, TOKEN), (f"bearer {TOKEN}", TOKEN), (f"Bearer {TOKEN}x", TOKEN),
                 ("Bearer ", ""), ("Bearer undefined", None), ("Bearer short", "short")]
        for auth, token in cases:
            with self.subTest(auth=auth, token=token):
                r = self.call(auth, token)
                self.assertEqual((r["code"], r["body"], r["urls"], r["cache"]), (401, {"error": "Unauthorized"}, [], "private, no-store"))
        self.assertEqual(self.call(method="POST")["code"], 405)

    def test_one_source_down_leaves_the_rest(self):
        files = {f"{ex}_dashboard_data.json": dashboard_data(rows) for ex, rows in CLOSES.items() if ex != "bse"}
        files["mtf_daily.json"] = {"combined": [{"date": "2026-12-22", "total_cr": 198.0}]}
        files["sb_runs"] = [{"run_id": "r1", "as_of_date": "2026-12-24"}]
        files["sb_daily_revenue"] = [r for r in BrokersMtfGift().rows() if r["segment"] != "mtf_net"]
        r = self.call(files=files)
        self.assertEqual((r["code"], r["cache"]), (200, "private, no-store"))
        self.assertEqual(r["body"]["unavailable"], ["bse", "gift_nifty"])
        self.assertIsNone(r["body"]["exchanges"]["bse"])
        self.assertEqual(r["body"]["exchanges"]["nse"]["date"], "2026-12-23")     # no live files: the last close
        self.assertEqual(r["body"]["exchanges"]["nse"]["levels"], pulse(dashboard_data(CLOSES["nse"]), ex="nse")["levels"])
        self.assertEqual([b["label"] for b in r["body"]["brokers"]], ["Groww", "Angel One", "Motilal Oswal"])
        self.assertEqual(r["body"]["mtf"]["value"], 198)

    def test_a_section_that_never_answers_does_not_hold_back_the_rest(self):
        files = {f"{ex}_dashboard_data.json": dashboard_data(rows) for ex, rows in CLOSES.items()}
        r = self.call(files=files, hang=["sb_runs"])
        self.assertEqual(r["code"], 200)
        self.assertEqual(r["body"]["unavailable"], ["broker:GROWW", "broker:ANGELONE", "broker:MOSL", "mtf", "gift_nifty"])
        self.assertEqual(r["body"]["exchanges"]["nse"]["date"], "2026-12-23")

    def test_everything_down_still_answers(self):
        r = self.call()
        self.assertEqual(r["code"], 200)
        self.assertEqual(len(r["body"]["unavailable"]), 8)
        self.assertNotIn("GitHub", json.dumps(r["body"]))                     # no upstream error text

    def test_never_publicly_cached(self):
        rules = {h["source"]: h["headers"] for h in json.loads((DASHBOARD / "vercel.json").read_text())["headers"]}
        self.assertEqual(rules["/api/pulse"], [{"key": "Cache-Control", "value": "private, no-store"}])


if __name__ == "__main__":
    unittest.main()
