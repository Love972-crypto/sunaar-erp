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
const rsos=Array.from({length:16},(_,i)=>({...totals,key:`E:${i?100+i:42}`,emp_code:i?100+i:42,name:`Fixture person ${i+1}`,pct:10}));
const products=Array.from({length:16},(_,i)=>({subcat:`Synthetic rings ${i+1}`,mainCat:'gold-plain',value:150.25,bills:3,sourceLines:6,pct:100}));
const empty={rows:[],data:[],total:0,pages:0,page:1,perPage:15};
let mode='success';
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});
try{
 const context=await browser.newContext({reducedMotion:'reduce'});
 const user={id:999999,role:'super_admin',account_type:'admin',full_name:'Synthetic QA'};
 await context.addInitScript(user=>{localStorage.setItem('sunaar.token','synthetic-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(!url.pathname.startsWith('/api'))return url.origin===new URL(base).origin?route.continue():route.abort();
  let data=empty;if(url.pathname==='/api/auth/me')data={user};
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
 });
 const page=await context.newPage();page.on('pageerror',error=>evidence.errors.push(error.message));
 const url=code=>`${base}/sales/branch/${code}?from=2025-04-01&to=2026-09-13&branches=${code}&originBranches=AA,BB`;
 const coverage=page.getByRole('region',{name:'Showroom coverage',exact:true});
 const monthly=page.getByRole('region',{name:'Monthly cadence',exact:true});
 const rso=page.getByRole('region',{name:'RSO contribution',exact:true});
 const product=page.getByRole('region',{name:'Product contribution',exact:true});
 for(const width of (process.env.SUNAAR_QA_WIDTHS ? process.env.SUNAAR_QA_WIDTHS.split(',').map(Number) : [360,390,430,768,1024,1280,1440,1920])){
  await page.setViewportSize({width,height:900});await page.goto(url('AA'));await coverage.getByText('Sales records observed',{exact:true}).filter({visible:true}).waitFor();
  await page.evaluate(()=>document.fonts.ready);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Overflow ${width}`);
  if(captureOnly){
   await page.screenshot({path:path.join(output,`sales-branch-detail-${width}.png`),animations:'disabled',timeout:15000});
   evidence.widths.push(width);continue;
  }
  await rso.getByRole('button',{name:'Next page',exact:true}).click();await rso.getByText(/Fixture person 16/).filter({visible:true}).waitFor();
  await rso.getByRole('button',{name:'First page',exact:true}).click();
  await product.getByRole('button',{name:'Next page',exact:true}).click();await product.getByText('Synthetic rings 16',{exact:true}).filter({visible:true}).waitFor();
  assert.match(await page.getByTestId('branch-trend-total').innerText(),/2 distinct bills/);
  assert.equal(await page.getByTestId('branch-trend-total').locator('[title]').getAttribute('title'),'₹50.25');
  await monthly.getByRole('button',{name:'Show monthly breakdown',exact:true}).click();
  await monthly.getByRole('button',{name:'Show Sep 2026 categories',exact:true}).focus();await page.keyboard.press('Enter');
  await monthly.getByRole('region',{name:'Sep 2026 categories details',exact:true}).waitFor();
  assert.match(await monthly.getByRole('region',{name:'Sep 2026 categories details',exact:true}).innerText(),/Not available/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Expanded overflow ${width}`);
  await rso.getByRole('button',{name:'Open RSO profile',exact:true}).first().click();
  await page.waitForURL('**/sales/rso/**');await page.locator('.rso-detail-title .rso-detail-title__code').waitFor();
  assert.equal(await page.locator('.rso-detail-title .rso-detail-title__code').innerText(),'42');
  const titleBounds=await page.locator('.rso-detail-title').boundingBox();assert.ok(titleBounds.x>=0 && titleBounds.x+titleBounds.width<=width);
  assert.equal(evidence.requests.findLast(row=>row.type==='rso').query.branchCodes,'AA');
  await page.getByRole('button',{name:'Back to sales',exact:true}).click();await page.waitForURL('**/sales/dashboard?**');
  assert.equal(new URL(page.url()).searchParams.get('branches'),'AA,BB');
  evidence.widths.push(width);
 }
 if(!captureOnly){
 await page.goto(url('AA'));await coverage.getByText('Sales records observed',{exact:true}).filter({visible:true}).waitFor();
 const initial=evidence.requests.length;
 const picker=page.getByRole('combobox',{name:'Showroom',exact:true});await picker.click();
 await page.getByRole('option',{name:/Second synthetic showroom/}).click();
 assert.equal(evidence.requests.length,initial,'Draft single selection must not refetch');assert.equal(new URL(page.url()).pathname,'/sales/branch/AA');
 await page.getByRole('button',{name:'Apply filters',exact:true}).click();await page.waitForURL('**/sales/branch/BB?**');
 await coverage.getByText('BB · Second synthetic showroom',{exact:true}).filter({visible:true}).waitFor();
 assert.equal(evidence.requests.at(-1).code,'BB');assert.equal(new URL(page.url()).searchParams.get('originBranches'),'AA,BB');
 await page.getByRole('button',{name:'Reset filters',exact:true}).click();
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
 await page.waitForURL(u=>u.searchParams.get('to')===today && u.searchParams.get('from')===`${today.slice(0,7)}-01`);
 assert.equal(new URL(page.url()).pathname,'/sales/branch/BB');assert.equal(new URL(page.url()).searchParams.get('branches'),'BB');
 const downloading=page.waitForEvent('download');await monthly.getByRole('button',{name:'Export trend CSV',exact:true}).click();
 const download=await downloading,csv=await fs.readFile(await download.path(),'utf8');assert.match(csv,/-200.25/);assert.match(csv,/^\uFEFF?# Report,/);assert.match(csv,/Showroom/);assert.match(csv,/BB/);
 await page.goto(url('CC'));await coverage.getByText('No observed sales',{exact:true}).filter({visible:true}).waitFor();
 assert.equal(await page.locator('.kpi').filter({has:page.getByText('Sales value',{exact:true})}).locator('.kpi__value').innerText(),'No data');
 await page.goto(url('HH'));await coverage.getByText('Sales records observed',{exact:true}).filter({visible:true}).waitFor();
 assert.equal(await page.locator('.kpi').filter({has:page.getByText('Sales value',{exact:true})}).locator('.kpi__value').innerText(),'₹0');
 await page.goto(url('DD'));await coverage.getByText('Registered · trading date not set',{exact:true}).filter({visible:true}).waitFor();assert.equal(await monthly.locator('circle[tabindex]').count(),0);
 await page.goto(url('OUTSIDE'));await page.getByText('This showroom is unavailable or outside your access. Choose an authorized showroom in the report filters.',{exact:true}).waitFor();assert.equal(await monthly.count(),0);
 mode='error';await page.goto(url('ERROR'));await coverage.getByRole('alert').waitFor({timeout:60000});mode='success';await coverage.getByRole('button',{name:'Try again',exact:true}).click();await monthly.waitFor();
 evidence.states=['missing','observed zero','registered','unauthorized','error','retry'];
 }
 assert.deepEqual(evidence.errors,[]);evidence.passed=true;
 await context.close();
}finally{await browser.close();await fs.writeFile(path.join(output,captureOnly?'sales-branch-detail-visual.json':'sales-branch-detail-browser.json'),JSON.stringify(evidence,null,2));}
console.log(JSON.stringify({passed:true,widths:evidence.widths.length}));
