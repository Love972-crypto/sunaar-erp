import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {clearStaleFailure, evidenceDir} from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import {answerLiveEvents} from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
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
 const total = mode === 'empty' ? 0 : 17;
 const rows = Array.from({ length: total }, (_, i) => ({ sessionId: i + 101, accountType: 'employee', accountId: i + 501, userName: `${args.q || 'All'} synthetic reader ${i + 1}`, employeeCode: `FX${i+1}`, role: args.role || 'user', branchIds: [7,999], branches: [{id:7,code:'QA',name:'Synthetic showroom'}], resourceId: i + 1, resourceTitle: `Synthetic resource ${i + 1} with a long operational report title`, topic:'Product knowledge', resourceType: args.type || 'video', startedAt:'2026-09-14T10:00:00+05:30', endedAt: i === 0 ? null : '2026-09-14T10:05:00+05:30', elapsedSeconds: i === 0 ? 0 : i === 1 ? null : 300, activeSeconds: i * 10, lastPositionSeconds: 0, status: i === 0 ? 'open' : 'ended', endReason: null }));
 const page = Math.min(Number(args.page || 1), Math.max(1,Math.ceil(total/15)));
 return {data:{summary:{filters,kpis:{uniqueViewers:total,sessions:total,resourcesViewed:total,totalActiveSeconds:rows.reduce((sum,row)=>sum+row.activeSeconds,0)},
  byResource:rows.map(row=>({resourceId:row.resourceId,title:row.resourceTitle,topic:row.topic,resourceType:row.resourceType,sessions:1,uniqueViewers:1,totalActiveSeconds:row.activeSeconds,averageActiveSeconds:row.activeSeconds})),
  byUser:rows.map(row=>({accountType:row.accountType,accountId:row.accountId,userName:row.userName,employeeCode:row.employeeCode,role:row.role,branchIds:row.branchIds,branches:row.branches,sessions:1,resourcesViewed:1,totalActiveSeconds:row.activeSeconds}))},
  sessions:{data:rows.slice((page-1)*15,page*15),pagination:{page,perPage:15,total,pages:Math.max(1,Math.ceil(total/15))}}}};
};
await assertFixtureServer(base);
const browser=await chromium.launch({channel:'chrome',headless:true});let page;
try {
 const context=await browser.newContext({reducedMotion:'reduce',acceptDownloads:true});
 await context.addInitScript(actor=>{localStorage.setItem('sunaar.token','synthetic-training-report');localStorage.setItem('sunaar.user',JSON.stringify(actor));},actor);
 await context.route('**/*',async route=>{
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
   const current=Number(url.searchParams.get('page')||1);const rows=Array.from({length:resourceMode==='empty'?0:17},(_,i)=>({id:i+1,title:`Synthetic resource ${i+1}`,resourceType:'video',status:'published',topic:'General',description:'Synthetic training description',fileName:'synthetic.mp4',mimeType:'video/mp4',revision:`${i+1}:20260914093000.000000`}));
   return route.fulfill({json:{data:rows.slice((current-1)*15,current*15),pagination:{page:current,perPage:15,total:rows.length,pages:Math.max(1,Math.ceil(rows.length/15))}}});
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
   const workbook=XLSX.utils.book_new();XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet([args]),'Applied Filters');XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet(Array.from({length:17},(_,i)=>({session:i+1}))), 'Sessions');
   return route.fulfill({body:XLSX.write(workbook,{type:'buffer',bookType:'xlsx'}),contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',headers:{'content-disposition':'attachment; filename="synthetic-training-report.xlsx"'}});
  }
  return route.fulfill({status:503,json:{message:'Synthetic unrelated source unavailable'}});
 });
 page=await context.newPage();page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(60000);page.on('pageerror',error=>evidence.pageErrors.push(error.message));
 const button=name=>page.getByRole('button',{name,exact:true}).filter({visible:true});
 const search=()=>page.getByRole('textbox',{name:'User search',exact:true}).filter({visible:true});
 const choose=async(label,value)=>{await page.getByRole('combobox',{name:label,exact:true}).filter({visible:true}).click();await page.getByRole('option',{name:value,exact:true}).click();};
 const openFilters=async()=>{await page.evaluate(()=>scrollTo(0,0));const trigger=page.getByRole('button',{name:/^Report filters/}).filter({visible:true});if(await trigger.count())await trigger.click();};
 const closeFilters=async()=>{const dialog=page.getByRole('dialog',{name:'Report filters',exact:true});if(await dialog.isVisible())await dialog.getByRole('button',{name:'Close',exact:true}).click();};
 const ready=async()=>{await page.locator('#training-session-details').getByText('Records: 17',{exact:false}).waitFor();await page.locator('.training-report-table[aria-busy="true"]').first().waitFor({state:'hidden'});};
 const start=`${base}/training/reports?from=2026-09-01&to=2026-09-14&q=Applied&type=video&view=retained`;
 const frame=()=>page.locator('.training-report-table').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height));
 for(const width of(finalOnly?[]:[360,390,430,768,1024,1280,1440,1920])){
  console.log(`Reports ${width}`);mode='success';await page.setViewportSize({width,height:900});await page.goto(start);await ready();
  for(const id of['training-resource-summary','training-user-summary','training-session-details'])assert.equal(await page.locator(`#${id}`).getByText('Records: 17',{exact:false}).count(),1);
  const beforeLocal=evidence.requests.length;await page.locator('#training-resource-summary').getByRole('button',{name:'Next page',exact:true}).click();await page.locator('#training-resource-summary').getByText('Page 2 of 2',{exact:true}).waitFor();assert.equal(evidence.requests.length,beforeLocal);
  await page.locator('#training-user-summary').getByRole('button',{name:'Next page',exact:true}).click();await page.locator('#training-user-summary').getByText('Page 2 of 2',{exact:true}).waitFor();assert.equal(evidence.requests.length,beforeLocal);
  await page.locator('#training-session-details').getByRole('button',{name:'Next page',exact:true}).click();await page.waitForURL(url=>url.searchParams.get('page')==='2');await ready();assert.equal(evidence.requests.at(-1).page,'2');assert.equal(evidence.requests.at(-1).perPage,'15');
  await openFilters();const before=evidence.requests.length;await search().fill('Draft');await choose('Type','PDF');assert.equal(evidence.requests.length,before);assert.equal(new URL(page.url()).searchParams.get('q'),'Applied');
  await button('Clear search').click();await page.waitForURL(url=>!url.searchParams.has('q'));await page.getByRole('combobox',{name:'Type',exact:true}).filter({visible:true}).getByText('PDF',{exact:true}).waitFor();assert.equal(new URL(page.url()).searchParams.get('type'),'video');
  await page.goBack();await page.waitForURL(url=>url.searchParams.get('q')==='Applied');await page.getByRole('combobox',{name:'Type',exact:true}).filter({visible:true}).getByText('Video',{exact:true}).waitFor();assert.equal(await search().inputValue(),'Applied');
  await choose('Type','PDF');await search().fill('Current');await button('Apply filters').click();await page.waitForURL(url=>url.searchParams.get('q')==='Current'&&url.searchParams.get('type')==='pdf');await ready();assert.equal(new URL(page.url()).searchParams.get('page'),null);assert.equal(new URL(page.url()).searchParams.get('view'),'retained');
  await page.evaluate(async()=>{await document.fonts.ready;scrollTo(0,0);});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`overflow ${width}`);
  if(width<=430){const controls=await page.locator('.training-reports-page > .app-page-header .app-button, .training-reports-page .app-filter-bar__mobile .app-button').filter({visible:true}).evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height));assert.ok(controls.every(height=>height>=44),`touch ${width}`);}
  if([360,1440].includes(width))await page.screenshot({path:path.join(output,`training-reports-${width}.png`),timeout:45000});
  // Hold, failure and successful empty render inside identical frames at every width.
  mode='hold';readGate=deferred();readReached=deferred();await page.goto(`${base}/training/reports?from=2026-09-01&to=2026-09-14&q=states-${width}`);await readReached.promise;await page.locator('.training-report-table.is-loading').first().waitFor();const loadingFrames=await frame();const kpiHeight=await page.locator('.training-report-kpis').evaluate(node=>node.getBoundingClientRect().height);
  mode='success';readGate.resolve();await ready();mode='error';await button('Refresh').click();await page.getByText('The report could not refresh. The last successful snapshot for these applied filters remains visible.',{exact:true}).waitFor();assert.equal(await page.locator('#training-session-details').getByText('Records: 17',{exact:false}).count(),1);
  await page.goto(`${base}/training/reports?from=2026-09-01&to=2026-09-14&q=error-${width}`);await page.locator('.training-report-table').first().getByRole('heading',{name:'Could not load records',exact:true}).waitFor();const errorFrames=await frame();const errorKpi=await page.locator('.training-report-kpis').evaluate(node=>node.getBoundingClientRect().height);
  mode='empty';await button('Refresh').click();await page.getByText('No resource activity found',{exact:true}).waitFor();const emptyFrames=await frame();const emptyKpi=await page.locator('.training-report-kpis').evaluate(node=>node.getBoundingClientRect().height);
  assert.deepEqual(errorFrames,loadingFrames,`error frames ${width}`);assert.deepEqual(emptyFrames,loadingFrames,`empty frames ${width}`);assert.equal(errorKpi,kpiHeight,`error KPI ${width}`);assert.equal(emptyKpi,kpiHeight,`empty KPI ${width}`);
  evidence.widths.push(width);evidence.checks.push({width,localSummaryPaging:true,serverSessionPaging:true,applyClearBack:true,frames:loadingFrames,kpiHeight});
 }
 // Recovery checks verify the pre-existing Library and Management styles too.
 for(const width of[360,1440])for(const route of['/training','/training/manage']){
  console.log(`Recovered CSS ${route} ${width}`);await page.setViewportSize({width,height:900});resourceMode='hold';readGate=deferred();readReached=deferred();
  await page.goto(`${base}${route}?q=css-recovery-${width}`);await readReached.promise;
  const region=page.locator(route==='/training'?'.training-library-stage':'.training-manage-table');
  await region.locator(route==='/training'?'.training-card-skeleton-grid':'.app-data-table__mobile-skeleton, .table-skeleton, .sk-row').first().waitFor();
  const loading=await region.evaluate(node=>node.getBoundingClientRect().height);resourceMode='error';readGate.resolve();await region.getByRole('button',{name:'Try again',exact:true}).waitFor();
  const failed=await region.evaluate(node=>node.getBoundingClientRect().height);resourceMode='empty';await region.getByRole('button',{name:'Try again',exact:true}).click();await region.getByText(route==='/training'?'No matching resources':'No matching resources',{exact:true}).waitFor();
  const empty=await region.evaluate(node=>node.getBoundingClientRect().height);assert.equal(failed,loading);assert.equal(empty,loading);
  /* Pinned frame heights. /training/manage at 1440 moved 207 -> 215 when the owner-approved
     AppDataTable type scale landed (responsive-system.css --fs-table-header-compact
     0.608rem -> 0.6875rem = 11px, OQ-18 / U044 / D-tokens-17): the manage skeleton's thead
     carries the real column header strings, so the taller header row grows the region by 8px.
     The phone value is unchanged because /training/manage at 360 renders the mobile skeleton,
     which has no header row. The three states must still agree exactly, which is asserted above. */
  const expected=route==='/training'?(width===360?352:384):(width===360?231.640625:215);assert.equal(loading,expected,`Earlier verified ${route} frame ${width}`);
  resourceMode='success';await button('Refresh').click();await region.locator(route==='/training'?'.training-resource-card':'.mobile-data-card, tbody tr').first().waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(output,`training-css-recovery-${route==='/training'?'library':'manage'}-${width}.png`),timeout:45000});
  evidence.checks.push({recoveredExistingCss:route,width,loading,failed,empty,previousVerifiedFrameMatches:true});
 }
 console.log('Reports recovery and export lifecycle');await page.setViewportSize({width:1440,height:900});
 for(const invalid of['malformed','wrong-scope']){mode=invalid;await page.goto(`${base}/training/reports?from=2026-09-01&to=2026-09-14&q=${invalid}`);await page.locator('.training-report-table').first().getByText('The report snapshot is incomplete or inconsistent. Refresh and try again.',{exact:true}).waitFor();assert.equal(await page.getByText('No resource activity found',{exact:true}).count(),0);}
 mode='success';branchMode='error';resourceMode='error';await page.goto(`${start}&branchId=999&resourceId=999&role=historic_role`);await ready();await button('Retry showroom list').waitFor();await button('Retry resource list').waitFor();assert.equal(new URL(page.url()).searchParams.get('branchId'),'999');branchMode='success';resourceMode='success';await button('Retry showroom list').click();await button('Retry resource list').click();await page.getByRole('combobox',{name:'Showroom',exact:true}).getByText('Showroom 999 · outside active roster',{exact:true}).waitFor();await page.getByRole('combobox',{name:'Role',exact:true}).getByText('historic role · saved role',{exact:true}).waitFor();
 const beforeInvalid=evidence.requests.length;await page.locator('.training-report-field-from input').filter({visible:true}).fill('2026-09-20');await button('Apply filters').click();await page.waitForFunction(()=>document.activeElement.closest('.training-report-field-from') !== null);assert.equal(evidence.requests.length,beforeInvalid);await page.locator('.training-report-field-from input').filter({visible:true}).fill('2026-09-01');await button('Apply filters').click();await ready();
 // Older read must never replace a newer applied filter, even if its transport completes late.
 mode='hold';readGate=deferred();readReached=deferred();await search().fill('Held');await button('Apply filters').click();await readReached.promise;const heldRead=readGate;mode='success';await search().fill('Latest');await button('Apply filters').click();await ready();heldRead.resolve();await page.locator('#training-user-summary').getByText('Latest synthetic reader 1',{exact:true}).waitFor();assert.equal(new URL(page.url()).searchParams.get('q'),'Latest');
 // Complete workbook, duplicate guard, immutable applied params while draft/report changes.
 exportMode='hold';exportGate=deferred();exportReached=deferred();const beforeExport=evidence.exports.length;await button('Export Excel').evaluate(node=>{node.click();node.click();});await exportReached.promise;assert.equal(evidence.exports.length,beforeExport+1);assert.equal(evidence.exports.at(-1).q,'Latest');assert.equal('page' in evidence.exports.at(-1),false);
 await search().fill('After export');await button('Apply filters').click();await ready();const downloaded=page.waitForEvent('download');exportMode='success';exportGate.resolve();const file=await downloaded;const book=XLSX.read(await fs.readFile(await file.path()),{type:'buffer'});assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Sessions).length,17);assert.equal(XLSX.utils.sheet_to_json(book.Sheets['Applied Filters'])[0].q,'Latest');
 // Same actor remount retains pending owner; cache clearing blocks the old result.
 exportMode='hold';exportGate=deferred();exportReached=deferred();await button('Export Excel').click();await exportReached.promise;await button('Resource library').click();await page.waitForURL(url=>url.pathname==='/training');await page.goBack();await ready();assert.equal(await button('Export Excel').isDisabled(),true);
 let lateDownload=false;const mark=()=>{lateDownload=true;};page.on('download',mark);await button('Resource library').click();await page.waitForURL(url=>url.pathname==='/training');await page.evaluate(async()=>{const{queryClient}=await import('/src/api/queryClient.js');queryClient.clear();});await page.goBack();await ready();const response=page.waitForResponse(res=>res.url().includes('/training/reports/export.xlsx'));exportMode='success';exportGate.resolve();await response;await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));page.off('download',mark);assert.equal(lateDownload,false);assert.equal(await button('Export Excel').isDisabled(),false);
 exportMode='error';await button('Export Excel').click();await button('Retry export').waitFor();exportMode='success';const retryDownload=page.waitForEvent('download');await button('Retry export').click();await retryDownload;await button('Retry export').waitFor({state:'hidden'});
 exportMode='hold';exportGate=deferred();exportReached=deferred();await button('Export Excel').click();await exportReached.promise;await button('Resource library').click();await page.waitForURL(url=>url.pathname==='/training');await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.waitForURL(url=>url.pathname==='/login');lateDownload=false;page.on('download',mark);const loggedOutResponse=page.waitForResponse(res=>res.url().includes('/training/reports/export.xlsx'));exportMode='success';exportGate.resolve();await loggedOutResponse;await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));page.off('download',mark);assert.equal(lateDownload,false);assert.equal(await page.evaluate(async()=>{const{queryClient}=await import('/src/api/queryClient.js');return queryClient.getQueryCache().findAll({queryKey:['training','report-export']}).length;}),0);
 evidence.checks.push('actual logout suppresses late download and clears export owner','malformed and wrong-scope fail explicitly','lookup failure/retry keeps saved historical filters','date validation first focus/no request','late read cannot change applied scope','full17 workbook from immutable applied filters','duplicate export blocked','pending export remount','cache clear suppresses late download','export failure and retry');
 assert.deepEqual(evidence.pageErrors,[]);assert.deepEqual(evidence.writes,[]);
}catch(error){evidence.failure=error.message;if(page){evidence.failureBody=await page.locator('body').innerText().catch(()=>'');await page.screenshot({path:path.join(output,'training-reports-failure.png'),timeout:45000}).catch(()=>{});}throw error;}
finally{readGate?.resolve();exportGate?.resolve();await browser.close();await fs.writeFile(path.join(output,'training-reports-browser.json'),JSON.stringify(evidence,null,2));}
console.log(JSON.stringify({widths:evidence.widths,checks:evidence.checks,pageErrors:evidence.pageErrors,writes:evidence.writes}));