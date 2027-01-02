-- ============================================================================
-- valuation_inputs: the Valuation Model's inputs, saved for everyone
-- ============================================================================
-- Applied to the ExchangesDash Supabase project on 23 Nov 2026; this file is the record of
-- it, not a step to run again. Brokers' rows (ANGELONE, GROWW) were added by
-- valuation_inputs_brokers.sql, whose checks this file already carries. The inputs drawer on the Valuation Model tab keeps edits in
-- each viewer's browser until they are saved for everyone, here:
--
--   valuation_inputs      one row per exchange or broker: the sparse overrides of
--                         dashboard/data/valuation_inputs.json, the same shape the
--                         browser keeps, e.g. {"pe1": 48, "adr": null}; a number in
--                         "adr" comes with "adrQ", the quarter it is for ("Q4 FY 2027")
--   valuation_inputs_log  every change, before and after, for audit: written by
--                         the trigger below in the same transaction as the change
--   excel_sync_runs       for an Excel mirror that was not built: unused
--
-- Writer: dashboard/api/valuation-inputs.js (Vercel), with the service-role key
-- (settings: docs/AUTH.md); a save needs a signed-in person and the PIN.
-- Its GET serves the inputs to signed-in people, so the tables need no
-- public access: RLS is on with no policies and the public roles hold no privileges,
-- leaving the service role (which bypasses RLS) as the only reader and writer.
-- updated_by / changed_by are the e-mail of the person who saved.
-- ============================================================================

begin;

create table if not exists public.valuation_inputs (
  exchange   text        primary key check (exchange in ('bse', 'mcx', 'nse', 'ANGELONE', 'GROWW')),
  inputs     jsonb       not null default '{}'::jsonb,   -- sparse overrides, {"pe1": 48, "adr": null}
  updated_at timestamptz not null default now(),
  updated_by text                                         -- who saved: their e-mail
);

comment on table public.valuation_inputs is
  'Shared Valuation Model inputs per exchange: overrides of dashboard/data/valuation_inputs.json, written by /api/valuation-inputs.';

create table if not exists public.valuation_inputs_log (
  id         bigserial   primary key,
  exchange   text        not null check (exchange in ('bse', 'mcx', 'nse', 'ANGELONE', 'GROWW')),
  before     jsonb,
  after      jsonb,
  changed_at timestamptz not null default now(),
  changed_by text                                         -- who saved: their e-mail
);

comment on table public.valuation_inputs_log is
  'Audit trail of valuation_inputs: one row per change, the overrides before and after.';

create index if not exists valuation_inputs_log_latest
  on public.valuation_inputs_log (exchange, changed_at desc);

create table if not exists public.excel_sync_runs (
  id            bigserial   primary key,
  trigger       text        not null check (trigger in ('scheduled', 'manual')),
  status        text        not null default 'queued'
                            check (status in ('queued', 'running', 'success', 'partial', 'failed')),
  requested_at  timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  files         jsonb,                                    -- per-file results
  error         text,
  github_run_id bigint
);

comment on table public.excel_sync_runs is
  'Runs of the Excel mirror (inputs and results into the workbooks): trigger, status and per-file results.';

create index if not exists excel_sync_runs_latest
  on public.excel_sync_runs (requested_at desc);

-- The audit log, atomic with the change: one row per insert or update that changes
-- the inputs (an insert's "before" is {}); changed_by is the writer's updated_by.
create or replace function public.valuation_inputs_log_change()
returns trigger language plpgsql set search_path = public as $$
declare
  prev jsonb := case when tg_op = 'UPDATE' then old.inputs else '{}'::jsonb end;
begin
  if new.inputs is not distinct from prev then
    return new;
  end if;
  insert into public.valuation_inputs_log (exchange, before, after, changed_by)
  values (new.exchange, prev, new.inputs, new.updated_by);
  return new;
end;
$$;

drop trigger if exists valuation_inputs_log_change on public.valuation_inputs;
create trigger valuation_inputs_log_change
  after insert or update on public.valuation_inputs
  for each row execute function public.valuation_inputs_log_change();

-- Service role only: RLS on with no policies, nothing granted to the public roles
alter table public.valuation_inputs     enable row level security;
alter table public.valuation_inputs_log enable row level security;
alter table public.excel_sync_runs      enable row level security;
revoke all on public.valuation_inputs, public.valuation_inputs_log, public.excel_sync_runs from anon, authenticated;
revoke all on sequence public.valuation_inputs_log_id_seq, public.excel_sync_runs_id_seq from anon, authenticated;
revoke all on function public.valuation_inputs_log_change() from public, anon, authenticated;

commit;

-- Checks
--   select exchange, inputs, updated_at from public.valuation_inputs order by exchange;
--   select * from public.valuation_inputs_log order by changed_at desc limit 20;
--   select * from public.excel_sync_runs order by requested_at desc limit 10;
