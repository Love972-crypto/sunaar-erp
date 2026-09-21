import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));
const base=process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174';
const output=evidenceDir();
clearStaleFailure(output,'sales-audit-failure.png');
const evidence={fixtureOnly:true,widths:[],checks:[],requests:[],errors:[]};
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
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url()),request=route.request();
  if(!url.pathname.startsWith('/api'))return url.origin===new URL(base).origin?route.continue():route.abort();
  let data={rows:[],data:[],total:0,page:1,perPage:15,pages:0};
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
    data={metadata:{schemaVersion:2},group_id:item?.group_id,item,rows:all.slice((current-1)*15,current*15),total:all.length,page:current,perPage:15,pages:Math.ceil(all.length/15)};
   } else {
    if(requestMode==='error')return route.fulfill({status:503,json:{message:'Fixture summary unavailable'}});
    const codes=(url.searchParams.get('branchCodes')||'').split(',').filter(Boolean),valid=!codes.includes('OUTSIDE');
    let rows=valid&&requestMode!=='empty'?items.filter(item=>!codes.length||codes.includes(item.source_code)&&item.identity_state==='source_verified'):[];
    const q=(url.searchParams.get('q')||'').toLowerCase();if(q)rows=rows.filter(item=>JSON.stringify(item).toLowerCase().includes(q));
    const head={total_groups:rows.length,source_groups:rows.filter(r=>r.identity_state==='source_verified').length,identified_bills:2,
     active_count:rows.filter(r=>r.net_status==='active').length,unresolved_count:rows.filter(r=>r.net_status==='unresolved').length};
    const status=url.searchParams.get('status')||'all';if(status!=='all')rows=rows.filter(item=>item.net_status===status);
    const current=Number(url.searchParams.get('page')||1),complete=url.pathname.endsWith('/export');
    data={metadata:{schemaVersion:2},selection:{branchCodes:codes,valid},showrooms,head,total:rows.length,page:current,perPage:15,pages:Math.ceil(rows.length/15),
     rows:structuredClone(complete?rows:rows.slice((current-1)*15,current*15)),...(complete?{complete:requestExportBehavior!=='incomplete'}:{})};
   }
  }
  return route.fulfill({status:200,json:data});
 });
 page=await context.newPage();page.on('pageerror',error=>evidence.errors.push(error.message));
 const home=`${base}/sales/audit?from=2025-04-01&to=2025-04-30`;
 const goto=async url=>{try{await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});}catch(error){if(!/Timeout/.test(error.message))throw error;await page.reload({waitUntil:'domcontentloaded',timeout:60000});}};
 const main=()=>page.getByRole('region',{name:'Audit Items',exact:true});
 const loaded=()=>main().getByRole('button',{name:'Review item',exact:true}).first().waitFor({timeout:60000});
 const widths=process.env.SUNAAR_QA_AUDIT_LIFECYCLE_ONLY==='true'?[]:process.env.SUNAAR_QA_WIDTHS?process.env.SUNAAR_QA_WIDTHS.split(',').map(Number):[360,390,430,768,1024,1280,1440,1920];
 for(const width of widths){
  items=fresh();mode='success';delay=0;mutations=[];await page.setViewportSize({width,height:900});await goto(home+'&q=SAME');await loaded();await page.evaluate(()=>document.fonts.ready);
  const filterTrigger=page.getByRole('button',{name:/^Audit filters/});
  assert.equal(await filterTrigger.isVisible(),width<=1024,'Extended tablet filters use the drawer');
  if(width<=1024)await filterTrigger.click();
  const visibleControls=page.locator('.sales-reporting-filters :is(.ss-trigger,.date-display-input-wrap,.app-searchbar > input,.sales-reporting-filters__apply):visible');
  const controlRects=await visibleControls.evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {height:r.height,top:r.top};}));
  assert.ok(controlRects.length>=6);
  assert.ok(controlRects.every(rect=>Math.abs(rect.height-44)<1),`Common 44px controls ${width}: ${JSON.stringify(controlRects)}`);
  if(width>=1440)assert.ok(controlRects.every(rect=>Math.abs(rect.top-controlRects[0].top)<1),`Same desktop baseline ${width}`);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Filter overflow ${width}`);
  await page.screenshot({path:path.join(output,`sales-audit-filters-${width}.png`),animations:'disabled'});
  await page.locator('input[type="date"][aria-label="From"]:visible').fill('2025-04-02');
  const showroomPicker=page.getByRole('combobox',{name:'Showrooms',exact:true});await showroomPicker.click();
  await page.getByRole('option',{name:/Active synthetic showroom/}).click();await showroomPicker.press('Escape');
  const statusPicker=page.getByRole('combobox',{name:'Review status',exact:true});await statusPicker.click();
  await page.getByRole('option',{name:'Returned to first value',exact:true}).click();
  await page.getByRole('button',{name:'Clear search',exact:true}).click();
  await page.waitForFunction(()=>!new URL(location.href).searchParams.has('q'));
  assert.equal(new URL(page.url()).searchParams.get('from'),'2025-04-01');
  assert.equal(new URL(page.url()).searchParams.has('branches'),false);
  assert.equal(new URL(page.url()).searchParams.has('status'),false);
  assert.equal(await page.locator('input[type="date"][aria-label="From"]:visible').inputValue(),'2025-04-02');
  assert.match(await showroomPicker.innerText(),/Active synthetic/);assert.match(await statusPicker.innerText(),/Returned to first value/);
  await page.goBack();await page.getByLabel('Search audit',{exact:true}).filter({visible:true}).waitFor();
  assert.equal(await page.getByLabel('Search audit',{exact:true}).filter({visible:true}).inputValue(),'SAME');
  assert.equal(await page.locator('input[type="date"][aria-label="From"]:visible').inputValue(),'2025-04-01');
  assert.match(await showroomPicker.innerText(),/All historical showrooms/);assert.match(await statusPicker.innerText(),/All audit items/);
  evidence.checks.push(`Aligned filters, clear preserves pending siblings, Back restores applied URL ${width}`);
  await goto(home);await loaded();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Body overflow ${width}`);
  assert.equal(await main().getByRole('button',{name:'Review item',exact:true}).count(),14);
  assert.match(await main().innerText(),/Historical change|Identity unresolved/);
  await main().getByRole('button',{name:'Show History for SAME · TAG-0 · qty 1',exact:true}).focus();await page.keyboard.press('Enter');
  const history=page.getByRole('region',{name:'History for SAME · TAG-0 · qty 1 details',exact:true});
  await history.locator('[title="INR -9007199254740993.125"]').first().waitFor();
  assert.match(await history.innerText(),/205/);assert.match(await history.innerText(),/IST/);
  await history.getByRole('button',{name:'Last page',exact:true}).click();await history.getByText('change:1',{exact:true}).waitFor();
  assert.equal(evidence.requests.findLast(r=>r.path==='/api/sales/rso-audit').query.page,'14');
  assert.equal(evidence.requests.findLast(r=>r.path==='/api/sales/rso-audit').query.perPage,'15');
  assert.equal(evidence.requests.findLast(r=>r.path==='/api/sales/rso-audit').query.group_id,items[0].group_id);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Expanded overflow ${width}`);
  await main().getByRole('button',{name:'Hide History for SAME · TAG-0 · qty 1',exact:true}).click();
  await main().getByRole('button',{name:'Review item',exact:true}).first().click();
  let drawer=page.getByRole('dialog',{name:'Review Audit Item',exact:true});await drawer.waitFor();
  await drawer.getByLabel('Review note (optional)',{exact:true}).fill('Verified against captured evidence');
  delay=200;await drawer.getByRole('button',{name:'Save review',exact:true}).click();
  // The busy flag reaches the button through react-query's setTimeout(0) notify scheduler, so a single
  // isDisabled() read can land before that render. Wait (well inside the 200 ms held save) for it instead.
  await drawer.getByRole('button',{name:'Save review',exact:true,disabled:true}).waitFor({timeout:5000});
  await drawer.waitFor({state:'hidden'});delay=0;
  await main().getByRole('button',{name:'Undo review',exact:true}).first().waitFor();
  assert.equal(mutations.length,1);assert.equal(mutations[0].group_id,items[0].group_id);assert.equal(mutations[0].expected_change_id,'1');
  assert.equal(mutations[0].expected_review_id,null);assert.equal(mutations[0].note,'Verified against captured evidence');
  await main().getByRole('button',{name:'Undo review',exact:true}).first().click();drawer=page.getByRole('dialog',{name:'Undo Review',exact:true});await drawer.waitFor();
  await drawer.getByText('This adds a reopen event. Earlier reviews and notes remain in history.',{exact:true}).waitFor();
  await drawer.getByRole('button',{name:'Undo review',exact:true}).click();await drawer.waitFor({state:'hidden'});await loaded();
  assert.equal(mutations.length,2);assert.ok(mutations[1].expected_review_id);
  await main().getByRole('button',{name:'Next page',exact:true}).click();await main().getByText('Historical review note',{exact:true}).waitFor();
  assert.equal(await main().getByRole('button',{name:'Review item',exact:true}).count(),0);
  await main().getByRole('button',{name:'Show History for SAME · TAG-7',exact:true}).click();
  await main().getByText('Legacy note remains independent',{exact:true}).waitFor();
  await page.getByRole('navigation',{name:'Audit items pagination',exact:true}).getByRole('button',{name:'First page',exact:true}).click();await loaded();
  if(width===1440){
   const downloading=page.waitForEvent('download');await page.getByRole('button',{name:'Export CSV',exact:true}).click();
   const download=await downloading,csv=await fs.readFile(await download.path(),'utf8');
   assert.match(csv,/legacy-review:16/);assert.match(csv,/^\uFEFF?# Report,/);assert.match(csv,/Legacy note remains independent/);assert.match(csv,/Signed source quantity/);assert.match(csv,/All historical showrooms/);
   assert.equal(evidence.requests.findLast(r=>r.path.endsWith('/export')).query.from,'2025-04-01');
  }
  await page.screenshot({path:path.join(output,`sales-audit-${width}.png`),animations:'disabled'});
  evidence.widths.push(width);
 }
 await page.setViewportSize({width:1440,height:900});items=fresh();await goto(home);await loaded();
 mode='conflict';await main().getByRole('button',{name:'Review item',exact:true}).first().click();
 let drawer=page.getByRole('dialog',{name:'Review Audit Item',exact:true});await drawer.getByLabel('Review note (optional)',{exact:true}).fill('Keep my note after conflict');
 await drawer.getByRole('button',{name:'Save review',exact:true}).click();await drawer.getByRole('alert').waitFor();
 assert.equal(await drawer.getByLabel('Review note (optional)',{exact:true}).inputValue(),'Keep my note after conflict');
 assert.equal(await drawer.getByRole('button',{name:'Save review',exact:true}).isDisabled(),true);
 mode='success';items[0].latest_change_id='99';await drawer.getByRole('button',{name:'Refresh item',exact:true}).click();
 await drawer.getByText('This review covers change 99.',{exact:false}).waitFor();
 assert.equal(await drawer.getByLabel('Review note (optional)',{exact:true}).inputValue(),'Keep my note after conflict');
 await drawer.getByRole('button',{name:'Save review',exact:true}).click();await drawer.waitFor({state:'hidden'});assert.equal(mutations.at(-1).expected_change_id,'99');
 evidence.checks.push('conflict keeps note; explicit refresh adopts new anchor; save then succeeds');
 mode='error';await page.getByRole('button',{name:'Reload',exact:true}).click();await main().getByText('Could not load records',{exact:true}).waitFor();
 mode='success';await main().getByRole('button',{name:'Try again',exact:true}).click();await loaded();
 mode='empty';await page.getByRole('button',{name:'Reload',exact:true}).click();await main().getByText('No audit items match',{exact:true}).waitFor();
 assert.equal(await main().getByRole('button',{name:'Next page',exact:true}).isDisabled(),true);
 mode='success';await goto(home+'&branches=OUTSIDE');await main().getByText('This showroom selection is unavailable.',{exact:false}).waitFor();
 assert.equal(await main().getByRole('button',{name:'Review item',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'Export CSV',exact:true}).isDisabled(),true);
 evidence.checks.push('summary error retry, empty attached pager, invalid scope blocks report/export');
 await goto(home);await loaded();historyMode='error';
 await main().getByRole('button',{name:'Show History for SAME · TAG-0 · qty 1',exact:true}).click();
 const failedHistory=page.getByRole('region',{name:'History for SAME · TAG-0 · qty 1 details',exact:true});
 await failedHistory.getByText('Could not load records',{exact:true}).waitFor();historyMode='success';
 await failedHistory.getByRole('button',{name:'Try again',exact:true}).click();await failedHistory.getByText('change:205',{exact:true}).waitFor();
 await main().getByRole('button',{name:'Hide History for SAME · TAG-0 · qty 1',exact:true}).click();
 mode='bad-ack';await main().getByRole('button',{name:'Review item',exact:true}).first().click();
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
 evidence.checks.push('history error retries; unconfirmed review retains note and blocks retry; incomplete export never downloads');
 for(const width of [360,1440]) {
  await page.setViewportSize({width,height:900});items=fresh();mode='success';
  await goto(`${base}/org/dashboard`);await page.getByRole('button',{name:'Refresh dashboard',exact:true}).waitFor();
  const menu=page.getByRole('button',{name:'Open navigation',exact:true});if(await menu.isVisible())await menu.click();
  const salesGroup=page.locator('.sb-group-head[title="Sales"]');if(await salesGroup.getAttribute('aria-expanded')!=='true')await salesGroup.click();
  await page.locator('a[href="/sales/audit"]').filter({visible:true}).first().click();await loaded();
  await main().getByRole('button',{name:'Review item',exact:true}).first().click();
  drawer=page.getByRole('dialog',{name:'Review Audit Item',exact:true});await drawer.getByLabel('Review note (optional)',{exact:true}).fill(`Retained pending note ${width}`);
  mode='conflict';holdMutation=true;const waiting=new Promise(resolve=>{mutationReached=resolve;});const before=mutations.length;
  await drawer.getByRole('button',{name:'Save review',exact:true}).evaluate(button=>{button.click();button.click();});await waiting;
  assert.equal(mutations.length,before+1);
  await page.goBack();await page.getByRole('button',{name:'Refresh dashboard',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),false,'Pending note warning persists off-route');
  await page.goForward();await drawer.waitFor();
  assert.equal(await drawer.getByLabel('Review note (optional)',{exact:true}).inputValue(),`Retained pending note ${width}`);
  assert.equal(await drawer.getByRole('button',{name:'Save review',exact:true}).isDisabled(),true);
  await drawer.getByRole('button',{name:'Save review',exact:true}).evaluate(button=>button.click());assert.equal(mutations.length,before+1);
  holdMutation=false;releaseMutation();await drawer.getByRole('alert').waitFor();
  assert.equal(await drawer.getByLabel('Review note (optional)',{exact:true}).inputValue(),`Retained pending note ${width}`);
  mode='success';await drawer.getByRole('button',{name:'Refresh item',exact:true}).click();await drawer.getByRole('button',{name:'Save review',exact:true}).waitFor({state:'visible'});
  await drawer.getByRole('button',{name:'Cancel',exact:true}).click();await page.getByRole('alertdialog',{name:'Discard Review Note?',exact:true}).getByRole('button',{name:'Discard note',exact:true}).click();
  await drawer.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true,'Discard clears warning');
  evidence.checks.push(`Pending note/remount/duplicate/failure/discard ${width}`);
 }
 // A cleared session while away cannot be repopulated by an old completion.
 await main().getByRole('button',{name:'Review item',exact:true}).first().click();drawer=page.getByRole('dialog',{name:'Review Audit Item',exact:true});
 await drawer.getByLabel('Review note (optional)',{exact:true}).fill('Old session note');
 holdMutation=true;const waitingClear=new Promise(resolve=>{mutationReached=resolve;});
 await drawer.getByRole('button',{name:'Save review',exact:true}).click();await waitingClear;
 await page.goBack();await page.getByRole('button',{name:'Refresh dashboard',exact:true}).waitFor();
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
 assert.deepEqual(evidence.errors,[]);evidence.status='PASS';
} catch(error){evidence.status='FAIL';evidence.failure=error.stack;if(page)await page.screenshot({path:path.join(output,'sales-audit-failure.png'),animations:'disabled'}).catch(()=>{});throw error;}
finally{releaseMutation?.();releaseExport?.();await browser.close();await fs.writeFile(path.join(output,process.env.SUNAAR_QA_AUDIT_LIFECYCLE_ONLY==='true'?'sales-audit-lifecycle-browser.json':'sales-audit-browser.json'),JSON.stringify(evidence,null,2));}
