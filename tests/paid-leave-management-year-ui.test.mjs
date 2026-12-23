import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
const helper = await read('paid-leave-year.js');
let now = '2026-12-20T14:59:59Z';
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
}
const window = {};
vm.runInNewContext(helper,{window,Date:FixedDate});
const year = window.paidLeaveYear;
assert.equal(year.today(),'2026-12-20');
now='2026-12-20T15:00:00Z';
assert.equal(year.today(),'2026-12-21');
for (const [date, expected] of [
  ['2026-12-20',2026],['2026-12-21',2027],['2027-01-01',2027],
  ['2027-03-31',2027],['2027-04-01',2027],['2027-12-20',2027],['2027-12-21',2028]
]) {
  assert.equal(year.managementYear(date),expected);
  assert.equal(year.balanceYear(date),expected);
}
assert.equal(year.balanceYear('2026-03-31'),2025);
assert.equal(year.managementYear('2026-03-31'),2026);
assert.equal(year.samePeriod('2026-03-31','2026-04-01'),false);
assert.equal(year.samePeriod('2026-12-20','2026-12-21'),false);
assert.equal(year.samePeriod('2027-03-31','2027-04-01'),true);
assert.equal(year.samePeriod('2027-12-20','2027-12-21'),false);

const admin = await read('applications-admin.js');
const elements = new Map();
const $ = id => {
  if (!elements.has(id)) elements.set(id,{value:'',innerHTML:'',textContent:''});
  return elements.get(id);
};
const initSource = admin.slice(admin.indexOf('async function init('),admin.indexOf('\nfunction bind('));
let migrationPending = true;
const initContext = vm.createContext({window,$,console,user:null,applicationAdmin:false,leaveManager:false,
  employees:[],sites:[],types:[],readUser:()=>({id:7}), isAdmin:()=>true,isLeaveManager:()=>true,
  document:{querySelectorAll:()=>[],querySelector:()=>null},bind(){},fillOptions(){},initializePersonalEmployee(){},
  loadPending:async()=>{},req:async()=>[],rpc:async name=>name==='paid_leave_management_year_pending'?migrationPending:true});
vm.runInContext(initSource,initContext);
await initContext.init();
assert.equal($('paidLeaveMigrationNotice').hidden,false);
migrationPending=false;
await initContext.init();
assert.equal($('paidLeaveMigrationNotice').hidden,true);
assert.match(await read('applications-admin.html'),/id="paidLeaveMigrationNotice"/);
const requests = [], messages = [], writes = [];
let current = null;
let refreshFailure = false;
let writeFailure = false;
const adminContext = vm.createContext({window,$,console,Number,
  clearBalanceHistory(){}, renderPaidUsageHistory:async()=>{}, paidUsage:{refresh:async()=>{}},
  isLeaveManager:()=>true, dt:v=>v||'-', msg:(id,message)=>messages.push(message),
  req:async path=>{
    requests.push(path);
    if (refreshFailure) throw new Error('read failure');
    if (path.startsWith('paid_leave_balances?')) {
      assert.match(path,/fiscal_year=eq\.2027$/);
      return current ? [current] : [];
    }
    return [];
  },
  rpc:async (name,body)=>{
    writes.push({name,body});
    if (writeFailure) throw new Error('paid_leave_balance_exceeds_20');
    current={fiscal_year:2027,remaining_days:20,granted_days:20,carried_days:0,used_days:0,adjustment_days:0,base_date:body.p_base_date};
  }
});
const load = admin.slice(admin.indexOf('async function loadBalances('),admin.indexOf('\nasync function renderPaidUsageHistory('));
const save = admin.slice(admin.indexOf('async function saveBalance('),admin.indexOf('\nfunction fiscalYearFor('));
vm.runInContext(load+'\n'+save,adminContext);
$('balanceEmployee').value='7'; $('fiscalYear').value='2027'; $('grantedDays').value='20';
$('baseDate').value='2026-12-21'; $('carriedDays').value='0'; $('importedUsedDays').value='0'; $('adjustmentDays').value='0';
await adminContext.loadBalances();
assert.match($('balanceList').innerHTML,/2027管理年.*未登録/);
assert.doesNotMatch($('balanceList').innerHTML,/残 16日/);
$('carriedDays').value='0.5';
await adminContext.saveBalance({preventDefault(){}});
assert.equal(writes.length,0);
assert.match(messages.at(-1),/支給日数と繰越日数の合計は20日以下/);
$('carriedDays').value='0';
await adminContext.saveBalance({preventDefault(){}});
assert.equal(writes[0].name,'set_paid_leave_opening_balance');
assert.equal(writes[0].body.p_fiscal_year,2027);
assert.equal(writes[0].body.p_base_date,'2026-12-21');
assert.match($('balanceList').innerHTML,/2027管理年.*残 20日/);
assert.ok(requests.filter(path=>path.startsWith('paid_leave_balances?')).every(path=>path.endsWith('fiscal_year=eq.2027')));
// Actual remaining includes existing portal usage and is checked in the RPC.
writeFailure=true;
$('adjustmentDays').value='1';
await adminContext.saveBalance({preventDefault(){}});
assert.match(messages.at(-1),/登録・更新後の有給残数を20日以下/);
writeFailure=false;
$('adjustmentDays').value='0';
refreshFailure=true;
await adminContext.saveBalance({preventDefault(){}});
assert.match(messages.at(-1),/登録は完了しましたが、残数の再表示に失敗/);

