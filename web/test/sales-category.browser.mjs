import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));
const base=process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output=evidenceDir();
const captureOnly=process.env.SUNAAR_QA_CAPTURE_ONLY==='1';
const evidence={fixtureOnly:true,widths:[],requests:[],errors:[],checks:[]};
const showrooms=[{code:'AA',name:'First synthetic showroom with a deliberately long name',activeSince:'2024-01-01'},
 {code:'BB',name:'Second synthetic showroom',activeSince:'2024-01-01'}, {code:'CC',name:'Missing synthetic showroom',activeSince:'2024-01-01'},
 {code:'DD',name:'Registered synthetic showroom',activeSince:null},{code:'EE',name:'Future synthetic showroom',activeSince:'2027-01-01'},
 {code:'HH',name:'Observed zero showroom',activeSince:'2024-01-01'}];
const defaultCodes=['AA','BB','CC','DD','HH'];
const totals={value:123.456,bills:3,sourceLines:6,pieces:6,avgTicket:41.152,discount:0,netWeight:10.125,dmdCarat:0,rsos:1,vendors:16,branches:5,observedBranches:3};
const cats=value=>['gold-plain','diamond-jewellery','pjws','others'].map((slug,i)=>({slug,value:value==null?null:i?0:value,pieces:value==null?null:i?0:6,pct:value>0?i?0:100:null}));
const months=Array.from({length:13},(_,i)=>{const month=new Date(Date.UTC(2025,8+i,1)).toISOString().slice(0,7),value=month==='2026-04'?323.706:month==='2026-09'?-200.25:null;
 return {month,value,bills:value==null?null:2,sourceLines:value==null?null:3,pieces:value==null?null:3,avgTicket:value==null?null:value/2,netWeight:value==null?null:5.125,dmdCarat:value==null?null:0,coverage:value!=null,byCategory:cats(value)};}).reverse();
