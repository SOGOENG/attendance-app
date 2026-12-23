-- Read-only verification after stage 1 AND stage 2. See the final stage query.
-- During pending, the five approved usages still belong to the old ledger and audit count is 0.
-- After stage 2, those mismatches must be zero and audit count must be 5 (direct_moves=0).

select d, public.paid_leave_management_year(d) as management_year,
  public.paid_leave_balance_year(d) as posting_year
from (values (date '2026-03-31'), (date '2026-04-01'), (date '2026-12-20'), (date '2026-12-21'), (date '2027-01-01'),
  (date '2027-03-31'), (date '2027-04-01'), (date '2027-12-20'), (date '2027-12-21')) v(d);

-- Every affected ledger must reconcile. No new management year falls back to an old ledger.
select b.id, b.employee_id, b.fiscal_year, b.remaining_days,
  coalesce(t.total,0) as ledger_total
from public.paid_leave_balances b
left join lateral (select sum(days) as total,
  coalesce(sum(days) filter (where transaction_type = 'grant'),0) as granted,
  coalesce(sum(days) filter (where transaction_type = 'carryover'),0) as carried,
  coalesce(-sum(days) filter (where transaction_type = 'imported_usage'),0) as imported_used,
  coalesce(-sum(days) filter (where transaction_type in ('imported_usage','application_usage')),0) as used,
  coalesce(sum(days) filter (where transaction_type = 'adjustment'),0) as adjustment
  from public.paid_leave_balance_transactions t
  where t.balance_id = b.id and t.active) t on true
where b.remaining_days <> coalesce(t.total,0)
  or b.granted_days <> t.granted or b.carried_days <> t.carried
  or b.imported_used_days <> t.imported_used or b.used_days <> t.used
  or b.adjustment_days <> t.adjustment or b.remaining_days < 0
  or (b.fiscal_year >= 2027 and b.granted_days + b.carried_days > 20);

-- Expected: five application audit entries/five days; direct usage is listed separately.
select source_key, reason::jsonb as migration_record
from public.paid_leave_balance_transactions
where source_key like 'management_year_2027_move:%' and not active and days = 0
order by id;

select count(*) filter (where reason::jsonb->>'application_id' is not null) as application_moves,
  array_agg((reason::jsonb->>'application_id')::bigint order by (reason::jsonb->>'application_id')::bigint)
    filter (where reason::jsonb->>'application_id' is not null) as application_ids,
  coalesce(sum((reason::jsonb->>'days')::numeric)
    filter (where reason::jsonb->>'application_id' is not null),0) as application_days,
  count(*) filter (where reason::jsonb->>'application_id' is null) as direct_moves
from public.paid_leave_balance_transactions
where source_key like 'management_year_2027_move:%' and not active and days = 0;

-- Expected: zero rows immediately after migration.
select a.id, a.employee_id, d.start_date, b.fiscal_year, t.id as transaction_id
from public.applications a
left join public.paid_leave_application_details d on d.application_id = a.id
left join public.paid_leave_balance_transactions t on t.application_id = a.id
  and t.transaction_type = 'application_usage' and t.active
left join public.paid_leave_balances b on b.id = t.balance_id
where a.status = 'approved' and a.application_type = 'paid_leave'
  and (d.application_id is null or t.id is null or t.days <> -d.days or b.employee_id <> a.employee_id
    or t.source_key <> 'application:' || a.id::text
    or b.fiscal_year <> public.paid_leave_balance_year(d.start_date));

select t.id, b.employee_id, t.source_key, b.fiscal_year
from public.paid_leave_balance_transactions t
join public.paid_leave_balances b on b.id = t.balance_id
where t.active and t.transaction_type = 'application_usage' and t.application_id is null
  and case when t.source_key ~ '^admin_paid_usage:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then b.fiscal_year <> public.paid_leave_balance_year(split_part(t.source_key,':',2)::date)
    else true end;

-- Verify normal usage uniqueness without grouping direct usages under a NULL application ID.
select application_id, count(*) from public.paid_leave_balance_transactions
where transaction_type = 'application_usage' and application_id is not null
group by application_id having count(*) > 1;

-- Expected: zero rows immediately after migration. The original transaction and
-- the immutable approved balance must match the migration audit.
with audit as (
  select reason::jsonb as record from public.paid_leave_balance_transactions
  where source_key like 'management_year_2027_move:%' and not active and days = 0
)
select audit.record, t.id, t.balance_id, d.approved_remaining_days
from audit
left join public.paid_leave_balance_transactions t on t.id = (audit.record->>'transaction_id')::bigint
left join public.paid_leave_application_details d on d.application_id = t.application_id
where t.id is null or not t.active or t.balance_id <> (audit.record->>'to_balance_id')::bigint
  or t.days <> -(audit.record->>'days')::numeric
  or t.application_id is distinct from (audit.record->>'application_id')::bigint
  or (case when t.application_id is not null then d.start_date
    else split_part(t.source_key,':',2)::date end) is distinct from (audit.record->>'usage_date')::date
  or (t.application_id is not null and d.approved_remaining_days is distinct from
    (audit.record->>'approved_remaining_days')::numeric)
  or (audit.record->>'opening_exclusion_reviewed')::boolean is distinct from true;

-- Immediately after migration these should be zero. A subsequent full restoration
-- may legitimately exceed 20; do not change such balances automatically.
select id, employee_id, fiscal_year, remaining_days
from public.paid_leave_balances where fiscal_year >= 2027 and remaining_days > 20;

-- Informational: verify accounting excludes these active portal usages from imported usage.
select t.id, t.application_id, b.employee_id, b.base_date,
  case when t.application_id is not null then d.start_date
    else split_part(t.source_key,':',2)::date end as usage_date
from public.paid_leave_balance_transactions t
join public.paid_leave_balances b on b.id = t.balance_id
left join public.paid_leave_application_details d on d.application_id = t.application_id
where t.active and t.transaction_type = 'application_usage' and b.fiscal_year >= 2027
  and (case when t.application_id is not null then d.start_date
    when t.source_key ~ '^admin_paid_usage:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9a-f-]{36}$'
    then split_part(t.source_key,':',2)::date end) <= b.base_date;

-- 段階判定（第1段階前: not_started / 経理入力中: pending / 完了: completed）。
-- 途中でガードだけが欠落した場合は inconsistent。作業を停止する。
with stage as (
  select to_regprocedure('public.paid_leave_balance_year(date)') is not null as functions_installed,
    to_regprocedure('public.paid_leave_management_year_pending()') is not null as marker_installed,
    (select count(*) from pg_trigger
      where tgfoid = to_regprocedure('public.guard_paid_leave_year_pending()')
        and tgenabled = 'O' and (
          (tgrelid = 'public.applications'::regclass and tgname = 'paid_leave_year_pending_applications')
          or (tgrelid = 'public.paid_leave_balances'::regclass and tgname = 'paid_leave_year_pending_balances')
          or (tgrelid = 'public.paid_leave_balance_transactions'::regclass and tgname = 'paid_leave_year_pending_transactions')
        )) as enabled_guards,
    (select count(*) from public.paid_leave_balance_transactions
      where source_key like 'management_year_2027_move:%') as audit_count
)
select *, case
  when not functions_installed and not marker_installed and enabled_guards=0 and audit_count=0 then 'not_started'
  when functions_installed and marker_installed and enabled_guards=3 and audit_count=0 then 'pending'
  when functions_installed and marker_installed and enabled_guards=0 and audit_count=5 then 'completed'
  else 'inconsistent' end as migration_stage
from stage;