const application = await read('applications.js');
const applicantContext = vm.createContext({window,Date:FixedDate,Number,$,user:{id:7},
  workRecords:[],visibleWorkCount:0,WORK_PAGE_SIZE:5,renderAllocations(){},
  request:async path=>{
    assert.match(path,/fiscal_year=eq\.2027$/);
    return [];
  },callRpc:async()=>[]});
const currentYear = application.slice(application.indexOf('function currentFiscalYear('),application.indexOf('\nasync function request('));
const personalLoad = application.slice(application.indexOf('async function loadBalances('),application.indexOf('\nfunction renderTypes('));
vm.runInContext(currentYear+'\n'+personalLoad,applicantContext);
await applicantContext.loadBalances();
assert.equal($('paidBalance').textContent,'未登録');
assert.match($('paidBalanceYear').textContent,/2027管理年/);
now='2026-03-31T12:00:00Z';
assert.equal(applicantContext.currentFiscalYear(),2025);
now='2026-12-20T15:00:00Z';

const submitSource=application.slice(application.indexOf('async function submitPaid('),application.indexOf('\nasync function submitComp('));
const submitMessages=[];
const submittedDetails=[];
const submitContext=vm.createContext({window,$,
  setMessage:(id,message)=>submitMessages.push(message), errorMessage:message=>message,
  editingApplication:null, createApplication:async()=>({id:99}),
  request:async(path,options)=>submittedDetails.push(JSON.parse(options.body)),
  callRpc:async()=>{}, finishEditing(){}, loadBalances:async()=>{}, loadHistory:async()=>{}});
vm.runInContext(submitSource,submitContext);
$('paidStart').value='2026-12-20';$('paidEnd').value='2026-12-21';
await submitContext.submitPaid({preventDefault(){}});
assert.deepEqual(submitMessages,['paid_leave_cross_fiscal_year_not_allowed']);
$('paidStart').value='2027-12-20';$('paidEnd').value='2027-12-21';
await submitContext.submitPaid({preventDefault(){}});
assert.equal(submitMessages.at(-1),'paid_leave_cross_fiscal_year_not_allowed');
assert.equal(submittedDetails.length,0);
$('paidStart').value='2027-03-31';$('paidEnd').value='2027-04-01';$('paidDays').value='2';$('paidPart').value='full';
await submitContext.submitPaid({preventDefault(){},submitter:{disabled:false},target:{reset(){}}});
assert.equal(submittedDetails.length,1);
assert.equal(submittedDetails[0].start_date,'2027-03-31');
assert.equal(submittedDetails[0].end_date,'2027-04-01');
assert.equal(submittedDetails[0].days,2);
console.log('PASS: JST cutover, legacy posting, admin save/refresh, missing current balance, applicant balance and boundary validation');
