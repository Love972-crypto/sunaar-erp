import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {clearStaleFailure, evidenceDir} from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import {answerLiveEvents} from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES||'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules','playwright'));
const base=process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174',output=evidenceDir();
const widths=[360,390,430,768,1024,1280,1440,1920];
const rangeOnly=process.env.SUNAAR_VENDOR_RANGE_ONLY==='1';
const evidenceName=rangeOnly?'vendor-range-revision-browser':'vendor-filter-alignment-browser';
clearStaleFailure(output,`${evidenceName}-failure.png`);
const report={fixtureOnly:true,rangeOnly,viewports:[],compositions:[],checks:[],rangeChecks:[],escapeChecks:[],errors:[]};
const admin={id:999981,role:'super_admin',account_type:'admin',full_name:'Vendor toolbar QA',branch_ids:[1]};
const vendor={id:999982,role:'vendor',account_type:'vendor',full_name:'Vendor toolbar QA',main_categories:['gold-plain','diamond-jewellery'],branch_ids:[]};
const account={id:10,vendor_name:'QA Vendor',contact_person:'Catalog team',email:'qa@example.test',mobile:'9999999999',is_active:true,main_categories:['gold-plain','diamond-jewellery','pjws']};
const empty={data:[],counts:{all:0,approved:0,draft:0},pagination:{page:1,perPage:15,pages:0,total:0}};
const cases=[{name:'vendors',url:'/vendors/list',search:'Search vendors',user:admin},{name:'catalog',url:'/vendors/products',search:'Search catalog',user:admin},{name:'orders',url:'/vendors/orders',search:'Search orders',user:admin},{name:'my-products',url:'/vendor/products',search:'Search products',user:vendor}];
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});let page;
/* Vendors, catalog and my-products keep the EntityToolbar composition. Vendor
   orders moved to the shared AppFilterBar (W6-03): from 768px every control
   (search, From, To, Filters, Reload) sits on ONE row of the bar; below that
   the bar shows only its 'Order filters' drawer trigger and Reload, and the
   search, dates and Filters popover live in that drawer. */
const toolbarLayout={toolbar:'.vnx .entity-toolbar',selectors:['.entity-toolbar__search .app-searchbar','.entity-toolbar__actions > .app-button','.entity-toolbar__actions > .entity-filter > .entity-filter__trigger','.entity-toolbar__actions > .vnx-catfilter .app-dropdown__trigger','.entity-toolbar__actions > .vnx-date','.vnx-rangefilter > .app-field > .app-input-shell','.vnx-rangefilter > .vnx-rangefilter__clear']};
const filterBarLayout={toolbar:'.vnx .app-filter-bar',selectors:['.app-filter-bar__desktop .app-searchbar','.app-filter-bar__desktop .date-display-input-wrap','.app-filter-bar__desktop .entity-filter__trigger','.app-filter-bar__actions > .app-button','.app-filter-bar__mobile > .app-button','.app-filter-bar__mobile-actions > .app-button']};
const layoutOf=name=>name==='orders'?filterBarLayout:toolbarLayout;
const readGeometry=async(page,layout=toolbarLayout)=>page.locator(layout.toolbar).evaluate((toolbar,selectors)=>{
 const frame=toolbar.getBoundingClientRect();
 const controls=[...toolbar.querySelectorAll(selectors.join(','))].filter(el=>el.getClientRects().length).map(el=>{
  const r=el.getBoundingClientRect();return {name:el.getAttribute('aria-label')||el.textContent.trim()||el.className,x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};
 });
 return {frame:{x:frame.x,y:frame.y,right:frame.right,bottom:frame.bottom,width:frame.width,height:frame.height},controls,overflow:document.documentElement.scrollWidth>innerWidth,clipped:[...toolbar.querySelectorAll('.app-button__label')].filter(el=>el.getClientRects().length&&el.scrollWidth>el.clientWidth+1).map(el=>el.textContent)};
},layout.selectors);
const verifyGeometry=async(page,name,width)=>{
 const layout=layoutOf(name),phoneBar=name==='orders'&&width<768;
 const geometry=await readGeometry(page,layout);assert.ok(geometry.controls.length>=(phoneBar?2:3),`${name} has its controls`);
 if(name==='orders'&&!phoneBar){
  /* One filter row: every control shares the row's top and bottom edge (a trigger left on the label row is misaligned even when it is more than 20px off). */
  /* PREMISE CHANGE, stated openly. Owner decision, thirteenth batch, ref
     CLEANUP-R4-G1-FU1: the STAFF orders toolbar now carries "Download XLSX"
     beside Reload, so its aligned row holds SIX controls, not the five this
     line pinned before. The vendor's own list is never offered a staff
     sheet and still has five; the OB-24 block at the end proves both. */
  assert.equal(geometry.controls.length,6,`${name}/${width} search, From, To, Filters, Download XLSX and Reload`);
  for(const control of geometry.controls)assert.ok(Math.abs(control.y-geometry.controls[0].y)<1&&Math.abs(control.bottom-geometry.controls[0].bottom)<1,`${name}/${width} ${control.name} leaves the filter row`);
 }
 for(const control of geometry.controls){
  assert.ok(Math.abs(control.height-44)<1,`${name}/${width} ${control.name} height ${control.height}`);
  assert.ok(control.x>=geometry.frame.x-1&&control.right<=geometry.frame.right+1&&control.y>=geometry.frame.y-1&&control.bottom<=geometry.frame.bottom+1,`${name}/${width} control escapes toolbar: ${control.name}`);
 }
 for(let i=0;i<geometry.controls.length;i++)for(let j=i+1;j<geometry.controls.length;j++){
  const a=geometry.controls[i],b=geometry.controls[j];
  assert.ok(Math.min(a.right,b.right)-Math.max(a.x,b.x)<1||Math.min(a.bottom,b.bottom)-Math.max(a.y,b.y)<1,`${name}/${width} controls overlap: ${a.name}/${b.name}`);
  if(Math.abs(a.y-b.y)<20)assert.ok(Math.abs(a.y-b.y)<1,`${name}/${width} controls have different baselines`);
 }
 assert.equal(geometry.overflow,false,`${name}/${width} document overflow`);assert.deepEqual(geometry.clipped,[],`${name}/${width} clipped action labels`);
 return geometry;
};
/* Orders: the search clears and keeps focus, and the Filters popup fits the
   viewport and closes, wherever the bar puts them - on the row from 768px,
   inside the 'Order filters' drawer below that. */
