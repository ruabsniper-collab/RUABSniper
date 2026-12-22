-- Run against a disposable test database after migrations 0003, 0004 and 0006.
begin;
set local role service_role;
do $$
declare
  t bigint := (extract(epoch from now())*1000)::bigint;
  d bigint := 86400000;
  i int;
  result record;
begin
  insert into public.seat_openings values (2099,1,'00001',t-10000,1000),
    (2099,1,'00001',t-20000,3000),(2099,1,'00001',t-8*d,null),(2099,1,'00001',t-31*d,null);
  foreach i in array array[6,7,13,14,20,21,29,30,45] loop
    delete from public.seat_coverage where term_year=2099;
    insert into public.seat_coverage values (2099,1,t-i*d,t-1000);
    select * into result from public.seat_history_window(2099,1,array['00001']);
    if i<7 then
      assert result.days is null;
      assert not exists(select from public.seat_history_report(2099,1,array['00001']));
    else
      assert result.days = (case when i>=30 then 30 when i>=21 then 21 when i>=14 then 14 else 7 end);
      assert result.openings = (case when i>=14 then 3 else 2 end);
      assert result.median_ms=2000 and result.mean_ms=2000 and result.completed=2 and result.last_ms=t-10000;
      assert exists(select from public.seat_history_report(2099,1,array['00001']) as report
        where report.days=result.days and report.openings=result.openings
          and report.coverage_pct between 99 and 100);
    end if;
  end loop;
  delete from public.seat_coverage where term_year=2099;
  insert into public.seat_coverage values (2099,1,t-30*d,t-16*d),(2099,1,t-14*d,t-5000),(2099,1,t-13*d,t-1000);
  assert (select days from public.seat_history_window(2099,1,array['00001']))=14;
  update public.seat_coverage set end_ms=t-900000 where term_year=2099 and end_ms>t-d;
  assert not exists(select from public.seat_history_window(2099,1,array['00001']));
  assert not exists(select from public.seat_history_report(2099,1,array['00001']));
  insert into public.seat_coverage values (2099,1,t-800000,t-1000);

  -- Spring 2027 can show recorded openings during a partially covered week.
  -- The percentage uses the full week and merges overlapping checkpoints.
  if t-7*d >= (extract(epoch from timestamptz '2026-12-14 18:05:00.478+00')*1000)::bigint then
    insert into public.seat_coverage values (2027,1,t-6*d,t-2*d),(2027,1,t-3*d,t-1000);
    insert into public.seat_openings values (2027,1,'00001',t-6*d-1000,null),
      (2027,1,'00001',t-10000,1000),(2027,1,'00001',t-8*d,null);
    select * into result from public.seat_history_report(2027,1,array['00001']);
    assert result.days=7 and result.openings=2 and result.completed=1;
    assert abs(result.coverage_pct-100.0*(6*d-1000)/(7*d)) < 0.001;
    assert exists(select from public.seat_history_report(2027,1,array['00002'])
      where index_number is null and days=7 and openings=0 and last_ms is null);
  end if;
end $$;
set local role anon;
do $$ begin
  assert (select days from public.seat_history_window(2099,1,array['00001']))=14;
  assert not exists(select from public.seat_history_window(2099,1,array['00002']));
  assert not exists(select from public.seat_history_window(2099,9,array['00001']));
  assert (select days from public.seat_history_report(2099,1,array['00001']))=14;
  assert exists(select from public.seat_history_report(2099,1,array['00002'])
    where index_number is null and days=7 and openings=0 and coverage_pct between 99 and 100);
  assert not exists(select from public.seat_history_report(2099,1,array[]::text[]));
  assert not exists(select from public.seat_history_report(2099,1,array_fill('00001'::text,array[251])));
end $$;
rollback;
