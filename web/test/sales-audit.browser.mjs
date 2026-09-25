import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));
const base=process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174';
const output=evidenceDir();
clearStaleFailure(output,'sales-audit-failure.png');
const evidence={fixtureOnly:true,widths:[],checks:[],requests:[],errors:[]};
/* Behaviour the pre-batch-18 audit page had and the approved page does not: each is recorded by name and
   the fixture fails at the very end with the whole list (an owner decision), so every retained check runs. */
const gaps=new Map();
const gap=async(name,fn)=>{if(gaps.has(name))return;try{await fn();}catch(error){gaps.set(name,String(error.message).split('\n')[0]);}};
const user={id:999999,role:'super_admin',account_type:'admin',full_name:'Synthetic Audit Reviewer'};
const showrooms=[{code:'AA',name:'Active synthetic showroom with a long descriptive name',activeSince:'2025-01-01'},
 {code:'BB',name:'Second synthetic showroom',activeSince:'2025-01-01'}, {code:'NEW',name:'Registered showroom',activeSince:null}];
const source=(i)=>JSON.stringify(['2025-04-01',i===1?'BB':'AA','SAME',`TAG-${Math.floor(i/2)}`,i%2?-1:1]);
const fresh=()=>Array.from({length:16},(_,i)=>({group_id:i<14?'source:'+source(i):`${i===14?'legacy-event':'legacy-review'}:${i+1}`,
 item_kind:i<14?'source_group':i===14?'legacy_event':'legacy_review',identity_state:i<14?'source_verified':'legacy_unresolved',
 source_row_id:i<14?source(i):null,source_code:i===1?'BB':'AA',source_qty:i<14?i%2?-1:1:null,
 unique_bill_id:i<14?`2025/${i===1?2:1}/SAME`:null,sale_date:'2025-04-01',invno:'SAME',tagid:`TAG-${Math.floor(i/2)}`,
 branch_code:i<14?i===1?'BB':'AA':null,branch_name:i<14?'Captured synthetic showroom':null,branch_state:i<14?i===1?'inactive':'active':'unresolved',
 first_old_rso:i===15?null:'First observed person-101',last_new_rso:i===15?null:'Latest observed person-102',flips:i===15?0:205,
 first_detected:'2025-04-02T08:00:00Z',last_detected:'2025-04-04T08:00:00Z',latest_change_id:String(i+1),
 latest_review_id:null,net_status:i<14?'active':'unresolved',review_note:i===15?'Legacy note remains independent':null,review_expired:false}));
