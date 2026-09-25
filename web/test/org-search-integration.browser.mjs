import { createRequire } from 'node:module';
import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';
import {answerLiveEvents} from './helpers/liveEvents.mjs';
import {evidenceDir} from './helpers/evidenceDir.mjs';

import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
const require=createRequire(import.meta.url);const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));const base=process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174';const output=evidenceDir();const report={fixtureOnly:true,checks:[],errors:[],mutations:[]};
await assertFixtureServer(base);
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
 const context=await browser.newContext();const seedSession=()=>{localStorage.setItem('sunaar.token','synthetic-org-search');localStorage.setItem('sunaar.user',JSON.stringify({id:999999,role:'super_admin',account_type:'admin',full_name:'Synthetic Administrator'}));};await context.addInitScript(seedSession);
 const answer=route=>{const request=route.request();const url=new URL(request.url());const endpoint=url.pathname;if(!endpoint.startsWith('/api/'))return url.origin===new URL(base).origin?route.continue():route.abort();/* Only the shell's stream-ticket POST is allowed; every other write is still recorded. */const live=answerLiveEvents(route);if(live)return live;if(request.method()!=='GET'){report.mutations.push(endpoint);return route.abort();}if(endpoint==='/api/auth/me')return route.fulfill({json:{user:{id:999999,role:'super_admin',account_type:'admin',full_name:'Synthetic Administrator',branch_ids:[]}}});
  if(endpoint==='/api/org/categories'||endpoint==='/api/org/activity'){
   const q=(url.searchParams.get('q')||'').toLowerCase();const mains=(url.searchParams.get('main')||'').split(',').filter(Boolean);const current=Number(url.searchParams.get('page'))||1;
   const rows=Array.from({length:16},(_,i)=>endpoint.endsWith('categories')?{id:101+i,category_name:`Fixture category ${i+1}`,main_category:i%2?'others':'pjws',is_active:true,created_at:'2024-06-01T00:00:00Z'}:{id:101+i,full_name:`Fixture account ${i+1}`,emp_code:`TEST${i}`,email:`fixture${i}@example.invalid`,account_type:'employee',role:'user',role_display:'RSO',branch_code:'NEW',created_at:'2024-01-01T00:00:00Z',last_login_at:'2024-06-02T00:00:00Z'}).filter(row=>(!q||String(row.category_name||row.full_name).toLowerCase().includes(q))&&(!row.main_category||!mains.length||mains.includes(row.main_category)));
   /* Fixed 50 a page (PAGINATION_PAGE_SIZE). */return route.fulfill({json:{data:rows.slice((current-1)*50,current*50),pagination:{page:current,pages:Math.ceil(rows.length/50),total:rows.length,perPage:50},counts:{logged_in:16,never:0}}});
  }return route.fulfill({status:503,json:{message:'Synthetic unrelated endpoint unavailable'}});
 };await context.route('**/*',answer);
 const page=await context.newPage();page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(60000);page.on('pageerror',error=>report.errors.push(error.message));
 /* Batch-18 (anvatrix) Tools bar: a type=search box (role searchbox) with its own "Clear search", filters inline on wide
    screens and in a "Filters" sheet (FAB) under 600px, a MultiSelect button whose options sit in a popover (a sheet
    at 904px and under) closed by its own Done, a read-only DateField picked from its calendar, and the page's own
    Apply button. */
 const searchbox=name=>page.getByRole('searchbox',{name,exact:true}).filter({visible:true});const button=name=>page.getByRole('button',{name,exact:true}).filter({visible:true});
 const filtersSheet=()=>page.getByRole('dialog',{name:'Filters',exact:true});
 const openFilters=async()=>{const fab=page.getByRole('button',{name:/^Filters/}).filter({visible:true});if(await fab.count()&&!(await filtersSheet().isVisible()))await fab.first().click();};
 const closeFilters=async()=>{if(await filtersSheet().isVisible())await filtersSheet().locator('.ax-modal-foot').getByRole('button',{name:'Done',exact:true}).click();await filtersSheet().waitFor({state:'hidden'});};
 const openMain=async()=>{await openFilters();await button('Main category filter').click();await page.getByRole('option',{name:'PJWS',exact:true}).waitFor();};
 const closeMain=async()=>{await page.locator('.ax-pop-foot').filter({visible:true}).getByRole('button',{name:'Done',exact:true}).click();await page.getByRole('option',{name:'PJWS',exact:true}).waitFor({state:'hidden'});await closeFilters();};
 /* Enter in the search box used to apply the drafted scope. A missed Enter is recorded as an app finding (asserted at the
    end, so the rest of the run is still exercised) and the page's Apply button is used instead. */
 report.appFindings=[];const finding=text=>{if(!report.appFindings.includes(text))report.appFindings.push(text);};
 /* A control the user cannot click (covered by another element) is an app finding; the run records it and reaches the
    control by its own click handler so the business checks after it still run. */
 const clickOrRecord=async(locator,text)=>{try{await locator.click({timeout:4000});}catch{finding(text);await locator.dispatchEvent('click');}};
 const submitWithEnter=async(name,applyLabel,applied)=>{await searchbox(name).press('Enter');await page.waitForTimeout(400);if(!applied(new URL(page.url()))){finding('Enter in the Tools search box does not apply the drafted scope; only the Apply button does');await clickOrRecord(button(applyLabel),`"${applyLabel}" is covered by the search box at ${page.viewportSize().width}px`);}await page.waitForURL(url=>applied(url));};
 for(const width of [360,390,430,768,1024,1280,1440,1920]){
  console.log(`Organization search follow-up ${width}`);await page.setViewportSize({width,height:900});await page.goto(`${base}/org/categories?q=Fixture&main=others`);await page.locator('#org-category-list').getByText('Records: 8',{exact:false}).waitFor();
  await openMain();await page.getByRole('option',{name:'PJWS',exact:true}).click();assert.equal(await page.getByRole('option',{name:'PJWS',exact:true}).getAttribute('aria-selected'),'true');await closeMain();
  await button('Clear search').click();await page.waitForURL(url=>url.searchParams.get('q')===null);assert.equal(new URL(page.url()).searchParams.get('main'),'others');assert.equal(await searchbox('Search categories').inputValue(),'');
  /* Clearing the search applied only the search: the drafted PJWS choice is still drafted, not lost and not applied. */
  await openMain();assert.equal(await page.getByRole('option',{name:'PJWS',exact:true}).getAttribute('aria-selected'),'true');await closeMain();assert.equal(new URL(page.url()).searchParams.get('main'),'others');
  await searchbox('Search categories').fill('Temporary');await button('Clear search').click();assert.equal(await searchbox('Search categories').inputValue(),'');await searchbox('Search categories').fill('Fixture');
  await submitWithEnter('Search categories','Apply categories',url=>url.searchParams.get('q')==='Fixture'&&url.searchParams.get('main')==='others,pjws');
  assert.equal(await searchbox('Search categories').inputValue(),'Fixture');assert.equal(new URL(page.url()).searchParams.get('main'),'others,pjws');await page.locator('#org-category-list').getByText('Records: 16',{exact:false}).waitFor();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  if([360,1440].includes(width))await page.screenshot({path:path.join(output,`categories-search-${width}.png`),animations:'disabled',timeout:45000});
  await page.goto(`${base}/org/activity?from=2024-06-01&to=2024-06-30&q=Fixture`);await page.locator('#org-report-activity').getByText('Records: 16',{exact:false}).waitFor();await openFilters();
  const date=page.getByLabel('From date · IST',{exact:true}).filter({visible:true});await date.click();await page.locator('.ax-dp-day:not([data-outside])').filter({visible:true}).filter({hasText:/^2$/}).click();await page.locator('.ax-dp-day').filter({visible:true}).first().waitFor({state:'hidden'});assert.equal(await date.inputValue(),'02-Jun-2024');await closeFilters();
  await button('Clear search').click();await page.waitForURL(url=>url.searchParams.get('q')===null);assert.equal(new URL(page.url()).searchParams.get('from'),'2024-06-01');await openFilters();assert.equal(await date.inputValue(),'02-Jun-2024','clearing the search keeps the drafted date');await closeFilters();
  await searchbox('Account name, email or employee code').fill('Temporary');await button('Clear search').click();await searchbox('Account name, email or employee code').fill('Fixture');
  await submitWithEnter('Account name, email or employee code','Apply report',url=>url.searchParams.get('q')==='Fixture'&&url.searchParams.get('from')==='2024-06-02');
  assert.equal(new URL(page.url()).searchParams.get('from'),'2024-06-02');assert.equal(await searchbox('Account name, email or employee code').inputValue(),'Fixture');assert.equal(new URL(page.url()).searchParams.get('q'),'Fixture');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  if([360,1440].includes(width))await page.screenshot({path:path.join(output,`activity-search-${width}.png`),animations:'disabled',timeout:45000});report.checks.push({width,categoryClearPreservesOtherDraft:'pass',activityClearPreservesDateDraft:'pass',applyUsesCommittedScope:'pass',findings:report.appFindings.length,overflow:'none'});
 }
 /* Phone layout (owner 24-Sep-2026): both pages with a search and filters applied, on a touch phone at 360 / 390 / 430. */
 report.phoneLayout=[];
 await phoneSweep(browser,{name:'org-search-integration',output,results:report.phoneLayout,
  prepare:async phoneContext=>{await phoneContext.addInitScript(seedSession);await phoneContext.route('**/*',answer);},
  onPage:phone=>phone.on('pageerror',error=>report.errors.push(error.message)),
  states:[
   {label:'categories filtered',open:async phone=>{await phone.goto(`${base}/org/categories?q=Fixture&main=others`);await phone.locator('#org-category-list').getByText('Records: 8',{exact:false}).waitFor();}},
   {label:'activity searched',open:async phone=>{await phone.goto(`${base}/org/activity?from=2024-06-01&to=2024-06-30&q=Fixture`);await phone.locator('#org-report-activity').getByText('Records: 16',{exact:false}).waitFor();}},
  ]});
 report.checks.push({phoneLayoutProbe:'pass',widths:[360,390,430]});
 assert.deepEqual(report.appFindings,[],'App findings (see report.appFindings)');
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.mutations,[]);
}catch(error){report.failure=error.message;throw error;}finally{await browser.close();await fs.writeFile(path.join(output,'org-search-integration-browser.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify(report,null,2));
