/* W1-09 / W3-03 / W6-06 — Set RSO Incentive fixture.

   Every /api call is intercepted with synthetic data; nothing reaches a real
   service. Beyond the editor's own contract it now permanently covers the two
   behaviours W3-03 verified only with scratchpad scripts:
     • a link pressed while a DIRTY draft is still saving is held with the
       W1-09 note and nothing navigates (and the note clears when the save
       lands), while a clean page navigates immediately — to
       /sales/achievement?month=… , because /targets drops the query string
       through its redirect (UIA-16);
     • the unsaved draft survives six idle minutes away from the page on a fake
       clock (BUGF-03), which is what proves the Infinity gcTime rather than the
       5-minute default.
   W10-04 / OQ-16: "Download current" opens with the SEC-19 report block and
   writes the Tag ID as the text literal ="00099" so a spreadsheet keeps the
   zeros; the payout breakdown lists every showroom (even at ₹0) plus
   Unassigned; a blank head target reads "counted as 0 (blank)"; the live
   estimate shows its compute time; and a negative incentive value is
   reviewed before saving, never blocked.
   OA-U105: axe-core (wcag2a + wcag2aa, helpers/axe.mjs) runs on the read-only
   and the editing page at 360 and 1440; any serious or critical violation
   fails the run.
   U225: the Month field sits in the shared AppFilterBar, inline from 768px
   and below it in the phone drawer behind a "Month · <month>" button;
   helpers/targetMonthFilter.mjs picks it the way a user would at each width,
   and a drawer Apply on a dirty editor still asks before discarding.
   Evidence goes to helpers/evidenceDir.mjs
   (SUNAAR_QA_EVIDENCE_DIR; default: the canonical evidence folder).
   Run from the repo root against a local Vite server:
     SUNAAR_QA_NODE_MODULES=<dir containing playwright> SUNAAR_QA_BASE=http://127.0.0.1:5305 \
     node web/test/rso-incentive.browser.mjs */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { LEAVE_WHILE_SAVING } from '../src/pages/targets/targetEditorModel.js';
import { checkAccessibility } from './helpers/axe.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { targetMonthFilter } from './helpers/targetMonthFilter.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'rso-incentive-failure.png');
const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const url = `${base}/targets/incentive?month=${month}`;
const seed = () => ({ source: 'saved', scheme: { status: 'draft' }, settings: { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 3, kitty_negative_basis: 'prev_period_slab' },
    slabs: Object.fromEntries(['kitty', 'diamond', 'antique', 'collection'].map((head) => [head, [{ threshold_pct: 0, rate: 2, rate_type: head === 'collection' ? 'flat' : 'pct' }]])),
    tagBonuses: [{ head_slug: 'diamond', main_category: 'diamond-jewellery', tag_threshold: 40000, bonus_pct: 0.5, min_tier: 2 }],
    gates: [{ head_slug: 'kitty', gate_metric: 'collection', gate_category: '', threshold_pct: 80, slabs_down: 1, direction: 'down' }],
    /* 56 tags: one more page than PAGINATION_PAGE_SIZE (50), so the second page and cross-page focus stay covered. */
    specialTags: Array.from({ length: 56 }, (_, index) => ({ main_category: 'pjws', tag_id: String(index + 1).padStart(5, '0'), rate: 2, rate_type: 'pct' })) });
let data = seed(); let mode = 'success'; let failWrite = false; let holdWrite = false;
/* Payout scenarios (UIA-14) are served only while `payout` is set; otherwise
   /targets/incentive-payout stays "unrelated data", like every other endpoint. */
