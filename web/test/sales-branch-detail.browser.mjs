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
const evidence={fixtureOnly:true,widths:[],requests:[],errors:[]};
const slugs=['gold-plain','diamond-jewellery','pjws','others'];
const cats=value=>slugs.map((slug,i)=>({slug,value:value==null?null:i?0:value,pieces:value==null?null:i?0:6,pct:value>0?i?0:100:null}));
const showrooms=[{code:'AA',name:'A synthetic showroom with a long name to verify layout',activeSince:'2024-01-01'},
 {code:'BB',name:'Second synthetic showroom',activeSince:'2024-01-01'}, {code:'CC',name:'Missing synthetic showroom',activeSince:'2024-01-01'},
 {code:'DD',name:'Registered synthetic showroom',activeSince:null},{code:'EE',name:'Future synthetic showroom',activeSince:'2027-01-01'},
 {code:'HH',name:'Observed zero showroom',activeSince:'2024-01-01'}];
const totals={value:150.25,bills:3,sourceLines:6,pieces:6,avgTicket:50.0833333,rsos:16,vendors:2,discount:0};
const months=Array.from({length:13},(_,i)=>{const month=new Date(Date.UTC(2025,8+i,1)).toISOString().slice(0,7),value=month==='2026-04'?250.5:month==='2026-09'?-200.25:null;
 return {month,value,bills:value==null?null:2,sourceLines:value==null?null:3,pieces:value==null?null:3,avgTicket:value==null?null:value/2,coverage:value!=null,byCategory:cats(value)};}).reverse();
const rsos=Array.from({length:51},(_,i)=>({...totals,key:`E:${i?100+i:42}`,emp_code:i?100+i:42,name:`Fixture person ${i+1}`,pct:10}));
const products=Array.from({length:51},(_,i)=>({subcat:`Synthetic rings ${i+1}`,mainCat:'gold-plain',value:150.25,bills:3,sourceLines:6,pct:100}));
const empty={rows:[],data:[],total:0,pages:0,page:1,perPage:50};
/* BILLS (owner decision 20-Sep, batch 10): 55 real sale bills, so the canonical
   fixed 50 gives a second page. Bill 8 carries an unknown amount, which must
   read "No data" and never a zero. Bill 6 has no RSO on its lines. */
const billRows=Array.from({length:55},(_,i)=>({
 billId:`2026/1/INV-${100+i}`,invno:`INV-${100+i}`,
 saleDate:`2026-09-${String(1+(i%13)).padStart(2,'0')}`,lastSaleDate:`2026-09-${String(1+(i%13)).padStart(2,'0')}`,
 lines:(i%4)+1,returnLines:i===3?1:0,value:i===7?null:1000+i*25,discount:i===7?null:i*5,
 netWeight:null,dmdCarat:null,categories:i%3===0?2:1,mainCategory:['gold-plain','diamond-jewellery','pjws'][i%3],
 rsoName:i===5?null:`Fixture person ${(i%4)+1}`,rsoEmpCode:i===5?null:100+(i%4),vendors:1}));
