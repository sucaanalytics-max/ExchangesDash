import unittest

import helpers  # noqa: F401  (puts scripts/ on sys.path)

import backfill_live_samples as b


def sample(ts, minute, total=1.0):
    return {"captured_ist": ts, "elapsed_minutes": minute, "total_revenue": total,
            "cash_revenue": 0.5, "options_revenue": 0.4, "futures_revenue": 0.1,
            "predicted_eod": None, "pred_method": "none"}


def session(day, samples, day_type="normal"):
    return {"date": day, "day_type": day_type, "samples": samples}


class PickSession(unittest.TestCase):
    def test_keeps_the_days_own_file_with_most_samples(self):
        a = session("2026-11-13", [sample("2026-11-13T09:15:00", 0)] * 2)
        bigger = session("2026-11-13", [sample("2026-11-13T09:15:00", 0)] * 3)
        carried = session("2026-11-12", [sample("2026-11-12T09:15:00", 0)] * 9)
        self.assertIs(b.pick_session("2026-11-13", [a, None, carried, bigger]), bigger)

    def test_holiday_commit_carrying_the_previous_session_is_skipped(self):
        carried = session("2026-11-23", [sample("2026-11-23T15:30:00", 375)])
        self.assertIsNone(b.pick_session("2026-11-24", [carried]))


class SessionRows(unittest.TestCase):
    def test_rows_match_the_live_writer(self):
        rows = b.session_rows("nse", session("2026-12-03", [
            sample("2026-12-03T09:20:24", 5, 2.59)], day_type="expiry"))
        self.assertEqual(len(rows), 1)
        r = rows[0]
        self.assertEqual((r["exchange"], r["trade_date"], r["elapsed_minutes"], r["day_type"]),
                         ("nse", "2026-12-03", 5, "expiry"))
        self.assertEqual(r["captured_at"], "2026-12-03T03:50:24Z")   # IST -> UTC
        self.assertEqual(r["total_revenue"], 2.59)
        self.assertIsNone(r["raw"])

    def test_drops_off_session_and_other_day_readings(self):
        rows = b.session_rows("bse", session("2026-10-16", [
            sample("2026-10-16T00:01:31", -554),      # overnight, before the open
            sample("2026-10-15T15:30:00", 375),       # the previous day
            sample("2026-10-16T09:15:30", 0),
            sample("2026-10-16T16:30:10", 435),
            sample("2026-10-16T16:35:00", 440),       # after the last poll minute
        ]))
        self.assertEqual([r["elapsed_minutes"] for r in rows], [0, 435])

    def test_one_row_per_minute_later_capture_wins(self):
        rows = b.session_rows("nse", session("2026-11-20", [
            sample("2026-11-20T10:15:05", 60, 10.0),
            sample("2026-11-20T10:15:40", 60, 10.5),
            sample("2026-11-20T09:15:10", 0, 0.1),
        ]))
        self.assertEqual([(r["elapsed_minutes"], r["total_revenue"]) for r in rows],
                         [(0, 0.1), (60, 10.5)])


class Sql(unittest.TestCase):
    def test_insert_ignores_existing_rows_and_quotes_text(self):
        rows = b.session_rows("nse", session("2026-11-20", [sample("2026-11-20T09:15:10", 0)],
                                             day_type="pre_expiry"))
        rows[0]["pred_method"] = "it's"
        sql = b.to_sql(rows)
        self.assertIn("insert into public.live_samples (exchange, trade_date", sql)
        self.assertIn("on conflict (exchange, trade_date, elapsed_minutes) do nothing;", sql)
        self.assertIn("'it''s'", sql)
        self.assertIn("null", sql)                    # predicted_eod
        self.assertNotIn("raw", sql)

    def test_batches(self):
        row = b.session_rows("nse", session("2026-11-20", [sample("2026-11-20T09:15:10", 0)]))[0]
        self.assertEqual(b.to_sql([row] * (b.BATCH + 1)).count("insert into"), 2)


if __name__ == "__main__":
    unittest.main()
