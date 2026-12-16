-- Successful NB feed observations only. UTC milliseconds. Never infer uptime
-- from the existence or absence of openings.
create table if not exists public.seat_coverage (
  term_year smallint not null check (term_year between 2000 and 2100),
  term_code smallint not null check (term_code in (0,1,7,9)),
  start_ms bigint not null check (start_ms > 0),
  end_ms bigint not null check (end_ms > start_ms),
  primary key (term_year,term_code,start_ms)
);
alter table public.seat_coverage enable row level security;
revoke all on public.seat_coverage from public,anon,authenticated;
grant select,insert,update,delete on public.seat_coverage to service_role;
grant select on public.seat_coverage to anon,authenticated;
drop policy if exists recent_coverage on public.seat_coverage;
create policy recent_coverage on public.seat_coverage for select to anon,authenticated
  using (end_ms >= (extract(epoch from now())*1000)::bigint - 31*86400000::bigint);

create or replace function public.seat_history_window(p_year int,p_term int,p_indexes text[])
returns table (index_number text, days int, openings bigint, last_ms bigint, completed bigint,
  median_ms double precision, mean_ms double precision, peak_hour int)
language sql stable security invoker set search_path = '' as $$
  with clock as (select (extract(epoch from now())*1000)::bigint as t),
  coverage as (
    select range_agg(int8range(start_ms,end_ms,'[)')) as spans, max(end_ms) as latest, min(start_ms) as first_ms
    from public.seat_coverage,clock
    where term_year=p_year and term_code=p_term and end_ms >= t-30*86400000::bigint and end_ms<=t
  ), eligible as (
    select n, t, t-n*86400000::bigint as cutoff
    from coverage,clock,unnest(array[30,21,14,7]) as windows(n)
    where latest >= t-720000 and first_ms <= t-n*86400000::bigint
      and (select sum(upper(span)-greatest(lower(span),t-n*86400000::bigint))
           from unnest(spans) as u(span) where upper(span)>t-n*86400000::bigint)
          >= n*86400000::bigint*0.99
    order by n desc limit 1
  ), events as (
    select s.*,e.n,extract(hour from to_timestamp(s.opened_ms/1000.0) at time zone 'America/New_York')::int as hr
    from eligible e join public.seat_openings s on s.opened_ms between e.cutoff and e.t
    where s.term_year=p_year and s.term_code=p_term and s.index_number=any(p_indexes)
      and cardinality(p_indexes) between 1 and 250
  ), hours as (
    select index_number,hr,count(*) as hits from events group by index_number,hr
  ), ranked as (
    select *,rank() over(partition by index_number order by hits desc) as pos from hours
  )
  select e.index_number,e.n,count(*),max(e.opened_ms),count(e.duration_ms),
         percentile_cont(0.5) within group(order by e.duration_ms),
         avg(e.duration_ms)::double precision,
         (select case when count(*)=1 and max(hits)>=2 then max(hr) end
          from ranked r where r.index_number=e.index_number and pos=1)
  from events e group by e.index_number,e.n;
$$;
revoke execute on function public.seat_history_window(int,int,text[]) from public;
grant execute on function public.seat_history_window(int,int,text[]) to anon,authenticated,service_role;
