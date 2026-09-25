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
const report={fixtureOnly:true,checks:[],pageErrors:[],requests:[]};
const slugs=['gold-plain','diamond-jewellery','pjws','others'];
const cats=(value,lines=2)=>slugs.map((slug,index)=>({slug,value:value==null?null:index?0:value,pieces:value==null?null:index?0:lines,pct:value>0?index?0:100:null}));
/* 56 showrooms and 56 sub-categories: one more page than PAGINATION_PAGE_SIZE (50), so paging is still exercised. */
const branches=Array.from({length:56},(_,i)=>({branchId:i+1,code:['AA','BB','CC','DD','EE','HH'][i] || `QA${i}`,
 name:i===0?'Synthetic showroom with a deliberately long name for safe truncation':`Synthetic showroom ${i+1}`,
 activeSince:i===3?null:i===4?'2027-01-01':'2024-01-01',coverage:![2,3,4].includes(i),coverageState:i===2?'missing':i===3?'registered':i===4?'not_open':'data_present',
 value:[2,3,4].includes(i)?null:i===5?0:150.25,bills:[2,3,4].includes(i)?null:3,sourceLines:[2,3,4].includes(i)?null:6,pct:[2,3,4].includes(i)?null:0}));
const months=Array.from({length:13},(_,i)=>{const month=new Date(Date.UTC(2025,8+i,1)).toISOString().slice(0,7);const value=month==='2026-04'?250.5:month==='2026-09'?-200.25:null;
return {month,value,bills:value==null?null:2,sourceLines:value==null?null:3,pieces:value==null?null:3,avgTicket:value==null?null:value/2,coverage:value!=null,byCategory:cats(value,3)};}).reverse();
const totals={value:150.25,bills:3,sourceLines:6,pieces:6,avgTicket:50.0833333333,branches:16,observedBranches:13,discount:0};
const empty={rows:[],data:[],total:0,pages:0,page:1,perPage:15};
let mode='success',slowPromise,releaseSlow;
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});
try {
 const context=await browser.newContext({reducedMotion:'reduce'});
 const user={id:999999,role:'super_admin',account_type:'admin',full_name:'Synthetic QA'};
 const prepare=async context=>{
 await context.addInitScript(user=>{localStorage.setItem('sunaar.token','isolated-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(!url.pathname.startsWith('/api'))return url.origin===new URL(base).origin?route.continue():route.abort();
  let data=empty;
  if(url.pathname==='/api/auth/me')data={user};
  if(url.pathname.startsWith('/api/sales/rso/')){
   report.requests.push(Object.fromEntries(url.searchParams));
   if(mode==='slow')await slowPromise;
   if(mode==='error')return route.fulfill({status:503,json:{message:'Synthetic RSO report unavailable'}});
   const codes=(url.searchParams.get('branchCodes') || '').split(',').filter(Boolean);
   const rows=branches.filter(row=>!codes.length || codes.includes(row.code));
   const missing=mode==='missing';
   data={name:'Fixture person',emp_code:42,selection:{valid:mode!=='invalid',branchCodes:codes.length?codes:null},
    showrooms:branches,branches:missing?rows.map(row=>({...row,coverage:false,coverageState:'missing',value:null,bills:null,sourceLines:null,pct:null})):rows,
    currentBranch:missing?null:{code:'AA',name:branches[0].name,lastSaleDate:'2026-09-10',basis:'latest_observed_sale_in_selected_showrooms_on_or_before_end'},
    totals:missing?{value:null,bills:null,sourceLines:null,avgTicket:null,branches:rows.length,observedBranches:0,discount:null}:{...totals,branches:rows.length},
    byCategory:cats(missing?null:150.25,6),trendRange:{from:'2025-09-01',to:'2026-09-13'},
    trend:missing?months.map(row=>({...row,value:null,bills:null,sourceLines:null,pieces:null,avgTicket:null,coverage:false,byCategory:cats(null)})):months,
    trendTotals:missing?{value:null,bills:null,sourceLines:null,byCategory:cats(null)}:{value:50.25,bills:2,sourceLines:6,byCategory:cats(50.25,6)},
    subCategories:missing?[]:Array.from({length:56},(_,i)=>({subcat:`Synthetic rings ${i+1}`,mainCat:'gold-plain',value:150.25,sourceLines:2,bills:2,pct:100})),
    metadata:{completeness:'unverified'}};
  }
  return route.fulfill({status:200,json:data});
 });
 };
 await prepare(context);
 const page=await context.newPage();page.on('pageerror',error=>report.pageErrors.push(error.message));
 const url=`${base}/sales/rso/Fixture-42?from=2025-04-01&to=2026-09-13`;
 const showroom=page.getByRole('region',{name:'Selected showrooms',exact:true});
 const monthly=page.getByRole('region',{name:'Monthly cadence',exact:true});
 const product=page.getByRole('region',{name:'Product contribution',exact:true});
 for(const width of [360,390,430,768,1024,1280,1440,1920]){
  await page.setViewportSize({width,height:900});await page.goto(url);
  await showroom.getByText('Registered · trading date not set',{exact:true}).filter({visible:true}).waitFor();
  await page.evaluate(()=>document.fonts.ready);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Body overflow ${width}`);
  const cards=showroom.locator('.ax-list-card');
  assert.match(await cards.filter({hasText:'CC ·'}).innerText(),/No data/);
  assert.doesNotMatch(await cards.filter({hasText:'CC ·'}).innerText(),/₹0/);
  assert.match(await cards.filter({hasText:'HH ·'}).innerText(),/₹0/);
  assert.match(await page.locator('.rso-detail').innerText(),/Latest observed showroom/);
  await showroom.getByRole('button',{name:'Next page',exact:true}).click();
  await showroom.getByText('QA55 · Synthetic showroom 56',{exact:true}).filter({visible:true}).waitFor();
  await showroom.getByRole('button',{name:'First page',exact:true}).click();
  await monthly.scrollIntoViewIfNeeded();
  assert.match(await page.getByTestId('rso-trend-total').innerText(),/₹50.*2 distinct bills/);
  /* The exact signed decimal is the figure itself now (was a title tooltip). */
  assert.equal((await page.getByTestId('rso-trend-total').locator('strong').innerText()).trim(),'₹50.25');
  const geometry=await monthly.locator('.sales-trend-line-chart').evaluate(chart=>{
   const svg=chart.querySelector('svg'),line=chart.querySelector('[data-trend-line]'),baseline=chart.querySelector('[data-zero-baseline]');
   const points=[...chart.querySelectorAll('circle[tabindex]')].map(point=>({y:Number(point.getAttribute('cy')),label:point.getAttribute('aria-label')}));
   return {path:line.getAttribute('d'),baseline:Number(baseline.getAttribute('y1')),height:Number(svg.getAttribute('height')),points};
  });
  assert.equal(geometry.points.length,2);assert.equal(geometry.path.match(/M/g).length,2);
  assert.ok(geometry.points.some(point=>point.y>geometry.baseline && /200.25/.test(point.label)));
  assert.ok(geometry.points.every(point=>point.y>=16 && point.y<=184));
  await monthly.getByRole('button',{name:'Show monthly breakdown',exact:true}).click();
  const monthCards=monthly.locator('.ax-list-card');
  assert.match(await monthCards.filter({hasText:'Aug 2026'}).innerText(),/No data/);
  /* A month card's head is the disclosure; its body carries the category split. */
  const sepCard=monthCards.filter({hasText:'Sep 2026'});
  const expand=sepCard.locator('button.ax-list-head');
  await expand.focus();await page.keyboard.press('Enter');
  assert.equal(await expand.getAttribute('aria-expanded'),'true');
  await sepCard.locator('.ax-list-actions').waitFor();
  assert.match(await sepCard.locator('.ax-list-actions').innerText(),/Not available/);
  const goldCard=product.locator('.ax-list-card').filter({hasText:'Gold Plain'}).first();
  await goldCard.locator('button.ax-list-head').first().click();
  await goldCard.getByRole('button',{name:'Show sub-categories',exact:true}).click();
  const subcats=product.locator('.rso-subcats');
  await subcats.getByText('Synthetic rings 1',{exact:true}).filter({visible:true}).waitFor();
  await subcats.getByRole('button',{name:'Next page',exact:true}).click();
  await subcats.getByText('Synthetic rings 56',{exact:true}).filter({visible:true}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Expanded overflow ${width}`);
  if([360,1440].includes(width))await monthly.screenshot({path:path.join(output,`rso-detail-${width}.png`)});
  report.checks.push({width,roster:'pass',paging:'pass',missing:'pass',signedGapChart:geometry,expansion:'pass'});
 }
 await page.goto(`${url}&branches=BB,AA`);await monthly.waitFor();
 assert.equal(report.requests.at(-1).branchCodes,'AA,BB');
 const downloading=page.waitForEvent('download');await monthly.getByRole('button',{name:'Export trend CSV',exact:true}).click();
 const download=await downloading;const csv=await fs.readFile(await download.path(),'utf8');
 assert.match(csv,/-200.25/);assert.match(csv,/^\uFEFF?# Report,/);assert.match(csv,/AA, BB/);assert.match(csv,/Synchronization completeness/);
 await page.getByRole('button',{name:'Back to sales',exact:true}).click();
 await page.waitForURL('**/sales/dashboard?**');assert.equal(new URL(page.url()).searchParams.get('branches'),'AA,BB');
 await page.goBack();await monthly.waitFor();assert.equal(report.requests.at(-1).branchCodes,'AA,BB');
 mode='invalid';await page.goto(`${url}&branches=OUTSIDE`);
 await page.getByRole('button',{name:'Reset report selection',exact:true}).waitFor();assert.equal(await monthly.count(),0);
 mode='missing';await page.goto(`${url}&branches=CC`);await monthly.waitFor();
 assert.equal(await page.locator('.ax-stat').filter({has:page.getByText('Sales value',{exact:true})}).locator('.ax-stat-value').innerText(),'No data');
 assert.equal(await monthly.locator('circle[tabindex]').count(),0);assert.match(await monthly.innerText(),/No observed amounts/);
 mode='error';await page.goto(`${url}&branches=ERROR`);await showroom.getByRole('alert').waitFor({timeout:60000});
 assert.equal(await page.getByText('Loading RSO profile…',{exact:true}).count(),0);
 mode='success';await showroom.getByRole('button',{name:'Try again',exact:true}).click();await monthly.waitFor();
 mode='error';await page.getByRole('button',{name:'Refresh report',exact:true}).click();
 await page.locator('.ax-banner').filter({hasText:'Refresh failed'}).filter({hasText:'Previously loaded data remains visible.'}).waitFor({timeout:60000});
 mode='slow';slowPromise=new Promise(resolve=>{releaseSlow=resolve;});await page.goto(`${url}&branches=AA`);
 await showroom.locator('.ax-skel-group').waitFor();
 const before=await showroom.locator('.ax-skel-group').boundingBox();mode='success';releaseSlow();await monthly.waitFor();
 const after=await showroom.locator('.ax-list').first().boundingBox();assert.ok(before.height>0 && after.height>0);
 /* Touch targets: the anvatrix pager grows to 44px under (pointer: coarse), i.e. on a
    touch phone, not by width alone; measure it on an emulated touch phone. */
 {
  const touch=await browser.newContext({reducedMotion:'reduce',viewport:{width:390,height:900},isMobile:true,hasTouch:true});
  await prepare(touch);
  const phone=await touch.newPage();phone.on('pageerror',error=>report.pageErrors.push(error.message));
  await phone.goto(url);
  const phoneShowroom=phone.getByRole('region',{name:'Selected showrooms',exact:true});
  await phoneShowroom.getByText('Registered · trading date not set',{exact:true}).filter({visible:true}).waitFor();
  assert.equal(await phone.evaluate(()=>matchMedia('(pointer: coarse)').matches),true,'the touch phone reports a coarse pointer');
  const bounds=await phoneShowroom.getByRole('button',{name:'Next page',exact:true}).boundingBox();
  assert.ok(bounds.width>=44 && bounds.height>=44,`pager touch target ${bounds.width}x${bounds.height}`);
  report.checks.push({touchPhone:390,pagerTarget:bounds});
  /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi hai"): the RSO
     profile at 360 / 390 / 430 on this touch phone, as opened and with the monthly
     breakdown and a product card's sub-categories open (web/test/helpers/mobile-probe.mjs). */
  const openProfile=async()=>{await phone.goto(url);await phoneShowroom.getByText('Registered · trading date not set',{exact:true}).filter({visible:true}).waitFor();};
  report.phoneLayout=[];
  await sweepPhoneLayout(phone,'/sales/rso/Fixture-42',{results:report.phoneLayout,open:openProfile});
  await sweepPhoneLayout(phone,'/sales/rso/Fixture-42 expanded',{results:report.phoneLayout,open:async()=>{
   await openProfile();
   const phoneMonthly=phone.getByRole('region',{name:'Monthly cadence',exact:true});
   await phoneMonthly.getByRole('button',{name:'Show monthly breakdown',exact:true}).click();
   const phoneProduct=phone.getByRole('region',{name:'Product contribution',exact:true});
   const gold=phoneProduct.locator('.ax-list-card').filter({hasText:'Gold Plain'}).first();
   await gold.locator('button.ax-list-head').first().click();
   await gold.getByRole('button',{name:'Show sub-categories',exact:true}).click();
   await phoneProduct.locator('.rso-subcats').getByText('Synthetic rings 1',{exact:true}).filter({visible:true}).waitFor();
  }});
  await touch.close();
 }
 report.checks.push({scope:'canonical multi selection preserved through back link and browser Back',export:'exact signed decimals and context',states:'invalid, missing, first error, retry, cached refresh failure, loading'});
 assert.deepEqual(report.pageErrors,[]);
 await context.close();
} finally { releaseSlow?.();await browser.close();await fs.writeFile(path.join(output,'rso-detail-browser.json'),JSON.stringify(report,null,2)); }
console.log(JSON.stringify({passed:true,widths:8,checks:report.checks.length}));