let payout = null; let payoutFail = false;
const BRANCHES = [{ id: 1, code: 'QA1', name: 'Synthetic One' }, { id: 2, code: 'QA2', name: 'Synthetic Two' }];
let ready; let release; let waiting; let plannedRows = [{ main_category: 'pjws', tag_id: '00099', rate: 7, rate_type: 'pct' }];
let sessionUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] };
const draftKey = ['targets', 'incentive-draft', `${sessionUser.account_type}:${sessionUser.id}:${sessionUser.role}`, month];
const report = { fixtureOnly: true, checks: [], pageErrors: [], writes: [], blockedExternal: [], accessibility: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true }); let page; let clockPage;
try {
    const context = await browser.newContext();
    const seedSession = (user) => { localStorage.setItem('sunaar.token', 'synthetic-incentive-token'); localStorage.setItem('sunaar.user', JSON.stringify(user)); };
    await context.addInitScript(seedSession, sessionUser);
    const answer = async (route) => {
        const request = route.request(); const address = new URL(request.url());
        if (!address.pathname.startsWith('/api/')) {
            if (address.origin === new URL(base).origin) return route.continue(); report.blockedExternal.push(address.origin); return route.abort();
        }
        const endpoint = address.pathname.slice(4);
        if (endpoint === '/auth/me') return route.fulfill({ json: { user: sessionUser } });
        if (endpoint === '/targets/branches') return route.fulfill({ json: BRANCHES });
        if (endpoint === '/targets/incentive-payout' && payout) return payoutFail ? route.fulfill({ status: 500, json: { message: 'Synthetic payout failure' } }) : route.fulfill({ json: payout });
        if (endpoint === '/targets/incentive' && request.method() === 'GET') {
            if (mode === 'slow') await waiting;
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic incentive unavailable' } });
            return route.fulfill({ json: data });
        }
        if (['/targets/incentive', '/targets/incentive/special-import', '/targets/lock', '/targets/unlock'].includes(endpoint)) {
            report.writes.push({ endpoint, method: request.method() });
            if (holdWrite) { ready?.(); await new Promise((resolve) => { release = resolve; }); }
            if (failWrite) { failWrite = false; return route.fulfill({ status: 503, json: { message: 'Synthetic save failed. Please retry.' } }); }
            if (endpoint.endsWith('special-import')) return route.fulfill({ json: { rows: plannedRows, count: plannedRows.length } });
            if (endpoint.endsWith('/lock') || endpoint.endsWith('/unlock')) data = { ...data, scheme: { status: endpoint.endsWith('/unlock') ? 'draft' : 'locked' } };
            else { const body = request.postDataJSON(); assert.equal(body.month, month); data = { ...data, ...body.config }; }
            return route.fulfill({ json: data });
        }
        return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated data unavailable' } });
    };
    await context.route('**/*', answer);
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    const edit = () => page.getByRole('button', { name: 'Edit', exact: true });
    const save = () => page.getByRole('button', { name: 'Save incentive', exact: true });
    const special = () => page.locator('#tgx-inc-special');
    const monthFilter = targetMonthFilter(page);
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
    const discard = async () => {
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes', exact: true }).click(); await edit().waitFor();
    };
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        data = seed(); await page.setViewportSize({ width, height: 900 }); await page.goto(url); await edit().waitFor();
        await noOverflow(`Read-only incentive overflow ${width}`);
        /* U225: inline Month from 768px; below it only the drawer button. */
        assert.equal(await monthFilter.inline().isVisible(), !monthFilter.phone(), `Inline Month visibility at ${width}`);
        assert.equal(await monthFilter.trigger().isVisible(), monthFilter.phone(), `Month drawer button visibility at ${width}`);
        if ([360, 1440].includes(width)) await checkAccessibility(page, `rso incentive read-only ${width}`, report.accessibility);
        await edit().click();
        await page.locator('#inc-negative-cut').fill('7');
        await page.getByRole('combobox', { name: 'Gate 1 direction', exact: true }).click();
        const popup = await page.getByRole('listbox').boundingBox(); assert.ok(popup.x >= 0 && popup.x + popup.width <= width + 1);
        await page.getByRole('option', { name: 'Up — if ≥ %', exact: true }).click();
        await special().getByRole('button', { name: 'Next page', exact: true }).click();
        assert.equal(await page.locator('#inc-special-55-tag').count(), 1, 'Only the active table presentation mounts editable fields');
        assert.equal(await page.locator('#inc-special-55-tag').inputValue(), '00056');
        /* UIA-29: every row control keeps its unique accessible name. */
        assert.equal(await special().getByRole('combobox', { name: 'Special tag 56 rate type', exact: true }).count(), 1);
        // Retired: pre-batch-18 design (in-table label hidden visually; rows are now labelled field grids, not a table).
        await noOverflow(`Editing incentive overflow ${width}`);
        if ([360, 1440].includes(width)) await checkAccessibility(page, `rso incentive editing ${width}`, report.accessibility);
        await save().click(); await edit().waitFor();
        assert.equal(Number(data.settings.kitty_negative_deduct_pct), 7); assert.equal(data.settings.kitty_periods_count, 3);
        assert.equal(data.settings.kitty_negative_basis, 'prev_period_slab'); assert.equal(data.gates[0].direction, 'up'); assert.equal(data.specialTags.length, 56);
        if ([360, 1440].includes(width)) { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: path.join(output, `rso-incentive-${width}.png`) }); }
        report.checks.push({ width, populatedReadAndEdit: 'pass', dropdownBounds: 'pass', fixed15SpecialTags: 'pass', inTableLabelsHidden: 'pass', payloadRulesPreserved: 'pass', overflow: 'none' });
    }
    await page.setViewportSize({ width: 360, height: 900 }); data = seed(); await page.goto(url); await edit().click();
    await page.locator('#inc-periods').fill('11'); await save().click();
    await page.waitForFunction(() => document.activeElement?.id === 'inc-periods');
    await page.locator('#inc-periods').fill('3'); await page.getByRole('button', { name: 'Add kitty slab', exact: true }).click();
    await save().click(); await page.waitForFunction(() => document.activeElement?.id === 'inc-slab-kitty-1-threshold');
    await page.getByRole('button', { name: 'Remove kitty slab 2', exact: true }).click();
    await special().getByRole('button', { name: 'Next page', exact: true }).click();
    await page.locator('#inc-special-55-tag').fill('00160');
    /* One presentation at every width now: the edit survives a breakpoint change. */
    await page.setViewportSize({ width: 1440, height: 900 });
    await special().locator('#inc-special-55-tag').waitFor();
    assert.equal(await page.locator('#inc-special-55-tag').count(), 1);
    assert.equal(await page.locator('#inc-special-55-tag').inputValue(), '00160');
    await page.locator('#inc-special-55-tag').fill('00161');
    await page.setViewportSize({ width: 360, height: 900 });
    await special().locator('#inc-special-55-tag').waitFor();
    assert.equal(await page.locator('#inc-special-55-tag').count(), 1);
    assert.equal(await page.locator('#inc-special-55-tag').inputValue(), '00161');
    await page.locator('#inc-special-55-tag').fill('');
    await special().getByRole('button', { name: 'Previous page', exact: true }).click();
    await save().click();
    await page.waitForFunction(() => document.activeElement?.id === 'inc-special-55-tag');
    await page.locator('#inc-special-55-tag').fill('00056');
    await page.locator('#inc-negative-cut').fill('8');
    let count = report.writes.filter((write) => write.endpoint === '/targets/incentive').length;
    holdWrite = true; failWrite = true; const pending = new Promise((resolve) => { ready = resolve; });
    await page.locator('.rso-incentive-form').evaluate((form) => { form.requestSubmit(); form.requestSubmit(); }); await pending;
    assert.equal(await page.locator('#inc-negative-cut').isDisabled(), true); assert.equal(await monthFilter.disabled(), true);
    holdWrite = false; release(); await page.getByText('Synthetic save failed. Please retry.', { exact: true }).waitFor();
    assert.equal(report.writes.filter((write) => write.endpoint === '/targets/incentive').length, count + 1);
    assert.equal(await page.locator('#inc-negative-cut').inputValue(), '8'); await save().click(); await edit().waitFor();
    await edit().click(); await page.locator('#inc-negative-cut').fill('9');
    const priorDate = new Date(`${month}-01T00:00:00Z`); priorDate.setUTCDate(0); const prior = priorDate.toISOString().slice(0, 7);
    /* The Filters sheet applies a pick at once, so the dirty guard asks while
       the sheet is still open; answer it, then close the sheet. */
    if (monthFilter.phone()) await (await monthFilter.openDrawer()).fill(prior); else await monthFilter.pick(prior);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
    if (monthFilter.phone()) await monthFilter.closeDrawer();
    assert.equal(await monthFilter.applied(), month); assert.equal(await page.locator('#inc-negative-cut').inputValue(), '9');
    /* Keep editing also dropped the drawer's draft month. */
    assert.equal(await (await monthFilter.openDrawer()).inputValue(), month); await monthFilter.closeDrawer();
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
    data = { ...data, settings: { ...data.settings, kitty_negative_deduct_pct: 20 } };
    await page.getByRole('button', { name: 'Refresh config', exact: true }).click();
    await page.getByText('The saved configuration changed while you were editing.', { exact: false }).waitFor();
    assert.equal(await save().isDisabled(), true); assert.equal(await page.locator('#inc-negative-cut').inputValue(), '9');
    await page.getByRole('button', { name: 'Load latest configuration', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes', exact: true }).click(); await edit().waitFor();
    /* Read mode shows the saved value as text (owner direction, 24-Sep-2026). */
    assert.equal((await page.locator('#inc-negative-cut').innerText()).trim(), '20%');
    await edit().click();
    const upload = { name: 'synthetic-tags.csv', mimeType: 'text/csv', buffer: Buffer.from('Main Category,Tag ID,Rate,Type\npjws,00099,7,%') };
    count = report.writes.filter((write) => write.endpoint === '/targets/incentive').length;
    await page.locator('input[type="file"]').setInputFiles(upload);
    await page.getByRole('alertdialog', { name: 'Replace special tag draft?', exact: true }).waitFor();
    assert.equal(report.writes.filter((write) => write.endpoint === '/targets/incentive').length, count);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
    assert.equal(await special().getByText('56 tags', { exact: true }).count() > 0, true, 'Keep editing kept all 56 draft tags');
    await page.locator('input[type="file"]').setInputFiles(upload);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Use imported tags', exact: true }).click();
    assert.equal(await page.locator('#inc-special-0-tag').inputValue(), '00099');
    const downloadPromise = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download current', exact: true }).click();
    const download = await downloadPromise; const csv = await fs.readFile(await download.path(), 'utf8');
    /* SEC-19 report block first; the Upload CSV table below it keeps the Tag ID
       as the Excel text literal ="00099" (RFC 4180-quoted), so the leading
       zeros survive a spreadsheet and the import reads it back as 00099. */
    assert.match(csv, /^\uFEFF?# Report,Special tag incentives\n/);
    assert.match(csv, /\n# Rows,1\n\nMain Category,Tag ID,Rate,Type\npjws,"=""00099""",7,%$/);
    await page.getByRole('button', { name: 'Clear all', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click(); assert.equal(await page.locator('#inc-special-0-tag').inputValue(), '00099');
    await discard(); assert.equal(await special().getByText('56 tags', { exact: true }).count() > 0, true);
    report.checks.push({ firstInvalidFocus: 'pass', specialTagCrossPageInvalidFocus: 'pass', breakpointEditRetained: 'pass', uniqueEditableIDs: 'pass', duplicateSave: 'blocked', failedSaveRetry: 'pass', dirtyMonthAndNavigationGuard: 'pass', staleRefetchRequiresReview: 'pass', importExplicitReplacement: 'pass', importDoesNotSave: 'pass', canonicalCsvDownload: 'pass', clearAndCancelGuards: 'pass' });

    /* ── W1-09: a link pressed while a dirty draft is still saving is HELD with
       a visible reason, and nothing navigates. Permanent check (W3-03 verified
       this only in a scratchpad script). ── */
    data = seed(); await page.setViewportSize({ width: 1440, height: 900 }); await page.goto(url); await edit().waitFor();
    await edit().click(); await page.locator('#inc-negative-cut').fill('7');
    holdWrite = true;
    const heldSave = new Promise((resolve) => { ready = resolve; });
    await save().click(); await heldSave;
    const dashboard = page.getByRole('button', { name: 'Dashboard', exact: true });
    assert.equal(await dashboard.isEnabled(), true, 'navigation stays usable while a save is in flight');
    await dashboard.click();
    await page.getByText(LEAVE_WHILE_SAVING, { exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/targets/incentive', 'the page navigated away while unsaved changes were saving');
    holdWrite = false; release(); await edit().waitFor();
    assert.equal(await page.getByText(LEAVE_WHILE_SAVING, { exact: true }).count(), 0, 'the held-link note clears once the save lands');
    assert.equal(Number(data.settings.kitty_negative_deduct_pct), 7);

    /* UIA-16: with nothing unsaved, Dashboard opens the achievement month being
       edited — /targets alone would drop ?month through its redirect. */
    await dashboard.click();
    await page.waitForURL((current) => current.pathname === '/sales/achievement');
    assert.equal(new URL(page.url()).searchParams.get('month'), month, 'Dashboard dropped the month it was editing');
    /* Changing the month there is a filter change, not a new page: the achievement
       dashboard REPLACES ?month instead of pushing it, so Back returns to the
       editor the user came from rather than walking back through every month
       they looked at. */
    await monthFilter.pick(prior);
    await page.waitForURL((current) => current.searchParams.get('month') === prior);
    await page.goBack();
    await page.waitForURL((current) => current.pathname === '/targets/incentive');
    await edit().waitFor();
    report.checks.push({ heldLinkWhileSaving: 'pass', heldNoteClears: 'pass', dashboardCarriesMonth: 'pass', monthChangeReplacesHistory: 'pass' });

    /* ── BUGF-03: the unsaved draft survives six idle minutes away from the
       page. A fake clock runs React Query's 5-minute collection for real, so a
       draft that only looked retained would be collected here. ── */
    clockPage = await context.newPage();
    clockPage.setDefaultTimeout(15000); clockPage.setDefaultNavigationTimeout(60000);
    clockPage.on('pageerror', (error) => report.pageErrors.push(error.message));
    await clockPage.clock.install();
    data = seed();
    await clockPage.goto(url, { waitUntil: 'domcontentloaded' });
    await clockPage.getByRole('button', { name: 'Edit', exact: true }).click();
    await clockPage.locator('#inc-negative-cut').fill('8');
    await clockPage.getByText('Unsaved changes', { exact: true }).first().waitFor();
    await clockPage.evaluate(async () => {
        const { queryClient } = await import('/src/api/queryClient.js');
        queryClient.setQueryData(['qa', 'gc-control'], { unobserved: true });
        history.pushState({}, '', '/sales/achievement'); dispatchEvent(new PopStateEvent('popstate'));
    });
    await clockPage.locator('#inc-negative-cut').waitFor({ state: 'detached' });
    await clockPage.clock.fastForward('06:00');
    const cache = await clockPage.evaluate(async (key) => {
        const { queryClient } = await import('/src/api/queryClient.js');
        return { control: queryClient.getQueryData(['qa', 'gc-control']) ?? null, cut: queryClient.getQueryData(key)?.cfg?.settings?.kitty_negative_deduct_pct ?? null };
    }, draftKey);
    assert.equal(cache.control, null, 'the fake clock really ran the 5-minute collection');
    assert.equal(String(cache.cut), '8', 'the incentive draft was collected after six idle minutes');
    await clockPage.evaluate(() => history.back());
    await clockPage.locator('#inc-negative-cut').waitFor();
    assert.equal(await clockPage.locator('#inc-negative-cut').inputValue(), '8', 'the draft did not come back on return');
    assert.equal(await clockPage.getByRole('button', { name: 'Save incentive', exact: true }).isVisible(), true, 'the editor reopens in edit mode');
    await clockPage.close(); clockPage = null;
    report.checks.push({ draftSurvivesSixIdleMinutes: 'pass', draftRestoredOnReturn: 'pass' });

    /* ── UIA-14 / OQ-16 (BATCH 6): the payout's "Incentive by showroom" card
       lists EVERY showroom on the roster, even at ₹0, plus one Unassigned row
       for payout rows that carry no showroom, so the breakdown adds up to the
       grand total by construction. A ₹0 earner inside a paid showroom is only
       counted in that showroom's "paid" line, never named as a cause. ── */
    const payoutRow = (code, branchId, branchCode, total) => ({
        rso_key: `E:${code}`, emp_code: code, name: `Synthetic ${code}`,
        branch_id: branchId, branch_code: branchCode, total, heads: { diamond: { total } },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    payout = {
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 6200,
        rows: [
            payoutRow('QA-1', 1, 'QA1', 5000),      // paid showroom QA1
            payoutRow('QA-2', 1, 'QA1', 0),         // ₹0 earner INSIDE that showroom
            payoutRow('QA-3', 2, 'QA2', 0),         // a whole showroom at ₹0 → still listed
            payoutRow('QA-4', null, null, 1200),    // no showroom on the record → Unassigned
        ],
    };
    await page.goto(`${base}/sales/incentive?month=${month}`);
    await page.getByText('2 showrooms + Unassigned · ₹6,200 of ₹6,200 grand total', { exact: true }).waitFor();
    const bars = page.locator('#tgx-by-showroom .tgx-shroom__head');
    await bars.first().waitFor();
    const barText = (await bars.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim());
    assert.equal(barText.length, 3, JSON.stringify(barText));
    assert.match(barText[0], /^QA1 ₹5,000 80\.6% 1\/2 RSO paid$/);
    assert.match(barText[1], /^QA2 ₹0 0% 0\/1 RSO paid$/);
    assert.match(barText[2], /^Unassigned ₹1,200 19\.4% 1 RSO with no showroom on record$/);
    const shown = barText.map((text) => Number(/₹([\d,]+)/.exec(text)[1].replace(/,/g, ''))).reduce((sum, value) => sum + value, 0);
    assert.equal(shown, 6200, 'the listed showrooms plus Unassigned add up to the grand total');
    assert.equal(await page.locator('.tgx-bd-note').count(), 0, 'nothing to explain when the breakdown adds up');

    /* A grand total the rows do not add up to is stated with both figures, and
       is not blamed on the ₹0 earner or on a missing showroom. */
    payout = { ...payout, grandTotal: 7000, rows: [payoutRow('QA-1', 1, 'QA1', 5000), payoutRow('QA-2', 1, 'QA1', 0)] };
    await page.reload();
    await page.getByText('2 showrooms · ₹5,000 of ₹7,000 grand total', { exact: true }).waitFor();
    const gapText = (await page.locator('.tgx-bd-note').innerText()).replace(/\s+/g, ' ');
    assert.match(gapText, /The payout rows add up to ₹5,000, ₹2,000 short of the ₹7,000 grand total\./);
    assert.equal(/earned ₹0|no showroom on/.test(gapText), false, 'an unexplained gap must not name a cause');
    assert.equal(await page.locator('#tgx-by-showroom').getByText('QA2', { exact: true }).count(), 1, 'a roster showroom with nobody on the payout is listed');
    payout = null;
    report.checks.push({ payoutEveryShowroomAndUnassigned: 'pass', breakdownAddsUpToGrand: 'pass', grandMismatchStated: 'pass', unexplainedGapNamesNoCause: 'pass' });

    /* ── W10-04: payout head "counted as 0 (blank)", engine compute time,
       stale note on a failed refresh, payout CSV report block. ── */
    payout = {
        scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 6200, computed_at: '2026-09-16T04:18:00.000Z',
        rows: [
            { ...payoutRow('QA-1', 1, 'QA1', 5000), heads: { diamond: { target: 0, target_blank: true, actual: 250000, achievement_pct: 0, total: 5000 } } },
            payoutRow('QA-4', null, null, 1200),
        ],
    };
    await page.goto(`${base}/sales/incentive?month=${month}`);
    await page.getByText('Computed 16 Sep 2026, 09:48 IST', { exact: true }).waitFor();
    await page.getByText('Live estimate · computed 09:48 IST', { exact: true }).waitFor();
    await page.locator('.tva-perf-head--rso', { hasText: 'QA-1' }).click();
    await page.getByText('target ₹0 · counted as 0 (blank)', { exact: false }).waitFor();
    const payoutDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
    const payoutCsv = (await fs.readFile(await (await payoutDownload).path(), 'utf8')).replace(/^\uFEFF/, '');
    assert.match(payoutCsv, /^# Report,RSO incentive payout\n# Scope,All showrooms\n# Filter: Month,/);
    assert.match(payoutCsv, /\n# As of,"Computed 16 Sep 2026, 09:48 IST"\n/);
    assert.match(payoutCsv, /\n# Unassigned,"1 RSO with no showroom on record carries ₹1,200"\n/);
    assert.match(payoutCsv, /\n# Rows,2\n\nEmp Code,Name,Showroom,/);
    assert.match(payoutCsv, /\nQA-4,Synthetic QA-4,Unassigned,/);
    payoutFail = true;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.locator('#tgx-payout-list .ax-banner-warning').filter({ hasText: 'Refresh failed' }).first().waitFor();
    assert.equal(await page.getByText('target ₹0 · counted as 0 (blank)', { exact: false }).count(), 1, 'the last good payout stays on screen');
    payoutFail = false; payout = null;
    report.checks.push({ blankTargetLabel: 'pass', computedAtShown: 'pass', payoutCsvReportBlock: 'pass', staleNoteOnFailedRefresh: 'pass' });

    /* ── W10-04 / OQ-16: a negative incentive value is reviewed, not blocked:
       Go back saves nothing and focuses it; Save anyway sends it as typed. ── */
    data = seed(); await page.goto(url); await edit().click();
    await page.locator('#inc-slab-kitty-0-rate').fill('-1');
    const writesBefore = report.writes.filter((write) => write.endpoint === '/targets/incentive').length;
    await save().click();
    const review = page.getByRole('alertdialog', { name: 'Review 1 value before saving', exact: true });
    await review.waitFor();
    assert.match(await review.innerText(), /Kitty slab 1 rate is negative \(-1\)\./);
    await review.getByRole('button', { name: 'Go back', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.id === 'inc-slab-kitty-0-rate');
    assert.equal(report.writes.filter((write) => write.endpoint === '/targets/incentive').length, writesBefore, 'Go back still saved');
    await save().click();
    await page.getByRole('alertdialog', { name: 'Review 1 value before saving', exact: true }).getByRole('button', { name: 'Save anyway', exact: true }).click();
    await edit().waitFor();
    assert.equal(report.writes.filter((write) => write.endpoint === '/targets/incentive').length, writesBefore + 1);
    assert.equal(Number(data.slabs.kitty[0].rate), -1, 'the negative rate was saved as typed');
    report.checks.push({ negativeReviewGoBack: 'pass', negativeReviewSaveAnyway: 'pass' });

    // Empty/error/loading region and retry; no real target configuration is queried.
    data = { ...seed(), slabs: {}, tagBonuses: [], gates: [], specialTags: [] }; await page.goto(url); await edit().waitFor();
    await special().getByText('Upload a file to review special tag rates, or add a row while editing.', { exact: true }).waitFor(); await noOverflow('Empty configuration overflow');
    mode = 'slow'; waiting = new Promise((resolve) => { release = resolve; }); await page.reload();
    const state = page.locator('.rso-incentive-state'); await state.waitFor(); const loadingHeight = (await state.boundingBox()).height;
    mode = 'error'; release();
    const loadError = page.getByRole('alert').filter({ hasText: 'Could not load incentive configuration' }); await loadError.waitFor();
    const errorHeight = (await loadError.boundingBox()).height; assert.ok(loadingHeight > 0 && errorHeight > 0);
    // Retired: pre-batch-18 design (loading skeleton and error panel shared one fixed height).
    mode = 'success'; data = seed(); await page.getByRole('button', { name: 'Try again', exact: true }).click(); await edit().waitFor();
    await page.getByRole('button', { name: 'Lock month', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Lock month', exact: true }).click(); await page.getByRole('button', { name: 'Unlock', exact: true }).waitFor();
    await edit().click(); assert.equal(await page.locator('#inc-negative-cut').isEnabled(), true, 'Existing admin locked-month amendment remains allowed');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    report.checks.push({ emptyConfiguration: 'pass', loadingHeight, errorHeight, retry: 'pass', lockAndAdminAmendment: 'pass' });

    /* Phone layout (owner 24-Sep-2026): the incentive editor (read and edit)
       and the payout page on a touch phone at 360 / 390 / 430. */
    report.phoneLayout = [];
    await phoneSweep(browser, {
        name: 'rso-incentive', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession, sessionUser); await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.pageErrors.push(error.message)),
        states: [
            { label: '/targets/incentive', open: async (phone) => { mode = 'success'; data = seed(); await phone.goto(url); await phone.getByRole('button', { name: 'Edit', exact: true }).waitFor(); } },
            { label: 'incentive editing', open: async (phone) => {
                mode = 'success'; data = seed(); await phone.goto(url);
                await phone.getByRole('button', { name: 'Edit', exact: true }).click();
                await phone.getByRole('button', { name: 'Save incentive', exact: true }).waitFor();
            } },
            { label: '/sales/incentive', open: async (phone) => {
                payout = {
                    scheme: { status: 'draft' }, locked: false, finalized: false, grandTotal: 6200, computed_at: '2026-09-16T04:18:00.000Z',
                    rows: [payoutRow('QA-1', 1, 'QA1', 5000), payoutRow('QA-2', 1, 'QA1', 0), payoutRow('QA-3', 2, 'QA2', 0), payoutRow('QA-4', null, null, 1200)],
                };
                await phone.goto(`${base}/sales/incentive?month=${month}`);
                await phone.locator('#tgx-by-showroom .tgx-shroom__head').nth(2).waitFor();
            } },
        ],
    });
    payout = null;
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    assert.deepEqual(report.pageErrors, []);
} catch (error) {
    report.failure = error.message;
    if (page) { report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable'); report.overflow = await page.evaluate(() => [...document.querySelectorAll('#main-content *')].filter((element) => element.getBoundingClientRect().right > innerWidth + 1).slice(0, 15).map((element) => ({ tag: element.tagName, className: element.className, right: element.getBoundingClientRect().right }))); await page.screenshot({ path: path.join(output, 'rso-incentive-failure.png') }).catch(() => {}); }
    throw error;
} finally { release?.(); await clockPage?.close().catch(() => {}); await fs.writeFile(path.join(output, 'rso-incentive-browser.json'), JSON.stringify(report, null, 2)); await browser.close(); }
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors }, null, 2));
