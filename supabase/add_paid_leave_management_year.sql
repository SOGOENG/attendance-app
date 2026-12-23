-- 第1段階：管理年ルール・経理初期登録を有効化。既存使用取引は移動しない。
-- 第2段階は migrate_paid_leave_management_year_usage.sql。
begin;

lock table public.applications,
  public.paid_leave_application_details,
  public.paid_leave_balances,
  public.paid_leave_balance_transactions
  in share row exclusive mode;

do $stage$
begin
  if to_regprocedure('public.paid_leave_balance_year(date)') is not null
    or to_regprocedure('public.paid_leave_management_year_pending()') is not null then
    raise exception 'paid_leave_management_year_stage1_already_applied';
  end if;
end;
$stage$;

-- 管理年の計算
create or replace function public.paid_leave_management_year(p_date date)
returns integer
language sql immutable strict
set search_path = ''
as $$
  select extract(year from p_date)::integer
    + case
        when extract(month from p_date) = 12
         and extract(day from p_date) >= 21
        then 1
        else 0
      end;
$$;

-- 旧年度の履歴を維持
create or replace function public.paid_leave_balance_year(p_date date)
returns integer
language sql immutable strict
set search_path = ''
as $$
  select case
    when p_date < date '2026-12-21' then
      extract(year from p_date)::integer
      - case
          when extract(month from p_date) < 4
          then 1
          else 0
        end
    else public.paid_leave_management_year(p_date)
  end;
$$;

-- 移行対象の抽出
create temporary table pending_paid_leave_moves
on commit drop as
with usage as (
  select
    t.id as transaction_id,
    t.application_id,
    -t.days as days,
    t.balance_id as source_id,
    b.employee_id,
    b.fiscal_year as source_year,
    case
      when t.application_id is not null
        then d.start_date
      when t.source_key ~
        '^admin_paid_usage:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9a-f-]{36}$'
        then split_part(t.source_key, ':', 2)::date
    end as usage_date
  from public.paid_leave_balance_transactions t
  join public.paid_leave_balances b
    on b.id = t.balance_id
  left join public.paid_leave_application_details d
    on d.application_id = t.application_id
  where t.transaction_type = 'application_usage'
    and t.active
)
select
  u.*,
  target.id as target_id
from usage u
left join public.paid_leave_balances target
  on target.employee_id = u.employee_id
  and target.fiscal_year =
    public.paid_leave_management_year(u.usage_date)
where u.usage_date >= date '2026-12-21'
  and u.source_year <>
    public.paid_leave_management_year(u.usage_date);

