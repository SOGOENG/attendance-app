-- 有給管理年変更・移行SQL
-- 2027管理年：2026/12/21～2027/12/20
-- 経理確認・事前検証完了後に実行すること

begin;

lock table public.applications,
  public.paid_leave_application_details,
  public.paid_leave_balances,
  public.paid_leave_balance_transactions
  in share row exclusive mode;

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

-- 経理確認済み移行データ
-- 未確認の状態では移行を停止する
create temporary table reviewed_paid_leave_moves
on commit drop as
select *
from jsonb_to_recordset(
  $reviewed$[]$reviewed$::jsonb
) as r(
  transaction_id bigint,
  application_id bigint,
  usage_date date,
  days numeric,
  source_balance jsonb,
  target_balance jsonb,
  source_transactions_sha256 text,
  target_transactions_sha256 text,
  application_detail_sha256 text,
  confirmed_excluded_from_opening boolean
);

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
  if (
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
      or target_id is null
  ) then
    raise exception
      'paid_leave_migration_scope_changed_or_target_missing';
  end if;

  -- 経理確認データとの照合
  if (
    select count(*) from reviewed_paid_leave_moves
  ) <> (
    select count(*) from pending_paid_leave_moves
  )
  or exists (
    select 1
    from reviewed_paid_leave_moves
    group by transaction_id
    having count(*) <> 1
  )
  or exists (
    select 1
    from pending_paid_leave_moves p
    join public.paid_leave_balances s
      on s.id = p.source_id
    join public.paid_leave_balances b
      on b.id = p.target_id
    left join public.paid_leave_application_details d
      on d.application_id = p.application_id
    left join reviewed_paid_leave_moves r
      on r.transaction_id = p.transaction_id
    where r.transaction_id is null
      or r.application_id is distinct from p.application_id
      or r.usage_date is distinct from p.usage_date
      or r.days is distinct from p.days
      or r.source_balance is distinct from to_jsonb(s)
      or r.target_balance is distinct from to_jsonb(b)
      or r.source_transactions_sha256 is distinct from (
        select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)::text, 'UTF8')), 'hex')
        from public.paid_leave_balance_transactions t where t.balance_id = s.id and t.active
      )
      or r.target_transactions_sha256 is distinct from (
        select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)::text, 'UTF8')), 'hex')
        from public.paid_leave_balance_transactions t where t.balance_id = b.id and t.active
      )
      or r.application_detail_sha256 is distinct from (case when d.application_id is not null then
        encode(sha256(convert_to(to_jsonb(d)::text, 'UTF8')), 'hex') end)
      or r.confirmed_excluded_from_opening is distinct from true
  ) then
    raise exception
      'paid_leave_migration_requires_exact_reviewed_manifest';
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

-- 確認済み使用履歴のみ移行
-- 承認状態・承認時残数・出勤記録は変更しない
do $move$
declare
  v_move record;
  v_balance_id bigint;
begin

  for v_move in
    select *
    from pending_paid_leave_moves
    order by transaction_id
  loop

    update public.paid_leave_balance_transactions
    set balance_id = v_move.target_id
    where id = v_move.transaction_id
      and balance_id = v_move.source_id
      and active;

    if not found then
      raise exception
        'paid_leave_migration_usage_changed';
    end if;

    -- 移行監査履歴
    insert into public.paid_leave_balance_transactions (
      balance_id,
      transaction_type,
      days,
      source_key,
      active,
      reason,
      created_by_employee_id
    )
    values (
      v_move.source_id,
      'adjustment',
      0,
      'management_year_2027_move:'
        || v_move.transaction_id::text,
      false,
      jsonb_build_object(
        'transaction_id', v_move.transaction_id,
        'application_id', v_move.application_id,
        'usage_date', v_move.usage_date,
        'days', v_move.days,
        'from_balance_id', v_move.source_id,
        'to_balance_id', v_move.target_id,
        'approved_remaining_days', (select d.approved_remaining_days
          from public.paid_leave_application_details d where d.application_id = v_move.application_id),
        'opening_exclusion_reviewed', true
      )::text,
      public.current_employee_id()
    );

  end loop;

  -- 移行元・移行先の残数を再計算
  for v_balance_id in
    select source_id
    from pending_paid_leave_moves
    union
    select target_id
    from pending_paid_leave_moves
    order by 1
  loop

    perform public.recalculate_paid_leave_balance(
      v_balance_id
    );

  end loop;

  -- 移行結果の最終確認
  if exists (
    select 1
    from pending_paid_leave_moves p
    join public.paid_leave_balance_transactions t
      on t.id = p.transaction_id
    where t.balance_id <> p.target_id
      or not t.active
      or t.days <> -p.days
      or t.application_id is distinct from p.application_id
  ) then
    raise exception
      'paid_leave_migration_final_usage_mismatch';
  end if;

end;
$move$;

-- 残数テーブルへの一律20日上限制約は追加しない
-- 有給取消・使用履歴削除時の残数復元を維持する

notify pgrst, 'reload schema';

commit;
