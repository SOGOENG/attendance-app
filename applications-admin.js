(function(){"use strict";const API=`${PORTAL_SUPABASE_URL}/rest/v1`;const $=id=>document.getElementById(id);let user,employees=[],sites=[],types=[],pending=[],work=[],selected=null,applicationAdmin=false,leaveManager=false;function readUser(){try{return JSON.parse(localStorage.getItem("portalLoginUser")||"null")}catch{return null}}function isAdmin(){return applicationAdmin}function isLeaveManager(){return leaveManager}function esc(v){const d=document.createElement("div");d.textContent=v??"";return d.innerHTML}function dt(v){return v?String(v).slice(0,10).replaceAll("-","/"):"-"}function emp(id){return employees.find(x=>Number(x.id)===Number(id))?.name||"-"}function site(id){return sites.find(x=>Number(x.id)===Number(id))?.display_name||"-"}async function req(path,opt={}){const r=await portalFetch(`${API}/${path}`,opt);const text=await r.text();let data=null;if(text){try{data=JSON.parse(text)}catch(error){if(r.ok)throw new Error("サーバーから不正な応答が返されました。");data=text}}if(!r.ok){const detail=typeof data==="object"&&data?(data.message||data.details||data.hint||JSON.stringify(data)):data;throw new Error(String(detail).includes("paid_leave_management_year_pending")?"有給管理年の移行中です。経理の2027管理年の有給残数登録・更新のみ実行できます。":detail||`HTTP ${r.status}`)}return data}async function rpc(name,body){return req(`rpc/${name}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})}function msg(id,text,ok=false){$(id).textContent=text;$(id).classList.toggle("ok",ok)}
async function init(){user=readUser();if(!user){location.href="home.html";return}[applicationAdmin,leaveManager]=await Promise.all([rpc("is_application_admin",{}),rpc("is_leave_manager",{})]);applicationAdmin=applicationAdmin===true;leaveManager=leaveManager===true;if(!isAdmin()&&!isLeaveManager()){location.href="home.html";return}document.querySelectorAll("[data-application-admin-only]").forEach(x=>x.hidden=!isAdmin());document.querySelectorAll("[data-leave-manager-only]").forEach(x=>x.hidden=!isLeaveManager());bind();const migrationNotice=$("paidLeaveMigrationNotice");
const referenceNotice=$("previousBalanceMigrationNotice");
try{
  const migrationPending=await rpc("paid_leave_management_year_pending",{});
  if (typeof migrationPending !== "boolean") throw new Error("Invalid migration status");
  migrationNotice.hidden=!migrationPending;
  referenceNotice.hidden=true;
  referenceNotice.textContent="";
}catch(error){
  referenceNotice.hidden=false;
  referenceNotice.textContent="有給管理年の移行状況を確認できませんでした。前管理年の残数は参考値として扱い、繰越日数は経理で確認してください。";
  console.warn("有給管理年の移行状態を確認できませんでした",error);
}
[employees,sites,types]=await Promise.all([req("employees?select=id,name,department,active&active=eq.true&order=department.asc,id.asc"),req("site_master_order?select=id,display_name&visible=eq.true&order=client_display_order.asc.nullslast,client_site_order.asc.nullslast,display_order.asc.nullslast,id.asc"),req("application_types?select=code,display_name")]);fillOptions();initializePersonalEmployee();$("fiscalYear").value=window.paidLeaveYear.balanceYear(window.paidLeaveYear.today());const firstPanel=document.querySelector("[data-admin-panel]:not([hidden])");if(firstPanel)show(firstPanel);await Promise.all([isAdmin()?loadPending():Promise.resolve()])}
function bind(){document.querySelectorAll("[data-admin-panel]").forEach(b=>b.onclick=()=>show(b));$("approve").onclick=()=>review("approved");$("revision").onclick=()=>review("revision_required");$("reject").onclick=()=>review("rejected");$("workDepartment").onchange=()=>{filterEmployeeOptions("work");clearWorkHistory()};$("balanceDepartment").onchange=()=>{filterEmployeeOptions("balance");clearBalanceHistory()};$("workEmployee").onchange=()=>{compUsage.clear();return loadWork().catch(handleWorkHistoryError)};$("balanceEmployee").onchange=()=>{paidUsage.clear();return Promise.all([loadPreviousBalance(),loadBalances().catch(handleBalanceHistoryError)])};$("fiscalYear").oninput=loadPreviousBalance;$("workForm").onsubmit=saveWork;$("workReset").onclick=resetWork;$("balanceForm").onsubmit=saveBalance}
function show(b){if(b.hidden||(b.dataset.leaveManagerOnly!==undefined&&!isLeaveManager())||(b.dataset.applicationAdminOnly!==undefined&&!isAdmin()))return;document.querySelectorAll("[data-admin-panel]").forEach(x=>x.classList.toggle("is-active",x===b));["pending","approved","work","balance"].forEach(n=>$(n+"Panel").hidden=n!==b.dataset.adminPanel);if(b.dataset.adminPanel==="approved")loadApprovedHistory().catch(error=>{console.error(error);$("approvedList").innerHTML='<p class="empty">承認済み履歴を読み込めませんでした。</p>'})}
function fillOptions(){const departments=[...new Set(employees.map(e=>String(e.department||"").trim()).filter(Boolean))],departmentOptions=departments.map(department=>`<option value="${esc(department)}">${esc(department)}</option>`).join("");$("workDepartment").insertAdjacentHTML("beforeend",departmentOptions);$("balanceDepartment").insertAdjacentHTML("beforeend",departmentOptions);filterEmployeeOptions("work");filterEmployeeOptions("balance");$("workSite").insertAdjacentHTML("beforeend",sites.map(s=>`<option value="${s.id}">${esc(s.display_name)}</option>`).join(""))}function filterEmployeeOptions(prefix){const department=$(prefix+"Department").value,employeeSelect=$(prefix+"Employee");employeeSelect.innerHTML='<option value="">選択してください</option>';if(!department)return;employeeSelect.insertAdjacentHTML("beforeend",employees.filter(employee=>employee.active===true&&employee.department===department).map(employee=>`<option value="${employee.id}">${esc(employee.department?`${employee.department} / ${employee.name}`:employee.name)}</option>`).join(""))}
async function loadPending(){pending=await req("applications?select=id,employee_id,application_type,status,submitted_at,applicant_note&status=eq.submitted&order=submitted_at.asc");const tm=new Map(types.map(x=>[x.code,x.display_name]));$("pendingList").innerHTML=pending.length?pending.map(a=>`<article class="application-item"><div class="application-item-head"><h3>${esc(emp(a.employee_id))}／${esc(tm.get(a.application_type)||a.application_type)}</h3><span class="status subsubmitted">承認待ち</span></div><p>申請日 ${dt(a.submitted_at)}</p><div class="admin-actions"><button class="secondary review-button" data-id="${a.id}">詳細・承認</button></div></article>`).join(""):'<p class="empty">承認待ち申請はありません。</p>';document.querySelectorAll(".review-button").forEach(b=>b.onclick=()=>openReview(Number(b.dataset.id)))}
async function loadApproved(){if(!isAdmin())return;const apps=await req("applications?select=id,employee_id,application_type,submitted_at,approved_at,approved_by_employee_id,reviewer_comment,final_confirmed_at,final_approval_required&status=eq.approved&order=approved_at.desc");if(!apps.length){$("approvedList").innerHTML='<p class="empty">承認済み申請はありません。</p>';return}const ids=apps.map(x=>x.id).join(","),[paidDetails,compDetails,compDates,allocations]=await Promise.all([req(`paid_leave_application_details?select=application_id,start_date,end_date,days,site_id,reason,approved_remaining_days&application_id=in.(${ids})`),req(`comp_leave_application_details?select=application_id,note&application_id=in.(${ids})`),req(`comp_leave_dates?select=application_id,leave_date,days,display_order&application_id=in.(${ids})&order=display_order.asc`),req(`comp_leave_allocations?select=application_id,holiday_work_record_id,allocated_days&application_id=in.(${ids})`)]);const employeeIds=[...new Set(apps.flatMap(x=>[x.employee_id,x.approved_by_employee_id]).filter(Boolean))],siteIds=[...new Set(paidDetails.map(x=>x.site_id).filter(Boolean))],workIds=[...new Set(allocations.map(x=>x.holiday_work_record_id).filter(Boolean))];const [employeeRows,siteRows,workRows]=await Promise.all([employeeIds.length?req(`employees?select=id,name&id=in.(${employeeIds.join(",")})`):[],siteIds.length?req(`sites?select=id,display_name&id=in.(${siteIds.join(",")})`):[],workIds.length?req(`holiday_work_records?select=id,work_date&id=in.(${workIds.join(",")})`):[]]);const employeeMap=new Map(employeeRows.map(x=>[Number(x.id),x.name])),siteMap=new Map(siteRows.map(x=>[Number(x.id),x.display_name])),workMap=new Map(workRows.map(x=>[Number(x.id),x.work_date])),typeMap=new Map(types.map(x=>[x.code,x.display_name]));$("approvedList").innerHTML=apps.map(app=>{const paid=paidDetails.find(x=>Number(x.application_id)===Number(app.id)),detail=compDetails.find(x=>Number(x.application_id)===Number(app.id)),dates=compDates.filter(x=>Number(x.application_id)===Number(app.id)),applicationAllocations=allocations.filter(x=>Number(x.application_id)===Number(app.id)),days=paid?.days??dates.reduce((sum,x)=>sum+Number(x.days),0),acquired=paid?`${dt(paid.start_date)}${paid.end_date!==paid.start_date?`～${dt(paid.end_date)}`:""}`:dates.map(x=>`${dt(x.leave_date)}（${x.days}日）`).join("、"),extra=paid?`<p>現場：${esc(siteMap.get(Number(paid.site_id))||"-")}<br>事由：${esc(paid.reason||"-")}</p>`:`<p>対応する休日出勤日：${esc(applicationAllocations.map(x=>dt(workMap.get(Number(x.holiday_work_record_id)))).join("、")||"-")}${detail?.note?`<br>事由：${esc(detail.note)}`:""}</p>`;return`<article class="application-item" data-approved-application-id="${app.id}"><div class="application-item-head"><h3>${esc(employeeMap.get(Number(app.employee_id))||emp(app.employee_id))}／${esc(typeMap.get(app.application_type)||app.application_type)}</h3><div class="final-status"><span class="status approved">管理者承認済み</span>${app.final_approval_required?`<span class="status${app.final_confirmed_at?" approved":" final-waiting"}">${app.final_confirmed_at?"最終確認済み":"最終確認待ち"}</span>`:""}</div></div><p>申請日：${dt(app.submitted_at)}<br>取得日：${acquired||"-"}<br>取得日数：${days}日<br>承認日：${dt(app.approved_at)}<br>承認者：${esc(employeeMap.get(Number(app.approved_by_employee_id))||"-")}${app.application_type==="paid_leave"?`<br>承認時の控除後残数：${paid?.approved_remaining_days==null?"記録なし":`${esc(paid.approved_remaining_days)}日`}`:""}</p>${extra}${app.reviewer_comment?`<p>管理者コメント：${esc(app.reviewer_comment)}</p>`:""}<div class="admin-actions"><button type="button" class="secondary print-approved-button" data-id="${app.id}" ${!app.final_approval_required||app.final_confirmed_at?"":"disabled"}>印刷</button></div></article>`}).join("");document.querySelectorAll(".print-approved-button").forEach(button=>button.onclick=()=>window.alert("帳票印刷は次工程で実装します。"));const targetId=new URLSearchParams(window.location.search).get("application");if(targetId)document.querySelector(`[data-approved-application-id="${CSS.escape(targetId)}"]`)?.scrollIntoView({block:"center"})}
async function openReview(id){selected=pending.find(x=>x.id===id);if(!selected)return;let detail="";if(selected.application_type==="paid_leave"){const r=(await req(`paid_leave_application_details?select=site_id,start_date,end_date,days,day_part,reason&application_id=eq.${id}`))[0];detail=`取得日 ${dt(r?.start_date)}～${dt(r?.end_date)}／${r?.days||0}日<br>区分 ${esc(r?.day_part||"")}／現場 ${esc(site(r?.site_id))}<br>事由 ${esc(r?.reason||"-")}`}else{const [d,dates,alloc]=await Promise.all([req(`comp_leave_application_details?select=note&application_id=eq.${id}`),req(`comp_leave_dates?select=leave_date,days&application_id=eq.${id}&order=display_order.asc`),req(`comp_leave_allocations?select=holiday_work_record_id,allocated_days&application_id=eq.${id}`)]);detail=`代休日 ${dates.map(x=>`${dt(x.leave_date)}（${x.days}日）`).join("、")}<br>休日出勤割当 ${alloc.map(x=>`${dt(work.find(w=>w.id===x.holiday_work_record_id)?.work_date)}（${x.allocated_days}日）`).join("、")}<br>事由 ${esc(d[0]?.note||"-")}`}$("reviewDetail").innerHTML=`<h2>${esc(emp(selected.employee_id))}</h2><p>${detail}</p>`;$("reviewComment").value="";$("reviewDialog").showModal()}
async function notifyApplication(applicationId,event){try{const response=await portalFetch(`${PORTAL_SUPABASE_URL}/functions/v1/send-staff-push-notifications`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({type:"application",application_id:applicationId,event})});if(!response.ok)console.warn("申請Push通知を送信できませんでした",await response.text())}catch(error){console.warn("申請Push通知を送信できませんでした",error)}}
async function review(decision){if(!isAdmin()||!selected||!confirm("この申請を処理しますか？"))return;try{const applicationId=selected.id;await rpc("review_application",{p_application_id:applicationId,p_decision:decision,p_comment:$("reviewComment").value});await notifyApplication(applicationId,decision);$("reviewDialog").close();await Promise.all([loadPending(),loadWork(),isLeaveManager()?loadBalances():Promise.resolve()])}catch(e){console.error(e);alert(String(e.message).includes("有給管理年の移行中")?e.message:"処理できませんでした。残数・基準日・申請内容を確認してください。")}}
function historyPrompt(){return'<p class="empty">対象社員を選択してください</p>'}function clearWorkHistory(){compUsage.clear();work=[];$("workSummary").innerHTML=historyPrompt();$("workList").innerHTML=historyPrompt();$("compUsageList").innerHTML=historyPrompt()}function clearBalanceHistory(){clearPreviousBalanceReference();paidUsage.clear();$("balanceList").innerHTML=historyPrompt();$("paidUsageList").innerHTML=historyPrompt()}function handleWorkHistoryError(error){$("workSummary").innerHTML=historyPrompt();compUsage.clear();console.error(error);$("workList").innerHTML='<p class="empty">休日出勤履歴を読み込めませんでした。</p>';$("compUsageList").innerHTML='<p class="empty">代休使用履歴を読み込めませんでした。</p>'}function handleBalanceHistoryError(error){paidUsage.clear();console.error(error);$("balanceList").innerHTML='<p class="empty">現在残数を読み込めませんでした。</p>';$("paidUsageList").innerHTML='<p class="empty">有給使用履歴を読み込めませんでした。</p>'}
function renderWorkSummary(records){
  const totals=records.filter(row=>row.status==="active").reduce((sum,row)=>({
    earned:sum.earned+Number(row.earned_days),
    used:sum.used+Number(row.used_days),
    remaining:sum.remaining+Number(row.remaining_days)
  }),{earned:0,used:0,remaining:0});
  return `<div class="work-history-summary" role="status"><p class="work-summary-balance">代休残日数：<strong>${totals.remaining}<small>日</small></strong></p><p class="work-summary-details"><span>発生合計：${totals.earned}日</span><span>使用済み：${totals.used}日</span></p></div>`;
}
async function loadWork(){const employeeId=Number($("workEmployee").value);if(!employeeId){clearWorkHistory();return}$("workSummary").innerHTML='<p class="empty">読み込み中...</p>';$("workList").innerHTML='<p class="empty">読み込み中...</p>';$("compUsageList").innerHTML='<p class="empty">読み込み中...</p>';const [workRows,apps]=await Promise.all([req(`holiday_work_records?select=id,employee_id,work_date,earned_days,used_days,expired_days,remaining_days,site_id,note,status&employee_id=eq.${employeeId}&order=work_date.desc`),req(`applications?select=id,employee_id,submitted_at,approved_at,reviewer_comment&employee_id=eq.${employeeId}&application_type=eq.comp_leave&status=eq.approved&order=approved_at.desc`)]);if(Number($("workEmployee").value)!==employeeId)return;work=workRows;const visibleWork=work.filter(w=>!(Number(w.expired_days)>0&&Number(w.remaining_days)===0));$("workSummary").innerHTML=renderWorkSummary(work);$("workList").innerHTML=(visibleWork.length?visibleWork.map(w=>`<article class="work-history-row"><div class="work-history-heading"><h3>${dt(w.work_date)}</h3><span class="status ${w.status}">${w.status==="active"?"有効":"取消"}</span></div><p class="work-history-site">現場：${esc(site(w.site_id))}<span class="work-history-note"> ／ 備考：${esc(w.note||"-")}</span></p><p class="work-history-days"><span>発生${w.earned_days}日</span><span>使用済み${w.used_days}日</span><span>残${w.remaining_days}日</span></p>${w.status==="active"?`<div class="record-actions"><button class="secondary edit-work" data-id="${w.id}">訂正</button><button class="danger cancel-work" data-id="${w.id}">取消</button></div>`:""}</article>`).join(""):'<p class="empty">休日出勤履歴はありません</p>');document.querySelectorAll(".edit-work").forEach(b=>b.onclick=()=>editWork(Number(b.dataset.id)));document.querySelectorAll(".cancel-work").forEach(b=>b.onclick=()=>cancelWork(Number(b.dataset.id)));await compUsage.refresh(employeeId,work);if(Number($("workEmployee").value)!==employeeId)return;await renderCompUsageHistory(employeeId,apps.filter(app=>!String(app.reviewer_comment||"").startsWith("admin_comp_usage:")))}
async function renderCompUsageHistory(employeeId, apps) {
  if (!apps.length) {
    $("compUsageList").innerHTML = '<p class="empty">代休使用履歴はありません</p>';
    return;
  }
  const idList = apps.map(app => app.id).join(",");
  const [dates, allocations, dateAllocations] = await Promise.all([
    req(`comp_leave_dates?select=id,application_id,leave_date,days,display_order&application_id=in.(${idList})&order=application_id,display_order.asc`),
    req(`comp_leave_allocations?select=id,application_id,holiday_work_record_id,allocated_days&application_id=in.(${idList})&order=application_id,id.asc`),
    req(`comp_leave_date_allocations?select=application_id,comp_leave_date_id,comp_leave_allocation_id,holiday_work_record_id,allocated_days&application_id=in.(${idList})&order=id.asc`)
  ]);
  const recordIds = [...new Set(allocations.map(row => Number(row.holiday_work_record_id)))];
  const sourceRecords = recordIds.length
    ? await req(`holiday_work_records?select=id,work_date&id=in.(${recordIds.join(",")})`) : [];
  if (Number($("workEmployee").value) !== employeeId) return;
  const sourceMap = new Map(sourceRecords.map(row => [Number(row.id), row.work_date]));
  const daysText = days => `${Number(days)}日`;
  const sourceDate = row => sourceMap.has(Number(row.holiday_work_record_id))
    ? dt(sourceMap.get(Number(row.holiday_work_record_id)))
    : `日付不明（休日出勤ID：${Number(row.holiday_work_record_id)}）`;
  const pair = (date, allocation, days) => `
    <li class="comp-usage-pair" data-allocation-id="${Number(allocation.id)}">
      <div><span class="comp-usage-label">代休使用日</span><strong>${esc(dt(date.leave_date))}（${daysText(days)}）</strong></div>
      <span class="comp-usage-arrow" aria-hidden="true">←</span>
      <div><span class="comp-usage-label">元の休日出勤日</span><strong>${esc(sourceDate(allocation))}（${daysText(days)}割当）</strong></div>
    </li>`;
  $("compUsageList").innerHTML = apps.map(app => {
    const appDates = dates.filter(row => Number(row.application_id) === Number(app.id));
    const appAllocations = allocations.filter(row => Number(row.application_id) === Number(app.id));
    const saved = dateAllocations.filter(row => Number(row.application_id) === Number(app.id));
    // Integer hundredths avoid floating-point sum errors. No ordering-based matching.
    const units = value => Math.round(Number(value) * 100);
    const used = appDates.reduce((sum, row) => sum + units(row.days), 0);
    const allocated = appAllocations.reduce((sum, row) => sum + units(row.allocated_days), 0);
    const consistent = appDates.length > 0 && appAllocations.length > 0 && used === allocated;
    let body;
    const dateById = new Map(appDates.map(row => [Number(row.id), row]));
    const allocationById = new Map(appAllocations.map(row => [Number(row.id), row]));
    const savedValid = saved.length > 0 && consistent && saved.every(row =>
      dateById.has(Number(row.comp_leave_date_id)) &&
      Number(allocationById.get(Number(row.comp_leave_allocation_id))?.holiday_work_record_id) === Number(row.holiday_work_record_id) &&
      Number(row.allocated_days) > 0) &&
      appDates.every(date => saved.filter(row => Number(row.comp_leave_date_id) === Number(date.id)).reduce((sum, row) => sum + units(row.allocated_days), 0) === units(date.days)) &&
      appAllocations.every(allocation => saved.filter(row => Number(row.comp_leave_allocation_id) === Number(allocation.id)).reduce((sum, row) => sum + units(row.allocated_days), 0) === units(allocation.allocated_days));
    if (savedValid) {
      body = `<ul class="comp-usage-pairs">${saved.map(row => pair(dateById.get(Number(row.comp_leave_date_id)), allocationById.get(Number(row.comp_leave_allocation_id)), row.allocated_days)).join("")}</ul>`;
    } else if (!saved.length && consistent && appDates.length === 1) {
      body = `<ul class="comp-usage-pairs">${appAllocations.map(row => pair(appDates[0], row, row.allocated_days)).join("")}</ul>`;
    } else if (!saved.length && consistent && appAllocations.length === 1) {
      body = `<ul class="comp-usage-pairs">${appDates.map(row => pair(row, appAllocations[0], row.days)).join("")}</ul><p class="comp-usage-explanation">同じ休日出勤から合計${daysText(allocated / 100)}を割当</p>`;
    } else {
      body = `<p class="comp-usage-explanation">${saved.length ? '保存済みの日別割当と申請内容が一致しないため、対応を表示できません。' : 'この申請には使用日ごとの割当関係が保存されていないため、日別の対応は確定できません。'}以下は申請単位の実割当です。</p>
        <div class="comp-usage-groups"><section><h4>代休使用日</h4><ul>${appDates.map(row => `<li>${esc(dt(row.leave_date))}（${daysText(row.days)}）</li>`).join("") || '<li>使用日未取得</li>'}</ul></section>
        <section><h4>元の休日出勤日・実割当</h4><ul>${appAllocations.map(row => `<li data-allocation-id="${Number(row.id)}">${esc(sourceDate(row))}（${daysText(row.allocated_days)}割当）</li>`).join("") || '<li>割当未取得</li>'}</ul></section></div>
        ${used !== allocated ? '<p class="comp-usage-explanation">使用日数と割当合計が一致していません。</p>' : ''}`;
    }
    return `<article class="application-item history-card" data-comp-application-id="${Number(app.id)}">
      <div class="application-item-head"><h3>代休使用履歴</h3><span class="status approved">${daysText(used / 100)}使用</span></div>
      ${body}<p class="comp-usage-dates">申請日：${esc(dt(app.submitted_at))}<br>承認日：${esc(dt(app.approved_at))}</p></article>`;
  }).join("");
}
function editWork(id){const w=work.find(x=>x.id===id),employee=employees.find(x=>Number(x.id)===Number(w?.employee_id));if(!w||!employee)return;$("workRecordId").value=w.id;$("workDepartment").value=employee.department||"";filterEmployeeOptions("work");$("workEmployee").value=w.employee_id;$("workDepartment").disabled=true;$("workEmployee").disabled=true;$("workDate").value=w.work_date;$("workDays").value=w.earned_days;$("workSite").value=w.site_id||"";$("workNote").value=w.note||"";window.scrollTo({top:0,behavior:"smooth"})}function resetWork(){$("workForm").reset();$("workDepartment").value=$("personalDepartment").value;$("workRecordId").value="";$("workDepartment").disabled=false;$("workEmployee").disabled=false;filterEmployeeOptions("work");$("workEmployee").value=$("personalEmployee").value;$("workDays").value="1"}
async function saveWork(e){e.preventDefault();if(!isLeaveManager()){msg("workMessage","残数管理権限がありません。");return}const id=Number($("workRecordId").value),body=id?{p_record_id:id,p_work_date:$("workDate").value,p_earned_days:Number($("workDays").value),p_site_id:Number($("workSite").value)||null,p_note:$("workNote").value}:{p_employee_id:Number($("workEmployee").value),p_work_date:$("workDate").value,p_earned_days:Number($("workDays").value),p_site_id:Number($("workSite").value)||null,p_note:$("workNote").value,p_source_type:"manual",p_source_attendance_id:null};try{await rpc(id?"update_holiday_work":"register_holiday_work",body);msg("workMessage","保存しました。",true);resetWork();await loadWork()}catch(err){console.error(err);msg("workMessage","保存できませんでした。申請への割当状況または権限を確認してください。")}}
async function cancelWork(id){if(!isLeaveManager()||!confirm("この休日出勤を取り消しますか？"))return;try{await rpc("cancel_holiday_work",{p_record_id:id,p_comment:"管理画面から取消"});await loadWork()}catch(e){console.error(e);alert("取消できませんでした。割当状況または権限を確認してください。")}}
let previousBalanceGeneration = 0;

function clearPreviousBalanceReference() {
  previousBalanceGeneration++;
  $("previousBalanceReference").textContent = "前管理年の残数（参考）：対象社員を選択してください";
  $("previousBalanceYear").textContent = "";
}

async function loadPreviousBalance() {
  const generation = ++previousBalanceGeneration;
  const employeeId = Number($("balanceEmployee").value);
  const year = Number($("fiscalYear").value);
  const reference = $("previousBalanceReference");
  const prefix = "前管理年の残数（参考）：";
  $("previousBalanceYear").textContent = "";
  if (!employeeId) {
    reference.textContent = prefix + "対象社員を選択してください";
    return;
  }
  if (!Number.isInteger(year) || year < 2000 || year > 2200) {
    reference.textContent = prefix + "対象管理年を入力してください";
    return;
  }

  // fiscal_year is already the ledger's year, including the legacy 2026 ledger.
  const previousYear = year - 1;
  $("previousBalanceYear").textContent = "参照先：" + window.paidLeaveYear.label(previousYear);
  reference.textContent = prefix + "読み込み中...";
  try {
    const rows = await req(`paid_leave_balances?select=remaining_days&employee_id=eq.${employeeId}&fiscal_year=eq.${previousYear}`);
    if (generation !== previousBalanceGeneration) return;
    const days = rows[0]?.remaining_days;
    reference.textContent = prefix + (days == null ? "未登録" : Number(days).toLocaleString("ja-JP", { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + "日");
  } catch (error) {
    if (generation !== previousBalanceGeneration) return;
    console.error(error);
    reference.textContent = prefix + "取得できませんでした";
  }
}

async function loadBalances(){const employeeId=Number($("balanceEmployee").value);if(!employeeId){clearBalanceHistory();return}$("balanceList").innerHTML='<p class="empty">読み込み中...</p>';$("paidUsageList").innerHTML='<p class="empty">読み込み中...</p>';const fiscalYear=window.paidLeaveYear.balanceYear(window.paidLeaveYear.today()),[rows,apps]=await Promise.all([req(`paid_leave_balances?select=id,employee_id,fiscal_year,granted_days,carried_days,imported_used_days,adjustment_days,used_days,remaining_days,base_date&employee_id=eq.${employeeId}&fiscal_year=eq.${fiscalYear}`),req(`applications?select=id,employee_id,submitted_at,approved_at&employee_id=eq.${employeeId}&application_type=eq.paid_leave&status=eq.approved&order=approved_at.desc`)]);if(Number($("balanceEmployee").value)!==employeeId)return;$("balanceList").innerHTML=rows.length?rows.map(b=>`<article class="application-item history-card"><div class="application-item-head"><h3>${window.paidLeaveYear.label(b.fiscal_year)}</h3><span class="status approved">残 ${b.remaining_days}日</span></div><p>支給：${b.granted_days}日<br>繰越：${b.carried_days}日<br>使用：${b.used_days}日<br>調整：${b.adjustment_days}日<br>使用実績の集計最終日：${dt(b.base_date)}</p></article>`).join(""):`<p class="empty">${window.paidLeaveYear.label(fiscalYear)}の有給残数は未登録です</p>`;await renderPaidUsageHistory(employeeId,apps);if(Number($("balanceEmployee").value)===employeeId)await paidUsage.refresh(employeeId)}
async function renderPaidUsageHistory(employeeId,apps){if(!apps.length){$("paidUsageList").innerHTML='<p class="empty">有給使用履歴はありません</p>';return}const ids=apps.map(app=>app.id).join(","),details=await req(`paid_leave_application_details?select=application_id,start_date,end_date,days,day_part,approved_remaining_days&application_id=in.(${ids})`);if(Number($("balanceEmployee").value)!==employeeId)return;const dayPartLabels={full:"全日",am:"午前半休",pm:"午後半休",custom:"その他"};$("paidUsageList").innerHTML=apps.map(app=>{const detail=details.find(row=>Number(row.application_id)===Number(app.id)),usedDate=detail?`${dt(detail.start_date)}${detail.end_date!==detail.start_date?`～${dt(detail.end_date)}`:""}`:"-",balanceText=detail?.approved_remaining_days==null?"記録なし":`${esc(detail.approved_remaining_days)}日`;return`<article class="application-item history-card"><div class="application-item-head"><h3>${usedDate}</h3><span class="status approved">${detail?.days??"-"}日</span></div><p>${detail?`${window.paidLeaveYear.label(window.paidLeaveYear.balanceYear(detail.start_date))}<br>`:""}取得区分：${esc(dayPartLabels[detail?.day_part]||detail?.day_part||"-")}<br>申請日：${dt(app.submitted_at)}<br>承認日：${dt(app.approved_at)}<br>承認時の控除後残数：${balanceText}</p></article>`}).join("")}
async function saveBalance(e){
  e.preventDefault();
  if(!isLeaveManager()){
    msg("balanceMessage","残数管理権限がありません。");
    return;
  }
  const employeeId=Number($("balanceEmployee").value);
  const year=Number($("fiscalYear").value);
  const granted=Number($("grantedDays").value);
  const carried=Number($("carriedDays").value);
  if(year>=2027 && granted+carried>20){
    msg("balanceMessage","支給日数と繰越日数の合計は20日以下にしてください。");
    return;
  }
  try{
    await rpc("set_paid_leave_opening_balance",{
      p_employee_id:employeeId,
      p_fiscal_year:year,
      p_granted_days:granted,
      p_carried_days:carried,
      p_imported_used_days:Number($("importedUsedDays").value),
      p_adjustment_days:Number($("adjustmentDays").value),
      p_base_date:$("baseDate").value||null
    });
  }catch(err){
    console.error(err);
    msg("balanceMessage",String(err.message).includes("paid_leave_balance_exceeds_20")
      ?"支給＋繰越および登録・更新後の有給残数を20日以下にしてください。"
      :"登録できませんでした。入力値または権限を確認してください。");
    return;
  }
  if(Number($("balanceEmployee").value)!==employeeId)return;
  msg("balanceMessage",window.paidLeaveYear.label(year)+"の有給残数を保存しました。",true);
  try{
    await loadBalances();
  }catch(err){
    console.error(err);
    if(Number($("balanceEmployee").value)===employeeId){
      msg("balanceMessage","登録は完了しましたが、残数の再表示に失敗しました。対象社員を選び直してください。");
    }
  }
}
function fiscalYearFor(dateValue){const date=new Date(`${String(dateValue).slice(0,10)}T00:00:00`);return date.getFullYear()-(date.getMonth()<3?1:0)}
function initializeApprovedFilters(apps=[]){const now=new Date(),currentFiscalYear=now.getFullYear()-(now.getMonth()<3?1:0),lastFiscalYear=Math.max(2027,currentFiscalYear+1,...apps.map(app=>fiscalYearFor(app.approved_at))),years=Array.from({length:lastFiscalYear-2024+1},(_,index)=>2024+index),yearSelect=$("approvedFiscalYear"),monthSelect=$("approvedMonth");if(!yearSelect.options.length){yearSelect.innerHTML=years.map(year=>`<option value="${year}">${year}年度</option>`).join("");yearSelect.value=String(currentFiscalYear)}if(!monthSelect.options.length){monthSelect.innerHTML=Array.from({length:12},(_,index)=>`<option value="${index+1}">${index+1}月</option>`).join("");monthSelect.value=String(now.getMonth()+1)}[yearSelect,monthSelect,$("approvedIncludePrinted")].forEach(control=>{if(control.dataset.approvedFilterBound)return;control.dataset.approvedFilterBound="true";control.addEventListener("change",()=>loadApprovedHistory().catch(error=>{console.error(error);msg("approvedMessage","承認済み履歴を読み込めませんでした。")}))})}
async function setApplicationPrinted(applicationId,printed,checkbox){checkbox.disabled=true;msg("approvedMessage",printed?"印刷済みに更新しています…":"印刷済みを解除しています…");try{await rpc("set_application_printed",{p_application_id:applicationId,p_printed:printed});msg("approvedMessage",printed?"印刷済みにしました。":"印刷済みを解除しました。",true);await loadApprovedHistory()}catch(error){console.error(error);checkbox.checked=!printed;checkbox.disabled=false;msg("approvedMessage","印刷状態を更新できませんでした。権限または通信状態を確認してください。")}}
async function loadApprovedHistory(){if(!isAdmin())return;const apps=await req("applications?select=id,approved_at,printed_at,printed_by_employee_id,final_confirmed_at,final_approval_required&status=eq.approved&order=approved_at.desc");initializeApprovedFilters(apps);await loadApproved();const fiscalYear=Number($("approvedFiscalYear").value),month=Number($("approvedMonth").value),includePrinted=$("approvedIncludePrinted").checked,printedByIds=[...new Set(apps.map(app=>app.printed_by_employee_id).filter(Boolean))],printedByRows=printedByIds.length?await req(`employees?select=id,name&id=in.(${printedByIds.join(",")})`):[],printedByMap=new Map(printedByRows.map(row=>[Number(row.id),row.name]));let visibleCount=0;apps.forEach(app=>{const card=document.querySelector(`[data-approved-application-id="${CSS.escape(String(app.id))}"]`);if(!card)return;const approvedDate=new Date(`${String(app.approved_at).slice(0,10)}T00:00:00`),visible=fiscalYearFor(app.approved_at)===fiscalYear&&approvedDate.getMonth()+1===month&&(includePrinted||!app.printed_at);card.hidden=!visible;if(!visible)return;visibleCount+=1;const actions=card.querySelector(".admin-actions");actions.className="approved-print-actions";actions.insertAdjacentHTML("beforeend",`<label class="approved-print-check"><input type="checkbox" data-printed-id="${app.id}" ${app.printed_at?"checked":""} ${!app.final_approval_required||app.final_confirmed_at?"":"disabled"}>印刷済み</label>`);if(app.printed_at)actions.insertAdjacentHTML("beforebegin",`<p>印刷済み：${dt(app.printed_at)}／${esc(printedByMap.get(Number(app.printed_by_employee_id))||"-")}</p>`)});if(!visibleCount)$("approvedList").innerHTML='<p class="empty">条件に一致する承認済み申請はありません。</p>';document.querySelectorAll("[data-printed-id]").forEach(checkbox=>checkbox.onchange=()=>setApplicationPrinted(Number(checkbox.dataset.printedId),checkbox.checked,checkbox))}
let compExpirationGeneration = 0;
function clearCompExpirationHistory() {
  compExpirationGeneration++;
  $("compExpirationList").innerHTML = historyPrompt();
}
async function loadCompExpirationHistory() {
  const token = ++compExpirationGeneration;
  const employeeId = Number($("personalEmployee").value);
  const list = $("compExpirationList");
  if (!employeeId || !isLeaveManager()) { list.innerHTML = historyPrompt(); return; }
  list.innerHTML = '<p class="empty">読み込み中...</p>';
  const current = () => token === compExpirationGeneration && Number($("personalEmployee").value) === employeeId;
  try {
    const rows = await req(`comp_leave_expirations?select=id,employee_id,work_date,valid_until_date,expiration_date,earned_days,used_days_at_expiration,expired_days,site_id,note&employee_id=eq.${employeeId}&order=expiration_date.desc,id.desc`);
    if (!current()) return;
    const siteMap = new Map(sites.map(row => [Number(row.id), row.display_name]));
    const missingIds = [...new Set(rows.map(row => row.site_id).filter(id => id != null && !siteMap.has(Number(id))))];
    if (missingIds.length) {
      const missingSites = await req(`sites?select=id,display_name&id=in.(${missingIds.join(",")})`);
      if (!current()) return;
      missingSites.forEach(row => siteMap.set(Number(row.id), row.display_name));
    }
    const total = Number(rows.reduce((sum, row) => sum + Number(row.expired_days), 0).toFixed(2));
    list.innerHTML = `<p><strong>失効合計 ${total}日</strong></p>` + (rows.length ? rows.map(row => {
      const siteName = row.site_id == null ? "現場未設定" : siteMap.get(Number(row.site_id)) || "現場未設定";
      return `<article class="application-item history-card"><h3>失効日：${esc(dt(row.expiration_date))}</h3><p>元の休日出勤日：${esc(dt(row.work_date))}<br>失効日数：${Number(row.expired_days)}日<br>現場：${esc(siteName)}<br>備考：${esc(row.note || "-")}</p></article>`;
    }).join("") : '<p class="empty">失効履歴はありません。</p>');
  } catch (error) {
    if (!current()) return;
    console.error(error);
    list.innerHTML = '<p class="empty">代休の失効履歴を読み込めませんでした。</p>';
  }
}
// Shared employee context for personal management only. Global review lists stay independent.
function initializePersonalEmployee() {
  const department = $("personalDepartment"), employee = $("personalEmployee");
  department.innerHTML = $("workDepartment").innerHTML;
  employee.disabled = true;
  department.onchange = () => {
    $("workDepartment").value = department.value;
    filterEmployeeOptions("work");
    employee.innerHTML = $("workEmployee").innerHTML;
    employee.value = "";
    employee.disabled = !department.value;
    changePersonalEmployee();
  };
  employee.onchange = changePersonalEmployee;
}
async function changePersonalEmployee() {
  if (!isLeaveManager()) return;
  const department = $("personalDepartment").value;
  const employeeId = $("personalEmployee").value;
  // Discard a previous employee's edit and preserve the common selection on form reset.
  resetWork();
  $("balanceForm").reset();
  $("fiscalYear").value = window.paidLeaveYear.balanceYear(window.paidLeaveYear.today());
  for (const prefix of ["work", "balance"]) {
    $(prefix + "Department").value = department;
    filterEmployeeOptions(prefix);
    $(prefix + "Employee").value = employeeId;
  }
  clearWorkHistory();
  clearBalanceHistory();
  clearCompExpirationHistory();
  for (const id of ["workMessage", "balanceMessage", "adminCompUsageMessage", "adminPaidUsageMessage"]) {
    $(id).textContent = "";
  }
  for (const id of ["adminCompUsageHistory", "adminPaidUsageHistory"]) {
    $(id).innerHTML = employeeId ? '<p class="empty">読み込み中...</p>' : historyPrompt();
  }
  document.querySelectorAll('[data-personal-controls]').forEach(group => group.disabled = !employeeId);
  $("personalEmployeeMessage").textContent = employeeId ? `対象社員：${emp(employeeId)}` : "対象社員を選択してください";
  if (!employeeId) return;
  await Promise.all([
    loadWork().catch(handleWorkHistoryError),
    loadPreviousBalance(),
    loadBalances().catch(handleBalanceHistoryError),
    loadCompExpirationHistory()
  ]);
}
initializeApprovedFilters();
document.addEventListener("click",event=>{const button=event.target.closest(".print-approved-button");if(!button)return;event.preventDefault();event.stopImmediatePropagation();if(button.disabled)return;window.open(`application-print.html?application_id=${encodeURIComponent(button.dataset.id)}`,"_blank","noopener")},true);
const compUsage=createAdminCompUsage({rpc,allowed:isLeaveManager,refreshWork:async()=>{await loadWork();await loadCompExpirationHistory()},employeeName:emp,escapeHtml:esc});
const paidUsage=createAdminPaidUsage({rpc,req,allowed:isLeaveManager,refreshBalances:loadBalances,employeeName:emp,escapeHtml:esc});
init().catch(e=>{console.error(e);alert("管理データを読み込めませんでした。")});})();
