-- Requires the existing application attendance integration (PostgreSQL 15+).
begin;

-- Use the existing application/detail RLS. A cancellation removes the display automatically.
create or replace view public.attendance_paid_leave_halves
with (security_invoker = true) as
select a.id as application_id, a.employee_id, d.start_date as work_date, d.day_part,
  case d.day_part when 'am' then '午前半休' else '午後半休' end as label
from public.applications a
join public.paid_leave_application_details d on d.application_id = a.id
where a.application_type = 'paid_leave' and a.status = 'approved'
  and d.day_part in ('am', 'pm') and d.start_date = d.end_date and d.days = 0.5;

revoke all on public.attendance_paid_leave_halves from public, anon;
grant select on public.attendance_paid_leave_halves to authenticated;

create or replace function public.sync_approved_application_attendance(
  p_application_id bigint
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_app public.applications%rowtype;
  v_paid public.paid_leave_application_details%rowtype;
  v_date date;
  v_business_days numeric;
begin
  select * into v_app from public.applications where id = p_application_id;
  if not found then raise exception 'application_not_found'; end if;
  if v_app.status <> 'approved' then raise exception 'approved_application_required'; end if;

  if v_app.application_type = 'paid_leave' then
    select * into v_paid from public.paid_leave_application_details
    where application_id = v_app.id;
    if not found then raise exception 'paid_leave_detail_required'; end if;
    if v_paid.day_part in ('am', 'pm') then
      if v_paid.start_date <> v_paid.end_date or v_paid.days <> 0.5 then
        raise exception 'invalid_half_day_paid_leave';
      end if;
      if exists (select 1 from public.holidays
        where date = v_paid.start_date and day_type in ('休日', '祝日')) then
        raise exception 'paid_leave_business_days_mismatch';
      end if;

      -- Serialize with the existing full-day attendance writer.
      perform pg_advisory_xact_lock(hashtextextended(
        'application_attendance:' || v_app.employee_id::text || ':' || v_paid.start_date::text, 0));
      if exists (select 1 from public.attendance
        where employee_id = v_app.employee_id and work_date = v_paid.start_date
          and source_application_id is not null)
        or exists (select 1 from public.attendance_paid_leave_halves
          where employee_id = v_app.employee_id and work_date = v_paid.start_date
            and day_part = v_paid.day_part and application_id <> v_app.id) then
        raise exception 'attendance_date_already_managed_by_application:%', v_paid.start_date;
      end if;

      -- The approved application itself supplies the display. Leave attendance untouched.
      return;
    end if;
    if v_paid.day_part <> 'full' or v_paid.days <> trunc(v_paid.days) then
      raise exception 'attendance_half_day_sync_not_supported';
    end if;

    -- holidaysには既存カレンダーが確定した「出勤」も保存される。
    -- 有給奨励日と祝日週の土曜（出勤）は稼働日として数え、休日・祝日だけ除外する。
    select count(*) into v_business_days
    from generate_series(v_paid.start_date, v_paid.end_date, interval '1 day') d
    where not exists (
      select 1 from public.holidays h
      where h.date = d::date
        and h.day_type in ('休日', '祝日')
    );
    if v_business_days <> v_paid.days then
      raise exception 'paid_leave_business_days_mismatch';
    end if;

    for v_date in
      select d::date
      from generate_series(v_paid.start_date, v_paid.end_date, interval '1 day') d
      where not exists (
        select 1 from public.holidays h
        where h.date = d::date
          and h.day_type in ('休日', '祝日')
      )
      order by d
    loop
      perform public.sync_application_attendance_date(
        v_app.id, v_app.employee_id, v_date, '有給'
      );
    end loop;
  elsif v_app.application_type = 'comp_leave' then
    if exists (
      select 1 from public.comp_leave_dates
      where application_id = v_app.id and days <> 1
    ) then
      raise exception 'attendance_half_day_sync_not_supported';
    end if;
    for v_date in
      select leave_date from public.comp_leave_dates
      where application_id = v_app.id order by leave_date
    loop
      perform public.sync_application_attendance_date(
        v_app.id, v_app.employee_id, v_date, '代休'
      );
    end loop;
  end if;

  -- The full-day writer holds the employee/date locks here. Roll back any conflict.
  select h.work_date into v_date
  from public.attendance a
  join public.attendance_paid_leave_halves h
    on h.employee_id = a.employee_id and h.work_date = a.work_date
  where a.source_application_id = v_app.id
  order by h.work_date
  limit 1;
  if found then
    raise exception 'attendance_date_already_managed_by_application:%', v_date;
  end if;
end;
$$;

revoke all on function public.sync_approved_application_attendance(bigint) from public, anon, authenticated;
notify pgrst, 'reload schema';
commit;
