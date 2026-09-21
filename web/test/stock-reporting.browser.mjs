import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {answerLiveEvents} from './helpers/liveEvents.mjs';
import {clearStaleFailure, evidenceDir} from './helpers/evidenceDir.mjs';
import {assertFixtureServer} from './helpers/qaGuard.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES||'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules','playwright'));
const base=process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174',output=evidenceDir();
const requiredWidths=[360,390,430,768,1024,1280,1440,1920];
const alignmentOnly=process.env.SUNAAR_STOCK_ALIGNMENT_ONLY==='1';
const evidenceName=alignmentOnly?'stock-filter-alignment-browser.json':'stock-reporting-browser.json';
clearStaleFailure(output,alignmentOnly?'stock-filter-alignment-failure.png':'stock-reporting-failure.png');
let widths=process.env.SUNAAR_STOCK_FOLLOWUP_ONLY ? [] : requiredWidths;
let report={fixtureOnly:true,viewports:[],checks:[],canonicalDashboard:[],canonicalCategory:[],errors:[],navigationRecoveries:[]};
if(process.env.SUNAAR_STOCK_RESUME){
 const prior=JSON.parse(await fs.readFile(path.join(output,'stock-reporting-browser.json'),'utf8'));
 assert.ok(prior.errors.length>0&&prior.errors.every(message=>/page\.goto: Timeout/.test(message)),'Resume is only for a documented browser navigation timeout, never failed assertions.');
 report={...prior,canonicalDashboard:prior.canonicalDashboard.filter(row=>prior.viewports.includes(row.width)),canonicalCategory:prior.canonicalCategory.filter(row=>prior.viewports.includes(row.width)),
  errors:[],navigationRecoveries:[...(prior.navigationRecoveries||[]),{completedWidths:prior.viewports,errors:prior.errors}]};
 widths=requiredWidths.filter(width=>!prior.viewports.includes(width));
}
const user={id:999960,account_type:'admin',role:'super_admin',branch_ids:[1,2,3],full_name:'Stock Read QA'};
const age=Object.fromEntries(['normal','monitor','push','clearance','dead'].map(key=>[key,{pieces:key==='dead'?1:0,weight:key==='dead'?'1.234567':'0',value:null,pct:key==='dead'?50:0}]));
const metric={pieces:2,weight:'2.345678',value:'9007199254740993.27',pct:100,deadWeight:'1.234567',deadValue:null,deadPieces:1,deadPct:50,avgAge:200,avgAgeHo:220,avgTransit:20,freshPct:0,agingPct:50,freshValue:0,agingValue:null};
const rows=Array.from({length:16},(_,i)=>({branchId:i+1,code:`QA${String(i+1).padStart(2,'0')}`,name:i===1?'Missing showroom':i===2?'Registered showroom':`Fixture showroom ${i+1}`,...metric,
    ...(i===1||i===2?{pieces:null,weight:null,value:null,pct:null,deadPct:null,avgAge:null,avgAgeHo:null,freshPct:null,agingPct:null}:{}),
    state:i===1?'missing':i===2?'not_trading':'unverified',coverage:i!==1&&i!==2,gold:{weight:'2.345678',dead:'1.234567',pct:50},diamond:{weight:0,dead:0,pct:0},pjws:{weight:0,dead:0,pct:0},other:{weight:null,dead:null,pct:null}}));
const coverage={totalBranches:16,expectedBranches:15,coveredBranches:14,completeBranches:0,complete:false};
let fail=false,exactTotals=false,unknownWeight=false,stateMode='',releaseReads,heldReads;const reads=[];
/* U245: the overview lists and the drill-down download the server XLSX exports. The stubs record each
   export request (path and query) and answer with a fixed workbook body under the server's filename. */
