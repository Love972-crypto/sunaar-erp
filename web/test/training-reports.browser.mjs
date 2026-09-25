import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {clearStaleFailure, evidenceDir} from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import {answerLiveEvents} from './helpers/liveEvents.mjs';

import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const XLSX = require('../../backend/node_modules/xlsx');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'training-reports-failure.png');
const evidence = { fixtureOnly: true, widths: [], checks: [], requests: [], exports: [], pageErrors: [], blockedExternal: [], writes: [] };
const finalOnly = process.env.SUNAAR_QA_FINAL_ONLY === '1';
if (finalOnly) { const previous=JSON.parse(await fs.readFile(path.join(output,'training-reports-browser.json'),'utf8')); assert.deepEqual(previous.widths,[360,390,430,768,1024,1280,1440,1920]); evidence.widths=previous.widths; evidence.checks=previous.checks; evidence.previousFixtureFailure=previous.failure; }
const actor = { id: 999999, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic Report Reader', branch_ids: [] };
let mode = 'success', branchMode = 'success', resourceMode = 'success', exportMode = 'success';
let readGate, readReached, exportGate, exportReached;
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const snapshot = args => {
 const filters = Object.fromEntries(['q','from','to','resourceId','type','branchId','role'].map(key => [key, args[key] || null]));
 for (const key of ['resourceId','branchId']) if (filters[key]) filters[key] = Number(filters[key]);
 const total = mode === 'empty' ? 0 : 51;
 const rows = Array.from({ length: total }, (_, i) => ({ sessionId: i + 101, accountType: 'employee', accountId: i + 501, userName: `${args.q || 'All'} synthetic reader ${i + 1}`, employeeCode: `FX${i+1}`, role: args.role || 'user', branchIds: [7,999], branches: [{id:7,code:'QA',name:'Synthetic showroom'}], resourceId: i + 1, resourceTitle: `Synthetic resource ${i + 1} with a long operational report title`, topic:'Product knowledge', resourceType: args.type || 'video', startedAt:'2026-09-14T10:00:00+05:30', endedAt: i === 0 ? null : '2026-09-14T10:05:00+05:30', elapsedSeconds: i === 0 ? 0 : i === 1 ? null : 300, activeSeconds: i * 10, lastPositionSeconds: 0, status: i === 0 ? 'open' : 'ended', endReason: null }));
 const page = Math.min(Number(args.page || 1), Math.max(1,Math.ceil(total/50)));
 return {data:{summary:{filters,kpis:{uniqueViewers:total,sessions:total,resourcesViewed:total,totalActiveSeconds:rows.reduce((sum,row)=>sum+row.activeSeconds,0)},
  byResource:rows.map(row=>({resourceId:row.resourceId,title:row.resourceTitle,topic:row.topic,resourceType:row.resourceType,sessions:1,uniqueViewers:1,totalActiveSeconds:row.activeSeconds,averageActiveSeconds:row.activeSeconds})),
  byUser:rows.map(row=>({accountType:row.accountType,accountId:row.accountId,userName:row.userName,employeeCode:row.employeeCode,role:row.role,branchIds:row.branchIds,branches:row.branches,sessions:1,resourcesViewed:1,totalActiveSeconds:row.activeSeconds}))},
  sessions:{data:rows.slice((page-1)*50,page*50),pagination:{page,perPage:50,total,pages:Math.max(1,Math.ceil(total/50))}}}};
};
await assertFixtureServer(base);
const browser=await chromium.launch({channel:'chrome',headless:true});let page;
try {
 const context=await browser.newContext({reducedMotion:'reduce',acceptDownloads:true});
 await context.addInitScript(actor=>{localStorage.setItem('sunaar.token','synthetic-training-report');localStorage.setItem('sunaar.user',JSON.stringify(actor));},actor);
 const routeHandler=async route=>{
  const req=route.request(),url=new URL(req.url()),endpoint=url.pathname;
  if(!endpoint.startsWith('/api/')){if(url.origin===new URL(base).origin)return route.continue();evidence.blockedExternal.push(url.origin);return route.abort();}
  // Sign out POSTs /auth/logout (server-side session revocation); it changes no report data.
  if(req.method()==='POST'&&endpoint==='/api/auth/logout')return route.fulfill({status:204});
  // The shell's stream-ticket POST (and its stream) is allowed too; every other write is still recorded.
  const live=answerLiveEvents(route);if(live)return live;
  if(req.method()!=='GET'){evidence.writes.push(endpoint);return route.fulfill({status:403,json:{message:'Fixture blocks all writes'}});}
  if(endpoint==='/api/auth/me')return route.fulfill({json:{user:actor}});
  if(endpoint==='/api/org/branches/lookup')return route.fulfill(branchMode==='error'?{status:503,json:{message:'Synthetic roster unavailable'}}:{json:{branches:[{id:7,code:'QA',name:'Synthetic showroom'},{id:8,code:'NEW',name:'Registered showroom'}]}});
  if(endpoint==='/api/training/resources'){
   if(resourceMode==='hold'){readReached?.resolve();await readGate.promise;}
   if(resourceMode==='error')return route.fulfill({status:503,json:{message:'Synthetic catalogue unavailable'}});
   const current=Number(url.searchParams.get('page')||1);const rows=Array.from({length:resourceMode==='empty'?0:51},(_,i)=>({id:i+1,title:`Synthetic resource ${i+1}`,resourceType:'video',status:'published',topic:'General',description:'Synthetic training description',fileName:'synthetic.mp4',mimeType:'video/mp4',revision:`${i+1}:20260914093000.000000`}));
   return route.fulfill({json:{data:rows.slice((current-1)*50,current*50),pagination:{page:current,perPage:50,total:rows.length,pages:Math.max(1,Math.ceil(rows.length/50))}}});
  }
  if(endpoint==='/api/training/reports/snapshot'){
   const args=Object.fromEntries(url.searchParams);evidence.requests.push(args);const held=mode==='hold';const body=snapshot(args);
   if(held){readReached?.resolve();await readGate.promise;}
   if(mode==='error'&&!held)return route.fulfill({status:503,json:{message:'Synthetic report unavailable'}});
   if(mode==='malformed')delete body.data.summary.kpis.sessions;
   if(mode==='wrong-scope')body.data.summary.filters.q='other scope';
   return route.fulfill({json:body}).catch(()=>{});
  }
  if(endpoint==='/api/training/reports/export.xlsx'){
   const args=Object.fromEntries(url.searchParams);evidence.exports.push(args);
   if(exportMode==='hold'){exportReached?.resolve();await exportGate.promise;}
   if(exportMode==='error')return route.fulfill({status:503,json:{message:'Synthetic export unavailable'}});
   const workbook=XLSX.utils.book_new();XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet([args]),'Applied Filters');XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet(Array.from({length:51},(_,i)=>({session:i+1}))), 'Sessions');
   return route.fulfill({body:XLSX.write(workbook,{type:'buffer',bookType:'xlsx'}),contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',headers:{'content-disposition':'attachment; filename="synthetic-training-report.xlsx"'}});
  }
  return route.fulfill({status:503,json:{message:'Synthetic unrelated source unavailable'}});
 };
 await context.route('**/*',routeHandler);
 page=await context.newPage();page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(60000);page.on('pageerror',error=>evidence.pageErrors.push(error.message));
 const button=name=>page.getByRole('button',{name,exact:true}).filter({visible:true});
 const search=()=>page.getByRole('searchbox',{name:'User search',exact:true}).filter({visible:true});
 /* The primary action reads "Exporting…" while an export is pending. */
 const exportButton=()=>page.getByRole('button',{name:/^(Export Excel|Exporting…)$/}).filter({visible:true});
 const choose=async(label,value)=>{await page.getByRole('combobox',{name:label,exact:true}).filter({visible:true}).click();await page.getByRole('option',{name:value,exact:true}).click();};
 /* Under 600px the report filters (dates, resource, type, showroom, role) move into the modal "Filters" sheet; search stays in the toolbar. */
 const sheet=()=>page.getByRole('dialog',{name:'Filters',exact:true});
 const openFilters=async()=>{await page.evaluate(()=>scrollTo(0,0));const trigger=page.getByRole('button',{name:/^Filters/}).filter({visible:true});if(page.viewportSize().width<600){await trigger.click();await sheet().waitFor();}};
 const closeFilters=async()=>{if(await sheet().count()){await sheet().getByRole('button',{name:'Done',exact:true}).click();await sheet().waitFor({state:'detached'});}};
 /* Refresh is disabled while the snapshot read is in flight. */
 const ready=async()=>{await page.locator('#training-session-details').getByText('Records: 51',{exact:false}).waitFor();await page.locator('.training-reports button.ax-btn:not([disabled])',{hasText:/^Refresh$/}).waitFor();};
 const pagerAt=async(section,current,pages)=>{await page.locator(`${section} .ax-pager-page b`,{hasText:new RegExp(`^${current}$`)}).waitFor();await page.locator(`${section} .ax-pager-stats`,{hasText:`Total pages: ${pages}`}).waitFor();};
 const pickDay=async(label,day)=>{await page.getByRole('textbox',{name:label,exact:true}).filter({visible:true}).click();await page.locator('.ax-dp-pop .ax-dp-day:not([data-outside])').getByText(String(day),{exact:true}).click();};
 const start=`${base}/training/reports?from=2026-09-01&to=2026-09-14&q=Applied&type=video&view=retained`;
 for(const width of(finalOnly?[]:[360,390,430,768,1024,1280,1440,1920])){
  console.log(`Reports ${width}`);mode='success';await page.setViewportSize({width,height:900});await page.goto(start);await ready();
  for(const id of['training-resource-summary','training-user-summary','training-session-details'])assert.equal(await page.locator(`#${id}`).getByText('Records: 51',{exact:false}).count(),1);
  const beforeLocal=evidence.requests.length;await page.locator('#training-resource-summary').getByRole('button',{name:'Next page',exact:true}).click();await pagerAt('#training-resource-summary',2,2);assert.equal(evidence.requests.length,beforeLocal);
  await page.locator('#training-user-summary').getByRole('button',{name:'Next page',exact:true}).click();await pagerAt('#training-user-summary',2,2);assert.equal(evidence.requests.length,beforeLocal);
  await page.locator('#training-session-details').getByRole('button',{name:'Next page',exact:true}).click();await page.waitForURL(url=>url.searchParams.get('page')==='2');await ready();assert.equal(evidence.requests.at(-1).page,'2');assert.equal(evidence.requests.at(-1).perPage,'50');
  const before=evidence.requests.length;await search().fill('Draft');await openFilters();await choose('Type','PDF');await closeFilters();assert.equal(evidence.requests.length,before);assert.equal(new URL(page.url()).searchParams.get('q'),'Applied');
  await button('Clear search').click();await page.waitForURL(url=>!url.searchParams.has('q'));await openFilters();await page.getByRole('combobox',{name:'Type',exact:true}).filter({visible:true}).getByText('PDF',{exact:true}).waitFor();await closeFilters();assert.equal(new URL(page.url()).searchParams.get('type'),'video');
  await page.goBack();await page.waitForURL(url=>url.searchParams.get('q')==='Applied');await openFilters();await page.getByRole('combobox',{name:'Type',exact:true}).filter({visible:true}).getByText('Video',{exact:true}).waitFor();assert.equal(await search().inputValue(),'Applied');
  await choose('Type','PDF');await closeFilters();await search().fill('Current');await button('Apply filters').click();await page.waitForURL(url=>url.searchParams.get('q')==='Current'&&url.searchParams.get('type')==='pdf');await ready();assert.equal(new URL(page.url()).searchParams.get('page'),null);assert.equal(new URL(page.url()).searchParams.get('view'),'retained');
  await page.evaluate(async()=>{await document.fonts.ready;scrollTo(0,0);});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`overflow ${width}`);
  // Touch-target size is checked below on a touch-emulating phone context (the anvatrix controls grow on a coarse pointer).
  if([360,1440].includes(width))await page.screenshot({path:path.join(output,`training-reports-${width}.png`),timeout:45000});
  // Hold, failure and successful empty states: loading and failure never show a figure; empty is a real zero.
  const kpiValues=()=>page.locator('.training-reports .ax-stat-value').allInnerTexts();
  mode='hold';readGate=deferred();readReached=deferred();await page.goto(`${base}/training/reports?from=2026-09-01&to=2026-09-14&q=states-${width}`);await readReached.promise;await page.locator('.training-reports .ax-skel-group').first().waitFor();assert.deepEqual(await kpiValues(),['Loading…','Loading…','Loading…','Loading…'],`loading KPIs ${width}`);
  mode='success';readGate.resolve();await ready();mode='error';await button('Refresh').click();await page.getByRole('alert').filter({hasText:'Report could not refresh'}).filter({hasText:'The last successful snapshot for these applied filters remains visible.'}).waitFor();assert.equal(await page.locator('#training-session-details').getByText('Records: 51',{exact:false}).count(),1);
  await page.goto(`${base}/training/reports?from=2026-09-01&to=2026-09-14&q=error-${width}`);await page.locator('#training-resource-summary').getByRole('alert').filter({hasText:'Report unavailable'}).waitFor();assert.deepEqual(await kpiValues(),['Unavailable','Unavailable','Unavailable','Unavailable'],`error KPIs ${width}`);
  mode='empty';await button('Refresh').click();await page.getByText('No resource activity found',{exact:true}).waitFor();
  // Retired: pre-batch-18 design (loading/error/empty record frames and KPI band kept identical pixel heights).
  evidence.widths.push(width);evidence.checks.push({width,localSummaryPaging:true,serverSessionPaging:true,applyClearBack:true,statesNeverInventFigures:true});
 }
 // >=44px touch targets on a phone (coarse pointer): page actions, toolbar actions, the filter trigger and the pager.
 {const touch=await browser.newContext({viewport:{width:360,height:900},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  await touch.addInitScript(actor=>{localStorage.setItem('sunaar.token','synthetic-training-report');localStorage.setItem('sunaar.user',JSON.stringify(actor));},actor);await touch.route('**/*',routeHandler);
  try{const phone=await touch.newPage();phone.setDefaultTimeout(15000);phone.on('pageerror',error=>evidence.pageErrors.push(error.message));mode='success';await phone.goto(start);await phone.locator('#training-session-details').getByText('Records: 51',{exact:false}).waitFor();
   const controls=await phone.locator('.training-reports .ax-pagehead-actions .ax-btn, .training-reports .ax-appbar-trailing .ax-btn, .ax-fab, .training-reports .ax-pager-step').filter({visible:true}).evaluateAll(nodes=>nodes.map(node=>({text:node.textContent.trim()||node.getAttribute('aria-label'),height:node.getBoundingClientRect().height})));
   assert.ok(controls.length>=5,`touch controls found ${JSON.stringify(controls)}`);assert.ok(controls.every(control=>control.height>=44),`touch 360 ${JSON.stringify(controls)}`);evidence.checks.push({touchTargets360:controls});
  }finally{await touch.close();}}
 // Phone layout (owner 24-Sep-2026): the report on a touch phone at 360 / 390 / 430.
 evidence.phoneLayout=[];mode='success';
 await phoneSweep(browser,{name:'training-reports',output,results:evidence.phoneLayout,contextOptions:{acceptDownloads:true},
  prepare:async phoneContext=>{await phoneContext.addInitScript(value=>{localStorage.setItem('sunaar.token','synthetic-training-report');localStorage.setItem('sunaar.user',JSON.stringify(value));},actor);await phoneContext.route('**/*',routeHandler);},
  onPage:phone=>phone.on('pageerror',error=>evidence.pageErrors.push(error.message)),
  states:[{label:'/training/reports',open:async phone=>{mode='success';await phone.goto(start);await phone.locator('#training-session-details').getByText('Records: 51',{exact:false}).waitFor();}}]});
 evidence.checks.push({phoneLayoutProbe:'pass',widths:[360,390,430]});
 // Recovery checks verify the Library and Management loading/error/empty states too.
 for(const width of[360,1440])for(const route of['/training','/training/manage']){
  console.log(`Recovered CSS ${route} ${width}`);await page.setViewportSize({width,height:900});resourceMode='hold';readGate=deferred();readReached=deferred();
  await page.goto(`${base}${route}?q=css-recovery-${width}`);await readReached.promise;
  const region=page.locator(route==='/training'?'.training-library':'.training-manage');
  await region.locator('.ax-skel-group').first().waitFor();
  resourceMode='error';readGate.resolve();await region.getByRole('button',{name:'Try again',exact:true}).waitFor();assert.equal(await region.locator('.ax-list-card').count(),0,'A failed read is never an empty catalogue');
  resourceMode='empty';await region.getByRole('button',{name:'Try again',exact:true}).click();await region.getByText('No matching resources',{exact:true}).waitFor();
  // Retired: pre-batch-18 design (pinned library/manage state-frame pixel heights, equal across loading/error/empty).
  resourceMode='success';await button('Refresh').click();await region.locator('.ax-list-card').first().waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(output,`training-css-recovery-${route==='/training'?'library':'manage'}-${width}.png`),timeout:45000});
  evidence.checks.push({recoveredStates:route,width});
 }
 console.log('Reports recovery and export lifecycle');await page.setViewportSize({width:1440,height:900});
 for(const invalid of['malformed','wrong-scope']){mode=invalid;await page.goto(`${base}/training/reports?from=2026-09-01&to=2026-09-14&q=${invalid}`);await page.locator('#training-resource-summary').getByText('The report snapshot is incomplete or inconsistent. Refresh and try again.',{exact:true}).waitFor();assert.equal(await page.getByText('No resource activity found',{exact:true}).count(),0);}
 mode='success';branchMode='error';resourceMode='error';await page.goto(`${start}&branchId=999&resourceId=999&role=historic_role`);await ready();await button('Retry showroom list').waitFor();await button('Retry resource list').waitFor();assert.equal(new URL(page.url()).searchParams.get('branchId'),'999');branchMode='success';resourceMode='success';await button('Retry showroom list').click();await button('Retry resource list').click();await page.getByRole('combobox',{name:'Showroom',exact:true}).getByText('Showroom 999 · outside active roster',{exact:true}).waitFor();await page.getByRole('combobox',{name:'Role',exact:true}).getByText('historic role · saved role',{exact:true}).waitFor();
 const beforeInvalid=evidence.requests.length;await pickDay('From',20);await button('Apply filters').click();await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='From');assert.equal(evidence.requests.length,beforeInvalid);await pickDay('From',1);await button('Apply filters').click();await ready();
 // Older read must never replace a newer applied filter, even if its transport completes late.
 mode='hold';readGate=deferred();readReached=deferred();await search().fill('Held');await button('Apply filters').click();await readReached.promise;const heldRead=readGate;mode='success';await search().fill('Latest');await button('Apply filters').click();await ready();heldRead.resolve();await page.locator('#training-user-summary').getByText('Latest synthetic reader 1',{exact:true}).waitFor();assert.equal(new URL(page.url()).searchParams.get('q'),'Latest');
 // Complete workbook, duplicate guard, immutable applied params while draft/report changes.
 exportMode='hold';exportGate=deferred();exportReached=deferred();const beforeExport=evidence.exports.length;await exportButton().evaluate(node=>{node.click();node.click();});await exportReached.promise;assert.equal(evidence.exports.length,beforeExport+1);assert.equal(evidence.exports.at(-1).q,'Latest');assert.equal('page' in evidence.exports.at(-1),false);
 await search().fill('After export');await button('Apply filters').click();await ready();const downloaded=page.waitForEvent('download');exportMode='success';exportGate.resolve();const file=await downloaded;const book=XLSX.read(await fs.readFile(await file.path()),{type:'buffer'});assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Sessions).length,51);assert.equal(XLSX.utils.sheet_to_json(book.Sheets['Applied Filters'])[0].q,'Latest');
 // Same actor remount retains pending owner; cache clearing blocks the old result.
 exportMode='hold';exportGate=deferred();exportReached=deferred();await button('Export Excel').click();await exportReached.promise;await button('Resource library').click();await page.waitForURL(url=>url.pathname==='/training');await page.goBack();await ready();assert.equal(await exportButton().isDisabled(),true);
 let lateDownload=false;const mark=()=>{lateDownload=true;};page.on('download',mark);await button('Resource library').click();await page.waitForURL(url=>url.pathname==='/training');await page.evaluate(async()=>{const{queryClient}=await import('/src/api/queryClient.js');queryClient.clear();});await page.goBack();await ready();const response=page.waitForResponse(res=>res.url().includes('/training/reports/export.xlsx'));exportMode='success';exportGate.resolve();await response;await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));page.off('download',mark);assert.equal(lateDownload,false);assert.equal(await exportButton().isDisabled(),false);
 exportMode='error';await button('Export Excel').click();await button('Retry export').waitFor();exportMode='success';const retryDownload=page.waitForEvent('download');await button('Retry export').click();await retryDownload;await button('Retry export').waitFor({state:'hidden'});
 exportMode='hold';exportGate=deferred();exportReached=deferred();await button('Export Excel').click();await exportReached.promise;await button('Resource library').click();await page.waitForURL(url=>url.pathname==='/training');await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.waitForURL(url=>url.pathname==='/login');lateDownload=false;page.on('download',mark);const loggedOutResponse=page.waitForResponse(res=>res.url().includes('/training/reports/export.xlsx'));exportMode='success';exportGate.resolve();await loggedOutResponse;await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));page.off('download',mark);assert.equal(lateDownload,false);assert.equal(await page.evaluate(async()=>{const{queryClient}=await import('/src/api/queryClient.js');return queryClient.getQueryCache().findAll({queryKey:['training','report-export']}).length;}),0);
 evidence.checks.push('actual logout suppresses late download and clears export owner','malformed and wrong-scope fail explicitly','lookup failure/retry keeps saved historical filters','date validation first focus/no request','late read cannot change applied scope','full51 workbook from immutable applied filters','duplicate export blocked','pending export remount','cache clear suppresses late download','export failure and retry');
 assert.deepEqual(evidence.pageErrors,[]);assert.deepEqual(evidence.writes,[]);
}catch(error){evidence.failure=error.message;if(page){evidence.failureBody=await page.locator('body').innerText().catch(()=>'');await page.screenshot({path:path.join(output,'training-reports-failure.png'),timeout:45000}).catch(()=>{});}throw error;}
finally{readGate?.resolve();exportGate?.resolve();await browser.close();await fs.writeFile(path.join(output,'training-reports-browser.json'),JSON.stringify(evidence,null,2));}
console.log(JSON.stringify({widths:evidence.widths,checks:evidence.checks,pageErrors:evidence.pageErrors,writes:evidence.writes}));