let items=fresh(),mode='success',delay=0,mutations=[],reviewCounter=500,historyMode='success';
let holdMutation=false,releaseMutation,mutationReached;
let exportBehavior='success',holdExport=false,releaseExport,exportReached;
await assertFixtureServer(base);
const browser=await chromium.launch({channel:'chrome',headless:true});
let page;
try {
 const context=await browser.newContext({reducedMotion:'reduce'});
 await context.addInitScript(user=>{localStorage.setItem('sunaar.token','synthetic-audit-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
 const handler=async route=>{
  const url=new URL(route.request().url()),request=route.request();
  if(!url.pathname.startsWith('/api'))return url.origin===new URL(base).origin?route.continue():route.abort();
  let data={rows:[],data:[],total:0,page:1,perPage:50,pages:0};
  if(url.pathname==='/api/auth/me')data={user};
  if(url.pathname.startsWith('/api/sales/rso-audit')) {
   const entry={path:url.pathname,method:request.method(),query:Object.fromEntries(url.searchParams)};evidence.requests.push(entry);
   const requestMode=mode,requestDelay=delay;if(requestDelay)await new Promise(r=>setTimeout(r,requestDelay));
   const requestExportBehavior=exportBehavior;
   if(url.pathname.endsWith('/export')) {
    if(holdExport){exportReached?.();await new Promise(resolve=>{releaseExport=resolve;});}
    if(requestExportBehavior==='error')return route.fulfill({status:503,json:{message:'Synthetic expired-session export error'}});
   }
   if(request.method()==='POST'||request.method()==='DELETE') {
    const body=request.postDataJSON();entry.body=body;mutations.push(body);
    if(holdMutation){mutationReached?.();await new Promise(resolve=>{releaseMutation=resolve;});}
    if(requestMode==='conflict')return route.fulfill({status:409,json:{message:'This audit item changed. Refresh its history before reviewing it.'}});
    const item=items.find(row=>row.group_id===body.group_id);
    if(!item||item.latest_change_id!==body.expected_change_id||(item.latest_review_id||null)!==body.expected_review_id)
     return route.fulfill({status:409,json:{message:'Refresh this audit item.'}});
    const action=request.method()==='DELETE'?'revoke':'review',id=String(++reviewCounter);
    item.latest_review_id=id;item.review_note=body.note;item.net_status=action==='review'?'reviewed':'active';item.review_action=action;
    data={id,action,group_id:item.group_id,source_row_id:item.source_row_id,through_change_id:item.latest_change_id};
    if(requestMode==='bad-ack')data={...data,group_id:'unrelated'};
   } else if(url.pathname==='/api/sales/rso-audit') {
    if(historyMode==='error')return route.fulfill({status:503,json:{message:'Fixture history unavailable'}});
    const item=items.find(row=>row.group_id===url.searchParams.get('group_id'));
    const current=Number(url.searchParams.get('page')||1),all=Array.from({length:item?.identity_state==='source_verified'?205:1},(_,i)=>({
     event_id:`change:${205-i}`,id:String(205-i),event_kind:item?.item_kind==='legacy_review'?'legacy_review':'change',
     detected_at:'2025-04-04T08:00:00Z',sale_date:'2025-04-01',invno:item?.invno,tagid:item?.tagid,identity_state:item?.identity_state,
     old_rso:'Earlier observed person-101',new_rso:'Later observed person-102',note:item?.review_note,
     reviewer_name:'Legacy reviewer',before_snapshot:{sales_value:'-9007199254740993.125'},after_snapshot:{sales_value:'0.000'},
    }));
    data={metadata:{schemaVersion:2},group_id:item?.group_id,item,rows:all.slice((current-1)*50,current*50),total:all.length,page:current,perPage:50,pages:Math.ceil(all.length/50)};
   } else {
    if(requestMode==='error')return route.fulfill({status:503,json:{message:'Fixture summary unavailable'}});
    const codes=(url.searchParams.get('branchCodes')||'').split(',').filter(Boolean),valid=!codes.includes('OUTSIDE');
    let rows=valid&&requestMode!=='empty'?items.filter(item=>!codes.length||codes.includes(item.source_code)&&item.identity_state==='source_verified'):[];
    const q=(url.searchParams.get('q')||'').toLowerCase();if(q)rows=rows.filter(item=>JSON.stringify(item).toLowerCase().includes(q));
    const head={total_groups:rows.length,source_groups:rows.filter(r=>r.identity_state==='source_verified').length,identified_bills:2,
     active_count:rows.filter(r=>r.net_status==='active').length,unresolved_count:rows.filter(r=>r.net_status==='unresolved').length};
    const status=url.searchParams.get('status')||'all';if(status!=='all')rows=rows.filter(item=>item.net_status===status);
    const current=Number(url.searchParams.get('page')||1),complete=url.pathname.endsWith('/export');
    data={metadata:{schemaVersion:2},selection:{branchCodes:codes,valid},showrooms,head,total:rows.length,page:current,perPage:50,pages:Math.ceil(rows.length/50),
     rows:structuredClone(complete?rows:rows.slice((current-1)*50,current*50)),...(complete?{complete:requestExportBehavior!=='incomplete'}:{})};
   }
  }
  return route.fulfill({status:200,json:data});
 };
 await context.route('**/*',handler);
 page=await context.newPage();page.on('pageerror',error=>evidence.errors.push(error.message));
 const home=`${base}/sales/audit?from=2025-04-01&to=2025-04-30`;
 const goto=async url=>{try{await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});}catch(error){if(!/Timeout/.test(error.message))throw error;await page.reload({waitUntil:'domcontentloaded',timeout:60000});}};
 /* Batch-18 (anvatrix) audit page: the items are RecordList cards in #sales-audit-items; each card's
    head is a disclosure and its body holds the facts, the paged history and the review action. */
 const main=()=>page.locator('#sales-audit-items');
 const cards=()=>main().locator('.ax-list-card');
 const cardOf=item=>cards().filter({hasText:`${item.tagid} · `}).filter({hasText:`${item.branch_code} · `});
 const openCard=async card=>{const head=card.locator('button.ax-list-head');if(await head.getAttribute('aria-expanded')!=='true')await head.click();
  assert.equal(await head.getAttribute('aria-expanded'),'true');return card.locator('.ax-list-body');};
 const closeCard=async card=>{const head=card.locator('button.ax-list-head');if(await head.getAttribute('aria-expanded')==='true')await head.click();
  assert.equal(await head.getAttribute('aria-expanded'),'false');};
 const loaded=()=>main().getByRole('button',{name:'Review item',exact:true}).first().waitFor({timeout:60000});
 const noOverflow=async label=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Overflow ${label}`);
 const statusApplied=()=>page.locator('.ax-appbar-wide button[aria-label="Review status"]').textContent();
 const widths=process.env.SUNAAR_QA_AUDIT_LIFECYCLE_ONLY==='true'?[]:process.env.SUNAAR_QA_WIDTHS?process.env.SUNAAR_QA_WIDTHS.split(',').map(Number):[360,390,430,768,1024,1280,1440,1920];
 for(const width of widths){
  items=fresh();mode='success';delay=0;mutations=[];await page.setViewportSize({width,height:900});await goto(home+'&q=SAME');await loaded();await page.evaluate(()=>document.fonts.ready);
  const phone=width<600;
  // Retired: pre-batch-18 design (an "Audit filters" drawer up to 1024px and 44px desktop controls); the anvatrix toolbar keeps the filters inline from 600px and moves them to a Filters sheet below it.
  const fab=page.getByRole('button',{name:/^Filters/});
  assert.equal(await fab.isVisible(),phone,`Filter sheet trigger only on a phone ${width}`);
  const sheet=page.getByRole('dialog',{name:'Filters',exact:true});
  if(phone){
   const fabBox=await fab.boundingBox();assert.ok(fabBox.height>=44&&fabBox.width>=44,`Filters touch target ${width}`);
   await fab.click();await sheet.waitFor();
  }
  const scope=phone?sheet:page.locator('.ax-appbar-wide');
  const controls=scope.locator('input[aria-label="Start date"], input[aria-label="End date"], button[aria-label="Review status"]');
  const controlRects=await controls.evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {height:r.height,top:r.top};}));
  assert.equal(controlRects.length,3);
  assert.ok(controlRects.every(rect=>Math.abs(rect.height-controlRects[0].height)<1),`Common control height ${width}: ${JSON.stringify(controlRects)}`);
  if(width>=1440)assert.ok(controlRects.every(rect=>Math.abs(rect.top-controlRects[0].top)<1),`Same desktop baseline ${width}`);
  await noOverflow(`filters ${width}`);
  await page.screenshot({path:path.join(output,`sales-audit-filters-${width}.png`),animations:'disabled'});
  /* Draft filters never change the report until Apply; Back restores the applied URL. On a phone the
     status is drafted in the Filters sheet and Apply stays on the bar. */
  const statusPicker=scope.getByRole('combobox',{name:'Review status',exact:true});await statusPicker.click();
  await page.getByRole('option',{name:'Returned to first value',exact:true}).click();
  assert.match(await statusPicker.innerText(),/Returned to first value/);
  if(phone){await sheet.locator('.ax-modal-foot').getByRole('button',{name:'Done',exact:true}).click();await sheet.waitFor({state:'hidden'});}
  await page.getByRole('button',{name:'Clear search',exact:true}).click();
  assert.equal(await page.getByLabel('Search audit',{exact:true}).inputValue(),'');
  assert.equal(new URL(page.url()).searchParams.get('q'),'SAME','a draft search is not applied');
  assert.equal(new URL(page.url()).searchParams.has('status'),false,'a draft status is not applied');
  await page.getByRole('button',{name:'Apply filters',exact:true}).click();
  await page.waitForFunction(()=>!new URL(location.href).searchParams.has('q'));
  assert.equal(new URL(page.url()).searchParams.get('status'),'resolved');
  assert.equal(new URL(page.url()).searchParams.get('from'),'2025-04-01');
  await page.goBack();await page.waitForFunction(()=>new URL(location.href).searchParams.get('q')==='SAME');
  await page.waitForFunction(()=>document.querySelector('input[aria-label="Search audit"]')?.value==='SAME');
  assert.match(await statusApplied(),/All audit items/);
  assert.ok(evidence.requests.some(r=>r.path==='/api/sales/rso-audit/summary'&&r.query.status==='resolved'),'Apply sent the applied status');
  evidence.checks.push(`Aligned filters, draft search/status never applied before Apply, Back restores applied URL ${width}`);
  await goto(home);await loaded();
  await noOverflow(`body ${width}`);
  assert.equal(await main().getByRole('button',{name:'Review item',exact:true}).count(),14);
  /* Legacy history is its own unresolved item: no review action, its note kept in its own history. */
  const legacy=cards().filter({hasText:'Identity unresolved'});
  assert.equal(await legacy.count(),2);
  assert.equal(await legacy.getByRole('button',{name:'Review item',exact:true}).count(),0);
  const legacyReview=legacy.filter({hasText:'Historical review note'});await legacyReview.waitFor();
  await (await openCard(legacyReview)).getByText(/Legacy note remains independent/).waitFor();await closeCard(legacyReview);
  /* Sixteen items fit the fixed 50-row page, so the list's own pager has nowhere to go. */
  const listPager=main().locator(':scope > nav.ax-pager');
  assert.match(await listPager.innerText(),/16/);
  assert.equal(await listPager.getByRole('button',{name:'Next page',exact:true}).isDisabled(),true);
  /* The history is a server-paged record of 205 events; the keyboard opens the card. */
  const first=cardOf(items[0]);
  await first.locator('button.ax-list-head').focus();await page.keyboard.press('Enter');
  assert.equal(await first.locator('button.ax-list-head').getAttribute('aria-expanded'),'true');
  const history=first.locator('.ax-list-body');
  await history.locator('nav.ax-pager').waitFor();
  assert.match(await history.locator('nav.ax-pager').innerText(),/205/);assert.match(await history.innerText(),/IST/);
  await history.getByRole('button',{name:'Last page',exact:true}).click();
  await history.locator('.ax-pager-page b').filter({hasText:/^5$/}).waitFor();
  assert.equal(evidence.requests.findLast(r=>r.path==='/api/sales/rso-audit').query.page,'5');
  assert.equal(evidence.requests.findLast(r=>r.path==='/api/sales/rso-audit').query.perPage,'50');
  assert.equal(evidence.requests.findLast(r=>r.path==='/api/sales/rso-audit').query.group_id,items[0].group_id);
  await history.getByText('RSO field changed',{exact:true}).nth(4).waitFor();
  assert.equal(await history.getByText('RSO field changed',{exact:true}).count(),5,'the last page holds the remaining five events');
  await noOverflow(`expanded ${width}`);
  await closeCard(first);
  /* Review, then undo: each is its own event anchored to the displayed change. */
  await (await openCard(first)).getByRole('button',{name:'Review item',exact:true}).click();
  let drawer=page.getByRole('dialog',{name:'Review Audit Item',exact:true});await drawer.waitFor();
  await drawer.getByLabel('Review note (optional)',{exact:true}).fill('Verified against captured evidence');
  delay=800;await drawer.getByRole('button',{name:'Save review',exact:true}).click();
  // The busy flag reaches the button through react-query's setTimeout(0) notify scheduler, so a single
  // isDisabled() read can land before that render. Wait (well inside the 800 ms held save) for it instead.
  await drawer.getByRole('button',{name:'Save review',exact:true,disabled:true}).waitFor({timeout:5000});
  await drawer.waitFor({state:'hidden'});delay=0;
  await first.getByRole('button',{name:'Undo review',exact:true}).waitFor();
  assert.equal(mutations.length,1);assert.equal(mutations[0].group_id,items[0].group_id);assert.equal(mutations[0].expected_change_id,'1');
  assert.equal(mutations[0].expected_review_id,null);assert.equal(mutations[0].note,'Verified against captured evidence');
  await (await openCard(first)).getByRole('button',{name:'Undo review',exact:true}).click();drawer=page.getByRole('dialog',{name:'Undo Review',exact:true});await drawer.waitFor();
  await gap('The Undo drawer says, before confirming, that undo adds a reopen event and keeps earlier reviews and notes',
   ()=>drawer.getByText('This adds a reopen event. Earlier reviews and notes remain in history.',{exact:true}).waitFor({timeout:3000}));
  await drawer.getByRole('button',{name:'Undo review',exact:true}).click();await drawer.waitFor({state:'hidden'});
  /* The undo is a reopen event: earlier reviews and notes stay in the history. */
  await page.getByText('Review reopened. Earlier notes remain in history.',{exact:true}).first().waitFor();
  await loaded();
  assert.equal(mutations.length,2);assert.ok(mutations[1].expected_review_id);
  if(width===1440){
   const downloading=page.waitForEvent('download');await page.getByRole('button',{name:'Export CSV',exact:true}).click();
   const download=await downloading,csv=await fs.readFile(await download.path(),'utf8');
   assert.match(csv,/legacy-review:16/);assert.match(csv,/^﻿?# Report,/);assert.match(csv,/Legacy note remains independent/);assert.match(csv,/Signed source quantity/);assert.match(csv,/All historical showrooms/);
   assert.equal(evidence.requests.findLast(r=>r.path.endsWith('/export')).query.from,'2025-04-01');
  }
  await page.screenshot({path:path.join(output,`sales-audit-${width}.png`),animations:'disabled'});
  evidence.widths.push(width);
 }
 await page.setViewportSize({width:1440,height:900});items=fresh();await goto(home);await loaded();
 mode='conflict';await (await openCard(cardOf(items[0]))).getByRole('button',{name:'Review item',exact:true}).click();
 let drawer=page.getByRole('dialog',{name:'Review Audit Item',exact:true});await drawer.getByLabel('Review note (optional)',{exact:true}).fill('Keep my note after conflict');
 await drawer.getByRole('button',{name:'Save review',exact:true}).click();await drawer.getByRole('alert').waitFor();
 assert.equal(await drawer.getByLabel('Review note (optional)',{exact:true}).inputValue(),'Keep my note after conflict');
 assert.equal(await drawer.getByRole('button',{name:'Save review',exact:true}).isDisabled(),true);
 mode='success';items[0].latest_change_id='99';await drawer.getByRole('button',{name:'Refresh item',exact:true}).click();
 // The saved request below proves the new anchor; the drawer no longer names it (gap).
 await drawer.getByRole('button',{name:'Save review',exact:true,disabled:false}).waitFor();
 await gap('After Refresh item the review drawer names the change the review will cover ("This review covers change 99.")',
  ()=>drawer.getByText('This review covers change 99.',{exact:false}).waitFor({timeout:3000}));
 assert.equal(await drawer.getByLabel('Review note (optional)',{exact:true}).inputValue(),'Keep my note after conflict');
 await drawer.getByRole('button',{name:'Save review',exact:true}).click();await drawer.waitFor({state:'hidden'});assert.equal(mutations.at(-1).expected_change_id,'99');
 evidence.checks.push('conflict keeps note; explicit refresh adopts new anchor; save then succeeds');
 mode='error';await page.getByRole('button',{name:'Reload',exact:true}).click();await page.getByRole('alert').filter({hasText:'Audit items could not load'}).waitFor();
 assert.equal(await main().getByRole('button',{name:/^(Review item|Undo review)$/}).first().isDisabled(),true,'no review action on a report that failed to refresh');
 mode='success';await page.getByRole('button',{name:'Reload',exact:true}).click();await page.getByRole('alert').filter({hasText:'Audit items could not load'}).waitFor({state:'detached'});await loaded();
 mode='empty';await page.getByRole('button',{name:'Reload',exact:true}).click();await main().getByText('No audit items match',{exact:true}).waitFor();
 assert.equal(await cards().count(),0);assert.equal(await main().locator(':scope > nav.ax-pager').count(),0);
 mode='success';await goto(home+'&branches=OUTSIDE');await page.getByText('Showroom selection unavailable',{exact:true}).waitFor();
 assert.equal(await main().getByRole('button',{name:'Review item',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'Export CSV',exact:true}).isDisabled(),true);
 evidence.checks.push('summary error blocks actions then reload recovers, empty list has no pager, invalid scope blocks report/export');
 items=fresh();await goto(home);await loaded();
 mode='bad-ack';await (await openCard(cardOf(items[0]))).getByRole('button',{name:'Review item',exact:true}).click();
 drawer=page.getByRole('dialog',{name:'Review Audit Item',exact:true});await drawer.getByLabel('Review note (optional)',{exact:true}).fill('Retain after unconfirmed response');
 await drawer.getByRole('button',{name:'Save review',exact:true}).click();await drawer.getByRole('alert').waitFor();
 assert.match(await drawer.getByRole('alert').innerText(),/outcome is unconfirmed/);
 assert.equal(await drawer.getByLabel('Review note (optional)',{exact:true}).inputValue(),'Retain after unconfirmed response');
 assert.equal(await drawer.getByRole('button',{name:'Save review',exact:true}).isDisabled(),true);
 mode='success';await drawer.getByRole('button',{name:'Cancel',exact:true}).click();
 await page.getByRole('alertdialog',{name:'Discard Review Note?',exact:true}).getByRole('button',{name:'Discard note',exact:true}).click();await drawer.waitFor({state:'hidden'});
 exportBehavior='incomplete';let unexpectedDownloads=0;const downloaded=()=>unexpectedDownloads++;page.on('download',downloaded);
 await page.getByRole('button',{name:'Export CSV',exact:true}).click();await page.getByRole('alert').filter({hasText:'complete audit export could not be verified'}).waitFor();
 assert.equal(unexpectedDownloads,0);exportBehavior='success';page.off('download',downloaded);
 evidence.checks.push('unconfirmed review retains note and blocks retry; incomplete export never downloads');
 const offRoute=async()=>{await page.locator('#main-content h1').first().waitFor();assert.equal(new URL(page.url()).pathname,'/org/dashboard');};
 const toAudit=async()=>{const link=page.locator('a[href="/sales/audit"]').filter({visible:true}).first();
  if(await link.count())await link.click();
  else await page.evaluate(()=>{history.pushState({},'','/sales/audit');dispatchEvent(new PopStateEvent('popstate'));});
  await page.waitForURL('**/sales/audit**');};
 for(const width of [360,1440]) {
  await page.setViewportSize({width,height:900});items=fresh();mode='success';
  await goto(`${base}/org/dashboard`);await offRoute();
  await toAudit();await loaded();
  await (await openCard(cardOf(items[0]))).getByRole('button',{name:'Review item',exact:true}).click();
  drawer=page.getByRole('dialog',{name:'Review Audit Item',exact:true});await drawer.getByLabel('Review note (optional)',{exact:true}).fill(`Retained pending note ${width}`);
  mode='conflict';holdMutation=true;const waiting=new Promise(resolve=>{mutationReached=resolve;});const before=mutations.length;
  await drawer.getByRole('button',{name:'Save review',exact:true}).evaluate(button=>{button.click();button.click();});await waiting;
  assert.equal(mutations.length,before+1);
  await page.goBack();await offRoute();
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),false,'Pending note warning persists off-route');
  await page.goForward();await drawer.waitFor();
  assert.equal(await drawer.getByLabel('Review note (optional)',{exact:true}).inputValue(),`Retained pending note ${width}`);
  assert.equal(await drawer.getByRole('button',{name:'Save review',exact:true}).isDisabled(),true);
  await drawer.getByRole('button',{name:'Save review',exact:true}).evaluate(button=>button.click());assert.equal(mutations.length,before+1);
  holdMutation=false;releaseMutation();await drawer.getByRole('alert').waitFor();
  assert.equal(await drawer.getByLabel('Review note (optional)',{exact:true}).inputValue(),`Retained pending note ${width}`);
  mode='success';await drawer.getByRole('button',{name:'Refresh item',exact:true}).click();await drawer.getByRole('button',{name:'Save review',exact:true,disabled:false}).waitFor();
  await drawer.getByRole('button',{name:'Cancel',exact:true}).click();await page.getByRole('alertdialog',{name:'Discard Review Note?',exact:true}).getByRole('button',{name:'Discard note',exact:true}).click();
  await drawer.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true,'Discard clears warning');
  evidence.checks.push(`Pending note/remount/duplicate/failure/discard ${width}`);
 }
 // A cleared session while away cannot be repopulated by an old completion.
 await (await openCard(cardOf(items[0]))).getByRole('button',{name:'Review item',exact:true}).click();drawer=page.getByRole('dialog',{name:'Review Audit Item',exact:true});
 await drawer.getByLabel('Review note (optional)',{exact:true}).fill('Old session note');
 holdMutation=true;const waitingClear=new Promise(resolve=>{mutationReached=resolve;});
 await drawer.getByRole('button',{name:'Save review',exact:true}).click();await waitingClear;
 await page.goBack();await offRoute();
 await page.evaluate(async()=>{const {queryClient}=await import('/src/api/queryClient.js');queryClient.clear();});
 holdMutation=false;releaseMutation();
 await page.waitForTimeout(200);
 assert.equal(await page.evaluate(async()=>{const {queryClient}=await import('/src/api/queryClient.js');return queryClient.getQueryCache().findAll({queryKey:['sales','audit-review-draft']}).length;}),0);
 assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
 assert.equal(await page.getByText('Review recorded.',{exact:true}).count(),0);
 evidence.checks.push('Cleared owner suppresses late outcome, draft recreation and toast');
 await goto(home);await loaded();holdExport=true;exportBehavior='error';
 const waitingExport=new Promise(resolve=>{exportReached=resolve;});
 await page.getByRole('button',{name:'Export CSV',exact:true}).click();await waitingExport;
 await page.evaluate(async()=>{const {queryClient}=await import('/src/api/queryClient.js');queryClient.clear();});
 holdExport=false;releaseExport();await page.waitForTimeout(200);
 assert.equal(await page.getByText('Synthetic expired-session export error',{exact:false}).count(),0);
 assert.equal(await page.locator('.sales-audit > [role="alert"]').count(),0);
 evidence.checks.push('Cleared owner suppresses late export failure as well as successful outcome');
 /* Touch targets: the design grows controls to 44px for a touch pointer, so the phone check runs on a touch device. */
 {
  const touch=await browser.newContext({viewport:{width:390,height:900},hasTouch:true,isMobile:true,reducedMotion:'reduce'});
  await touch.addInitScript(user=>{localStorage.setItem('sunaar.token','synthetic-audit-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
  await touch.route('**/*',handler);
  const phonePage=await touch.newPage();phonePage.on('pageerror',error=>evidence.errors.push(error.message));
  items=fresh();mode='success';historyMode='success';
  await phonePage.goto(home,{waitUntil:'domcontentloaded',timeout:60000});
  await phonePage.locator('#sales-audit-items').getByRole('button',{name:'Review item',exact:true}).first().waitFor({timeout:60000});
  const heights=async locator=>locator.evaluateAll(nodes=>nodes.map(node=>{const box=(node.closest('.ax-select-control,.ax-combo-control')||node).getBoundingClientRect();
   return {name:node.getAttribute('aria-label')||node.textContent.trim(),height:box.height,width:box.width};}));
  const bar=await heights(phonePage.locator('.ax-appbar-tools').getByRole('button',{name:/^(Apply filters|Reset)$/}));
  await phonePage.getByRole('button',{name:/^Filters/}).click();
  const phoneSheet=phonePage.getByRole('dialog',{name:'Filters',exact:true});await phoneSheet.waitFor();
  const inSheet=await heights(phoneSheet.locator('input[aria-label="Start date"], input[aria-label="End date"], button[aria-label="Review status"], .ax-modal-foot button'));
  assert.equal(inSheet.length,4);
  const small=[...bar,...inSheet].filter(box=>box.height<44);
  assert.deepEqual(small,[],`44px touch targets on a phone: ${JSON.stringify([...bar,...inSheet])}`);
  /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi hai"): the audit page at
     360 / 390 / 430 on this touch phone, as opened and with an item open (helpers/mobile-probe.mjs). */
  const openAudit=async()=>{items=fresh();await phonePage.goto(home,{waitUntil:'domcontentloaded',timeout:60000});
   await phonePage.locator('#sales-audit-items').getByRole('button',{name:'Review item',exact:true}).first().waitFor({timeout:60000});};
  evidence.phoneLayout=[];
  await sweepPhoneLayout(phonePage,'/sales/audit',{results:evidence.phoneLayout,open:openAudit});
  await sweepPhoneLayout(phonePage,'/sales/audit item open',{results:evidence.phoneLayout,open:async()=>{await openAudit();
   const first=phonePage.locator('#sales-audit-items .ax-list-card').first();await first.locator('button.ax-list-head').click();
   await first.getByRole('button',{name:'Review item',exact:true}).waitFor();}});
  await touch.close();
  evidence.checks.push('390 touch device: Filters sheet controls, Done, Apply filters and Reset are at least 44px');
 }
 /* Behaviour the batch-18 audit page no longer has; each is recorded, then reported together below. */
 await page.setViewportSize({width:1440,height:900});
 historyMode='error';items=fresh();mode='success';await goto(home);await loaded();
 const failedHistory=await openCard(cardOf(items[0]));
 await failedHistory.getByText('History could not be refreshed.',{exact:true}).waitFor();historyMode='success';
 await gap('A failed history read offers its own retry ("Try again" in the item), without reloading the page',async()=>{
  await failedHistory.getByRole('button',{name:'Try again',exact:true}).click({timeout:5000});await failedHistory.locator('nav.ax-pager').waitFor({timeout:5000});});
 await gap('The audit filters offer a showroom selection (only a URL ?branches= scope remains)',async()=>
  assert.ok(await page.getByRole('button',{name:'Showrooms',exact:true}).count(),'no Showrooms control in the audit filters'));
 assert.deepEqual(evidence.errors,[]);
 evidence.gaps=Object.fromEntries(gaps);
 assert.deepEqual([...gaps.keys()],[],`Audit behaviour the pre-batch-18 page had and the approved page does not (owner decision needed):\n - ${[...gaps.entries()].map(([k,v])=>`${k} [${v}]`).join('\n - ')}`);
 evidence.status='PASS';
} catch(error){evidence.status='FAIL';evidence.failure=error.stack;evidence.gaps=Object.fromEntries(gaps);if(page)await page.screenshot({path:path.join(output,'sales-audit-failure.png'),animations:'disabled'}).catch(()=>{});throw error;}
finally{releaseMutation?.();releaseExport?.();await browser.close();await fs.writeFile(path.join(output,process.env.SUNAAR_QA_AUDIT_LIFECYCLE_ONLY==='true'?'sales-audit-lifecycle-browser.json':'sales-audit-browser.json'),JSON.stringify(evidence,null,2));}
