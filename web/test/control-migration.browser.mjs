import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneTouch } from './helpers/phone-touch.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'control-migration-failure.png');
const report = { fixtureOnly: true, checks: [], errors: [], writes: [], appFindings: [], phoneLayout: [] };
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture' };
const empty = { rows: [], data: [], branches: [], categories: [], params: [], total: 0, pages: 0, page: 1, count: 0, lastRun: null, pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
// Synthetic stock snapshot: two fixture showrooms, one fixture vendor, no real data.
// Stock Overview categories list 'Other' (unknown dead %) before 'Gold'; stockDeadMode
// switches Gold between a known dead %, a 0% tie and unknown to prove the KPI line.
const stockCoverage = { totalBranches: 2, expectedBranches: 2, coveredBranches: 2, completeBranches: 2, complete: true };
const stockAge = Object.fromEntries(['normal', 'monitor', 'push', 'clearance', 'dead'].map(key => [key, { pieces: key === 'dead' ? 1 : 2, weight: '4.5', value: '45000.00', pct: 20 }]));
const stockMetric = { pieces: 9, weight: '22.5', value: '225000.00', pct: 50, deadWeight: '4.5', deadValue: '45000.00', deadPieces: 1, deadPct: 20, avgAge: 120, avgAgeHo: 140, avgTransit: 20, freshPct: 40, agingPct: 40, freshValue: '90000.00', agingValue: '90000.00' };
const stockBranches = [1, 2].map(id => ({ ...stockMetric, branchId: id, code: `QA${id}`, name: `Synthetic showroom ${id}`, state: 'complete', coverage: true,
    gold: { weight: '22.5', dead: '4.5', pct: 20 }, diamond: { weight: 0, dead: 0, pct: 0 }, pjws: { weight: 0, dead: 0, pct: 0 }, other: { weight: null, dead: null, pct: null } }));
const goldDead = { mixed: { deadPct: 12.5, deadWeight: '5.625', deadValue: '56250.00', deadPieces: 1 }, zero: { deadPct: 0, deadWeight: '0', deadValue: '0.00', deadPieces: 0 }, unknown: { deadPct: null, deadWeight: null, deadValue: null, deadPieces: null } };
let stockDeadMode = 'mixed';
const stockReply = url => {
    const pathname = url.pathname.slice('/api/stock'.length);
    const envelope = { date: url.searchParams.get('date'), sourceVersion: 'fixture-v1', coverage: stockCoverage, page: 1, perPage: 15 };
    const list = rows => ({ ...envelope, rows, total: rows.length, pages: rows.length ? 1 : 0 });
    if (pathname === '/summary') return { ...envelope, overall: { branch_count: 2, total_count: 14 }, buckets: {}, byBranch: [], lastRun: null, recentDays: [] };
    if (pathname === '/overview-insights') return { ...envelope, totals: { value: '475000.00', pieces: 14, branches: 2, vendors: 1, categories: 2, avgAge: 108, unknownAgePieces: 0, unclassifiedPieces: 0 }, age: stockAge, alerts: [],
        categories: [
            { key: 'other', label: 'Other', unit: 'g', pieces: 5, weight: null, value: '25000.00', avgAge: 90, buckets: stockAge, deadPct: null, deadWeight: null, deadPieces: null, deadValue: null },
            { key: 'gold-plain', label: 'Gold', unit: 'g', pieces: 9, weight: '45', value: '450000.00', avgAge: 120, buckets: stockAge, ...goldDead[stockDeadMode] },
        ] };
    if (pathname === '/overview/branches' || pathname.startsWith('/showrooms/')) return list(stockBranches);
    if (pathname.startsWith('/insights/')) return { ...envelope, category: pathname.split('/')[2], unit: 'g', totals: { ...stockMetric, branches: 2, vendors: 1, unknownAgePieces: 0 }, age: stockAge, alerts: [], branches: stockBranches };
    if (pathname.startsWith('/dead-stock/')) return list([{ ...stockMetric, tagId: 'QA-TAG-1', branch: 'QA1', vendor: 'Synthetic vendor', product: 'Synthetic ring', ageDays: 400, ageHoDays: 420 }]);
    if (pathname.startsWith('/norm-') || pathname.startsWith('/by-category/') || pathname.startsWith('/history/') || pathname.startsWith('/runs')) return list([]);
    // /overview/vendors and the category vendors, products and karats lists.
    return { ...list([{ ...stockMetric, name: 'Synthetic vendor', product: 'Synthetic ring', karat: '22' }]), grandTotal: '22.5', grandValue: '225000.00' };
};
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let currentPage;
let lookupCalls = 0;
try {
    const context = await browser.newContext();
    await context.addInitScript(user => { localStorage.setItem('sunaar.token', 'isolated-test-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, user);
    await context.route('**/*', route => {
        const req = route.request(), url = new URL(req.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const endpoint = url.pathname.slice(4);
        let data = empty;
        /* The shell's stream-ticket POST (and its stream) is not a page write; every other write is recorded. */
        const live = answerLiveEvents(route); if (live) return live;
        if (req.method() !== 'GET') { report.writes.push({ endpoint, data: req.postDataJSON() }); return route.fulfill({ status: 200, json: { ok: true } }); }
        if (endpoint === '/auth/me') data = { user };
        if (endpoint === '/integrations/whatsapp') data = { configured: true, callbackConfigured: true, callbackUrl: 'https://fixture.example.invalid/webhook', connection: { status: 'subscribed', wabaId: '900001', phoneNumberId: '900002' } };
        if (endpoint === '/integrations/whatsapp/groups/lookup') {
            lookupCalls++;
            if (lookupCalls % 2) return route.fulfill({ status: 503, json: { message: 'Fixture lookup unavailable' } });
            data = { matches: [], message: 'Fixture cache lookup complete', number: url.searchParams.get('number'), conclusive: false };
        }
        if (endpoint === '/org/branches/facets') data = { codes: [], locations: [], states: [] };
        if (endpoint === '/targets/branches') data = [{ id: 999, code: 'QA', name: 'Synthetic showroom' }];
        if (endpoint === '/targets/store') data = { scheme: { status: 'draft' }, rows: [{ branch_id: 999, head_slug: 'sale', method: 'absolute', param: '100' }, { branch_id: 999, head_slug: 'diamond', method: 'ratio_of_total_sale', param: '10' }] };
        if (endpoint === '/targets/scoring') data = { ...empty, source: 'saved', scheme: { status: 'draft' }, params: [{ param_key: 'fixture', label: 'Fixture score', section: 1, measure: 'percent', source: 'auto', source_key: 'fixture', target_value: 100, target_method: 'pct', weightage: 100, is_active: true }], slabs: [], manual: {}, showroom_off: [] };
        // The incentive editor validates its Kitty settings before saving; send a valid synthetic config.
        if (endpoint === '/targets/incentive') data = { settings: { kitty_negative_basis: 'fixed_pct', kitty_negative_deduct_pct: 50, kitty_periods_count: 1 }, slabs: { kitty: [{ threshold_pct: 80, rate: 8, rate_type: 'pct' }] }, gates: [], tagBonuses: [], source: 'saved', scheme: { status: 'draft' } };
        if (endpoint === '/targets/staff-incentive') data = { slabs: { sale: [{ threshold_pct: 80, rate: 100, rate_type: 'flat' }] }, source: 'saved', scheme: { status: 'draft' } };
        if (endpoint.startsWith('/stock/')) data = stockReply(url);
        return route.fulfill({ status: 200, json: data });
    });
    const page = currentPage = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => report.errors.push(e.message));
    // The Dead Stock KPI names the worst category only from a known dead %;
    // an unknown dead % never renders as 'worst: <label> —%'.
    const assertDeadStockKpi = async (mode, width) => {
        await page.locator('#stx-cats').getByText('Gold', { exact: true }).first().waitFor();
        const text = (await page.locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: /^Dead stock$/ }) }).locator('.ax-stat-foot').textContent()).trim();
        const expected = { mixed: /stuck · worst: Gold 12\.5%$/, zero: /stuck · worst: Gold 0(\.0)?%$/, unknown: /stuck over 365 d$/ }[mode];
        assert.match(text, expected, `Dead Stock KPI (${mode}) at ${width}: ${text}`);
        assert.ok(!text.includes('—%') && !text.includes('worst: Other'), `Unknown dead % never ranked (${mode}) at ${width}: ${text}`);
        if (mode === 'unknown') assert.ok(!text.includes('worst:'), `No worst category without a known dead % at ${width}: ${text}`);
        report.checks.push({ route: '/stock/dashboard', width, deadStockKpi: mode, text });
    };
    const cases = [
        ['/targets/scoring', 'Source for Fixture score', 'Manual', 'Save RSO'],
        ['/targets/incentive', 'Negative cut basis', "Previous period's slab %", 'Save incentive'],
        ['/targets/staff-incentive', /Sale.*slab 1 rate type/, '%', /Save/],
        ['/targets/set/showroom', 'QA Diamond tier 1 target method', '₹ absolute', /Save/],
        ['/stock/dashboard', 'Sort', null, null],
        ['/stock/gold-plain', 'Sort', null, null],
    ];
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        for (const [route, name, option, saveName] of cases) {
            await page.goto(`${base}${route}`);
            await page.locator('#main-content').waitFor();
            if (route.startsWith('/targets/')) {
                await page.getByRole('button', { name: 'Edit', exact: true }).click();
                // Batch 18: showroom target cards are always open (TargetCard); the old .tva-store-head disclosure is gone.
            }
            let scope = page;
            const stockRoute = route.startsWith('/stock/');
            if (stockRoute) {
                // The synthetic snapshot renders showroom rows, not the empty state.
                const section = page.locator('section#stx-showrooms');
                await section.locator('.ax-list-title').getByText('Synthetic showroom 1', { exact: true }).first().waitFor();
                // Retired: pre-batch-18 design (Sort lived only inside the old AppFilterBar drawer below 768px).
                // The anvatrix section toolbar carries Sort; on a phone a filter-type Sort moves into the Filters sheet.
                scope = section;
                if (route === '/stock/dashboard') await assertDeadStockKpi('mixed', width);
                if (!(await section.getByRole('combobox', { name, exact: true }).first().isVisible())) {
                    /* Phone: the section's Sort must still be reachable through ITS Filters sheet - the section bar's own
                       "Filters" trigger, or the Filters FAB when this is the page's first Tools bar. */
                    const fabs = page.locator('.ax-fab-extended').filter({ hasText: /^Filters/ }).filter({ visible: true });
                    const fabCount = await fabs.count();
                    const fabBoxes = await fabs.evaluateAll((nodes) => nodes.map((node) => { const r = node.getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)}`; }));
                    if (fabCount > 1 && new Set(fabBoxes).size < fabCount) report.appFindings.push({ route, width, finding: `${fabCount} Filters buttons drawn on top of each other (${fabBoxes.join(' | ')}); only the top one can be tapped` });
                    const inBar = section.locator('button.ax-appbar-filters').filter({ visible: true });
                    const trigger = (await inBar.count()) ? inBar.first() : (fabCount === 1 ? fabs.first() : null);
                    let reachable = false;
                    if (trigger) {
                        await trigger.click();
                        const sheet = page.getByRole('dialog', { name: 'Filters', exact: true });
                        await sheet.waitFor();
                        reachable = await sheet.getByRole('combobox', { name, exact: true }).count() > 0;
                        if (reachable) scope = sheet;
                        else await sheet.getByRole('button', { name: 'Done', exact: true }).click();
                    }
                    if (!reachable) {
                        report.appFindings.push({ route, width, finding: 'Showroom Sort is hidden on a phone and is not in any Filters sheet' });
                        report.checks.push({ route, width, dropdown: 'unreachable' });
                        continue;
                    }
                }
            }
            const select = scope.getByRole('combobox', { name, exact: typeof name === 'string' }).first();
            await select.waitFor();
            await select.click();
            await page.getByRole('listbox').waitFor();
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Body overflow ${route} at ${width}`);
            const menu = await page.getByRole('listbox').boundingBox();
            assert.ok(menu.x >= -1 && menu.x + menu.width <= width + 1, `Dropdown overflow ${route} at ${width}`);
            if (option) {
                await page.getByRole('option', { name: option, exact: true }).click();
                assert.match(await select.textContent(), new RegExp(option.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
                if (route === '/targets/incentive') {
                    const rate = page.getByRole('combobox', { name: 'Kitty (net value) slab 1 rate type', exact: true });
                    await rate.click();
                    await page.getByRole('option', { name: '₹', exact: true }).click();
                    assert.match(await rate.textContent(), /₹/);
                }
                if (width === 1440) {
                    await Promise.all([
                        page.waitForRequest(req => req.method() === 'PUT' && req.url().includes('/api/targets/')),
                        page.getByRole('button', { name: saveName, exact: typeof saveName === 'string' }).click(),
                    ]);
                }
            } else {
                await page.keyboard.press('Escape');
                await page.getByRole('listbox').waitFor({ state: 'hidden' });
                if (stockRoute) {
                    const drawer = page.getByRole('dialog', { name: 'Filters', exact: true });
                    if (await drawer.isVisible()) await drawer.getByRole('button', { name: 'Done', exact: true }).click();
                    await drawer.waitFor({ state: 'hidden' });
                }
            }
            if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `${route.slice(1).replaceAll('/', '-')}-${width}.png`), fullPage: true });
            report.checks.push({ route, width, dropdown: 'pass' });
        }
        await page.goto(`${base}/org/branches`);
        // The org registry now calls branches showrooms (BranchesList.jsx).
        await page.getByRole('button', { name: 'Add showroom', exact: true }).first().click();
        const drawer = page.getByRole('dialog', { name: 'Add showroom', exact: true });
        await drawer.getByLabel('Address', { exact: false }).fill('Synthetic address '.repeat(80));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Branch drawer overflow ${width}`);
        // Retired: pre-batch-18 design (resize: none). The anvatrix textarea resizes vertically only, which can never widen the page.
        assert.ok(['none', 'vertical'].includes(await drawer.getByLabel('Address', { exact: false }).evaluate(el => getComputedStyle(el).resize)), 'Address never resizes sideways');
        report.checks.push({ route: '/org/branches', width, address: 'pass' });
        await page.goto(`${base}/org/integrations/whatsapp`);
        const number = page.getByLabel('Customer WhatsApp number', { exact: true });
        const lookup = page.getByRole('button', { name: 'Find groups', exact: true });
        await lookup.click();
        assert.equal(await number.evaluate(el => el === document.activeElement), true, 'Invalid lookup focuses number');
        assert.equal(await number.getAttribute('aria-invalid'), 'true');
        await number.fill('0000000000');
        await lookup.click();
        await page.getByText('Fixture lookup unavailable', { exact: true }).waitFor();
        assert.equal(await number.inputValue(), '0000000000');
        await lookup.click();
        await page.getByText('Fixture cache lookup complete', { exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `WhatsApp lookup overflow ${width}`);
        report.checks.push({ route: '/org/integrations/whatsapp', width, inlineValidationFailureRetry: 'pass' });
        console.log(`Verified control screens at ${width}`);
    }
    for (const mode of ['zero', 'unknown']) {
        for (const width of [360, 1440]) {
            stockDeadMode = mode;
            await page.setViewportSize({ width, height: 900 });
            await page.goto(`${base}/stock/dashboard`);
            await assertDeadStockKpi(mode, width);
        }
    }
    stockDeadMode = 'mixed';
    console.log('Verified Dead Stock KPI worst-category line');
    /* Phone layout (owner request 24-Sep-2026): both stock dashboards at 360 /
       390 / 430 on a touch screen hold the owner's alignment rules. */
    for (const route of ['/stock/dashboard', '/stock/gold-plain']) {
        await sweepPhoneTouch(page, route, { results: report.phoneLayout, open: async () => {
            await page.goto(`${base}${route}`);
            await page.locator('section#stx-showrooms .ax-list-title').getByText('Synthetic showroom 1', { exact: true }).first().waitFor();
            await page.waitForFunction(() => !document.querySelector('.ax-skel-group'));
        } });
    }
    report.checks.push({ route: '/stock/dashboard and /stock/gold-plain', phoneLayout: 'pass', widths: [360, 390, 430] });
    assert.equal(report.writes.find(w => w.endpoint === '/targets/scoring').data.config.params[0].source, 'manual');
    assert.equal(report.writes.find(w => w.endpoint === '/targets/incentive').data.config.settings.kitty_negative_basis, 'prev_period_slab');
    assert.equal(report.writes.find(w => w.endpoint === '/targets/incentive').data.config.slabs.kitty[0].rate_type, 'flat');
    assert.equal(report.writes.find(w => w.endpoint === '/targets/staff-incentive').data.config.slabs.sale[0].rate_type, 'pct');
    assert.equal(report.writes.find(w => w.endpoint === '/targets/store').data.rows.find(r => r.head_slug === 'diamond').method, 'absolute');
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.appFindings, [], 'controls unreachable on screen');
} catch (error) {
    report.failure = error.message;
    report.failureBody = await currentPage?.locator('body').innerText();
    await currentPage?.screenshot({ path: path.join(output, 'control-migration-failure.png'), fullPage: true });
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'control-migration-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks.length, errors: report.errors, writes: report.writes.length }));
