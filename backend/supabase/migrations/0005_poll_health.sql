-- One row, server clock, no student data. Only service-role callers can renew.
begin;
create table if not exists public.poll_health (
  singleton boolean primary key default true check (singleton),
  seen_at timestamptz not null
);
alter table public.poll_health enable row level security;
revoke all on public.poll_health from public, anon, authenticated;
grant select, insert, update on public.poll_health to service_role;

create or replace function public.poll_primary_ready(renew boolean default false)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if renew then
    insert into public.poll_health(singleton,seen_at) values(true,clock_timestamp())
      on conflict (singleton) do update set seen_at = excluded.seen_at;
  end if;
  return exists(select 1 from public.poll_health where singleton
    and seen_at between clock_timestamp() - interval '85 seconds' and clock_timestamp());
end;
$$;
revoke all on function public.poll_primary_ready(boolean) from public, anon, authenticated;
grant execute on function public.poll_primary_ready(boolean) to service_role;
commit;