-- 移行前の安全確認
do $preflight$
begin

  if not exists (
    select 1
    from pg_index
    where indexrelid =
      to_regclass('public.admin_paid_usage_request_uidx')
      and indisunique
      and indisvalid
  )
  or strpos(
    pg_get_functiondef(
      'public.register_admin_paid_leave_usage(bigint,date,numeric,uuid,text)'::regprocedure
    ),
    'pg_advisory_xact_lock'
  ) = 0 then
    raise exception
      'paid_leave_request_identity_fix_required';
  end if;

  if not exists (
    select 1 from pg_index
    where indexrelid = to_regclass('public.paid_leave_application_usage_uidx')
      and indisunique and indisvalid
  ) or exists (
    select 1 from public.paid_leave_balance_transactions
    where transaction_type = 'application_usage' and application_id is not null
    group by application_id having count(*) > 1
  ) then
    raise exception 'paid_leave_application_usage_uniqueness_required';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'paid_leave_application_details'
      and column_name = 'approved_remaining_days'
  )
  or strpos(
    pg_get_functiondef(
      'public.review_application(bigint,text,text)'::regprocedure
    ),
    'approved_remaining_days'
  ) = 0 then
    raise exception
      'paid_leave_approved_remaining_atomic_required';
  end if;

  if exists (
    select 1
    from public.paid_leave_balance_transactions
    where source_key like 'management_year_2027_move:%'
  ) then
    raise exception
      'paid_leave_management_year_migration_already_applied_review_audit';
  end if;

  -- 旧年度には旧年度の境界を適用
  if exists (
    select 1
    from public.paid_leave_application_details
    where public.paid_leave_balance_year(start_date)
       <> public.paid_leave_balance_year(end_date)
       or (
         start_date < date '2026-12-21'
         and end_date >= date '2026-12-21'
       )
  ) then
    raise exception
      'paid_leave_existing_cross_management_year_review_required';
  end if;

  if exists (
    select 1
    from public.paid_leave_balance_transactions
    where active
      and transaction_type = 'application_usage'
      and application_id is null
      and source_key !~
        '^admin_paid_usage:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
  or exists (
    select 1
    from public.applications a
    where a.application_type = 'paid_leave'
      and a.status = 'approved'
      and not exists (
        select 1
        from public.paid_leave_application_details d
        where d.application_id = a.id
      )
  ) or exists (
    select 1 from public.paid_leave_balance_transactions t
    where t.active and t.transaction_type = 'application_usage'
      and t.application_id is not null
      and not exists (
        select 1 from public.paid_leave_application_details d
        where d.application_id = t.application_id
      )
  ) then
    raise exception
      'paid_leave_migration_missing_usage_date_review_required';
  end if;

  -- 承認済み申請と使用履歴の整合性確認
  if exists (
    select 1
    from public.applications a
    join public.paid_leave_application_details d
      on d.application_id = a.id
    left join public.paid_leave_balance_transactions t
      on t.application_id = a.id
      and t.transaction_type = 'application_usage'
      and t.active
    left join public.paid_leave_balances b
      on b.id = t.balance_id
    where a.application_type = 'paid_leave'
      and a.status = 'approved'
      and d.start_date >= date '2026-12-21'
      and (
        t.id is null
        or t.days <> -d.days
        or b.employee_id <> a.employee_id
        or t.source_key <> 'application:' || a.id::text
      )
  ) then
    raise exception
      'paid_leave_approved_usage_inconsistent';
  end if;

  if exists (
    select 1
    from public.paid_leave_balance_transactions t
    join public.paid_leave_application_details d on d.application_id = t.application_id
    join public.paid_leave_balances b on b.id = t.balance_id
    join public.applications a on a.id = t.application_id
    where t.active and t.transaction_type = 'application_usage'
      and d.start_date >= date '2026-12-21'
      and (a.application_type <> 'paid_leave' or a.status <> 'approved'
        or a.employee_id <> b.employee_id or t.days <> -d.days
        or t.source_key <> 'application:' || a.id::text)
  ) then
    raise exception
      'paid_leave_migration_unapproved_active_usage';
  end if;

  -- 引き継ぎ時点の承認5件・合計5日。増減・差し替えは再調査する。
  if (select count(*) from pending_paid_leave_moves) <> 5
  or (select count(distinct employee_id) from pending_paid_leave_moves) <> 5
  or (
    select array_agg(application_id order by application_id)
    from pending_paid_leave_moves
    where application_id is not null
  ) is distinct from array[59,79,84,87,93]::bigint[]
  or (
    select coalesce(sum(days), 0)
    from pending_paid_leave_moves
    where application_id is not null
  ) <> 5
  or exists (
    select 1
    from pending_paid_leave_moves
    where source_year <> 2026
      or public.paid_leave_management_year(usage_date) <> 2027
  ) then
    raise exception
      'paid_leave_migration_scope_changed_or_target_missing';
  end if;

  -- 残数と取引履歴の整合性確認
  if exists (
    select 1
    from public.paid_leave_balances b
    cross join lateral (
      select
        coalesce(sum(days), 0) as remaining,
        coalesce(sum(days) filter (
          where transaction_type = 'grant'
        ), 0) as granted,
        coalesce(sum(days) filter (
          where transaction_type = 'carryover'
        ), 0) as carried,
        coalesce(-sum(days) filter (
          where transaction_type = 'imported_usage'
        ), 0) as imported_used,
        coalesce(-sum(days) filter (
          where transaction_type in (
            'imported_usage',
            'application_usage'
          )
        ), 0) as used,
        coalesce(sum(days) filter (
          where transaction_type = 'adjustment'
        ), 0) as adjustment
      from public.paid_leave_balance_transactions t
      where t.balance_id = b.id
        and t.active
    ) ledger
    where (
      b.fiscal_year >= 2027
      or b.id in (
        select source_id
        from pending_paid_leave_moves
        union
        select target_id
        from pending_paid_leave_moves
      )
    )
    and (
      b.remaining_days <> ledger.remaining
      or b.granted_days <> ledger.granted
      or b.carried_days <> ledger.carried
      or b.imported_used_days <> ledger.imported_used
      or b.used_days <> ledger.used
      or b.adjustment_days <> ledger.adjustment
      or (
        b.fiscal_year >= 2027
        and (
          b.remaining_days not between 0 and 20
          or b.granted_days + b.carried_days > 20
        )
      )
    )
  ) then
    raise exception
      'paid_leave_migration_balance_ledger_mismatch_or_out_of_range';
  end if;

end;
$preflight$;

-- 既存関数の年度判定のみ変更
do $functions$
declare
  v_item record;
  v_definition text;
  v_pattern text;
  v_field text;
begin

  for v_item in
    select *
    from (
      values
        (
          'public.review_application(bigint,text,text)',
          'v_detail.start_date'
        ),
        (
          'public.validate_paid_leave_application(bigint)',
          'v_detail.start_date'
        ),
        (
          'public.validate_paid_leave_application(bigint)',
          'v_detail.end_date'
        ),
        (
          'public.register_admin_paid_leave_usage(bigint,date,numeric,uuid,text)',
          'p_usage_date'
        ),
        (
          'public.modify_admin_paid_leave_usage_internal(bigint,bigint,boolean,date,numeric,text)',
          'p_usage_date'
        )
    ) as definitions(signature, field_name)
  loop

    v_definition :=
      pg_get_functiondef(v_item.signature::regprocedure);

    v_field := replace(v_item.field_name, '.', '\.');

    v_pattern := format(
      $regex$extract\(\s*year\s+from\s+%s\s*\)::integer\s*-\s*case\s+when\s+extract\(\s*month\s+from\s+%s\s*\)\s*<\s*4\s+then\s+1\s+else\s+0\s+end$regex$,
      v_field,
      v_field
    );

    if (
      select count(*)
      from regexp_matches(v_definition, v_pattern, 'gi')
    ) <> 1 then
      raise exception
        'paid_leave_unexpected_year_definition: % (%)',
        v_item.signature,
        v_item.field_name;
    end if;

    execute regexp_replace(
      v_definition,
      v_pattern,
      'public.paid_leave_balance_year('
        || v_item.field_name || ')',
      'i'
    );

  end loop;

  -- 新旧管理期間をまたぐ申請を禁止
  v_definition := pg_get_functiondef(
    'public.validate_paid_leave_application(bigint)'::regprocedure
  );

  v_pattern :=
    'if\s+v_start_fiscal_year\s*<>\s*v_end_fiscal_year\s+then';

  if (
    select count(*)
    from regexp_matches(v_definition, v_pattern, 'gi')
  ) <> 1 then
    raise exception
      'paid_leave_unexpected_validation_definition';
  end if;

  execute regexp_replace(
    v_definition,
    v_pattern,
    'if v_start_fiscal_year <> v_end_fiscal_year or (v_detail.start_date < date ''2026-12-21'' and v_detail.end_date >= date ''2026-12-21'') then',
    'i'
  );

  -- 経理の初期登録・更新時のみ20日上限
  -- 残数再計算関数・取消処理は変更しない
  v_definition := pg_get_functiondef(
    'public.set_paid_leave_opening_balance(bigint,integer,numeric,numeric,numeric,numeric,date)'::regprocedure
  );

  v_pattern :=
    'perform\s+public\.recalculate_paid_leave_balance\(v_balance_id\)\s*;';

  if (
    select count(*)
    from regexp_matches(v_definition, v_pattern, 'gi')
  ) <> 1 then
    raise exception
      'paid_leave_unexpected_opening_definition';
  end if;

  execute regexp_replace(
    v_definition,
    v_pattern,
    $replacement$
    perform public.recalculate_paid_leave_balance(v_balance_id);

    if p_fiscal_year >= 2027 and (p_granted_days + p_carried_days > 20 or exists (
      select 1
      from public.paid_leave_balances b
      where b.id = v_balance_id
        and (
          b.granted_days + b.carried_days > 20
          or b.remaining_days > 20
        )
    )) then
      raise exception 'paid_leave_balance_exceeds_20';
    end if;
    $replacement$,
    'i'
  );

end;
$functions$;

-- 申請期間の制約を新旧対応に変更
alter table public.paid_leave_application_details
  drop constraint paid_leave_same_fiscal_year_check;

alter table public.paid_leave_application_details
  add constraint paid_leave_same_fiscal_year_check
  check (
    public.paid_leave_balance_year(start_date)
      = public.paid_leave_balance_year(end_date)
    and not (
      start_date < date '2026-12-21'
      and end_date >= date '2026-12-21'
    )
  );

-- 経理入力期間の書き込み制限。アプリ側のキャッシュや直接RPCでも有効。
-- 第2段階の同一トランザクションでトリガーを解除する。
create function public.paid_leave_management_year_pending()
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.paid_leave_balance_transactions'::regclass
      and tgname = 'paid_leave_year_pending_transactions'
  );
