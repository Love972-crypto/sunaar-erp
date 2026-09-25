import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {evidenceDir} from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import {answerLiveEvents} from './helpers/liveEvents.mjs';

import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
const require=createRequire(import.meta.url);const{chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));
const base=process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174';const output=evidenceDir();
const report={fixtureOnly:true,checks:[],requests:[],mutations:[],pageErrors:[],blockedExternal:[]};
await assertFixtureServer(base);
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const context=await browser.newContext();const seedSession=()=>{localStorage.setItem('sunaar.token','synthetic-training-filters');localStorage.setItem('sunaar.user',JSON.stringify({id:999999,sub:999999,role:'super_admin',account_type:'admin',full_name:'Synthetic administrator',email:'fixture@example.invalid',branch_ids:[]}));};await context.addInitScript(seedSession);
 const answer=route=>{const request=route.request();const url=new URL(request.url());if(!url.pathname.startsWith('/api/')){if(url.origin===new URL(base).origin)return route.continue();report.blockedExternal.push(url.origin);return route.abort();}/* Only the shell's stream-ticket POST is allowed; every other write is still recorded. */const live=answerLiveEvents(route);if(live)return live;if(request.method()!=='GET'){report.mutations.push(url.pathname);return route.abort();}if(url.pathname==='/api/auth/me')return route.fulfill({json:{user:{id:999999,sub:999999,role:'super_admin',account_type:'admin',full_name:'Synthetic administrator',email:'fixture@example.invalid',branch_ids:[]}}});if(url.pathname==='/api/training/resources'){report.requests.push(Object.fromEntries(url.searchParams));return route.fulfill({json:{data:[],pagination:{page:Number(url.searchParams.get('page')||1),perPage:15,total:0,pages:1}}});}return route.fulfill({status:503,json:{message:'Synthetic unrelated source unavailable'}});};await context.route('**/*',answer);
 const page=await context.newPage();page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(60000);page.on('pageerror',error=>report.pageErrors.push(error.message));
 /* Phones (<600px) move the dropdowns into the modal "Filters" sheet; wider screens show them inline. */
 const sheet=()=>page.getByRole('dialog',{name:'Filters',exact:true});
 const openFilters=async()=>{await page.getByRole('group',{name:/resource filters$/}).waitFor();const button=page.getByRole('button',{name:/^Filters/}).filter({visible:true});if(page.viewportSize().width<600){await button.click();await sheet().waitFor();}};
 const closeFilters=async()=>{if(await sheet().count()){await sheet().getByRole('button',{name:'Done',exact:true}).click();await sheet().waitFor({state:'detached'});}};
 const field=name=>page.getByRole('combobox',{name,exact:true}).filter({visible:true});
 const search=()=>page.getByRole('searchbox',{name:'Search',exact:true}).filter({visible:true});
 const choose=async(label,value)=>{await field(label).click();await page.getByRole('option',{name:value,exact:true}).click();};
 for(const width of[360,390,430,768,1024,1280,1440,1920])for(const route of['/training','/training/manage']){
  console.log(`Training clear ${route} ${width}`);await page.setViewportSize({width,height:900});await page.goto(`${base}${route}?q=Applied&type=video&view=preserved`);await search().waitFor();await openFilters();await choose('Type','PDF');
  if(route==='/training')await page.getByRole('textbox',{name:'Topic',exact:true}).filter({visible:true}).fill('Pending topic');else await choose('Status','Draft');
  await closeFilters();await page.getByRole('button',{name:'Clear search',exact:true}).filter({visible:true}).click();await page.waitForURL(url=>!url.searchParams.has('q'));
  await openFilters();await field('Type').getByText('PDF',{exact:true}).waitFor();assert.equal(new URL(page.url()).searchParams.get('type'),'video');assert.equal(new URL(page.url()).searchParams.get('view'),'preserved');
  if(route==='/training')assert.equal(await page.getByRole('textbox',{name:'Topic',exact:true}).filter({visible:true}).inputValue(),'Pending topic');else await field('Status').getByText('Draft',{exact:true}).waitFor();
  await closeFilters();await page.goBack();await page.waitForURL(url=>url.searchParams.get('q')==='Applied');await search().waitFor();assert.equal(await search().inputValue(),'Applied');await openFilters();await field('Type').getByText('Video',{exact:true}).waitFor();
  if(route==='/training')assert.equal(await page.getByRole('textbox',{name:'Topic',exact:true}).filter({visible:true}).inputValue(),'');else await field('Status').getByText('All statuses',{exact:true}).waitFor();
  await closeFilters();await page.goForward();await page.waitForURL(url=>!url.searchParams.has('q'));await openFilters();await field('Type').getByText('Video',{exact:true}).waitFor();await choose('Type','PDF');
  if(route==='/training')await page.getByRole('textbox',{name:'Topic',exact:true}).filter({visible:true}).fill('Pending topic');else await choose('Status','Draft');
  await closeFilters();await search().fill('Unapplied search');await page.getByRole('button',{name:'Clear search',exact:true}).filter({visible:true}).click();await openFilters();await field('Type').getByText('PDF',{exact:true}).waitFor();await closeFilters();await page.getByRole('button',{name:'Apply filters',exact:true}).filter({visible:true}).click();await page.waitForURL(url=>url.searchParams.get('type')==='pdf');assert.equal(new URL(page.url()).searchParams.get('q'),null);assert.equal(new URL(page.url()).searchParams.get(route==='/training'?'topic':'status'),route==='/training'?'Pending topic':'draft');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);report.checks.push({width,route,clearRetainsUnappliedChoices:'pass',backResyncsAppliedScope:'pass',alreadyClearThenApply:'pass',unrelatedUrlContext:'pass'});
 }
 /* Phone layout (owner 24-Sep-2026): the Filters sheet of both training lists, open, on a touch phone at 360 / 390 / 430. */
 report.phoneLayout=[];const sheetChecks=['overflow','edges','rows','touch'];
 const phoneSheet=route=>async phone=>{await phone.goto(`${base}${route}?q=Applied&type=video`);await phone.getByRole('group',{name:/resource filters$/}).waitFor();await phone.getByRole('button',{name:/^Filters/}).filter({visible:true}).click();await phone.getByRole('dialog',{name:'Filters',exact:true}).waitFor();};
 await phoneSweep(browser,{name:'training-filter-drafts',output,results:report.phoneLayout,
  prepare:async phoneContext=>{await phoneContext.addInitScript(seedSession);await phoneContext.route('**/*',answer);},
  onPage:phone=>phone.on('pageerror',error=>report.pageErrors.push(error.message)),
  states:[{label:'/training filters sheet',checks:sheetChecks,open:phoneSheet('/training')},{label:'/training/manage filters sheet',checks:sheetChecks,open:phoneSheet('/training/manage')}]});
 report.checks.push({phoneLayoutProbe:'pass',widths:[360,390,430]});
 assert.deepEqual(report.mutations,[]);assert.deepEqual(report.pageErrors,[]);
}catch(error){report.failure=error.message;throw error;}finally{await browser.close();await fs.writeFile(path.join(output,'training-filter-drafts-browser.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify({checks:report.checks.length,pageErrors:report.pageErrors,mutations:report.mutations}));
