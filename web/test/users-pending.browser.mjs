import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const report = { fixtureOnly: true, checks: [], pageErrors: [], mutations: [], blockedExternal: [], apiRequests: [] };
let actorRole = 'super_admin';
const actor = () => ({ id: 999999, role: actorRole, account_type: 'admin', full_name: 'Synthetic Administrator', email: 'operator@example.invalid', branch_ids: [] });
const branchMeta = id => ({ id, code: id === 10 ? 'OLD' : id === 9 ? 'NEW' : id === 7 ? 'TEST' : null, name: id === 10 ? 'Historical showroom' : id === 9 ? 'Registered showroom' : id === 7 ? 'Trading showroom' : null });
/* 56 rows: the page size is now 50 (PAGINATION_PAGE_SIZE), so the all-pages export still requests a second page. */
const seed = () => Array.from({ length: 56 }, (_, i) => {
 const ids = i === 0 ? [10,999,7] : i === 2 ? [9,7] : [i % 2 ? 9 : 7];
 return { id: i === 4 ? 999999 : i + 101, account_type: 'employee', full_name: `Fixture user ${i + 1}`, email: i === 4 ? 'operator@example.invalid' : `fixture${i+1}@example.invalid`, emp_code: `FX${String(i+1).padStart(2,'0')}`, role: i === 0 ? 'inventory' : i === 1 ? 'floor_manager' : i === 2 ? 'branch_manager' : 'user', branch_id: ids[0], branch_ids: ids, branches: ids.map(branchMeta), branch_code: branchMeta(ids[0]).code, branch_name: branchMeta(ids[0]).name, is_active: i === 0 ? null : i % 2 ? false : true, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-01T00:00:00Z', last_login_at: null };
});
let records = seed(); let listMode = 'success'; let rosterMode = 'success'; let operationMode = 'success'; let secondPageFail = false;
let holdExport = false; let exportWait; let exportRelease; let exportReached;
let hold = false; let release; let reached; let listRelease; let listWait; let lastRawMutation; const listRequests = [];
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true }); let page;
const deadline = setTimeout(() => { report.failure = 'User fixture deadline exceeded'; browser.close().catch(() => {}); }, 300000);
try {
 const context = await browser.newContext({ acceptDownloads: true });
 const seedSession = () => { localStorage.setItem('sunaar.token', 'synthetic-users'); if (!localStorage.getItem('sunaar.user')) localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', email: 'operator@example.invalid' })); };
 await context.addInitScript(seedSession);
 const answer = async route => {
  const req = route.request(); const url = new URL(req.url()); const endpoint = url.pathname;
  if (!endpoint.startsWith('/api/')) { if (url.origin === new URL(base).origin) return route.continue(); report.blockedExternal.push(url.origin); return route.abort(); }
  report.apiRequests.push({ endpoint, method: req.method() });
  if (endpoint === '/api/auth/login') return route.fulfill({ json: { token: 'synthetic-new-session', user: actor() } });
  if (endpoint === '/api/auth/me') return route.fulfill({ json: { user: actor() } });
  if (endpoint === '/api/org/branches/lookup') return route.fulfill(rosterMode === 'error' ? { status: 503, json: { message: 'Synthetic user roster unavailable' } } : { json: { branches: [branchMeta(7), branchMeta(9)] } });
  if (endpoint === '/api/org/users' && req.method() === 'GET') {
   if (listMode === 'slow') await listWait;
   if (listMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic user directory unavailable' } });
   const args = Object.fromEntries(url.searchParams); listRequests.push(args);
   if(holdExport && Number(args.page)===2){exportReached?.();await exportWait;}
   if (secondPageFail && Number(args.page) === 2) { secondPageFail = false; return route.fulfill({ status: 503, json: { message: 'Synthetic user export page failed' } }); }
   const q = (args.q || '').toLowerCase(); const statuses = (args.is_active || '').split(',').filter(Boolean); const ids = (args.branch_id || '').split(',').filter(Boolean);
   const all = listMode === 'empty' ? [] : records.filter(row => (!q || [row.full_name, row.email, row.emp_code].join(' ').toLowerCase().includes(q)) && (statuses.length !== 1 || statuses.includes(String(row.is_active))) && (!ids.length || row.branch_ids.some(id => ids.includes(String(id)))));
   const current = Number(args.page) || 1;
   return route.fulfill({ json: { data: all.slice((current-1)*50,current*50), pagination: { page: current, pages: Math.ceil(all.length/50), total: all.length, perPage: 50 } } });
  }
  if (endpoint === '/api/org/users/template') return route.fulfill({ contentType: 'text/csv', body: 'Employee Code,Branch Code,Name,Email,Password\nFIXTURE,NEW,Synthetic user,fixture@example.invalid,SyntheticPass123\n' });
  if (endpoint.startsWith('/api/org/users') && req.method() !== 'GET') {
   const body = endpoint.endsWith('/bulk') ? null : req.postDataJSON(); lastRawMutation = body;
   const safe = body ? { ...body, ...(body.password ? { password: '[synthetic credential redacted]' } : {}) } : 'synthetic file';
   report.mutations.push({ method: req.method(), endpoint, payload: safe });
   if (hold) { reached?.(); await new Promise(resolve => { release = resolve; }); }
   if (operationMode === 'error') return route.fulfill({ status: 503, json: { message: 'Rejected credential SyntheticPending123'  } });
   if (operationMode === 'linked') return route.fulfill({ status: 409, json: { message: 'This user still has linked records and cannot be deleted.' } });
   if (endpoint.endsWith('/bulk')) return route.fulfill({ json: { inserted: 1, skipped: 2, total: 4, errors: [{ row: 3, message: 'Inserted row echoed SyntheticPending123' }, { row: 4, message: 'Existing email skipped.' }, { row: 5, message: 'Showroom is not active.' }] } });
   const id = Number(endpoint.split('/').at(-1)); const { password: _password, ...storedFields } = body || {};
   if (req.method() === 'POST') {
    const adminAccount = ['admin','super_admin'].includes(body.role);
    const ids = body.branch_ids || []; const row = { ...storedFields, id: 900001, account_type: adminAccount ? 'admin' : 'employee', branch_id: ids[0] || null, branches: ids.map(branchMeta), branch_code: branchMeta(ids[0]).code, branch_name: branchMeta(ids[0]).name, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-01T00:00:00Z' };
    if (!adminAccount) records.unshift(row); return route.fulfill({ json: row });
   }
   if (req.method() === 'PUT') { records = records.map(row => row.id === id ? { ...row, ...storedFields, branch_id: body.branch_ids[0] || null, branches: body.branch_ids.map(branchMeta) } : row); return route.fulfill({ json: records.find(row => row.id === id) }); }
   if (req.method() === 'DELETE') { records = records.filter(row => row.id !== id); return route.fulfill({ json: { ok: true } }); }
  }
  return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated endpoint unavailable' } });
 };
 await context.route('**/*', answer);
 page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000); page.on('pageerror', error => report.pageErrors.push(error.message));
 const list = () => page.locator('#org-users-list'); const visibleButton = name => page.getByRole('button',{name,exact:true}).filter({visible:true});
 const overflow = async label => assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,label);
 const screenshot = name => page.screenshot({path:path.join(output,name),animations:'disabled',timeout:45000});
 const openFilters = async()=>{const button=page.getByRole('button',{name:/^Filters/});if(await button.isVisible())await button.click();};
 const field = name=>page.getByLabel(name,{exact:true}).filter({visible:true});
 const editDialog = ()=>page.getByRole('dialog',{name:'Edit user',exact:true});
 const closeDirty = async drawer=>{await drawer.getByRole('button',{name:'Cancel',exact:true}).click();await page.getByRole('alertdialog',{name:'Discard user changes?',exact:true}).getByRole('button',{name:'Discard changes',exact:true}).click();await drawer.waitFor({state:'hidden'});};
 const refreshFixture = ()=>page.evaluate(async()=>{const{queryClient}=await import('/src/api/queryClient.js');await queryClient.invalidateQueries({queryKey:['org','users']});});
 const draftSnapshot = ()=>page.evaluate(async()=>{const{queryClient}=await import('/src/api/queryClient.js');return queryClient.getQueryData(['org','directory-draft','admin:999999:super_admin:','users'])||null;});

 /* The org dashboard's header Refresh control is hidden below 905px; its title marks that the page has loaded. */
 const dashboard = () => page.getByRole('heading',{name:'Org Dashboard',exact:true});
 /* Batch 18 (anvatrix): each user is a RecordList card; its row actions sit in the collapsible body and no longer carry the row name. */
 const card=name=>list().locator('.ax-list-card').filter({has:page.locator('.ax-list-title').getByText(name,{exact:true})}),head=name=>card(name).locator('button.ax-list-head');
 const act=async(name,label)=>{if(await head(name).getAttribute('aria-expanded')!=='true')await head(name).click();await card(name).locator('.ax-list-actions').getByRole('button',{name:label,exact:true}).click();};
 const startDirectory = async () => {
  await page.goto(base+'/org/dashboard'); await dashboard().waitFor();
  await page.locator('a[href="/org/users"]').filter({visible:true}).first().click();
  await list().getByText('Records: 56',{exact:false}).waitFor();
 };
 const awayAndBack = async () => {
  await page.goBack(); await dashboard().waitFor();
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),false,'warning remains while route is away');
  await page.goForward();
 };
 const safeSnapshot = async () => {
  const value=await draftSnapshot(); assert.equal(JSON.stringify(value).includes('SyntheticPending123'),false); return value;
 };
 const holdRequest = async (button, mode='error') => {
  operationMode=mode;hold=true;const ready=new Promise(resolve=>{reached=resolve;});const count=report.mutations.length;
  await button.evaluate(node=>{node.click();node.click();});await ready;assert.equal(report.mutations.length,count+1);return count;
 };
 const settle = () => {hold=false;release();release=null;};
 for (const width of [360,390,430,768,1024,1280,1440,1920]) {
  console.log(`Pending user edit ${width}`);records=seed();await page.setViewportSize({width,height:900});
  await page.goto(base+'/org/dashboard');await dashboard().waitFor();
  // Browser history navigation exercises route lifecycle; mobile drawer controls
  // themselves are covered by the full Users/shared matrices.
  await page.locator('a[href="/org/users"]').first().evaluate(link=>link.click());
  await list().getByText('Records: 56',{exact:false}).waitFor();
  await act('Fixture user 1','Edit');const edit=editDialog();
  await edit.locator('#org-users-full_name').fill(`Pending review ${width}`);
  await edit.locator('#org-users-password').fill('SyntheticPending123');await edit.locator('#org-users-password2').fill('SyntheticPending123');
  const before=await holdRequest(edit.getByRole('button',{name:'Save changes',exact:true}));
  let value=await safeSnapshot();assert.equal(value.operation,'save');assert.equal(value.submitted.target.id,101);
  await awayAndBack();await edit.waitFor();assert.equal(await edit.locator('#org-users-full_name').isDisabled(),true);
  assert.equal(await edit.locator('#org-users-full_name').inputValue(),`Pending review ${width}`);assert.equal(await edit.locator('#org-users-password').inputValue(),'');
  await edit.getByRole('button',{name:'Save changes',exact:true}).evaluate(node=>{node.click();node.click();});assert.equal(report.mutations.length,before+1);
  await page.keyboard.press('Escape');assert.equal(await edit.isVisible(),true);await overflow(`pending edit ${width}`);settle();
  await edit.getByText('Save failed. Your changes are retained.',{exact:true}).waitFor();value=await safeSnapshot();assert.equal(value.operation,'');
  await edit.getByRole('button',{name:'Save changes',exact:true}).click();await page.waitForFunction(()=>document.activeElement.id==='org-users-password');assert.equal(report.mutations.length,before+1);
  await edit.getByRole('button',{name:'Skip password change',exact:true}).click();
  const retryBefore=await holdRequest(edit.getByRole('button',{name:'Save changes',exact:true}),'success');
  await awayAndBack();await edit.waitFor();settle();await edit.waitFor({state:'hidden'});assert.equal(await draftSnapshot(),null);
  assert.equal(report.mutations.length,retryBefore+1);assert.equal('password' in lastRawMutation,false);
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true,'success removes unsaved warning');
  report.checks.push({width,pendingEditRemount:'pass',repeatSubmitBlocked:'pass',passwordNeverCachedOrRestored:'pass',failureRetryAndSuccessReset:'pass',unloadWarningAcrossNavigation:'pass'});
 }
 console.log('Pending create and row confirmation');records=seed();await page.setViewportSize({width:1440,height:900});await startDirectory();
 await visibleButton('Add user').click();let drawer=page.getByRole('dialog',{name:'Add user',exact:true});
 for(const[id,value]of[['full_name','Pending new user'],['email','pending@example.invalid'],['emp_code','PENDING1'],['password','SyntheticPending123'],['password2','SyntheticPending123']])await drawer.locator('#org-users-'+id).fill(value);
 await drawer.getByRole('combobox',{name:'Showroom access',exact:true}).click();await page.getByRole('option',{name:'NEW · Registered showroom',exact:true}).click();
 let count=await holdRequest(drawer.getByRole('button',{name:'Add user',exact:true}),'success');await awayAndBack();await drawer.waitFor();await safeSnapshot();
 assert.equal(await drawer.getByRole('button',{name:'Add user',exact:true}).isDisabled(),true);settle();await drawer.waitFor({state:'hidden'});assert.equal(await draftSnapshot(),null);assert.equal(report.mutations.length,count+1);
 records=seed();await refreshFixture();await act('Fixture user 3','Deactivate');
 const confirm=page.getByRole('alertdialog',{name:'Deactivate user?',exact:true});count=await holdRequest(confirm.getByRole('button',{name:'Deactivate',exact:true}));
 await awayAndBack();await confirm.waitFor();assert.equal(await confirm.getByRole('button',{name:'Deactivate',exact:true}).isDisabled(),true);settle();await confirm.getByText('The change could not be saved. Try again.',{exact:true}).waitFor();
 operationMode='success';await confirm.getByRole('button',{name:'Deactivate',exact:true}).click();await confirm.waitFor({state:'hidden'});assert.equal(report.mutations.length,count+2);
 report.checks.push({pendingCreateSuccessClearsRestoredForm:'pass',pendingConfirmationFailureRetry:'pass'});

 await act('Fixture user 15','Delete');const deletion=page.getByRole('alertdialog',{name:'Delete user?',exact:true});
 count=await holdRequest(deletion.getByRole('button',{name:'Delete',exact:true}),'success');await awayAndBack();await deletion.waitFor();assert.equal(await deletion.getByRole('button',{name:'Delete',exact:true}).isDisabled(),true);settle();await deletion.waitFor({state:'hidden'});assert.equal(report.mutations.length,count+1);records=seed();await refreshFixture();
 console.log('Pending export and cleared owner download suppression');
 holdExport=true;exportWait=new Promise(resolve=>{exportRelease=resolve;});let exportReady=new Promise(resolve=>{exportReached=resolve;});
 await visibleButton('Export filtered').click();await exportReady;await awayAndBack();await list().waitFor();assert.equal(await visibleButton('Export filtered').isDisabled(),true);assert.equal((await safeSnapshot()).operation,'export');
 let downloaded=page.waitForEvent('download');holdExport=false;exportRelease();await downloaded;await page.waitForFunction(async()=>{const{queryClient}=await import('/src/api/queryClient.js');return !queryClient.getQueryData(['org','directory-draft','admin:999999:super_admin:','users'])?.operation;});
 holdExport=true;exportWait=new Promise(resolve=>{exportRelease=resolve;});exportReady=new Promise(resolve=>{exportReached=resolve;});
 await visibleButton('Export filtered').click();await exportReady;await page.goBack();await dashboard().waitFor();
 await page.evaluate(async()=>{const{queryClient}=await import('/src/api/queryClient.js');queryClient.clear();});await page.goForward();await list().getByText('Records: 56',{exact:false}).waitFor();
 await visibleButton('Add user').click();drawer=page.getByRole('dialog',{name:'Add user',exact:true});await drawer.locator('#org-users-full_name').fill('Export replacement draft');
 let lateDownload=false;const captureDownload=()=>{lateDownload=true;};page.on('download',captureDownload);const exportResponse=page.waitForResponse(res=>res.url().includes('/api/org/users?')&&new URL(res.url()).searchParams.get('page')==='2');
 holdExport=false;exportRelease();await exportResponse;await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));page.off('download',captureDownload);
 assert.equal(lateDownload,false);assert.equal((await safeSnapshot()).form.full_name,'Export replacement draft');await closeDirty(drawer);
 report.checks.push({pendingDeleteRemountSuccess:'pass',pendingExportRemount:'pass',cacheClearSuppressesLateDownload:'pass',newDraftSurvivesOldExportFinally:'pass'});
 console.log('Pending upload, safe partial results and file reselect');
 const file={name:'users-pending.csv',mimeType:'text/csv',buffer:Buffer.from('Employee Code,Branch Code,Name,Email,Password\nPENDING,NEW,Pending,pending@example.invalid,SyntheticPending123\n')};
 await visibleButton('Bulk upload').click();let bulk=page.getByRole('dialog',{name:'Bulk Upload - Users',exact:true});await bulk.locator('input[type=file]').setInputFiles(file);
 count=await holdRequest(bulk.getByRole('button',{name:'Upload',exact:true}),'success');await awayAndBack();await bulk.waitFor();
 await bulk.getByText('Your upload is still running. Its result will appear here. Selected files are not restored after navigation.',{exact:true}).waitFor();
 assert.equal(await bulk.locator('input[type=file]').evaluate(input=>input.files.length),0);assert.equal(await bulk.getByRole('button',{name:'Choose file',exact:true}).isDisabled(),true);
 await page.keyboard.press('Escape');assert.equal(await bulk.isVisible(),true);await safeSnapshot();settle();
 await bulk.getByText('Inserted: 1 · Updated: Not reported · Row errors: 3',{exact:true}).waitFor();await safeSnapshot();
 assert.equal(await bulk.getByText('Inserted row echoed SyntheticPending123',{exact:true}).count(),0);assert.equal(report.mutations.length,count+1);
 await bulk.getByRole('button',{name:'Done',exact:true}).click();await visibleButton('Bulk upload').click();await bulk.locator('input[type=file]').setInputFiles(file);
 count=await holdRequest(bulk.getByRole('button',{name:'Upload',exact:true}));await awayAndBack();await bulk.waitFor();settle();
 await bulk.getByText('Upload failed. Your selected file can be retried; after navigation, choose the file again.',{exact:true}).waitFor();
 assert.equal(await bulk.getByRole('button',{name:'Upload',exact:true}).isDisabled(),true);await bulk.locator('input[type=file]').setInputFiles(file);
 operationMode='success';await bulk.getByRole('button',{name:'Upload',exact:true}).click();await bulk.getByText('Inserted: 1 · Updated: Not reported · Row errors: 3',{exact:true}).waitFor();
 assert.equal(report.mutations.length,count+2);await bulk.getByRole('button',{name:'Done',exact:true}).click();
 report.checks.push({pendingUploadResultRestored:'pass',uploadFileNeverCachedOrRestored:'pass',untrustedResponseEchoNotCached:'pass',failedUploadRequiresFileReselect:'pass',partialResultRetry:'pass'});
 console.log('Late save after sign-out and same-actor sign-in');records=seed();await startDirectory();
 await act('Fixture user 1','Edit');let edit=editDialog();await edit.locator('#org-users-full_name').fill('Old session edit');
 count=await holdRequest(edit.getByRole('button',{name:'Save changes',exact:true}),'success');await page.goBack();await dashboard().waitFor();await page.getByRole('button',{name:'Sign out',exact:true}).click();
 await page.waitForURL(url=>url.pathname==='/login');assert.equal(await draftSnapshot(),null);
 await page.locator('#email').fill('operator@example.invalid');await page.locator('#password').fill('SyntheticPending123');await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.waitForURL(url=>url.pathname!=='/login');/* The anvatrix side navigation has no collapsible Organization group; its links are always listed. */
 await page.locator('a[href="/org/users"]').filter({visible:true}).first().click();await list().getByText('Records: 56',{exact:false}).waitFor();await visibleButton('Add user').click();drawer=page.getByRole('dialog',{name:'Add user',exact:true});await drawer.locator('#org-users-full_name').fill('New session draft');
 const response=page.waitForResponse(res=>res.url().includes('/api/org/users/employee/101')&&res.request().method()==='PUT');settle();await response;
 await page.waitForFunction(async()=>{const{queryClient}=await import('/src/api/queryClient.js');const data=queryClient.getQueryData(['org','directory-draft','admin:999999:super_admin:','users']);return data?.form?.full_name==='New session draft'&&!data.operation;});
 assert.equal(await drawer.locator('#org-users-full_name').inputValue(),'New session draft');assert.equal(await page.getByText('User updated.',{exact:true}).count(),0);await safeSnapshot();
 await closeDirty(drawer);report.checks.push({logoutClearsOwner:'pass',sameActorLoginGetsNewOwner:'pass',lateSuccessCannotClearNewDraftOrToast:'pass'});
 /* Phone layout (owner 24-Sep-2026): the Edit user drawer with a new password typed (the sign-out note shows), on a touch phone at 360 / 390 / 430. Nothing is saved. */
 records=seed();operationMode='success';hold=false;report.phoneLayout=[];
 await phoneSweep(browser,{name:'users-pending',output,results:report.phoneLayout,contextOptions:{acceptDownloads:true},
  prepare:async phoneContext=>{await phoneContext.addInitScript(seedSession);await phoneContext.route('**/*',answer);},
  onPage:phone=>phone.on('pageerror',error=>report.pageErrors.push(error.message)),
  states:[{label:'edit drawer with password',checks:['overflow','edges','rows','touch'],open:async phone=>{
   await phone.goto(base+'/org/users');await phone.locator('#org-users-list').getByText('Records: 56',{exact:false}).waitFor();
   const phoneCard=phone.locator('#org-users-list .ax-list-card').filter({has:phone.locator('.ax-list-title').getByText('Fixture user 1',{exact:true})});
   await phoneCard.locator('button.ax-list-head').click();await phoneCard.locator('.ax-list-actions').getByRole('button',{name:'Edit',exact:true}).click();
   const drawer=phone.getByRole('dialog',{name:'Edit user',exact:true});await drawer.locator('#org-users-password').fill('SyntheticPending123');await drawer.locator('#org-users-password2').fill('SyntheticPending123');
  }}]});
 report.checks.push({phoneLayoutProbe:'pass',widths:[360,390,430]});
 assert.deepEqual(report.pageErrors,[]);
}catch(error){report.failure=error.message;if(page)report.failureBody=await page.locator('body').innerText().catch(()=>'');throw error;}
finally{clearTimeout(deadline);release?.();listRelease?.();exportRelease?.();await browser.close();await fs.writeFile(path.join(output,'users-pending-browser.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify({checks:report.checks,pageErrors:report.pageErrors,mutationCount:report.mutations.length},null,2));
