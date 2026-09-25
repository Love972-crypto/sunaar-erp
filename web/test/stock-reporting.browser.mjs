import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {answerLiveEvents} from './helpers/liveEvents.mjs';
import {clearStaleFailure, evidenceDir} from './helpers/evidenceDir.mjs';
import {assertFixtureServer} from './helpers/qaGuard.mjs';
import {DIALOG_CHECKS,sweepPhoneTouch} from './helpers/phone-touch.mjs';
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
const rows=Array.from({length:51},(_,i)=>({branchId:i+1,code:`QA${String(i+1).padStart(2,'0')}`,name:i===1?'Missing showroom':i===2?'Registered showroom':`Fixture showroom ${i+1}`,...metric,
    ...(i===1||i===2?{pieces:null,weight:null,value:null,pct:null,deadPct:null,avgAge:null,avgAgeHo:null,freshPct:null,agingPct:null}:{}),
    state:i===1?'missing':i===2?'not_trading':'unverified',coverage:i!==1&&i!==2,gold:{weight:'2.345678',dead:'1.234567',pct:50},diamond:{weight:0,dead:0,pct:0},pjws:{weight:0,dead:0,pct:0},other:{weight:null,dead:null,pct:null}}));
const coverage={totalBranches:16,expectedBranches:15,coveredBranches:14,completeBranches:0,complete:false};
/* Restored 25-Sep-2026 (SK-01/02, SKC-01/02): with exactTotals on, buckets and rows carry known rupees, so the
   restored figures and their exact titles can be read. Diamond's overview buckets stay unknown, so the overview
   Total must add the other three and say it covers 3 of 4 categories. */
