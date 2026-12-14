-- Only public Rutgers availability changes, never watches, subscribers or push endpoints.
create table if not exists public.seat_openings (
  term_year smallint not null check (term_year between 2000 and 2100),
  term_code smallint not null check (term_code in (0,1,7,9)),
  index_number text not null check (index_number ~ '^[0-9]{1,6}$'),
  opened_ms bigint not null check (opened_ms > 0),
  duration_ms bigint check (duration_ms > 0),
  primary key (term_year, term_code, index_number, opened_ms)
);
alter table public.seat_openings enable row level security;
revoke all on public.seat_openings from public, anon, authenticated;
grant select on public.seat_openings to anon, authenticated;
grant select, insert, update, delete on public.seat_openings to service_role;
create index if not exists seat_openings_age on public.seat_openings(opened_ms);
drop policy if exists recent_openings on public.seat_openings;
create policy recent_openings on public.seat_openings for select to anon, authenticated
  using (opened_ms >= extract(epoch from now() - interval '30 days')::bigint * 1000);

create or replace function public.seat_history(p_year int, p_term int, p_indexes text[])
returns table(index_number text, openings bigint, completed bigint, median_ms double precision)
language sql stable security invoker set search_path = '' as $$
  select s.index_number, count(*), count(s.duration_ms),
         percentile_cont(0.5) within group (order by s.duration_ms)
  from public.seat_openings s
  where s.term_year=p_year and s.term_code=p_term and s.index_number=any(p_indexes)
    and cardinality(p_indexes) between 1 and 250
    and s.opened_ms between extract(epoch from now() - interval '30 days')::bigint * 1000
                         and (extract(epoch from now()) * 1000)::bigint
  group by s.index_number;
$$;
revoke execute on function public.seat_history(int,int,text[]) from public;
grant execute on function public.seat_history(int,int,text[]) to anon, authenticated, service_role;
