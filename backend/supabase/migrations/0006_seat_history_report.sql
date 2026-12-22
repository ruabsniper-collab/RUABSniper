-- Keep the original RPC available for older app versions. The report adds the
-- measured coverage of its entire selected window, including any untracked prefix.
-- A single empty-week row distinguishes zero observations from unavailable data.
begin;
create or replace function public.seat_history_report(p_year int, p_term int, p_indexes text[])
returns table (index_number text, days int, coverage_pct double precision,
  openings bigint, last_ms bigint, completed bigint,
  median_ms double precision, mean_ms double precision, peak_hour int)
language sql stable security invoker set search_path = '' as $$
  with clock as (
    select (extract(epoch from now())*1000)::bigint as t, 86400000::bigint as day_ms
    where cardinality(p_indexes) between 1 and 250
  ), coverage as (
    select range_agg(int8range(start_ms,end_ms,'[)')) as spans,
           max(end_ms) as latest, min(start_ms) as first_ms
    from public.seat_coverage, clock
    where term_year=p_year and term_code=p_term and end_ms between t-30*day_ms and t
  ), windows as (
    select n, t, t-n*day_ms as cutoff, first_ms,
           (select coalesce(sum(upper(span)-greatest(lower(span),t-n*day_ms)),0)
            from unnest(spans) as u(span) where upper(span)>t-n*day_ms) / (n*day_ms) as fraction
    from coverage, clock, unnest(array[30,21,14,7]) as lengths(n)
    where latest >= t-720000
  ), eligible as (
    select n, t, cutoff, fraction
    from windows
    where fraction>0 and (
      (first_ms<=cutoff and fraction>=0.99)
      -- Earlier Spring 2027 openings are real observations. Continuous coverage
      -- recording started later, so this term can show a labeled partial week.
      or (p_year=2027 and p_term=1 and n=7 and cutoff >=
          (extract(epoch from timestamptz '2026-12-14 18:05:00.478+00')*1000)::bigint)
    )
    order by n desc limit 1
  ), events as (
    select s.*, e.n, e.fraction,
           extract(hour from to_timestamp(s.opened_ms/1000.0) at time zone 'America/New_York')::int as hr
    from eligible e join public.seat_openings s on s.opened_ms between e.cutoff and e.t
    where s.term_year=p_year and s.term_code=p_term and s.index_number=any(p_indexes)
  ), hours as (
    select index_number,hr,count(*) as hits from events group by index_number,hr
  ), ranked as (
    select *,rank() over(partition by index_number order by hits desc) as pos from hours
  )
  select e.index_number, e.n, (100*e.fraction)::double precision,
         count(*), max(e.opened_ms), count(e.duration_ms),
         percentile_cont(0.5) within group(order by e.duration_ms),
         avg(e.duration_ms)::double precision,
         (select case when count(*)=1 and max(hits)>=2 then max(hr) end
          from ranked r where r.index_number=e.index_number and pos=1)
  from events e group by e.index_number,e.n,e.fraction
  union all
  select null::text, 7, (100*w.fraction)::double precision, 0::bigint,
         null::bigint, 0::bigint, null::double precision, null::double precision, null::int
  from windows w
  where w.n=7 and exists(select from eligible) and not exists(select from events);
$$;
revoke execute on function public.seat_history_report(int,int,text[]) from public;
grant execute on function public.seat_history_report(int,int,text[]) to anon,authenticated,service_role;
commit;
