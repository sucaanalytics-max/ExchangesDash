"""
Exchange transaction-charge take rates at standard rates for TODAY (IST) —
one-side % × 2 (both sides of each trade), applied to:
  futures → notional turnover, options → premium turnover, cash → traded value.

Derived from scripts/fee_register.py (the single source of every rate):
fee_register.pricing_rate on today's IST date. Standard rates price every day
before fee_register.AS_CHARGED_FROM (1 Jan 2027) at the rules in force the day
before it, and every day from then on at the rule in force that day. These
constants are therefore right only for rows dated today: anything pricing a
row of another date (the BSE pipeline, the BSE live poller, which keys on the
trade date) calls fee_register.pricing_rate(exchange, product, row_date).
NSE has no fee change after 31 Dec 2026, so its constants still price every
NSE day (scripts/check_fee_pricing.py fails if that stops being true):
  NSE fut 0.00183 % / opt 0.03553 % / cash 0.00307 % (NSE/FA/73061),
  BSE fut nil / opt 0.03250 % / cash 0.00375 % to 31 Dec 2026,
      opt 0.03550 % / cash 0.00300 % from 1 Jan 2027 (BSE intimation, 17 Dec 2026).

dashboard/api/revenue.js keeps a JS copy of these numbers, the BSE ones as a
dated table; scripts/check_take_rates.py fails CI if the two drift apart.
"""

from fee_register import current_statutory_rate as _today

# NSE
NSE_TR_FUT  = _today("NSE", "fut")
NSE_TR_OPT  = _today("NSE", "opt")
NSE_TR_CASH = _today("NSE", "cash")

# NSE commodity derivatives — used only by nse_commodity_pipeline.py, so not
# in dashboard/api/revenue.js or check_take_rates.py's EXPECTED
NSE_TR_COM_FUT      = _today("NSE", "com_fut")
NSE_TR_COM_FUT_ELEC = _today("NSE", "com_fut_elec")
NSE_TR_COM_OPT      = _today("NSE", "com_opt")

# BSE — no futures fee
BSE_TR_FUT  = _today("BSE", "fut")
BSE_TR_OPT  = _today("BSE", "opt")
BSE_TR_CASH = _today("BSE", "cash")
