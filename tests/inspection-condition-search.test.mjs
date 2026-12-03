import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const code = (await readFile(new URL('../tool-inspection-list.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const html = await readFile(new URL('../tool-inspection-list.html', import.meta.url), 'utf8');
class Select {
  constructor(value = '') { this.value = value; this.children = []; this.disabled = false; }
  set innerHTML(value) { this.children = []; this.value = ''; }
  appendChild(option) { this.children.push(option); }
}
const group = new Select(), name = new Select(), employee = new Select(), ownership = new Select(), contractor = new Select(), location = new Select();
const result = {classList:{add(){},remove(){}},scrollIntoView(){}};
const tools = [
  {id:1, ownership_type:'shared', tool_group:'電動', tool_name:'ドリル'},
  {id:2, ownership_type:'personal', assigned_employee_id:7, current_site_id:10, tool_group:'電動', tool_name:'ドリル'},
  {id:3, ownership_type:'personal', assigned_employee_id:7, current_site_id:11, tool_group:'手動', tool_name:'レンチ'},
  {id:4, ownership_type:'personal', assigned_employee_id:8, current_site_id:10, tool_group:'電動', tool_name:'ドリル'},
  {id:5, ownership_type:'contractor', owner_company_name:'会社Ａ', current_site_id:11, tool_group:'手動', tool_name:'レンチ'},
  {id:6, ownership_type:'contractor', owner_company_name:'会社Ａ', current_site_id:'10', tool_group:'電動', tool_name:'ドリル'},
  {id:7, ownership_type:'contractor', owner_company_name:'会社Ｂ', current_site_id:11, tool_group:'電動', tool_name:'ドリル'},
  {id:8, ownership_type:'contractor', owner_company_name:null, current_site_id:99, tool_group:'手動', tool_name:'レンチ'}
];
const sites = [{id:11,display_name:'現場Ｂ'}, {id:10,display_name:'現場Ａ <中央>'}, {id:12,display_name:' '}];
const c = vm.createContext({document:{createElement:()=>({})},
  inspectionGroupFilter:group, inspectionToolNameFilter:name, inspectionEmployeeFilter:employee,
  inspectionOwnershipFilter:ownership, inspectionSearchEmployeeLabel:{hidden:true},
  inspectionContractorFilter:contractor, inspectionSearchContractorLabel:{hidden:true},
  inspectionLocationFilter:location, sites, siteNameMap:new Map(sites.map(site=>[site.id,site.display_name])),
  inspectionStatusFilter:{value:''}, inspectionTools:tools, inspectedToolIdSet:new Set([2,5]),
  employeeNameMap:new Map([[7,'社員Ａ'],[8,'社員Ｂ']]), TOOL_GROUP_ORDER:['電動','手動'],
  sortToolGroups:groups=>groups, getToolGroup:tool=>tool.tool_group,
  inspectionToolResultSection:result, inspectionToolResultTitle:{}, inspectionToolResultCount:{},
  displayInspectionTools:(rows,options)=>{c.shown=rows.map(row=>row.id);c.resultOptions=options;}});
vm.runInContext(code.slice(code.indexOf('function buildGroupFilter()'), code.indexOf('async function refreshInspectionData()')), c);
vm.runInContext(code.slice(code.indexOf('function renderInspectionSearch()'), code.indexOf('function displayInspectionTools(')), c);
const search = (owner='', user='', category='', tool='', status='', company='', site='') => {
  ownership.value=owner; employee.value=user; group.value=category; name.value=tool;
  contractor.value=company; location.value=site;
  c.inspectionStatusFilter.value=status; c.renderInspectionSearch(); return Array.from(c.shown);
};
assert.deepEqual(search(), [1,2,3,4,5,6,7,8]);
assert.deepEqual(search('shared'), [1]);
assert.deepEqual(search('personal'), [2,3,4]);
assert.deepEqual(search('contractor'), [5,6,7,8]);
assert.deepEqual(search('contractor','','','','','会社Ａ'), [5,6]);
assert.deepEqual(search('contractor','','電動','ドリル','pending','会社Ａ'), [6]);
assert.deepEqual(search('contractor','','電動','ドリル','completed','会社Ａ'), []);
assert.deepEqual(search('shared','','','','','会社Ａ'), [1]);
assert.deepEqual(search('personal','7'), [2,3]);
assert.deepEqual(search('personal','7','電動','ドリル','completed'), [2]);
assert.deepEqual(search('personal','7','電動','ドリル','pending'), []);
assert.deepEqual(search('','','','','pending'), [1,3,4,6,7,8]);
assert.deepEqual(search('','','手動'), [3,5,8]);
c.buildInspectionLocationFilter();
assert.equal(location.value, '');
assert.deepEqual(location.children.map(option=>[option.value,option.textContent]), [
  ['warehouse','会社（倉庫）'], ['11','現場Ｂ'], ['10','現場Ａ <中央>'], ['unset','未設定']
]);
assert.deepEqual(search('','','','','pending','','10'), [4,6]);
assert.deepEqual(search('personal','7','','','pending'), [3]);
assert.deepEqual(search('contractor','','','','pending','会社Ａ'), [6]);
assert.deepEqual(search('personal','7','手動','レンチ','pending','','11'), [3]);
assert.deepEqual(search('personal','7','手動','レンチ','pending','','10'), []);
assert.deepEqual(search('contractor','','電動','ドリル','pending','会社Ａ','10'), [6]);
assert.deepEqual(search('contractor','','電動','ドリル','pending','会社Ａ','11'), []);
assert.deepEqual(search('','','','','pending','','warehouse'), [1]);
assert.deepEqual(search('','','','','pending','','unset'), [8]);
assert.equal(c.resultOptions.showConditionDetails, true);
c.buildInspectionContractorFilter();
assert.deepEqual(contractor.children.map(x=>x.value), ['会社Ａ','会社Ｂ']);
ownership.value='contractor'; contractor.value='会社Ａ'; c.updateInspectionOwnershipFilter();
assert.equal(c.inspectionSearchContractorLabel.hidden, false);
assert.equal(c.inspectionSearchEmployeeLabel.hidden, true);
c.buildInspectionContractorFilter(); assert.equal(contractor.value,'会社Ａ');
ownership.value='personal'; c.updateInspectionOwnershipFilter();
assert.equal(c.inspectionSearchContractorLabel.hidden, true); assert.equal(contractor.value,'');
ownership.value='contractor'; contractor.value='会社Ｂ';
const removed = tools.splice(6,1)[0]; c.buildInspectionContractorFilter(); assert.equal(contractor.value,'');
tools.splice(6,0,removed);
c.buildInspectionEmployeeFilter();
assert.deepEqual(employee.children.map(x=>x.value), ['7','8']);
ownership.value='personal'; employee.value='7'; c.updateInspectionOwnershipFilter();
assert.equal(c.inspectionSearchEmployeeLabel.hidden, false);
ownership.value='shared'; c.updateInspectionOwnershipFilter();
assert.equal(c.inspectionSearchEmployeeLabel.hidden, true); assert.equal(employee.value,'');
group.value='電動'; name.value='ドリル'; c.updateToolNameFilter(); assert.equal(name.value,'ドリル');
group.value='手動'; c.updateToolNameFilter(); assert.equal(name.value,'');
group.value=''; c.updateToolNameFilter(); assert.equal(name.value,''); assert.equal(name.disabled,true);
group.value='電動'; name.value='ドリル'; employee.value='7';
c.buildGroupFilter(); c.updateToolNameFilter(); c.buildInspectionEmployeeFilter();
assert.equal(group.value,'電動'); assert.equal(name.value,'ドリル'); assert.equal(employee.value,'7');
// Exercise the real refresh sequence for both cycle types, including retained
// and removed choices after the target tool data changes.
c.inspectionRefreshPromise=null;
c.loadCycle=async()=>{}; c.loadInspectionRecords=async()=>{}; c.loadEmployees=async()=>{};
c.updateProgress=()=>{}; c.updateCsvTargetCount=()=>{};
let cycleStatus='active';
c.loadInspectionTools=async()=>{
  c.inspectionTools=cycleStatus==='active' ? tools : tools.filter(t=>[5,7].includes(t.id));
};
vm.runInContext(code.slice(code.indexOf('async function refreshInspectionData()'), code.indexOf('async function searchInspectionTools()')), c);
ownership.value='contractor'; contractor.value='会社Ａ';
location.value='11';
c.inspectionStatusFilter.value='';
await c.refreshInspectionData(); assert.equal(contractor.value,'会社Ａ');
cycleStatus='completed'; await c.refreshInspectionData();
assert.equal(location.value,'11');
assert.equal(contractor.value,'会社Ａ'); c.renderInspectionSearch(); assert.deepEqual(Array.from(c.shown), []);
group.value=''; name.value=''; c.renderInspectionSearch(); assert.deepEqual(Array.from(c.shown), [5]);
contractor.value='会社Ｂ'; await c.refreshInspectionData(); assert.equal(contractor.value,'会社Ｂ');
cycleStatus='active';
const removedCompanyTool = tools.splice(6,1)[0];
await c.refreshInspectionData(); assert.equal(contractor.value,'');
tools.splice(6,0,removedCompanyTool);
assert.ok(html.indexOf('inspectionOwnershipFilter') < html.indexOf('inspectionEmployeeFilter'));
assert.ok(html.indexOf('inspectionEmployeeFilter') < html.indexOf('inspectionGroupFilter'));
assert.match(html, /#inspectionSearchEmployeeLabel\[hidden\]/);
assert.match(html, /#inspectionSearchContractorLabel\[hidden\]/);
assert.ok(html.indexOf('inspectionContractorFilter') < html.indexOf('inspectionGroupFilter'));
const filters = [...html.matchAll(/<select\s+id="(inspection(?:Ownership|Employee|Contractor|Location|Group|ToolName|Status)Filter)"/g)].map(match=>match[1]);
assert.deepEqual(filters, ['Ownership','Employee','Contractor','Location','Group','ToolName','Status'].map(name=>`inspection${name}Filter`));
assert.match(html, /id="inspectionLocationFilter"[^>]*>\s*<option value="">すべて<\/option>/);
assert.match(html, /tool-inspection-list\.js\?v=21/);
const worker = await readFile(new URL('../service-worker.js', import.meta.url), 'utf8');
const workerEvents = new Map(), deletedCaches = [];
vm.runInNewContext(worker, {
  self:{addEventListener:(name,handler)=>workerEvents.set(name,handler),clients:{claim(){}}},
  caches:{keys:async()=>['staff-portal-v103','staff-portal-v104'],delete:async cache=>deletedCaches.push(cache)}
});
let activation;
workerEvents.get('activate')({waitUntil:promise=>{activation=promise;}});
await activation;
assert.deepEqual(deletedCaches, ['staff-portal-v103']);
console.log('PASS: all pending, site, employee and contractor searches, AND conditions and active/completed refresh');

const cards = [];
c.inspectionToolList = {set innerHTML(value) {cards.length=0;}, appendChild(card) {cards.push(card.innerHTML);}};
c.currentCycle = {id:15,status:'active'};
c.inspectionRecords = [{tool_id:2,inspection_date:'2026-12-01',sticker_number:100,result:'ok'}];
c.inspectionAdditions = [];
c.ToolInspectionWorkflow = {canInspect:()=>c.currentCycle.status==='active'};
vm.runInContext(code.slice(code.indexOf('function escapeHtml('), code.indexOf('function getToolGroup(')), c);
vm.runInContext(code.slice(code.indexOf('function displayInspectionTools('), code.indexOf('function csvEscape(')), c);
c.displayInspectionTools([
  {...tools[2],management_code:'HT-013',inspection_category:'3p'},
  {...tools[5],owner_company_name:'Ａ & Ｂ'},
  tools[0],
  tools[7],
  {id:9,ownership_type:'personal',assigned_employee_id:999,current_site_id:12},
  {id:10,ownership_type:'unknown'}
], {showConditionDetails:true});
assert.match(cards[0], /レンチ[\s\S]*管理番号：\s*HT-013[\s\S]*所有区分：個人（会社社員）[\s\S]*使用者名：社員Ａ[\s\S]*現在地・現場名：現場Ｂ[\s\S]*点検区分：\s*3P工具[\s\S]*点検状態：[\s\S]*未点検[\s\S]*点検する/);
assert.match(cards[1], /所有区分：協力業者[\s\S]*協力会社名：Ａ &amp; Ｂ[\s\S]*現在地・現場名：現場Ａ &lt;中央&gt;/);
assert.match(cards[2], /所有区分：共有（会社）[\s\S]*現在地・現場名：会社（倉庫）/);
assert.doesNotMatch(cards[2], /使用者名|協力会社名/);
assert.match(cards[3], /協力会社名：未設定[\s\S]*現在地・現場名：未設定/);
assert.match(cards[4], /未設定[\s\S]*管理番号：\s*未設定[\s\S]*使用者名：未設定[\s\S]*現在地・現場名：未設定[\s\S]*点検区分：\s*未設定/);
assert.match(cards[5], /所有区分：未設定/);
c.currentCycle.status = 'completed';
c.displayInspectionTools([tools[1], tools[2]], {showConditionDetails:true});
assert.match(cards[0], /点検状態：[\s\S]*点検済み[\s\S]*2026-12-01[\s\S]*100[\s\S]*結果を見る/);
assert.doesNotMatch(cards[1], /点検する/);
c.displayInspectionTools([tools[1]]);
assert.doesNotMatch(cards[0], /所有区分|使用者名|現在地・現場名/);
console.log('PASS: field order, ownership visibility, unset values, site name escaping, active/completed actions and code-card rendering');
