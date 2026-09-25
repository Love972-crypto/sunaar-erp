import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'categories-failure.png');
const report = { fixtureOnly: true, checks: [], pageErrors: [], mutations: [], appFindings: [], blockedExternal: [] };
let listMode = 'success'; let operationMode = 'success'; let hold = false; let release; let holdReached;
let templateFail = false; let listRelease; let listWait; let secondPageFail = false; let listRequests = [];
/* 56 rows: the page size is 50 (PAGINATION_PAGE_SIZE), so paging and the all-pages export still cross a page boundary. */
const seed = () => Array.from({ length: 56 }, (_, index) => ({ id: index + 101, category_name: `Fixture category ${index + 1}`, main_category: index % 2 ? 'others' : 'pjws', is_active: index === 0 ? null : index === 1 ? false : true, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-01T00:00:00Z' }));
let records = seed();
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true }); let page;
try {
 const context = await browser.newContext({ acceptDownloads: true });
 const seedSession = () => { localStorage.setItem('sunaar.token', 'synthetic-categories'); localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator' })); };
 await context.addInitScript(seedSession);
 const answer = async route => {
  const req = route.request(); const url = new URL(req.url()); const endpoint = url.pathname;
  if (!endpoint.startsWith('/api/')) { if (url.origin === new URL(base).origin) return route.continue(); report.blockedExternal.push(url.origin); return route.abort(); }
  if (endpoint === '/api/auth/me') return route.fulfill({ json: { user: { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] } } });
  if (endpoint === '/api/org/categories' && req.method() === 'GET') {
   if (listMode === 'slow') await listWait;
   if (listMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic categories unavailable' } });
   const args = Object.fromEntries(url.searchParams); listRequests.push(args);
   if (secondPageFail && Number(args.page) === 2) { secondPageFail = false; return route.fulfill({ status: 503, json: { message: 'Synthetic category export page failed' } }); }
   const q = String(args.q || '').toLowerCase(); const main = String(args.main || '').split(',').filter(Boolean);
   const all = listMode === 'empty' ? [] : records.filter(row => (!q || `${row.category_name} ${row.main_category}`.toLowerCase().includes(q)) && (!main.length || main.includes(row.main_category)));
   const current = Number(args.page) || 1;
   return route.fulfill({ json: { data: all.slice((current - 1) * 50, current * 50), pagination: { page: current, pages: Math.ceil(all.length / 50), total: all.length, perPage: 50 } } });
  }
  if (endpoint === '/api/org/categories/template') return route.fulfill(templateFail ? { status: 503, json: { message: 'Synthetic template unavailable' } } : { contentType: 'text/csv', body: 'Main Category,Category Name\npjws,Fixture\n' });
  if (endpoint.startsWith('/api/org/categories') && req.method() !== 'GET') {
   const entry = { method: req.method(), endpoint, payload: endpoint.endsWith('/bulk') ? 'synthetic file' : req.postDataJSON() }; report.mutations.push(entry);
   if (hold) { holdReached?.(); await new Promise(resolve => { release = resolve; }); }
   if (operationMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic category operation failed' } });
   if (endpoint.endsWith('/bulk')) return route.fulfill({ json: { inserted: 1, updated: 0, total: 58, errors: Array.from({ length: 57 }, (_, i) => ({ row: i + 3, message: `Row issue ${i + 1}` })) } });
   const id = Number(endpoint.split('/').at(-1));
   if (req.method() === 'POST') { const row = { ...entry.payload, id: 999, is_active: true, created_at: '2024-06-01T00:00:00Z' }; records.unshift(row); return route.fulfill({ json: row }); }
   if (req.method() === 'PUT') { records = records.map(row => row.id === id ? { ...row, ...entry.payload } : row); return route.fulfill({ json: records.find(row => row.id === id) }); }
   if (req.method() === 'DELETE') { records = records.filter(row => row.id !== id); return route.fulfill({ json: { ok: true } }); }
  }
  return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated endpoint unavailable' } });
 };
 await context.route('**/*', answer);
 page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000); page.on('pageerror', error => report.pageErrors.push(error.message));
 const list = () => page.locator('#org-category-list');
 const visibleButton = name => page.getByRole('button', { name, exact: true }).filter({ visible: true });
 const overflow = async label => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, label);
 const screenshot = name => page.screenshot({ path: path.join(output, name), animations: 'disabled', timeout: 45000 });
 const openFilters = async () => { const button = page.getByRole('button', { name: /^Filters/ }); if (await button.isVisible()) await button.click(); };
 const field = name => page.getByLabel(name, { exact: true }).filter({ visible: true });
 /* Batch 18 (anvatrix): each category is a RecordList card; the name is the card title (and repeated in its facts); actions sit in the collapsible body. */
 const title = name => list().locator('.ax-list-title').getByText(name, { exact: true }); const card = name => list().locator('.ax-list-card').filter({ has: page.locator('.ax-list-title').getByText(name, { exact: true }) });
 const act = async (name, label) => { const head = card(name).locator('button.ax-list-head'); if (await head.getAttribute('aria-expanded') !== 'true') await head.click(); await card(name).locator('.ax-list-actions').getByRole('button', { name: label, exact: true }).click(); };
 const doneFilters = async () => { const sheet = page.getByRole('dialog', { name: 'Filters', exact: true }); if (await sheet.isVisible()) await sheet.getByRole('button', { name: 'Done', exact: true }).click(); };
 /* The page's primary action: the PageHeader primary, or on a phone/tablet the shell's action bar above the tabs. */
 const primary=name=>page.locator('.ax-pagehead-primary button, .ax-actionbar button').filter({visible:true}).filter({hasText:new RegExp(`^${name}$`)});
 /* A control is only usable if a tap on its centre reaches it. A covered control is recorded as an app finding (the run still
    fails at the end) and is then clicked programmatically so the rest of the business checks still run. */
 const tapTarget=async(locator,label)=>{if(!(await locator.isVisible())){report.appFindings.push({label,finding:'not shown at this width'});return locator.dispatchEvent('click');}await locator.scrollIntoViewIfNeeded();const probe=await locator.evaluate(node=>{const r=node.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return{hit:!!hit&&node.contains(hit),cover:hit?(hit.getAttribute('aria-label')||hit.className||hit.tagName):null,box:{x:r.x,y:r.y,w:r.width,h:r.height},vw:innerWidth};});if(probe.hit)return locator.click();report.appFindings.push({label,...probe});await locator.dispatchEvent('click');};
 const bulk = () => page.getByRole('dialog', { name: 'Bulk Upload - Categories', exact: true });
 const chooseFile = () => bulk().locator('input[type=file]').setInputFiles({ name: 'fixture-categories.csv', mimeType: 'text/csv', buffer: Buffer.from('Main Category,Category Name\npjws,Fixture imported\n') });
 for (const width of [360,390,430,768,1024,1280,1440,1920]) {
  console.log(`Category viewport ${width}`);
  records = seed(); listMode = 'success'; await page.setViewportSize({ width, height: 900 }); await page.goto(`${base}/org/categories`); await list().getByText('Records: 56', { exact: false }).waitFor();
  assert.equal(await title('Fixture category 56').count(), 0); await list().getByRole('button', { name: 'Next page', exact: true }).click(); await title('Fixture category 56').waitFor();
  await openFilters(); await field('Search categories').fill('Fixture'); await page.getByRole('button', { name: 'Main category filter', exact: true }).filter({ visible: true }).click();
  const popup = page.getByRole('listbox').filter({ visible: true }); await popup.waitFor();
  const box = await popup.boundingBox(); assert.ok(box.x >= -1 && box.x + box.width <= width + 1, `Filter popup fits ${width}`);
  await page.getByRole('option', { name: 'Others', exact: true }).click(); await page.keyboard.press('Escape'); await doneFilters();
  await tapTarget(visibleButton('Apply categories'), `Apply categories at ${width}`); await list().getByText('Records: 28', { exact: false }).waitFor(); assert.equal(new URL(page.url()).searchParams.get('page'), '1'); assert.equal(new URL(page.url()).searchParams.get('main'), 'others');
  await overflow(`Categories ${width}`);
  if ([360,1440].includes(width)) await screenshot(`categories-${width}.png`);
  await tapTarget(primary('Add category'),`Add category at ${page.viewportSize().width}`); const drawer = page.getByRole('dialog', { name: 'Add category', exact: true }); await drawer.waitFor();
  // Retired: pre-batch-18 design (drawer primary painted with the old --color-accent-hover/-active tokens). Current fact: it is the anvatrix primary button.
  assert.ok(await drawer.getByRole('button', { name: 'Add category', exact: true }).evaluate(button => button.classList.contains('ax-btn-primary')), 'Drawer primary is the anvatrix primary button');
  const closeIcon = await drawer.getByRole('button', { name: 'Close', exact: true }).locator('svg').boundingBox(); assert.ok(closeIcon.width >= 10 && closeIcon.height >= 10, 'Drawer close icon stays visible');
  await drawer.getByRole('button', { name: 'Add category', exact: true }).click(); await page.waitForFunction(() => document.activeElement?.id === 'org-category-category_name');
  await drawer.getByRole('textbox', { name: 'Category name', exact: true }).fill('Fixture unsaved'); await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
  const discard = page.getByRole('alertdialog', { name: 'Discard category changes?', exact: true }); await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
  assert.equal(await drawer.getByRole('textbox', { name: 'Category name', exact: true }).inputValue(), 'Fixture unsaved');
  await drawer.getByRole('button', { name: 'Cancel', exact: true }).click(); await discard.getByRole('button', { name: 'Discard changes', exact: true }).click(); await drawer.waitFor({ state: 'hidden' });
  await visibleButton('Bulk upload').click(); await bulk().waitFor(); await page.waitForFunction(() => document.activeElement?.textContent === 'Choose file');
  await overflow(`Upload dialog ${width}`);
  if ([360,1440].includes(width)) await screenshot(`category-upload-${width}.png`);
  await page.keyboard.press('Escape'); await bulk().waitFor({ state: 'hidden' }); await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Bulk upload');
  report.checks.push({ width, fixed50AndAppliedFilters: 'pass', filterPopupViewport: 'pass', firstInvalidFocus: 'pass', dirtyDiscard: 'pass', uploadFocusEscape: 'pass', overflow: 'none' });
 }
 console.log('Category recovery cases');
 records = seed(); await page.setViewportSize({ width: 360, height: 900 }); await page.goto(`${base}/org/categories`); await list().getByText('Records: 56', { exact: false }).waitFor();
 const staleNote = () => page.getByText('Previously loaded categories remain visible; use Refresh to retry.', { exact: true }); listMode = 'error'; await visibleButton('Refresh').click(); await staleNote().waitFor(); assert.equal(await title('Fixture category 1').count(), 1);
 listMode = 'success'; await visibleButton('Refresh').first().click(); await staleNote().waitFor({ state: 'hidden' });
 await tapTarget(primary('Add category'),`Add category at ${page.viewportSize().width}`); let drawer = page.getByRole('dialog', { name: 'Add category', exact: true }); await drawer.getByRole('textbox', { name: 'Category name', exact: true }).fill('  Fixture saved  ');
 operationMode = 'error'; hold = true; const ready = new Promise(resolve => { holdReached = resolve; }); const beforeSave = report.mutations.length;
 await drawer.getByRole('button', { name: 'Add category', exact: true }).evaluate(button => { button.click(); button.click(); }); await ready;
 assert.equal(report.mutations.length, beforeSave + 1); assert.equal(await drawer.getByRole('textbox', { name: 'Category name', exact: true }).isDisabled(), true); await page.keyboard.press('Escape'); assert.equal(await drawer.isVisible(), true);
 hold = false; release(); await drawer.getByText('Synthetic category operation failed', { exact: true }).waitFor(); assert.equal(await drawer.getByRole('textbox', { name: 'Category name', exact: true }).inputValue(), '  Fixture saved  ');
 operationMode = 'success'; await drawer.getByRole('button', { name: 'Add category', exact: true }).click(); await drawer.waitFor({ state: 'hidden' }); await title('Fixture saved').waitFor(); assert.equal(report.mutations.at(-1).payload.category_name, 'Fixture saved');
 /* GAP-06 part (3): a NEW category is active by default, so create still sends only the two fields. */
 assert.deepEqual(Object.keys(report.mutations.at(-1).payload).sort(), ['category_name', 'main_category'], 'create payload unchanged');
 await tapTarget(primary('Add category'),`Add category at ${page.viewportSize().width}`); assert.equal(await drawer.getByRole('textbox', { name: 'Category name', exact: true }).inputValue(), ''); await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
 await act('Fixture saved', 'Delete'); const deletion = page.getByRole('alertdialog', { name: 'Delete category?', exact: true });
 /* GAP-06 part (3): the confirm states the consequence in the owner's words and points at the safe alternative.
    (Premise change: it used to read only '"X" will be permanently deleted.', which is no longer the whole truth -
    the backend now refuses a category that labels stock history with a 409 telling the admin to deactivate it.) */
 await deletion.getByText('Deleting “Fixture saved” re-labels every past stock figure recorded under that name as “Others”, value included, on every past date. Switch it off instead to keep that history.', { exact: true }).waitFor();
 operationMode = 'error'; await deletion.getByRole('button', { name: 'Delete', exact: true }).click(); await deletion.getByText('Synthetic category operation failed', { exact: true }).waitFor();
 operationMode = 'success'; await deletion.getByRole('button', { name: 'Delete', exact: true }).click(); await deletion.waitFor({ state: 'hidden' }); await list().getByText('Records: 56', { exact: false }).waitFor();
 report.checks.push({ refreshRetainsRowsAndRetries: 'pass', duplicateSaveGuard: 'pass', pendingFieldsEscapeGuard: 'pass', failedSaveDraftRetained: 'pass', retrySaveTrimsExistingContract: 'pass', successClearsDraft: 'pass', failedDeleteRetry: 'pass' });
 await act('Fixture category 2', 'Edit'); const edit = page.getByRole('dialog', { name: 'Edit category', exact: true });
 await edit.getByRole('textbox', { name: 'Category name', exact: true }).fill('Fixture edited category'); await edit.getByRole('button', { name: 'Save changes', exact: true }).click(); await edit.waitFor({ state: 'hidden' });
 /* PREMISE CHANGE (GAP-06 part (3)): the UPDATE payload now carries is_active, so a
    wrong category can be switched off instead of deleted. An untouched drawer still sends
    the record's own status, so editing an inactive category never silently reactivates it. */
 assert.deepEqual(report.mutations.at(-1).payload, { main_category: 'others', category_name: 'Fixture edited category', is_active: false });
 assert.equal(records.find(row => row.id === 102).is_active, false);
 /* The Active control itself: it exists, carries the id the focus-first-invalid lookup uses,
    reflects the record and turns a live category off through the same Save. */
 await act('Fixture category 3', 'Edit'); await edit.waitFor();
 const activeBox = edit.getByRole('checkbox', { name: 'Active', exact: true });
 assert.equal(await activeBox.getAttribute('id'), 'org-category-is_active', 'the focus-first-invalid lookup can reach it');
 assert.equal(await activeBox.isChecked(), true, 'an active category shows as active');
 await activeBox.uncheck(); await edit.getByRole('button', { name: 'Save changes', exact: true }).click(); await edit.waitFor({ state: 'hidden' });
 assert.deepEqual(report.mutations.at(-1).payload, { main_category: 'pjws', category_name: 'Fixture category 3', is_active: false }, 'switching off is an ordinary update');
 assert.equal(records.find(row => row.id === 103).is_active, false);
 await act('Fixture category 3', 'Edit'); await edit.waitFor();
 assert.equal(await edit.getByRole('checkbox', { name: 'Active', exact: true }).isChecked(), false, 'the retired category comes back as inactive');
 await edit.getByRole('button', { name: 'Cancel', exact: true }).click(); await edit.waitFor({ state: 'hidden' });
 /* A new category has no Active control: it is active already. */
 await tapTarget(primary('Add category'),`Add category at ${page.viewportSize().width}`); const addDrawer = page.getByRole('dialog', { name: 'Add category', exact: true }); await addDrawer.waitFor();
 assert.equal(await addDrawer.getByRole('checkbox', { name: 'Active', exact: true }).count(), 0);
 await addDrawer.getByRole('button', { name: 'Cancel', exact: true }).click(); await addDrawer.waitFor({ state: 'hidden' });
 report.checks.push({ editPreservesInactiveAndExistingPayload: 'pass', activeToggleRetiresCategory: 'pass', deleteWordingStatesConsequence: 'pass', createPayloadUnchanged: 'pass' });
 console.log('Upload recovery cases');
 await visibleButton('Bulk upload').click();
 await bulk().locator('input[type=file]').setInputFiles({ name: 'empty.csv', mimeType: 'text/csv', buffer: Buffer.alloc(0) }); await bulk().getByText('This file is empty. Choose a completed CSV or Excel file.', { exact: true }).waitFor();
 await bulk().locator('input[type=file]').setInputFiles({ name: 'oversize.csv', mimeType: 'text/csv', buffer: Buffer.alloc(9 * 1024 * 1024) }); await bulk().getByText('This file exceeds the size limit shown above. Choose a smaller file.', { exact: true }).waitFor();
 const chooserEvent = page.waitForEvent('filechooser'); await bulk().getByRole('button', { name: 'Choose file', exact: true }).press('Enter'); const chooser = await chooserEvent;
 await chooser.setFiles({ name: 'fixture-categories.csv', mimeType: 'text/csv', buffer: Buffer.from('Main Category,Category Name\npjws,Fixture imported\n') });
 await bulk().getByText('fixture-categories.csv', { exact: true }).waitFor(); await page.keyboard.press('Escape'); const discardFile = page.getByRole('alertdialog', { name: 'Discard selected upload?', exact: true }); await discardFile.getByRole('button', { name: 'Keep file', exact: true }).click();
 assert.equal(await bulk().getByText('fixture-categories.csv', { exact: true }).count(), 1);
 templateFail = true; await bulk().getByRole('button', { name: 'Download .csv template', exact: true }).click(); await bulk().getByRole('alert').waitFor(); templateFail = false;
 const template = page.waitForEvent('download'); await bulk().getByRole('button', { name: 'Download .csv template', exact: true }).click(); await template;
 hold = true; operationMode = 'error'; const uploadReady = new Promise(resolve => { holdReached = resolve; }); const beforeUpload = report.mutations.length;
 await bulk().getByRole('button', { name: 'Upload', exact: true }).evaluate(button => { button.click(); button.click(); }); await uploadReady; assert.equal(report.mutations.length, beforeUpload + 1);
 await page.keyboard.press('Escape'); assert.equal(await bulk().isVisible(), true); assert.equal(await bulk().locator('input[type=file]').isDisabled(), true); /* Batch 18: on a phone the upload is a bottom sheet with no header close; its close path is the footer Cancel. */ for (const name of ['Close upload', 'Cancel']) { const control = bulk().getByRole('button', { name, exact: true }); if (await control.count()) assert.equal(await control.isDisabled(), true, `${name} is disabled while the upload runs`); } assert.ok(await bulk().getByRole('button', { name: /^(Close upload|Cancel)$/ }).count() > 0, 'the upload has a close path');
 hold = false; release(); await bulk().getByText('Synthetic category operation failed', { exact: true }).waitFor(); assert.equal(await bulk().getByText('fixture-categories.csv', { exact: true }).count(), 1);
 operationMode = 'success'; await bulk().getByRole('button', { name: 'Upload', exact: true }).click(); await bulk().getByText('Upload finished with row errors', { exact: true }).waitFor();
 await bulk().getByText('Inserted: 1 · Updated: 0 · Row errors: 57', { exact: true }).waitFor(); await bulk().getByText('Records: 57', { exact: false }).waitFor();
 await bulk().getByRole('button', { name: 'Next page', exact: true }).click(); await bulk().getByText('Row issue 57', { exact: true }).waitFor();
 await overflow('Partial upload results'); await screenshot('category-upload-partial-360.png'); await bulk().getByRole('button', { name: 'Done', exact: true }).click(); await bulk().waitFor({ state: 'hidden' });
 report.checks.push({ emptyAndSizeValidation: 'pass', keyboardFileChooser: 'pass', templateFailureRetryRetainsFile: 'pass', uploadDirtyEscapeKeepFile: 'pass', duplicateUploadGuard: 'pass', uploadPendingCloseFileDisabled: 'pass', uploadFailureRetry: 'pass', partialResultRetained: 'pass', rowErrorFixed50Paging: 'pass', zeroUpdatedHonest: 'pass' });
 console.log('Export and navigation cases');
 records[0].category_name = 'Fixture category, "quoted"\ncontinued';
 const beforeExport = listRequests.length; const csvEvent = page.waitForEvent('download'); await visibleButton('Export filtered').click(); const exported = await csvEvent; const csv = await fs.readFile(await exported.path(), 'utf8');
 assert.match(csv, /Fixture category 56/); assert.match(csv, /"Fixture category, ""quoted""\ncontinued"/); assert.equal(listRequests.length, beforeExport + 2);
 secondPageFail = true; let partialDownload = false; const detect = () => { partialDownload = true; }; page.on('download', detect); await visibleButton('Export filtered').click(); await page.getByText('Synthetic category export page failed', { exact: true }).waitFor(); page.off('download', detect); assert.equal(partialDownload, false);
 const retryExport = page.waitForEvent('download'); await visibleButton('Export filtered').click(); await retryExport;
 report.checks.push({ fullExport: 56, csvEscaping: 'pass', failedPagePreventsPartialCsv: 'pass', exportRetry: 'pass' });
 await page.setViewportSize({ width: 1440, height: 900 }); await page.goto(`${base}/org/dashboard`); await page.getByRole('button', { name: 'Refresh dashboard', exact: true }).waitFor();
 await page.locator('a[href="/org/categories"]').filter({ visible: true }).first().click(); await list().getByText('Records: 56', { exact: false }).waitFor();
 await tapTarget(primary('Add category'),`Add category at ${page.viewportSize().width}`); drawer = page.getByRole('dialog', { name: 'Add category', exact: true }); await drawer.getByRole('textbox', { name: 'Category name', exact: true }).fill('Fixture navigation draft');
 await drawer.getByText('Unsaved draft retained while you navigate in this session.', { exact: true }).waitFor(); await page.goBack(); await page.getByRole('button', { name: 'Refresh dashboard', exact: true }).waitFor();
 await page.goForward(); await drawer.waitFor(); assert.equal(await drawer.getByRole('textbox', { name: 'Category name', exact: true }).inputValue(), 'Fixture navigation draft');
 await drawer.getByRole('button', { name: 'Cancel', exact: true }).click(); await page.getByRole('alertdialog', { name: 'Discard category changes?', exact: true }).getByRole('button', { name: 'Discard changes', exact: true }).click();
 report.checks.push({ inSessionHistoryNavigationDraftRestore: 'pass' });
 console.log('Category state geometry');
 for (const width of [360,1440]) {
  await page.setViewportSize({ width, height: 900 }); listMode = 'slow'; listWait = new Promise(resolve => { listRelease = resolve; }); await page.goto(`${base}/org/categories`);
  const skeleton = list().locator('.ax-skel-group'); await skeleton.waitFor(); const loading = await skeleton.boundingBox(); listMode = 'error'; listRelease(); await list().getByText('Could not load categories', { exact: true }).waitFor(); const error = await list().locator('.ax-banner').boundingBox();
  listMode = 'empty'; await list().getByRole('button', { name: 'Try again', exact: true }).click(); await list().getByText('No categories yet', { exact: true }).waitFor(); const empty = await list().locator('.ax-list-empty').boundingBox();
  // Retired: pre-batch-18 design (equal loading/error/empty frame heights of the old data table).
  assert.ok(Math.abs(loading.y-error.y)<=2 && Math.abs(error.y-empty.y)<=2, JSON.stringify({ loading, error, empty })); report.checks.push({ width, stableStates: { loading, error, empty } });
 }
 /* Phone layout (owner 24-Sep-2026): the category list, an opened category and the Add / Edit drawers on a touch phone at 360 / 390 / 430. */
 records = seed(); listMode = 'success'; report.phoneLayout = [];
 {
  const phoneList = async phone => { await phone.goto(`${base}/org/categories`); await phone.locator('#org-category-list').getByText('Records: 56', { exact: false }).waitFor(); };
  const phoneCard = (phone, name) => phone.locator('#org-category-list .ax-list-card').filter({ has: phone.locator('.ax-list-title').getByText(name, { exact: true }) });
  const phoneOpen = async phone => { await phoneList(phone); await phoneCard(phone, 'Fixture category 3').locator('button.ax-list-head').click(); await phoneCard(phone, 'Fixture category 3').locator('.ax-list-actions button').first().waitFor(); };
  const drawerChecks = ['overflow', 'edges', 'rows', 'touch'];
  await phoneSweep(browser, { name: 'categories', output, results: report.phoneLayout, contextOptions: { acceptDownloads: true },
   prepare: async phoneContext => { await phoneContext.addInitScript(seedSession); await phoneContext.route('**/*', answer); },
   onPage: phone => phone.on('pageerror', error => report.pageErrors.push(error.message)),
   states: [
    { label: '/org/categories', open: phoneList },
    { label: 'category opened', open: phoneOpen },
    { label: 'add drawer', checks: drawerChecks, open: async phone => { await phoneList(phone); await phone.locator('.ax-actionbar').getByRole('button', { name: 'Add category', exact: true }).click(); await phone.getByRole('dialog', { name: 'Add category', exact: true }).waitFor(); } },
    { label: 'edit drawer', checks: drawerChecks, open: async phone => { await phoneOpen(phone); await phoneCard(phone, 'Fixture category 3').locator('.ax-list-actions').getByRole('button', { name: 'Edit', exact: true }).click(); await phone.getByRole('dialog', { name: 'Edit category', exact: true }).waitFor(); } },
   ] });
  report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
 }
 assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.appFindings, [], 'controls covered on screen');
} catch (error) { report.failure = error.message; if (page) { report.failureBody = await page.locator('body').innerText().catch(() => ''); await page.screenshot({ path: path.join(output, 'categories-failure.png'), timeout: 45000 }).catch(() => {}); } throw error; }
finally { release?.(); listRelease?.(); await browser.close(); await fs.writeFile(path.join(output, 'categories-browser.json'), JSON.stringify(report, null, 2)); }
console.log(JSON.stringify({ checks: report.checks, errors: report.pageErrors, mutationCount: report.mutations.length }, null, 2));
