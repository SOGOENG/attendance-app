-- Read-only. Run before stage 1 and again after accounting opens the 2027 balances.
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

-- Balance snapshots and SHA-256 fingerprints of active transactions/details detect stale review.
-- Review the readable transaction rows above the manifest. Free-text notes stay out of the SQL manifest.

select p.oid::regprocedure as function_name, pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in (
  'review_application', 'validate_paid_leave_application', 'recalculate_paid_leave_balance',
  'register_admin_paid_leave_usage', 'modify_admin_paid_leave_usage_internal',
  'set_paid_leave_opening_balance', 'cancel_application'
);

-- Must be zero rows: apply the same legacy/cutover boundaries as the migration.
select application_id, start_date, end_date
from public.paid_leave_application_details
where (start_date < date '2026-12-21' and end_date >= date '2026-12-21')
  or (end_date < date '2026-12-21'
    and extract(year from start_date) - case when extract(month from start_date) < 4 then 1 else 0 end
    <> extract(year from end_date) - case when extract(month from end_date) < 4 then 1 else 0 end)
  or (start_date >= date '2026-12-21'
    and extract(year from start_date) + case when extract(month from start_date) = 12
      and extract(day from start_date) >= 21 then 1 else 0 end
    <> extract(year from end_date) + case when extract(month from end_date) = 12
      and extract(day from end_date) >= 21 then 1 else 0 end);

-- Identify balances requiring accounting review; future opening rows must actually
-- belong to the new period, including any previously entered old-2027 data.
select b.*, coalesce(t.total, 0) as ledger_total, t.active_transactions
from public.paid_leave_balances b
left join lateral (select sum(days) as total,
  coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb) as active_transactions
  from public.paid_leave_balance_transactions t
  where t.balance_id = b.id and t.active) t on true
where b.fiscal_year >= 2026 or b.remaining_days <> coalesce(t.total, 0)
  or b.remaining_days < 0
order by b.employee_id, b.fiscal_year;

-- Must be zero rows for affected balances. The migration checks all these totals under lock.
select b.id, b.employee_id, b.fiscal_year, b.remaining_days, ledger.*
from public.paid_leave_balances b
cross join lateral (
  select coalesce(sum(days),0) as remaining,
    coalesce(sum(days) filter (where transaction_type = 'grant'),0) as granted,
    coalesce(sum(days) filter (where transaction_type = 'carryover'),0) as carried,
    coalesce(-sum(days) filter (where transaction_type = 'imported_usage'),0) as imported_used,
    coalesce(-sum(days) filter (where transaction_type in ('imported_usage','application_usage')),0) as used,
    coalesce(sum(days) filter (where transaction_type = 'adjustment'),0) as adjustment
  from public.paid_leave_balance_transactions t where t.balance_id = b.id and t.active
) ledger
where b.fiscal_year >= 2026 and (
  b.remaining_days <> ledger.remaining or b.granted_days <> ledger.granted
  or b.carried_days <> ledger.carried or b.imported_used_days <> ledger.imported_used
  or b.used_days <> ledger.used or b.adjustment_days <> ledger.adjustment
  or (b.fiscal_year >= 2027 and (b.remaining_days not between 0 and 20
    or b.granted_days + b.carried_days > 20))
);

-- Approved usage, including missing/mismatched ledger entries, based on leave date.
select a.id as application_id, a.employee_id, d.start_date, d.end_date, d.days,
  a.approved_at, d.approved_remaining_days, t.id as transaction_id, t.active, t.days as transaction_days,
  b.fiscal_year, b.id as balance_id, b.employee_id as balance_employee_id, t.source_key
from public.applications a
left join public.paid_leave_application_details d on d.application_id = a.id
left join public.paid_leave_balance_transactions t on t.application_id = a.id
  and t.transaction_type = 'application_usage'
left join public.paid_leave_balances b on b.id = t.balance_id
where a.application_type = 'paid_leave' and a.status = 'approved'
  and (d.start_date >= date '2026-12-21' or d.application_id is null)
order by a.id;

-- Must be zero rows: one application usage transaction per application, including inactive rows.
select application_id, count(*)
from public.paid_leave_balance_transactions
where transaction_type = 'application_usage' and application_id is not null
group by application_id having count(*) > 1;

-- Must be zero rows: missing dates, invalid direct usage keys or missing approval links.
select t.id, t.application_id, t.source_key, a.status, d.start_date
from public.paid_leave_balance_transactions t
join public.paid_leave_balances b on b.id = t.balance_id
left join public.applications a on a.id = t.application_id
left join public.paid_leave_application_details d on d.application_id = t.application_id
where t.active and t.transaction_type = 'application_usage'
  and ((t.application_id is null and t.source_key !~
    '^admin_paid_usage:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    or (t.application_id is not null and (d.application_id is null
      or (d.start_date >= date '2026-12-21' and (a.status <> 'approved'
        or a.application_type <> 'paid_leave' or t.days <> -d.days
        or a.employee_id <> b.employee_id
        or t.source_key <> 'application:' || a.id::text)))));

-- Exact manifest for the migration. Targets must exist. The reviewed list must
-- contain applications 59,79,84,87,93/five days and zero direct usages.
-- Compare every usage with the accounting ledgers for both years; if already included in
-- imported usage, manually reconcile the corresponding opening before reviewing again.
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
    (select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)::text, 'UTF8')), 'hex')
      from public.paid_leave_balance_transactions t where t.balance_id = s.id and t.active) as source_transactions_sha256,
    (select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)::text, 'UTF8')), 'hex')
      from public.paid_leave_balance_transactions t where t.balance_id = b.id and t.active) as target_transactions_sha256,
    case when d.application_id is not null then encode(sha256(convert_to(to_jsonb(d)::text, 'UTF8')), 'hex') end as application_detail_sha256,
    false as confirmed_excluded_from_opening
  from candidates c
  join public.paid_leave_balances s on s.id = c.source_id
  left join public.paid_leave_balances b on b.employee_id = c.employee_id and b.fiscal_year = c.target_year
  left join public.paid_leave_application_details d on d.application_id = c.application_id
  where c.source_year <> c.target_year
)
select count(*) filter (where application_id is not null) as applications_to_move,
  array_agg(application_id order by application_id) filter (where application_id is not null) as application_ids,
  coalesce(sum(days) filter (where application_id is not null),0) as application_days_to_move,
  count(*) filter (where application_id is null) as direct_usages_to_move,
  count(*) filter (where target_balance is null) as usages_missing_target_balance,
  (select coalesce(jsonb_agg(to_jsonb(projected) order by projected.balance_id), '[]'::jsonb)
    from (select (target_balance->>'id')::bigint as balance_id,
      (target_balance->>'employee_id')::bigint as employee_id,
      (target_balance->>'remaining_days')::numeric - sum(days) as remaining_after_move
      from manifest where target_balance is not null group by target_balance) projected
  ) as projected_target_balances,
  (select coalesce(jsonb_agg(to_jsonb(projected) order by projected.balance_id), '[]'::jsonb)
    from (select (source_balance->>'id')::bigint as balance_id,
      (source_balance->>'employee_id')::bigint as employee_id,
      (source_balance->>'remaining_days')::numeric + sum(days) as remaining_after_move
      from manifest group by source_balance) projected
  ) as projected_source_balances,
  coalesce(jsonb_agg(to_jsonb(manifest) order by transaction_id), '[]'::jsonb) as review_manifest
from manifest;
