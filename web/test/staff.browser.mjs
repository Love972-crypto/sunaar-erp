import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
/* Staff directory fixture. Synthetic data only. Writes: answerLiveEvents
   answers the realtime ticket (POST /api/events/ticket); staff writes are the
   flows under test and are recorded in report.mutations; any other write is
   recorded in report.unexpectedWrites and fails the run. The last step
   (W3-03 / U055) runs in its own context on a fake clock: an Add staff draft
   survives six idle minutes away from the page while an ordinary unobserved
   query is collected after the 5-minute gcTime, reopens on return, and is
   removed by queryClient.clear() (logout). */
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const finalOnly=process.env.SUNAAR_QA_STAFF_FINAL==='1';
const report = { fixtureOnly: true, checks: [], pageErrors: [], mutations: [], unexpectedWrites: [], blockedExternal: [], apiRequests: [] };
let listMode = 'success'; let rosterMode = 'success'; let operationMode = 'success'; let hold = false; let release; let holdReached; let listRelease; let listWait; let secondPageFail = false; let listRequests = [];
/* 56 rows: the page size is now 50 (PAGINATION_PAGE_SIZE), so paging and the all-pages export still cross a page boundary. */
const seed = () => Array.from({ length: 56 }, (_, index) => ({ id: index + 101, full_name: `Fixture staff ${index + 1}`, emp_code: `OS${String(index + 1).padStart(3,'0')}`, staff_role: index % 2 ? 'floor_manager' : 'other_staff', role_display: index % 2 ? 'Floor Manager' : 'Other Staff', branch_id: index === 0 ? 99 : index === 1 ? 10 : index % 2 ? 9 : 7, branch_code: index === 0 ? null : index === 1 ? 'OLD' : index % 2 ? 'NEW' : 'TEST', branch_name: index === 0 ? null : index === 1 ? 'Historical showroom' : index % 2 ? 'Registered showroom' : 'Trading showroom', is_active: index === 0 ? null : index === 1 ? false : true, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-01T00:00:00Z' }));
let records = seed(); let extraBranch = false;
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true }); let page;
const deadline=setTimeout(()=>{report.failure='Staff fixture deadline exceeded';browser.close().catch(()=>{});},480000);
/* One context per flow: the same principal (id 999999, super_admin) and the same route handler. */
const seedStaffSession = () => { localStorage.setItem('sunaar.token', 'synthetic-staff'); localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator' })); };
const fixtureContext = async () => {
 const context = await browser.newContext({ acceptDownloads: true });
 await context.addInitScript(seedStaffSession);
 await context.route('**/*', handleRoute);
 return context;
};
async function handleRoute(route) {
  const req = route.request(); const url = new URL(req.url()); const endpoint = url.pathname;
  if (!endpoint.startsWith('/api/')) { if (url.origin === new URL(base).origin) return route.continue(); report.blockedExternal.push(url.origin); return route.abort(); }
  const live = answerLiveEvents(route); if (live) return live;
  report.apiRequests.push({endpoint,method:req.method()});
  if (endpoint === '/api/auth/me') return route.fulfill({ json: { user: { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] } } });
  if (endpoint === '/api/org/branches/lookup') return route.fulfill(rosterMode === 'error' ? { status: 503, json: { message: 'Synthetic roster unavailable' } } : { json: { branches: [{ id: 7, code: 'TEST', name: 'Trading showroom' }, { id: 9, code: 'NEW', name: 'Registered showroom' }, ...(extraBranch ? [{ id: 19, code: 'FRESH', name: 'Newly registered showroom' }] : [])] } });
  if (endpoint === '/api/org/staff' && req.method() === 'GET') {
   if (listMode === 'slow') await listWait;
   if (listMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic staff unavailable' } });
   const args = Object.fromEntries(url.searchParams); listRequests.push(args);
   if (secondPageFail && Number(args.page) === 2) { secondPageFail = false; return route.fulfill({ status: 503, json: { message: 'Synthetic staff export page failed' } }); }
   const q = String(args.q || '').toLowerCase(); const roles = String(args.role || '').split(',').filter(Boolean); const branches = String(args.branch_id || '').split(',').filter(Boolean); const statuses = String(args.is_active || '').split(',').filter(Boolean);
   const all = listMode === 'empty' ? [] : records.filter(row => (!q || `${row.full_name} ${row.emp_code}`.toLowerCase().includes(q)) && (!roles.length || roles.includes(row.staff_role)) && (!branches.length || branches.includes(String(row.branch_id))) && (statuses.length !== 1 || statuses.includes(String(row.is_active))));
   const current = Number(args.page) || 1;
   return route.fulfill({ json: { data: all.slice((current - 1) * 50, current * 50), pagination: { page: current, pages: Math.ceil(all.length / 50), total: all.length, perPage: 50 } } });
  }
  if (endpoint === '/api/org/staff/template') return route.fulfill({ contentType: 'text/csv', body: 'Employee Code,Branch Code,Name,Role\nFIXTURE,NEW,Fixture staff,Other Staff\n' });
  if (endpoint.startsWith('/api/org/staff') && req.method() !== 'GET') {
   const entry = { method: req.method(), endpoint, payload: endpoint.endsWith('/bulk') ? 'synthetic file' : req.postDataJSON() }; report.mutations.push(entry);
   if (hold) { holdReached?.(); await new Promise(resolve => { release = resolve; }); }
   if (operationMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic staff operation failed' } });
   if (endpoint.endsWith('/bulk')) return route.fulfill({ json: { inserted: 1, skipped: 2, total: 4, errors: [{ row: 3, message: 'Inactive showroom' }, { row: 4, message: 'Existing staff code skipped' }, { row: 5, message: 'Login account code skipped' }] } });
   const id = Number(endpoint.split('/').at(-1));
   if (req.method() === 'POST') { const row = { ...entry.payload, id: 999, role_display: 'Other Staff', branch_code: 'NEW', branch_name: 'Registered showroom', created_at: '2024-06-01T00:00:00Z' }; records.unshift(row); return route.fulfill({ json: row }); }
   if (req.method() === 'PUT') { records = records.map(row => row.id === id ? { ...row, ...entry.payload } : row); return route.fulfill({ json: records.find(row => row.id === id) }); }
   if (req.method() === 'DELETE') { records = records.filter(row => row.id !== id); return route.fulfill({ json: { ok: true } }); }
  }
  if (req.method() !== 'GET') { report.unexpectedWrites.push(`${req.method()} ${endpoint}`); return route.fulfill({ status: 405, json: { message: 'Fixture is read-only here' } }); }
  return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated endpoint unavailable' } });
}
try {
 const context = await fixtureContext();
 page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000); page.on('pageerror', error => report.pageErrors.push(error.message));
 const list = () => page.locator('#org-staff-list');
 const visibleButton = name => page.getByRole('button', { name, exact: true }).filter({ visible: true });
 const overflow = async label => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, label);
 const screenshot = name => page.screenshot({ path: path.join(output, name), animations: 'disabled', timeout: 45000 });
 const openFilters = async () => { const button = page.getByRole('button', { name: /^Filters/ }); if (await button.isVisible()) await button.click(); };
 const field = name => page.getByLabel(name, { exact: true }).filter({ visible: true });
 const bulk = () => page.getByRole('dialog', { name: 'Bulk Upload - Staff', exact: true });
 const closeDirty = async drawer => { await drawer.getByRole('button', { name: 'Cancel', exact: true }).click(); await page.getByRole('alertdialog', { name: 'Discard staff changes?', exact: true }).getByRole('button', { name: 'Discard changes', exact: true }).click(); await drawer.waitFor({ state: 'hidden' }); };
 const refreshFixture = () => page.evaluate(async () => { const { queryClient } = await import('/src/api/queryClient.js'); await queryClient.invalidateQueries({ queryKey: ['org', 'staff'] }); });
 /* Batch 18 (anvatrix): each staff record is a RecordList card; its row actions sit in the collapsible body and no longer carry the row name. */
 const card = name => list().locator('.ax-list-card').filter({ has: page.locator('.ax-list-title').getByText(name, { exact: true }) }); const head = name => card(name).locator('button.ax-list-head');
 const openCard = async name => { if (await head(name).getAttribute('aria-expanded') !== 'true') await head(name).click(); };
 const act = async (name, label) => { await openCard(name); await card(name).locator('.ax-list-actions').getByRole('button', { name: label, exact: true }).click(); };
 const doneFilters = async () => { const sheet = page.getByRole('dialog', { name: 'Filters', exact: true }); if (await sheet.isVisible()) await sheet.getByRole('button', { name: 'Done', exact: true }).click(); };
 /* The org dashboard's header Refresh control is hidden below 905px; its title marks that the page has loaded. */
 const dashboardReady = () => page.getByRole('heading', { name: 'Org Dashboard', exact: true });

 for (const width of (finalOnly ? [] : [360,390,430,768,1024,1280,1440,1920])) {
  console.log(`Staff viewport ${width}`);
  records = seed(); listMode = 'success'; await page.setViewportSize({ width, height: 900 }); await page.goto(`${base}/org/staff`); await list().getByText('Records: 56', { exact: false }).waitFor();
  await head('Fixture staff 1').getByText('Not recorded', { exact: true }).waitFor(); await list().getByText('OS001', { exact: true }).waitFor(); await openCard('Fixture staff 1'); await card('Fixture staff 1').getByText('Showroom 99 · details unavailable', { exact: true }).waitFor();
  assert.equal(await list().getByText('Fixture staff 56', { exact: true }).count(), 0); await list().getByRole('button', { name: 'Next page', exact: true }).click(); await list().getByText('Fixture staff 56', { exact: true }).waitFor();
  await field('Search staff').fill('Fixture'); await openFilters(); await /* anvatrix MultiSelect trigger is a button with aria-haspopup=listbox */ page.getByRole('button', { name: 'Role filter', exact: true }).filter({ visible: true }).click();
  const popup = page.getByRole('listbox').filter({ visible: true }); await popup.waitFor(); const box = await popup.boundingBox(); assert.ok(box.x >= -1 && box.x + box.width <= width + 1);
  await page.getByRole('option', { name: 'Floor Manager (legacy)', exact: true }).click(); await page.keyboard.press('Escape'); await doneFilters();
  await visibleButton('Apply staff filters').click(); await list().getByText('Records: 28', { exact: false }).waitFor(); assert.equal(new URL(page.url()).searchParams.get('page'), '1'); assert.equal(new URL(page.url()).searchParams.get('role'), 'floor_manager');
  await overflow(`Staff ${width}`); if ([360,1440].includes(width)) await screenshot(`staff-${width}.png`);
  await visibleButton('Add staff').click(); const drawer = page.getByRole('dialog', { name: 'Add staff', exact: true }); await drawer.getByRole('button', { name: 'Add staff', exact: true }).click(); await page.waitForFunction(() => document.activeElement?.id === 'org-staff-full_name');
  await drawer.getByRole('textbox', { name: 'Name', exact: true }).fill('Fixture unsaved'); await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Discard staff changes?', exact: true }).getByRole('button', { name: 'Keep editing', exact: true }).click(); assert.equal(await drawer.getByRole('textbox', { name: 'Name', exact: true }).inputValue(), 'Fixture unsaved'); await closeDirty(drawer);
  await act('Fixture staff 2', 'Edit'); const edit = page.getByRole('dialog', { name: 'Edit staff', exact: true });
  await edit.getByRole('combobox', { name: 'Role', exact: true }).getByText('Floor Manager (legacy)', { exact: true }).waitFor(); await edit.getByRole('combobox', { name: 'Status', exact: true }).getByText('Inactive', { exact: true }).waitFor();
  await edit.getByText('The current showroom is outside the active roster. You can keep it unchanged or choose an active showroom.', { exact: true }).waitFor();
  await edit.getByRole('combobox', { name: 'Showroom', exact: true }).click(); const options = page.getByRole('listbox').filter({ visible: true }); await options.waitFor();
  assert.equal(await page.getByRole('option', { name: /OLD.*current assignment/ }).getAttribute('aria-disabled'), 'true'); await page.getByRole('option', { name: 'NEW · Registered showroom', exact: true }).waitFor(); const assignmentBox = await options.boundingBox(); assert.ok(assignmentBox.x >= -1 && assignmentBox.x + assignmentBox.width <= width+1);
  await page.keyboard.press('Escape'); await overflow(`Staff drawer ${width}`); if ([360,1440].includes(width)) await screenshot(`staff-edit-${width}.png`); await edit.getByRole('button', { name: 'Cancel', exact: true }).click();
  await visibleButton('Bulk upload').click(); await bulk().waitFor(); await page.keyboard.press('Escape'); await bulk().waitFor({ state: 'hidden' });
  report.checks.push({ width, fixed50AndAppliedRoleFilters: 'pass', popupViewport: 'pass', unknownStatusAndMissingMetadataVisible: 'pass', firstInvalidFocusAndDraftDiscard: 'pass', legacyRoleAndHistoricalAssignment: 'pass', overflow: 'none' });
 }
 console.log('Staff save and status recovery');
 records = seed(); await page.setViewportSize({ width: 360, height: 900 }); await page.goto(`${base}/org/staff`); await list().getByText('Records: 56', { exact: false }).waitFor();
 listMode = 'error'; await visibleButton('Refresh').click(); await page.getByText('Previously loaded staff remain visible; use Refresh to retry.', { exact: true }).waitFor(); assert.equal(await list().getByText('Fixture staff 1', { exact: true }).count(), 1);
 listMode = 'success'; await visibleButton('Refresh').first().click(); await page.getByText('Previously loaded staff remain visible; use Refresh to retry.', { exact: true }).waitFor({ state: 'hidden' });
 await visibleButton('Add staff').click(); let drawer = page.getByRole('dialog', { name: 'Add staff', exact: true }); await drawer.getByRole('textbox', { name: 'Name', exact: true }).fill('  Fixture saved  '); await drawer.getByRole('textbox', { name: 'Employee code', exact: true }).fill(' os099 ');
 await drawer.getByRole('combobox', { name: 'Showroom', exact: true }).click(); await page.getByRole('option', { name: 'NEW · Registered showroom', exact: true }).click();
 operationMode = 'error'; hold = true; const ready = new Promise(resolve => { holdReached = resolve; }); const beforeSave = report.mutations.length;
 await drawer.getByRole('button', { name: 'Add staff', exact: true }).evaluate(button => { button.click(); button.click(); }); await ready; assert.equal(report.mutations.length, beforeSave + 1); assert.equal(await drawer.getByRole('textbox', { name: 'Name', exact: true }).isDisabled(), true); await page.keyboard.press('Escape'); assert.equal(await drawer.isVisible(), true);
 hold = false; release(); await drawer.getByText('Synthetic staff operation failed', { exact: true }).waitFor(); assert.equal(await drawer.getByRole('textbox', { name: 'Name', exact: true }).inputValue(), '  Fixture saved  ');
 operationMode = 'success'; await drawer.getByRole('button', { name: 'Add staff', exact: true }).click(); await drawer.waitFor({ state: 'hidden' }); await list().getByText('Fixture saved', { exact: true }).waitFor(); assert.deepEqual(report.mutations.at(-1).payload, { full_name: 'Fixture saved', emp_code: 'OS099', staff_role: 'other_staff', branch_id: 9, is_active: true });
 await visibleButton('Add staff').click(); assert.equal(await drawer.getByRole('textbox', { name: 'Name', exact: true }).inputValue(), ''); await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
 await act('Fixture staff 1', 'Edit'); let edit = page.getByRole('dialog', { name: 'Edit staff', exact: true }); await edit.getByRole('textbox', { name: 'Name', exact: true }).fill('Reviewed unknown staff'); await edit.getByRole('button', { name: 'Save changes', exact: true }).click(); await edit.waitFor({ state: 'hidden' }); assert.equal('is_active' in report.mutations.at(-1).payload, false); assert.equal(report.mutations.at(-1).payload.branch_id, 99);
 await act('Fixture staff 3', 'Deactivate'); const status = page.getByRole('alertdialog', { name: 'Deactivate staff?', exact: true }); await status.getByText(/excluded from the staff incentive roster/).waitFor();
 operationMode = 'error'; hold = true; const statusReady = new Promise(resolve => { holdReached = resolve; }); const beforeStatus = report.mutations.length; await status.getByRole('button', { name: 'Deactivate', exact: true }).evaluate(button => { button.click(); button.click(); }); await statusReady; assert.equal(report.mutations.length, beforeStatus+1); await page.keyboard.press('Escape'); assert.equal(await status.isVisible(),true); hold=false;release();await status.getByText('Synthetic staff operation failed',{exact:true}).waitFor();
 operationMode='success'; await status.getByRole('button',{name:'Deactivate',exact:true}).click();await status.waitFor({state:'hidden'});assert.equal(report.mutations.at(-1).payload.is_active,false); assert.equal(report.mutations.at(-1).payload.emp_code,'OS003');
 await act('Fixture saved','Delete');const deletion=page.getByRole('alertdialog',{name:'Delete staff?',exact:true});operationMode='error';await deletion.getByRole('button',{name:'Delete',exact:true}).click();await deletion.getByText('Synthetic staff operation failed',{exact:true}).waitFor();operationMode='success';await deletion.getByRole('button',{name:'Delete',exact:true}).click();await deletion.waitFor({state:'hidden'});
 report.checks.push({ retainedRefreshRetry:'pass', synchronousSaveAndStatusGuards:'pass', pendingEscapeAndFields:'pass', failedSaveStatusDeleteRetry:'pass', unknownStatusOmittedFromPUT:'pass', successClearsDraft:'pass' });
 console.log('Staff stale context and lookup recovery');
 await act('Fixture staff 2','Edit');edit=page.getByRole('dialog',{name:'Edit staff',exact:true});await edit.getByRole('textbox',{name:'Name',exact:true}).fill('Unsaved legacy draft');records=records.map(row=>row.id===102?{...row,full_name:'Latest legacy staff',updated_at:'2024-06-02T00:00:00Z'}:row);await refreshFixture();await edit.getByText('This staff record changed after editing began. Review the latest record before saving.',{exact:true}).waitFor();assert.equal(await edit.getByRole('button',{name:'Save changes',exact:true}).isDisabled(),true);await edit.getByRole('button',{name:'Load latest staff record',exact:true}).click();await page.getByRole('alertdialog',{name:'Discard staff changes?',exact:true}).getByRole('button',{name:'Discard changes',exact:true}).click();assert.equal(await edit.getByRole('textbox',{name:'Name',exact:true}).inputValue(),'Latest legacy staff');await edit.getByRole('button',{name:'Cancel',exact:true}).click();
 await act('Fixture staff 5','Deactivate');records=records.map(row=>row.id===105?{...row,full_name:'Changed before status',updated_at:'2024-06-02T00:00:00Z'}:row);await refreshFixture();const changedStatus=page.getByRole('alertdialog',{name:'Deactivate staff?',exact:true});const mutationCount=report.mutations.length;await changedStatus.getByRole('button',{name:'Review latest',exact:true}).click();await edit.waitFor();assert.equal(report.mutations.length,mutationCount);assert.equal(await edit.getByRole('textbox',{name:'Name',exact:true}).inputValue(),'Changed before status');await edit.getByRole('button',{name:'Cancel',exact:true}).click();
 await act('Fixture staff 7','Edit');const unavailable=records.find(row=>row.id===107);records=records.filter(row=>row.id!==107);await refreshFixture();await edit.getByText('This staff record is no longer in the current results. Close this form and locate its latest record before saving.',{exact:true}).waitFor();assert.equal(await edit.getByRole('button',{name:'Save changes',exact:true}).isDisabled(),true);await edit.getByRole('button',{name:'Cancel',exact:true}).click();records.push(unavailable);await refreshFixture();
 console.log('Staff roster failure retry');rosterMode='error';await page.goto(`${base}/org/staff`);/* The notice is now a warning Banner: title "Showroom roster could not refresh", body below. */const rosterNotice=()=>page.getByRole('status').filter({hasText:'Existing assignments remain visible; refresh before choosing another showroom.'});await rosterNotice().waitFor();await list().getByText('Reviewed unknown staff',{exact:true}).waitFor();rosterMode='success';await visibleButton('Refresh showrooms').click();await rosterNotice().waitFor({state:'hidden'});
 report.checks.push({ changedDraftRequiresReview:'pass', staleStatusReviewsWithoutPUT:'pass', vanishedRecordBlocksSave:'pass', branchLookupFailureRetainsRowsAndRetries:'pass' });
 console.log('Staff import export and navigation');
 await visibleButton('Bulk upload').click();await bulk().locator('input[type=file]').setInputFiles({name:'fixture-staff.csv',mimeType:'text/csv',buffer:Buffer.from('Employee Code,Branch Code,Name,Role\nFIXTURE,NEW,Fixture staff,Other Staff\n')});operationMode='error';await bulk().getByRole('button',{name:'Upload',exact:true}).click();await bulk().getByText('Synthetic staff operation failed',{exact:true}).waitFor();operationMode='success';await bulk().getByRole('button',{name:'Upload',exact:true}).click();await bulk().getByText('Inserted: 1 · Updated: Not reported · Row errors: 3',{exact:true}).waitFor();await bulk().getByText('Skipped: 2.',{exact:true}).waitFor();await screenshot('staff-upload-partial-360.png');await bulk().getByRole('button',{name:'Done',exact:true}).click();
 records[0].full_name='Fixture staff, "quoted"\ncontinued';const beforeExport=listRequests.length;const csvEvent=page.waitForEvent('download');await visibleButton('Export filtered').click();const exported=await csvEvent;const csv=await fs.readFile(await exported.path(),'utf8');assert.match(csv,/Fixture staff 56/);assert.match(csv,/^\uFEFF?# Report,/);assert.match(csv,/"Fixture staff, ""quoted""\ncontinued"/);assert.match(csv,/Floor Manager,/);assert.doesNotMatch(csv,/Floor Manager \(legacy\)/);assert.equal(listRequests.length,beforeExport+2);
 secondPageFail=true;let partialDownload=false;const detect=()=>{partialDownload=true;};page.on('download',detect);await visibleButton('Export filtered').click();await page.getByText('Synthetic staff export page failed',{exact:true}).waitFor();page.off('download',detect);assert.equal(partialDownload,false);const retry=page.waitForEvent('download');await visibleButton('Export filtered').click();await retry;
 await page.setViewportSize({width:1440,height:900});await page.goto(`${base}/org/dashboard`);await dashboardReady().waitFor();await page.locator('a[href="/org/staff"]').filter({visible:true}).first().click();await list().getByText('Records: 56',{exact:false}).waitFor();await visibleButton('Add staff').click();drawer=page.getByRole('dialog',{name:'Add staff',exact:true});await drawer.getByRole('textbox',{name:'Name',exact:true}).fill('Navigation draft');await drawer.getByText('Unsaved draft retained while you navigate in this session.',{exact:true}).waitFor();await page.goBack();await dashboardReady().waitFor();extraBranch=true;await page.goForward();await drawer.waitFor();assert.equal(await drawer.getByRole('textbox',{name:'Name',exact:true}).inputValue(),'Navigation draft');await drawer.getByRole('combobox',{name:'Showroom',exact:true}).click();await page.getByRole('option',{name:'FRESH · Newly registered showroom',exact:true}).waitFor();await page.keyboard.press('Escape');await closeDirty(drawer);
 report.checks.push({ partialBulkResultRetained:'pass', missingUpdatedCountAndSkippedHonest:'pass', full56FilteredExportAndEscaping:'pass', failedExportNoPartialFile:'pass', navigationDraftRestored:'pass', registeredShowroomRefreshesOnReturn:'pass' });
 console.log('Staff state geometry');
 for(const width of [360,1440]) {
  await page.setViewportSize({width,height:900});listMode='slow';listWait=new Promise(resolve=>{listRelease=resolve;});await page.goto(`${base}/org/staff`);const skeleton=list().locator('.ax-skel-group');await skeleton.waitFor();const loading=await skeleton.boundingBox();listMode='error';listRelease();await list().getByText('Could not load staff',{exact:true}).waitFor();const error=await list().locator('.ax-banner').boundingBox();listMode='empty';await list().getByRole('button',{name:'Try again',exact:true}).click();await list().getByText('No staff yet',{exact:true}).waitFor();const empty=await list().locator('.ax-list-empty').boundingBox();/* Retired: pre-batch-18 design (equal loading/error/empty frame heights of the old data table). */assert.ok(Math.abs(loading.y-error.y)<=2&&Math.abs(error.y-empty.y)<=2,JSON.stringify({loading,error,empty}));report.checks.push({width,stableStates:{loading,error,empty}});
 }
 console.log('Staff six-minute clock draft');
 /* W3-03 / U055: its own context, because page.clock.install() must run before the first goto. */
 records = seed(); listMode = 'success'; rosterMode = 'success'; operationMode = 'success'; extraBranch = false;
 const clockContext = await fixtureContext(); const clockPage = await clockContext.newPage(); clockPage.setDefaultTimeout(20000); clockPage.setDefaultNavigationTimeout(60000); clockPage.on('pageerror', error => report.pageErrors.push(`clock: ${error.message}`));
 const draftKey = ['org', 'directory-draft', 'admin:999999:super_admin', 'staff'];
 const writesBeforeClock = report.mutations.length;
 await clockPage.clock.install();
 await clockPage.setViewportSize({ width: 1440, height: 900 });
 await clockPage.goto(`${base}/org/staff`, { waitUntil: 'domcontentloaded' });
 await clockPage.locator('#org-staff-list').getByText('Records: 56', { exact: false }).waitFor();
 await clockPage.getByRole('button', { name: 'Add staff', exact: true }).filter({ visible: true }).click();
 const clockDrawer = clockPage.getByRole('dialog', { name: 'Add staff', exact: true });
 await clockDrawer.getByRole('textbox', { name: 'Name', exact: true }).fill('Clock draft');
 await clockDrawer.getByText('Unsaved draft retained while you navigate in this session.', { exact: true }).waitFor();
 await clockPage.evaluate(async () => {
  const { queryClient } = await import('/src/api/queryClient.js');
  queryClient.setQueryData(['qa', 'gc-control'], { unobserved: true });
  history.pushState({}, '', '/org/users'); dispatchEvent(new PopStateEvent('popstate'));
 });
 await clockDrawer.waitFor({ state: 'hidden' });
 await clockPage.clock.fastForward('06:00');
 const idleCache = await clockPage.evaluate(async key => {
  const { queryClient } = await import('/src/api/queryClient.js');
  return { control: queryClient.getQueryData(['qa', 'gc-control']) ?? null, draftName: queryClient.getQueryData(key)?.form?.full_name ?? null };
 }, draftKey);
 assert.equal(idleCache.control, null, 'The fake clock really ran the 5-minute gcTime: the unobserved control query is gone.');
 assert.equal(idleCache.draftName, 'Clock draft', 'The staff draft is still cached after six idle minutes.');
 await clockPage.evaluate(() => history.back());
 await clockDrawer.waitFor();
 assert.equal(await clockDrawer.getByRole('textbox', { name: 'Name', exact: true }).inputValue(), 'Clock draft', 'Returning reopens Add staff with the typed name.');
 const afterLogout = await clockPage.evaluate(async key => {
  const { queryClient } = await import('/src/api/queryClient.js');
  queryClient.clear();
  return queryClient.getQueryData(key) ?? null;
 }, draftKey);
 assert.equal(afterLogout, null, 'queryClient.clear() (logout) removes the draft.');
 assert.equal(report.mutations.length, writesBeforeClock, 'The clock draft step writes nothing.');
 await clockContext.close();
 report.checks.push({ sixMinuteClockDraft: 'pass', unobservedQueryCollected: 'pass', draftReopensOnReturn: 'pass', logoutClearsDraft: 'pass' });
 /* Phone layout (owner 24-Sep-2026): the staff list, an opened record and the Add / Edit drawers on a touch phone at 360 / 390 / 430. */
 if (!finalOnly) {
  records = seed(); listMode = 'success'; rosterMode = 'success'; operationMode = 'success'; report.phoneLayout = [];
  const phoneList = async phone => { await phone.goto(`${base}/org/staff`); await phone.locator('#org-staff-list').getByText('Records: 56', { exact: false }).waitFor(); };
  const phoneCard = (phone, name) => phone.locator('#org-staff-list .ax-list-card').filter({ has: phone.locator('.ax-list-title').getByText(name, { exact: true }) });
  const phoneOpen = async phone => { await phoneList(phone); await phoneCard(phone, 'Fixture staff 2').locator('button.ax-list-head').click(); await phoneCard(phone, 'Fixture staff 2').locator('.ax-list-actions button').first().waitFor(); };
  const drawerChecks = ['overflow', 'edges', 'rows', 'touch'];
  await phoneSweep(browser, { name: 'staff', output, results: report.phoneLayout, contextOptions: { acceptDownloads: true },
   prepare: async phoneContext => { await phoneContext.addInitScript(seedStaffSession); await phoneContext.route('**/*', handleRoute); },
   onPage: phone => phone.on('pageerror', error => report.pageErrors.push(error.message)),
   states: [
    { label: '/org/staff', open: phoneList },
    { label: 'staff opened', open: phoneOpen },
    { label: 'add drawer', checks: drawerChecks, open: async phone => { await phoneList(phone); await phone.locator('.ax-actionbar').getByRole('button', { name: 'Add staff', exact: true }).click(); await phone.getByRole('dialog', { name: 'Add staff', exact: true }).getByRole('textbox', { name: 'Name', exact: true }).waitFor(); } },
    { label: 'edit drawer', checks: drawerChecks, open: async phone => { await phoneOpen(phone); await phoneCard(phone, 'Fixture staff 2').locator('.ax-list-actions').getByRole('button', { name: 'Edit', exact: true }).click(); await phone.getByRole('dialog', { name: 'Edit staff', exact: true }).getByRole('textbox', { name: 'Name', exact: true }).waitFor(); } },
   ] });
  report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
 }
 assert.deepEqual(report.unexpectedWrites, [], 'Only staff writes under test and the realtime ticket.');
 assert.deepEqual(report.blockedExternal, [], 'No request left the fixture origin.');
 assert.deepEqual(report.pageErrors,[]);
} catch(error) {report.failure=error.message;if(page)report.failureBody=await page.locator('body').innerText().catch(()=>'');report.listRequests=listRequests;throw error;}
finally {clearTimeout(deadline);release?.();listRelease?.();await browser.close();await fs.writeFile(path.join(output,finalOnly?'staff-final-browser.json':'staff-browser.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify({checks:report.checks,errors:report.pageErrors,mutationCount:report.mutations.length},null,2));