const trendRange={from:'2025-09-01',to:'2026-09-13'};
const empty={rows:[],data:[],total:0,pages:0,page:1,perPage:50};
const coverage={basis:'observed_records',completeness:'unverified',showrooms:5,observedShowrooms:3,eligibleShowrooms:4,missingShowrooms:1,registeredShowrooms:1,notOpenShowrooms:0};
let mode='success',delay=0;
const selected=url=>{const codes=(url.searchParams.get('branchCodes')||'').split(',').filter(Boolean);return codes.length?showrooms.filter(row=>codes.includes(row.code)):showrooms;};
const branchRows=url=>selected(url).map((row,i)=>{
 const missing=['CC','DD','EE'].includes(row.code),value=missing?null:row.code==='HH'?0:123.456;
 return {...row,key:row.code,branchId:i+1,showroomName:row.name,coverage:!missing,
  coverageState:row.code==='CC'?'missing':row.code==='DD'?'registered':row.code==='EE'?'not_open':'data_present',
  ...totals,value,bills:missing?null:3,sourceLines:missing?null:6,pieces:missing?null:6,avgTicket:missing?null:value/3};
});
const paginate=(rows,url)=>{const q=(url.searchParams.get('q')||'').toLowerCase(),page=Number(url.searchParams.get('page')||1);
 const filtered=q?rows.filter(row=>JSON.stringify(row).toLowerCase().includes(q)):rows;
 return {rows:filtered.slice((page-1)*50,page*50),total:filtered.length,pages:Math.max(1,Math.ceil(filtered.length/50)),page,perPage:50};};
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});
try{
 const context=await browser.newContext({reducedMotion:'reduce'});
 const user={id:999999,role:'super_admin',account_type:'admin',full_name:'Synthetic QA'};
 await context.addInitScript(user=>{localStorage.setItem('sunaar.token','synthetic-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
 const handleRoute=async route=>{
  const url=new URL(route.request().url());
  if(!url.pathname.startsWith('/api'))return url.origin===new URL(base).origin?route.continue():route.abort();
  let data=empty;
  if(url.pathname==='/api/auth/me')data={user};
  if(url.pathname.startsWith('/api/sales/')){
   evidence.requests.push({path:url.pathname,query:Object.fromEntries(url.searchParams)});
   if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
   if(mode==='error'&&url.pathname.startsWith('/api/sales/insights/'))return route.fulfill({status:503,json:{message:'Synthetic category report unavailable'}});
   if(mode==='vendor-error'&&url.pathname==='/api/sales/vendors')return route.fulfill({status:503,json:{message:'Synthetic vendor report unavailable'}});
   const valid=!(url.searchParams.get('branchCodes')||'').includes('OUTSIDE');
   const selection={branchCodes:(url.searchParams.get('branchCodes')||'').split(',').filter(Boolean),valid};
   const rows=valid?branchRows(url):[];
   const reportTotals=mode==='missing'||!valid?Object.fromEntries(Object.keys(totals).map(key=>[key,null])):totals;
   const metadata={source:'sales.v_transactions',completeness:'unverified',category:url.searchParams.get('cat')||url.pathname.split('/').at(-1)};
   if(url.pathname.startsWith('/api/sales/insights/'))data={cat:'gold-plain',range:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},selection,
    showrooms,branches:rows,totals:reportTotals,coverage,trendRange,trend:months,trendTotals:reportTotals,
    karats:[{karat:'22KT',...reportTotals,weight:10.125,pct:100}],customers:[{source:'NEW source label',...reportTotals,pct:100}],metadata};
   else if(url.pathname==='/api/sales/pulse')data={selection,rangeMode:true,thisMtd:{window:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},totals:reportTotals,byCategory:cats(reportTotals.value)},
    lmMtd:{window:{from:'2025-03-01',to:'2026-08-13'},totals:{...totals,value:100}},lyMtd:{window:{from:'2024-04-01',to:'2025-09-13'},totals:{...totals,value:null}},
    comparable:{mom:{branchCount:1,growth:{value:23.456}},yoy:{branchCount:0,growth:{value:null}}}};
   else if(url.pathname==='/api/sales/branches-trend')data={selection,showrooms,trendRange,range:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},
    months:months.map(row=>row.month),monthlyTotals:months,grandTotal:reportTotals,coverage,metadata,
    rows:rows.map(row=>({...row,total:{...row},monthly:row.activeSince===null?[]:months.map(month=>({...month,value:row.coverage?month.value:null,coverage:row.coverage&&month.coverage}))}))};
   else if(url.pathname==='/api/sales/day')data={selection,date:url.searchParams.get('date'),totals:reportTotals,coverage};
   else if(url.pathname==='/api/sales/branches')data={...paginate(rows,url),selection,metadata};
   else if(['/api/sales/vendors','/api/sales/products'].includes(url.pathname)){
    const vendor=url.pathname.endsWith('vendors'),list=valid&&mode!=='empty'?Array.from({length:55},(_,i)=>({...totals,key:`${vendor?'vendor':'product'}-${i}`,name:`Synthetic ${vendor?'vendor':'product'} ${i+1}`,value:i===50?null:123.456,pct:i===50?null:6.25})):[];
    data={...paginate(list,url),selection,metadata};
   }else if(url.pathname==='/api/sales/transactions'){
    const raw=Array.from({length:55},(_,i)=>({source_row_id:`["2026-09-10","OLD","SAME","T-${i}",${i%2?-1:1}]`,source_code:'OLD',unique_bill_id:'2026/1/SAME',branch_code:'AA',
      sale_date:'2026-09-10',invno:'SAME',tagid:`T-${i}`,qty:i%2?-1:1,finalsalepricewithtax:i===50?'-9007199254740993.125':i%2?'-123.456':'123.456',nw:'1.125',dmdwt:'0.000',cat:'Rings',rsoname:'Fixture person-42',vendorname:'Synthetic vendor 1',sourcename:'NEW'}));
    data={...paginate(valid?raw:[],url),selection,metadata};
   }else if(url.pathname.startsWith('/api/sales/branch/')){
    const code=url.pathname.split('/').at(-1),showroom=showrooms.find(row=>row.code===code);
    data={...showroom,coverage:true,coverageState:'data_present',selection:{branchCodes:[code],valid:true},showrooms,totals,byCategory:cats(totals.value),trendRange,trend:months,trendTotals:totals,
     rsos:[{name:'Fixture person',key:'E:42',emp_code:42,...totals,pct:100}],subCategories:[],metadata};
   }else if(url.pathname.startsWith('/api/sales/rso/'))data={name:'Fixture person',emp_code:42,selection,showrooms,totals,branches:rows,byCategory:cats(totals.value),
    currentBranch:{...showrooms[0],lastSaleDate:'2026-09-10'},trend:months,trendRange,trendTotals:totals,subCategories:[],metadata};
  }
  return route.fulfill({status:200,json:data});
 };
 await context.route('**/*',handleRoute);
 const page=await context.newPage();page.on('pageerror',error=>evidence.errors.push(error.message));
 const url=(codes=defaultCodes)=>`${base}/sales/gold-plain?from=2025-04-01&to=2026-09-13&branches=${codes.join(',')}`;
 const region=name=>page.getByRole('region',{name,exact:true});
 const goto=async address=>{await page.goto(address,{waitUntil:'domcontentloaded',timeout:60000});};
 /* A RecordList card: open it by its head disclosure so its body and actions are reachable. */
 const openCard=async card=>{const head=card.locator('button.ax-list-head');if(await head.getAttribute('aria-expanded')!=='true')await head.click();
  assert.equal(await head.getAttribute('aria-expanded'),'true');return card.locator('.ax-list-body');};
 const titled=(scope,title)=>scope.locator('.ax-list-card').filter({has:page.locator('.ax-list-title',{hasText:new RegExp(`^${title}$`)})});
 const widths=process.env.SUNAAR_QA_WIDTHS?process.env.SUNAAR_QA_WIDTHS.split(',').map(Number):[360,390,430,768,1024,1280,1440,1920];
 for(const width of widths){
  await page.setViewportSize({width,height:900});await goto(url());
  await region('Selected category').getByText('10.125',{exact:true}).waitFor();
  await region('Vendor contribution').getByText('Synthetic vendor 1',{exact:true}).filter({visible:true}).waitFor();
  await page.evaluate(()=>document.fonts.ready);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Body overflow ${width}`);
  if(captureOnly){await page.screenshot({path:path.join(output,`sales-category-${width}.png`),animations:'disabled'});evidence.widths.push(width);continue;}
  assert.equal(evidence.requests.filter(row=>row.path==='/api/sales/transactions').length,evidence.rawCount||0,'Raw drill remains lazy');
  const monthly=region('Monthly cadence');
  await monthly.getByRole('button',{name:'Show monthly breakdown',exact:true}).click();
  /* Each month is a disclosure card the keyboard opens; the exact signed amount is printed. */
  const sep=titled(monthly.locator('#sc-month-rows'),'Sep 2026');
  await sep.locator('button.ax-list-head').focus();await page.keyboard.press('Enter');
  assert.equal(await sep.locator('button.ax-list-head').getAttribute('aria-expanded'),'true');
  assert.match(await sep.innerText(),/[−-]₹200\.25(?!\d)/,'Exact signed amount remains available');
  const contextText=await monthly.innerText();assert.match(contextText,/123\.46|123\.5|123/);assert.match(contextText,/No data/);
  await region('Showroom cadence').getByRole('button',{name:'Show showroom breakdown',exact:true}).click();
  await region('Showroom cadence').getByText('Registered · trading date not set',{exact:true}).filter({visible:true}).waitFor();
  const aaBody=await openCard(titled(region('Showroom cadence'),'AA · First synthetic showroom with a deliberately long name'));
  await aaBody.getByRole('button',{name:'Show monthly detail',exact:true}).click();
  await aaBody.getByText('AA monthly sales',{exact:true}).waitFor();
  assert.match(await aaBody.innerText(),/Trading since 01-Jan-2024/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Expanded body overflow ${width}`);
  for(const name of ['Vendor contribution','Product contribution']){
   await region(name).getByRole('button',{name:'Next page',exact:true}).click();
   await region(name).getByText(`Synthetic ${name.startsWith('Vendor')?'vendor':'product'} 51`,{exact:true}).filter({visible:true}).waitFor();
   assert.match(await region(name).innerText(),/No data/);
  }
  await region('Raw sales lines').getByRole('button',{name:'Show raw sales lines',exact:true}).click();
  await region('Raw sales lines').getByText('T-0',{exact:false}).filter({visible:true}).first().waitFor();
  await region('Raw sales lines').getByRole('button',{name:'Next page',exact:true}).click();await region('Raw sales lines').getByText('T-50',{exact:false}).filter({visible:true}).first().waitFor();
  // Retired: pre-batch-18 design (on-screen exact-decimal title for a source amount); the CSV below keeps the exact decimal.
  assert.match(await titled(region('Raw sales lines'),'SAME').filter({hasText:'T-50'}).locator('.ax-list-figure').innerText(),/^[−-]₹/,'the large source amount keeps its sign');
  evidence.rawCount=evidence.requests.filter(row=>row.path==='/api/sales/transactions').length;
  assert.equal(evidence.requests.findLast(row=>row.path==='/api/sales/transactions').query.branchCodes,defaultCodes.join(','));
  assert.equal(evidence.requests.findLast(row=>row.path==='/api/sales/transactions').query.cat,'gold-plain');
  if(width===1440){
   let downloading=page.waitForEvent('download');await region('Raw sales lines').getByRole('button',{name:'Export raw CSV',exact:true}).click();
   let download=await downloading,csv=await fs.readFile(await download.path(),'utf8');assert.match(csv,/-123\.456/);assert.match(csv,/^\uFEFF?# Report,/);assert.match(csv,/-9007199254740993\.125/);assert.match(csv,/source_row_id/);assert.match(csv,/gold-plain/);assert.match(csv,/AA, BB, CC, DD, HH/);
   evidence.rawCount=evidence.requests.filter(row=>row.path==='/api/sales/transactions').length;
   downloading=page.waitForEvent('download');await region('Showroom cadence').getByRole('button',{name:'Export showroom CSV',exact:true}).click();
   download=await downloading;csv=await fs.readFile(await download.path(),'utf8');assert.match(csv,/123\.456/);assert.match(csv,/^\uFEFF?# Report,/);assert.match(csv,/registered/);assert.match(csv,/2025-09-01/);
  }
  await (await openCard(titled(region('Showroom cadence'),'AA · First synthetic showroom with a deliberately long name'))).getByRole('button',{name:'Open showroom',exact:true}).click();await page.waitForURL('**/sales/branch/AA?**');
  await region('Showroom coverage').locator('.ax-list-meta').getByText('Sales records observed',{exact:true}).waitFor();
  assert.equal(evidence.requests.findLast(row=>row.path==='/api/sales/branch/AA').query.cat,'gold-plain');
  assert.match(await page.locator('h1').innerText(),/Gold Plain/);
  await (await openCard(region('RSO contribution').locator('.ax-list-card').first())).getByRole('button',{name:'Open RSO profile',exact:true}).click();await page.waitForURL('**/sales/rso/**');
  await page.locator('.rso-detail-title .rso-detail-title__code').waitFor();
  assert.equal(evidence.requests.findLast(row=>row.path.startsWith('/api/sales/rso/')).query.cat,'gold-plain');
  assert.equal(evidence.requests.findLast(row=>row.path.startsWith('/api/sales/rso/')).query.branchCodes,'AA');
  await page.getByRole('button',{name:'Back to sales',exact:true}).click();await page.waitForURL('**/sales/gold-plain?**');
  assert.equal(new URL(page.url()).searchParams.get('branches'),defaultCodes.join(','));
  await region('Selected category').getByText('10.125',{exact:true}).waitFor();
  if([360,1440].includes(width))await page.screenshot({path:path.join(output,`sales-category-${width}.png`),animations:'disabled'});
  evidence.widths.push(width);
 }
 if(!captureOnly){
 await page.setViewportSize({width:1440,height:900});await goto(url(['OUTSIDE']));await page.getByText(/One or more selected showrooms are unavailable/).waitFor();assert.equal(await region('Period comparison').count(),0);
 mode='error';await goto(url(['CC']));await region('Selected category').getByRole('alert').waitFor({timeout:60000});mode='success';await region('Selected category').getByRole('button',{name:'Retry',exact:true}).click();await region('Selected category').getByText('10.125',{exact:true}).waitFor();
 mode='vendor-error';await region('Vendor contribution').getByRole('button',{name:'Refresh vendors',exact:true}).click();await region('Vendor contribution').getByText('Refresh failed',{exact:true}).waitFor({timeout:60000});
 assert.ok(await region('Vendor contribution').getByText('Synthetic vendor 1',{exact:true}).count());mode='success';await region('Vendor contribution').getByRole('button',{name:'Try again',exact:true}).click();
 mode='empty';await goto(url(['EE']));await region('Vendor contribution').getByText('No matching vendor contributions',{exact:true}).waitFor();
 mode='missing';await goto(url(['DD']));await region('Selected category').getByText('No data',{exact:true}).first().waitFor();
 mode='success';delay=1500;await goto(url(['HH']));await region('Selected category').locator('.ax-skel-group').first().waitFor();
 assert.doesNotMatch(await region('Selected category').innerText(),/₹0(?![.\d])/,'the loading shell never shows a zero');
 await region('Selected category').getByText('10.125',{exact:true}).waitFor();delay=0;
 /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi hai"): the category
    report at 360 / 390 / 430 on a touch screen, as opened and with the monthly and showroom
    breakdowns and the raw lines shown (web/test/helpers/mobile-probe.mjs). */
 {
  const touch=await browser.newContext({reducedMotion:'reduce',hasTouch:true});
  await touch.addInitScript(user=>{localStorage.setItem('sunaar.token','synthetic-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
  await touch.route('**/*',handleRoute);
  const phone=await touch.newPage();phone.on('pageerror',error=>evidence.errors.push(`phone: ${error.message}`));
  const phoneRegion=name=>phone.getByRole('region',{name,exact:true});
  const openReport=async()=>{await phone.goto(url(),{waitUntil:'domcontentloaded',timeout:60000});
   await phoneRegion('Selected category').getByText('10.125',{exact:true}).waitFor();
   await phoneRegion('Vendor contribution').getByText('Synthetic vendor 1',{exact:true}).filter({visible:true}).waitFor();};
  evidence.phoneLayout=[];
  await sweepPhoneLayout(phone,'/sales/gold-plain',{results:evidence.phoneLayout,open:openReport});
  await sweepPhoneLayout(phone,'/sales/gold-plain expanded',{results:evidence.phoneLayout,open:async()=>{
   await openReport();
   await phoneRegion('Monthly cadence').getByRole('button',{name:'Show monthly breakdown',exact:true}).click();
   await phoneRegion('Showroom cadence').getByRole('button',{name:'Show showroom breakdown',exact:true}).click();
   await phoneRegion('Showroom cadence').getByText('Registered · trading date not set',{exact:true}).filter({visible:true}).waitFor();
   await phoneRegion('Raw sales lines').getByRole('button',{name:'Show raw sales lines',exact:true}).click();
   await phoneRegion('Raw sales lines').getByText('T-0',{exact:false}).filter({visible:true}).first().waitFor();
  }});
  await touch.close();
 }
 evidence.checks=['eight-width geometry','source exact/null values','fixed50 entity/raw pagination','null-gap/signed charts','registered/missing/zero roster','keyboard expansion','lazy raw drill','complete scoped CSV','category/showroom/RSO origin navigation','invalid selection','initial error/retry','cached refresh failure','empty contributions','unavailable amounts','loading shell','exact large raw decimal tooltip'];
 }
 assert.deepEqual(evidence.errors,[]);evidence.passed=true;await context.close();
}finally{await browser.close();await fs.writeFile(path.join(output,captureOnly?'sales-category-visual.json':'sales-category-browser.json'),JSON.stringify(evidence,null,2));}
console.log(JSON.stringify({passed:true,widths:evidence.widths.length}));
