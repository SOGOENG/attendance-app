-- Read-only. Run again after the accountant registers every required opening.
-- The JSON snapshots are intentionally exact; any later change requires a new review.

select p.oid::regprocedure as function_name, pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in (
  'review_application', 'validate_paid_leave_application', 'recalculate_paid_leave_balance',
  'register_admin_paid_leave_usage', 'modify_admin_paid_leave_usage_internal',
  'set_paid_leave_opening_balance', 'cancel_application'
);

-- Must be zero rows: the new check also keeps legacy postings on their original ledger.
select application_id, start_date, end_date
from public.paid_leave_application_details
where extract(year from start_date) + case when extract(month from start_date) = 12
  and extract(day from start_date) >= 21 then 1 else 0 end
  <> extract(year from end_date) + case when extract(month from end_date) = 12
  and extract(day from end_date) >= 21 then 1 else 0 end;

-- Identify balances requiring accounting review; future opening rows must actually
-- belong to the new period, including any previously entered old-2027 data.
select b.*, coalesce(t.total, 0) as ledger_total
from public.paid_leave_balances b
left join lateral (select sum(days) as total from public.paid_leave_balance_transactions t
  where t.balance_id = b.id and t.active) t on true
where b.fiscal_year >= 2026 or b.remaining_days <> coalesce(t.total, 0)
  or b.remaining_days not between 0 and 20
order by b.employee_id, b.fiscal_year;

-- Approved usage, including missing/mismatched ledger entries, based on leave date.
select a.id as application_id, a.employee_id, d.start_date, d.end_date, d.days,
  a.approved_at, t.id as transaction_id, t.active, t.days as transaction_days,
  b.fiscal_year, b.id as balance_id
from public.applications a
join public.paid_leave_application_details d on d.application_id = a.id
left join public.paid_leave_balance_transactions t on t.application_id = a.id
  and t.transaction_type = 'application_usage'
left join public.paid_leave_balances b on b.id = t.balance_id
where a.application_type = 'paid_leave' and a.status = 'approved'
  and d.start_date >= date '2026-12-21'
order by a.id;

-- Exact manifest for the migration. Targets must exist. The reviewed list must
-- contain five applications/five days plus any explicitly reviewed direct usages.
-- Compare every usage with the accounting ledger; if already included in the
-- opening imported usage, manually reconcile the opening before reviewing again.
-- Only then change confirmed_excluded_from_opening from false to true per row.
with usage as (
  select t.id as transaction_id, t.application_id, -t.days as days,
    t.balance_id as source_id, b.employee_id, b.fiscal_year as source_year,
    case when t.application_id is not null then d.start_date
      when t.source_key ~ '^admin_paid_usage:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9a-f-]{36}$'
      then split_part(t.source_key,':',2)::date end as usage_date
  from public.paid_leave_balance_transactions t
  join public.paid_leave_balances b on b.id = t.balance_id
  left join public.paid_leave_application_details d on d.application_id = t.application_id
  where t.transaction_type = 'application_usage' and t.active
), candidates as (
  select u.*, extract(year from usage_date)::integer + case
    when extract(month from usage_date) = 12 and extract(day from usage_date) >= 21
    then 1 else 0 end as target_year
  from usage u where usage_date >= date '2026-12-21'
), manifest as (
  select c.transaction_id, c.application_id, c.usage_date, c.days,
    to_jsonb(s) as source_balance, to_jsonb(b) as target_balance,
    false as confirmed_excluded_from_opening
  from candidates c
  join public.paid_leave_balances s on s.id = c.source_id
  left join public.paid_leave_balances b on b.employee_id = c.employee_id and b.fiscal_year = c.target_year
  where c.source_year <> c.target_year
)
select count(*) filter (where application_id is not null) as applications_to_move,
  coalesce(sum(days) filter (where application_id is not null),0) as application_days_to_move,
  count(*) filter (where application_id is null) as direct_usages_to_move,
  coalesce(jsonb_agg(to_jsonb(manifest) order by transaction_id), '[]'::jsonb) as review_manifest
from manifest;