const billsPayload=(code,query)=>{
 const term=String(query.q||'').trim().toUpperCase();
 const bucket=query.bucket||null;
 let rows=billRows.filter(row=>(!term||row.invno.toUpperCase().includes(term)||String(row.rsoName||'').toUpperCase().includes(term))
  &&(!bucket||row.mainCategory===bucket));
 const sort=query.sortBy||'date_desc';
 if(sort==='value_desc')rows=[...rows].sort((a,b)=>(b.value??-Infinity)-(a.value??-Infinity));
 if(sort==='value_asc')rows=[...rows].sort((a,b)=>(a.value??Infinity)-(b.value??Infinity));
 if(sort==='bill_asc')rows=[...rows].sort((a,b)=>a.invno.localeCompare(b.invno));
 const all=query.all==='1',total=rows.length,pages=Math.max(1,Math.ceil(total/50));
 const page=Math.min(Math.max(1,Number(query.page)||1),pages);
 const known=rows.every(row=>row.value!=null);
 return {range:{from:query.from,to:query.to},code,name:'A synthetic showroom with a long name to verify layout',
  page:all?1:page,perPage:50,total,pages:all?1:pages,sortBy:sort,sortLabel:'Bill date, newest first',
  query:term,bucket,category:query.cat||null,truncated:false,
  matchedTotals:{bills:total,value:known?rows.reduce((sum,row)=>sum+row.value,0):null,
   discount:known?rows.reduce((sum,row)=>sum+(row.discount||0),0):null,
   lines:rows.reduce((sum,row)=>sum+row.lines,0)},
  rows:all?rows:rows.slice((page-1)*50,page*50),
  selection:{branchCodes:[code],valid:true},
  metadata:{source:'sales.v_transactions',billRule:'only_real_sale_bills_oq14_blank_invoice_excluded',containsCustomerIdentity:false}};
};
let mode='success';
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});
try{
 const context=await browser.newContext({reducedMotion:'reduce'});
 const user={id:999999,role:'super_admin',account_type:'admin',full_name:'Synthetic QA'};
 await context.addInitScript(user=>{localStorage.setItem('sunaar.token','synthetic-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
 const handleRoute=async route=>{
  const url=new URL(route.request().url());
  if(!url.pathname.startsWith('/api'))return url.origin===new URL(base).origin?route.continue():route.abort();
  let data=empty;if(url.pathname==='/api/auth/me')data={user};
  if(/^\/api\/sales\/branch\/[^/]+\/bills$/.test(url.pathname)){
   const code=decodeURIComponent(url.pathname.split('/').at(-2));
   const query=Object.fromEntries(url.searchParams);
   evidence.requests.push({type:'bills',code,query});
   if(mode==='error')return route.fulfill({status:503,json:{message:'Synthetic bills unavailable'}});
   return route.fulfill({status:200,json:billsPayload(code,query)});
  }
  if(url.pathname.startsWith('/api/sales/branch/')){
   const code=decodeURIComponent(url.pathname.split('/').at(-1));evidence.requests.push({type:'branch',code,query:Object.fromEntries(url.searchParams)});
   if(mode==='error')return route.fulfill({status:503,json:{message:'Synthetic showroom report unavailable'}});
   const showroom=showrooms.find(row=>row.code===code)||{code,name:'Unavailable showroom',activeSince:null};
   const missing=['CC','DD','EE'].includes(code),value=missing?null:code==='HH'?0:150.25;
   data={...showroom,coverageState:code==='CC'?'missing':code==='DD'?'registered':code==='EE'?'not_open':'data_present',coverage:!missing,
    selection:{branchCodes:[code],valid:code!=='OUTSIDE'},showrooms,totals:missing?{value:null,bills:null,sourceLines:null,rsos:null,vendors:null,discount:null}: {...totals,value,avgTicket:code==='HH'?0:totals.avgTicket},
    byCategory:cats(value),trendRange:{from:'2025-09-01',to:'2026-09-13'},
    trend:['DD','EE'].includes(code)?[]:missing?months.map(row=>({...row,value:null,bills:null,sourceLines:null,coverage:false,byCategory:cats(null)})):months,
    trendTotals:missing?{value:null,bills:null,sourceLines:null,byCategory:cats(null)}:{value:50.25,bills:2,sourceLines:6,byCategory:cats(50.25)},
    rsos:missing?[]:rsos,subCategories:missing?[]:products,metadata:{completeness:'unverified'}};
  }
  if(url.pathname.startsWith('/api/sales/rso/')){
   evidence.requests.push({type:'rso',query:Object.fromEntries(url.searchParams)});
   data={name:'Fixture person 1',emp_code:42,selection:{valid:true,branchCodes:['AA']},showrooms,
    branches:[{branchId:1,...showrooms[0],coverage:true,coverageState:'data_present',...totals}],totals:{...totals,branches:1,observedBranches:1},
    byCategory:cats(150.25),currentBranch:{...showrooms[0],lastSaleDate:'2026-09-10'},trend:months,
    trendRange:{from:'2025-09-01',to:'2026-09-13'},trendTotals:{value:50.25,bills:2,sourceLines:6,byCategory:cats(50.25)},subCategories:products};
  }
  return route.fulfill({status:200,json:data});
 };
 await context.route('**/*',handleRoute);
 const page=await context.newPage();page.on('pageerror',error=>evidence.errors.push(error.message));
 const url=code=>`${base}/sales/branch/${code}?from=2025-04-01&to=2026-09-13&branches=${code}&originBranches=AA,BB`;
 const coverage=page.getByRole('region',{name:'Showroom coverage',exact:true});
 const monthly=page.getByRole('region',{name:'Monthly cadence',exact:true});
 const rso=page.getByRole('region',{name:'RSO contribution',exact:true});
 const product=page.getByRole('region',{name:'Product contribution',exact:true});
 /* The coverage state is the card head's meta line (the collapsed facts repeat it). */
 const coverageState=text=>coverage.locator('.ax-list-meta').getByText(text,{exact:true});
 /* A RecordList card: open it by its head disclosure so its actions are reachable. */
 const openCard=async card=>{const head=card.locator('button.ax-list-head');if(await head.getAttribute('aria-expanded')!=='true')await head.click();
  await card.locator('.ax-list-body').waitFor();assert.equal(await head.getAttribute('aria-expanded'),'true');return card.locator('.ax-list-body');};
 for(const width of (process.env.SUNAAR_QA_WIDTHS ? process.env.SUNAAR_QA_WIDTHS.split(',').map(Number) : [360,390,430,768,1024,1280,1440,1920])){
  await page.setViewportSize({width,height:900});await page.goto(url('AA'));await coverageState('Sales records observed').waitFor();
  await page.evaluate(()=>document.fonts.ready);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Overflow ${width}`);
  if(captureOnly){
   await page.screenshot({path:path.join(output,`sales-branch-detail-${width}.png`),animations:'disabled',timeout:15000});
   evidence.widths.push(width);continue;
  }
  await rso.getByRole('button',{name:'Next page',exact:true}).click();await rso.getByText(/Fixture person 51/).filter({visible:true}).waitFor();
  await rso.getByRole('button',{name:'First page',exact:true}).click();
  await product.getByRole('button',{name:'Next page',exact:true}).click();await product.getByText('Synthetic rings 51',{exact:true}).filter({visible:true}).waitFor();
  assert.match(await page.getByTestId('branch-trend-total').innerText(),/2 distinct bills/);
  /* The context total is printed exactly (₹50.25), never rounded away. */
  assert.match(await page.getByTestId('branch-trend-total').innerText(),/₹50\.25(?!\d)/);
  await monthly.getByRole('button',{name:'Show monthly breakdown',exact:true}).click();
  /* Each month is a disclosure card; the keyboard opens it and its body carries the category split. */
  const sep=monthly.locator('#branch-month-rows .ax-list-card').filter({has:page.locator('.ax-list-title',{hasText:/^Sep 2026$/})});
  await sep.locator('button.ax-list-head').focus();await page.keyboard.press('Enter');
  assert.equal(await sep.locator('button.ax-list-head').getAttribute('aria-expanded'),'true');
  assert.match(await sep.locator('.ax-list-body').innerText(),/Not available/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Expanded overflow ${width}`);
  await (await openCard(rso.locator('.ax-list-card').first())).getByRole('button',{name:'Open RSO profile',exact:true}).click();
  await page.waitForURL('**/sales/rso/**');await page.locator('.rso-detail-title .rso-detail-title__code').waitFor();
  assert.equal(await page.locator('.rso-detail-title .rso-detail-title__code').innerText(),'42');
  const titleBounds=await page.locator('.rso-detail-title').boundingBox();assert.ok(titleBounds.x>=0 && titleBounds.x+titleBounds.width<=width);
  assert.equal(evidence.requests.findLast(row=>row.type==='rso').query.branchCodes,'AA');
  await page.getByRole('button',{name:'Back to sales',exact:true}).click();await page.waitForURL('**/sales/dashboard?**');
  assert.equal(new URL(page.url()).searchParams.get('branches'),'AA,BB');
  evidence.widths.push(width);
 }
 if(!captureOnly){
 await page.goto(url('AA'));await coverageState('Sales records observed').waitFor();
 const initial=evidence.requests.length;
 const picker=page.getByRole('combobox',{name:'Showroom',exact:true});await picker.click();
 await page.getByRole('option',{name:/Second synthetic showroom/}).click();
 assert.equal(evidence.requests.length,initial,'Draft single selection must not refetch');assert.equal(new URL(page.url()).pathname,'/sales/branch/AA');
 await page.getByRole('button',{name:'Apply filters',exact:true}).click();await page.waitForURL('**/sales/branch/BB?**');
 await coverage.locator('.ax-list-title').getByText('BB · Second synthetic showroom',{exact:true}).waitFor();
 assert.equal(evidence.requests.at(-1).code,'BB');assert.equal(new URL(page.url()).searchParams.get('originBranches'),'AA,BB');
 await page.getByRole('button',{name:'Reset filters',exact:true}).click();
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
 await page.waitForURL(u=>u.searchParams.get('to')===today && u.searchParams.get('from')===`${today.slice(0,7)}-01`);
 assert.equal(new URL(page.url()).pathname,'/sales/branch/BB');assert.equal(new URL(page.url()).searchParams.get('branches'),'BB');
 const downloading=page.waitForEvent('download');await monthly.getByRole('button',{name:'Export trend CSV',exact:true}).click();
 const download=await downloading,csv=await fs.readFile(await download.path(),'utf8');assert.match(csv,/-200.25/);assert.match(csv,/^\uFEFF?# Report,/);assert.match(csv,/Showroom/);assert.match(csv,/BB/);
 await page.goto(url('CC'));await coverageState('No observed sales').waitFor();
 assert.equal(await page.locator('.ax-stat').filter({has:page.getByText('Sales value',{exact:true})}).locator('.ax-stat-value').innerText(),'No data');
 await page.goto(url('HH'));await coverageState('Sales records observed').waitFor();
 assert.equal(await page.locator('.ax-stat').filter({has:page.getByText('Sales value',{exact:true})}).locator('.ax-stat-value').innerText(),'₹0');
 await page.goto(url('DD'));await coverageState('Registered · trading date not set').waitFor();assert.equal(await monthly.locator('circle[tabindex]').count(),0);
 await page.goto(url('OUTSIDE'));await page.getByText('This showroom is unavailable or outside your access. Choose an authorized showroom in the report filters.',{exact:true}).waitFor();assert.equal(await monthly.count(),0);
 mode='error';await page.goto(url('ERROR'));await coverage.getByRole('alert').waitFor({timeout:60000});mode='success';await coverage.getByRole('button',{name:'Try again',exact:true}).click();await monthly.waitFor();
 /* BILLS section + the Main Dashboard drill-through (owner batch 10). The
    dashboard's "Open N MTD bills" link lands here with the showroom and the MTD
    window in the URL and #branch-bills as the hash, so this is exactly that
    navigation. Everything below proves the section is SERVER-driven: the
    search, the category filter, the sort and the page go to
    /sales/branch/:code/bills and the rows come back already filtered, sorted
    and cut to the canonical 15. */
 await page.setViewportSize({width:1440,height:900});
 await page.goto(`${base}/sales/branch/AA?from=2026-09-01&to=2026-09-13&branches=AA#branch-bills`);
 const billsSection=page.getByRole('region',{name:'Bills',exact:true});
 await billsSection.waitFor();
 await billsSection.getByText('INV-100',{exact:true}).waitFor();
 const firstBills=evidence.requests.findLast(row=>row.type==='bills');
 assert.equal(firstBills.code,'AA','the drill-through carries the showroom');
 assert.equal(firstBills.query.from,'2026-09-01','and the window it was opened for');
 assert.equal(firstBills.query.to,'2026-09-13');
 assert.equal(firstBills.query.sortBy,'date_desc');
 assert.equal(firstBills.query.page,'1');
 /* The drill-through brings the section into view instead of landing at the
    top of the page, because a router navigation never parses the hash. */
 const sectionTop=(await billsSection.boundingBox()).y;
 assert.ok(sectionTop>-200 && sectionTop<900,`the bills drill brings the section into view (top ${sectionTop})`);
 assert.ok((await page.getByRole('region',{name:'Showroom coverage',exact:true}).boundingBox()).y<0,
  'and it really scrolled: the first section is above the viewport');
 assert.equal(await billsSection.locator('.ax-list-card').count(),50,'the canonical fixed 50 rows');
 assert.match(await page.getByTestId('branch-bills-total').innerText(),/55 bills/);
 /* An unknown bill amount reads its reason, never a zero. */
 const unknownBill=billsSection.locator('.ax-list-card').filter({hasText:'INV-107'});
 const unknownText=await unknownBill.innerText();
 assert.match(unknownText,/No data/,'an unknown bill amount says so');
 assert.doesNotMatch(unknownText,/₹\s*0(?![.\d])/,'and is never shown as ₹0');
 /* A real zero is still a zero: the first bill's discount IS 0. */
 assert.match(await billsSection.locator('.ax-list-card').filter({hasText:'INV-100'}).innerText(),/₹0/);
 /* Page 2 is a SERVER page: the request carries page=2 and the remaining 5 bills arrive. */
 await billsSection.getByRole('button',{name:'Next page',exact:true}).click();
 await billsSection.getByText('INV-150',{exact:true}).waitFor();
 assert.equal(evidence.requests.findLast(row=>row.type==='bills').query.page,'2');
 assert.equal(await billsSection.locator('.ax-list-card').count(),5,'the last page holds the remaining bills');
 /* The sort is the SERVER's: the request carries it and the order changes. */
 await page.getByRole('combobox',{name:'Sort bills',exact:true}).click();
 await page.getByRole('option',{name:'Bill value, high to low',exact:true}).click();
 await billsSection.getByText('INV-154',{exact:true}).first().waitFor();
 const sorted=evidence.requests.findLast(row=>row.type==='bills');
 assert.equal(sorted.query.sortBy,'value_desc');
 assert.equal(sorted.query.page,'1','a new sort returns to page 1');
 /* The category filter is the SERVER's too, and keeps whole bills. */
 await page.getByRole('combobox',{name:'Bills containing category',exact:true}).click();
 await page.getByRole('option',{name:'Diamond',exact:true}).click();
 await page.waitForFunction(()=>document.querySelectorAll('#branch-bills .ax-list-card').length>0);
 const bucketed=evidence.requests.findLast(row=>row.type==='bills');
 assert.equal(bucketed.query.bucket,'diamond-jewellery');
 /* 55 bills, every third one diamond-led: 18 match, and bill 8's unknown amount keeps the matched total unknown. */
 assert.match(await page.getByTestId('branch-bills-total').innerText(),/No data · 18 bills/);
 await page.getByRole('combobox',{name:'Bills containing category',exact:true}).click();
 await page.getByRole('option',{name:'Every category',exact:true}).click();
 /* The search is the SERVER's: it is debounced into the request, never a
    browser-side filter of the visible page. */
 await billsSection.getByRole('searchbox',{name:'Search bills',exact:true}).fill('INV-11');
 await page.waitForFunction(()=>document.querySelectorAll('#branch-bills .ax-list-card').length===10);
 const searched=evidence.requests.findLast(row=>row.type==='bills');
 assert.equal(searched.q,undefined);
 assert.equal(searched.query.q,'INV-11');
 assert.match(await page.getByTestId('branch-bills-total').innerText(),/10 bills/);
 /* Export rights are the view's, because the export reads the SAME endpoint
    with all=1; the file opens with the '# ...' preamble and states its filters. */
 const billsDownload=page.waitForEvent('download');
 await billsSection.getByRole('button',{name:'Export bills CSV',exact:true}).click();
 const billsFile=await billsDownload,billsCsv=await fs.readFile(await billsFile.path(),'utf8');
 const exportRequest=evidence.requests.findLast(row=>row.type==='bills');
 assert.equal(exportRequest.query.all,'1','the export is the same read without the page window');
 assert.equal(exportRequest.query.q,'INV-11','and carries exactly the filters on screen');
 assert.match(billsCsv,/^﻿?# Report,Showroom bills/);
 assert.match(billsCsv,/# Filter: Date range,2026-09-01 to 2026-09-13/);
 assert.match(billsCsv,/# Bill rule,Only real sale bills/);
 assert.match(billsCsv,/# Rows,10/);
 assert.match(billsCsv,/Invoice no,Bill date,RSO/);
 assert.match(billsCsv,/INV-110/);
 /* A failed bills read is the section's own error, with its own retry; the
    rest of the showroom report is unaffected. */
 mode='error';
 await billsSection.getByRole('searchbox',{name:'Search bills',exact:true}).fill('INV-1');
 await billsSection.getByRole('alert').first().waitFor({timeout:60000});
 assert.ok(await page.getByRole('region',{name:'Category contribution',exact:true}).isVisible(),
  'one failed bills read never hides the rest of the report');
 mode='success';
 await billsSection.getByRole('button',{name:/Try again|Retry/,exact:false}).first().click();
 await page.waitForFunction(()=>document.querySelectorAll('#branch-bills .ax-list-card').length===50);
 evidence.bills={rows:55,pageSize:50,serverFilters:['q','bucket','sortBy','page'],exportEqualsView:true};
 evidence.states=['missing','observed zero','registered','unauthorized','error','retry','bills'];
 /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi hai"): the showroom
    report at 360 / 390 / 430 on a touch screen, as opened and with the monthly breakdown
    and the first RSO card open (web/test/helpers/mobile-probe.mjs). */
 {
  const touch=await browser.newContext({reducedMotion:'reduce',hasTouch:true});
  await touch.addInitScript(user=>{localStorage.setItem('sunaar.token','synthetic-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
  await touch.route('**/*',handleRoute);
  const phone=await touch.newPage();phone.on('pageerror',error=>evidence.errors.push(`phone: ${error.message}`));
  const phoneRegion=name=>phone.getByRole('region',{name,exact:true});
  const openReport=async()=>{await phone.goto(url('AA'));await phoneRegion('Showroom coverage').locator('.ax-list-meta').getByText('Sales records observed',{exact:true}).waitFor();
   await phone.getByRole('region',{name:'Bills',exact:true}).getByText('INV-100',{exact:true}).waitFor();};
  evidence.phoneLayout=[];
  await sweepPhoneLayout(phone,'/sales/branch/AA',{results:evidence.phoneLayout,open:openReport});
  await sweepPhoneLayout(phone,'/sales/branch/AA expanded',{results:evidence.phoneLayout,open:async()=>{
   await openReport();
   await phoneRegion('Monthly cadence').getByRole('button',{name:'Show monthly breakdown',exact:true}).click();
   await phoneRegion('Monthly cadence').locator('#branch-month-rows .ax-list-card').first().waitFor();
   const first=phoneRegion('RSO contribution').locator('.ax-list-card').first();
   await first.locator('button.ax-list-head').click();await first.getByRole('button',{name:'Open RSO profile',exact:true}).waitFor();
  }});
  /* A phone applies the report filters from the bar: Apply filters was hidden under 768px (a rule
     left from the old filter drawer), so a showroom picked in the Filters sheet could never be applied. */
  await phone.setViewportSize({width:360,height:780});await openReport();
  await phone.locator('.ax-fab').click();
  const sheet=phone.getByRole('dialog',{name:'Filters',exact:true});await sheet.waitFor();
  await sheet.getByRole('combobox',{name:'Showroom',exact:true}).click();
  await phone.getByRole('option',{name:/Second synthetic showroom/}).click();
  await sheet.getByRole('button',{name:'Done',exact:true}).click();await sheet.waitFor({state:'detached'});
  await phone.getByRole('button',{name:'Apply filters',exact:true}).click();await phone.waitForURL('**/sales/branch/BB?**');
  await phoneRegion('Showroom coverage').locator('.ax-list-title').getByText('BB · Second synthetic showroom',{exact:true}).waitFor();
  evidence.phoneApply='pass';
  await touch.close();
 }
 }
 assert.deepEqual(evidence.errors,[]);evidence.passed=true;
 await context.close();
}finally{await browser.close();await fs.writeFile(path.join(output,captureOnly?'sales-branch-detail-visual.json':'sales-branch-detail-browser.json'),JSON.stringify(evidence,null,2));}
console.log(JSON.stringify({passed:true,widths:evidence.widths.length}));
