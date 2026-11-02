/* Staff gate editor acceptance fixture. Every API response is synthetic and
 * every write is intercepted. The backend PostgreSQL suite covers money;
 * this fixture covers the owner's edit/save/reload workflow and access. */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir, clearStaleFailure } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { targetMonthFilter } from './helpers/targetMonthFilter.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE;
const output = evidenceDir();
clearStaleFailure(output, 'staff-incentive-gates-failure.png');
await assertFixtureServer(base);
const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const prior = (() => { const [year, part] = month.split('-').map(Number); return part === 1 ? `${year - 1}-12` : `${year}-${String(part - 1).padStart(2, '0')}`; })();
const staffClasses = { store_manager: 'Showroom Manager', floor_manager: 'Floor Manager', other_staff: 'Other Staff' };
const gate = (head = 'diamond', metric = 'store_total_sale', threshold = 80, direction = 'down', shift = 1) => ({
    head_slug: head, gate_metric: metric, gate_category: null, threshold_pct: threshold, slabs_down: shift, direction,
});
const fresh = () => ({
    slabs: {
        sale: [{ threshold_pct: 80, rate: 500, rate_type: 'flat' }, { threshold_pct: 100, rate: 1000, rate_type: 'flat' }],
        diamond: [{ threshold_pct: 10, rate: 1, rate_type: 'pct' }, { threshold_pct: 20, rate: 2, rate_type: 'pct' }],
        antique: [{ threshold_pct: 10, rate: 1, rate_type: 'pct' }],
        kitty: [{ threshold_pct: 80, rate: 500, rate_type: 'flat' }, { threshold_pct: 100, rate: 1000, rate_type: 'flat' }],
    },
    gates: [gate(), gate('antique')],
});
const state = new Map();
const keyFor = (forMonth = month, staffClass = 'store_manager') => `${forMonth}:${staffClass}`;
const record = (forMonth, staffClass) => {
    const key = keyFor(forMonth, staffClass);
    if (!state.has(key)) state.set(key, fresh());
    return state.get(key);
};
const version = (forMonth, staffClass) => createHash('sha256').update(JSON.stringify([forMonth, staffClass, record(forMonth, staffClass)])).digest('hex');
const shape = (forMonth, staffClass) => ({
    scheme: { id: 777, month: forMonth, status: 'draft' }, source: 'saved', staff_class: staffClass,
    ...structuredClone(record(forMonth, staffClass)), config_version: version(forMonth, staffClass),
});
const actor = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Gate Administrator', branch_ids: [] };
const evidence = { fixtureOnly: true, month, checks: [], views: [], writes: [], pageErrors: [], externalRequests: [], unexpectedWrites: [], routeErrors: [] };
let mode = 'loaded', releaseLoad, nextSaveError;
const installRoutes = async (context, user = actor) => {
    await context.addInitScript((session) => {
        localStorage.setItem('sunaar.token', 'synthetic-staff-gates-token');
        localStorage.setItem('sunaar.user', JSON.stringify(session));
    }, user);
    await context.route('**/*', async (route) => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== new URL(base).origin) { evidence.externalRequests.push(url.origin); return route.abort(); }
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const live = answerLiveEvents(route); if (live) return live;
        try {
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
            if (url.pathname === '/api/targets/incentive' && request.method() === 'GET') return route.fulfill({ json: {
                scheme: { id: 778, status: 'draft' }, source: 'saved',
                settings: { kitty_negative_deduct_pct: 10, kitty_periods_count: 2 },
                slabs: { kitty: [], diamond: [], antique: [], collection: [] },
                gates: [gate('antique'), gate('diamond', 'store_total_sale', 100, 'up')], tagBonuses: [], specialTags: [],
            } });
            if (url.pathname === '/api/targets/staff-incentive') {
                const forMonth = url.searchParams.get('month') || month, staffClass = url.searchParams.get('staff_class') || 'store_manager';
                if (request.method() === 'GET') {
                    evidence.views.push({ month: forMonth, staffClass, role: user.role });
                    if (mode === 'loading') await new Promise((resolve) => { releaseLoad = resolve; });
                    if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic staff rules unavailable' } });
                    return route.fulfill({ json: shape(forMonth, staffClass) });
                }
                if (request.method() === 'PUT') {
                    const body = request.postDataJSON(), config = body.config;
                    const write = { body, status: 200 }; evidence.writes.push(write);
                    const refuse = (status, details) => { write.status = status; return route.fulfill({ status, json: details }); };
                    if (config?.staff_class !== body.staff_class || !Array.isArray(config?.gates)) {
                        return refuse(422, { code: 'CONFIG_NOT_LOADED', message: 'Load the staff rules before saving.' });
                    }
                    if (config.expected_version !== version(body.month, body.staff_class)) {
                        return refuse(409, { code: 'CONFIG_CHANGED', message: 'Saved configuration changed.', latest: shape(body.month, body.staff_class) });
                    }
                    if (nextSaveError) { const error = nextSaveError; nextSaveError = null; return refuse(400, error); }
                    assert.deepEqual(Object.keys(config.slabs).sort(), ['antique', 'diamond', 'kitty', 'sale']);
                    for (const row of config.gates) {
                        assert.ok(['sale', 'diamond', 'antique', 'kitty'].includes(row.head_slug));
                        assert.ok(['store_total_sale', 'store_category_sale', 'kitty_vs_store_kitty', 'collection'].includes(row.gate_metric));
                        assert.ok(['up', 'down'].includes(row.direction));
                        assert.ok(String(row.threshold_pct).trim() !== '' && Number.isFinite(Number(row.threshold_pct)));
                        assert.ok(Number.isInteger(Number(row.slabs_down)) && Number(row.slabs_down) >= 1);
                    }
                    state.set(keyFor(body.month, body.staff_class), { slabs: structuredClone(config.slabs), gates: structuredClone(config.gates) });
                    return route.fulfill({ json: { ...shape(body.month, body.staff_class), skipped: [] } });
                }
            }
            if (request.method() !== 'GET') evidence.unexpectedWrites.push({ path: url.pathname, method: request.method() });
            return route.fulfill({ json: { data: [], rows: [], branches: [], events: [], total: 0, count: 0, unread: 0, pages: 1 } });
        } catch (error) {
            evidence.routeErrors.push(`${request.method()} ${url.pathname}: ${error.message}`);
            return route.fulfill({ status: 500, json: { message: 'Fixture contract failed' } }).catch(() => {});
        }
    });
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const deadline = setTimeout(() => browser.close().catch(() => {}), 300000);
let page;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1240, height: 1000 } });
    await installRoutes(context);
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => evidence.pageErrors.push(error.message));
    page.on('dialog', (dialog) => dialog.dismiss());
    const button = (name) => page.getByRole('button', { name, exact: true }).filter({ visible: true }).first();
    const gates = () => page.locator('#tgx-staff-gates');
    const card = (index) => page.locator(`#tgs-staff-gate-${index}`);
    const field = (index, part) => page.locator(`#staff-gate-${index}-${part}`);
    const waitReady = async () => { await button('Edit').waitFor(); await page.waitForFunction(() => [...document.querySelectorAll('button')].some((node) => node.textContent.trim() === 'Edit' && !node.disabled)); };
    const visit = async (forMonth = month) => { await page.goto(`${base}/targets/staff-incentive?month=${forMonth}`, { waitUntil: 'domcontentloaded' }); await waitReady(); };
    const choose = async (name, value) => { await page.getByRole('combobox', { name, exact: true }).click(); await page.getByRole('option', { name: value, exact: true }).click(); };
    const closeDialog = async (label) => { const dialog = page.getByRole('alertdialog'); await dialog.waitFor(); await dialog.getByRole('button', { name: label, exact: true }).click(); await dialog.waitFor({ state: 'detached' }); };
    const save = async (staffClass = 'store_manager') => {
        const before = evidence.writes.length;
        await button(`Save ${staffClasses[staffClass]}`).click();
        await waitReady();
        assert.equal(evidence.writes.length, before + 1);
        assert.equal(evidence.writes.at(-1).status, 200);
    };
    const selectClass = async (staffClass) => { await page.getByRole('tab', { name: staffClasses[staffClass], exact: true }).click(); await waitReady(); };
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label);

    await visit();
    assert.equal(await gates().locator('.tgs-card').count(), 2);
    assert.match(await gates().innerText(), /Store total sale below 80%.*Diamond drops 1 slab/s);
    assert.equal(await gates().locator('input').count(), 0, 'saved rules are read as sentences');
    await button('Edit').click();
    await field(0, 'threshold').fill('75');
    await button('Add gate').click();
    await choose('Gate 3 head', 'Kitty');
    await choose('Gate 3 metric', 'Collection target');
    await choose('Gate 3 direction', 'Up — if ≥ %');
    await field(2, 'threshold').fill('90');
    await field(2, 'slabs').fill('2');
    await page.getByRole('tab', { name: 'Floor Manager', exact: true }).click();
    await closeDialog('Keep editing');
    assert.equal(await field(2, 'slabs').inputValue(), '2', 'class guard preserves gate draft');
    await targetMonthFilter(page).pick(prior);
    await closeDialog('Keep editing');
    assert.equal(await field(0, 'threshold').inputValue(), '75', 'month guard preserves gate-only edits');
    await save();
    assert.equal(record(month, 'store_manager').gates.length, 3);
    assert.equal(Number(record(month, 'store_manager').gates[2].slabs_down), 2);
    await visit();
    assert.match(await card(2).innerText(), /Collection target ≥ 90% → Kitty climbs 2 slabs/);
    evidence.checks.push('Showroom Manager add/edit/save/reload; gate-only dirty class/month guards');

    await selectClass('floor_manager');
    assert.equal(await gates().locator('.tgs-card').count(), 2, 'Showroom Manager rules do not leak into Floor Manager');
    await button('Edit').click();
    await button('Remove gate 2').click();
    await choose('Gate 1 head', 'Sale');
    await choose('Gate 1 metric', 'Store category sale');
    await choose('Gate 1 category', 'Diamond');
    await choose('Gate 1 direction', 'Up — if ≥ %');
    await field(0, 'threshold').fill('100');
    await save('floor_manager');
    await selectClass('other_staff');
    assert.equal(await gates().locator('.tgs-card').count(), 2);
    await button('Edit').click();
    await button('Remove gate 2').click();
    await button('Remove gate 1').click();
    await save('other_staff');
    await visit();
    await selectClass('other_staff');
    await gates().getByText('No gates configured.', { exact: true }).waitFor();
    await selectClass('floor_manager');
    assert.equal(await gates().locator('.tgs-card').count(), 1);
    assert.match(await card(0).innerText(), /Store category sale \(Diamond\) ≥ 100% → Sale climbs 1 slab/);
    await selectClass('store_manager');
    assert.equal(await gates().locator('.tgs-card').count(), 3);
    assert.deepEqual(record(month, 'other_staff').gates, []);
    evidence.checks.push('All three staff classes save independently; explicit empty rules survive reload');

    await button('Edit').click();
    await field(0, 'threshold').fill('76');
    record(month, 'store_manager').gates[0].threshold_pct = 90;
    await button('Save Showroom Manager').click();
    await page.getByText(/Saved Showroom Manager .*changed while you were editing/).waitFor();
    assert.equal(evidence.writes.at(-1).status, 409);
    assert.equal(await button('Save Showroom Manager').isDisabled(), true);
    assert.equal(await field(0, 'threshold').inputValue(), '76');
    await button('Load latest').click();
    await closeDialog('Discard and load latest');
    await waitReady();
    assert.match(await card(0).innerText(), /below 90%/);
    evidence.checks.push('Gate-only stale version rejects save and retains draft until Load latest');

    await button('Edit').click();
    let before = evidence.writes.length;
    await field(0, 'threshold').fill('');
    await button('Save Showroom Manager').click();
    assert.equal(evidence.writes.length, before);
    await page.waitForFunction(() => document.activeElement?.id === 'staff-gate-0-threshold');
    await field(0, 'threshold').fill('80');
    await field(0, 'slabs').fill('1.5');
    await button('Save Showroom Manager').click();
    assert.equal(evidence.writes.length, before);
    await page.waitForFunction(() => document.activeElement?.id === 'staff-gate-0-slabs');
    await field(0, 'slabs').fill('2');
    nextSaveError = { code: 'INVALID_TARGET_INPUT', list: 'gates', row: 1, field: 'slabs_down', message: 'Synthetic: gate shift refused.' };
    await button('Save Showroom Manager').click();
    await page.getByText('Synthetic: gate shift refused.', { exact: true }).first().waitFor();
    await page.waitForFunction(() => document.activeElement?.id === 'staff-gate-0-slabs');
    assert.equal(evidence.writes.at(-1).status, 400);
    assert.equal(Number(record(month, 'store_manager').gates[0].threshold_pct), 90, 'rejected save changes nothing');
    await field(0, 'slabs').fill('1');
    nextSaveError = { code: 'INVALID_TARGET_INPUT', list: 'gates', row: 1, field: 'head_slug', message: 'Synthetic: select a valid gate head.' };
    await button('Save Showroom Manager').click();
    await page.waitForFunction(() => document.activeElement?.id === 'staff-gate-0-head');
    assert.equal(evidence.writes.at(-1).status, 400);
    await choose('Gate 1 head', 'Diamond');
    await save();
    evidence.checks.push('Blank/fractional gate values block save; server numeric/select refusals focus gate and keep draft');

    // The screenshot's eight shapes, as synthetic saved rules, exercise dense
    // read and edit layouts without choosing any real owner's policy.
    record(month, 'store_manager').gates = [
        gate('antique'), gate('antique', 'store_total_sale', 100, 'up'),
        gate('diamond', 'store_total_sale', 100, 'up'), gate('diamond'),
        gate('kitty', 'kitty_vs_store_kitty', 80), gate('kitty', 'collection', 75),
        gate('kitty', 'kitty_vs_store_kitty', 100, 'up'), gate('kitty', 'collection', 90, 'up'),
    ];
    for (const width of [360, 905, 1240]) for (const theme of ['light', 'dark', 'ai']) {
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate((value) => localStorage.setItem('sunaar-theme', value), theme);
        await visit();
        assert.equal(await page.locator('.ax-root').getAttribute('data-theme'), theme);
        assert.equal(await gates().locator('.tgs-card').count(), 8);
        assert.match(await gates().locator('h3').first().evaluate((node) => getComputedStyle(node).fontFamily), /Roboto Condensed/);
        await noOverflow(`read mode ${width}/${theme}`);
        const boxes = await gates().locator('.tgs-card').evaluateAll((nodes) => nodes.map((node) => ({ x: node.getBoundingClientRect().x, top: node.getBoundingClientRect().top })));
        if (width === 360) assert.equal(new Set(boxes.map((box) => Math.round(box.x))).size, 1, 'phone gates form one vertical column');
        await gates().scrollIntoViewIfNeeded();
        const readCapture = width === 1240 ? gates() : page;
        await readCapture.screenshot({ path: path.join(output, `staff-gates-${width}-${theme}-read.png`) });
        await button('Edit').click();
        await field(0, 'threshold').waitFor();
        await noOverflow(`edit mode ${width}/${theme}`);
        if (width === 360) {
            const shortControls = await gates().locator('input, button').evaluateAll((nodes) => nodes.filter((node) => node.getBoundingClientRect().width && node.getBoundingClientRect().height < 43.5).map((node) => ({ tag: node.tagName, label: node.getAttribute('aria-label'), height: node.getBoundingClientRect().height })));
            assert.deepEqual(shortControls, [], 'gate controls have 44px mobile touch targets');
            await field(7, 'slabs').click();
            assert.ok(await field(7, 'slabs').evaluate((node) => {
                const box = node.getBoundingClientRect();
                return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === node;
            }), 'last gate remains reachable above the phone action bar');
            await page.screenshot({ path: path.join(output, `staff-gates-${width}-${theme}-last-gate.png`) });
        }
        await field(0, 'threshold').click();
        const focus = await field(0, 'threshold').evaluate((node) => ({ outline: getComputedStyle(node).outlineStyle, shadow: getComputedStyle(node).boxShadow }));
        assert.ok(focus.outline !== 'none' || focus.shadow !== 'none', 'focused gate has a visible indicator');
        if (width === 1240) {
            await page.addScriptTag({ content: await fs.readFile(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8') });
            const axe = await page.evaluate(async () => (await window.axe.run(document.querySelector('#staff-panel'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations.map((item) => ({ id: item.id, impact: item.impact, nodes: item.nodes.length })));
            assert.deepEqual(axe, [], `gate accessibility ${theme}`);
        }
        await page.screenshot({ path: path.join(output, `staff-gates-${width}-${theme}-edit.png`) });
        await button('Cancel').click();
        await waitReady();
        evidence.checks.push({ width, theme, states: ['read', 'edit'], rules: 8, overflow: 'none' });
    }

    await page.goto(`${base}/targets/incentive?month=${month}`, { waitUntil: 'domcontentloaded' });
    await waitReady();
    assert.match(await page.locator('#tgs-inc-gate-0').innerText(), /Store total sale below 80% → Antique \/ PJWS drops 1 slab/);
    assert.match(await page.locator('#tgs-inc-gate-1').innerText(), /Store total sale ≥ 100% → Diamond climbs 1 slab/);
    await button('Edit').click();
    await page.locator('#inc-gate-0-threshold').waitFor();
    await page.getByRole('combobox', { name: 'Gate 1 head', exact: true }).click();
    await page.getByRole('option', { name: 'Gold Plain', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await button('Cancel').click();
    await waitReady();
    evidence.checks.push('Shared RSO gate read/edit labels, field ids and legacy head choices remain available');
    await visit();
    mode = 'error';
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Could not load Showroom Manager incentive slabs', { exact: true }).waitFor();
    assert.equal(await button('Edit').isDisabled(), true);
    assert.equal(await page.getByText('No gates configured.', { exact: true }).count(), 0, 'a load failure is not an empty gate configuration');
    mode = 'loading';
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('status', { name: 'Loading Showroom Manager incentive slabs', exact: true }).waitFor();
    assert.equal(await button('Edit').isDisabled(), true);
    mode = 'loaded'; releaseLoad(); await waitReady();
    evidence.checks.push('Initial loading/error distinguish unavailable rules from saved empty rules');

    const deniedContext = await browser.newContext();
    await installRoutes(deniedContext, { id: 999998, role: 'manager', account_type: 'staff', full_name: 'Synthetic Manager', branch_ids: [1] });
    const denied = await deniedContext.newPage();
    const previousReads = evidence.views.length;
    await denied.goto(`${base}/targets/staff-incentive?month=${month}`);
    await denied.waitForURL('**/unauthorized');
    assert.equal(evidence.views.length, previousReads, 'non-admin cannot load or edit incentive configuration');
    await deniedContext.close();
    evidence.checks.push('Non-admin staff gate configuration route is denied before data access');
    assert.deepEqual(evidence.pageErrors, []);
    assert.deepEqual(evidence.externalRequests, []);
    assert.deepEqual(evidence.unexpectedWrites, []);
    assert.deepEqual(evidence.routeErrors, []);
    console.log(JSON.stringify({ checks: evidence.checks.length, viewports: [360, 905, 1240], themes: ['light', 'dark', 'ai'], staffClasses: 3, pageErrors: 0, externalRequests: 0, unexpectedWrites: 0 }));
} catch (error) {
    evidence.failure = error.stack;
    if (page) await page.screenshot({ path: path.join(output, 'staff-incentive-gates-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    clearTimeout(deadline);
    await fs.writeFile(path.join(output, 'staff-incentive-gates-browser.json'), JSON.stringify(evidence, null, 2));
    await browser.close();
}