const XLSX_TYPE='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',XLSX_BODY=Buffer.from('PK\u0003\u0004 isolated stock workbook fixture');
const TOO_LARGE='The export is limited to 1,00,000 rows. Narrow the search and export again.';
const exportRequests=[];let exportMode='';
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});let page;
try{
 const context=await browser.newContext({acceptDownloads:true,reducedMotion:'reduce'});
 await context.addInitScript(user=>{localStorage.setItem('sunaar.token','isolated-stock-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(!url.pathname.startsWith('/api/'))return url.origin===new URL(base).origin?route.continue():route.abort();
  /* The shell's stream-ticket POST (and its stream) is the only non-GET allowed; every other write still fails here. */
  const live=answerLiveEvents(route);if(live)return live;
  assert.equal(req.method(),'GET','Stock read fixture must not write.');
  if(url.pathname==='/api/auth/me')return route.fulfill({json:{user}});
  if(!url.pathname.startsWith('/api/stock/'))return route.fulfill({json:{data:[],rows:[],resources:[],pagination:{page:1,pages:1,total:0,perPage:15}}});
  if(url.pathname.endsWith('/export.xlsx')){
   exportRequests.push({path:url.pathname,query:Object.fromEntries(url.searchParams)});
   if(exportMode==='too-large')return route.fulfill({status:422,contentType:'application/json',body:JSON.stringify({code:'EXPORT_TOO_LARGE',message:TOO_LARGE})});
   const day=url.searchParams.get('date'),name=url.pathname.includes('/overview/branches/')?`stock-showrooms-overview-${day}.xlsx`
    :url.pathname.includes('/overview/vendors/')?`stock-vendors-overview-${day}.xlsx`:`stock-tags-${url.pathname.split('/')[4]}-${day}.xlsx`;
   return route.fulfill({status:200,headers:{'content-type':XLSX_TYPE,'content-disposition':`attachment; filename="${name}"`},body:XLSX_BODY});
  }
  reads.push(url.pathname+url.search);
  if(stateMode==='hold-empty')await heldReads;
  if(fail||stateMode==='error')return route.fulfill({status:503,json:{message:'Fixture source unavailable'}});
  const date=url.searchParams.get('date'),p=Number(url.searchParams.get('page')||1),q=(url.searchParams.get('q')||'').toLowerCase();
  const envelope={date,sourceVersion:'v1',coverage,page:p,perPage:15,pages:1,total:1};
  if(stateMode==='empty'&&url.pathname!=='/api/stock/summary')return route.fulfill({json:{...envelope,totals:{},categories:[],rows:[],total:0,pages:0}});
  if(url.pathname==='/api/stock/summary')return route.fulfill({json:{...envelope,overall:{branch_count:16,total_count:28},buckets:{},byBranch:[],lastRun:null,recentDays:[]}});
  if(url.pathname==='/api/stock/overview-insights')return route.fulfill({json:{...envelope,totals:{...metric,value:null,branches:16,vendors:1,categories:4,unknownAgePieces:1},age,alerts:[],categories:['gold-plain','diamond','pjws','other'].map((key,i)=>({key,label:['Gold Plain','Diamond','PJWS','Other Stock'][i],unit:i===1?'ct':'g',...metric,value:null,buckets:age}))}});
  if(url.pathname.includes('/insights/')){
   const exactAge=Object.fromEntries(Object.entries(age).map(([key,value])=>[key,{...value,value:key==='normal'?'9007199254740993.27':key==='dead'?'0.73':'0.00'}]));
   return route.fulfill({json:{...envelope,category:'gold-plain',unit:'g',totals:{...metric,weight:unknownWeight?null:metric.weight,value:exactTotals?'9007199254740994.00':null,branches:16,vendors:1,unknownAgePieces:1},age:exactTotals?exactAge:age,alerts:[],branches:rows}});
  }
  if(url.pathname.includes('/branches')||url.pathname.includes('/showrooms/')){const found=rows.filter(r=>`${r.code} ${r.name}`.toLowerCase().includes(q));return route.fulfill({json:{...envelope,total:found.length,pages:Math.max(1,Math.ceil(found.length/15)),rows:found.slice((p-1)*15,p*15)}});}
  if(url.pathname.includes('/norm-'))return route.fulfill({json:{...envelope,total:0,rows:[]}});
  if(url.pathname.includes('/by-category/')&&url.searchParams.has('product'))return route.fulfill({json:{date,category:url.pathname.split('/')[4],columns:['NW','Stock_Value'],
   rows:[{id:'101',snapshot_date:date,_branch_id:1,_tag_id:'G1',_branch_code:'QA01',_branch_code_now:'QA01',_branch_name_now:'Fixture showroom 1',NW:'1.234567',Stock_Value:'11.19'}],
   total:1,branches:1,sourceVersion:'v1',coverage:{...coverage,branches:[{branchId:1,state:'complete'}]},pagination:{page:p,perPage:15,total:1,pages:1},
   metrics:{pieces:1,netWeight:'1.234567',carat:'0',stockValue:'11.19'}}});
  if(url.pathname.includes('/by-category/'))return route.fulfill({json:{...envelope,columns:['Stock_Value','NW'],rows:[
   {_tag_id:'G1',_branch_id:1,_branch_code:'QA01',Stock_Value:'9007199254740993.27',NW:'1.234567'},
   {_tag_id:'G1',_branch_id:2,_branch_code:'QA02',Stock_Value:'11.19',NW:'9.654321'},
  ],total:2,pagination:{page:1,perPage:15,total:2,pages:1}}});
  if(url.pathname.includes('/dead-stock/'))return route.fulfill({json:{...envelope,total:2,rows:[1,2].map(branch=>({...metric,tagId:'G1',branch:'QA0'+branch,vendor:'Fixture maker',product:'Fixture ring',ageDays:365,ageHoDays:400}))}});
  return route.fulfill({json:{...envelope,rows:[{...metric,name:'Fixture maker',product:'Fixture ring',karat:'22',tagId:'G1',branch:'QA01',vendor:'Fixture maker',ageDays:365,ageHoDays:400}],grandTotal:'2.345678',grandValue:'9007199254740993.27'}});
 });
 const freshPage=async viewport=>{
  if(page)await page.close();
  page=await context.newPage();page.setDefaultTimeout(45000);
  if(viewport)await page.setViewportSize(viewport);
  page.on('pageerror',error=>report.errors.push(error.message));
  page.on('console',message=>{if(message.type()==='error'&&/same key|unique.*key/i.test(message.text()))report.errors.push(message.text());});
 };
 const navigate=async route=>{
  try{await page.goto(base+route,{waitUntil:'domcontentloaded'});}
  catch(error){
   if(!/page\.goto: Timeout/.test(error.message))throw error;
   report.navigationRecoveries.push({route,viewport:page.viewportSize(),error:error.message});
   await freshPage(page.viewportSize());
   await page.goto(base+route,{waitUntil:'domcontentloaded'});
  }
 };
 await freshPage();
 for(const width of widths){
  await freshPage();
  await page.setViewportSize({width,height:1000});
  for(const route of ['/stock/dashboard','/stock/gold-plain']){
   const readStart=reads.length;
   await navigate(route);
   await page.getByText(/0 of 15 trading showrooms have complete source coverage/).waitFor();
   const showroom=page.locator(route.endsWith('dashboard')?'#stx-showrooms':'#stx-showrooms');
   await page.locator('[title="Missing showroom"]').waitFor();
   await page.getByText('Not yet trading',{exact:true}).waitFor();
   assert.ok(await page.getByText('No data',{exact:true}).count()>0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${route} overflow at ${width}`);
   if(alignmentOnly){
    if(width>=768){
     const filterRows=await page.locator('.app-filter-bar__desktop').evaluateAll(nodes=>nodes.map(node=>[...node.querySelectorAll('.app-searchbar > input,.ss-trigger,.app-filter-bar__actions > .app-button')].map(item=>{const box=item.getBoundingClientRect();return{y:box.y,height:box.height,left:box.left,right:box.right};})));
     for(const controls of filterRows){assert.ok(controls.length>=2);assert.ok(controls.every(item=>item.height===44&&Math.abs(item.y-controls[0].y)<=1&&item.left>=0&&item.right<=width),'Stock filter row '+route+' at '+width+JSON.stringify(controls));}
     report.checks.push({route,width,filterRows});
    }else{
     const trigger=page.locator('.app-filter-bar__mobile > .app-button').first();await trigger.click();
     const dialog=page.getByRole('dialog');await dialog.waitFor();
     const boxes=await dialog.locator('.app-searchbar > input,.ss-trigger').evaluateAll(nodes=>nodes.map(node=>{const box=node.getBoundingClientRect();return{height:box.height,left:box.left,right:box.right};}));
     assert.ok(boxes.every(box=>box.height===44&&box.left>=0&&box.right<=width));await dialog.getByRole('button',{name:'Close',exact:true}).click();
     report.checks.push({route,width,drawer:true});
    }
    if(width===1440)await page.locator('.app-filter-bar').first().screenshot({path:path.join(output,route.endsWith('dashboard')?'stock-filter-row-1440.png':'stock-category-filter-row-1440.png')});
    continue;
   }
   if(route.endsWith('dashboard')){
    assert.equal(await page.locator('.stock-dashboard-page .app-data-table').count(),3);
    assert.equal(await page.locator('.stock-dashboard-page div[role="table"]').count(),0);
    assert.equal(await showroom.locator('.app-pagination.is-attached').count(),1);
    const cards=showroom.locator('.mobile-data-card');
    if(width<768){
     assert.equal(await cards.count(),15);assert.equal(await showroom.locator('table').count(),0);
     for(const label of ['Stock value','Pieces','Showroom age','HO age','Dead by category'])await cards.first().getByText(label,{exact:true}).waitFor();
    }else{assert.equal(await cards.count(),0);assert.equal(await showroom.locator('tbody tr').count(),15);}
    const showSection=page.locator('section[aria-label="Showroom Stock"]');
    const pager=showSection.getByRole('navigation',{name:'Showroom stock pagination'});
    await pager.getByRole('button',{name:'Next page',exact:true}).click();await page.locator('[title="Fixture showroom 16"]').waitFor();
    await pager.getByRole('button',{name:'First page',exact:true}).click();await page.locator('[title="Missing showroom"]').waitFor();
    const filterTrigger=showSection.getByRole('button',{name:'Showroom filters',exact:true});
    let filterScope=showSection;
    if(await filterTrigger.isVisible()){await filterTrigger.click();filterScope=page.getByRole('dialog',{name:'Showroom filters'});}
    const search=filterScope.getByRole('textbox',{name:'Search showroom',exact:true});
    await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('q=Missing')),search.fill('Missing')]);
    await filterScope.getByRole('combobox',{name:'Sort',exact:true}).click();
    await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('sortBy=age_ho')),page.getByRole('option',{name:'HO age',exact:true}).click()]);
    await filterScope.getByRole('button',{name:'Reset filters',exact:true}).click();
    if(await page.getByRole('dialog',{name:'Showroom filters'}).count()){
     await search.press('Escape');await page.getByRole('dialog',{name:'Showroom filters'}).waitFor({state:'hidden'});
     assert.equal(await filterTrigger.evaluate(el=>document.activeElement===el),true,'Filter trigger regains focus.');
    }
    await page.locator('[title="Missing showroom"]').waitFor();
   }
   if(route.endsWith('gold-plain')){
    assert.equal(await page.locator('.stock-category-canonical div[role="table"]').count(),0);
    for(const id of ['stx-age','stx-karat','stx-products','stx-vendors','stx-showrooms','stx-dead'])assert.equal(await page.locator('#'+id+' > .app-data-table').count(),1);
    const total=page.locator(width<768?'#stx-age .mobile-data-card':'#stx-age tbody tr').last();
    assert.ok((await total.innerText()).includes('No data'));assert.ok(!(await total.innerText()).includes('100%'),'The observed age buckets cannot advertise a constant 100% weight share.');
    assert.ok((await total.innerText()).includes('52.6%'),'Category total share retains the existing weight basis even when value is unknown.');
    if(width>=1280)assert.equal(await page.locator('#stx-age .app-data-table__desktop').evaluate(el=>el.scrollWidth<=el.clientWidth),true,'Short age analysis fits its desktop card.');
    const showSection=page.locator('section[aria-label="Showroom Scorecard"]');
    const pager=showSection.getByRole('navigation',{name:'Showroom scorecard pagination'});
    await pager.getByRole('button',{name:'Next page',exact:true}).click();await page.locator('[title="Fixture showroom 16"]').waitFor();
    await pager.getByRole('button',{name:'First page',exact:true}).click();await page.locator('[title="Missing showroom"]').waitFor();
    if(width<768){
     const card=page.locator('#stx-showrooms .mobile-data-card').first();
     for(const label of ['Stock value','Pieces','Weight','Dead stock','Showroom age','HO age','Health'])await card.getByText(label,{exact:true}).waitFor();
     await showSection.getByRole('button',{name:'Showroom filters',exact:true}).click();
     const drawer=page.getByRole('dialog',{name:'Showroom filters'});
     await drawer.getByRole('textbox',{name:'Search showrooms',exact:true}).fill('missing');
     await drawer.getByRole('button',{name:'Apply filters',exact:true}).click();await drawer.waitFor({state:'hidden'});
     await page.waitForFunction(()=>document.querySelector('#stx-showrooms .app-pagination__summary')?.textContent.includes('Records: 1'));
    }
    assert.ok(!reads.slice(readStart).some(read=>read.includes('/by-category/')),'Raw tag reads stay lazy.');
    await page.getByRole('button',{name:'Show tags',exact:true}).click();
    const tags=page.locator('#stx-tags');await tags.getByText('G1',{exact:true}).nth(1).waitFor();
    await tags.getByRole('button',{name:'Show source fields',exact:true}).first().click();
    const details=tags.getByRole('region',{name:'source fields details'});await details.getByText('Stock_Value',{exact:true}).waitFor();
    assert.ok((await details.locator('[title]').allTextContents()).some(value=>value.includes('₹')));
    await tags.getByRole('button',{name:'Show source fields',exact:true}).click();
    assert.equal(await details.count(),2,'Identical tags in two showrooms expand independently.');
    assert.equal(new Set(await details.evaluateAll(els=>els.map(el=>el.id))).size,2,'Expanded source panels have distinct IDs.');
    await tags.getByRole('button',{name:'Hide source fields',exact:true}).first().click();
    assert.equal(await details.count(),1);await details.getByText('9.654321',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Hide tags',exact:true}).click();
    report.canonicalCategory.push({width,mobileMetrics:true,pagination:true,lazyTagDisclosure:true,sourceFieldExpansion:true,unknownShare:true});
   }
   const dateInput=page.locator('input[type="date"][aria-label="Snapshot date"]');
   await Promise.all([page.waitForResponse(response=>response.url().includes('/stock/')&&response.url().includes('date=2026-09-12')),dateInput.fill('2026-09-12')]);
   assert.equal(await dateInput.inputValue(),'2026-09-12');
  }
  if(alignmentOnly){report.viewports.push(width);process.stdout.write(`Stock filter ${width} passed\n`);continue;}
  // Initial loading, empty and error keep the same three canonical frames.
  stateMode='hold-empty';heldReads=new Promise(resolve=>{releaseReads=resolve;});
  await navigate('/stock/dashboard');
  await page.locator('.stock-dashboard-page .app-data-table.is-loading').nth(2).waitFor();
  const frames=()=>page.locator('.stock-dashboard-page .app-data-table').evaluateAll(els=>els.map(el=>({height:el.getBoundingClientRect().height,footer:el.querySelector('.app-pagination')?.getBoundingClientRect().bottom-el.getBoundingClientRect().bottom||0})));
  const loadingFrames=await frames();stateMode='empty';releaseReads();
  await page.getByText('No category observations',{exact:true}).waitFor();await page.getByText('No showrooms match',{exact:true}).waitFor();await page.getByText('No vendor observations',{exact:true}).waitFor();
  const emptyFrames=await frames();stateMode='error';await navigate('/stock/dashboard');
  await page.locator('.stock-dashboard-page .app-data-table').nth(2).getByText('Could not load records',{exact:true}).waitFor();
  const errorFrames=await frames();
  loadingFrames.forEach((frame,i)=>{assert.ok(Math.abs(frame.height-emptyFrames[i].height)<2,`Loading/empty frame ${i} at ${width}`);assert.ok(Math.abs(frame.height-errorFrames[i].height)<2,`Loading/error frame ${i} at ${width}`);if(i>0)assert.ok(Math.abs(errorFrames[i].footer)<2,'Pager stays at frame bottom.');});
  stateMode='';await page.locator('#stx-cats').getByRole('button',{name:'Try again',exact:true}).click();await page.locator('[title="Missing showroom"]').waitFor();
  // A clean navigation removes the intentionally induced error toasts from
  // the visual artifact after the recovery behavior has been verified.
  await navigate('/stock/dashboard');await page.locator('[title="Missing showroom"]').waitFor();
  await page.mouse.move(0,0);await page.screenshot({path:path.join(output,`stock-dashboard-${width}.png`),fullPage:true,animations:'disabled',timeout:45000});
  report.canonicalDashboard.push({width,frames:loadingFrames.map(frame=>Math.round(frame.height)),filterDrawer:width<768,pagination:true,retry:true});
  const categoryTableIds=['stx-age','stx-karat','stx-products','stx-vendors','stx-showrooms','stx-dead'];
  const categoryFrames=()=>page.evaluate(ids=>ids.map(id=>document.querySelector('#'+id+' > .app-data-table').getBoundingClientRect().height),categoryTableIds);
  stateMode='hold-empty';heldReads=new Promise(resolve=>{releaseReads=resolve;});
  await navigate('/stock/gold-plain');await page.locator('#stx-dead > .app-data-table.is-loading').waitFor();
  const categoryLoading=await categoryFrames();stateMode='empty';releaseReads();
  await page.getByText('No age observations',{exact:true}).waitFor();await page.getByText('No matching dead-stock observations',{exact:true}).waitFor();
  assert.ok(!(await page.locator('#stx-dead').innerText()).includes('healthy result'));
  const categoryEmpty=await categoryFrames();stateMode='error';await navigate('/stock/gold-plain');
  await page.locator('#stx-dead').getByText('Could not load records',{exact:true}).waitFor();
  const categoryError=await categoryFrames();categoryLoading.forEach((height,i)=>{
   assert.ok(Math.abs(height-categoryEmpty[i])<2,'Category loading/empty '+categoryTableIds[i]+' at '+width);
   assert.ok(Math.abs(height-categoryError[i])<2,'Category loading/error '+categoryTableIds[i]+' at '+width);
  });
  stateMode='';await page.locator('#stx-showrooms').getByRole('button',{name:'Try again',exact:true}).click();await page.locator('[title="Missing showroom"]').waitFor();
  await navigate('/stock/gold-plain');await page.locator('[title="Missing showroom"]').waitFor();
  await page.mouse.move(0,0);await page.screenshot({path:path.join(output,'stock-category-'+width+'.png'),fullPage:true,animations:'disabled',timeout:45000});
  report.canonicalCategory.at(-1).frames=categoryLoading.map(height=>Math.round(height));
  report.canonicalCategory.at(-1).retry=true;
  report.viewports.push(width);process.stdout.write(`Stock read ${width} passed\n`);
 }
 await fs.writeFile(path.join(output,evidenceName),JSON.stringify(report,null,2));
 if(!alignmentOnly){
 exactTotals=true;await navigate('/stock/gold-plain');
 await page.locator('#stx-age .stock-category__money').last().waitFor();
 assert.ok((await page.locator('#stx-age .stock-category__money').last().getAttribute('title')).startsWith('₹9,00,71,99,25,47,40,994.00'),'Age total tooltip retains exact source decimal carry.');exactTotals=false;
 unknownWeight=true;await navigate('/stock/gold-plain');await page.locator('#stx-age .stock-category__money').last().waitFor();
 const ageTotalShare=page.locator('#stx-age tbody tr:last-child td:last-child');
 assert.equal((await ageTotalShare.innerText()).trim(),'No data','Unknown weight keeps the weight share unknown.');unknownWeight=false;
 // A failed refresh keeps the loaded rows visible.
 await navigate('/stock/dashboard');await page.locator('[title="Missing showroom"]').waitFor();
 fail=true;await page.getByRole('button',{name:'Refresh',exact:true}).click();await page.getByText(/Refresh failed. Showing the last loaded stock/).waitFor();await page.locator('[title="Missing showroom"]').waitFor();fail=false;
 // U245: each overview list downloads the server Excel export with the date, search and sort on screen.
 await navigate('/stock/dashboard');await page.locator('[title="Missing showroom"]').waitFor();
 const exportDate=page.locator('input[type="date"][aria-label="Snapshot date"]');
 await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('date=2026-09-12')),exportDate.fill('2026-09-12')]);
 const showroomSection=page.locator('section[aria-label="Showroom Stock"]'),vendorSection=page.locator('section[aria-label="Vendor Stock"]');
 const showroomFilters=async()=>{const trigger=showroomSection.getByRole('button',{name:'Showroom filters',exact:true});if(await trigger.isVisible()){await trigger.click();return page.getByRole('dialog',{name:'Showroom filters'});}return showroomSection;};
 const closeShowroomFilters=async()=>{const dialog=page.getByRole('dialog',{name:'Showroom filters'});if(await dialog.count()){await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});}};
 let filterScope=await showroomFilters();
 await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('q=Missing')),filterScope.getByRole('textbox',{name:'Search showroom',exact:true}).fill('Missing')]);
 await filterScope.getByRole('combobox',{name:'Sort',exact:true}).click();
 await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('sortBy=age_ho')),page.getByRole('option',{name:'HO age',exact:true}).click()]);
 await closeShowroomFilters();
 const showroomExport=showroomSection.getByRole('button',{name:'Download Excel',exact:true});
 assert.equal(await page.getByRole('button',{name:'Download CSV',exact:true}).count(),0,'No list builds a CSV in the browser any more.');
 const [showroomFile]=await Promise.all([page.waitForEvent('download'),showroomExport.click()]);
 assert.deepEqual(exportRequests.at(-1),{path:'/api/stock/overview/branches/export.xlsx',query:{date:'2026-09-12',q:'Missing',sortBy:'age_ho'}});
 assert.equal(showroomFile.suggestedFilename(),'stock-showrooms-overview-2026-09-12.xlsx','The file keeps the server name.');
 assert.deepEqual(await fs.readFile(await showroomFile.path()),XLSX_BODY,'The saved file is the server workbook, byte for byte.');
 await page.getByText('Excel report downloaded.',{exact:true}).first().waitFor();
 assert.ok(!reads.some(read=>read.includes('/overview/branches')&&/[?&]page=2(&|$)/.test(read)&&read.includes('q=Missing')),'The export no longer pages through the list.');
 const [vendorFile]=await Promise.all([page.waitForEvent('download'),vendorSection.getByRole('button',{name:'Download Excel',exact:true}).click()]);
 assert.deepEqual(exportRequests.at(-1),{path:'/api/stock/overview/vendors/export.xlsx',query:{date:'2026-09-12',sortBy:'pieces'}},'An empty search is not sent.');
 assert.equal(vendorFile.suggestedFilename(),'stock-vendors-overview-2026-09-12.xlsx');
 // The server's 422 EXPORT_TOO_LARGE reason reaches the viewer.
 exportMode='too-large';await vendorSection.getByRole('button',{name:'Download Excel',exact:true}).click();
 await page.getByText(TOO_LARGE,{exact:true}).waitFor();exportMode='';
 // A list that shows no rows has nothing to export; no request is sent.
 filterScope=await showroomFilters();
 await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('q=No+such+showroom')),filterScope.getByRole('textbox',{name:'Search showroom',exact:true}).fill('No such showroom')]);
 await closeShowroomFilters();
 const exportsBeforeEmpty=exportRequests.length;await showroomExport.click();
 await page.getByText('Nothing to export for this selection.',{exact:true}).waitFor();
 assert.equal(exportRequests.length,exportsBeforeEmpty,'An empty selection sends no export request.');
 // The drill-down downloads one server workbook with its filters and the applied tag search.
 await navigate('/test/fixtures/stock-drill.html');
 await page.getByRole('button',{name:'Open stock details',exact:true}).click();
 const drill=page.getByRole('dialog');await drill.getByText('G1',{exact:true}).first().waitFor();
 await Promise.all([page.waitForResponse(response=>response.url().includes('/by-category/gold-plain?')&&response.url().includes('q=G1')),drill.getByRole('textbox',{name:'Search tags',exact:true}).fill('G1')]);
 const drillExport=drill.getByRole('button',{name:'Download Excel',exact:true});
 await page.waitForFunction(()=>[...document.querySelectorAll('[role="dialog"] button')].some(button=>button.textContent.trim()==='Download Excel'&&!button.disabled));
 const [drillFile]=await Promise.all([page.waitForEvent('download'),drillExport.click()]);
 assert.deepEqual(exportRequests.at(-1),{path:'/api/stock/by-category/gold-plain/export.xlsx',query:{date:'2026-09-13',q:'G1',product:'Fixture Ring',slabMin:'0',slabMax:'10'}});
 assert.equal(drillFile.suggestedFilename(),'stock-tags-gold-plain-2026-09-13.xlsx');
 assert.deepEqual(await fs.readFile(await drillFile.path()),XLSX_BODY);
 assert.ok(!reads.some(read=>read.includes('/by-category/gold-plain?')&&read.includes('product=')&&/[?&]page=2(&|$)/.test(read)),'The drill-down export no longer pages through 15 tags at a time.');
 exportMode='too-large';await drillExport.click();await page.getByText(TOO_LARGE,{exact:true}).waitFor();exportMode='';
 report.checks=[...(process.env.SUNAAR_STOCK_FOLLOWUP_ONLY?[]:['eight widths for overview and category']),'shared overview/category tables with complete mobile card metrics','fixed-15 attached pagination and page navigation','showroom search/sort/reset plus mobile Escape focus return','loading/empty/error stable frames and retry','lazy tag disclosure opens its section and expands all source fields','unknown total share and empty dead results do not imply healthy coverage','exact age-total decimal carry survives through tooltip','unknown stock value remains explicit','missing and registered showrooms visible','shared date control changes scope','overview lists download the server Excel export with the on-screen date, search and sort','drill-down downloads one server Excel export with its filters and applied search','the server export-too-large (422) reason is shown','an empty selection sends no export','cached refresh failure is visible without discarding rows'];
 }
 if(!process.env.SUNAAR_STOCK_FOLLOWUP_ONLY)assert.deepEqual(report.viewports,requiredWidths);
 if(!alignmentOnly)report.checks.push('identical tags in different showrooms expand independently','age share keeps the weight/carat basis and unknown denominator');
 assert.deepEqual(report.errors,[]);await fs.writeFile(path.join(output,evidenceName),JSON.stringify(report,null,2));
}catch(error){report.errors.push(error.message);await fs.writeFile(path.join(output,evidenceName),JSON.stringify(report,null,2));if(page)await page.screenshot({path:path.join(output,alignmentOnly?'stock-filter-alignment-failure.png':'stock-reporting-failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{await browser.close();}
