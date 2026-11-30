-- The migrate bookkeeping tables live in public, which Supabase exposes through the API.
-- Lock them the same way as mkt: row security on, and the public API roles can do nothing.
-- The app connects as the table owner, which is not subject to these policies.
alter table public.mkt_migrations enable row level security;
revoke all on table public.mkt_migrations from public;

do $$
begin
  if to_regclass('public.mkt_data_files') is not null then
    execute 'alter table public.mkt_data_files enable row level security';
    execute 'revoke all on table public.mkt_data_files from public';
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.mkt_migrations from anon, authenticated';
    if to_regclass('public.mkt_data_files') is not null then
      execute 'revoke all on table public.mkt_data_files from anon, authenticated';
    end if;
  end if;
end $$;

-- These functions already name their tables. Pin the search path so a caller cannot shadow them.
alter function mkt.city_state_name() set search_path = mkt, pg_catalog;
alter function mkt.city_state_code() set search_path = mkt, pg_catalog;
alter function mkt.map_pincodes() set search_path = mkt, pg_catalog;
alter function mkt.vendor_day(uuid, date) set search_path = mkt, pg_catalog;
alter function mkt.vendor_busy(uuid, date) set search_path = mkt, pg_catalog;
