import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {clearStaleFailure, evidenceDir} from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import {answerLiveEvents} from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import {assertPhoneLayout,PHONE_WIDTHS} from './helpers/mobile-probe.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES||'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules','playwright'));
const base=process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174',output=evidenceDir();
const widths=[360,390,430,768,1024,1280,1440,1920];
const rangeOnly=process.env.SUNAAR_VENDOR_RANGE_ONLY==='1';
const evidenceName=rangeOnly?'vendor-range-revision-browser':'vendor-filter-alignment-browser';
clearStaleFailure(output,`${evidenceName}-failure.png`);
const report={fixtureOnly:true,rangeOnly,viewports:[],compositions:[],checks:[],rangeChecks:[],escapeChecks:[],errors:[],appFindings:[],phoneLayout:[]};
const admin={id:999981,role:'super_admin',account_type:'admin',full_name:'Vendor toolbar QA',branch_ids:[1]};
const vendor={id:999982,role:'vendor',account_type:'vendor',full_name:'Vendor toolbar QA',main_categories:['gold-plain','diamond-jewellery'],branch_ids:[]};
const account={id:10,vendor_name:'QA Vendor',contact_person:'Catalog team',email:'qa@example.test',mobile:'9999999999',is_active:true,main_categories:['gold-plain','diamond-jewellery','pjws']};
const empty={data:[],counts:{all:0,approved:0,draft:0},pagination:{page:1,perPage:50,pages:0,total:0}};
/* Batch 18 (anvatrix): every one of these pages uses the shared Tools bar - a
   search box (role searchbox, named by the page), the filters inline from
   600px of bar width, and on a phone a floating "Filters" button that opens a
   Filters sheet. The page's own actions sit at the end of the bar. */
const cases=[{name:'vendors',url:'/vendors/list',search:'Search',user:admin},{name:'catalog',url:'/vendors/products',search:'Search catalog',user:admin},{name:'orders',url:'/vendors/orders',search:'Search',user:admin},{name:'my-products',url:'/vendor/products',search:'Search products',user:vendor}];
// Retired: pre-batch-18 design (EntityToolbar / AppFilterBar compositions: every control exactly 44px tall at every width, one shared baseline, the orders "Order filters" drawer and its Filters popover).
const finding=(text)=>{if(!report.appFindings.includes(text))report.appFindings.push(text);};
const toolbarOf=page=>page.locator('.ax-appbar-wrap').first();
const readGeometry=async(page)=>toolbarOf(page).evaluate((toolbar)=>{
 const frame=toolbar.getBoundingClientRect();
 const raw=[...toolbar.querySelectorAll('.ax-search, button, input, [role="combobox"]')].filter(el=>el.getClientRects().length&&el.getBoundingClientRect().width>0);
 /* The search box is one control: its input and clear button are parts of it. */
 const controls=raw.filter(el=>!raw.some(other=>other!==el&&other.contains(el))).map(el=>{
  const r=el.getBoundingClientRect();return {name:el.getAttribute('aria-label')||el.querySelector('input')?.getAttribute('aria-label')||el.textContent.trim()||el.className,x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};
 });
 return {frame:{x:frame.x,y:frame.y,right:frame.right,bottom:frame.bottom,width:frame.width,height:frame.height},controls,overflow:document.documentElement.scrollWidth>innerWidth,clipped:[...toolbar.querySelectorAll('.ax-btn > span')].filter(el=>el.getClientRects().length&&el.scrollWidth>el.clientWidth+1).map(el=>el.textContent)};
});
const verifyGeometry=async(page,name,width)=>{
 const geometry=await readGeometry(page);assert.ok(geometry.controls.length>=1,`${name} has its controls`);
 for(const control of geometry.controls){
  /* Touch targets: at least 44px on a phone (touch emulated below 768). */
  if(width<768&&control.height<44-0.5)finding(`${name}/${width}: ${control.name} is ${Math.round(control.height)}px tall, under the 44px touch target`);
  assert.ok(control.x>=geometry.frame.x-1&&control.right<=geometry.frame.right+1&&control.y>=geometry.frame.y-1&&control.bottom<=geometry.frame.bottom+1,`${name}/${width} control escapes toolbar: ${control.name}`);
 }
 for(let i=0;i<geometry.controls.length;i++)for(let j=i+1;j<geometry.controls.length;j++){
  const a=geometry.controls[i],b=geometry.controls[j];
  /* An overlap is an app finding in the shared Tools bar (recorded, the run still fails at the end). */
  if(!(Math.min(a.right,b.right)-Math.max(a.x,b.x)<1||Math.min(a.bottom,b.bottom)-Math.max(a.y,b.y)<1))finding(`${name}/${width}: toolbar controls overlap by ${Math.round(Math.min(a.right,b.right)-Math.max(a.x,b.x))}px: ${a.name} (${Math.round(a.x)}-${Math.round(a.right)}) / ${b.name} (${Math.round(b.x)}-${Math.round(b.right)})`);
 }
 assert.equal(geometry.overflow,false,`${name}/${width} document overflow`);assert.deepEqual(geometry.clipped,[],`${name}/${width} clipped action labels`);
 return geometry;
};
/* The filters live inline on a wide bar and in the Filters sheet on a phone. */
const filtersSheet=page=>page.getByRole('dialog',{name:'Filters',exact:true});
const openFiltersIfPhone=async(page)=>{
 const fab=page.locator('.ax-fab').filter({hasText:'Filters'});
 if(await fab.isVisible()){await fab.click();await filtersSheet(page).waitFor();return filtersSheet(page);}
 return null;
};
const closeFilters=async(page)=>{const sheet=filtersSheet(page);if(await sheet.isVisible()){await sheet.getByRole('button',{name:'Done',exact:true}).click();await sheet.waitFor({state:'hidden'});}};
/* Opening a filter: its list fits the viewport, Escape closes it and focus
   stays on (returns to) the trigger. On a phone the Filters sheet itself must
   fit and close with Escape too. */
