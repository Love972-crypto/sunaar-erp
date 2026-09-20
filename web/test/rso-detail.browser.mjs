import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));
const base=process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output=evidenceDir();
const report={fixtureOnly:true,checks:[],pageErrors:[],requests:[]};
const slugs=['gold-plain','diamond-jewellery','pjws','others'];
const cats=(value,lines=2)=>slugs.map((slug,index)=>({slug,value:value==null?null:index?0:value,pieces:value==null?null:index?0:lines,pct:value>0?index?0:100:null}));
const branches=Array.from({length:16},(_,i)=>({branchId:i+1,code:['AA','BB','CC','DD','EE','HH'][i] || `QA${i}`,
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
    subCategories:missing?[]:Array.from({length:16},(_,i)=>({subcat:`Synthetic rings ${i+1}`,mainCat:'gold-plain',value:150.25,sourceLines:2,bills:2,pct:100})),
    metadata:{completeness:'unverified'}};
  }
  return route.fulfill({status:200,json:data});
 });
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
  const cards=width<768?showroom.locator('.mobile-data-card'):showroom.getByRole('row');
  assert.match(await cards.filter({hasText:'CC ·'}).innerText(),/No data/);
  assert.doesNotMatch(await cards.filter({hasText:'CC ·'}).innerText(),/₹0/);
  assert.match(await cards.filter({hasText:'HH ·'}).innerText(),/₹0/);
  assert.match(await page.locator('.rso-detail').innerText(),/Latest observed showroom/);
  await showroom.getByRole('button',{name:'Next page',exact:true}).click();
  await showroom.getByText('QA15 · Synthetic showroom 16',{exact:true}).filter({visible:true}).waitFor();
  await showroom.getByRole('button',{name:'First page',exact:true}).click();
  await monthly.scrollIntoViewIfNeeded();
  assert.match(await page.getByTestId('rso-trend-total').innerText(),/₹50.*2 distinct bills/);
  assert.equal(await page.getByTestId('rso-trend-total').locator('[title]').getAttribute('title'),'₹50.25');
  const geometry=await monthly.locator('.sales-trend-line-chart').evaluate(chart=>{
   const svg=chart.querySelector('svg'),line=chart.querySelector('[data-trend-line]'),baseline=chart.querySelector('[data-zero-baseline]');
   const points=[...chart.querySelectorAll('circle[tabindex]')].map(point=>({y:Number(point.getAttribute('cy')),label:point.getAttribute('aria-label')}));
   return {path:line.getAttribute('d'),baseline:Number(baseline.getAttribute('y1')),height:Number(svg.getAttribute('height')),points};
  });
  assert.equal(geometry.points.length,2);assert.equal(geometry.path.match(/M/g).length,2);
  assert.ok(geometry.points.some(point=>point.y>geometry.baseline && /200.25/.test(point.label)));
  assert.ok(geometry.points.every(point=>point.y>=16 && point.y<=184));
  await monthly.getByRole('button',{name:'Show monthly breakdown',exact:true}).click();
  const monthCards=width<768?monthly.locator('.mobile-data-card'):monthly.getByRole('row');
  assert.match(await monthCards.filter({hasText:'Aug 2026'}).innerText(),/No data/);
  const expand=monthly.getByRole('button',{name:/Show Sep 2026 categories/});
  await expand.focus();await page.keyboard.press('Enter');
  await monthly.getByRole('region',{name:'Sep 2026 categories details',exact:true}).waitFor();
  assert.match(await monthly.getByRole('region',{name:'Sep 2026 categories details',exact:true}).innerText(),/Not available/);
  await product.getByRole('button',{name:'Show Gold Plain sub-categories',exact:true}).click();
  await product.getByText('Synthetic rings 1',{exact:true}).filter({visible:true}).waitFor();
  await product.getByRole('button',{name:'Next page',exact:true}).click();
  await product.getByText('Synthetic rings 16',{exact:true}).filter({visible:true}).waitFor();
  if(width<768){const bounds=await showroom.getByRole('button',{name:'Next page',exact:true}).boundingBox();assert.ok(bounds.width>=44 && bounds.height>=44);}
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
 assert.equal(await page.locator('.kpi').filter({has:page.getByText('Sales value',{exact:true})}).locator('.kpi__value').innerText(),'No data');
 assert.equal(await monthly.locator('circle[tabindex]').count(),0);assert.match(await monthly.innerText(),/No observed amounts/);
 mode='error';await page.goto(`${url}&branches=ERROR`);await showroom.getByRole('alert').waitFor({timeout:60000});
 assert.equal(await page.getByText('Loading RSO profile…',{exact:true}).count(),0);
 mode='success';await showroom.getByRole('button',{name:'Try again',exact:true}).click();await monthly.waitFor();
 mode='error';await page.getByRole('button',{name:'Refresh report',exact:true}).click();
 await page.getByText('Refresh failed. Previously loaded data remains visible.',{exact:false}).waitFor({timeout:60000});
 mode='slow';slowPromise=new Promise(resolve=>{releaseSlow=resolve;});await page.goto(`${url}&branches=AA`);
 await showroom.locator('.app-data-table.is-loading').waitFor();
 const before=await showroom.locator('.app-data-table').boundingBox();mode='success';releaseSlow();await monthly.waitFor();
 const after=await showroom.locator('.app-data-table').boundingBox();assert.ok(before.height>0 && after.height>0);
 report.checks.push({scope:'canonical multi selection preserved through back link and browser Back',export:'exact signed decimals and context',states:'invalid, missing, first error, retry, cached refresh failure, loading'});
 assert.deepEqual(report.pageErrors,[]);
 await context.close();
} finally { releaseSlow?.();await browser.close();await fs.writeFile(path.join(output,'rso-detail-browser.json'),JSON.stringify(report,null,2)); }
console.log(JSON.stringify({passed:true,widths:8,checks:report.checks.length}));
