-- Read-only verification after add_paid_leave_management_year.sql.

select d, public.paid_leave_management_year(d) as management_year,
  public.paid_leave_balance_year(d) as posting_year
from (values (date '2026-12-20'), (date '2026-12-21'), (date '2027-01-01'),
  (date '2027-03-31'), (date '2027-04-01'), (date '2027-12-20'), (date '2027-12-21')) v(d);

-- Every affected ledger must reconcile. No new management year falls back to an old ledger.
select b.id, b.employee_id, b.fiscal_year, b.remaining_days,
  coalesce(t.total,0) as ledger_total
from public.paid_leave_balances b
left join lateral (select sum(days) as total from public.paid_leave_balance_transactions t
  where t.balance_id = b.id and t.active) t on true
where b.remaining_days <> coalesce(t.total,0)
  or (b.fiscal_year >= 2027 and b.remaining_days not between 0 and 20);

-- Expected: five application audit entries/five days; direct usage is listed separately.
select source_key, reason::jsonb as migration_record
from public.paid_leave_balance_transactions
where source_key like 'management_year_2027_move:%' and not active and days = 0
order by id;

select count(*) filter (where reason::jsonb->>'application_id' is not null) as application_moves,
  coalesce(sum((reason::jsonb->>'days')::numeric)
    filter (where reason::jsonb->>'application_id' is not null),0) as application_days,
  count(*) filter (where reason::jsonb->>'application_id' is null) as direct_moves
from public.paid_leave_balance_transactions
where source_key like 'management_year_2027_move:%' and not active and days = 0;

-- Expected: zero rows immediately after migration.
select a.id, a.employee_id, d.start_date, b.fiscal_year, t.id as transaction_id
from public.applications a
join public.paid_leave_application_details d on d.application_id = a.id
left join public.paid_leave_balance_transactions t on t.application_id = a.id
  and t.transaction_type = 'application_usage' and t.active
left join public.paid_leave_balances b on b.id = t.balance_id
where a.status = 'approved' and a.application_type = 'paid_leave'
  and (t.id is null or t.days <> -d.days or b.employee_id <> a.employee_id
    or b.fiscal_year <> public.paid_leave_balance_year(d.start_date));

select t.id, b.employee_id, t.source_key, b.fiscal_year
from public.paid_leave_balance_transactions t
join public.paid_leave_balances b on b.id = t.balance_id
where t.active and t.transaction_type = 'application_usage' and t.application_id is null
  and t.source_key like 'admin_paid_usage:%'
  and b.fiscal_year <> public.paid_leave_balance_year(split_part(t.source_key,':',2)::date);

-- Verify normal usage uniqueness without grouping direct usages under a NULL application ID.
select application_id, count(*) from public.paid_leave_balance_transactions
where transaction_type = 'application_usage' and application_id is not null
group by application_id having count(*) > 1;

-- These are informational. A migrated usage on/before base_date requires the
-- explicit accounting exclusion review recorded in the migration audit above.
select t.id, t.application_id, b.employee_id, b.base_date, d.start_date
from public.paid_leave_balance_transactions t
join public.paid_leave_balances b on b.id = t.balance_id
join public.paid_leave_application_details d on d.application_id = t.application_id
where t.active and t.transaction_type = 'application_usage' and d.start_date <= b.base_date;