const verifyFilterPopup=async(page,name,width)=>{
 const sheet=await openFiltersIfPhone(page);
 const scope=sheet||toolbarOf(page).locator('.ax-appbar-wide');
 if(sheet){
  const box=await sheet.boundingBox();assert.ok(box.x>=-1&&box.x+box.width<=width+1,`${name}/${width} Filters sheet fits the viewport`);
  await page.keyboard.press('Escape');await page.waitForTimeout(400);
  if(await sheet.isVisible()){finding(`${name}: Escape does not close the phone Filters sheet (anvatrix Tools PhoneFilters has no Escape handler)`);await closeFilters(page);}
  else report.escapeChecks.push({name,width,sheet:'Escape closed the Filters sheet'});
  return;
 }
 const trigger=scope.locator('button[aria-haspopup="listbox"]').first();
 await trigger.click();
 const pop=page.locator('[role="listbox"]').filter({visible:true}).first();await pop.waitFor();
 const bounds=await pop.boundingBox();assert.ok(bounds.x>=-1&&bounds.x+bounds.width<=width+1,`${name}/${width} open filter list fits the viewport`);
 await page.keyboard.press('Escape');await pop.waitFor({state:'hidden'});
 if(!(await trigger.evaluate(el=>el===document.activeElement)))finding(`${name}: Escape on an open filter list does not leave focus on its trigger (${width}px)`);
 else report.escapeChecks.push({name,width,filter:'Escape closed the list, focus on the trigger'});
};
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});let page;
try{
 for(const width of widths){
  for(const entry of cases.filter(entry=>!rangeOnly||entry.name==='catalog')){
   const context=await browser.newContext({viewport:{width,height:1000},reducedMotion:'reduce'});const calls=[];let releaseExport;
   const exportWait=new Promise(resolve=>{releaseExport=resolve;});
   await context.addInitScript(user=>{localStorage.setItem('sunaar.token','isolated-vendor-filters');localStorage.setItem('sunaar.user',JSON.stringify(user));},entry.user);
   await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(!url.pathname.startsWith('/api/'))return url.origin===new URL(base).origin?route.continue():route.abort();
    /* The shell's stream-ticket POST (and its stream) is the only non-GET allowed; every other write still fails below. */
    const live=answerLiveEvents(route);if(live)return live;
    assert.equal(request.method(),'GET','Toolbar fixtures must not mutate data');
    if(url.pathname==='/api/auth/me')return route.fulfill({json:{user:entry.user}});
    if(url.pathname==='/api/vendors/export.xlsx'){await exportWait;return route.fulfill({body:'fixture',contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});}
    if(url.pathname==='/api/vendors/lookup')return route.fulfill({json:{data:[account]}});
    if(url.pathname==='/api/vendors')return route.fulfill({json:{data:[account],counts:{all:1,active:1,inactive:0},pagination:{page:1,perPage:50,pages:1,total:1}}});
    if(url.pathname.includes('/branches/lookup'))return route.fulfill({json:{branches:[{id:1,code:'QA',name:'QA showroom'}]}});
    if(['/api/vendors/products','/api/vendor/products','/api/vendors/orders'].includes(url.pathname))return route.fulfill({json:empty});
    if(url.pathname.endsWith('/stats'))return route.fulfill({json:{counts:{all:0,draft:0,sent:0,completed:0},total_orders:0}});
    return route.fulfill({json:{...empty,rows:[],resources:[],count:0}});
   });
   page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',error=>report.errors.push(error.message));
   /* Phones are touch screens: the anvatrix sheet grows targets to 44px under (pointer: coarse). */
   if(width<768)await (await context.newCDPSession(page)).send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
   page.on('request',request=>{const url=new URL(request.url());if(url.pathname.startsWith('/api/'))calls.push(url);});
   await page.goto(base+entry.url,{waitUntil:'domcontentloaded',timeout:45000});
   const search=toolbarOf(page).getByRole('searchbox',{name:entry.search,exact:true});
   await search.waitFor();
   await page.evaluate(()=>document.fonts.ready);let geometry=await verifyGeometry(page,entry.name,width);
   /* Phone layout (owner request 24-Sep-2026): the whole page on this touch screen holds the owner's alignment rules. */
   if(PHONE_WIDTHS.includes(width))await assertPhoneLayout(page,`${entry.url} ${width}`,{results:report.phoneLayout});
   await search.fill('QA');
   await toolbarOf(page).getByRole('button',{name:'Clear search',exact:true}).click();
   assert.equal(await search.inputValue(),'');
   if(!(await search.evaluate(el=>el===document.activeElement)))finding(`${entry.name}: Clear search does not return focus to the search box (anvatrix SearchField unmounts its clear button)`);
   if(entry.name==='catalog'){
    const min=page.getByRole('spinbutton',{name:'Minimum net weight in g',exact:true});const max=page.getByRole('spinbutton',{name:'Maximum net weight in g',exact:true});
    const clear=page.getByRole('button',{name:'Clear the net weight range',exact:true});assert.equal(await clear.isDisabled(),true);const before=await clear.boundingBox();
    await min.fill('1.5');await max.fill('20');await page.waitForFunction(()=>document.querySelector('button[aria-label="Clear the net weight range"]')?.disabled===false);
    const after=await clear.boundingBox();assert.ok(Math.abs(before.x-after.x)<1&&Math.abs(before.y-after.y)<1,'Range entry retains clear slot');
    await verifyGeometry(page,entry.name,width);await clear.click();assert.equal(await min.inputValue(),'');assert.equal(await max.inputValue(),'');
    /* Category decides what the range means. On a phone it sits in the Filters sheet. */
    const selectCategory=async(label,fast=false)=>{
     const sheet=await openFiltersIfPhone(page);const picker=(sheet||page).getByRole('combobox',{name:'Category',exact:true});
     if(fast){await picker.evaluate(el=>el.click());await page.getByRole('option',{name:label,exact:true}).evaluate(el=>el.click());}
     else{await picker.click();await page.getByRole('option',{name:label,exact:true}).click();}
     if(sheet)await closeFilters(page);
    };
    await selectCategory('Diamond Jewellery');
    const carat=page.getByRole('spinbutton',{name:'Minimum carat in ct',exact:true});assert.equal(await carat.inputValue(),'');
    const caratRequest=page.waitForRequest(request=>{const url=new URL(request.url());return url.pathname==='/api/vendors/products'&&url.searchParams.get('carat_min')==='0.25'&&url.searchParams.get('carat_max')==='0.75';});
    await carat.fill('0.25');await page.getByRole('spinbutton',{name:'Maximum carat in ct',exact:true}).fill('0.75');await caratRequest;
    await page.waitForFunction(()=>document.querySelector('button[aria-label="Clear the carat range"]')?.disabled===false);
    assert.ok(calls.some(url=>url.pathname==='/api/vendors/products'&&url.searchParams.get('carat_min')==='0.25'&&!url.searchParams.has('net_weight_min')),'Category preserves carat API semantics');
    const requestsSince=marker=>calls.slice(marker).filter(url=>url.pathname==='/api/vendors/products');
    const hasBound=url=>['net_weight_min','net_weight_max','carat_min','carat_max'].some(key=>url.searchParams.has(key));
    let marker=calls.length;const cleared=page.waitForRequest(request=>{const url=new URL(request.url());return url.pathname==='/api/vendors/products'&&url.searchParams.get('master_category')==='gold-plain'&&!hasBound(url);});
    await selectCategory('Gold Plain');await cleared;
    assert.ok(requestsSince(marker).every(url=>!hasBound(url)),'Settled carat min/max never become gram bounds');
    assert.equal(await min.inputValue(),'');assert.equal(await max.inputValue(),'');
    const grams=page.waitForRequest(request=>{const url=new URL(request.url());return url.pathname==='/api/vendors/products'&&url.searchParams.get('net_weight_min')==='3'&&url.searchParams.get('net_weight_max')==='8';});
    await min.fill('3');await max.fill('8');await grams;
    const sameUnit=page.waitForRequest(request=>{const url=new URL(request.url());return url.pathname==='/api/vendors/products'&&url.searchParams.get('master_category')==='pjws'&&url.searchParams.get('net_weight_min')==='3'&&url.searchParams.get('net_weight_max')==='8';});
    await selectCategory('PJWS Jewellery');await sameUnit;assert.equal(await min.inputValue(),'3');assert.equal(await max.inputValue(),'8');await selectCategory('Gold Plain');
    /* The rapid g -> ct -> g round trip: on a phone the sheet is opened first (not timed). */
    marker=calls.length;const phoneSheet=await openFiltersIfPhone(page);const picker=(phoneSheet||page).getByRole('combobox',{name:'Category',exact:true});
    const rapidStarted=Date.now();
    await picker.evaluate(el=>el.click());await page.getByRole('option',{name:'Diamond Jewellery',exact:true}).evaluate(el=>el.click());
    await picker.evaluate(el=>el.click());await page.getByRole('option',{name:'Gold Plain',exact:true}).evaluate(el=>el.click());
    if(phoneSheet)await filtersSheet(page).getByRole('button',{name:'Done',exact:true}).evaluate(el=>el.click());
    const roundTrip=page.waitForRequest(request=>{const url=new URL(request.url());return url.pathname==='/api/vendors/products'&&url.searchParams.get('q')==='round-trip';});
    await search.fill('round-trip');const rapidMs=Date.now()-rapidStarted;assert.ok(rapidMs<400,`Round-trip observation must precede debounce settlement (${rapidMs}ms)`);await roundTrip;
    assert.ok(requestsSince(marker).every(url=>!hasBound(url)),'Rapid g/ct/g plus a fresh search cannot revive settled bounds');assert.equal(await min.inputValue(),'');assert.equal(await max.inputValue(),'');
    const fresh=page.waitForRequest(request=>{const url=new URL(request.url());return url.pathname==='/api/vendors/products'&&url.searchParams.get('net_weight_min')==='5.5';});
    await min.fill('5.5');await fresh;assert.equal(await max.inputValue(),'');
    report.rangeChecks.push({width,settledCaratToGrams:'passed',sameUnitPreserved:'passed',rapidRoundTripMs:rapidMs,freshInput:'passed'});
    geometry=await verifyGeometry(page,entry.name,width);
   }
   await verifyFilterPopup(page,entry.name,width);
   if(entry.name==='vendors'){
    /* One export at a time: while the sheet is being built the button says so and cannot be pressed again. */
    const exportButton=page.getByRole('button',{name:'Export Excel',exact:true});await exportButton.click();
    const busy=page.getByRole('button',{name:'Exporting…',exact:true});await busy.waitFor();assert.equal(await busy.isDisabled(),true,'Busy export cannot be pressed twice');
    releaseExport();await exportButton.waitFor();
   }
   if(width===360||width===1440)await toolbarOf(page).screenshot({path:path.join(output,`${rangeOnly?'vendor-range':'vendor-filters'}-${entry.name}-${width}.png`)});
   report.compositions.push({name:entry.name,width,controls:geometry.controls,frame:geometry.frame});await context.close();page=null;
  }
  report.viewports.push(width);process.stdout.write(`Vendor filters ${width} passed\n`);
 }
 /* ─── OB-24: Download XLSX on the orders list ───────────────────────────
    Owner decision, thirteenth batch, ref CLEANUP-R4-G1-FU1. The staff order
    export (GET /api/vendors/orders/export.xlsx, requireExport('staffVendorOrders'))
    was only offered on /vendors/dashboard, which a branch manager, manager or
    floor manager cannot open — although the policy already admits them. It now
    sits in this page's header in STAFF mode, gated on the page's own vendor check.

    One width is enough: the geometry at all eight is already checked above.
    What is proven here is the behaviour — a branch manager sees it, ONE click
    issues exactly ONE GET carrying the filters that are on screen, and the
    vendor's own list still has no such button. */
 const exportChecks=[];
 if(!rangeOnly){
  const manager={id:999983,role:'branch_manager',account_type:'employee',full_name:'Branch manager QA',branch_id:1,branch_ids:[1]};
  /* The Ageing grid's own drill-through, so the sheet has real filters to carry. */
  const drill='?status=sent_to_vendor&from=2026-09-01&to=2026-09-14&vendor_id=10&branch_id=1&age_basis=sent_at&age_min=8&age_max=15';
  const exportRun=async(user,url)=>{
   const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce',acceptDownloads:true});
   const exports=[],writes=[];
   await context.addInitScript(u=>{localStorage.setItem('sunaar.token','isolated-vendor-filters');localStorage.setItem('sunaar.user',JSON.stringify(u));},user);
   await context.route('**/*',async route=>{
    const request=route.request(),target=new URL(request.url());
    if(!target.pathname.startsWith('/api/'))return target.origin===new URL(base).origin?route.continue():route.abort();
    const live=answerLiveEvents(route);if(live)return live;
    /* Still read-only: the realtime ticket above is the only write allowed. */
    if(request.method()!=='GET'){writes.push(`${request.method()} ${target.pathname}`);return route.fulfill({status:405,json:{message:'Read-only fixture refuses writes'}});}
    if(target.pathname==='/api/auth/me')return route.fulfill({json:{user}});
    if(target.pathname==='/api/vendors/orders/export.xlsx'){exports.push(target);return route.fulfill({body:'fixture-workbook',contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});}
    if(target.pathname==='/api/vendors/lookup')return route.fulfill({json:{data:[account]}});
    if(target.pathname.includes('/branches/lookup'))return route.fulfill({json:{branches:[{id:1,code:'QA',name:'QA showroom'}]}});
    if(['/api/vendors/orders','/api/vendor/orders'].includes(target.pathname))return route.fulfill({json:empty});
    if(target.pathname.endsWith('/stats'))return route.fulfill({json:{counts:{all:0,draft:0,sent:0,completed:0},total_orders:0}});
    return route.fulfill({json:{...empty,rows:[],resources:[],count:0}});
   });
   const view=await context.newPage();view.setDefaultTimeout(20000);view.on('pageerror',error=>report.errors.push(error.message));
   await view.goto(base+url,{waitUntil:'domcontentloaded',timeout:45000});
   await toolbarOf(view).getByRole('searchbox',{name:'Search',exact:true}).waitFor();
   await view.getByRole('button',{name:'Reload',exact:true}).first().waitFor();
   return {context,view,exports,writes};
  };

  /* (a) Staff: a branch manager gets the button, and it downloads the screen. */
  {
   const {context,view,exports,writes}=await exportRun(manager,'/vendors/orders'+drill);
   const button=view.getByRole('button',{name:'Download XLSX',exact:true}).filter({visible:true});
   await button.waitFor();
   const waitForExport=view.waitForRequest(request=>new URL(request.url()).pathname==='/api/vendors/orders/export.xlsx');
   await button.click();
   await waitForExport;
   await view.waitForFunction(()=>[...document.querySelectorAll('button')].some(node=>node.textContent.trim()==='Download XLSX'&&!node.disabled));
   await view.waitForTimeout(300);
   assert.equal(exports.length,1,`one click, one export request (got ${exports.length})`);
   const sent=Object.fromEntries(exports[0].searchParams);
   assert.deepEqual(sent,{status:'sent_to_vendor',date_from:'2026-09-01',date_to:'2026-09-14',vendor_id:'10',branch_id:'1',age_basis:'sent_at',age_min:'8',age_max:'15'},
    'the sheet carries exactly the filters on screen, and no page/perPage (the export is the whole window)');
   assert.deepEqual(writes,[],'the export is a GET; the page still writes nothing');
   await view.locator('.ax-surface > .ax-pagehead').screenshot({path:path.join(output,'vendor-filters-orders-export-1440.png')});
   exportChecks.push('branch_manager sees Download XLSX and one click sends ONE GET carrying the applied filters');
   await context.close();
  }

  /* (b) Vendor mode: no staff sheet, on their own list. */
  {
   const {context,view,exports}=await exportRun(vendor,'/vendor/orders');
   assert.equal(await view.getByRole('button',{name:'Download XLSX',exact:true}).count(),0,'the vendor list offers no staff export');
   assert.equal(exports.length,0);
   exportChecks.push('the vendor-role orders list still shows no Download XLSX');
   await context.close();
  }
  page=null;
 }
 report.exportChecks=exportChecks;

 report.checks=[rangeOnly?'catalog range revision at eight widths':'four real vendor toolbars (anvatrix Tools) at eight widths','controls stay inside the bar without overlap, clipped labels or body overflow; 44px touch targets on phones','range inputs keep a stable clear position','settled bounds never cross units','same-unit range preserved','rapid unit round-trip cannot revive old bounds','fresh current-unit input works','search clear empties the search','an open filter list (or the phone Filters sheet) fits the viewport and closes with Escape'];
 if(!rangeOnly)report.checks.push('a busy vendor export cannot be pressed twice',...exportChecks);
 assert.deepEqual(report.errors,[]);
 assert.deepEqual(report.appFindings,[],`app findings: ${report.appFindings.join(' | ')}`);
 await fs.writeFile(path.join(output,`${evidenceName}.json`),JSON.stringify(report,null,2));
}catch(error){report.errors.push(error.message);await fs.writeFile(path.join(output,`${evidenceName}.json`),JSON.stringify(report,null,2));if(page)await page.screenshot({path:path.join(output,`${evidenceName}-failure.png`),fullPage:true}).catch(()=>{});throw error;}
finally{await browser.close();}
