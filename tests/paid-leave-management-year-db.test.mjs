// Isolated PostgreSQL, synthetic employees and five synthetic approvals only.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const { PGlite } = await import(process.env.PGLITE_MODULE
  ? pathToFileURL(process.env.PGLITE_MODULE).href : '@electric-sql/pglite');
const read = async path => (await readFile(new URL(`../${path}`, import.meta.url), 'utf8')).replaceAll('\r', '');
const base = await read('supabase/application_management.sql');
const atomic = await read('supabase/add_paid_leave_approved_remaining_atomic.sql');
const stage1 = await read('supabase/add_paid_leave_management_year.sql');
const migration = await read('supabase/migrate_paid_leave_management_year_usage.sql');
const preflight = await read('supabase/paid_leave_management_year_preflight.sql');
const verify = await read('supabase/paid_leave_management_year_verify.sql');
const fn = name => {
  const start = base.indexOf(`create or replace function public.${name}(`);
  assert.ok(start >= 0, name);
  return base.slice(start, base.indexOf('$$;', base.indexOf('as $$', start)) + 3);
};
const db = new PGlite();
const q = async (sql, args = []) => (await db.query(sql, args)).rows;

try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
    create table employees(id bigint primary key, active boolean default true);
    create table sites(id bigint primary key);
    create table holidays(date date, day_type text);
    create table attendance(id bigint generated always as identity primary key,
      employee_id bigint, work_date date, site_type text, site_id bigint,
      misc_company text, misc_department text, company_work text, misc_name text,
      leave_type text, start_time text, end_time text, note text, status text);
    insert into employees(id) values(1),(2),(3),(4),(5),(6),(7);
    create function current_employee_id() returns bigint language sql stable as
      $$ select nullif(current_setting('test.actor',true),'')::bigint $$;
    create function is_leave_manager() returns boolean language sql stable as $$ select public.current_employee_id()=1 $$;
    create function is_application_admin() returns boolean language sql stable as $$ select public.current_employee_id()=1 $$;
    create function can_use_application_features() returns boolean language sql as $$ select true $$;
    select set_config('test.actor','1',false);`);
  await db.exec(base.slice(base.indexOf('create table if not exists public.application_types'), base.indexOf('-- 申請から反映した出勤簿行')));
  await db.exec(await read('supabase/add_application_attendance_sync.sql'));
  for (const name of ['validate_paid_leave_application', 'recalculate_paid_leave_balance', 'recalculate_holiday_work_record',
    'comp_leave_availability_internal', 'submit_application', 'review_application', 'cancel_application',
    'set_paid_leave_opening_balance', 'update_holiday_work', 'cancel_holiday_work']) await db.exec(fn(name));
  await db.exec(await read('supabase/fix_application_attendance_overwrite.sql'));
  await db.exec(await read('supabase/add_admin_comp_leave_usage.sql'));
  await db.exec(await read('supabase/fix_comp_leave_reservations.sql'));
  await db.exec(await read('supabase/add_comp_leave_expiration.sql'));
  await db.exec(await read('supabase/add_admin_paid_leave_usage.sql'));
  await db.exec(await read('supabase/add_admin_paid_leave_usage_edit.sql'));
  await db.exec(await read('supabase/fix_admin_paid_leave_usage_request_identity.sql'));
  // Install the real approved-remaining review body. Production-only trigger/MD5
  // checks refer to an already installed guard, absent in this isolated fixture.
  await db.exec('alter table paid_leave_application_details add column approved_remaining_days numeric(7,2)');
  const reviewStart = atomic.indexOf('CREATE OR REPLACE FUNCTION public.review_application(');
  await db.exec(atomic.slice(reviewStart, atomic.indexOf('$function$;', reviewStart) + '$function$;'.length));
  await db.exec(await read('supabase/add_application_final_approval.sql'));
  await db.exec('update employees set is_application_final_approver=true where id=1');

  const opening = (employee, year, grant, adjustment = 0, baseDate = null, carried = 0, imported = 0) => q(
    'select set_paid_leave_opening_balance($1,$2,$3,$4,$5,$6,$7)', [employee,year,grant,carried,imported,adjustment,baseDate]);
  const balance = async (employee, year) => (await q('select * from paid_leave_balances where employee_id=$1 and fiscal_year=$2', [employee,year]))[0];
  const remaining = async (employee, year) => Number((await balance(employee,year)).remaining_days);
  const actor = id => q("select set_config('test.actor',$1,false)", [String(id)]);
  const register = (employee,date,days,uuid) => q('select register_admin_paid_leave_usage($1,$2,$3,$4,null)', [employee,date,days,uuid]);
  const draft = async (employee,start,end=start,days=1,applicationId=null,dayPart='full') => {
    const [{id}] = applicationId === null
      ? await q("insert into applications(application_type,employee_id,created_by_employee_id) values('paid_leave',$1,$1) returning id", [employee])
      : await q("insert into applications(id,application_type,employee_id,created_by_employee_id) values($2,'paid_leave',$1,$1) returning id", [employee,applicationId]);
    await q('insert into paid_leave_application_details(application_id,start_date,end_date,days,day_part) values($1,$2,$3,$4,$5)', [id,start,end,days,dayPart]);
    await actor(employee); await q('select submit_application($1)', [id]); await actor(1);
    return id;
  };
  const approve = id => q("select review_application($1,'approved',null)", [id]);
  const cancel = id => q('select cancel_application($1,null)', [id]);
  const snapshot = async () => ({
    balances:await q('select * from paid_leave_balances order by id'),
    transactions:await q('select * from paid_leave_balance_transactions order by id'),
    applications:await q('select * from applications order by id'),
    details:await q('select * from paid_leave_application_details order by application_id'),
    attendance:await q('select * from attendance order by id')
  });

  const employees = [1,4,5,6,7];
  const applications = [59,79,84,87,93];
  for (const employee of [...employees,2]) await opening(employee,2026,20);
  await opening(3,2025,25);
  await approve(await draft(3,'2025-12-20','2025-12-21',2));
  const legacyBalance = await balance(3,2025);
  for (const [index,id] of applications.entries()) {
    await approve(await draft(employees[index],`2026-12-${22+index}`,undefined,1,id));
    await q('select confirm_application_final($1)',[id]);
  }
  const uuid='00000000-0000-0000-0000-000000000001';
  await register(1,'2026-12-19',1,uuid);
  const [{id:directId}] = await q("select id from paid_leave_balance_transactions where source_key like 'admin_paid_usage:%'");
  const manifestResult = async () => (await db.exec(preflight)).at(-1).rows[0];
  const preflightStage = async () => (await db.exec(preflight))[0].rows[0].migration_stage;
  const rejected = async (sql,error) => {
    await assert.rejects(()=>db.exec(sql),error);
    await db.exec('rollback');
  };
  const withManifest = rows => migration.replace('$reviewed$[]$reviewed$', `$reviewed$${JSON.stringify(rows)}$reviewed$`);
  const confirmed = async () => (await manifestResult()).review_manifest.map(row=>({...row,confirmed_excluded_from_opening:true}));
  const isPending = async () => (await q('select paid_leave_management_year_pending() as pending'))[0].pending;
  assert.equal(await preflightStage(),"not_started");
  await rejected(migration,/stage1_required/);
  assert.equal(Number((await manifestResult()).usages_missing_target_balance),5);

  // Scope change, including any direct usage, blocks stage one and leaves no schema change.
  await register(1,'2026-12-21',1,'00000000-0000-0000-0000-000000000099');
  const [{id:unexpectedDirect}] = await q("select id from paid_leave_balance_transactions where source_key like '%000099'");
  await rejected(stage1,/migration_scope_changed/);
  await q('select delete_admin_paid_leave_usage($1,1)',[unexpectedDirect]);
  const unchangedFunctions = () => q(`select oid::regprocedure::text as signature, pg_get_functiondef(oid) as definition
    from pg_proc where pronamespace='public'::regnamespace and proname in
      ('recalculate_paid_leave_balance','cancel_application','recalculate_holiday_work_record',
       'comp_leave_availability_internal','get_comp_leave_availability') order by signature`);
  const functionBaseline = await unchangedFunctions();
  const beforeStage1 = await snapshot();
  await db.exec(stage1);
  assert.deepEqual(await snapshot(),beforeStage1);
  assert.deepEqual(await unchangedFunctions(),functionBaseline);
  assert.equal(await isPending(),true);
  assert.equal(await preflightStage(),"pending");
  await db.exec("begin transaction read only");
  const interimVerification = await db.exec(verify);
  assert.equal(await preflightStage(),"pending");
  await db.exec("rollback");
  assert.equal(interimVerification.at(-1).rows[0].migration_stage,"pending");
  assert.equal(interimVerification[4].rows.length,5);
  await rejected(stage1,/stage1_already_applied/);
  await rejected(migration,/migration_scope_changed_or_target_missing/);
  assert.deepEqual(await snapshot(),beforeStage1);

  const pending = await draft(2,'2026-12-24');
  const beforeBlocked = await snapshot();
  await assert.rejects(()=>approve(pending),/paid_leave_balance_not_found|paid_leave_management_year_pending/);
  await assert.rejects(()=>cancel(applications[0]),/paid_leave_management_year_pending/);
  await assert.rejects(()=>register(1,'2026-12-19',1,'00000000-0000-0000-0000-000000000002'),/paid_leave_management_year_pending/);
  await assert.rejects(()=>q('select update_admin_paid_leave_usage($1,1,$2,1,null)',[directId,'2026-12-19']),/paid_leave_management_year_pending/);
  await assert.rejects(()=>q('select delete_admin_paid_leave_usage($1,1)',[directId]),/paid_leave_management_year_pending/);
  await assert.rejects(()=>opening(1,2026,19),/paid_leave_management_year_pending/);
  assert.deepEqual(await snapshot(),beforeBlocked);

  // Comp leave continues to work while paid leave operations are gated.
  const [{id:interimWork}] = await q("insert into holiday_work_records(employee_id,work_date,earned_days,remaining_days,created_by_employee_id,updated_by_employee_id) values(1,'2026-12-20',1,1,1,1) returning id");
  const [{id:interimComp}] = await q("insert into applications(application_type,employee_id,created_by_employee_id) values('comp_leave',1,1) returning id");
  await q('insert into comp_leave_application_details(application_id) values($1)',[interimComp]);
  await q("insert into comp_leave_dates(application_id,leave_date,days) values($1,'2027-01-09',1)",[interimComp]);
  await q('insert into comp_leave_allocations(application_id,holiday_work_record_id,allocated_days) values($1,$2,1)',[interimComp,interimWork]);
  await q('select submit_application($1)',[interimComp]); await approve(interimComp); await cancel(interimComp);

  await assert.rejects(()=>opening(1,2027,21),/paid_leave_balance_exceeds_20/);
  await assert.rejects(()=>opening(1,2027,15,0,null,6,1),/paid_leave_balance_exceeds_20/);
  await assert.rejects(()=>opening(1,2027,20,1),/paid_leave_balance_exceeds_20/);
  for (const employee of employees) await opening(employee,2027,20,0,'2026-12-21');
  await opening(1,2027,20,2,'2026-12-23',0,2);
  await opening(2,2027,20);
  const afterOpening = await snapshot();
  await assert.rejects(()=>approve(pending),/paid_leave_management_year_pending/);
  assert.deepEqual(await snapshot(),afterOpening);
  const manifest = await manifestResult();
  assert.deepEqual(manifest.application_ids.map(Number),applications);
  assert.equal(Number(manifest.applications_to_move),5);
  assert.equal(Number(manifest.application_days_to_move),5);
  assert.equal(Number(manifest.direct_usages_to_move),0);
  assert.equal(Number(manifest.usages_missing_target_balance),0);
  await rejected(migration,/requires_exact_reviewed_manifest/);
  await rejected(withManifest(manifest.review_manifest),/requires_exact_reviewed_manifest/);
  const reviewed = await confirmed();
  // Simulate an unexpected direct usage introduced outside the permitted portal paths.
  await db.exec("alter table paid_leave_balance_transactions disable trigger paid_leave_year_pending_transactions");
  await q("update paid_leave_balance_transactions set source_key=replace(source_key,'2026-12-19','2026-12-21') where id=$1",[directId]);
  await db.exec("alter table paid_leave_balance_transactions enable trigger paid_leave_year_pending_transactions");
  await rejected(withManifest(await confirmed()),/migration_scope_changed/);
  await db.exec("alter table paid_leave_balance_transactions disable trigger paid_leave_year_pending_transactions");
  await q("update paid_leave_balance_transactions set source_key=replace(source_key,'2026-12-21','2026-12-19') where id=$1",[directId]);
  await db.exec("alter table paid_leave_balance_transactions enable trigger paid_leave_year_pending_transactions");
  await rejected(withManifest(reviewed.map((row,index)=>index?row:{...row,target_transactions_sha256:null})),/requires_exact_reviewed_manifest/);
  assert.deepEqual(await snapshot(),afterOpening);
  await opening(1,2027,19,2,'2026-12-23',0,2);
  await rejected(withManifest(reviewed),/requires_exact_reviewed_manifest/);
  await opening(7,2027,0);
  const insufficient = await confirmed();
  const beforeInsufficient = await snapshot();
  await rejected(withManifest(insufficient),/insufficient_paid_leave_balance/);
  assert.deepEqual(await snapshot(),beforeInsufficient);
  assert.equal(await isPending(),true);
  await assert.rejects(()=>cancel(applications[0]),/paid_leave_management_year_pending/);
  await opening(7,2027,20);
  await opening(1,2027,20,2,'2026-12-23',0,2);
  const before = await snapshot();
  const finalManifest = await confirmed();
  await db.exec(withManifest(finalManifest));
  assert.equal(await isPending(),false);
  assert.deepEqual(await unchangedFunctions(),functionBaseline);
  assert.equal(await preflightStage(),"completed");
  const after = await snapshot();
  assert.deepEqual(after.applications,before.applications);
  assert.deepEqual(after.details,before.details);
  assert.deepEqual(after.attendance,before.attendance);
  assert.deepEqual(await balance(3,2025),legacyBalance);
  for (const employee of employees) {
    assert.equal(await remaining(employee,2026),employee===1?19:20);
    assert.equal(await remaining(employee,2027),19);
  }
  assert.equal(Number((await balance(1,2027)).imported_used_days),2);
  assert.equal(Number((await balance(1,2027)).used_days),3);
  assert.equal(after.transactions.length,before.transactions.length+5);
  for (const t of before.transactions) {
    const moved=finalManifest.find(row=>Number(row.transaction_id)===Number(t.id));
    assert.deepEqual(after.transactions.find(row=>row.id===t.id),moved?{...t,balance_id:moved.target_balance.id}:t);
  }
  const verification = (await db.exec(verify)).filter(result=>result.fields.length);
  assert.equal(Number(verification[3].rows[0].application_moves),5);
  assert.equal(Number(verification[3].rows[0].direct_moves),0);
  assert.deepEqual(verification[3].rows[0].application_ids.map(Number),applications);
  for (const index of [1,4,5,6,7,8]) assert.equal(verification[index].rows.length,0);
  await rejected(withManifest(finalManifest),/already_applied/);
  assert.deepEqual(await snapshot(),after);
  console.log('PASS: two stages, no openings, interim guards, exact five employees, accounting confirmation, stale review, rollback, retry');

  const halfDay=await draft(1,'2027-01-13',undefined,0.5,null,'am');
  const beforeHalfDay=await snapshot();
  await assert.rejects(()=>approve(halfDay),/attendance_half_day_sync_not_supported/);
  assert.deepEqual(await snapshot(),beforeHalfDay);
  await assert.rejects(async()=>approve(await draft(3,'2027-01-12')),/paid_leave_balance_not_found/);
  await assert.rejects(async()=>approve(await draft(1,'2026-12-23')),/paid_leave_date_already_in_imported_period/);
  await assert.rejects(()=>draft(1,'2026-12-20','2026-12-21',2),/paid_leave_same_fiscal_year_check/);
  await assert.rejects(()=>draft(1,'2027-12-20','2027-12-21',2),/paid_leave_same_fiscal_year_check/);
  await assert.rejects(()=>draft(3,'2026-03-31','2026-04-01',2),/paid_leave_same_fiscal_year_check/);
  const legacy = await draft(1,'2026-12-20'); await approve(legacy);
  assert.equal(await remaining(1,2026),18);
  await cancel(legacy); assert.equal(await remaining(1,2026),19);
  const march=await draft(1,'2027-03-31','2027-04-01',2); await approve(march);
  assert.equal(await remaining(1,2027),17);
  await cancel(march); assert.equal(await remaining(1,2027),19);
  await opening(1,2027,20,1,'2026-12-23');
  assert.equal(await remaining(1,2027),20);
  await cancel(applications[0]); assert.equal(await remaining(1,2027),21);
  await cancel(applications[0]); assert.equal(await remaining(1,2027),21);
  await q('select update_admin_paid_leave_usage($1,1,$2,1,null)',[directId,'2027-01-15']);
  assert.equal(await remaining(1,2027),20);
  await q('select delete_admin_paid_leave_usage($1,1)',[directId]);
  assert.equal(await remaining(1,2027),21);
  console.log('PASS: legacy/new boundaries, approved balance preservation, direct usage correction/delete and full restoration');

  // The comp branch of the same production review function still consumes the
  // original holiday-work record and reflects approved attendance.
  const [{id:work}] = await q("insert into holiday_work_records(employee_id,work_date,earned_days,remaining_days,created_by_employee_id,updated_by_employee_id) values(1,'2026-12-20',1,1,1,1) returning id");
  const [{id:comp}] = await q("insert into applications(application_type,employee_id,created_by_employee_id) values('comp_leave',1,1) returning id");
  await q('insert into comp_leave_application_details(application_id) values($1)',[comp]);
  await q("insert into comp_leave_dates(application_id,leave_date,days) values($1,'2027-01-10',1)",[comp]);
  await q('insert into comp_leave_allocations(application_id,holiday_work_record_id,allocated_days) values($1,$2,1)',[comp,work]);
  await q('select submit_application($1)',[comp]); await approve(comp);
  assert.equal(Number((await q('select remaining_days from holiday_work_records where id=$1',[work]))[0].remaining_days),0);
  await cancel(comp);
  assert.equal(Number((await q('select remaining_days from holiday_work_records where id=$1',[work]))[0].remaining_days),1);
  console.log('PASS: comp leave approval and cancellation across management year');
} finally {
  await db.close();
}