const exactAge=Object.fromEntries(Object.entries(age).map(([key,value])=>[key,{...value,value:key==='normal'?'9007199254740993.27':key==='dead'?'0.73':'0.00'}]));
const EXACT_MONEY={deadValue:'1234567.89',freshValue:'0',agingValue:'0.73'};
let fail=false,exactTotals=false,unknownWeight=false,stateMode='',releaseReads,heldReads;const reads=[];
const withMoney=row=>exactTotals&&row.value!=null?{...row,...EXACT_MONEY}:row;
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
  if(!url.pathname.startsWith('/api/stock/'))return route.fulfill({json:{data:[],rows:[],resources:[],pagination:{page:1,pages:1,total:0,perPage:50}}});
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
  const envelope={date,sourceVersion:'v1',coverage,page:p,perPage:50,pages:1,total:1};
  if(stateMode==='empty'&&url.pathname!=='/api/stock/summary')return route.fulfill({json:{...envelope,totals:{},categories:[],rows:[],total:0,pages:0}});
  if(url.pathname==='/api/stock/summary')return route.fulfill({json:{...envelope,overall:{branch_count:16,total_count:28},buckets:{},byBranch:[],lastRun:null,recentDays:[]}});
  if(url.pathname==='/api/stock/overview-insights')return route.fulfill({json:{...envelope,totals:{...metric,value:exactTotals?'9007199254740994.00':null,branches:16,vendors:1,categories:4,unknownAgePieces:1},age,alerts:[],categories:['gold-plain','diamond','pjws','other'].map((key,i)=>({key,label:['Gold Plain','Diamond','PJWS','Other Stock'][i],unit:i===1?'ct':'g',...metric,value:exactTotals?'1234567.89':null,buckets:exactTotals&&key!=='diamond'?exactAge:age}))}});
  if(url.pathname.includes('/insights/')){
   return route.fulfill({json:{...envelope,category:'gold-plain',unit:'g',totals:{...metric,weight:unknownWeight?null:exactTotals?'12345.678901':metric.weight,value:exactTotals?'9007199254740994.00':null,branches:16,vendors:1,unknownAgePieces:1},age:exactTotals?exactAge:age,alerts:[],branches:rows}});
  }
  if(url.pathname.includes('/branches')||url.pathname.includes('/showrooms/')){const found=rows.filter(r=>`${r.code} ${r.name}`.toLowerCase().includes(q));return route.fulfill({json:{...envelope,total:found.length,pages:Math.max(1,Math.ceil(found.length/50)),rows:found.slice((p-1)*50,p*50).map(withMoney)}});}
  if(url.pathname.includes('/norm-'))return route.fulfill({json:{...envelope,total:0,rows:[]}});
  if(url.pathname.includes('/by-category/')&&url.searchParams.has('product'))return route.fulfill({json:{date,category:url.pathname.split('/')[4],columns:['NW','Stock_Value'],
   rows:[{id:'101',snapshot_date:date,_branch_id:1,_tag_id:'G1',_branch_code:'QA01',_branch_code_now:'QA01',_branch_name_now:'Fixture showroom 1',NW:'1.234567',Stock_Value:'11.19'}],
   total:1,branches:1,sourceVersion:'v1',coverage:{...coverage,branches:[{branchId:1,state:'complete'}]},pagination:{page:p,perPage:50,total:1,pages:1},
   metrics:{pieces:1,netWeight:'1.234567',carat:'0',stockValue:'11.19'}}});
  if(url.pathname.includes('/by-category/'))return route.fulfill({json:{...envelope,columns:['Stock_Value','NW'],rows:[
   {_tag_id:'G1',_branch_id:1,_branch_code:'QA01',Stock_Value:'9007199254740993.27',NW:'1.234567'},
   {_tag_id:'G1',_branch_id:2,_branch_code:'QA02',Stock_Value:'11.19',NW:'9.654321'},
  ],total:2,pagination:{page:1,perPage:50,total:2,pages:1}}});
  if(url.pathname.includes('/dead-stock/'))return route.fulfill({json:{...envelope,total:2,rows:[1,2].map(branch=>({...metric,tagId:'G1',branch:'QA0'+branch,vendor:'Fixture maker',product:'Fixture ring',ageDays:365,ageHoDays:400}))}});
  return route.fulfill({json:{...envelope,rows:[withMoney({...metric,name:'Fixture maker',product:'Fixture ring',karat:'22',tagId:'G1',branch:'QA01',vendor:'Fixture maker',ageDays:365,ageHoDays:400})],grandTotal:'2.345678',grandValue:'9007199254740993.27'}});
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
 /* Anvatrix layout (batch 18): every stock list is a RecordList of cards (a
    disclosure head with title, meta and figure; facts in the body) with an
    anvatrix Pager ("Pagination") under it, inside an .ax-section. The old
    AppDataTable frames, their filter drawers and "Reset filters" are gone. */
 const cardsOf=scope=>scope.locator('.ax-list > .ax-list-card');
 const cardOf=(scope,name)=>cardsOf(scope).filter({has:page.locator('.ax-list-title',{hasText:name})});
 const headText=async card=>(await card.locator(':scope > .ax-list-head').innerText()).replace(/\s+/g,' ');
 const openCard=async card=>{const head=card.locator(':scope > .ax-list-head');if(await head.getAttribute('aria-expanded')!=='true')await head.click();await card.locator(':scope > .ax-list-body').waitFor({state:'visible'});};
 const factKeys=async card=>(await card.locator(':scope > .ax-list-body .ax-list-fact-k').allTextContents()).map(label=>label.trim());
 const factValue=async(card,key)=>(await card.locator(':scope > .ax-list-body .ax-list-facts > div').filter({has:page.locator('.ax-list-fact-k',{hasText:new RegExp(`^${key}$`)})}).locator('.ax-list-fact-v').innerText()).trim();
 /* Findings the new UI cannot pass without an app decision are collected so
    the rest of the fixture still runs, then fail the run at the end. */
 report.appFindings=[];
 const finding=message=>{if(!report.appFindings.includes(message))report.appFindings.push(message);};
 /* The snapshot date is an anvatrix DateField (a read-only textbox that opens
    a day grid). Under 600px it sits in the Tools "Filters" sheet behind the
    floating Filters button. */
 /* Under 600px each Tools bar leaves its filters in a phone "Filters" sheet
    behind a floating button. Try each button (topmost first) and keep the
    sheet that holds the wanted control; null when none can be reached. */
 const phoneFiltersWith=async(role,name,label)=>{
  const fabs=page.locator('.ax-fab').filter({hasText:'Filters'});const count=await fabs.count();let covered=0;
  for(let i=count-1;i>=0;i--){
   try{await fabs.nth(i).click({timeout:3000});}catch{covered++;continue;}
   const sheet=page.getByRole('dialog',{name:'Filters',exact:true});await sheet.waitFor();
   if(await sheet.getByRole(role,{name,exact:true}).count())return sheet;
   await sheet.getByRole('button',{name:'Done',exact:true}).click();await sheet.waitFor({state:'detached'});
  }
  finding(`${label}: the ${name} filter cannot be reached on a phone (${count} Filters buttons at the same spot, ${covered} covered)`);
  return null;
 };
 const pickSnapshotDay=async(day,label)=>{
  let input=page.getByRole('textbox',{name:'Snapshot date',exact:true});
  let filters=null;
  if(!(await input.isVisible())){
   filters=await phoneFiltersWith('textbox','Snapshot date',label);
   if(!filters)return false;
   input=filters.getByRole('textbox',{name:'Snapshot date',exact:true});
  }
  await input.click();
  await page.locator('.ax-dp-day:not([data-outside])').filter({hasText:new RegExp(`^${day}$`)}).first().click();
  if(filters){await filters.getByRole('button',{name:'Done',exact:true}).click();await filters.waitFor({state:'detached'});}
  return true;
 };
 await freshPage();
 for(const width of widths){
  await freshPage();
  await page.setViewportSize({width,height:1000});
  for(const route of ['/stock/dashboard','/stock/gold-plain']){
   const readStart=reads.length;
   await navigate(route);
   await page.getByText(/0 of 15 trading showrooms have complete source coverage/).waitFor();
   const showroom=page.locator('#stx-showrooms');
   const missing=cardOf(showroom,'Missing showroom');await missing.waitFor();
   /* Missing and registered showrooms stay listed; missing stock is "No data", never ₹0. */
   assert.match(await headText(missing),/Missing showroom ?QA02 · No data.*No data$/,`${route} missing showroom at ${width}`);
   assert.match(await headText(cardOf(showroom,'Registered showroom')),/QA03 · Not yet trading/,`${route} registered showroom at ${width}`);
   assert.ok(await page.getByText('No data',{exact:true}).count()>0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${route} overflow at ${width}`);
   if(alignmentOnly){
    const tools=showroom.locator('.ax-appbar-tools').first();
    const boxes=await tools.locator('.ax-search input,.ax-select-btn').evaluateAll(nodes=>nodes.filter(node=>node.getClientRects().length).map(node=>{const box=node.getBoundingClientRect();return{y:box.y,height:box.height,left:box.left,right:box.right};}));
    assert.ok(boxes.length>=1&&boxes.every(box=>box.left>=0&&box.right<=width&&Math.abs(box.height-boxes[0].height)<=1),'Stock filter row '+route+' at '+width+JSON.stringify(boxes));
    report.checks.push({route,width,filterRow:boxes});
    if(width===1440)await tools.screenshot({path:path.join(output,route.endsWith('dashboard')?'stock-filter-row-1440.png':'stock-category-filter-row-1440.png')});
    continue;
   }
   const pager=showroom.getByRole('navigation',{name:'Pagination'});
   if(route.endsWith('dashboard')){
    assert.equal(await page.locator('.stock-overview-page .ax-section').count(),3,'Category, showroom and vendor sections');
    for(const id of ['stx-cats','stx-showrooms','stx-vendors'])assert.equal(await page.locator(`#${id} .ax-list`).count(),1,`${id} is one record list`);
    assert.equal(await cardsOf(showroom).count(),50,`fixed 50-card page at ${width}`);
    assert.match((await pager.innerText()).replace(/\s+/g,' '),/Total pages: ?2 ?\| ?Showrooms: ?51/);
    const first=cardsOf(showroom).first();await openCard(first);
    for(const label of ['Coverage','Type','Pieces','Showroom age','HO age','Dead by category'])assert.ok((await factKeys(first)).includes(label),`${label} on the showroom card at ${width}`);
    await pager.getByRole('button',{name:'Next page',exact:true}).click();await cardOf(showroom,'Fixture showroom 51').waitFor();
    await pager.getByRole('button',{name:'First page',exact:true}).click();await cardOf(showroom,'Missing showroom').waitFor();
    const search=showroom.getByRole('searchbox',{name:'Search showroom',exact:true});
    await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('q=Missing')),search.fill('Missing')]);
    /* Sort the showroom list by HO age: inline from 600px, else through
       whichever phone Filters sheet reaches the showroom list (the vendor list
       has its own identical "Sort"), proven by the showroom read it sends. */
    const sortShowrooms=async scope=>{
     const sort=scope.getByRole('combobox',{name:'Sort',exact:true});
     const read=page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('sortBy=age_ho'),{timeout:5000}).then(()=>true,()=>false);
     await sort.click();await page.getByRole('option',{name:'HO age',exact:true}).click();
     const sorted=await read;
     /* A new sort reloads the list, which remounts its Tools (and closes a
        phone Filters sheet); reset only when the control is still there. */
     if(await sort.count()){await sort.click();await page.getByRole('option',{name:'Pieces',exact:true}).click();}
     return sorted;
    };
    if(await showroom.getByRole('combobox',{name:'Sort',exact:true}).isVisible())assert.ok(await sortShowrooms(showroom),`showroom sort at ${width}`);
    else{
     /* The page's first Tools bar owns the phone Filters FAB; every other list opens its own sheet from the
        Filters trigger in its bar. Try the showroom list's own trigger first, then the FAB. */
     const own=showroom.locator('button.ax-appbar-filters').filter({visible:true});
     const fabs=page.locator('.ax-fab').filter({hasText:'Filters'});const count=await fabs.count();let sorted=false,covered=0;
     const triggers=[...(await own.count()?[own.first()]:[]),...Array.from({length:count},(_,i)=>fabs.nth(count-1-i))];
     for(const trigger of triggers){if(sorted)break;
      try{await trigger.click({timeout:3000});}catch{covered++;continue;}
      const sheet=page.getByRole('dialog',{name:'Filters',exact:true});await sheet.waitFor();
      if(await sheet.getByRole('combobox',{name:'Sort',exact:true}).count())sorted=await sortShowrooms(sheet);
      if(await sheet.count()){await sheet.getByRole('button',{name:'Done',exact:true}).click();await sheet.waitFor({state:'detached'});}
     }
     if(!sorted)finding(`Stock dashboard showroom list at ${width}: the showroom Sort cannot be reached on a phone (${count} Filters buttons at the same spot, ${covered} covered; the reachable one belongs to another list)`);
    }
    await showroom.getByRole('button',{name:'Clear search',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('#stx-showrooms .ax-list > .ax-list-card').length===50);
    await cardOf(showroom,'Missing showroom').waitFor();
   }
   if(route.endsWith('gold-plain')){
    for(const id of ['stx-age','stx-karat','stx-products','stx-vendors','stx-showrooms','stx-dead'])assert.equal(await page.locator(`#${id} .ax-list`).count(),1,`${id} is one record list`);
    const total=cardsOf(page.locator('#stx-age')).last();await openCard(total);
    const totalText=(await total.innerText()).replace(/\s+/g,' ');
    assert.match(await headText(total),/^Total/);
    assert.ok(totalText.includes('No data'),'Unknown stock value stays No data');assert.ok(!totalText.includes('100%'),'The observed age buckets cannot advertise a constant 100% weight share.');
    assert.equal(await factValue(total,'Weight share'),'52.6%','Category total share retains the existing weight basis even when value is unknown.');
    await pager.getByRole('button',{name:'Next page',exact:true}).click();await cardOf(showroom,'Fixture showroom 51').waitFor();
    await pager.getByRole('button',{name:'First page',exact:true}).click();await cardOf(showroom,'Missing showroom').waitFor();
    const card=cardsOf(showroom).first();await openCard(card);
    for(const label of ['Pieces','Weight','Showroom age','HO age','Health','Coverage'])assert.ok((await factKeys(card)).includes(label),`${label} on the scorecard card at ${width}`);
    const search=showroom.getByRole('searchbox',{name:'Search showrooms',exact:true});
    await search.fill('missing');
    await page.waitForFunction(()=>/Showrooms: ?1\b/.test(document.querySelector('#stx-showrooms nav.ax-pager')?.textContent||''));
    await showroom.getByRole('button',{name:'Clear search',exact:true}).first().click();
    await page.waitForFunction(()=>/Showrooms: ?51\b/.test(document.querySelector('#stx-showrooms nav.ax-pager')?.textContent||''));
    assert.ok(!reads.slice(readStart).some(read=>read.includes('/by-category/')),'Raw tag reads stay lazy.');
    await page.getByRole('button',{name:'Show tags',exact:true}).click();
    const tags=page.locator('#stx-tags');
    await page.waitForFunction(()=>document.querySelectorAll('#stx-tags .ax-list > .ax-list-card').length===2);
    const [tagA,tagB]=[cardsOf(tags).nth(0),cardsOf(tags).nth(1)];
    assert.match(await headText(tagA),/^G1 ?QA01/);assert.match(await headText(tagB),/^G1 ?QA02/,'Identical tags in two showrooms stay two records.');
    await openCard(tagA);
    assert.ok((await factKeys(tagA)).includes('Stock_Value'));
    assert.ok((await factValue(tagA,'Stock_Value')).includes('₹'),'Stock value source field reads as money');
    await openCard(tagB);
    assert.equal(await factValue(tagB,'NW'),'9.654321','Each identical tag opens its own source fields.');
    const bodies=await tags.locator('.ax-list > .ax-list-card > .ax-list-head').evaluateAll(heads=>heads.map(head=>head.getAttribute('aria-controls')));
    assert.equal(new Set(bodies).size,2,'Source panels have distinct IDs.');
    await page.getByRole('button',{name:'Hide tags',exact:true}).click();
    report.canonicalCategory.push({width,cardMetrics:true,pagination:true,lazyTagDisclosure:true,sourceFieldExpansion:true,unknownShare:true});
   }
   const readsBefore=reads.length;
   const dateRead=page.waitForResponse(response=>response.url().includes('/stock/')&&response.url().includes('date=2026-09-12'),{timeout:15000}).catch(()=>null);
   if(await pickSnapshotDay('12',`${route} at ${width}`)){
    await dateRead;
    assert.ok(reads.slice(readsBefore).some(read=>read.includes('date=2026-09-12')),`${route}: the date change re-reads stock at ${width}`);
    const shown=await page.locator('input[aria-label="Snapshot date"]').evaluateAll(nodes=>nodes.map(node=>node.value));
    assert.ok(shown.includes('12-Sep-2026'),`${route}: the date field shows the picked day at ${width}: ${shown}`);
   }
  }
  if(alignmentOnly){report.viewports.push(width);process.stdout.write(`Stock filter ${width} passed\n`);continue;}
  // Retired: pre-batch-18 design (loading, empty and error keep equal AppDataTable frame heights and an attached pager).
  // Initial loading, empty and error still show honest states and recover.
  stateMode='hold-empty';heldReads=new Promise(resolve=>{releaseReads=resolve;});
  await navigate('/stock/dashboard');
  await page.locator('#stx-showrooms .ax-skel-group').waitFor();
  assert.equal(await page.getByText('Missing showroom',{exact:true}).count(),0,'No rows while loading');
  /* SK-03 (restored 25-Sep-2026): a figure still loading is never "No data"; the KPI tiles wait as skeletons. */
  assert.equal(await page.locator('.stock-overview-page .ax-stat').count(),0,`No KPI tile (and no "No data") while the overview loads at ${width}`);
  stateMode='empty';releaseReads();
  await page.getByText('No category observations',{exact:true}).waitFor();await page.getByText('No showrooms match',{exact:true}).waitFor();await page.getByText('No vendor observations',{exact:true}).waitFor();
  stateMode='error';await navigate('/stock/dashboard');
  const showroomFailure=page.locator('#stx-showrooms [role="alert"]').filter({hasText:'Showroom stock failed'});
  await showroomFailure.waitFor();await page.getByRole('alert').filter({hasText:'Stock could not load'}).first().waitFor();
  assert.equal(await page.getByText('No showrooms match',{exact:true}).count(),0,'A failed read is not an empty list');
  stateMode='';await showroomFailure.getByRole('button',{name:'Try again',exact:true}).click();await cardOf(page.locator('#stx-showrooms'),'Missing showroom').waitFor();
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  if(await refresh.isVisible()){await refresh.click();await page.getByRole('alert').filter({hasText:'Stock could not load'}).waitFor({state:'detached'});}
  else finding(`Stock dashboard at ${width}: Refresh (PageHeader primary) is hidden under 905px with no phone replacement, so a failed overview cannot be retried on a phone or tablet`);
  // A clean navigation removes the intentionally induced error toasts from
  // the visual artifact after the recovery behavior has been verified.
  await navigate('/stock/dashboard');await cardOf(page.locator('#stx-showrooms'),'Missing showroom').waitFor();
  await page.mouse.move(0,0);await page.screenshot({path:path.join(output,`stock-dashboard-${width}.png`),fullPage:true,animations:'disabled',timeout:45000});
  report.canonicalDashboard.push({width,loading:true,empty:true,error:true,retry:true});
  stateMode='hold-empty';heldReads=new Promise(resolve=>{releaseReads=resolve;});
  await navigate('/stock/gold-plain');await page.locator('#stx-dead .ax-skel-group').waitFor();
  stateMode='empty';releaseReads();
  await page.getByText('No age observations',{exact:true}).waitFor();await page.getByText('No matching dead-stock observations',{exact:true}).waitFor();
  assert.ok(!(await page.locator('#stx-dead').innerText()).includes('healthy result'));
  stateMode='error';await navigate('/stock/gold-plain');
  await page.locator('#stx-dead [role="alert"]').filter({hasText:'Could not load dead stock'}).waitFor();
  const scorecardFailure=page.locator('#stx-showrooms [role="alert"]').filter({hasText:'Could not load showrooms'});await scorecardFailure.waitFor();
  stateMode='';await scorecardFailure.getByRole('button',{name:'Retry',exact:true}).click();await cardOf(page.locator('#stx-showrooms'),'Missing showroom').waitFor();
  await navigate('/stock/gold-plain');await cardOf(page.locator('#stx-showrooms'),'Missing showroom').waitFor();
  await page.mouse.move(0,0);await page.screenshot({path:path.join(output,'stock-category-'+width+'.png'),fullPage:true,animations:'disabled',timeout:45000});
  report.canonicalCategory.at(-1).states=true;
  report.canonicalCategory.at(-1).retry=true;
  report.viewports.push(width);process.stdout.write(`Stock read ${width} passed\n`);
 }
 await fs.writeFile(path.join(output,evidenceName),JSON.stringify(report,null,2));
 if(!alignmentOnly){
 /* Phone layout (owner request 24-Sep-2026): the overview and a category
    dashboard at 360 / 390 / 430 on a touch screen - no sideways scroll, no
    control past the edge, one top edge and height per control line, equal
    tiles, nothing pinned over the last control, 44px targets. */
 report.phoneLayout=[];
 for(const route of ['/stock/dashboard','/stock/gold-plain'])await sweepPhoneTouch(page,route,{results:report.phoneLayout,open:async()=>{
  await navigate(route);await cardOf(page.locator('#stx-showrooms'),'Missing showroom').waitFor();
  await page.waitForFunction(()=>!document.querySelector('.stock-overview-page .ax-skel-group'));
 }});
 await page.setViewportSize({width:1440,height:1000});
 exactTotals=true;await navigate('/stock/gold-plain');
 const ageTotal=()=>cardsOf(page.locator('#stx-age')).last();
 await ageTotal().locator('.ax-list-figure [title]').waitFor();
 assert.ok((await ageTotal().locator('.ax-list-figure [title]').getAttribute('title')).startsWith('₹9,00,71,99,25,47,40,994.00'),'Age total tooltip retains exact source decimal carry.');
 /* SKC-02 (restored 25-Sep-2026): the KPI rupees and a compacted weight keep their exact figures. */
 const statNamed=label=>page.locator('.stock-category-page .ax-stat').filter({has:page.locator('.ax-stat-eyebrow',{hasText:new RegExp(`^${label}$`,'i')})});
 assert.equal(await statNamed('Stock value').locator('.ax-stat-value [title]').getAttribute('title'),'₹9,00,71,99,25,47,40,994.00','Stock value KPI keeps the exact amount.');
 assert.equal((await statNamed('Total Weight').locator('.ax-stat-value').innerText()).trim(),'12.35K g');
 assert.equal(await statNamed('Total Weight').locator('.ax-stat-value [title]').getAttribute('title'),'12345.678901 g','A compacted weight keeps its exact digits.');
 assert.equal(await statNamed('Dead stock').locator('.ax-stat-foot [title]').getAttribute('title'),'₹0.73','The dead rupees keep their exact amount.');
 /* SKC-01: weight share, dead rupees and the rupees behind Fresh / Aging / Dead on every list. */
 const scorecard=cardOf(page.locator('#stx-showrooms'),/^Fixture showroom 1$/);await openCard(scorecard);
 assert.equal(await factValue(scorecard,'Weight share'),'100.0%');
 assert.equal(await factValue(scorecard,'Dead value'),'₹12.3L');
 assert.equal(await scorecard.locator('.ax-list-fact-v [title="₹12,34,567.89"]').count(),2,'Dead value and the Dead health part keep the exact amount.');
 assert.equal(await factValue(scorecard,'Health'),'Fresh 0% (₹0) · Aging 50.0% (₹0.73) · Dead 50.0% (₹12.3L)');
 /* SKC-02: a weight rounded to 2 decimals keeps its exact digits too, as the pre-batch-18 cells did. */
 const factOf=(card,key)=>card.locator(':scope > .ax-list-body .ax-list-facts > div').filter({has:page.locator('.ax-list-fact-k',{hasText:new RegExp(`^${key}$`)})}).locator('.ax-list-fact-v');
 assert.equal((await factOf(scorecard,'Weight').innerText()).trim(),'2.35 g');
 assert.equal(await factOf(scorecard,'Weight').locator('[title]').getAttribute('title'),'2.345678 g','A rounded weight keeps its exact digits.');
 /* SKC-01: a Health part with neither share nor rupees stays listed as No data, so it never reads as 0. */
 const missingScorecard=cardOf(page.locator('#stx-showrooms'),'Missing showroom');await openCard(missingScorecard);
 assert.equal(await factValue(missingScorecard,'Health'),'Fresh No data (₹0) · Aging No data · Dead No data');
 for(const [id,name] of [['stx-products','Fixture ring'],['stx-vendors','Fixture maker'],['stx-karat','22']]){
  const card=cardOf(page.locator('#'+id),name);await openCard(card);
  assert.equal(await factValue(card,'Dead value'),'₹12.3L',`${id}: dead rupees per row`);
  assert.equal(await factValue(card,'Weight share'),'100.0%',`${id}: weight share per row`);
 }
 const productCard=cardOf(page.locator('#stx-products'),'Fixture ring');
 assert.equal(await factValue(productCard,'Health'),'Fresh 0% (₹0) · Aging 50.0% (₹0.73) · Dead 50.0% (₹12.3L)');
 /* SK-01 / SK-02 on the overview: exact rupees behind every compact figure, and the rupees in each age bucket. */
 await navigate('/stock/dashboard');
 const overviewStat=label=>page.locator('.stock-overview-page .ax-stat').filter({has:page.locator('.ax-stat-eyebrow',{hasText:new RegExp(`^${label}$`,'i')})});
 await overviewStat('Stock value').locator('.ax-stat-value [title]').waitFor();
 assert.equal(await overviewStat('Stock value').locator('.ax-stat-value [title]').getAttribute('title'),'₹9,00,71,99,25,47,40,994.00','Overview stock value keeps the exact amount.');
 const goldCat=cardOf(page.locator('#stx-cats'),'Gold Plain');
 assert.equal(await goldCat.locator(':scope > .ax-list-head .ax-list-figure [title]').getAttribute('title'),'₹12,34,567.89','Category figure keeps the exact amount.');
 assert.equal(await cardOf(page.locator('#stx-showrooms'),/^Fixture showroom 1$/).locator(':scope > .ax-list-head .ax-list-figure [title]').getAttribute('title'),'₹9,00,71,99,25,47,40,993.27','Showroom figure keeps the exact amount.');
 assert.equal(await cardOf(page.locator('#stx-vendors'),'Fixture maker').locator(':scope > .ax-list-head .ax-list-figure [title]').getAttribute('title'),'₹9,00,71,99,25,47,40,993.27','Vendor figure keeps the exact amount.');
 await openCard(goldCat);
 const buckets=async card=>card.locator('[data-age-bucket]').evaluateAll(nodes=>nodes.map(node=>node.textContent.replace(/\s+/g,' ').trim()));
 assert.deepEqual(await buckets(goldCat),['Normal 0–90 d: 0% by weight · ₹900719925.5Cr','Monitor 90–180 d: 0% by weight · ₹0','Push 180–270 d: 0% by weight · ₹0',
  'Clearance 270–365 d: 0% by weight · ₹0','Dead 365+ d: 50.0% by weight · ₹0.73'],'Each age bucket says the rupees in it.');
 assert.equal(await goldCat.locator('[data-age-bucket="normal"] [title]').getAttribute('title'),'₹9,00,71,99,25,47,40,993.27');
 assert.equal(await factOf(goldCat,'Weight / carat').locator('[title]').getAttribute('title'),'2.345678 g','The overview weight keeps its exact digits.');
 const overviewTotal=cardOf(page.locator('#stx-cats'),'Total');await openCard(overviewTotal);
 assert.deepEqual((await buckets(overviewTotal)).filter(text=>/^(Normal|Dead)/.test(text)),
  ['Normal 0–90 d: No data by stock value · ₹2702159776.4Cr (3 of 4 categories)','Dead 365+ d: No data by stock value · ₹2.19 (3 of 4 categories)'],
  'The Total adds the known category rupees and says what it covers; the share stays unknown.');
 /* The Total's dead rupees and the Dead stock tile read the same partial sum as the Dead bucket, never No data beside it. */
 assert.equal(await factValue(overviewTotal,'Dead stock'),'No data · ₹2.19 (3 of 4 categories)','The Total dead rupees match its Dead 365+ d bucket.');
 const deadFoot=overviewStat('Dead stock').locator('.ax-stat-foot');
 assert.equal((await deadFoot.textContent()).replace(/\s+/g,' ').trim(),'₹2.19 stuck (3 of 4 categories) · worst: Gold Plain 50%');
 assert.equal(await deadFoot.locator('[title]').getAttribute('title'),'₹2.19','The stuck rupees keep their exact amount.');
 exactTotals=false;
 unknownWeight=true;await navigate('/stock/gold-plain');await ageTotal().waitFor();await openCard(ageTotal());
 assert.equal(await factValue(ageTotal(),'Weight share'),'No data','Unknown weight keeps the weight share unknown.');unknownWeight=false;
 // A failed refresh keeps the loaded rows visible.
 await navigate('/stock/dashboard');await cardOf(page.locator('#stx-showrooms'),'Missing showroom').waitFor();
 fail=true;await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Refresh failed'}).filter({hasText:'Showing the last loaded stock'}).waitFor();
 await cardOf(page.locator('#stx-showrooms'),'Missing showroom').waitFor();fail=false;
 // U245: each overview list downloads the server Excel export with the date, search and sort on screen.
 await navigate('/stock/dashboard');await cardOf(page.locator('#stx-showrooms'),'Missing showroom').waitFor();
 await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('date=2026-09-12')),pickSnapshotDay('12','export date')]);
 const showroomSection=page.locator('#stx-showrooms'),vendorSection=page.locator('#stx-vendors');
 await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('q=Missing')),showroomSection.getByRole('searchbox',{name:'Search showroom',exact:true}).fill('Missing')]);
 await showroomSection.getByRole('combobox',{name:'Sort',exact:true}).click();
 await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('sortBy=age_ho')),page.getByRole('option',{name:'HO age',exact:true}).click()]);
 const showroomExport=showroomSection.getByRole('button',{name:'Export Excel',exact:true});
 assert.equal(await page.getByRole('button',{name:/CSV/}).count(),0,'No list builds a CSV in the browser any more.');
 const [showroomFile]=await Promise.all([page.waitForEvent('download'),showroomExport.click()]);
 assert.deepEqual(exportRequests.at(-1),{path:'/api/stock/overview/branches/export.xlsx',query:{date:'2026-09-12',q:'Missing',sortBy:'age_ho'}});
 assert.equal(showroomFile.suggestedFilename(),'stock-showrooms-overview-2026-09-12.xlsx','The file keeps the server name.');
 assert.deepEqual(await fs.readFile(await showroomFile.path()),XLSX_BODY,'The saved file is the server workbook, byte for byte.');
 await page.getByText('Excel report downloaded.',{exact:true}).first().waitFor();
 assert.ok(!reads.some(read=>read.includes('/overview/branches')&&/[?&]page=2(&|$)/.test(read)&&read.includes('q=Missing')),'The export no longer pages through the list.');
 const [vendorFile]=await Promise.all([page.waitForEvent('download'),vendorSection.getByRole('button',{name:'Export Excel',exact:true}).click()]);
 assert.deepEqual(exportRequests.at(-1),{path:'/api/stock/overview/vendors/export.xlsx',query:{date:'2026-09-12',sortBy:'pieces'}},'An empty search is not sent.');
 assert.equal(vendorFile.suggestedFilename(),'stock-vendors-overview-2026-09-12.xlsx');
 // The server's 422 EXPORT_TOO_LARGE reason reaches the viewer.
 exportMode='too-large';await vendorSection.getByRole('button',{name:'Export Excel',exact:true}).click();
 await page.getByText(TOO_LARGE,{exact:true}).waitFor();exportMode='';
 // A list that shows no rows has nothing to export; no request is sent.
 await Promise.all([page.waitForResponse(response=>response.url().includes('/overview/branches')&&response.url().includes('q=No+such+showroom')),showroomSection.getByRole('searchbox',{name:'Search showroom',exact:true}).fill('No such showroom')]);
 await showroomSection.getByText('No showrooms match',{exact:true}).waitFor();
 const exportsBeforeEmpty=exportRequests.length;await showroomExport.click();
 await page.getByText('Nothing to export for this selection.',{exact:true}).waitFor();
 assert.equal(exportRequests.length,exportsBeforeEmpty,'An empty selection sends no export request.');
 // The drill-down downloads one server workbook with its filters and the applied tag search.
 await navigate('/test/fixtures/stock-drill.html');
 await page.getByRole('button',{name:'Open stock details',exact:true}).click();
 const drill=page.getByRole('dialog');await drill.getByText('G1',{exact:true}).first().waitFor();
 await Promise.all([page.waitForResponse(response=>response.url().includes('/by-category/gold-plain?')&&response.url().includes('q=G1')),drill.getByRole('searchbox',{name:'Search tags',exact:true}).fill('G1')]);
 const drillExport=drill.getByRole('button',{name:'Download Excel',exact:true});
 await page.waitForFunction(()=>[...document.querySelectorAll('[role="dialog"] button')].some(button=>button.textContent.trim()==='Download Excel'&&!button.disabled));
 const [drillFile]=await Promise.all([page.waitForEvent('download'),drillExport.click()]);
 assert.deepEqual(exportRequests.at(-1),{path:'/api/stock/by-category/gold-plain/export.xlsx',query:{date:'2026-09-13',q:'G1',product:'Fixture Ring',slabMin:'0',slabMax:'10'}});
 assert.equal(drillFile.suggestedFilename(),'stock-tags-gold-plain-2026-09-13.xlsx');
 assert.deepEqual(await fs.readFile(await drillFile.path()),XLSX_BODY);
 assert.ok(!reads.some(read=>read.includes('/by-category/gold-plain?')&&read.includes('product=')&&/[?&]page=2(&|$)/.test(read)),'The drill-down export no longer pages through 50 tags at a time.');
 exportMode='too-large';await drillExport.click();await page.getByText(TOO_LARGE,{exact:true}).waitFor();exportMode='';
 /* The drill-down drawer on a phone: its filters, tag search and Download Excel stay inside the sheet. */
 await sweepPhoneTouch(page,'stock drill-down',{results:report.phoneLayout,checks:DIALOG_CHECKS,open:async()=>{
  await navigate('/test/fixtures/stock-drill.html');
  await page.getByRole('button',{name:'Open stock details',exact:true}).click();
  await page.getByRole('dialog').getByText('G1',{exact:true}).first().waitFor();
 }});
 report.checks=[...(process.env.SUNAAR_STOCK_FOLLOWUP_ONLY?[]:['eight widths for overview and category']),'record-list overview/category sections with complete card metrics','fixed-50 pagination and page navigation','showroom search/sort/clear','loading/empty/error states and retry','lazy tag disclosure opens its section and each identical tag opens its own source fields','unknown total share and empty dead results do not imply healthy coverage','exact age-total decimal carry survives through tooltip','unknown stock value remains explicit','missing and registered showrooms visible','shared date control changes scope','overview lists download the server Excel export with the on-screen date, search and sort','drill-down downloads one server Excel export with its filters and applied search','the server export-too-large (422) reason is shown','an empty selection sends no export','cached refresh failure is visible without discarding rows','phone layout probe on the overview and a category dashboard at 360, 390 and 430','SK-03 no KPI tile while the overview loads','SK-01/SKC-02 exact rupees and weights behind compact figures','SK-02 rupees per age bucket with a partial Total labelled by coverage','SKC-01 weight share, dead rupees and Fresh/Aging/Dead rupees per product, vendor, showroom and karat'];
 }
 if(!process.env.SUNAAR_STOCK_FOLLOWUP_ONLY)assert.deepEqual(report.viewports,requiredWidths);
 if(!alignmentOnly)report.checks.push('identical tags in different showrooms stay distinct records','age share keeps the weight/carat basis and unknown denominator');
 assert.deepEqual(report.errors,[]);
 assert.deepEqual(report.appFindings,[],'App findings (owner/lead decision needed): '+report.appFindings.join(' | '));
 await fs.writeFile(path.join(output,evidenceName),JSON.stringify(report,null,2));
}catch(error){report.errors.push(error.message);await fs.writeFile(path.join(output,evidenceName),JSON.stringify(report,null,2));if(page)await page.screenshot({path:path.join(output,alignmentOnly?'stock-filter-alignment-failure.png':'stock-reporting-failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{await browser.close();}
