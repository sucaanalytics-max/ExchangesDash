# Daily ADR post (JVB → CIO)

Runs 8:15 AM IST, Tue–Sat, covering the previous trading day.

1. `cd <ExchangesDash checkout> && git pull -q origin main` (data commits land on main).
2. `python3 -I tools/cio_adr/adr_daily.py --repo . --out /tmp/adr_<date>.png`
   It prints each exchange's latest date. If all three are older than the previous NSE trading day
   (e.g. a holiday), post nothing and say so in the thread. If only one lags, the image's footer says so; say it in the bullets too.
3. Write the bullets (30–50 words, plain words, one bullet per exchange), from the printed JSON only:

   **Exchange ADR · <Day> <D Mon>**
   • **NSE:** ₹X Cr, N% above/below recent <weekday>s. Week up/down N%, <vs 45-day average>.
   • **BSE:** … (say "on expiry" when the day was an expiry)
   • **MCX:** …

   "recent <weekday>s" = do3d_pct. "Week" = wow_pct. 45-day = vs45d_pct. "on expiry" when expiry_day is true.
4. Upload the PNG to Slack (slack_get_file_upload_url → curl POST bytes → slack_complete_file_upload)
   to the chosen channel with the bullets as initial_comment.
5. Post the image + bullets + Slack link in the project thread.
