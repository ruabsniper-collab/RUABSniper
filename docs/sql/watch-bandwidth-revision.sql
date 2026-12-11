-- Run in RUAB Sniper's SQL Editor before activating the bandwidth-saving worker.
-- Read-only function: no new tables, triggers, or changes to existing watch rows.
begin;
create or replace function public.worker_watch_revision()
returns text language sql stable security invoker set search_path = ''
as $$
  select pg_catalog.md5(coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(w) order by w.id)::text, '[]'))
  from public.watches w;
$$;
revoke all on function public.worker_watch_revision() from public, anon, authenticated;
grant execute on function public.worker_watch_revision() to service_role;
commit;

-- Should return one 32-character fingerprint, not anyone's watch data.
select public.worker_watch_revision();