$$;
revoke all on function public.paid_leave_management_year_pending() from public;
grant execute on function public.paid_leave_management_year_pending() to authenticated;

create function public.guard_paid_leave_year_pending()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if TG_TABLE_NAME = 'applications' then
    if new.application_type = 'paid_leave' and new.status in ('approved','cancelled') then
      if TG_OP = 'INSERT' then
        raise exception 'paid_leave_management_year_pending';
      elsif new.status is distinct from old.status then
        raise exception 'paid_leave_management_year_pending';
      end if;
    end if;
  elsif TG_TABLE_NAME = 'paid_leave_balances' then
    if TG_OP = 'DELETE' then raise exception 'paid_leave_management_year_pending'; end if;
    if new.fiscal_year <> 2027 then raise exception 'paid_leave_management_year_pending'; end if;
    if TG_OP = 'UPDATE' and (old.fiscal_year <> 2027 or old.employee_id <> new.employee_id) then
      raise exception 'paid_leave_management_year_pending';
    end if;
  else
    if TG_OP = 'DELETE' then raise exception 'paid_leave_management_year_pending'; end if;
    if not exists (
      select 1 from public.paid_leave_balances b where b.id = new.balance_id and b.fiscal_year = 2027
    ) or (new.transaction_type, new.source_key) not in (
      ('grant','opening:grant'), ('carryover','opening:carryover'),
      ('imported_usage','opening:imported_usage'), ('adjustment','opening:adjustment')
    ) or new.application_id is not null then
      raise exception 'paid_leave_management_year_pending';
    end if;
    if TG_OP = 'UPDATE' and (
      old.balance_id <> new.balance_id or old.transaction_type <> new.transaction_type
      or old.source_key <> new.source_key or old.application_id is not null
    ) then raise exception 'paid_leave_management_year_pending'; end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_paid_leave_year_pending() from public;
create trigger paid_leave_year_pending_applications before insert or update on public.applications
  for each row execute function public.guard_paid_leave_year_pending();
create trigger paid_leave_year_pending_balances before insert or update or delete on public.paid_leave_balances
  for each row execute function public.guard_paid_leave_year_pending();
create trigger paid_leave_year_pending_transactions before insert or update or delete on public.paid_leave_balance_transactions
  for each row execute function public.guard_paid_leave_year_pending();

notify pgrst, 'reload schema';
commit;