const verifyOrdersFilterBar=async(page,width)=>{
 const phone=width<768;let scope=page.locator('.vnx .app-filter-bar__desktop'),trigger=null;
 if(phone){
  trigger=page.locator('.vnx .app-filter-bar__mobile').getByRole('button',{name:'Order filters',exact:true});
  assert.equal(await page.locator('.vnx .app-filter-bar__desktop').isVisible(),false,`orders/${width} the desktop row is hidden on a phone`);
  await trigger.click();scope=page.getByRole('dialog',{name:'Order filters',exact:true});await scope.waitFor();
  const panel=await scope.locator('.app-filter-drawer__panel').boundingBox();assert.ok(panel.x>=-1&&panel.x+panel.width<=width+1,`orders/${width} filter drawer fits the viewport`);
 }
 const search=scope.getByRole('textbox',{name:'Search orders',exact:true});await search.waitFor();await search.fill('QA');
 await scope.locator('.app-searchbar').getByRole('button',{name:'Clear search',exact:true}).click();
 assert.equal(await search.inputValue(),'');assert.equal(await search.evaluate(el=>el===document.activeElement),true,`orders/${width} search clear restores focus`);
 const filter=scope.getByRole('button',{name:'Filters',exact:true});const dialog=page.getByRole('dialog',{name:'Filter orders',exact:true});
 await filter.click();await dialog.waitFor();
 const bounds=await dialog.boundingBox();assert.ok(bounds.x>=-1&&bounds.x+bounds.width<=width+1,`orders/${width} open filter popup fits viewport`);
 if(!phone){
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  assert.equal(await filter.evaluate(el=>el===document.activeElement),true,`orders/${width} Escape returns focus to filter trigger`);
  await filter.click();await dialog.waitFor();
 }
 await dialog.getByRole('button',{name:'Close filters',exact:true}).click();await dialog.waitFor({state:'hidden'});
 if(phone){
  /* U119: inside the 'Order filters' drawer, Escape closes only the Filters
     popover (the popover's document listener marks the event handled, so the
     drawer's dialog handler skips it); a second Escape closes the drawer. */
  await filter.click();await dialog.waitFor();
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  assert.equal(await scope.isVisible(),true,`orders/${width} Escape on the Filters popover leaves the Order filters drawer open`);
  assert.equal(await filter.evaluate(el=>el===document.activeElement),true,`orders/${width} Escape returns focus to the Filters trigger inside the drawer`);
  await page.keyboard.press('Escape');await scope.waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.activeElement?.closest('.app-filter-bar__mobile')!=null);
  assert.equal(await trigger.evaluate(el=>el===document.activeElement),true,`orders/${width} a second Escape closes the drawer and returns focus to Order filters`);
  report.escapeChecks.push({width,firstEscape:'closed the Filters popover only',secondEscape:'closed the Order filters drawer'});
 }
};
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
    if(url.pathname==='/api/vendors')return route.fulfill({json:{data:[account],counts:{all:1,active:1,inactive:0},pagination:{page:1,perPage:15,pages:1,total:1}}});
    if(url.pathname.includes('/branches/lookup'))return route.fulfill({json:{branches:[{id:1,code:'QA',name:'QA showroom'}]}});
    if(['/api/vendors/products','/api/vendor/products','/api/vendors/orders'].includes(url.pathname))return route.fulfill({json:empty});
    if(url.pathname.endsWith('/stats'))return route.fulfill({json:{counts:{all:0,draft:0,sent:0,completed:0},total_orders:0}});
    return route.fulfill({json:{...empty,rows:[],resources:[],count:0}});
   });
   page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',error=>report.errors.push(error.message));
   page.on('request',request=>{const url=new URL(request.url());if(url.pathname.startsWith('/api/'))calls.push(url);});
   await page.goto(base+entry.url,{waitUntil:'domcontentloaded',timeout:45000});
   if(entry.name==='orders'){
    await page.locator('.vnx .app-filter-bar').waitFor();await page.evaluate(()=>document.fonts.ready);
    const geometry=await verifyGeometry(page,entry.name,width);await verifyOrdersFilterBar(page,width);
    if(width===360||width===1440)await page.locator('.vnx .app-filter-bar').screenshot({path:path.join(output,`vendor-filters-orders-${width}.png`)});
    report.compositions.push({name:entry.name,width,controls:geometry.controls,frame:geometry.frame});await context.close();page=null;continue;
   }
   await page.getByRole('textbox',{name:entry.search,exact:true}).waitFor();
   await page.evaluate(()=>document.fonts.ready);let geometry=await verifyGeometry(page,entry.name,width);
   const search=page.getByRole('textbox',{name:entry.search,exact:true});await search.fill('QA');
   const clearSearch=page.locator('.entity-toolbar__search').getByRole('button',{name:'Clear search',exact:true});await clearSearch.click();
   assert.equal(await search.inputValue(),'');assert.equal(await search.evaluate(el=>el===document.activeElement),true);
   if(entry.name==='catalog'){
    const min=page.getByRole('spinbutton',{name:'Minimum net weight in g',exact:true});const max=page.getByRole('spinbutton',{name:'Maximum net weight in g',exact:true});
    const clear=page.getByRole('button',{name:'Clear the net weight range',exact:true});assert.equal(await clear.isDisabled(),true);const before=await clear.boundingBox();
    await min.fill('1.5');await max.fill('20');await page.waitForFunction(()=>document.querySelector('.vnx-rangefilter__clear')?.disabled===false);
    const after=await clear.boundingBox();assert.ok(Math.abs(before.x-after.x)<1&&Math.abs(before.y-after.y)<1,'Range entry retains clear slot');
    await verifyGeometry(page,entry.name,width);await clear.click();assert.equal(await min.inputValue(),'');assert.equal(await max.inputValue(),'');
    await page.getByRole('combobox',{name:'Filter by category',exact:true}).click();await page.getByRole('option',{name:/Diamond Jewellery/}).click();
    const carat=page.getByRole('spinbutton',{name:'Minimum carat in ct',exact:true});assert.equal(await carat.inputValue(),'');
    const caratRequest=page.waitForRequest(request=>{const url=new URL(request.url());return url.pathname==='/api/vendors/products'&&url.searchParams.get('carat_min')==='0.25'&&url.searchParams.get('carat_max')==='0.75';});
    await carat.fill('0.25');await page.getByRole('spinbutton',{name:'Maximum carat in ct',exact:true}).fill('0.75');await caratRequest;
    await page.waitForFunction(()=>document.querySelector('.vnx-rangefilter__clear')?.disabled===false);
    assert.ok(calls.some(url=>url.pathname==='/api/vendors/products'&&url.searchParams.get('carat_min')==='0.25'&&!url.searchParams.has('net_weight_min')),'Category preserves carat API semantics');
    const selectCategory=async(label,fast=false)=>{
     const picker=page.getByRole('combobox',{name:'Filter by category',exact:true});
     if(fast){await picker.evaluate(el=>el.click());await page.getByRole('option',{name:label,exact:true}).evaluate(el=>el.click());}
     else{await picker.click();await page.getByRole('option',{name:label,exact:true}).click();}
    };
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
    marker=calls.length;const rapidStarted=Date.now();await selectCategory('Diamond Jewellery',true);await selectCategory('Gold Plain',true);
    const roundTrip=page.waitForRequest(request=>{const url=new URL(request.url());return url.pathname==='/api/vendors/products'&&url.searchParams.get('q')==='round-trip';});
    await search.fill('round-trip');const rapidMs=Date.now()-rapidStarted;assert.ok(rapidMs<400,`Round-trip observation must precede debounce settlement (${rapidMs}ms)`);await roundTrip;
    assert.ok(requestsSince(marker).every(url=>!hasBound(url)),'Rapid g/ct/g plus a fresh search cannot revive settled bounds');assert.equal(await min.inputValue(),'');assert.equal(await max.inputValue(),'');
    const fresh=page.waitForRequest(request=>{const url=new URL(request.url());return url.pathname==='/api/vendors/products'&&url.searchParams.get('net_weight_min')==='5.5';});
    await min.fill('5.5');await fresh;assert.equal(await max.inputValue(),'');
    report.rangeChecks.push({width,settledCaratToGrams:'passed',sameUnitPreserved:'passed',rapidRoundTripMs:rapidMs,freshInput:'passed'});
    geometry=await verifyGeometry(page,entry.name,width);
   }
   const filter=page.locator('.entity-toolbar').getByRole('button',{name:entry.name==='my-products'?'More filters':'Filters',exact:true});
   await filter.click();const dialog=page.getByRole('dialog',{name:entry.name==='vendors'?'Filter vendors':entry.name==='orders'?'Filter orders':'Filter products',exact:true});await dialog.waitFor();
   const bounds=await dialog.boundingBox();assert.ok(bounds.x>=-1&&bounds.x+bounds.width<=width+1,'Open filter popup fits viewport');
   await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
   assert.equal(await filter.evaluate(el=>el===document.activeElement),true,'Escape returns focus to filter trigger');
   await filter.click();await dialog.waitFor();await dialog.getByRole('button',{name:'Close filters',exact:true}).click();await dialog.waitFor({state:'hidden'});
   if(entry.name==='vendors'){
    const exportButton=page.getByRole('button',{name:'Export Excel',exact:true});const before=await exportButton.boundingBox();await exportButton.click();
    await page.waitForFunction(()=>document.querySelector('.entity-toolbar .app-button[aria-busy="true"]'));
    const after=await exportButton.boundingBox();assert.ok(Math.abs(before.width-after.width)<1&&Math.abs(before.height-after.height)<1,'Busy export retains geometry');releaseExport();
   }
   if(width===360||width===1440)await page.locator('.vnx .entity-toolbar').screenshot({path:path.join(output,`${rangeOnly?'vendor-range':'vendor-filters'}-${entry.name}-${width}.png`)});
   report.compositions.push({name:entry.name,width,controls:geometry.controls,frame:geometry.frame});await context.close();page=null;
  }
  report.viewports.push(width);process.stdout.write(`Vendor filters ${width} passed\n`);
 }
 /* ─── OB-24: Download XLSX on the orders list ───────────────────────────
    Owner decision, thirteenth batch, ref CLEANUP-R4-G1-FU1. The staff order
    export (GET /api/vendors/orders/export.xlsx, requireExport('staffVendorOrders'))
    was only offered on /vendors/dashboard, which a branch manager, manager or
    floor manager cannot open — although the policy already admits them. It now
    sits on this toolbar in STAFF mode, gated on the page's own vendor check.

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
   await view.locator('.vnx .app-filter-bar').waitFor();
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
   await view.waitForFunction(()=>!document.querySelector('.vnx .app-filter-bar .app-button[aria-busy="true"]'));
   assert.equal(exports.length,1,`one click, one export request (got ${exports.length})`);
   const sent=Object.fromEntries(exports[0].searchParams);
   assert.deepEqual(sent,{status:'sent_to_vendor',date_from:'2026-09-01',date_to:'2026-09-14',vendor_id:'10',branch_id:'1',age_basis:'sent_at',age_min:'8',age_max:'15'},
    'the sheet carries exactly the filters on screen, and no page/perPage (the export is the whole window)');
   assert.deepEqual(writes,[],'the export is a GET; the page still writes nothing');
   await view.locator('.vnx .app-filter-bar').screenshot({path:path.join(output,'vendor-filters-orders-export-1440.png')});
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

 report.checks=[rangeOnly?'catalog range revision at eight widths':'four real vendor toolbar compositions at eight widths (orders on the shared AppFilterBar: one aligned row from 768px, drawer below)','44px control shells and action heights','aligned baselines without overlap or body overflow','range inputs fit their group and keep stable clear position','settled bounds never cross units','same-unit range preserved','rapid unit round-trip cannot revive old bounds','fresh current-unit input works','search clear restores focus','filter popup fits viewport'];
 if(!rangeOnly)report.checks.push('busy export preserves button geometry','phone orders drawer: Escape closes only the Filters popover, a second Escape closes the drawer (U119)',...exportChecks);
 assert.deepEqual(report.errors,[]);await fs.writeFile(path.join(output,`${evidenceName}.json`),JSON.stringify(report,null,2));
}catch(error){report.errors.push(error.message);await fs.writeFile(path.join(output,`${evidenceName}.json`),JSON.stringify(report,null,2));if(page)await page.screenshot({path:path.join(output,`${evidenceName}-failure.png`),fullPage:true}).catch(()=>{});throw error;}
finally{await browser.close();}
