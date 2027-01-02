-- ============================================================================
-- valuation_inputs: rows for the brokers with a PAT model (Angel One, Groww)
-- ============================================================================
-- Run once on the ExchangesDash Supabase project (NSE-BSE), before deploying the page that
-- saves brokers' inputs for everyone. It only widens the two checks on the exchange column:
-- no row changes, and the exchanges' saves go on as before. The key is sb_brokers.broker_id;
-- a row holds the inputs of that broker's Valuation Model and PAT Predictor tabs that differ
-- from the engine's published defaults. The log, its trigger and the privileges
-- (valuation_sync_schema.sql) cover the new rows as they are.
-- ============================================================================

begin;

alter table public.valuation_inputs
  drop constraint valuation_inputs_exchange_check,
  add constraint valuation_inputs_exchange_check
    check (exchange in ('bse', 'mcx', 'nse', 'ANGELONE', 'GROWW'));

alter table public.valuation_inputs_log
  drop constraint valuation_inputs_log_exchange_check,
  add constraint valuation_inputs_log_exchange_check
    check (exchange in ('bse', 'mcx', 'nse', 'ANGELONE', 'GROWW'));

commit;
